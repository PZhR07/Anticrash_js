export function createBackupSnapshot(createdAt, tables) {
  return {
    format: 'anticrash-serverless-backup',
    version: 1,
    createdAt,
    counts: Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.length])),
    tables,
  };
}

export function serializeBackup(snapshot) {
  const text = JSON.stringify(snapshot, null, 2);
  return new TextEncoder().encode(text);
}

export function backupFilename(createdAt) {
  const stamp = createdAt.replace(/[:.]/g, '-');
  return `anticrash-backup-${stamp}.json`;
}
