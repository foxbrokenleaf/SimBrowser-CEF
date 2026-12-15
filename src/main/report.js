'use strict';

const fs = require('node:fs');
const path = require('node:path');

const TEMPLATE_PATH = path.join(__dirname, '..', 'report', 'template.html');
const DEFAULT_MAX_EVENTS = 3000;
const DEFAULT_MAX_NETWORK = 3000;

let templateCache = null;

function positiveIntFromEnv(name, fallback) {
  const value = Number.parseInt(process.env[name] || '', 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

async function readJsonFile(filePath, fallback = null) {
  try {
    return JSON.parse(await fs.promises.readFile(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

async function readJsonl(filePath) {
  let text;
  try {
    text = await fs.promises.readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const records = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      // A partial final line can exist if the process was killed. Keep the
      // remaining valid records so the report is still useful.
    }
  }
  return records;
}

function serializeForHtml(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

async function loadTemplate() {
  if (!templateCache) {
    templateCache = fs.promises.readFile(TEMPLATE_PATH, 'utf8');
  }
  return templateCache;
}

/**
 * Build a self-contained HTML review report from the JSONL session logs.
 * The original JSONL files stay untouched; the report embeds the most recent
 * records so that very long sessions still open quickly.
 */
async function generateReport({ sessionDir, summary = null }) {
  if (!sessionDir) throw new Error('sessionDir is required');

  const events = await readJsonl(path.join(sessionDir, 'events.jsonl'));
  const network = await readJsonl(path.join(sessionDir, 'network.jsonl'));
  const session = await readJsonFile(path.join(sessionDir, 'session.json'), {
    id: path.basename(sessionDir),
    startedAt: null,
    endedAt: null,
  });
  const storedSummary = summary || await readJsonFile(path.join(sessionDir, 'summary.json'), null);
  const effectiveSummary = storedSummary || {
    schemaVersion: 1,
    sessionId: session.id || path.basename(sessionDir),
    status: session.status || 'closed',
    startedAt: session.startedAt || null,
    endedAt: session.endedAt || null,
    stats: {},
  };

  const maxEvents = positiveIntFromEnv('SIM_BROWSER_REPORT_MAX_EVENTS', DEFAULT_MAX_EVENTS);
  const maxNetwork = positiveIntFromEnv('SIM_BROWSER_REPORT_MAX_NETWORK', DEFAULT_MAX_NETWORK);
  const eventsShown = events.slice(-maxEvents);
  const networkShown = network.slice(-maxNetwork);
  const generatedAt = new Date().toISOString();

  const data = {
    generatedAt,
    session,
    summary: effectiveSummary,
    events: eventsShown,
    network: networkShown,
    totals: {
      eventsTotal: events.length,
      eventsShown: eventsShown.length,
      networkTotal: network.length,
      networkShown: networkShown.length,
    },
  };

  const template = await loadTemplate();
  if (!template.includes('/*__REPORT_DATA__*/')) {
    throw new Error('Report template is missing the data placeholder');
  }
  const html = template.replace('/*__REPORT_DATA__*/', () => serializeForHtml(data));
  const reportPath = path.join(sessionDir, 'report.html');
  await fs.promises.writeFile(reportPath, html, 'utf8');
  return reportPath;
}

module.exports = {
  generateReport,
  readJsonl,
  readJsonFile,
  serializeForHtml,
  TEMPLATE_PATH,
};
