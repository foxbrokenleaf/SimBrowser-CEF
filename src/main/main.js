'use strict';

// Electron shows renderer security warnings for any page without a CSP. They
// are noise in an audit log (and would be recorded as browser log entries), so
// suppress them in this local browser UI.
process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';

const { app, Menu, dialog } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SessionLogger } = require('./session-logger');
const { BrowserController, ALLOWED_PERMISSIONS } = require('./browser-controller');
const {
  MAX_SAVED_BODY_BYTES,
  MAX_POST_DATA_SIZE,
  NETWORK_BUFFER_PER_RESOURCE,
  NETWORK_BUFFER_TOTAL,
} = require('./network-recorder');

const APP_NAME = 'SimBrowser';

app.setName(APP_NAME);
if (process.env.SIM_BROWSER_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.SIM_BROWSER_USER_DATA));
}

let logger = null;
let controller = null;
let finalized = false;
let finalizing = false;
let quitHandlersRegistered = false;

function resolveLogsRoot() {
  if (process.env.SIM_BROWSER_LOG_DIR) return path.resolve(process.env.SIM_BROWSER_LOG_DIR);
  if (app.isPackaged) {
    const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
    return path.join(portableDir || path.dirname(process.execPath), 'logs');
  }
  return path.join(app.getAppPath(), 'logs');
}

function buildAppInfo(logsRoot) {
  return {
    app: {
      name: APP_NAME,
      version: app.getVersion(),
      packaged: app.isPackaged,
    },
    runtime: {
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      v8: process.versions.v8,
      platform: process.platform,
      arch: process.arch,
    },
    environment: {
      osRelease: os.release(),
      locale: app.getLocale(),
      logsRoot,
      userData: app.getPath('userData'),
    },
  };
}

function buildCaptureConfig() {
  return {
    userActions: {
      events: [
        'click', 'dblclick', 'auxclick', 'contextmenu',
        'input', 'change', 'submit', 'focusin', 'keydown', 'scroll', 'copy', 'cut', 'paste',
      ],
      geometry: true,
      elementSelector: true,
      targetMetadata: true,
      iframeFrames: true,
      passwordFieldValues: 'masked',
      hiddenFieldValues: 'masked',
    },
    network: {
      engine: 'Chrome DevTools Protocol 1.3',
      requestsAndResponses: true,
      headers: true,
      requestBodies: true,
      responseBodies: true,
      webSockets: true,
      maxResourceBufferBytes: NETWORK_BUFFER_PER_RESOURCE,
      maxTotalBufferBytes: NETWORK_BUFFER_TOTAL,
      maxPostDataBytes: MAX_POST_DATA_SIZE,
      maxSavedBodyBytes: MAX_SAVED_BODY_BYTES,
    },
    console: {
      runtimeConsole: true,
      uncaughtExceptions: true,
      browserLogEntries: true,
    },
    permissions: {
      autoGranted: Array.from(ALLOWED_PERMISSIONS),
      otherRequests: 'denied and logged as info events',
    },
    artifacts: {
      clickScreenshots: true,
      pageLoadScreenshots: true,
      screenshotFormat: 'png',
    },
    notes: [
      '网络请求头、请求体、响应头、响应正文可能包含 Cookie、令牌、账号等敏感信息；logs 目录仅保存在本机，请妥善保管。',
      '密码、隐藏字段和常见敏感字段的值不会写入交互日志；它们的网络请求内容仍可能出现在网络日志中。',
    ],
  };
}

async function finalizeEverything() {
  if (finalized) return;
  if (finalizing) return;
  finalizing = true;
  try {
    if (controller) {
      await controller.finalize();
    } else if (logger) {
      await logger.finalize();
    }
  } catch (error) {
    console.error('[SimBrowser] finalize failed:', error);
    try {
      if (logger && logger.getStats().accepting) {
        logger.recordEvent('error', { message: `关闭时会话日志收尾失败：${error?.message || error}` });
      }
    } catch {
      // Nothing else can be done here.
    }
  } finally {
    finalized = true;
    finalizing = false;
  }
}

function registerQuitHandlers() {
  if (quitHandlersRegistered) return;
  quitHandlersRegistered = true;

  app.on('before-quit', (event) => {
    if (finalized) return;
    event.preventDefault();
    if (finalizing) return;
    void finalizeEverything().finally(() => {
      app.quit();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('second-instance', () => {
    if (!controller || !controller.window || controller.window.isDestroyed()) return;
    const win = controller.window;
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
  });
}

async function bootstrap() {
  await app.whenReady();
  Menu.setApplicationMenu(null);
  if (process.platform === 'win32') app.setAppUserModelId('com.simbrowser.app');

  const logsRoot = resolveLogsRoot();
  try {
    fs.mkdirSync(logsRoot, { recursive: true });
  } catch (error) {
    dialog.showErrorBox('SimBrowser 无法启动', `无法创建日志目录：\n${logsRoot}\n\n${error?.message || error}`);
    app.exit(1);
    return;
  }

  try {
    logger = new SessionLogger({
      logsRoot,
      appInfo: buildAppInfo(logsRoot),
      captureConfig: buildCaptureConfig(),
    });
    await logger.init();
  } catch (error) {
    dialog.showErrorBox('SimBrowser 无法启动', `日志会话初始化失败：\n${error?.message || error}`);
    app.exit(1);
    return;
  }

  try {
    controller = new BrowserController({ logger });
    await controller.init();
  } catch (error) {
    console.error('[SimBrowser] startup failed:', error);
    try {
      if (logger.getStats().accepting) {
        logger.recordEvent('error', { message: `启动失败：${error?.stack || error?.message || error}` });
      }
      await logger.generateReport();
    } catch {
      // Ignore secondary failures while reporting the startup failure.
    }
    dialog.showErrorBox('SimBrowser 启动失败', String(error?.stack || error?.message || error));
    await finalizeEverything();
    app.exit(1);
    return;
  }

  registerQuitHandlers();

  if (process.env.SIM_BROWSER_SMOKE === '1') {
    const { runSmokeTest } = require('./smoke');
    void runSmokeTest({ app, controller, logger }).catch((error) => {
      console.error('[smoke] failed:', error);
      try {
        logger.recordEvent('error', { message: `冒烟测试失败：${error?.stack || error?.message || error}` });
      } catch {
        // Ignore.
      }
      app.quit();
    });
  }

  app.on('activate', () => {
    if (controller && controller.window && !controller.window.isDestroyed()) {
      controller.window.show();
    }
  });
}

process.on('uncaughtException', (error) => {
  console.error('[SimBrowser] uncaught exception:', error);
  try {
    if (logger && logger.getStats().accepting) {
      logger.recordEvent('error', { message: `主进程未捕获异常：${error?.stack || error?.message || error}` });
    }
  } catch {
    // Ignore logging failures from the error path.
  }
});

process.on('unhandledRejection', (reason) => {
  console.error('[SimBrowser] unhandled rejection:', reason);
  try {
    if (logger && logger.getStats().accepting) {
      logger.recordEvent('error', { message: `主进程未处理的 Promise 拒绝：${reason?.stack || reason}` });
    }
  } catch {
    // Ignore logging failures from the error path.
  }
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  void bootstrap().catch((error) => {
    console.error('[SimBrowser] fatal startup error:', error);
    try {
      dialog.showErrorBox('SimBrowser 启动失败', String(error?.stack || error?.message || error));
    } catch {
      // Ignore.
    }
    app.exit(1);
  });
}
