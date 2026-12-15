'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { readJsonFile, readJsonl } = require('./report');

const TABLE_URL_LIMIT = 180;
const TITLE_PATH_LIMIT = 96;
const REQUEST_BODY_PREVIEW_LIMIT = 32_000;

function pad(value, width = 2) {
  return String(value).padStart(width, '0');
}

function formatLocalDateTime(iso, withMs = true) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const base = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  return withMs ? `${base}.${pad(date.getMilliseconds(), 3)}` : base;
}

function formatClock(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

function localTimeZoneLabel(date = new Date()) {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const hours = pad(Math.floor(Math.abs(offset) / 60));
  const minutes = pad(Math.abs(offset) % 60);
  return `UTC${sign}${hours}:${minutes}`;
}

function formatDuration(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value)) return '—';
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < 60000) return `${(value / 1000).toFixed(value < 10000 ? 2 : 1)} s`;
  const minutes = Math.floor(value / 60000);
  const seconds = Math.round((value % 60000) / 1000);
  return `${minutes} 分 ${seconds} 秒`;
}

function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function truncate(value, max) {
  const text = String(value === undefined || value === null ? '' : value);
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

/** Escape untrusted single-line text for use in Markdown inline content/tables. */
function escapeMarkdownText(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/\r?\n|\r/g, ' ')
    .replace(/([\\`*_[\]|<>~])/g, '\\$1');
}

function escapeTableCell(value) {
  return escapeMarkdownText(value);
}

function inlineCode(value) {
  const text = String(value === undefined || value === null ? '' : value).replace(/\r?\n|\r/g, ' ');
  const runs = text.match(/`+/g) || [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
  const delimiter = '`'.repeat(longest + 1);
  const padSpace = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${delimiter}${padSpace}${text}${padSpace}${delimiter}`;
}

function fenceFor(text) {
  const runs = String(text || '').match(/`+/g) || [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
  return '`'.repeat(Math.max(3, longest + 1));
}

function codeBlock(text, language = '') {
  const content = String(text === undefined || text === null ? '' : text)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n+$/, '');
  const fence = fenceFor(content);
  return `${fence}${language}\n${content}\n${fence}`;
}

function languageForMime(mimeType) {
  const mime = String(mimeType || '').toLowerCase();
  if (mime.includes('json')) return 'json';
  if (mime.includes('html')) return 'html';
  if (mime.includes('xml')) return 'xml';
  if (mime.includes('javascript')) return 'javascript';
  if (mime.includes('css')) return 'css';
  if (mime.includes('yaml')) return 'yaml';
  if (mime.includes('csv')) return 'csv';
  return '';
}

function headerLines(headers) {
  if (!headers || typeof headers !== 'object') return '';
  const lines = [];
  for (const [name, rawValue] of Object.entries(headers)) {
    const valueLines = String(rawValue === undefined || rawValue === null ? '' : rawValue)
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .split('\n');
    lines.push(`${name}: ${valueLines[0]}`);
    for (const continuation of valueLines.slice(1)) {
      if (continuation !== '') lines.push(`  ${continuation}`);
    }
  }
  return lines.join('\n');
}

function urlPath(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname || '/'}${parsed.search || ''}`;
  } catch {
    return String(url || '');
  }
}

function displayPath(url) {
  return truncate(urlPath(url), TITLE_PATH_LIMIT);
}

function titleForRecord(record) {
  const pathText = displayPath(record.url);
  return `### ${record.__index}. ${inlineCode(record.method || 'GET')} ${inlineCode(pathText)}`;
}

function stateLabel(record) {
  if (record.state === 'failed') return '失败';
  if (record.state === 'incomplete') return '未完成';
  return record.status ? String(record.status) : '—';
}

function sessionStatusLabel(status) {
  if (status === 'recording') return '记录中';
  if (status === 'recovered') return '已恢复（数据不完整）';
  return '已结束';
}

function missingBodyFilesFor(records, sessionDir) {
  const missing = new Set();
  if (!sessionDir) return missing;
  for (const record of records) {
    if (!record.bodyFile) continue;
    const file = path.join(sessionDir, String(record.bodyFile));
    if (!fs.existsSync(file)) missing.add(String(record.bodyFile));
  }
  return missing;
}

function recordSize(record) {
  if (Number.isFinite(Number(record.bodySize))) return Number(record.bodySize);
  if (Number.isFinite(Number(record.encodedDataLength))) return Number(record.encodedDataLength);
  return 0;
}

function failureText(record) {
  const failure = record.failure || {};
  const parts = [failure.errorText || '请求失败'];
  if (failure.canceled) parts.push('已取消');
  if (failure.blockedReason) parts.push(`原因：${failure.blockedReason}`);
  return parts.join('；');
}

function buildSummaryTable(records) {
  const lines = [
    '| # | 时间 | 方法 | 状态 | 类型 | URL | 大小 | 耗时 |',
    '| ---: | --- | --- | --- | --- | --- | ---: | ---: |',
  ];
  for (const record of records) {
    lines.push([
      '',
      String(record.__index),
      formatClock(record.ts),
      escapeTableCell(record.method || 'GET'),
      escapeTableCell(stateLabel(record)),
      escapeTableCell(record.resourceType || 'Other'),
      escapeTableCell(truncate(record.url || '', TABLE_URL_LIMIT)),
      formatBytes(recordSize(record)),
      formatDuration(record.durationMs),
      '',
    ].join(' | ').trim());
  }
  return lines.join('\n');
}

function detailSections(records, missingBodyFiles = new Set()) {
  const sections = [];
  for (const record of records) {
    const lines = [];
    lines.push(titleForRecord(record));
    lines.push('');
    lines.push(`- **完整 URL**：${inlineCode(record.url || '')}`);
    lines.push(`- **请求 ID**：${inlineCode(record.id || '')}`);
    lines.push(`- **开始时间**：${formatLocalDateTime(record.ts)}（${record.ts || '—'}）`);
    lines.push(`- **结束时间**：${formatLocalDateTime(record.finishedAt)}`);
    lines.push(`- **耗时**：${formatDuration(record.durationMs)}`);
    const statusText = record.statusText ? ` ${escapeMarkdownText(record.statusText)}` : '';
    lines.push(`- **状态**：${escapeMarkdownText(stateLabel(record))}${statusText}（状态标记：${inlineCode(record.state || 'complete')}）`);
    lines.push(`- **资源类型**：${escapeMarkdownText(record.resourceType || 'Other')}`);
    if (record.mimeType) lines.push(`- **MIME**：${inlineCode(record.mimeType)}`);
    if (record.protocol) lines.push(`- **协议**：${inlineCode(record.protocol)}`);
    if (record.remoteIPAddress) {
      lines.push(`- **远程地址**：${inlineCode(`${record.remoteIPAddress}${record.remotePort ? `:${record.remotePort}` : ''}`)}`);
    }
    lines.push(`- **磁盘缓存**：${record.fromDiskCache ? '是' : '否'}；**Service Worker**：${record.fromServiceWorker ? '是' : '否'}`);
    if (Number.isFinite(Number(record.encodedDataLength))) {
      lines.push(`- **传输大小**：${formatBytes(record.encodedDataLength)}`);
    }
    if (Number.isFinite(Number(record.bodySize))) {
      lines.push(`- **正文大小**：${formatBytes(record.bodySize)}`);
    }
    if (record.pageUrl) lines.push(`- **来源页面**：${inlineCode(record.pageUrl)}`);
    if (record.initiatorType || record.initiatorUrl) {
      const initiator = [record.initiatorType, record.initiatorUrl].filter(Boolean).join(' · ');
      lines.push(`- **发起者**：${escapeMarkdownText(initiator)}`);
    }

    if (record.bodyFile) {
      const bodyPath = String(record.bodyFile);
      if (missingBodyFiles.has(bodyPath)) {
        lines.push(`- **响应正文**：原文件缺失（${inlineCode(bodyPath)}）${Number.isFinite(Number(record.bodySize)) ? `（记录大小 ${formatBytes(record.bodySize)}）` : ''}`);
      } else {
        lines.push(`- **响应正文**：[${escapeMarkdownText(bodyPath)}](${encodeURI(bodyPath)})${Number.isFinite(Number(record.bodySize)) ? `（${formatBytes(record.bodySize)}）` : ''}`);
      }
    } else if (record.bodyError) {
      lines.push(`- **响应正文**：未保存（${escapeMarkdownText(record.bodyError)}）`);
    } else if (record.bodyPreview) {
      lines.push('- **响应正文**：仅预览（完整文件未保存）');
    } else {
      lines.push('- **响应正文**：无');
    }
    if (record.bodyError && record.bodyFile) {
      lines.push(`- **正文提示**：${escapeMarkdownText(record.bodyError)}`);
    }
    if (record.failure) {
      lines.push(`- **失败信息**：${escapeMarkdownText(failureText(record))}`);
    }
    lines.push('');

    lines.push('#### 请求头');
    lines.push('');
    const requestHeaders = headerLines(record.requestHeaders);
    lines.push(requestHeaders ? codeBlock(requestHeaders, 'http') : '（无）');
    lines.push('');

    if (record.postData) {
      lines.push('#### 请求体');
      lines.push('');
      const requestBody = String(record.postData).length > REQUEST_BODY_PREVIEW_LIMIT
        ? `${String(record.postData).slice(0, REQUEST_BODY_PREVIEW_LIMIT)}\n…（Markdown 中已截断，完整内容见 network.jsonl）`
        : String(record.postData);
      lines.push(codeBlock(requestBody, languageForMime(
        Object.entries(record.requestHeaders || {}).find(([key]) => key.toLowerCase() === 'content-type')?.[1] || '',
      )));
      lines.push('');
    } else if (record.hasPostData) {
      lines.push('#### 请求体');
      lines.push('');
      lines.push('（未捕获到文本请求体，可能为流式上传或二进制数据）');
      lines.push('');
    }

    lines.push('#### 响应头');
    lines.push('');
    const responseHeaders = headerLines(record.responseHeaders);
    lines.push(responseHeaders ? codeBlock(responseHeaders, 'http') : '（无）');
    lines.push('');

    if (record.bodyPreview) {
      const previewLabel = record.bodyPreviewTruncated ? '响应正文预览（已截断）' : '响应正文预览';
      lines.push(`#### ${previewLabel}`);
      lines.push('');
      if (record.bodyFile && missingBodyFiles.has(String(record.bodyFile))) {
        lines.push(`完整响应正文文件缺失（原路径：${inlineCode(record.bodyFile)}），以下仅为记录中保存的预览。`);
      } else {
        const note = record.bodyFile
          ? `完整响应正文保存在 [${escapeMarkdownText(record.bodyFile)}](${encodeURI(record.bodyFile)})。`
          : '完整响应正文未保存。';
        lines.push(note);
      }
      lines.push('');
      lines.push(codeBlock(record.bodyPreview, languageForMime(record.mimeType)));
      lines.push('');
    } else if (record.bodyFile) {
      if (missingBodyFiles.has(String(record.bodyFile))) {
        lines.push(`> 响应正文文件缺失（原路径：${inlineCode(record.bodyFile)}），无法显示预览。`);
      } else {
        lines.push(`> 响应正文为二进制或没有可显示的文本预览，完整内容见 [${escapeMarkdownText(record.bodyFile)}](${encodeURI(record.bodyFile)})。`);
      }
      lines.push('');
    }

    sections.push(lines.join('\n').replace(/\n+$/, ''));
  }
  return sections;
}

function renderNetworkMarkdown({ session = {}, records = [], generatedAt = new Date().toISOString(), sessionDir = '' } = {}) {
  const sorted = records
    .slice()
    .sort((left, right) => String(left.ts || '').localeCompare(String(right.ts || '')) || String(left.id || '').localeCompare(String(right.id || '')))
    .map((record, index) => ({ ...record, __index: index + 1 }));

  const status = sessionStatusLabel(session.status);
  const runtime = session.runtime || {};
  const app = session.app || {};
  const appBits = [
    app.name || 'SimBrowser',
    app.version ? `v${app.version}` : '',
    runtime.chrome ? `Chromium ${runtime.chrome}` : '',
    runtime.electron ? `Electron ${runtime.electron}` : '',
  ].filter(Boolean);

  const failedCount = sorted.filter((record) => record.state === 'failed').length;
  const responseBytes = sorted.reduce((total, record) => total + (Number.isFinite(Number(record.bodySize)) ? Number(record.bodySize) : 0), 0);

  const lines = [];
  lines.push('# SimBrowser 网络请求日志');
  lines.push('');
  lines.push(`- **会话**：${inlineCode(session.id || path.basename(sessionDir) || 'unknown')}`);
  lines.push(`- **状态**：${status}`);
  lines.push(`- **开始时间**：${formatLocalDateTime(session.startedAt, false)}`);
  lines.push(`- **结束时间**：${session.endedAt ? formatLocalDateTime(session.endedAt, false) : '—'}`);
  if (session.recovery && session.recovery.dataThrough) {
    lines.push(`- **数据截至**：${formatLocalDateTime(session.recovery.dataThrough, false)}`);
  }
  lines.push(`- **应用**：${escapeMarkdownText(appBits.join(' · '))}`);
  lines.push(`- **请求总数**：${sorted.length}（失败 ${failedCount}）`);
  lines.push(`- **响应正文总量**：${formatBytes(responseBytes)}`);
  lines.push(`- **生成时间**：${formatLocalDateTime(generatedAt)}`);
  const reportLink = session.status === 'closed'
    || session.status === 'recovered'
    || (sessionDir && fs.existsSync(path.join(sessionDir, 'report.html')))
    ? ' · [report.html](report.html)'
    : '';
  lines.push(`- **原始日志**：[network.jsonl](network.jsonl) · [events.jsonl](events.jsonl)${reportLink}`);
  lines.push('');
  lines.push(`> 时间均按本机时区（${localTimeZoneLabel()}）显示。完整机器可读字段以 \`network.jsonl\` 为准；响应正文保存在 \`bodies/\`。`);
  lines.push('>');
  lines.push('> ⚠️ 请求头、请求体和响应正文可能包含 Cookie、Token、密码等敏感信息，请妥善保管本文件。');
  if (session.status === 'recording') {
    lines.push('>');
    lines.push('> 会话仍在记录中，本文件会随网络请求更新；关闭浏览器后生成最终版本。');
  }
  if (session.recovery && session.recovery.note) {
    lines.push('>');
    lines.push(`> ♻️ **恢复说明**：${escapeMarkdownText(session.recovery.note)}`);
  }
  lines.push('');
  const missingBodyFiles = missingBodyFilesFor(sorted, sessionDir);

  lines.push('## 请求概览');
  lines.push('');
  if (!sorted.length) {
    lines.push('> 本次会话尚未记录到网络请求。');
    lines.push('');
  } else {
    lines.push(buildSummaryTable(sorted));
    lines.push('');
    lines.push('## 请求明细');
    lines.push('');
    lines.push(detailSections(sorted, missingBodyFiles).join('\n\n'));
    lines.push('');
  }

  lines.push('---');
  lines.push('');
  lines.push(`*由 SimBrowser 自动生成 · ${formatLocalDateTime(generatedAt)}*`);
  lines.push('');
  return lines.join('\n').replace(/\n+$/, '\n');
}

async function generateNetworkMarkdown({ sessionDir, generatedAt = new Date().toISOString() } = {}) {
  if (!sessionDir) throw new Error('sessionDir is required');
  const session = await readJsonFile(path.join(sessionDir, 'session.json'), {
    id: path.basename(sessionDir),
    status: 'closed',
    startedAt: null,
    endedAt: null,
  });
  const records = await readJsonl(path.join(sessionDir, 'network.jsonl'));
  const markdown = renderNetworkMarkdown({ session, records, generatedAt, sessionDir });
  const outputPath = path.join(sessionDir, 'network.md');
  await fs.promises.writeFile(outputPath, markdown, 'utf8');
  return outputPath;
}

module.exports = {
  generateNetworkMarkdown,
  renderNetworkMarkdown,
  escapeMarkdownText,
  escapeTableCell,
  inlineCode,
  fenceFor,
  codeBlock,
  formatDuration,
  formatBytes,
};
