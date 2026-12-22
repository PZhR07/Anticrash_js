import { table, integer, text, json, index } from 'sdk/db';

export const users = table('users', {
  id: integer('id').primaryKey(),
  firstName: text('first_name'),
  username: text('username'),
  nickname: text('nickname'),
  inputState: text('input_state'),
  stateData: json('state_data'),
  lastMessageAt: integer('last_message_at'),
  joinedAt: integer('joined_at').notNull(),
}, (t) => ({
  joinedIndex: index('idx_users_joined').on(t.joinedAt),
}));

export const messages = table('messages', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  nickname: text('nickname'),
  text: text('text').notNull(),
  status: text('status').notNull().default('pending'),
  createdAt: integer('created_at').notNull(),
  messageUuid: text('message_uuid').notNull().unique(),
  textVersion: integer('text_version').notNull().default(0),
  adminReply: text('admin_reply'),
  publishingStartedAt: integer('publishing_started_at'),
  publicationReview: integer('publication_review').notNull().default(0),
  telegramChatId: integer('telegram_chat_id'),
  telegramMessageId: integer('telegram_message_id'),
}, (t) => ({
  userIndex: index('idx_messages_user').on(t.userId, t.id),
  statusIndex: index('idx_messages_status').on(t.status, t.id),
  reviewIndex: index('idx_messages_review').on(t.publicationReview, t.publishingStartedAt),
}));

export const reports = table('reports', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  text: text('text').notNull(),
  status: text('status').notNull().default('open'),
  createdAt: integer('created_at').notNull(),
  adminReply: text('admin_reply'),
  repliedBy: integer('replied_by'),
  repliedAt: integer('replied_at'),
}, (t) => ({
  userIndex: index('idx_reports_user').on(t.userId, t.id),
  statusIndex: index('idx_reports_status').on(t.status, t.id),
}));

export const settings = table('settings', {
  key: text('key').primaryKey(),
  value: text('value'),
});

export const bannedUsers = table('banned_users', {
  userId: integer('user_id').primaryKey(),
});

export const admins = table('admins', {
  userId: integer('user_id').primaryKey(),
  username: text('username'),
  firstName: text('first_name'),
  enabled: integer('enabled').notNull().default(1),
  sessionActive: integer('session_active').notNull().default(1),
  createdAt: integer('created_at').notNull(),
  lastSeenAt: integer('last_seen_at').notNull(),
});

export const adminAuditLogs = table('admin_audit_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  adminUserId: integer('admin_user_id').notNull(),
  action: text('action').notNull(),
  targetUserId: integer('target_user_id'),
  messageUuid: text('message_uuid'),
  details: text('details'),
  createdAt: integer('created_at').notNull(),
}, (t) => ({
  createdIndex: index('idx_audit_created').on(t.id),
}));

export const broadcasts = table('broadcasts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  adminUserId: integer('admin_user_id').notNull(),
  text: text('text').notNull(),
  status: text('status').notNull().default('queued'),
  cursor: integer('cursor').notNull().default(0),
  sent: integer('sent').notNull().default(0),
  failed: integer('failed').notNull().default(0),
  createdAt: integer('created_at').notNull(),
});

export const broadcastDeliveries = table('broadcast_deliveries', {
  deliveryKey: text('delivery_key').primaryKey(),
  broadcastId: integer('broadcast_id').notNull(),
  userId: integer('user_id').notNull(),
  status: text('status').notNull().default('sending'),
}, (t) => ({
  broadcastIndex: index('idx_broadcast_deliveries').on(t.broadcastId, t.userId),
}));
