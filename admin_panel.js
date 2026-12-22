// Admin commands, authentication, statistics, and broadcast tools.
import bcrypt from 'bcrypt';
import { InlineKeyboard, InputFile } from 'grammy';
import { ADMIN_COMMANDS, ADMIN_LOGIN_LOCK_SECONDS, ADMIN_MAX_LOGIN_ATTEMPTS, ADMIN_PASSWORD_HASH,
  ADMIN_USERNAME, ADMIN_USER_IDS, BROADCAST_DELAY, BROADCAST_MESSAGE, END, LOGIN_PASSWORD,
  LOGIN_USERNAME, USER_COMMANDS, logger, parseInteger } from './config.js';
import { db } from './database.js';
import { moderationKeyboard } from './message_manager.js';
import { Security } from './security.js';
import { escapeHtml, formatDate, isForbidden, isTelegramError, retryAfter, sleep,
  truncate } from './stats_helpers.js';

const HTML = { parse_mode: 'HTML' };
const ADMIN_ONLY = { adminRequired: true };

const ACTION_LABELS = {
  resolve_publication: '🔎 تعیین نتیجه انتشار',
  login: '🔑 ورود',
  logout: '🚪 خروج',
  ban: '🚫 بن',
  unban: '✅ آن‌بن',
  broadcast: '📢 پیام همگانی',
  toggle_bot: '🔁 تغییر وضعیت ربات',
  clear_queue: '🗑 پاک‌سازی صف',
  reject: '❌ رد پیام',
  publish: '📤 انتشار پیام',
  edit_message: '✏️ ویرایش پیام',
};

async function audit(entry) {
  try {
    await db.logAdminAction(entry);
  } catch (error) {
    logger.exception(`Could not write audit log for ${entry.action}`, error);
  }
}

// Loaded on first use so the native canvas module is only needed for /chart.
async function renderChart(labels, values) {
  const { ChartJSNodeCanvas } = await import('chartjs-node-canvas');
  const canvas = new ChartJSNodeCanvas({ width: 900, height: 450, backgroundColour: 'white' });
  return canvas.renderToBuffer({
    type: 'bar',
    data: { labels, datasets: [{ data: values, backgroundColor: '#4C72B0' }] },
    options: {
      plugins: { legend: { display: false }, title: { display: true, text: 'Messages - Last 7 Days' } },
      scales: {
        x: { title: { display: true, text: 'Date' } },
        y: { beginAtZero: true, ticks: { precision: 0 }, title: { display: true, text: 'Message count' } },
      },
    },
  });
}

export class AdminPanel {
  constructor(commands) {
    this.commands = commands;
  }

  async loginAllowed(ctx) {
    if (!ctx.from || !ctx.chat || !ctx.msg) return false;
    if (ctx.chat.type !== 'private') {
      await ctx.reply('🔒 ورود مدیریت فقط در گفت‌وگوی خصوصی ربات امکان‌پذیر است.');
      return false;
    }
    if (!ADMIN_USER_IDS.has(ctx.from.id)) {
      delete ctx.userData.login_username;
      await ctx.reply('⛔ شما دسترسی مدیریت ندارید.');
      return false;
    }
    return Security.checkPermission(ctx);
  }

  // ---------------- Authentication ----------------
  async login(ctx) {
    if (!(await this.loginAllowed(ctx))) return END;
    if (Security.isAdmin(ctx)) {
      await ctx.reply('✅ شما قبلاً وارد پنل مدیریت شده‌اید.');
      return END;
    }
    await ctx.reply('👤 نام کاربری ادمین را وارد کنید:');
    return LOGIN_USERNAME;
  }

  async getUsername(ctx) {
    if (!(await this.loginAllowed(ctx))) return END;
    ctx.userData.login_username = (ctx.msg.text ?? '').trim();
    await ctx.reply('🔒 رمز عبور را وارد کنید:');
    return LOGIN_PASSWORD;
  }

