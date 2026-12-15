'use strict';

const MIME_EXTENSIONS = new Map([
  ['text/html', 'html'],
  ['application/xhtml+xml', 'html'],
  ['text/css', 'css'],
  ['text/javascript', 'js'],
  ['application/javascript', 'js'],
  ['application/x-javascript', 'js'],
  ['application/ecmascript', 'js'],
  ['application/json', 'json'],
  ['application/ld+json', 'json'],
  ['text/json', 'json'],
  ['application/problem+json', 'json'],
  ['text/xml', 'xml'],
  ['application/xml', 'xml'],
  ['image/svg+xml', 'svg'],
  ['text/plain', 'txt'],
  ['text/csv', 'csv'],
  ['text/event-stream', 'txt'],
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/gif', 'gif'],
  ['image/webp', 'webp'],
  ['image/avif', 'avif'],
  ['image/x-icon', 'ico'],
  ['image/vnd.microsoft.icon', 'ico'],
  ['image/bmp', 'bmp'],
  ['font/woff', 'woff'],
  ['font/woff2', 'woff2'],
  ['font/ttf', 'ttf'],
  ['font/otf', 'otf'],
  ['application/pdf', 'pdf'],
  ['application/wasm', 'wasm'],
  ['video/mp4', 'mp4'],
  ['video/webm', 'webm'],
  ['audio/mpeg', 'mp3'],
  ['audio/ogg', 'ogg'],
  ['audio/wav', 'wav'],
  ['application/zip', 'zip'],
  ['application/gzip', 'gz'],
  ['application/octet-stream', 'bin'],
]);

const URL_EXTENSIONS = new Set([
  'html', 'htm', 'css', 'js', 'mjs', 'json', 'xml', 'svg', 'txt', 'csv',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'ico', 'bmp',
  'woff', 'woff2', 'ttf', 'otf', 'pdf', 'wasm',
  'mp4', 'webm', 'mp3', 'ogg', 'wav', 'zip', 'gz',
]);

function baseMime(mimeType) {
  return String(mimeType || '').split(';', 1)[0].trim().toLowerCase();
}

/**
 * Pick a safe file extension for a captured response body. The extension is
 * only used as a hint for reviewers; it is never executed by the application.
 */
function extensionForBody(mimeType, url, base64Encoded) {
  const mime = baseMime(mimeType);
  const genericBinary = mime === 'application/octet-stream' || mime === 'binary/octet-stream';
  if (mime && !genericBinary && MIME_EXTENSIONS.has(mime)) return MIME_EXTENSIONS.get(mime);
  if (mime.startsWith('text/')) return 'txt';
  if (mime.startsWith('image/')) return 'img';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  if (mime.includes('font')) return 'font';

  try {
    const pathname = new URL(url).pathname;
    const match = /\.([a-zA-Z0-9]{1,8})$/.exec(pathname);
    if (match) {
      const ext = match[1].toLowerCase();
      if (URL_EXTENSIONS.has(ext)) return ext === 'jpeg' ? 'jpg' : ext;
    }
  } catch {
    // Ignore malformed URLs.
  }

  if (MIME_EXTENSIONS.has(mime) && genericBinary) return MIME_EXTENSIONS.get(mime);
  return base64Encoded ? 'bin' : 'txt';
}

function isTextualMime(mimeType) {
  const mime = baseMime(mimeType);
  return mime.startsWith('text/')
    || mime === 'application/json'
    || mime.endsWith('+json')
    || mime === 'application/xml'
    || mime.endsWith('+xml')
    || mime === 'application/javascript'
    || mime === 'application/x-javascript'
    || mime === 'application/ecmascript'
    || mime === 'application/x-www-form-urlencoded'
    || mime === 'image/svg+xml';
}

module.exports = {
  baseMime,
  extensionForBody,
  isTextualMime,
};
