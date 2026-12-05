'use strict';
// AunXz Security — persistence (better-sqlite3).  Versioned migrations, validated per-guild config, cached reads.
const C = require('./catalog');
const F = require('./filters');

class ConfigError extends Error { constructor(m) { super(m); this.name = 'ConfigError'; } }
const SNOWFLAKE = /^\d{15,25}$/;

const MIGRATIONS = [
  {
    version: 1, name: 'security core tables', sql: `
    CREATE TABLE IF NOT EXISTS sec_modules (
      guildId TEXT NOT NULL, system TEXT NOT NULL, id TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, punishment TEXT, threshold INTEGER, windowSec INTEGER,
      cooldownSec INTEGER NOT NULL DEFAULT 0, exemptRoles TEXT NOT NULL DEFAULT '[]', exemptUsers TEXT NOT NULL DEFAULT '[]', exemptChannels TEXT NOT NULL DEFAULT '[]',
      settings TEXT NOT NULL DEFAULT '{}', alerts INTEGER NOT NULL DEFAULT 1, message TEXT, updatedAt INTEGER, updatedBy TEXT, version INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (guildId, system, id));
    CREATE TABLE IF NOT EXISTS sec_settings (guildId TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updatedAt INTEGER, updatedBy TEXT, version INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (guildId, key));
    CREATE TABLE IF NOT EXISTS sec_whitelist (guildId TEXT NOT NULL, targetType TEXT NOT NULL, targetId TEXT NOT NULL, scope TEXT NOT NULL, expiresAt INTEGER, addedBy TEXT, addedAt INTEGER, note TEXT, PRIMARY KEY (guildId, targetType, targetId, scope));
    CREATE TABLE IF NOT EXISTS sec_incidents (
      pk INTEGER PRIMARY KEY AUTOINCREMENT, guildId TEXT NOT NULL, caseNo INTEGER NOT NULL, system TEXT NOT NULL, eventId TEXT NOT NULL, actorId TEXT, actorTag TEXT, actorAvatar TEXT,
      action TEXT, targetId TEXT, targetDesc TEXT, resource TEXT, detectedAt INTEGER NOT NULL, reason TEXT, threshold TEXT, configuredPunishment TEXT, executedPunishment TEXT,
      success INTEGER, evidence TEXT, audit TEXT, whitelisted INTEGER NOT NULL DEFAULT 0, reviewed INTEGER NOT NULL DEFAULT 0, reviewedBy TEXT, reviewedAt INTEGER,
      testMode INTEGER NOT NULL DEFAULT 0, risk REAL, UNIQUE(guildId, caseNo));
    CREATE INDEX IF NOT EXISTS sec_inc_guild ON sec_incidents(guildId, detectedAt);
    CREATE INDEX IF NOT EXISTS sec_inc_actor ON sec_incidents(guildId, actorId);
    CREATE TABLE IF NOT EXISTS sec_counters (guildId TEXT NOT NULL, name TEXT NOT NULL, bucket INTEGER NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (guildId, name, bucket));
    CREATE TABLE IF NOT EXISTS sec_timeline (id INTEGER PRIMARY KEY AUTOINCREMENT, guildId TEXT NOT NULL, ts INTEGER NOT NULL, kind TEXT NOT NULL, system TEXT, actorId TEXT, refId TEXT, summary TEXT);
    CREATE INDEX IF NOT EXISTS sec_tl_guild ON sec_timeline(guildId, ts);
    CREATE TABLE IF NOT EXISTS sec_backups (id INTEGER PRIMARY KEY AUTOINCREMENT, guildId TEXT NOT NULL, name TEXT, kind TEXT NOT NULL, sections TEXT NOT NULL, data TEXT NOT NULL, createdAt INTEGER NOT NULL, createdBy TEXT);
    CREATE TABLE IF NOT EXISTS sec_changes (id INTEGER PRIMARY KEY AUTOINCREMENT, guildId TEXT NOT NULL, groupId TEXT NOT NULL, kind TEXT NOT NULL, targetId TEXT NOT NULL, before TEXT, after TEXT, appliedAt INTEGER NOT NULL, restoredAt INTEGER, note TEXT);
    CREATE INDEX IF NOT EXISTS sec_chg_group ON sec_changes(guildId, groupId);
    CREATE TABLE IF NOT EXISTS sec_resources (id INTEGER PRIMARY KEY AUTOINCREMENT, guildId TEXT NOT NULL, kind TEXT NOT NULL, resourceId TEXT NOT NULL, name TEXT, data TEXT NOT NULL, deletedAt INTEGER NOT NULL, restoredAt INTEGER, actorId TEXT);
    CREATE TABLE IF NOT EXISTS sec_vsessions (guildId TEXT NOT NULL, userId TEXT NOT NULL, mode TEXT NOT NULL, code TEXT, attempts INTEGER NOT NULL DEFAULT 0, createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'pending', PRIMARY KEY (guildId, userId));
    CREATE TABLE IF NOT EXISTS sec_risk (guildId TEXT NOT NULL, userId TEXT NOT NULL, score REAL NOT NULL DEFAULT 0, updatedAt INTEGER NOT NULL, PRIMARY KEY (guildId, userId));`
  },
  { version: 2, name: 'resource and verification indexes', sql: `CREATE INDEX IF NOT EXISTS sec_res_guild ON sec_resources(guildId, deletedAt); CREATE INDEX IF NOT EXISTS sec_vs_exp ON sec_vsessions(expiresAt);` }
];

