'use strict';
// AunXz AutoMod runtime — wires pure detectors (filters.js) to Discord events, punishments and incidents.
const { AuditLogEvent: AL, PermissionFlagsBits } = require('discord.js');
const F = require('./filters');
const ui = require('./ui');

const RANK = { delete: 0, warn: 1, timeout: 2, quarantine: 3, kick: 4, ban: 5 };
const LINKY = new Set(['links', 'discord_invites', 'external_invites', 'advertisement', 'website_ad', 'phishing', 'scam_links', 'malicious_domains', 'shorteners', 'repeated_links', 'domain_spoofing', 'affiliate', 'link_spam', 'unauthorized_promo']);

class Automod {
  constructor(core) {
    this.core = core; this.store = core.store; this.now = core.now; this.tracker = new F.Tracker();
    this.cool = new Map(); this.seen = new Map(); this.ownDeletes = new Map(); this.ident = new Map(); this.respSeen = new Map();
  }
  sweep() { this.tracker.sweep(this.now()); const t = this.now(); for (const [k, v] of this.cool) if (t - v > 3600000) this.cool.delete(k); for (const [k, v] of this.seen) if (t - v > 120000) this.seen.delete(k); for (const [k, v] of this.ownDeletes) if (t - v > 60000) this.ownDeletes.delete(k); for (const [k, v] of this.ident) if (t - v.at > 120000) this.ident.delete(k); }

  fromMessage(m) {
    const t = this.now(); const member = m.member;
    return {
      id: m.id, content: m.content || '', authorId: m.author?.id, authorBot: !!m.author?.bot, webhookId: m.webhookId || null, channelId: m.channelId,
      attachments: [...(m.attachments?.values?.() || [])].map(a => ({ name: a.name, contentType: a.contentType, size: a.size })),
      stickers: m.stickers?.size || 0, embeds: m.embeds?.length || 0,
      mentions: { users: m.mentions?.users?.size || 0, roles: [...(m.mentions?.roles?.keys?.() || [])] },
      accountAgeDays: m.author?.createdTimestamp ? (t - m.author.createdTimestamp) / 86400000 : null,
      joinedHours: member?.joinedTimestamp ? (t - member.joinedTimestamp) / 3600000 : null
    };
  }
  _protectedRoleIds(guild, G) {
    if (G.protectedRoles?.length) return G.protectedRoles;
    const flags = PermissionFlagsBits.Administrator | PermissionFlagsBits.ManageGuild | PermissionFlagsBits.ManageMessages | PermissionFlagsBits.ModerateMembers | PermissionFlagsBits.KickMembers | PermissionFlagsBits.BanMembers;
    return [...(guild.roles?.cache?.values?.() || [])].filter(r => r.id !== guild.id && (BigInt(r.permissions.bitfield) & flags)).map(r => r.id);
  }
  _moduleExempt(cfg, userId, roleIds, channelId) { return cfg.exemptUsers.includes(userId) || cfg.exemptRoles.some(r => roleIds.includes(r)) || (channelId && cfg.exemptChannels.includes(channelId)); }
  _globalExempt(G, userId, roleIds, channelId) { return G.exemptUsers.includes(userId) || G.exemptRoles.some(r => roleIds.includes(r)) || (channelId && G.exemptChannels.includes(channelId)); }

  /** Evaluate message-target filters.  Returns hits sorted by severity/punishment. */
  evaluate(g, a, key, o = {}) {
    const G = this.store.getSetting(g, 'automod'); const mods = this.store.allModules(g, 'automod'); const t = this.now(); const out = [];
    const env = { G, recent: win => this.tracker.recent(g, key, win, t), usersWithHash: win => this.tracker.usersWithHash(g, a.hash, win, t) };
    const roleIds = o.roleIds || [];
    for (const f of F.FILTERS) {
      const cfg = mods.get(f.id); if (!cfg.enabled && !o.all) continue;
      if (f.target !== 'message') continue;
      if (f.only === 'webhook' && !a.isWebhook) continue; if (f.only === 'bot' && !(a.isBot && !a.isWebhook)) continue;
      if (!o.all && this._moduleExempt(cfg, a.authorId, roleIds, a.channelId)) continue;
      const rc = F.resolveCfg(f, cfg);
      let r = null; try { r = F.DETECTORS[f.id](a, rc, env); } catch (e) { console.warn(`[automod] detector ${f.id}:`, e.message); }
      if (r) out.push({ f, cfg, rc, r });
    }
    return out.sort((x, y) => y.f.sev - x.f.sev || (RANK[y.cfg.punishment] || 0) - (RANK[x.cfg.punishment] || 0));
  }

