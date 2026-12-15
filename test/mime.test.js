'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { extensionForBody, isTextualMime, baseMime } = require('../src/main/mime');

test('baseMime removes parameters and normalizes case', () => {
  assert.equal(baseMime('Text/HTML; charset=UTF-8'), 'text/html');
  assert.equal(baseMime(null), '');
});

test('extensionForBody follows mime types before URL hints', () => {
  assert.equal(extensionForBody('application/json; charset=utf-8', 'https://example.com/data', false), 'json');
  assert.equal(extensionForBody('text/html', 'https://example.com/a.bin', false), 'html');
  assert.equal(extensionForBody('image/png', 'https://example.com/image', true), 'png');
  assert.equal(extensionForBody('application/pdf', 'https://example.com/file', true), 'pdf');
  assert.equal(extensionForBody('text/plain', 'https://example.com/file', false), 'txt');
});

test('extensionForBody falls back to the URL extension or binary', () => {
  assert.equal(extensionForBody('application/octet-stream', 'https://example.com/file.woff2', true), 'woff2');
  assert.equal(extensionForBody('application/octet-stream', 'https://example.com/file.unknown', true), 'bin');
  assert.equal(extensionForBody('', 'https://example.com/view.json', false), 'json');
});

test('isTextualMime recognizes common readable formats', () => {
  assert.equal(isTextualMime('application/json'), true);
  assert.equal(isTextualMime('text/css'), true);
  assert.equal(isTextualMime('image/svg+xml'), true);
  assert.equal(isTextualMime('image/png'), false);
  assert.equal(isTextualMime('video/mp4'), false);
});
