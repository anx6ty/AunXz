# AunXz — Membership, Global Blacklist, Servers Dashboard & Emoji Registry Upgrade

This upgrade replaces and unifies AunXz's existing membership (`/ms`), global/guild blacklist (`/bl`, `/blacklist`), join-log server controls, and emoji registry (`/emoji`, `/em`) implementations with four cohesive, owner-authorized Discord Components V2 systems backed by transactional SQLite persistence and idempotent migrations. All unrelated AunXz moderation, leveling, ticketing, VoiceMaster, logging, Nexora, embed builder, and template features remain intact.

---

## User Review & Critical Decisions

> [!IMPORTANT]
> The plan reflects your confirmed choices from Phase 1 and the direct audit of the AunXz repository. Please review the migration notes below before proceeding.

- **Confirmed — AunXz Codebase Only**: Upgrades will be applied directly to the AunXz Discord.js Node.js codebase (`discord.js` v14 + `better-sqlite3` + `node --test`), keeping its single-bundle runtime, existing command loader, prefix/slash parity, and test harness intact without adding a separate web app or second bot architecture.
- **Confirmed — Existing Database & Idempotent Migrations**: Existing SQLite records (`memberships`, `owner_config.blacklistedGuildOwnerIds`, `emoji_overrides`, `emoji_snapshots`, and `embed_texts`) will be backed up prior to migration and upgraded in place via transactional `ALTER TABLE` / `CREATE TABLE IF NOT EXISTS` migrations.
- **Confirmed — Real Existing Entitlements Only**: AunXz currently grants one server-level membership benefit in production—bypassing the per-user command cooldown (`consumeCommandCooldown`). Configurable plans (`Premium`, `Supporter`, `Partner`) will bind to that real entitlement without inventing phantom premium features, and the UI will report active entitlements accurately.
- **Confirmed — Default Expiry Reminders**: Automatic 7-day and 1-day expiry reminder DMs to server owners are enabled by default, persisted with reminder-sent flags so restarts never cause duplicate DMs.
- **Migration Note — Replacing `/ms`, `/bl`, and Legacy `/blacklist`**: To prevent competing commands under the same name, `/ms` is replaced by `/membership`, `/bl` and the legacy per-guild `/blacklist` command are replaced by the centralized global `/blacklist` command (with any legacy per-guild `cfg.blacklist` entries preserved or surfaced cleanly without colliding on `/blacklist`), and `/servers` absorbs and replaces the ad-hoc join-log server action buttons (`owner:guild`, `owner:leave`, `owner:invite`, `owner:info`) so leave actions always require confirmation.
- **Configuration Note — Support URL**: AunXz does not currently define a support server invite URL in its configuration. The blocked-server response will read a real URL from `owner_config` / `SUPPORT_URL` and render the `AunXz Support` link button only when a valid `https://` URL is configured (omitting the button rather than inventing a fake invite link).

---

## 1. Overview & Core Concept

- **What It Does**:
  1. **Guild Membership System (`/membership`)**: Server-level, owner-managed plans (`Premium`, `Supporter`, `Partner`) supporting `7d`, `30d`, `1y`, `lifetime`, and validated `custom-days` (1–3650), plus extending, plan switching, optional owner DM notifications, 7-day/1-day expiry reminder scheduling, idempotent expiration, and full chronological audit history.
  2. **Global Blacklist System (`/blacklist`)**: Bot-wide owner-managed restriction targeting server owners (`guild.ownerId`). Blocks all normal AunXz commands and relevant event-driven features in guilds owned by a blacklisted user (plus DM command checks), tracks affected servers, supports editing reasons, DMing users, fetching real invites (when permitted), and keeps full audit history.
  3. **Owner Server Dashboard (`/servers`)**: Ephemeral interactive control panel listing every guild AunXz serves with live search, sorting, pagination, active membership badges (`💎`), a 10-section Server Info inspector (Overview, Members, Channels, Roles, Boosts, Emojis, Security, Bot Permissions, AunXz Activity, Membership), Owner Info card, confirmed Leave flow, Notice DM modal, real AunXz Configuration viewer, and direct hooks into the shared Membership and Blacklist services.
  4. **Project-Wide Emoji Registry (`/emoji`)**: Automated AST-aware repository scan inventorying every AunXz-owned Unicode and custom Discord emoji across embeds, Components V2 text, buttons, select menus, modals, logs, and command responses; replaces hard-coded runtime literals with centralized registry lookups; supports live search, location filtering, sorting, live preview, modal editing, reset confirmation, and versioned ZIP manifest export (`/emoji save`) and validated preview-before-apply import (`/emoji load`).
