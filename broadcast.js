import { api, db, tasks } from 'sdk';
import { sql } from 'sdk/db';

// Start explicitly with {text, cursor: 0}. Each run handles one page.
export default async function ({ text, cursor = 0 } = {}) {
  if (typeof text !== 'string' || !text.trim() || [...text].length > 4096 ||
    !Number.isSafeInteger(cursor) || cursor < 0) throw new Error('Invalid broadcast input');
  const rows = await db.all(sql`SELECT id FROM users WHERE id > ${cursor} ORDER BY id LIMIT 20`);
  let sent = 0;
  for (const row of rows) {
    try {
      await api.sendMessage({ chat_id: row.id, text });
      sent++;
    } catch (error) {
      const delay = error.parameters?.retry_after;
      if (Number.isSafeInteger(delay) && delay > 0) {
        await tasks.enqueue('broadcast', { text, cursor }, { delay: Math.min(delay, 86400) });
        return { sent, deferred: true };
      }
      // Do not retry an uncertain send.
      console.log('Send failed for chat', row.id);
    }
    cursor = row.id;
  }
  if (rows.length === 20) await tasks.enqueue('broadcast', { text, cursor });
  return { sent, cursor };
}
