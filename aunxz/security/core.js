'use strict';
// AunXz Security — core runtime: trust, rate limiting, audit-log correlation, idempotent punishments, incident raising.
const { PermissionFlagsBits } = require('discord.js');
const C = require('./catalog');
const ui = require('./ui');

const realSleep = ms => new Promise(r => setTimeout(r, ms));

class RateLimiter {
  constructor(now, sleep) { this.now = now; this.sleep = sleep; this.hits = new Map(); }
  async take(key, max, perMs, maxWaitMs = 5000) {
    const arr = this.hits.get(key) || []; const t = this.now();
    while (arr.length && t - arr[0] >= perMs) arr.shift();
    if (arr.length >= max) {
      const wait = arr[0] + perMs - t;
      if (wait > maxWaitMs) return false;
      await this.sleep(wait);
    }
    arr.push(this.now()); this.hits.set(key, arr); return true;
  }
  sweep() { const t = this.now(); for (const [k, a] of this.hits) { while (a.length && t - a[0] > 60000) a.shift(); if (!a.length) this.hits.delete(k); } }
}

class Core {
  constructor({ store, client, now, sleep, auditDelays, queueGap } = {}) {
    this.store = store; this.client = client; this.now = now || Date.now; this.sleep = sleep || realSleep;
    this.auditDelays = auditDelays || [250, 800, 1800]; this.queueGap = queueGap ?? 100;
    this.limiter = new RateLimiter(this.now, this.sleep);
    this.chains = new Map(); this.pending = new Map(); this.auditCache = new Map(); this.consumed = new Map();
    this.recentPunish = new Map(); this.alertSeen = new Map();
    this.hooks = {}; // { lockdown(guild, level, reason, by), warn(guild, userId, reason), legacyWhitelist(guildId, userId) }
    this.stats = { auditFetches: 0, auditQueueDrops: 0 };
  }

  // ------------------------------------------------------------ trust
  roleIds(member) { if (!member) return []; if (member.roles?.cache) return [...member.roles.cache.keys()]; return member._roleIds || []; }
  exemption(guild, userId, member, scope) {
    if (!userId) return { exempt: false };
    if (this.client?.user && userId === this.client.user.id) return { exempt: true, reason: 'self' };
    if (userId === guild.ownerId) return { exempt: true, reason: 'owner' };
    const e = this.store.wlMatch(guild.id, userId, this.roleIds(member), scope);
    if (e) return { exempt: true, reason: `whitelist:${scope}`, entry: e };
    if (scope === 'antinuke' && this.hooks.legacyWhitelist?.(guild.id, userId)) return { exempt: true, reason: 'whitelist:legacy' };
    return { exempt: false };
  }