  async getPassword(ctx) {
    // Delete even an expired/locked attempt before any database or hash work.
    try {
      await ctx.deleteMessage();
    } catch (error) {
      if (!isTelegramError(error)) throw error;
      logger.warning('Could not delete admin password message');
      await ctx.reply('⚠️ حذف پیام رمز ممکن نشد؛ لطفاً آن را دستی حذف کنید.');
    }
    if (!(await this.loginAllowed(ctx))) return END;
    const user = ctx.from;
    const now = Date.now() / 1000;
    const lockedUntil = ctx.userData.login_locked_until ?? 0;
    if (now < lockedUntil) {
      await ctx.reply(`⛔ ورود موقتاً قفل است. ${Math.floor(lockedUntil - now)} ثانیه دیگر تلاش کنید.`);
      return END;
    }

    const username = ctx.userData.login_username ?? '';
    delete ctx.userData.login_username;
    const password = ctx.msg.text ?? '';
    let passwordValid = false;
    try {
      if (Buffer.byteLength(password, 'utf8') <= 72) {
        passwordValid = await bcrypt.compare(password, ADMIN_PASSWORD_HASH);
      }
    } catch (error) {
      logger.exception('Invalid ADMIN_PASSWORD_HASH configuration', error);
    }

    if (!(ADMIN_USER_IDS.has(user.id) && username === ADMIN_USERNAME && passwordValid)) {
      const attempts = (ctx.userData.login_attempts ?? 0) + 1;
      ctx.userData.login_attempts = attempts;
      if (attempts >= ADMIN_MAX_LOGIN_ATTEMPTS) {
        ctx.userData.login_attempts = 0;
        ctx.userData.login_locked_until = now + ADMIN_LOGIN_LOCK_SECONDS;
        await ctx.reply('⛔ تعداد تلاش ناموفق زیاد بود؛ ورود به‌مدت ۱۵ دقیقه قفل شد.');
      } else {
        await ctx.reply('❌ نام کاربری یا رمز عبور اشتباه است.\n'
          + `تلاش باقی‌مانده: ${ADMIN_MAX_LOGIN_ATTEMPTS - attempts}`);
      }
      logger.warning(`Failed admin-login attempt: user_id=${user.id}`);
      return END;
    }

    await db.addAdmin(user);
    ctx.userData.is_admin = true;
    ctx.userData.login_attempts = 0;
    delete ctx.userData.login_locked_until;
    await audit({ adminUserId: user.id, action: 'login' });
    await ctx.api.setMyCommands(ADMIN_COMMANDS, { scope: { type: 'chat', chat_id: user.id } });
    logger.info(`Admin logged in: user_id=${user.id}`);
    await ctx.reply('✅ ورود موفق بود. شما وارد پنل مدیریت شدید.');
    return END;
  }

  async logout(ctx) {
    if (!(await Security.checkPermission(ctx, ADMIN_ONLY))) return END;
    const { id } = ctx.from;
    ctx.userData.is_admin = false;
    await db.removeAdmin(id);
    await audit({ adminUserId: id, action: 'logout' });
    await ctx.api.setMyCommands(USER_COMMANDS, { scope: { type: 'chat', chat_id: id } });
    logger.info(`Admin logged out: user_id=${id}`);
    await ctx.reply('✅ از پنل مدیریت خارج شدید.');
    return END;
  }

  // ---------------- Dashboard ----------------
  async adminPanel(ctx) {
    if (!(await Security.checkPermission(ctx, ADMIN_ONLY))) return;
    const summary = await db.getAdminPanelSummary();
    await ctx.reply(
      '🛠 <b>پنل مدیریت</b>\n'
      + '━━━━━━━━━━━━━━━━━━\n\n'
      + '📊 <b>آمار ربات</b>\n'
      + `👥 کاربران: <b>${summary.total_users}</b>\n`
      + `📝 کل پیام‌ها: <b>${summary.sent}</b>\n`
      + `✅ منتشرشده: <b>${summary.approved}</b>\n`
      + `❌ ردشده: <b>${summary.rejected}</b>\n`
      + `⏳ در صف: <b>${summary.pending}</b>\n`
      + `🚫 کاربران بن‌شده: <b>${summary.total_banned}</b>\n`
      + `👮 ادمین‌های فعال: <b>${summary.online_admins}</b>`,
      { ...HTML, reply_markup: new InlineKeyboard().text('📥 صف بررسی پیام‌ها', 'q:a:next:0') });
  }

  async adminList(ctx) {
    if (!(await Security.checkPermission(ctx, ADMIN_ONLY))) return;
    const admins = await db.getAdminsFull();
    if (!admins.length) {
      await ctx.reply('ℹ️ ادمین فعالی وجود ندارد.');
      return;
    }
    const lines = ['👮 <b>فهرست ادمین‌های فعال</b>\n'];
    for (const admin of admins) {
      lines.push(
        `👤 نام: ${escapeHtml(admin.first_name || 'نامشخص')}`,
        `📛 یوزرنیم: ${admin.username ? `@${escapeHtml(admin.username)}` : 'ندارد'}`,
        `🆔 شناسه: <code>${admin.user_id}</code>`,
        `🕒 زمان ورود: ${escapeHtml(admin.login_time)}`,
        `🟢 آخرین فعالیت: ${escapeHtml(admin.last_seen_at)}`,
        '━━━━━━━━━━━━━━');
    }
    await ctx.reply(lines.join('\n'), HTML);
  }

  // ---------------- Broadcast ----------------
  async broadcast(ctx) {
    if (!(await Security.checkPermission(ctx, ADMIN_ONLY))) return END;
    await ctx.reply('📢 متن پیام همگانی را ارسال کنید.\nبرای لغو، /cancel را بزنید.');
    return BROADCAST_MESSAGE;
  }

