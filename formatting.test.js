import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDate, escapeHtml, textLength, truncate } from '../app/stats_helpers.js';

test('formats local dates with padded fields', () => {
  assert.equal(formatDate(new Date(2025, 0, 2, 3, 4, 5)), '2025-01-02 03:04:05');
  assert.equal(formatDate(null), '');
  assert.equal(formatDate('text'), 'text');
});

test('escapes HTML characters and handles empty values', () => {
  assert.equal(escapeHtml('<a & "b">\''), '&lt;a &amp; &quot;b&quot;&gt;&#x27;');
  assert.equal(escapeHtml(undefined), '');
});

test('counts and truncates Unicode code points', () => {
  assert.equal(textLength('سلام🙂'), 5);
  assert.equal(truncate('🙂سلام', 2), '🙂س');
  assert.equal(truncate('abc', 0), '');
});