  async onMessage(message, o = {}) {
    const guild = message.guild; if (!guild || !message.author) return null;
    if (this.core.client?.user && message.author.id === this.core.client.user.id) return null;
    if (message.system) return null;
    const g = guild.id; const G = this.store.getSetting(g, 'automod'); if (!G.enabled) return { skipped: 'master_off' };
    const isWebhook = !!message.webhookId; const uid = isWebhook ? `wh:${message.webhookId}` : message.author.id;
    const member = message.member || (!isWebhook ? await guild.members.fetch(message.author.id).catch(() => null) : null);
    const roleIds = this.core.roleIds(member);
    if (!isWebhook) {
      const ex = this.core.exemption(guild, message.author.id, member, 'automod'); if (ex.exempt) return { skipped: ex.reason };
      if (this._globalExempt(G, message.author.id, roleIds, message.channelId)) return { skipped: 'global_exempt' };
    } else if (this._globalExempt(G, '-', [], message.channelId)) return { skipped: 'global_exempt' };
    const plain = this.fromMessage({ ...message, id: message.id, member, author: message.author, content: message.content, mentions: message.mentions, attachments: message.attachments, stickers: message.stickers, embeds: message.embeds, webhookId: message.webhookId, channelId: message.channelId });
    const a = F.analyze(plain); a.id = message.id; a.authorId = message.author.id;
    if (!o.edited) {
      const rec = F.toRecord(a, this.now(), message.id); this.tracker.push(g, uid, rec);
      if (a.len >= 20) this.tracker.pushHash(g, a.hash, uid, this.now(), a.accountAgeDays);
    }
    const hits = this.evaluate(g, a, uid, { roleIds });
    // protected roles need guild context
    const pr = this.store.getModule(g, 'automod', 'unauthorized_role_pings');
    if (pr.enabled && a.roles.length && !this._moduleExempt(pr, message.author.id, roleIds, message.channelId) && !hits.some(h => h.f.id === 'unauthorized_role_pings')) {
      const prot = this._protectedRoleIds(guild, G); const can = member?.permissions?.has?.(PermissionFlagsBits.MentionEveryone) && member?.permissions?.has?.(PermissionFlagsBits.ManageMessages);
      const bad = a.roles.filter(r => prot.includes(r)); if (bad.length && !can) hits.push({ f: F.FILTER_BY_ID.unauthorized_role_pings, cfg: pr, rc: F.resolveCfg(F.FILTER_BY_ID.unauthorized_role_pings, pr), r: { reason: 'Pinged protected role(s)', evidence: { roles: bad } } });
    }
    const hl = hits.filter(h => h.f.id !== 'unauthorized_role_pings' || true);
    if (!hl.length) return { hits: [] };
    return this._act(guild, { member, user: message.author, message, a, hits: hl, uid, isWebhook, G });
  }

