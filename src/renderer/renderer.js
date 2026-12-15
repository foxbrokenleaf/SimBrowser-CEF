'use strict';

(() => {
  const sim = window.sim;
  if (!sim) {
    document.body.textContent = 'SimBrowser 界面初始化失败：preload 接口不可用。';
    return;
  }

  const MAX_LOCAL_EVENTS = 400;
  const MAX_LOCAL_NETWORK = 300;

  const ICONS = {
    reload: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 4v4h4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M20 20v-4h-4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    stop: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
    lock: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="5" y="10" width="14" height="10" rx="2" stroke="currentColor" stroke-width="1.8"/><path d="M8 10V7.5a4 4 0 0 1 8 0V10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    globe: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="1.6"/><path d="M3.8 12h16.4M12 3.5c2.2 2.4 3.3 5.2 3.3 8.5s-1.1 6.1-3.3 8.5c-2.2-2.4-3.3-5.2-3.3-8.5S9.8 5.9 12 3.5Z" stroke="currentColor" stroke-width="1.5"/></svg>',
    file: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 3.5h8l4 4v13H6z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M14 3.5v4h4" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
    page: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2.5" stroke="currentColor" stroke-width="1.6"/><path d="M4 9h16" stroke="currentColor" stroke-width="1.6"/></svg>',
    closeSmall: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    inbox: '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 5.5h16v13H4z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M4 13h4l1.4 2.2h5.2L16 13h4" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  };

  const ICON_RELOAD = ICONS.reload;
  const ICON_STOP = ICONS.stop;

  const EVENT_TYPE_LABELS = {
    click: '单击', dblclick: '双击', auxclick: '辅助点击', contextmenu: '右键',
    input: '输入', change: '值变更', submit: '提交', focusin: '聚焦',
    keydown: '按键', scroll: '滚动', copy: '复制', cut: '剪切', paste: '粘贴',
    navigation: '导航', 'page-load': '加载', 'page-error': '页面错误', address: '地址栏',
    'window-open': '新窗口', download: '下载', console: '控制台', exception: '异常',
    log: '日志', screenshot: '快照', websocket: 'WebSocket', debugger: '抓包器',
    info: '信息', error: '错误',
  };

  const EVENT_GROUPS = {
    click: ['click', 'dblclick', 'auxclick', 'contextmenu'],
    input: ['input', 'change', 'submit', 'focusin', 'keydown', 'scroll', 'copy', 'cut', 'paste'],
    page: ['navigation', 'page-load', 'page-error', 'address', 'window-open', 'download'],
    console: ['console', 'exception', 'log', 'debugger', 'error'],
    screenshot: ['screenshot'],
    other: ['info', 'websocket'],
  };

  const FILTER_OPTIONS = {
    events: [
      { value: 'all', label: '全部事件' },
      { value: 'click', label: '点击' },
      { value: 'input', label: '输入 / 表单' },
      { value: 'page', label: '页面 / 导航' },
      { value: 'console', label: '控制台' },
      { value: 'screenshot', label: '快照' },
      { value: 'other', label: '其他' },
    ],
    network: [
      { value: 'all', label: '全部状态' },
      { value: '2xx', label: '2xx 成功' },
      { value: '3xx', label: '3xx 重定向' },
      { value: '4xx', label: '4xx 客户端' },
      { value: '5xx', label: '5xx 服务端' },
      { value: 'failed', label: '失败' },
      { value: 'incomplete', label: '未完成' },
    ],
  };

  const $ = (id) => document.getElementById(id);
  const els = {
    root: $('app'),
    tabs: $('tabs'),
    newTabBtn: $('newTabBtn'),
    captureChip: $('captureChip'),
    captureLabel: $('captureLabel'),
    backBtn: $('backBtn'),
    forwardBtn: $('forwardBtn'),
    reloadBtn: $('reloadBtn'),
    reloadIcon: $('reloadIcon'),
    homeBtn: $('homeBtn'),
    addressForm: $('addressForm'),
    siteIcon: $('siteIcon'),
    addressInput: $('addressInput'),
    auditBtn: $('auditBtn'),
    auditCount: $('auditCount'),
    auditPanel: $('auditPanel'),
    panelCloseBtn: $('panelCloseBtn'),
    sessionLine: $('sessionLine'),
    sessionName: $('sessionName'),
    statClicks: $('statClicks'),
    statInputs: $('statInputs'),
    statNetwork: $('statNetwork'),
    statConsole: $('statConsole'),
    statErrors: $('statErrors'),
    statScreenshots: $('statScreenshots'),
    eventsTabBtn: $('eventsTabBtn'),
    networkTabBtn: $('networkTabBtn'),
    eventsCount: $('eventsCount'),
    networkCount: $('networkCount'),
    panelSearch: $('panelSearch'),
    panelFilter: $('panelFilter'),
    panelList: $('panelList'),
    openFolderBtn: $('openFolderBtn'),
    openNetworkMdBtn: $('openNetworkMdBtn'),
    openReportBtn: $('openReportBtn'),
    openReportLabel: $('openReportLabel'),
    toast: $('toast'),
  };

  let state = null;
  let events = [];
  let network = [];
  let bootstrapping = false;
  let pendingLogs = [];
  let pendingState = null;
  let tabsSignature = '';
  let activeIdBefore = null;
  let addressEditing = false;
  let suppressBlurSync = false;
  let lastCaptureErrorShown = '';
  let panelTab = 'events';
  let panelSearch = '';
  let panelFilter = 'all';
  let panelRenderTimer = null;
  let toastTimer = null;
  let openReportBusy = false;
  let openNetworkMdBusy = false;
  let openFolderBusy = false;
  const expandedItems = new Set();
  const searchCache = new WeakMap();

  // Utility helpers ---------------------------------------------------------

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function pad(value, width = 2) {
    return String(value).padStart(width, '0');
  }

  function truncate(value, max) {
    const text = String(value === undefined || value === null ? '' : value);
    if (text.length <= max) return text;
    return `${text.slice(0, Math.max(0, max - 1))}…`;
  }

  function formatTime(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '--:--:--';
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
  }

  function formatDuration(ms) {
    if (!Number.isFinite(Number(ms))) return '—';
    const value = Math.max(0, Number(ms));
    if (value < 1000) return `${Math.round(value)} ms`;
    return `${(value / 1000).toFixed(value < 10000 ? 2 : 1)} s`;
  }

  function formatBytes(bytes) {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value <= 0) return '0 B';
    if (value < 1024) return `${Math.round(value)} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
    return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
  }

  function formatCount(value) {
    const number = Number(value) || 0;
    return number.toLocaleString('zh-CN');
  }

  function formatCompactCount(value) {
    const number = Number(value) || 0;
    if (number < 1000) return String(number);
    if (number < 10000) return `${(number / 1000).toFixed(1)}k`;
    return `${Math.round(number / 1000)}k`;
  }

  function activeTabFromState() {
    if (!state || !state.activeTabId) return null;
    return state.tabs.find((tab) => tab.id === state.activeTabId) || null;
  }

  function displayUrl(url) {
    if (!url || url === 'about:blank') return '';
    return url;
  }

  function displayTabTitle(tab) {
    if (!tab) return '新标签页';
    const title = (tab.title || '').trim();
    if (title) return title;
    const url = tab.url || '';
    if (!url || url === 'about:blank') return '新标签页';
    if (url.startsWith('blob:')) return 'blob 页面';
    if (url.startsWith('file:')) return '本地文件';
    try {
      return new URL(url).hostname || url;
    } catch {
      return url;
    }
  }

  function hostLabel(url) {
    if (!url || url === 'about:blank') return '';
    if (url.startsWith('blob:')) return 'blob';
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'file:') return '本地文件';
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.hostname.replace(/^www\./, '');
      return parsed.protocol.replace(':', '');
    } catch {
      return '';
    }
  }

  function validFavicon(favicon) {
    return typeof favicon === 'string' && favicon.startsWith('data:image/') && favicon.length <= 220000;
  }

  function getSearchText(entry) {
    if (!entry || typeof entry !== 'object') return '';
    let cached = searchCache.get(entry);
    if (cached !== undefined) return cached;
    try {
      cached = JSON.stringify(entry).toLowerCase();
    } catch {
      cached = '';
    }
    searchCache.set(entry, cached);
    return cached;
  }

  function groupForType(type) {
    const keys = Object.keys(EVENT_GROUPS);
    for (const key of keys) {
      if (EVENT_GROUPS[key].includes(type)) return key;
    }
    return 'other';
  }

  function badgeClassFor(type) {
    if (type === 'exception' || type === 'page-error' || type === 'error') return 'error';
    const group = groupForType(type);
    if (group === 'screenshot') return 'shot';
    if (group === 'click') return 'click';
    if (group === 'input') return 'input';
    if (group === 'page') return 'page';
    if (group === 'console') return 'console';
    return 'net';
  }

  function typeLabel(type) {
    return EVENT_TYPE_LABELS[type] || type || '事件';
  }

  function statusBucket(rec) {
    if (rec.state === 'failed') return 'failed';
    if (rec.state === 'incomplete') return 'incomplete';
    const status = Number(rec.status) || 0;
    if (status >= 500) return '5xx';
    if (status >= 400) return '4xx';
    if (status >= 300) return '3xx';
    if (status >= 200) return '2xx';
    return 'other';
  }

  function methodClass(method) {
    const value = String(method || 'GET').toLowerCase();
    if (value === 'get') return 'get';
    if (value === 'post') return 'post';
    if (value === 'put' || value === 'patch') return 'put';
    if (value === 'delete') return 'delete';
    return '';
  }

  function networkStatusClass(rec) {
    if (rec.state === 'failed') return 'st-failed';
    if (rec.state === 'incomplete') return 'st-client';
    return `st-${statusBucket(rec) === '2xx' ? 'ok' : statusBucket(rec) === '3xx' ? 'redirect' : statusBucket(rec) === '4xx' ? 'client' : statusBucket(rec) === '5xx' ? 'server' : 'client'}`;
  }

  function networkStatusText(rec) {
    if (rec.state === 'failed') return '失败';
    if (rec.state === 'incomplete') return '未完成';
    return rec.status ? String(rec.status) : '—';
  }

  function targetLabel(target) {
    if (!target || typeof target !== 'object') return '';
    let out = target.tag || '元素';
    if (target.id) out += `#${target.id}`;
    if (Array.isArray(target.classes) && target.classes.length) {
      out += `.${target.classes.slice(0, 2).join('.')}`;
    }
    const label = target.text
      || target.ariaLabel
      || (target.value && !target.valueMasked ? target.value : '');
    if (label) out += ` “${truncate(String(label).replace(/\s+/g, ' '), 38)}”`;
    return out;
  }

  function clickSubject(data) {
    const direct = targetLabel(data.target);
    const action = data.nearestAction ? targetLabel(data.nearestAction) : '';
    if (action && action !== direct) return direct ? `${direct} → ${action}` : action;
    return direct || '页面元素';
  }

  function modifiersText(modifiers) {
    if (!modifiers) return '';
    if (Array.isArray(modifiers)) return modifiers.length ? `${modifiers.join('+')}+` : '';
    if (typeof modifiers !== 'object') return '';
    const names = [];
    if (modifiers.ctrl) names.push('Ctrl');
    if (modifiers.alt) names.push('Alt');
    if (modifiers.shift) names.push('Shift');
    if (modifiers.meta) names.push('Meta');
    return names.length ? `${names.join('+')}+` : '';
  }

  function eventTitle(ev) {
    const d = ev.data || {};
    switch (ev.type) {
      case 'click':
        return `单击 ${clickSubject(d)}${d.isTrusted === false ? '（脚本触发）' : ''}`;
      case 'dblclick':
        return `双击 ${clickSubject(d)}${d.isTrusted === false ? '（脚本触发）' : ''}`;
      case 'auxclick':
        return `辅助点击 ${clickSubject(d)}`;
      case 'contextmenu':
        return `右键 ${clickSubject(d)}`;
      case 'input':
      case 'change': {
        const verb = ev.type === 'input' ? '输入' : '值变更';
        const subject = targetLabel(d.target) || '表单字段';
        if (d.valueMasked) return `${verb} ${subject}（内容已脱敏）`;
        if (Array.isArray(d.files) && d.files.length) {
          return `${verb} ${subject} 文件：${d.files.map((file) => file.name).join('、')}`;
        }
        if (d.value !== undefined && d.value !== null) {
          return `${verb} ${subject} = ${truncate(String(d.value), 90)}`;
        }
        if (d.checked !== undefined) return `${verb} ${subject}（${d.checked ? '选中' : '未选中'}）`;
        return `${verb} ${subject}`;
      }
      case 'submit':
        return `提交表单 ${d.action || targetLabel(d.target) || ''}`;
      case 'focusin':
        return `聚焦 ${targetLabel(d.target) || '元素'}`;
      case 'keydown':
        return `按键 ${modifiersText(d.modifiers)}${d.key || '?'}`;
      case 'scroll':
        return `页面滚动至 (${Math.round(Number(d.scrollX) || 0)}, ${Math.round(Number(d.scrollY) || 0)})`;
      case 'copy':
      case 'cut':
      case 'paste':
        return `${typeLabel(ev.type)} ${targetLabel(d.target) || '页面'}`;
      case 'navigation':
        return `${d.inPage ? '页内导航' : '导航到'} ${truncate(d.url || ev.pageUrl || '', 140)}`;
      case 'page-load':
        return `页面加载完成 ${truncate(d.url || ev.pageUrl || '', 140)}`;
      case 'page-error':
        return `页面错误 ${d.errorDescription || ''}${d.errorCode !== undefined && d.errorCode !== null ? ` (${d.errorCode})` : ''}`;
      case 'address':
        return `地址栏输入 ${truncate(d.input || '', 80)} → ${truncate(d.resolved || '', 100)}`;
      case 'window-open':
        return `请求打开新窗口 ${truncate(d.url || '', 140)}`;
      case 'download':
        return `下载 ${d.filename || d.url || ''}${d.state ? `（${d.state}）` : ''}`;
      case 'console':
        return `控制台 ${String(d.level || 'log').toUpperCase()} ${truncate(d.text || '', 170)}`;
      case 'exception':
        return `未捕获异常 ${truncate(d.text || d.exception || '', 170)}`;
      case 'log':
        return `浏览器日志 [${d.source || 'browser'}] ${String(d.level || '').toUpperCase()} ${truncate(d.text || '', 150)}`;
      case 'screenshot':
        return `${d.kind === 'click' ? '点击快照' : '页面快照'} ${d.width && d.height ? `${d.width}×${d.height}` : ''}`;
      case 'websocket': {
        if (d.action === 'frame') {
          return `WebSocket ${d.direction === 'sent' ? '发送' : '接收'}帧 ${truncate(d.payloadPreview || '', 80)}`;
        }
        if (d.action === 'created') return `WebSocket 连接 ${truncate(d.url || '', 110)}`;
        if (d.action === 'closed') return 'WebSocket 连接已关闭';
        if (d.action === 'handshakeResponse') return `WebSocket 握手响应 ${d.status || ''}`;
        return `WebSocket ${d.action || ''}`;
      }
      case 'debugger':
        return `抓包器 ${truncate(d.message || d.error || '', 150)}`;
      case 'info':
      case 'error':
        return truncate(d.message || d.text || JSON.stringify(d), 190);
      default:
        return truncate(JSON.stringify(d), 190);
    }
  }

  function networkRowInfo(rec) {
    const status = networkStatusText(rec);
    const statusClass = networkStatusClass(rec);
    const size = formatBytes(rec.bodySize || rec.encodedDataLength || 0);
    const duration = formatDuration(rec.durationMs);
    return { status, statusClass, size, duration };
  }

  // Toast and notification --------------------------------------------------

  function notify(message, type = 'info') {
    if (!message) return;
    const text = String(message);
    els.toast.textContent = text;
    els.toast.title = text;
    els.toast.className = `toast${type && type !== 'info' ? ` ${type}` : ''}`;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, type === 'error' ? 4800 : 3200);
  }

  // Address bar --------------------------------------------------------------

  function setSiteIcon(url) {
    let icon = ICONS.page;
    let title = '浏览器内置页面';
    let className = '';
    if (url && url !== 'about:blank') {
      if (url.startsWith('blob:')) {
        icon = ICONS.page;
        title = 'Blob 页面';
        className = 'is-local';
      } else {
        try {
          const parsed = new URL(url);
          if (parsed.protocol === 'https:') {
            icon = ICONS.lock;
            title = 'HTTPS · 连接已加密';
            className = 'is-secure';
          } else if (parsed.protocol === 'http:') {
            icon = ICONS.globe;
            title = 'HTTP · 非加密连接';
          } else if (parsed.protocol === 'file:') {
            icon = ICONS.file;
            title = '本地文件';
            className = 'is-local';
          } else if (parsed.protocol === 'about:') {
            icon = ICONS.page;
            title = '浏览器内置页面';
            className = 'is-local';
          } else {
            icon = ICONS.globe;
            title = parsed.protocol;
          }
        } catch {
          icon = ICONS.globe;
          title = '网页';
        }
      }
    }
    els.siteIcon.innerHTML = icon;
    els.siteIcon.title = title;
    els.siteIcon.className = `site-icon${className ? ` ${className}` : ''}`;
  }

  function focusAddressBar() {
    if (!els.addressInput) return;
    addressEditing = true;
    els.addressInput.focus();
    requestAnimationFrame(() => {
      if (document.activeElement === els.addressInput) els.addressInput.select();
    });
  }

  function syncAddressFromState(force = false) {
    const active = activeTabFromState();
    setSiteIcon(active ? active.url : '');
    if (!active) {
      els.addressInput.value = '';
      return;
    }
    if (force || !addressEditing) {
      els.addressInput.value = displayUrl(active.url);
    }
  }

  function handleAddressFocus() {
    addressEditing = true;
    requestAnimationFrame(() => {
      if (document.activeElement === els.addressInput) els.addressInput.select();
    });
  }

  function handleAddressInput() {
    addressEditing = true;
  }

  function handleAddressBlur() {
    addressEditing = false;
    if (suppressBlurSync) {
      suppressBlurSync = false;
      return;
    }
    syncAddressFromState(true);
  }

  function handleAddressKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      addressEditing = false;
      syncAddressFromState(true);
      els.addressInput.blur();
    }
  }

  async function submitAddress() {
    const value = els.addressInput.value.trim();
    if (!value) {
      notify('请输入网址或搜索内容', 'warning');
      els.addressInput.focus();
      return;
    }
    const active = activeTabFromState();
    if (!active) {
      notify('没有可用的标签页', 'error');
      return;
    }
    let result;
    try {
      result = await sim.navigate(active.id, value);
    } catch (error) {
      result = { ok: false, error: error?.message || String(error) };
    }
    if (!result || !result.ok) {
      notify(result?.error || '无法打开该地址', 'error');
      els.addressInput.focus();
      return;
    }
    addressEditing = false;
    els.addressInput.value = displayUrl(result.url || value);
    if (document.activeElement === els.addressInput) {
      suppressBlurSync = true;
      els.addressInput.blur();
    }
  }

  function handlePageFocused() {
    if (!addressEditing && document.activeElement !== els.addressInput) return;
    addressEditing = false;
    if (document.activeElement === els.addressInput) els.addressInput.blur();
    syncAddressFromState(true);
  }

  // Tabs ---------------------------------------------------------------------

  function tabSignature(nextState) {
    const tabs = (nextState.tabs || []).map((tab) => ({
      id: tab.id,
      title: tab.title,
      url: tab.url,
      favicon: tab.favicon,
      loading: tab.loading,
    }));
    return `${nextState.activeTabId || ''}|${JSON.stringify(tabs)}`;
  }

  function buildTabLetter(tabTitle) {
    return (String(tabTitle || '').trim().charAt(0) || '·').toUpperCase();
  }

  function renderTabs(force = false) {
    if (!state) return;
    const signature = tabSignature(state);
    if (!force && signature === tabsSignature) return;
    tabsSignature = signature;

    const fragment = document.createDocumentFragment();
    for (const tab of state.tabs) {
      const isActive = tab.id === state.activeTabId;
      const title = displayTabTitle(tab);
      const tabEl = el('div', `tab${isActive ? ' is-active' : ''}`);
      tabEl.dataset.tabId = tab.id;
      tabEl.setAttribute('role', 'tab');
      tabEl.setAttribute('aria-selected', isActive ? 'true' : 'false');
      tabEl.tabIndex = isActive ? 0 : -1;
      tabEl.title = `${title}${tab.url ? `\n${tab.url}` : ''}`;

      const iconWrap = el('span', 'tab-icon');
      if (tab.loading) {
        iconWrap.appendChild(el('span', 'tab-spinner'));
      } else if (validFavicon(tab.favicon)) {
        const image = document.createElement('img');
        image.alt = '';
        image.src = tab.favicon;
        image.draggable = false;
        image.addEventListener('error', () => {
          iconWrap.textContent = '';
          iconWrap.appendChild(el('span', 'tab-letter', buildTabLetter(title)));
        });
        iconWrap.appendChild(image);
      } else {
        iconWrap.appendChild(el('span', 'tab-letter', buildTabLetter(title)));
      }
      tabEl.appendChild(iconWrap);
      tabEl.appendChild(el('span', 'tab-title', title));

      const closeBtn = el('button', 'tab-close');
      closeBtn.type = 'button';
      closeBtn.title = '关闭标签页 (Ctrl+W)';
      closeBtn.setAttribute('aria-label', '关闭标签页');
      closeBtn.innerHTML = ICONS.closeSmall;
      closeBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        closeTabById(tab.id);
      });
      closeBtn.addEventListener('auxclick', (event) => event.stopPropagation());
      tabEl.appendChild(closeBtn);

      tabEl.addEventListener('click', () => activateTabById(tab.id));
      tabEl.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activateTabById(tab.id);
        }
      });
      tabEl.addEventListener('auxclick', (event) => {
        if (event.button === 1) {
          event.preventDefault();
          closeTabById(tab.id);
        }
      });
      fragment.appendChild(tabEl);
    }

    els.tabs.replaceChildren(fragment);
    const activeEl = els.tabs.querySelector('.tab.is-active');
    if (activeEl) {
      requestAnimationFrame(() => {
        if (activeEl.isConnected) activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      });
    }
  }

  async function activateTabById(tabId) {
    try {
      const result = await sim.activateTab(tabId);
      if (result && result.ok === false && result.error) notify(result.error, 'error');
    } catch (error) {
      notify(error?.message || '切换标签页失败', 'error');
    }
  }

  async function closeTabById(tabId) {
    try {
      const result = await sim.closeTab(tabId);
      if (result && result.ok === false && result.error) notify(result.error, 'error');
    } catch (error) {
      notify(error?.message || '关闭标签页失败', 'error');
    }
  }

  // Toolbar state ------------------------------------------------------------

  function updateNavButtons(active) {
    els.backBtn.disabled = !active || !active.canGoBack;
    els.forwardBtn.disabled = !active || !active.canGoForward;
    els.homeBtn.disabled = !active;
    els.reloadBtn.disabled = !active;
  }

  function updateReloadButton(active) {
    const loading = Boolean(active && active.loading);
    els.reloadIcon.innerHTML = loading ? ICON_STOP : ICON_RELOAD;
    els.reloadBtn.title = loading ? '停止加载' : '重新加载 (F5)';
    els.reloadBtn.setAttribute('aria-label', loading ? '停止加载' : '重新加载');
    els.root.classList.toggle('is-loading', loading);
  }

  function updateStatsDisplay() {
    const stats = (state && state.stats) || {};
    els.statClicks.textContent = formatCount(stats.clicks || 0);
    els.statInputs.textContent = formatCount(stats.inputs || 0);
    els.statNetwork.textContent = formatCount(stats.network || 0);
    els.statConsole.textContent = formatCount(stats.console || 0);
    els.statErrors.textContent = formatCount(stats.errors || 0);
    els.statScreenshots.textContent = formatCount(stats.screenshots || 0);
    els.statErrors.parentElement.classList.toggle('is-alert', Number(stats.errors) > 0);
    els.eventsCount.textContent = formatCount(stats.events || 0);
    els.networkCount.textContent = formatCount(stats.network || 0);
    els.auditCount.textContent = formatCompactCount(stats.events || 0);
    els.auditBtn.title = `已记录 ${formatCount(stats.events || 0)} 条事件、${formatCount(stats.network || 0)} 个网络请求（Ctrl+Shift+L）`;
  }

  function updateSessionDisplay() {
    if (!state) return;
    const session = state.sessionId || '未开始';
    els.sessionName.textContent = session;
    els.sessionLine.title = state.sessionDir || '';
  }

  function updateCaptureChip(active) {
    const stats = (state && state.stats) || {};
    let label = '记录中';
    let title = '当前会话正在记录页面点击、网络响应与控制台信息';
    let className = '';
    if (!stats.accepting) {
      label = '已停止';
      title = '会话记录已停止';
      className = ' is-offline';
    } else if (active && active.captureError) {
      label = '抓包异常';
      title = active.captureError;
      className = ' is-warning';
    } else if (active) {
      title = `正在记录 · ${state.sessionDir || ''}`;
    }
    els.captureChip.className = `capture-chip${className}`;
    els.captureChip.title = title;
    els.captureLabel.textContent = label;
  }

  function applyState(nextState, options = {}) {
    if (!nextState) return;
    const previousState = state;
    const wasPanelOpen = Boolean(previousState && previousState.panelOpen);
    state = nextState;
    const active = activeTabFromState();

    // If the active tab changed while the user was editing the address, the
    // draft belongs to the old tab and must be dropped.
    if (activeIdBefore !== (active ? active.id : null)) {
      addressEditing = false;
    }

    els.root.classList.toggle('panel-closed', !state.panelOpen);
    els.auditBtn.setAttribute('aria-pressed', state.panelOpen ? 'true' : 'false');

    renderTabs(false);
    updateNavButtons(active);
    updateReloadButton(active);
    updateStatsDisplay();
    updateSessionDisplay();
    updateCaptureChip(active);
    syncAddressFromState(false);

    if (active && active.captureError) {
      if (active.captureError !== lastCaptureErrorShown) {
        lastCaptureErrorShown = active.captureError;
        notify(active.captureError, 'warning');
      }
    } else if (lastCaptureErrorShown) {
      lastCaptureErrorShown = '';
    }

    if (!options.initial && state.panelOpen && !wasPanelOpen) {
      schedulePanelRender();
    }

    activeIdBefore = active ? active.id : null;
  }

  // Panel rendering ----------------------------------------------------------

  function schedulePanelRender() {
    if (panelRenderTimer) return;
    panelRenderTimer = setTimeout(() => {
      panelRenderTimer = null;
      renderPanelList();
    }, 80);
  }

  function populatePanelFilter() {
    const options = FILTER_OPTIONS[panelTab] || FILTER_OPTIONS.events;
    const fragment = document.createDocumentFragment();
    for (const option of options) {
      const node = document.createElement('option');
      node.value = option.value;
      node.textContent = option.label;
      fragment.appendChild(node);
    }
    els.panelFilter.replaceChildren(fragment);
    els.panelFilter.value = panelFilter;
  }

  function setPanelTab(tab) {
    if (tab !== 'events' && tab !== 'network') return;
    if (panelTab === tab) return;
    panelTab = tab;
    panelSearch = '';
    panelFilter = 'all';
    els.panelSearch.value = '';
    const isEvents = tab === 'events';
    els.eventsTabBtn.classList.toggle('is-active', isEvents);
    els.networkTabBtn.classList.toggle('is-active', !isEvents);
    els.eventsTabBtn.setAttribute('aria-selected', isEvents ? 'true' : 'false');
    els.networkTabBtn.setAttribute('aria-selected', isEvents ? 'false' : 'true');
    populatePanelFilter();
    renderPanelList();
  }

  function emptyListView(messageTitle, messageText) {
    const wrap = el('div', 'pl-empty');
    wrap.innerHTML = ICONS.inbox;
    wrap.appendChild(el('strong', '', messageTitle));
    wrap.appendChild(document.createTextNode(messageText));
    return wrap;
  }

  function ensureItemDetail(details, key, entry) {
    let container = details.querySelector('.pl-detail');
    if (container) return;
    container = el('div', 'pl-detail');
    let text;
    try {
      text = JSON.stringify(entry, null, 2);
    } catch {
      text = String(entry);
    }
    container.appendChild(el('pre', '', text));
    details.appendChild(container);
  }

  function attachItemBehavior(details, key, entry) {
    const opened = expandedItems.has(key);
    if (opened) details.open = true;
    details.addEventListener('toggle', () => {
      if (details.open) {
        expandedItems.add(key);
        if (expandedItems.size > 800) {
          const first = expandedItems.values().next().value;
          expandedItems.delete(first);
        }
        ensureItemDetail(details, key, entry);
      } else {
        expandedItems.delete(key);
      }
    });
    if (opened) ensureItemDetail(details, key, entry);
  }

  function createEventItem(ev) {
    const key = `ev:${ev.id}`;
    const details = el('details', 'pl-item');
    details.dataset.key = key;
    const summary = el('summary', 'pl-summary');
    summary.appendChild(el('span', 'pl-chevron', '▶'));
    const content = el('div', 'pl-content');

    const line1 = el('div', 'pl-line');
    line1.appendChild(el('span', 'pl-time', formatTime(ev.ts)));
    line1.appendChild(el('span', `pl-badge ${badgeClassFor(ev.type)}`, typeLabel(ev.type)));
    const host = hostLabel(ev.pageUrl);
    if (host) line1.appendChild(el('span', 'pl-host', host));

    const title = eventTitle(ev);
    const line2 = el('div', 'pl-line');
    const titleNode = el('div', 'pl-title', title);
    titleNode.title = `${title}${ev.pageUrl ? `\n${ev.pageUrl}` : ''}`;
    line2.appendChild(titleNode);

    content.appendChild(line1);
    content.appendChild(line2);
    summary.appendChild(content);
    details.appendChild(summary);
    attachItemBehavior(details, key, ev);
    return details;
  }

  function createNetworkItem(record) {
    const key = `net:${record.id}`;
    const info = networkRowInfo(record);
    const details = el('details', 'pl-item');
    details.dataset.key = key;
    const summary = el('summary', 'pl-summary');
    summary.appendChild(el('span', 'pl-chevron', '▶'));
    const content = el('div', 'pl-content');

    const line1 = el('div', 'pl-line');
    line1.appendChild(el('span', 'pl-time', formatTime(record.ts)));
    line1.appendChild(el('span', `pl-method ${methodClass(record.method)}`, record.method || 'GET'));
    line1.appendChild(el('span', `pl-status ${info.statusClass}`, info.status));
    line1.appendChild(el('span', 'pl-duration', `${info.size} · ${info.duration}`));

    const line2 = el('div', 'pl-line');
    const urlNode = el('div', 'pl-url', record.url || '');
    urlNode.title = record.url || '';
    line2.appendChild(urlNode);

    content.appendChild(line1);
    content.appendChild(line2);
    summary.appendChild(content);
    details.appendChild(summary);
    attachItemBehavior(details, key, record);
    return details;
  }

  function entryMatchesText(entry, tokens) {
    if (!tokens.length) return true;
    const text = getSearchText(entry);
    return tokens.every((token) => text.includes(token));
  }

  function renderPanelList() {
    if (!state || !state.panelOpen) return;
    const list = els.panelList;
    const tokens = panelSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const source = panelTab === 'events' ? events : network;
    const totalKnown = panelTab === 'events'
      ? Number(state.stats?.events || 0)
      : Number(state.stats?.network || 0);
    const filtered = source.filter((entry) => {
      if (panelTab === 'events') {
        if (panelFilter !== 'all' && groupForType(entry.type) !== panelFilter) return false;
      } else if (panelFilter !== 'all' && statusBucket(entry) !== panelFilter) {
        return false;
      }
      return entryMatchesText(entry, tokens);
    });
    const ordered = filtered.slice().reverse();

    const nearTop = list.scrollTop < 28;
    const previousScroll = list.scrollTop;
    const fragment = document.createDocumentFragment();

    if (totalKnown > source.length) {
      fragment.appendChild(el(
        'div',
        'pl-note',
        `共 ${formatCount(totalKnown)} 条，实时面板仅保留最近 ${formatCount(source.length)} 条；完整记录见日志文件。`,
      ));
    }

    if (!ordered.length) {
      const isEvents = panelTab === 'events';
      if (source.length) {
        fragment.appendChild(emptyListView('没有匹配项', '试试更换筛选类型或搜索关键词。'));
      } else if (isEvents) {
        fragment.appendChild(emptyListView('等待操作', '点击、输入、表单提交、导航与控制台信息会实时显示在这里。'));
      } else {
        fragment.appendChild(emptyListView('等待网络请求', '页面发出的 Fetch、XHR、文档、脚本、图片等请求会显示在这里。'));
      }
    } else {
      for (const entry of ordered) {
        fragment.appendChild(panelTab === 'events' ? createEventItem(entry) : createNetworkItem(entry));
      }
    }

    list.replaceChildren(fragment);
    list.scrollTop = nearTop ? 0 : previousScroll;
  }

  function onPanelSearchInput() {
    panelSearch = els.panelSearch.value;
    schedulePanelRender();
  }

  function onPanelFilterChange() {
    panelFilter = els.panelFilter.value;
    schedulePanelRender();
  }

  // Log entries --------------------------------------------------------------

  function addEntry(kind, entry, queueRender = true) {
    if (!entry || typeof entry !== 'object') return;
    const list = kind === 'event' ? events : kind === 'network' ? network : null;
    if (!list) return;
    if (entry.id && list.some((item) => item.id === entry.id)) return;
    list.push(entry);
    const limit = kind === 'event' ? MAX_LOCAL_EVENTS : MAX_LOCAL_NETWORK;
    while (list.length > limit) list.shift();
    const matchingTab = (kind === 'event' && panelTab === 'events')
      || (kind === 'network' && panelTab === 'network');
    if (queueRender && matchingTab && state && state.panelOpen) schedulePanelRender();
  }

  function handleLogEntry(payload) {
    if (!payload || !payload.entry) return;
    if (bootstrapping) {
      pendingLogs.push(payload);
      return;
    }
    addEntry(payload.kind, payload.entry);
  }

  function handleState(nextState) {
    if (!nextState) return;
    if (bootstrapping) {
      pendingState = nextState;
      return;
    }
    applyState(nextState);
  }

  function handleNotification(notification) {
    if (!notification || !notification.message) return;
    notify(notification.message, notification.type || 'info');
  }

  // Event handlers -----------------------------------------------------------

  function getActiveTab() {
    return activeTabFromState();
  }

  async function runTabCommand(command) {
    const active = getActiveTab();
    if (!active) return;
    try {
      const result = await command(active.id);
      if (result && result.ok === false && result.error) notify(result.error, 'error');
    } catch (error) {
      notify(error?.message || '操作失败', 'error');
    }
  }

  async function onNewTab() {
    try {
      const result = await sim.newTab();
      if (!result || !result.ok) notify(result?.error || '无法新建标签页', 'error');
    } catch (error) {
      notify(error?.message || '无法新建标签页', 'error');
    }
  }

  async function onTogglePanel() {
    try {
      const result = await sim.togglePanel();
      if (result && result.ok === false && result.error) notify(result.error, 'error');
    } catch (error) {
      notify(error?.message || '切换审查面板失败', 'error');
    }
  }

  async function onReloadClick() {
    const active = getActiveTab();
    if (!active) return;
    await runTabCommand((tabId) => (active.loading ? sim.stop(tabId) : sim.reload(tabId)));
  }

  async function openLogsFolder() {
    if (openFolderBusy) return;
    openFolderBusy = true;
    try {
      const result = await sim.openLogsFolder();
      if (!result || !result.ok) {
        notify(result?.error || '无法打开日志目录', 'error');
      } else {
        notify('已打开日志目录', 'info');
      }
    } catch (error) {
      notify(error?.message || '无法打开日志目录', 'error');
    } finally {
      openFolderBusy = false;
    }
  }

  async function openNetworkMarkdown() {
    if (openNetworkMdBusy) return;
    openNetworkMdBusy = true;
    els.openNetworkMdBtn.disabled = true;
    try {
      const result = await sim.openNetworkMarkdown();
      if (!result || !result.ok) {
        notify(result?.error || '无法生成网络 Markdown', 'error');
      } else {
        notify('网络 Markdown 已生成并打开', 'info');
      }
    } catch (error) {
      notify(error?.message || '无法生成网络 Markdown', 'error');
    } finally {
      openNetworkMdBusy = false;
      els.openNetworkMdBtn.disabled = false;
    }
  }

  async function openReport() {
    if (openReportBusy) return;
    openReportBusy = true;
    els.openReportBtn.disabled = true;
    els.openReportLabel.textContent = '生成中…';
    try {
      const result = await sim.openReport();
      if (!result || !result.ok) {
        notify(result?.error || '无法生成审查报告', 'error');
      } else {
        notify('审查报告已生成并打开', 'info');
      }
    } catch (error) {
      notify(error?.message || '无法生成审查报告', 'error');
    } finally {
      openReportBusy = false;
      els.openReportBtn.disabled = false;
      els.openReportLabel.textContent = '审查报告';
    }
  }

  function bindEvents() {
    els.addressForm.addEventListener('submit', (event) => {
      event.preventDefault();
      void submitAddress();
    });
    els.addressInput.addEventListener('focus', handleAddressFocus);
    els.addressInput.addEventListener('input', handleAddressInput);
    els.addressInput.addEventListener('blur', handleAddressBlur);
    els.addressInput.addEventListener('keydown', handleAddressKeyDown);

    els.backBtn.addEventListener('click', () => runTabCommand((tabId) => sim.goBack(tabId)));
    els.forwardBtn.addEventListener('click', () => runTabCommand((tabId) => sim.goForward(tabId)));
    els.reloadBtn.addEventListener('click', () => void onReloadClick());
    els.homeBtn.addEventListener('click', () => runTabCommand((tabId) => sim.home(tabId)));
    els.newTabBtn.addEventListener('click', () => void onNewTab());
    els.auditBtn.addEventListener('click', () => void onTogglePanel());
    els.panelCloseBtn.addEventListener('click', () => void onTogglePanel());

    els.eventsTabBtn.addEventListener('click', () => setPanelTab('events'));
    els.networkTabBtn.addEventListener('click', () => setPanelTab('network'));
    els.panelSearch.addEventListener('input', onPanelSearchInput);
    els.panelFilter.addEventListener('change', onPanelFilterChange);
    els.openFolderBtn.addEventListener('click', () => void openLogsFolder());
    els.openNetworkMdBtn.addEventListener('click', () => void openNetworkMarkdown());
    els.openReportBtn.addEventListener('click', () => void openReport());
  }

  // Boot ---------------------------------------------------------------------

  async function boot() {
    bindEvents();
    bootstrapping = true;

    sim.onState(handleState);
    sim.onLogEntry(handleLogEntry);
    sim.onFocusAddress(focusAddressBar);
    sim.onNotification(handleNotification);
    sim.onPageFocused(handlePageFocused);

    try {
      const snapshot = await sim.getSnapshot();
      const snapshotState = snapshot && snapshot.state ? snapshot.state : null;
      events = (snapshot && Array.isArray(snapshot.events) ? snapshot.events : []).slice(-MAX_LOCAL_EVENTS);
      network = (snapshot && Array.isArray(snapshot.network) ? snapshot.network : []).slice(-MAX_LOCAL_NETWORK);
      bootstrapping = false;
      if (snapshotState) applyState(snapshotState, { initial: true });
      populatePanelFilter();
      renderPanelList();
      const bufferedLogs = pendingLogs;
      pendingLogs = [];
      for (const payload of bufferedLogs) addEntry(payload.kind, payload.entry, false);
      if (pendingState) {
        const latest = pendingState;
        pendingState = null;
        applyState(latest);
      }
      if (state && state.panelOpen) renderPanelList();
    } catch (error) {
      bootstrapping = false;
      notify(error?.message || '无法读取初始会话状态', 'error');
    }

    // The main process focuses the address bar after initialization. Asking
    // again once the renderer listeners are wired makes this reliable even if
    // the first focus broadcast arrived before this script was ready.
    try {
      await sim.focusAddress();
    } catch {
      // Focus is optional.
    }
  }

  void boot();
})();
