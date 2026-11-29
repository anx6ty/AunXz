'use strict';

const crypto = require('node:crypto');
const { PermissionFlagsBits } = require('discord.js');
const v2ui = require('./v2ui');
const listSorting = require('./listSorting');

class GlobalBlacklistService {
  constructor(db, { emojiFn = null, componentEmojiFn = null, auditFn = null, ownerConfigGetter = null, isOwnerFn = null } = {}) {
    this.db = db;
    this.emojiFn = emojiFn || (key => require('./emojiRegistry').BUILTIN_EMOJI_DEFS.find(d => d.key === key)?.defaultValue || '');
    this.componentEmojiFn = componentEmojiFn || ((key, client) => require('./emojiScanner').toComponentEmojiPayload(this.em(key), client)?.payload || undefined);
    this.auditFn = auditFn;
    this.ownerConfigGetter = ownerConfigGetter;
    this.isOwnerFn = isOwnerFn || (() => false);
    this.activeCache = new Map();
    this.ensureSchema();
    this.migrateLegacy();
    this.reloadCache();
  }

  em(key) {
    try {
      return this.emojiFn ? this.emojiFn(key) : '';
    } catch {
      return '';
    }
  }

  compEm(key, client = null) {
    try {
      const v = this.componentEmojiFn ? this.componentEmojiFn(key, client) : undefined;
      return v || undefined;
    } catch {
      return undefined;
    }
  }

