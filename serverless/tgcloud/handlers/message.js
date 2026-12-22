import { handleMessage } from '../lib/app.js';

export default async function (message, ctx) {
  await handleMessage(message, ctx);
}