const LOG_CATS = ['antinuke', 'automod', 'raid', 'verification', 'punishment', 'lockdown', 'config'];
const SETTING_DEFAULTS = {
  antinuke: { enabled: false, dmOwner: true, quarantineRoleId: null, timeoutMinutes: 60, lockdownLevel: 1, recovery: true, alertCooldownSec: 15 },
  automod: {
    enabled: false, allowDomains: [], blockDomains: [], customWords: [], slurWords: [], badWords: [], allowedInvites: [], protectedNames: [], protectedRoles: [],
    exemptRoles: [], exemptUsers: [], exemptChannels: [], quarantineRoleId: null, timeoutMinutes: 10, warnDm: true,
    defaultMessage: '{user}, your message was removed by AunXz AutoMod: {reason}.'
  },
  raid: {
    enabled: false, minAccountAgeDays: 3, verificationLevel: 0, autoLockdownLevel: 0, autoSlowmode: 0, quarantineNew: false, restrictJoins: false,
    notify: true, recoveryMinutes: 15, quarantineRoleId: null, notifyRoleIds: [], active: false, activeSince: null, activeReason: null, prevVerification: null, slowmodeGroups: []
  },
  verification: {
    enabled: false, mode: 'button', verifiedRoleId: null, unverifiedRoleId: null, channelId: null, messageId: null, timeoutMinutes: 15, minAccountAgeDays: 0,
    blockSuspicious: true, maxAttempts: 3, failAction: 'none', question: 'What is the server rule number one? (type the answer)', answers: [],
    title: 'Verify to enter', message: 'Press the button below to verify that you are a real member.', successMessage: 'You are verified. Welcome!', autoSetup: false
  },
  lockdown: {
    active: false, level: 0, lockdownId: null, startedAt: null, startedBy: null, reason: null, slowmodeSec: 10, slowmodeChannels: [], restrictChannels: [],
    restrictedPerms: ['MentionEveryone', 'ManageWebhooks'], emergencyPerms: ['Administrator', 'ManageGuild', 'ManageRoles', 'ManageChannels', 'ManageWebhooks', 'BanMembers', 'KickMembers'],
    quarantineRoleId: null, notifyRoleIds: [], tightenThresholds: true, autoExpireMinutes: 0
  },
  logs: { channels: {}, },
  engine: { testMode: false, trustedAnomaly: true },
  panel: { lastDashboard: null }
};

function validPunishments(system, id) {
  if (system === 'antinuke') { const e = C.ANTINUKE_BY_ID[id]; return e ? C.antinukePunishments(e) : null; }
  if (system === 'automod') { const f = F.FILTER_BY_ID[id]; return f ? F.filterPunishments(f) : null; }
  if (system === 'raid') return C.RAID_BY_ID[id] ? C.raidPunishments() : null;
  return null;
}
function moduleMeta(system, id) { return system === 'antinuke' ? C.ANTINUKE_BY_ID[id] : system === 'automod' ? F.FILTER_BY_ID[id] : system === 'raid' ? C.RAID_BY_ID[id] : null; }
function defaultsFor(system, id) {
  const m = moduleMeta(system, id); if (!m) return null;
  let punishment;
  if (system === 'antinuke') punishment = id === 'sus_trusted_compromise' ? 'strip_roles' : m.sev >= 3 ? 'ban' : m.sev === 2 ? 'timeout' : 'warn';
  else punishment = m.def;
  return { enabled: false, punishment, threshold: m.th, windowSec: m.win, cooldownSec: 0 };
}
const j = (s, d) => { try { const v = JSON.parse(s); return v ?? d; } catch { return d; } };
const idList = (v, name) => {
  if (!Array.isArray(v)) throw new ConfigError(`${name} must be a list`);
  const out = [...new Set(v.map(String))];
  if (out.length > 100) throw new ConfigError(`${name} is limited to 100 entries`);
  for (const x of out) if (!SNOWFLAKE.test(x)) throw new ConfigError(`${name}: "${x}" is not a valid ID`);
  return out;
};

class Store {
  constructor(sqlite, o = {}) {
    this.db = sqlite; this.now = o.now || Date.now; this.cache = new Map(); this.migrate();
    this.q = {};
  }
  migrate() {
    this.db.exec('CREATE TABLE IF NOT EXISTS sec_migrations (version INTEGER PRIMARY KEY, name TEXT, appliedAt INTEGER)');
    const done = new Set(this.db.prepare('SELECT version FROM sec_migrations').all().map(r => r.version));
    for (const m of MIGRATIONS) {
      if (done.has(m.version)) continue;
      this.db.transaction(() => { this.db.exec(m.sql); this.db.prepare('INSERT INTO sec_migrations(version,name,appliedAt) VALUES(?,?,?)').run(m.version, m.name, this.now()); })();
    }
  }
  schemaVersion() { return this.db.prepare('SELECT MAX(version) v FROM sec_migrations').get().v || 0; }
  invalidate(guildId, prefix) { for (const k of [...this.cache.keys()]) if (k.startsWith(`${guildId}:`) && (!prefix || k.startsWith(`${guildId}:${prefix}`))) this.cache.delete(k); }
  ping() { try { this.db.prepare('SELECT 1').get(); return true; } catch { return false; } }