  async _act(guild, { member, user, message, a, hits, uid, isWebhook, G }) {
    const g = guild.id; const store = this.store; const t = this.now(); const primary = hits[0];
    let punishment = primary.cfg.punishment;
    if (isWebhook && !['delete', 'warn'].includes(punishment)) punishment = 'delete';
    const coolKey = `${g}:${uid}:${primary.f.id}`; const inCool = primary.cfg.cooldownSec > 0 && this.cool.get(coolKey) && t - this.cool.get(coolKey) < primary.cfg.cooldownSec * 1000;
    const effective = inCool && punishment !== 'delete' ? 'delete' : punishment;
    store.bump(g, 'automod.hits'); if (hits.some(h => LINKY.has(h.f.id)) ) store.bump(g, 'automod.links');
    let deleted = false; let p = null;
    const alsoDelete = message && (effective === 'delete' || primary.cfg.settings.alsoDelete !== false);
    const test = store.getSetting(g, 'engine').testMode;
    if (alsoDelete && !test) { this.ownDeletes.set(message.id, t); try { await message.delete(); deleted = true; store.bump(g, 'automod.deleted'); } catch { /* already gone or missing perms */ } }
    if (effective !== 'delete') {
      p = await this.core.punish(guild, isWebhook ? null : user.id, effective, { reason: `AutoMod: ${primary.f.label} — ${primary.r.reason}`, member, message, settings: G });
      if (p.executed || p.dryRun) this.cool.set(coolKey, t);
    } else if (test) p = { dryRun: true, success: true, detail: 'Would delete the message' };
    else p = { executed: deleted, success: deleted, detail: deleted ? 'Message deleted' : 'Could not delete message' };
    const needIncident = (effective !== 'delete') || !this._recentIncident(g, uid, primary.f.id);
    if (needIncident) {
      this.seen.set(`${g}:${uid}:${primary.f.id}`, t);
      await this.core.raise(guild, {
        system: 'automod', eventId: primary.f.id, actorId: isWebhook ? null : user.id, actorTag: user.tag || user.username, actorAvatar: user.displayAvatarURL?.(), action: `Message filtered (${primary.f.label})`,
        targetDesc: message ? `Message ${message.id}` : undefined, resource: message ? `<#${message.channelId}>` : undefined, reason: primary.r.reason,
        threshold: { count: primary.r.evidence?.count ?? 1, limit: primary.rc.th, windowSec: primary.rc.win }, configuredPunishment: primary.cfg.punishment,
        executedPunishment: (p?.executed || p?.dryRun || p?.duplicate) ? effective : null, success: p?.dryRun ? true : (p ? p.success : null), whitelisted: false, testMode: !!p?.dryRun,
        evidence: { filter: primary.f.id, hit: primary.r.evidence, content: ui.clip(String(message?.content || '').replace(/`/g, "'"), 300), messageId: message?.id, channelId: message?.channelId, deleted, punishDetail: p?.detail, alsoHit: hits.slice(1).map(h => h.f.id), webhookId: isWebhook ? message.webhookId : undefined },
        audit: { status: 'n/a' }, sev: primary.f.sev, alerts: primary.cfg.alerts, riskDelta: [0, 0.5, 1.5, 3][primary.f.sev]
      });
    }
    await this._respond(guild, message?.channel, user, primary, effective, G);
    return { hits: hits.map(h => h.f.id), punishment: effective, deleted, punish: p };
  }
  _recentIncident(g, uid, fid) { const v = this.seen.get(`${g}:${uid}:${fid}`); return v && this.now() - v < 60000; }
  async _respond(guild, channel, user, primary, effective, G) {
    if (!channel?.send || effective === 'ban' || effective === 'kick') return;
    const key = `${guild.id}:${channel.id}`; const t = this.now(); if (this.respSeen.get(key) && t - this.respSeen.get(key) < 3000) return; this.respSeen.set(key, t);
    if (this.respSeen.size > 500) for (const [k, v] of this.respSeen) if (t - v > 10000) this.respSeen.delete(k);
    const text = String(primary.cfg.message || G.defaultMessage || '').replace(/\{user\}/g, `<@${user.id}>`).replace(/\{reason\}/g, primary.r.reason).replace(/\{filter\}/g, primary.f.label).replace(/\{punishment\}/g, ui.plabel(effective));
    if (!text) return;
    try { const m = await channel.send({ content: ui.clip(text, 400), allowedMentions: { users: [user.id] } }); setTimeout(() => m.delete().catch(() => { }), 6000).unref?.(); } catch { /* no permission */ }
  }

  // ------------------------------------------------------------ event-based filters
  async _eventHit(guild, user, member, fid, extra = {}) {
    const g = guild.id; const cfg = this.store.getModule(g, 'automod', fid); const f = F.FILTER_BY_ID[fid]; const G = this.store.getSetting(g, 'automod');
    if (!cfg.enabled || !G.enabled) return null;
    const ex = this.core.exemption(guild, user.id, member, 'automod'); if (ex.exempt) return { skipped: ex.reason };
    const roleIds = this.core.roleIds(member); if (this._globalExempt(G, user.id, roleIds, null) || this._moduleExempt(cfg, user.id, roleIds, extra.channelId)) return { skipped: 'exempt' };
    const coolKey = `${g}:${user.id}:${fid}`; const t = this.now();
    if (this.cool.get(coolKey) && t - this.cool.get(coolKey) < Math.max(10, cfg.cooldownSec) * 1000) return { skipped: 'cooldown' };
    this.cool.set(coolKey, t);
    const p = await this.core.punish(guild, user.id, cfg.punishment, { reason: `AutoMod: ${f.label} — ${extra.reason}`, member, settings: G });
    const r = await this.core.raise(guild, { system: 'automod', eventId: fid, actorId: user.id, actorTag: user.tag || user.username, actorAvatar: user.displayAvatarURL?.(), action: f.label, targetDesc: extra.targetDesc, resource: extra.resource, reason: extra.reason,
      threshold: { count: extra.count ?? 1, limit: cfg.threshold, windowSec: cfg.windowSec }, configuredPunishment: cfg.punishment, executedPunishment: (p.executed || p.dryRun || p.duplicate) ? cfg.punishment : null, success: p.dryRun ? true : p.success,
      testMode: !!p.dryRun, evidence: { ...(extra.evidence || {}), punishDetail: p.detail, ...(p.removedRoles ? { removedRoles: p.removedRoles } : {}) }, audit: extra.audit || { status: 'n/a' }, sev: f.sev, alerts: cfg.alerts });
    this.store.bump(g, 'automod.hits');
    return { caseNo: r.caseNo, punish: p };
  }
  async onReaction(reaction, user) {
    const guild = reaction.message?.guild; if (!guild || user.bot) return null;
    const g = guild.id; if (!this.store.getSetting(g, 'automod').enabled) return null;
    const cfg = this.store.getModule(g, 'automod', 'reaction_spam'); if (!cfg.enabled) return null;
    this.tracker.push(g, `rx:${user.id}`, { t: this.now(), id: reaction.message.id, kinds: [], att: [], links: [], hosts: [] });
    const n = this.tracker.recent(g, `rx:${user.id}`, cfg.windowSec, this.now()).length;
    if (n < cfg.threshold) return null;
    const member = guild.members.cache.get(user.id) || await guild.members.fetch(user.id).catch(() => null);
    return this._eventHit(guild, user, member, 'reaction_spam', { reason: `${n} reactions in ${cfg.windowSec}s`, count: n, resource: `<#${reaction.message.channelId}>`, channelId: reaction.message.channelId });
  }
  async onMessageDelete(message) {
    const guild = message.guild; if (!guild || message.partial || !message.author || message.author.bot) return null;
    const g = guild.id; if (!this.store.getSetting(g, 'automod').enabled) return null;
    if (this.ownDeletes.has(message.id)) return { skipped: 'own_delete' };
    const t = this.now(); const out = {};
    const gp = this.store.getModule(g, 'automod', 'ghost_ping'); const md = this.store.getModule(g, 'automod', 'mass_delete');
    const a = F.analyze({ content: message.content || '', mentions: { users: message.mentions?.users?.size || 0, roles: [...(message.mentions?.roles?.keys?.() || [])] } });
    a.ageSec = (t - (message.createdTimestamp || t)) / 1000;
    const member = message.member || guild.members.cache.get(message.author.id) || null;
    const checkAudit = async () => this.core.correlate(guild, { types: [AL.MessageDelete], targetId: message.author.id, since: t - 2000, windowMs: 6000 });
    if (gp.enabled && (a.users + a.roles.length > 0 || a.everyone || a.here)) {
      const r = F.DETECTORS.ghost_ping(a, F.resolveCfg(F.FILTER_BY_ID.ghost_ping, gp), {});
      if (r) {
        const au = await checkAudit();
        if (au.status === 'matched') out.ghost = { skipped: 'moderator_delete' };
        else if (au.status === 'none') out.ghost = await this._eventHit(guild, message.author, member, 'ghost_ping', { reason: `Deleted a message with mentions ${Math.round(a.ageSec)}s after posting`, resource: `<#${message.channelId}>`, evidence: { mentions: a.users + a.roles.length, ageSec: Math.round(a.ageSec) }, audit: { status: au.status, confidence: 'none' } });
        else out.ghost = await this._uncertain(guild, message.author, 'ghost_ping', gp, `Mention message deleted ${Math.round(a.ageSec)}s after posting; audit log could not confirm who deleted it (${au.status}), so no punishment was applied`, au);
      }
    }
    if (md.enabled) {
      this.tracker.push(g, `del:${message.author.id}`, { t, id: message.id, kinds: [], att: [], links: [], hosts: [] });
      const n = this.tracker.recent(g, `del:${message.author.id}`, md.windowSec, t).length;
      if (n >= md.threshold) {
        const au = await checkAudit();
        if (au.status === 'none') out.massDelete = await this._eventHit(guild, message.author, member, 'mass_delete', { reason: `${n} self-deleted messages in ${md.windowSec}s`, count: n, audit: { status: au.status } });
        else if (au.status !== 'matched') out.massDelete = await this._uncertain(guild, message.author, 'mass_delete', md, `${n} deletions in ${md.windowSec}s but attribution was uncertain (${au.status})`, au);
      }
    }
    return out;
  }
  async _uncertain(guild, user, fid, cfg, reason, au) {
    const f = F.FILTER_BY_ID[fid]; const key = `${guild.id}:${user.id}:${fid}:u`; if (this.cool.get(key) && this.now() - this.cool.get(key) < 60000) return { skipped: 'cooldown' }; this.cool.set(key, this.now());
    const r = await this.core.raise(guild, { system: 'automod', eventId: fid, actorId: user.id, actorTag: user.tag || user.username, actorAvatar: user.displayAvatarURL?.(), action: f.label, reason, threshold: { count: 1, limit: cfg.threshold, windowSec: cfg.windowSec }, configuredPunishment: cfg.punishment, executedPunishment: null, success: null, evidence: {}, audit: { status: au.status, confidence: 'none' }, sev: f.sev, alerts: cfg.alerts });
    return { uncertain: true, caseNo: r.caseNo };
  }
  async onMessageUpdate(oldM, newM) {
    const guild = newM.guild; if (!guild || newM.partial || !newM.author || newM.author.bot) return null;
    if (oldM && !oldM.partial && oldM.content === newM.content) return null;
    const g = guild.id; if (!this.store.getSetting(g, 'automod').enabled) return null;
    const res = {}; const cfg = this.store.getModule(g, 'automod', 'mass_edit');
    if (cfg.enabled) {
      this.tracker.push(g, `edit:${newM.author.id}`, { t: this.now(), id: newM.id, kinds: [], att: [], links: [], hosts: [] });
      const n = this.tracker.recent(g, `edit:${newM.author.id}`, cfg.windowSec, this.now()).length;
      if (n >= cfg.threshold) res.massEdit = await this._eventHit(guild, newM.author, newM.member, 'mass_edit', { reason: `${n} edits in ${cfg.windowSec}s`, count: n, resource: `<#${newM.channelId}>`, channelId: newM.channelId });
    }
    res.message = await this.onMessage(newM, { edited: true });
    return res;
  }

  // ------------------------------------------------------------ profile filters
  _identities(guild) {
    const hit = this.ident.get(guild.id); if (hit && this.now() - hit.at < 60000) return hit.list;
    const list = []; const owner = guild.members.cache.get(guild.ownerId);
    const names = m => [m.displayName, m.nickname, m.user?.globalName, m.user?.username].filter(Boolean);
    if (owner) list.push({ id: owner.id, names: names(owner), role: 'owner' });
    const flags = PermissionFlagsBits.Administrator | PermissionFlagsBits.ModerateMembers | PermissionFlagsBits.KickMembers | PermissionFlagsBits.BanMembers;
    let n = 0; for (const m of guild.members.cache.values()) { if (n >= 80) break; if (m.id === guild.ownerId || m.user?.bot) continue; if (BigInt(m.permissions?.bitfield || 0) & flags) { list.push({ id: m.id, names: names(m), role: 'staff' }); n++; } }
    for (const e of this.store.wlList(guild.id, 'automod')) if (e.targetType === 'user') { const m = guild.members.cache.get(e.targetId); if (m && !list.some(x => x.id === m.id)) list.push({ id: m.id, names: names(m), role: m.user?.bot ? 'trusted bot' : 'trusted' }); }
    this.ident.set(guild.id, { at: this.now(), list }); return list;
  }
  evaluateProfile(guild, member, only) {
    const g = guild.id; const G = this.store.getSetting(g, 'automod'); const mods = this.store.allModules(g, 'automod'); const out = [];
    const profile = { userId: member.id, names: [member.nickname, member.user?.globalName, member.user?.username].filter(Boolean), protectedIdentities: this._identities(guild) };
    for (const f of F.FILTERS.filter(x => x.target === 'member' && (!only || only.includes(x.id)))) {
      const cfg = mods.get(f.id); if (!cfg.enabled) continue;
      const r = F.DETECTORS[f.id]({ profile }, F.resolveCfg(f, cfg), { G });
      if (r) out.push({ f, cfg, r });
    }
    return out.sort((a, b) => b.f.sev - a.f.sev);
  }
  async onProfile(member) {
    const guild = member.guild; if (!guild || member.user?.bot && false) return null; const g = guild.id;
    if (!this.store.getSetting(g, 'automod').enabled) return null;
    if (this.core.client?.user && member.id === this.core.client.user.id) return null;
    const hits = this.evaluateProfile(guild, member); if (!hits.length) return null;
    const h = hits[0];
    return this._eventHit(guild, member.user, member, h.f.id, { reason: h.r.reason, evidence: h.r.evidence, targetDesc: `Profile name: ${h.r.evidence?.name || ''}` });
  }

  // ------------------------------------------------------------ dry run for /security test
  dryRunText(guild, text, userId, opts = {}) {
    const a = F.analyze({ content: text, mentions: { users: 0, roles: [] }, accountAgeDays: opts.accountAgeDays ?? null, joinedHours: opts.joinedHours ?? null });
    a.id = 'dry'; a.authorId = userId; a.channelId = 'dry';
    const hits = this.evaluate(guild.id, a, `dry:${userId}`, { all: opts.all, roleIds: [] });
    return hits.map(h => ({ id: h.f.id, label: h.f.label, enabled: h.cfg.enabled, punishment: h.cfg.punishment, reason: h.r.reason }));
  }
  async simulate(guild, fid, user, member) {
    const f = F.FILTER_BY_ID[fid]; if (!f) throw new Error(`Unknown automod filter ${fid}`);
    const cfg = this.store.getModule(guild.id, 'automod', fid); const G = this.store.getSetting(guild.id, 'automod'); const ex = this.core.exemption(guild, user.id, member, 'automod');
    const state = { filterId: fid, label: f.label, enabled: cfg.enabled, master: G.enabled, punishment: cfg.punishment, exempt: ex.exempt ? ex.reason : null };
    state.wouldTrigger = cfg.enabled && G.enabled && !ex.exempt;
    state.reason = !G.enabled ? 'AutoMod master switch is OFF' : !cfg.enabled ? 'This filter is disabled' : ex.exempt ? `Member is exempt (${ex.reason})` : null;
    if (!state.wouldTrigger) return state;
    const p = await this.core.punish(guild, user.id, cfg.punishment === 'delete' ? 'warn' : cfg.punishment, { dryRun: true, reason: 'simulation' });
    const r = await this.core.raise(guild, { system: 'automod', eventId: fid, actorId: user.id, actorTag: user.tag || user.username, actorAvatar: user.displayAvatarURL?.(), action: `${f.label} (simulated)`, reason: 'Simulated filter hit (test mode)', threshold: { count: cfg.threshold, limit: cfg.threshold, windowSec: cfg.windowSec }, configuredPunishment: cfg.punishment, executedPunishment: cfg.punishment, success: true, testMode: true, evidence: {}, audit: { status: 'simulated' }, sev: f.sev, alerts: true });
    return { ...state, caseNo: r.caseNo, detail: p.detail };
  }

  attach(client) {
    const wrap = (name, fn) => client.on(name, (...a) => { Promise.resolve(fn(...a)).catch(e => console.warn(`[automod] ${name}:`, e?.message || e)); });
    wrap('messageCreate', m => this.onMessage(m)); wrap('messageUpdate', (o, n) => this.onMessageUpdate(o, n)); wrap('messageDelete', m => this.onMessageDelete(m));
    wrap('messageReactionAdd', (r, u) => this.onReaction(r, u)); wrap('guildMemberAdd', m => this.onProfile(m));
    wrap('guildMemberUpdate', (o, n) => (o.nickname !== n.nickname ? this.onProfile(n) : null));
  }
}

module.exports = { Automod, LINKY };