- **Target Audience / Persona**: Bot owners (`OWNER_IDS` / `OWNER_ID` / co-owners via AunXz's `ownertools.isOwner` service) administering the bot privately, plus regular guild members who receive clean branded notices when a server is blocked by a global blacklist.
- **Key Value**: Eliminates fragmented legacy panels, unconfirmed destructive actions (like instant server leave), silent blacklist drops, and partial emoji tracking—replacing them with one consistent, owner-verified Components V2 control plane.

---

## 2. User Experience & Visual Design

- **Key User Flows**:
  - **Ephemeral Owner Control Panels**: Every `/membership`, `/blacklist`, `/servers`, and `/emoji` panel uses Discord Components V2 (`MessageFlags.IsComponentsV2`) inside `ContainerBuilder` cards with `TextDisplayBuilder`, `SectionBuilder` + `ThumbnailBuilder`, real `SeparatorBuilder` dividers, `StringSelectMenuBuilder`, and `ActionRowBuilder` (max 5 buttons per row, max 40 components per message). All owner panels default to `MessageFlags.Ephemeral` and verify the invoking owner's ID against the panel session owner on every button, select, and modal submission.
  - **Membership Flow**: `/membership add` validates snowflake IDs, plan, and duration (opening a modal only if `custom-days` or free-form note input is needed via panel), persists atomically, optionally DMs the server owner, and renders an ephemeral confirmation container with a `View Membership` button. `/membership list` provides live Search (by guild name, ID, or plan), Sort (`newest`, `oldest`, `A–Z`, `Z–A`), Refresh, Close, and pagination, opening a Membership Detail card with `Extend`, `Change Plan`, `Remove` (with explicit confirmation), `History`, and `Back`.
  - **Global Blacklist Flow**: `/blacklist add|remove|list` accepts a user mention or raw snowflake ID, resolves user metadata safely without failing if Discord cannot fetch the user, and displays affected server counts from live guild cache/fetch. Clicking a user opens the Blacklisted User Detail card with `Remove`, `Edit Reason` (modal), `DM User` (modal + honest delivery report), `Their Servers`, `Invite Links` (only generated/retrieved when bot permissions allow), `History`, and `Back`. Normal users interacting in a blacklisted owner's server receive a clean ephemeral Components V2 block notice (`⛔ AunXz is unavailable in this server` + case reference + `AunXz Support` link button if configured) without leaking internal owner notes.
  - **Servers Dashboard Flow**: `/servers` renders paginated servers with membership indicators (`💎`), a `String Select` to open any server, Search/Sort (`newest joined`, `oldest joined`, `largest member count`, `A–Z`, `Z–A`)/Refresh/Close controls. Selecting a server shows its Control Panel (`Leave` -> 2-step confirmation with exact name/ID; `Server Info` -> 10-category select menu displaying only genuinely available metrics or `Unavailable`; `Invite`; `Owner Info`; `Blacklist Owner` -> confirmation + reason modal via shared Blacklist service; `Add Membership` or `Manage Membership` / `Remove Membership` via shared Membership service; `Send Notice` -> length-limited modal + delivery report; `View Configuration` -> real non-secret guild config; `Back`).
  - **Emoji Registry Flow**: `/emoji list` shows every scanned and registered emoji with its complete usage-location index (e.g., `Embed title • /setup completion`, `Button emoji • /setup > Finish`), filterable by location type (`All Uses`, `Embed Title`, `Embed Description`, `Embed Footer`, `Fields`, `Buttons`, `Select Menus`, `Modals`, `Components V2`, `Other`), searchable, and sortable (`A–Z`, `Z–A`, `most-used`, `recently modified`, `modified-only`). Selecting an entry opens Emoji Details with `Change` (modal with strict Unicode/custom validation), `Reset` (confirmation), `Preview` (text + component rendering), `Copy Key`, and `Back`. `/emoji save` exports a checksummed ZIP archive containing a versioned manifest; `/emoji load` parses and validates the attachment safely, displays an `EMOJI IMPORT PREVIEW` (Added / Changed / Skipped counts and keys), and applies changes only upon `Confirm Import`.
- **Visual Identity & Theme**:
  - Preserves AunXz's existing accent color palette (`THEME`, `OK`, `WARN`, `DANGER`), Discord markdown hierarchy (`##` headers, `-#` secondary metadata lines, `<t:UNIX:R>` / `<t:UNIX:F>` / `<t:UNIX:D>` timestamps), and native Components V2 rendering via AunXz's existing renderer rather than a parallel UI layer.
  - Strictly enforces Discord component constraints (button label limits, <=5 buttons per row, valid emoji payloads separated from text payloads, safe truncation with ellipsis, and unique namespaced custom IDs).

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Preserve AunXz's Single-Bundle & Sync Tooling Pattern**
  - *Chosen Approach*: Implement clean internal services (Membership, Blacklist, Servers, Emoji Scanner/Registry, Owner Auth/Session Guard, ZIP Codec) and wire them directly into AunXz's module registry, command loader, and `tools/sync-bundle.js` workflow while maintaining `node --test` compatibility.
  - *Why*: Matches AunXz's existing runtime (`node index.js`), preserves all existing commands and tests, and avoids introducing a competing architecture or build step.
  - *Alternatives Considered*: Rewriting the entire 14k-line bot into TypeScript and multiple separate entry points; rejected because it risks breaking unrelated AunXz features and violates the replacement/integration brief.

- **Decision 2 — Centralized Entitlement & Blacklist Enforcement**
  - *Chosen Approach*: Replace scattered `db.membership()` and `isGlobalBlacklistedGuild()` checks with a centralized `MembershipService` (handling plans, expiry lifecycle, cooldown bypass, and audit history) and `BlacklistService` (enforcing owner-level blocks across slash commands, prefix commands, DM context checks, message components, and relevant passive guild events like auto-responders/levels/AI replies).
  - *Why*: Guarantees consistent enforcement, prevents expiry drift or double reminders across bot restarts, and ensures `/servers` actions call the exact same transactional services as `/membership` and `/blacklist`.
  - *Alternatives Considered*: Leaving separate handlers in `commands.js`, `index.js`, and `ownertools.js`; rejected because duplicated paths inevitably diverge.

- **Decision 3 — AST-Aware Repository Emoji Scanner + Explicit Dynamic Metadata**
  - *Chosen Approach*: Build a deterministic JavaScript AST/token scanner (using Node's parser/tokenizer or lightweight JS AST walk + Unicode `\p{Extended_Pictographic}` / custom `<a?:name:id>` extraction) over all AunXz runtime source modules (excluding dependencies, backups, and test fixtures) to map every emoji occurrence to its exact command/component/property location, then replace hard-coded literals with `ui.emoji(key)` and `ui.componentEmoji(key)` lookups plus runtime validation checks.
  - *Why*: Ensures 100% project-wide coverage—not just a static dictionary—while cleanly separating static source occurrence counts from live runtime usage counts and rejecting invalid component emojis before Discord rejects an API payload.
  - *Alternatives Considered*: Keeping the old `embed_texts` runtime-only discovery; rejected because it misses buttons, select menus, modals, and commands that haven't been triggered yet.

- **Decision 4 — Pure-Node Checksummed ZIP Export/Import (Zero Native Risk)**
  - *Chosen Approach*: Implement a strict, dependency-free ZIP reader/writer using Node's built-in `zlib` and `crypto` (SHA-256 manifest checksums, path traversal rejection, file-size and entry-count caps) for `/emoji save` and `/emoji load`.
  - *Why*: Safe against zip-slip / archive bombs, requires no external binaries or paid services, and validates every record before showing the interactive import preview.
  - *Alternatives Considered*: Relying on shell `zip`/`unzip` binaries or external archive dependencies; rejected for portability and security hardening.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

- **Architecture & Component Diagram**:

```
┌───────────────────────────────────────────────────────────────────────────┐
│                         Discord Gateway & REST                            │
│   Slash Commands │ Prefix Commands │ Message Events │ Component/Modals    │
└────────┬──────────────────┬──────────────────┬──────────────────┬─────────┘
         │                  │                  │                  │
         ▼                  ▼                  ▼                  ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                   Central Guards & Interaction Router                     │
│  • OwnerAuth (isOwner + panel session ownerId + target validation)        │
│  • GlobalBlacklistGuard (guild.ownerId check + DM/context handling)       │
│  • MembershipGuard (centralized cooldown bypass & active status)          │
│  • V2Renderer (Components V2 Containers, Sections, Separators, Rows)      │
└───────┬───────────────────┬───────────────────┬──────────────────┬────────┘
        │                   │                   │                  │
        ▼                   ▼                   ▼                  ▼
┌───────────────┐  ┌─────────────────┐  ┌───────────────┐  ┌────────────────┐
│ MembershipSvc │  │  BlacklistSvc   │  │  ServersCtrl  │  │ EmojiRegistry  │
│ • Plans/Days  │  │ • Owner Lookup  │  │ • Live Cache  │  │ • Repo Scanner │
│ • Tx Lifecycle│  │ • Guild Match   │  │ • 10 Info Tabs│  │ • Key Lookup   │
│ • 7d/1d Jobs  │  │ • Safe Invites  │  │ • Confirmations│ │ • Runtime Track│
│ • History Log │  │ • Audit History │  │ • Shared Hooks│  │ • ZIP Save/Load│
└───────┬───────┘  └────────┬────────┘  └───────┬───────┘  └───────┬────────┘
        │                   │                   │                  │
        └───────────────────┴─────────┬─────────┴──────────────────┘
                                      ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                   SQLite Persistence & Backup Layer                       │
│  • memberships & membership_history   • global_blacklist & bl_history     │
│  • emoji_registry, emoji_locations, emoji_usage   • owner_audit           │
│  • Idempotent schema migrations (preserving existing AunXz tables/data)   │
└───────────────────────────────────────────────────────────────────────────┘
```

- **Data Model & State (SQLite Migrations)**:
  - **Backup & Idempotency**: Before altering existing tables, run an automated SQLite backup snapshot in the database directory; migrate using `CREATE TABLE IF NOT EXISTS`, `addColumn()`, and transactional backfill so existing rows are preserved and restarts are safe.
  - **Membership Tables**:
    - `memberships`: `guildId` (PK), `guildName`, `plan` (`Premium` | `Supporter` | `Partner` | configurable), `status` (`active` | `expired` | `removed`), `isLifetime` (0/1), `startedAt`, `expiresAt` (nullable for lifetime), `note`, `addedBy`, `updatedBy`, `reminder7dSentAt`, `reminder1dSentAt`, `createdAt`, `updatedAt`. Migrates existing `memberships` rows cleanly (setting `startedAt = createdAt`, `status` from `expiresAt > now`, preserving `plan`, `note`, and `expiresAt`).
    - `membership_history`: `id` (PK), `guildId`, `guildName`, `action` (`added` | `extended` | `plan_changed` | `removed` | `expired` | `reminder_7d` | `reminder_1d`), `plan`, `durationLabel`, `expiresAt`, `actorId`, `note`, `details`, `createdAt`.
  - **Global Blacklist Tables**:
    - `global_blacklist`: `userId` (PK), `lastKnownUsername`, `caseId`, `reason`, `active` (0/1), `addedBy`, `addedAt`, `removedBy`, `removedAt`, `updatedAt`. Migrates all existing IDs from `owner_config.blacklistedGuildOwnerIds` into active records with generated `caseId`s.
    - `global_blacklist_history`: `id` (PK), `userId`, `caseId`, `action` (`added` | `reason_updated` | `removed` | `dm_sent` | `dm_failed`), `reason`, `actorId`, `details`, `createdAt`.
  - **Emoji Registry Tables**:
    - `emoji_registry`: `key` (PK), `name`, `defaultValue`, `currentValue`, `emojiType` (`unicode` | `custom`), `customName`, `customId`, `animated` (0/1), `staticCount`, `runtimeCount`, `lastEditorId`, `updatedAt`. Migrates existing `emoji_overrides` into `currentValue` without ever overwriting owner customizations on startup sync.
    - `emoji_locations`: `id` (PK), `emojiKey`, `locationType` (`embed_title` | `embed_description` | `embed_footer` | `embed_field` | `button` | `select_option` | `modal` | `components_v2` | `message_content` | `other`), `ownerLabel`, `propertyPath`, `occurrences`.
    - `emoji_history` (or `owner_audit` entries): tracks emoji edits, resets, and ZIP imports with actor and timestamp.

- **Interactive Component & State Mapping**:
  - **Session & Auth State**: Interactive panels store lightweight state keyed by short session tokens (`panel:<domain>:<token>`) with `ownerUserId`, active `search` query, `sort` mode, `filter`, `page`, and `selectedId`. Every interaction validates `isOwner(interaction.user.id)` AND `session.ownerUserId === interaction.user.id`, returning clean ephemeral error containers if unauthorized or expired.
  - **Namespaced Custom IDs**:
    - Membership: `axms:list:<token>:<action>`, `axms:detail:<token>:<guildId>:<action>`, `axms:modal:<token>:<action>`
    - Blacklist: `axbl:list:<token>:<action>`, `axbl:detail:<token>:<userId>:<action>`, `axbl:modal:<token>:<action>`
    - Servers: `axsrv:list:<token>:<action>`, `axsrv:panel:<token>:<guildId>:<action>`, `axsrv:info:<token>:<guildId>`, `axsrv:modal:<token>:<guildId>:<action>`
    - Emoji: `axem:list:<token>:<action>`, `axem:detail:<token>:<key>:<action>`, `axem:import:<token>:<action>`, `axem:modal:<token>:<key>:<action>`
  - **Lifecycle & Background Jobs**:
    - Startup & periodic scheduler (`60s` interval, unref'd, restart-safe) checks active non-lifetime memberships: sends at most one 7-day reminder DM (when `0 < remaining <= 7d` and `reminder7dSentAt IS NULL`), one 1-day reminder DM (when `0 < remaining <= 24h` and `reminder1dSentAt IS NULL`), and atomically transitions expired memberships (`status = 'expired'`) while logging `expired` history and revoking only the membership entitlement.
    - Startup validation runs the Emoji Registry sync & integrity check (verifying every key resolves, validating all component emoji values, and flagging any unregistered runtime emoji literals).

- **Verification & Acceptance Plan**:
  - Run `node --check index.js` and existing `node --test test/*.test.js` to confirm zero regressions to unrelated AunXz systems (`embedsystem`, `nexora`, `template`).
  - Add dedicated automated behavior test suites (`node:test` + `node:sqlite`) covering: Membership permissions, ID/plan/duration validation, active vs. expired extension, lifetime handling, removal preserving history, idempotent 7d/1d reminders & expiry across simulated restarts; Global Blacklist permissions, duplicate handling, guild-owner blocking across slash/prefix/event flows, unaffected non-blacklisted guilds, removal restoring access with history preserved, failed Discord API user/DM resilience; `/servers` owner-only panel guard, real guild filtering/sorting/pagination, server info availability states, 2-step Leave confirmation, shared Blacklist/Membership calls, missing-permission invite handling; and Emoji repository scan coverage across all UI property types, key resolution, runtime update propagation, restart persistence of overrides, strict Unicode/custom component validation, and ZIP export/preview/confirm import restore.