  async sendBroadcast(ctx) {
    if (!(await Security.checkPermission(ctx, ADMIN_ONLY))) return END;
    const text = (ctx.msg.text ?? '').trim();
    if (!text) {
      await ctx.reply('❌ متن پیام همگانی نمی‌تواند خالی باشد.');
      return BROADCAST_MESSAGE;
    }
    const userIds = await db.getAllUserIds();
    let successful = 0;
    let failed = 0;
    for (const userId of userIds) {
      try {
        try {
          await ctx.api.sendMessage(userId, text);
        } catch (error) {
          const delay = retryAfter(error);
          if (!delay) throw error;
          logger.warning(`Broadcast rate-limited for ${delay} seconds`);
          await sleep(delay);
          await ctx.api.sendMessage(userId, text);
        }
        successful += 1;
      } catch (error) {
        if (!isTelegramError(error)) throw error;
        failed += 1;
        if (isForbidden(error)) logger.info(`Broadcast unavailable for user_id=${userId}`);
        else logger.exception(`Broadcast failed: user_id=${userId}`, error);
      }
      await sleep(BROADCAST_DELAY);
    }
    await ctx.reply(`✅ ارسال همگانی پایان یافت.\n\n✔ ارسال موفق: ${successful}\n❌ ناموفق: ${failed}`);
    await audit({
      adminUserId: ctx.from.id, action: 'broadcast',
      details: `متن: ${truncate(text, 200)} | موفق: ${successful} | ناموفق: ${failed}`,
    });
    return END;
  }

  // ---------------- User and bot controls ----------------
  ban(ctx) {
    return this.changeBanStatus(ctx, true);
  }

  unban(ctx) {
    return this.changeBanStatus(ctx, false);
  }

  async changeBanStatus(ctx, shouldBan) {
    if (!(await Security.checkPermission(ctx, ADMIN_ONLY))) return;
    const userId = parseInteger(ctx.args?.[0]);
    if (userId === null) {
      await ctx.reply(`استفاده صحیح:\n${shouldBan ? '/ban' : '/unban'} user_id`);
      return;
    }
    const changed = await (shouldBan ? db.addBannedUser(userId) : db.removeBannedUser(userId));
    if (!changed) {
      await ctx.reply('ℹ️ تغییری انجام نشد.');
      return;
    }
    await audit({ adminUserId: ctx.from.id, action: shouldBan ? 'ban' : 'unban', targetUserId: userId });
    await ctx.reply(`✅ کاربر ${userId} ${shouldBan ? 'بن شد' : 'از بن خارج شد'}.`);
  }

  async toggleBot(ctx) {
    if (!(await Security.checkPermission(ctx, ADMIN_ONLY))) return;
    const enabled = !(await db.getBotStatus());
    await db.setBotStatus(enabled);
    await audit({
      adminUserId: ctx.from.id, action: 'toggle_bot',
      details: `وضعیت جدید: ${enabled ? 'فعال' : 'غیرفعال'}`,
    });
    await ctx.reply(`وضعیت ربات: ${enabled ? '🟢 فعال' : '🔴 غیرفعال'}`);
  }

  async clearQueue(ctx) {
    if (!(await Security.checkPermission(ctx, ADMIN_ONLY))) return;
    const deleted = await db.clearQueue();
    await audit({ adminUserId: ctx.from.id, action: 'clear_queue', details: `تعداد حذف‌شده: ${deleted}` });
    await ctx.reply(`🗑 ${deleted} پیام در حال انتظار حذف شد.`);
  }

  // ---------------- Chart ----------------
  async messagesChart(ctx) {
    if (!(await Security.checkPermission(ctx, ADMIN_ONLY))) return;
    const dayKey = (date) => formatDate(date).slice(0, 10);
    const counts = new Map();
    for (const timestamp of await db.getAllMessageTimestamps()) {
      if (timestamp instanceof Date) counts.set(dayKey(timestamp), (counts.get(dayKey(timestamp)) ?? 0) + 1);
    }
    const days = [];
    for (let offset = 6; offset >= 0; offset -= 1) {
      const day = new Date();
      day.setDate(day.getDate() - offset);
      days.push(dayKey(day));
    }
    const image = await renderChart(days.map((day) => day.slice(5)), days.map((day) => counts.get(day) ?? 0));
    await ctx.replyWithPhoto(new InputFile(image, 'chart.png'), { caption: '📊 نمودار پیام‌های ۷ روز اخیر' });
  }

