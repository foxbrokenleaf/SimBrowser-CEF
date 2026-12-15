'use strict';

const { extensionForBody, isTextualMime } = require('./mime');

const MB = 1024 * 1024;
const NETWORK_BUFFER_PER_RESOURCE = 16 * MB;
const NETWORK_BUFFER_TOTAL = 128 * MB;
const MAX_POST_DATA_SIZE = 64 * 1024;
const MAX_SAVED_BODY_BYTES = 16 * MB;
const MAX_BODY_PREVIEW_CHARS = 3000;
const MAX_EVENT_TEXT = 8000;
const MAX_WS_PREVIEW = 2500;
const COMMAND_TIMEOUT_MS = 8000;

function errorMessage(error) {
  if (!error) return '未知错误';
  if (typeof error === 'string') return error;
  return error.message || String(error);
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 超时（${ms}ms）`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function describeRemoteObject(arg) {
  if (!arg || typeof arg !== 'object') return String(arg);
  if ('value' in arg) {
    if (typeof arg.value === 'string') return arg.value;
    if (arg.value && typeof arg.value === 'object') {
      try {
        return JSON.stringify(arg.value);
      } catch {
        return arg.description || '[object]';
      }
    }
    return String(arg.value);
  }
  if (arg.unserializableValue !== undefined) return String(arg.unserializableValue);
  if (arg.type === 'undefined') return 'undefined';
  if (arg.description !== undefined) return String(arg.description);
  return arg.type || '?';
}

function formatStackTrace(stackTrace) {
  if (!stackTrace || !Array.isArray(stackTrace.callFrames) || !stackTrace.callFrames.length) return '';
  return stackTrace.callFrames.slice(0, 12).map((frame) => {
    const name = frame.functionName || '<anonymous>';
    return `at ${name} (${frame.url || '?'}:${(frame.lineNumber ?? 0) + 1}:${(frame.columnNumber ?? 0) + 1})`;
  }).join('\n').slice(0, 4000);
}

function objectWithKeys(value) {
  return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0
    ? value
    : null;
}

function headerObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

/**
 * Captures a single tab through the Chrome DevTools Protocol. The debugger is
 * attached to the Chromium renderer owned by the page, so all requests made by
 * the page (fetch, XHR, scripts, images, WebSockets, ...) are observed without
 * modifying the page itself.
 */
class NetworkRecorder {
  constructor({ webContents, tabId, logger, getPageInfo, onCaptureState }) {
    this.webContents = webContents;
    this.tabId = tabId;
    this.logger = logger;
    this.getPageInfo = typeof getPageInfo === 'function' ? getPageInfo : () => ({});
    this.onCaptureState = typeof onCaptureState === 'function' ? onCaptureState : () => {};
    this.pending = new Map();
    this.finishing = new Set();
    this.webSockets = new Map();
    this.attached = false;
    this.enabled = false;
    this.disposed = false;
    this.captureError = null;
    this._onMessageBound = this._onMessage.bind(this);
    this._onDetachBound = this._onDetach.bind(this);
  }

  _context() {
    const info = this.getPageInfo() || {};
    return {
      tabId: this.tabId,
      pageUrl: typeof info.url === 'string' ? info.url : '',
      pageTitle: typeof info.title === 'string' ? info.title : '',
    };
  }

  _record(type, data) {
    try {
      return this.logger.recordEvent(type, data, this._context());
    } catch {
      return null;
    }
  }

  _setCaptureState(enabled, error) {
    this.enabled = enabled;
    this.captureError = error || null;
    try {
      this.onCaptureState({ enabled, error: this.captureError });
    } catch {
      // UI notifications must not break capture.
    }
  }

  async _send(method, params, timeoutMs = COMMAND_TIMEOUT_MS) {
    if (this.disposed) throw new Error('抓包器已关闭');
    return withTimeout(this.webContents.debugger.sendCommand(method, params), timeoutMs, method);
  }

  async attach() {
    if (this.disposed) return;
    const dbg = this.webContents.debugger;
    try {
      if (!dbg.isAttached()) dbg.attach('1.3');
      this.attached = true;
      dbg.on('message', this._onMessageBound);
      dbg.on('detach', this._onDetachBound);
    } catch (error) {
      const message = `无法附加调试器：${errorMessage(error)}`;
      this._setCaptureState(false, message);
      this._record('debugger', { action: 'attach', message });
      return;
    }

    try {
      const results = await Promise.allSettled([
        this._send('Network.enable', {
          maxTotalBufferSize: NETWORK_BUFFER_TOTAL,
          maxResourceBufferSize: NETWORK_BUFFER_PER_RESOURCE,
          maxPostDataSize: MAX_POST_DATA_SIZE,
        }),
        this._send('Runtime.enable', {}),
        this._send('Log.enable', {}),
      ]);
      const errors = results
        .filter((result) => result.status === 'rejected')
        .map((result) => errorMessage(result.reason));
      if (errors.length) {
        const message = `抓包能力初始化不完整：${errors.join('；')}`;
        this._setCaptureState(false, message);
        this._record('debugger', { action: 'enable', message });
      } else {
        this._setCaptureState(true, null);
      }
    } catch (error) {
      const message = `抓包能力初始化失败：${errorMessage(error)}`;
      this._setCaptureState(false, message);
      this._record('debugger', { action: 'enable', message });
    }
  }

  _onDetach(event, reason) {
    if (this.disposed) return;
    this.attached = false;
    const detail = `调试器已断开：${reason || 'unknown'}`;
    this._setCaptureState(false, detail);
    if (!this.webContents.isDestroyed()) {
      this._record('debugger', { action: 'detach', message: detail });
    }
  }

  _onMessage(event, method, params) {
    if (this.disposed) return;
    try {
      switch (method) {
        case 'Network.requestWillBeSent':
          this._onRequestWillBeSent(params);
          break;
        case 'Network.requestWillBeSentExtraInfo':
          this._onRequestExtraInfo(params);
          break;
        case 'Network.responseReceivedExtraInfo':
          this._onResponseExtraInfo(params);
          break;
        case 'Network.responseReceived':
          this._onResponseReceived(params);
          break;
        case 'Network.loadingFinished':
          this._onLoadingFinished(params);
          break;
        case 'Network.loadingFailed':
          this._onLoadingFailed(params);
          break;
        case 'Network.webSocketCreated':
          this._onWebSocketCreated(params);
          break;
        case 'Network.webSocketWillSendHandshakeRequest':
          this._onWebSocketHandshakeRequest(params);
          break;
        case 'Network.webSocketHandshakeResponseReceived':
          this._onWebSocketHandshakeResponse(params);
          break;
        case 'Network.webSocketFrameReceived':
          this._onWebSocketFrame(params, 'received');
          break;
        case 'Network.webSocketFrameSent':
          this._onWebSocketFrame(params, 'sent');
          break;
        case 'Network.webSocketClosed':
          this._onWebSocketClosed(params);
          break;
        case 'Runtime.consoleAPICalled':
          this._onConsoleApiCalled(params);
          break;
        case 'Runtime.exceptionThrown':
          this._onExceptionThrown(params);
          break;
        case 'Log.entryAdded':
          this._onLogEntryAdded(params);
          break;
        default:
          break;
      }
    } catch (error) {
      this._record('error', { message: `处理抓包事件 ${method} 失败：${errorMessage(error)}` });
    }
  }

  // Network ----------------------------------------------------------------

  _onRequestWillBeSent(params) {
    const requestId = params.requestId;
    const existing = this.pending.get(requestId);
    if (existing) {
      this.pending.delete(requestId);
      if (params.redirectResponse) {
        this._finishRedirect(existing, params.redirectResponse);
      } else {
        this._finishRecord(existing, { state: 'incomplete' });
      }
    }

    const request = params.request || {};
    const initiator = params.initiator || {};
    const frame = Array.isArray(initiator.stack?.callFrames) ? initiator.stack.callFrames[0] : null;
    const pageInfo = this.getPageInfo() || {};
    const meta = {
      tabId: this.tabId,
      requestId,
      method: request.method || 'GET',
      url: request.url || '',
      resourceType: params.type || 'Other',
      pageUrl: params.documentURL || pageInfo.url || '',
      initiatorType: initiator.type || '',
      initiatorUrl: initiator.url || (frame && frame.url) || '',
    };
    const rec = this.logger.beginNetwork(meta);
    if (!rec) return;

    rec.requestId = requestId;
    rec.resourceType = meta.resourceType;
    rec.cdpRequestHeaders = headerObject(request.headers);
    rec.request = request;
    rec.hasPostData = Boolean(request.hasPostData);
    rec.postData = typeof request.postData === 'string' ? request.postData : '';
    rec.documentURL = params.documentURL || '';
    rec.frameId = params.frameId || '';
    rec.timing = null;
    this.pending.set(requestId, rec);
  }

  _onRequestExtraInfo(params) {
    const rec = this.pending.get(params.requestId);
    if (!rec) return;
    const headers = objectWithKeys(params.headers);
    if (headers) rec.extraRequestHeaders = headers;
    if (Array.isArray(params.associatedCookies) && params.associatedCookies.length) {
      rec.associatedCookies = params.associatedCookies;
    }
  }

  _onResponseExtraInfo(params) {
    const rec = this.pending.get(params.requestId);
    if (!rec) return;
    const headers = objectWithKeys(params.headers);
    if (headers) rec.responseHeadersExtra = headers;
    if (typeof params.statusCode === 'number') {
      rec.statusExtra = params.statusCode;
      rec.status = params.statusCode;
    }
    if (Array.isArray(params.blockedCookies) && params.blockedCookies.length) {
      rec.blockedCookies = params.blockedCookies;
    }
  }

  _onResponseReceived(params) {
    const rec = this.pending.get(params.requestId);
    if (!rec) return;
    const response = params.response || {};
    rec.status = (typeof rec.statusExtra === 'number' ? rec.statusExtra : response.status) ?? null;
    rec.statusText = response.statusText || '';
    rec.cdpResponseHeaders = headerObject(response.headers);
    rec.response = {
      mimeType: response.mimeType || '',
      protocol: response.protocol || '',
      remoteIPAddress: response.remoteIPAddress || '',
      remotePort: response.remotePort ?? null,
      fromDiskCache: Boolean(response.fromDiskCache),
      fromServiceWorker: Boolean(response.fromServiceWorker),
      securityState: response.securityState || '',
      timing: response.timing || null,
    };
    rec.mimeType = response.mimeType || '';
    rec.protocol = response.protocol || '';
    rec.remoteIPAddress = response.remoteIPAddress || '';
    rec.remotePort = response.remotePort ?? null;
    rec.fromDiskCache = Boolean(response.fromDiskCache);
    rec.fromServiceWorker = Boolean(response.fromServiceWorker);
    rec.securityState = response.securityState || '';
  }

  _onLoadingFinished(params) {
    const rec = this.pending.get(params.requestId);
    if (!rec) return;
    this.pending.delete(params.requestId);
    rec.encodedDataLength = Number.isFinite(params.encodedDataLength) ? params.encodedDataLength : null;
    this.finishing.add(rec);
    void this._finishComplete(rec);
  }

  async _finishComplete(rec) {
    try {
      const response = rec.response || {};
      const status = Number(rec.status);
      const skipBody = rec.request?.method === 'HEAD'
        || status === 204
        || status === 205
        || status === 304;

      if (!skipBody) {
        try {
          const result = await this._send('Network.getResponseBody', { requestId: rec.requestId }, 12000);
          const rawBody = typeof result?.body === 'string' ? result.body : '';
          const buffer = result?.base64Encoded
            ? Buffer.from(rawBody, 'base64')
            : Buffer.from(rawBody, 'utf8');
          rec.bodySize = buffer.length;
          rec.bodyBase64 = Boolean(result?.base64Encoded);
          const extension = extensionForBody(rec.mimeType, rec.request?.url || '', rec.bodyBase64);
          if (buffer.length <= MAX_SAVED_BODY_BYTES) {
            const file = await this.logger.saveBody(rec.id, extension, buffer);
            if (file) rec.bodyFile = file;
          } else {
            rec.bodyError = `正文超过保存上限（${MAX_SAVED_BODY_BYTES} 字节）`;
          }
          const textual = !rec.bodyBase64 || isTextualMime(rec.mimeType);
          if (textual) {
            const text = buffer.toString('utf8');
            rec.bodyPreview = text.slice(0, MAX_BODY_PREVIEW_CHARS);
            rec.bodyPreviewTruncated = text.length > MAX_BODY_PREVIEW_CHARS;
          }
        } catch (error) {
          rec.bodyError = errorMessage(error);
        }
      }

      if (rec.hasPostData && !rec.postData) {
        try {
          const result = await this._send('Network.getRequestPostData', { requestId: rec.requestId }, 4000);
          if (typeof result?.postData === 'string') rec.postData = result.postData;
        } catch {
          // Some uploads (streams, blobs) have no textual post data. Keep the request.
        }
      }

      if (response.timing && !rec.timing) rec.timing = response.timing;
      this._finishRecord(rec, { state: 'complete' });
    } finally {
      rec.finishing = false;
      this.finishing.delete(rec);
    }
  }

  _onLoadingFailed(params) {
    const rec = this.pending.get(params.requestId);
    if (!rec) return;
    this.pending.delete(params.requestId);
    rec.failure = {
      errorText: params.errorText || '请求失败',
      canceled: Boolean(params.canceled),
    };
    if (params.blockedReason) rec.failure.blockedReason = params.blockedReason;
    this.finishing.add(rec);
    void (async () => {
      try {
        if (rec.hasPostData && !rec.postData) {
          try {
            const result = await this._send('Network.getRequestPostData', { requestId: rec.requestId }, 4000);
            if (typeof result?.postData === 'string') rec.postData = result.postData;
          } catch {
            // Ignore missing post data on a failed upload.
          }
        }
        this._finishRecord(rec, { state: 'failed', failure: rec.failure });
      } finally {
        rec.finishing = false;
        this.finishing.delete(rec);
      }
    })();
  }

  _finishRedirect(rec, redirectResponse) {
    const redirect = redirectResponse || rec.redirectResponse;
    if (redirect) {
      rec.status = redirect.status ?? rec.status ?? null;
      rec.statusText = redirect.statusText || rec.statusText || '';
      rec.cdpResponseHeaders = headerObject(redirect.headers);
      rec.mimeType = rec.mimeType || redirect.mimeType || '';
      rec.protocol = rec.protocol || redirect.protocol || '';
      rec.remoteIPAddress = rec.remoteIPAddress || redirect.remoteIPAddress || '';
      rec.remotePort = rec.remotePort ?? redirect.remotePort ?? null;
      rec.fromDiskCache = Boolean(redirect.fromDiskCache);
      rec.fromServiceWorker = Boolean(redirect.fromServiceWorker);
    }
    this._finishRecord(rec, { state: 'redirect' });
  }

  _finishRecord(rec, options = {}) {
    if (!rec || rec.logged) return null;
    if (rec.finishing) this.finishing.delete(rec);
    if (this.pending.get(rec.requestId) === rec) this.pending.delete(rec.requestId);
    rec.logged = true;

    const status = Number.isFinite(Number(rec.status)) ? Number(rec.status) : null;
    const fields = {
      state: options.state || 'complete',
      requestHeaders: rec.extraRequestHeaders || rec.cdpRequestHeaders || {},
      responseHeaders: rec.responseHeadersExtra || rec.cdpResponseHeaders || {},
      postData: rec.postData || '',
      hasPostData: Boolean(rec.hasPostData),
      status,
      statusText: rec.statusText || '',
      mimeType: rec.mimeType || '',
      protocol: rec.protocol || '',
      remoteIPAddress: rec.remoteIPAddress || '',
      remotePort: rec.remotePort ?? null,
      fromDiskCache: Boolean(rec.fromDiskCache),
      fromServiceWorker: Boolean(rec.fromServiceWorker),
      encodedDataLength: rec.encodedDataLength ?? null,
      bodyFile: rec.bodyFile || null,
      bodySize: rec.bodySize ?? null,
      bodyBase64: Boolean(rec.bodyBase64),
      bodyPreview: rec.bodyPreview || '',
      bodyPreviewTruncated: Boolean(rec.bodyPreviewTruncated),
      bodyError: rec.bodyError || '',
      failure: options.failure || null,
      documentURL: rec.documentURL || '',
      frameId: rec.frameId || '',
      assetTiming: rec.timing || null,
    };
    if (rec.associatedCookies) fields.associatedCookies = rec.associatedCookies;
    if (rec.blockedCookies) fields.blockedCookies = rec.blockedCookies;

    return this.logger.finishNetwork(rec, fields);
  }

  // WebSocket ---------------------------------------------------------------

  _onWebSocketCreated(params) {
    this.webSockets.set(params.requestId, { url: params.url || '' });
    this._record('websocket', {
      action: 'created',
      url: params.url || '',
      initiator: params.initiator?.type || '',
    });
  }

  _onWebSocketHandshakeRequest(params) {
    const socket = this.webSockets.get(params.requestId) || {};
    this._record('websocket', {
      action: 'handshakeRequest',
      url: socket.url || '',
      headers: objectWithKeys(params.request?.headers) || {},
    });
  }

  _onWebSocketHandshakeResponse(params) {
    const socket = this.webSockets.get(params.requestId) || {};
    const response = params.response || {};
    this._record('websocket', {
      action: 'handshakeResponse',
      url: socket.url || '',
      status: response.status ?? null,
      statusText: response.statusText || '',
      headers: headerObject(response.headers),
    });
  }

  _onWebSocketFrame(params, direction) {
    const socket = this.webSockets.get(params.requestId) || {};
    const frame = params.response || {};
    const payload = typeof frame.payloadData === 'string' ? frame.payloadData : '';
    this._record('websocket', {
      action: 'frame',
      direction,
      url: socket.url || '',
      opcode: frame.opcode,
      payloadSize: payload.length,
      payloadPreview: payload.slice(0, MAX_WS_PREVIEW),
      payloadPreviewTruncated: payload.length > MAX_WS_PREVIEW,
    });
  }

  _onWebSocketClosed(params) {
    const socket = this.webSockets.get(params.requestId) || {};
    this._record('websocket', { action: 'closed', url: socket.url || '' });
    this.webSockets.delete(params.requestId);
  }

  // Console / runtime errors ------------------------------------------------

  _onConsoleApiCalled(params) {
    const args = Array.isArray(params.args) ? params.args.map(describeRemoteObject) : [];
    const text = args.join(' ').slice(0, MAX_EVENT_TEXT);
    const frame = params.stackTrace?.callFrames?.[0] || null;
    const data = {
      level: params.type || 'log',
      text,
      url: frame?.url || '',
      lineNumber: frame ? frame.lineNumber : null,
      columnNumber: frame ? frame.columnNumber : null,
    };
    const stackTrace = formatStackTrace(params.stackTrace);
    if (stackTrace) data.stackTrace = stackTrace;
    this._record('console', data);
  }

  _onExceptionThrown(params) {
    const details = params.exceptionDetails || {};
    const text = details.text || '未捕获异常';
    const description = details.exception?.description || '';
    this._record('exception', {
      text,
      exception: description || details.exception?.value || '',
      url: details.url || '',
      lineNumber: details.lineNumber ?? null,
      columnNumber: details.columnNumber ?? null,
      stackTrace: formatStackTrace(details.stackTrace),
    });
  }

  _onLogEntryAdded(params) {
    const entry = params.entry || {};
    if (String(entry.text || '').startsWith('Electron Security Warning')) {
      // Local Electron builds emit this warning for pages without a CSP. It is
      // not page behavior and becomes noise when replaying old entries.
      return;
    }
    this._record('log', {
      source: entry.source || '',
      level: entry.level || 'info',
      text: String(entry.text || '').slice(0, MAX_EVENT_TEXT),
      url: entry.url || '',
      lineNumber: entry.lineNumber ?? null,
      networkRequestId: entry.networkRequestId || null,
    });
  }

  // Lifecycle ---------------------------------------------------------------

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.attached = false;

    for (const rec of this.pending.values()) {
      try {
        this._finishRecord(rec, { state: 'incomplete' });
      } catch {
        // Keep shutting down even if one record fails.
      }
    }
    this.pending.clear();
    for (const rec of this.finishing) {
      try {
        if (!rec.logged) this._finishRecord(rec, { state: 'incomplete' });
      } catch {
        // Ignore.
      }
    }
    this.finishing.clear();
    this.webSockets.clear();

    const dbg = this.webContents.debugger;
    try {
      dbg.removeListener('message', this._onMessageBound);
      dbg.removeListener('detach', this._onDetachBound);
    } catch {
      // Ignore.
    }
    try {
      if (dbg.isAttached()) dbg.detach();
    } catch {
      // The target may already be gone.
    }
  }
}

module.exports = {
  NetworkRecorder,
  MAX_SAVED_BODY_BYTES,
  MAX_POST_DATA_SIZE,
  NETWORK_BUFFER_PER_RESOURCE,
  NETWORK_BUFFER_TOTAL,
};