  // ------------------------------------------------------------ audit-log correlation (queued, cached, rate limited)
  enqueue(guildId, fn) {
    const pend = (this.pending.get(guildId) || 0);
    if (pend >= 200) { this.stats.auditQueueDrops++; return Promise.resolve({ __dropped: true }); }
    this.pending.set(guildId, pend + 1);
    const prev = this.chains.get(guildId) || Promise.resolve();
    const next = prev.then(async () => { try { return await fn(); } finally { this.pending.set(guildId, (this.pending.get(guildId) || 1) - 1); if (this.queueGap) await this.sleep(this.queueGap); } }, () => null);
    this.chains.set(guildId, next.catch(() => null));
    return next;
  }
  async _fetchEntries(guild, type, useCache) {
    const key = `${guild.id}:${type}`; const c = this.auditCache.get(key);
    if (useCache && c && this.now() - c.at < 600) return c.entries;
    const r = await this.enqueue(guild.id, async () => {
      if (!(await this.limiter.take(`audit:${guild.id}`, 25, 10000, 4000))) return { __limited: true };
      this.stats.auditFetches++;
      const logs = await guild.fetchAuditLogs({ type, limit: 50 });
      return [...logs.entries.values()];
    });
    if (r?.__dropped) throw Object.assign(new Error('queue full'), { code: 'QUEUE' });
    if (r?.__limited) throw Object.assign(new Error('rate limited'), { code: 'LIMIT' });
    this.auditCache.set(key, { at: this.now(), entries: r || [] });
    if (this.auditCache.size > 200) this.auditCache.delete(this.auditCache.keys().next().value);
    return r || [];
  }
  /**  Never guesses: returns status 'matched' only with exactly one distinct executor candidate. */
  async correlate(guild, o) {
    const types = [].concat(o.types); const started = this.now(); const since = (o.since ?? started) - 5000; const windowMs = o.windowMs || 20000;
    const me = guild.members?.me;
    if (me?.permissions && !me.permissions.has(PermissionFlagsBits.ViewAuditLog)) return { status: 'no_permission', delayMs: 0 };
    let lastErr = null;
    for (let i = 0; i <= this.auditDelays.length; i++) {
      if (i > 0) await this.sleep(this.auditDelays[i - 1]);
      const cands = [];
      for (const type of types) {
        let entries;
        try { entries = await this._fetchEntries(guild, type, i === 0); } catch (e) { lastErr = e; continue; }
        for (const e of entries) {
          const ts = e.createdTimestamp ?? 0;
          if (ts < since || this.now() - ts > windowMs + 5000) continue;
          if (this.consumed.has(e.id) && !o.reuse) continue;
          const tid = e.targetId ?? e.target?.id ?? null;
          if (o.targetId != null && tid !== o.targetId) continue;
          if (o.match && !o.match(e)) continue;
          cands.push(e);
        }
      }
      const execs = new Set(cands.map(e => e.executorId ?? e.executor?.id).filter(Boolean));
      if (execs.size === 1) {
        const entry = cands.sort((a, b) => b.createdTimestamp - a.createdTimestamp)[0];
        if (!o.reuse) { this.consumed.set(entry.id, this.now()); this._pruneConsumed(); }
        const id = entry.executorId ?? entry.executor?.id;
        return { status: 'matched', confidence: 'high', executorId: id, executor: entry.executor || { id }, entry, delayMs: this.now() - started, attempts: i + 1 };
      }
      if (execs.size > 1) return { status: 'ambiguous', confidence: 'none', candidates: [...execs], delayMs: this.now() - started, attempts: i + 1 };
    }
    return { status: lastErr?.code === 'QUEUE' ? 'queue_full' : lastErr?.code === 'LIMIT' ? 'rate_limited' : lastErr ? 'error' : 'none', confidence: 'none', error: lastErr?.message, delayMs: this.now() - started, attempts: this.auditDelays.length + 1 };
  }
  _pruneConsumed() { if (this.consumed.size < 500) return; const t = this.now(); for (const [k, v] of this.consumed) if (t - v > 120000) this.consumed.delete(k); }

