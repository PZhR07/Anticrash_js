// Anonymous message receiving, moderation, publishing, editing, and replies.
import { createHash, randomUUID } from 'node:crypto';
import { InlineKeyboard } from 'grammy';
import { ASK_ADMIN_REPLY, ASK_EDIT_MESSAGE, ASK_MESSAGE, ASK_USER_EDIT, END,
  MAX_LEN, MIN_LEN, SPAM_DELAY, logger } from './config.js';
import { db } from './database.js';
import { Security } from './security.js';
import { escapeHtml, isBadRequest, isForbidden, isTelegramError, retryAfter, sleep,
  textLength } from './stats_helpers.js';

const HTML = { parse_mode: 'HTML' };
const UUID_PATTERN = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

const revisionOf = (text) => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
const validLength = (text) => textLength(text) >= MIN_LEN && textLength(text) <= MAX_LEN;

const ownerKeyboard = (key) => new InlineKeyboard()
  .text('✏️ ویرایش', `own_edit:${key}`)
  .text('🗑 لغو ارسال', `own_cancel:${key}`);

export function moderationKeyboard(uuid, text = null) {
  const suffix = text === null ? '' : `:${revisionOf(text)}`;
  return new InlineKeyboard()
    .text('ارسال ناشناس', `anon:${uuid}${suffix}`)
    .text('ارسال با مشخصات', `with:${uuid}${suffix}`).row()
    .text('رد ❌', `reject:${uuid}${suffix}`)
    .text('پاسخ 📨', `reply:${uuid}`).row()
    .text('ویرایش ✏️', `edit:${uuid}`);
}

async function audit(entry) {
  try {
    await db.logAdminAction(entry);
  } catch (error) {
    logger.exception(`Could not write audit log for ${entry.action}`, error);
  }
}

export class MessageManager {
  constructor(adminPanel, groupId) {
    this.adminPanel = adminPanel;
    this.groupId = groupId;
  }

  adminQueue(ctx) {
    return this.queuePage(ctx, true);
  }

  userQueue(ctx) {
    return this.queuePage(ctx, false);
  }

  async queuePage(ctx, admin = false) {
    const query = ctx.callbackQuery;
    let anchor = 0;
    let previous = false;
    if (query) {
      const [, kind, direction, rawAnchor] = query.data.split(':');
      admin = kind === 'a';
      previous = direction === 'prev';
      anchor = Number(rawAnchor);
    }
    if (!(await Security.checkPermission(ctx, { adminRequired: admin }))) return;
    if (ctx.chat.type !== 'private') {
      await ctx.reply('لطفاً صف پیام‌ها را در چت خصوصی ربات باز کنید.');
      return;
    }
    if (query) await ctx.answerCallbackQuery();

    const row = await db.pendingPage(anchor, previous, admin ? null : ctx.from.id);
    const kind = admin ? 'a' : 'u';
    let keyboard = new InlineKeyboard();
    let text = '📭 پیامی در این سمت صف نیست. برای تازه‌سازی، ابتدای صف را بزنید.';
    if (row) {
      const controls = admin ? moderationKeyboard(row.message_uuid, row.text) : ownerKeyboard(row.message_uuid);
      keyboard = new InlineKeyboard([...controls.inline_keyboard, []])
        .text('قبلی', `q:${kind}:prev:${row.id}`)
        .text('↻ ابتدای صف', `q:${kind}:next:0`)
        .text('بعدی', `q:${kind}:next:${row.id}`);
      text = `${admin ? '📥 صف بررسی' : '📨 پیام منتظر شما'}\n\n${row.text}`;
    } else {
      keyboard.text('↻ ابتدای صف', `q:${kind}:next:0`);
    }

    if (!query) {
      await ctx.reply(text, { reply_markup: keyboard });
      return;
    }
    // Telegram rejects an edit whose content and keyboard are unchanged.
    try {
      await ctx.editMessageText(text, { reply_markup: keyboard });
    } catch (error) {
      if (!isBadRequest(error) || !error.description.toLowerCase().includes('message is not modified')) throw error;
    }
  }

