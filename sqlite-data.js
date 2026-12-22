// Local SQLite representation of the SQL Server application records.
export function initialize(database) {
  database.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY, first_name TEXT, username TEXT, nickname TEXT,
      input_state TEXT, last_message_at INTEGER, joined_at INTEGER
    );
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, nickname TEXT,
      text TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL,
      message_uuid TEXT UNIQUE, admin_reply TEXT, publishing_started_at INTEGER,
      publication_review INTEGER NOT NULL DEFAULT 0, telegram_chat_id INTEGER,
      telegram_message_id INTEGER
    );
    CREATE INDEX idx_messages_user ON messages(user_id, id);
    CREATE INDEX idx_messages_status ON messages(status, id);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE banned_users (user_id INTEGER PRIMARY KEY);
    CREATE TABLE admin_audit_logs (
      id INTEGER PRIMARY KEY, admin_user_id INTEGER NOT NULL, action TEXT NOT NULL,
      target_user_id INTEGER, message_uuid TEXT, details TEXT, created_at INTEGER
    );
    CREATE TABLE legacy_online_admins (
      user_id INTEGER PRIMARY KEY, username TEXT, first_name TEXT,
      login_time INTEGER, last_seen_at INTEGER
    );
  `);
}

function integer(value) {
  if (value == null) return null;
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new Error('Integer exceeds JavaScript safe range.');
  return result;
}

function timestamp(value) {
  if (value == null) return null;
  const millis = value instanceof Date ? value.getTime() : new Date(value).getTime();
  if (!Number.isFinite(millis)) throw new Error('Invalid date in source database.');
  return Math.floor(millis / 1000);
}

export function copyRows(database, source) {
  const insert = (statement, rows, convert) => {
    const prepared = database.prepare(statement);
    for (const row of rows) prepared.run(...convert(row).map((value) => value ?? null));
  };
  database.exec('BEGIN');
  try {
    insert('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)', source.Users, (r) => [
      integer(r.user_id), r.first_name, r.username, r.nickname, null,
      timestamp(r.last_message_at), timestamp(r.joined_at),
    ]);
    insert('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', source.Messages, (r) => [
      integer(r.id), integer(r.user_id), r.nickname, r.text, r.status, timestamp(r.created_at),
      r.message_uuid, r.admin_reply, timestamp(r.publishing_started_at),
      r.publication_review ? 1 : 0, integer(r.telegram_chat_id), integer(r.telegram_message_id),
    ]);
    insert('INSERT INTO settings VALUES (?, ?)', source.Settings, (r) => [r.key, r.value]);
    insert('INSERT INTO banned_users VALUES (?)', source.BannedUsers, (r) => [integer(r.user_id)]);
    insert('INSERT INTO admin_audit_logs VALUES (?, ?, ?, ?, ?, ?, ?)', source.AdminAuditLogs, (r) => [
      integer(r.id), integer(r.admin_user_id), r.action, integer(r.target_user_id),
      r.message_uuid, r.details, timestamp(r.created_at),
    ]);
    insert('INSERT INTO legacy_online_admins VALUES (?, ?, ?, ?, ?)', source.OnlineAdmins, (r) => [
      integer(r.user_id), r.username, r.first_name, timestamp(r.login_time), timestamp(r.last_seen_at),
    ]);
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}