  // ---------------- Publications, health, audit ----------------
  async reviewPublications(ctx) {
    if (!(await Security.checkPermission(ctx, ADMIN_ONLY))) return;
    await db.flagStuckPublishingMessages();
    const rows = await db.getUncertainPublications();
    if (!rows.length) {
      await ctx.reply('✅ انتشار نامشخصی وجود ندارد.');
      return;
    }
    await ctx.reply('🔎 ابتدا وجود هر پیام را در گروه/کانال مقصد بررسی کنید.\n'
      + 'اگر منتشر شده: /resolve_publication UUID published\n'
      + 'فقط اگر مطمئنید منتشر نشده: /resolve_publication UUID not_published');
    for (const row of rows) {
      await ctx.reply(`شناسه: ${row.message_uuid}\n`
        + `شروع انتشار: ${formatDate(row.publishing_started_at)}\n`
        + `متن پیام:\n${truncate(row.text, 2000)}`);
    }
  }

  async healthStatus(ctx) {
    // The cached identity lets an admin diagnose a database outage.
    if (!Security.isAdmin(ctx) || ctx.chat.type !== 'private') {
      await Security.sendDenied(ctx, '⛔ فقط ادمین واردشده در چت خصوصی دسترسی دارد.');
      return;
    }
    let databaseStatus;
    try {
      const snapshot = await db.healthSnapshot(ctx.from.id);
      if (snapshot === null) {
        await Security.sendDenied(ctx, '⛔ دسترسی شما مسدود است.');
        return;
      }
      databaseStatus = `✅ دیتابیس پاسخ‌گو\n⏳ پیام منتظر: ${snapshot.pending}\n`
        + `🔎 انتشار نامشخص: ${snapshot.uncertain}`;
    } catch (error) {
      logger.exception('Health check failed', error);
      databaseStatus = '❌ بررسی دیتابیس ناموفق؛ اتصال، مجوز یا ساختار جدول‌ها را بررسی کنید.';
    }
    const state = ctx.botData.reviewHealth;
    const lastSuccess = state.success;
    const age = lastSuccess ? Math.max(0, Math.floor(Date.now() / 1000 - lastSuccess)) : null;
    let jobStatus = ctx.botData.jobActive ? '✅ زمان‌بندی فعال' : '❌ زمان‌بندی غیرفعال';
    if ((state.error ?? 0) > (lastSuccess ?? 0)) {
      jobStatus += '؛ آخرین اجرا ناموفق';
    } else if (age === null) {
      jobStatus += '؛ هنوز اجرای موفقی ثبت نشده';
    } else {
      jobStatus += `؛ آخرین اجرای موفق ${age} ثانیه پیش`;
      if (age > 600) jobStatus += ' (با تأخیر)';
    }
    await ctx.reply(`🩺 وضعیت ربات\n\n${databaseStatus}\n\n${jobStatus}`);
  }

  async resolvePublication(ctx) {
    if (!(await Security.checkPermission(ctx, ADMIN_ONLY))) return;
    const args = ctx.args ?? [];
    const [rawUuid, outcome] = args;
    if (args.length !== 2 || !['published', 'not_published'].includes(outcome)
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawUuid)) {
      await ctx.reply('پس از بررسی مقصد:\n/resolve_publication UUID published\n'
        + 'یا اگر قطعاً ارسال نشده:\n/resolve_publication UUID not_published');
      return;
    }
    const uuid = rawUuid.toLowerCase();
    if (!(await db.resolvePublication(uuid, outcome === 'published', ctx.from.id))) {
      await ctx.reply('ℹ️ این پیام در انتظار تعیین نتیجه نیست.');
    } else if (outcome === 'published') {
      await ctx.reply('✅ انتشار ثبت شد؛ پیام دوباره ارسال نشد.');
    } else {
      await ctx.reply('✅ پیام به صف برگشت. برای انتشار مجدد یکی از گزینه‌ها را انتخاب کنید.',
        { reply_markup: moderationKeyboard(uuid) });
    }
  }

  async auditLog(ctx) {
    if (!(await Security.checkPermission(ctx, ADMIN_ONLY))) return;
    const logs = await db.getRecentAuditLogs(20);
    if (!logs.length) {
      await ctx.reply('📭 هیچ گزارشی ثبت نشده است.');
      return;
    }
    const lines = ['📋 <b>گزارش فعالیت ادمین‌ها (۲۰ مورد اخیر)</b>\n'];
    for (const log of logs) {
      let entry = `${ACTION_LABELS[log.action] ?? escapeHtml(log.action)}\n`
        + `👤 ادمین: <code>${log.admin_user_id}</code>\n`
        + `🕒 ${escapeHtml(log.created_at)}`;
      if (log.target_user_id) entry += `\n🎯 کاربر هدف: <code>${log.target_user_id}</code>`;
      if (log.details) entry += `\nℹ️ ${escapeHtml(truncate(log.details, 150))}`;
      lines.push(`${entry}\n━━━━━━━━━━━━━━`);
    }
    await ctx.reply(lines.join('\n'), HTML);
  }
}
