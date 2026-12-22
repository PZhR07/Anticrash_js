import test from 'node:test';
import assert from 'node:assert/strict';
import {
  codePointLength, escapeHtml, isValidBotText, isValidMessage, isValidNickname, isValidReport,
  isValidTelegramUserId, truncate,
} from '../tgcloud/lib/validation.js';

test('validates Unicode lengths by code point and enforces boundaries', () => {
  assert.equal(codePointLength('🙂🙂'), 2);
  assert.equal(isValidMessage('🙂'.repeat(5)), true);
  assert.equal(isValidMessage('🙂'.repeat(3501)), false);
  assert.equal(isValidNickname('🙂'), false);
  assert.equal(isValidNickname('🙂🙂'), true);
});

test('limits reports and truncates Unicode without splitting code points', () => {
  assert.equal(isValidReport(''), false);
  assert.equal(isValidReport('🙂'.repeat(3000)), true);
  assert.equal(isValidReport('🙂'.repeat(3001)), false);
  assert.equal(truncate('🙂x', 1), '🙂');
  assert.equal(isValidBotText(''), false);
  assert.equal(isValidBotText('🙂'.repeat(3500)), true);
  assert.equal(isValidBotText('🙂'.repeat(3501)), false);
});

test('escapes Telegram HTML and validates administrator IDs strictly', () => {
  assert.equal(escapeHtml(`<a x="&'">`), '&lt;a x=&quot;&amp;&#x27;&quot;&gt;');
  assert.equal(isValidTelegramUserId('123456'), true);
  assert.equal(isValidTelegramUserId('-123456'), false);
  assert.equal(isValidTelegramUserId('12.5'), false);
  assert.equal(isValidTelegramUserId('9007199254740992'), false);
});
