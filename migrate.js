// Apply bundled additive SQL Server migrations in one transaction.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import sql from 'mssql/msnodesqlv8.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function migrate() {
  dotenv.config({ path: path.join(root, 'config', '.env') });
  const connectionString = (process.env.DB_CONNECTION_STRING ?? '').trim();
  if (!connectionString) throw new Error('DB_CONNECTION_STRING is required.');

  const directory = path.join(root, 'sql');
  const files = fs.readdirSync(directory).filter((name) => name.endsWith('.sql')).sort();
  const pool = await new sql.ConnectionPool({
    connectionString, connectionTimeout: 10000, requestTimeout: 600000,
  }).connect();
  try {
    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      await new sql.Request(transaction).batch('SET XACT_ABORT ON');
      for (const name of files) {
        const script = fs.readFileSync(path.join(directory, name), 'utf8').replace(/^\uFEFF/, '');
        for (const batch of script.split(/^\s*GO\s*$/im)) {
          if (batch.trim()) await new sql.Request(transaction).batch(batch);
        }
      }
      await transaction.commit();
      console.log('Database schema is up to date.');
    } catch (error) {
      await transaction.rollback().catch(() => {});
      throw error;
    }
  } finally {
    await pool.close();
  }
}

migrate().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
