'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SessionLogger } = require('../src/main/session-logger');
const { serializeForHtml } = require('../src/main/report');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sim-browser-logger-'));
}

function readJsonl(filePath) {
  return fs.readFileSync(filePath, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

test('SessionLogger writes interaction events, network records, bodies, screenshots, summary and report', async (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const logger = new SessionLogger({
    logsRoot: root,
    appInfo: {
      app: { name: 'SimBrowser', version: '1.0.0' },
      runtime: { chrome: '142.0.0.0', electron: '45.7.0' },
    },
    captureConfig: { userActions: { passwordFieldValues: 'masked' } },
  });
  const seen = [];
  logger.subscribe((kind, payload) => seen.push({ kind, id: payload.id }));
  await logger.init();

  assert.ok(fs.existsSync(logger.sessionDir));
  assert.equal(logger.getStats().accepting, true);
  const networkMarkdownPath = path.join(logger.sessionDir, 'network.md');
  assert.ok(fs.existsSync(networkMarkdownPath));
  assert.ok(fs.readFileSync(networkMarkdownPath, 'utf8').includes('本次会话尚未记录到网络请求'));

  const click = logger.recordEvent('click', {
    isTrusted: true,
    selector: '#submit',
    target: { tag: 'button', id: 'submit', text: '提交' },
  }, { tabId: 'tab-01', pageUrl: 'https://example.com/', pageTitle: 'Example' });
  assert.equal(click.type, 'click');
  assert.equal(logger.getStats().clicks, 1);

  const input = logger.recordEvent('input', {
    valueMasked: true,
    value: undefined,
    target: { tag: 'input', type: 'password', valueMasked: true },
  }, { tabId: 'tab-01', pageUrl: 'https://example.com/', pageTitle: 'Example' });
  assert.equal(input.data.value, undefined);
  assert.equal(input.data.valueMasked, true);

  logger.recordEvent('console', { level: 'log', text: 'hello' }, { tabId: 'tab-01' });
  logger.recordEvent('info', { message: 'x </script><script>alert(1)</script>' }, { pageUrl: 'https://example.com/' });

  const rec = logger.beginNetwork({
    tabId: 'tab-01',
    requestId: 'req-1',
    method: 'POST',
    url: 'https://example.com/api/order',
    resourceType: 'Fetch',
    pageUrl: 'https://example.com/',
  });
  assert.match(rec.id, /^net-\d{6}$/);
  const bodyFile = await logger.saveBody(rec.id, 'json', Buffer.from('{"ok":true}'));
  assert.equal(bodyFile, `bodies/${rec.id}.json`);
  const finished = logger.finishNetwork(rec, {
    status: 201,
    statusText: 'Created',
    requestHeaders: { 'content-type': 'application/json' },
    responseHeaders: { 'content-type': 'application/json' },
    postData: '{"item":"x"}',
    mimeType: 'application/json',
    bodyFile,
    bodySize: 11,
    bodyPreview: '{"ok":true}',
    state: 'complete',
  });
  assert.equal(finished.method, 'POST');
  assert.equal(finished.status, 201);
  assert.equal(logger.finishNetwork(rec, {}), null);

  logger.recordEvent('screenshot', {
    kind: 'click',
    eventId: click.id,
    file: 'screenshots/click-evt-000001.png',
    width: 800,
    height: 600,
    bytes: 5,
  }, { tabId: 'tab-01' });
  const screenshotPath = await logger.saveScreenshot('click', click.id, Buffer.from([137, 80, 78, 71, 13]));

  assert.equal(screenshotPath, 'screenshots/click-evt-000001.png');
  assert.ok(fs.existsSync(path.join(logger.sessionDir, screenshotPath)));

  const reportPath = await logger.generateReport();
  assert.ok(fs.existsSync(reportPath));
  const liveNetworkMarkdown = fs.readFileSync(networkMarkdownPath, 'utf8');
  assert.ok(liveNetworkMarkdown.includes('## 请求概览'));
  assert.ok(liveNetworkMarkdown.includes('POST') && liveNetworkMarkdown.includes('/api/order'));
  assert.ok(liveNetworkMarkdown.includes(bodyFile));
  assert.ok(liveNetworkMarkdown.includes('- **状态**：记录中'));

  const stats = logger.getStats();
  assert.equal(stats.events, 5);
  assert.equal(stats.network, 1);
  assert.equal(stats.failedRequests, 0);
  assert.equal(stats.screenshots, 1);
  assert.equal(stats.responseBytes, 11);

  const finalized = await logger.finalize();
  assert.equal(finalized.summary.status, 'closed');
  assert.equal(finalized.reportPath, reportPath);
  assert.equal(finalized.networkMarkdownPath, networkMarkdownPath);
  assert.equal(logger.recordEvent('info', { message: 'late' }), null);

  const events = readJsonl(path.join(logger.sessionDir, 'events.jsonl'));
  const network = readJsonl(path.join(logger.sessionDir, 'network.jsonl'));
  assert.equal(events.length, 5);
  assert.equal(network.length, 1);
  assert.equal(network[0].url, 'https://example.com/api/order');
  assert.equal(network[0].bodyFile, bodyFile);
  assert.ok(fs.existsSync(path.join(logger.sessionDir, bodyFile)));

  const summary = JSON.parse(fs.readFileSync(path.join(logger.sessionDir, 'summary.json'), 'utf8'));
  assert.equal(summary.stats.events, 5);
  assert.equal(summary.stats.network, 1);
  const session = JSON.parse(fs.readFileSync(path.join(logger.sessionDir, 'session.json'), 'utf8'));
  assert.equal(session.status, 'closed');
  assert.ok(session.endedAt);
  assert.equal(session.files.networkMarkdown, 'network.md');
  assert.equal(summary.files.networkMarkdown, 'network.md');

  const finalNetworkMarkdown = fs.readFileSync(networkMarkdownPath, 'utf8');
  assert.ok(finalNetworkMarkdown.includes('- **状态**：已结束'));
  assert.ok(finalNetworkMarkdown.includes('[bodies/'));

  const report = fs.readFileSync(reportPath, 'utf8');
  assert.ok(report.includes(logger.sessionId));
  assert.ok(report.includes('\\u003c/script\\u003e'));
  assert.ok(report.includes('window.__REPORT_DATA__'));
  assert.ok(report.includes('href="network.md"'));

  assert.ok(seen.some((item) => item.kind === 'event' && item.id === click.id));
  assert.ok(seen.some((item) => item.kind === 'network' && item.id === rec.id));
});

test('sanitizeForHtml prevents embedded data from closing the script tag', () => {
  const serialized = serializeForHtml({ html: '</script><script>alert("x")</script>', amp: 'a&b' });
  assert.equal(serialized.includes('</script>'), false);
  assert.equal(serialized.includes('<script>'), false);
  assert.ok(serialized.includes('\\u003c/script\\u003e'));
  assert.ok(serialized.includes('a\\u0026b'));
});
