'use strict';
// AunXz Antinuke engine.  Gateway event -> spec (hits + audit correlation plan) -> threshold counters -> one punishment + one incident.
const { AuditLogEvent: AL, ChannelType, PermissionFlagsBits } = require('discord.js');
const C = require('./catalog');

const SMART = C.ANTINUKE.filter(e => e.cat === 'smart').map(e => e.id);
const PUNISH_RANK = { warn: 1, timeout: 2, quarantine: 3, strip_roles: 3, kick: 4, lockdown: 4, ban: 5 };
const GRANT_IDS = new Set(['role_admin_grant', 'role_dangerous_grant', 'role_permissions', 'role_dangerous_assign', 'bot_admin_granted']);
const RES_OF = { member: 'member', channel: 'channel', role: 'role', webhook: 'webhook', server: 'server', invite: 'invite', bot: 'bot', assets: 'assets', smart: 'other' };
const H = (id, reason, o = {}) => ({ id, reason, ...o });
const owSig = ch => [...(ch.permissionOverwrites?.cache?.values?.() || [])].map(o => `${o.id}:${o.allow?.bitfield}:${o.deny?.bitfield}`).sort().join('|');
const everyoneSig = ch => [...(ch.permissionOverwrites?.cache?.values?.() || [])].filter(o => o.id === ch.guild?.id).map(o => `${o.allow?.bitfield}:${o.deny?.bitfield}`).join('|');
const changed = (a, b) => JSON.stringify(a) !== JSON.stringify(b);
const isCat = ch => ch.type === ChannelType.GuildCategory;
const chDesc = ch => `#${ch.name || 'unknown'} (${ch.id})`;
const label = id => C.ANTINUKE_BY_ID[id]?.label || id;

class Antinuke {
  constructor(core, o = {}) {
    this.core = core; this.store = core.store; this.now = core.now;
    this.counts = new Map(); this.cool = new Map(); this.hist = new Map(); this.dup = new Map(); this.unattr = new Map();
    this.voiceSeen = new Map(); this.webhookOwners = new Map(); this.opts = o;
    this.SPECS = this._specs();
  }
  // ------------------------------------------------------------ counters
  count(g, actorId, id, winSec) {
    const k = `${g}:${actorId}:${id}`; const t = this.now(); const arr = this.counts.get(k) || [];
    while (arr.length && t - arr[0] > winSec * 1000) arr.shift();
    arr.push(t); this.counts.set(k, arr);
    if (this.counts.size > 20000) this.counts.delete(this.counts.keys().next().value);
    return arr.length;
  }
  clearCount(g, actorId, id) { this.counts.delete(`${g}:${actorId}:${id}`); }
  isDup(key, ms = 2000) { const t = this.now(); const p = this.dup.get(key); if (p && t - p < ms) return true; this.dup.set(key, t); if (this.dup.size > 2000) for (const [k, v] of this.dup) if (t - v > 10000) this.dup.delete(k); return false; }
  sweep() {
    const t = this.now();
    for (const [k, a] of this.counts) { while (a.length && t - a[0] > 3600000) a.shift(); if (!a.length) this.counts.delete(k); }
    for (const [k, a] of this.hist) { while (a.length && t - a[0].t > 600000) a.shift(); if (!a.length) this.hist.delete(k); }
    for (const [k, v] of this.cool) if (t - v > 60000) this.cool.delete(k);
    for (const [k, v] of this.unattr) if (t - v > 120000) this.unattr.delete(k);
    for (const [k, v] of this.webhookOwners) if (t - v.at > 600000) this.webhookOwners.delete(k);
    for (const [k, v] of this.voiceSeen) if (t - v.at > 600000) this.voiceSeen.delete(k);
    this.core.sweep();
  }
  effective(g, cfg, meta) {
    let th = cfg.threshold; const lock = this.store.getSetting(g, 'lockdown');
    if (lock.active && lock.tightenThresholds && lock.level >= 2) th = Math.max(1, Math.ceil(th / 2));
    if (lock.active && lock.level >= 3 && meta.sev >= 3) th = 1;
    return th;
  }

