import { api, BotApiError, tasks } from 'sdk';
import { db, sql } from 'sdk/db';
import {
  admins, adminAuditLogs, bannedUsers, broadcastDeliveries, broadcasts, messages, reports, settings, users,
} from '../schema.js';
import { and, asc, desc, eq, gt, lt } from 'sdk/db';
import {
  escapeHtml, isValidBotText, isValidMessage, isValidNickname, isValidReport, isValidTelegramUserId,
  MESSAGE_MAX_LENGTH, MESSAGE_MIN_LENGTH, NICKNAME_MIN_LENGTH, NICKNAME_MAX_LENGTH, truncate,
} from './validation.js';

const SPAM_DELAY_SECONDS = 30;
const ADMIN_ACTIVE_SECONDS = 30 * 60;
const HTML = { parse_mode: 'HTML' };

const USER_KEYBOARD = {
  keyboard: [
    [{ text: '📝 ارسال پیام' }, { text: '👤 پنل من' }],
    [{ text: '📚 راهنما' }, { text: '🚨 ارسال گزارش' }],
  ],
  resize_keyboard: true,
};
const ADMIN_KEYBOARD = {
  keyboard: [
    [{ text: '🛠 پنل مدیریت' }, { text: '📥 صف بررسی' }],
    [{ text: '📢 ارسال همگانی' }, { text: '🩺 سلامت ربات' }],
    [{ text: '📝 ارسال پیام' }, { text: '👤 پنل من' }],
    [{ text: '🚨 ارسال گزارش' }, { text: '🚪 خروج مدیریت' }],
  ],
  resize_keyboard: true,
};
const CANCEL_KEYBOARD = {
  keyboard: [[{ text: '❌ انصراف' }]],
  resize_keyboard: true,
};
const BUTTON_COMMANDS = new Map([
  ['📝 ارسال پیام', 'send'],
  ['👤 پنل من', 'panel'],
  ['📚 راهنما', 'help'],
  ['🚨 ارسال گزارش', 'report'],
  ['🛠 پنل مدیریت', 'admin_panel'],
  ['📥 صف بررسی', 'queue'],
  ['📢 ارسال همگانی', 'broadcast'],
  ['🩺 سلامت ربات', 'health_status'],
  ['🚪 خروج مدیریت', 'logout'],
  ['❌ انصراف', 'cancel'],
]);
const USER_COMMANDS = [
  { command: 'start', description: 'شروع ربات' },
  { command: 'send', description: 'ارسال پیام' },
  { command: 'report', description: 'ارسال گزارش' },
  { command: 'panel', description: 'پنل کاربری' },
  { command: 'rename', description: 'تغییر نام مستعار' },
  { command: 'mystats', description: 'آمار پیام‌ها' },
  { command: 'history', description: 'تاریخچه پیام‌ها' },
  { command: 'mypending', description: 'پیام‌های منتظر من' },
  { command: 'cancel', description: 'لغو عملیات' },
  { command: 'help', description: 'راهنما' },
];
const ADMIN_COMMANDS = [
  ...USER_COMMANDS,
  { command: 'admin', description: 'ورود به پنل مدیریت' },
  { command: 'reports', description: 'گزارش‌های پاسخ‌داده‌نشده' },
  { command: 'admin_panel', description: 'آمار مدیریت' },
  { command: 'queue', description: 'صف بررسی پیام‌ها' },
  { command: 'admins', description: 'فهرست مدیران' },
  { command: 'ban', description: 'مسدودکردن شناسه کاربر' },
  { command: 'unban', description: 'رفع مسدودی کاربر' },
  { command: 'broadcast', description: 'ارسال همگانی' },
  { command: 'toggle_bot', description: 'فعال یا غیرفعال کردن ربات' },
  { command: 'clear_queue', description: 'پاک‌کردن صف' },
  { command: 'chart', description: 'آمار هفتگی پیام‌ها' },
  { command: 'audit_log', description: 'گزارش فعالیت مدیران' },
  { command: 'review_publications', description: 'انتشارهای نامشخص' },
  { command: 'resolve_publication', description: 'تعیین نتیجه انتشار' },
  { command: 'logout', description: 'خروج مدیریت' },
];

const now = () => Math.floor(Date.now() / 1000);
const inline = (...rows) => ({ inline_keyboard: rows });
const button = (text, callback_data) => ({ text, callback_data });
const moderationKeyboard = (uuid, version) => inline(
  [button('انتشار ناشناس', `mod:anonymous:${uuid}:${version}`),
    button('انتشار با مشخصات', `mod:identified:${uuid}:${version}`)],
  [button('رد ❌', `mod:reject:${uuid}:${version}`), button('پاسخ 📨', `mod:reply:${uuid}:${version}`)],
  [button('ویرایش ✏️', `mod:edit:${uuid}:${version}`)],
);

async function send(chatId, text, options = {}) {
  return api.sendMessage({ chat_id: chatId, text, ...options });
}

async function notifyUser(userId, text, options = {}) {
  try {
    await send(userId, text, options);
    return true;
  } catch (error) {
    if (error instanceof BotApiError && error.code === 403) {
      console.info(`User notification unavailable: user_id=${userId}`);
      return false;
    }
    if (error instanceof BotApiError && error.code === 429) {
      console.warn(`User notification rate limited: user_id=${userId}, retry_after=${error.parameters?.retry_after ?? 1}`);
      return false;
    }
    throw error;
  }
}

