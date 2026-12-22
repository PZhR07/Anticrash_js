// One conversation owns text input so menus cannot become submitted messages.
import * as config from './config.js';
import { BUTTONS, Navigation } from './keyboards.js';

export function registerHandlers(bot, commands, admin, manager) {
  const navigation = new Navigation(commands, admin, manager);
  const wrap = (object, method, options) => navigation.wrap((ctx) => object[method](ctx), options);

  const routes = new Map(Object.entries({
    start: wrap(commands, 'start', { forceKeyboard: true }),
    report: wrap(commands, 'report'),
    cancel: wrap(commands, 'cancel'),
    help: wrap(commands, 'help'),
    admin_help: wrap(commands, 'help'),
    rules: wrap(commands, 'rules'),
    panel: wrap(commands, 'panel'),
    mystats: wrap(commands, 'myStats'),
    history: wrap(commands, 'history'),
    rename: wrap(commands, 'rename'),
    mypending: wrap(manager, 'userQueue'),
    queue: wrap(manager, 'adminQueue'),
    admin: wrap(admin, 'login'),
    broadcast: wrap(admin, 'broadcast'),
    admin_panel: wrap(admin, 'adminPanel'),
    health_status: wrap(admin, 'healthStatus'),
    admins: wrap(admin, 'adminList'),
    ban: wrap(admin, 'ban'),
    unban: wrap(admin, 'unban'),
    chart: wrap(admin, 'messagesChart'),
    toggle_bot: wrap(admin, 'toggleBot'),
    clear_queue: wrap(admin, 'clearQueue'),
    logout: wrap(admin, 'logout'),
    audit_log: wrap(admin, 'auditLog'),
    review_publications: wrap(admin, 'reviewPublications'),
    resolve_publication: wrap(admin, 'resolvePublication'),
  }));

  const callbacks = [
    [/^user_(stats|history|rename|rules)$/, wrap(commands, 'panelCallback')],
    [/^own_(edit|cancel):.+$/, wrap(manager, 'ownerAction')],
    [/^(anon|with|reject|reply|reply_report|edit):.+$/, wrap(manager, 'adminDecision')],
    [/^q:[au]:(next|prev):[0-9]+$/, wrap(manager, 'queuePage')],
  ];

  const states = new Map([
    [config.ASK_NICKNAME, wrap(commands, 'saveNickname')],
    [config.ASK_MESSAGE, wrap(manager, 'receiveMessage')],
    [config.ASK_REPORT, wrap(commands, 'receiveReport')],
    [config.ASK_USER_EDIT, wrap(manager, 'saveOwnerEdit')],
    [config.ASK_ADMIN_REPLY, wrap(manager, 'sendAdminReply')],
    [config.ASK_EDIT_MESSAGE, wrap(manager, 'receiveEdit')],
    [config.LOGIN_USERNAME, wrap(admin, 'getUsername')],
    [config.LOGIN_PASSWORD, wrap(admin, 'getPassword')],
    [config.BROADCAST_MESSAGE, wrap(admin, 'sendBroadcast')],
  ]);
  const chooseButton = navigation.wrap((ctx) => navigation.choose(ctx));

  // Conversation state per chat+user; intentionally not persisted.
  const conversations = new Map();

  bot.use(async (ctx) => {
    if (!ctx.from || !ctx.chat) return;
    const key = `${ctx.chat.id}:${ctx.from.id}`;
    let handler;

    if (ctx.callbackQuery) {
      const data = ctx.callbackQuery.data ?? '';
      handler = callbacks.find(([pattern]) => pattern.test(data))?.[1];
    } else {
      const message = ctx.message ?? ctx.editedMessage;
      const text = message?.text;
      if (text === undefined) return;
      const entity = message.entities?.[0];
      if (entity?.type === 'bot_command' && entity.offset === 0) {
        const [name, target] = text.slice(1, entity.length).split('@');
        if (target && target.toLowerCase() !== ctx.me.username.toLowerCase()) return;
        ctx.args = text.split(/\s+/).filter(Boolean).slice(1);
        handler = routes.get(name.toLowerCase());
      } else if (BUTTONS.has(text)) {
        handler = chooseButton;
      } else {
        handler = states.get(conversations.get(key));
        if (!handler) {
          await navigation.idleText(ctx);
          return;
        }
      }
    }

    if (!handler) return;
    const state = await handler(ctx);
    if (state === config.END) conversations.delete(key);
    else conversations.set(key, state);
  });
}
