'use strict';

const path = require('node:path');
const scanner = require('./emojiScanner');
const zipCodec = require('./zipCodec');
const v2ui = require('./v2ui');
const listSorting = require('./listSorting');

// Canonical AunXz Emoji Catalog. Every key uses stable AUNXZ_* naming; legacy keys map via aliases.
const BUILTIN_EMOJI_DEFS = [
  { key: 'AUNXZ_SUCCESS', name: 'success', defaultValue: '✅', aliases: ['success', 'ok', 'permit', 'vm_permit'] },
  { key: 'AUNXZ_WARNING', name: 'warning', defaultValue: '⚠️', aliases: ['warning', 'warn'] },
  { key: 'AUNXZ_ERROR', name: 'error', defaultValue: '❌', aliases: ['error'] },
  { key: 'AUNXZ_LOCKED', name: 'locked', defaultValue: '🔒', aliases: ['lock', 'ticket_close', 'vm_lock'] },
  { key: 'AUNXZ_UNLOCKED', name: 'unlocked', defaultValue: '🔓', aliases: ['unlock'] },
  { key: 'AUNXZ_INFO', name: 'info', defaultValue: 'ℹ️', aliases: ['info', 'vm_info'] },
  { key: 'AUNXZ_OWNER', name: 'owner', defaultValue: '👑', aliases: ['owner'] },
  { key: 'AUNXZ_SHIELD', name: 'shield', defaultValue: '🛡️', aliases: ['shield'] },
  { key: 'AUNXZ_DELETE', name: 'delete', defaultValue: '🗑️', aliases: ['delete', 'trash', 'vm_delete'] },
  { key: 'AUNXZ_ADD', name: 'add', defaultValue: '➕', aliases: ['add', 'add_member'] },
  { key: 'AUNXZ_REMOVE', name: 'remove', defaultValue: '➖', aliases: ['remove', 'remove_member'] },
  { key: 'AUNXZ_SETTINGS', name: 'settings', defaultValue: '⚙️', aliases: ['settings', 'edit'] },
  { key: 'AUNXZ_TOOLS', name: 'tools', defaultValue: '🛠️', aliases: ['tools', 'staff_controls'] },
  { key: 'AUNXZ_TOOLBOX', name: 'toolbox', defaultValue: '🧰', aliases: ['toolbox'] },
  { key: 'AUNXZ_ENABLED', name: 'enabled', defaultValue: '🟢', aliases: ['enabled', 'enable', 'on', 'online'] },
  { key: 'AUNXZ_DISABLED', name: 'disabled', defaultValue: '🔴', aliases: ['disabled', 'disable', 'off', 'offline'] },
  { key: 'AUNXZ_NEUTRAL', name: 'neutral', defaultValue: '⚪', aliases: ['neutral'] },
  { key: 'AUNXZ_BLOCKED', name: 'blocked', defaultValue: '⛔', aliases: ['blocked'] },
  { key: 'AUNXZ_SPAM', name: 'spam', defaultValue: '🚫', aliases: ['spam', 'reject', 'vm_reject'] },
  { key: 'AUNXZ_CANCEL', name: 'cancel', defaultValue: '✖️', aliases: ['cancel'] },
  { key: 'AUNXZ_DIAMOND', name: 'diamond', defaultValue: '💎', aliases: ['diamond', 'membership'] },
  { key: 'AUNXZ_STAR', name: 'star', defaultValue: '⭐', aliases: ['star'] },
  { key: 'AUNXZ_SPARKLES', name: 'sparkles', defaultValue: '✨', aliases: ['sparkles'] },
  { key: 'AUNXZ_PARTNER', name: 'partner', defaultValue: '🤝', aliases: ['partner'] },
  { key: 'AUNXZ_ALERT', name: 'alert', defaultValue: '🚨', aliases: ['alert', 'raid'] },
  { key: 'AUNXZ_LOADING', name: 'loading', defaultValue: '⏳', aliases: ['loading'] },
  { key: 'AUNXZ_TIMER', name: 'timer', defaultValue: '⏱️', aliases: ['timer'] },
  { key: 'AUNXZ_CLOCK', name: 'clock', defaultValue: '🕒', aliases: ['clock'] },
  { key: 'AUNXZ_MODERATION', name: 'moderation', defaultValue: '🔨', aliases: ['moderation'] },
  { key: 'AUNXZ_KICK', name: 'kick', defaultValue: '👢', aliases: ['kick', 'vm_kick'] },
  { key: 'AUNXZ_MUTE', name: 'mute', defaultValue: '🔇', aliases: ['mute'] },
  { key: 'AUNXZ_CLEAR', name: 'clear', defaultValue: '🧹', aliases: ['clear'] },
  { key: 'AUNXZ_SLOW', name: 'slow', defaultValue: '🐌', aliases: ['slow'] },
  { key: 'AUNXZ_LINK', name: 'link', defaultValue: '🔗', aliases: ['link'] },
  { key: 'AUNXZ_CAPS', name: 'caps', defaultValue: '🔠', aliases: ['caps'] },
  { key: 'AUNXZ_WEBHOOK', name: 'webhook', defaultValue: '🪝', aliases: ['webhook'] },
  { key: 'AUNXZ_HONEYPOT', name: 'honeypot', defaultValue: '🍯', aliases: ['honeypot'] },
  { key: 'AUNXZ_VOICE', name: 'voice', defaultValue: '🔊', aliases: ['voice'] },
  { key: 'AUNXZ_VOICE_MIC', name: 'voice_mic', defaultValue: '🎙️', aliases: ['voice_mic'] },
  { key: 'AUNXZ_MUSIC', name: 'music', defaultValue: '🎵', aliases: ['music'] },
  { key: 'AUNXZ_SPEAKING', name: 'speaking', defaultValue: '🗣️', aliases: ['speaking'] },
  { key: 'AUNXZ_TICKET', name: 'ticket', defaultValue: '🎫', aliases: ['ticket', 'ticket_open'] },
  { key: 'AUNXZ_CLAIM', name: 'claim', defaultValue: '🙋', aliases: ['claim', 'vm_claim'] },
  { key: 'AUNXZ_UNDO', name: 'undo', defaultValue: '↩️', aliases: ['undo', 'unclaim', 'vm_reset'] },
  { key: 'AUNXZ_LEVEL', name: 'level', defaultValue: '📈', aliases: ['level', 'chart'] },
  { key: 'AUNXZ_STATS', name: 'stats', defaultValue: '📊', aliases: ['stats'] },
  { key: 'AUNXZ_TROPHY', name: 'trophy', defaultValue: '🏆', aliases: ['trophy'] },
  { key: 'AUNXZ_PARTY', name: 'party', defaultValue: '🎉', aliases: ['party', 'giveaway'] },
  { key: 'AUNXZ_FINISH_FLAG', name: 'finish_flag', defaultValue: '🏁', aliases: ['finish_flag'] },
  { key: 'AUNXZ_WAVE', name: 'wave', defaultValue: '👋', aliases: ['wave'] },
  { key: 'AUNXZ_JOIN', name: 'member_join', defaultValue: '📥', aliases: ['member_join'] },
  { key: 'AUNXZ_LEAVE', name: 'member_leave', defaultValue: '📤', aliases: ['member_leave'] },
  { key: 'AUNXZ_HIDDEN', name: 'hidden', defaultValue: '🙈', aliases: ['hidden', 'hide', 'vm_hide'] },
  { key: 'AUNXZ_VISIBLE', name: 'visible', defaultValue: '👁️', aliases: ['visible', 'unhide'] },
  { key: 'AUNXZ_RENAME', name: 'rename', defaultValue: '✏️', aliases: ['rename', 'vm_rename'] },
  { key: 'AUNXZ_LIMIT', name: 'limit', defaultValue: '🔢', aliases: ['limit', 'vm_limit'] },
  { key: 'AUNXZ_TRANSFER', name: 'transfer', defaultValue: '🔁', aliases: ['transfer', 'vm_transfer'] },
  { key: 'AUNXZ_CATEGORY', name: 'category', defaultValue: '📁', aliases: ['category'] },
  { key: 'AUNXZ_BITRATE', name: 'bitrate', defaultValue: '📶', aliases: ['bitrate', 'vm_bitrate'] },
  { key: 'AUNXZ_REGION', name: 'region', defaultValue: '🌍', aliases: ['region'] },
  { key: 'AUNXZ_SAVE', name: 'save', defaultValue: '💾', aliases: ['save', 'vm_save'] },
  { key: 'AUNXZ_PANEL', name: 'panel', defaultValue: '🎛️', aliases: ['panel'] },
  { key: 'AUNXZ_LOGS', name: 'logs', defaultValue: '📜', aliases: ['logs'] },
  { key: 'AUNXZ_BOOST', name: 'boost', defaultValue: '🚀', aliases: ['boost'] },
  { key: 'AUNXZ_UNKNOWN', name: 'unknown', defaultValue: '❔', aliases: ['unknown'] },
  { key: 'AUNXZ_HELP', name: 'help', defaultValue: '📖', aliases: ['help'] },
  { key: 'AUNXZ_EMOJI', name: 'emoji', defaultValue: '😀', aliases: ['emoji'] },
  { key: 'AUNXZ_NOBODY', name: 'nobody', defaultValue: '🙅', aliases: ['nobody'] },
  { key: 'AUNXZ_ALREADY_GONE', name: 'already_gone', defaultValue: '😅', aliases: ['already_gone'] },
  { key: 'AUNXZ_BALLOON', name: 'balloon', defaultValue: '🎈', aliases: ['balloon'] },
  { key: 'AUNXZ_BIRTHDAY', name: 'birthday', defaultValue: '🎂', aliases: ['birthday'] },
  { key: 'AUNXZ_PREV', name: 'prev', defaultValue: '◀️', aliases: ['prev', 'back'] },
  { key: 'AUNXZ_NEXT', name: 'next', defaultValue: '▶️', aliases: ['next'] },
  { key: 'AUNXZ_FIRST', name: 'first', defaultValue: '⏮️', aliases: ['first'] },
  { key: 'AUNXZ_LAST', name: 'last', defaultValue: '⏭️', aliases: ['last'] },
  { key: 'AUNXZ_REFRESH', name: 'refresh', defaultValue: '🔄', aliases: ['refresh'] },
  { key: 'AUNXZ_SEARCH', name: 'search', defaultValue: '🔍', aliases: ['search'] },
  { key: 'AUNXZ_PACKAGE', name: 'package', defaultValue: '📦', aliases: ['package'] },
  { key: 'AUNXZ_TAG', name: 'tag', defaultValue: '🏷️', aliases: ['tag'] },
  { key: 'AUNXZ_IMAGE', name: 'image', defaultValue: '🖼️', aliases: ['image'] },
  { key: 'AUNXZ_RECYCLE', name: 'recycle', defaultValue: '♻️', aliases: ['recycle'] },
  { key: 'AUNXZ_ROBOT', name: 'robot', defaultValue: '🤖', aliases: ['robot'] },
  { key: 'AUNXZ_GAME', name: 'game', defaultValue: '🎮', aliases: ['game'] },
  { key: 'AUNXZ_CART', name: 'cart', defaultValue: '🛒', aliases: ['cart'] },
  { key: 'AUNXZ_GLOBE', name: 'globe', defaultValue: '🌐', aliases: ['globe'] },
  { key: 'AUNXZ_USER', name: 'user', defaultValue: '👤', aliases: ['user'] },
  { key: 'AUNXZ_CHAT', name: 'chat', defaultValue: '💬', aliases: ['chat'] },
  { key: 'AUNXZ_THEATER', name: 'theater', defaultValue: '🎭', aliases: ['theater'] },
  { key: 'AUNXZ_MEMO', name: 'memo', defaultValue: '📝', aliases: ['memo'] },
  { key: 'AUNXZ_PALETTE', name: 'palette', defaultValue: '🎨', aliases: ['palette'] },
  { key: 'AUNXZ_HOME', name: 'home', defaultValue: '🏠', aliases: ['home'] },
  { key: 'AUNXZ_CLIPBOARD', name: 'clipboard', defaultValue: '📋', aliases: ['clipboard'] },
  { key: 'AUNXZ_KEY', name: 'key', defaultValue: '🔑', aliases: ['key'] },
  { key: 'AUNXZ_DATABASE', name: 'database', defaultValue: '🗄️', aliases: ['database'] },
  { key: 'AUNXZ_BUG', name: 'bug', defaultValue: '🐞', aliases: ['bug'] },
  { key: 'AUNXZ_ID', name: 'id', defaultValue: '🆔', aliases: ['id'] },
  { key: 'AUNXZ_CALENDAR', name: 'calendar', defaultValue: '📅', aliases: ['calendar'] },
  { key: 'AUNXZ_MAIL', name: 'mail', defaultValue: '📨', aliases: ['mail'] },
  { key: 'AUNXZ_COUPON', name: 'coupon', defaultValue: '🎟️', aliases: ['coupon'] },
  { key: 'AUNXZ_RADIO', name: 'radio', defaultValue: '🔘', aliases: ['radio'] },
  { key: 'AUNXZ_TRIANGLE_DOWN', name: 'triangle_down', defaultValue: '🔻', aliases: ['triangle_down'] },
  { key: 'AUNXZ_BULLET_SQUARE', name: 'bullet_square', defaultValue: '▫️', aliases: ['bullet_square'] },
  { key: 'AUNXZ_TEXT_PREVIEW', name: 'text_preview', defaultValue: '💬', aliases: [] },
  { key: 'AUNXZ_PIN', name: 'pin', defaultValue: '📌', aliases: ['pin'] },
  { key: 'AUNXZ_SERVER', name: 'server', defaultValue: '🏛️', aliases: ['server'] },
  { key: 'AUNXZ_THREAD', name: 'thread', defaultValue: '🧵', aliases: ['thread'] }
];

