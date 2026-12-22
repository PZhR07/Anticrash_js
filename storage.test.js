import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UserStore } from '../app/storage.js';

test('stores and reloads user data in a temporary directory', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'anticrash-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'users.json');
  const store = new UserStore(file);
  store.get(123).nickname = 'test';
  assert.deepEqual(store.get(456), {});
  store.save();
  const reloaded = new UserStore(file);
  assert.equal(reloaded.get(123).nickname, 'test');
  assert.deepEqual(reloaded.get(456), {});
  reloaded.save();
  assert.equal(fs.existsSync(file + '.tmp'), false);
});
