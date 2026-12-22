import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initialize, copyRows } from '../tools/sqlite-data.js';

test('copies application records and publication metadata to SQLite', () => {
  const db = new DatabaseSync(':memory:');
  try {
    initialize(db);
    const date = new Date('2025-01-01T00:00:00Z');
    copyRows(db, {
      Users: [{ user_id: 123, first_name: 'Test', username: null, nickname: 'نمونه', joined_at: date }],
      Messages: [{ id: 5, user_id: 123, nickname: 'نمونه', text: 'سلام', status: 'publishing',
        created_at: date, message_uuid: 'example', publication_review: true, telegram_chat_id: -100 }],
      Settings: [], BannedUsers: [], OnlineAdmins: [], AdminAuditLogs: [],
    });
    const message = db.prepare('SELECT * FROM messages WHERE id = 5').get();
    assert.equal(message.status, 'publishing');
    assert.equal(message.publication_review, 1);
    assert.equal(message.telegram_chat_id, -100);
    assert.equal(message.created_at, 1735689600);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    db.close();
  }
});
