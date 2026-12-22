import { table, integer, text, index } from 'sdk/db';

export const users = table('users', {
  id: integer('id').primaryKey(),
  firstName: text('first_name'),
  username: text('username'),
  nickname: text('nickname'),
  inputState: text('input_state'),
  lastMessageAt: integer('last_message_at'),
  joinedAt: integer('joined_at'),
});

export const messages = table('messages', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  nickname: text('nickname'),
  text: text('text').notNull(),
  status: text('status').notNull().default('pending'),
  createdAt: integer('created_at').notNull(),
  messageUuid: text('message_uuid').unique(),
  adminReply: text('admin_reply'),
  publishingStartedAt: integer('publishing_started_at'),
  publicationReview: integer('publication_review').notNull().default(0),
  telegramChatId: integer('telegram_chat_id'),
  telegramMessageId: integer('telegram_message_id'),
}, (t) => ({
  userIndex: index('idx_messages_user').on(t.userId, t.id),
  statusIndex: index('idx_messages_status').on(t.status, t.id),
}));

export const settings = table('settings', {
  key: text('key').primaryKey(),
  value: text('value'),
});

export const bannedUsers = table('banned_users', {
  userId: integer('user_id').primaryKey(),
});

export const adminAuditLogs = table('admin_audit_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  adminUserId: integer('admin_user_id').notNull(),
  action: text('action').notNull(),
  targetUserId: integer('target_user_id'),
  messageUuid: text('message_uuid'),
  details: text('details'),
  createdAt: integer('created_at'),
});
