import { db } from 'sdk';
import { sql } from 'sdk/db';

// Explicit operator command. A null destination disables that notification.
export default async function ({ reviewChatId, dailyChatId } = {}) {
  for (const [key, value] of [['review_chat_id', reviewChatId], ['daily_report_chat_id', dailyChatId]]) {
    if (value === undefined) continue;
    if (value !== null && (!Number.isSafeInteger(value) || value === 0)) throw new Error('Invalid chat id');
    await db.run(sql`INSERT INTO settings (key, value) VALUES (${key}, ${value === null ? null : String(value)})
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  }
  return { updated: true };
}
