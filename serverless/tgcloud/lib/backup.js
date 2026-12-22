import { db } from 'sdk/db';
import { InputFile, api } from 'sdk';
import { eq } from 'sdk/db';
import {
  adminAuditLogs,
  admins,
  bannedUsers,
  broadcastDeliveries,
  broadcasts,
  messages,
  reports,
  settings,
  users,
} from '../schema.js';
import {
  backupFilename,
  createBackupSnapshot,
  serializeBackup,
} from './backup-format.js';

const MAX_BACKUP_BYTES = 45 * 1024 * 1024;

export async function exportDatabaseBackup({ adminChatId }) {
  const chatId = Number(adminChatId);
  if (!Number.isSafeInteger(chatId) || chatId === 0) {
    throw new Error('adminChatId must be a valid non-zero Telegram chat ID.');
  }

  const administrator = await db.select().from(admins)
    .where(eq(admins.userId, chatId))
    .get();
  const chatSetting = await db.select().from(settings)
    .where(eq(settings.key, 'review_chat_id'))
    .get();
  const isConfiguredChat = administrator || String(chatSetting?.value ?? '') === String(chatId);
  if (!isConfiguredChat) {
    throw new Error('adminChatId is not a registered administrator or configured report chat.');
  }

  const tables = {
    users: await db.select().from(users).all(),
    messages: await db.select().from(messages).all(),
    reports: await db.select().from(reports).all(),
    settings: await db.select().from(settings).all(),
    bannedUsers: await db.select().from(bannedUsers).all(),
    admins: await db.select().from(admins).all(),
    adminAuditLogs: await db.select().from(adminAuditLogs).all(),
    broadcasts: await db.select().from(broadcasts).all(),
    broadcastDeliveries: await db.select().from(broadcastDeliveries).all(),
  };
  const createdAt = new Date().toISOString();
  const bytes = serializeBackup(createBackupSnapshot(createdAt, tables));
  if (bytes.byteLength > MAX_BACKUP_BYTES) {
    throw new Error(`Backup exceeds the 45 MB task limit (${bytes.byteLength} bytes).`);
  }

  await api.sendDocument({
    chat_id: chatId,
    document: new InputFile(bytes, backupFilename(createdAt), { type: 'application/json' }),
    caption: `💾 AntiCrash database backup\nCreated: ${createdAt}\nRows: ${Object.values(tables).reduce((total, rows) => total + rows.length, 0)}`,
  });
  console.info(`Database backup sent to chat ${chatId}: ${bytes.byteLength} bytes`);
  return { sent: true, byteLength: bytes.byteLength };
}
