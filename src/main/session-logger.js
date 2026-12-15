'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { generateReport } = require('./report');
const { generateNetworkMarkdown } = require('./network-markdown');

const JSONL_FILES = {
  events: 'events.jsonl',
  network: 'network.jsonl',
};

const MAX_STRING_LENGTH = 200_000;
const MAX_RECENT_EVENTS = 500;
const MAX_RECENT_NETWORK = 400;

const CLICK_EVENT_TYPES = new Set(['click', 'dblclick', 'auxclick', 'contextmenu']);
const INPUT_EVENT_TYPES = new Set(['input', 'change', 'submit']);
const CONSOLE_EVENT_TYPES = new Set(['console', 'exception', 'log']);
const ERROR_EVENT_TYPES = new Set(['exception', 'page-error']);
const KNOWN_EVENT_TYPES = new Set([
  'click', 'dblclick', 'auxclick', 'contextmenu',
  'input', 'change', 'submit', 'focusin', 'keydown', 'scroll', 'copy', 'cut', 'paste',
  'navigation', 'page-load', 'page-error', 'address', 'window-open', 'download',
  'console', 'exception', 'log', 'screenshot', 'websocket', 'debugger', 'info', 'error',
]);

function pad(value, width = 2) {
  return String(value).padStart(width, '0');
}

function localStamp(date = new Date()) {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function truncateString(value, max = MAX_STRING_LENGTH) {
  if (value.length <= max) return value;
  return `${value.slice(0, max)}…[已截断，原长度 ${value.length}]`;
}

/**
 * Turn arbitrary event payloads into JSON-safe, bounded data. This guards the
 * log files against huge page-controlled strings and unserializable values.
 */
function sanitizeValue(value, depth = 0, seen = new WeakSet()) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string') return truncateString(value);
  if (type === 'number') return Number.isFinite(value) ? value : null;
  if (type === 'boolean') return value;
  if (type === 'bigint') return `${value.toString()}n`;
  if (type === 'function' || type === 'symbol') return undefined;
  if (depth > 8) return '[嵌套过深]';

  if (type === 'object') {
    if (seen.has(value)) return '[循环引用]';
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        return value.slice(0, 200).map((item) => sanitizeValue(item, depth + 1, seen));
      }
      const out = {};
      let count = 0;
      for (const [key, item] of Object.entries(value)) {
        if (count >= 300) {
          out.__truncatedKeys = Object.keys(value).length - count;
          break;
        }
        const safe = sanitizeValue(item, depth + 1, seen);
        if (safe !== undefined) {
          out[key] = safe;
          count += 1;
        }
      }
      return out;
    } finally {
      seen.delete(value);
    }
  }
  return String(value);
}

function sanitizeData(data) {
  if (!data || typeof data !== 'object') return {};
  return sanitizeValue(data);
}

function createStats() {
  return {
    events: 0,
    clicks: 0,
    inputs: 0,
    navigations: 0,
    console: 0,
    errors: 0,
    screenshots: 0,
    network: 0,
    failedRequests: 0,
    responseBytes: 0,
  };
}

class BufferedJsonlFile {
  constructor(filePath) {
    this.filePath = filePath;
    this.fd = fs.openSync(filePath, 'a');
    this.closed = false;
    this.error = null;
    this.chain = Promise.resolve();
  }

  appendRecord(record) {
    if (this.closed) return false;
    let line;
    try {
      line = JSON.stringify(record);
    } catch (error) {
      this.error = this.error || error;
      return false;
    }
    if (!line) return false;
    const buffer = Buffer.from(`${line}\n`, 'utf8');
    this.chain = this.chain.then(() => new Promise((resolve) => {
      fs.write(this.fd, buffer, (error) => {
        if (error) this.error = this.error || error;
        resolve();
      });
    }));
    return true;
  }

  async flush() {
    await this.chain;
    if (this.error) throw this.error;
  }

  async close() {
    if (this.closed) return;
    try {
      await this.flush();
    } finally {
      this.closed = true;
      try {
        fs.closeSync(this.fd);
      } catch {
        // Ignore double-close errors.
      }
    }
  }
}

