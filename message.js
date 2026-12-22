import { api, db, tasks } from 'sdk';
import { and, desc, eq } from 'sdk/db';
import { users, messages } from '../schema.js';
import { commandOf, validNickname, validMessage } from '../lib/text.js';
import { messageUuid } from '../lib/message-id.js';

export default async function (message) {
  if (message.chat?.type !== 'private' || !message.from || typeof message.text !== 'string') return;
  const userId = message.from.id;
  const value = message.text.trim();
  const reply = (text) => api.sendMessage({ chat_id: message.chat.id, text });
  const update = (fields) => db.update(users).set(fields).where(eq(users.id, userId)).run();
  const pendingOwn = (id) => and(eq(messages.id, id), eq(messages.userId, userId), eq(messages.status, 'pending'));
  await db.insert(users).values({
    id: userId,
    firstName: message.from.first_name ?? '',
    username: message.from.username ?? '',
    joinedAt: Math.floor(Date.now() / 1000),
  }).onConflictDoUpdate({
    target: users.id,
    set: { firstName: message.from.first_name ?? '', username: message.from.username ?? '' },
  }).run();
  const user = await db.select().from(users).where(eq(users.id, userId)).get();
  const command = commandOf(value);
  if (command === 'start' || command === 'help') {
    await update({ inputState: '' });
    return reply('سلام 👋\n/name ثبت نام مستعار\n/send ارسال پیام برای بررسی\n/panel پنل من\n/queue پیام‌های منتظر\n/edit شناسه ویرایش\n/withdraw شناسه لغو ارسال\n/cancel انصراف');
  }
  if (command === 'cancel') {
    await update({ inputState: '' });
    return reply('انصراف انجام شد.');
  }
  if (command === 'name') {
    await update({ inputState: 'nickname' });
    return reply('نام مستعار را بفرستید.');
  }
  if (command === 'send') {
    if (!user?.nickname) return reply('ابتدا با /name نام مستعار ثبت کنید.');
    await update({ inputState: 'message' });
    return reply('متن پیام را بفرستید.');
  }
  if (command === 'panel') {
    const sent = await db.$count(messages, eq(messages.userId, userId));
    const countStatus = (status) => db.$count(messages, and(eq(messages.userId, userId), eq(messages.status, status)));
    const [pending, approved, rejected] = await Promise.all(['pending', 'approved', 'rejected'].map(countStatus));
    return reply('نام مستعار: ' + (user?.nickname || 'ثبت نشده') + '\nتعداد پیام‌ها: ' + sent +
      '\nمنتظر: ' + pending + '\nمنتشرشده: ' + approved + '\nردشده: ' + rejected);
  }
  if (command === 'queue') {
    const rows = await db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.status, 'pending')))
      .orderBy(desc(messages.id)).limit(10).all();
    return reply(rows.length ? rows.map((row) => '#' + row.id + ' — ' + [...row.text].slice(0, 120).join('')).join('\n\n')
      : 'پیام منتظری ندارید.');
  }
  if (command === 'edit' || command === 'withdraw') {
    const raw = value.split(/\s+/)[1];
    const id = Number(raw);
    if (!raw || !/^\d+$/.test(raw) || !Number.isSafeInteger(id) || id < 1) return reply('شناسه را از /queue بگیرید.');
    if (command === 'withdraw') {
      const changed = await db.delete(messages).where(pendingOwn(id)).returning().run();
      return reply(changed.length ? 'ارسال لغو شد.' : 'پیام منتظر پیدا نشد.');
    }
    const row = await db.select().from(messages).where(pendingOwn(id)).get();
    if (!row) return reply('پیام منتظر پیدا نشد.');
    await update({ inputState: 'edit:' + id });
    return reply('متن جدید را بفرستید.');
  }
  if (command) return reply('برای راهنما /help را بزنید.');
  if (user?.inputState?.startsWith('edit:')) {
    const id = Number(user.inputState.slice(5));
    if (!Number.isSafeInteger(id) || id < 1) {
      await update({ inputState: '' });
      return reply('برای راهنما /help را بزنید.');
    }
    if (!validMessage(value)) return reply('متن باید بین ۵ تا ۴۰۰۰ کاراکتر باشد.');
    const changed = await db.update(messages).set({ text: value }).where(pendingOwn(id)).returning().run();
    await update({ inputState: '' });
    return reply(changed.length ? 'متن ویرایش شد.' : 'پیام دیگر در صف نیست.');
  }
  if (user?.inputState === 'nickname') {
    if (!validNickname(value)) return reply('نام باید بین ۲ تا ۶۴ کاراکتر باشد.');
    await update({ nickname: value, inputState: '' });
    return reply('نام مستعار ثبت شد.');
  }
  if (user?.inputState === 'message') {
    if (!validMessage(value)) return reply('متن باید بین ۵ تا ۴۰۰۰ کاراکتر باشد.');
    const now = Math.floor(Date.now() / 1000);
    if (user.lastMessageAt != null && now - user.lastMessageAt < 30) {
      return reply('لطفاً کمی صبر کنید و دوباره تلاش کنید.');
    }
    const [saved] = await db.insert(messages).values({
      userId, nickname: user.nickname, text: value, status: 'pending', createdAt: now,
      messageUuid: messageUuid(message.chat.id, message.message_id),
    }).returning().run();
    await update({ inputState: '', lastMessageAt: now });
    try {
      await tasks.enqueue('notifyReview', { id: saved.id });
    } catch {
      console.log('Review notification could not be queued');
    }
    return reply('پیام برای بررسی ثبت شد.');
  }
  return reply('برای ارسال پیام /send را بزنید.');
}