// Normalize variation selectors for default value matching
function normEmoji(v) {
  return String(v || '').replace(/\uFE0F/g, '').trim();
}

const BY_KEY = new Map();
const ALIAS_TO_KEY = new Map();
const VALUE_TO_KEY = new Map();

for (const def of BUILTIN_EMOJI_DEFS) {
  BY_KEY.set(def.key, def);
  ALIAS_TO_KEY.set(def.key.toLowerCase(), def.key);
  ALIAS_TO_KEY.set(def.name.toLowerCase(), def.key);
  for (const a of def.aliases || []) {
    ALIAS_TO_KEY.set(a.toLowerCase(), def.key);
  }
  const n = normEmoji(def.defaultValue);
  if (n && !VALUE_TO_KEY.has(n)) {
    VALUE_TO_KEY.set(n, def.key);
  }
}
// Extra button arrow variants without FE0F
VALUE_TO_KEY.set('◀', 'AUNXZ_PREV');
VALUE_TO_KEY.set('▶', 'AUNXZ_NEXT');
VALUE_TO_KEY.set('⏮', 'AUNXZ_FIRST');
VALUE_TO_KEY.set('⏭', 'AUNXZ_LAST');
VALUE_TO_KEY.set('⏱', 'AUNXZ_TIMER');

