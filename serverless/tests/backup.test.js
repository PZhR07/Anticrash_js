import test from 'node:test';
import assert from 'node:assert/strict';
import {
  backupFilename,
  createBackupSnapshot,
  serializeBackup,
} from '../tgcloud/lib/backup-format.js';

test('creates a versioned backup snapshot with table counts', () => {
  const snapshot = createBackupSnapshot('2026-12-22T15:42:40.123Z', {
    users: [{ id: 1, nickname: 'tester' }],
    messages: [],
  });
  assert.equal(snapshot.format, 'anticrash-serverless-backup');
  assert.equal(snapshot.version, 1);
  assert.deepEqual(snapshot.counts, { users: 1, messages: 0 });
});

test('serializes backup as UTF-8 and uses a safe filename', () => {
  const bytes = serializeBackup(createBackupSnapshot('2026-12-22T15:42:40Z', { users: [] }));
  assert.equal(bytes instanceof Uint8Array, true);
  assert.match(new TextDecoder().decode(bytes), /anticrash-serverless-backup/);
  assert.equal(backupFilename('2026-12-22T15:42:40Z'), 'anticrash-backup-2026-12-22T15-42-40Z.json');
});
