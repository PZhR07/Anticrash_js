import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initialize } from '../tools/sqlite-data.js';
import { importBatch } from '../tgcloud/lib/import-records.js';
import { messageUuid } from '../tgcloud/lib/message-id.js';

test('message UUIDs are stable and distinguish private chat messages', () => {
  const id = messageUuid(4503599627370495, 123);
  assert.match(id, /^[0-9a-f]{8}-8[0-9a-f]{3}-[0-9a-f]{4}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(id, messageUuid(4503599627370495, 123));
  assert.notEqual(id, messageUuid(4503599627370494, 123));
  assert.notEqual(id, messageUuid(4503599627370495, 124));
  assert.throws(() => messageUuid(-1, 123));
});

test('import is repeatable and reports conflicting records', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    initialize(sqlite);
    const adapter = {
      run: async (sql, params) => ({ rowsAffected: sqlite.prepare(sql).run(params).changes }),
      get: async (sql, params) => sqlite.prepare(sql).get(params),
    };
    const input = { table: 'users', rows: [[123, 'نام', null, 'نمونه', null, null, 123456]] };
    assert.equal((await importBatch(adapter, input)).inserted, 1);
    assert.equal((await importBatch(adapter, input)).inserted, 0);
    await assert.rejects(importBatch(adapter, {
      table: 'users', rows: [[123, 'نام دیگر', null, 'نمونه', null, null, 123456]],
    }), /conflict/);
    await assert.rejects(importBatch(adapter, { table: 'unknown', rows: [] }), /Invalid/);
  } finally {
    sqlite.close();
  }
});