function resolveKey(nameOrKey) {
  const raw = String(nameOrKey || '').trim();
  if (!raw) return null;
  if (BY_KEY.has(raw)) return raw;
  const upper = raw.toUpperCase();
  if (BY_KEY.has(upper)) return upper;
  const mapped = ALIAS_TO_KEY.get(raw.toLowerCase());
  if (mapped) return mapped;
  return null;
}

function defaultKeyForLiteral(rawEmoji) {
  const exact = VALUE_TO_KEY.get(normEmoji(rawEmoji));
  if (exact) return exact;
  const custom = String(rawEmoji || '').match(/^<a?:([A-Za-z0-9_~.-]+):(\d+)>$/);
  if (custom) {
    return `AUNXZ_CUSTOM_${custom[1].toUpperCase().replace(/[^A-Z0-9_]/g, '_')}_${custom[2]}`;
  }
  const cps = [...String(rawEmoji || '')].map(c => c.codePointAt(0).toString(16).toUpperCase()).join('_');
  return `AUNXZ_U_${cps || 'UNKNOWN'}`;
}

class EmojiRegistryService {
  constructor(db, { rootDir = path.join(__dirname, '..'), auditFn = null } = {}) {
    this.db = db;
    this.rootDir = rootDir;
    this.auditFn = auditFn;
    this.cache = new Map();
    this.pendingUsage = new Map();
    this.lastScan = null;
    this.ensureSchema();
    this.bootstrapBuiltins();
    this.migrateLegacyOverrides();
    this.reloadCache();
  }

