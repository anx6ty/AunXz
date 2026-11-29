'use strict';

const v2ui = require('./v2ui');
const listSorting = require('./listSorting');

const DAY_MS = 86_400_000;
const DEFAULT_PLANS = ['Premium', 'Supporter', 'Partner'];
const DURATION_PRESETS = {
  '7d': { days: 7, lifetime: false, label: '7 days' },
  '30d': { days: 30, lifetime: false, label: '30 days' },
  '1y': { days: 365, lifetime: false, label: '1 year' },
  lifetime: { days: null, lifetime: true, label: 'Lifetime' }
};

function validDiscordId(value) {
  return /^\d{15,22}$/.test(String(value || '').trim());
}

function formatDateInput(ms) {
  const d = new Date(Number(ms));
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yy = String(d.getUTCFullYear()).slice(-2);
  return `${dd}-${mm}-${yy}`;
}

function parseDateInput(raw) {
  const value = String(raw || '').trim();
  if (!value) throw new Error('Enter a date in DD-MM-YY or YYYY-MM-DD format.');
  let year, month, day;
  let m = value.match(/^(\d{2})-(\d{2})-(\d{2}|\d{4})$/);
  if (m) {
    day = Number(m[1]); month = Number(m[2]); year = Number(m[3]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
  } else {
    m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) throw new Error('Invalid date. Use DD-MM-YY or YYYY-MM-DD.');
    year = Number(m[1]); month = Number(m[2]); day = Number(m[3]);
  }
  const d = new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    throw new Error('That calendar date does not exist.');
  }
  if (d.getTime() <= Date.now()) throw new Error('The new expiry date must be in the future.');
  return d.getTime();
}

class MembershipService {
  constructor(db, { emojiFn = null, componentEmojiFn = null, auditFn = null, ownerConfigGetter = null } = {}) {
    this.db = db;
    this.emojiFn = emojiFn || (key => require('./emojiRegistry').BUILTIN_EMOJI_DEFS.find(d => d.key === key)?.defaultValue || '');
    this.componentEmojiFn = componentEmojiFn || ((key, client) => require('./emojiScanner').toComponentEmojiPayload(this.em(key), client)?.payload || undefined);
    this.auditFn = auditFn;
    this.ownerConfigGetter = ownerConfigGetter;
    this.client = null;
    this.ensureSchema();
  }

  em(key) {
    try { return this.emojiFn ? this.emojiFn(key) : ''; } catch { return ''; }
  }

  compEm(key, client = this.client) {
    try { return this.componentEmojiFn ? this.componentEmojiFn(key, client) : undefined; } catch { return undefined; }
  }

  setClient(client) { this.client = client || null; }

