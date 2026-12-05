# AunXz Security System

Plain CommonJS / discord.js v14 / better-sqlite3, integrated into the existing bundle (`index.js`).
All new code lives in `security/`; the bundle only gets a 7-line hook (loader fallback, `install`, `attach`, interaction + autocomplete routing, and a guard that stops the *legacy* `antinukeStrike` from double-punishing once the new engine is ON for a guild).

## Commands (registered globally; total is now 100/100 — Discord's maximum, so no headroom is left)

| Command | Purpose |
| --- | --- |
| `/security dashboard · health · stats · logs · incidents · history · case · test · lockdown · presets · recovery` | Central control centre |
| `/security whitelist add · remove · list · check · reset` | Per-module trust (scopes: antinuke, automod, raid, verification, other), temporary entries |
| `/security backup create · list · restore · delete` | Config snapshots, restore preview, auto pre-restore backup |
| `/antinuke setup · status · configure · logs` | 106 protection events, paginated dashboard (**replaces** the old `/antinuke`; old limits can be imported with one button) |
| `/automod setup · status · configure · whitelist` | 68 filters (**replaces** the old `/automod` stub) |
| `/raidprotection setup · status` | 10 raid modules + response/recovery |
| `/verification setup · status` | Button / text-CAPTCHA / question verification |

Kept untouched: `/whitelist` (legacy antinuke whitelist — still honoured by the new engine), `/antilink`, `/antispam`, `/antiraid`, `/antibot`, `/antialt`, `/antiwebhook`, every non-security command.

## Deploy

1. Copy `security/`, the patched `index.js`, `test/_securityMock.js`, `test/security-*.test.js`, `.env.example` and this file into the repo (the bundle's `tools/sync-bundle.js` is unaffected).
2. `npm install` (no new dependencies) → `npm test`.
3. Developer Portal → Bot → enable **Server Members** and **Message Content** privileged intents (the code already requests all other intents it needs).
4. Invite/keep the bot with: View Audit Log, Manage Roles, Manage Channels, Manage Server, Kick/Ban/Moderate Members, Manage Messages, Manage Webhooks, Send Messages, Embed Links (Administrator is simplest). **Drag the AunXz role above every staff/admin role.**
5. `node index.js` — commands register on startup (set `GUILD_ID` for instant guild-only registration while testing). Tables are created/migrated automatically (`sec_*`, versioned in `sec_migrations`).
6. In Discord: `/security health` → `/security presets` (preview, then apply) → `/antinuke setup` → set log channels in *Advanced Settings* → `/security whitelist add` for your real admins → `/security test` to rehearse alerts without punishing anyone.
7. Optional: `SEC_EMOJI_ENABLED` / `SEC_EMOJI_DISABLED` env vars for custom emoji (`<:enabled:ID>`).

Rollback: remove `security/`, then revert the 7 marked edits in `index.js` (loader fallback, `securityMod` require/install/attach, router lines, `antinukeStrike` guard). Data tables are inert.

## Status report

**Implemented and tested with mocked Discord events (125 passing tests, `npm test`)**
- Antinuke: every one of the 98 gateway/audit events has a handler (table-driven test proves coverage); per-event enable/punishment/threshold/timeframe/exemptions/alerts; sliding-window counters; one punishment + one incident per action; owner/bot/whitelist exemptions; audit correlation with retries, caching, queueing, rate limiting, consumed entries, ambiguity and missing-permission handling (never punishes on an uncertain match); hierarchy failures reported; duplicate-event and duplicate-punishment protection; 8 heuristic detectors (high activity, multi-destructive, escalation, cross-resource, bot-add, bypass attempts, coordinated actors, compromised trusted account); risk score (signal only); deleted channel/role snapshots + recovery; simulation mode.
- Punishments: warn, timeout, kick, ban, strip dangerous roles, quarantine, lockdown (+ delete for AutoMod) — each exercised, plus dry-run / global test mode.
- AutoMod: all 68 filters have a detector with a positive sample and false-positive guards; anti-bypass normalisation (spacing, repeats, homoglyphs, fullwidth/math unicode, invisible characters, leet, punctuation separators, split messages) with whole-word matching; domain allow/block lists; look-alike/punycode/phishing heuristics that do **not** block merely unfamiliar domains; ghost-ping/mass-edit/mass-delete with audit disambiguation; impersonation of owner/admins/protected names; bounded-memory tracker.
- Raid: 10 detectors, account-age protection, auto-lockdown/slowmode/verification-level raise/quarantine/join restriction, notifications, automatic + manual recovery.
- Verification: join isolation, button/CAPTCHA/question, attempts, account-age + suspicious checks, expiry sweeps (also after restart), auto-configure + undo, panel posting.
- Lockdown: 3 levels, journaled changes, surgical restore (keeps conflicting third-party edits), serialised controls.
- Trust: scoped, temporary, role/user, legacy table honoured, no universal bypass.
- Dashboards: antinuke/automod/raid/verification/lockdown/trust/logs/stats/health/presets/recovery/timeline; Discord limits asserted for every screen (rows, options, ids, embed size); a click-through test presses every button/select on the main screens; permission checks verified.
- Persistence: versioned migrations, validated config, per-guild caches with invalidation, restart persistence.
- Backups with restore preview, presets with preview, health check, stats (24h/7d/30d/all with sparkline), activity timeline, incident buttons (view/user/evidence/reviewed/export).

**Partially implemented**
- Voice disconnect/move: Discord batches those audit entries; only fresh entries are attributable.
- Invite-raid: needs Manage Server; invite attribution limited to 5 lookups per 10 s per guild.
- Permission snapshots: role permissions are stored/restored; channel-overwrite snapshots are not.
- AntiSlurs ships no built-in slur list (admins supply words); profanity/insult lists are intentionally small.
- Verification "CAPTCHA" is a text code challenge (no image rendering).
- Recovery recreates channels/roles with settings; messages, role members and overwrites that referenced a deleted role cannot be restored (Discord limitation).
- Webhook-owner attribution needs Manage Webhooks.

**Blocked by Discord API limits**
- No actor in `guildIntegrationsUpdate`, `webhooksUpdate`, position cascades, or when Discord itself edits guild features: audit correlation only; otherwise reported as unattributed with no punishment.
- Stolen tokens / private account data cannot be detected; raid logic only uses observable patterns.

**Not implemented**
- Native Discord AutoMod rule sync (AunXz uses its own engine).
- Media/content scanning and external link-reputation lookups (only file names/extensions and your lists).

**Not performed**
- Live-server integration tests: no bot token or test guild is available in this environment. Run the checklist in the deploy section on a staging server.
- 26 tests in the repository's *pre-existing* suites (`nexora`, `template`, `embedsystem`) fail identically on the untouched upstream checkout; they are unrelated to this change.