  // ------------------------------------------------------------ punishments (idempotent, hierarchy aware)
  async punish(guild, userId, punishment, o = {}) {
    const store = this.store; const reason = ui.clip(`AunXz Security: ${o.reason || 'policy violation'}`, 480);
    const test = o.dryRun || store.getSetting(guild.id, 'engine').testMode;
    const label = C.PUNISH_LABEL[punishment] || punishment;
    if (punishment === 'delete') {
      if (test) return { executed: false, dryRun: true, success: true, detail: 'Would delete the message' };
      if (!o.message) return { executed: false, success: false, detail: 'No message to delete' };
      try { await o.message.delete(); return { executed: true, success: true, detail: 'Message deleted' }; } catch (e) { return { executed: false, success: false, detail: `Delete failed: ${e.message}` }; }
    }
    if (!userId) return { executed: false, success: false, detail: 'No responsible user could be identified, so nobody was punished' };
    if (userId === guild.ownerId) return { executed: false, success: false, detail: 'Server owners are never punished by the bot', skipped: 'owner' };
    if (this.client?.user && userId === this.client.user.id) return { executed: false, success: false, detail: 'Refusing to punish the bot itself', skipped: 'self' };
    if (test) return { executed: false, dryRun: true, success: true, detail: `Would apply: ${label}` };
    const key = `${guild.id}:${userId}:${punishment}`; const t = this.now();
    const prev = this.recentPunish.get(key);
    if (prev && t - prev < (o.dedupeMs ?? 30000)) return { executed: false, success: true, duplicate: true, detail: `${label} was already applied moments ago` };
    this.recentPunish.set(key, t);
    if (this.recentPunish.size > 500) for (const [k, v] of this.recentPunish) if (t - v > 60000) this.recentPunish.delete(k);
    if (!(await this.limiter.take(`punish:${guild.id}`, 12, 10000, 6000))) { this.recentPunish.delete(key); return { executed: false, success: false, detail: 'Per-guild punishment rate limit reached; will retry on next detection' }; }
    let member = o.member || null;
    if (!member) member = guild.members.cache?.get?.(userId) || await guild.members.fetch(userId).catch(() => null);
    try {
      const r = await this._apply(guild, userId, member, punishment, o, reason);
      if (!r.success) this.recentPunish.delete(key);
      return r;
    } catch (e) { this.recentPunish.delete(key); return { executed: false, success: false, detail: `${label} failed: ${ui.clip(e.message, 150)}` }; }
  }
  _botTop(guild) { return guild.members.me?.roles?.highest?.position ?? 0; }
  _removableRoles(guild, member, onlyDangerous) {
    const top = this._botTop(guild);
    return [...member.roles.cache.values()].filter(r => r.id !== guild.id && !r.managed && r.position < top && (!onlyDangerous || C.dangerousIn(r.permissions.bitfield).length));
  }
  async _apply(guild, userId, member, p, o, reason) {
    const settings = o.settings || {};
    switch (p) {
      case 'warn': {
        this.hooks.warn?.(guild, userId, o.reason);
        let dm = false;
        try { const u = member?.user || await this.client.users.fetch(userId); await u.send({ content: `⚠️ **Warning from ${guild.name}**\n${ui.clip(o.reason || 'Security policy violation', 400)}` }); dm = true; } catch { /* DMs closed */ }
        return { executed: true, success: true, detail: `Warning recorded${dm ? ' and DM sent' : ' (DM closed)'}` };
      }
      case 'timeout': {
        if (!member) return { executed: false, success: false, detail: 'Member not in server' };
        if (!member.moderatable) return { executed: false, success: false, detail: 'Cannot timeout: role hierarchy or missing Moderate Members' };
        const mins = settings.timeoutMinutes || 10; await member.timeout(mins * 60000, reason);
        return { executed: true, success: true, detail: `Timed out for ${mins} min` };
      }
      case 'kick': {
        if (!member) return { executed: false, success: false, detail: 'Member not in server' };
        if (!member.kickable) return { executed: false, success: false, detail: 'Cannot kick: role hierarchy or missing Kick Members' };
        await member.kick(reason); return { executed: true, success: true, detail: 'Kicked' };
      }
      case 'ban': {
        if (member && !member.bannable) return { executed: false, success: false, detail: 'Cannot ban: role hierarchy or missing Ban Members' };
        if (member) await member.ban({ reason, deleteMessageSeconds: 0 }); else await guild.members.ban(userId, { reason, deleteMessageSeconds: 0 });
        return { executed: true, success: true, detail: 'Banned' };
      }
      case 'strip_roles': {
        if (!member) return { executed: false, success: false, detail: 'Member not in server' };
        const roles = this._removableRoles(guild, member, true);
        if (!roles.length) return { executed: false, success: false, detail: 'No removable dangerous roles (hierarchy / managed roles)' };
        await member.roles.remove(roles.map(r => r.id), reason);
        return { executed: true, success: true, detail: `Stripped ${roles.length} role(s)`, removedRoles: roles.map(r => r.id) };
      }
      case 'quarantine': {
        if (!member) return { executed: false, success: false, detail: 'Member not in server' };
        const roles = this._removableRoles(guild, member, false).filter(r => r.id !== settings.quarantineRoleId);
        const qr = settings.quarantineRoleId && guild.roles.cache.get(settings.quarantineRoleId);
        if (qr && qr.position >= this._botTop(guild)) return { executed: false, success: false, detail: 'Quarantine role is above my highest role' };
        if (!roles.length && !qr) return { executed: false, success: false, detail: 'Nothing to quarantine (no removable roles, no quarantine role set)' };
        if (roles.length) await member.roles.remove(roles.map(r => r.id), reason);
        if (qr && !member.roles.cache.has(qr.id)) await member.roles.add(qr.id, reason);
        return { executed: true, success: true, detail: `Quarantined (removed ${roles.length} role(s)${qr ? ', applied quarantine role' : ', no quarantine role configured'})`, removedRoles: roles.map(r => r.id) };
      }
      case 'lockdown': {
        if (!this.hooks.lockdown) return { executed: false, success: false, detail: 'Lockdown module unavailable' };
        const res = await this.hooks.lockdown(guild, o.lockdownLevel || settings.lockdownLevel || 1, o.reason || 'Automatic response', 'auto');
        return { executed: !!res?.ok, success: !!res?.ok, detail: res?.ok ? `Lockdown level ${res.level} active` : (res?.error || 'Lockdown failed') };
      }
      default: return { executed: false, success: false, detail: `Unknown punishment "${p}"` };
    }
  }

