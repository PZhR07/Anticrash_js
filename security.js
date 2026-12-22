// Permission checks for banned users and authenticated administrators.
import { ADMIN_USER_IDS, logger } from './config.js';
import { db } from './database.js';

export const Security = {
  // Allowed Telegram ID AND an active admin-login session.
  isAdmin(ctx) {
    return Boolean(ctx.from && ADMIN_USER_IDS.has(ctx.from.id) && ctx.userData?.is_admin);
  },

  async sendDenied(ctx, text) {
    if (ctx.callbackQuery) {
      try {
        await ctx.answerCallbackQuery({ text, show_alert: true });
        return;
      } catch (error) {
        logger.exception('Could not answer denied callback query', error);
      }
    }
    if (ctx.chat) {
      try {
        await ctx.reply(text);
      } catch (error) {
        logger.exception('Could not send denied permission message', error);
      }
    }
  },

  async checkPermission(ctx, { adminRequired = false } = {}) {
    const user = ctx.from;
    if (!user) {
      logger.warning('Permission check without an effective user');
      return false;
    }
    let banned;
    try {
      banned = await db.isBanned(user.id);
    } catch (error) {
      logger.exception(`Could not check ban status: user_id=${user.id}`, error);
      await Security.sendDenied(ctx, '❌ بررسی دسترسی با خطا مواجه شد؛ لطفاً دوباره تلاش کنید.');
      return false;
    }
    if (banned) {
      await Security.sendDenied(ctx, '⛔ شما از استفاده از ربات محروم شده‌اید.');
      return false;
    }
    if (adminRequired && !Security.isAdmin(ctx)) {
      logger.warning(`Unauthorized admin action attempt: user_id=${user.id}`);
      await Security.sendDenied(ctx, '⛔ شما دسترسی ادمین ندارید.');
      return false;
    }
    if (adminRequired) {
      try {
        await db.touchAdminActivity(user.id);
      } catch (error) {
        logger.exception(`Could not update admin last-seen: user_id=${user.id}`, error);
      }
    }
    return true;
  },
};
