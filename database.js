// SQL Server data-access layer (connection pool; every write is a transaction).
import sql from 'mssql/msnodesqlv8.js';
import { DB_CONNECTION_STRING } from './config.js';

const ID = sql.BigInt;
const INT = sql.Int;
const TEXT = sql.NVarChar(sql.MAX);

const STATS_COLUMNS = `
  COUNT(*) AS sent,
  SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved,
  SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected,
  SUM(CASE WHEN status IN ('pending', 'publishing') THEN 1 ELSE 0 END) AS pending`;

const toStats = (row) => ({
  sent: Number(row.sent ?? 0),
  approved: Number(row.approved ?? 0),
  rejected: Number(row.rejected ?? 0),
  pending: Number(row.pending ?? 0),
});

// BIGINT columns may come back as strings, depending on the driver.
function normalize(row) {
  if (!row) return null;
  for (const key of ['user_id', 'admin_user_id', 'target_user_id', 'telegram_chat_id', 'telegram_message_id']) {
    if (row[key] !== null && row[key] !== undefined) row[key] = Number(row[key]);
  }
  return row;
}

const clamp = (value, max) => Math.max(1, Math.min(Math.trunc(value), max));

export class Database {
  static ACTIVE_ADMIN_WINDOW_MINUTES = 30;

  #pool = null;

