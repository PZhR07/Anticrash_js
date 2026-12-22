import { api, db } from 'sdk';
import { sql } from 'sdk/db';

export default async function () {
  const destination = await db.get(sql`SELECT value FROM settings WHERE key = 'daily_report_chat_id'`);
  const chatId = Number(destination?.value);
  if (!Number.isSafeInteger(chatId) || chatId === 0) return { skipped: true };
  const users = await db.get(sql`SELECT count(*) AS total FROM users`);
  const rows = await db.all(sql`SELECT status, count(*) AS total FROM messages GROUP BY status`);
  const counts = Object.fromEntries(rows.map((row) => [row.status, row.total]));
  await api.sendMessage({ chat_id: chatId, text: 'گزارش ربات\nکاربران: ' + users.total +
    '\nمنتظر: ' + (counts.pending ?? 0) + '\nمنتشرشده: ' + (counts.approved ?? 0) +
    '\nردشده: ' + (counts.rejected ?? 0) });
  return { sent: true };
}