async function editCallback(query, text, replyMarkup) {
  if (!query.message) return;
  try {
    await api.editMessageText({
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      text,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
  } catch (error) {
    if (error instanceof BotApiError && error.code === 400
        && error.description.toLowerCase().includes('message is not modified')) return;
    throw error;
  }
}

async function getUser(userId) {
  return db.select().from(users).where(eq(users.id, userId)).get();
}

async function touchUser(from) {
  const timestamp = now();
  await db.insert(users).values({
    id: from.id,
    firstName: from.first_name ?? null,
    username: from.username ?? null,
    joinedAt: timestamp,
  }).onConflictDoUpdate({
    target: users.id,
    set: { firstName: from.first_name ?? null, username: from.username ?? null },
  }).run();
}

async function setState(userId, inputState = null, stateData = null) {
  await db.update(users).set({ inputState, stateData }).where(eq(users.id, userId)).run();
}

async function isBanned(userId) {
  return Boolean(await db.select().from(bannedUsers).where(eq(bannedUsers.userId, userId)).get());
}

async function activeAdmin(userId) {
  const activeSince = now() - ADMIN_ACTIVE_SECONDS;
  const admin = await db.select().from(admins)
    .where(and(eq(admins.userId, userId), eq(admins.enabled, 1),
      eq(admins.sessionActive, 1), gt(admins.lastSeenAt, activeSince)))
    .get();
  if (!admin) return null;
  await db.update(admins).set({ lastSeenAt: now() }).where(eq(admins.userId, userId)).run();
  return admin;
}

async function requireUser(message) {
  if (!message.from || await isBanned(message.from.id)) {
    await send(message.chat.id, '⛔ دسترسی شما به ربات امکان‌پذیر نیست.');
    return false;
  }
  return true;
}

async function audit(adminUserId, action, { targetUserId = null, messageUuid = null, details = null } = {}) {
  await db.insert(adminAuditLogs).values({
    adminUserId, action, targetUserId, messageUuid, details: truncate(details, 1000), createdAt: now(),
  }).run();
}

async function getAdmins() {
  return db.select().from(admins)
    .where(and(eq(admins.enabled, 1), gt(admins.lastSeenAt, now() - ADMIN_ACTIVE_SECONDS))).all();
}

async function notifyAdmins(text, replyMarkup) {
  const recipients = await getAdmins();
  const reviewChatId = await setting('review_chat_id');
  if (reviewChatId && !recipients.some((admin) => String(admin.userId) === reviewChatId)) {
    recipients.push({ userId: Number(reviewChatId) });
  }
  let delivered = 0;
  for (const admin of recipients) {
    try {
      await send(admin.userId, text, { ...HTML, ...(replyMarkup ? { reply_markup: replyMarkup } : {}) });
      delivered += 1;
    } catch (error) {
      if (error instanceof BotApiError && error.code === 403) {
        console.info(`Admin notification unavailable: user_id=${admin.userId}`);
        continue;
      }
      if (error instanceof BotApiError && error.code === 429) {
        console.warn(`Admin notification rate limited: user_id=${admin.userId}, retry_after=${error.parameters?.retry_after ?? 1}`);
        continue;
      }
      throw error;
    }
  }
  return delivered;
}

async function showHome(chatId, userId, text) {
  const admin = await activeAdmin(userId);
  await send(chatId, text, { reply_markup: admin ? ADMIN_KEYBOARD : USER_KEYBOARD });
}

async function start(message) {
  await touchUser(message.from);
  const user = await getUser(message.from.id);
  const admin = await activeAdmin(message.from.id);
  await api.setMyCommands({
    commands: admin ? ADMIN_COMMANDS : USER_COMMANDS,
    ...(admin ? { scope: { type: 'chat', chat_id: message.from.id } } : {}),
  });
  if (user?.nickname) {
    await showHome(message.chat.id, message.from.id, '👋 خوش آمدید. از منوی پایین استفاده کنید.');
    return;
  }
  await setState(message.from.id, 'nickname');
  await send(message.chat.id, 'سلام 👋\nبرای شروع، یک نام مستعار بفرستید.', { reply_markup: CANCEL_KEYBOARD });
}

async function help(message, isAdmin) {
  const common = '📝 /send — ارسال پیام برای بررسی\n'
    + '🚨 /report — ارسال گزارش به مدیران\n'
    + '👤 /panel — آمار و پنل کاربری\n'
    + '📨 /mypending — پیام‌های منتظر خودتان\n'
    + '❌ /cancel — لغو عملیات';
  const adminHelp = '\n\n🛠 دستورات مدیر:\n'
    + '/admin_panel، /queue، /admins، /ban، /unban، /broadcast، /chart، /audit_log\n'
    + '/toggle_bot، /clear_queue، /review_publications، /resolve_publication';
  await send(message.chat.id, `📚 راهنما\n\n${common}${isAdmin ? adminHelp : ''}`);
}

async function beginInput(message, state, prompt) {
  if (!(await requireUser(message))) return;
  await setState(message.from.id, state);
  await send(message.chat.id, prompt, { reply_markup: CANCEL_KEYBOARD });
}

async function sendReport(message) {
  const body = message.text.trim();
  if (!isValidReport(body)) {
    await send(message.chat.id, '❌ گزارش باید بین 1 تا 3000 کاراکتر باشد.');
    return;
  }
  const report = (await db.insert(reports).values({
    userId: message.from.id, text: body, createdAt: now(),
  }).returning().run())[0];
  const user = await getUser(message.from.id);
  const fullName = [message.from.first_name, message.from.last_name].filter(Boolean).join(' ');
  const notice = '🚨 <b>گزارش جدید</b>\n━━━━━━━━━━━━━━━━━━\n'
    + `👤 نام مستعار: ${escapeHtml(user?.nickname || 'ثبت‌نشده')}\n`
    + `👤 نام: ${escapeHtml(fullName || 'ندارد')}\n`
    + `📛 نام کاربری: ${escapeHtml(message.from.username ? `@${message.from.username}` : 'ندارد')}\n`
    + `🆔 شناسه: <code>${message.from.id}</code>\n\n`
    + `📄 <b>گزارش:</b>\n${escapeHtml(body)}`;
  const markup = inline([button('📝 پاسخ به گزارش‌دهنده', `report:reply:${report.id}`)]);
  const delivered = await notifyAdmins(notice, markup);
  await setState(message.from.id);
  await showHome(message.chat.id, message.from.id, delivered
    ? '✅ گزارش شما برای مدیران ارسال شد.'
    : '✅ گزارش ثبت شد؛ مدیران پس از آنلاین‌شدن آن را خواهند دید.');
}

async function queueMessage(message) {
  const user = await getUser(message.from.id);
  if (!user?.nickname) {
    await setState(message.from.id, 'nickname');
    await send(message.chat.id, 'ابتدا یک نام مستعار بفرستید:');
    return;
  }
  const text = message.text.trim();
  if (!isValidMessage(text)) {
    await send(message.chat.id, `❌ طول پیام باید بین ${MESSAGE_MIN_LENGTH} و ${MESSAGE_MAX_LENGTH} کاراکتر باشد.`);
    return;
  }
  const timestamp = now();
  if (user.lastMessageAt && timestamp - user.lastMessageAt < SPAM_DELAY_SECONDS) {
    await send(message.chat.id, `⏳ لطفاً ${SPAM_DELAY_SECONDS - (timestamp - user.lastMessageAt)} ثانیه دیگر صبر کنید.`);
    return;
  }
  if ((await db.select().from(settings).where(eq(settings.key, 'bot_enabled')).get())?.value === '0') {
    await send(message.chat.id, '🚧 ربات موقتاً غیرفعال است؛ لطفاً بعداً دوباره تلاش کنید.');
    return;
  }
  const uuid = crypto.randomUUID();
  await db.insert(messages).values({
    userId: message.from.id, nickname: user.nickname, text, status: 'pending',
    createdAt: timestamp, messageUuid: uuid,
  }).run();
  await db.update(users).set({ lastMessageAt: timestamp }).where(eq(users.id, message.from.id)).run();
  const markup = moderationKeyboard(uuid, 0);
  const notice = '📥 <b>پیام جدید برای بررسی</b>\n━━━━━━━━━━━━━━━━━━\n'
    + `📝 ${escapeHtml(text)}\n\n`
    + `👤 نام مستعار: ${escapeHtml(user.nickname)}\n🆔 شناسه: <code>${message.from.id}</code>`;
  const delivered = await notifyAdmins(notice, markup);
  const stats = await userStats(message.from.id);
  const ack = `✅ پیام شما در صف بررسی قرار گرفت.\n\n📊 ارسال‌شده: ${stats.sent}`
    + ` | منتشرشده: ${stats.approved} | ردشده: ${stats.rejected} | منتظر: ${stats.pending}`
    + (delivered ? '' : '\n\n⚠️ مدیر فعالی برای دریافت اعلان در دسترس نیست؛ پیام ذخیره شده است.');
  await setState(message.from.id);
  await send(message.chat.id, ack, {
    reply_markup: inline([button('✏️ ویرایش پیام', `own:edit:${uuid}`), button('🗑 لغو ارسال', `own:cancel:${uuid}`)]),
  });
}

async function userStats(userId) {
  const result = await db.get(sql`
    SELECT COUNT(*) AS sent,
      SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved,
      SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected,
      SUM(CASE WHEN status IN ('pending', 'publishing') THEN 1 ELSE 0 END) AS pending
    FROM messages WHERE user_id = ${userId}
  `);
  return {
    sent: Number(result?.sent ?? 0),
    approved: Number(result?.approved ?? 0),
    rejected: Number(result?.rejected ?? 0),
    pending: Number(result?.pending ?? 0),
  };
}

async function userPanel(message) {
  const user = await getUser(message.from.id);
  if (!user?.nickname) {
    await send(message.chat.id, 'ابتدا برای ثبت نام مستعار /start را بزنید.');
    return;
  }
  const stats = await userStats(message.from.id);
  await send(message.chat.id,
    `👤 <b>پنل کاربری</b>\nنام مستعار: ${escapeHtml(user.nickname)}\n\n`
      + `📝 ارسال‌شده: ${stats.sent}\n✅ منتشرشده: ${stats.approved}\n`
      + `❌ ردشده: ${stats.rejected}\n⏳ در انتظار: ${stats.pending}`,
    { ...HTML, reply_markup: inline(
      [button('📊 آمار من', 'user:stats'), button('📜 تاریخچه', 'user:history')],
      [button('✏️ تغییر نام مستعار', 'user:rename'), button('📌 قوانین', 'user:rules')],
    ) });
}

async function history(message) {
  const rows = await db.select({ text: messages.text, status: messages.status, createdAt: messages.createdAt })
    .from(messages).where(eq(messages.userId, message.from.id))
    .orderBy(desc(messages.id)).limit(10).all();
  if (!rows.length) {
    await send(message.chat.id, '📭 هنوز پیامی ارسال نکرده‌اید.');
    return;
  }
  const status = { pending: 'در انتظار', publishing: 'انتشار نامشخص', approved: 'منتشرشده', rejected: 'ردشده' };
  const lines = rows.reverse().map((row, index) =>
    `${index + 1}. ${status[row.status] ?? row.status} — ${new Date(row.createdAt * 1000).toISOString().slice(0, 16)} UTC\n${truncate(row.text, 250)}`);
  await send(message.chat.id, `📜 تاریخچه\n\n${lines.join('\n\n')}`);
}

async function showQueue(chatId, userId, admin, anchor = 0, previous = false, editMessageId = null) {
  const conditions = [eq(messages.status, 'pending')];
  if (!admin) conditions.push(eq(messages.userId, userId));
  if (anchor) conditions.push(previous ? lt(messages.id, anchor) : gt(messages.id, anchor));
  let query = db.select().from(messages).where(and(...conditions));
  query = query.orderBy(previous ? desc(messages.id) : asc(messages.id)).limit(1);
  const row = await query.get();
  const kind = admin ? 'a' : 'u';
  let text = '📭 پیامی در صف نیست.';
  let markup = inline([button('↻ تازه‌سازی', `queue:${kind}:next:0`)]);
  if (row) {
    text = `${admin ? '📥 صف بررسی' : '📨 پیام منتظر شما'}\n\n${truncate(row.text, MESSAGE_MAX_LENGTH)}`;
    const controls = admin
      ? [
        [button('ناشناس', `mod:anonymous:${row.messageUuid}:${row.textVersion}`), button('با مشخصات', `mod:identified:${row.messageUuid}:${row.textVersion}`)],
        [button('رد', `mod:reject:${row.messageUuid}:${row.textVersion}`), button('پاسخ', `mod:reply:${row.messageUuid}:${row.textVersion}`)],
        [button('ویرایش', `mod:edit:${row.messageUuid}:${row.textVersion}`)],
      ]
      : [[button('✏️ ویرایش', `own:edit:${row.messageUuid}`), button('🗑 لغو', `own:cancel:${row.messageUuid}`)]];
    markup = inline(...controls,
      [button('قبلی', `queue:${kind}:prev:${row.id}`),
        button('↻ ابتدا', `queue:${kind}:next:0`),
        button('بعدی', `queue:${kind}:next:${row.id}`)]);
  }
  if (editMessageId) {
    await api.editMessageText({ chat_id: chatId, message_id: editMessageId, text, reply_markup: markup });
  } else {
    await send(chatId, text, { reply_markup: markup });
  }
}

async function publishMessage(query, action, uuid, version) {
  const row = await db.select().from(messages).where(eq(messages.messageUuid, uuid)).get();
  if (!row || row.status !== 'pending') {
    await editCallback(query, '⛔ این پیام دیگر در صف بررسی نیست.');
    return;
  }
  if (Number(version) !== row.textVersion) {
    await editCallback(query, '🔄 متن پیام تغییر کرده است؛ لطفاً نسخهٔ تازهٔ صف را بررسی کنید.');
    return;
  }
  if (action === 'reject') {
    const changed = await db.update(messages).set({ status: 'rejected' })
      .where(and(eq(messages.messageUuid, uuid), eq(messages.status, 'pending'))).run();
    if (!changed.rowsAffected) {
      await editCallback(query, '⛔ پیام توسط مدیر دیگری بررسی شده است.');
      return;
    }
    await audit(query.from.id, 'reject', { targetUserId: row.userId, messageUuid: uuid });
    await editCallback(query, '❌ پیام رد شد.');
    await notifyUser(row.userId, '⚠️ پیام شما توسط مدیر رد شد.');
    return;
  }
  if (action === 'edit' || action === 'reply') {
    const admin = await activeAdmin(query.from.id);
    await setState(query.from.id, action === 'edit' ? 'admin_edit_message' : 'admin_reply_message', { uuid });
    await editCallback(query, action === 'edit'
      ? '✏️ متن جدید پیام را بفرستید. برای لغو /cancel را بزنید.'
      : `📨 پاسخ خود را بفرستید:\n\n${truncate(row.text, 1500)}`);
    return;
  }
  if (!['anonymous', 'identified'].includes(action)) {
    await editCallback(query, '❌ عملیات نامعتبر است.');
    return;
  }
  const groupId = Number(await setting('group_id'));
  if (!Number.isSafeInteger(groupId) || groupId >= 0) {
    await editCallback(query, '❌ شناسه گروه/کانال تنظیم نشده است؛ مدیر باید تنظیمات سرورلس را تکمیل کند.');
    return;
  }
  const reserve = await db.update(messages).set({
    status: 'publishing', publishingStartedAt: now(), publicationReview: 0,
  }).where(and(eq(messages.messageUuid, uuid), eq(messages.status, 'pending'), eq(messages.text, row.text))).run();
  if (!reserve.rowsAffected) {
    await editCallback(query, '⛔ این پیام دیگر در صف انتشار نیست.');
    return;
  }
  const sender = action === 'identified'
    ? await getUser(row.userId)
    : null;
  const footer = action === 'identified'
    ? `👤 ${escapeHtml(sender?.firstName || 'بدون نام')}\n`
      + `📛 ${escapeHtml(sender?.username ? `@${sender.username}` : 'بدون نام کاربری')}\n`
      + `🆔 <code>${row.userId}</code>`
    : `👤 ${escapeHtml(row.nickname || 'ناشناس')}`;
  let result;
  try {
    result = await api.sendMessage({
      chat_id: groupId,
      text: `${action === 'identified' ? '📩 <b>پیام با مشخصات فرستنده</b>' : '📩 <b>پیام ناشناس</b>'}`
        + `\n━━━━━━━━━━━━━━━━━━\n\n📝 ${escapeHtml(row.text)}\n\n${footer}`,
      ...HTML,
    });
  } catch (error) {
    if (error instanceof BotApiError && [400, 403, 429].includes(error.code)) {
      await db.update(messages).set({ status: 'pending', publishingStartedAt: null })
        .where(and(eq(messages.messageUuid, uuid), eq(messages.status, 'publishing'))).run();
      await editCallback(query, error.code === 429
        ? '⏳ محدودیت موقت تلگرام؛ پیام به صف بررسی برگشت.'
        : '❌ انتشار انجام نشد؛ پیام به صف بررسی برگشت.',
      moderationKeyboard(uuid, row.textVersion));
      return;
    }
    await db.update(messages).set({ publicationReview: 1 })
      .where(and(eq(messages.messageUuid, uuid), eq(messages.status, 'publishing'))).run();
    throw error;
  }
  const committed = await db.update(messages).set({
    status: 'approved',
    telegramChatId: result.chat.id,
    telegramMessageId: result.message_id,
    publishingStartedAt: null,
    publicationReview: 0,
  }).where(and(eq(messages.messageUuid, uuid), eq(messages.status, 'publishing'))).run();
  if (!committed.rowsAffected) {
    await db.update(messages).set({ publicationReview: 1 })
      .where(eq(messages.messageUuid, uuid)).run();
    await editCallback(query, `⚠️ پیام منتشر شد اما ثبت نتیجه ناموفق بود. شناسه: ${uuid}`);
    return;
  }
  await audit(query.from.id, 'publish', {
    targetUserId: row.userId, messageUuid: uuid, details: action,
  });
  await editCallback(query, '✅ پیام منتشر شد.');
  await notifyUser(row.userId, '✅ پیام شما منتشر شد.');
}

async function receiveAdminReply(message, user, state) {
  const text = message.text.trim();
  if (!isValidBotText(text)) {
    await send(message.chat.id, `❌ پاسخ باید بین 1 تا ${MESSAGE_MAX_LENGTH} کاراکتر باشد.`);
    return;
  }
  if (state.inputState === 'admin_reply_report') {
    const reportId = state.stateData?.reportId;
    const report = await db.select().from(reports).where(eq(reports.id, reportId)).get();
    if (!report || report.status !== 'open') {
      await setState(user.id);
      await send(message.chat.id, 'گزارش قبلاً پاسخ داده شده یا پیدا نشد.');
      return;
    }
    const changed = await db.update(reports).set({
      status: 'replied', adminReply: text, repliedBy: user.id, repliedAt: now(),
    }).where(and(eq(reports.id, reportId), eq(reports.status, 'open'))).run();
    if (!changed.rowsAffected) {
      await setState(user.id);
      await send(message.chat.id, 'این گزارش هم‌زمان پاسخ داده شد.');
      return;
    }
    await audit(user.id, 'reply_report', { targetUserId: report.userId, details: `report_id=${reportId}` });
    const delivered = await notifyUser(report.userId,
      `🧑‍💻 <b>پاسخ مدیر به گزارش شما</b>\n━━━━━━━━━━━━━━━━━━\n\n${escapeHtml(text)}`, HTML);
    await setState(user.id);
    await showHome(message.chat.id, user.id, delivered
      ? '✅ پاسخ به گزارش‌دهنده ارسال و ثبت شد.'
      : '⚠️ پاسخ ثبت شد اما ارسال به کاربر ممکن نشد.');
    return;
  }
  const uuid = state.stateData?.uuid;
  const row = await db.select().from(messages).where(eq(messages.messageUuid, uuid)).get();
  if (!row || row.status !== 'pending') {
    await setState(user.id);
    await send(message.chat.id, 'این پیام دیگر در صف بررسی نیست.');
    return;
  }
  if (state.inputState === 'admin_reply_message') {
    const saved = await db.update(messages).set({ adminReply: text })
      .where(and(eq(messages.messageUuid, uuid), eq(messages.status, 'pending'))).run();
    if (!saved.rowsAffected) {
      await setState(user.id);
      await send(message.chat.id, 'پیام هم‌زمان از صف خارج شد؛ پاسخ ارسال نشد.');
      return;
    }
    await audit(user.id, 'reply_message', { targetUserId: row.userId, messageUuid: uuid });
    const delivered = await notifyUser(row.userId,
      `🧑‍💻 <b>پاسخ مدیر</b>\n━━━━━━━━━━━━━━━━━━\n\n${escapeHtml(text)}`, HTML);
    await setState(user.id);
    await showHome(message.chat.id, user.id, delivered
      ? '✅ پاسخ برای کاربر ارسال شد.'
      : '⚠️ پاسخ ثبت شد اما ارسال به کاربر ممکن نشد.');
    return;
  }
  if (!isValidMessage(text)) {
    await send(message.chat.id, `طول پیام باید بین ${MESSAGE_MIN_LENGTH} و ${MESSAGE_MAX_LENGTH} کاراکتر باشد.`);
    return;
  }
  const changed = await db.update(messages).set({ text, textVersion: row.textVersion + 1 })
    .where(and(eq(messages.messageUuid, uuid), eq(messages.status, 'pending'),
      eq(messages.textVersion, row.textVersion))).run();
  if (!changed.rowsAffected) {
    await setState(user.id);
    await send(message.chat.id, '⛔ پیام هم‌زمان تغییر کرده است؛ ویرایش شما ذخیره نشد.');
    return;
  }
  await audit(user.id, 'edit_message', { targetUserId: row.userId, messageUuid: uuid });
  await setState(user.id);
  await showHome(message.chat.id, user.id, '✅ متن پیام ویرایش شد.');
}

async function finishOwnEdit(message, user, state) {
  const uuid = state.stateData?.uuid;
  const text = message.text.trim();
  if (!isValidMessage(text)) {
    await send(message.chat.id, `طول پیام باید بین ${MESSAGE_MIN_LENGTH} و ${MESSAGE_MAX_LENGTH} کاراکتر باشد.`);
    return;
  }
  const row = await db.select().from(messages).where(eq(messages.messageUuid, uuid)).get();
  if (!row) {
    await setState(user.id);
    await send(message.chat.id, '⛔ پیام پیدا نشد.');
    return;
  }
  const changed = await db.update(messages).set({ text, textVersion: row.textVersion + 1 })
    .where(and(eq(messages.messageUuid, uuid), eq(messages.userId, user.id),
      eq(messages.status, 'pending'), eq(messages.textVersion, row.textVersion))).run();
  await setState(user.id);
  await send(message.chat.id, changed.rowsAffected
    ? '✅ متن پیام اصلاح شد و همچنان منتظر بررسی است.'
    : '⛔ ویرایش ممکن نیست؛ پیام دیگر در انتظار نیست.');
}

async function cancel(message) {
  await setState(message.from.id);
  await showHome(message.chat.id, message.from.id, '❌ عملیات لغو شد.');
}

async function rename(message, user, text) {
  if (!isValidNickname(text)) {
    await send(message.chat.id, `نام مستعار باید بین ${NICKNAME_MIN_LENGTH} تا ${NICKNAME_MAX_LENGTH} کاراکتر باشد.`);
    return;
  }
  await db.update(users).set({ nickname: text }).where(eq(users.id, user.id)).run();
  await setState(user.id);
  await showHome(message.chat.id, user.id, `✅ نام مستعار شما به «${escapeHtml(text)}» تغییر کرد.`);
}

async function reportReply(query, reportId) {
  const report = await db.select().from(reports).where(eq(reports.id, Number(reportId))).get();
  if (!report || report.status !== 'open') {
    await api.answerCallbackQuery({ callback_query_id: query.id, text: 'این گزارش قبلاً پاسخ داده شده است.' });
    return;
  }
  await setState(query.from.id, 'admin_reply_report', { reportId: report.id });
  await api.answerCallbackQuery({ callback_query_id: query.id });
  await editCallback(query, `📝 پاسخ خود را برای گزارش‌دهنده بفرستید:\n\n${truncate(report.text, 1500)}`);
}

async function processCallback(query) {
  const userId = query.from?.id;
  if (!userId) return;
  if (!query.message) {
    await api.answerCallbackQuery({ callback_query_id: query.id });
    return;
  }
  await touchUser(query.from);
  if (await isBanned(userId)) {
    await api.answerCallbackQuery({ callback_query_id: query.id, text: 'دسترسی مسدود است.', show_alert: true });
    return;
  }
  const data = query.data ?? '';
  if (data.startsWith('report:reply:')) {
    if (!(await activeAdmin(userId))) {
      await api.answerCallbackQuery({ callback_query_id: query.id, text: 'دسترسی مدیر لازم است.', show_alert: true });
      return;
    }
    await reportReply(query, data.slice('report:reply:'.length));
    return;
  }
  if (data.startsWith('mod:')) {
    if (!(await activeAdmin(userId))) {
      await api.answerCallbackQuery({ callback_query_id: query.id, text: 'دسترسی مدیر لازم است.', show_alert: true });
      return;
    }
    await api.answerCallbackQuery({ callback_query_id: query.id });
    const [, action, uuid, version] = data.split(':');
    await publishMessage(query, action, uuid, version);
    return;
  }
  if (data.startsWith('own:')) {
    await api.answerCallbackQuery({ callback_query_id: query.id });
    const [, action, uuid] = data.split(':');
    const row = await db.select().from(messages).where(eq(messages.messageUuid, uuid)).get();
    if (!row || row.userId !== userId || row.status !== 'pending') {
      await editCallback(query, '⛔ پیام متعلق به شما نیست یا دیگر در انتظار نیست.');
      return;
    }
    if (action === 'cancel') {
      const changed = await db.delete(messages)
        .where(and(eq(messages.messageUuid, uuid), eq(messages.userId, userId), eq(messages.status, 'pending'))).run();
      await editCallback(query, changed.rowsAffected
        ? '✅ پیام از صف حذف شد.'
        : '⛔ لغو ممکن نیست؛ پیام دیگر در صف نیست.');
    } else if (action === 'edit') {
      await setState(userId, 'user_edit_message', { uuid });
      await editCallback(query, '✏️ متن جدید پیام را بفرستید. برای لغو /cancel را بزنید.');
    }
    return;
  }
  if (data.startsWith('queue:')) {
    const [, kind, direction, rawAnchor] = data.split(':');
    const admin = kind === 'a';
    if (admin && !(await activeAdmin(userId))) {
      await api.answerCallbackQuery({ callback_query_id: query.id, text: 'دسترسی مدیر لازم است.', show_alert: true });
      return;
    }
    await api.answerCallbackQuery({ callback_query_id: query.id });
    await showQueue(query.message.chat.id, userId, admin, Number(rawAnchor), direction === 'prev', query.message.message_id);
    return;
  }
  if (data.startsWith('user:')) {
    const action = data.slice('user:'.length);
    await api.answerCallbackQuery({ callback_query_id: query.id });
    if (action === 'stats') {
      const stats = await userStats(userId);
      await editCallback(query, `📊 ارسال‌شده: ${stats.sent}\n✅ منتشرشده: ${stats.approved}\n❌ ردشده: ${stats.rejected}\n⏳ منتظر: ${stats.pending}`);
    } else if (action === 'history') {
      const rows = await db.select().from(messages).where(eq(messages.userId, userId)).orderBy(desc(messages.id)).limit(10).all();
      await editCallback(query, rows.length
        ? rows.reverse().map((row, i) => `${i + 1}. ${row.status} — ${truncate(row.text, 200)}`).join('\n\n')
        : '📭 هنوز پیامی ارسال نکرده‌اید.');
    } else if (action === 'rename') {
      await setState(userId, 'nickname');
      await editCallback(query, '✏️ نام مستعار جدید را بفرستید.');
    } else if (action === 'rules') {
      await editCallback(query, '📌 ارسال اسپم، توهین، تهدید و تبلیغات ممنوع است. همه پیام‌ها پیش از انتشار بررسی می‌شوند.');
    }
  }
}

function parseCommand(message) {
  const text = message.text ?? '';
  const first = text.trim().split(/\s+/, 1)[0];
  if (!first.startsWith('/')) return null;
  const [name] = first.slice(1).split('@');
  return { name: name.toLowerCase(), args: text.trim().split(/\s+/).slice(1) };
}

async function handleCommand(message, user, command, args) {
  const isAdmin = Boolean(await activeAdmin(user.id));
  const rest = args.join(' ').trim();
  switch (command) {
    case 'start': return start(message);
    case 'cancel': return cancel(message);
    case 'help':
    case 'admin_help': return help(message, isAdmin);
    case 'send':
      if (!user?.nickname) {
        await setState(user.id, 'nickname');
        await send(message.chat.id, 'ابتدا یک نام مستعار بفرستید:');
      } else await beginInput(message, 'message', '📝 متن پیام خود را بفرستید.');
      return;
    case 'report': return beginInput(message, 'report', '🚨 متن گزارش خود را بفرستید.');
    case 'panel': return userPanel(message);
    case 'mystats': {
      const stats = await userStats(user.id);
      return send(message.chat.id, `📊 ارسال‌شده: ${stats.sent}\n✅ منتشرشده: ${stats.approved}\n❌ ردشده: ${stats.rejected}\n⏳ منتظر: ${stats.pending}`);
    }
    case 'history': return history(message);
    case 'name': return rest ? rename(message, user, rest) : beginInput(message, 'nickname', 'نام مستعار جدید را بفرستید.');
    case 'rules': return send(message.chat.id, '📌 ارسال اسپم، توهین، تهدید و تبلیغات ممنوع است. همه پیام‌ها پیش از انتشار بررسی می‌شوند.');
    case 'rename':
      if (rest) return rename(message, user, rest);
      await setState(user.id, 'nickname');
      return send(message.chat.id, '✏️ نام مستعار جدید را بفرستید.', { reply_markup: CANCEL_KEYBOARD });
    case 'mypending': return showQueue(message.chat.id, user.id, false);
    case 'queue':
      if (!isAdmin) return send(message.chat.id, '⛔ دسترسی مدیر لازم است.');
      return showQueue(message.chat.id, user.id, true);
    case 'admin':
      if (!(await db.select().from(admins).where(and(eq(admins.userId, user.id), eq(admins.enabled, 1))).get())) {
        return send(message.chat.id, '⛔ حساب شما از طریق CLI به‌عنوان مدیر ثبت نشده است.');
      }
      await db.update(admins).set({ sessionActive: 1, lastSeenAt: now() }).where(eq(admins.userId, user.id)).run();
      await api.setMyCommands({ commands: ADMIN_COMMANDS, scope: { type: 'chat', chat_id: user.id } });
      return send(message.chat.id, '✅ پنل مدیریت فعال شد.', { reply_markup: ADMIN_KEYBOARD });
    case 'admin_panel': return isAdmin ? adminDashboard(message.chat.id) : send(message.chat.id, '⛔ دسترسی مدیر لازم است.');
    case 'admins': return isAdmin ? listAdmins(message.chat.id) : send(message.chat.id, '⛔ دسترسی مدیر لازم است.');
    case 'reports': return isAdmin ? showReports(message.chat.id) : send(message.chat.id, '⛔ دسترسی مدیر لازم است.');
    case 'ban':
    case 'unban': return isAdmin ? changeBan(message, args[0], command === 'ban') : send(message.chat.id, '⛔ دسترسی مدیر لازم است.');
    case 'broadcast':
      if (!isAdmin) return send(message.chat.id, '⛔ دسترسی مدیر لازم است.');
      await setState(user.id, 'broadcast');
      return send(message.chat.id, '📢 متن پیام همگانی را بفرستید. برای لغو /cancel را بزنید.', { reply_markup: CANCEL_KEYBOARD });
    case 'toggle_bot': return isAdmin ? toggleBot(message) : send(message.chat.id, '⛔ دسترسی مدیر لازم است.');
    case 'clear_queue': return isAdmin ? clearQueue(message) : send(message.chat.id, '⛔ دسترسی مدیر لازم است.');
    case 'chart': return isAdmin ? chart(message.chat.id) : send(message.chat.id, '⛔ دسترسی مدیر لازم است.');
    case 'health_status': return isAdmin ? healthStatus(message.chat.id) : send(message.chat.id, '⛔ دسترسی مدیر لازم است.');
    case 'audit_log': return isAdmin ? showAudit(message.chat.id) : send(message.chat.id, '⛔ دسترسی مدیر لازم است.');
    case 'review_publications': return isAdmin ? reviewPublications(message.chat.id) : send(message.chat.id, '⛔ دسترسی مدیر لازم است.');
    case 'resolve_publication': return isAdmin ? resolvePublication(message, args) : send(message.chat.id, '⛔ دسترسی مدیر لازم است.');
    case 'logout':
      if (!isAdmin) return send(message.chat.id, '⛔ دسترسی مدیر لازم است.');
      await db.update(admins).set({ sessionActive: 0 }).where(eq(admins.userId, user.id)).run();
      await api.setMyCommands({ commands: USER_COMMANDS, scope: { type: 'chat', chat_id: user.id } });
      return send(message.chat.id, '✅ از پنل مدیریت خارج شدید.', { reply_markup: USER_KEYBOARD });
    default: return;
  }
}

async function receiveInput(message, user, state) {
  const text = (message.text ?? '').trim();
  switch (state.inputState) {
    case 'nickname': return rename(message, user, text);
    case 'message': return queueMessage(message);
    case 'report': return sendReport(message);
    case 'user_edit_message': return finishOwnEdit(message, user, state);
    case 'admin_edit_message':
    case 'admin_reply_message':
    case 'admin_reply_report':
      if (!(await activeAdmin(user.id))) {
        await setState(user.id);
        return send(message.chat.id, '⛔ نشست مدیریت منقضی شده است؛ /admin را بزنید.');
      }
      return receiveAdminReply(message, user, state);
    case 'broadcast': return startBroadcast(message, user, text);
    default: return send(message.chat.id, 'برای استفاده از ربات /start را بزنید.');
  }
}

export async function handleMessage(message, ctx) {
  if (!message?.from || !message.chat || message.chat.type !== 'private') return;
  if (!(await requireUser(message))) return;
  await touchUser(message.from);
  const user = await getUser(message.from.id);
  const normalizedText = message.text?.trim() ?? '';
  const command = parseCommand(message);
  if (command) {
    await handleCommand(message, user, command.name, command.args);
    return;
  }
  const buttonCommand = BUTTON_COMMANDS.get(normalizedText);
  if (buttonCommand) {
    await handleCommand(message, user, buttonCommand, []);
    return;
  }
  if (message.text === undefined) return;
  if (user?.inputState) {
    await receiveInput(message, user, user);
    return;
  }
  await send(message.chat.id, 'برای نوشتن پیام ابتدا «📝 ارسال پیام» را انتخاب کنید.');
}

export async function handleCallback(query) {
  await processCallback(query);
}

async function setting(key) {
  return (await db.select().from(settings).where(eq(settings.key, key)).get())?.value ?? null;
}

async function adminDashboard(chatId) {
  const summary = await db.get(sql`
    SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM messages) AS sent,
      (SELECT COUNT(*) FROM messages WHERE status = 'approved') AS approved,
      (SELECT COUNT(*) FROM messages WHERE status = 'rejected') AS rejected,
      (SELECT COUNT(*) FROM messages WHERE status IN ('pending','publishing')) AS pending,
      (SELECT COUNT(*) FROM banned_users) AS banned,
      (SELECT COUNT(*) FROM admins WHERE enabled = 1) AS admins
  `);
  await send(chatId, `🛠 پنل مدیریت\n\n👥 کاربران: ${summary.users}\n📝 پیام‌ها: ${summary.sent}`
    + `\n✅ منتشرشده: ${summary.approved}\n❌ ردشده: ${summary.rejected}`
    + `\n⏳ منتظر: ${summary.pending}\n🚫 مسدود: ${summary.banned}\n👮 مدیران: ${summary.admins}`);
}

async function listAdmins(chatId) {
  const rows = await getAdmins();
  await send(chatId, rows.length
    ? `👮 مدیران ثبت‌شده:\n${rows.map((row) =>
      `${row.firstName || 'بدون نام'}${row.username ? ` (@${row.username})` : ''} — ${row.userId}`
    ).join('\n')}`
    : 'ℹ️ هیچ مدیری ثبت نشده است.');
}

async function showReports(chatId) {
  const openReports = await db.select().from(reports).where(eq(reports.status, 'open'))
    .orderBy(asc(reports.id)).limit(10).all();
  if (!openReports.length) return send(chatId, '✅ گزارش بی‌پاسخی وجود ندارد.');
  for (const report of openReports) {
    const user = await getUser(report.userId);
    await send(chatId, `🚨 گزارش #${report.id}\n`
      + `👤 ${escapeHtml(user?.nickname || 'بدون نام مستعار')} — <code>${report.userId}</code>\n\n`
      + escapeHtml(truncate(report.text, 3000)),
    { ...HTML, reply_markup: inline([button('📝 پاسخ', `report:reply:${report.id}`)]) });
  }
}

async function changeBan(message, rawId, ban) {
  const userId = Number(rawId);
  if (!isValidTelegramUserId(rawId)) return send(message.chat.id, `استفاده صحیح: /${ban ? 'ban' : 'unban'} user_id`);
  if (userId === message.from.id) return send(message.chat.id, '⛔ نمی‌توانید خودتان را مسدود کنید.');
  if (ban) {
    await db.insert(bannedUsers).values({ userId }).onConflictDoNothing({ target: bannedUsers.userId }).run();
  } else {
    await db.delete(bannedUsers).where(eq(bannedUsers.userId, userId)).run();
  }
  await audit(message.from.id, ban ? 'ban' : 'unban', { targetUserId: userId });
  await send(message.chat.id, `✅ کاربر ${userId} ${ban ? 'مسدود شد' : 'از مسدودی خارج شد'}.`);
}

async function toggleBot(message) {
  const enabled = (await setting('bot_enabled')) !== '0';
  const nextValue = enabled ? '0' : '1';
  await db.insert(settings).values({ key: 'bot_enabled', value: nextValue })
    .onConflictDoUpdate({ target: settings.key, set: { value: nextValue } }).run();
  await audit(message.from.id, 'toggle_bot', { details: `enabled=${nextValue}` });
  await send(message.chat.id, `وضعیت دریافت پیام: ${nextValue === '1' ? '🟢 فعال' : '🔴 غیرفعال'}`);
}

async function clearQueue(message) {
  const deleted = await db.delete(messages).where(eq(messages.status, 'pending')).run();
  await audit(message.from.id, 'clear_queue', { details: `deleted=${deleted.rowsAffected}` });
  await send(message.chat.id, `🗑 ${deleted.rowsAffected} پیام از صف حذف شد.`);
}

async function healthStatus(chatId) {
  const counts = await db.get(sql`
    SELECT
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN status = 'publishing' AND publication_review = 1 THEN 1 ELSE 0 END) AS uncertain
    FROM messages
  `);
  await send(chatId, `🩺 وضعیت پایگاه داده: ✅\n⏳ پیام‌های منتظر: ${Number(counts?.pending ?? 0)}`
    + `\n🔎 انتشارهای نامشخص: ${Number(counts?.uncertain ?? 0)}`);
}

async function chart(chatId) {
  const rows = await db.all(sql`
    SELECT date(created_at, 'unixepoch') AS day, COUNT(*) AS total
    FROM messages
    WHERE created_at >= unixepoch('now', '-6 days', 'start of day')
    GROUP BY day ORDER BY day ASC
  `);
  const counts = new Map(rows.map((row) => [row.day, Number(row.total)]));
  const lines = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const date = new Date((now() - offset * 86400) * 1000).toISOString().slice(0, 10);
    const count = counts.get(date) ?? 0;
    lines.push(`${date.slice(5)} ${'█'.repeat(Math.min(count, 20))} ${count}`);
  }
  await send(chatId, `📊 پیام‌های ۷ روز اخیر (UTC)\n\n${lines.join('\n')}`);
}

async function showAudit(chatId) {
  const rows = await db.select().from(adminAuditLogs).orderBy(desc(adminAuditLogs.id)).limit(20).all();
  await send(chatId, rows.length
    ? `📋 فعالیت مدیران:\n\n${rows.map((row) =>
      `${row.action} — مدیر ${row.adminUserId}${row.targetUserId ? `، کاربر ${row.targetUserId}` : ''}`
      + `\n${truncate(row.details, 120)}`
    ).join('\n\n')}`
    : '📭 گزارشی ثبت نشده است.');
}

async function reviewPublications(chatId) {
  await db.update(messages).set({ publicationReview: 1 })
    .where(and(eq(messages.status, 'publishing'), eq(messages.publicationReview, 0),
      lt(messages.publishingStartedAt, now() - 5 * 60))).run();
  const rows = await db.select().from(messages)
    .where(and(eq(messages.status, 'publishing'), eq(messages.publicationReview, 1)))
    .orderBy(asc(messages.id)).limit(10).all();
  if (!rows.length) return send(chatId, '✅ انتشار نامشخصی وجود ندارد.');
  await send(chatId, '🔎 مقصد را بررسی کنید و سپس برای هر UUID یکی از این دستورها را بزنید:\n'
    + '/resolve_publication UUID published\n/resolve_publication UUID not_published');
  for (const row of rows) {
    await send(chatId, `UUID: ${row.messageUuid}\nمتن: ${truncate(row.text, 1500)}`);
  }
}

async function resolvePublication(message, args) {
  const [uuid, outcome] = args;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid ?? '')
      || !['published', 'not_published'].includes(outcome)) {
    return send(message.chat.id, '/resolve_publication UUID published|not_published');
  }
  const status = outcome === 'published' ? 'approved' : 'pending';
  const result = await db.update(messages).set({
    status, publicationReview: 0, publishingStartedAt: null,
  }).where(and(eq(messages.messageUuid, uuid), eq(messages.status, 'publishing'), eq(messages.publicationReview, 1))).run();
  if (!result.rowsAffected) return send(message.chat.id, 'ℹ️ این پیام منتظر تعیین نتیجه نیست.');
  await audit(message.from.id, 'resolve_publication', { messageUuid: uuid, details: outcome });
  await send(message.chat.id, outcome === 'published'
    ? '✅ انتشار ثبت شد؛ پیام دوباره ارسال نمی‌شود.'
    : '✅ پیام به صف بررسی برگشت.');
}