  async ownerAction(ctx) {
    if (!(await Security.checkPermission(ctx))) return END;
    await ctx.answerCallbackQuery();
    const [action, rawKey] = ctx.callbackQuery.data.split(/:(.*)/s);
    if (!UUID_PATTERN.test(rawKey)) return END;
    const hex = rawKey.replaceAll('-', '').toLowerCase();
    const key = hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

    if (action === 'own_cancel') {
      const changed = await db.cancelOwnPendingMessage(key, ctx.from.id);
      delete ctx.userData.own_edit_key;
      await ctx.editMessageText(changed
        ? '✅ پیام از صف حذف شد و منتشر نمی‌شود.'
        : '⛔ لغو ممکن نیست؛ پیام متعلق به شما نیست یا دیگر در انتظار نیست.',
      { reply_markup: new InlineKeyboard().text('پیام‌های منتظر من', 'q:u:next:0') });
      return END;
    }
    if (action !== 'own_edit') return END;
    const row = await db.getMessage(key);
    if (!row || row.user_id !== ctx.from.id || row.status !== 'pending') {
      await ctx.reply('⛔ این پیام قابل ویرایش نیست.');
      return END;
    }
    ctx.userData.own_edit_key = key;
    await ctx.reply('✏️ متن جدید را بفرستید. برای انصراف از ویرایش: /cancel');
    return ASK_USER_EDIT;
  }

  async saveOwnerEdit(ctx) {
    if (!(await Security.checkPermission(ctx))) return END;
    const key = ctx.userData.own_edit_key;
    if (!key) return END;
    const text = (ctx.msg.text ?? '').trim();
    if (!validLength(text)) {
      await ctx.reply(`طول متن باید بین ${MIN_LEN} و ${MAX_LEN} کاراکتر باشد.`);
      return ASK_USER_EDIT;
    }
    const changed = await db.editOwnPendingMessage(key, ctx.from.id, text);
    delete ctx.userData.own_edit_key;
    await ctx.reply(changed
      ? '✅ متن اصلاح شد و همچنان منتظر بررسی ادمین است.'
      : '⛔ ویرایش انجام نشد؛ پیام دیگر در انتظار نیست.');
    return END;
  }

  // Send a notification without stopping the main workflow.
  async notifyUser(ctx, userId, text, options) {
    try {
      await ctx.api.sendMessage(userId, text, options);
      return true;
    } catch (error) {
      if (!isTelegramError(error)) throw error;
      if (isForbidden(error)) logger.info(`Cannot notify user because bot is blocked: user_id=${userId}`);
      else if (retryAfter(error)) logger.warning(`Notification rate limited for ${retryAfter(error)} seconds`);
      else logger.exception(`Could not notify user: user_id=${userId}`, error);
      return false;
    }
  }