  // ------------------------------------------------------------ modules
  _merge(system, id, r) {
    const d = defaultsFor(system, id); if (!d) return null;
    const valid = validPunishments(system, id);
    const problems = [];
    let punishment = d.punishment;
    if (r) {
      if (r.punishment && valid.includes(r.punishment)) punishment = r.punishment; else if (r.punishment) problems.push(`invalid punishment "${r.punishment}"`);
    }
    const settings = r ? j(r.settings, {}) : {};
    if (r && typeof settings !== 'object') problems.push('settings JSON broken');
    return {
      system, id, enabled: r ? !!r.enabled : false, punishment, threshold: r?.threshold ?? d.threshold, windowSec: r?.windowSec ?? d.windowSec, cooldownSec: r?.cooldownSec ?? 0,
      exemptRoles: r ? j(r.exemptRoles, []) : [], exemptUsers: r ? j(r.exemptUsers, []) : [], exemptChannels: r ? j(r.exemptChannels, []) : [],
      settings: settings && typeof settings === 'object' ? settings : {}, alerts: r ? !!r.alerts : true, message: r?.message || null,
      updatedAt: r?.updatedAt || null, updatedBy: r?.updatedBy || null, version: r?.version || 0, configured: !!r, problems
    };
  }
  allModules(g, system) {
    const key = `${g}:mods:${system}`; let m = this.cache.get(key); if (m) return m;
    const rows = new Map(this.db.prepare('SELECT * FROM sec_modules WHERE guildId=? AND system=?').all(g, system).map(r => [r.id, r]));
    m = new Map();
    const ids = system === 'antinuke' ? C.ANTINUKE : system === 'automod' ? F.FILTERS : C.RAID;
    for (const meta of ids) m.set(meta.id, this._merge(system, meta.id, rows.get(meta.id)));
    this.cache.set(key, m); return m;
  }
  getModule(g, system, id) { return this.allModules(g, system).get(id) || null; }
  validateModulePatch(system, id, p) {
    const meta = moduleMeta(system, id); if (!meta) throw new ConfigError(`Unknown ${system} module "${id}"`);
    const out = {};
    if ('enabled' in p) out.enabled = !!p.enabled;
    if ('punishment' in p) { const v = validPunishments(system, id); if (!v.includes(p.punishment)) throw new ConfigError(`"${p.punishment}" is not a valid punishment for ${meta.label}. Choose: ${v.join(', ')}`); out.punishment = p.punishment; }
    const num = (k, lo, hi, label) => { if (!(k in p)) return; const n = Number(p[k]); if (!Number.isFinite(n) || !Number.isInteger(n) || n < lo || n > hi) throw new ConfigError(`${label} must be a whole number between ${lo} and ${hi}`); out[k] = n; };
    num('threshold', 1, 100000, 'Threshold'); num('windowSec', 1, system === 'raid' ? 86400 : 3600, 'Timeframe (seconds)'); num('cooldownSec', 0, 86400, 'Cooldown (seconds)');
    for (const k of ['exemptRoles', 'exemptUsers', 'exemptChannels']) if (k in p) out[k] = idList(p[k], k);
    if ('alerts' in p) out.alerts = !!p.alerts;
    if ('message' in p) { if (p.message != null && String(p.message).length > 300) throw new ConfigError('Custom message is limited to 300 characters'); out.message = p.message ? String(p.message) : null; }
    if ('settings' in p) { if (typeof p.settings !== 'object' || Array.isArray(p.settings) || p.settings === null) throw new ConfigError('settings must be an object'); out.settings = p.settings; }
    return out;
  }
  _writeModule(g, system, id, merged, by) {
    this.db.prepare(`INSERT INTO sec_modules(guildId,system,id,enabled,punishment,threshold,windowSec,cooldownSec,exemptRoles,exemptUsers,exemptChannels,settings,alerts,message,updatedAt,updatedBy,version)
      VALUES(@g,@s,@id,@enabled,@punishment,@threshold,@windowSec,@cooldownSec,@exemptRoles,@exemptUsers,@exemptChannels,@settings,@alerts,@message,@at,@by,@version)
      ON CONFLICT(guildId,system,id) DO UPDATE SET enabled=@enabled,punishment=@punishment,threshold=@threshold,windowSec=@windowSec,cooldownSec=@cooldownSec,exemptRoles=@exemptRoles,
      exemptUsers=@exemptUsers,exemptChannels=@exemptChannels,settings=@settings,alerts=@alerts,message=@message,updatedAt=@at,updatedBy=@by,version=@version`).run({
      g, s: system, id, enabled: merged.enabled ? 1 : 0, punishment: merged.punishment, threshold: merged.threshold, windowSec: merged.windowSec, cooldownSec: merged.cooldownSec,
      exemptRoles: JSON.stringify(merged.exemptRoles), exemptUsers: JSON.stringify(merged.exemptUsers), exemptChannels: JSON.stringify(merged.exemptChannels),
      settings: JSON.stringify(merged.settings || {}), alerts: merged.alerts ? 1 : 0, message: merged.message, at: this.now(), by: by || null, version: (merged.version || 0) + 1
    });
  }
  setModule(g, system, id, patch, by) {
    const clean = this.validateModulePatch(system, id, patch);
    const before = this.getModule(g, system, id);
    const merged = { ...before, ...clean };
    if (clean.settings) merged.settings = { ...before.settings, ...clean.settings };
    this._writeModule(g, system, id, merged, by);
    this.invalidate(g, `mods:${system}`);
    const after = this.getModule(g, system, id);
    const diff = this.diffModule(before, after);
    if (diff.length) this.addTimeline(g, 'config', `${system}/${moduleMeta(system, id).label}: ${diff.join(', ')}`, { system, actorId: by, refId: id });
    return after;
  }
  bulkSetModules(g, system, ids, patch, by, note) {
    const before = Object.fromEntries(ids.map(i => [i, this.getModule(g, system, i)]));
    const clean = ids.map(i => [i, this.validateModulePatch(system, i, typeof patch === 'function' ? patch(this.getModule(g, system, i)) : patch)]);
    this.db.transaction(() => { for (const [i, c] of clean) this._writeModule(g, system, i, { ...before[i], ...c, settings: { ...before[i].settings, ...(c.settings || {}) } }, by); })();
    this.invalidate(g, `mods:${system}`);
    this.addTimeline(g, 'config', note || `${system}: bulk update of ${ids.length} modules`, { system, actorId: by });
    return ids.length;
  }
  resetModule(g, system, id, by) {
    this.db.prepare('DELETE FROM sec_modules WHERE guildId=? AND system=? AND id=?').run(g, system, id);
    this.invalidate(g, `mods:${system}`);
    this.addTimeline(g, 'config', `${system}/${moduleMeta(system, id)?.label || id}: reset to defaults`, { system, actorId: by, refId: id });
    return this.getModule(g, system, id);
  }
  diffModule(a, b) {
    const out = []; const L = C.PUNISH_LABEL;
    if (a.enabled !== b.enabled) out.push(b.enabled ? 'enabled' : 'disabled');
    if (a.punishment !== b.punishment) out.push(`punishment ${L[a.punishment]} → ${L[b.punishment]}`);
    if (a.threshold !== b.threshold) out.push(`threshold ${a.threshold} → ${b.threshold}`);
    if (a.windowSec !== b.windowSec) out.push(`timeframe ${a.windowSec}s → ${b.windowSec}s`);
    if (a.cooldownSec !== b.cooldownSec) out.push(`cooldown ${a.cooldownSec}s → ${b.cooldownSec}s`);
    for (const k of ['exemptRoles', 'exemptUsers', 'exemptChannels']) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out.push(`${k} updated`);
    if (a.alerts !== b.alerts) out.push(`alerts ${b.alerts ? 'on' : 'off'}`);
    if (a.message !== b.message) out.push('custom message updated');
    if (JSON.stringify(a.settings) !== JSON.stringify(b.settings)) out.push('extra settings updated');
    return out;
  }
  enabledCount(g, system) { return [...this.allModules(g, system).values()].filter(m => m.enabled).length; }

