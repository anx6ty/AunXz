'use strict';
// AunXz Raid Protection — join-pattern detection, observable-behaviour scoring, automatic response and recovery.
// Detects observable patterns only; it cannot (and does not claim to) detect stolen tokens or private account data.
const { PermissionFlagsBits: PF } = require('discord.js');
const C = require('./catalog');
const F = require('./filters');
const ui = require('./ui');

const RANK = { warn: 1, timeout: 2, quarantine: 3, lockdown: 4, kick: 4, ban: 5 };
const NAME_SCAM = /(nitro|giveaway|free\s*(robux|nitro)|support|admin|moderator|staff|official|airdrop|crypto)/i;

class Raid {
  constructor(core, lockdown) {
    this.core = core; this.store = core.store; this.now = core.now; this.lockdown = lockdown;
    this.joins = new Map(); this.userJoins = new Map(); this.invites = new Map(); this.tracker = new F.Tracker(); this.cool = new Map();
  }
  suspicion(member) {
    const u = member.user; const t = this.now(); const reasons = []; let score = 0;
    const age = u?.createdTimestamp ? (t - u.createdTimestamp) / 86400000 : 999;
    if (age < 1) { score += 3; reasons.push('account younger than 1 day'); } else if (age < 3) { score += 2; reasons.push('account younger than 3 days'); } else if (age < 7) { score += 1; reasons.push('account younger than 7 days'); }
    if (u && !u.avatar) { score += 1; reasons.push('default avatar'); }
    const name = `${u?.username || ''} ${u?.globalName || ''}`;
    const links = F.parseLinks(name); if (links.length || /discord\.gg|invite/i.test(name)) { score += 3; reasons.push('link/invite in username'); }
    if ((name.match(/\d/g) || []).length >= 6) { score += 1; reasons.push('many digits in username'); }
    if (NAME_SCAM.test(name)) { score += 1; reasons.push('scam/staff-style keyword in username'); }
    return { score: Math.min(10, score), reasons, ageDays: age };
  }
  async refreshInvites(guild) {
    try { const inv = await guild.invites.fetch(); this.invites.set(guild.id, new Map([...inv.values()].map(i => [i.code, i.uses || 0]))); return true; } catch { return false; }
  }
  async _inviteFor(guild) {
    if (!(await this.core.limiter.take(`inv:${guild.id}`, 5, 10000, 0))) return null;
    const prev = this.invites.get(guild.id); let cur;
    try { const inv = await guild.invites.fetch(); cur = new Map([...inv.values()].map(i => [i.code, i.uses || 0])); } catch { return null; }
    this.invites.set(guild.id, cur); if (!prev) return null;
    for (const [code, uses] of cur) if (uses > (prev.get(code) || 0)) return code;
    return null;
  }
  _win(g, win, filter) { const t = this.now(); return (this.joins.get(g) || []).filter(r => t - r.t <= win * 1000 && (!filter || filter(r))); }
  evaluate(g, rec) {
    const s = this.store.getSetting(g, 'raid'); const mods = this.store.allModules(g, 'raid'); const out = [];
    const push = (id, recs, reason) => { const m = mods.get(id); if (m.enabled) out.push({ id, cfg: m, recs, reason, meta: C.RAID_BY_ID[id] }); };
    let m, r;
    m = mods.get('raid_join'); if (m.enabled && !rec.bot) { r = this._win(g, m.windowSec, x => !x.bot); if (r.length >= m.threshold) push('raid_join', r, `${r.length} joins in ${m.windowSec}s`); }
    m = mods.get('mass_join'); if (m.enabled && !rec.bot) { r = this._win(g, m.windowSec, x => !x.bot); if (r.length >= m.threshold) push('mass_join', r, `${r.length} joins in ${m.windowSec}s`); }
    m = mods.get('new_account'); if (m.enabled && s.minAccountAgeDays > 0) { r = this._win(g, m.windowSec, x => !x.bot && x.ageDays < s.minAccountAgeDays); if (r.length >= m.threshold) push('new_account', r, `${r.length} accounts younger than ${s.minAccountAgeDays}d joined in ${m.windowSec}s`); }
    m = mods.get('suspicious_account'); if (m.enabled) { const min = Number(m.settings?.x?.minScore ?? 4); r = this._win(g, m.windowSec, x => !x.bot && x.score >= min); if (r.length >= m.threshold) push('suspicious_account', r, `${r.length} suspicious accounts (score ≥ ${min}) in ${m.windowSec}s`); }
    m = mods.get('bot_raid'); if (m.enabled && rec.bot) { r = this._win(g, m.windowSec, x => x.bot); if (r.length >= m.threshold) push('bot_raid', r, `${r.length} bots joined in ${m.windowSec}s`); }
    m = mods.get('repeated_join'); if (m.enabled) { const n = (this.userJoins.get(`${g}:${rec.id}`) || []).filter(t => this.now() - t <= m.windowSec * 1000).length; if (n >= m.threshold) push('repeated_join', [rec], `${n} joins by the same account in ${m.windowSec}s`); }
    m = mods.get('suspicious_username'); if (m.enabled) {
      const flagged = this._win(g, m.windowSec, x => x.nameFlag); const clusters = new Map(); for (const x of this._win(g, m.windowSec, x => !x.bot)) if (x.stem.length >= 4) clusters.set(x.stem, [...(clusters.get(x.stem) || []), x]);
      const cluster = [...clusters.values()].find(v => v.length >= m.threshold);
      if (flagged.length >= m.threshold) push('suspicious_username', flagged, `${flagged.length} joins with link/scam-style usernames`); else if (cluster) push('suspicious_username', cluster, `${cluster.length} joins with near-identical usernames ("${cluster[0].stem}…")`);
    }
    m = mods.get('invite_raid'); if (m.enabled && rec.code) { r = this._win(g, m.windowSec, x => x.code === rec.code); if (r.length >= m.threshold) push('invite_raid', r, `${r.length} joins via invite ${rec.code} in ${m.windowSec}s`); }
    return out;
  }
  async onJoin(member) {
    const guild = member.guild; const g = guild.id; const s = this.store.getSetting(g, 'raid');
    if (!s.enabled) return { skipped: 'master_off' };
    const ex = this.core.exemption(guild, member.id, member, 'raid'); if (ex.exempt) return { skipped: ex.reason };
    const sus = this.suspicion(member); const name = `${member.user?.username || ''}`; const t = this.now();
    const rec = { t, id: member.id, bot: !!member.user?.bot, ageDays: sus.ageDays, score: sus.score, reasons: sus.reasons, name, stem: F.baseNormalize(name).replace(/[\d_\-.\s]+/g, ''), nameFlag: !!(F.parseLinks(name).length || /discord\.gg|invite/i.test(name) || NAME_SCAM.test(name) && /(free|nitro|giveaway|airdrop)/i.test(name)), code: null };
    if (this.store.getModule(g, 'raid', 'invite_raid').enabled) rec.code = await this._inviteFor(guild);
    const arr = this.joins.get(g) || []; arr.push(rec); while (arr.length > 300 || (arr[0] && t - arr[0].t > 3600000)) arr.shift(); this.joins.set(g, arr);
    const uj = this.userJoins.get(`${g}:${member.id}`) || []; uj.push(t); this.userJoins.set(`${g}:${member.id}`, uj.slice(-10)); if (this.userJoins.size > 5000) this.userJoins.delete(this.userJoins.keys().next().value);
    const lock = this.store.getSetting(g, 'lockdown'); const result = { actions: [] };
    // individual protections
    const na = this.store.getModule(g, 'raid', 'new_account');
    if (na.enabled && s.minAccountAgeDays > 0 && !rec.bot && sus.ageDays < s.minAccountAgeDays && na.punishment !== 'lockdown') result.actions.push(await this._punishOne(guild, member, na, `Account age protection: ${sus.ageDays.toFixed(1)}d < ${s.minAccountAgeDays}d`, 'Account age protection'));
    if ((s.active && s.quarantineNew) || (lock.active && lock.level >= 2)) { const q = await this.core.punish(guild, member.id, 'quarantine', { member, reason: 'Raid mode: new members are quarantined', settings: { quarantineRoleId: s.quarantineRoleId || lock.quarantineRoleId || this.store.getSetting(g, 'verification').unverifiedRoleId } }); result.actions.push({ quarantine: q.detail }); }
    if (s.active && s.restrictJoins) { const first = this.store.getModule(g, 'raid', 'raid_join'); const p = ['warn', 'lockdown'].includes(first.punishment) ? 'kick' : first.punishment; result.actions.push({ restrict: (await this.core.punish(guild, member.id, p, { member, reason: 'Raid mode: joins restricted', settings: { ...s, quarantineRoleId: s.quarantineRoleId } })).detail }); }
    const hits = this.evaluate(g, rec);
    if (hits.length) result.raid = await this.trigger(guild, hits, rec);
    return result;
  }
  async _punishOne(guild, member, cfg, reason, action) {
    const s = this.store.getSetting(guild.id, 'raid');
    const p = await this.core.punish(guild, member.id, cfg.punishment, { member, reason, settings: { ...s, timeoutMinutes: 30 } });
    const r = await this.core.raise(guild, { system: 'raid', eventId: cfg.id, actorId: member.id, actorTag: member.user?.tag || member.user?.username, actorAvatar: member.user?.displayAvatarURL?.(), action, reason, threshold: { count: 1, limit: 1, windowSec: 0 }, configuredPunishment: cfg.punishment, executedPunishment: (p.executed || p.dryRun) ? cfg.punishment : null, success: p.dryRun ? true : p.success, testMode: !!p.dryRun, evidence: { punishDetail: p.detail }, audit: { status: 'n/a' }, sev: 2, alerts: cfg.alerts });
    return { caseNo: r.caseNo, punish: p.detail };
  }
  async trigger(guild, hits, rec) {
    const g = guild.id; const s = this.store.getSetting(g, 'raid'); const t = this.now();
    hits.sort((a, b) => b.meta.sev - a.meta.sev || (RANK[b.cfg.punishment] || 0) - (RANK[a.cfg.punishment] || 0));
    const primary = hits[0]; const key = `${g}:${primary.id}`;
    const wasActive = s.active;
    if (this.cool.get(key) && t - this.cool.get(key) < 8000) return { skipped: 'cooldown' };
    this.cool.set(key, t);
    const members = [...new Map(primary.recs.map(r => [r.id, r])).values()].slice(0, 50); const done = [];
    const info = { lockdown: null, slowmode: 0, verification: null };
    if (!wasActive) {
      this.store.bump(g, 'raid.detected');
      this.store.setSetting(g, 'raid', { active: true, activeSince: t, activeReason: primary.reason, prevVerification: s.verificationLevel > 0 ? (guild.verificationLevel ?? null) : null }, null, { silent: true });
      this.store.addTimeline(g, 'raid', `Raid detected: ${primary.reason}`, { system: 'raid' });
      if (s.autoLockdownLevel > 0) info.lockdown = await this.lockdown.activate(guild, s.autoLockdownLevel, `Raid: ${primary.reason}`, 'raid');
      if (s.autoSlowmode > 0) info.slowmode = await this._slowmode(guild, s);
      if (s.verificationLevel > 0 && guild.setVerificationLevel && (guild.verificationLevel ?? 0) < s.verificationLevel) { try { await guild.setVerificationLevel(s.verificationLevel, 'AunXz raid protection'); info.verification = s.verificationLevel; } catch (e) { info.verification = `failed: ${ui.clip(e.message, 60)}`; } }
    } else this.store.setSetting(g, 'raid', { activeSince: t }, null, { silent: true });
    const p = primary.cfg.punishment;
    if (p === 'lockdown') { if (!info.lockdown) info.lockdown = await this.lockdown.activate(guild, s.autoLockdownLevel || 1, `Raid: ${primary.reason}`, 'raid'); }
    else for (const r of members) { const m = guild.members.cache.get(r.id) || await guild.members.fetch(r.id).catch(() => null); if (!m) continue; if (this.core.exemption(guild, r.id, m, 'raid').exempt) continue; const res = await this.core.punish(guild, r.id, p, { member: m, reason: `Raid protection: ${primary.meta.label}`, settings: { ...s, timeoutMinutes: 60 } }); done.push({ id: r.id, ok: res.success, detail: res.detail }); }
    const ok = done.filter(d => d.ok).length;
    const inc = await this.core.raise(guild, {
      system: 'raid', eventId: primary.id, action: primary.meta.label, reason: primary.reason, threshold: { count: primary.recs.length, limit: primary.cfg.threshold, windowSec: primary.cfg.windowSec },
      configuredPunishment: p, executedPunishment: (done.length || info.lockdown?.ok) ? p : null, success: done.length ? ok > 0 : (info.lockdown ? !!info.lockdown.ok : null),
      targetDesc: `${members.length} account(s)`, evidence: { users: members.map(r => r.id), punished: ok, failed: done.length - ok, lockdown: info.lockdown?.ok ? info.lockdown.level : null, slowmodeChannels: info.slowmode, verificationRaised: info.verification, alsoDetected: hits.slice(1).map(h => h.id), wasAlreadyActive: wasActive },
      audit: { status: 'n/a' }, sev: 3, alerts: primary.cfg.alerts && (!wasActive || true), riskDelta: 0
    });
    if (s.notify && !wasActive) { const mention = (s.notifyRoleIds || []).map(r => `<@&${r}>`).join(' '); if (mention) await this.core.sendLog(guild, 'raid', { content: `${mention} — raid detected` }); }
    return { caseNo: inc.caseNo, detected: hits.map(h => h.id), punished: ok, lockdown: info.lockdown, slowmode: info.slowmode };
  }
  async _slowmode(guild, s) {
    const id = `RD-${this.now().toString(36)}`;     const chans = (this.store.getSetting(guild.id, 'lockdown').slowmodeChannels.length ? this.store.getSetting(guild.id, 'lockdown').slowmodeChannels.map(x => guild.channels.cache.get(x)).filter(Boolean) : [...guild.channels.cache.values()].filter(c => c.type === 0)).slice(0, 50);
    let n = 0; const groupId = `LD-raid-${id}`;
    for (const ch of chans) { try { if (await this.lockdown.setSlowmode(guild, ch, s.autoSlowmode, groupId)) n++; } catch { /* missing perms */ } }
    this.store.setSetting(guild.id, 'raid', { slowmodeGroups: [...(this.store.getSetting(guild.id, 'raid').slowmodeGroups || []), groupId] }, null, { silent: true });
    return n;
  }
  async recover(guild, by) {
    const g = guild.id; const s = this.store.getSetting(g, 'raid'); if (!s.active) return { ok: false, error: 'Raid mode is not active.' };
    const out = { ok: true, restored: 0, lockdown: null };
    for (const gid of s.slowmodeGroups || []) { const r = await this.lockdown.restoreGroup(guild, gid); out.restored += r.restored; }
    if (s.prevVerification != null && guild.setVerificationLevel && guild.verificationLevel === s.verificationLevel) { try { await guild.setVerificationLevel(Number(s.prevVerification), 'AunXz raid recovery'); out.verification = Number(s.prevVerification); } catch { /* ignore */ } }
    const ld = this.store.getSetting(g, 'lockdown'); if (ld.active && ld.startedBy === 'raid') out.lockdown = await this.lockdown.deactivate(guild, 'raid-recovery');
    this.store.setSetting(g, 'raid', { active: false, activeSince: null, activeReason: null, prevVerification: null, slowmodeGroups: [] }, /^\d+$/.test(String(by || '')) ? by : null, { silent: true });
    this.store.addTimeline(g, 'raid', `Raid mode ended (${by === 'auto' ? 'automatic recovery' : 'manual'})`, { system: 'raid', actorId: /^\d+$/.test(String(by || '')) ? by : null });
    await this.core.sendLog(guild, 'raid', { embeds: [ui.okEmbed('Raid Recovery', `Raid mode ended. Restored ${out.restored} slowmode change(s)${out.lockdown?.ok ? ' and lifted the raid lockdown' : ''}.`)] });
    return out;
  }
  async onMessage(message) {
    const guild = message.guild; if (!guild || !message.author || message.author.bot) return null; const g = guild.id;
    const s = this.store.getSetting(g, 'raid'); if (!s.enabled) return null;
    const mods = this.store.allModules(g, 'raid'); const t = this.now(); const member = message.member; const out = {};
    const vb = mods.get('verification_bypass'); const v = this.store.getSetting(g, 'verification');
    if (vb.enabled && v.enabled && v.unverifiedRoleId && member?.roles?.cache?.has(v.unverifiedRoleId) && message.channelId !== v.channelId) {
      if (!this.core.exemption(guild, message.author.id, member, 'raid').exempt && !(this.cool.get(`${g}:vb:${message.author.id}`) > t - 15000)) {
        this.cool.set(`${g}:vb:${message.author.id}`, t); try { await message.delete(); } catch { /* ignore */ }
        out.bypass = await this._punishOne(guild, member, vb, 'Unverified member posted outside the verification channel', 'Verification bypass attempt');
      }
    }
    const cm = mods.get('coordinated_activity');
    if (cm.enabled && (message.content || '').length >= 8) {
      const age = message.author.createdTimestamp ? (t - message.author.createdTimestamp) / 86400000 : 999; const maxAge = Number(cm.settings?.x?.maxAgeDays ?? 14);
      if (age <= maxAge) {
        const a = F.analyze({ content: message.content }); this.tracker.pushHash(g, a.hash, message.author.id, t, age);
        const users = this.tracker.usersWithHash(g, a.hash, cm.windowSec, t);
        if (users.size >= cm.threshold && !(this.cool.get(`${g}:co:${a.hash}`) > t - 20000)) {
          this.cool.set(`${g}:co:${a.hash}`, t);
          const recs = [...users.keys()].map(id => ({ id, t, bot: false })); out.coordinated = await this.trigger(guild, [{ id: 'coordinated_activity', cfg: cm, recs, reason: `${users.size} young accounts posted near-identical content in ${cm.windowSec}s`, meta: C.RAID_BY_ID.coordinated_activity }], recs[0]);
        }
      }
    }
    return out;
  }
  async sweep(client) {
    const t = this.now();
    for (const [g, arr] of this.joins) { while (arr.length && t - arr[0].t > 3600000) arr.shift(); if (!arr.length) this.joins.delete(g); }
    for (const [k, v] of this.cool) if (t - v > 120000) this.cool.delete(k);
    this.tracker.sweep(t);
    for (const guild of client.guilds.cache.values()) {
      const s = this.store.getSetting(guild.id, 'raid');
      if (s.active && s.activeSince && t - s.activeSince > s.recoveryMinutes * 60000) await this.recover(guild, 'auto').catch(() => { });
    }
  }
  attach(client) {
    client.on('guildMemberAdd', m => this.onJoin(m).catch(e => console.warn('[raid] join:', e?.message || e)));
    client.on('messageCreate', m => this.onMessage(m).catch(() => { }));
    client.on('inviteCreate', i => i.guild && this.refreshInvites(i.guild)); client.on('inviteDelete', i => i.guild && this.refreshInvites(i.guild));
  }
}

module.exports = { Raid };
