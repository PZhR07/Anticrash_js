import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { initialize } from '../tools/sqlite-data.js';

test('prepares import batches without legacy sessions', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telegram-import-test-'));
  try {
    const source = path.join(dir, 'source.sqlite');
    const db = new DatabaseSync(source);
    initialize(db);
    db.prepare('INSERT INTO users (id, nickname) VALUES (?, ?)').run(123, 'نمونه');
    db.close();
    const tool = fileURLToPath(new URL('../tools/prepare-import.js', import.meta.url));
    const result = spawnSync(process.execPath, [tool, source], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const output = fs.readdirSync(dir).find((name) => name.startsWith('batches-'));
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, output, 'manifest.json'), 'utf8'));
    assert.equal(manifest.length, 1);
    const batch = JSON.parse(fs.readFileSync(path.join(dir, output, manifest[0].file), 'utf8'));
    assert.equal(batch.table, 'users');
    assert.equal(batch.rows[0][0], 123);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
