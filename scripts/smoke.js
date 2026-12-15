'use strict';

/*
 * End-to-end smoke test: launches the real Electron application against a
 * local fixture page, drives it with Chrome DevTools Protocol input events,
 * then checks the resulting logs, response bodies, screenshots and report.
 *
 * Usage:
 *   npm run smoke
 *   node scripts/smoke.js --keep    (keep the temporary artifacts)
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TEST_SECRET } = require('../src/main/smoke');

const projectRoot = path.join(__dirname, '..');
const keepArtifacts = process.argv.includes('--keep');
const electronPath = require('electron');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-browser-smoke-'));
const logsRoot = path.join(tempRoot, 'logs');
const userData = path.join(tempRoot, 'user-data');
const resultPath = path.join(tempRoot, 'smoke-result.json');

let child = null;

function fail(message, details) {
  console.error(`\n[smoke-test] FAIL: ${message}`);
  if (details) console.error(details);
  if (keepArtifacts) console.error(`[smoke-test] artifacts kept at: ${tempRoot}`);
  else fs.rmSync(tempRoot, { recursive: true, force: true });
  process.exitCode = 1;
}

function finishSuccess(message) {
  console.log(`\n[smoke-test] PASS: ${message}`);
  if (keepArtifacts) {
    console.log(`[smoke-test] artifacts kept at: ${tempRoot}`);
    process.exitCode = 0;
    return;
  }
  fs.rmSync(tempRoot, { recursive: true, force: true });
  process.exitCode = 0;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function readJsonl(filePath) {
  const records = [];
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    records.push(JSON.parse(line));
  }
  return records;
}

function headerValue(headers, name) {
  if (!headers || typeof headers !== 'object') return undefined;
  const lower = String(name).toLowerCase();
  const key = Object.keys(headers).find((item) => item.toLowerCase() === lower);
  return key === undefined ? undefined : headers[key];
}

function collectFiles(directory, out = []) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) collectFiles(fullPath, out);
    else if (entry.isFile()) out.push(fullPath);
  }
  return out;
}

function waitForExit(proc, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill(); } catch { /* Ignore. */ }
      resolve({ timedOut: true, code: null, signal: null });
    }, timeoutMs);
    proc.once('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ timedOut: false, code, signal });
    });
  });
}

