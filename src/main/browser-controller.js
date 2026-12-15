'use strict';

const {
  BrowserWindow,
  WebContentsView,
  Menu,
  clipboard,
  shell,
  session,
  ipcMain,
} = require('electron');
const path = require('node:path');
const { NetworkRecorder } = require('./network-recorder');
const { resolveAddress, isAllowedUrl } = require('./url-utils');

const CHROME_HEIGHT = 92;
const PANEL_WIDTH = 400;
const MAX_TABS = 30;
const GUEST_PRELOAD = path.join(__dirname, '..', 'preload', 'guest-preload.js');
const SHELL_PRELOAD = path.join(__dirname, '..', 'preload', 'shell-preload.js');
const SHELL_HTML = path.join(__dirname, '..', 'renderer', 'index.html');
const PARTITION = 'persist:sim-browser';

const GUEST_EVENT_KINDS = new Set([
  'click', 'dblclick', 'auxclick', 'contextmenu',
  'input', 'change', 'submit', 'focusin', 'keydown', 'scroll', 'copy', 'cut', 'paste',
]);
const CLICK_KINDS = new Set(['click', 'dblclick', 'auxclick', 'contextmenu']);
const PAGE_FOCUS_EVENT_KINDS = new Set(['click', 'dblclick', 'auxclick', 'contextmenu']);
// Electron auto-grants every permission by default. An audit browser must not
// silently hand out camera, microphone, location, notification or device access
// to arbitrary pages, so only harmless/expected UI permissions are allowed.
const ALLOWED_PERMISSIONS = new Set([
  'fullscreen',
  'automatic-fullscreen',
  'clipboard-sanitized-write',
  'persistent-storage',
  'mediaKeySystem',
]);
const CLICKABLE_PROTOCOLS = new Set(['http:', 'https:', 'file:', 'about:']);

function safePageTitle(tab) {
  return tab && typeof tab.title === 'string' ? tab.title : '';
}

function clipText(value, max) {
  const text = String(value || '');
  return text.length > max ? text.slice(0, max) : text;
}

class BrowserController {
  constructor({ logger }) {
    this.logger = logger;
    this.window = null;
    this.browserSession = null;
    this.tabs = new Map();
    this.tabsByWebContentsId = new Map();
    this.tabOrder = [];
    this.activeTabId = null;
    this.tabSeq = 0;
    this.panelOpen = true;
    this.panelWidth = PANEL_WIDTH;
    this.shuttingDown = false;
    this.finalizePromise = null;
    this.stateTimer = null;
    this.unsubscribeLog = null;
    this.ipcRegistered = false;
    this._showRequested = false;

    this._handleGuestEventBound = (event, payload) => this._handleGuestEvent(event, payload);
    ipcMain.on('guest:event', this._handleGuestEventBound);
    this._registerIpc();
  }

  async init() {
    this._createWindow();
    this._setupSession();
    this.unsubscribeLog = this.logger.subscribe((kind, payload) => this._onLogEntry(kind, payload));
    await this._loadShell();
    this._bindShellEvents();
    await this._fitWindowToDisplay();
    await this.createTab({ url: 'about:blank', activate: true, focusAddress: true });

    if (this.window && !this.window.isDestroyed()) {
      this.layout();
      if (!this.window.isVisible()) this.window.show();
      this.window.focus();
      this._focusAddressBar();
    }
    return this;
  }

  // Window and session -------------------------------------------------------

