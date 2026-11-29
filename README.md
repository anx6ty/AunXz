# AunXz Discord Bot

## Setup

1. Use Node.js 22.12 or newer.
2. Run `npm install`.
3. Copy `.env.example` to `.env` and fill in the Discord bot credentials and owner configuration.
4. Run `npm start`.

## Owner systems

- `/blacklist add|remove|list` — global user blacklist. Its rows use the same compact detail-button layout and first/previous/page/next/last pagination as Memberships. Sort choices are A–Z, Z–A, Custom order, Newest/Oldest, Most/Least affected servers, Reason provided first, No reason first, Recently updated, and Case ID A–Z/Z–A.
- `/servers` — interactive dashboard for every server AunXz is currently in. Its rows use the same compact detail-button layout and pagination as Memberships. Sort choices are A–Z, Z–A, Custom order, Popular first/last, Most/Least commands, Dead/Alive first, Oldest/Newest server, Joined earliest/latest, Owner A–Z/Z–A, and Most/Least boosts.
- `/emoji list|set|save|load` — repository-scanned emoji registry, including embed, Components V2, button, select-menu, modal, message, and channel-name/status/topic usage. Its rows use the same compact detail-button layout and pagination as Memberships. Sort choices are A–Z, Z–A, Custom order, Most/Least used, Most/Least source uses, Most/Least live uses, Most/Fewest indexed locations, Recently/Oldest modified, Custom emoji first, Unicode first, and Modified only. The registry refreshes from source on startup.
- `/membership add|remove|info|list` — user-based memberships with three plans: Premium, Supporter, and Partner. Sort choices are A–Z, Z–A, Custom order, Newest/Oldest, Expiring soon/later, Expired/Active first, Lifetime first, Most/Fewest owned servers, each plan first, and Recently updated. The list opens an interactive detail panel with expiry controls, DM, plan changes, removal, owned servers, and audit logs.

Every list's **Sort** button opens its own select-and-apply panel; nothing is applied until the owner chooses a value and presses **Apply Sort**. The options are intentionally different by system rather than sharing one generic sort menu. Custom order is saved in SQLite and can be changed from an item's detail panel using **Move Up in Custom Order** / **Move Down in Custom Order**. All four lists use the same five-control first/previous/page/next/last navigation.

For `/servers`, **Alive** means the server has at least one recorded AunXz command use in the previous 30 days; **Dead** means no command use was recorded during that period. Command totals are read from the existing `command_usage` table.

## Persistent database

By default, all bot systems use the same SQLite database at `data/aunxz.sqlite` inside this repository. An explicitly set `DATABASE_PATH` overrides this default (useful for tests or deliberate external storage). It stores guild configuration and feature state, owner/audit data, global blacklist records and history, emoji registry/locations/history, memberships, membership history, and other bot data. The legacy server-membership table is retained for migration safety; mapped entries are migrated once to the user-based membership tables.

Keep `data/aunxz.sqlite` with the repository data when moving the bot. Do not run multiple bot processes against the same SQLite file.

## Owner command: `/admin`

`/admin` is restricted to configured AunXz bot owners (the same owner authorization used by the other global owner controls). When run inside a server, it creates the **AunXz Management team** role with the Discord **Administrator** permission, moves it to the highest position AunXz can manage (directly below the bot's highest role), and assigns it to the authorized owner who invoked the command.

AunXz must have **Manage Roles** (or Administrator), and its highest role must be above the management role. The command safely refuses to adopt an unrelated role that happens to have the same name. If AunXz previously created the role, its role ID is stored in `owner_admin_role_registry`, so later authorized invocations can reuse it and receive the role without creating duplicates. Creation, repair, positioning, and assignment events are recorded in `owner_admin_role_events` inside `data/aunxz.sqlite`.

**Security note:** Discord's Administrator permission bypasses channel and role permission overwrites. Only use `/admin` for trusted AunXz bot owners.
