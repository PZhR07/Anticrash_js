// Stable UUID v8 for private-chat messages, including repeated updates.
export function messageUuid(chatId, messageId) {
  if (!Number.isSafeInteger(chatId) || chatId <= 0 || chatId > 0x1fffffffffffff ||
      !Number.isSafeInteger(messageId) || messageId <= 0 || messageId > 0xffffffff) {
    throw new RangeError('Invalid private chat or message id');
  }
  const chat = chatId.toString(16).padStart(14, '0');
  const hex = '00000000' + '8' + chat.slice(0, 7) + '8' + chat.slice(7) +
    messageId.toString(16).padStart(8, '0');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16),
    hex.slice(16, 20), hex.slice(20)].join('-');
}
