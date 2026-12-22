// Reply keyboards and navigation shared by user and administrator flows.
import { Keyboard } from 'grammy';
import { ASK_MESSAGE, END } from './config.js';
import { Security } from './security.js';

const SEND = '📝 ارسال پیام';
const PANEL = '👤 پنل من';
const HELP = '📚 راهنما';
const REPORT = '🚨 ارسال گزارش';
const CANCEL = '❌ انصراف';
const ADMIN = '🛠 پنل مدیریت';
const QUEUE = '📥 صف بررسی';
const HEALTH = '🩺 سلامت ربات';
const BROADCAST = '📢 ارسال همگانی';
const LOGOUT = '🚪 خروج مدیریت';

export const BUTTONS = new Set([SEND, PANEL, HELP, REPORT, CANCEL, ADMIN, QUEUE, HEALTH, BROADCAST, LOGOUT]);

function keyboard(rows) {
  const markup = Keyboard.from(rows.map((row) => row.map((label) => Keyboard.text(label))));
  return markup.resized();
}

export function homeKeyboard(admin = false) {
  let rows = [[SEND, PANEL], [HELP, REPORT]];
  if (admin) rows = [[ADMIN, QUEUE], [HEALTH, BROADCAST], ...rows, [LOGOUT]];
  return keyboard(rows);
}

const TEMPORARY_KEYS = ['own_edit_key', 'edit_target_msg_id', 'reply_target_user_id',
  'reply_original_msg_id', 'login_username'];

export class Navigation {
  constructor(commands, admin, manager) {
    this.commands = commands;
    this.actions = {
      [SEND]: (ctx) => this.beginMessage(ctx),
      [PANEL]: (ctx) => commands.panel(ctx),
      [HELP]: (ctx) => commands.help(ctx),
      [REPORT]: (ctx) => commands.report(ctx),
      [CANCEL]: (ctx) => commands.cancel(ctx),
      [ADMIN]: (ctx) => admin.adminPanel(ctx),
      [QUEUE]: (ctx) => manager.adminQueue(ctx),
      [HEALTH]: (ctx) => admin.healthStatus(ctx),
      [BROADCAST]: (ctx) => admin.broadcast(ctx),
      [LOGOUT]: (ctx) => admin.logout(ctx),
    };
  }

  async beginMessage(ctx) {
    if (!(await Security.checkPermission(ctx))) return END;
    const row = await this.commands.getRegisteredUser(ctx.from.id);
    if (!row?.nickname) return this.commands.start(ctx);
    await ctx.reply('📝 متن پیام خود را بفرستید تا ادمین بررسی کند.');
    return ASK_MESSAGE;
  }

  choose(ctx) {
    return this.actions[ctx.msg.text](ctx);
  }

  async idleText(ctx) {
    if (await Security.checkPermission(ctx)) {
      await ctx.reply('برای نوشتن پیام، ابتدا «📝 ارسال پیام» را انتخاب کنید.');
    }
  }

  // Keeps the reply keyboard in sync with the conversation state.
  wrap(callback, { forceKeyboard = false } = {}) {
    return async (ctx) => {
      const result = await callback(ctx);
      const state = Number.isInteger(result) ? result : END;
      let mode = 'input';
      if (state === END) mode = Security.isAdmin(ctx) ? 'admin' : 'user';
      if (ctx.userData.keyboard_mode !== mode || forceKeyboard) {
        const input = mode === 'input';
        await ctx.reply(input ? 'برای برگشت به منو، انصراف را بزنید.' : 'از منوی پایین انتخاب کنید 👇', {
          reply_markup: input ? keyboard([[CANCEL]]) : homeKeyboard(mode === 'admin'),
        });
        ctx.userData.keyboard_mode = mode;
      }
      if (state === END) for (const key of TEMPORARY_KEYS) delete ctx.userData[key];
      return state;
    };
  }
}
