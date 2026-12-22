import { exportDatabaseBackup } from '../lib/backup.js';

export default async function (input) {
  await exportDatabaseBackup(input);
}