  // ------------------------------------------------------------ settings
  getSetting(g, key) {
    const ck = `${g}:set:${key}`; let v = this.cache.get(ck); if (v) return v;
    const def = SETTING_DEFAULTS[key]; if (!def) throw new ConfigError(`Unknown setting group "${key}"`);
    const r = this.db.prepare('SELECT * FROM sec_settings WHERE guildId=? AND key=?').get(g, key);
    const stored = r ? j(r.value, {}) : {};
    v = { ...structuredClone(def), ...(stored && typeof stored === 'object' ? stored : {}), _meta: { updatedAt: r?.updatedAt || null, updatedBy: r?.updatedBy || null, version: r?.version || 0 } };
    this.cache.set(ck, v); return v;
  }
  validateSetting(key, patch) {
    const def = SETTING_DEFAULTS[key]; if (!def) throw new ConfigError(`Unknown setting group "${key}"`);
    const out = {};
    for (const [k, val] of Object.entries(patch)) {
      if (k === '_meta') continue;
      if (!(k in def)) throw new ConfigError(`Unknown setting "${key}.${k}"`);
      const d = def[k];
      if (typeof d === 'boolean') out[k] = !!val;
      else if (typeof d === 'number') { const n = Number(val); if (!Number.isFinite(n)) throw new ConfigError(`${k} must be a number`); out[k] = n; }
      else if (Array.isArray(d)) { if (!Array.isArray(val)) throw new ConfigError(`${k} must be a list`); out[k] = val.map(x => String(x).trim()).filter(Boolean).slice(0, 500); }
      else if (d === null || typeof d === 'string') { if (val !== null && typeof val !== 'string' && typeof val !== 'number') throw new ConfigError(`${k} must be text`); out[k] = val === null ? null : String(val).slice(0, 1000); }
      else if (typeof d === 'object') { if (typeof val !== 'object' || val === null) throw new ConfigError(`${k} must be an object`); out[k] = val; }
    }
    const numRange = { minAccountAgeDays: [0, 365], verificationLevel: [0, 4], autoLockdownLevel: [0, 3], autoSlowmode: [0, 21600], recoveryMinutes: [1, 1440], timeoutMinutes: [1, 40320], lockdownLevel: [1, 3], level: [0, 3], slowmodeSec: [0, 21600], maxAttempts: [1, 10], autoExpireMinutes: [0, 10080], alertCooldownSec: [0, 3600] };
    for (const [k, [lo, hi]] of Object.entries(numRange)) if (k in out && key !== 'logs' && (!Number.isInteger(out[k]) || out[k] < lo || out[k] > hi)) throw new ConfigError(`${k} must be a whole number between ${lo} and ${hi}`);
    for (const k of Object.keys(out)) if (/RoleId$|ChannelId$|MessageId$/.test(k) && out[k] != null && !SNOWFLAKE.test(out[k])) throw new ConfigError(`${k} must be a valid ID`);
    for (const k of ['exemptRoles', 'exemptUsers', 'exemptChannels', 'notifyRoleIds', 'protectedRoles', 'slowmodeChannels', 'restrictChannels']) if (k in out) out[k] = idList(out[k], k);
    if (key === 'verification' && 'mode' in out && !['button', 'captcha', 'question'].includes(out.mode)) throw new ConfigError('Mode must be button, captcha or question');
    if (key === 'verification' && 'failAction' in out && !['none', 'kick'].includes(out.failAction)) throw new ConfigError('failAction must be none or kick');
    if (key === 'logs' && 'channels' in out) for (const [c, id] of Object.entries(out.channels)) { if (![...LOG_CATS, 'default'].includes(c)) throw new ConfigError(`Unknown log category ${c}`); if (id && !SNOWFLAKE.test(id)) throw new ConfigError('Invalid log channel ID'); }
    return out;
  }
  setSetting(g, key, patch, by, o = {}) {
    const clean = this.validateSetting(key, patch);
    const cur = this.getSetting(g, key); const { _meta, ...rest } = cur;
    const next = { ...rest, ...clean };
    this.db.prepare(`INSERT INTO sec_settings(guildId,key,value,updatedAt,updatedBy,version) VALUES(?,?,?,?,?,1)
      ON CONFLICT(guildId,key) DO UPDATE SET value=excluded.value,updatedAt=excluded.updatedAt,updatedBy=excluded.updatedBy,version=sec_settings.version+1`).run(g, key, JSON.stringify(next), this.now(), by || null);
    this.invalidate(g, `set:${key}`);
    if (!o.silent) {
      const changed = Object.keys(clean).filter(k => JSON.stringify(clean[k]) !== JSON.stringify(rest[k]));
      if (changed.length) this.addTimeline(g, 'config', `${key} settings changed: ${changed.join(', ')}`, { system: key, actorId: by });
    }
    return this.getSetting(g, key);
  }
  logChannel(g, cat) { const ch = this.getSetting(g, 'logs').channels || {}; return ch[cat] || ch.default || null; }

