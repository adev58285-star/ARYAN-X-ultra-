# ARYAN-X-ULTRA session persistence

The bot supports two `SESSION_ID` formats:

- New remote handle: `ARYAN-X:~HANDLE` (4–20 letters/digits).
- Legacy inline session: `Aryan-x:~BASE64_DATA` (Base64 JSON or gzip-compressed Base64 JSON).

The prefixes are case-sensitive because they select different restoration paths. Do not convert one prefix into the other.

## Heroku

Heroku dyno filesystems are temporary. The local `database/` folder and SQLite backup are useful for recovery during a running dyno, but they are not durable across dyno replacement.

For durable WhatsApp auth recovery:

1. Attach a Heroku Postgres add-on to the app. Heroku supplies `DATABASE_URL` automatically.
2. Alternatively, configure `MONGODB_URI` to a reachable MongoDB database.
3. Keep exactly one active bot process for a given WhatsApp session. Do not run the same `SESSION_ID` concurrently in two dynos or in Heroku and a panel.
4. Keep the default `web: node index.js` process type, or use `npm start`.
5. Check startup logs for `[HEROKU STORAGE] Durable remote database is available`.
6. Check logs for `[AUTH PERSISTENCE] Session snapshot saved to the configured remote mirror` after session restoration.

If neither Postgres nor MongoDB is available, the bot warns that the session may be lost after a dyno replacement. A Heroku local SQLite backup does not solve ephemeral filesystem loss.

## Pterodactyl / hosting panel

The panel/container filesystem normally persists across ordinary process restarts, but it may be erased when the server is reinstalled or its volume is replaced.

Use a persistent directory for SQLite:

```env
ARYAN_DB_DIR=/home/container/database
```

The bot stores its primary SQLite database and backup in that directory by default. Ensure the panel's server volume includes `/home/container/database` and that the Node process can write to it.

If your panel provides a separate persistent mount, point `ARYAN_DB_DIR` to that mounted path instead.

Use Node.js 20 and start the bot with:

```bash
npm start
```

The `.restart` command and normal `SIGTERM`/`SIGINT` stops use the graceful shutdown path so SQLite and configured remote auth mirrors can flush before exit.

## Shared database safety

When multiple bot deployments share the same Postgres or MongoDB instance, give each deployment a unique `SESSION_ID` or set a unique `PN`/`TEDDY_PN`/`BOT_ID`. Never run two active processes against the same WhatsApp session at once.