  // ------------------------------------------------------------ logging
  async sendLog(guild, cat, payload) {
    try {
      const id = this.store.logChannel(guild.id, cat); if (!id) return null;
      const ch = guild.channels.cache.get(id) || await guild.channels.fetch(id).catch(() => null);
      if (!ch?.send) return null;
      const perms = ch.permissionsFor?.(guild.members.me);
      if (perms && !perms.has(PermissionFlagsBits.SendMessages)) return null;
      if (!(await this.limiter.take(`log:${guild.id}`, 8, 10000, 0))) { this.store.bump(guild.id, 'alerts.suppressed'); return null; }
      return await ch.send({ ...payload, allowedMentions: { parse: [] } });
    } catch { return null; }
  }
  async notifyOwner(guild, embed) { try { const o = await guild.fetchOwner(); await o.send({ embeds: [embed] }); return true; } catch { return false; } }

  /** Record an incident, update counters and risk, post the alert (rate limited per event+actor). */
  async raise(guild, r) {
    const store = this.store; const g = guild.id; const test = !!r.testMode;
    const sev = r.sev ?? 2;
    const risk = test || !r.actorId ? null : store.addRisk(g, r.actorId, r.riskDelta ?? [0, 1, 3, 6][sev]);
    const caseNo = store.addIncident(g, { ...r, risk });
    if (!test) {
      store.bump(g, 'threat.detected'); store.bump(g, `inc.${r.system}`);
      if (r.executedPunishment && r.success && r.executedPunishment !== 'delete') store.bump(g, 'punishment.executed');
      if (r.system === 'antinuke') store.bump(g, 'unauthorized.action');
    }
    const inc = store.getIncident(g, caseNo);
    let message = null;
    if (r.alerts !== false) {
      const key = `${g}:${r.system}:${r.eventId}:${r.actorId || '-'}`; const t = this.now();
      const cd = (store.getSetting(g, 'antinuke').alertCooldownSec ?? 15) * 1000;
      if (!test && this.alertSeen.get(key) && t - this.alertSeen.get(key) < cd) store.bump(g, 'alerts.suppressed');
      else {
        this.alertSeen.set(key, t); if (this.alertSeen.size > 1000) for (const [k, v] of this.alertSeen) if (t - v > 300000) this.alertSeen.delete(k);
        const payload = { embeds: [ui.incidentEmbed(inc)], components: [ui.incidentButtons(caseNo)] };
        const cat = { antinuke: 'antinuke', automod: 'automod', raid: 'raid', verification: 'verification', lockdown: 'lockdown' }[r.system] || 'antinuke';
        message = await this.sendLog(guild, cat, payload);
        if (inc.executedPunishment && !test) { const pc = store.logChannel(g, 'punishment'); if (pc && pc !== store.logChannel(g, cat)) await this.sendLog(guild, 'punishment', { embeds: [ui.incidentEmbed(inc)] }); }
        if (sev >= 3 && !test && r.system === 'antinuke' && store.getSetting(g, 'antinuke').dmOwner) this.notifyOwner(guild, ui.incidentEmbed(inc));
      }
    }
    return { caseNo, incident: inc, message };
  }
  sweep() { this.limiter.sweep(); const t = this.now(); for (const [k, v] of this.auditCache) if (t - v.at > 5000) this.auditCache.delete(k); this._pruneConsumed(); for (const [k, v] of this.alertSeen) if (t - v > 600000) this.alertSeen.delete(k); }
}

module.exports = { Core, RateLimiter };
