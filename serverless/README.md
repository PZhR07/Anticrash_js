# AntiCrash Serverless

The deployable Telegram Serverless project is this directory. Runtime code is
under `tgcloud/`; it uses Telegram's built-in Bot API and SQLite SDK, not the
old polling process, SQL Server connection, filesystem, or environment variables.

## Deploy

Use a test bot first. `tgcloud push` replaces the deployed module set for the
linked bot, so do not link this project to a production bot until the preview
and migration have been reviewed.

```sh
npm.cmd ci
npm.cmd test
npm.cmd run login
npm.cmd run status
npm.cmd run deploy
npm.cmd run migrate
```

The bot must be an administrator of its destination group/channel and must
have permission to post. Configure the destination and register an administrator
using the authenticated CLI after deployment:

```sh
npm.cmd run run -- tasks/setSettings '{ groupId: -1001234567890 }'
npm.cmd run run -- tasks/bootstrapAdmin '{ userId: 123456789 }'
```

Only a project owner using the linked CLI should run `bootstrapAdmin`. The bot
does not accept an admin ID or password from chat. `/admin` and the other admin
commands are available to IDs already registered through that task. Admin
sessions expire after 30 minutes of inactivity; `/admin` starts a new session.

Optional report and daily-report destinations can be set with
`reviewChatId` and `dailyChatId`. Set either to `null` to disable its extra
destination. Otherwise, review alerts and daily reports go to recently active
registered administrators.

The configured schedules run publication recovery every five minutes and send
the daily summary at 06:00 UTC. Tasks run once and are not automatically retried.
Broadcasting is split into batches; a persistent delivery ledger prevents the
same task from intentionally delivering the same recipient twice. An uncertain
Telegram send is not automatically retried.

## Bot features

- Persistent nickname registration, anonymous or identified message submission,
  spam throttling, user statistics/history, and user-owned message edit/withdraw.
- Admin message queue with publish/reject/edit/reply actions, audit log, bans,
  health summary, bot enable/disable, text-based seven-day chart, and broadcast.
- Persistent reports, an unanswered-report queue (`/reports`), and a
  **Reply to reporter** action in the admin notification and queue.
- Review of uncertain publications; the recovery task never automatically
  republishes an uncertain message.

All conversational state is stored in the cloud database, not in memory or on a
local filesystem. Database schema changes still require the separate
`tgcloud migrate` step.

## Database backup

After deploying this package, create a Telegram document containing a snapshot
of every application table:

```powershell
npm.cmd run run -- tasks/exportDatabase '{ adminChatId: 123456789 }'
```

Use an enabled admin chat ID or a chat configured with `reviewChatId`. The task
sends a JSON file such as `anticrash-backup-2026-12-22T15-42-40Z.json` to that
chat. The file includes users, messages, reports, settings, bans, administrators,
audit logs, broadcasts, and broadcast deliveries. The export is intended for
inspection and offline backup; it is not an SQL database and must not be sent to
public channels.

## Existing SQL Server data

This deployment starts with a new cloud database. It does not automatically
copy records from the previous SQL Server bot. Back up the old database and
verify a separate export before importing any history; do not run the old
root-level scripts against production data as part of deployment.

## Security

The Telegram token is managed by the linked Telegram Serverless project; this
code does not contain a bot token. Never commit a local `.env`, SQL credentials,
database exports, or user-data files. The original repository history contains
legacy configuration/data files, so rotate any credentials that were real and
treat them as exposed. Removing files from the latest tree does not erase them
from Git history.