  ensureSchema() {
    listSorting.ensureCustomOrderSchema(this.db);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS user_memberships (
        userId TEXT PRIMARY KEY,
        username TEXT NOT NULL DEFAULT '',
        plan TEXT NOT NULL DEFAULT 'Premium',
        status TEXT NOT NULL DEFAULT 'active',
        isLifetime INTEGER NOT NULL DEFAULT 0,
        startedAt INTEGER NOT NULL DEFAULT 0,
        createdAt INTEGER NOT NULL DEFAULT 0,
        expiresAt INTEGER,
        note TEXT NOT NULL DEFAULT '',
        addedBy TEXT,
        updatedBy TEXT,
        updatedAt INTEGER NOT NULL DEFAULT 0,
        expiryNotifiedAt INTEGER
      );
      CREATE TABLE IF NOT EXISTS user_membership_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        userId TEXT NOT NULL,
        username TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL,
        plan TEXT NOT NULL DEFAULT '',
        expiresAt INTEGER,
        actorId TEXT,
        note TEXT NOT NULL DEFAULT '',
        details TEXT NOT NULL DEFAULT '',
        createdAt INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_user_membership_history_user ON user_membership_history(userId, createdAt DESC, id DESC);
      CREATE TABLE IF NOT EXISTS legacy_membership_migrations (
        guildId TEXT PRIMARY KEY,
        ownerId TEXT NOT NULL,
        migratedAt INTEGER NOT NULL
      );
    `);
  }

  getConfiguredPlans() { return [...DEFAULT_PLANS]; }

  validatePlan(raw) {
    const input = String(raw || '').trim();
    const match = DEFAULT_PLANS.find(p => p.toLowerCase() === input.toLowerCase());
    if (!match) throw new Error(`Choose one of these plans: ${DEFAULT_PLANS.join(', ')}.`);
    return match;
  }

  parseDuration(duration, customDays = null) {
    const key = String(duration || '').trim().toLowerCase();
    if (DURATION_PRESETS[key]) return { ...DURATION_PRESETS[key], key };
    if (key === 'custom-days' || key === 'custom') {
      const n = Number(customDays);
      if (!Number.isInteger(n) || n < 1 || n > 3650) throw new Error('Custom duration must be 1–3650 whole days.');
      return { days: n, lifetime: false, label: `${n} days`, key: 'custom-days' };
    }
    if (/^\d{2}-\d{2}-\d{2,4}$/.test(key) || /^\d{4}-\d{2}-\d{2}$/.test(key)) {
      const expiresAt = parseDateInput(key);
      return { days: Math.ceil((expiresAt - Date.now()) / DAY_MS), lifetime: false, label: `Until ${key}`, key: 'date', expiresAt };
    }
    throw new Error('Use 7d, 30d, 1y, lifetime, custom-days, or a date.');
  }

  normalizeRow(row, now = Date.now()) {
    if (!row) return null;
    const isLifetime = Boolean(row.isLifetime);
    const status = row.status === 'removed' ? 'removed' : (isLifetime || Number(row.expiresAt) > now ? 'active' : 'expired');
    return { ...row, isLifetime, status, isActive: status === 'active', entitlements: status === 'active' ? { cooldownBypass: true } : null };
  }

  resolveUserId(userOrGuildId, client = this.client) {
    const raw = String(userOrGuildId || '').trim();
    if (!validDiscordId(raw)) return null;
    const guild = client?.guilds?.cache?.get(raw);
    return guild?.ownerId ? String(guild.ownerId) : raw;
  }

  getMembershipByUserId(userId) {
    const id = String(userId || '').trim();
    if (!validDiscordId(id)) return null;
    return this.normalizeRow(this.db.prepare('SELECT * FROM user_memberships WHERE userId=?').get(id));
  }

  // Compatibility: a guild ID resolves to its current owner; otherwise the ID is treated as a user ID.
  getMembership(userOrGuildId) {
    const userId = this.resolveUserId(userOrGuildId);
    return userId ? this.getMembershipByUserId(userId) : null;
  }

  hasActiveMembership(guildId, ownerId = null) {
    const guild = this.client?.guilds?.cache?.get(String(guildId || ''));
    const userId = ownerId || guild?.ownerId || this.resolveUserId(guildId);
    const membership = this.getMembershipByUserId(userId);
    return Boolean(membership?.isActive);
  }

  listMemberships({ search = '', sort = 'newest', page = 1, pageSize = 5, includeRemoved = false, client = this.client } = {}) {
    let rows = this.db.prepare('SELECT * FROM user_memberships').all().map(row => this.normalizeRow(row));
    if (!includeRemoved) rows = rows.filter(row => row.status !== 'removed');
    const q = String(search || '').trim().toLowerCase();
    if (q) rows = rows.filter(row => [row.userId, row.username, row.plan].some(x => String(x || '').toLowerCase().includes(q)));
    const ownedCounts = new Map();
    for (const guild of client?.guilds?.cache?.values?.() || []) {
      const ownerId = String(guild.ownerId || '');
      if (ownerId) ownedCounts.set(ownerId, (ownedCounts.get(ownerId) || 0) + 1);
    }
    rows = rows.map(row => ({ ...row, ownedServerCount: ownedCounts.get(String(row.userId)) || 0 }));
    const nameCompare = (a, b) => String(a.username || a.userId).localeCompare(String(b.username || b.userId));
    if (sort === 'az') rows.sort(nameCompare);
    else if (sort === 'za') rows.sort((a, b) => nameCompare(b, a));
    else if (sort === 'oldest') rows.sort((a, b) => (a.startedAt || a.createdAt) - (b.startedAt || b.createdAt));
    else if (sort === 'expiring_soon' || sort === 'expiry') rows.sort((a, b) => (a.expiresAt || Number.MAX_SAFE_INTEGER) - (b.expiresAt || Number.MAX_SAFE_INTEGER));
    else if (sort === 'expiring_later') rows.sort((a, b) => (b.expiresAt || Number.MAX_SAFE_INTEGER) - (a.expiresAt || Number.MAX_SAFE_INTEGER));
    else if (sort === 'expired_first') rows.sort((a, b) => Number(b.status === 'expired') - Number(a.status === 'expired') || (a.expiresAt || Number.MAX_SAFE_INTEGER) - (b.expiresAt || Number.MAX_SAFE_INTEGER));
    else if (sort === 'active_first') rows.sort((a, b) => Number(b.isActive) - Number(a.isActive) || nameCompare(a, b));
    else if (sort === 'lifetime_first') rows.sort((a, b) => Number(b.isLifetime) - Number(a.isLifetime) || nameCompare(a, b));
    else if (sort === 'most_servers') rows.sort((a, b) => b.ownedServerCount - a.ownedServerCount || nameCompare(a, b));
    else if (sort === 'fewest_servers') rows.sort((a, b) => a.ownedServerCount - b.ownedServerCount || nameCompare(a, b));
    else if (sort === 'premium_first' || sort === 'supporter_first' || sort === 'partner_first') {
      const first = sort.replace('_first', '');
      const priority = [first[0].toUpperCase() + first.slice(1), ...['Premium', 'Supporter', 'Partner'].filter(x => x.toLowerCase() !== first)];
      rows.sort((a, b) => priority.indexOf(a.plan) - priority.indexOf(b.plan) || nameCompare(a, b));
    } else if (sort === 'recently_updated') rows.sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
    else if (sort === 'custom') rows = listSorting.applyCustomOrder(this.db, 'membership', rows, row => row.userId, nameCompare);
    else rows.sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
    const total = rows.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(totalPages, Math.max(1, Number(page) || 1));
    return { items: rows.slice((safePage - 1) * pageSize, safePage * pageSize), total, page: safePage, totalPages };
  }

  moveMembershipCustomOrder(userId, direction, client = this.client) {
    const rows = this.listMemberships({ search: '', sort: 'custom', page: 1, pageSize: 100000, client }).items;
    return listSorting.moveCustomOrder(this.db, 'membership', userId, direction, rows.map(row => row.userId));
  }

  async resolveUsername(client, userId, fallback = '') {
    const user = client?.users?.cache?.get(String(userId)) || await client?.users?.fetch?.(String(userId)).catch(() => null);
    return user?.tag && !String(user.tag).endsWith('#0') ? user.tag : user?.username || fallback || String(userId);
  }

  addMembership({ userId, guildId, username = '', plan = 'Premium', duration = '30d', customDays = null, note = '', actorId = null } = {}) {
    const id = this.resolveUserId(userId || guildId);
    if (!id) throw new Error('Provide a valid Discord user ID.');
    const validPlan = this.validatePlan(plan);
    const dur = this.parseDuration(duration, customDays);
    const now = Date.now();
    const expiresAt = dur.lifetime ? null : (dur.expiresAt || now + dur.days * DAY_MS);
    const cleanNote = String(note || '').trim().slice(0, 500);
    const tx = this.db.transaction(() => {
      const existing = this.db.prepare('SELECT * FROM user_memberships WHERE userId=?').get(id);
      this.db.prepare(`
        INSERT INTO user_memberships (userId, username, plan, status, isLifetime, startedAt, createdAt, expiresAt, note, addedBy, updatedBy, updatedAt, expiryNotifiedAt)
        VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, NULL)
        ON CONFLICT(userId) DO UPDATE SET
          username=CASE WHEN excluded.username<>'' THEN excluded.username ELSE user_memberships.username END,
          plan=excluded.plan, status='active', isLifetime=excluded.isLifetime,
          startedAt=excluded.startedAt, expiresAt=excluded.expiresAt,
          note=excluded.note,
          addedBy=CASE WHEN user_memberships.status='removed' THEN excluded.addedBy ELSE user_memberships.addedBy END,
          updatedBy=excluded.updatedBy, updatedAt=excluded.updatedAt,
          expiryNotifiedAt=NULL
      `).run(id, String(username || existing?.username || id).slice(0, 100), validPlan, dur.lifetime ? 1 : 0, now, existing?.createdAt || now, expiresAt, cleanNote, actorId ? String(actorId) : null, actorId ? String(actorId) : null, now);
      this.db.prepare(`INSERT INTO user_membership_history (userId, username, action, plan, expiresAt, actorId, note, details, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, String(username || existing?.username || id), existing ? (existing.status === 'removed' ? 'reinstated' : 'renewed') : 'added', validPlan, expiresAt, actorId ? String(actorId) : null, cleanNote, `${existing?.status === 'removed' ? 'Membership reinstated' : existing ? 'Membership renewed' : 'Membership granted'} • ${dur.label}`, now);
    });
    tx();
    this.auditFn?.({ userId: actorId, command: 'membership_add', args: `${id} ${validPlan} ${dur.label}` });
    return this.getMembershipByUserId(id);
  }

  changeExpiry({ userId, expiresAt, actorId = null, note = '' } = {}) {
    const id = this.resolveUserId(userId);
    const target = Number(expiresAt);
    if (!id || !Number.isFinite(target) || target <= Date.now()) throw new Error('Provide a valid future expiry date.');
    const existing = this.getMembershipByUserId(id);
    if (!existing || existing.status === 'removed') throw new Error('No active membership record exists for this user.');
    const now = Date.now();
    const cleanNote = String(note || '').trim().slice(0, 500);
    this.db.transaction(() => {
      this.db.prepare(`UPDATE user_memberships SET isLifetime=0, expiresAt=?, status='active', updatedBy=?, updatedAt=?, note=CASE WHEN ?<>'' THEN ? ELSE note END, expiryNotifiedAt=NULL WHERE userId=?`)
        .run(target, actorId ? String(actorId) : null, now, cleanNote, cleanNote, id);
      this.db.prepare(`INSERT INTO user_membership_history (userId, username, action, plan, expiresAt, actorId, note, details, createdAt) VALUES (?, ?, 'time_changed', ?, ?, ?, ?, ?, ?)`)
        .run(id, existing.username, existing.plan, target, actorId ? String(actorId) : null, cleanNote, `Expiry changed to ${new Date(target).toISOString()}`, now);
    })();
    this.auditFn?.({ userId: actorId, command: 'membership_time', args: `${id} ${target}` });
    return this.getMembershipByUserId(id);
  }

  changePlan({ userId, guildId, plan, actorId = null, note = '' } = {}) {
    const id = this.resolveUserId(userId || guildId);
    if (!id) throw new Error('Provide a valid Discord user ID.');
    const nextPlan = this.validatePlan(plan);
    const existing = this.getMembershipByUserId(id);
    if (!existing || existing.status === 'removed') throw new Error('No membership record exists for this user.');
    const now = Date.now();
    this.db.transaction(() => {
      this.db.prepare('UPDATE user_memberships SET plan=?, updatedBy=?, updatedAt=?, note=CASE WHEN ?<>\'\' THEN ? ELSE note END WHERE userId=?')
        .run(nextPlan, actorId ? String(actorId) : null, now, String(note || '').trim(), String(note || '').trim(), id);
      this.db.prepare(`INSERT INTO user_membership_history (userId, username, action, plan, expiresAt, actorId, note, details, createdAt) VALUES (?, ?, 'plan_changed', ?, ?, ?, ?, ?, ?)`)
        .run(id, existing.username, nextPlan, existing.expiresAt, actorId ? String(actorId) : null, String(note || '').trim(), `Plan changed from ${existing.plan} to ${nextPlan}`, now);
    })();
    this.auditFn?.({ userId: actorId, command: 'membership_plan', args: `${id} ${existing.plan} -> ${nextPlan}` });
    return this.getMembershipByUserId(id);
  }

  removeMembership({ userId, guildId, actorId = null, note = '' } = {}) {
    const id = this.resolveUserId(userId || guildId);
    if (!id) throw new Error('Provide a valid Discord user ID.');
    const existing = this.getMembershipByUserId(id);
    if (!existing || existing.status === 'removed') throw new Error('No active membership exists for this user.');
    const now = Date.now();
    this.db.transaction(() => {
      this.db.prepare(`UPDATE user_memberships SET status='removed', updatedBy=?, updatedAt=? WHERE userId=?`).run(actorId ? String(actorId) : null, now, id);
      this.db.prepare(`INSERT INTO user_membership_history (userId, username, action, plan, expiresAt, actorId, note, details, createdAt) VALUES (?, ?, 'removed', ?, ?, ?, ?, 'Membership removed', ?)`)
        .run(id, existing.username, existing.plan, existing.expiresAt, actorId ? String(actorId) : null, String(note || ''), now);
    })();
    this.auditFn?.({ userId: actorId, command: 'membership_remove', args: id });
    return this.getMembershipByUserId(id);
  }

  async notifyGuildOwner(client, guildId, { title = 'AunXz Notice', body = '', note = '', accentColor = v2ui.DEFAULT_COLORS.info } = {}) {
    const guild = client?.guilds?.cache?.get(String(guildId)) || await client?.guilds?.fetch?.(String(guildId)).catch(() => null);
    if (!guild?.ownerId) return { attempted: true, sent: false, error: 'Server owner could not be resolved.' };
    const user = client?.users?.cache?.get(String(guild.ownerId)) || await client?.users?.fetch?.(String(guild.ownerId)).catch(() => null);
    if (!user) return { attempted: true, sent: false, ownerId: guild.ownerId, error: 'Server owner could not be fetched.' };
    try {
      await user.send(v2ui.v2Payload({ container: v2ui.noticeContainer({ title, body, note, accentColor }), ephemeral: false }));
      return { attempted: true, sent: true, ownerId: user.id, ownerTag: user.tag || user.username };
    } catch (err) {
      return { attempted: true, sent: false, ownerId: user.id, error: err?.message || 'User DMs are unavailable.' };
    }
  }

  recordDM({ userId, actorId, sent, details = '' }) {
    const m = this.getMembershipByUserId(userId);
    if (!m) return;
    this.db.prepare(`INSERT INTO user_membership_history (userId, username, action, plan, expiresAt, actorId, details, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(m.userId, m.username, sent ? 'dm_sent' : 'dm_failed', m.plan, m.expiresAt, String(actorId || ''), String(details || '').slice(0, 500), Date.now());
  }

  getHistory(userId, limit = 200) {
    return this.db.prepare('SELECT * FROM user_membership_history WHERE userId=? ORDER BY createdAt DESC, id DESC LIMIT ?')
      .all(String(userId || ''), Math.max(1, Math.min(500, Number(limit) || 200)));
  }

  countOwnedServers(client, userId) {
    return [...(client?.guilds?.cache?.values?.() || [])].filter(g => String(g.ownerId) === String(userId)).length;
  }

  async dmUser(client, userId, message, actorId) {
    const user = client?.users?.cache?.get(String(userId)) || await client?.users?.fetch?.(String(userId)).catch(() => null);
    if (!user) { this.recordDM({ userId, actorId, sent: false, details: 'User could not be fetched.' }); return { sent: false, error: 'User could not be fetched.' }; }
    try {
      const payload = v2ui.v2Payload({ container: v2ui.noticeContainer({ title: `${this.em('AUNXZ_MEMBERSHIP') || '✦'} AunXz Membership Notice`, body: String(message).slice(0, 1800), note: 'Sent by AunXz administration.', accentColor: v2ui.DEFAULT_COLORS.info }), ephemeral: false });
      await user.send(payload);
      this.recordDM({ userId, actorId, sent: true, details: String(message).slice(0, 500) });
      return { sent: true };
    } catch (err) {
      this.recordDM({ userId, actorId, sent: false, details: err?.message || 'DM rejected.' });
      return { sent: false, error: err?.message || 'DM rejected by user privacy settings.' };
    }
  }

  buildListPayload({ session, search = '', sort = 'newest', page = 1, client = this.client } = {}) {
    const res = this.listMemberships({ search, sort, page, pageSize: 5, client });
    session.search = search; session.sort = sort; session.page = res.page;
    const blocks = [{ type: 'text', content: `## MEMBERSHIPS\n-# ${res.total} user membership${res.total === 1 ? '' : 's'} • Page ${res.page}/${res.totalPages}${search ? ` • Search: ${search}` : ''}\n-# Sorted by ${listSorting.sortLabel('membership', sort)}` }];
    blocks.push({ type: 'row', row: new v2ui.ActionRowBuilder().addComponents(
      new v2ui.ButtonBuilder().setCustomId(`axms:list:${session.token}:search`).setStyle(v2ui.ButtonStyle.Secondary).setEmoji(this.compEm('AUNXZ_SEARCH', client) || '🔎'),
      new v2ui.ButtonBuilder().setCustomId(`axms:list:${session.token}:sort`).setStyle(v2ui.ButtonStyle.Secondary).setEmoji(this.compEm('AUNXZ_SORT', client) || '↕️'),
      new v2ui.ButtonBuilder().setCustomId(`axms:list:${session.token}:close`).setStyle(v2ui.ButtonStyle.Danger).setEmoji(this.compEm('AUNXZ_CANCEL', client) || '❌')
    ) });
    if (!res.items.length) {
      blocks.push({ type: 'separator', divider: true });
      blocks.push({ type: 'text', content: search ? 'No memberships match this search.' : 'No user memberships have been added.' });
    }
    for (const m of res.items) {
      const name = m.username || m.userId;
      const ends = m.isLifetime ? 'Lifetime' : m.expiresAt
        ? `${m.status === 'expired' ? 'Expired' : 'Ends in'} <t:${v2ui.toUnix(m.expiresAt)}:R>`
        : 'No expiry';
      const serverCount = this.countOwnedServers(client, m.userId);
      const accessory = new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${m.userId}:view`).setLabel('...').setStyle(v2ui.ButtonStyle.Secondary);
      blocks.push({ type: 'separator', divider: true });
      blocks.push({ type: 'section', texts: [`**${v2ui.clip(name, 70)}** (${m.plan})\n${ends}\nServers: ${serverCount}`], accessoryButton: accessory });
    }
    blocks.push({ type: 'separator', divider: true });
    blocks.push({ type: 'row', row: new v2ui.ActionRowBuilder().addComponents(
      new v2ui.ButtonBuilder().setCustomId(`axms:list:${session.token}:first`).setStyle(v2ui.ButtonStyle.Secondary).setEmoji(this.compEm('AUNXZ_FIRST', client) || '⏮️').setDisabled(res.page <= 1),
      new v2ui.ButtonBuilder().setCustomId(`axms:list:${session.token}:prev`).setStyle(v2ui.ButtonStyle.Secondary).setEmoji(this.compEm('AUNXZ_PREV', client) || '《').setDisabled(res.page <= 1),
      new v2ui.ButtonBuilder().setCustomId(`axms:list:${session.token}:page`).setLabel(`${res.page}/${res.totalPages}`).setStyle(v2ui.ButtonStyle.Secondary).setDisabled(true),
      new v2ui.ButtonBuilder().setCustomId(`axms:list:${session.token}:next`).setStyle(v2ui.ButtonStyle.Secondary).setEmoji(this.compEm('AUNXZ_NEXT', client) || '》').setDisabled(res.page >= res.totalPages),
      new v2ui.ButtonBuilder().setCustomId(`axms:list:${session.token}:last`).setStyle(v2ui.ButtonStyle.Secondary).setEmoji(this.compEm('AUNXZ_LAST', client) || '⏭️').setDisabled(res.page >= res.totalPages)
    ) });
    return v2ui.v2Payload({ container: v2ui.buildContainer({ accentColor: v2ui.DEFAULT_COLORS.info, blocks }), ephemeral: true });
  }

  buildDetailPayload({ session, userId, guildId, client = this.client } = {}) {
    const id = this.resolveUserId(userId || guildId, client);
    const m = this.getMembershipByUserId(id);
    if (!m) return v2ui.v2Payload({ container: v2ui.noticeContainer({ title: 'MEMBERSHIP NOT FOUND', body: `No membership record exists for user \`${id || 'unknown'}\`.`, accentColor: v2ui.DEFAULT_COLORS.warning, rows: [new v2ui.ActionRowBuilder().addComponents(new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${id || '0'}:back`).setEmoji(this.compEm('AUNXZ_PREV', client) || '↩️').setStyle(v2ui.ButtonStyle.Secondary))] }), ephemeral: true });
    const user = client?.users?.cache?.get(id) || null;
    const name = user?.tag && !String(user.tag).endsWith('#0') ? user.tag : user?.username || m.username || id;
    const endLine = m.isLifetime ? 'Lifetime' : m.expiresAt ? `Ends <t:${v2ui.toUnix(m.expiresAt)}:F> (<t:${v2ui.toUnix(m.expiresAt)}:R>)` : 'No expiry';
    const servers = this.countOwnedServers(client, id);
    const back = new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${id}:back`).setStyle(v2ui.ButtonStyle.Secondary).setEmoji(this.compEm('AUNXZ_PREV', client) || '↩️');
    const blocks = [
      { type: 'section', texts: [`## ${v2ui.clip(name, 75)}\n${id}\n${endLine}\nPlan: **${m.plan}** • Status: **${m.status}**\nServers: **${servers}**\n-# Granted by: ${m.addedBy ? `<@${m.addedBy}> (${m.addedBy})` : 'Unknown'} • Added: ${m.createdAt ? `<t:${v2ui.toUnix(m.createdAt)}:F>` : 'Unknown'}`], accessoryButton: back },
      { type: 'separator', divider: true },
      { type: 'row', row: new v2ui.ActionRowBuilder().addComponents(
        new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${id}:time`).setLabel('Change time').setStyle(v2ui.ButtonStyle.Primary).setDisabled(m.status === 'removed'),
        new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${id}:dm`).setLabel('DM user').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${id}:plan`).setLabel('Change plan').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(m.status === 'removed'),
        new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${id}:remove`).setLabel('Remove').setStyle(v2ui.ButtonStyle.Danger).setDisabled(m.status === 'removed'),
        new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${id}:servers`).setLabel('Servers').setStyle(v2ui.ButtonStyle.Secondary)
      ) },
      { type: 'row', row: new v2ui.ActionRowBuilder().addComponents(
        new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${id}:logs`).setLabel('LOGS').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${id}:extend`).setLabel('Extend 30d').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(m.isLifetime || m.status === 'removed'),
        new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${id}:backlist`).setLabel('Memberships').setStyle(v2ui.ButtonStyle.Secondary)
      ) },
      { type: 'row', row: new v2ui.ActionRowBuilder().addComponents(
        new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${id}:moveup`).setLabel('Move Up in Custom Order').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${id}:movedown`).setLabel('Move Down in Custom Order').setStyle(v2ui.ButtonStyle.Secondary)
      ) }
    ];
    return v2ui.v2Payload({ container: v2ui.buildContainer({ accentColor: m.isActive ? v2ui.DEFAULT_COLORS.success : v2ui.DEFAULT_COLORS.warning, blocks }), ephemeral: true });
  }

  buildTimePickerPayload({ session, userId, client = this.client } = {}) {
    const m = this.getMembershipByUserId(userId);
    const base = Number(session.pendingExpiry || m?.expiresAt || (Date.now() + 30 * DAY_MS));
    session.pendingExpiry = base;
    const token = session.token;
    const back = new v2ui.ButtonBuilder().setCustomId(`axms:detail:${token}:${userId}:view`).setStyle(v2ui.ButtonStyle.Secondary).setEmoji(this.compEm('AUNXZ_PREV', client) || '↩️');
    const blocks = [
      { type: 'section', texts: [`## CHANGE MEMBERSHIP TIME\n**${v2ui.clip(m?.username || userId, 70)}**\nNew expiry: **${formatDateInput(base)}**\n<t:${v2ui.toUnix(base)}:F> (<t:${v2ui.toUnix(base)}:R>)\n-# Use the arrows to adjust the date, or enter a date manually.`], accessoryButton: back },
      { type: 'separator', divider: true },
      { type: 'row', row: new v2ui.ActionRowBuilder().addComponents(
        new v2ui.ButtonBuilder().setCustomId(`axms:time:${token}:${userId}:yearback`).setLabel('《《').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axms:time:${token}:${userId}:monthback`).setLabel('《').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axms:time:${token}:${userId}:date`).setLabel(formatDateInput(base)).setStyle(v2ui.ButtonStyle.Secondary).setDisabled(true),
        new v2ui.ButtonBuilder().setCustomId(`axms:time:${token}:${userId}:monthforward`).setLabel('》').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axms:time:${token}:${userId}:yearforward`).setLabel('》》').setStyle(v2ui.ButtonStyle.Secondary)
      ) },
      { type: 'row', row: new v2ui.ActionRowBuilder().addComponents(
        new v2ui.ButtonBuilder().setCustomId(`axms:time:${token}:${userId}:type`).setLabel('Type Date').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axms:time:${token}:${userId}:save`).setLabel('Save Time').setStyle(v2ui.ButtonStyle.Success),
        new v2ui.ButtonBuilder().setCustomId(`axms:time:${token}:${userId}:cancel`).setLabel('Cancel').setStyle(v2ui.ButtonStyle.Danger)
      ) }
    ];
    return v2ui.v2Payload({ container: v2ui.buildContainer({ accentColor: v2ui.DEFAULT_COLORS.info, blocks }), ephemeral: true });
  }

  buildPlanPickerPayload({ session, userId, client = this.client } = {}) {
    const m = this.getMembershipByUserId(userId);
    const select = new v2ui.StringSelectMenuBuilder().setCustomId(`axms:planselect:${session.token}:${userId}`).setPlaceholder('Select one of the three membership plans').addOptions(DEFAULT_PLANS.map(plan => ({ label: plan, value: plan, default: plan === m?.plan })));
    return v2ui.v2Payload({ container: v2ui.buildContainer({ accentColor: v2ui.DEFAULT_COLORS.info, blocks: [
      { type: 'section', texts: [`## CHANGE PLAN\n${v2ui.clip(m?.username || userId, 70)}\nCurrent plan: **${m?.plan || 'None'}**\nSelect the new plan below.`], accessoryButton: new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${userId}:view`).setStyle(v2ui.ButtonStyle.Secondary).setEmoji(this.compEm('AUNXZ_PREV', client) || '↩️') },
      { type: 'separator', divider: true },
      { type: 'row', row: new v2ui.ActionRowBuilder().addComponents(select) }
    ] }), ephemeral: true });
  }

  buildHistoryPayload({ session, userId, guildId, page = 1, client = this.client } = {}) {
    const id = this.resolveUserId(userId || guildId, client);
    const m = this.getMembershipByUserId(id);
    const history = this.getHistory(id, 500);
    const perPage = 8;
    const totalPages = Math.max(1, Math.ceil(history.length / perPage));
    const safePage = Math.min(totalPages, Math.max(1, Number(page) || 1));
    const entries = history.slice((safePage - 1) * perPage, safePage * perPage);
    const lines = entries.length ? entries.map(h => `• **${h.action.replaceAll('_', ' ')}** • <t:${v2ui.toUnix(h.createdAt)}:F>\n-# By: ${h.actorId ? `<@${h.actorId}> (${h.actorId})` : 'System'} • Plan: ${h.plan || '—'}${h.expiresAt ? ` • Expiry: <t:${v2ui.toUnix(h.expiresAt)}:F>` : ''}${h.details ? `\n-# ${v2ui.clip(h.details, 180)}` : ''}${h.note ? `\n-# Note: ${v2ui.clip(h.note, 120)}` : ''}`).join('\n') : 'No membership history recorded for this user.';
    return v2ui.v2Payload({ container: v2ui.buildContainer({ accentColor: v2ui.DEFAULT_COLORS.info, blocks: [
      { type: 'section', texts: [`## MEMBERSHIP LOGS\n**${v2ui.clip(m?.username || id, 70)}** • ${id}\n-# ${history.length} total events • Page ${safePage}/${totalPages}\n\n${lines}`], accessoryButton: new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${id}:view`).setStyle(v2ui.ButtonStyle.Secondary).setEmoji(this.compEm('AUNXZ_PREV', client) || '↩️') },
      { type: 'separator', divider: true },
      { type: 'row', row: new v2ui.ActionRowBuilder().addComponents(
        new v2ui.ButtonBuilder().setCustomId(`axms:history:${session.token}:${id}:prev`).setLabel('《').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(safePage <= 1),
        new v2ui.ButtonBuilder().setCustomId(`axms:history:${session.token}:${id}:page`).setLabel(`${safePage}/${totalPages}`).setStyle(v2ui.ButtonStyle.Secondary).setDisabled(true),
        new v2ui.ButtonBuilder().setCustomId(`axms:history:${session.token}:${id}:next`).setLabel('》').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(safePage >= totalPages)
      ) }
    ] }), ephemeral: true });
  }

  async migrateLegacyGuildMemberships(client = this.client) {
    this.setClient(client);
    const tables = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='memberships'").all();
    if (!tables.length) return { migrated: 0, unmapped: 0 };
    const cols = this.db.prepare('PRAGMA table_info(memberships)').all().map(x => x.name);
    if (!cols.includes('guildId')) return { migrated: 0, unmapped: 0 };
    const rows = this.db.prepare('SELECT * FROM memberships ORDER BY createdAt DESC, guildId ASC').all();
    let migrated = 0, unmapped = 0, alreadyProcessed = 0;
    const hasProcessed = this.db.prepare('SELECT 1 FROM legacy_membership_migrations WHERE guildId=?');
    const markProcessed = this.db.prepare('INSERT OR IGNORE INTO legacy_membership_migrations (guildId, ownerId, migratedAt) VALUES (?, ?, ?)');
    for (const row of rows) {
      if (hasProcessed.get(String(row.guildId))) { alreadyProcessed++; continue; }
      const guild = client?.guilds?.cache?.get(String(row.guildId));
      if (!guild?.ownerId) { unmapped++; continue; }
      const userId = String(guild.ownerId);
      const existing = this.getMembershipByUserId(userId);
      const user = client?.users?.cache?.get(userId);
      const username = user?.tag || user?.username || existing?.username || userId;
      const createdAt = Number(row.createdAt || Date.now());
      const expiresAt = row.isLifetime || row.expiresAt == null ? null : Number(row.expiresAt);
      const legacyPlan = String(row.plan || 'Legacy').trim();
      const plan = DEFAULT_PLANS.find(p => p.toLowerCase() === legacyPlan.toLowerCase()) || 'Premium';
      if (!existing) {
        const isLifetime = Boolean(row.isLifetime) || expiresAt == null;
        const status = row.status === 'removed' ? 'removed' : (isLifetime || (expiresAt && expiresAt > Date.now()) ? 'active' : 'expired');
        this.db.prepare(`INSERT OR IGNORE INTO user_memberships (userId, username, plan, status, isLifetime, startedAt, createdAt, expiresAt, note, addedBy, updatedBy, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(userId, username, plan, status, isLifetime ? 1 : 0, createdAt, createdAt, expiresAt, row.note || 'Migrated from previous server membership', row.addedBy || null, row.updatedBy || row.addedBy || null, Number(row.updatedAt || createdAt));
        this.db.prepare(`INSERT INTO user_membership_history (userId, username, action, plan, expiresAt, actorId, note, details, createdAt) VALUES (?, ?, 'migrated', ?, ?, ?, ?, ?, ?)`)
          .run(userId, username, plan, expiresAt, row.addedBy || null, row.note || '', `Migrated from legacy plan “${legacyPlan}” for ${guild.name} (${guild.id}); legacy duration: ${row.durationDays ?? 'unknown'} day(s).`, createdAt);
        migrated++;
      } else {
        this.db.prepare(`INSERT INTO user_membership_history (userId, username, action, plan, expiresAt, actorId, details, createdAt) VALUES (?, ?, 'legacy_server_record', ?, ?, ?, ?, ?)`)
          .run(userId, username, existing.plan, expiresAt, row.addedBy || null, `Additional legacy server membership (${legacyPlan}) retained in the old memberships table: ${guild.name} (${guild.id})`, createdAt);
      }
      markProcessed.run(String(row.guildId), userId, Date.now());
    }
    return { migrated, unmapped, alreadyProcessed };
  }

  async runExpiryTick({ client = this.client } = {}) {
    this.setClient(client);
    const now = Date.now();
    const rows = this.db.prepare("SELECT * FROM user_memberships WHERE status='active' AND isLifetime=0 AND expiresAt IS NOT NULL AND expiresAt<=?").all(now);
    if (rows.length) {
      this.db.transaction(() => {
        for (const row of rows) {
          this.db.prepare("UPDATE user_memberships SET status='expired', updatedAt=? WHERE userId=? AND status='active'").run(now, row.userId);
          this.db.prepare(`INSERT INTO user_membership_history (userId, username, action, plan, expiresAt, details, createdAt) VALUES (?, ?, 'expired', ?, ?, 'Membership expired automatically', ?)`)
            .run(row.userId, row.username, row.plan, row.expiresAt, now);
        }
      })();
    }
    return { expired: rows.map(r => r.userId) };
  }
}

module.exports = { DAY_MS, MAX_CUSTOM_DAYS: 3650, DEFAULT_PLANS, DURATION_PRESETS, MembershipService, parseDateInput, formatDateInput };
