// Application entry point for the Telegram anonymous-message bot.
import path from 'node:path';
import { Bot } from 'grammy';
import { AdminPanel } from './admin_panel.js';
import { BotCommands } from './bot_commands.js';
import { ADMIN_COMMANDS, ADMIN_USER_IDS, BASE_DIR, GROUP_ID, TOKEN, USER_COMMANDS, logger } from './config.js';
import { db } from './database.js';
import { registerHandlers } from './handlers.js';
import { MessageManager } from './message_manager.js';
import { UserStore } from './storage.js';

// Shared equivalent of bot_data / job_queue state.
export const botData = { reviewHealth: {}, jobActive: false };

export function createBot({ token = TOKEN, store } = {}) {
  const bot = new Bot(token, { client: { timeoutSeconds: 60 } });
  const userStore = store ?? new UserStore(path.join(BASE_DIR, 'data', 'bot_data.json'));

  // Updates are processed sequentially by bot.start().
  bot.use(async (ctx, next) => {
    ctx.userData = ctx.from ? userStore.get(ctx.from.id) : {};
    ctx.botData = botData;
    try {
      await next();
    } finally {
      userStore.save();
    }
  });

  const commands = new BotCommands();
  const admin = new AdminPanel(commands);
  const manager = new MessageManager(admin, GROUP_ID);
  registerHandlers(bot, commands, admin, manager);

  bot.catch((error) => {
    logger.exception(`Unhandled exception while processing update_id=${error.ctx.update.update_id}`, error.error);
  });
  return bot;
}

// Flag uncertain publications without risking duplicate delivery.
async function reviewStuckMessages() {
  try {
    const flagged = await db.flagStuckPublishingMessages(5);
    botData.reviewHealth = { success: Date.now() / 1000 };
    if (flagged > 0) logger.warning(`${flagged} publication(s) need review via /review_publications.`);
  } catch (error) {
    botData.reviewHealth = { ...botData.reviewHealth, error: Date.now() / 1000 };
    logger.exception('Failed to flag stuck publishing messages.', error);
  }
}

async function setupCommandMenus(bot) {
  await bot.api.setMyCommands(USER_COMMANDS, { scope: { type: 'default' } });
  for (const adminId of ADMIN_USER_IDS) {
    try {
      await bot.api.setMyCommands(ADMIN_COMMANDS, { scope: { type: 'chat', chat_id: adminId } });
    } catch (error) {
      logger.exception(`Could not set admin command menu: user_id=${adminId}`, error);
    }
  }
}

export async function main() {
  const bot = createBot();
  await db.checkPublicationSchema();
  await setupCommandMenus(bot);

  let interval;
  const first = setTimeout(() => {
    reviewStuckMessages();
    interval = setInterval(reviewStuckMessages, 300_000);
  }, 30_000);
  botData.jobActive = true;

  const stop = () => bot.stop();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  logger.info('Bot is starting...');
  try {
    await bot.start({ drop_pending_updates: false });
  } finally {
    botData.jobActive = false;
    clearTimeout(first);
    clearInterval(interval);
    await db.close();
  }
}
