import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [directory, flag] = process.argv.slice(2);
if (!directory || flag !== '--execute') {
  console.error('Usage: node tools/import-batches.js <batches-directory> --execute');
  process.exitCode = 1;
} else {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  const cli = path.join(root, 'node_modules', '@tgcloud', 'cli', 'bin', 'tgcloud.js');
  for (const entry of manifest) {
    if (!/^(users|messages|settings|banned_users|admin_audit_logs)-\d{6}\.json$/.test(entry.file)) {
      throw new Error('Invalid batch filename');
    }
    const batch = JSON.parse(fs.readFileSync(path.join(directory, entry.file), 'utf8'));
    const result = spawnSync(process.execPath, [cli, 'run', 'tasks/importRecords', JSON.stringify(batch)], {
      cwd: root, encoding: 'utf8', maxBuffer: 1024 * 1024,
    });
    if (result.error || result.status !== 0) {
      console.error('Import stopped at', entry.file, 'The same directory can be retried.');
      process.exitCode = 1;
      break;
    }
    console.log('Imported', entry.file);
  }
}