  // ---------------- Receive user message ----------------
  async receiveMessage(ctx) {
    if (!(await Security.checkPermission(ctx))) return END;
    const user = ctx.from;

    if (!(await db.getBotStatus())) {
      await ctx.reply('🚧 ربات موقتاً توسط ادمین غیرفعال شده است.\nلطفاً بعداً دوباره تلاش کنید.');
      return ASK_MESSAGE;
    }
    const messageText = (ctx.msg.text ?? '').trim();
    if (!validLength(messageText)) {
      await ctx.reply(`❌ طول پیام باید بین ${MIN_LEN} تا ${MAX_LEN} کاراکتر باشد.`);
      return ASK_MESSAGE;
    }
    const now = Date.now() / 1000;
    const last = ctx.userData.last_message_time ?? 0;
    if (now - last < SPAM_DELAY) {
      await ctx.reply(`⏳ لطفاً ${Math.floor(SPAM_DELAY - (now - last)) + 1} ثانیه دیگر صبر کنید.`);
      return ASK_MESSAGE;
    }
    ctx.userData.last_message_time = now;

    let nickname;
    let uuid;
    let adminIds;
    try {
      nickname = (await db.getUser(user.id))?.nickname ?? null;
      uuid = randomUUID();
      await db.addMessage(uuid, user.id, nickname, messageText);
      await db.touchLastMessage(user.id);
      adminIds = await db.getAdmins();
    } catch (error) {
      logger.exception(`Could not queue user message: user_id=${user.id}`, error);
      await ctx.reply('❌ ذخیره پیام ناموفق بود؛ لطفاً دوباره تلاش کنید.');
      return ASK_MESSAGE;
    }

    const notice = '📥 <b>پیام جدید برای بررسی</b>\n'
      + '━━━━━━━━━━━━━━━━━━\n\n'
      + `📝 <b>متن:</b>\n${escapeHtml(messageText)}\n\n`
      + `👤 <b>نام مستعار:</b> ${escapeHtml(nickname || 'ثبت نشده')}\n`
      + `🆔 <b>شناسه کاربر:</b> <code>${user.id}</code>\n`
      + `📛 <b>یوزرنیم:</b> ${escapeHtml(user.username ? `@${user.username}` : 'ندارد')}`;
    const keyboard = moderationKeyboard(uuid, messageText);
    let notified = 0;
    for (const adminId of adminIds) {
      try {
        await ctx.api.sendMessage(adminId, notice, { ...HTML, reply_markup: keyboard });
        notified += 1;
      } catch (error) {
        if (!isTelegramError(error)) throw error;
        if (isForbidden(error)) {
          logger.info(`Admin unavailable while sending moderation notice: ${adminId}`);
          await db.removeAdmin(adminId);
        } else {
          logger.exception(`Could not send moderation notice: admin_id=${adminId}`, error);
        }
      }
    }

    const stats = await db.getUserStats(user.id);
    let response = '✅ پیام شما در صف بررسی قرار گرفت.\n\n'
      + '📊 آمار شما:\n'
      + `📝 ارسال‌شده: ${stats.sent}\n`
      + `✅ منتشرشده: ${stats.approved}\n`
      + `❌ ردشده: ${stats.rejected}\n`
      + `⏳ در انتظار بررسی: ${stats.pending}`;
    if (!notified) {
      response += '\n\n⚠️ در حال حاضر ادمین آنلاینی وجود ندارد؛ پیام شما ذخیره شده و بعداً بررسی خواهد شد.';
    }
    await ctx.reply(response, { reply_markup: ownerKeyboard(uuid) });
    return END;
  }

  // ---------------- Admin moderation ----------------
  async adminDecision(ctx) {
    if (!(await Security.checkPermission(ctx, { adminRequired: true }))) return END;
    await ctx.answerCallbackQuery();
    const [action, uuid, ...revision] = ctx.callbackQuery.data.split(':');

    // A reply to a report has no Messages record.
    if (action === 'reply_report') {
      const target = Number(uuid);
      if (!Number.isSafeInteger(target)) {
        await ctx.editMessageText('❌ شناسه کاربر نامعتبر است.');
        return END;
      }
      ctx.userData.reply_target_user_id = target;
      ctx.userData.reply_original_msg_id = null;
      await ctx.editMessageText('📝 پاسخ خود را برای کاربر ارسال کنید:');
      return ASK_ADMIN_REPLY;
    }
    if (!['anon', 'with', 'reject', 'reply', 'edit'].includes(action)) {
      await ctx.editMessageText('❌ عملیات نامعتبر است.');
      return END;
    }

    const row = await db.getMessage(uuid);
    if (row?.status !== 'pending') {
      await ctx.editMessageText('⛔ این پیام قبلاً بررسی شده یا دیگر در صف نیست.');
      return END;
    }
    if (['anon', 'with', 'reject'].includes(action)
        && (revision.length !== 1 || revision[0] !== revisionOf(row.text))) {
      await ctx.editMessageText(`🔄 متن فعلی پیام؛ لطفاً دوباره بررسی و انتخاب کنید:\n\n${row.text}`,
        { reply_markup: moderationKeyboard(uuid, row.text) });
      return END;
    }
    if (action === 'edit') {
      ctx.userData.edit_target_msg_id = uuid;
      await ctx.editMessageText('✏️ متن جدید پیام را ارسال کنید.\n\nبرای لغو، دستور /cancel را بزنید.');
      return ASK_EDIT_MESSAGE;
    }
    if (action === 'reply') {
      ctx.userData.reply_target_user_id = row.user_id;
      ctx.userData.reply_original_msg_id = uuid;
      await ctx.editMessageText(`📨 پاسخ خود را برای کاربر ارسال کنید.\n\n📝 متن پیام اصلی:\n${row.text}`);
      return ASK_ADMIN_REPLY;
    }
    if (action === 'reject') {
      if (!(await db.rejectMessage(uuid))) {
        await ctx.editMessageText('⛔ این پیام توسط ادمین دیگری بررسی شده است.');
        return END;
      }
      await audit({ adminUserId: ctx.from.id, action: 'reject', targetUserId: row.user_id, messageUuid: uuid });
      await ctx.editMessageText('❌ پیام رد شد.');
      await this.notifyUser(ctx, row.user_id, '⚠️ پیام شما توسط ادمین رد شد.');
      return END;
    }
    await this.publish(ctx, action, uuid, row);
    return END;
  }

