// Native SQL backup plus application files; isolated restore verification.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import AdmZip from 'adm-zip';
import dotenv from 'dotenv';
import sql from 'mssql/msnodesqlv8.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_FILES = ['config/.env', 'data/bot_data.json'];

const identifier = (value) => `[${value.replaceAll(']', ']]')}]`;
const literal = (value) => `N'${String(value).replaceAll("'", "''")}'`;
const digest = (data) => createHash('sha256').update(data).digest('hex');
const hex = () => randomUUID().replaceAll('-', '');

function serverFile(directory, filename) {
  if (!directory) throw new Error('SQL Server default directory unavailable; specify --sql-dir.');
  // The path belongs to the SQL Server host, which may run a different OS.
  const flavor = directory.includes('\\') || directory.includes(':') ? path.win32 : path.posix;
  if (!flavor.isAbsolute(directory)) throw new Error('SQL Server directory must be absolute.');
  return flavor.join(directory, filename);
}

async function execute(pool, query) {
  return new sql.Request(pool).batch(query);
}

async function first(pool, query) {
  return (await execute(pool, query)).recordset[0];
}

function saveManifest(file, manifest) {
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(manifest, null, 2), 'utf8');
  fs.renameSync(temporary, file);
}

async function createBackup(pool, output, sqlDir) {
  const source = (await first(pool, 'SELECT DB_NAME() AS name')).name;
  if (['master', 'model', 'msdb', 'tempdb'].includes(source.toLowerCase())) {
    throw new Error('Select the application database, not a system database.');
  }
  const stamp = `${new Date().toISOString().replace(/[-:]|\.\d+/g, '')}_${hex()}`;
  const directory = path.join(output, stamp);
  fs.mkdirSync(output, { recursive: true });
  fs.mkdirSync(directory);

  const checksums = {};
  const archive = new AdmZip();
  for (const name of APP_FILES) {
    const file = path.join(ROOT, name);
    if (!fs.existsSync(file)) {
      if (name === 'config/.env') throw new Error('config/.env is required for a complete application backup.');
      continue;
    }
    const before = fs.statSync(file);
    const data = fs.readFileSync(file);
    const after = fs.statSync(file);
    if (before.mtimeMs !== after.mtimeMs || before.size !== after.size) {
      throw new Error('Application data changed during backup; stop the bot and retry.');
    }
    archive.addFile(name, data);
    checksums[name] = digest(data);
  }
  fs.writeFileSync(path.join(directory, 'application.zip'), archive.toBuffer(), { flag: 'wx' });

  const serverDir = sqlDir
    ?? (await first(pool, "SELECT CAST(SERVERPROPERTY('InstanceDefaultBackupPath') AS nvarchar(4000)) AS p")).p;
  const backupPath = serverFile(serverDir, `anticrash_${stamp}.bak`);
  // Unique filename, no INIT/FORMAT/REPLACE: never overwrite another backup.
  await execute(pool, `BACKUP DATABASE ${identifier(source)} TO DISK=${literal(backupPath)} WITH COPY_ONLY, CHECKSUM`);
  await execute(pool, `RESTORE VERIFYONLY FROM DISK=${literal(backupPath)} WITH CHECKSUM`);

  const manifestPath = path.join(directory, 'manifest.json');
  saveManifest(manifestPath, {
    format: 1, database: source, sql_backup_path: backupPath, created_at: new Date().toISOString(),
    application_files: checksums, restore_tested_at: null,
  });
  return manifestPath;
}

// Validate all members before writing anything.
function readArchive(manifestPath, manifest) {
  const entries = new AdmZip(path.join(path.dirname(manifestPath), 'application.zip')).getEntries();
  const names = entries.map((entry) => entry.entryName);
  const expected = manifest.application_files;
  const expectedNames = Object.keys(expected);
  if (new Set(names).size !== names.length || names.length !== expectedNames.length
      || !names.every((name) => expectedNames.includes(name) && APP_FILES.includes(name))) {
    throw new Error('Unexpected application archive members.');
  }
  return entries.map((entry) => {
    const data = entry.getData();
    if (digest(data) !== expected[entry.entryName]) throw new Error('Application backup checksum mismatch.');
    return [entry.entryName, data];
  });
}

