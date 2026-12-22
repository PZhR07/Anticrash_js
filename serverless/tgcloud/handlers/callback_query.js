import { handleCallback } from '../lib/app.js';

export default async function (query) {
  await handleCallback(query);
}
