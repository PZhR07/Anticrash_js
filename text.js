export const textLength = (value) => [...value].length;

export function commandOf(value) {
  const match = /^\/([a-z_]+)(?:@[a-z0-9_]+)?(?:\s|$)/i.exec(value.trim());
  return match ? match[1].toLowerCase() : null;
}

export const validNickname = (value) => {
  const length = textLength(value);
  return length >= 2 && length <= 64;
};

export const validMessage = (value) => {
  const length = textLength(value);
  return length >= 5 && length <= 4000;
};
