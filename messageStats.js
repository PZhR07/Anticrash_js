import { db } from 'sdk';
import { sql } from 'sdk/db';

export default async function () {
  const users = await db.get(sql`SELECT count(*) AS total FROM users`);
  const messages = await db.all(sql`SELECT status, count(*) AS total FROM messages GROUP BY status`);
  return { users: users?.total ?? 0, messages };
}
