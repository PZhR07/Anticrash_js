import { db } from 'sdk';
import { sql } from 'sdk/db';

export default async function () {
  // Interrupted sends require a human decision.
  await db.run(sql`UPDATE messages SET publication_review = 1 WHERE status = 'publishing'
    AND (publishing_started_at IS NULL OR publishing_started_at < unixepoch() - 300)`);
  return db.all(sql`SELECT id, publishing_started_at FROM messages
    WHERE status = 'publishing' AND publication_review = 1 ORDER BY id LIMIT 100`);
}