  // ------------------------------------------------------------ whitelist
  wlAdd(g, type, targetId, scope, o = {}) {
    if (!['user', 'role'].includes(type)) throw new ConfigError('Target must be a user or a role');
    if (!['antinuke', 'automod', 'raid', 'verification', 'other'].includes(scope)) throw new ConfigError('Scope must be antinuke, automod, raid, verification or other (there is no universal bypass)');
    if (!SNOWFLAKE.test(String(targetId))) throw new ConfigError('Invalid target ID');
    this.db.prepare(`INSERT INTO sec_whitelist(guildId,targetType,targetId,scope,expiresAt,addedBy,addedAt,note) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(guildId,targetType,targetId,scope) DO UPDATE SET expiresAt=excluded.expiresAt,addedBy=excluded.addedBy,addedAt=excluded.addedAt,note=excluded.note`).run(g, type, String(targetId), scope, o.expiresAt || null, o.by || null, this.now(), o.note || null);
    this.invalidate(g, 'wl'); this.addTimeline(g, 'config', `Trust: ${type} ${targetId} added to ${scope}${o.expiresAt ? ' (temporary)' : ''}`, { system: 'whitelist', actorId: o.by });
  }
  wlRemove(g, type, targetId, scope, by) {
    const r = this.db.prepare(`DELETE FROM sec_whitelist WHERE guildId=? AND targetType=? AND targetId=? ${scope ? 'AND scope=?' : ''}`).run(...[g, type, String(targetId), ...(scope ? [scope] : [])]);
    this.invalidate(g, 'wl'); if (r.changes) this.addTimeline(g, 'config', `Trust: ${type} ${targetId} removed${scope ? ` from ${scope}` : ''}`, { system: 'whitelist', actorId: by });
    return r.changes;
  }
  wlReset(g, scope, by) {
    const r = this.db.prepare(`DELETE FROM sec_whitelist WHERE guildId=? ${scope ? 'AND scope=?' : ''}`).run(...[g, ...(scope ? [scope] : [])]);
    this.invalidate(g, 'wl'); this.addTimeline(g, 'config', `Trust list reset${scope ? ` (${scope})` : ''}: ${r.changes} entries`, { system: 'whitelist', actorId: by }); return r.changes;
  }
  wlAll(g) {
    const key = `${g}:wl`; let v = this.cache.get(key);
    if (v && v.at > this.now() - 30000) return v.list;
    const now = this.now();
    this.db.prepare('DELETE FROM sec_whitelist WHERE guildId=? AND expiresAt IS NOT NULL AND expiresAt<=?').run(g, now);
    const list = this.db.prepare('SELECT * FROM sec_whitelist WHERE guildId=? ORDER BY scope,targetType,addedAt').all(g);
    this.cache.set(key, { at: now, list }); return list;
  }
  wlList(g, scope) { const now = this.now(); return this.wlAll(g).filter(e => (!scope || e.scope === scope) && (!e.expiresAt || e.expiresAt > now)); }
  wlMatch(g, userId, roleIds, scope) {
    const now = this.now(); const roles = new Set(roleIds || []);
    return this.wlAll(g).find(e => e.scope === scope && (!e.expiresAt || e.expiresAt > now) && ((e.targetType === 'user' && e.targetId === userId) || (e.targetType === 'role' && roles.has(e.targetId)))) || null;
  }

