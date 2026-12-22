import { api, db } from 'sdk';
import { sql } from 'sdk/db';

// Operator-invoked task. A publishing row is never sent again automatically.
export default async function ({ id, action, chatId, messageId, mode, text } = {}) {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid message id');
  if (action === 'reject') {
    const result = await db.run(sql`UPDATE messages SET status = 'rejected'
      WHERE id = ${id} AND status = 'pending' RETURNING user_id`);
    if (result.rows?.[0]) {
      try {
        await api.sendMessage({ chat_id: result.rows[0].user_id, text: 'پیام شما رد شد.' });
      } catch {
        console.log('Rejection notification failed');
      }
    }
    return { changed: result.rowsAffected === 1 };
  }
  if (action === 'edit') {
    if (typeof text !== 'string' || [...text.trim()].length < 5 || [...text.trim()].length > 4000) {
      throw new Error('Invalid message text');
    }
    const result = await db.run(sql`UPDATE messages SET text = ${text.trim()}
      WHERE id = ${id} AND status = 'pending'`);
    return { changed: result.rowsAffected === 1 };
  }
  if (action === 'resolve') {
    if (typeof mode !== 'boolean') throw new Error('Resolve requires a boolean mode');
    if (mode && (!Number.isSafeInteger(chatId) || !Number.isSafeInteger(messageId))) {
      throw new Error('Confirmed publication requires chatId and messageId');
    }
    const result = await db.run(sql`UPDATE messages SET status = ${mode ? 'approved' : 'pending'},
      publication_review = 0, publishing_started_at = NULL,
      telegram_chat_id = ${mode ? chatId : null}, telegram_message_id = ${mode ? messageId : null}
      WHERE id = ${id} AND status = 'publishing' AND publication_review = 1`);
    return { changed: result.rowsAffected === 1 };
  }
  if (action !== 'publish' || !Number.isSafeInteger(chatId) || !['anonymous', 'nickname'].includes(mode)) {
    throw new Error('Publish requires chatId and mode');
  }
  const reserved = await db.run(sql`UPDATE messages SET status = 'publishing',
    publishing_started_at = unixepoch(), publication_review = 0
    WHERE id = ${id} AND status = 'pending' RETURNING text, nickname, user_id`);
  const row = reserved.rows?.[0];
  if (!row) return { changed: false };
  const suffix = mode === 'nickname' && row.nickname ? '\n\nنام مستعار: ' + row.nickname : '';
  let sent;
  try {
    sent = await api.sendMessage({ chat_id: chatId, text: row.text + suffix });
  } catch (error) {
    await db.run(sql`UPDATE messages SET publication_review = 1 WHERE id = ${id} AND status = 'publishing'`);
    throw error;
  }
  try {
    const result = await db.run(sql`UPDATE messages SET status = 'approved', publication_review = 0,
      telegram_chat_id = ${sent.chat.id}, telegram_message_id = ${sent.message_id}
      WHERE id = ${id} AND status = 'publishing'`);
    if (result.rowsAffected !== 1) throw new Error('Publication commit failed');
  } catch (error) {
    await db.run(sql`UPDATE messages SET publication_review = 1 WHERE id = ${id} AND status = 'publishing'`);
    throw error;
  }
  try {
    await api.sendMessage({ chat_id: row.user_id, text: 'پیام شما منتشر شد.' });
  } catch {
    console.log('Publication notification failed');
  }
  return { changed: true, chatId: sent.chat.id, messageId: sent.message_id };
}
