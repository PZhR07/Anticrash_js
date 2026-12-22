import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import sql from 'mssql/msnodesqlv8.js';
import { initialize, copyRows } from './sqlite-data.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
dotenv.config({ path: path.join(root, 'config', '.env'), quiet: true });
const directory = path.join(root, 'telegram-serverless', 'exports');

async function main() {
  if (!process.env.DB_CONNECTION_STRING) throw new Error('DB_CONNECTION_STRING is missing.');
  const pool = new sql.ConnectionPool({
    connectionString: process.env.DB_CONNECTION_STRING, connectionTimeout: 10000, requestTimeout: 60000,
  });
  let destination;
  let database;
  let created = false;
  try {
    await pool.connect();
    const source = {};
    for (const table of ['Users', 'Messages', 'Settings', 'BannedUsers', 'OnlineAdmins', 'AdminAuditLogs']) {
      const result = await pool.request().query(`SELECT * FROM dbo.[${table}]`);
      source[table] = result.recordset;
    }
    fs.mkdirSync(directory, { recursive: true });
    destination = path.join(directory, `anticrash-${Date.now()}.sqlite`);
    const handle = fs.openSync(destination, 'wx');
    fs.closeSync(handle);
    created = true;
    database = new DatabaseSync(destination);
    initialize(database);
    copyRows(database, source);
    const check = database.prepare('PRAGMA integrity_check').get();
    if (check.integrity_check !== 'ok') throw new Error('SQLite integrity check failed.');
    database.close();
    database = null;
    created = false;
    console.log('SQLite export:', destination);
    console.log('Rows:', Object.fromEntries(Object.entries(source).map(([name, rows]) => [name, rows.length])));
  } finally {
    database?.close();
    if (created && destination) fs.unlinkSync(destination);
    await pool.close().catch(() => {});
  }
}

main().catch((error) => {
  console.error('Export failed:', error.code ?? error.name);
  process.exitCode = 1;
});
