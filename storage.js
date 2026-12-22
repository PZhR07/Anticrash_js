// Per-user data persisted as JSON (replaces PicklePersistence).
import fs from 'node:fs';
import path from 'node:path';

export class UserStore {
  constructor(file) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    this.saved = JSON.stringify(this.data);
  }

  get(userId) {
    this.data[userId] ??= {};
    return this.data[userId];
  }

  save() {
    const json = JSON.stringify(this.data);
    if (json === this.saved) return;
    const temporary = `${this.file}.tmp`;
    fs.writeFileSync(temporary, json, 'utf8');
    fs.renameSync(temporary, this.file);
    this.saved = json;
  }
}
