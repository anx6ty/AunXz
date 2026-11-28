'use strict';

const v2ui = require('./v2ui');

const DAY_MS = 86400000;
const MAX_CUSTOM_DAYS = 3650;
const DEFAULT_PLANS = ['Premium', 'Supporter', 'Partner'];

const DURATION_PRESETS = {
  '7d': { days: 7, lifetime: false, label: '7 days' },
  '30d': { days: 30, lifetime: false, label: '30 days' },
  '1y': { days: 365, lifetime: false, label: '1 year (365 days)' },
  'lifetime': { days: null, lifetime: true, label: 'Lifetime' }
};

class MembershipService {
  constructor(db, { emojiFn = null, componentEmojiFn = null, auditFn = null, ownerConfigGetter = null } = {}) {
    this.db = db;
    this.emojiFn = emojiFn || (key => require('./emojiRegistry').BUILTIN_EMOJI_DEFS.find(d => d.key === key)?.defaultValue || '');
    this.componentEmojiFn = componentEmojiFn || ((key, client) => require('./emojiScanner').toComponentEmojiPayload(this.em(key), client)?.payload || undefined);
    this.auditFn = auditFn;
    this.ownerConfigGetter = ownerConfigGetter;
    this.ensureSchema();
    this.migrateLegacy();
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
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memberships (
        guildId TEXT PRIMARY KEY,
        guildName TEXT NOT NULL DEFAULT '',
        plan TEXT NOT NULL DEFAULT 'Premium',
        status TEXT NOT NULL DEFAULT 'active',
        isLifetime INTEGER NOT NULL DEFAULT 0,
        durationDays INTEGER NOT NULL DEFAULT 30,
        startedAt INTEGER NOT NULL DEFAULT 0,
        createdAt INTEGER NOT NULL DEFAULT 0,
        expiresAt INTEGER,
        note TEXT NOT NULL DEFAULT '',
        addedBy TEXT,
        updatedBy TEXT,
        updatedAt INTEGER NOT NULL DEFAULT 0,
        remindersEnabled INTEGER NOT NULL DEFAULT 1,
        reminder7dSentAt INTEGER,
        reminder1dSentAt INTEGER
      );
      CREATE TABLE IF NOT EXISTS membership_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guildId TEXT NOT NULL,
        guildName TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL,
        plan TEXT NOT NULL DEFAULT '',
        durationLabel TEXT NOT NULL DEFAULT '',
        expiresAt INTEGER,
        actorId TEXT,
        note TEXT NOT NULL DEFAULT '',
        details TEXT NOT NULL DEFAULT '',
        createdAt INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_membership_history_guild ON membership_history(guildId, id DESC);
    `);

    const cols = this.db.prepare('PRAGMA table_info(memberships)').all().map(c => c.name);
    const addCol = (name, def) => {
      if (!cols.includes(name)) {
        this.db.exec(`ALTER TABLE memberships ADD COLUMN ${name} ${def}`);
      }
    };
    addCol('guildName', "TEXT NOT NULL DEFAULT ''");
    addCol('status', "TEXT NOT NULL DEFAULT 'active'");
    addCol('isLifetime', 'INTEGER NOT NULL DEFAULT 0');
    addCol('startedAt', 'INTEGER NOT NULL DEFAULT 0');
    addCol('addedBy', 'TEXT');
    addCol('updatedBy', 'TEXT');
    addCol('updatedAt', 'INTEGER NOT NULL DEFAULT 0');
    addCol('remindersEnabled', 'INTEGER NOT NULL DEFAULT 1');
    addCol('reminder7dSentAt', 'INTEGER');
    addCol('reminder1dSentAt', 'INTEGER');
  }

  migrateLegacy() {
    const now = Date.now();
    const rows = this.db.prepare('SELECT * FROM memberships').all();
    if (!rows.length) return;

    const upd = this.db.prepare(`
      UPDATE memberships
      SET startedAt = CASE WHEN startedAt = 0 THEN createdAt ELSE startedAt END,
          updatedAt = CASE WHEN updatedAt = 0 THEN createdAt ELSE updatedAt END,
          status = CASE
            WHEN status = 'removed' THEN 'removed'
            WHEN isLifetime = 1 THEN 'active'
            WHEN expiresAt IS NOT NULL AND expiresAt <= ? THEN 'expired'
            ELSE 'active'
          END
      WHERE startedAt = 0 OR updatedAt = 0 OR (status = 'active' AND isLifetime = 0 AND expiresAt IS NOT NULL AND expiresAt <= ?)
    `);
    const countHist = this.db.prepare('SELECT COUNT(*) c FROM membership_history WHERE guildId=?');
    const insHist = this.db.prepare(`
      INSERT INTO membership_history (guildId, guildName, action, plan, durationLabel, expiresAt, actorId, note, details, createdAt)
      VALUES (?, ?, 'added', ?, ?, ?, ?, ?, 'Migrated from legacy membership record', ?)
    `);

    const tx = this.db.transaction(() => {
      upd.run(now, now);
      for (const r of rows) {
        if (countHist.get(r.guildId).c === 0) {
          insHist.run(
            r.guildId,
            r.guildName || '',
            r.plan || 'Premium',
            r.isLifetime ? 'Lifetime' : `${r.durationDays || 30} days`,
            r.expiresAt ?? null,
            r.addedBy || null,
            r.note || '',
            r.createdAt || now
          );
        }
      }
    });
    tx();
  }

  getConfiguredPlans() {
    try {
      const cfg = this.ownerConfigGetter?.() || {};
      const custom = Array.isArray(cfg.membershipPlans) ? cfg.membershipPlans.map(p => String(p || '').trim()).filter(Boolean) : [];
      if (custom.length) return [...new Set(custom)];
    } catch { }
    return [...DEFAULT_PLANS];
  }

  validatePlan(rawPlan) {
    const input = String(rawPlan || '').trim();
    if (!input) throw new Error('Membership plan is required.');
    const plans = this.getConfiguredPlans();
    const match = plans.find(p => p.toLowerCase() === input.toLowerCase());
    if (!match) {
      throw new Error(`Invalid membership plan "${input}". Allowed plans: ${plans.join(', ')}.`);
    }
    return match;
  }

  parseDuration(duration, customDays = null) {
    const key = String(duration || '').trim().toLowerCase();
    if (!key) {
      throw new Error('Duration is required (7d, 30d, 1y, lifetime, or custom-days).');
    }
    if (DURATION_PRESETS[key]) {
      return { ...DURATION_PRESETS[key], key };
    }
    if (key === 'custom-days' || key === 'custom') {
      if (customDays === null || customDays === undefined || customDays === '') {
        throw new Error(`Specify custom_days between 1 and ${MAX_CUSTOM_DAYS} when using custom-days.`);
      }
      const n = Number(customDays);
      if (!Number.isInteger(n) || n < 1 || n > MAX_CUSTOM_DAYS) {
        throw new Error(`Custom duration must be a whole number of days between 1 and ${MAX_CUSTOM_DAYS}.`);
      }
      return { days: n, lifetime: false, label: `${n} day${n === 1 ? '' : 's'}`, key: 'custom-days' };
    }
    // Also reject bare numbers/strings that aren't explicit presets unless formatted cleanly as Nd? No, require explicit valid choice or custom-days.
    throw new Error(`Invalid duration "${duration}". Use 7d, 30d, 1y, lifetime, or custom-days.`);
  }

  getEntitlementsForPlan(planName) {
    // Only map real existing AunXz server entitlements (command cooldown bypass).
    return {
      plan: planName,
      cooldownBypass: true,
      summary: 'Command cooldown bypass (active AunXz entitlement)'
    };
  }

  normalizeRow(row, now = Date.now()) {
    if (!row) return null;
    const isLifetime = Boolean(row.isLifetime);
    let effectiveStatus = row.status || 'active';
    if (effectiveStatus !== 'removed') {
      if (isLifetime) effectiveStatus = 'active';
      else if (row.expiresAt && Number(row.expiresAt) > now) effectiveStatus = 'active';
      else effectiveStatus = 'expired';
    }
    return {
      ...row,
      isLifetime,
      remindersEnabled: row.remindersEnabled !== 0,
      status: effectiveStatus,
      isActive: effectiveStatus === 'active',
      entitlements: effectiveStatus === 'active' ? this.getEntitlementsForPlan(row.plan) : null
    };
  }

  getMembership(guildId) {
    const id = String(guildId || '').trim();
    if (!id) return null;
    const row = this.db.prepare('SELECT * FROM memberships WHERE guildId=?').get(id);
    return this.normalizeRow(row);
  }

  hasActiveMembership(guildId) {
    const m = this.getMembership(guildId);
    return Boolean(m && m.isActive);
  }

  getHistory(guildId, limit = 50) {
    return this.db.prepare('SELECT * FROM membership_history WHERE guildId=? ORDER BY createdAt ASC, id ASC LIMIT ?')
      .all(String(guildId || '').trim(), Math.max(1, Math.min(200, Number(limit) || 50)));
  }

  listMemberships({ search = '', sort = 'newest', page = 1, pageSize = 4, includeRemoved = false } = {}) {
    const now = Date.now();
    const raw = this.db.prepare('SELECT * FROM memberships').all().map(r => this.normalizeRow(r, now));
    let rows = includeRemoved ? raw : raw.filter(r => r.status !== 'removed');

    const q = String(search || '').trim().toLowerCase();
    if (q) {
      rows = rows.filter(r =>
        String(r.guildId).toLowerCase().includes(q) ||
        String(r.guildName || '').toLowerCase().includes(q) ||
        String(r.plan || '').toLowerCase().includes(q)
      );
    }

    if (sort === 'oldest') {
      rows.sort((a, b) => (a.startedAt || a.createdAt) - (b.startedAt || b.createdAt));
    } else if (sort === 'az') {
      rows.sort((a, b) => (a.guildName || a.guildId).localeCompare(b.guildName || b.guildId));
    } else if (sort === 'za') {
      rows.sort((a, b) => (b.guildName || b.guildId).localeCompare(a.guildName || a.guildId));
    } else {
      rows.sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
    }

    const total = rows.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(totalPages, Math.max(1, Number(page) || 1));
    const items = rows.slice((safePage - 1) * pageSize, safePage * pageSize);

    return { items, total, page: safePage, totalPages };
  }

  async resolveGuildName(client, guildId, fallback = '') {
    if (!client || !guildId) return fallback || '';
    const cached = client.guilds?.cache?.get(guildId);
    if (cached?.name) return cached.name;
    const fetched = await client.guilds?.fetch?.(guildId).catch(() => null);
    return fetched?.name || fallback || '';
  }

  async notifyGuildOwner(client, guildId, { title, body, note = null, accentColor = v2ui.DEFAULT_COLORS.info }) {
    if (!client) return { attempted: true, sent: false, error: 'Discord client unavailable.' };
    try {
      const guild = client.guilds?.cache?.get(guildId) || await client.guilds?.fetch?.(guildId).catch(() => null);
      if (!guild) return { attempted: true, sent: false, error: 'AunXz is not in that server to resolve the owner.' };
      const ownerId = guild.ownerId;
      if (!ownerId) return { attempted: true, sent: false, error: 'Server owner ID could not be resolved.' };
      const user = client.users?.cache?.get(ownerId) || await client.users?.fetch?.(ownerId).catch(() => null);
      if (!user) return { attempted: true, sent: false, error: `Could not fetch owner <@${ownerId}>.` };
      const payload = v2ui.v2Payload({
        container: v2ui.noticeContainer({ title, body, note, accentColor }),
        ephemeral: false
      });
      await user.send(payload);
      return { attempted: true, sent: true, ownerId, ownerTag: user.tag || user.username };
    } catch (err) {
      return { attempted: true, sent: false, error: String(err?.message || err || 'DM rejected by user privacy settings.') };
    }
  }

  addMembership({ guildId, guildName = '', plan = 'Premium', duration = '30d', customDays = null, note = '', actorId = null, remindersEnabled = true } = {}) {
    const id = String(guildId || '').trim();
    if (!v2ui.isValidSnowflake(id)) {
      throw new Error('Invalid Discord server ID. Provide a valid 17–20 digit snowflake.');
    }
    const validPlan = this.validatePlan(plan);
    const dur = this.parseDuration(duration, customDays);
    const now = Date.now();
    const cleanNote = String(note || '').trim().slice(0, 500);
    const expiresAt = dur.lifetime ? null : now + dur.days * DAY_MS;

    const tx = this.db.transaction(() => {
      const existing = this.db.prepare('SELECT * FROM memberships WHERE guildId=?').get(id);
      const resolvedName = guildName || existing?.guildName || '';
      const createdAt = existing?.createdAt || now;
      this.db.prepare(`
        INSERT INTO memberships (
          guildId, guildName, plan, status, isLifetime, durationDays, startedAt, createdAt, expiresAt, note,
          addedBy, updatedBy, updatedAt, remindersEnabled, reminder7dSentAt, reminder1dSentAt
        ) VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
        ON CONFLICT(guildId) DO UPDATE SET
          guildName = CASE WHEN excluded.guildName <> '' THEN excluded.guildName ELSE memberships.guildName END,
          plan = excluded.plan,
          status = 'active',
          isLifetime = excluded.isLifetime,
          durationDays = excluded.durationDays,
          startedAt = excluded.startedAt,
          expiresAt = excluded.expiresAt,
          note = excluded.note,
          addedBy = COALESCE(memberships.addedBy, excluded.addedBy),
          updatedBy = excluded.updatedBy,
          updatedAt = excluded.updatedAt,
          remindersEnabled = excluded.remindersEnabled,
          reminder7dSentAt = NULL,
          reminder1dSentAt = NULL
      `).run(
        id, resolvedName, validPlan, dur.lifetime ? 1 : 0, dur.days || 0,
        now, createdAt, expiresAt, cleanNote,
        actorId ? String(actorId) : null, actorId ? String(actorId) : null, now,
        remindersEnabled ? 1 : 0
      );

      this.db.prepare(`
        INSERT INTO membership_history (guildId, guildName, action, plan, durationLabel, expiresAt, actorId, note, details, createdAt)
        VALUES (?, ?, 'added', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, resolvedName, validPlan, dur.label, expiresAt,
        actorId ? String(actorId) : null, cleanNote,
        `Activated ${validPlan} (${dur.label})`, now
      );
    });
    tx();
    this.auditFn?.({ userId: actorId, command: 'membership_add', guildId: id, args: `${validPlan} ${dur.label}` });
    return this.getMembership(id);
  }

  extendMembership({ guildId, guildName = '', duration, customDays = null, actorId = null, note = '' } = {}) {
    const id = String(guildId || '').trim();
    if (!v2ui.isValidSnowflake(id)) {
      throw new Error('Invalid Discord server ID. Provide a valid 17–20 digit snowflake.');
    }
    const dur = this.parseDuration(duration, customDays);
    const now = Date.now();
    const cleanNote = String(note || '').trim().slice(0, 500);

    const tx = this.db.transaction(() => {
      const existing = this.getMembership(id);
      if (!existing || existing.status === 'removed') {
        throw new Error(`No existing membership found for server \`${id}\`. Use /membership add first.`);
      }
      if (existing.isLifetime && dur.lifetime) {
        throw new Error('This server already has a Lifetime membership.');
      }

      const resolvedName = guildName || existing.guildName || '';
      let nextExpiresAt = null;
      let nextLifetime = 0;
      let nextDays = existing.durationDays || 0;

      if (dur.lifetime) {
        nextLifetime = 1;
        nextExpiresAt = null;
      } else {
        // Active unexpired membership adds to existing expiry; expired membership starts from now.
        const baseTime = (!existing.isLifetime && existing.expiresAt && Number(existing.expiresAt) > now)
          ? Number(existing.expiresAt)
          : now;
        nextExpiresAt = baseTime + dur.days * DAY_MS;
        nextDays = Math.max(1, Math.round((nextExpiresAt - existing.startedAt) / DAY_MS));
      }

      this.db.prepare(`
        UPDATE memberships
        SET guildName = CASE WHEN ? <> '' THEN ? ELSE guildName END,
            status = 'active',
            isLifetime = ?,
            durationDays = ?,
            expiresAt = ?,
            note = CASE WHEN ? <> '' THEN ? ELSE note END,
            updatedBy = ?,
            updatedAt = ?,
            reminder7dSentAt = CASE WHEN ? IS NOT NULL AND (? - ?) > ? THEN NULL ELSE reminder7dSentAt END,
            reminder1dSentAt = CASE WHEN ? IS NOT NULL AND (? - ?) > ? THEN NULL ELSE reminder1dSentAt END
        WHERE guildId = ?
      `).run(
        resolvedName, resolvedName, nextLifetime, nextDays, nextExpiresAt,
        cleanNote, cleanNote, actorId ? String(actorId) : null, now,
        nextExpiresAt, nextExpiresAt, now, 7 * DAY_MS,
        nextExpiresAt, nextExpiresAt, now, 1 * DAY_MS,
        id
      );

      this.db.prepare(`
        INSERT INTO membership_history (guildId, guildName, action, plan, durationLabel, expiresAt, actorId, note, details, createdAt)
        VALUES (?, ?, 'extended', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, resolvedName, existing.plan, dur.label, nextExpiresAt,
        actorId ? String(actorId) : null, cleanNote,
        existing.isActive ? `Extended active membership by ${dur.label}` : `Renewed expired membership from now (${dur.label})`,
        now
      );
    });
    tx();
    this.auditFn?.({ userId: actorId, command: 'membership_extend', guildId: id, args: dur.label });
    return this.getMembership(id);
  }

  changePlan({ guildId, guildName = '', plan, duration = null, customDays = null, actorId = null, note = '' } = {}) {
    const id = String(guildId || '').trim();
    if (!v2ui.isValidSnowflake(id)) {
      throw new Error('Invalid Discord server ID.');
    }
    const validPlan = this.validatePlan(plan);
    const dur = duration ? this.parseDuration(duration, customDays) : null;
    const now = Date.now();
    const cleanNote = String(note || '').trim().slice(0, 500);

    const tx = this.db.transaction(() => {
      const existing = this.getMembership(id);
      if (!existing || existing.status === 'removed') {
        throw new Error(`No active or expired membership found for server \`${id}\`.`);
      }
      const resolvedName = guildName || existing.guildName || '';
      let nextExpiresAt = existing.expiresAt;
      let nextLifetime = existing.isLifetime ? 1 : 0;
      let nextStatus = existing.status;

      if (dur) {
        if (dur.lifetime) {
          nextLifetime = 1;
          nextExpiresAt = null;
          nextStatus = 'active';
        } else {
          nextLifetime = 0;
          nextExpiresAt = now + dur.days * DAY_MS;
          nextStatus = 'active';
        }
      }

      this.db.prepare(`
        UPDATE memberships
        SET guildName = CASE WHEN ? <> '' THEN ? ELSE guildName END,
            plan = ?,
            status = ?,
            isLifetime = ?,
            expiresAt = ?,
            note = CASE WHEN ? <> '' THEN ? ELSE note END,
            updatedBy = ?,
            updatedAt = ?
        WHERE guildId = ?
      `).run(
        resolvedName, resolvedName, validPlan, nextStatus, nextLifetime, nextExpiresAt,
        cleanNote, cleanNote, actorId ? String(actorId) : null, now, id
      );

      this.db.prepare(`
        INSERT INTO membership_history (guildId, guildName, action, plan, durationLabel, expiresAt, actorId, note, details, createdAt)
        VALUES (?, ?, 'plan_changed', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, resolvedName, validPlan, dur ? dur.label : 'Expiry preserved', nextExpiresAt,
        actorId ? String(actorId) : null, cleanNote,
        `Changed plan from ${existing.plan} to ${validPlan}${dur ? ` with duration ${dur.label}` : ' (kept existing expiry)'}`,
        now
      );
    });
    tx();
    this.auditFn?.({ userId: actorId, command: 'membership_plan', guildId: id, args: validPlan });
    return this.getMembership(id);
  }

  removeMembership({ guildId, actorId = null, note = '' } = {}) {
    const id = String(guildId || '').trim();
    if (!v2ui.isValidSnowflake(id)) {
      throw new Error('Invalid Discord server ID. Provide a valid 17–20 digit snowflake.');
    }
    const now = Date.now();
    const cleanNote = String(note || '').trim().slice(0, 500);

    let removedRecord = null;
    const tx = this.db.transaction(() => {
      const existing = this.getMembership(id);
      if (!existing || existing.status === 'removed') {
        throw new Error(`Server \`${id}\` does not have an active or existing membership to remove.`);
      }
      this.db.prepare(`
        UPDATE memberships
        SET status = 'removed',
            updatedBy = ?,
            updatedAt = ?
        WHERE guildId = ?
      `).run(actorId ? String(actorId) : null, now, id);

      this.db.prepare(`
        INSERT INTO membership_history (guildId, guildName, action, plan, durationLabel, expiresAt, actorId, note, details, createdAt)
        VALUES (?, ?, 'removed', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, existing.guildName || '', existing.plan,
        existing.isLifetime ? 'Lifetime' : 'Ended',
        existing.expiresAt, actorId ? String(actorId) : null, cleanNote,
        `Removed ${existing.plan} membership`, now
      );
      removedRecord = this.getMembership(id);
    });
    tx();
    this.auditFn?.({ userId: actorId, command: 'membership_remove', guildId: id });
    return removedRecord;
  }

  async runExpiryTick({ client = null, now = Date.now() } = {}) {
    const activeNonLifetime = this.db.prepare(`
      SELECT * FROM memberships
      WHERE status = 'active' AND isLifetime = 0 AND expiresAt IS NOT NULL
    `).all();

    const expiredIds = [];
    const reminders7d = [];
    const reminders1d = [];

    const markExpired = this.db.prepare(`UPDATE memberships SET status='expired', updatedAt=? WHERE guildId=? AND status='active'`);
    const insHist = this.db.prepare(`
      INSERT INTO membership_history (guildId, guildName, action, plan, durationLabel, expiresAt, actorId, note, details, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, NULL, '', ?, ?)
    `);
    const claim7d = this.db.prepare(`UPDATE memberships SET reminder7dSentAt=?, updatedAt=? WHERE guildId=? AND status='active' AND reminder7dSentAt IS NULL`);
    const claim1d = this.db.prepare(`UPDATE memberships SET reminder1dSentAt=?, updatedAt=? WHERE guildId=? AND status='active' AND reminder1dSentAt IS NULL`);

    const tx = this.db.transaction(() => {
      for (const row of activeNonLifetime) {
        const remaining = Number(row.expiresAt) - now;
        if (remaining <= 0) {
          const res = markExpired.run(now, row.guildId);
          if (res.changes > 0) {
            insHist.run(row.guildId, row.guildName || '', 'expired', row.plan, 'Expired', row.expiresAt, 'Membership expired automatically', now);
            expiredIds.push(row.guildId);
          }
          continue;
        }
        if (row.remindersEnabled !== 0) {
          if (remaining <= 1 * DAY_MS && !row.reminder1dSentAt) {
            const res = claim1d.run(now, now, row.guildId);
            if (res.changes > 0) {
              insHist.run(row.guildId, row.guildName || '', 'reminder_1d', row.plan, '1-day reminder', row.expiresAt, '1-day expiry reminder triggered', now);
              reminders1d.push(row);
            }
          } else if (remaining <= 7 * DAY_MS && !row.reminder7dSentAt) {
            const res = claim7d.run(now, now, row.guildId);
            if (res.changes > 0) {
              insHist.run(row.guildId, row.guildName || '', 'reminder_7d', row.plan, '7-day reminder', row.expiresAt, '7-day expiry reminder triggered', now);
              reminders7d.push(row);
            }
          }
        }
      }
    });
    tx();

    const dmResults = [];
    if (client) {
      for (const row of reminders7d) {
        const res = await this.notifyGuildOwner(client, row.guildId, {
          title: `${this.em('AUNXZ_WARNING')} AunXz Membership Expiring Soon (7 Days)`,
          body: `The **${row.plan}** membership for **${row.guildName || row.guildId}** expires <t:${v2ui.toUnix(row.expiresAt)}:R> (<t:${v2ui.toUnix(row.expiresAt)}:F>).`,
          note: `Server ID: ${row.guildId}`,
          accentColor: v2ui.DEFAULT_COLORS.warning
        });
        dmResults.push({ guildId: row.guildId, threshold: '7d', ...res });
      }
      for (const row of reminders1d) {
        const res = await this.notifyGuildOwner(client, row.guildId, {
          title: `${this.em('AUNXZ_WARNING')} AunXz Membership Expiring Tomorrow (1 Day)`,
          body: `The **${row.plan}** membership for **${row.guildName || row.guildId}** expires <t:${v2ui.toUnix(row.expiresAt)}:R> (<t:${v2ui.toUnix(row.expiresAt)}:F>).`,
          note: `Server ID: ${row.guildId}`,
          accentColor: v2ui.DEFAULT_COLORS.danger
        });
        dmResults.push({ guildId: row.guildId, threshold: '1d', ...res });
      }
    }

    return {
      expiredIds,
      reminders7d: reminders7d.map(r => r.guildId),
      reminders1d: reminders1d.map(r => r.guildId),
      dmResults
    };
  }

  buildListPayload({ session, search = '', sort = 'newest', page = 1, client = null } = {}) {
    const res = this.listMemberships({ search, sort, page, pageSize: 4 });
    const blocks = [];
    const metaParts = [
      `Showing ${res.items.length} of ${res.total} record${res.total === 1 ? '' : 's'}`,
      `Page ${res.page}/${res.totalPages}`,
      search ? `Search: "${search}"` : null,
      `Sort: ${sort}`
    ].filter(Boolean);

    blocks.push({
      type: 'text',
      content: [
        `## ${this.em('AUNXZ_DIAMOND')} MEMBERSHIPS`,
        `-# Server memberships managed by AunXz`,
        `-# ${metaParts.join(' • ')}`
      ].join('\n')
    });

    if (!res.items.length) {
      blocks.push({ type: 'separator', divider: true });
      blocks.push({ type: 'text', content: search ? 'No memberships matched your search.' : 'No memberships configured yet.' });
    } else {
      for (const m of res.items) {
        blocks.push({ type: 'separator', divider: false });
        const liveGuild = client?.guilds?.cache?.get(m.guildId);
        const name = liveGuild?.name || m.guildName || `Server ${m.guildId}`;
        const statusLabel = m.status === 'active' ? 'Active' : 'Expired';
        const expiryLabel = m.isLifetime
          ? 'Lifetime'
          : (m.expiresAt ? (m.isActive ? `Expires <t:${v2ui.toUnix(m.expiresAt)}:R>` : `Expired <t:${v2ui.toUnix(m.expiresAt)}:R>`) : 'No expiry');
        blocks.push({
          type: 'text',
          content: [
            `**${v2ui.clip(name, 80)}** • ${m.plan}`,
            `-# ${m.guildId} • ${statusLabel} • ${expiryLabel}`
          ].join('\n')
        });
      }
    }

    const token = session.token;
    blocks.push({ type: 'separator', divider: true });

    if (res.items.length) {
      const select = new v2ui.StringSelectMenuBuilder()
        .setCustomId(`axms:select:${token}`)
        .setPlaceholder('Choose a membership to inspect…')
        .addOptions(res.items.map(m => {
          const liveName = client?.guilds?.cache?.get(m.guildId)?.name || m.guildName || m.guildId;
          const optEmoji = this.compEm('AUNXZ_DIAMOND', client);
          return {
            label: `${liveName} • ${m.plan}`.slice(0, 100),
            value: m.guildId,
            description: `${m.guildId} • ${m.status}${m.isLifetime ? ' • Lifetime' : ''}`.slice(0, 100),
            ...(optEmoji ? { emoji: optEmoji } : {})
          };
        }));
      blocks.push({ type: 'row', row: new v2ui.ActionRowBuilder().addComponents(select) });
    }

    blocks.push({
      type: 'row',
      row: new v2ui.ActionRowBuilder().addComponents(
        new v2ui.ButtonBuilder().setCustomId(`axms:list:${token}:search`).setLabel('Search').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axms:list:${token}:sort`).setLabel('Sort').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axms:list:${token}:refresh`).setLabel('Refresh').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axms:list:${token}:close`).setLabel('Close').setStyle(v2ui.ButtonStyle.Danger)
      )
    });

    blocks.push({
      type: 'row',
      row: new v2ui.ActionRowBuilder().addComponents(
        new v2ui.ButtonBuilder().setCustomId(`axms:list:${token}:prev`).setLabel('Previous').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(res.page <= 1),
        new v2ui.ButtonBuilder().setCustomId(`axms:list:${token}:page`).setLabel(`${res.page}/${res.totalPages}`).setStyle(v2ui.ButtonStyle.Secondary).setDisabled(true),
        new v2ui.ButtonBuilder().setCustomId(`axms:list:${token}:next`).setLabel('Next').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(res.page >= res.totalPages)
      )
    });

    return v2ui.v2Payload({
      container: v2ui.buildContainer({ accentColor: v2ui.DEFAULT_COLORS.info, blocks }),
      ephemeral: true
    });
  }

  buildDetailPayload({ session, guildId, client = null, showBack = true } = {}) {
    const m = this.getMembership(guildId);
    if (!m) {
      return v2ui.v2Payload({
        container: v2ui.noticeContainer({
          title: `${this.em('AUNXZ_INFO')} Membership Not Found`,
          body: `No membership record exists for server \`${guildId}\`.`,
          accentColor: v2ui.DEFAULT_COLORS.warning,
          rows: showBack && session ? [
            new v2ui.ActionRowBuilder().addComponents(
              new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${guildId}:back`).setLabel('Back').setStyle(v2ui.ButtonStyle.Secondary)
            )
          ] : []
        }),
        ephemeral: true
      });
    }

    const liveGuild = client?.guilds?.cache?.get(m.guildId);
    const name = liveGuild?.name || m.guildName || `Server ${m.guildId}`;
    const iconUrl = liveGuild?.iconURL?.({ size: 256 }) || null;
    const statusLabel = m.status === 'active' ? 'Active' : m.status === 'removed' ? 'Removed' : 'Expired';
    const durationText = m.isLifetime
      ? 'Lifetime'
      : (m.expiresAt ? `<t:${v2ui.toUnix(m.expiresAt)}:F> (<t:${v2ui.toUnix(m.expiresAt)}:R>)` : 'Unavailable');

    const lines = [
      `## MEMBERSHIP DETAILS • ${v2ui.clip(name, 80)}`,
      `-# Server ID: ${m.guildId}`,
      `-# Plan: ${m.plan}`,
      `-# Status: ${statusLabel}`,
      `-# Entitlements: ${m.isActive ? 'Command cooldown bypass' : 'None (inactive)'}`,
      `-# Duration / Expiry: ${durationText}`,
      `-# Started: ${m.startedAt ? `<t:${v2ui.toUnix(m.startedAt)}:F>` : 'Unknown'}`,
      `-# Added by: ${m.addedBy ? `<@${m.addedBy}> (${m.addedBy})` : 'Unknown'}`,
      m.note ? `-# Note: ${v2ui.clip(m.note, 200)}` : null
    ].filter(Boolean).join('\n');

    const token = session.token;
    const blocks = [
      iconUrl ? { type: 'section', texts: [lines], thumbnailUrl: iconUrl } : { type: 'text', content: lines },
      { type: 'separator', divider: true },
      {
        type: 'row',
        row: new v2ui.ActionRowBuilder().addComponents(
          new v2ui.ButtonBuilder().setCustomId(`axms:detail:${token}:${m.guildId}:extend`).setLabel('Extend').setStyle(v2ui.ButtonStyle.Primary).setDisabled(m.status === 'removed' || m.isLifetime),
          new v2ui.ButtonBuilder().setCustomId(`axms:detail:${token}:${m.guildId}:plan`).setLabel('Change Plan').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(m.status === 'removed'),
          new v2ui.ButtonBuilder().setCustomId(`axms:detail:${token}:${m.guildId}:remove`).setLabel('Remove').setStyle(v2ui.ButtonStyle.Danger).setDisabled(m.status === 'removed'),
          new v2ui.ButtonBuilder().setCustomId(`axms:detail:${token}:${m.guildId}:history`).setLabel('History').setStyle(v2ui.ButtonStyle.Secondary)
        )
      }
    ];

    if (showBack) {
      blocks.push({
        type: 'row',
        row: new v2ui.ActionRowBuilder().addComponents(
          new v2ui.ButtonBuilder().setCustomId(`axms:detail:${token}:${m.guildId}:back`).setLabel('Back').setStyle(v2ui.ButtonStyle.Secondary)
        )
      });
    }

    return v2ui.v2Payload({
      container: v2ui.buildContainer({
        accentColor: m.isActive ? v2ui.DEFAULT_COLORS.success : v2ui.DEFAULT_COLORS.warning,
        blocks
      }),
      ephemeral: true
    });
  }

  buildHistoryPayload({ session, guildId, page = 1 } = {}) {
    const m = this.getMembership(guildId);
    const history = this.getHistory(guildId, 200);
    const perPage = 8;
    const totalPages = Math.max(1, Math.ceil(history.length / perPage));
    const safePage = Math.min(totalPages, Math.max(1, Number(page) || 1));
    const slice = history.slice((safePage - 1) * perPage, safePage * perPage);

    const lines = slice.length
      ? slice.map(h => `• **${h.action}** — ${h.plan || 'N/A'} (${h.durationLabel || '—'}) • ${h.actorId ? `<@${h.actorId}>` : 'System'} • <t:${v2ui.toUnix(h.createdAt)}:F>${h.details ? `\n  -# ${v2ui.clip(h.details, 140)}` : ''}`)
      : ['No history entries recorded for this server.'];

    const token = session.token;
    const nav = [
      new v2ui.ButtonBuilder().setCustomId(`axms:detail:${token}:${guildId}:view`).setLabel('Back').setStyle(v2ui.ButtonStyle.Secondary)
    ];
    if (totalPages > 1) {
      nav.push(
        new v2ui.ButtonBuilder().setCustomId(`axms:history:${token}:${guildId}:prev`).setLabel('Previous').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(safePage <= 1),
        new v2ui.ButtonBuilder().setCustomId(`axms:history:${token}:${guildId}:next`).setLabel('Next').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(safePage >= totalPages)
      );
    }

    return v2ui.v2Payload({
      container: v2ui.buildContainer({
        accentColor: v2ui.DEFAULT_COLORS.info,
        blocks: [
          {
            type: 'text',
            content: [
              `## MEMBERSHIP HISTORY • ${v2ui.clip(m?.guildName || guildId, 80)}`,
              `-# Server ID: ${guildId} • ${history.length} total event${history.length === 1 ? '' : 's'} • Page ${safePage}/${totalPages}`,
              lines.join('\n')
            ].join('\n')
          },
          { type: 'separator', divider: true },
          { type: 'row', row: new v2ui.ActionRowBuilder().addComponents(...nav) }
        ]
      }),
      ephemeral: true
    });
  }
}

module.exports = {
  DAY_MS,
  MAX_CUSTOM_DAYS,
  DEFAULT_PLANS,
  DURATION_PRESETS,
  MembershipService
};