  // ------------------------------------------------------------ main pipeline
  async handle(guild, spec, o = {}) {
    const g = guild.id; const st = this.store; const core = this.core;
    const an = st.getSetting(g, 'antinuke');
    if (!an.enabled && !o.simulate) return { skipped: 'master_off' };
    const mods = st.allModules(g, 'antinuke');
    const enabledHits = spec.hits.filter(h => mods.get(h.id)?.enabled || o.simulate);
    const smartOn = SMART.some(id => mods.get(id).enabled);
    if (!enabledHits.length && !smartOn) return { skipped: 'no_enabled_modules' };
    let actor = null; let audit = { status: 'n/a' }; let hits = enabledHits;
    if (spec.actorId) { actor = { id: spec.actorId, tag: spec.actorTag }; audit = { status: 'gateway', confidence: 'direct' }; }
    else if (spec.audit) {
      const r = await core.correlate(guild, { ...spec.audit, since: spec.since ?? this.now() });
      audit = { status: r.status, confidence: r.confidence, delayMs: r.delayMs, entryId: r.entry?.id, attempts: r.attempts };
      if (r.status === 'matched') {
        spec.audit.onMatched?.(r.entry);
        actor = { id: r.executorId, tag: r.executor?.tag || r.executor?.username, avatar: r.executor?.displayAvatarURL?.() };
        if (spec.fromEntry) { const hs = spec.fromEntry(r.entry); hits = hs.filter(h => mods.get(h.id)?.enabled); }
      }
    }
    if (spec.fromEntry && !actor) hits = [];
    if (!actor) return this._unattributed(guild, spec, hits, audit);
    if (spec.ignoreSelfOf && actor.id === spec.ignoreSelfOf) return { skipped: 'self_action' };
    const member = guild.members.cache?.get?.(actor.id) || await guild.members.fetch(actor.id).catch(() => null);
    if (!actor.tag) actor.tag = member?.user?.tag || member?.user?.username;
    if (!actor.avatar) actor.avatar = member?.user?.displayAvatarURL?.();
    const ex = core.exemption(guild, actor.id, member, 'antinuke');
    if (ex.exempt && (ex.reason === 'self' || ex.reason === 'owner')) return { skipped: ex.reason };
    const primaryRaw = spec.hits[0];
    this._pushHistory(g, actor.id, { t: this.now(), id: primaryRaw?.id, cat: C.ANTINUKE_BY_ID[primaryRaw?.id]?.cat, sev: C.ANTINUKE_BY_ID[primaryRaw?.id]?.sev || 1, bot: spec.bot });
    const triggered = [];
    if (!ex.exempt && !o.simulate) {
      for (const h of hits) {
        const cfg = mods.get(h.id); const meta = C.ANTINUKE_BY_ID[h.id];
        if (cfg.exemptUsers.includes(actor.id) || cfg.exemptRoles.some(r => this.core.roleIds(member).includes(r)) || (spec.channelId && cfg.exemptChannels.includes(spec.channelId))) continue;
        const limit = this.effective(g, cfg, meta); const n = this.count(g, actor.id, h.id, cfg.windowSec);
        if (n < limit) continue;
        if (this._coolActive(g, actor.id, h.id)) { st.bump(g, 'trigger.suppressed'); continue; }
        triggered.push({ h, cfg, meta, count: n, limit });
      }
    }
    const results = [];
    if (o.simulate) {
      for (const h of hits.slice(0, 1)) results.push(await this._fire(guild, { actor, member, ex, audit, spec, primary: { h, cfg: mods.get(h.id), meta: C.ANTINUKE_BY_ID[h.id], count: 1, limit: 1 }, others: [], dryRun: true }));
      return { simulated: true, results };
    }
    if (triggered.length) {
      triggered.sort((a, b) => b.meta.sev - a.meta.sev || (PUNISH_RANK[b.cfg.punishment] || 0) - (PUNISH_RANK[a.cfg.punishment] || 0));
      const [primary, ...others] = triggered;
      for (const t of triggered) { this._setCool(g, actor.id, t.h.id); this.clearCount(g, actor.id, t.h.id); }
      results.push(await this._fire(guild, { actor, member, ex, audit, spec, primary, others }));
    }
    const smartRes = await this._smart(guild, actor, member, ex, audit, mods);
    return { triggered: results, smart: smartRes };
  }
  _coolActive(g, actorId, id) { const v = this.cool.get(`${g}:${actorId}:${id}`); return v && this.now() - v < 10000; }
  _setCool(g, actorId, id) { this.cool.set(`${g}:${actorId}:${id}`, this.now()); }
  _pushHistory(g, actorId, e) { const k = `${g}:${actorId}`; const a = this.hist.get(k) || []; a.push(e); while (a.length > 200 || (a[0] && e.t - a[0].t > 600000)) a.shift(); this.hist.set(k, a); if (this.hist.size > 5000) this.hist.delete(this.hist.keys().next().value); }

  async _unattributed(guild, spec, hits, audit) {
    const g = guild.id; const st = this.store;
    if (spec.requireMatch) return { skipped: `unattributed:${audit.status}` };
    const h = hits.find(x => { const m = C.ANTINUKE_BY_ID[x.id]; return m.sev >= 3 && m.kind === 'single'; });
    if (!h) return { skipped: `unattributed:${audit.status}` };
    const key = `${g}:${h.id}`; const t = this.now();
    if (this.unattr.get(key) && t - this.unattr.get(key) < 30000) return { skipped: 'unattributed_recent' };
    this.unattr.set(key, t);
    const cfg = st.getModule(g, 'antinuke', h.id); const meta = C.ANTINUKE_BY_ID[h.id];
    const r = await this.core.raise(guild, { system: 'antinuke', eventId: h.id, action: meta.label, targetId: h.targetId, targetDesc: h.targetDesc, resource: h.resource, reason: `${h.reason || meta.desc} — responsible user could not be confirmed from the audit log (${audit.status}); nobody was punished.`, threshold: { count: 1, limit: cfg.threshold, windowSec: cfg.windowSec }, configuredPunishment: cfg.punishment, executedPunishment: null, success: null, evidence: h.evidence || {}, audit, whitelisted: false, sev: meta.sev, alerts: cfg.alerts });
    return { unattributed: true, caseNo: r.caseNo };
  }

  async _fire(guild, T) {
    const { actor, member, ex, audit, spec, primary, others } = T; const g = guild.id; const st = this.store;
    const an = st.getSetting(g, 'antinuke'); const cfg = primary.cfg; const meta = primary.meta;
    const reason = `${primary.h.reason || meta.label}${primary.limit > 1 ? ` (${primary.count} within ${cfg.windowSec}s)` : ''}`;
    const p = await this.core.punish(guild, actor.id, cfg.punishment, { reason: `Antinuke: ${meta.label}`, dryRun: T.dryRun, member, settings: an, lockdownLevel: an.lockdownLevel });
    let extraNote = null;
    if (!p.dryRun && spec.extra && cfg.punishment !== 'warn' && p.success) extraNote = await spec.extra(guild).catch(e => `extra action failed: ${e.message}`);
    const evidence = { ...(primary.h.evidence || {}), punishDetail: p.detail, ...(p.removedRoles ? { removedRoles: p.removedRoles } : {}), ...(extraNote ? { extra: extraNote } : {}), ...(others.length ? { alsoTriggered: others.map(o => o.h.id) } : {}), source: spec.source };
    if (ex?.exempt) evidence.exemption = ex.reason;
    const r = await this.core.raise(guild, {
      system: 'antinuke', eventId: meta.id, actorId: actor.id, actorTag: actor.tag, actorAvatar: actor.avatar, action: meta.label, targetId: primary.h.targetId, targetDesc: primary.h.targetDesc, resource: primary.h.resource,
      reason, threshold: { count: primary.count, limit: primary.limit, windowSec: cfg.windowSec }, configuredPunishment: cfg.punishment,
      executedPunishment: (p.executed || p.dryRun || p.duplicate) ? cfg.punishment : null, success: p.dryRun ? true : p.success, evidence, audit, whitelisted: !!ex?.exempt, testMode: !!p.dryRun, sev: meta.sev, alerts: cfg.alerts
    });
    return { caseNo: r.caseNo, eventId: meta.id, punishment: cfg.punishment, punish: p, dryRun: !!p.dryRun, wouldTrigger: true };
  }

