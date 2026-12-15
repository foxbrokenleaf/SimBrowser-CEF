'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  generateNetworkMarkdown,
  renderNetworkMarkdown,
  escapeMarkdownText,
  fenceFor,
} = require('../src/main/network-markdown');

const SESSION = {
  id: 'session-20261215-200000',
  status: 'closed',
  startedAt: '2026-12-15T12:00:00.000Z',
  endedAt: '2026-12-15T12:00:05.000Z',
  app: { name: 'SimBrowser', version: '1.0.0' },
  runtime: { chrome: '156.0.0.0', electron: '45.7.0' },
};

const RECORDS = [
  {
    id: 'net-000002',
    ts: '2026-12-15T12:00:02.000Z',
    finishedAt: '2026-12-15T12:00:02.200Z',
    durationMs: 200,
    method: 'GET',
    url: 'https://example.com/missing?q=a|b&x=*y*',
    resourceType: 'XHR',
    state: 'failed',
    status: 500,
    statusText: 'Server Error',
    failure: { errorText: 'net::ERR_FAILED', canceled: false },
    requestHeaders: {},
    responseHeaders: {},
    hasPostData: false,
    bodyPreview: '',
    bodyFile: null,
  },
  {
    id: 'net-000001',
    ts: '2026-12-15T12:00:01.000Z',
    finishedAt: '2026-12-15T12:00:01.120Z',
    durationMs: 120,
    method: 'POST',
    url: 'https://example.com/api/items?tag=x',
    resourceType: 'Fetch',
    state: 'complete',
    status: 201,
    statusText: 'Created',
    mimeType: 'application/json',
    protocol: 'h2',
    remoteIPAddress: '93.184.216.34',
    remotePort: 443,
    fromDiskCache: false,
    fromServiceWorker: false,
    requestHeaders: {
      'Content-Type': 'application/json',
      'X-Test': '`tick`',
    },
    postData: '{"name":"a|b","code":"```","secret":"not-a-real-secret"}',
    responseHeaders: {
      'content-type': 'application/json',
      'set-cookie': 'a=1\nb=2',
    },
    hasPostData: true,
    bodyPreview: '{"ok":true,"text":"```triple```"}',
    bodyFile: 'bodies/net-000001.json',
    bodySize: 1234,
    pageUrl: 'https://example.com/',
    initiatorType: 'script',
  },
];

test('renderNetworkMarkdown builds a summary table and chronological request details', () => {
  const markdown = renderNetworkMarkdown({
    session: SESSION,
    records: RECORDS,
    generatedAt: '2026-12-15T12:00:06.000Z',
  });

  assert.ok(markdown.startsWith('# SimBrowser 网络请求日志'));
  assert.ok(markdown.includes('- **会话**：`session-20261215-200000`'));
  assert.ok(markdown.includes('- **状态**：已结束'));
  assert.ok(markdown.includes('- **请求总数**：2（失败 1）'));
  assert.ok(markdown.includes('## 请求概览'));
  assert.ok(markdown.includes('## 请求明细'));

  const firstDetail = markdown.indexOf('### 1. `POST` `/api/items?tag=x`');
  const secondDetail = markdown.indexOf('### 2. `GET` `/missing?q=a|b&x=*y*`');
  assert.ok(firstDetail > 0, 'first detail heading should use the request path');
  assert.ok(secondDetail > firstDetail, 'details should be sorted by start time');

  assert.ok(markdown.includes('请求头、请求体和响应正文可能包含 Cookie、Token、密码等敏感信息'));
  assert.ok(markdown.includes('Content-Type: application/json'));
  assert.ok(markdown.includes('set-cookie: a=1\n  b=2'));
  assert.ok(markdown.includes('failed'));
  assert.ok(markdown.includes('net::ERR\\_FAILED'));
  assert.ok(markdown.includes('201 Created'));
  assert.ok(markdown.includes('93.184.216.34:443'));
  assert.ok(markdown.includes('[bodies/net-000001.json](bodies/net-000001.json)'));
  assert.ok(markdown.includes('{"name":"a|b","code":"```","secret":"not-a-real-secret"}'));
  assert.ok(markdown.includes('{"ok":true,"text":"```triple```"}'));
  assert.ok(markdown.includes('#### 请求体'));
  assert.ok(markdown.includes('#### 响应头'));
});

test('renderNetworkMarkdown escapes table text and protects fenced content', () => {
  const markdown = renderNetworkMarkdown({
    session: SESSION,
    records: RECORDS,
    generatedAt: '2026-12-15T12:00:06.000Z',
  });

  const tableRows = markdown.split('\n').filter((line) => /^\| \d+ \|/.test(line));
  assert.equal(tableRows.length, 2);
  assert.ok(tableRows.some((line) => line.includes('q=a\\|b&x=\\*y\\*')));
  assert.ok(
    tableRows.every((line) => line.split(/(?<!\\)\|/).filter((cell) => cell.trim() !== '').length === 8),
    'each summary row must keep 8 columns',
  );

  const detailStart = markdown.indexOf('### 1. `POST`');
  const detailEnd = markdown.indexOf('### 2. `GET`', detailStart);
  const firstDetail = markdown.slice(detailStart, detailEnd);
  assert.ok(firstDetail.includes('````json\n{"name":"a|b","code":"```","secret":"not-a-real-secret"}\n````'));
  assert.ok(firstDetail.includes('````json\n{"ok":true,"text":"```triple```"}\n````'));

  assert.equal(fenceFor('no ticks'), '```');
  assert.equal(fenceFor('```'), '````');
  assert.equal(fenceFor('```` and ```'), '`````');
  assert.equal(escapeMarkdownText('a|b *c*'), 'a\\|b \\*c\\*');
});

test('renderNetworkMarkdown marks recovered sessions and missing body files', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-browser-recovered-md-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const record = { ...RECORDS[1], bodyFile: 'bodies/net-000001.json' };
  const session = {
    ...SESSION,
    status: 'recovered',
    endedAt: null,
    recovery: {
      dataThrough: '2026-12-15T12:30:00.000Z',
      note: '恢复说明测试',
    },
  };
  const markdown = renderNetworkMarkdown({
    session,
    records: [record],
    generatedAt: '2026-12-15T12:31:00.000Z',
    sessionDir: directory,
  });

  assert.ok(markdown.includes('- **状态**：已恢复（数据不完整）'));
  assert.ok(markdown.includes('- **数据截至**：'));
  assert.ok(markdown.includes('恢复说明测试'));
  assert.ok(markdown.includes('[report.html](report.html)'));
  assert.ok(markdown.includes('原文件缺失（`bodies/net-000001.json`）'));
  assert.ok(markdown.includes('完整响应正文文件缺失（原路径：`bodies/net-000001.json`）'));
  assert.ok(!markdown.includes('](bodies/net-000001.json)'));
  assert.ok(markdown.includes('{"ok":true,"text":"```triple```"}'));
});

test('generateNetworkMarkdown handles sessions with no requests', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-browser-network-md-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'session.json'), JSON.stringify({
    ...SESSION,
    status: 'recording',
    endedAt: null,
  }));
  fs.writeFileSync(path.join(directory, 'network.jsonl'), '');

  const outputPath = await generateNetworkMarkdown({ sessionDir: directory });
  assert.equal(outputPath, path.join(directory, 'network.md'));
  const markdown = fs.readFileSync(outputPath, 'utf8');
  assert.ok(markdown.includes('- **状态**：记录中'));
  assert.ok(markdown.includes('本次会话尚未记录到网络请求'));
  assert.ok(markdown.includes('本文件会随网络请求更新'));
});
