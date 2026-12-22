// Only these application tables can be imported. Legacy sessions are excluded.
export const importTables = {
  users: ['id', 'first_name', 'username', 'nickname', 'input_state', 'last_message_at', 'joined_at'],
  messages: ['id', 'user_id', 'nickname', 'text', 'status', 'created_at', 'message_uuid',
    'admin_reply', 'publishing_started_at', 'publication_review', 'telegram_chat_id', 'telegram_message_id'],
  settings: ['key', 'value'],
  banned_users: ['user_id'],
  admin_audit_logs: ['id', 'admin_user_id', 'action', 'target_user_id', 'message_uuid', 'details', 'created_at'],
};

// Each row is checked after insertion, so a retry is safe and conflicts are visible.
export async function importBatch(database, input) {
  const { table, rows } = input ?? {};
  if (!Object.hasOwn(importTables, table) || !Array.isArray(rows) || rows.length > 50) {
    throw new Error('Invalid import batch');
  }
  const columns = importTables[table];
  const names = columns.map((_, i) => ':v' + i);
  const quoted = columns.map((c) => '"' + c + '"');
  const insert = 'INSERT OR IGNORE INTO "' + table + '" (' + quoted.join(',') + ') VALUES (' + names.join(',') + ')';
  const select = 'SELECT ' + quoted.join(',') + ' FROM "' + table + '" WHERE ' + quoted[0] + ' = :v0';
  let inserted = 0;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== columns.length || row[0] == null ||
      row.some((v) => v !== null && typeof v !== 'string' && !Number.isSafeInteger(v))) {
      throw new Error('Invalid import row');
    }
    const params = Object.fromEntries(row.map((v, i) => [names[i], v]));
    const result = await database.run(insert, params);
    inserted += Number(result.rowsAffected ?? 0);
    const stored = await database.get(select, { ':v0': row[0] });
    if (!stored || columns.some((c, i) => stored[c] !== row[i])) {
      throw new Error('Import conflict in ' + table + ' at key ' + row[0]);
    }
  }
  return { table, checked: rows.length, inserted };
}