  // ------------------------------------------------------------ intelligent detection (heuristics, signal-driven)
  async _smart(guild, actor, member, ex, audit, mods) {
    const g = guild.id; const t = this.now(); const out = [];
    const hist = this.hist.get(`${g}:${actor.id}`) || [];
    const within = s => hist.filter(e => t - e.t <= s * 1000);
    const destructive = e => e.sev >= 3 || /delete|ban|kick/.test(e.id || '');
    const tryFire = async (id, reason, evidence, targets = [actor.id], threshold) => {
      const cfg = mods.get(id); if (!cfg.enabled || this._coolActive(g, actor.id, id)) return;
      this._setCool(g, actor.id, id);
      for (const uid of targets) {
        const m = uid === actor.id ? member : await guild.members.fetch(uid).catch(() => null);
        const e2 = uid === actor.id ? ex : this.core.exemption(guild, uid, m, 'antinuke');
        if (e2.exempt && !(id === 'sus_trusted_compromise' && e2.reason.startsWith('whitelist'))) continue;
        if (e2.exempt && (e2.reason === 'owner' || e2.reason === 'self')) continue;
        out.push(await this._fire(guild, { actor: uid === actor.id ? actor : { id: uid, tag: m?.user?.tag }, member: m, ex: e2, audit, spec: { source: 'heuristic' }, primary: { h: { id, reason, evidence }, cfg, meta: C.ANTINUKE_BY_ID[id], count: threshold.count, limit: cfg.threshold }, others: [] }));
      }
    };
    if (ex.exempt) {
      if (ex.reason.startsWith('whitelist') && st_ok(this.store, g)) { const c = mods.get('sus_trusted_compromise'); const n = within(c.windowSec).filter(destructive).length; if (c.enabled && n >= c.threshold) await tryFire('sus_trusted_compromise', `Trusted account performed ${n} destructive actions in ${c.windowSec}s`, { actions: n, trustedBy: ex.reason }, [actor.id], { count: n }); }
      return out;
    }
    let c = mods.get('sus_high_activity'); let n = within(c.windowSec).length;
    if (c.enabled && n >= c.threshold) await tryFire('sus_high_activity', `${n} audited actions in ${c.windowSec}s`, { actions: n }, [actor.id], { count: n });
    c = mods.get('sus_multi_destructive'); n = within(c.windowSec).filter(destructive).length;
    if (c.enabled && n >= c.threshold) await tryFire('sus_multi_destructive', `${n} destructive actions in ${c.windowSec}s`, { actions: n, kinds: [...new Set(within(c.windowSec).filter(destructive).map(e => e.id))] }, [actor.id], { count: n });
    c = mods.get('sus_escalation'); const esc = within(c.windowSec).filter(e => GRANT_IDS.has(e.id));
    if (c.enabled && (esc.length >= c.threshold || (esc.some(e => ['role_admin_grant', 'role_dangerous_grant', 'role_permissions'].includes(e.id)) && esc.some(e => ['role_dangerous_assign', 'bot_admin_granted'].includes(e.id))))) await tryFire('sus_escalation', `Permission escalation: ${esc.map(e => e.id).join(', ')}`, { steps: esc.map(e => e.id) }, [actor.id], { count: esc.length });
    c = mods.get('sus_cross_resource'); const w = within(c.windowSec); const kinds = new Set(w.map(e => RES_OF[e.cat]));
    if (c.enabled && w.length >= 3 && kinds.size >= c.threshold) await tryFire('sus_cross_resource', `Changed ${kinds.size} unrelated resource types in ${c.windowSec}s (${[...kinds].join(', ')})`, { kinds: [...kinds] }, [actor.id], { count: kinds.size });
    c = mods.get('sus_bot_add'); const w2 = within(c.windowSec);
    if (c.enabled && w2.some(e => e.id === 'bot_added') && w2.filter(e => e.id !== 'bot_added' && e.sev >= 2).length >= 1) await tryFire('sus_bot_add', 'Bot added alongside other risky actions by the same actor', { events: w2.map(e => e.id) }, [actor.id], { count: w2.length });
    c = mods.get('sus_bypass_attempt');
    if (c.enabled && this.store.recentPunishment(g, actor.id, c.windowSec * 1000)) { n = within(c.windowSec).length; if (n >= c.threshold) await tryFire('sus_bypass_attempt', `Continued acting (${n} actions) after being punished`, { actions: n }, [actor.id], { count: n }); }
    c = mods.get('sus_coordinated');
    if (c.enabled) {
      const actors = []; for (const [k, arr] of this.hist) if (k.startsWith(`${g}:`)) { const nd = arr.filter(e => t - e.t <= c.windowSec * 1000 && destructive(e)).length; if (nd >= 3) actors.push(k.split(':')[1]); }
      if (actors.length >= c.threshold && actors.includes(actor.id)) await tryFire('sus_coordinated', `${actors.length} accounts performing destructive actions together`, { actors }, actors, { count: actors.length });
    }
    return out;
  }

  // ------------------------------------------------------------ /security test
  async simulate(guild, eventId, actorUser, member) {
    const meta = C.ANTINUKE_BY_ID[eventId]; if (!meta) throw new Error(`Unknown antinuke event ${eventId}`);
    const cfg = this.store.getModule(guild.id, 'antinuke', eventId); const an = this.store.getSetting(guild.id, 'antinuke');
    const ex = this.core.exemption(guild, actorUser.id, member, 'antinuke');
    const state = { eventId, label: meta.label, enabled: cfg.enabled, master: an.enabled, punishment: cfg.punishment, exempt: ex.exempt ? ex.reason : null, threshold: cfg.threshold, windowSec: cfg.windowSec };
    state.wouldTrigger = cfg.enabled && an.enabled && !ex.exempt;
    state.reason = !an.enabled ? 'Antinuke master switch is OFF' : !cfg.enabled ? 'This protection is disabled' : ex.exempt ? `Actor is exempt (${ex.reason})` : null;
    if (!state.wouldTrigger) return state;
    const res = await this._fire(guild, { actor: { id: actorUser.id, tag: actorUser.tag || actorUser.username, avatar: actorUser.displayAvatarURL?.() }, member, ex, audit: { status: 'simulated', confidence: 'n/a' }, spec: { source: 'simulation' }, primary: { h: { id: eventId, reason: 'Simulated event (test mode)' }, cfg, meta, count: cfg.threshold, limit: cfg.threshold }, others: [], dryRun: true });
    return { ...state, caseNo: res.caseNo, detail: res.punish.detail };
  }