async function startBroadcast(message, admin, text) {
  if (!isValidBotText(text)) {
    return send(message.chat.id, `❌ پیام همگانی باید بین 1 تا ${MESSAGE_MAX_LENGTH} کاراکتر باشد.`);
  }
  const broadcast = (await db.insert(broadcasts).values({
    adminUserId: admin.id, text, createdAt: now(), status: 'queued',
  }).returning().run())[0];
  await setState(admin.id);
  await tasks.enqueue('broadcast', { broadcastId: broadcast.id, cursor: 0 });
  await audit(admin.id, 'broadcast', { details: `broadcast_id=${broadcast.id}` });
  await send(message.chat.id, `✅ ارسال همگانی ثبت شد (شناسه ${broadcast.id})؛ ادامه آن به‌صورت دسته‌ای انجام می‌شود.`);
}

export async function runBroadcast({ broadcastId, cursor = 0 }) {
  const broadcast = await db.select().from(broadcasts).where(eq(broadcasts.id, Number(broadcastId))).get();
  if (!broadcast || ['completed', 'failed'].includes(broadcast.status)) return;
  const batch = await db.select({ id: users.id }).from(users)
    .where(gt(users.id, Number(cursor))).orderBy(asc(users.id)).limit(20).all();
  if (!batch.length) {
    await db.update(broadcasts).set({ status: 'completed' }).where(eq(broadcasts.id, broadcast.id)).run();
    await notifyUser(broadcast.adminUserId,
      `✅ ارسال همگانی پایان یافت.\n✔ موفق: ${broadcast.sent}\n❌ ناموفق: ${broadcast.failed}`);
    return;
  }
  let lastId = Number(cursor);
  let sentCount = 0;
  let failedCount = 0;
  for (const user of batch) {
    const key = `${broadcast.id}:${user.id}`;
    const reservation = await db.insert(broadcastDeliveries).values({
      deliveryKey: key, broadcastId: broadcast.id, userId: user.id, status: 'sending',
    }).onConflictDoNothing({ target: broadcastDeliveries.deliveryKey }).run();
    if (!reservation.rowsAffected) {
      lastId = user.id;
      continue;
    }
    try {
      await send(user.id, broadcast.text);
      sentCount += 1;
      await db.update(broadcastDeliveries).set({ status: 'sent' })
        .where(eq(broadcastDeliveries.deliveryKey, key)).run();
    } catch (error) {
      if (error instanceof BotApiError && error.code === 429) {
        await db.delete(broadcastDeliveries)
          .where(eq(broadcastDeliveries.deliveryKey, key)).run();
        await db.run(sql`
          UPDATE broadcasts
          SET status = 'queued',
              cursor = MAX(cursor, ${lastId}),
              sent = sent + ${sentCount},
              failed = failed + ${failedCount}
          WHERE id = ${broadcast.id}
        `);
        await tasks.enqueue('broadcast', { broadcastId: broadcast.id, cursor: lastId },
          { delay: Math.max(1, Number(error.parameters?.retry_after ?? 1)) });
        return;
      }
      if (!(error instanceof BotApiError)) throw error;
      failedCount += 1;
      await db.update(broadcastDeliveries).set({ status: 'failed' })
        .where(eq(broadcastDeliveries.deliveryKey, key)).run();
    }
    lastId = user.id;
  }
  const result = await db.run(sql`
    UPDATE broadcasts
    SET status = 'queued',
        cursor = MAX(cursor, ${lastId}),
        sent = sent + ${sentCount},
        failed = failed + ${failedCount}
    WHERE id = ${broadcast.id}
  `);
  if (!result.rowsAffected) throw new Error(`Broadcast ${broadcast.id} disappeared during processing.`);
  await tasks.enqueue('broadcast', { broadcastId: broadcast.id, cursor: lastId }, { delay: 1 });
}

