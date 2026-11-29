# AunXz Discord Bot

## Setup

1. Use Node.js 22.12 or newer.
2. Run `npm install`.
3. Copy `.env.example` to `.env` and fill in the Discord bot credentials and owner configuration.
4. Run `npm start`.

## Owner systems

- `/blacklist add|remove|list` — global user blacklist. Blacklisted owners are blocked across the AunXz servers they own.
- `/servers` — interactive dashboard for every server AunXz is currently in.
- `/emoji list|set|save|load` — repository-scanned emoji registry, including embed, Components V2, button, select-menu, modal, message, and channel-name/status/topic usage. The registry refreshes from source on startup.
- `/membership add|remove|info|list` — user-based memberships with three plans: Premium, Supporter, and Partner. The list opens an interactive detail panel with expiry controls, DM, plan changes, removal, owned servers, and audit logs.

## Persistent database

By default, all bot systems use the same SQLite database at `data/aunxz.sqlite` inside this repository. An explicitly set `DATABASE_PATH` overrides this default (useful for tests or deliberate external storage). It stores guild configuration and feature state, owner/audit data, global blacklist records and history, emoji registry/locations/history, memberships, membership history, and other bot data. The legacy server-membership table is retained for migration safety; mapped entries are migrated once to the user-based membership tables.

Keep `data/aunxz.sqlite` with the repository data when moving the bot. Do not run multiple bot processes against the same SQLite file.