  // ------------------------------------------------------------ gateway -> spec
  _specs() {
    const self = this; const now = () => this.now(); const S = {};
    const base = (source, guild, hits, audit, o = {}) => ({ source, guild, hits, audit, since: now(), ...o });
    S.guildBanAdd = ([ban]) => base('guildBanAdd', ban.guild, [H('member_ban', 'Member banned', { targetId: ban.user.id, targetDesc: `${ban.user.tag || ban.user.id}` }), H('mass_ban', 'Bans in a short time', { targetId: ban.user.id }), H('dangerous_moderation', 'Ban counted as moderation activity')], { types: [AL.MemberBanAdd], targetId: ban.user.id });
    S.guildBanRemove = ([ban]) => base('guildBanRemove', ban.guild, [H('member_unban', 'Member unbanned', { targetId: ban.user.id, targetDesc: ban.user.tag || ban.user.id })], { types: [AL.MemberBanRemove], targetId: ban.user.id });
    S.guildMemberRemove = ([m]) => base('guildMemberRemove', m.guild, [H('member_kick', 'Member kicked (audit-confirmed)', { targetId: m.id, targetDesc: m.user?.tag || m.id }), H('mass_kick', 'Kicks in a short time', { targetId: m.id }), H('dangerous_moderation', 'Kick counted as moderation activity')], { types: [AL.MemberKick], targetId: m.id, windowMs: 8000 }, { requireMatch: true });
    S.guildMemberUpdate = ([o, n]) => {
      if (!o || o.partial) return null; const hits = []; const g = n.guild; const tid = n.id; const tdesc = n.user?.tag || tid; const types = []; const checks = [];
      const ot = o.communicationDisabledUntilTimestamp || 0; const nt = n.communicationDisabledUntilTimestamp || 0; const t = now();
      if (nt > t && nt !== ot) { hits.push(H('member_timeout', 'Member timed out', { targetId: tid, targetDesc: tdesc }), H('mass_timeout', 'Timeouts in a short time', { targetId: tid }), H('dangerous_moderation', 'Timeout counted as moderation activity')); types.push(AL.MemberUpdate); checks.push(e => e.changes?.some(c => c.key === 'communication_disabled_until')); }
      else if (ot > t && (!nt || nt <= t)) { hits.push(H('timeout_removed', 'Timeout removed', { targetId: tid, targetDesc: tdesc })); types.push(AL.MemberUpdate); checks.push(e => e.changes?.some(c => c.key === 'communication_disabled_until')); }
      if (o.nickname !== n.nickname) { hits.push(H('nickname_change', `Nickname "${o.nickname || '—'}" → "${n.nickname || '—'}"`, { targetId: tid, targetDesc: tdesc }), H('mass_nickname', 'Nickname changes in a short time', { targetId: tid })); types.push(AL.MemberUpdate); checks.push(e => e.changes?.some(c => c.key === 'nick')); }
      const oldR = new Set(o.roles?.cache?.keys?.() || []); const newR = new Set(n.roles?.cache?.keys?.() || []);
      const added = [...newR].filter(x => !oldR.has(x) && x !== g.id); const removed = [...oldR].filter(x => !newR.has(x) && x !== g.id);
      if (added.length) {
        const roles = added.map(id => n.roles.cache.get(id)).filter(Boolean); const dang = roles.filter(r => C.dangerousIn(r.permissions.bitfield).length); const adm = roles.some(r => r.permissions.has(PermissionFlagsBits.Administrator));
        hits.push(H('mass_role_assign', 'Roles assigned to many members', { targetId: tid, targetDesc: tdesc, evidence: { roles: added } }));
        if (dang.length) hits.push(H('role_dangerous_assign', `Dangerous role(s) assigned: ${dang.map(r => r.name).join(', ')}`, { targetId: tid, targetDesc: tdesc, evidence: { roles: dang.map(r => r.id), perms: [...new Set(dang.flatMap(r => C.dangerousIn(r.permissions.bitfield)))] } }));
        if (dang.length && n.user?.bot) hits.push(H('role_dangerous_bot', `Dangerous role given to bot ${tdesc}`, { targetId: tid, targetDesc: tdesc }));
        if (adm && n.user?.bot) hits.push(H('bot_admin_granted', `Administrator given to bot ${tdesc}`, { targetId: tid, targetDesc: tdesc }));
      }
      if (removed.length) hits.push(H('role_remove', `Role(s) removed: ${removed.join(', ')}`, { targetId: tid, targetDesc: tdesc, evidence: { roles: removed } }), H('mass_role_remove', 'Roles removed from many members', { targetId: tid }));
      if (added.length || removed.length) { types.push(AL.MemberRoleUpdate); checks.push(e => e.changes?.some(c => c.key === '$add' || c.key === '$remove')); }
      if (!hits.length) return null;
      return base('guildMemberUpdate', g, hits, { types: [...new Set(types)], targetId: tid, match: e => !e.changes || checks.some(f => f(e)) || !e.changes.length }, { ignoreSelfOf: tid, requireMatch: !hits.some(h => C.ANTINUKE_BY_ID[h.id].sev >= 3) });
    };
    S.channelCreate = ([ch]) => ch.guild ? base('channelCreate', ch.guild, [isCat(ch) ? H('category_create', 'Category created', { targetId: ch.id, targetDesc: chDesc(ch) }) : H('channel_create', 'Channel created', { targetId: ch.id, targetDesc: chDesc(ch) }), H('mass_channel_create', 'Channels created in a short time', { targetId: ch.id, targetDesc: chDesc(ch) })], { types: [AL.ChannelCreate], targetId: ch.id }, { channelId: ch.id }) : null;
    S.channelDelete = ([ch]) => ch.guild ? base('channelDelete', ch.guild, [isCat(ch) ? H('category_delete', 'Category deleted', { targetId: ch.id, targetDesc: chDesc(ch) }) : H('channel_delete', 'Channel deleted', { targetId: ch.id, targetDesc: chDesc(ch) }), H('mass_channel_delete', 'Channels deleted in a short time', { targetId: ch.id, targetDesc: chDesc(ch) })], { types: [AL.ChannelDelete], targetId: ch.id }, { channelId: ch.id, snapshot: { kind: 'channel', obj: ch } }) : null;
    S.channelUpdate = ([o, n]) => {
      if (!n.guild) return null; const hits = []; const d = { targetId: n.id, targetDesc: chDesc(n) }; const cat = isCat(n); const forum = n.type === ChannelType.GuildForum || n.type === ChannelType.GuildMedia;
      if (o.name !== n.name) hits.push(H('channel_rename', `Renamed "${o.name}" → "${n.name}"`, d));
      if (o.rawPosition !== n.rawPosition || o.parentId !== n.parentId) hits.push(H('channel_position', 'Channel moved', d));
      const setKeys = ['type', 'topic', 'nsfw', 'rateLimitPerUser', 'bitrate', 'userLimit', 'rtcRegion', 'videoQualityMode', 'defaultAutoArchiveDuration', 'defaultThreadRateLimitPerUser'];
      if (setKeys.some(k => changed(o[k], n[k]))) hits.push(H('channel_settings', 'Type/settings changed', d));
      if (forum && (changed(o.availableTags, n.availableTags) || changed(o.defaultReactionEmoji, n.defaultReactionEmoji) || o.defaultSortOrder !== n.defaultSortOrder || o.defaultForumLayout !== n.defaultForumLayout)) hits.push(H('forum_settings', 'Forum settings changed', d));
      if (owSig(o) !== owSig(n)) { hits.push(H(cat ? 'category_permissions' : 'channel_permissions', 'Permission overwrites changed', d)); if (everyoneSig(o) !== everyoneSig(n)) hits.push(H('channel_overwrites', '@everyone overwrite changed', d)); }
      if (!hits.length) return null;
      hits.push(H('channel_update', 'Channel updated', d), H('mass_channel_update', 'Channels updated in a short time', d));
      return base('channelUpdate', n.guild, hits, { types: [AL.ChannelUpdate, AL.ChannelOverwriteCreate, AL.ChannelOverwriteUpdate, AL.ChannelOverwriteDelete], targetId: n.id }, { requireMatch: true, channelId: n.id });
    };
    S.threadCreate = ([th, isNew]) => (isNew && th.guild) ? base('threadCreate', th.guild, [H('thread_create', 'Thread created', { targetId: th.id, targetDesc: th.name }), H('mass_thread_create', 'Threads created in a short time', { targetId: th.id })], { types: [AL.ThreadCreate], targetId: th.id }, { requireMatch: true, channelId: th.parentId }) : null;
    S.threadDelete = ([th]) => th.guild ? base('threadDelete', th.guild, [H('thread_delete', 'Thread deleted', { targetId: th.id, targetDesc: th.name })], { types: [AL.ThreadDelete], targetId: th.id }, { requireMatch: true, channelId: th.parentId }) : null;
    S.threadUpdate = ([o, n]) => (n.guild && (o.name !== n.name || o.locked !== n.locked || o.archived !== n.archived || o.rateLimitPerUser !== n.rateLimitPerUser || o.autoArchiveDuration !== n.autoArchiveDuration)) ? base('threadUpdate', n.guild, [H('thread_settings', 'Thread settings changed', { targetId: n.id, targetDesc: n.name })], { types: [AL.ThreadUpdate], targetId: n.id }, { requireMatch: true, channelId: n.parentId }) : null;
    const roleHits = (r) => { const hits = []; const dang = C.dangerousIn(r.permissions.bitfield); const d = { targetId: r.id, targetDesc: `@${r.name} (${r.id})` }; if (r.permissions.has(PermissionFlagsBits.Administrator)) hits.push(H('role_admin_grant', 'Role has Administrator', { ...d, evidence: { perms: ['Administrator'] } })); if (dang.length) hits.push(H('role_dangerous_grant', `Dangerous permissions: ${dang.join(', ')}`, { ...d, evidence: { perms: dang } })); return hits; };
    S.roleCreate = ([r]) => r.managed ? null : base('roleCreate', r.guild, [H('role_create', 'Role created', { targetId: r.id, targetDesc: `@${r.name} (${r.id})` }), H('mass_role_create', 'Roles created in a short time', { targetId: r.id }), ...roleHits(r)], { types: [AL.RoleCreate], targetId: r.id });
    S.roleDelete = ([r]) => r.managed ? null : base('roleDelete', r.guild, [H('role_delete', 'Role deleted', { targetId: r.id, targetDesc: `@${r.name} (${r.id})` }), H('mass_role_delete', 'Roles deleted in a short time', { targetId: r.id })], { types: [AL.RoleDelete], targetId: r.id }, { snapshot: { kind: 'role', obj: r } });
    S.roleUpdate = ([o, n]) => {
      if (n.managed) return null; const hits = []; const d = { targetId: n.id, targetDesc: `@${n.name} (${n.id})` };
      if (o.name !== n.name) hits.push(H('role_rename', `Renamed "${o.name}" → "${n.name}"`, d));
      const ob = BigInt(o.permissions.bitfield); const nb = BigInt(n.permissions.bitfield);
      if (ob !== nb) {
        hits.push(H('role_permissions', 'Role permissions changed', d));
        const gained = C.dangerousIn(nb & ~ob); const list = C.dangerousIn(nb).filter(k => !C.dangerousIn(ob).includes(k));
        if ((nb & PermissionFlagsBits.Administrator) && !(ob & PermissionFlagsBits.Administrator)) hits.push(H('role_admin_grant', 'Administrator granted to role', { ...d, evidence: { perms: ['Administrator'] } }));
        else if (gained.length && list.length) hits.push(H('role_dangerous_grant', `Dangerous permissions granted: ${list.join(', ')}`, { ...d, evidence: { perms: list } }));
      }
      if (ob & PermissionFlagsBits.Administrator) hits.push(H('admin_role_modified', 'Existing admin role modified', d));
      if (o.rawPosition !== n.rawPosition) hits.push(H('role_hierarchy', 'Role hierarchy changed', d));
      if (!hits.length && (o.color !== n.color || o.hoist !== n.hoist || o.mentionable !== n.mentionable || o.icon !== n.icon)) hits.push(H('role_update', 'Role updated', d));
      if (!hits.length) return null;
      if (!hits.some(h => h.id === 'role_update')) hits.push(H('role_update', 'Role updated', d));
      hits.push(H('mass_role_update', 'Roles updated in a short time', d));
      return base('roleUpdate', n.guild, hits, { types: [AL.RoleUpdate], targetId: n.id }, { requireMatch: hits.every(h => ['role_hierarchy', 'role_update', 'mass_role_update'].includes(h.id)) });
    };
    const WHK = { [AL.WebhookCreate]: 'create', [AL.WebhookDelete]: 'delete', [AL.WebhookUpdate]: 'update' };
    S.webhooksUpdate = ([ch]) => ch.guild ? base('webhooksUpdate', ch.guild, [H('webhook_create', 'x'), H('webhook_delete', 'x'), H('webhook_update', 'x')], { types: Object.keys(WHK).map(Number), windowMs: 6000 }, {
      requireMatch: true, channelId: ch.id,
      fromEntry: e => { const t = WHK[e.action]; const d = { targetId: e.targetId, targetDesc: `webhook ${e.target?.name || e.targetId}`, resource: `#${ch.name || ch.id}` };
        if (t === 'create') return [H('webhook_create', 'Webhook created', d), H('mass_webhook_create', 'Webhooks created in a short time', d)];
        if (t === 'delete') return [H('webhook_delete', 'Webhook deleted', d)];
        const keys = (e.changes || []).map(c => c.key); const hs = [H('webhook_update', 'Webhook updated', d)]; if (keys.includes('name')) hs.push(H('webhook_rename', 'Webhook renamed', d)); if (keys.includes('channel_id')) hs.push(H('webhook_channel', 'Webhook moved to another channel', d)); return hs; }
    }) : null;
    S.guildUpdate = ([o, n]) => {
      const hits = []; const d = { targetId: n.id, targetDesc: n.name };
      const pairs = [['name', 'guild_name'], ['icon', 'guild_icon'], ['banner', 'guild_banner'], ['description', 'guild_description'], ['verificationLevel', 'guild_verification'], ['defaultMessageNotifications', 'guild_notifications'], ['explicitContentFilter', 'guild_moderation'], ['mfaLevel', 'guild_security']];
      for (const [k, id] of pairs) if (o[k] !== n[k]) hits.push(H(id, `${k}: ${String(o[k] ?? '—').slice(0, 60)} → ${String(n[k] ?? '—').slice(0, 60)}`, d));
      if (o.vanityURLCode !== n.vanityURLCode) hits.push(H('guild_vanity', `Vanity ${o.vanityURLCode || '—'} → ${n.vanityURLCode || '—'}`, d), H('vanity_unauthorized', 'Vanity URL changed', d));
      if (o.widgetEnabled !== n.widgetEnabled || o.widgetChannelId !== n.widgetChannelId) hits.push(H('guild_widget', 'Widget settings changed', d));
      if (o.systemChannelId !== n.systemChannelId || changed(o.systemChannelFlags?.bitfield, n.systemChannelFlags?.bitfield)) hits.push(H('guild_system_channel', 'System channel changed', d));
      const of = [...(o.features || [])].sort(); const nf = [...(n.features || [])].sort();
      if (o.rulesChannelId !== n.rulesChannelId || o.publicUpdatesChannelId !== n.publicUpdatesChannelId || of.includes('COMMUNITY') !== nf.includes('COMMUNITY')) hits.push(H('guild_community', 'Community settings changed', d));
      if (changed(of, nf)) hits.push(H('guild_features', `Features: ${[...nf.filter(x => !of.includes(x)).map(x => `+${x}`), ...of.filter(x => !nf.includes(x)).map(x => `-${x}`)].join(' ')}`, d));
      if (!hits.length) return null;
      hits.push(H('mass_config', 'Server settings changed repeatedly', d));
      return base('guildUpdate', n, hits, { types: [AL.GuildUpdate] }, { requireMatch: true });
    };
    S.inviteCreate = ([inv]) => inv.guild ? base('inviteCreate', inv.guild, [H('invite_create', `Invite ${inv.code} created`, { targetId: inv.code, targetDesc: inv.code }), H('mass_invite_create', 'Invites created in a short time', { targetId: inv.code }), H('invite_spam', 'Invite creation rate', { targetId: inv.code }), ...((!inv.maxAge && !inv.maxUses) ? [H('invite_suspicious', 'Unlimited-age, unlimited-use invite', { targetId: inv.code, targetDesc: inv.code })] : [])], null, { actorId: inv.inviterId || inv.inviter?.id, actorTag: inv.inviter?.tag, channelId: inv.channelId }) : null;
    S.inviteDelete = ([inv]) => inv.guild ? base('inviteDelete', inv.guild, [H('invite_delete', `Invite ${inv.code} deleted`, { targetId: inv.code, targetDesc: inv.code })], { types: [AL.InviteDelete], match: e => (e.changes || []).some(c => c.key === 'code' && (c.old === inv.code || c.new === inv.code)) || e.target?.code === inv.code }, { requireMatch: true }) : null;
    S.guildMemberAdd = ([m]) => {
      if (!m.user?.bot) return null; const dang = C.dangerousIn(m.permissions?.bitfield || 0n); const hits = [H('bot_added', `Bot ${m.user.tag || m.id} added`, { targetId: m.id, targetDesc: m.user.tag || m.id })];
      if (m.permissions?.has?.(PermissionFlagsBits.Administrator)) hits.push(H('bot_added_admin', 'Bot added with Administrator', { targetId: m.id, targetDesc: m.user.tag || m.id }));
      if (dang.length) hits.push(H('integration_suspicious', `Bot holds dangerous permissions: ${dang.join(', ')}`, { targetId: m.id, targetDesc: m.user.tag || m.id, evidence: { perms: dang } }));
      return base('guildMemberAdd', m.guild, hits, { types: [AL.BotAdd], targetId: m.id, windowMs: 15000 }, { bot: true, extra: async guild => { const mm = guild.members.cache.get(m.id) || await guild.members.fetch(m.id).catch(() => null); if (mm?.kickable) { await mm.kick('AunXz Antinuke: unauthorized bot'); return 'bot removed'; } return 'bot could not be removed (hierarchy)'; } });
    };
    const INT = { [AL.IntegrationCreate]: 'create', [AL.IntegrationUpdate]: 'update', [AL.IntegrationDelete]: 'delete' };
    S.guildIntegrationsUpdate = ([guild]) => base('guildIntegrationsUpdate', guild, [H('integration_create', 'x'), H('integration_update', 'x'), H('integration_delete', 'x')], { types: Object.keys(INT).map(Number), windowMs: 6000 }, {
      requireMatch: true, fromEntry: e => { const t = INT[e.action]; const d = { targetId: e.targetId, targetDesc: `integration ${e.target?.name || e.targetId || ''}` }; return [H(`integration_${t}`, `Integration ${t}d`, d)]; }
    });
    S.applicationCommandPermissionsUpdate = ([data]) => data?.guildId ? base('applicationCommandPermissionsUpdate', { id: data.guildId, __lazy: true }, [H('app_permissions', 'Application command permissions changed', { targetId: data.applicationId, targetDesc: `application ${data.applicationId}` })], { types: [AL.ApplicationCommandPermissionUpdate], windowMs: 6000 }, { requireMatch: true, needsGuildId: data.guildId }) : null;
    S.emojiCreate = ([e]) => base('emojiCreate', e.guild, [H('emoji_create', `Emoji :${e.name}: created`, { targetId: e.id, targetDesc: e.name }), H('mass_emoji_create', 'Emojis created in a short time', { targetId: e.id })], { types: [AL.EmojiCreate], targetId: e.id });
    S.emojiDelete = ([e]) => base('emojiDelete', e.guild, [H('emoji_delete', `Emoji :${e.name}: deleted`, { targetId: e.id, targetDesc: e.name }), H('mass_emoji_delete', 'Emojis deleted in a short time', { targetId: e.id })], { types: [AL.EmojiDelete], targetId: e.id });
    S.emojiUpdate = ([o, n]) => base('emojiUpdate', n.guild, [H('emoji_update', `Emoji :${o.name}: → :${n.name}:`, { targetId: n.id, targetDesc: n.name })], { types: [AL.EmojiUpdate], targetId: n.id }, { requireMatch: true });
    S.stickerCreate = ([s]) => base('stickerCreate', s.guild, [H('sticker_create', `Sticker ${s.name} created`, { targetId: s.id, targetDesc: s.name }), H('mass_sticker_change', 'Sticker changes in a short time', { targetId: s.id })], { types: [AL.StickerCreate], targetId: s.id });
    S.stickerDelete = ([s]) => base('stickerDelete', s.guild, [H('sticker_delete', `Sticker ${s.name} deleted`, { targetId: s.id, targetDesc: s.name }), H('mass_sticker_change', 'Sticker changes in a short time', { targetId: s.id })], { types: [AL.StickerDelete], targetId: s.id });
    S.stickerUpdate = ([o, n]) => base('stickerUpdate', n.guild, [H('sticker_update', `Sticker ${o.name} → ${n.name}`, { targetId: n.id, targetDesc: n.name }), H('mass_sticker_change', 'Sticker changes in a short time', { targetId: n.id })], { types: [AL.StickerUpdate], targetId: n.id }, { requireMatch: true });
    S.guildScheduledEventCreate = ([e]) => e.guild ? base('guildScheduledEventCreate', e.guild, [H('event_create', `Event "${e.name}" created`, { targetId: e.id, targetDesc: e.name })], { types: [AL.GuildScheduledEventCreate], targetId: e.id }) : null;
    S.guildScheduledEventDelete = ([e]) => e.guild ? base('guildScheduledEventDelete', e.guild, [H('event_delete', `Event "${e.name}" deleted`, { targetId: e.id, targetDesc: e.name })], { types: [AL.GuildScheduledEventDelete], targetId: e.id }) : null;
    S.guildScheduledEventUpdate = ([o, n]) => (n.guild && o && (o.name !== n.name || o.description !== n.description || o.scheduledStartTimestamp !== n.scheduledStartTimestamp || o.channelId !== n.channelId)) ? base('guildScheduledEventUpdate', n.guild, [H('event_update', `Event "${n.name}" modified`, { targetId: n.id, targetDesc: n.name })], { types: [AL.GuildScheduledEventUpdate], targetId: n.id }, { requireMatch: true }) : null;
    const stage = (src) => ([a, b]) => { const s = b || a; return s.guild ? base(src, s.guild, [H('stage_config', `Stage ${src.replace('stageInstance', '').toLowerCase()}`, { targetId: s.id, targetDesc: s.topic || s.id })], { types: [AL.StageInstanceCreate, AL.StageInstanceUpdate, AL.StageInstanceDelete], targetId: s.id }, { requireMatch: true }) : null; };
    S.stageInstanceCreate = stage('stageInstanceCreate'); S.stageInstanceUpdate = stage('stageInstanceUpdate'); S.stageInstanceDelete = stage('stageInstanceDelete');
    S.voiceStateUpdate = ([o, n]) => {
      const g = n.guild || o.guild; const t = now(); const uid = n.id || o.id;
      let id = null;
      if (o.channelId && !n.channelId) id = 'voice_disconnect'; else if (o.channelId && n.channelId && o.channelId !== n.channelId) id = 'voice_move';
      if (!id) return null;
      const type = id === 'voice_disconnect' ? AL.MemberDisconnect : AL.MemberMove;
      return base('voiceStateUpdate', g, [H(id, id === 'voice_disconnect' ? 'Member disconnected from voice' : 'Member moved between voice channels', { targetId: uid, targetDesc: n.member?.user?.tag || uid })], {
        types: [type], windowMs: 4000, reuse: true, match: e => (e.extra?.count ?? 1) > (self.voiceSeen.get(e.id)?.count ?? 0) && t - (e.createdTimestamp || t) < 15000 + (e.extra?.count ?? 1) * 1000,
        onMatched: e => self.voiceSeen.set(e.id, { count: e.extra?.count ?? 1, at: self.now() })
      }, { requireMatch: true, ignoreSelfOf: uid });
    };
    return S;
  }