async function main() {
  const env = {
    ...process.env,
    SIM_BROWSER_SMOKE: '1',
    SIM_BROWSER_LOG_DIR: logsRoot,
    SIM_BROWSER_USER_DATA: userData,
    SIM_BROWSER_SMOKE_RESULT: resultPath,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';

  console.log(`[smoke-test] launching SimBrowser (artifacts: ${tempRoot})`);
  child = spawn(electronPath, ['.'], {
    cwd: projectRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: false,
  });
  child.stdout.on('data', (chunk) => process.stdout.write(`[app] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[app] ${chunk}`));
  child.on('error', (error) => {
    console.error('[smoke-test] failed to launch Electron:', error);
  });

  const exit = await waitForExit(child, 90000);
  if (exit.timedOut) {
    fail('应用在 90 秒内没有退出。');
    return;
  }
  if (!fs.existsSync(resultPath)) {
    fail(`应用未写出冒烟测试结果文件（exit=${exit.code}, signal=${exit.signal}）。`);
    return;
  }

  const result = readJson(resultPath);
  if (!result.ok) {
    fail('应用内冒烟测试断言失败。', JSON.stringify(result, null, 2));
    return;
  }
  if (result.checks?.reviewPanelUi !== true) {
    fail('应用内审查面板 UI 检查未通过。', JSON.stringify(result.ui || null, null, 2));
    return;
  }

  const sessionDirs = fs.existsSync(logsRoot)
    ? fs.readdirSync(logsRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(logsRoot, entry.name))
    : [];
  if (sessionDirs.length !== 1) {
    fail(`预期 logs 目录下只有 1 个会话目录，实际为 ${sessionDirs.length} 个。`);
    return;
  }
  const sessionDir = sessionDirs[0];
  const requiredFiles = ['session.json', 'summary.json', 'events.jsonl', 'network.jsonl', 'network.md', 'report.html', 'bodies', 'screenshots'];
  for (const name of requiredFiles) {
    if (!fs.existsSync(path.join(sessionDir, name))) {
      fail(`会话目录缺少 ${name}。`);
      return;
    }
  }

  const session = readJson(path.join(sessionDir, 'session.json'));
  const summary = readJson(path.join(sessionDir, 'summary.json'));
  const events = readJsonl(path.join(sessionDir, 'events.jsonl'));
  const network = readJsonl(path.join(sessionDir, 'network.jsonl'));
  const networkMarkdown = fs.readFileSync(path.join(sessionDir, 'network.md'), 'utf8');
  const report = fs.readFileSync(path.join(sessionDir, 'report.html'), 'utf8');

  const errors = [];
  const expect = (condition, message) => {
    if (!condition) errors.push(message);
  };

  expect(session.status === 'closed', 'session.json 的 status 应为 closed');
  expect(summary.status === 'closed', 'summary.json 的 status 应为 closed');
  expect(session.runtime && /^\d+\./.test(session.runtime.chrome || ''), 'session.json 应记录 Chromium 版本');
  expect(session.runtime && /^\d+\./.test(session.runtime.electron || ''), 'session.json 应记录 Electron 版本');
  expect(session.capture && Array.isArray(session.capture.userActions?.events), 'session.json 应记录捕获配置');
  expect(session.capture?.userActions?.passwordFieldValues === 'masked', 'session.json 应声明密码字段脱敏');
  expect(session.files?.networkMarkdown === 'network.md', 'session.json 应记录 network.md');
  expect(summary.files?.networkMarkdown === 'network.md', 'summary.json 应记录 network.md');
  expect(summary.stats.events === events.length, 'summary.stats.events 应等于事件条数');
  expect(summary.stats.network === network.length, 'summary.stats.network 应等于网络请求条数');
  expect(events.length > 10, '事件日志数量过少');
  expect(network.length >= 3, '网络请求数量过少');

  const clickEvent = events.find((event) => event.type === 'click' && event.data?.target?.id === 'order-btn');
  expect(Boolean(clickEvent), '缺少 #order-btn 的点击事件');
  expect(Boolean(clickEvent && clickEvent.data.isTrusted === true), '点击事件应标记 isTrusted=true');
  expect(Boolean(clickEvent && clickEvent.data.selector === '#order-btn'), '点击事件应包含选择器 #order-btn');
  expect(Boolean(events.find((event) => event.type === 'click' && event.data?.target?.id === 'name')), '缺少姓名输入框点击事件');
  expect(Boolean(events.find((event) => event.type === 'click' && event.data?.target?.id === 'secret')), '缺少密码输入框点击事件');

  const nameEvent = events.find((event) => event.type === 'input' && event.data?.target?.id === 'name');
  expect(Boolean(nameEvent && nameEvent.data.value === 'Alice'), '缺少姓名字段输入事件（Alice）');
  const passwordEvent = events.find((event) => event.type === 'input' && event.data?.target?.id === 'secret');
  expect(Boolean(passwordEvent && passwordEvent.data.valueMasked === true), '密码输入事件应声明 valueMasked=true');
  expect(Boolean(passwordEvent && passwordEvent.data.value === undefined), '密码输入事件不应包含 value');
  expect(Boolean(passwordEvent && passwordEvent.data.target && passwordEvent.data.target.value === undefined), '密码事件的 target 不应包含 value');
  expect(Boolean(passwordEvent && passwordEvent.data.valueLength === undefined), '密码输入事件不应包含 valueLength');

  const consoleEvent = events.find((event) => event.type === 'console' && String(event.data?.text || '').includes('sim-smoke'));
  expect(Boolean(consoleEvent), '缺少 console.log 事件');
  const pageLoad = events.find((event) => event.type === 'page-load');
  expect(Boolean(pageLoad), '缺少 page-load 事件');
  const navigation = events.find((event) => event.type === 'navigation' && event.data?.inPage === false);
  expect(Boolean(navigation), '缺少主导航事件');
  const addressEvent = events.find((event) => event.type === 'address');
  expect(Boolean(addressEvent && addressEvent.data.resolved?.startsWith('http://127.0.0.1:')), '缺少地址栏事件');
  const clickShots = events.filter((event) => event.type === 'screenshot' && event.data?.kind === 'click');
  const pageShots = events.filter((event) => event.type === 'screenshot' && event.data?.kind === 'page');
  expect(clickShots.length >= 3, '点击快照数量不足 3 张');
  expect(pageShots.length >= 1, '缺少页面加载快照');

  for (const event of events.filter((item) => item.type === 'screenshot')) {
    const file = path.join(sessionDir, event.data.file);
    expect(fs.existsSync(file) && fs.statSync(file).size > 1000, `快照文件无效：${event.data.file}`);
  }

  const documentRequest = network.find((record) => record.method === 'GET' && record.url === result.pageUrl);
  expect(Boolean(documentRequest && documentRequest.status === 200), '缺少文档请求（200）');
  expect(Boolean(documentRequest && documentRequest.bodyFile && fs.existsSync(path.join(sessionDir, documentRequest.bodyFile))), '文档响应正文未保存');
  expect(String(headerValue(documentRequest && documentRequest.responseHeaders, 'content-type') || '').includes('text/html'), '缺少或错误的文档 Content-Type 响应头');
  expect(Boolean(documentRequest && headerValue(documentRequest.responseHeaders, 'x-smoke-test') === 'SimBrowser'), '缺少自定义响应头 X-Smoke-Test');
  expect(Boolean(documentRequest && headerValue(documentRequest.requestHeaders, 'user-agent')), '缺少请求头 User-Agent');

  const helloRequest = network.find((record) => record.url.includes('/api/hello') && record.status === 200);
  expect(Boolean(helloRequest), '缺少 /api/hello 请求（200）');
  expect(Boolean(helloRequest && helloRequest.bodyFile && fs.existsSync(path.join(sessionDir, helloRequest.bodyFile))), '/api/hello 正文未保存');
  expect(Boolean(helloRequest && String(helloRequest.bodyPreview || '').includes('问候已收到')), '/api/hello 正文预览不正确');
  expect(Boolean(helloRequest && !helloRequest.failure), '/api/hello 不应有 failure');

  const orderRequest = network.find((record) => record.url.endsWith('/api/order') && record.method === 'POST');
  expect(Boolean(orderRequest && orderRequest.status === 201), '缺少 /api/order POST 请求（201）');
  expect(Boolean(orderRequest && String(orderRequest.postData || '').includes('smoke-test')), '/api/order 请求体未捕获');
  expect(Boolean(orderRequest && orderRequest.bodyFile && fs.existsSync(path.join(sessionDir, orderRequest.bodyFile))), '/api/order 正文未保存');
  expect(Boolean(orderRequest && String(orderRequest.bodyPreview || '').includes('ORD-2026-001')), '/api/order 响应正文预览不正确');

  const networkBodyFiles = network.filter((record) => record.bodyFile).map((record) => path.join(sessionDir, record.bodyFile));
  expect(networkBodyFiles.length >= 3, '保存的响应正文文件少于 3 个');
  for (const file of networkBodyFiles) {
    expect(fs.existsSync(file) && fs.statSync(file).size > 0, `响应正文文件无效：${file}`);
  }

  expect(networkMarkdown.includes('# SimBrowser 网络请求日志'), 'network.md 缺少标题');
  expect(networkMarkdown.includes(`- **会话**：\`${session.id}\``), 'network.md 未包含会话 ID');
  expect(networkMarkdown.includes('## 请求概览'), 'network.md 缺少请求概览');
  expect(networkMarkdown.includes('## 请求明细'), 'network.md 缺少请求明细');
  expect(networkMarkdown.includes('POST') && networkMarkdown.includes('/api/order'), 'network.md 未包含 POST /api/order');
  expect(networkMarkdown.includes('201'), 'network.md 未包含 201 状态');
  expect(networkMarkdown.includes('smoke-test'), 'network.md 未包含请求体内容');
  expect(networkMarkdown.includes('ORD-2026-001'), 'network.md 未包含响应正文预览');
  expect(networkMarkdown.includes('bodies/net-'), 'network.md 未链接响应正文文件');
  expect(networkMarkdown.includes('Content-Type: application/json'), 'network.md 未包含请求/响应头');
  const markdownTableRows = (networkMarkdown.match(/^\| \d+ \|/gm) || []).length;
  const markdownDetailSections = (networkMarkdown.match(/^### \d+\. /gm) || []).length;
  expect(markdownTableRows === network.length, `network.md 概览行数 ${markdownTableRows} 与网络请求数 ${network.length} 不一致`);
  expect(markdownDetailSections === network.length, `network.md 明细段数 ${markdownDetailSections} 与网络请求数 ${network.length} 不一致`);
  expect(networkMarkdown.includes('时间均按本机时区'), 'network.md 缺少时区说明');
  expect(networkMarkdown.includes('请求头、请求体和响应正文可能包含'), 'network.md 缺少敏感信息提示');
  expect(networkMarkdown.includes('- **状态**：已结束'), 'network.md 定稿状态应为已结束');
  expect(networkMarkdown.includes('[report.html](report.html)'), 'network.md 应链接 report.html');
  expect((networkMarkdown.match(/^## \d+\. /gm) || []).length === 0, 'network.md 请求明细标题不应使用二级标题');
  expect((networkMarkdown.match(/^### \d+\. /gm) || []).length === network.length, 'network.md 请求明细应使用三级标题');

  const files = collectFiles(sessionDir);
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    const content = fs.readFileSync(file);
    if (content.includes(Buffer.from(TEST_SECRET, 'utf8'))) {
      errors.push(`测试密码出现在日志文件中：${path.relative(sessionDir, file)}`);
    }
  }
  expect(!summary.stats.errors || summary.stats.errors === 0, '冒烟测试不应产生错误事件');

  expect(report.includes(session.id), 'report.html 未包含会话 ID');
  expect(report.includes('window.__REPORT_DATA__'), 'report.html 数据结构不完整');
  expect(report.includes('/api/order'), 'report.html 未包含网络请求');
  expect(report.includes('order-btn'), 'report.html 未包含点击目标');
  expect(report.includes('screenshots/'), 'report.html 未引用快照文件');
  expect(report.includes('href="network.md"'), 'report.html 未链接 network.md');

  if (errors.length) {
    fail(`日志校验失败：\n - ${errors.join('\n - ')}`, `sessionDir=${sessionDir}`);
    return;
  }

  finishSuccess(
    `点击 ${summary.stats.clicks} 次、输入 ${summary.stats.inputs} 次、网络请求 ${summary.stats.network} 个、快照 ${summary.stats.screenshots} 张；响应正文、network.md 与 HTML 报告均通过校验。`,
  );
}

main().catch((error) => {
  fail(`测试脚本异常：${error?.stack || error}`);
  if (child && child.exitCode === null) {
    try { child.kill(); } catch { /* Ignore. */ }
  }
});
