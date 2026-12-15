'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const TEST_SECRET = 's3cr3t-密码-2026';
const TEST_SECRET_LENGTH = TEST_SECRET.length;
const TEST_PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>SimBrowser 冒烟测试页</title>
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%232563eb'/%3E%3Ccircle cx='16' cy='16' r='7' fill='white'/%3E%3C/svg%3E">
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      color: #17263e;
      background:
        radial-gradient(800px 260px at 90% -10%, rgba(37, 99, 235, .16), transparent 65%),
        linear-gradient(145deg, #f7f9fc 0%, #eaf1fa 100%);
      font-family: "Segoe UI", "Microsoft YaHei UI", "PingFang SC", sans-serif;
    }
    .wrap { max-width: 820px; margin: 0 auto; padding: 46px 36px 40px; }
    .badge {
      display: inline-flex; align-items: center; gap: 7px; padding: 4px 10px;
      border: 1px solid rgba(37, 99, 235, .16); border-radius: 999px;
      background: rgba(255, 255, 255, .65); color: #1d4ed8;
      font-size: 10px; font-weight: 750; letter-spacing: .14em;
    }
    .badge::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: #22c55e; }
    h1 { margin: 18px 0 8px; font-size: 34px; line-height: 1.25; letter-spacing: -.03em; }
    .lead { margin: 0 0 26px; color: #62748b; font-size: 14px; line-height: 1.7; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 16px; }
    .card {
      padding: 18px 20px; border: 1px solid #dce5f0; border-radius: 16px;
      background: rgba(255, 255, 255, .88); box-shadow: 0 12px 30px rgba(21, 42, 76, .06);
    }
    .card .label { color: #7f90a5; font-size: 11px; font-weight: 650; letter-spacing: .05em; }
    .card strong { display: block; margin-top: 8px; color: #1c3150; font-size: 15px; font-weight: 650; line-height: 1.45; }
    .form-card { margin-bottom: 16px; }
    .form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
    label { display: block; margin-bottom: 6px; color: #526780; font-size: 11px; font-weight: 650; }
    input {
      width: 100%; height: 40px; padding: 0 12px; border: 1px solid #d5e0ed; border-radius: 9px;
      outline: none; background: #fff; color: #1d2e47; font: inherit; font-size: 13px;
    }
    input:focus { border-color: #6f9bf5; box-shadow: 0 0 0 3px rgba(37, 99, 235, .12); }
    .hint { margin: 10px 0 0; color: #8191a5; font-size: 11px; }
    button {
      height: 42px; padding: 0 20px; border: 0; border-radius: 10px;
      background: linear-gradient(135deg, #2563eb, #1d4ed8); color: #fff;
      font: inherit; font-size: 13px; font-weight: 650; cursor: pointer;
      box-shadow: 0 10px 20px rgba(37, 99, 235, .22);
    }
    button:hover { filter: brightness(1.04); }
    .foot { margin-top: 20px; color: #8a99ad; font-size: 11px; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="badge">LOCAL AUDIT FIXTURE</div>
    <h1>SimBrowser 冒烟测试页</h1>
    <p class="lead">这个本地页面用于验证点击、输入和网络响应捕获。所有交互与请求只会保存在本机 logs 目录。</p>

    <div class="grid">
      <div class="card">
        <div class="label">初始 GET 请求</div>
        <strong id="load-status">加载中…</strong>
      </div>
      <div class="card">
        <div class="label">按钮 POST 请求</div>
        <strong id="click-state">尚未点击</strong>
      </div>
    </div>

    <section class="card form-card">
      <div class="form-row">
        <div>
          <label for="name">姓名</label>
          <input id="name" name="name" autocomplete="off" placeholder="输入一个姓名">
        </div>
        <div>
          <label for="secret">密码</label>
          <input id="secret" name="password" type="password" autocomplete="new-password" placeholder="输入一个测试密码">
        </div>
      </div>
      <p class="hint" id="secret-state">密码长度：0（密码内容不会写入交互日志）</p>
    </section>

    <button id="order-btn" type="button">提交测试订单</button>
    <p class="foot">SimBrowser smoke fixture · 本页不加载任何外部资源</p>
  </div>

  <script>
    (() => {
      const loadStatus = document.getElementById('load-status');
      const clickState = document.getElementById('click-state');
      const secret = document.getElementById('secret');
      const secretState = document.getElementById('secret-state');

      console.log('sim-smoke: page ready');

      fetch('/api/hello?source=load', { headers: { 'X-Smoke-Client': 'SimBrowser' } })
        .then((response) => {
          if (!response.ok) throw new Error('HTTP ' + response.status);
          return response.json();
        })
        .then((data) => {
          loadStatus.textContent = data.message;
          window.__initialFetchDone = true;
        })
        .catch((error) => {
          loadStatus.textContent = '加载失败：' + error.message;
          window.__initialFetchDone = 'error';
        });

      document.getElementById('order-btn').addEventListener('click', async () => {
        clickState.textContent = '提交中…';
        try {
          const response = await fetch('/api/order', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Smoke-Client': 'SimBrowser' },
            body: JSON.stringify({ item: 'smoke-test', qty: 2 }),
          });
          if (!response.ok) throw new Error('HTTP ' + response.status);
          const data = await response.json();
          clickState.textContent = '提交成功 · ' + data.orderId;
          window.__orderDone = true;
        } catch (error) {
          clickState.textContent = '提交失败：' + error.message;
          window.__orderDone = 'error';
        }
      });

      secret.addEventListener('input', () => {
        secretState.textContent = '密码长度：' + secret.value.length + '（密码内容不会写入交互日志）';
        window.__secretLength = secret.value.length;
      });
    })();
  </script>
</body>
</html>`;

function jsonResponse(response, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Smoke-Test': 'SimBrowser',
    ...extraHeaders,
  });
  response.end(payload);
}

function startFixtureServer() {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/') {
      const html = TEST_PAGE;
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html),
        'Cache-Control': 'no-store',
        'X-Smoke-Test': 'SimBrowser',
      });
      response.end(html);
      return;
    }
    if (url.pathname === '/api/hello') {
      setTimeout(() => {
        jsonResponse(response, 200, {
          message: '问候已收到 · hello from local fixture',
          source: url.searchParams.get('source') || '',
          timestamp: new Date().toISOString(),
        });
      }, 40);
      return;
    }
    if (url.pathname === '/api/order' && request.method === 'POST') {
      const chunks = [];
      request.on('data', (chunk) => chunks.push(chunk));
      request.on('end', () => {
        let received = null;
        try {
          received = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          received = null;
        }
        setTimeout(() => {
          jsonResponse(response, 201, {
            ok: true,
            orderId: 'ORD-2026-001',
            item: received?.item || null,
            qty: received?.qty || null,
            handledAt: new Date().toISOString(),
          });
        }, 80);
      });
      return;
    }
    jsonResponse(response, 404, { ok: false, error: 'not found', path: url.pathname });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, port: address.port });
    });
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitFor(executor, timeoutMs, intervalMs, label) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;

    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(deadline);
      if (error) reject(error);
      else resolve(value);
    };

    // The deadline is independent of the executor: executeJavaScript can stay
    // pending indefinitely if a renderer/frame is torn down mid-evaluation.
    const deadline = setTimeout(() => {
      finish(new Error(`${label} 超时（${timeoutMs}ms）`));
    }, timeoutMs);

    const tick = async () => {
      if (settled) return;
      try {
        const value = await executor();
        if (settled) return;
        if (value) {
          finish(null, value);
          return;
        }
      } catch {
        // The page may still be navigating; retry until the deadline.
      }
      if (!settled) timer = setTimeout(tick, intervalMs);
    };
    void tick();
  });
}

function waitForMainFrameLoad(webContents, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const onFinish = () => {
      cleanup();
      resolve();
    };
    const onFail = (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      cleanup();
      reject(new Error(`页面加载失败：${errorDescription} (${errorCode}) ${validatedURL}`));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('页面加载超时'));
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      webContents.removeListener('did-finish-load', onFinish);
      webContents.removeListener('did-fail-load', onFail);
    };
    webContents.once('did-finish-load', onFinish);
    webContents.on('did-fail-load', onFail);
  });
}

async function getClickPoint(webContents, selector) {
  const point = await webContents.executeJavaScript(`(async () => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node) return null;
    node.scrollIntoView({ block: 'center', inline: 'center' });
    // Use a timer rather than requestAnimationFrame: rAF can be suspended for
    // occluded windows, while timers still let layout settle.
    await new Promise((resolve) => setTimeout(resolve, 80));
    const rect = node.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    };
  })()`);
  if (!point) throw new Error(`找不到测试元素 ${selector}`);
  return point;
}

async function dispatchMouseClick(webContents, x, y) {
  const debuggerApi = webContents.debugger;
  await debuggerApi.sendCommand('Input.dispatchMouseEvent', {
    type: 'mouseMoved', x, y, button: 'none', buttons: 0,
  });
  await debuggerApi.sendCommand('Input.dispatchMouseEvent', {
    type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1,
  });
  await debuggerApi.sendCommand('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1,
  });
}

async function writeResult(resultPath, result) {
  try {
    fs.mkdirSync(path.dirname(resultPath), { recursive: true });
    fs.writeFileSync(resultPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  } catch (error) {
    console.error('[smoke] cannot write result file:', error);
  }
}

async function runSmokeTest({ app, controller, logger }) {
  const resultPath = process.env.SIM_BROWSER_SMOKE_RESULT
    || path.join(app.getPath('userData'), 'smoke-result.json');
  const startedAt = Date.now();
  const result = {
    ok: false,
    startedAt: new Date(startedAt).toISOString(),
    durationMs: 0,
    checks: {},
    error: null,
  };
  let finished = false;
  let fixture = null;

  const finish = async (patch = {}) => {
    if (finished) return;
    finished = true;
    Object.assign(result, patch);
    result.durationMs = Date.now() - startedAt;
    result.finishedAt = new Date().toISOString();
    if (fixture) {
      try {
        fixture.server.closeAllConnections?.();
        await new Promise((resolve) => fixture.server.close(resolve));
      } catch {
        // Ignore fixture shutdown errors.
      }
    }
    await writeResult(resultPath, result);
    console.log(`[smoke] ${result.ok ? 'PASS' : 'FAIL'} ${JSON.stringify(result)}`);
    app.quit();
  };

  const failsafe = setTimeout(() => {
    void finish({ ok: false, error: '冒烟测试总超时（60s）' });
  }, 60000);

  try {
    fixture = await startFixtureServer();
    const pageUrl = `http://127.0.0.1:${fixture.port}/`;
    result.pageUrl = pageUrl;

    const waitForTab = waitFor(() => controller.activeTabId && controller.tabs.get(controller.activeTabId), 5000, 50, '等待标签页');
    const tab = await waitForTab;
    const webContents = tab.webContents;
    if (controller.window?.isMinimized()) controller.window.restore();
    controller.window?.show();
    controller.window?.focus();
    webContents.focus();

    const loaded = waitForMainFrameLoad(webContents, 20000);
    const navigation = controller.navigateTab(tab.id, pageUrl);
    if (!navigation.ok) throw new Error(navigation.error || '导航失败');
    await loaded;
    result.pageLoaded = true;

    await waitFor(
      () => webContents.executeJavaScript('window.__initialFetchDone === true'),
      10000,
      100,
      '等待初始 GET 请求',
    );

    // Chromium drops CDP-injected mouse presses while its window is occluded
    // (common when tests run from a background terminal). Emulating page
    // focus makes the same trusted Input domain events work deterministically.
    await webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await delay(200);

    const buttonPoint = await getClickPoint(webContents, '#order-btn');
    await dispatchMouseClick(webContents, buttonPoint.x, buttonPoint.y);
    await waitFor(
      () => webContents.executeJavaScript('window.__orderDone === true'),
      10000,
      100,
      '等待按钮 POST 请求',
    );

    const namePoint = await getClickPoint(webContents, '#name');
    await dispatchMouseClick(webContents, namePoint.x, namePoint.y);
    await waitFor(
      () => webContents.executeJavaScript("document.activeElement && document.activeElement.id === 'name'"),
      3000,
      50,
      '等待姓名输入框聚焦',
    );
    await webContents.debugger.sendCommand('Input.insertText', { text: 'Alice' });
    await waitFor(
      () => webContents.executeJavaScript("document.querySelector('#name').value === 'Alice'"),
      4000,
      80,
      '等待姓名输入',
    );
    console.log('[smoke] name input captured');

    const secretPoint = await getClickPoint(webContents, '#secret');
    await dispatchMouseClick(webContents, secretPoint.x, secretPoint.y);
    await waitFor(
      () => webContents.executeJavaScript("document.activeElement && document.activeElement.id === 'secret'"),
      3000,
      50,
      '等待密码输入框聚焦',
    );
    await webContents.debugger.sendCommand('Input.insertText', { text: TEST_SECRET });
    await waitFor(
      () => webContents.executeJavaScript(`window.__secretLength === ${TEST_SECRET_LENGTH}`),
      4000,
      80,
      '等待密码输入',
    );
    console.log('[smoke] password input captured');

    // Give the click screenshots, page snapshot, response body fetches and
    // report-relevant events time to finish.
    await delay(1700);

    const stats = logger.getStats();
    const events = logger.recentEvents.slice();
    const network = logger.recentNetwork.slice();
    const clickEvent = events.find((event) => event.type === 'click' && event.data?.target?.id === 'order-btn');
    const nameEvent = events.find((event) => event.type === 'input' && event.data?.target?.id === 'name');
    const passwordEvent = events.find((event) => event.type === 'input' && event.data?.target?.id === 'secret');
    const passwordLeaked = JSON.stringify(events).includes(TEST_SECRET);
    const helloRequest = network.find((record) => record.url.includes('/api/hello') && record.status === 200);
    const orderRequest = network.find((record) => record.url.endsWith('/api/order') && record.method === 'POST');
    const pageScreenshot = events.find((event) => event.type === 'screenshot' && event.data?.kind === 'page');
    const clickScreenshot = events.find((event) => event.type === 'screenshot' && event.data?.kind === 'click');
    const consoleEvent = events.find((event) => event.type === 'console' && String(event.data?.text || '').includes('sim-smoke'));

    // Verify the embedded review panel against the real captured data by
    // switching tabs and expanding row details in the shell renderer.
    let uiNetworkRows = -1;
    let uiEventRows = -1;
    let uiEventDetail = false;
    let uiNetworkDetail = false;
    const shellContents = controller.window.webContents;
    await shellContents.executeJavaScript("document.getElementById('networkTabBtn').click(); true");
    await delay(150);
    uiNetworkRows = await shellContents.executeJavaScript("document.querySelectorAll('#panelList .pl-item').length");
    await shellContents.executeJavaScript("(() => { const row = document.querySelector('#panelList .pl-item'); if (row) row.querySelector('summary').click(); })()");
    await delay(120);
    uiNetworkDetail = await shellContents.executeJavaScript("Boolean(document.querySelector('#panelList .pl-detail'))");
    await shellContents.executeJavaScript("document.getElementById('eventsTabBtn').click(); true");
    await delay(150);
    uiEventRows = await shellContents.executeJavaScript("document.querySelectorAll('#panelList .pl-item').length");
    await shellContents.executeJavaScript("(() => { const row = document.querySelector('#panelList .pl-item'); if (row) row.querySelector('summary').click(); })()");
    await delay(120);
    uiEventDetail = await shellContents.executeJavaScript("Boolean(document.querySelector('#panelList .pl-detail'))");
    const footerInfo = await shellContents.executeJavaScript(`(() => {
      const footer = document.querySelector('.panel-footer');
      const buttons = [...footer.querySelectorAll('.footer-button')];
      return {
        count: buttons.length,
        overflow: buttons.some((button) => button.scrollWidth > button.clientWidth + 1),
        footerOverflow: footer.scrollWidth > footer.clientWidth + 1,
        labels: buttons.map((button) => button.textContent.trim()),
      };
    })()`);
    const uiFooterOk = footerInfo.count === 3
      && footerInfo.overflow === false
      && footerInfo.footerOverflow === false
      && footerInfo.labels.some((label) => label.includes('网络 MD'));

    result.tabId = tab.id;
    result.pageTitle = webContents.getTitle();
    result.sessionDir = logger.sessionDir;
    result.checks = {
      pageLoaded: result.pageLoaded === true,
      clickCaptured: Boolean(clickEvent && clickEvent.data.isTrusted === true),
      clickTargetCorrect: Boolean(clickEvent && clickEvent.data.target?.id === 'order-btn'),
      nameInputCaptured: Boolean(nameEvent && nameEvent.data.value === 'Alice'),
      passwordInputCapturedMasked: Boolean(
        passwordEvent
        && passwordEvent.data.valueMasked === true
        && passwordEvent.data.value === undefined
        && passwordEvent.data.target?.value === undefined
        && passwordEvent.data.valueLength === undefined
      ),
      passwordNotInEventLog: passwordLeaked === false,
      networkRequestCaptured: Boolean(helloRequest),
      postRequestCaptured: Boolean(orderRequest),
      responseBodySaved: Boolean(helloRequest && helloRequest.bodyFile && helloRequest.bodyPreview.includes('问候已收到')),
      postBodyCaptured: Boolean(orderRequest && orderRequest.postData && orderRequest.postData.includes('smoke-test')),
      pageScreenshotSaved: Boolean(pageScreenshot && pageScreenshot.data.file),
      clickScreenshotSaved: Boolean(clickScreenshot && clickScreenshot.data.file),
      consoleCaptured: Boolean(consoleEvent),
      reviewPanelUi: uiNetworkRows === network.length
        && uiEventRows === events.length
        && uiNetworkDetail === true
        && uiEventDetail === true
        && uiFooterOk === true,
      stats: stats.clicks >= 3 && stats.inputs >= 2 && stats.network >= 3 && stats.screenshots >= 2,
    };
    Object.assign(result, {
      stats: {
        events: stats.events,
        clicks: stats.clicks,
        inputs: stats.inputs,
        navigations: stats.navigations,
        network: stats.network,
        failedRequests: stats.failedRequests,
        console: stats.console,
        screenshots: stats.screenshots,
        errors: stats.errors,
      },
      networkCount: network.length,
      eventCount: events.length,
      ui: {
        networkRows: uiNetworkRows,
        eventRows: uiEventRows,
        networkDetailExpanded: uiNetworkDetail,
        eventDetailExpanded: uiEventDetail,
        footer: footerInfo,
      },
    });
    const checks = Object.values(result.checks);
    result.ok = checks.every(Boolean);
    if (!result.ok) {
      result.error = '部分冒烟测试断言未通过';
      console.error('[smoke] checks:', JSON.stringify(result.checks));
    }
  } catch (error) {
    result.error = error?.stack || error?.message || String(error);
    console.error('[smoke] exception:', error);
  } finally {
    clearTimeout(failsafe);
    await finish();
  }
}

module.exports = { runSmokeTest, TEST_SECRET };