  // ------------------------------------------------------------ dispatch + listeners
  async dispatch(name, args) {
    const build = this.SPECS[name]; if (!build) return null;
    let spec; try { spec = build(args); } catch (e) { console.warn(`[security] spec ${name}:`, e.message); return null; }
    if (!spec) return null;
    let guild = spec.guild;
    if (guild?.__lazy) guild = this.opts.client?.guilds?.cache?.get(spec.needsGuildId) || null;
    if (!guild?.id) return null;
    if (this.isDup(`${name}:${spec.hits[0]?.targetId || ''}:${spec.hits.map(h => h.id).join(',')}`)) return { skipped: 'duplicate_event' };
    const an = this.store.getSetting(guild.id, 'antinuke');
    if (!an.enabled) return { skipped: 'master_off' };
    if (spec.snapshot && an.recovery) this.saveSnapshot(guild, spec.snapshot);
    const res = await this.handle(guild, spec);
    return res;
  }
  saveSnapshot(guild, { kind, obj }) {
    try {
      if (kind === 'channel') {
        this.store.saveResource(guild.id, 'channel', obj.id, obj.name, { name: obj.name, type: obj.type, parentId: obj.parentId, parentName: obj.parent?.name, topic: obj.topic, nsfw: obj.nsfw, rateLimitPerUser: obj.rateLimitPerUser, bitrate: obj.bitrate, userLimit: obj.userLimit, position: obj.rawPosition,
          overwrites: [...(obj.permissionOverwrites?.cache?.values?.() || [])].map(o => ({ id: o.id, type: o.type, allow: String(o.allow?.bitfield ?? 0), deny: String(o.deny?.bitfield ?? 0) })) });
      } else if (kind === 'role') {
        this.store.saveResource(guild.id, 'role', obj.id, obj.name, { name: obj.name, color: obj.color, hoist: obj.hoist, mentionable: obj.mentionable, permissions: String(obj.permissions.bitfield), position: obj.rawPosition ?? obj.position });
      }
      this.store.pruneResources(guild.id);
    } catch (e) { console.warn('[security] snapshot failed:', e.message); }
  }
  attach(client) {
    this.opts.client = client; const names = Object.keys(this.SPECS);
    for (const n of names) client.on(n, (...args) => { this.dispatch(n, args).catch(e => console.warn(`[security] antinuke ${n}:`, e?.message || e)); });
    client.on('messageCreate', m => { if (m.webhookId && m.guild) this.onWebhookMessage(m).catch(() => { }); });
    return names;
  }
  async onWebhookMessage(m) {
    const guild = m.guild; const g = guild.id; const st = this.store; const an = st.getSetting(g, 'antinuke'); if (!an.enabled) return null;
    const mods = st.allModules(g, 'antinuke');
    const unauth = mods.get('webhook_unauthorized_use'); const susp = mods.get('webhook_suspicious');
    if (!unauth.enabled && !susp.enabled) return null;
    let owner = this.webhookOwners.get(m.webhookId);
    if (!owner || this.now() - owner.at > 300000) {
      owner = { id: null, tag: null, at: this.now() };
      try { const hooks = await m.channel.fetchWebhooks(); const w = hooks.get(m.webhookId); if (w?.owner) { owner.id = w.owner.id; owner.tag = w.owner.tag || w.owner.username; } } catch { /* needs Manage Webhooks */ }
      this.webhookOwners.set(m.webhookId, owner);
    }
    const hits = [];
    const mentionAbuse = /@everyone|@here/.test(m.content || '') || (m.mentions?.users?.size || 0) >= 10;
    if (unauth.enabled && owner.id) hits.push(H('webhook_unauthorized_use', `Webhook ${m.webhookId} (owned by a non-trusted user) posted`, { targetId: m.webhookId, targetDesc: `webhook ${m.author?.username || m.webhookId}`, resource: `<#${m.channelId}>` }));
    if (susp.enabled) hits.push(H('webhook_suspicious', mentionAbuse ? 'Webhook message with mass mentions' : 'Webhook message burst', { targetId: m.webhookId, targetDesc: `webhook ${m.author?.username || m.webhookId}`, resource: `<#${m.channelId}>`, evidence: { mentionAbuse } }));
    if (!hits.length) return null;
    if (!owner.id) {
      // owner unknown: count per webhook and report without punishing
      const cfg = susp; const n = this.count(g, `wh:${m.webhookId}`, 'webhook_suspicious', cfg.windowSec);
      if (cfg.enabled && n >= cfg.threshold && !this._coolActive(g, `wh:${m.webhookId}`, 'webhook_suspicious')) { this._setCool(g, `wh:${m.webhookId}`, 'webhook_suspicious'); return this._rawUnattr(guild, hits[hits.length - 1], cfg, n); }
      return null;
    }
    return this.handle(guild, { source: 'messageCreate', hits, actorId: owner.id, actorTag: owner.tag, channelId: m.channelId });
  }
  async _rawUnattr(guild, h, cfg, n) {
    const meta = C.ANTINUKE_BY_ID[h.id];
    const r = await this.core.raise(guild, { system: 'antinuke', eventId: h.id, action: meta.label, targetId: h.targetId, targetDesc: h.targetDesc, resource: h.resource, reason: `${h.reason}: ${n} messages in ${cfg.windowSec}s — webhook owner could not be determined; nobody was punished.`, threshold: { count: n, limit: cfg.threshold, windowSec: cfg.windowSec }, configuredPunishment: cfg.punishment, executedPunishment: null, success: null, evidence: h.evidence || {}, audit: { status: 'webhook_owner_unknown' }, sev: meta.sev, alerts: cfg.alerts });
    return { unattributed: true, caseNo: r.caseNo };
  }
}
function st_ok() { return true; }

module.exports = { Antinuke, SMART, GRANT_IDS };
