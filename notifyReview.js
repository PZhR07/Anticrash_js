import { api, db } from 'sdk';
import { sql } from 'sdk/db';

export default async function ({ id } = {}) {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid message id');
  const destination = await db.get(sql`SELECT value FROM settings WHERE key = 'review_chat_id'`);
  const chatId = Number(destination?.value);
  if (!Number.isSafeInteger(chatId) || chatId === 0) return { skipped: true };
  const message = await db.get(sql`SELECT text, nickname FROM messages WHERE id = ${id} AND status = 'pending'`);
  if (!message) return { skipped: true };
  await api.sendMessage({ chat_id: chatId, text: 'پیام منتظر #' + id + '\n' +
    (message.nickname ?? '') + '\n\n' + [...message.text].slice(0, 3400).join('') });
  return { sent: true };
}