  _createWindow() {
    const win = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 1040,
      minHeight: 660,
      center: true,
      show: false,
      backgroundColor: '#f2f4f7',
      title: 'SimBrowser',
      autoHideMenuBar: true,
      webPreferences: {
        preload: SHELL_PRELOAD,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    this.window = win;
    win.setMenuBarVisibility(false);

    win.once('ready-to-show', () => {
      if (this.shuttingDown || !this.window || this.window.isDestroyed()) return;
      if (!this.window.isVisible()) this.window.show();
    });
    win.on('resize', () => this.layout());
    win.on('maximize', () => this.layout());
    win.on('unmaximize', () => this.layout());
    win.on('enter-full-screen', () => this.layout());
    win.on('leave-full-screen', () => this.layout());

    // The window is closing: detach capture and finalize in-flight network
    // records while the guest WebContents are still alive.
    win.on('close', () => {
      this._disposeAllTabsForClose();
    });
    win.on('closed', () => {
      this._cancelStateTimer();
      this.window = null;
    });

    const shellContents = win.webContents;
    shellContents.on('will-navigate', (event) => event.preventDefault());
    shellContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  }

  _setupSession() {
    this.browserSession = session.fromPartition(PARTITION);
    if (process.env.SIM_BROWSER_NATIVE_UA !== '1') {
      this.browserSession.setUserAgent(this._chromeUserAgent());
    }
    this.browserSession.on('will-download', (event, item, webContents) => {
      this._recordDownload(item, webContents);
    });
    this.browserSession.setPermissionCheckHandler((webContents, permission) => {
      return ALLOWED_PERMISSIONS.has(permission);
    });
    this.browserSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      const allowed = ALLOWED_PERMISSIONS.has(permission);
      this._recordPermission(webContents, permission, allowed, details || {});
      callback(allowed);
    });
  }

  _recordPermission(webContents, permission, allowed, details) {
    const tab = this._findTabByWebContentsId(webContents && webContents.id);
    const requestUrl = details.requestingUrl || (tab ? tab.url : '');
    const data = {
      message: allowed ? `已允许页面权限：${permission}` : `已拒绝页面权限：${permission}`,
      permission,
      allowed,
      requestingUrl: requestUrl,
      isMainFrame: details.isMainFrame ?? null,
    };
    if (typeof details.securityOrigin === 'string') data.securityOrigin = details.securityOrigin;
    if (Array.isArray(details.mediaTypes)) data.mediaTypes = details.mediaTypes;
    if (details.fileAccessType) data.fileAccessType = details.fileAccessType;
    this.logger.recordEvent('info', data, {
      tabId: tab ? tab.id : null,
      pageUrl: requestUrl,
      pageTitle: tab ? safePageTitle(tab) : '',
    });
    if (!allowed) {
      this._notify('warning', `页面请求 ${permission} 权限，已拒绝。`);
    }
  }

  _chromeUserAgent() {
    const chrome = process.versions.chrome || '0.0.0.0';
    let platformToken = 'Windows NT 10.0; Win64; x64';
    if (process.platform === 'darwin') platformToken = 'Macintosh; Intel Mac OS X 10_15_7';
    else if (process.platform === 'linux') platformToken = 'X11; Linux x86_64';
    return `Mozilla/5.0 (${platformToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
  }

  _recordDownload(item, webContents) {
    const tab = this._findTabByWebContentsId(webContents && webContents.id);
    const baseData = {
      url: item.getURL(),
      filename: item.getFilename(),
      mimeType: item.getMimeType(),
      totalBytes: item.getTotalBytes(),
      urlChain: item.getURLChain(),
    };
    const context = {
      tabId: tab ? tab.id : null,
      pageUrl: tab ? tab.url : baseData.url,
      pageTitle: tab ? safePageTitle(tab) : '',
    };
    this.logger.recordEvent('download', { ...baseData, state: 'started' }, context);
    item.once('done', (event, state) => {
      this.logger.recordEvent('download', {
        ...baseData,
        state,
        savePath: item.getSavePath(),
        receivedBytes: item.getReceivedBytes(),
      }, context);
    });
  }

  async _loadShell() {
    if (!this.window || this.window.isDestroyed()) throw new Error('窗口不可用');
    await this.window.loadFile(SHELL_HTML);
  }

  async _fitWindowToDisplay() {
    if (!this.window || this.window.isDestroyed()) return;
    let available;
    try {
      // The renderer's CSS viewport reports reliable device-independent screen
      // metrics even on Windows setups where the main-process screen API
      // returns dimensions in physical pixels.
      available = await this.window.webContents.executeJavaScript(
        '({ width: window.screen.availWidth, height: window.screen.availHeight })',
      );
    } catch {
      return;
    }
    if (!available || !available.width || !available.height) return;
    const availableWidth = Math.max(640, Number(available.width) || 0);
    const availableHeight = Math.max(540, Number(available.height) || 0);
    const maxWidth = Math.max(640, availableWidth - 20);
    const maxHeight = Math.max(540, availableHeight - 20);
    let [currentWidth, currentHeight] = this.window.getSize();
    const width = Math.min(currentWidth, Math.min(1440, maxWidth));
    const height = Math.min(currentHeight, Math.min(900, maxHeight));
    this.window.setMinimumSize(
      Math.min(1040, maxWidth),
      Math.min(660, maxHeight),
    );
    if (width !== currentWidth || height !== currentHeight) {
      this.window.setSize(Math.round(width), Math.round(height));
      this.window.center();
    }
  }

  _bindShellEvents() {
    const wc = this.window.webContents;
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      if (this._handleShortcut(input)) event.preventDefault();
    });
    wc.on('context-menu', (event, params) => {
      this._showShellContextMenu(params);
    });
  }

  _showShellContextMenu(params) {
    if (!this.window || this.window.isDestroyed()) return;
    const flags = params.editFlags || {};
    const template = [];
    if (params.isEditable) {
      template.push(
        { label: '撤销', enabled: Boolean(flags.canUndo), click: () => this.window?.webContents.undo() },
        { label: '重做', enabled: Boolean(flags.canRedo), click: () => this.window?.webContents.redo() },
        { type: 'separator' },
        { label: '剪切', enabled: Boolean(flags.canCut), click: () => this.window?.webContents.cut() },
        { label: '复制', enabled: Boolean(flags.canCopy), click: () => this.window?.webContents.copy() },
        { label: '粘贴', enabled: Boolean(flags.canPaste), click: () => this.window?.webContents.paste() },
        { label: '全选', enabled: Boolean(flags.canSelectAll), click: () => this.window?.webContents.selectAll() },
      );
    } else if (params.selectionText) {
      template.push({ label: '复制', click: () => this.window?.webContents.copy() });
    }
    if (!template.length) return;
    Menu.buildFromTemplate(template).popup({ window: this.window });
  }

  // Layout and state ---------------------------------------------------------

  layout() {
    if (!this.window || this.window.isDestroyed()) return;
    let width = 0;
    let height = 0;
    try {
      [width, height] = this.window.getContentSize();
    } catch {
      return;
    }
    const viewWidth = Math.max(0, width - (this.panelOpen ? this.panelWidth : 0));
    const viewHeight = Math.max(0, height - CHROME_HEIGHT);
    for (const tab of this.tabs.values()) {
      if (tab.disposed) continue;
      try {
        tab.view.setBounds({ x: 0, y: CHROME_HEIGHT, width: viewWidth, height: viewHeight });
      } catch {
        // The view may be tearing down.
      }
    }
  }

  _cancelStateTimer() {
    if (this.stateTimer) {
      clearTimeout(this.stateTimer);
      this.stateTimer = null;
    }
  }

  _scheduleStateBroadcast(delay = 70) {
    if (this.stateTimer || !this.window || this.window.isDestroyed()) return;
    this.stateTimer = setTimeout(() => {
      this.stateTimer = null;
      this.broadcastState();
    }, delay);
  }

  getState() {
    const tabs = this.tabOrder.map((id) => {
      const tab = this.tabs.get(id);
      return {
        id: tab.id,
        title: clipText(tab.title, 500),
        url: tab.url,
        favicon: tab.favicon,
        loading: Boolean(tab.loading),
        canGoBack: Boolean(tab.canGoBack),
        canGoForward: Boolean(tab.canGoForward),
        networkCapture: Boolean(tab.captureEnabled),
        captureError: tab.captureError || null,
      };
    });
    const stats = this.logger.getStats();
    return {
      tabs,
      activeTabId: this.activeTabId,
      panelOpen: this.panelOpen,
      panelWidth: this.panelWidth,
      stats,
      logsRoot: this.logger.logsRoot,
      sessionDir: this.logger.sessionDir,
      sessionId: this.logger.sessionId,
      runtime: {
        electron: process.versions.electron,
        chrome: process.versions.chrome,
      },
    };
  }

  getSnapshot() {
    return {
      state: this.getState(),
      events: this.logger.recentEvents.slice(),
      network: this.logger.recentNetwork.slice(),
    };
  }

  broadcastState() {
    this._cancelStateTimer();
    if (!this.window || this.window.isDestroyed()) return;
    const wc = this.window.webContents;
    if (wc.isDestroyed()) return;
    try {
      wc.send('app:state', this.getState());
    } catch {
      // The shell may be navigating or closing.
    }
  }

  _onLogEntry(kind, payload) {
    if (!this.window || this.window.isDestroyed()) return;
    const wc = this.window.webContents;
    if (wc.isDestroyed()) return;
    if (kind === 'event' || kind === 'network') {
      try {
        wc.send('log:entry', { kind, entry: payload });
      } catch {
        // Ignore transient IPC failures while the window is closing.
      }
    }
    this._scheduleStateBroadcast();
  }

  _notify(type, message) {
    if (!this.window || this.window.isDestroyed()) return;
    try {
      this.window.webContents.send('ui:notification', { type, message });
    } catch {
      // Ignore.
    }
  }

  _updateWindowTitle() {
    if (!this.window || this.window.isDestroyed()) return;
    const tab = this._getActiveTab();
    const title = tab && tab.title ? clipText(tab.title.trim(), 120) : '';
    this.window.setTitle(title ? `${title} — SimBrowser` : 'SimBrowser');
  }

  // Tabs ---------------------------------------------------------------------

  _getTab(tabId) {
    return this.tabs.get(tabId) || null;
  }

  _getActiveTab() {
    return this.activeTabId ? this._getTab(this.activeTabId) : null;
  }

  _findTabByWebContentsId(webContentsId) {
    if (!webContentsId) return null;
    const tabId = this.tabsByWebContentsId.get(webContentsId);
    return tabId ? this.tabs.get(tabId) || null : null;
  }

  _isLoadableUrl(url, allowBlob = false) {
    if (allowBlob && typeof url === 'string' && url.startsWith('blob:')) return true;
    return isAllowedUrl(url);
  }

  async createTab({
    url = 'about:blank',
    activate = true,
    focusAddress = false,
    allowBlob = false,
    loadOptions = null,
    postBody = null,
    httpReferrer = '',
  } = {}) {
    if (this.shuttingDown || !this.window || this.window.isDestroyed()) return null;
    if (this.tabs.size >= MAX_TABS) {
      this._notify('warning', `标签页数量已达上限（${MAX_TABS}）`);
      this.logger.recordEvent('info', { message: `已达到标签页数量上限（${MAX_TABS}）` });
      return null;
    }

    const targetUrl = typeof url === 'string' && url ? url : 'about:blank';
    if (!this._isLoadableUrl(targetUrl, allowBlob)) {
      this._notify('error', '无法打开该地址：协议不受支持');
      this.logger.recordEvent('info', { message: '已拒绝打开不支持的地址', url: targetUrl });
      return null;
    }

    const id = `tab-${String(++this.tabSeq).padStart(2, '0')}`;
    let view;
    try {
      view = new WebContentsView({
        webPreferences: {
          preload: GUEST_PRELOAD,
          partition: PARTITION,
          contextIsolation: true,
          nodeIntegration: false,
          nodeIntegrationInSubFrames: true,
          sandbox: true,
          webSecurity: true,
          webviewTag: false,
          navigateOnDragDrop: false,
          // Keep background/occluded tabs fully alive so their timers, network
          // behavior and screenshots stay consistent with the active tab.
          backgroundThrottling: false,
        },
      });
    } catch (error) {
      this.logger.recordEvent('error', { message: `创建标签页失败：${error.message || error}` });
      return null;
    }

    const wc = view.webContents;

    // Electron's debugger commands can remain pending until the target has
    // completed its first navigation. Perform an isolated about:blank load
    // before attaching the capture session, otherwise the first real request
    // would only be captured after Network.enable was processed (missing its
    // response body) and tab creation would stall until the command timeout.
    // Event listeners are deliberately not attached yet, so this bootstrap
    // navigation is not entered into the audit log.
    try {
      view.setBackgroundColor('#ffffff');
      this.window.contentView.addChildView(view);
      view.setVisible(false);
      view.setBounds({ x: 0, y: CHROME_HEIGHT, width: 0, height: 0 });
      await wc.loadURL('about:blank');
    } catch (error) {
      try { this.window.contentView.removeChildView(view); } catch { /* Ignore. */ }
      try { wc.close({ waitForBeforeUnload: false }); } catch { /* Ignore. */ }
      this._notify('error', '创建浏览器视图失败');
      this.logger.recordEvent('error', { message: `初始化标签页失败：${error.message || error}` });
      return null;
    }

    if (this.shuttingDown || !this.window || this.window.isDestroyed()) {
      try { this.window?.contentView.removeChildView(view); } catch { /* Ignore. */ }
      try { wc.close({ waitForBeforeUnload: false }); } catch { /* Ignore. */ }
      return null;
    }

    const tab = {
      id,
      view,
      webContents: wc,
      title: '',
      url: targetUrl,
      favicon: null,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      captureEnabled: false,
      captureError: null,
      disposed: false,
      networkRecorder: null,
      timers: new Set(),
      pageSnapshotTimer: null,
      lastLoadFailure: null,
    };

    this.tabs.set(id, tab);
    this.tabsByWebContentsId.set(wc.id, id);
    this.tabOrder.push(id);

    tab.networkRecorder = new NetworkRecorder({
      webContents: wc,
      tabId: id,
      logger: this.logger,
      getPageInfo: () => ({ url: tab.url, title: safePageTitle(tab) }),
      onCaptureState: (state) => {
        if (tab.disposed) return;
        tab.captureEnabled = Boolean(state.enabled);
        tab.captureError = state.error || null;
        this._scheduleStateBroadcast(30);
      },
    });

    this._wireTab(tab);

    await tab.networkRecorder.attach();
    if (tab.disposed) return null;

    if (activate || !this.activeTabId) {
      this._activateTab(tab.id, { focusPage: false, broadcast: false });
    }

    this.layout();
    this.broadcastState();

    if (targetUrl !== 'about:blank') {
      const options = loadOptions || this._buildInitialLoadOptions({ postBody, httpReferrer });
      this._loadUrlInTab(tab, targetUrl, options);
    }

    if (activate) {
      if (focusAddress) this._focusAddressBar();
      else wc.focus();
    }
    this._scheduleStateBroadcast(30);
    return tab;
  }

  _buildInitialLoadOptions({ postBody, httpReferrer }) {
    const options = {};
    if (httpReferrer) options.httpReferrer = httpReferrer;
    if (postBody && Array.isArray(postBody.data)) {
      options.postData = postBody.data;
      const parts = [];
      if (postBody.contentType) {
        parts.push(`Content-Type: ${postBody.contentType}${postBody.boundary ? `; boundary=${postBody.boundary}` : ''}`);
      }
      if (parts.length) options.extraHeaders = parts.join('\n');
    }
    return options;
  }

  _removeTabRecord(tab) {
    if (!tab) return;
    this.tabs.delete(tab.id);
    this.tabOrder = this.tabOrder.filter((id) => id !== tab.id);
    if (tab.webContents) this.tabsByWebContentsId.delete(tab.webContents.id);
    if (this.activeTabId === tab.id) this.activeTabId = null;
  }

  _wireTab(tab) {
    const wc = tab.webContents;

    wc.on('before-input-event', (event, input) => {
      if (tab.disposed) return;
      if (input.type !== 'keyDown') return;
      if (this._handleShortcut(input)) event.preventDefault();
    });

    wc.on('page-title-updated', (event, title) => {
      if (tab.disposed) return;
      tab.title = typeof title === 'string' ? title : '';
      if (this.activeTabId === tab.id) this._updateWindowTitle();
      this._scheduleStateBroadcast(30);
    });

    wc.on('did-start-loading', () => {
      if (tab.disposed) return;
      tab.loading = true;
      this._scheduleStateBroadcast(20);
    });

    wc.on('did-stop-loading', () => {
      if (tab.disposed) return;
      tab.loading = false;
      this._updateNavState(tab);
      this._scheduleStateBroadcast(20);
    });

    wc.on('did-start-navigation', (details, legacyUrl, legacyIsInPlace, legacyIsMainFrame) => {
      if (tab.disposed) return;
      const url = typeof details?.url === 'string' ? details.url : legacyUrl;
      const isMainFrame = typeof details?.isMainFrame === 'boolean' ? details.isMainFrame : legacyIsMainFrame;
      const isSameDocument = typeof details?.isSameDocument === 'boolean' ? details.isSameDocument : legacyIsInPlace;
      if (isMainFrame && !isSameDocument && typeof url === 'string' && url) {
        tab.url = url;
        tab.loading = true;
        this._scheduleStateBroadcast(20);
      }
    });

    wc.on('did-navigate', (details, legacyUrl, legacyCode, legacyStatusText) => {
      if (tab.disposed) return;
      const url = typeof details?.url === 'string' ? details.url : legacyUrl;
      const httpResponseCode = typeof details?.httpResponseCode === 'number' ? details.httpResponseCode : legacyCode;
      const httpStatusText = typeof details?.httpStatusText === 'string' ? details.httpStatusText : legacyStatusText;
      if (typeof url === 'string' && url) tab.url = url;
      this._updateNavState(tab);
      this._recordTab(tab, 'navigation', {
        url: tab.url,
        inPage: false,
        httpResponseCode: httpResponseCode ?? null,
        httpStatusText: httpStatusText || '',
      }, { pageUrl: tab.url });
      this._updateWindowTitle();
      this._scheduleStateBroadcast(20);
    });

    wc.on('did-navigate-in-page', (details, legacyUrl, legacyIsMainFrame) => {
      if (tab.disposed) return;
      const url = typeof details?.url === 'string' ? details.url : legacyUrl;
      const isMainFrame = typeof details?.isMainFrame === 'boolean' ? details.isMainFrame : legacyIsMainFrame;
      if (!isMainFrame) return;
      if (typeof url === 'string' && url) tab.url = url;
      this._updateNavState(tab);
      this._recordTab(tab, 'navigation', { url: tab.url, inPage: true }, { pageUrl: tab.url });
      this._scheduleStateBroadcast(20);
    });

    wc.on('did-finish-load', () => {
      if (tab.disposed) return;
      tab.loading = false;
      this._updateNavState(tab);
      const event = this._recordTab(tab, 'page-load', {
        url: tab.url,
        title: wc.getTitle() || '',
      }, { pageUrl: tab.url, pageTitle: wc.getTitle() || tab.title });
      if (event) this._schedulePageSnapshot(tab, event.id);
      this._scheduleStateBroadcast(20);
    });

    wc.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (tab.disposed) return;
      if (!isMainFrame || errorCode === -3) return;
      tab.loading = false;
      tab.lastLoadFailure = { url: validatedURL, at: Date.now(), errorCode };
      this._updateNavState(tab);
      this._recordTab(tab, 'page-error', {
        url: validatedURL || tab.url,
        errorCode,
        errorDescription: errorDescription || '页面加载失败',
        isMainFrame: Boolean(isMainFrame),
        stage: 'did-fail-load',
      }, { pageUrl: validatedURL || tab.url });
      this._scheduleStateBroadcast(20);
    });

    wc.on('render-process-gone', (event, details) => {
      if (tab.disposed) return;
      tab.loading = false;
      this._recordTab(tab, 'page-error', {
        url: tab.url,
        errorCode: null,
        errorDescription: `渲染进程退出：${details?.reason || 'unknown'}`,
        exitCode: details?.exitCode ?? null,
        stage: 'render-process-gone',
      });
      this._updateWindowTitle();
      this._notify('error', '页面渲染进程异常退出，请刷新页面。');
      this._scheduleStateBroadcast(20);
    });

    wc.on('page-favicon-updated', (event, favicons) => {
      if (tab.disposed || !Array.isArray(favicons)) return;
      const candidate = favicons.find((value) => typeof value === 'string' && (
        value.startsWith('http://') || value.startsWith('https://') || value.startsWith('data:image/')
      ));
      if (candidate) {
        tab.favicon = candidate.slice(0, 200_000);
        this._scheduleStateBroadcast(40);
      }
    });

    wc.on('will-navigate', (details, legacyUrl) => {
      if (tab.disposed) return;
      const url = typeof details?.url === 'string' ? details.url : legacyUrl;
      if (!url) return;
      const check = this._checkNavigationTarget(tab, url);
      if (!check.allowed) {
        if (details && typeof details.preventDefault === 'function') details.preventDefault();
        this._recordTab(tab, 'info', {
          message: '已阻止页面导航',
          url,
          reason: check.reason,
        });
      }
    });

    wc.on('context-menu', (event, params) => {
      if (tab.disposed) return;
      this._showPageContextMenu(tab, params);
    });

    wc.setWindowOpenHandler((details) => {
      if (tab.disposed || this.shuttingDown) return { action: 'deny' };
      return this._handleWindowOpen(tab, details);
    });
  }

  _checkNavigationTarget(tab, url) {
    if (typeof url !== 'string' || !url) return { allowed: false, reason: '地址为空' };
    if (url.startsWith('blob:')) return { allowed: true };
    if (!isAllowedUrl(url)) return { allowed: false, reason: '不支持的协议' };
    try {
      const target = new URL(url);
      const current = new URL(tab.url || 'about:blank');
      if (target.protocol === 'file:' && current.protocol !== 'file:' && current.protocol !== 'about:') {
        return { allowed: false, reason: '网页不能导航到本地文件' };
      }
    } catch {
      return { allowed: false, reason: '无效地址' };
    }
    return { allowed: true };
  }

  _handleWindowOpen(tab, details) {
    const rawUrl = typeof details?.url === 'string' ? details.url : '';
    const url = rawUrl || 'about:blank';
    const blank = url === 'about:blank';
    const allowed = blank || this._isLoadableUrl(url, true);
    if (!allowed) {
      this._recordTab(tab, 'info', {
        message: '已阻止打开不支持的地址',
        url,
        reason: '协议不受支持',
      });
      this._notify('warning', '已阻止打开不支持的链接协议。');
      return { action: 'deny' };
    }
    if (this.tabs.size >= MAX_TABS) {
      this._notify('warning', `标签页数量已达上限（${MAX_TABS}）`);
      return { action: 'deny' };
    }

    this._recordTab(tab, 'window-open', {
      url,
      disposition: details?.disposition || '',
      frameName: details?.frameName || '',
      referrer: details?.referrer?.url || '',
      hasPostBody: Boolean(details?.postBody),
    });

    const options = this._buildInitialLoadOptions({
      postBody: details?.postBody || null,
      httpReferrer: details?.referrer?.url || '',
    });
    const activate = details?.disposition !== 'background-tab';
    setImmediate(() => {
      if (this.shuttingDown) return;
      void this.createTab({
        url,
        activate,
        focusAddress: false,
        allowBlob: true,
        loadOptions: options,
        postBody: details?.postBody || null,
        httpReferrer: details?.referrer?.url || '',
      }).catch((error) => {
        this.logger.recordEvent('error', { message: `打开新标签页失败：${error.message || error}` });
      });
    });
    return { action: 'deny' };
  }

  _updateNavState(tab) {
    try {
      const history = tab.webContents.navigationHistory;
      tab.canGoBack = Boolean(history.canGoBack());
      tab.canGoForward = Boolean(history.canGoForward());
    } catch {
      tab.canGoBack = false;
      tab.canGoForward = false;
    }
  }

  _recordTab(tab, type, data, overrides = {}) {
    try {
      return this.logger.recordEvent(type, data, {
        tabId: tab.id,
        pageUrl: overrides.pageUrl !== undefined ? overrides.pageUrl : tab.url,
        pageTitle: overrides.pageTitle !== undefined ? overrides.pageTitle : safePageTitle(tab),
      });
    } catch {
      return null;
    }
  }

  _loadUrlInTab(tab, url, options = {}) {
    if (!tab || tab.disposed) return false;
    tab.url = url;
    tab.loading = true;
    tab.lastLoadFailure = null;
    this._scheduleStateBroadcast(20);
    const wc = tab.webContents;
    void wc.loadURL(url, options).catch((error) => {
      if (tab.disposed || this.shuttingDown) return;
      if (error?.code === 'ERR_ABORTED' || error?.errno === -3) return;
      const now = Date.now();
      if (tab.lastLoadFailure && now - tab.lastLoadFailure.at < 1200) return;
      tab.loading = false;
      tab.lastLoadFailure = { url, at: now, errorCode: error?.errno ?? null };
      this._recordTab(tab, 'page-error', {
        url,
        errorCode: error?.errno ?? null,
        errorDescription: error?.message || String(error),
        stage: 'loadURL',
      }, { pageUrl: url });
      this._scheduleStateBroadcast(20);
    });
    return true;
  }

  _focusAddressBar() {
    if (!this.window || this.window.isDestroyed()) return;
    if (this.window.isMinimized()) this.window.restore();
    this.window.focus();
    this.window.webContents.focus();
    try {
      this.window.webContents.send('ui:focus-address');
    } catch {
      // Ignore.
    }
  }

  _activateTab(tabId, { focusPage = true, broadcast = true } = {}) {
    const next = this._getTab(tabId);
    if (!next || next.disposed) return false;
    const previous = this._getActiveTab();
    if (previous && previous.id !== next.id) {
      try {
        previous.view.setVisible(false);
      } catch {
        // The view may already be detached.
      }
    }
    this.activeTabId = next.id;
    try {
      next.view.setVisible(true);
    } catch {
      // If visibility fails the view may be detached; re-attach once.
      try {
        this.window.contentView.addChildView(next.view);
        next.view.setVisible(true);
      } catch {
        // Ignore; the tab remains in the strip.
      }
    }
    this.layout();
    this._updateWindowTitle();
    if (focusPage) {
      try {
        next.webContents.focus();
      } catch {
        // Ignore.
      }
    }
    if (broadcast) this.broadcastState();
    return true;
  }

  activateTab(tabId) {
    if (this.shuttingDown) return { ok: false, error: '应用正在关闭' };
    const tab = this._getTab(tabId);
    if (!tab) return { ok: false, error: '标签页不存在' };
    this._activateTab(tabId, { focusPage: true });
    return { ok: true };
  }

  closeTab(tabId) {
    if (this.shuttingDown) return { ok: true };
    const tab = this._getTab(tabId);
    if (!tab) return { ok: false, error: '标签页不存在' };
    const index = this.tabOrder.indexOf(tabId);
    const wasActive = this.activeTabId === tabId;
    this._removeTabRecord(tab);
    if (wasActive) {
      const remaining = this.tabOrder;
      if (remaining.length) {
        const nextId = remaining[Math.min(index, remaining.length - 1)];
        this._activateTab(nextId, { focusPage: true, broadcast: false });
      }
    }
    this._disposeTab(tab);
    if (!this.tabOrder.length) {
      if (this.window && !this.window.isDestroyed()) this.window.close();
      return { ok: true, closedWindow: true };
    }
    this.layout();
    this.broadcastState();
    return { ok: true };
  }

  _disposeTab(tab) {
    if (!tab || tab.disposed) return;
    tab.disposed = true;
    if (tab.pageSnapshotTimer) {
      clearTimeout(tab.pageSnapshotTimer);
      tab.pageSnapshotTimer = null;
    }
    for (const timer of tab.timers) clearTimeout(timer);
    tab.timers.clear();
    try {
      tab.networkRecorder?.dispose();
    } catch {
      // Ignore capture shutdown errors.
    }
    if (this.window && !this.window.isDestroyed()) {
      try {
        this.window.contentView.removeChildView(tab.view);
      } catch {
        // View may already be detached.
      }
    }
    try {
      tab.webContents.close({ waitForBeforeUnload: false });
    } catch {
      try {
        tab.webContents.destroy?.();
      } catch {
        // Ignore finalization errors.
      }
    }
  }

  _disposeAllTabsForClose() {
    for (const tab of Array.from(this.tabs.values())) {
      if (!tab.disposed) this._disposeTab(tab);
    }
    this.tabs.clear();
    this.tabsByWebContentsId.clear();
    this.tabOrder = [];
    this.activeTabId = null;
  }

  // Navigation commands ------------------------------------------------------

  navigateTab(tabId, input) {
    if (this.shuttingDown) return { ok: false, error: '应用正在关闭' };
    const tab = this._getTab(tabId);
    if (!tab) return { ok: false, error: '标签页不存在' };
    const resolved = resolveAddress(input);
    if (!resolved.ok) return { ok: false, error: resolved.error };
    const previousUrl = tab.url;
    this.logger.recordEvent('address', {
      input: String(input ?? '').trim(),
      resolved: resolved.url,
      kind: resolved.kind,
    }, {
      tabId: tab.id,
      pageUrl: previousUrl,
      pageTitle: safePageTitle(tab),
    });
    this._loadUrlInTab(tab, resolved.url);
    try {
      tab.webContents.focus();
    } catch {
      // Ignore.
    }
    return { ok: true, url: resolved.url, kind: resolved.kind };
  }

  goBack(tabId) {
    if (this.shuttingDown) return { ok: false };
    const tab = this._getTab(tabId);
    if (!tab || !tab.webContents.navigationHistory.canGoBack()) return { ok: false };
    tab.webContents.navigationHistory.goBack();
    try { tab.webContents.focus(); } catch { /* Ignore. */ }
    return { ok: true };
  }

  goForward(tabId) {
    if (this.shuttingDown) return { ok: false };
    const tab = this._getTab(tabId);
    if (!tab || !tab.webContents.navigationHistory.canGoForward()) return { ok: false };
    tab.webContents.navigationHistory.goForward();
    try { tab.webContents.focus(); } catch { /* Ignore. */ }
    return { ok: true };
  }

  reloadTab(tabId, ignoreCache = false) {
    if (this.shuttingDown) return { ok: false };
    const tab = this._getTab(tabId);
    if (!tab) return { ok: false };
    try {
      if (tab.webContents.isLoading()) {
        if (ignoreCache) tab.webContents.reloadIgnoringCache();
        else tab.webContents.reload();
      } else if (ignoreCache) {
        tab.webContents.reloadIgnoringCache();
      } else {
        tab.webContents.reload();
      }
    } catch {
      return { ok: false };
    }
    try { tab.webContents.focus(); } catch { /* Ignore. */ }
    return { ok: true };
  }

  stopTab(tabId) {
    const tab = this._getTab(tabId);
    if (!tab) return { ok: false };
    try { tab.webContents.stop(); } catch { /* Ignore. */ }
    tab.loading = false;
    this._scheduleStateBroadcast(20);
    return { ok: true };
  }

  homeTab(tabId) {
    if (this.shuttingDown) return { ok: false };
    const tab = this._getTab(tabId);
    if (!tab) return { ok: false };
    this._loadUrlInTab(tab, 'about:blank');
    try { tab.webContents.focus(); } catch { /* Ignore. */ }
    return { ok: true };
  }

  // Shortcuts ----------------------------------------------------------------

  _handleShortcut(input) {
    const mod = Boolean(input.control || input.meta);
    const shift = Boolean(input.shift);
    const alt = Boolean(input.alt);
    const key = String(input.key || '').toLowerCase();
    if (input.isAutoRepeat) return false;

    if (mod && shift && key === 'l') {
      this.togglePanel();
      return true;
    }
    if (mod && !shift && !alt && key === 'l') {
      this._focusAddressBar();
      return true;
    }
    if (mod && !shift && !alt && key === 't') {
      void this._newTabFromShortcut();
      return true;
    }
    if (mod && !shift && !alt && key === 'w') {
      const active = this._getActiveTab();
      if (active) this.closeTab(active.id);
      return true;
    }
    if (mod && key === 'tab') {
      this._cycleTab(shift ? -1 : 1);
      return true;
    }
    if (mod && key === 'r') {
      const active = this._getActiveTab();
      if (active) this.reloadTab(active.id, shift);
      return true;
    }
    if (!mod && !alt && key === 'f5') {
      const active = this._getActiveTab();
      if (active) this.reloadTab(active.id, shift);
      return true;
    }
    if (alt && !mod && (key === 'arrowleft' || key === 'left')) {
      const active = this._getActiveTab();
      if (active) this.goBack(active.id);
      return true;
    }
    if (alt && !mod && (key === 'arrowright' || key === 'right')) {
      const active = this._getActiveTab();
      if (active) this.goForward(active.id);
      return true;
    }
    return false;
  }

  async _newTabFromShortcut() {
    if (this.shuttingDown) return null;
    const tab = await this.createTab({ url: 'about:blank', activate: true, focusAddress: true });
    return tab ? tab.id : null;
  }

  _cycleTab(delta) {
    if (this.tabOrder.length < 2) return;
    const currentIndex = this.tabOrder.indexOf(this.activeTabId);
    const base = currentIndex < 0 ? 0 : currentIndex;
    const nextIndex = (base + delta + this.tabOrder.length) % this.tabOrder.length;
    this._activateTab(this.tabOrder[nextIndex], { focusPage: true });
  }

  // Capture snapshots --------------------------------------------------------

  _schedulePageSnapshot(tab, sourceEventId) {
    if (!tab || tab.disposed || !sourceEventId) return;
    if (tab.pageSnapshotTimer) clearTimeout(tab.pageSnapshotTimer);
    tab.pageSnapshotTimer = setTimeout(() => {
      tab.pageSnapshotTimer = null;
      if (this.activeTabId !== tab.id) return;
      void this._captureSnapshot(tab, 'page', sourceEventId);
    }, 900);
  }

  _scheduleClickScreenshot(tab, sourceEventId) {
    if (!tab || tab.disposed || !sourceEventId) return;
    const timer = setTimeout(() => {
      tab.timers.delete(timer);
      void this._captureSnapshot(tab, 'click', sourceEventId);
    }, 60);
    tab.timers.add(timer);
  }

  async _captureSnapshot(tab, kind, sourceEventId) {
    if (!tab || tab.disposed || this.shuttingDown) return;
    if (!this.window || this.window.isDestroyed()) return;
    if (kind === 'page' && this.activeTabId !== tab.id) return;
    try {
      const image = await tab.webContents.capturePage();
      if (!image || image.isEmpty()) return;
      if (tab.disposed || this.shuttingDown) return;
      const size = image.getSize();
      const buffer = image.toPNG();
      const file = await this.logger.saveScreenshot(kind, sourceEventId, buffer);
      if (!file || tab.disposed) return;
      this.logger.recordEvent('screenshot', {
        kind,
        eventId: sourceEventId,
        file,
        width: size.width,
        height: size.height,
        bytes: buffer.length,
      }, {
        tabId: tab.id,
        pageUrl: tab.webContents.getURL() || tab.url,
        pageTitle: tab.webContents.getTitle() || tab.title,
      });
    } catch {
      // Screenshots are best effort; never interrupt browsing for one.
    }
  }

  // Guest interaction events --------------------------------------------------

  _handleGuestEvent(event, payload) {
    if (this.shuttingDown) return;
    const tab = this._findTabByWebContentsId(event.sender.id);
    if (!tab || tab.disposed) return;
    if (!payload || typeof payload !== 'object') return;
    const kind = payload.kind;
    if (!GUEST_EVENT_KINDS.has(kind)) return;
    const data = payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
      ? { ...payload.data }
      : {};
    const frameUrl = typeof payload.url === 'string' ? payload.url : '';
    if (frameUrl && tab.url && frameUrl !== tab.url) data.tabUrl = tab.url;
    if (
      tab.id === this.activeTabId
      && data.isTrusted === true
      && PAGE_FOCUS_EVENT_KINDS.has(kind)
      && this.window
      && !this.window.isDestroyed()
    ) {
      try {
        this.window.webContents.send('ui:page-focused');
      } catch {
        // The shell may be closing; logging still proceeds.
      }
    }
    const saved = this.logger.recordEvent(kind, data, {
      tabId: tab.id,
      pageUrl: frameUrl || tab.url,
      pageTitle: typeof payload.title === 'string' ? payload.title : safePageTitle(tab),
      pageTs: typeof payload.ts === 'string' ? payload.ts : undefined,
    });
    if (saved && CLICK_KINDS.has(kind)) {
      this._scheduleClickScreenshot(tab, saved.id);
    }
  }

  // Context menus -------------------------------------------------------------

  _showPageContextMenu(tab, params) {
    if (!this.window || this.window.isDestroyed() || tab.disposed) return;
    const wc = tab.webContents;
    const flags = params.editFlags || {};
    const template = [];
    const separator = () => {
      if (template.length && template[template.length - 1].type !== 'separator') {
        template.push({ type: 'separator' });
      }
    };

    if (params.isEditable) {
      template.push(
        { label: '撤销', enabled: Boolean(flags.canUndo), click: () => wc.undo() },
        { label: '重做', enabled: Boolean(flags.canRedo), click: () => wc.redo() },
      );
      separator();
      template.push(
        { label: '剪切', enabled: Boolean(flags.canCut), click: () => wc.cut() },
        { label: '复制', enabled: Boolean(flags.canCopy), click: () => wc.copy() },
        { label: '粘贴', enabled: Boolean(flags.canPaste), click: () => wc.paste() },
        { label: '全选', enabled: Boolean(flags.canSelectAll), click: () => wc.selectAll() },
      );
    } else if (params.selectionText) {
      template.push({ label: '复制', click: () => wc.copy() });
    }

    if (params.linkURL) {
      if (params.linkURL.startsWith('http://') || params.linkURL.startsWith('https://')) {
        separator();
        template.push({
          label: '在新标签页中打开链接',
          click: () => this._openInNewTab(params.linkURL),
        });
      }
      separator();
      template.push({
        label: '复制链接地址',
        click: () => clipboard.writeText(params.linkURL),
      });
    }

    if (params.mediaType === 'image' && params.srcURL) {
      if (params.srcURL.startsWith('http://') || params.srcURL.startsWith('https://')) {
        separator();
        template.push({
          label: '在新标签页中打开图片',
          click: () => this._openInNewTab(params.srcURL),
        });
      }
      separator();
      template.push({
        label: '复制图片地址',
        click: () => clipboard.writeText(params.srcURL),
      });
    }

    separator();
    template.push(
      {
        label: '后退',
        enabled: wc.navigationHistory.canGoBack(),
        click: () => this.goBack(tab.id),
      },
      {
        label: '前进',
        enabled: wc.navigationHistory.canGoForward(),
        click: () => this.goForward(tab.id),
      },
      { label: '重新加载', click: () => this.reloadTab(tab.id) },
    );

    Menu.buildFromTemplate(template).popup({ window: this.window });
  }

  _openInNewTab(url) {
    if (this.tabs.size >= MAX_TABS) {
      this._notify('warning', `标签页数量已达上限（${MAX_TABS}）`);
      return;
    }
    if (!this._isLoadableUrl(url, false)) {
      this._notify('warning', '该链接协议不受支持。');
      return;
    }
    void this.createTab({ url, activate: true, focusAddress: false }).catch((error) => {
      this.logger.recordEvent('error', { message: `打开新标签页失败：${error.message || error}` });
    });
  }

  togglePanel() {
    this.panelOpen = !this.panelOpen;
    this.layout();
    this.broadcastState();
    return { ok: true, panelOpen: this.panelOpen };
  }

  setPanelOpen(open) {
    this.panelOpen = Boolean(open);
    this.layout();
    this.broadcastState();
    return this.panelOpen;
  }

  // IPC ----------------------------------------------------------------------

  _registerIpc() {
    if (this.ipcRegistered) return;
    this.ipcRegistered = true;

    const handle = (channel, handler) => {
      ipcMain.handle(channel, async (event, args) => {
        if (!this._isShellSender(event)) throw new Error('Forbidden');
        try {
          return await handler(args || {});
        } catch (error) {
          return { ok: false, error: error?.message || String(error) };
        }
      });
    };

    handle('app:get-snapshot', async () => this.getSnapshot());

    handle('tab:navigate', async ({ tabId, input }) => this.navigateTab(tabId, input));
    handle('tab:back', async ({ tabId }) => this.goBack(tabId));
    handle('tab:forward', async ({ tabId }) => this.goForward(tabId));
    handle('tab:reload', async ({ tabId }) => this.reloadTab(tabId, false));
    handle('tab:stop', async ({ tabId }) => this.stopTab(tabId));
    handle('tab:home', async ({ tabId }) => this.homeTab(tabId));
    handle('tab:new', async () => {
      const tab = await this.createTab({ url: 'about:blank', activate: true, focusAddress: true });
      if (!tab) return { ok: false, error: '无法创建标签页' };
      return { ok: true, tabId: tab.id };
    });
    handle('tab:close', async ({ tabId }) => this.closeTab(tabId));
    handle('tab:activate', async ({ tabId }) => this.activateTab(tabId));

    handle('ui:toggle-panel', async () => this.togglePanel());
    handle('ui:focus-address', async () => {
      this._focusAddressBar();
      return { ok: true };
    });

    handle('logs:open-folder', async () => {
      if (!this.logger.sessionDir) return { ok: false, error: '日志目录尚未初始化' };
      const error = await shell.openPath(this.logger.sessionDir);
      return error ? { ok: false, error } : { ok: true, path: this.logger.sessionDir };
    });

    handle('logs:open-network-markdown', async () => {
      try {
        const markdownPath = await this.logger.generateNetworkMarkdown();
        if (!markdownPath) return { ok: false, error: '尚无网络日志可导出' };
        const error = await shell.openPath(markdownPath);
        if (error) return { ok: false, error, path: markdownPath };
        return { ok: true, path: markdownPath };
      } catch (error) {
        return { ok: false, error: error?.message || String(error) };
      }
    });

    handle('logs:open-report', async () => {
      try {
        const reportPath = await this.logger.generateReport();
        if (!reportPath) return { ok: false, error: '尚无日志可生成报告' };
        const error = await shell.openPath(reportPath);
        if (error) return { ok: false, error, path: reportPath };
        return { ok: true, path: reportPath };
      } catch (error) {
        return { ok: false, error: error?.message || String(error) };
      }
    });
  }

  _isShellSender(event) {
    return Boolean(
      this.window
      && !this.window.isDestroyed()
      && event
      && event.sender
      && event.sender === this.window.webContents,
    );
  }

  // Shutdown -----------------------------------------------------------------

  async finalize() {
    if (this.finalizePromise) return this.finalizePromise;
    this.finalizePromise = (async () => {
      this.shuttingDown = true;
      this._cancelStateTimer();
      this._disposeAllTabsForClose();
      if (this.window && !this.window.isDestroyed()) {
        try {
          this.window.destroy();
        } catch {
          // Ignore.
        }
      }
      if (this.unsubscribeLog) {
        try { this.unsubscribeLog(); } catch { /* Ignore. */ }
        this.unsubscribeLog = null;
      }
      return this.logger.finalize();
    })();
    return this.finalizePromise;
  }
}

module.exports = { BrowserController, CHROME_HEIGHT, PANEL_WIDTH, MAX_TABS, ALLOWED_PERMISSIONS };