  #connect() {
    this.#pool ??= new sql.ConnectionPool({
      connectionString: DB_CONNECTION_STRING,
      connectionTimeout: 10000,
      requestTimeout: 30000,
      options: { useUTC: false },
    }).connect().catch((error) => {
      this.#pool = null;
      throw error;
    });
    return this.#pool;
  }

  async close() {
    if (this.#pool) await (await this.#pool).close();
    this.#pool = null;
  }

  // params: { name: [type, value] }
  async #run(target, query, params = {}) {
    const request = new sql.Request(target);
    for (const [name, [type, value]] of Object.entries(params)) request.input(name, type, value ?? null);
    return request.query(query);
  }

  async #read(query, params) {
    const result = await this.#run(await this.#connect(), query, params);
    return (result.recordset ?? []).map(normalize);
  }

  async #one(query, params) {
    return (await this.#read(query, params))[0] ?? null;
  }

  async #transaction(operation) {
    const transaction = new sql.Transaction(await this.#connect());
    await transaction.begin();
    try {
      const result = await operation((query, params) => this.#run(transaction, query, params));
      await transaction.commit();
      return result;
    } catch (error) {
      await transaction.rollback().catch(() => {});
      throw error;
    }
  }

  // Run one statement and return the number of affected rows.
  async #write(query, params) {
    return this.#transaction(async (run) => {
      const result = await run(`${query}; SELECT @@ROWCOUNT AS affected;`, params);
      return Number(result.recordsets.at(-1)[0].affected);
    });
  }

  async checkPublicationSchema() {
    try {
      await this.#read('SELECT TOP (0) publishing_started_at, publication_review, '
        + 'telegram_chat_id, telegram_message_id FROM Messages');
    } catch (error) {
      throw new Error('دیتابیس در دسترس نیست یا نیاز به ارتقا دارد؛ اتصال را بررسی کنید '
        + 'و پیش از اجرای ربات npm run migrate را اجرا کنید.', { cause: error });
    }
  }

  async healthSnapshot(userId) {
    const query = async () => {
      if (await this.isBanned(userId)) return null;
      const row = await this.#one(
        "SELECT COALESCE(SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END),0) AS pending, "
        + "COALESCE(SUM(CASE WHEN status='publishing' AND publication_review=1 THEN 1 ELSE 0 END),0) AS uncertain "
        + 'FROM Messages');
      return { pending: Number(row.pending), uncertain: Number(row.uncertain) };
    };
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Health check timed out')), 3000);
    });
    try {
      return await Promise.race([query(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  // ---------------- Settings ----------------
  async getBotStatus() {
    const row = await this.#one("SELECT value FROM Settings WHERE [key] = 'bot_enabled'");
    return row?.value === null || row?.value === undefined ? true : String(row.value) === '1';
  }

  async setBotStatus(enabled) {
    await this.#write(`
      IF EXISTS (SELECT 1 FROM Settings WHERE [key] = 'bot_enabled')
        UPDATE Settings SET value = @value WHERE [key] = 'bot_enabled'
      ELSE
        INSERT INTO Settings ([key], value) VALUES ('bot_enabled', @value)`,
    { value: [TEXT, enabled ? '1' : '0'] });
  }

  // ---------------- Users ----------------
  // user is a Telegram User object. Returns true only when inserted.
  async addUser(user) {
    const params = {
      id: [ID, user.id],
      username: [TEXT, user.username || null],
      firstName: [TEXT, user.first_name || null],
    };
    return this.#transaction(async (run) => {
      const found = await run('SELECT 1 AS found FROM Users WHERE user_id = @id', { id: params.id });
      if (found.recordset.length) {
        await run('UPDATE Users SET username = @username, first_name = @firstName WHERE user_id = @id', params);
        return false;
      }
      await run('INSERT INTO Users (user_id, username, first_name) VALUES (@id, @username, @firstName)', params);
      return true;
    });
  }

  getUser(userId) {
    return this.#one('SELECT * FROM Users WHERE user_id = @id', { id: [ID, userId] });
  }

  async updateNickname(userId, nickname) {
    return (await this.#write('UPDATE Users SET nickname = @nickname WHERE user_id = @id',
      { id: [ID, userId], nickname: [TEXT, nickname] })) > 0;
  }

  async touchLastMessage(userId) {
    await this.#write('UPDATE Users SET last_message_at = GETDATE() WHERE user_id = @id', { id: [ID, userId] });
  }

  // ---------------- Messages ----------------
  async addMessage(uuid, userId, nickname, text) {
    await this.#write(
      'INSERT INTO Messages (message_uuid, user_id, nickname, text, status) '
      + "VALUES (@uuid, @userId, @nickname, @text, 'pending')",
      { uuid: [TEXT, uuid], userId: [ID, userId], nickname: [TEXT, nickname], text: [TEXT, text] });
  }

  getMessage(uuid) {
    return this.#one('SELECT * FROM Messages WHERE message_uuid = @uuid', { uuid: [TEXT, uuid] });
  }

  // Atomically moves pending -> publishing so two admins cannot publish twice.
  async reserveMessage(uuid, expectedText = null) {
    return (await this.#write(`
      UPDATE Messages
      SET status = 'publishing', publishing_started_at = GETDATE(), publication_review = 0,
          telegram_message_id = NULL, telegram_chat_id = NULL
      WHERE message_uuid = @uuid AND status = 'pending' AND (@expected IS NULL OR text = @expected)`,
    { uuid: [TEXT, uuid], expected: [TEXT, expectedText] })) === 1;
  }

  async releaseMessage(uuid) {
    return (await this.#write(
      "UPDATE Messages SET status = 'pending', publishing_started_at = NULL, publication_review = 0 "
      + "WHERE message_uuid = @uuid AND status = 'publishing'",
      { uuid: [TEXT, uuid] })) === 1;
  }

  async approveReservedMessage(uuid, chatId, messageId) {
    return (await this.#write(
      "UPDATE Messages SET status = 'approved', publication_review = 0, "
      + 'telegram_chat_id = @chatId, telegram_message_id = @messageId '
      + "WHERE message_uuid = @uuid AND status = 'publishing'",
      { uuid: [TEXT, uuid], chatId: [ID, chatId], messageId: [ID, messageId] })) === 1;
  }

  // Flag uncertain publications for review; never automatically resend.
  flagStuckPublishingMessages(staleMinutes = 5) {
    return this.#write(
      "UPDATE Messages SET publication_review = 1 WHERE status = 'publishing' AND publication_review = 0 "
      + 'AND (publishing_started_at IS NULL OR publishing_started_at < DATEADD(MINUTE, -@minutes, GETDATE()))',
      { minutes: [INT, staleMinutes] });
  }

  async flagPublicationForReview(uuid) {
    await this.#write(
      "UPDATE Messages SET publication_review = 1 WHERE message_uuid = @uuid AND status = 'publishing'",
      { uuid: [TEXT, uuid] });
  }

  getUncertainPublications(limit = 10) {
    return this.#read(
      "SELECT TOP (@limit) * FROM Messages WHERE status = 'publishing' AND publication_review = 1 ORDER BY id ASC",
      { limit: [INT, clamp(limit, 20)] });
  }

  // Record the operator's checked outcome and audit it atomically.
  resolvePublication(uuid, published, adminUserId) {
    return this.#transaction(async (run) => {
      const result = await run(
        'UPDATE Messages SET status = @status, publication_review = 0, publishing_started_at = NULL '
        + "WHERE message_uuid = @uuid AND status = 'publishing' AND publication_review = 1; "
        + 'SELECT @@ROWCOUNT AS affected;',
        { status: [TEXT, published ? 'approved' : 'pending'], uuid: [TEXT, uuid] });
      if (Number(result.recordsets.at(-1)[0].affected) !== 1) return false;
      await run(
        'INSERT INTO AdminAuditLogs (admin_user_id, action, message_uuid, details) '
        + "VALUES (@admin, 'resolve_publication', @uuid, @details)",
        {
          admin: [ID, adminUserId],
          uuid: [TEXT, uuid],
          details: [TEXT, published ? 'Confirmed published' : 'Confirmed not published'],
        });
      return true;
    });
  }

  async rejectMessage(uuid) {
    return (await this.#write(
      "UPDATE Messages SET status = 'rejected' WHERE message_uuid = @uuid AND status = 'pending'",
      { uuid: [TEXT, uuid] })) === 1;
  }

  async updateMessageText(uuid, text) {
    return (await this.#write(
      "UPDATE Messages SET text = @text WHERE message_uuid = @uuid AND status = 'pending'",
      { uuid: [TEXT, uuid], text: [TEXT, text] })) === 1;
  }

  async saveAdminReply(uuid, reply) {
    return (await this.#write('UPDATE Messages SET admin_reply = @reply WHERE message_uuid = @uuid',
      { uuid: [TEXT, uuid], reply: [TEXT, reply] })) === 1;
  }

  getUserMessages(userId, limit = 20) {
    return this.#read(
      'SELECT TOP (@limit) text, status, created_at FROM Messages WHERE user_id = @userId ORDER BY id DESC',
      { limit: [INT, clamp(limit, 100)], userId: [ID, userId] });
  }

  getPendingMessages(limit = 100) {
    return this.#read("SELECT TOP (@limit) * FROM Messages WHERE status = 'pending' ORDER BY id ASC",
      { limit: [INT, clamp(limit, 500)] });
  }

  // Keyset paging remains stable when earlier queue entries disappear.
  pendingPage(anchor = 0, previous = false, userId = null) {
    const [comparison, order] = previous ? ['<', 'DESC'] : ['>', 'ASC'];
    return this.#one(
      "SELECT TOP (1) * FROM Messages WHERE status = 'pending' "
      + `AND id ${comparison} @anchor AND (@userId IS NULL OR user_id = @userId) ORDER BY id ${order}`,
      { anchor: [ID, anchor], userId: [ID, userId] });
  }

  async editOwnPendingMessage(uuid, userId, text) {
    return (await this.#write(
      "UPDATE Messages SET text = @text WHERE message_uuid = @uuid AND user_id = @userId AND status = 'pending'",
      { uuid: [TEXT, uuid], userId: [ID, userId], text: [TEXT, text] })) === 1;
  }

  async cancelOwnPendingMessage(uuid, userId) {
    return (await this.#write(
      "DELETE FROM Messages WHERE message_uuid = @uuid AND user_id = @userId AND status = 'pending'",
      { uuid: [TEXT, uuid], userId: [ID, userId] })) === 1;
  }

  // ---------------- Statistics ----------------
  async getUserStats(userId) {
    return toStats(await this.#one(`SELECT ${STATS_COLUMNS} FROM Messages WHERE user_id = @id`,
      { id: [ID, userId] }));
  }

  async #count(query) {
    return Number((await this.#one(query)).total ?? 0);
  }

  async getDailySummary() {
    return {
      total_users: await this.#count('SELECT COUNT(*) AS total FROM Users'),
      new_users_today: await this.#count(
        'SELECT COUNT(*) AS total FROM Users WHERE CAST(joined_at AS DATE) = CAST(GETDATE() AS DATE)'),
      ...toStats(await this.#one(`SELECT ${STATS_COLUMNS} FROM Messages`)),
    };
  }

  async getAdminPanelSummary() {
    return {
      total_users: await this.#count('SELECT COUNT(*) AS total FROM Users'),
      ...toStats(await this.#one(`SELECT ${STATS_COLUMNS} FROM Messages`)),
      total_banned: await this.#count('SELECT COUNT(*) AS total FROM BannedUsers'),
      online_admins: await this.#count('SELECT COUNT(*) AS total FROM OnlineAdmins'),
    };
  }

  async getAllMessageTimestamps() {
    const rows = await this.#read('SELECT created_at FROM Messages WHERE created_at IS NOT NULL');
    return rows.map((row) => row.created_at);
  }

  // ---------------- Queue and broadcast ----------------
  clearQueue() {
    return this.#write("DELETE FROM Messages WHERE status = 'pending'");
  }

  async getAllUserIds() {
    return (await this.#read('SELECT user_id FROM Users')).map((row) => row.user_id);
  }

  // ---------------- Banned users ----------------
  addBannedUser(userId) {
    return this.#transaction(async (run) => {
      const params = { id: [ID, userId] };
      const found = await run('SELECT 1 AS found FROM BannedUsers WHERE user_id = @id', params);
      if (found.recordset.length) return false;
      await run('INSERT INTO BannedUsers (user_id) VALUES (@id)', params);
      return true;
    });
  }

  async removeBannedUser(userId) {
    return (await this.#write('DELETE FROM BannedUsers WHERE user_id = @id', { id: [ID, userId] })) > 0;
  }

  async isBanned(userId) {
    return (await this.#one('SELECT 1 AS found FROM BannedUsers WHERE user_id = @id',
      { id: [ID, userId] })) !== null;
  }

  // ---------------- Online admins ----------------
  async addAdmin(user) {
    await this.#write(`
      IF EXISTS (SELECT 1 FROM OnlineAdmins WHERE user_id = @id)
        UPDATE OnlineAdmins SET username = @username, first_name = @firstName,
          login_time = GETDATE(), last_seen_at = GETDATE() WHERE user_id = @id
      ELSE
        INSERT INTO OnlineAdmins (user_id, username, first_name, last_seen_at)
        VALUES (@id, @username, @firstName, GETDATE())`,
    { id: [ID, user.id], username: [TEXT, user.username || null], firstName: [TEXT, user.first_name || null] });
  }

  async touchAdminActivity(userId) {
    await this.#write('UPDATE OnlineAdmins SET last_seen_at = GETDATE() WHERE user_id = @id', { id: [ID, userId] });
  }

  async removeAdmin(userId) {
    return (await this.#write('DELETE FROM OnlineAdmins WHERE user_id = @id', { id: [ID, userId] })) > 0;
  }

  async getAdmins() {
    const rows = await this.#read(
      'SELECT user_id FROM OnlineAdmins WHERE last_seen_at >= DATEADD(MINUTE, @minutes, GETDATE())',
      { minutes: [INT, -Database.ACTIVE_ADMIN_WINDOW_MINUTES] });
    return rows.map((row) => row.user_id);
  }

  getAdminsFull() {
    return this.#read('SELECT user_id, username, first_name, login_time, last_seen_at '
      + 'FROM OnlineAdmins ORDER BY last_seen_at DESC');
  }

  // ---------------- Audit log ----------------
  async logAdminAction({ adminUserId, action, targetUserId = null, messageUuid = null, details = null }) {
    await this.#write(
      'INSERT INTO AdminAuditLogs (admin_user_id, action, target_user_id, message_uuid, details) '
      + 'VALUES (@admin, @action, @target, @uuid, @details)',
      {
        admin: [ID, adminUserId], action: [TEXT, action], target: [ID, targetUserId],
        uuid: [TEXT, messageUuid], details: [TEXT, details],
      });
  }

  getRecentAuditLogs(limit = 50) {
    return this.#read(
      'SELECT TOP (@limit) admin_user_id, action, target_user_id, message_uuid, details, created_at '
      + 'FROM AdminAuditLogs ORDER BY id DESC',
      { limit: [INT, clamp(limit, 200)] });
  }
}

export const db = new Database();