  // ------------------------------------------------------------ incidents
  addIncident(g, r) {
    const tx = this.db.transaction(() => {
      const caseNo = (this.db.prepare('SELECT COALESCE(MAX(caseNo),0)+1 n FROM sec_incidents WHERE guildId=?').get(g).n);
      this.db.prepare(`INSERT INTO sec_incidents(guildId,caseNo,system,eventId,actorId,actorTag,actorAvatar,action,targetId,targetDesc,resource,detectedAt,reason,threshold,configuredPunishment,executedPunishment,success,evidence,audit,whitelisted,testMode,risk)
        VALUES(@g,@caseNo,@system,@eventId,@actorId,@actorTag,@actorAvatar,@action,@targetId,@targetDesc,@resource,@at,@reason,@threshold,@cp,@ep,@success,@evidence,@audit,@wl,@test,@risk)`).run({
        g, caseNo, system: r.system, eventId: r.eventId, actorId: r.actorId || null, actorTag: r.actorTag || null, actorAvatar: r.actorAvatar || null, action: r.action || null,
        targetId: r.targetId || null, targetDesc: r.targetDesc || null, resource: r.resource || null, at: r.detectedAt || this.now(), reason: r.reason || null,
        threshold: JSON.stringify(r.threshold || {}), cp: r.configuredPunishment || null, ep: r.executedPunishment || null, success: r.success == null ? null : (r.success ? 1 : 0),
        evidence: JSON.stringify(r.evidence || {}), audit: JSON.stringify(r.audit || {}), wl: r.whitelisted ? 1 : 0, test: r.testMode ? 1 : 0, risk: r.risk ?? null
      });
      return caseNo;
    });
    const caseNo = tx();
    this.addTimeline(g, 'incident', `#${caseNo} ${r.system}/${r.eventId}${r.actorId ? ` by ${r.actorTag || r.actorId}` : ''}${r.executedPunishment ? ` → ${r.executedPunishment}${r.success === false ? ' (failed)' : ''}` : ''}${r.testMode ? ' [test]' : ''}`, { system: r.system, actorId: r.actorId, refId: String(caseNo) });
    return caseNo;
  }
  _inc(row) { return row && { ...row, threshold: j(row.threshold, {}), evidence: j(row.evidence, {}), audit: j(row.audit, {}), success: row.success == null ? null : !!row.success, whitelisted: !!row.whitelisted, reviewed: !!row.reviewed, testMode: !!row.testMode }; }
  getIncident(g, caseNo) { return this._inc(this.db.prepare('SELECT * FROM sec_incidents WHERE guildId=? AND caseNo=?').get(g, Number(caseNo))); }
  updateIncident(g, caseNo, patch) {
    const sets = []; const args = { g, c: Number(caseNo) };
    for (const [k, v] of Object.entries(patch)) { if (!['executedPunishment', 'success', 'evidence', 'audit', 'reason'].includes(k)) continue; sets.push(`${k}=@${k}`); args[k] = typeof v === 'object' ? JSON.stringify(v) : (typeof v === 'boolean' ? (v ? 1 : 0) : v); }
    if (sets.length) this.db.prepare(`UPDATE sec_incidents SET ${sets.join(',')} WHERE guildId=@g AND caseNo=@c`).run(args);
  }
  listIncidents(g, o = {}) {
    const where = ['guildId=@g']; const a = { g, lim: Math.min(o.limit || 10, 100), off: o.offset || 0 };
    if (o.system) { where.push('system=@system'); a.system = o.system; }
    if (o.userId) { where.push('(actorId=@u OR targetId=@u)'); a.u = o.userId; }
    if (o.since) { where.push('detectedAt>=@since'); a.since = o.since; }
    if (o.punished) where.push('executedPunishment IS NOT NULL AND testMode=0');
    if (!o.includeTests) where.push('testMode=0');
    return this.db.prepare(`SELECT * FROM sec_incidents WHERE ${where.join(' AND ')} ORDER BY caseNo DESC LIMIT @lim OFFSET @off`).all(a).map(r => this._inc(r));
  }
  countIncidents(g, o = {}) { return this.db.prepare(`SELECT COUNT(*) n FROM sec_incidents WHERE guildId=? AND testMode=0 ${o.system ? 'AND system=?' : ''}`).get(...[g, ...(o.system ? [o.system] : [])]).n; }
  markReviewed(g, caseNo, by) { return this.db.prepare('UPDATE sec_incidents SET reviewed=1,reviewedBy=?,reviewedAt=? WHERE guildId=? AND caseNo=?').run(by, this.now(), g, Number(caseNo)).changes; }
  recentPunishment(g, actorId, sinceMs) { return !!this.db.prepare('SELECT 1 FROM sec_incidents WHERE guildId=? AND actorId=? AND executedPunishment IS NOT NULL AND success=1 AND testMode=0 AND detectedAt>=?').get(g, actorId, this.now() - sinceMs); }

  // ------------------------------------------------------------ counters / stats
  bump(g, name, n = 1) {
    const bucket = Math.floor(this.now() / 3600000);
    this.db.prepare('INSERT INTO sec_counters(guildId,name,bucket,n) VALUES(?,?,?,?) ON CONFLICT(guildId,name,bucket) DO UPDATE SET n=n+excluded.n').run(g, name, bucket, n);
  }
  counters(g, sinceMs) {
    const since = sinceMs ? Math.floor((this.now() - sinceMs) / 3600000) : 0;
    const out = {}; for (const r of this.db.prepare('SELECT name, SUM(n) n FROM sec_counters WHERE guildId=? AND bucket>=? GROUP BY name').all(g, since)) out[r.name] = r.n; return out;
  }
  series(g, names, sinceMs, bucketMs) {
    const since = Math.floor((this.now() - sinceMs) / 3600000); const rows = this.db.prepare(`SELECT bucket,SUM(n) n FROM sec_counters WHERE guildId=? AND bucket>=? AND name IN (${names.map(() => '?').join(',')}) GROUP BY bucket`).all(g, since, ...names);
    const buckets = Math.max(1, Math.round(sinceMs / bucketMs)); const arr = Array(buckets).fill(0); const hb = bucketMs / 3600000; const nowH = Math.floor(this.now() / 3600000);
    for (const r of rows) { const idx = buckets - 1 - Math.floor((nowH - r.bucket) / hb); if (idx >= 0 && idx < buckets) arr[idx] += r.n; }
    return arr;
  }
  topTriggers(g, sinceMs, limit = 5) {
    return this.db.prepare(`SELECT system, eventId, COUNT(*) n FROM sec_incidents WHERE guildId=? AND testMode=0 ${sinceMs ? 'AND detectedAt>=?' : ''} GROUP BY system,eventId ORDER BY n DESC LIMIT ${limit | 0}`).all(...[g, ...(sinceMs ? [this.now() - sinceMs] : [])]);
  }

