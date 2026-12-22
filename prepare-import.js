import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { importTables } from '../tgcloud/lib/import-records.js';

const source = process.argv[2];
if (!source || !fs.existsSync(source)) {
  console.error('Usage: node tools/prepare-import.js <export.sqlite>');
  process.exitCode = 1;
} else {
  const database = new DatabaseSync(source, { readOnly: true });
  try {
    const output = path.join(path.dirname(path.resolve(source)), 'batches-' + Date.now());
    fs.mkdirSync(output, { recursive: false });
    const manifest = [];
    for (const [table, columns] of Object.entries(importTables)) {
      const statement = database.prepare('SELECT ' + columns.map((c) => '"' + c + '"').join(',') +
        ' FROM "' + table + '" ORDER BY "' + columns[0] + '"');
      statement.setReturnArrays(true);
      let batch = [];
      let index = 0;
      let size = 0;
      const flush = () => {
        const file = table + '-' + String(index++).padStart(6, '0') + '.json';
        fs.writeFileSync(path.join(output, file), JSON.stringify({ table, rows: batch }), { flag: 'wx' });
        manifest.push({ file, count: batch.length });
        batch = [];
        size = 0;
      };
      for (const row of statement.iterate()) {
        const rowSize = JSON.stringify(row).length + 1;
        if (rowSize > 12000) throw new Error('Row too large for CLI import in ' + table);
        if (size + rowSize > 12000 && batch.length) flush();
        batch.push(row);
        size += rowSize;
        if (batch.length === 50) flush();
      }
      if (batch.length) flush();
    }
    fs.writeFileSync(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx' });
    console.log('Prepared batches:', output);
  } finally {
    database.close();
  }
}
