import { configureSettings } from '../lib/app.js';

export default async function (input) {
  await configureSettings(input);
}
