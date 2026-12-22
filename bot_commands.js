// User commands, user panel, statistics, reports, and conversations.
import { InlineKeyboard } from 'grammy';
import { ASK_NICKNAME, ASK_REPORT, END, MAX_NICKNAME_LENGTH, MIN_NICKNAME_LENGTH, logger } from './config.js';
import { db } from './database.js';
import { Security } from './security.js';
import { escapeHtml, isForbidden, isTelegramError, textLength } from './stats_helpers.js';

const HTML = { parse_mode: 'HTML' };
const HISTORY_LIMIT = 20;
const TELEGRAM_TEXT_LIMIT = 4096;
const STATUS_LABELS = {
  pending: '⏳ در انتظار بررسی',
  reviewing: '🔎 در حال بررسی',
  publishing: '📤 در حال انتشار',
  approved: '✅ منتشر شده',
  rejected: '❌ رد شده',
};

const isValidNickname = (name) => {
  const length = textLength(name);
  return length >= MIN_NICKNAME_LENGTH && length <= MAX_NICKNAME_LENGTH;
};

function formatStats(stats) {
  return '📊 <b>آمار شما</b>\n'
    + '━━━━━━━━━━━━━━━━━━\n\n'
    + `📝 پیام‌های ارسال‌شده: <b>${stats.sent}</b>\n`
    + `✅ منتشرشده: <b>${stats.approved}</b>\n`
    + `❌ ردشده: <b>${stats.rejected}</b>\n`
    + `⏳ در انتظار بررسی: <b>${stats.pending}</b>`;
}

function formatHistory(rows) {
  if (!rows.length) return '📭 هنوز هیچ پیامی ارسال نکرده‌اید.';
  const lines = ['📜 <b>تاریخچه پیام‌های شما</b>', '━━━━━━━━━━━━━━━━━━', ''];
  // Database returns newest first, so show oldest first.
  for (const [index, row] of [...rows].reverse().entries()) {
    const item = `<b>${index + 1}.</b>\n`
      + `🕒 ${escapeHtml(row.created_at)}\n`
      + `📌 ${STATUS_LABELS[row.status] ?? escapeHtml(row.status)}\n`
      + `📝 ${escapeHtml(row.text)}\n`
      + '━━━━━━━━━━━━━━\n';
    if (lines.join('\n').length + item.length > TELEGRAM_TEXT_LIMIT - 100) {
      lines.push('<i>… ادامه تاریخچه به‌دلیل محدودیت تلگرام نمایش داده نشد.</i>');
      break;
    }
    lines.push(item);
  }
  return lines.join('\n');
}

export class BotCommands {
  getRegisteredUser(userId) {
    return db.getUser(userId);
  }

  // ---------------- Start and nickname ----------------
  async start(ctx) {
    if (!(await Security.checkPermission(ctx))) return END;
    let row;
    try {
      await db.addUser(ctx.from);
      row = await this.getRegisteredUser(ctx.from.id);
    } catch (error) {
      logger.exception(`Could not create or retrieve user: user_id=${ctx.from.id}`, error);
      await ctx.reply('❌ خطایی در ثبت اطلاعات شما رخ داد؛ لطفاً دوباره تلاش کنید.');
      return END;
    }
    if (row?.nickname) {
      await ctx.reply('👋 خوش آمدید.\n\nاز منوی پایین، ارسال پیام یا پنل من را انتخاب کنید.');
      return END;
    }
    await ctx.reply('سلام 👋\nبرای شروع، یک نام مستعار وارد کنید:');
    return ASK_NICKNAME;
  }

  async saveNickname(ctx) {
    if (!(await Security.checkPermission(ctx))) return END;
    const nickname = (ctx.msg.text ?? '').trim();
    if (!isValidNickname(nickname)) {
      await ctx.reply('❌ نام مستعار نامعتبر است.\n'
        + `نام باید بین ${MIN_NICKNAME_LENGTH} تا ${MAX_NICKNAME_LENGTH} کاراکتر باشد.`);
      return ASK_NICKNAME;
    }
    try {
      await db.addUser(ctx.from);
      await db.updateNickname(ctx.from.id, nickname);
    } catch (error) {
      logger.exception(`Could not save nickname: user_id=${ctx.from.id}`, error);
      await ctx.reply('❌ ذخیره نام مستعار ناموفق بود؛ دوباره تلاش کنید.');
      return ASK_NICKNAME;
    }
    await ctx.reply('✅ نام مستعار شما ثبت شد.\n\nبرای نوشتن پیام، دکمه ارسال پیام را انتخاب کنید.');
    return END;
  }

