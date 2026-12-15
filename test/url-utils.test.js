'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveAddress, isAllowedUrl } = require('../src/main/url-utils');

test('resolveAddress keeps http, https, file and about:blank URLs', () => {
  assert.deepEqual(resolveAddress('https://example.com/a?b=1'), {
    ok: true, kind: 'url', url: 'https://example.com/a?b=1',
  });
  assert.deepEqual(resolveAddress('http://example.com'), {
    ok: true, kind: 'url', url: 'http://example.com/',
  });
  assert.deepEqual(resolveAddress('file:///C:/temp/page.html'), {
    ok: true, kind: 'url', url: 'file:///C:/temp/page.html',
  });
  assert.deepEqual(resolveAddress('about:blank'), {
    ok: true, kind: 'url', url: 'about:blank',
  });
});

test('resolveAddress rejects dangerous or unsupported schemes', () => {
  for (const value of [
    'javascript:alert(1)',
    'data:text/html,<h1>x</h1>',
    'chrome://settings',
    'vbscript:msgbox(1)',
    'about:version',
  ]) {
    const result = resolveAddress(value);
    assert.equal(result.ok, false, value);
    assert.equal(result.kind, 'invalid', value);
  }
  assert.equal(resolveAddress('   ').kind, 'empty');
  assert.equal(resolveAddress(null).kind, 'invalid');
});

test('resolveAddress turns plain words and queries into a web search', () => {
  const word = resolveAddress('hello');
  assert.equal(word.ok, true);
  assert.equal(word.kind, 'search');
  assert.match(word.url, /^https:\/\/www\.bing\.com\/search\?q=hello$/);

  const query = resolveAddress('点击 审计 日志');
  assert.equal(query.ok, true);
  assert.equal(query.kind, 'search');
  assert.equal(query.url, 'https://www.bing.com/search?q=' + encodeURIComponent('点击 审计 日志'));
});

test('resolveAddress adds a scheme for host names and local hosts', () => {
  assert.deepEqual(resolveAddress('example.com/path'), {
    ok: true, kind: 'url', url: 'https://example.com/path',
  });
  assert.deepEqual(resolveAddress('localhost:3000/test'), {
    ok: true, kind: 'url', url: 'http://localhost:3000/test',
  });
  assert.deepEqual(resolveAddress('127.0.0.1:8080/api?x=1'), {
    ok: true, kind: 'url', url: 'http://127.0.0.1:8080/api?x=1',
  });
  assert.deepEqual(resolveAddress('[::1]:5173'), {
    ok: true, kind: 'url', url: 'http://[::1]:5173/',
  });
});

test('isAllowedUrl only accepts the browser navigation protocols', () => {
  assert.equal(isAllowedUrl('https://example.com/'), true);
  assert.equal(isAllowedUrl('http://example.com/'), true);
  assert.equal(isAllowedUrl('file:///C:/temp/index.html'), true);
  assert.equal(isAllowedUrl('about:blank'), true);
  assert.equal(isAllowedUrl('about:version'), false);
  assert.equal(isAllowedUrl('javascript:alert(1)'), false);
  assert.equal(isAllowedUrl('blob:https://example.com/id'), false);
  assert.equal(isAllowedUrl('not a url'), false);
  assert.equal(isAllowedUrl(''), false);
});
