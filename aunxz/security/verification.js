'use strict';
// AunXz Verification — button / text-CAPTCHA / question verification with sessions, timeouts and isolation of unverified members.
// "CAPTCHA" here is a text code challenge (no image rendering); it stops casual automation, not a determined scripted client.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, PermissionFlagsBits: PF, ChannelType: CT, MessageFlags } = require('discord.js');
const crypto = require('node:crypto');
const C = require('./catalog');
const ui = require('./ui');

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const EPH = MessageFlags.Ephemeral;

class Verification {
  constructor(core, raid, lockdown) { this.core = core; this.store = core.store; this.now = core.now; this.raid = raid; this.lockdown = lockdown; }
  code() { let c = ''; for (let i = 0; i < 5; i++) c += ALPHABET[crypto.randomInt(ALPHABET.length)]; return c; }
  problems(guild) {
    const s = this.store.getSetting(guild.id, 'verification'); const p = [];
    if (!s.verifiedRoleId) p.push('Verified role not set'); else if (!guild.roles.cache.get(s.verifiedRoleId)) p.push('Verified role no longer exists');
    if (!s.channelId) p.push('Verification channel not set'); else if (!guild.channels.cache.get(s.channelId)) p.push('Verification channel no longer exists');
    if (s.unverifiedRoleId && !guild.roles.cache.get(s.unverifiedRoleId)) p.push('Unverified role no longer exists');
    if (s.mode === 'question' && !s.answers.length) p.push('Question mode needs at least one accepted answer');
    const me = guild.members.me; const top = me?.roles?.highest?.position ?? 0;
    for (const id of [s.verifiedRoleId, s.unverifiedRoleId]) { const r = id && guild.roles.cache.get(id); if (r && r.position >= top) p.push(`Role ${r.name} is above my highest role`); }
    if (me?.permissions && !me.permissions.has(PF.ManageRoles)) p.push('Bot lacks Manage Roles');
    return p;
  }
  panelPayload(guild) {
    const s = this.store.getSetting(guild.id, 'verification');
    return { embeds: [ui.embed({ title: s.title || 'Verify', description: s.message, color: C.BRAND.ok, fields: [{ name: 'How it works', value: s.mode === 'button' ? 'Press **Verify** to get access.' : s.mode === 'captcha' ? 'Press **Verify**, then type the code you are shown.' : 'Press **Verify** and answer the question.', inline: false }] })], components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('sec:vf:start').setLabel('Verify').setEmoji('✅').setStyle(ButtonStyle.Success))] };
  }
  async postPanel(guild) {
    const s = this.store.getSetting(guild.id, 'verification'); const ch = s.channelId && (guild.channels.cache.get(s.channelId) || await guild.channels.fetch(s.channelId).catch(() => null));
    if (!ch?.send) return { ok: false, error: 'Set a valid verification channel first.' };
    try {
      if (s.messageId) { const old = await ch.messages?.fetch?.(s.messageId).catch(() => null); if (old?.edit) { await old.edit(this.panelPayload(guild)); return { ok: true, edited: true, channel: ch.id }; } }
      const m = await ch.send(this.panelPayload(guild)); this.store.setSetting(guild.id, 'verification', { messageId: m.id }, null, { silent: true }); return { ok: true, id: m.id, channel: ch.id };
    } catch (e) { return { ok: false, error: `Could not post: ${e.message}` }; }
  }
  /** Creates missing roles/channel and isolates "Unverified" from other channels (journaled so it can be undone). */
  async autoSetup(guild, by) {
    const g = guild.id; const s = this.store.getSetting(g, 'verification'); const res = { created: [], isolated: 0, errors: [] }; const groupId = `LD-verify-${this.now().toString(36)}`;
    let verified = s.verifiedRoleId && guild.roles.cache.get(s.verifiedRoleId); let unverified = s.unverifiedRoleId && guild.roles.cache.get(s.unverifiedRoleId);
    try {
      if (!verified) { verified = await guild.roles.create({ name: 'Verified', color: 0x2ecc71, reason: 'AunXz verification setup' }); res.created.push('role Verified'); }
      if (!unverified) { unverified = await guild.roles.create({ name: 'Unverified', color: 0x95a5a6, reason: 'AunXz verification setup' }); res.created.push('role Unverified'); }
      let ch = s.channelId && guild.channels.cache.get(s.channelId);
      if (!ch) {
        ch = await guild.channels.create({ name: 'verify', type: CT.GuildText, reason: 'AunXz verification setup', permissionOverwrites: [
          { id: guild.id, allow: [PF.ViewChannel, PF.ReadMessageHistory], deny: [PF.SendMessages] }, { id: unverified.id, allow: [PF.ViewChannel, PF.ReadMessageHistory], deny: [PF.SendMessages] },
          { id: verified.id, deny: [PF.ViewChannel] }, { id: guild.members.me.id, allow: [PF.ViewChannel, PF.SendMessages, PF.EmbedLinks] }] });
        res.created.push('channel #verify');
      }
      const chans = [...guild.channels.cache.values()].filter(c => c.id !== ch.id && [CT.GuildText, CT.GuildVoice, CT.GuildAnnouncement, CT.GuildForum, CT.GuildStageVoice, CT.GuildCategory].includes(c.type)).slice(0, 100);
      for (const c of chans) { try { if (await this.lockdown.setOverwrite(guild, c, unverified.id, { ViewChannel: false }, groupId)) res.isolated++; } catch (e) { res.errors.push(`#${c.name}: ${ui.clip(e.message, 60)}`); } }
      this.store.setSetting(g, 'verification', { verifiedRoleId: verified.id, unverifiedRoleId: unverified.id, channelId: ch.id, autoSetup: true }, by);
      this.store.addTimeline(g, 'config', `Verification auto-setup: ${res.created.join(', ') || 'existing resources'}, isolated Unverified from ${res.isolated} channel(s) [${groupId}]`, { system: 'verification', actorId: by, refId: groupId });
      res.groupId = groupId; res.ok = true;
    } catch (e) { res.ok = false; res.errors.push(e.message); }
    return res;
  }
  async undoSetup(guild) { const gid = this.store.lastChangeGroup(guild.id, 'LD-verify-'); if (!gid) return { restored: 0, none: true }; return this.lockdown.restoreGroup(guild, gid); }

  async onJoin(member) {
    const guild = member.guild; const g = guild.id; const s = this.store.getSetting(g, 'verification');
    if (!s.enabled || member.user?.bot) return null;
    if (this.core.exemption(guild, member.id, member, 'verification').exempt && this.core.exemption(guild, member.id, member, 'verification').reason !== 'owner') return this.complete(guild, member, s, 'whitelisted');
    this.store.putSession(g, member.id, { mode: s.mode, code: null, expiresAt: this.now() + s.timeoutMinutes * 60000 });
    if (s.unverifiedRoleId) { try { await member.roles.add(s.unverifiedRoleId, 'AunXz verification: isolate until verified'); } catch { /* hierarchy */ } }
    return { session: true };
  }
  async complete(guild, member, s, how) {
    const g = guild.id;
    if (s.verifiedRoleId) await member.roles.add(s.verifiedRoleId, `AunXz verification (${how})`);
    if (s.unverifiedRoleId && member.roles.cache.has(s.unverifiedRoleId)) await member.roles.remove(s.unverifiedRoleId, 'AunXz verification passed').catch(() => { });
    this.store.deleteSession(g, member.id); this.store.bump(g, 'verification.passed'); this.store.addTimeline(g, 'verification', `${member.user?.tag || member.id} verified (${how})`, { system: 'verification', actorId: member.id });
    await this.core.sendLog(guild, 'verification', { embeds: [ui.embed({ title: 'Member Verified', description: `${C.EMOJI.ok} <@${member.id}> passed verification (${how}).`, color: C.BRAND.ok })] });
    return { ok: true, how };
  }
  async fail(guild, member, s, reason, o = {}) {
    const g = guild.id; this.store.bump(g, 'verification.failed');
    await this.core.raise(guild, { system: 'verification', eventId: o.id || 'failed', actorId: member.id, actorTag: member.user?.tag || member.user?.username, actorAvatar: member.user?.displayAvatarURL?.(), action: 'Verification not passed', reason, threshold: {}, configuredPunishment: s.failAction === 'kick' ? 'kick' : null, executedPunishment: o.punished ? 'kick' : null, success: o.punished ? true : null, evidence: { attempts: o.attempts }, audit: { status: 'n/a' }, sev: 1, alerts: true, riskDelta: 0 });
  }
  checks(member, s) {
    const age = member.user?.createdTimestamp ? (this.now() - member.user.createdTimestamp) / 86400000 : 999;
    if (s.minAccountAgeDays > 0 && age < s.minAccountAgeDays) return `Your account is younger than ${s.minAccountAgeDays} day(s). Please try again when it is older, or ask a moderator.`;
    if (s.blockSuspicious) { const sus = this.raid.suspicion(member); if (sus.score >= 6) return `Your account looks automated or suspicious (${sus.reasons.slice(0, 2).join(', ')}). A moderator must verify you manually.`; }
    return null;
  }
  /** Interaction entry points.  Returns true when handled. */
  async handle(i) {
    if (!i.customId?.startsWith('sec:vf:')) return false;
    const guild = i.guild; const s = this.store.getSetting(guild.id, 'verification'); const reply = (content) => i.reply({ content, flags: EPH });
    if (!s.enabled) { await reply('Verification is currently disabled.'); return true; }
    const member = i.member; const action = i.customId.split(':')[2];
    if (s.verifiedRoleId && member.roles.cache.has(s.verifiedRoleId)) { await reply('You are already verified.'); return true; }
    const g = guild.id;
    if (action === 'start') {
      const why = this.checks(member, s); if (why) { await this.fail(guild, member, s, why, { id: 'blocked' }); await reply(why); return true; }
      let sess = this.store.getSession(g, member.id);
      if (!sess || sess.expiresAt <= this.now() || sess.state !== 'pending') { this.store.putSession(g, member.id, { mode: s.mode, code: null, expiresAt: this.now() + s.timeoutMinutes * 60000 }); sess = this.store.getSession(g, member.id); }
      if (s.mode === 'button') { try { await this.complete(guild, member, s, 'button'); await reply(s.successMessage); } catch (e) { await reply(`Verification failed: I could not assign the role (${ui.clip(e.message, 80)}). Please tell a moderator.`); } return true; }
      if (s.mode === 'captcha') {
        const code = this.code(); this.store.updateSession(g, member.id, { code, mode: 'captcha' });
        await i.reply({ content: `🔐 Your verification code is **\`${code}\`**\nPress the button, then type it exactly. You have ${s.maxAttempts} attempt(s) and ${s.timeoutMinutes} minute(s).`, components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('sec:vf:enter').setLabel('Enter Code').setStyle(ButtonStyle.Primary))], flags: EPH });
        return true;
      }
      if (!s.answers.length) { await reply('Verification is not fully configured (no accepted answers). Please contact a moderator.'); return true; }
      await i.showModal(this.modal('question', s)); return true;
    }
    if (action === 'enter') { await i.showModal(this.modal('captcha', s)); return true; }
    if (action === 'answer' || action === 'code') {
      const sess = this.store.getSession(g, member.id);
      if (!sess || sess.expiresAt <= this.now()) { await reply('Your verification session expired. Press **Verify** again.'); return true; }
      const given = norm(i.fields.getTextInputValue('answer')); let ok;
      if (action === 'code') ok = !!sess.code && given === norm(sess.code); else ok = s.answers.map(norm).includes(given);
      if (ok) { try { await this.complete(guild, member, s, action === 'code' ? 'captcha' : 'question'); await reply(s.successMessage); } catch (e) { await reply(`I could not assign the role (${ui.clip(e.message, 80)}). Please tell a moderator.`); } return true; }
      const attempts = sess.attempts + 1; this.store.updateSession(g, member.id, { attempts });
      if (attempts >= s.maxAttempts) {
        this.store.deleteSession(g, member.id); let punished = false;
        if (s.failAction === 'kick' && member.kickable) { await reply('Too many wrong attempts. You were removed from the server.'); await member.kick('AunXz verification: too many failed attempts').then(() => { punished = true; }).catch(() => { }); }
        else await reply('Too many wrong attempts. Press **Verify** to try again with a new challenge.');
        await this.fail(guild, member, s, `Failed verification ${attempts} time(s)`, { id: 'attempts', attempts, punished }); return true;
      }
      await reply(`❌ Incorrect. ${s.maxAttempts - attempts} attempt(s) left.`); return true;
    }
    return false;
  }
  modal(kind, s) {
    const input = new TextInputBuilder().setCustomId('answer').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(100);
    if (kind === 'captcha') input.setLabel('Type the code you were shown').setPlaceholder('e.g. A7K2P'); else input.setLabel(ui.clip(s.question, 45)).setPlaceholder(ui.clip(s.question, 100));
    return new ModalBuilder().setCustomId(`sec:vf:${kind === 'captcha' ? 'code' : 'answer'}`).setTitle('Verification').addComponents(new ActionRowBuilder().addComponents(input));
  }
  async sweep(client) {
    for (const sess of this.store.expiredSessions()) {
      const guild = client.guilds.cache.get(sess.guildId); this.store.deleteSession(sess.guildId, sess.userId);
      if (!guild) continue; const s = this.store.getSetting(guild.id, 'verification'); if (!s.enabled) continue;
      const member = guild.members.cache.get(sess.userId) || await guild.members.fetch(sess.userId).catch(() => null); if (!member) continue;
      if (s.verifiedRoleId && member.roles.cache.has(s.verifiedRoleId)) continue;
      let punished = false; if (s.failAction === 'kick' && member.kickable) punished = await member.kick('AunXz verification: timed out').then(() => true).catch(() => false);
      await this.fail(guild, member, s, `Verification timed out after ${s.timeoutMinutes} minute(s)`, { id: 'expired', punished });
    }
  }
  attach(client) { client.on('guildMemberAdd', m => this.onJoin(m).catch(e => console.warn('[verification] join:', e?.message || e))); }
}

module.exports = { Verification };