  // ---------------- General commands ----------------
  async help(ctx) {
    if (!(await Security.checkPermission(ctx))) return;
    const adminSession = Security.isAdmin(ctx);
    const command = (ctx.msg.text ?? '').trim().split(/\s+/)[0].split('@')[0];
    if (command === '/admin_help' && !adminSession) {
      await ctx.reply('🔒 ابتدا در چت خصوصی با /admin وارد مدیریت شوید.');
      return;
    }
    if (adminSession) {
      await ctx.reply(
        '🛠 <b>راهنمای مدیریت</b>\n\n'
        + '<b>بررسی پیام‌ها</b>\n'
        + '/admin_panel — پنل مدیریت\n'
        + '/queue — صف پیام‌ها و دکمه‌های تأیید، رد، ویرایش و پاسخ\n'
        + 'انتخاب انتشار ناشناس یا با مشخصات فقط با ادمین است.\n\n'
        + '<b>ارتباط و کاربران</b>\n'
        + '/broadcast — شروع ارسال همگانی\n'
        + '<code>/ban 123456789</code> — مسدودکردن شناسه کاربر\n'
        + '<code>/unban 123456789</code> — رفع مسدودی\n'
        + '/admins — ادمین‌های فعال\n\n'
        + '<b>وضعیت و گزارش‌ها</b>\n'
        + '/health_status — سلامت ربات، فقط در چت خصوصی\n'
        + '/chart — نمودار پیام‌ها\n'
        + '/audit_log — فعالیت ادمین‌ها\n'
        + '/review_publications — انتشارهای نامشخص\n'
        + 'بعد از بررسی مقصد:\n'
        + '<code>/resolve_publication UUID published</code> — ثبت انتشار انجام‌شده\n'
        + '<code>/resolve_publication UUID not_published</code> — بازگشت به صف، فقط اگر قطعاً منتشر نشده\n\n'
        + '<b>کنترل ربات</b>\n'
        + '/toggle_bot — تغییر وضعیت دریافت پیام\n'
        + '/clear_queue — حذف تمام پیام‌های منتظر\n'
        + '/cancel — انصراف از عملیات فعلی\n'
        + '/logout — خروج از مدیریت\n\n'
        + 'برای امکانات کاربری: /panel',
        { ...HTML, reply_markup: new InlineKeyboard().text('📥 صف بررسی', 'q:a:next:0') });
      return;
    }
    await ctx.reply(
      '📚 <b>راهنما</b>\n\n'
      + '📝 <b>ارسال پیام</b>: این دکمه را بزنید و سپس متن را بفرستید.\n'
      + '👤 <b>پنل من</b>: آمار، تاریخچه، پیام‌های منتظر، تغییر نام و قوانین.\n'
      + '🚨 <b>ارسال گزارش</b>: گزارش خود را برای ادمین‌ها بفرستید.\n'
      + '❌ <b>انصراف</b>: از نوشتن یا ویرایش خارج شوید و به منو برگردید.\n\n'
      + 'پیام‌ها قبل از انتشار توسط ادمین بررسی می‌شوند.\n'
      + 'ویرایش و لغو پیام منتظر از پنل من در دسترس است.\n'
      + 'دستورهای قبلی مانند /mypending هم همچنان کار می‌کنند.', HTML);
  }

  async rules(ctx) {
    if (!(await Security.checkPermission(ctx))) return;
    await ctx.reply(
      '📌 <b>قوانین ربات</b>\n'
      + '━━━━━━━━━━━━━━━━━━\n\n'
      + '• ارسال اسپم ممنوع است.\n'
      + '• توهین، فحاشی و تهدید ممنوع است.\n'
      + '• تبلیغات و لینک‌های مزاحم ممنوع است.\n'
      + '• همه پیام‌ها قبل از انتشار بررسی می‌شوند.\n'
      + '• ادمین می‌تواند پیام‌های ناقض قوانین را رد کند.', HTML);
  }

