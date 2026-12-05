'use strict';
// AunXz Emergency Lockdown — every change is journaled (sec_changes) and reversed surgically: only what the lockdown changed is restored.
const { ChannelType: CT, PermissionFlagsBits: PF } = require('discord.js');
const C = require('./catalog');
const ui = require('./ui');

const TEXTY = new Set([CT.GuildText, CT.GuildAnnouncement, CT.GuildForum, CT.GuildMedia]);
const VOICEY = new Set([CT.GuildVoice, CT.GuildStageVoice]);
const SEND_PERMS = ['SendMessages', 'AddReactions', 'CreatePublicThreads', 'CreatePrivateThreads', 'SendMessagesInThreads'].filter(k => PF[k] !== undefined);
const LEVELS = {
  1: { name: 'Level 1 — Restricted', desc: 'Restricts the configured dangerous permissions on roles, applies slowmode to text channels and alerts administrators.' },
  2: { name: 'Level 2 — High Security', desc: 'Level 1 plus: temporarily denies @everyone from sending in selected channels, quarantines new joiners and halves Antinuke thresholds.' },
  3: { name: 'Level 3 — Emergency', desc: 'Level 2 plus: strips emergency permissions from every non-trusted role, locks all channels for @everyone, sets Antinuke destructive thresholds to 1 and alerts the owner + trusted admins.' }
};
const MAX_CH = 100;

class Lockdown {
  constructor(core) { this.core = core; this.store = core.store; this.now = core.now; this.busy = new Set(); }
  status(g) { return this.store.getSetting(g, 'lockdown'); }
  _top(guild) { return guild.members.me?.roles?.highest?.position ?? 0; }
  async _gate(guild) { await this.core.limiter.take(`ld:${guild.id}`, 8, 2000, 15000); }

  // ---- journaled primitives (also used by raid slowmode and verification auto-setup)
  async setRoleBits(guild, role, removeMask, groupId, note) {
    const before = BigInt(role.permissions.bitfield); const removed = before & removeMask; if (!removed) return null;
    await this._gate(guild); await role.setPermissions(before & ~removeMask, `AunXz lockdown ${groupId}`);
    return this.store.addChange(guild.id, groupId, 'role_perms', role.id, { bits: String(before) }, { bits: String(before & ~removeMask), removed: String(removed) }, note || role.name);
  }
  async setSlowmode(guild, ch, seconds, groupId) {
    if ((ch.rateLimitPerUser || 0) >= seconds || !ch.setRateLimitPerUser) return null;
    await this._gate(guild); const before = ch.rateLimitPerUser || 0; await ch.setRateLimitPerUser(seconds, `AunXz lockdown ${groupId}`);
    return this.store.addChange(guild.id, groupId, 'slowmode', ch.id, { value: before }, { value: seconds }, ch.name);
  }
  async setOverwrite(guild, ch, targetId, perms, groupId) { // perms: { PermName: false|true }
    const cur = ch.permissionOverwrites?.cache?.get(targetId); const prev = {}; const apply = {};
    for (const [k, v] of Object.entries(perms)) {
      const bit = PF[k]; if (bit === undefined) continue;
      const state = cur?.allow?.has?.(bit) ? true : cur?.deny?.has?.(bit) ? false : null;
      if (state === v) continue; prev[k] = state; apply[k] = v;
    }
    if (!Object.keys(apply).length) return null;
    await this._gate(guild); await ch.permissionOverwrites.edit(targetId, apply, { reason: `AunXz lockdown ${groupId}` });
    return this.store.addChange(guild.id, groupId, 'overwrite', ch.id, { target: targetId, prev, existed: !!cur }, { target: targetId, set: apply }, ch.name);
  }
  async restoreGroup(guild, groupId) {
    const out = { restored: 0, conflicts: [], skipped: [] }; const changes = this.store.listChanges(guild.id, groupId).filter(c => !c.restoredAt).reverse();
    for (const c of changes) {
      try {
        if (c.kind === 'role_perms') {
          const role = guild.roles.cache.get(c.targetId); if (!role) { out.skipped.push(`role ${c.targetId} no longer exists`); this.store.markChangeRestored(c.id); continue; }
          if (role.position >= this._top(guild) && role.id !== guild.id) { out.skipped.push(`role ${role.name} is above my highest role`); continue; }
          const cur = BigInt(role.permissions.bitfield); const want = cur | BigInt(c.after.removed);
          if (want !== cur) { await this._gate(guild); await role.setPermissions(want, `AunXz lockdown restore ${groupId}`); }
          out.restored++; this.store.markChangeRestored(c.id);
        } else if (c.kind === 'slowmode') {
          const ch = guild.channels.cache.get(c.targetId); if (!ch) { out.skipped.push(`channel ${c.targetId} no longer exists`); this.store.markChangeRestored(c.id); continue; }
          if ((ch.rateLimitPerUser || 0) !== c.after.value) { out.conflicts.push(`#${ch.name} slowmode was changed by someone else (left as is)`); this.store.markChangeRestored(c.id); continue; }
          await this._gate(guild); await ch.setRateLimitPerUser(c.before.value, `AunXz lockdown restore ${groupId}`); out.restored++; this.store.markChangeRestored(c.id);
        } else if (c.kind === 'overwrite') {
          const ch = guild.channels.cache.get(c.targetId); if (!ch) { out.skipped.push(`channel ${c.targetId} no longer exists`); this.store.markChangeRestored(c.id); continue; }
          const cur = ch.permissionOverwrites?.cache?.get(c.after.target); const back = {};
          for (const [k, v] of Object.entries(c.after.set)) { const bit = PF[k]; const state = cur?.allow?.has?.(bit) ? true : cur?.deny?.has?.(bit) ? false : null; if (state === v) back[k] = c.before.prev[k]; else out.conflicts.push(`#${ch.name} ${k} was changed by someone else (left as is)`); }
          if (Object.keys(back).length) {
            await this._gate(guild);
            await ch.permissionOverwrites.edit(c.after.target, back, { reason: `AunXz lockdown restore ${groupId}` });
            const after = ch.permissionOverwrites?.cache?.get(c.after.target);
            if (!c.before.existed && after && !BigInt(after.allow?.bitfield ?? 1) && !BigInt(after.deny?.bitfield ?? 1) && ch.permissionOverwrites.delete) await ch.permissionOverwrites.delete(c.after.target).catch(() => { });
          }
          out.restored++; this.store.markChangeRestored(c.id);
        } else this.store.markChangeRestored(c.id);
      } catch (e) { out.skipped.push(`${c.kind} ${c.targetId}: ${ui.clip(e.message, 80)}`); }
    }
    return out;
  }