  // ------------------------------------------------------------ timeline
  addTimeline(g, kind, summary, o = {}) { this.db.prepare('INSERT INTO sec_timeline(guildId,ts,kind,system,actorId,refId,summary) VALUES(?,?,?,?,?,?,?)').run(g, this.now(), kind, o.system || null, o.actorId || null, o.refId || null, String(summary).slice(0, 500)); }
  listTimeline(g, o = {}) {
    const where = ['guildId=@g']; const a = { g, lim: Math.min(o.limit || 15, 100), off: o.offset || 0 };
    if (o.userId) { where.push('actorId=@u'); a.u = o.userId; } if (o.kind) { where.push('kind=@k'); a.k = o.kind; } if (o.system) { where.push('system=@s'); a.s = o.system; }
    return this.db.prepare(`SELECT * FROM sec_timeline WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT @lim OFFSET @off`).all(a);
  }

  // ------------------------------------------------------------ backups
  addBackup(g, name, kind, sections, data, by) {
    const id = this.db.prepare('INSERT INTO sec_backups(guildId,name,kind,sections,data,createdAt,createdBy) VALUES(?,?,?,?,?,?,?)').run(g, name || null, kind, JSON.stringify(sections), JSON.stringify(data), this.now(), by || null).lastInsertRowid;
    if (kind === 'auto') { const old = this.db.prepare("SELECT id FROM sec_backups WHERE guildId=? AND kind='auto' ORDER BY id DESC LIMIT -1 OFFSET 20").all(g); for (const o of old) this.db.prepare('DELETE FROM sec_backups WHERE id=?').run(o.id); }
    return Number(id);
  }
  listBackups(g) { return this.db.prepare('SELECT id,name,kind,sections,createdAt,createdBy,LENGTH(data) size FROM sec_backups WHERE guildId=? ORDER BY id DESC LIMIT 25').all(g).map(r => ({ ...r, sections: j(r.sections, []) })); }
  getBackup(g, id) { const r = this.db.prepare('SELECT * FROM sec_backups WHERE guildId=? AND id=?').get(g, Number(id)); return r && { ...r, sections: j(r.sections, []), data: j(r.data, {}) }; }
  deleteBackup(g, id) { return this.db.prepare('DELETE FROM sec_backups WHERE guildId=? AND id=?').run(g, Number(id)).changes; }
  dumpConfig(g, sections) {
    const data = {};
    for (const s of sections) {
      if (['antinuke', 'automod', 'raid'].includes(s)) data[s] = { modules: this.db.prepare('SELECT * FROM sec_modules WHERE guildId=? AND system=?').all(g, s), settings: this._rawSetting(g, s) };
      else if (s === 'verification') data[s] = { settings: this._rawSetting(g, 'verification') };
      else if (s === 'whitelist') data[s] = { entries: this.db.prepare('SELECT * FROM sec_whitelist WHERE guildId=?').all(g) };
      else if (s === 'logging') data[s] = { settings: this._rawSetting(g, 'logs') };
      else if (s === 'lockdown') data[s] = { settings: this._rawSetting(g, 'lockdown') };
    }
    return data;
  }
  _rawSetting(g, key) { const { _meta, ...rest } = this.getSetting(g, key); return rest; }
  restoreConfig(g, data, sections, by) {
    this.db.transaction(() => {
      for (const s of sections) {
        const d = data[s]; if (!d) continue;
        if (['antinuke', 'automod', 'raid'].includes(s)) {
          this.db.prepare('DELETE FROM sec_modules WHERE guildId=? AND system=?').run(g, s);
          for (const r of d.modules || []) this.db.prepare(`INSERT INTO sec_modules(guildId,system,id,enabled,punishment,threshold,windowSec,cooldownSec,exemptRoles,exemptUsers,exemptChannels,settings,alerts,message,updatedAt,updatedBy,version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
            .run(g, s, r.id, r.enabled, r.punishment, r.threshold, r.windowSec, r.cooldownSec, r.exemptRoles, r.exemptUsers, r.exemptChannels, r.settings, r.alerts, r.message, this.now(), by || null, (r.version || 0) + 1);
          this._putSetting(g, s, d.settings, by);
        } else if (s === 'verification') this._putSetting(g, 'verification', d.settings, by);
        else if (s === 'logging') this._putSetting(g, 'logs', d.settings, by);
        else if (s === 'lockdown') this._putSetting(g, 'lockdown', { ...d.settings, active: this._rawSetting(g, 'lockdown').active, level: this._rawSetting(g, 'lockdown').level, lockdownId: this._rawSetting(g, 'lockdown').lockdownId }, by);
        else if (s === 'whitelist') { this.db.prepare('DELETE FROM sec_whitelist WHERE guildId=?').run(g); for (const e of d.entries || []) this.db.prepare('INSERT INTO sec_whitelist(guildId,targetType,targetId,scope,expiresAt,addedBy,addedAt,note) VALUES(?,?,?,?,?,?,?,?)').run(g, e.targetType, e.targetId, e.scope, e.expiresAt, e.addedBy, e.addedAt, e.note); }
      }
    })();
    this.invalidate(g);
    this.addTimeline(g, 'config', `Configuration restored from backup (${sections.join(', ')})`, { system: 'backup', actorId: by });
  }
  _putSetting(g, key, value, by) {
    this.db.prepare(`INSERT INTO sec_settings(guildId,key,value,updatedAt,updatedBy,version) VALUES(?,?,?,?,?,1) ON CONFLICT(guildId,key) DO UPDATE SET value=excluded.value,updatedAt=excluded.updatedAt,updatedBy=excluded.updatedBy,version=sec_settings.version+1`).run(g, key, JSON.stringify(value), this.now(), by || null);
  }

  // ------------------------------------------------------------ lockdown change journal
  addChange(g, groupId, kind, targetId, before, after, note) { return Number(this.db.prepare('INSERT INTO sec_changes(guildId,groupId,kind,targetId,before,after,appliedAt,note) VALUES(?,?,?,?,?,?,?,?)').run(g, groupId, kind, String(targetId), JSON.stringify(before), JSON.stringify(after), this.now(), note || null).lastInsertRowid); }
  listChanges(g, groupId) { return this.db.prepare('SELECT * FROM sec_changes WHERE guildId=? AND groupId=? ORDER BY id').all(g, groupId).map(r => ({ ...r, before: j(r.before, null), after: j(r.after, null) })); }
  markChangeRestored(id) { this.db.prepare('UPDATE sec_changes SET restoredAt=? WHERE id=?').run(this.now(), id); }
  lastChangeGroup(g, prefix) { const r = this.db.prepare('SELECT groupId FROM sec_changes WHERE guildId=? AND groupId LIKE ? ORDER BY id DESC LIMIT 1').get(g, `${prefix}%`); return r?.groupId || null; }

  // ------------------------------------------------------------ resource snapshots (deleted channels / roles)
  saveResource(g, kind, resourceId, name, data, actorId) { return Number(this.db.prepare('INSERT INTO sec_resources(guildId,kind,resourceId,name,data,deletedAt,actorId) VALUES(?,?,?,?,?,?,?)').run(g, kind, String(resourceId), name, JSON.stringify(data), this.now(), actorId || null).lastInsertRowid); }
  listResources(g, limit = 25) { return this.db.prepare('SELECT * FROM sec_resources WHERE guildId=? AND restoredAt IS NULL ORDER BY id DESC LIMIT ?').all(g, limit).map(r => ({ ...r, data: j(r.data, {}) })); }
  getResource(g, id) { const r = this.db.prepare('SELECT * FROM sec_resources WHERE guildId=? AND id=?').get(g, Number(id)); return r && { ...r, data: j(r.data, {}) }; }
  markResourceRestored(id) { this.db.prepare('UPDATE sec_resources SET restoredAt=? WHERE id=?').run(this.now(), id); }
  pruneResources(g) { this.db.prepare('DELETE FROM sec_resources WHERE guildId=? AND id NOT IN (SELECT id FROM sec_resources WHERE guildId=? ORDER BY id DESC LIMIT 100)').run(g, g); }

  // ------------------------------------------------------------ verification sessions
  putSession(g, u, s) { this.db.prepare(`INSERT INTO sec_vsessions(guildId,userId,mode,code,attempts,createdAt,expiresAt,state) VALUES(?,?,?,?,0,?,?,'pending') ON CONFLICT(guildId,userId) DO UPDATE SET mode=excluded.mode,code=excluded.code,attempts=0,createdAt=excluded.createdAt,expiresAt=excluded.expiresAt,state='pending'`).run(g, u, s.mode, s.code || null, this.now(), s.expiresAt); }
  getSession(g, u) { return this.db.prepare('SELECT * FROM sec_vsessions WHERE guildId=? AND userId=?').get(g, u) || null; }
  updateSession(g, u, patch) { const sets = Object.keys(patch).map(k => `${k}=@${k}`).join(','); this.db.prepare(`UPDATE sec_vsessions SET ${sets} WHERE guildId=@g AND userId=@u`).run({ ...patch, g, u }); }
  deleteSession(g, u) { this.db.prepare('DELETE FROM sec_vsessions WHERE guildId=? AND userId=?').run(g, u); }
  expiredSessions(now = this.now()) { return this.db.prepare("SELECT * FROM sec_vsessions WHERE expiresAt<=? AND state='pending'").all(now); }

  // ------------------------------------------------------------ risk score (decays with a 1h half-life)
  getRisk(g, u) { const r = this.db.prepare('SELECT * FROM sec_risk WHERE guildId=? AND userId=?').get(g, u); if (!r) return 0; return r.score * Math.pow(0.5, (this.now() - r.updatedAt) / 3600000); }
  addRisk(g, u, delta) { const score = this.getRisk(g, u) + delta; this.db.prepare('INSERT INTO sec_risk(guildId,userId,score,updatedAt) VALUES(?,?,?,?) ON CONFLICT(guildId,userId) DO UPDATE SET score=excluded.score,updatedAt=excluded.updatedAt').run(g, u, score, this.now()); return score; }
  topRisk(g, limit = 5) { return this.db.prepare('SELECT userId,score,updatedAt FROM sec_risk WHERE guildId=? ORDER BY score DESC LIMIT 25').all(g).map(r => ({ userId: r.userId, score: r.score * Math.pow(0.5, (this.now() - r.updatedAt) / 3600000) })).filter(r => r.score >= 0.5).sort((a, b) => b.score - a.score).slice(0, limit); }
  purgeOld(days = 90) { const t = this.now() - days * 86400000; this.db.prepare('DELETE FROM sec_timeline WHERE ts<?').run(t); this.db.prepare('DELETE FROM sec_counters WHERE bucket<?').run(Math.floor(t / 3600000)); this.db.prepare('DELETE FROM sec_risk WHERE updatedAt<?').run(this.now() - 7 * 86400000); }
}

module.exports = { Store, ConfigError, MIGRATIONS, SETTING_DEFAULTS, LOG_CATS, validPunishments, moduleMeta, defaultsFor, SNOWFLAKE };