  async myStats(ctx) {
    if (!(await Security.checkPermission(ctx))) return;
    let stats;
    try {
      stats = await db.getUserStats(ctx.from.id);
    } catch (error) {
      logger.exception(`Could not load user statistics: user_id=${ctx.from.id}`, error);
      await ctx.reply('❌ دریافت آمار ناموفق بود.');
      return;
    }
    await ctx.reply(formatStats(stats), HTML);
  }

  // ---------------- User panel ----------------
  async panel(ctx) {
    if (!(await Security.checkPermission(ctx))) return;
    const { id } = ctx.from;
    let row;
    let stats;
    try {
      row = await this.getRegisteredUser(id);
      if (!row?.nickname) {
        await ctx.reply('❌ ابتدا باید نام مستعار ثبت کنید.\nلطفاً /start را بزنید.');
        return;
      }
      stats = await db.getUserStats(id);
    } catch (error) {
      logger.exception(`Could not load user panel: user_id=${id}`, error);
      await ctx.reply('❌ نمایش پنل کاربری ناموفق بود.');
      return;
    }
    const keyboard = new InlineKeyboard()
      .text('✏️ پیام‌های منتظر من', 'q:u:next:0').row()
      .text('📌 قوانین', 'user_rules').row()
      .text('📊 آمار من', 'user_stats').text('📜 تاریخچه', 'user_history').row()
      .text('✏️ تغییر نام مستعار', 'user_rename');
    await ctx.reply(
      '👤 <b>پنل کاربری</b>\n'
      + '━━━━━━━━━━━━━━━━━━\n\n'
      + `👤 نام مستعار: <b>${escapeHtml(row.nickname)}</b>\n`
      + `🆔 شناسه: <code>${id}</code>\n\n`
      + `📝 پیام‌های ارسال‌شده: <b>${stats.sent}</b>\n`
      + `✅ منتشرشده: <b>${stats.approved}</b>\n`
      + `❌ ردشده: <b>${stats.rejected}</b>\n`
      + `⏳ در انتظار بررسی: <b>${stats.pending}</b>`,
      { ...HTML, reply_markup: keyboard });
  }

  async panelCallback(ctx) {
    if (!(await Security.checkPermission(ctx))) return;
    const query = ctx.callbackQuery;
    if (!query.message) return;
    await ctx.answerCallbackQuery();
    const userId = query.from.id;
    try {
      if (query.data === 'user_rules') {
        await this.rules(ctx);
      } else if (query.data === 'user_stats') {
        await ctx.reply(formatStats(await db.getUserStats(userId)), HTML);
      } else if (query.data === 'user_history') {
        await ctx.reply(formatHistory(await db.getUserMessages(userId, HISTORY_LIMIT)), HTML);
      } else if (query.data === 'user_rename') {
        await ctx.reply('✏️ نام مستعار جدید خود را بفرستید:');
        return ASK_NICKNAME;
      }
    } catch (error) {
      logger.exception(`User panel callback failed: user_id=${userId}, data=${query.data}`, error);
      await ctx.reply('❌ عملیات ناموفق بود.');
    }
  }

  // ---------------- Rename and history ----------------
  async rename(ctx) {
    if (!(await Security.checkPermission(ctx))) return;
    const nickname = (ctx.args ?? []).join(' ').trim();
    if (!isValidNickname(nickname)) {
      await ctx.reply('❌ نام مستعار نامعتبر است.\n'
        + 'استفاده صحیح:\n'
        + '<code>/rename نام_جدید</code>\n\n'
        + `طول نام باید بین ${MIN_NICKNAME_LENGTH} تا ${MAX_NICKNAME_LENGTH} کاراکتر باشد.`, HTML);
      return;
    }
    try {
      await db.updateNickname(ctx.from.id, nickname);
    } catch (error) {
      logger.exception(`Could not rename user: user_id=${ctx.from.id}`, error);
      await ctx.reply('❌ تغییر نام ناموفق بود.');
      return;
    }
    await ctx.reply(`✅ نام مستعار شما به «${escapeHtml(nickname)}» تغییر کرد.`, HTML);
  }

