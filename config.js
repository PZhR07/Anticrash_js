// Central configuration, environment variables, bot commands, and states.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import dotenv from 'dotenv';

export const BASE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(BASE_DIR, 'config', '.env') });

function requiredEnv(name) {
  const value = (process.env[name] ?? '').trim();
  if (!value) throw new Error(`متغیر محیطی «${name}» در فایل .env تنظیم نشده است.`);
  return value;
}

export function parseInteger(raw) {
  const text = String(raw ?? '').trim();
  const value = Number(text);
  return /^[+-]?\d+$/.test(text) && Number.isSafeInteger(value) ? value : null;
}

function requiredIntEnv(name) {
  const value = parseInteger(requiredEnv(name));
  if (value === null) throw new Error(`مقدار «${name}» باید یک عدد معتبر باشد.`);
  return value;
}

function adminUserIds() {
  const ids = new Set();
  for (const item of requiredEnv('ADMIN_USER_IDS').split(',')) {
    if (!item.trim()) continue;
    const value = parseInteger(item);
    if (value === null) {
      throw new Error('ADMIN_USER_IDS باید شامل شناسه‌های عددی تلگرام و جداشده با کاما باشد.');
    }
    ids.add(value);
  }
  if (!ids.size) throw new Error('حداقل یک شناسه معتبر باید در ADMIN_USER_IDS وارد شود.');
  return ids;
}

// ---------------- Logging ----------------
const LEVELS = { DEBUG: 10, INFO: 20, WARNING: 30, ERROR: 40, CRITICAL: 50 };
const threshold = LEVELS[(process.env.LOG_LEVEL ?? 'INFO').toUpperCase()] ?? LEVELS.INFO;

function log(level, message, error) {
  if (LEVELS[level] < threshold) return;
  const detail = error ? `\n${inspect(error, { depth: 4 })}` : '';
  console.error(`${new Date().toISOString()} | ${level} | anonymous_bot | ${message}${detail}`);
}

export const logger = {
  info: (message) => log('INFO', message),
  warning: (message) => log('WARNING', message),
  error: (message) => log('ERROR', message),
  exception: (message, error) => log('ERROR', message, error),
};

// ---------------- Sensitive configuration ----------------
export const TOKEN = requiredEnv('BOT_TOKEN');
export const GROUP_ID = requiredIntEnv('GROUP_ID');
export const DB_CONNECTION_STRING = requiredEnv('DB_CONNECTION_STRING');
export const ADMIN_USERNAME = requiredEnv('ADMIN_USERNAME');
export const ADMIN_PASSWORD_HASH = requiredEnv('ADMIN_PASSWORD_HASH');
export const ADMIN_USER_IDS = adminUserIds();

// ---------------- Limits and behavior ----------------
export const SPAM_DELAY = 30;
export const MIN_LEN = 5;
export const MAX_LEN = 4000;
export const MIN_NICKNAME_LENGTH = 2;
export const MAX_NICKNAME_LENGTH = 64;
export const BROADCAST_DELAY = 0.04;
export const ADMIN_MAX_LOGIN_ATTEMPTS = 5;
export const ADMIN_LOGIN_LOCK_SECONDS = 15 * 60;

// ---------------- Conversation states ----------------
export const END = -1;
export const LOGIN_USERNAME = 0;
export const LOGIN_PASSWORD = 1;
export const ASK_NICKNAME = 2;
export const ASK_MESSAGE = 3;
export const ASK_ADMIN_REPLY = 4;
export const BROADCAST_MESSAGE = 5;
export const ASK_REPORT = 6;
export const ASK_EDIT_MESSAGE = 7;
export const ASK_USER_EDIT = 8;

// ---------------- Telegram command menu ----------------
const command = (name, description) => ({ command: name, description });

export const USER_COMMANDS = [
  command('start', 'شروع و منوی اصلی'),
  command('panel', 'پنل من'),
  command('help', 'راهنما'),
  command('cancel', 'انصراف'),
];

export const ADMIN_COMMANDS = [
  ...USER_COMMANDS,
  command('admin_panel', 'پنل مدیریت'),
  command('health_status', 'وضعیت سلامت ربات'),
  command('queue', 'صف بررسی پیام‌ها'),
  command('broadcast', 'ارسال همگانی'),
  command('admins', 'ادمین‌های فعال'),
  command('ban', 'بن کردن کاربر'),
  command('unban', 'لغو بن کاربر'),
  command('chart', 'نمودار پیام‌ها'),
  command('toggle_bot', 'فعال یا غیرفعال کردن ربات'),
  command('clear_queue', 'پاک کردن صف پیام‌ها'),
  command('logout', 'خروج از پنل مدیریت'),
  command('audit_log', 'گزارش فعالیت ادمین‌ها'),
  command('review_publications', 'بررسی انتشارهای نامشخص'),
  command('resolve_publication', 'ثبت نتیجه بررسی انتشار'),
];
