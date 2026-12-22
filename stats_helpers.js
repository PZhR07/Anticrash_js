// Small helpers for formatting text and handling Telegram errors.
import { GrammyError, HttpError } from 'grammy';

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' };

export function formatDate(value) {
  if (!(value instanceof Date)) return value ?? '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} `
    + `${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
}

export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(formatDate(value)).replace(/[&<>"']/g, (char) => ENTITIES[char]);
}

// Count characters like Python's len() (code points, not UTF-16 units).
export const textLength = (text) => [...text].length;
export const truncate = (text, size) => [...text].slice(0, size).join('');
export const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

export const isTelegramError = (e) => e instanceof GrammyError || e instanceof HttpError;
export const isForbidden = (e) => e instanceof GrammyError && e.error_code === 403;
export const isBadRequest = (e) => e instanceof GrammyError && e.error_code === 400;
export const retryAfter = (e) =>
  (e instanceof GrammyError && e.error_code === 429 ? e.parameters.retry_after ?? 1 : null);