  ensureSchema() {
    listSorting.ensureCustomOrderSchema(this.db);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS global_blacklist (
        userId TEXT PRIMARY KEY,
        lastKnownUsername TEXT NOT NULL DEFAULT '',
        caseId TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT 'No reason provided',
        active INTEGER NOT NULL DEFAULT 1,
        addedBy TEXT,
        addedAt INTEGER NOT NULL DEFAULT 0,
        removedBy TEXT,
        removedAt INTEGER,
        updatedAt INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS global_blacklist_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        userId TEXT NOT NULL,
        caseId TEXT NOT NULL,
        action TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        actorId TEXT,
        details TEXT NOT NULL DEFAULT '',
        createdAt INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_gbl_history_user ON global_blacklist_history(userId, id DESC);
    `);
  }

  generateCaseId() {
    return 'BL-' + crypto.randomBytes(3).toString('hex').toUpperCase();
  }

  migrateLegacy() {
    let legacyIds = [];
    try {
      const cfg = this.ownerConfigGetter?.() || {};
      if (Array.isArray(cfg.blacklistedGuildOwnerIds)) {
        legacyIds = [...new Set(cfg.blacklistedGuildOwnerIds.map(x => String(x || '').trim()).filter(v2ui.isValidSnowflake))];
      }
    } catch { }
    if (!legacyIds.length) return;

    const getRow = this.db.prepare('SELECT userId FROM global_blacklist WHERE userId=?');
    const ins = this.db.prepare(`
      INSERT INTO global_blacklist (userId, lastKnownUsername, caseId, reason, active, addedBy, addedAt, updatedAt)
      VALUES (?, '', ?, 'Migrated from legacy global blacklist', 1, NULL, ?, ?)
    `);
    const insHist = this.db.prepare(`
      INSERT INTO global_blacklist_history (userId, caseId, action, reason, actorId, details, createdAt)
      VALUES (?, ?, 'added', 'Migrated from legacy global blacklist', NULL, 'Legacy /bl migration', ?)
    `);

    const now = Date.now();
    const tx = this.db.transaction(() => {
      for (const id of legacyIds) {
        if (!getRow.get(id)) {
          const caseId = this.generateCaseId();
          ins.run(id, caseId, now, now);
          insHist.run(id, caseId, now);
        }
      }
    });
    tx();
  }

  reloadCache() {
    this.activeCache.clear();
    const rows = this.db.prepare('SELECT * FROM global_blacklist WHERE active = 1').all();
    for (const r of rows) {
      this.activeCache.set(r.userId, r);
    }
  }

  async resolveUserMeta(client, userId) {
    const id = String(userId || '').trim();
    if (!client) return { id, username: '', avatarUrl: null, user: null };
    try {
      const cached = client.users?.cache?.get(id);
      const user = cached || await client.users?.fetch?.(id).catch(() => null);
      if (!user) return { id, username: '', avatarUrl: null, user: null };
      const username = user.tag && !String(user.tag).endsWith('#0') ? user.tag : (user.username || user.tag || '');
      const avatarUrl = typeof user.displayAvatarURL === 'function' ? user.displayAvatarURL({ size: 256 }) : null;
      return { id, username, avatarUrl, user };
    } catch {
      return { id, username: '', avatarUrl: null, user: null };
    }
  }

  getOwnedGuilds(client, userId) {
    if (!client?.guilds?.cache) return [];
    const target = String(userId || '').trim();
    return [...client.guilds.cache.values()].filter(g => String(g.ownerId) === target);
  }

  getActiveEntry(userId) {
    const id = String(userId || '').trim();
    return this.activeCache.get(id) || null;
  }

  isUserBlacklisted(userId) {
    return this.activeCache.has(String(userId || '').trim());
  }

  isGuildBlocked(guild) {
    if (!guild?.ownerId) return false;
    return this.activeCache.has(String(guild.ownerId));
  }

  getGuildBlockEntry(guild) {
    if (!guild?.ownerId) return null;
    return this.activeCache.get(String(guild.ownerId)) || null;
  }

  getEntry(userId) {
    return this.db.prepare('SELECT * FROM global_blacklist WHERE userId=?').get(String(userId || '').trim()) || null;
  }

  getHistory(userId, limit = 50) {
    return this.db.prepare('SELECT * FROM global_blacklist_history WHERE userId=? ORDER BY createdAt ASC, id ASC LIMIT ?')
      .all(String(userId || '').trim(), Math.max(1, Math.min(200, Number(limit) || 50)));
  }

  async add({ userId, reason = '', actorId = null, client = null } = {}) {
    const parsedId = v2ui.parseUserInputId(userId);
    if (!parsedId) {
      throw new Error('Invalid Discord user ID or mention. Provide a valid 17–20 digit user ID.');
    }
    const cleanReason = String(reason || '').trim().slice(0, 500);
    const meta = await this.resolveUserMeta(client, parsedId);
    const now = Date.now();

    let status = 'added';
    let entry = null;

    const tx = this.db.transaction(() => {
      const existing = this.db.prepare('SELECT * FROM global_blacklist WHERE userId=?').get(parsedId);
      if (existing && existing.active === 1) {
        if (cleanReason && cleanReason !== existing.reason) {
          this.db.prepare(`
            UPDATE global_blacklist
            SET reason = ?,
                lastKnownUsername = CASE WHEN ? <> '' THEN ? ELSE lastKnownUsername END,
                updatedAt = ?
            WHERE userId = ?
          `).run(cleanReason, meta.username, meta.username, now, parsedId);
          this.db.prepare(`
            INSERT INTO global_blacklist_history (userId, caseId, action, reason, actorId, details, createdAt)
            VALUES (?, ?, 'reason_updated', ?, ?, 'Duplicate add updated reason', ?)
          `).run(parsedId, existing.caseId, cleanReason, actorId ? String(actorId) : null, now);
          status = 'updated_reason';
        } else {
          if (meta.username && meta.username !== existing.lastKnownUsername) {
            this.db.prepare('UPDATE global_blacklist SET lastKnownUsername=? WHERE userId=?').run(meta.username, parsedId);
          }
          status = 'already_blacklisted';
        }
        entry = this.db.prepare('SELECT * FROM global_blacklist WHERE userId=?').get(parsedId);
        return;
      }

      const caseId = existing?.caseId || this.generateCaseId();
      const finalReason = cleanReason || 'No reason provided';

      this.db.prepare(`
        INSERT INTO global_blacklist (userId, lastKnownUsername, caseId, reason, active, addedBy, addedAt, removedBy, removedAt, updatedAt)
        VALUES (?, ?, ?, ?, 1, ?, ?, NULL, NULL, ?)
        ON CONFLICT(userId) DO UPDATE SET
          lastKnownUsername = CASE WHEN excluded.lastKnownUsername <> '' THEN excluded.lastKnownUsername ELSE global_blacklist.lastKnownUsername END,
          reason = excluded.reason,
          active = 1,
          addedBy = excluded.addedBy,
          addedAt = excluded.addedAt,
          removedBy = NULL,
          removedAt = NULL,
          updatedAt = excluded.updatedAt
      `).run(parsedId, meta.username, caseId, finalReason, actorId ? String(actorId) : null, now, now);

      this.db.prepare(`
        INSERT INTO global_blacklist_history (userId, caseId, action, reason, actorId, details, createdAt)
        VALUES (?, ?, 'added', ?, ?, ?, ?)
      `).run(parsedId, caseId, finalReason, actorId ? String(actorId) : null, existing ? 'Re-added to global blacklist' : 'Added to global blacklist', now);

      entry = this.db.prepare('SELECT * FROM global_blacklist WHERE userId=?').get(parsedId);
    });
    tx();
    this.reloadCache();

    const ownedGuilds = this.getOwnedGuilds(client, parsedId);
    this.auditFn?.({ userId: actorId, command: 'blacklist_add', args: `${parsedId} (${status}) ${entry?.reason || ''}` });

    return {
      status,
      alreadyBlacklisted: status === 'already_blacklisted',
      entry,
      ownedGuilds,
      displayName: entry?.lastKnownUsername || parsedId
    };
  }

  editReason({ userId, reason, actorId = null } = {}) {
    const id = v2ui.parseUserInputId(userId);
    if (!id) throw new Error('Invalid Discord user ID.');
    const cleanReason = String(reason || '').trim().slice(0, 500);
    if (!cleanReason) throw new Error('Reason cannot be empty.');
    const now = Date.now();

    let updated = null;
    const tx = this.db.transaction(() => {
      const existing = this.db.prepare('SELECT * FROM global_blacklist WHERE userId=? AND active=1').get(id);
      if (!existing) throw new Error(`User \`${id}\` is not currently blacklisted.`);
      this.db.prepare('UPDATE global_blacklist SET reason=?, updatedAt=? WHERE userId=?').run(cleanReason, now, id);
      this.db.prepare(`
        INSERT INTO global_blacklist_history (userId, caseId, action, reason, actorId, details, createdAt)
        VALUES (?, ?, 'reason_updated', ?, ?, 'Reason updated by owner', ?)
      `).run(id, existing.caseId, cleanReason, actorId ? String(actorId) : null, now);
      updated = this.db.prepare('SELECT * FROM global_blacklist WHERE userId=?').get(id);
    });
    tx();
    this.reloadCache();
    this.auditFn?.({ userId: actorId, command: 'blacklist_edit_reason', args: `${id}: ${cleanReason}` });
    return updated;
  }

  remove({ userId, actorId = null, reason = '' } = {}) {
    const id = v2ui.parseUserInputId(userId);
    if (!id) throw new Error('Invalid Discord user ID or mention.');
    const now = Date.now();
    const cleanReason = String(reason || '').trim().slice(0, 500);

    let removed = null;
    const tx = this.db.transaction(() => {
      const existing = this.db.prepare('SELECT * FROM global_blacklist WHERE userId=? AND active=1').get(id);
      if (!existing) {
        throw new Error(`User \`${id}\` is not currently on the AunXz blacklist.`);
      }
      this.db.prepare(`
        UPDATE global_blacklist
        SET active = 0, removedBy = ?, removedAt = ?, updatedAt = ?
        WHERE userId = ?
      `).run(actorId ? String(actorId) : null, now, now, id);

      this.db.prepare(`
        INSERT INTO global_blacklist_history (userId, caseId, action, reason, actorId, details, createdAt)
        VALUES (?, ?, 'removed', ?, ?, 'Removed from global blacklist', ?)
      `).run(id, existing.caseId, cleanReason || existing.reason, actorId ? String(actorId) : null, now);

      removed = this.db.prepare('SELECT * FROM global_blacklist WHERE userId=?').get(id);
    });
    tx();
    this.reloadCache();
    this.auditFn?.({ userId: actorId, command: 'blacklist_remove', args: id });
    return removed;
  }

  async dmUser({ client, userId, messageText, actorId = null } = {}) {
    const id = String(userId || '').trim();
    const text = String(messageText || '').trim().slice(0, 1500);
    if (!text) throw new Error('Message content cannot be empty.');
    const entry = this.getEntry(id);
    const caseId = entry?.caseId || 'BL-NOTICE';
    const now = Date.now();

    try {
      const meta = await this.resolveUserMeta(client, id);
      if (!meta.user) {
        throw new Error('Could not resolve user on Discord.');
      }
      await meta.user.send(v2ui.v2Payload({
        container: v2ui.noticeContainer({
          title: `${this.em('AUNXZ_BLOCKED')} Notice from AunXz`,
          body: text,
          note: `Reference: ${caseId}`,
          accentColor: v2ui.DEFAULT_COLORS.warning
        }),
        ephemeral: false
      }));
      this.db.prepare(`
        INSERT INTO global_blacklist_history (userId, caseId, action, reason, actorId, details, createdAt)
        VALUES (?, ?, 'dm_sent', '', ?, ?, ?)
      `).run(id, caseId, actorId ? String(actorId) : null, `DM delivered (${text.length} chars)`, now);
      this.auditFn?.({ userId: actorId, command: 'blacklist_dm', args: `${id} (delivered)` });
      return { sent: true };
    } catch (err) {
      const errMsg = String(err?.message || err || 'DM delivery failed.');
      this.db.prepare(`
        INSERT INTO global_blacklist_history (userId, caseId, action, reason, actorId, details, createdAt)
        VALUES (?, ?, 'dm_failed', '', ?, ?, ?)
      `).run(id, caseId, actorId ? String(actorId) : null, errMsg.slice(0, 300), now);
      this.auditFn?.({ userId: actorId, command: 'blacklist_dm', args: `${id} (failed)` });
      return { sent: false, error: errMsg };
    }
  }

  async getServerInvites(client, userId) {
    const guilds = this.getOwnedGuilds(client, userId);
    const results = [];
    for (const guild of guilds) {
      const me = guild.members?.me;
      let inviteUrl = null;
      let note = 'Missing permission to view or create invites';

      if (me?.permissions?.has(PermissionFlagsBits.ManageGuild) && typeof guild.fetchInvites === 'function') {
        const existing = await guild.invites.fetch().catch(() => null);
        const first = existing?.first?.();
        if (first?.url) {
          inviteUrl = first.url;
          note = 'Existing server invite';
        }
      }
      if (!inviteUrl) {
        const ch = guild.channels?.cache?.find?.(c =>
          c.isTextBased?.() &&
          typeof c.createInvite === 'function' &&
          c.permissionsFor?.(me)?.has(PermissionFlagsBits.CreateInstantInvite)
        );
        if (ch) {
          const created = await ch.createInvite({ maxAge: 86400, maxUses: 1, unique: true, reason: 'AunXz owner blacklist audit' }).catch(() => null);
          if (created?.url) {
            inviteUrl = created.url;
            note = 'Temporary 24h single-use invite';
          } else {
            note = 'Discord rejected invite creation';
          }
        }
      }

      results.push({ guildId: guild.id, guildName: guild.name, inviteUrl, note });
    }
    return results;
  }

  list({ search = '', sort = 'newest', page = 1, pageSize = 4, client = null } = {}) {
    let rows = this.db.prepare('SELECT * FROM global_blacklist WHERE active = 1').all().map(r => {
      const owned = this.getOwnedGuilds(client, r.userId);
      return { ...r, ownedGuildCount: owned.length };
    });

    const q = String(search || '').trim().toLowerCase();
    if (q) {
      rows = rows.filter(r =>
        r.userId.toLowerCase().includes(q) ||
        String(r.lastKnownUsername || '').toLowerCase().includes(q) ||
        String(r.reason || '').toLowerCase().includes(q) ||
        String(r.caseId || '').toLowerCase().includes(q)
      );
    }

    const nameCompare = (a, b) => String(a.lastKnownUsername || a.userId).localeCompare(String(b.lastKnownUsername || b.userId));
    if (sort === 'oldest') rows.sort((a, b) => a.addedAt - b.addedAt);
    else if (sort === 'az') rows.sort(nameCompare);
    else if (sort === 'za') rows.sort((a, b) => nameCompare(b, a));
    else if (sort === 'most_servers') rows.sort((a, b) => b.ownedGuildCount - a.ownedGuildCount || nameCompare(a, b));
    else if (sort === 'least_servers') rows.sort((a, b) => a.ownedGuildCount - b.ownedGuildCount || nameCompare(a, b));
    else if (sort === 'reason_first') rows.sort((a, b) => Number(!(String(a.reason || '').trim() && a.reason !== 'No reason provided')) - Number(!(String(b.reason || '').trim() && b.reason !== 'No reason provided')) || (b.addedAt - a.addedAt));
    else if (sort === 'no_reason_first') rows.sort((a, b) => Number(Boolean(a.reason && a.reason !== 'No reason provided')) - Number(Boolean(b.reason && b.reason !== 'No reason provided')) || (b.addedAt - a.addedAt));
    else if (sort === 'recently_updated') rows.sort((a, b) => (b.updatedAt || b.addedAt) - (a.updatedAt || a.addedAt));
    else if (sort === 'case_az') rows.sort((a, b) => String(a.caseId).localeCompare(String(b.caseId)));
    else if (sort === 'case_za') rows.sort((a, b) => String(b.caseId).localeCompare(String(a.caseId)));
    else if (sort === 'custom') rows = listSorting.applyCustomOrder(this.db, 'blacklist', rows, row => row.userId, nameCompare);
    else rows.sort((a, b) => b.addedAt - a.addedAt);

    const total = rows.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(totalPages, Math.max(1, Number(page) || 1));
    const items = rows.slice((safePage - 1) * pageSize, safePage * pageSize);
    return { items, total, page: safePage, totalPages };
  }

  moveBlacklistCustomOrder(userId, direction, client = null) {
    const rows = this.list({ search: '', sort: 'custom', page: 1, pageSize: 100000, client }).items;
    return listSorting.moveCustomOrder(this.db, 'blacklist', userId, direction, rows.map(row => row.userId));
  }

  buildBlockedServerPayload(entry, { isDm = false } = {}) {
    const supportUrl = v2ui.getSupportUrl(this.db);
    const rows = [];
    if (supportUrl) {
      rows.push(new v2ui.ActionRowBuilder().addComponents(
        new v2ui.ButtonBuilder().setLabel('AunXz Support').setStyle(v2ui.ButtonStyle.Link).setURL(supportUrl)
      ));
    }
    return v2ui.v2Payload({
      container: v2ui.noticeContainer({
        title: `${this.em('AUNXZ_BLOCKED')} ${isDm ? 'AunXz is unavailable' : 'AunXz is unavailable in this server'}`,
        body: isDm
          ? 'Your account is currently restricted from using AunXz.'
          : 'The server owner is currently restricted from using AunXz.',
        note: `Reference: ${entry?.caseId || 'RESTRICTED'}`,
        accentColor: v2ui.DEFAULT_COLORS.danger,
        rows
      }),
      ephemeral: true
    });
  }

  buildListPayload({ session, search = '', sort = 'newest', page = 1, client = null } = {}) {
    const res = this.list({ search, sort, page, pageSize: 4, client });
    const blocks = [];
    const meta = [
      `${res.total} user${res.total === 1 ? '' : 's'}`,
      `Page ${res.page}/${res.totalPages}`,
      search ? `Search: "${search}"` : null,
      `Sort: ${listSorting.sortLabel('blacklist', sort)}`
    ].filter(Boolean).join(' • ');

    const token = session.token;
    blocks.push({
      type: 'text',
      content: [
        `## ${this.em('AUNXZ_BLOCKED')} BLACKLIST`,
        `-# Global AunXz access restrictions`,
        `-# ${meta}`
      ].join('\n')
    });

    if (!res.items.length) {
      blocks.push({ type: 'separator', divider: true });
      blocks.push({ type: 'text', content: search ? 'No blacklisted users matched your search.' : 'The global blacklist is currently empty.' });
    } else {
      for (const r of res.items) {
        blocks.push({ type: 'separator', divider: false });
        const display = r.lastKnownUsername || r.userId;
        const countLabel = `${r.ownedGuildCount} owned AunXz server${r.ownedGuildCount === 1 ? '' : 's'}`;
        blocks.push({
          type: 'section',
          texts: [`**${v2ui.clip(display, 80)}** (Blacklisted)\n${countLabel}\nAdded <t:${v2ui.toUnix(r.addedAt)}:R> • Case ${r.caseId}`],
          accessoryButton: new v2ui.ButtonBuilder().setCustomId(`axbl:detail:${token}:${r.userId}:view`).setLabel('...').setStyle(v2ui.ButtonStyle.Secondary)
        });
      }
    }

    blocks.push({ type: 'separator', divider: true });

    blocks.push({
      type: 'row',
      row: new v2ui.ActionRowBuilder().addComponents(
        new v2ui.ButtonBuilder().setCustomId(`axbl:list:${token}:search`).setLabel('Search').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axbl:list:${token}:sort`).setLabel('Sort').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axbl:list:${token}:refresh`).setLabel('Refresh').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axbl:list:${token}:close`).setLabel('Close').setStyle(v2ui.ButtonStyle.Danger)
      )
    });

    blocks.push({
      type: 'row',
      row: new v2ui.ActionRowBuilder().addComponents(
        new v2ui.ButtonBuilder().setCustomId(`axbl:list:${token}:first`).setLabel('⏮️').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(res.page <= 1),
        new v2ui.ButtonBuilder().setCustomId(`axbl:list:${token}:prev`).setLabel('《').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(res.page <= 1),
        new v2ui.ButtonBuilder().setCustomId(`axbl:list:${token}:page`).setLabel(`${res.page}/${res.totalPages}`).setStyle(v2ui.ButtonStyle.Secondary).setDisabled(true),
        new v2ui.ButtonBuilder().setCustomId(`axbl:list:${token}:next`).setLabel('》').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(res.page >= res.totalPages),
        new v2ui.ButtonBuilder().setCustomId(`axbl:list:${token}:last`).setLabel('⏭️').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(res.page >= res.totalPages)
      )
    });

    return v2ui.v2Payload({
      container: v2ui.buildContainer({ accentColor: v2ui.DEFAULT_COLORS.danger, blocks }),
      ephemeral: true
    });
  }

  async buildDetailPayload({ session, userId, client = null } = {}) {
    const entry = this.getEntry(userId);
    if (!entry || entry.active !== 1) {
      return v2ui.v2Payload({
        container: v2ui.noticeContainer({
          title: `${this.em('AUNXZ_INFO')} Not Blacklisted`,
          body: `User \`${userId}\` is not currently on the AunXz global blacklist.`,
          accentColor: v2ui.DEFAULT_COLORS.warning,
          rows: [
            new v2ui.ActionRowBuilder().addComponents(
              new v2ui.ButtonBuilder().setCustomId(`axbl:detail:${session.token}:${userId}:back`).setLabel('Back').setStyle(v2ui.ButtonStyle.Secondary)
            )
          ]
        }),
        ephemeral: true
      });
    }

    const meta = await this.resolveUserMeta(client, userId);
    const displayName = meta.username || entry.lastKnownUsername || entry.userId;
    if (meta.username && meta.username !== entry.lastKnownUsername) {
      this.db.prepare('UPDATE global_blacklist SET lastKnownUsername=? WHERE userId=?').run(meta.username, userId);
      this.reloadCache();
    }
    const owned = this.getOwnedGuilds(client, userId);

    const lines = [
      `## BLACKLISTED USER • ${v2ui.clip(displayName, 70)} • \`${entry.userId}\``,
      `-# Case ID: ${entry.caseId}`,
      `-# Reason: ${v2ui.clip(entry.reason || 'No reason provided', 250)}`,
      `-# Added: <t:${v2ui.toUnix(entry.addedAt)}:F>`,
      `-# Added by: ${entry.addedBy ? `<@${entry.addedBy}> (${entry.addedBy})` : 'Unknown'}`,
      `-# Owned AunXz servers: ${owned.length}`
    ].join('\n');

    const token = session.token;
    const blocks = [
      meta.avatarUrl ? { type: 'section', texts: [lines], thumbnailUrl: meta.avatarUrl } : { type: 'text', content: lines },
      { type: 'separator', divider: true },
      {
        type: 'row',
        row: new v2ui.ActionRowBuilder().addComponents(
          new v2ui.ButtonBuilder().setCustomId(`axbl:detail:${token}:${entry.userId}:remove`).setLabel('Remove').setStyle(v2ui.ButtonStyle.Danger),
          new v2ui.ButtonBuilder().setCustomId(`axbl:detail:${token}:${entry.userId}:editreason`).setLabel('Edit Reason').setStyle(v2ui.ButtonStyle.Secondary),
          new v2ui.ButtonBuilder().setCustomId(`axbl:detail:${token}:${entry.userId}:dm`).setLabel('DM User').setStyle(v2ui.ButtonStyle.Secondary)
        )
      },
      {
        type: 'row',
        row: new v2ui.ActionRowBuilder().addComponents(
          new v2ui.ButtonBuilder().setCustomId(`axbl:detail:${token}:${entry.userId}:servers`).setLabel('Their Servers').setStyle(v2ui.ButtonStyle.Secondary),
          new v2ui.ButtonBuilder().setCustomId(`axbl:detail:${token}:${entry.userId}:invites`).setLabel('Invite Links').setStyle(v2ui.ButtonStyle.Secondary),
          new v2ui.ButtonBuilder().setCustomId(`axbl:detail:${token}:${entry.userId}:history`).setLabel('History').setStyle(v2ui.ButtonStyle.Secondary)
        )
      },
      {
        type: 'row',
        row: new v2ui.ActionRowBuilder().addComponents(
          new v2ui.ButtonBuilder().setCustomId(`axbl:detail:${token}:${entry.userId}:moveup`).setLabel('Move Up in Custom Order').setStyle(v2ui.ButtonStyle.Secondary),
          new v2ui.ButtonBuilder().setCustomId(`axbl:detail:${token}:${entry.userId}:movedown`).setLabel('Move Down in Custom Order').setStyle(v2ui.ButtonStyle.Secondary)
        )
      },
      {
        type: 'row',
        row: new v2ui.ActionRowBuilder().addComponents(
          new v2ui.ButtonBuilder().setCustomId(`axbl:detail:${token}:${entry.userId}:back`).setLabel('Back').setStyle(v2ui.ButtonStyle.Secondary)
        )
      }
    ];

    return v2ui.v2Payload({
      container: v2ui.buildContainer({ accentColor: v2ui.DEFAULT_COLORS.danger, blocks }),
      ephemeral: true
    });
  }

  buildTheirServersPayload({ session, userId, client } = {}) {
    const owned = this.getOwnedGuilds(client, userId);
    const lines = owned.length
      ? owned.slice(0, 20).map(g => `• **${v2ui.clip(g.name, 70)}** (\`${g.id}\`) • ${g.memberCount ?? 'Unavailable'} members`)
      : ['AunXz is not currently in any servers owned by this user.'];
    if (owned.length > 20) lines.push(`-# +${owned.length - 20} more server(s)`);

    return v2ui.v2Payload({
      container: v2ui.noticeContainer({
        title: `## SERVERS OWNED BY ${userId}`,
        body: lines.join('\n'),
        note: `${owned.length} server${owned.length === 1 ? '' : 's'} currently in AunXz`,
        accentColor: v2ui.DEFAULT_COLORS.info,
        rows: [
          new v2ui.ActionRowBuilder().addComponents(
            new v2ui.ButtonBuilder().setCustomId(`axbl:detail:${session.token}:${userId}:view`).setLabel('Back').setStyle(v2ui.ButtonStyle.Secondary)
          )
        ]
      }),
      ephemeral: true
    });
  }

  async buildInvitesPayload({ session, userId, client } = {}) {
    const invites = await this.getServerInvites(client, userId);
    const lines = invites.length
      ? invites.slice(0, 15).map(item => item.inviteUrl
        ? `• **${v2ui.clip(item.guildName, 60)}** (\`${item.guildId}\`): ${item.inviteUrl} — *${item.note}*`
        : `• **${v2ui.clip(item.guildName, 60)}** (\`${item.guildId}\`): Unavailable (${item.note})`)
      : ['AunXz is not currently in any servers owned by this user.'];

    return v2ui.v2Payload({
      container: v2ui.noticeContainer({
        title: `## INVITE LINKS • ${userId}`,
        body: lines.join('\n'),
        note: 'Only real invites permitted by Discord are shown.',
        accentColor: v2ui.DEFAULT_COLORS.info,
        rows: [
          new v2ui.ActionRowBuilder().addComponents(
            new v2ui.ButtonBuilder().setCustomId(`axbl:detail:${session.token}:${userId}:view`).setLabel('Back').setStyle(v2ui.ButtonStyle.Secondary)
          )
        ]
      }),
      ephemeral: true
    });
  }

  buildHistoryPayload({ session, userId, page = 1 } = {}) {
    const history = this.getHistory(userId, 200);
    const perPage = 8;
    const totalPages = Math.max(1, Math.ceil(history.length / perPage));
    const safePage = Math.min(totalPages, Math.max(1, Number(page) || 1));
    const slice = history.slice((safePage - 1) * perPage, safePage * perPage);

    const lines = slice.length
      ? slice.map(h => `• **${h.action}** (${h.caseId}) • ${h.actorId ? `<@${h.actorId}>` : 'System'} • <t:${v2ui.toUnix(h.createdAt)}:F>${h.reason ? `\n  -# Reason: ${v2ui.clip(h.reason, 120)}` : ''}${h.details ? `\n  -# ${v2ui.clip(h.details, 120)}` : ''}`)
      : ['No blacklist audit history recorded for this user.'];

    const nav = [
      new v2ui.ButtonBuilder().setCustomId(`axbl:detail:${session.token}:${userId}:view`).setLabel('Back').setStyle(v2ui.ButtonStyle.Secondary)
    ];
    if (totalPages > 1) {
      nav.push(
        new v2ui.ButtonBuilder().setCustomId(`axbl:history:${session.token}:${userId}:prev`).setLabel('Previous').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(safePage <= 1),
        new v2ui.ButtonBuilder().setCustomId(`axbl:history:${session.token}:${userId}:next`).setLabel('Next').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(safePage >= totalPages)
      );
    }

    return v2ui.v2Payload({
      container: v2ui.noticeContainer({
        title: `## BLACKLIST HISTORY • ${userId}`,
        body: lines.join('\n'),
        note: `${history.length} total event${history.length === 1 ? '' : 's'} • Page ${safePage}/${totalPages}`,
        accentColor: v2ui.DEFAULT_COLORS.info,
        rows: [new v2ui.ActionRowBuilder().addComponents(...nav)]
      }),
      ephemeral: true
    });
  }
}

module.exports = {
  GlobalBlacklistService
};