  // ---- activation
  _channels(guild, type) { return [...guild.channels.cache.values()].filter(c => type === 'text' ? TEXTY.has(c.type) : type === 'voice' ? VOICEY.has(c.type) : true); }
  async activate(guild, level, reason, by) {
    const g = guild.id; level = Math.min(3, Math.max(1, Number(level) || 1));
    if (this.busy.has(g)) return { ok: false, error: 'A lockdown operation is already running for this server.' };
    this.busy.add(g);
    try {
      const s = this.status(g);
      if (s.active && s.level >= level) return { ok: true, already: true, level: s.level, id: s.lockdownId };
      const id = s.active && s.lockdownId ? s.lockdownId : `LD-${this.now().toString(36)}`; const errors = []; let n = 0;
      const top = this._top(guild);
      const trustedRoles = new Set(this.store.wlList(g, 'antinuke').filter(e => e.targetType === 'role').map(e => e.targetId));
      const run = async (fn, label) => { try { const r = await fn(); if (r) n++; } catch (e) { errors.push(`${label}: ${ui.clip(e.message, 80)}`); } };
      if (s.level < 1) {
        const mask = C.dangerousMask(s.restrictedPerms);
        for (const role of guild.roles.cache.values()) {
          if (role.managed || trustedRoles.has(role.id) || (role.id !== guild.id && role.position >= top)) continue;
          if (BigInt(role.permissions.bitfield) & PF.Administrator) continue; // removing single bits would change nothing for admins
          await run(() => this.setRoleBits(guild, role, mask, id), `role ${role.name}`);
        }
        const slow = s.slowmodeChannels.length ? s.slowmodeChannels.map(x => guild.channels.cache.get(x)).filter(Boolean) : this._channels(guild, 'text').filter(c => c.type === CT.GuildText).slice(0, 50);
        for (const ch of slow) if (s.slowmodeSec > 0) await run(() => this.setSlowmode(guild, ch, s.slowmodeSec, id), `slowmode #${ch.name}`);
      }
      if (level >= 2 && s.level < 2) {
        const targets = s.restrictChannels.length ? s.restrictChannels.map(x => guild.channels.cache.get(x)).filter(Boolean)
          : this._channels(guild, 'text').filter(c => !c.permissionsFor || c.permissionsFor(guild.roles.everyone)?.has(PF.SendMessages)).slice(0, 50);
        const perms = Object.fromEntries(SEND_PERMS.map(k => [k, false]));
        for (const ch of targets) await run(() => this.setOverwrite(guild, ch, guild.id, perms, id), `lock #${ch.name}`);
      }
      if (level >= 3 && s.level < 3) {
        const mask = C.dangerousMask(s.emergencyPerms);
        for (const role of guild.roles.cache.values()) {
          if (role.id === guild.id || role.managed || trustedRoles.has(role.id) || role.position >= top) continue;
          await run(() => this.setRoleBits(guild, role, mask, id, `${role.name} (emergency)`), `role ${role.name}`);
        }
        const perms = Object.fromEntries(SEND_PERMS.map(k => [k, false]));
        const all = [...this._channels(guild, 'text'), ...this._channels(guild, 'voice')].slice(0, MAX_CH);
        for (const ch of all) await run(() => this.setOverwrite(guild, ch, guild.id, VOICEY.has(ch.type) ? { Connect: false } : perms, id), `lock #${ch.name}`);
        if (this._channels(guild, 'text').length + this._channels(guild, 'voice').length > MAX_CH) errors.push(`Only the first ${MAX_CH} channels were locked (safety limit)`);
      }
      this.store.setSetting(g, 'lockdown', { active: true, level, lockdownId: id, startedAt: s.active ? (s.startedAt || this.now()) : this.now(), startedBy: String(by || 'system'), reason: String(reason || 'Manual lockdown').slice(0, 300) }, /^\d+$/.test(String(by)) ? String(by) : null);
      this.store.addTimeline(g, 'lockdown', `Lockdown level ${level} activated (${n} change(s))`, { system: 'lockdown', actorId: /^\d+$/.test(String(by)) ? String(by) : null, refId: id });
      this.store.bump(g, 'lockdown.activated');
      const embed = ui.embed({ title: LEVELS[level].name, description: `${C.EMOJI.lock} **Lockdown active.** ${reason ? `Reason: ${ui.clip(reason, 200)}` : ''}\n${LEVELS[level].desc}`, color: ui.SYS_COLOR.lockdown, fields: [{ name: 'Changes applied', value: String(n), inline: true }, { name: 'Journal ID', value: `\`${id}\``, inline: true }, ...(errors.length ? [{ name: 'Could not apply', value: errors.slice(0, 6).join('\n') }] : [])] });
      const roleMentions = (s.notifyRoleIds || []).map(r => `<@&${r}>`).join(' ');
      await this.core.sendLog(guild, 'lockdown', { content: roleMentions || undefined, embeds: [embed] });
      if (level >= 3) { this.core.notifyOwner(guild, embed); for (const e of this.store.wlList(g, 'antinuke').filter(x => x.targetType === 'user').slice(0, 10)) guild.client?.users?.fetch?.(e.targetId).then(u => u.send({ embeds: [embed] })).catch(() => { }); }
      return { ok: true, level, id, changes: n, errors };
    } finally { this.busy.delete(g); }
  }
  async deactivate(guild, by) {
    const g = guild.id; if (this.busy.has(g)) return { ok: false, error: 'A lockdown operation is already running for this server.' };
    this.busy.add(g);
    try {
      const s = this.status(g); if (!s.active) return { ok: false, error: 'No lockdown is active.' };
      const res = await this.restoreGroup(guild, s.lockdownId);
      this.store.setSetting(g, 'lockdown', { active: false, level: 0 }, by && /^\d+$/.test(String(by)) ? String(by) : null, { silent: true });
      this.store.addTimeline(g, 'lockdown', `Lockdown ended: ${res.restored} restored, ${res.conflicts.length} conflict(s)`, { system: 'lockdown', actorId: by, refId: s.lockdownId });
      await this.core.sendLog(guild, 'lockdown', { embeds: [ui.embed({ title: 'Lockdown Lifted', description: `${C.EMOJI.ok} Lockdown \`${s.lockdownId}\` ended. Restored **${res.restored}** change(s).`, color: C.BRAND.ok, fields: [...(res.conflicts.length ? [{ name: 'Left untouched (changed by someone else)', value: res.conflicts.slice(0, 8).join('\n') }] : []), ...(res.skipped.length ? [{ name: 'Skipped', value: res.skipped.slice(0, 8).join('\n') }] : [])] })] });
      return { ok: true, ...res, id: s.lockdownId };
    } finally { this.busy.delete(g); }
  }
  changes(g, groupId) { const id = groupId || this.status(g).lockdownId || this.store.lastChangeGroup(g, 'LD-'); return id ? { id, list: this.store.listChanges(g, id) } : { id: null, list: [] }; }
  describeChange(guild, c) {
    const st = c.restoredAt ? '↩️ restored' : '🔒 active';
    if (c.kind === 'role_perms') return `${st} • role **${guild.roles.cache.get(c.targetId)?.name || c.targetId}** lost ${C.dangerousIn(BigInt(c.after.removed)).join(', ') || 'permissions'}`;
    if (c.kind === 'slowmode') return `${st} • <#${c.targetId}> slowmode ${c.before.value}s → ${c.after.value}s`;
    if (c.kind === 'overwrite') return `${st} • <#${c.targetId}> ${Object.keys(c.after.set).join(', ')} denied for ${c.after.target === guild.id ? '@everyone' : `<@&${c.after.target}>`}`;
    return `${st} • ${c.kind} ${c.targetId}`;
  }
  async sweep(client) {
    for (const guild of client.guilds.cache.values()) {
      const s = this.status(guild.id);
      if (s.active && s.autoExpireMinutes > 0 && s.startedAt && this.now() - s.startedAt > s.autoExpireMinutes * 60000) await this.deactivate(guild, 'auto-expire').catch(() => { });
    }
  }
}

module.exports = { Lockdown, LEVELS };