export async function runPublicationReview() {
  const staleAt = now() - 5 * 60;
  const flagged = await db.update(messages).set({ publicationReview: 1 })
    .where(and(eq(messages.status, 'publishing'), eq(messages.publicationReview, 0),
      lt(messages.publishingStartedAt, staleAt))).run();
  if (!flagged.rowsAffected) return;
  const rows = await db.select().from(messages)
    .where(and(eq(messages.status, 'publishing'), eq(messages.publicationReview, 1)))
    .orderBy(asc(messages.id)).limit(10).all();
  await notifyAdmins(`⚠️ ${flagged.rowsAffected} انتشار نامشخص نیازمند بررسی است.\n`
    + `از /review_publications در ربات استفاده کنید.\n\n`
    + rows.map((row) => `${row.messageUuid}: ${truncate(row.text, 150)}`).join('\n'));
}

export async function runDailyReport() {
  const adminsList = await getAdmins();
  const destination = await setting('daily_chat_id');
  if (!adminsList.length && !destination) return;
  const row = await db.get(sql`
    SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM users WHERE joined_at >= unixepoch('now', 'start of day')) AS new_users,
      COUNT(*) AS sent,
      SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved,
      SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected,
      SUM(CASE WHEN status IN ('pending', 'publishing') THEN 1 ELSE 0 END) AS pending
    FROM messages
  `);
  const text = `📊 <b>گزارش روزانه ربات</b>\n\n👥 کاربران: ${Number(row?.users ?? 0)}`
    + `\n✨ کاربران جدید امروز: ${Number(row?.new_users ?? 0)}\n📝 کل پیام‌ها: ${Number(row?.sent ?? 0)}`
    + `\n✅ منتشرشده: ${Number(row?.approved ?? 0)}\n❌ ردشده: ${Number(row?.rejected ?? 0)}`
    + `\n⏳ منتظر: ${Number(row?.pending ?? 0)}`;
  if (destination) await send(Number(destination), text, HTML);
  else await notifyAdmins(text);
}