class SessionLogger {
  constructor({ logsRoot, appInfo = {}, captureConfig = {} }) {
    this.logsRoot = path.resolve(logsRoot);
    this.appInfo = appInfo;
    this.captureConfig = captureConfig;
    this.sessionId = null;
    this.sessionDir = null;
    this.startedAt = new Date().toISOString();
    this.session = null;
    this.eventsFile = null;
    this.networkFile = null;
    this.fileSeq = { event: 0, network: 0 };
    this.recentEvents = [];
    this.recentNetwork = [];
    this.stats = createStats();
    this.subscribers = new Set();
    this.accepting = false;
    this.finalizePromise = null;
    this.initialized = false;
    this.lastReportPath = null;
    this.lastReportAt = null;
    this.networkMarkdownTimer = null;
    this.networkMarkdownChain = Promise.resolve();
    this.lastNetworkMarkdownPath = null;
    this.lastNetworkMarkdownAt = null;
    this.networkMarkdownError = null;
  }

  async init() {
    if (this.initialized) return this;
    await fs.promises.mkdir(this.logsRoot, { recursive: true });

    const baseName = `session-${localStamp()}`;
    let candidate = path.join(this.logsRoot, baseName);
    let suffix = 2;
    while (fs.existsSync(candidate)) {
      candidate = path.join(this.logsRoot, `${baseName}-${suffix}`);
      suffix += 1;
    }
    this.sessionDir = candidate;
    this.sessionId = path.basename(candidate);
    await fs.promises.mkdir(path.join(this.sessionDir, 'bodies'), { recursive: true });
    await fs.promises.mkdir(path.join(this.sessionDir, 'screenshots'), { recursive: true });

    this.eventsFile = new BufferedJsonlFile(path.join(this.sessionDir, JSONL_FILES.events));
    this.networkFile = new BufferedJsonlFile(path.join(this.sessionDir, JSONL_FILES.network));

    this.session = {
      schemaVersion: 1,
      id: this.sessionId,
      status: 'recording',
      startedAt: this.startedAt,
      endedAt: null,
      app: this.appInfo.app || null,
      runtime: this.appInfo.runtime || null,
      environment: this.appInfo.environment || null,
      capture: this.captureConfig,
      files: {
        session: 'session.json',
        events: JSONL_FILES.events,
        network: JSONL_FILES.network,
        networkMarkdown: 'network.md',
        report: 'report.html',
        summary: 'summary.json',
        bodies: 'bodies/',
        screenshots: 'screenshots/',
      },
    };
    await this.writeSessionFile();
    this.accepting = true;
    this.initialized = true;
    try {
      await this.generateNetworkMarkdown();
    } catch (error) {
      this.networkMarkdownError = error && error.message ? error.message : String(error);
    }
    return this;
  }

  subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }

  emit(kind, payload) {
    for (const listener of this.subscribers) {
      try {
        listener(kind, payload);
      } catch {
        // UI subscribers must never interfere with logging.
      }
    }
  }

  async writeSessionFile() {
    if (!this.sessionDir) return;
    await fs.promises.writeFile(
      path.join(this.sessionDir, 'session.json'),
      `${JSON.stringify(this.session, null, 2)}\n`,
      'utf8',
    );
  }

  getStats() {
    return {
      ...this.stats,
      sessionId: this.sessionId,
      sessionDir: this.sessionDir,
      logsRoot: this.logsRoot,
      startedAt: this.startedAt,
      accepting: this.accepting,
      reportPath: this.lastReportPath,
      reportAt: this.lastReportAt,
      networkMarkdownPath: this.lastNetworkMarkdownPath,
      networkMarkdownAt: this.lastNetworkMarkdownAt,
    };
  }

  recordEvent(type, data, context = {}) {
    if (!this.accepting || !this.eventsFile) return null;
    const eventType = KNOWN_EVENT_TYPES.has(type) ? type : 'info';
    const event = {
      id: `evt-${pad(++this.fileSeq.event, 6)}`,
      type: eventType,
      ts: new Date().toISOString(),
      tabId: context.tabId || null,
      pageUrl: typeof context.pageUrl === 'string' ? truncateString(context.pageUrl) : '',
      pageTitle: typeof context.pageTitle === 'string' ? truncateString(context.pageTitle, 1000) : '',
      data: sanitizeData(data),
    };
    if (typeof context.pageTs === 'string' && context.pageTs.length <= 40) {
      event.pageTs = context.pageTs;
    }

    if (!this.eventsFile.appendRecord(event)) return null;

    this.stats.events += 1;
    if (CLICK_EVENT_TYPES.has(eventType)) this.stats.clicks += 1;
    if (INPUT_EVENT_TYPES.has(eventType)) this.stats.inputs += 1;
    if (eventType === 'navigation') this.stats.navigations += 1;
    if (CONSOLE_EVENT_TYPES.has(eventType)) this.stats.console += 1;
    if (eventType === 'screenshot') this.stats.screenshots += 1;
    if (ERROR_EVENT_TYPES.has(eventType)) this.stats.errors += 1;
    if (eventType === 'console' && ['error', 'assert'].includes(event.data?.level)) {
      this.stats.errors += 1;
    }
    if (eventType === 'log' && event.data?.level === 'error') {
      this.stats.errors += 1;
    }

    this.recentEvents.push(event);
    if (this.recentEvents.length > MAX_RECENT_EVENTS) this.recentEvents.shift();
    this.emit('event', event);
    return event;
  }

  beginNetwork(meta) {
    if (!this.accepting) return null;
    return {
      id: `net-${pad(++this.fileSeq.network, 6)}`,
      startedAt: Date.now(),
      meta: { ...meta },
      finalized: false,
    };
  }

  finishNetwork(rec, extra = {}) {
    if (!this.accepting || !rec || rec.finalized || !this.networkFile) return null;
    rec.finalized = true;

    const finishedAt = Date.now();
    const sanitizedExtra = sanitizeData(extra);
    const meta = rec.meta;
    const record = {
      ...sanitizedExtra,
      id: rec.id,
      ts: new Date(rec.startedAt).toISOString(),
      finishedAt: new Date(finishedAt).toISOString(),
      durationMs: Math.max(0, finishedAt - rec.startedAt),
      tabId: meta.tabId || null,
      requestId: meta.requestId || null,
      method: meta.method || 'GET',
      url: truncateString(String(meta.url || '')),
      resourceType: meta.resourceType || 'Other',
      pageUrl: typeof meta.pageUrl === 'string' ? truncateString(meta.pageUrl) : '',
      initiatorType: meta.initiatorType || '',
      initiatorUrl: meta.initiatorUrl || '',
    };
    if (!record.state) record.state = record.failure ? 'failed' : 'complete';

    if (!this.networkFile.appendRecord(record)) return null;

    this.stats.network += 1;
    if (record.state === 'failed') this.stats.failedRequests += 1;
    if (Number.isFinite(record.bodySize)) this.stats.responseBytes += record.bodySize;

    this.recentNetwork.push(record);
    if (this.recentNetwork.length > MAX_RECENT_NETWORK) this.recentNetwork.shift();
    this.emit('network', record);
    this.scheduleNetworkMarkdown();
    return record;
  }

  async saveBody(netId, extension, buffer) {
    if (!this.accepting || !this.sessionDir) return null;
    const ext = String(extension || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin';
    const relativePath = `bodies/${netId}.${ext}`;
    await fs.promises.writeFile(path.join(this.sessionDir, relativePath), buffer);
    return relativePath;
  }

  async saveScreenshot(kind, sourceEventId, buffer) {
    if (!this.accepting || !this.sessionDir) return null;
    const safeKind = kind === 'click' ? 'click' : 'page';
    const relativePath = `screenshots/${safeKind}-${sourceEventId}.png`;
    await fs.promises.writeFile(path.join(this.sessionDir, relativePath), buffer);
    return relativePath;
  }

  _enqueueNetworkMarkdown() {
    if (!this.sessionDir) return Promise.resolve(null);
    const sessionDir = this.sessionDir;
    const task = this.networkMarkdownChain.then(async () => {
      const outputPath = await generateNetworkMarkdown({ sessionDir });
      this.lastNetworkMarkdownPath = outputPath;
      this.lastNetworkMarkdownAt = new Date().toISOString();
      this.networkMarkdownError = null;
      return outputPath;
    });
    // Keep the chain alive after a failed write so later updates still run,
    // while callers of the individual task still receive the real error.
    this.networkMarkdownChain = task.catch(() => null);
    return task;
  }

  scheduleNetworkMarkdown(delay = 2000) {
    if (!this.accepting || !this.sessionDir || this.networkMarkdownTimer) return;
    this.networkMarkdownTimer = setTimeout(() => {
      this.networkMarkdownTimer = null;
      if (!this.accepting) return;
      this._enqueueNetworkMarkdown().catch((error) => {
        this.networkMarkdownError = error && error.message ? error.message : String(error);
      });
    }, delay);
    if (typeof this.networkMarkdownTimer.unref === 'function') {
      this.networkMarkdownTimer.unref();
    }
  }

  async generateNetworkMarkdown() {
    if (!this.sessionDir) return null;
    return this._enqueueNetworkMarkdown();
  }

  buildSummary(status = this.accepting ? 'recording' : 'closed', endedAt = null) {
    const now = endedAt || new Date().toISOString();
    return {
      schemaVersion: 1,
      sessionId: this.sessionId,
      status,
      startedAt: this.startedAt,
      endedAt,
      durationMs: Math.max(0, new Date(now).getTime() - new Date(this.startedAt).getTime()),
      stats: { ...this.stats },
      files: {
        events: JSONL_FILES.events,
        network: JSONL_FILES.network,
        networkMarkdown: 'network.md',
        report: 'report.html',
        session: 'session.json',
      },
    };
  }

  async flush() {
    const tasks = [];
    if (this.eventsFile) tasks.push(this.eventsFile.flush());
    if (this.networkFile) tasks.push(this.networkFile.flush());
    await Promise.all(tasks);
  }

  async generateReport() {
    if (!this.sessionDir) return null;
    await this.flush();
    try {
      await this.generateNetworkMarkdown();
    } catch (error) {
      this.networkMarkdownError = error && error.message ? error.message : String(error);
    }
    const reportPath = await generateReport({
      sessionDir: this.sessionDir,
      summary: this.buildSummary(this.accepting ? 'recording' : 'closed'),
    });
    this.lastReportPath = reportPath;
    this.lastReportAt = new Date().toISOString();
    this.emit('report', { reportPath, at: this.lastReportAt });
    return reportPath;
  }

  async finalize() {
    if (this.finalizePromise) return this.finalizePromise;
    this.finalizePromise = (async () => {
      if (!this.initialized) return null;
      this.accepting = false;
      if (this.networkMarkdownTimer) {
        clearTimeout(this.networkMarkdownTimer);
        this.networkMarkdownTimer = null;
      }
      await this.networkMarkdownChain.catch(() => null);
      await this.flush();
      await this.eventsFile.close();
      await this.networkFile.close();

      const endedAt = new Date().toISOString();
      this.session.status = 'closed';
      this.session.endedAt = endedAt;
      await this.writeSessionFile();

      const summary = this.buildSummary('closed', endedAt);
      await fs.promises.writeFile(
        path.join(this.sessionDir, 'summary.json'),
        `${JSON.stringify(summary, null, 2)}\n`,
        'utf8',
      );

      let networkMarkdownPath = null;
      try {
        networkMarkdownPath = await this.generateNetworkMarkdown();
      } catch (error) {
        this.session.networkMarkdownError = String(error && error.message ? error.message : error);
        await this.writeSessionFile();
      }

      let reportPath = null;
      try {
        reportPath = await generateReport({ sessionDir: this.sessionDir, summary });
        this.lastReportPath = reportPath;
        this.lastReportAt = new Date().toISOString();
      } catch (error) {
        this.session.reportError = String(error && error.message ? error.message : error);
        await this.writeSessionFile();
      }

      return {
        sessionDir: this.sessionDir,
        summary,
        summaryPath: path.join(this.sessionDir, 'summary.json'),
        reportPath,
        networkMarkdownPath,
        events: this.stats.events,
        network: this.stats.network,
      };
    })();
    return this.finalizePromise;
  }
}

module.exports = {
  SessionLogger,
  sanitizeValue,
  sanitizeData,
  createStats,
  localStamp,
  KNOWN_EVENT_TYPES,
};
