export const MESSAGE_MIN_LENGTH = 5;
export const MESSAGE_MAX_LENGTH = 3500;
export const NICKNAME_MIN_LENGTH = 2;
export const NICKNAME_MAX_LENGTH = 64;
export const REPORT_MAX_LENGTH = 3000;

export function codePointLength(value) {
  return [...value].length;
}

export function truncate(value, length) {
  return [...String(value ?? '')].slice(0, length).join('');
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#x27;',
  }[char]));
}

export function isValidMessage(value) {
  const length = codePointLength(value);
  return length >= MESSAGE_MIN_LENGTH && length <= MESSAGE_MAX_LENGTH;
}

export function isValidNickname(value) {
  const length = codePointLength(value);
  return length >= NICKNAME_MIN_LENGTH && length <= NICKNAME_MAX_LENGTH;
}

export function isValidReport(value) {
  const length = codePointLength(value);
  return length > 0 && length <= REPORT_MAX_LENGTH;
}

export function isValidBotText(value) {
  const length = codePointLength(value);
  return length > 0 && length <= MESSAGE_MAX_LENGTH;
}

export function isValidTelegramUserId(value) {
  return /^\d+$/.test(String(value ?? ''))
    && Number.isSafeInteger(Number(value))
    && Number(value) > 0;
}