export async function bootstrapAdmin({ userId, firstName = null, username = null }) {
  const id = Number(userId);
  if (!isValidTelegramUserId(userId)) throw new Error('Provide a valid positive Telegram numeric userId.');
  if ((firstName !== null && typeof firstName !== 'string')
      || (username !== null && typeof username !== 'string')) {
    throw new Error('firstName and username must be strings or null.');
  }
  await db.insert(admins).values({
    userId: id, firstName, username, enabled: 1, sessionActive: 1, createdAt: now(), lastSeenAt: now(),
  }).onConflictDoUpdate({
    target: admins.userId,
    set: { firstName, username, enabled: 1, sessionActive: 1, lastSeenAt: now() },
  }).run();
  console.info(`Admin enabled: ${id}`);
}

export async function configureSettings(input) {
  const updates = [];
  if (input.groupId !== undefined) {
    const groupId = Number(input.groupId);
    if (!Number.isSafeInteger(groupId) || groupId >= 0) {
      throw new Error('groupId must be a negative Telegram group or channel ID.');
    }
    updates.push(['group_id', String(groupId)]);
  }
  for (const key of ['reviewChatId', 'dailyChatId']) {
    if (input[key] !== undefined) {
      if (input[key] !== null && (!Number.isSafeInteger(Number(input[key])) || Number(input[key]) === 0)) {
        throw new Error(`${key} must be null or a safe non-zero Telegram chat ID.`);
      }
      const chatId = input[key] === null ? null : String(Number(input[key]));
      updates.push([key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`), chatId]);
    }
  }
  if (!updates.length) throw new Error('Provide at least one supported setting.');
  for (const [key, value] of updates) {
    await db.insert(settings).values({ key, value })
      .onConflictDoUpdate({ target: settings.key, set: { value } }).run();
  }
  console.info(`Updated ${updates.length} setting(s).`);
}
