import test from 'node:test';
import assert from 'node:assert/strict';
import { commandOf, textLength, validNickname, validMessage } from '../tgcloud/lib/text.js';

test('recognizes commands with arguments and bot suffix', () => {
  assert.equal(commandOf('/START@mybot hello'), 'start');
  assert.equal(commandOf('سلام'), null);
});

test('validates Unicode text lengths', () => {
  assert.equal(textLength('سلام🙂'), 5);
  assert.equal(validNickname('س'), false);
  assert.equal(validNickname('سلام'), true);
  assert.equal(validMessage('سلام🙂'), true);
  assert.equal(validMessage('a'.repeat(4001)), false);
});