  ensureSchema() {
    listSorting.ensureCustomOrderSchema(this.db);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS emoji_registry (
        key TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        defaultValue TEXT NOT NULL,
        currentValue TEXT NOT NULL,
        emojiType TEXT NOT NULL DEFAULT 'unicode',
        customName TEXT,
        customId TEXT,
        animated INTEGER NOT NULL DEFAULT 0,
        staticCount INTEGER NOT NULL DEFAULT 0,
        runtimeCount INTEGER NOT NULL DEFAULT 0,
        lastEditorId TEXT,
        updatedAt INTEGER
      );
      CREATE TABLE IF NOT EXISTS emoji_locations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        emojiKey TEXT NOT NULL,
        locationType TEXT NOT NULL,
        ownerLabel TEXT NOT NULL,
        propertyPath TEXT NOT NULL,
        occurrences INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS idx_emoji_locations_key ON emoji_locations(emojiKey);
      CREATE INDEX IF NOT EXISTS idx_emoji_locations_type ON emoji_locations(locationType);
      CREATE TABLE IF NOT EXISTS emoji_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        emojiKey TEXT NOT NULL,
        action TEXT NOT NULL,
        oldValue TEXT,
        newValue TEXT,
        actorId TEXT,
        details TEXT,
        createdAt INTEGER NOT NULL
      );
    `);
  }

  bootstrapBuiltins() {
    const insertStmt = this.db.prepare(`
      INSERT INTO emoji_registry (
        key, name, defaultValue, currentValue, emojiType, customName, customId, animated, staticCount, runtimeCount, lastEditorId, updatedAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, NULL)
      ON CONFLICT(key) DO UPDATE SET
        name = excluded.name,
        defaultValue = excluded.defaultValue
    `);
    // Note: DO UPDATE never overwrites currentValue, emojiType, customName, customId, animated, lastEditorId, or updatedAt!
    const tx = this.db.transaction(() => {
      for (const def of BUILTIN_EMOJI_DEFS) {
        const parsed = scanner.validateEmojiInput(def.defaultValue);
        insertStmt.run(
          def.key,
          def.name,
          def.defaultValue,
          def.defaultValue,
          parsed.type || 'unicode',
          parsed.customName || null,
          parsed.customId || null,
          parsed.animated ? 1 : 0
        );
      }
    });
    tx();
  }

  migrateLegacyOverrides() {
    const hasLegacy = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='emoji_overrides'").get();
    if (!hasLegacy) return;
    const rows = this.db.prepare('SELECT name, value FROM emoji_overrides').all();
    if (!rows.length) return;

    const getRow = this.db.prepare('SELECT * FROM emoji_registry WHERE key=?');
    const updRow = this.db.prepare(`
      UPDATE emoji_registry
      SET currentValue=?, emojiType=?, customName=?, customId=?, animated=?, updatedAt=COALESCE(updatedAt, ?)
      WHERE key=?
    `);

    const tx = this.db.transaction(() => {
      const now = Date.now();
      for (const r of rows) {
        const key = resolveKey(r.name);
        if (!key) continue;
        const existing = getRow.get(key);
        if (!existing) continue;
        // Preserve existing customized currentValue if already customized in emoji_registry
        if (existing.currentValue !== existing.defaultValue) continue;
        const parsed = scanner.validateEmojiInput(r.value);
        if (!parsed.valid) continue;
        updRow.run(
          parsed.value,
          parsed.type,
          parsed.customName,
          parsed.customId,
          parsed.animated ? 1 : 0,
          now,
          key
        );
      }
    });
    tx();
  }

  reloadCache() {
    this.cache.clear();
    const rows = this.db.prepare('SELECT * FROM emoji_registry').all();
    for (const r of rows) {
      this.cache.set(r.key, r);
    }
  }

  syncFromRepository(rootDir = this.rootDir) {
    const scan = scanner.scanRepository(rootDir);
    this.lastScan = scan;

    const perKeyLocations = new Map();
    const perKeyCounts = new Map();

    const addUsage = (key, locationType, ownerLabel, propertyPath) => {
      perKeyCounts.set(key, (perKeyCounts.get(key) || 0) + 1);
      if (!perKeyLocations.has(key)) perKeyLocations.set(key, new Map());
      const locKey = `${locationType}::${ownerLabel}::${propertyPath}`;
      const locMap = perKeyLocations.get(key);
      const cur = locMap.get(locKey);
      if (cur) cur.occurrences += 1;
      else locMap.set(locKey, { emojiKey: key, locationType, ownerLabel, propertyPath, occurrences: 1 });
    };

    for (const lookup of scan.keyLookupFindings) {
      const resolved = resolveKey(lookup.key) || lookup.key;
      addUsage(resolved, lookup.locationType, lookup.ownerLabel, lookup.propertyPath);
    }

    for (const lit of scan.literalFindings) {
      const key = defaultKeyForLiteral(lit.raw);
      addUsage(key, lit.locationType, lit.ownerLabel, lit.propertyPath);
    }

    const ensureDiscovered = this.db.prepare(`
      INSERT INTO emoji_registry (
        key, name, defaultValue, currentValue, emojiType, customName, customId, animated, staticCount, runtimeCount, lastEditorId, updatedAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL)
      ON CONFLICT(key) DO NOTHING
    `);
    const resetCounts = this.db.prepare('UPDATE emoji_registry SET staticCount = 0');
    const setCount = this.db.prepare('UPDATE emoji_registry SET staticCount = ? WHERE key = ?');
    const clearLocs = this.db.prepare('DELETE FROM emoji_locations');
    const insLoc = this.db.prepare('INSERT INTO emoji_locations (emojiKey, locationType, ownerLabel, propertyPath, occurrences) VALUES (?, ?, ?, ?, ?)');

    const tx = this.db.transaction(() => {
      for (const lit of scan.literalFindings) {
        const key = defaultKeyForLiteral(lit.raw);
        if (!BY_KEY.has(key)) {
          const parsed = scanner.validateEmojiInput(lit.raw);
          ensureDiscovered.run(
            key,
            (lit.customName || key.replace(/^AUNXZ_/, '')).toLowerCase(),
            lit.raw,
            lit.raw,
            parsed.valid ? parsed.type : (lit.type || 'unicode'),
            parsed.customName || lit.customName || null,
            parsed.customId || lit.customId || null,
            parsed.animated ? 1 : (lit.animated ? 1 : 0),
            0
          );
        }
      }
      resetCounts.run();
      clearLocs.run();
      for (const [key, count] of perKeyCounts.entries()) {
        setCount.run(count, key);
      }
      for (const locMap of perKeyLocations.values()) {
        for (const loc of locMap.values()) {
          insLoc.run(loc.emojiKey, loc.locationType, loc.ownerLabel, loc.propertyPath, loc.occurrences);
        }
      }
    });
    tx();
    this.reloadCache();

    return {
      scannedFiles: scan.scannedFiles,
      totalEntries: this.cache.size,
      totalLocations: [...perKeyLocations.values()].reduce((a, m) => a + m.size, 0),
      hardcodedLiterals: scan.literalFindings,
      keyLookups: scan.keyLookupFindings
    };
  }

  resolve(keyOrAlias) {
    const resolved = resolveKey(keyOrAlias);
    if (resolved && this.cache.has(resolved)) return resolved;
    const raw = String(keyOrAlias || '').trim();
    if (this.cache.has(raw)) return raw;
    const upper = raw.toUpperCase();
    if (this.cache.has(upper)) return upper;
    return null;
  }

  getEntry(keyOrAlias) {
    const key = this.resolve(keyOrAlias);
    if (!key) return null;
    const row = this.cache.get(key);
    if (!row) return null;
    const locations = this.db.prepare('SELECT locationType, ownerLabel, propertyPath, occurrences FROM emoji_locations WHERE emojiKey=? ORDER BY occurrences DESC, locationType ASC').all(key);
    const pending = this.pendingUsage.get(key) || 0;
    return { ...row, runtimeCount: Number(row.runtimeCount || 0) + pending, locations };
  }

  emoji(keyOrAlias, { strict = false } = {}) {
    const key = this.resolve(keyOrAlias);
    if (!key) {
      if (strict) {
        throw new Error(`Unknown AunXz emoji registry key: ${String(keyOrAlias)}`);
      }
      return '❔';
    }
    this.pendingUsage.set(key, (this.pendingUsage.get(key) || 0) + 1);
    if (this.pendingUsage.size >= 25) {
      this.flushRuntimeUsage();
    }
    const row = this.cache.get(key);
    return row?.currentValue || row?.defaultValue || '❔';
  }

  componentEmoji(keyOrAlias, client = null) {
    const key = this.resolve(keyOrAlias);
    if (!key) return undefined;
    const raw = this.emoji(key);
    const res = scanner.toComponentEmojiPayload(raw, client);
    if (res.valid && res.accessible !== false) {
      return res.payload;
    }
    // Fall back to default if customized custom emoji is unavailable in the client's guild cache
    const defVal = this.cache.get(key)?.defaultValue;
    if (defVal && defVal !== raw) {
      const defRes = scanner.toComponentEmojiPayload(defVal, client);
      if (defRes.valid) return defRes.payload;
    }
    return undefined;
  }

  flushRuntimeUsage() {
    if (!this.pendingUsage.size) return;
    const entries = [...this.pendingUsage.entries()];
    this.pendingUsage.clear();
    try {
      const stmt = this.db.prepare('UPDATE emoji_registry SET runtimeCount = runtimeCount + ? WHERE key = ?');
      const tx = this.db.transaction(() => {
        for (const [key, delta] of entries) {
          stmt.run(delta, key);
          const cur = this.cache.get(key);
          if (cur) cur.runtimeCount = Number(cur.runtimeCount || 0) + delta;
        }
      });
      tx();
    } catch {
      // Ignore flush error in read-only/closed states
    }
  }

  getAllOverridesMap() {
    const out = {};
    for (const row of this.cache.values()) {
      if (row.currentValue && row.currentValue !== row.defaultValue) {
        out[row.key] = row.currentValue;
      }
    }
    return out;
  }

  listEntries({ search = '', locationType = 'all', sort = 'az', modifiedOnly = false, page = 1, pageSize = 4 } = {}) {
    this.flushRuntimeUsage();
    const allRows = this.db.prepare('SELECT * FROM emoji_registry').all();
    const locRows = this.db.prepare('SELECT emojiKey, locationType, ownerLabel, propertyPath, occurrences FROM emoji_locations').all();
    const locsByKey = new Map();
    for (const l of locRows) {
      if (!locsByKey.has(l.emojiKey)) locsByKey.set(l.emojiKey, []);
      locsByKey.get(l.emojiKey).push(l);
    }

    const q = String(search || '').trim().toLowerCase();
    let entries = allRows.map(r => ({
      ...r,
      isModified: r.currentValue !== r.defaultValue,
      locations: locsByKey.get(r.key) || [],
      totalUses: Number(r.staticCount || 0) + Number(r.runtimeCount || 0),
      locationCount: (locsByKey.get(r.key) || []).length
    }));

    if (modifiedOnly || sort === 'modified') entries = entries.filter(e => e.isModified);
    if (locationType && locationType !== 'all') entries = entries.filter(e => e.locations.some(l => l.locationType === locationType));
    if (q) {
      entries = entries.filter(e =>
        e.key.toLowerCase().includes(q) ||
        e.name.toLowerCase().includes(q) ||
        e.currentValue.toLowerCase().includes(q) ||
        e.defaultValue.toLowerCase().includes(q) ||
        e.locations.some(l => l.ownerLabel.toLowerCase().includes(q) || l.propertyPath.toLowerCase().includes(q))
      );
    }

    const keyCompare = (a, b) => a.key.localeCompare(b.key);
    if (sort === 'za') entries.sort((a, b) => keyCompare(b, a));
    else if (sort === 'most_used') entries.sort((a, b) => b.totalUses - a.totalUses || keyCompare(a, b));
    else if (sort === 'least_used') entries.sort((a, b) => a.totalUses - b.totalUses || keyCompare(a, b));
    else if (sort === 'most_static') entries.sort((a, b) => Number(b.staticCount || 0) - Number(a.staticCount || 0) || keyCompare(a, b));
    else if (sort === 'least_static') entries.sort((a, b) => Number(a.staticCount || 0) - Number(b.staticCount || 0) || keyCompare(a, b));
    else if (sort === 'most_runtime') entries.sort((a, b) => Number(b.runtimeCount || 0) - Number(a.runtimeCount || 0) || keyCompare(a, b));
    else if (sort === 'least_runtime') entries.sort((a, b) => Number(a.runtimeCount || 0) - Number(b.runtimeCount || 0) || keyCompare(a, b));
    else if (sort === 'most_locations') entries.sort((a, b) => b.locationCount - a.locationCount || keyCompare(a, b));
    else if (sort === 'least_locations') entries.sort((a, b) => a.locationCount - b.locationCount || keyCompare(a, b));
    else if (sort === 'recently_modified') entries.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || keyCompare(a, b));
    else if (sort === 'oldest_modified') entries.sort((a, b) => (a.updatedAt || Number.MAX_SAFE_INTEGER) - (b.updatedAt || Number.MAX_SAFE_INTEGER) || keyCompare(a, b));
    else if (sort === 'custom_first') entries.sort((a, b) => Number(b.emojiType === 'custom') - Number(a.emojiType === 'custom') || keyCompare(a, b));
    else if (sort === 'unicode_first') entries.sort((a, b) => Number(b.emojiType !== 'custom') - Number(a.emojiType !== 'custom') || keyCompare(a, b));
    else if (sort === 'custom') entries = listSorting.applyCustomOrder(this.db, 'emoji', entries, row => row.key, keyCompare);
    else entries.sort(keyCompare);

    const total = entries.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(totalPages, Math.max(1, Number(page) || 1));
    const items = entries.slice((safePage - 1) * pageSize, safePage * pageSize);
    return { items, total, totalRegistryCount: allRows.length, page: safePage, totalPages };
  }

  moveEmojiCustomOrder(key, direction) {
    const rows = this.listEntries({ search: '', locationType: 'all', sort: 'custom', page: 1, pageSize: 100000 }).items;
    return listSorting.moveCustomOrder(this.db, 'emoji', key, direction, rows.map(row => row.key));
  }

  setEmoji(keyOrAlias, rawValue, actorId = null, client = null) {
    const key = this.resolve(keyOrAlias);
    if (!key) {
      throw new Error(`Unknown emoji registry key: ${String(keyOrAlias)}`);
    }
    const parsed = scanner.validateEmojiInput(rawValue);
    if (!parsed.valid) {
      throw new Error(parsed.reason);
    }
    if (parsed.type === 'custom' && client) {
      const check = scanner.toComponentEmojiPayload(parsed.value, client);
      if (!check.valid) {
        throw new Error(check.reason);
      }
      if (check.accessible === false) {
        throw new Error(`AunXz cannot use custom emoji ${parsed.value} because it is not in any server AunXz shares.`);
      }
    }

    const prev = this.getEntry(key);
    const now = Date.now();

    const tx = this.db.transaction(() => {
      this.db.prepare(`
        UPDATE emoji_registry
        SET currentValue=?, emojiType=?, customName=?, customId=?, animated=?, lastEditorId=?, updatedAt=?
        WHERE key=?
      `).run(
        parsed.value,
        parsed.type,
        parsed.customName,
        parsed.customId,
        parsed.animated ? 1 : 0,
        actorId ? String(actorId) : null,
        now,
        key
      );
      this.db.prepare(`
        INSERT INTO emoji_history (emojiKey, action, oldValue, newValue, actorId, details, createdAt)
        VALUES (?, 'updated', ?, ?, ?, ?, ?)
      `).run(key, prev.currentValue, parsed.value, actorId ? String(actorId) : null, `${parsed.type} emoji`, now);
    });
    tx();
    this.reloadCache();
    this.auditFn?.({ userId: actorId, command: 'emoji_set', args: `${key} -> ${parsed.value}` });
    return { previous: prev, current: this.getEntry(key) };
  }

  resetEmoji(keyOrAlias, actorId = null) {
    const key = this.resolve(keyOrAlias);
    if (!key) {
      throw new Error(`Unknown emoji registry key: ${String(keyOrAlias)}`);
    }
    const prev = this.getEntry(key);
    const parsed = scanner.validateEmojiInput(prev.defaultValue);
    const now = Date.now();

    const tx = this.db.transaction(() => {
      this.db.prepare(`
        UPDATE emoji_registry
        SET currentValue=?, emojiType=?, customName=?, customId=?, animated=?, lastEditorId=?, updatedAt=?
        WHERE key=?
      `).run(
        prev.defaultValue,
        parsed.type || 'unicode',
        parsed.customName || null,
        parsed.customId || null,
        parsed.animated ? 1 : 0,
        actorId ? String(actorId) : null,
        now,
        key
      );
      this.db.prepare(`
        INSERT INTO emoji_history (emojiKey, action, oldValue, newValue, actorId, details, createdAt)
        VALUES (?, 'reset', ?, ?, ?, 'Reset to default', ?)
      `).run(key, prev.currentValue, prev.defaultValue, actorId ? String(actorId) : null, now);
    });
    tx();
    this.reloadCache();
    this.auditFn?.({ userId: actorId, command: 'emoji_reset', args: key });
    return { previous: prev, current: this.getEntry(key) };
  }

  exportBackupZip(actorId = null) {
    this.flushRuntimeUsage();
    const rows = this.db.prepare('SELECT * FROM emoji_registry ORDER BY key ASC').all();
    const locations = this.db.prepare('SELECT * FROM emoji_locations ORDER BY emojiKey ASC, locationType ASC').all();
    const exportedAt = Date.now();

    const records = rows.map(r => {
      const payload = {
        key: r.key,
        name: r.name,
        defaultValue: r.defaultValue,
        currentValue: r.currentValue,
        emojiType: r.emojiType,
        customName: r.customName,
        customId: r.customId,
        animated: Boolean(r.animated)
      };
      return {
        ...payload,
        checksum: zipCodec.sha256(JSON.stringify(payload))
      };
    });

    const registryJson = JSON.stringify({ entries: records }, null, 2);
    const locationsJson = JSON.stringify({ locations }, null, 2);
    const manifest = {
      format: 'AUNXZ_EMOJI_REGISTRY',
      version: 1,
      exportedAt,
      exportedBy: actorId ? String(actorId) : null,
      entryCount: records.length,
      registrySha256: zipCodec.sha256(registryJson),
      locationsSha256: zipCodec.sha256(locationsJson)
    };
    const manifestJson = JSON.stringify(manifest, null, 2);
    const buffer = zipCodec.createZip([
      { name: 'manifest.json', data: manifestJson },
      { name: 'registry.json', data: registryJson },
      { name: 'locations.json', data: locationsJson }
    ]);

    this.auditFn?.({ userId: actorId, command: 'emoji_save', args: `${records.length} entries` });
    return {
      buffer,
      filename: `aunxz-emoji-registry-${new Date(exportedAt).toISOString().slice(0, 10)}.zip`,
      manifest
    };
  }

  previewImportZip(buffer, client = null) {
    const entriesMap = zipCodec.readZip(buffer);
    const manifestBuf = entriesMap.get('manifest.json');
    const registryBuf = entriesMap.get('registry.json');
    if (!manifestBuf || !registryBuf) {
      throw new Error('Archive is missing manifest.json or registry.json.');
    }

    let manifest, registryDoc;
    try {
      manifest = JSON.parse(manifestBuf.toString('utf8'));
      registryDoc = JSON.parse(registryBuf.toString('utf8'));
    } catch {
      throw new Error('Archive contains invalid JSON.');
    }

    if (manifest?.format !== 'AUNXZ_EMOJI_REGISTRY' || manifest?.version !== 1) {
      throw new Error('Unsupported emoji archive format or version.');
    }
    const expectedHash = zipCodec.sha256(registryBuf.toString('utf8'));
    if (manifest.registrySha256 !== expectedHash) {
      throw new Error('Archive registry checksum mismatch. The file may be corrupted or tampered with.');
    }
    if (!Array.isArray(registryDoc?.entries)) {
      throw new Error('Archive registry.json is missing entries array.');
    }

    const added = [];
    const changed = [];
    const skipped = [];

    for (const item of registryDoc.entries) {
      const key = String(item?.key || '').trim();
      if (!/^[A-Z0-9_]{2,80}$/.test(key)) {
        skipped.push({ key: key || '(invalid)', reason: 'invalid key format' });
        continue;
      }
      const basePayload = {
        key: item.key,
        name: item.name,
        defaultValue: item.defaultValue,
        currentValue: item.currentValue,
        emojiType: item.emojiType,
        customName: item.customName,
        customId: item.customId,
        animated: Boolean(item.animated)
      };
      if (zipCodec.sha256(JSON.stringify(basePayload)) !== item.checksum) {
        skipped.push({ key, reason: 'invalid checksum' });
        continue;
      }
      const parsed = scanner.validateEmojiInput(item.currentValue);
      if (!parsed.valid) {
        skipped.push({ key, reason: parsed.reason });
        continue;
      }
      if (parsed.type === 'custom' && client) {
        const comp = scanner.toComponentEmojiPayload(parsed.value, client);
        if (!comp.valid || comp.accessible === false) {
          skipped.push({ key, reason: 'custom emoji unavailable to AunXz' });
          continue;
        }
      }
      const existing = this.cache.get(key);
      if (!existing) {
        added.push({
          key,
          name: String(item.name || key.toLowerCase()),
          defaultValue: scanner.validateEmojiInput(item.defaultValue).valid ? item.defaultValue : parsed.value,
          currentValue: parsed.value,
          parsed
        });
      } else if (existing.currentValue !== parsed.value) {
        changed.push({
          key,
          oldValue: existing.currentValue,
          newValue: parsed.value,
          parsed
        });
      } else {
        skipped.push({ key, reason: 'unchanged' });
      }
    }

    return { manifest, added, changed, skipped };
  }

  applyImportPreview(preview, actorId = null) {
    if (!preview || (!preview.added?.length && !preview.changed?.length)) {
      return { added: 0, changed: 0, skipped: preview?.skipped?.length || 0 };
    }
    const now = Date.now();
    const ins = this.db.prepare(`
      INSERT INTO emoji_registry (
        key, name, defaultValue, currentValue, emojiType, customName, customId, animated, staticCount, runtimeCount, lastEditorId, updatedAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
    `);
    const upd = this.db.prepare(`
      UPDATE emoji_registry
      SET currentValue=?, emojiType=?, customName=?, customId=?, animated=?, lastEditorId=?, updatedAt=?
      WHERE key=?
    `);
    const hist = this.db.prepare(`
      INSERT INTO emoji_history (emojiKey, action, oldValue, newValue, actorId, details, createdAt)
      VALUES (?, ?, ?, ?, ?, 'ZIP import', ?)
    `);

    const tx = this.db.transaction(() => {
      for (const a of preview.added) {
        ins.run(
          a.key, a.name, a.defaultValue, a.currentValue,
          a.parsed.type, a.parsed.customName, a.parsed.customId, a.parsed.animated ? 1 : 0,
          actorId ? String(actorId) : null, now
        );
        hist.run(a.key, 'imported_add', null, a.currentValue, actorId ? String(actorId) : null, now);
      }
      for (const c of preview.changed) {
        upd.run(
          c.newValue, c.parsed.type, c.parsed.customName, c.parsed.customId, c.parsed.animated ? 1 : 0,
          actorId ? String(actorId) : null, now, c.key
        );
        hist.run(c.key, 'imported_update', c.oldValue, c.newValue, actorId ? String(actorId) : null, now);
      }
    });
    tx();
    this.reloadCache();
    this.auditFn?.({ userId: actorId, command: 'emoji_load', args: `added=${preview.added.length} changed=${preview.changed.length}` });
    return {
      added: preview.added.length,
      changed: preview.changed.length,
      skipped: preview.skipped.length
    };
  }

  verifyIntegrity(rootDir = this.rootDir) {
    const scan = scanner.scanRepository(rootDir);
    const missingKeys = [];
    const invalidValues = [];

    for (const lookup of scan.keyLookupFindings) {
      if (!this.resolve(lookup.key)) {
        missingKeys.push(lookup);
      }
    }
    for (const entry of this.cache.values()) {
      const check = scanner.validateEmojiInput(entry.currentValue);
      if (!check.valid) {
        invalidValues.push({ key: entry.key, value: entry.currentValue, reason: check.reason });
      }
    }
    return {
      ok: missingKeys.length === 0 && invalidValues.length === 0 && scan.literalFindings.length === 0,
      missingKeys,
      invalidValues,
      hardcodedLiterals: scan.literalFindings,
      keyLookupCount: scan.keyLookupFindings.length,
      registeredCount: this.cache.size
    };
  }

  buildListPayload({ session, search = '', locationType = 'all', sort = 'az', page = 1 } = {}) {
    const res = this.listEntries({ search, locationType, sort, page, pageSize: 4 });
    const blocks = [];
    const filtersLabel = [
      locationType !== 'all' ? `Filter: ${scanner.LOCATION_LABELS[locationType] || locationType}` : null,
      search ? `Search: "${search}"` : null,
      sort !== 'az' ? `Sort: ${listSorting.sortLabel('emoji', sort)}` : null
    ].filter(Boolean).join(' • ');

    blocks.push({
      type: 'text',
      content: [
        `## ${this.emoji('AUNXZ_EMOJI')} AUNXZ EMOJI REGISTRY`,
        `-# ${res.total} matching (${res.totalRegistryCount} registered) • ${res.items.length} shown on this page • Page ${res.page}/${res.totalPages}${filtersLabel ? ` • ${filtersLabel}` : ''}`,
        `-# Every entry includes its complete usage-location index.`
      ].join('\n')
    });

    const token = session.token;
    if (!res.items.length) {
      blocks.push({ type: 'separator', divider: true });
      blocks.push({ type: 'text', content: 'No emoji entries matched your current filter or search.' });
    } else {
      for (const item of res.items) {
        blocks.push({ type: 'separator', divider: false });
        const locsText = item.locations.length
          ? item.locations.slice(0, 4).map(l => `${scanner.LOCATION_LABELS[l.locationType] || l.locationType} • ${l.ownerLabel}`).join('; ') + (item.locations.length > 4 ? `; +${item.locations.length - 4} more` : '')
          : 'Registered core/standby key';
        const modStr = item.updatedAt ? `<t:${v2ui.toUnix(item.updatedAt)}:R>` : 'Never';
        const typeLabel = item.emojiType === 'custom' ? `Custom${item.animated ? ' (Animated)' : ''}` : 'Unicode';
        blocks.push({
          type: 'section',
          texts: [`${item.currentValue} **${item.name}** • \`${item.key}\`\nUsed in: ${v2ui.clip(locsText, 220)}\n${typeLabel} • Static: ${item.staticCount} • Runtime: ${item.runtimeCount} • Modified: ${modStr}`],
          accessoryButton: new v2ui.ButtonBuilder().setCustomId(`axem:detail:${token}:${item.key}:view`).setLabel('...').setStyle(v2ui.ButtonStyle.Secondary)
        });
      }
    }

    blocks.push({ type: 'separator', divider: true });


    const filterOptions = [
      ['all', 'All Uses'],
      ['embed_title', 'Embed Title'],
      ['embed_description', 'Embed Description'],
      ['embed_footer', 'Embed Footer'],
      ['embed_field', 'Fields'],
      ['button', 'Buttons'],
      ['select_option', 'Select Menus'],
      ['modal', 'Modals'],
      ['components_v2', 'Components V2'],
      ['channel_status', 'Channel Name / Status / Topic'],
      ['message_content', 'Message Content'],
      ['other', 'Other']
    ];
    const filterMenu = new v2ui.StringSelectMenuBuilder()
      .setCustomId(`axem:filter:${token}`)
      .setPlaceholder('Filter by usage location…')
      .addOptions(filterOptions.map(([val, label]) => ({
        label,
        value: val,
        default: val === (locationType || 'all')
      })));
    blocks.push({ type: 'row', row: new v2ui.ActionRowBuilder().addComponents(filterMenu) });

    blocks.push({
      type: 'row',
      row: new v2ui.ActionRowBuilder().addComponents(
        new v2ui.ButtonBuilder().setCustomId(`axem:list:${token}:search`).setLabel('Search').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axem:list:${token}:sort`).setLabel('Sort').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axem:list:${token}:refresh`).setLabel('Refresh').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axem:list:${token}:close`).setLabel('Close').setStyle(v2ui.ButtonStyle.Danger)
      )
    });

    blocks.push({
      type: 'row',
      row: new v2ui.ActionRowBuilder().addComponents(
        new v2ui.ButtonBuilder().setCustomId(`axem:list:${token}:first`).setLabel('⏮️').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(res.page <= 1),
        new v2ui.ButtonBuilder().setCustomId(`axem:list:${token}:prev`).setLabel('《').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(res.page <= 1),
        new v2ui.ButtonBuilder().setCustomId(`axem:list:${token}:page`).setLabel(`${res.page}/${res.totalPages}`).setStyle(v2ui.ButtonStyle.Secondary).setDisabled(true),
        new v2ui.ButtonBuilder().setCustomId(`axem:list:${token}:next`).setLabel('》').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(res.page >= res.totalPages),
        new v2ui.ButtonBuilder().setCustomId(`axem:list:${token}:last`).setLabel('⏭️').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(res.page >= res.totalPages)
      )
    });

    return v2ui.v2Payload({
      container: v2ui.buildContainer({ accentColor: v2ui.DEFAULT_COLORS.info, blocks }),
      ephemeral: true
    });
  }

  buildDetailPayload({ session, key, locationPage = 1 } = {}) {
    const entry = this.getEntry(key);
    if (!entry) {
      return v2ui.v2Payload({
        container: v2ui.noticeContainer({
          title: `${this.emoji('AUNXZ_ERROR')} Emoji Not Found`,
          body: `Registry key \`${key}\` could not be found.`,
          accentColor: v2ui.DEFAULT_COLORS.danger
        }),
        ephemeral: true
      });
    }

    const token = session.token;
    const perPage = 10;
    const locs = entry.locations || [];
    const totalLocPages = Math.max(1, Math.ceil(locs.length / perPage));
    const safeLocPage = Math.min(totalLocPages, Math.max(1, Number(locationPage) || 1));
    const locSlice = locs.slice((safeLocPage - 1) * perPage, safeLocPage * perPage);

    const locLines = locSlice.length
      ? locSlice.map(l => `• ${scanner.LOCATION_LABELS[l.locationType] || l.locationType} • \`${l.ownerLabel}\` (${l.propertyPath}) ×${l.occurrences}`)
      : ['• Registered core/standby key (no active call sites detected in current scan)'];

    const typeDesc = entry.emojiType === 'custom'
      ? `Custom Discord Emoji (${entry.customName}/${entry.customId}${entry.animated ? ', animated' : ''})`
      : 'Unicode';

    const blocks = [
      {
        type: 'text',
        content: [
          `## EMOJI DETAILS • ${entry.currentValue} ${entry.name}`,
          `-# Key: \`${entry.key}\``,
          `-# Current value: ${entry.currentValue}`,
          `-# Default value: ${entry.defaultValue}`,
          `-# Type: ${typeDesc}`,
          `-# Static occurrences: ${entry.staticCount}`,
          `-# Runtime uses: ${entry.runtimeCount}`,
          `-# Modified: ${entry.updatedAt ? `<t:${v2ui.toUnix(entry.updatedAt)}:R>${entry.lastEditorId ? ` by <@${entry.lastEditorId}>` : ''}` : 'Never'}`
        ].join('\n')
      },
      { type: 'separator', divider: true },
      {
        type: 'text',
        content: [
          `**Used in${totalLocPages > 1 ? ` (Page ${safeLocPage}/${totalLocPages} • ${locs.length} locations)` : ' (complete list)'}:**`,
          locLines.join('\n')
        ].join('\n')
      },
      { type: 'separator', divider: true },
      {
        type: 'row',
        row: new v2ui.ActionRowBuilder().addComponents(
          new v2ui.ButtonBuilder().setCustomId(`axem:detail:${token}:${entry.key}:change`).setLabel('Change').setStyle(v2ui.ButtonStyle.Primary),
          new v2ui.ButtonBuilder().setCustomId(`axem:detail:${token}:${entry.key}:reset`).setLabel('Reset').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(entry.currentValue === entry.defaultValue),
          new v2ui.ButtonBuilder().setCustomId(`axem:detail:${token}:${entry.key}:preview`).setLabel('Preview').setStyle(v2ui.ButtonStyle.Secondary),
          new v2ui.ButtonBuilder().setCustomId(`axem:detail:${token}:${entry.key}:copy`).setLabel('Copy Key').setStyle(v2ui.ButtonStyle.Secondary)
        )
      }
    ];

    const navButtons = [
      new v2ui.ButtonBuilder().setCustomId(`axem:detail:${token}:${entry.key}:back`).setLabel('Back').setStyle(v2ui.ButtonStyle.Secondary),
      new v2ui.ButtonBuilder().setCustomId(`axem:detail:${token}:${entry.key}:moveup`).setLabel('Move Up in Custom Order').setStyle(v2ui.ButtonStyle.Secondary),
      new v2ui.ButtonBuilder().setCustomId(`axem:detail:${token}:${entry.key}:movedown`).setLabel('Move Down in Custom Order').setStyle(v2ui.ButtonStyle.Secondary)
    ];
    if (totalLocPages > 1) {
      navButtons.push(
        new v2ui.ButtonBuilder().setCustomId(`axem:detail:${token}:${entry.key}:locprev`).setLabel('Prev Uses').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(safeLocPage <= 1),
        new v2ui.ButtonBuilder().setCustomId(`axem:detail:${token}:${entry.key}:locnext`).setLabel('Next Uses').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(safeLocPage >= totalLocPages)
      );
    }
    blocks.push({ type: 'row', row: new v2ui.ActionRowBuilder().addComponents(...navButtons) });

    return v2ui.v2Payload({
      container: v2ui.buildContainer({ accentColor: v2ui.DEFAULT_COLORS.info, blocks }),
      ephemeral: true
    });
  }
}

module.exports = {
  BUILTIN_EMOJI_DEFS,
  resolveKey,
  defaultKeyForLiteral,
  EmojiRegistryService
};