  async publish(ctx, action, uuid, row) {
    let header = '📩 <b>پیام ناشناس</b>';
    let footer = `👤 <b>نام مستعار:</b> ${escapeHtml(row.nickname || 'ناشناس')}`;
    if (action === 'with') {
      const user = await db.getUser(row.user_id);
      header = '📩 <b>پیام با مشخصات فرستنده</b>';
      footer = `👤 <b>نام مستعار:</b> ${escapeHtml(row.nickname || 'ثبت نشده')}\n`
        + `👤 <b>نام:</b> ${escapeHtml(user?.first_name || 'بدون نام')}\n`
        + `📛 <b>یوزرنیم:</b> ${escapeHtml(user?.username ? `@${user.username}` : 'ندارد')}\n`
        + `🆔 <b>شناسه:</b> <code>${row.user_id}</code>`;
    }
    const publishText = `${header}\n━━━━━━━━━━━━━━━━━━\n\n📝 ${escapeHtml(row.text)}\n\n`
      + `━━━━━━━━━━━━━━━━━━\n${footer}`;

    // Build the payload before reserving, so a preparation failure is safe to retry.
    if (!(await db.reserveMessage(uuid, row.text))) {
      await ctx.editMessageText('⛔ این پیام دیگر در صف انتشار نیست.');
      return;
    }

    let published;
    try {
      published = await ctx.api.sendMessage(this.groupId, publishText, HTML);
    } catch (error) {
      if (retryAfter(error)) {
        logger.warning(`Publishing rate limited for ${retryAfter(error)} seconds`);
        await db.releaseMessage(uuid);
        await ctx.editMessageText('⚠️ تلگرام موقتاً ارسال را محدود کرده است؛ پیام به صف بررسی برگشت.',
          { reply_markup: moderationKeyboard(uuid) });
      } else if (isBadRequest(error) || isForbidden(error)) {
        logger.exception(`Could not publish message: message_uuid=${uuid}`, error);
        await db.releaseMessage(uuid);
        await ctx.editMessageText('❌ انتشار در گروه/کانال ناموفق بود.\nپیام دوباره به صف بررسی برگشت.',
          { reply_markup: moderationKeyboard(uuid) });
      } else {
        // A timeout/network error can occur after Telegram accepted the message.
        logger.exception(`Uncertain publication: message_uuid=${uuid}`, error);
        await this.flagUncertain(uuid);
        await ctx.editMessageText('⚠️ نتیجه ارسال مشخص نیست؛ برای جلوگیری از انتشار تکراری، '
          + 'پیام متوقف شد. از /review_publications استفاده کنید.');
      }
      return;
    }

    const chatId = published.chat.id;
    const messageId = published.message_id;
    let approved = false;
    // Retry only the database commit, never the Telegram send.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        approved = await db.approveReservedMessage(uuid, chatId, messageId);
        if (!approved) {
          const current = await db.getMessage(uuid);
          approved = current?.status === 'approved'
            && current.telegram_message_id === messageId
            && current.telegram_chat_id === chatId;
        }
        break;
      } catch (error) {
        logger.exception(`Publication commit failed: ${uuid}`, error);
        if (attempt < 2) await sleep(0.5);
      }
    }
    if (!approved) {
      await this.flagUncertain(uuid);
      logger.error(`Telegram publish succeeded but DB approval failed: ${uuid}`);
      await ctx.editMessageText('⚠️ پیام منتشر شد، اما ثبت دیتابیس ناموفق بود. '
        + `از /review_publications استفاده کنید.\nشناسه پیام مقصد: ${messageId}`);
      return;
    }
    await ctx.editMessageText('✅ پیام با موفقیت منتشر شد.');
    await audit({
      adminUserId: ctx.from.id, action: 'publish', targetUserId: row.user_id,
      messageUuid: uuid, details: `نوع انتشار: ${action}`,
    });
    await this.notifyUser(ctx, row.user_id, '✅ پیام شما منتشر شد.');
  }

  async flagUncertain(uuid) {
    try {
      await db.flagPublicationForReview(uuid);
    } catch (error) {
      // The durable 'publishing' state stays locked; the job flags it later.
      logger.exception(`Could not flag uncertain publication: ${uuid}`, error);
    }
  }

  // ---------------- Admin edit ----------------
  async receiveEdit(ctx) {
    if (!(await Security.checkPermission(ctx, { adminRequired: true }))) return END;
    const uuid = ctx.userData.edit_target_msg_id;
    delete ctx.userData.edit_target_msg_id;
    if (!uuid) {
      await ctx.reply('❌ پیامی برای ویرایش پیدا نشد.');
      return END;
    }
    const oldText = (await db.getMessage(uuid))?.text ?? '';
    const newText = (ctx.msg.text ?? '').trim();
    if (!validLength(newText)) {
      await ctx.reply(`❌ طول پیام باید بین ${MIN_LEN} تا ${MAX_LEN} کاراکتر باشد.`);
      ctx.userData.edit_target_msg_id = uuid;
      return ASK_EDIT_MESSAGE;
    }
    if (!(await db.updateMessageText(uuid, newText))) {
      await ctx.reply('⛔ پیام دیگر در صف بررسی نیست یا توسط ادمین دیگری تغییر کرده است.');
      return END;
    }
    await audit({
      adminUserId: ctx.from.id, action: 'edit_message', messageUuid: uuid,
      details: `قبل: ${oldText}\nبعد: ${newText}`,
    });
    await ctx.reply(`✅ متن پیام ویرایش شد.\n\n📝 <b>نسخه جدید:</b>\n${escapeHtml(newText)}`,
      { ...HTML, reply_markup: moderationKeyboard(uuid) });
    return END;
  }

  // ---------------- Admin reply ----------------
  async sendAdminReply(ctx) {
    if (!(await Security.checkPermission(ctx, { adminRequired: true }))) return END;
    const target = ctx.userData.reply_target_user_id ?? null;
    const originalUuid = ctx.userData.reply_original_msg_id ?? null;
    delete ctx.userData.reply_target_user_id;
    delete ctx.userData.reply_original_msg_id;
    const reply = (ctx.msg.text ?? '').trim();

    if (target === null) {
      await ctx.reply('❌ کاربر مقصد مشخص نیست. لطفاً دوباره عملیات را شروع کنید.');
      return END;
    }
    if (!reply) {
      await ctx.reply('❌ متن پاسخ نمی‌تواند خالی باشد.');
      ctx.userData.reply_target_user_id = target;
      ctx.userData.reply_original_msg_id = originalUuid;
      return ASK_ADMIN_REPLY;
    }
    const sent = await this.notifyUser(ctx, target,
      `🧑‍💻 <b>پاسخ ادمین</b>\n━━━━━━━━━━━━━━━━━━\n\n${escapeHtml(reply)}`, HTML);
    if (!sent) {
      await ctx.reply('❌ ارسال پاسخ برای کاربر ناموفق بود.');
      return END;
    }
    if (originalUuid !== null) {
      try {
        await db.saveAdminReply(originalUuid, reply);
      } catch (error) {
        logger.exception(`Could not save admin reply: message_uuid=${originalUuid}`, error);
      }
    }
    await ctx.reply('✅ پاسخ با موفقیت ارسال شد.');
    return END;
  }
}
