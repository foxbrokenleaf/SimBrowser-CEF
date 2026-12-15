'use strict';

/*
 * CEF transport for the browser chrome UI. This file stands in for the
 * Electron preload bridge: every UI operation is a JSON message routed to the
 * browser process through CEF's message router. Target pages never receive the
 * privileged shell methods; the C++ side validates the originating browser.
 */
(() => {
  const listeners = {
    state: [],
    log: [],
    focusAddress: [],
    pageFocused: [],
    notification: [],
  };

  let cursor = { events: 0, network: 0 };
  let polling = false;
  let disposed = false;

  function query(request) {
    return new Promise((resolve) => {
      if (typeof window.cefQuery !== 'function') {
        resolve({ ok: false, error: 'CEF 消息桥尚未就绪' });
        return;
      }
      try {
        window.cefQuery({
          request: 'shell:' + request,
          onSuccess: (response) => {
            try {
              resolve(JSON.parse(response));
            } catch (error) {
              resolve({ ok: false, error: '无法解析主进程响应' });
            }
          },
          onFailure: (code, message) => resolve({
            ok: false,
            error: message || ('CEF 调用失败（' + code + '）'),
          }),
          persistent: false,
        });
      } catch (error) {
        resolve({ ok: false, error: error && error.message ? error.message : 'CEF 调用失败' });
      }
    });
  }

  function call(method, params) {
    return query(JSON.stringify({ method, params: params || {} }));
  }

  function emit(type, value) {
    const list = listeners[type];
    if (!list) return;
    for (const callback of list) {
      try {
        callback(value);
      } catch (error) {
        // A broken listener must not take down the polling loop.
        console.error('SimBrowser UI listener failed:', error);
      }
    }
  }

  function dispatchUpdates(result) {
    if (!result || !result.ok) return;
    if (result.state) emit('state', result.state);
    if (Array.isArray(result.events)) {
      for (const entry of result.events) emit('log', { kind: 'event', entry });
    }
    if (Array.isArray(result.network)) {
      for (const entry of result.network) emit('log', { kind: 'network', entry });
    }
    if (result.cursor) {
      cursor = {
        events: Number(result.cursor.events) || 0,
        network: Number(result.cursor.network) || 0,
      };
    }
  }

  async function poll() {
    if (disposed || !polling) return;
    try {
      const result = await call('getUpdates', cursor);
      dispatchUpdates(result);
    } catch (error) {
      // Keep polling; transient failures happen while the browser is closing.
    }
    if (!disposed && polling) setTimeout(poll, 250);
  }

  function startPolling() {
    if (polling) return;
    polling = true;
    setTimeout(poll, 250);
  }

  function focusAddressInput() {
    const input = document.getElementById('addressInput');
    if (!input) return;
    input.focus();
    input.select();
  }

  const sim = {
    async getSnapshot() {
      const result = await call('getSnapshot');
      if (result && result.ok) {
        if (result.cursor) {
          cursor = {
            events: Number(result.cursor.events) || 0,
            network: Number(result.cursor.network) || 0,
          };
        }
        startPolling();
      }
      return result;
    },
    navigate: (tabId, input) => call('navigate', { tabId, input }),
    goBack: (tabId) => call('goBack', { tabId }),
    goForward: (tabId) => call('goForward', { tabId }),
    reload: (tabId) => call('reload', { tabId }),
    stop: (tabId) => call('stop', { tabId }),
    home: (tabId) => call('home', { tabId }),
    newTab: () => call('newTab'),
    closeTab: (tabId) => call('closeTab', { tabId }),
    activateTab: (tabId) => call('activateTab', { tabId }),
    togglePanel: () => call('togglePanel'),
    openLogsFolder: () => call('openLogsFolder'),
    openNetworkMarkdown: () => call('openNetworkMarkdown'),
    openReport: () => call('openReport'),
    focusAddress: () => {
      window.__simFocusAddress();
      return Promise.resolve({ ok: true });
    },
    onState: (callback) => {
      if (typeof callback === 'function') listeners.state.push(callback);
    },
    onLogEntry: (callback) => {
      if (typeof callback === 'function') listeners.log.push(callback);
    },
    onFocusAddress: (callback) => {
      if (typeof callback === 'function') listeners.focusAddress.push(callback);
    },
    onPageFocused: (callback) => {
      if (typeof callback === 'function') listeners.pageFocused.push(callback);
    },
    onNotification: (callback) => {
      if (typeof callback === 'function') listeners.notification.push(callback);
    },
  };

  window.sim = sim;

  window.__simFocusAddress = () => {
    if (listeners.focusAddress.length) {
      emit('focusAddress');
    } else {
      focusAddressInput();
    }
  };
  window.__simPageFocused = () => emit('pageFocused');
  window.__simNotify = (message, type) => {
    if (message) emit('notification', { message: String(message), type: type || 'info' });
  };

  function reportLayout() {
    const area = document.getElementById('browserArea');
    if (!area) return;
    const rect = area.getBoundingClientRect();
    call('layout', {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
      dpr: window.devicePixelRatio || 1,
    });
  }

  function scheduleLayout() {
    requestAnimationFrame(() => setTimeout(reportLayout, 0));
  }

  window.addEventListener('load', scheduleLayout);
  window.addEventListener('resize', scheduleLayout);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scheduleLayout);
  } else {
    scheduleLayout();
  }

  const area = document.getElementById('browserArea');
  if (area && typeof ResizeObserver === 'function') {
    new ResizeObserver(scheduleLayout).observe(area);
  }
})();
