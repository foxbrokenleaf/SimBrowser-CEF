'use strict';

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'file:', 'about:']);
const SEARCH_ENDPOINT = 'https://www.bing.com/search?q=';

function isAllowedProtocol(protocol) {
  return ALLOWED_PROTOCOLS.has(protocol);
}

/**
 * Check whether a URL can be loaded by the browser. Only http(s), file and
 * about:blank are accepted from the address bar or by our window/tab code.
 */
function isAllowedUrl(value) {
  if (typeof value !== 'string' || !value) return false;
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'about:') {
      return parsed.href.toLowerCase() === 'about:blank';
    }
    return isAllowedProtocol(parsed.protocol);
  } catch {
    return false;
  }
}

function looksLikeLocalHost(hostname) {
  return hostname === 'localhost'
    || hostname === '127.0.0.1'
    || hostname === '::1'
    || hostname === '[::1]';
}

/**
 * Turn address-bar text into a navigable target.
 *
 * Rules:
 *  - Explicit http/https/file URLs and about:blank are kept as-is.
 *  - Other schemes are rejected (javascript:, data:, chrome:, etc.).
 *  - Input containing whitespace becomes a Bing search.
 *  - localhost / IPv4 / IPv6 / host names containing a dot are treated as URLs;
 *    local hosts get http://, everything else https://.
 *  - Anything else becomes a Bing search.
 */
function resolveAddress(rawInput) {
  if (typeof rawInput !== 'string') {
    return { ok: false, kind: 'invalid', error: '地址必须是文本' };
  }
  const input = rawInput.trim();
  if (!input) {
    return { ok: false, kind: 'empty', error: '请输入网址或搜索内容' };
  }

  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(input);
  const portPattern = /^([a-zA-Z0-9.-]+):(\d+)(?:[/?#]|$)/.exec(input);
  const knownSchemes = new Set([
    'http', 'https', 'file', 'about', 'data', 'javascript', 'vbscript', 'chrome',
    'chrome-extension', 'edge', 'mailto', 'tel', 'ftp', 'ws', 'wss', 'blob',
  ]);
  const looksLikeHostAndPort = Boolean(
    portPattern
    && portPattern[1]
    && !portPattern[1].includes(' ')
    && !knownSchemes.has(portPattern[1].toLowerCase()),
  );
  if (schemeMatch && !looksLikeHostAndPort) {
    let parsed;
    try {
      parsed = new URL(input);
    } catch {
      return { ok: false, kind: 'invalid', error: '网址格式不正确' };
    }
    if (!isAllowedUrl(parsed.href)) {
      return { ok: false, kind: 'invalid', error: `不支持的协议：${parsed.protocol}` };
    }
    return { ok: true, kind: 'url', url: parsed.href };
  }

  if (!/\s/.test(input)) {
    let candidate = input;
    let isLocal = false;
    const hostOnly = input.replace(/^\/+/, '').split(/[/?#]/, 1)[0];
    const hostWithoutPort = hostOnly.replace(/:\d+$/, '');
    if (
      /^localhost(:\d+)?(\/|$)/i.test(input)
      || /^127\.0\.0\.1(:\d+)?(\/|$)/.test(input)
      || /^\[::1\](:\d+)?(\/|$)/.test(input)
      || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/|$)/.test(input)
    ) {
      isLocal = true;
    }
    candidate = (isLocal ? 'http://' : 'https://') + input;
    try {
      const parsed = new URL(candidate);
      const hasDot = parsed.hostname.includes('.');
      const looksLikeHost = isLocal || hasDot || looksLikeLocalHost(parsed.hostname) || hostWithoutPort === 'localhost';
      if (looksLikeHost) {
        return { ok: true, kind: 'url', url: parsed.href };
      }
    } catch {
      // Fall through to a web search below.
    }
  }

  return {
    ok: true,
    kind: 'search',
    url: SEARCH_ENDPOINT + encodeURIComponent(input),
  };
}

function getOriginSafe(value) {
  try {
    return new URL(value).origin;
  } catch {
    return '';
  }
}

module.exports = {
  ALLOWED_PROTOCOLS,
  SEARCH_ENDPOINT,
  isAllowedProtocol,
  isAllowedUrl,
  resolveAddress,
  getOriginSafe,
};