// Restore into a unique database, check it, then drop only that test copy.
async function verifyRestore(pool, manifestPath) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.format !== 1) throw new Error('Unsupported backup format.');
  const files = readArchive(manifestPath, manifest);
  await execute(pool, 'USE [master]');
  const backup = literal(manifest.sql_backup_path);
  await execute(pool, `RESTORE VERIFYONLY FROM DISK=${backup} WITH CHECKSUM`);
  const rows = (await execute(pool, `RESTORE FILELISTONLY FROM DISK=${backup}`)).recordset;
  const paths = await first(pool,
    "SELECT CAST(SERVERPROPERTY('InstanceDefaultDataPath') AS nvarchar(4000)) AS data, "
    + "CAST(SERVERPROPERTY('InstanceDefaultLogPath') AS nvarchar(4000)) AS log");
  const target = `AnticrashRestoreTest_${hex()}`;
  const exists = async () => (await first(pool, `SELECT DB_ID(${literal(target)}) AS id`)).id !== null;
  if (await exists()) throw new Error('Restore target already exists.');

  const moves = rows.map((row, index) => {
    if (!['D', 'L'].includes(row.Type)) throw new Error('This restore tool supports ordinary SQL data/log files only.');
    const isLog = row.Type === 'L';
    const destination = serverFile(isLog ? paths.log : paths.data, `${target}_${index}.${isLog ? 'ldf' : 'mdf'}`);
    return `MOVE ${literal(row.LogicalName)} TO ${literal(destination)}`;
  });

  const counts = {};
  try {
    await execute(pool, `RESTORE DATABASE ${identifier(target)} FROM DISK=${backup} WITH CHECKSUM, RECOVERY, ${moves.join(', ')}`);
    const check = await execute(pool, `DBCC CHECKDB (${identifier(target)}) WITH TABLERESULTS, NO_INFOMSGS`);
    if ((check.recordsets ?? []).some((set) => set.length)) throw new Error('Restored database failed DBCC CHECKDB.');
    for (const table of ['Users', 'Messages', 'Settings', 'BannedUsers', 'OnlineAdmins', 'AdminAuditLogs']) {
      const row = await first(pool, `SELECT COUNT_BIG(*) AS total FROM ${identifier(target)}.dbo.${identifier(table)}`);
      counts[table] = Number(row.total);
    }
  } finally {
    // The name is generated above; no caller-provided database is dropped.
    if (await exists()) await execute(pool, `DROP DATABASE ${identifier(target)}`);
  }

  const staging = path.join(path.dirname(manifestPath), `restored_application_${hex()}`);
  for (const [name, data] of files) {
    const file = path.join(staging, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
    if (digest(fs.readFileSync(file)) !== manifest.application_files[name]) {
      throw new Error('Restored application file mismatch.');
    }
  }
  manifest.restore_tested_at = new Date().toISOString();
  manifest.restored_row_counts = counts;
  manifest.restored_application_directory = path.resolve(staging);
  saveManifest(manifestPath, manifest);
  return counts;
}

async function main() {
  const usage = 'Usage: node scripts/backup.js create [--output DIR] [--sql-dir DIR] [--verify-restore]\n'
    + '       node scripts/backup.js verify MANIFEST';
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      output: { type: 'string', default: path.join(ROOT, 'backups') },
      'sql-dir': { type: 'string' },
      'verify-restore': { type: 'boolean', default: false },
    },
  });
  const [command, manifest] = positionals;
  if (command !== 'create' && !(command === 'verify' && manifest)) throw new Error(usage);

  dotenv.config({ path: path.join(ROOT, 'config', '.env') });
  const connectionString = (process.env.DB_CONNECTION_STRING ?? '').trim();
  if (!connectionString) throw new Error('DB_CONNECTION_STRING is required.');
  // One connection only, so that USE [master] applies to later statements.
  const pool = await new sql.ConnectionPool({
    connectionString, connectionTimeout: 10000, requestTimeout: 86_400_000,
    pool: { min: 1, max: 1 },
  }).connect();
  try {
    if (command === 'create') {
      const file = await createBackup(pool, values.output, values['sql-dir']);
      console.log(`Backup manifest: ${file}`);
      if (!values['verify-restore']) return;
      await verifyRestore(pool, file);
    } else {
      await verifyRestore(pool, manifest);
    }
    console.log('Database and application restore test passed.');
  } finally {
    await pool.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