  async history(ctx) {
    if (!(await Security.checkPermission(ctx))) return;
    let rows;
    try {
      rows = await db.getUserMessages(ctx.from.id, HISTORY_LIMIT);
    } catch (error) {
      logger.exception(`Could not load history: user_id=${ctx.from.id}`, error);
      await ctx.reply('❌ دریافت تاریخچه ناموفق بود.');
      return;
    }
    await ctx.reply(formatHistory(rows), HTML);
  }

  // ---------------- Reports ----------------
  async report(ctx) {
    if (!(await Security.checkPermission(ctx))) return END;
    await ctx.reply('📝 متن گزارش خود را ارسال کنید.\n\nگزارش شما برای ادمین‌های آنلاین ارسال خواهد شد.');
    return ASK_REPORT;
  }

  async receiveReport(ctx) {
    if (!(await Security.checkPermission(ctx))) return END;
    const user = ctx.from;
    const report = (ctx.msg.text ?? '').trim();
    if (!report) {
      await ctx.reply('❌ متن گزارش نمی‌تواند خالی باشد.');
      return ASK_REPORT;
    }
    let admins;
    let row;
    try {
      admins = await db.getAdmins();
      row = await this.getRegisteredUser(user.id);
    } catch (error) {
      logger.exception(`Could not process report: user_id=${user.id}`, error);
      await ctx.reply('❌ ارسال گزارش ناموفق بود.');
      return END;
    }
    if (!admins.length) {
      await ctx.reply('⚠️ در حال حاضر ادمین آنلاینی برای دریافت گزارش وجود ندارد.');
      return END;
    }
    const fullName = [user.first_name, user.last_name].filter(Boolean).join(' ');
    const text = '🚨 <b>گزارش جدید</b>\n'
      + '━━━━━━━━━━━━━━━━━━\n\n'
      + `👤 نام مستعار: ${escapeHtml(row?.nickname || 'ثبت نشده')}\n`
      + `👤 نام: ${escapeHtml(fullName)}\n`
      + `📛 یوزرنیم: ${escapeHtml(user.username ? `@${user.username}` : 'ندارد')}\n`
      + `🆔 شناسه: <code>${user.id}</code>\n\n`
      + '📄 <b>متن گزارش:</b>\n'
      + escapeHtml(report);
    const delivered = await this.sendToAdmins(ctx.api, admins, text, 'report');
    await ctx.reply(delivered
      ? '✅ گزارش شما با موفقیت ارسال شد.'
      : '⚠️ ارسال گزارش به ادمین‌ها ناموفق بود.');
    return END;
  }

  async sendToAdmins(api, adminIds, text, label) {
    let delivered = 0;
    for (const adminId of adminIds) {
      try {
        await api.sendMessage(adminId, text, HTML);
        delivered += 1;
      } catch (error) {
        if (!isTelegramError(error)) throw error;
        if (isForbidden(error)) {
          logger.info(`Could not send ${label} to admin ${adminId}: bot blocked`);
          await db.removeAdmin(adminId);
        } else {
          logger.exception(`Could not send ${label}: admin_id=${adminId}`, error);
        }
      }
    }
    return delivered;
  }

  // ---------------- Cancel and daily stats ----------------
  async cancel(ctx) {
    for (const key of ['own_edit_key', 'edit_target_msg_id', 'reply_target_user_id',
      'reply_original_msg_id', 'login_username']) delete ctx.userData[key];
    await ctx.reply('❌ عملیات لغو شد.');
    return END;
  }

  // Not scheduled by default (same as the original project).
  async sendDailyStats(api) {
    let summary;
    let adminIds;
    try {
      summary = await db.getDailySummary();
      adminIds = await db.getAdmins();
    } catch (error) {
      logger.exception('Could not prepare daily statistics', error);
      return;
    }
    const text = '📊 <b>گزارش روزانه ربات</b>\n'
      + '━━━━━━━━━━━━━━━━━━\n\n'
      + `👥 کل کاربران: <b>${summary.total_users}</b>\n`
      + `✨ کاربران جدید امروز: <b>${summary.new_users_today}</b>\n\n`
      + `📝 کل پیام‌ها: <b>${summary.sent}</b>\n`
      + `✅ منتشرشده: <b>${summary.approved}</b>\n`
      + `❌ ردشده: <b>${summary.rejected}</b>\n`
      + `⏳ در صف: <b>${summary.pending}</b>`;
    await this.sendToAdmins(api, adminIds, text, 'daily stats');
  }
}
