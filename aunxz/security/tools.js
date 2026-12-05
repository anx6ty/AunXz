'use strict';
// AunXz Security tools: presets, backups, health check, statistics, resource recovery, legacy import.
const { PermissionFlagsBits: PF, GatewayIntentBits: GI, ChannelType: CT } = require('discord.js');
const C = require('./catalog');
const F = require('./filters');
const ui = require('./ui');

const SECTIONS = ['antinuke', 'automod', 'raid', 'verification', 'whitelist', 'logging', 'lockdown', 'permissions'];
const RANGES = { '24h': { ms: 86400000, buckets: 24, label: 'Last 24 hours', unit: 'hour' }, '7d': { ms: 7 * 86400000, buckets: 7, label: 'Last 7 days', unit: 'day' }, '30d': { ms: 30 * 86400000, buckets: 30, label: 'Last 30 days', unit: 'day' }, all: { ms: 0, buckets: 30, label: 'All time', unit: 'day' } };
const NEEDED_PERMS = [['ViewAuditLog', 'View Audit Log'], ['ManageRoles', 'Manage Roles'], ['ManageChannels', 'Manage Channels'], ['KickMembers', 'Kick Members'], ['BanMembers', 'Ban Members'], ['ModerateMembers', 'Moderate Members'], ['ManageMessages', 'Manage Messages'], ['ManageWebhooks', 'Manage Webhooks'], ['ManageGuild', 'Manage Server (invite tracking)'], ['EmbedLinks', 'Embed Links'], ['SendMessages', 'Send Messages']];
const NEEDED_INTENTS = [['Guilds', 'Guilds'], ['GuildMembers', 'Server Members (privileged)'], ['GuildModeration', 'Moderation'], ['GuildMessages', 'Messages'], ['MessageContent', 'Message Content (privileged)'], ['GuildWebhooks', 'Webhooks'], ['GuildInvites', 'Invites'], ['GuildExpressions', 'Expressions'], ['GuildScheduledEvents', 'Scheduled Events'], ['GuildVoiceStates', 'Voice States'], ['GuildMessageReactions', 'Reactions'], ['GuildIntegrations', 'Integrations']];

class Tools {
  constructor(core, parts) { this.core = core; this.store = core.store; this.now = core.now; this.p = parts; }

  // ------------------------------------------------------------ presets
  presetPlan(guildId, presetId) {
    const pr = C.PRESETS[presetId]; if (!pr) throw new Error('Unknown preset');
    const st = this.store; const changes = []; const L = C.PUNISH_LABEL;
    const want = (system, id, to) => {
      const cur = st.getModule(guildId, system, id); const patch = {};
      for (const k of Object.keys(to)) if (cur[k] !== to[k]) patch[k] = to[k];
      if (Object.keys(patch).length) changes.push({ system, id, label: ui.labelOf(system, id), patch, from: Object.fromEntries(Object.keys(patch).map(k => [k, cur[k]])) });
    };
    const valid = (system, id, p, fb) => (require('./store').validPunishments(system, id).includes(p) ? p : fb);
    for (const e of C.ANTINUKE) {
      let on = false; let pun = st.getModule(guildId, 'antinuke', e.id).punishment; let th = e.th;
      if (e.kind === 'smart') { on = ['sus_multi_destructive', 'sus_trusted_compromise'].includes(e.id) || pr.an.minSev <= 2; pun = e.id === 'sus_trusted_compromise' ? 'strip_roles' : valid('antinuke', e.id, 'ban', pun); }
      else if (e.kind === 'mass') { on = pr.an.mass; pun = valid('antinuke', e.id, pr.an.punish[3], pun); th = Math.max(1, Math.round(e.th * pr.an.scale)); }
      else { on = e.sev >= pr.an.minSev; pun = valid('antinuke', e.id, pr.an.punish[e.sev], pun); }
      want('antinuke', e.id, { enabled: on, ...(on ? { punishment: pun, threshold: th, windowSec: e.win } : {}) });
    }
    for (const f of F.FILTERS) {
      const a = pr.am; let on = a.only ? a.only.includes(f.id) : f.lv <= a.lv; if (a.skip?.includes(f.id)) on = false;
      want('automod', f.id, { enabled: on, ...(on ? { punishment: f.def, threshold: f.th, windowSec: f.win } : {}) });
    }
    const rid = { raid_join: [pr.raid.joins, pr.raid.win], mass_join: [pr.raid.joins * 3, 60], new_account: [5, 30], suspicious_account: [3, 30], bot_raid: [2, 30], repeated_join: [3, 300], suspicious_username: [3, 60], invite_raid: [pr.raid.joins, 30], verification_bypass: [1, 60], coordinated_activity: [3, 30] };
    const strictish = presetId !== 'gaming' && presetId !== 'balanced' && presetId !== 'community';
    for (const r of C.RAID) { const on = ['raid_join', 'new_account', 'suspicious_account', 'bot_raid', 'repeated_join', 'suspicious_username', 'coordinated_activity'].includes(r.id) || (strictish && ['mass_join'].includes(r.id)) || (presetId === 'maximum' && ['invite_raid'].includes(r.id)); want('raid', r.id, { enabled: on, ...(on ? { punishment: r.def, threshold: rid[r.id][0], windowSec: rid[r.id][1] } : {}) }); }
    const settings = { antinuke: { enabled: true }, automod: { enabled: true }, raid: { enabled: true, minAccountAgeDays: pr.raid.minAge, autoLockdownLevel: pr.raid.lockdown, quarantineNew: presetId === 'maximum' } };
    const counts = { enable: changes.filter(c => c.patch.enabled === true).length, disable: changes.filter(c => c.patch.enabled === false).length, tune: changes.filter(c => c.patch.enabled === undefined || Object.keys(c.patch).length > 1).length };
    return { preset: { id: presetId, ...pr }, changes, settings, counts };
  }
  presetPreview(plan) {
    const lines = plan.changes.slice(0, 14).map(c => {
      const bits = []; if (c.patch.enabled !== undefined) bits.push(c.patch.enabled ? 'enable' : 'disable'); if (c.patch.punishment) bits.push(C.PUNISH_LABEL[c.patch.punishment]); if (c.patch.threshold) bits.push(`${c.patch.threshold}/${c.patch.windowSec || '—'}s`);
      return `• \`${c.system}\` ${c.label}: ${bits.join(' · ')}`;
    });
    if (plan.changes.length > 14) lines.push(`…and ${plan.changes.length - 14} more`);
    return lines.join('\n') || 'No changes — already matches this preset.';
  }
  async applyPreset(guild, presetId, by) {
    const plan = this.presetPlan(guild.id, presetId); const g = guild.id;
    const backupId = this.createBackup(guild, `Before preset: ${plan.preset.label}`, SECTIONS.filter(s => s !== 'permissions'), by, 'auto');
    for (const system of ['antinuke', 'automod', 'raid']) {
      const group = plan.changes.filter(c => c.system === system); if (!group.length) continue;
      this.store.db.transaction(() => { for (const c of group) this.store.setModule(g, system, c.id, c.patch, by); })();
    }
    for (const [k, v] of Object.entries(plan.settings)) this.store.setSetting(g, k, v, by, { silent: true });
    this.store.addTimeline(g, 'config', `Preset applied: ${plan.preset.label} (${plan.changes.length} change(s))`, { system: 'preset', actorId: by });
    return { plan, backupId };
  }

  // ------------------------------------------------------------ backups
  permissionSnapshot(guild) { return { roles: [...guild.roles.cache.values()].filter(r => !r.managed).map(r => ({ id: r.id, name: r.name, permissions: String(r.permissions.bitfield), position: r.position })), takenAt: this.now() }; }
  createBackup(guild, name, sections, by, kind = 'manual') {
    const secs = sections.filter(s => SECTIONS.includes(s)); const data = this.store.dumpConfig(guild.id, secs.filter(s => s !== 'permissions'));
    if (secs.includes('permissions')) data.permissions = this.permissionSnapshot(guild);
    const id = this.store.addBackup(guild.id, name, kind, secs, data, by);
    this.store.addTimeline(guild.id, 'config', `Backup #${id} created (${kind}): ${secs.join(', ')}`, { system: 'backup', actorId: by, refId: String(id) });
    return id;
  }
  restorePlan(guild, backupId, sections) {
    const b = this.store.getBackup(guild.id, backupId); if (!b) throw new Error('Backup not found');
    const secs = (sections || b.sections).filter(s => b.sections.includes(s)); const g = guild.id; const lines = []; const L = C.PUNISH_LABEL; const st = this.store;
    for (const s of secs) {
      const d = b.data[s]; if (!d) continue;
      if (['antinuke', 'automod', 'raid'].includes(s)) {
        const rows = new Map((d.modules || []).map(r => [r.id, r]));
        for (const [id, cur] of st.allModules(g, s)) { const target = st._merge(s, id, rows.get(id)); const diff = st.diffModule(cur, target); if (diff.length) lines.push(`${s}: ${ui.labelOf(s, id)} — ${diff.join(', ')}`); }
        lines.push(...this._settingDiff(g, s, d.settings, s));
      } else if (s === 'verification' || s === 'lockdown') lines.push(...this._settingDiff(g, s, d.settings, s));
      else if (s === 'logging') lines.push(...this._settingDiff(g, 'logs', d.settings, 'logging'));
      else if (s === 'whitelist') { const cur = new Set(st.wlAll(g).map(e => `${e.targetType}:${e.targetId}:${e.scope}`)); const tgt = new Set((d.entries || []).map(e => `${e.targetType}:${e.targetId}:${e.scope}`)); for (const k of tgt) if (!cur.has(k)) lines.push(`whitelist: + ${k}`); for (const k of cur) if (!tgt.has(k)) lines.push(`whitelist: − ${k}`); }
      else if (s === 'permissions') for (const r of d.roles || []) { const role = guild.roles.cache.get(r.id); if (role && String(role.permissions.bitfield) !== r.permissions) lines.push(`permissions: role ${role.name} → ${C.dangerousIn(BigInt(r.permissions)).join(', ') || 'no dangerous perms'}${role.position >= (guild.members.me?.roles?.highest?.position ?? 0) ? ' (cannot apply: above my role)' : ''}`); }
    }
    return { backup: b, sections: secs, lines };
  }
  _settingDiff(g, key, saved, label) {
    const cur = this.store._rawSetting(g, key); const out = [];
    for (const k of Object.keys(saved || {})) if (JSON.stringify(saved[k]) !== JSON.stringify(cur[k]) && !['active', 'level', 'lockdownId', 'startedAt', 'startedBy', 'reason', 'messageId', 'activeSince', 'activeReason', 'prevVerification', 'slowmodeGroups'].includes(k)) out.push(`${label}: setting \`${k}\` ${ui.clip(JSON.stringify(cur[k]), 40)} → ${ui.clip(JSON.stringify(saved[k]), 40)}`);
    return out;
  }
  async restoreBackup(guild, backupId, by, sections) {
    const plan = this.restorePlan(guild, backupId, sections);
    const pre = this.createBackup(guild, `Before restore of #${backupId}`, SECTIONS, by, 'auto');
    this.store.restoreConfig(guild.id, plan.backup.data, plan.sections.filter(s => s !== 'permissions'), by);
    let permsApplied = 0; const skipped = [];
    if (plan.sections.includes('permissions') && plan.backup.data.permissions) {
      const top = guild.members.me?.roles?.highest?.position ?? 0;
      for (const r of plan.backup.data.permissions.roles) { const role = guild.roles.cache.get(r.id); if (!role || String(role.permissions.bitfield) === r.permissions) continue; if (role.position >= top) { skipped.push(role.name); continue; } try { await role.setPermissions(BigInt(r.permissions), 'AunXz backup restore'); permsApplied++; } catch { skipped.push(role.name); } }
    }
    return { plan, preBackupId: pre, permsApplied, skipped };
  }

  // ------------------------------------------------------------ health
  health(guild, client) {
    const st = this.store; const g = guild.id; const checks = []; const add = (status, title, detail, fix) => checks.push({ status, title, detail, fix });
    add(st.ping() ? 'ok' : 'fail', 'Database availability', st.ping() ? `Reachable • schema v${st.schemaVersion()}` : 'Query failed', 'Check DATABASE_PATH / disk space / file permissions.');
    const me = guild.members.me;
    if (!me) add('fail', 'Bot member', 'Bot member not cached', 'Re-invite the bot.');
    else {
      const missing = NEEDED_PERMS.filter(([k]) => !me.permissions.has(PF[k])).map(p => p[1]);
      add(missing.length ? (missing.some(m => /Audit|Ban|Kick|Roles/.test(m)) ? 'fail' : 'warn') : 'ok', 'Bot permissions', missing.length ? `Missing: ${missing.join(', ')}` : 'All required permissions present', 'Give the AunXz role the missing permissions (or Administrator).');
      const top = me.roles.highest.position; const roles = [...guild.roles.cache.values()].filter(r => r.id !== guild.id && !r.managed);
      const above = roles.filter(r => r.position >= top && C.dangerousIn(r.permissions.bitfield).length);
      add(above.length ? 'warn' : 'ok', 'Role hierarchy', above.length ? `${above.length} role(s) with dangerous permissions are at/above my role (${above.slice(0, 3).map(r => r.name).join(', ')}) — I cannot punish their members.` : `My top role is at position ${top}; no dangerous role outranks it.`, 'Drag the AunXz role above every staff/admin role in Server Settings → Roles.');
    }
    if (client) {
      const have = client.options?.intents; const miss = NEEDED_INTENTS.filter(([k]) => !have?.has?.(GI[k])).map(p => p[1]);
      add(miss.length ? 'fail' : 'ok', 'Gateway intents (code)', miss.length ? `Not requested: ${miss.join(', ')}` : 'All required intents are requested', 'Add the missing GatewayIntentBits in the Client options.');
      const flags = client.application?.flags; if (flags?.has) { const gm = flags.has('GatewayGuildMembers') || flags.has('GatewayGuildMembersLimited'); const mc = flags.has('GatewayMessageContent') || flags.has('GatewayMessageContentLimited'); add(gm && mc ? 'ok' : 'fail', 'Privileged intents (Developer Portal)', `Server Members: ${gm ? 'on' : 'OFF'} • Message Content: ${mc ? 'on' : 'OFF'}`, 'Enable them in discord.com/developers → Bot → Privileged Gateway Intents.'); }
    }
    for (const cat of ['antinuke', 'automod', 'raid', 'punishment']) { const id = st.logChannel(g, cat); const ch = id && guild.channels.cache.get(id); add(!id ? 'warn' : ch ? 'ok' : 'fail', `Log channel: ${cat}`, !id ? 'Not configured (no alerts will be posted)' : ch ? `<#${id}>` : 'Configured channel no longer exists', 'Use /security logs or Protection Settings to pick a channel.'); }
    for (const sys of ['antinuke', 'automod', 'raid']) {
      const s = st.getSetting(g, sys); const n = st.enabledCount(g, sys); const broken = [...st.allModules(g, sys).values()].filter(m => m.problems.length);
      add(!s.enabled ? 'warn' : n ? 'ok' : 'warn', `${sys} status`, !s.enabled ? `Master switch OFF (${n} module(s) configured on but inactive)` : n ? `${n} module(s) enabled` : 'Master ON but no modules enabled', `Run /${sys === 'raid' ? 'raidprotection' : sys} setup and enable modules or apply a preset.`);
      if (broken.length) add('fail', `${sys} configuration`, `${broken.length} module(s) have broken settings: ${broken.slice(0, 3).map(m => `${m.id} (${m.problems[0]})`).join('; ')}`, 'Reset the listed modules from their configuration screen.');
    }
    const usesQ = ['antinuke', 'automod', 'raid'].some(sys => [...st.allModules(g, sys).values()].some(m => m.enabled && m.punishment === 'quarantine'));
    const qid = st.getSetting(g, 'antinuke').quarantineRoleId || st.getSetting(g, 'automod').quarantineRoleId || st.getSetting(g, 'raid').quarantineRoleId;
    if (usesQ) add(qid ? 'ok' : 'warn', 'Quarantine role', qid ? `<@&${qid}>` : 'Quarantine punishments will only strip roles (no quarantine role configured)', 'Set a quarantine role in Protection Settings.');
    const v = st.getSetting(g, 'verification'); if (v.enabled) { const pr = this.p.verification.problems(guild); add(pr.length ? 'fail' : 'ok', 'Verification setup', pr.length ? pr.join('; ') : 'Complete', 'Open /verification setup and use Auto-configure.'); }
    const ld = st.getSetting(g, 'lockdown'); add(ld.active ? (this.now() - (ld.startedAt || 0) > 86400000 ? 'warn' : 'ok') : 'ok', 'Lockdown', ld.active ? `Level ${ld.level} active since ${ui.ts(ld.startedAt)}` : 'Not active', 'Lift it from /security lockdown when the situation is resolved.');
    add(st.wlList(g).length ? 'ok' : 'warn', 'Trusted users', st.wlList(g).length ? `${st.wlList(g).length} trusted entr(ies)` : 'No trusted users — only the owner is exempt from Antinuke', 'Use /security whitelist add for admins that must perform bulk actions.');
    if (st.getSetting(g, 'engine').testMode) add('warn', 'Test mode', 'Global test mode is ON — punishments are simulated, not enforced', 'Turn it off in Advanced Settings.');
    const score = Math.round((checks.filter(c => c.status === 'ok').length / checks.length) * 100);
    return { checks, score };
  }

  // ------------------------------------------------------------ stats
  stats(guild, key = '7d') {
    const r = RANGES[key] || RANGES['7d']; const g = guild.id; const st = this.store; const since = r.ms || 0; const c = st.counters(g, since);
    const bucketMs = r.unit === 'hour' ? 3600000 : 86400000; const span = r.ms || 30 * 86400000;
    const series = st.series(g, ['threat.detected'], span, bucketMs);
    const bySystem = {}; for (const s of ['antinuke', 'automod', 'raid', 'verification', 'lockdown']) bySystem[s] = c[`inc.${s}`] || 0;
    const mods = { antinuke: st.enabledCount(g, 'antinuke'), automod: st.enabledCount(g, 'automod'), raid: st.enabledCount(g, 'raid') };
    return { range: key, label: r.label, unit: r.unit, threats: c['threat.detected'] || 0, punishments: c['punishment.executed'] || 0, spamDeleted: c['automod.deleted'] || 0, linksBlocked: c['automod.links'] || 0, raids: c['raid.detected'] || 0, unauthorized: c['unauthorized.action'] || 0, verified: c['verification.passed'] || 0, verifyFailed: c['verification.failed'] || 0, lockdowns: c['lockdown.activated'] || 0, recovered: c['recovery.restored'] || 0, series, bySystem, top: st.topTriggers(g, since || 0), modules: mods, recent: st.listIncidents(g, { limit: 5 }) };
  }

  // ------------------------------------------------------------ recovery of deleted channels / roles
  listRecoverable(guild) { return this.store.listResources(guild.id, 25); }
  async recover(guild, resId, by) {
    const r = this.store.getResource(guild.id, resId); if (!r) return { ok: false, error: 'Snapshot not found.' }; if (r.restoredAt) return { ok: false, error: 'Already restored.' };
    const d = r.data; const reason = `AunXz recovery of ${r.kind} ${r.name}`;
    try {
      if (r.kind === 'role') {
        const role = await guild.roles.create({ name: d.name, color: d.color, hoist: d.hoist, mentionable: d.mentionable, permissions: BigInt(d.permissions), reason });
        const top = guild.members.me?.roles?.highest?.position ?? 0; if (d.position && d.position < top) await role.setPosition(d.position).catch(() => { });
        this.store.markResourceRestored(r.id); this.store.bump(guild.id, 'recovery.restored'); this.store.addTimeline(guild.id, 'recovery', `Role ${d.name} recreated`, { system: 'recovery', actorId: by });
        return { ok: true, created: role.id, note: 'Role recreated. Members who had it and channel overwrites that referenced it are NOT restored (Discord does not allow that).' };
      }
      const ow = (d.overwrites || []).filter(o => (o.type === 0 || o.type === 'role') ? guild.roles.cache.has(o.id) : guild.members.cache.has(o.id)).map(o => ({ id: o.id, type: o.type, allow: BigInt(o.allow), deny: BigInt(o.deny) }));
      const opts = { name: d.name, type: d.type, reason, permissionOverwrites: ow };
      if (d.parentId && guild.channels.cache.has(d.parentId)) opts.parent = d.parentId;
      if (d.type === CT.GuildText || d.type === CT.GuildAnnouncement || d.type === CT.GuildForum) { opts.topic = d.topic || undefined; opts.nsfw = !!d.nsfw; opts.rateLimitPerUser = d.rateLimitPerUser || 0; }
      if (d.type === CT.GuildVoice || d.type === CT.GuildStageVoice) { opts.bitrate = d.bitrate; opts.userLimit = d.userLimit; }
      const ch = await guild.channels.create(opts); if (d.position != null && ch.setPosition) await ch.setPosition(d.position).catch(() => { });
      this.store.markResourceRestored(r.id); this.store.bump(guild.id, 'recovery.restored'); this.store.addTimeline(guild.id, 'recovery', `Channel #${d.name} recreated`, { system: 'recovery', actorId: by });
      return { ok: true, created: ch.id, note: 'Channel recreated with its settings and permissions. Message history cannot be restored.' };
    } catch (e) { return { ok: false, error: `Recovery failed: ${ui.clip(e.message, 150)}` }; }
  }

  // ------------------------------------------------------------ legacy /antinuke import
  legacyMap(legacy) {
    if (!legacy) return null; const w = Number(legacy.windowSeconds || legacy.windowSec || 10); const p = ['ban', 'kick', 'strip_roles'].includes(legacy.punishment) ? legacy.punishment : 'ban';
    const map = { mass_ban: legacy.maxBans, mass_kick: legacy.maxKicks, mass_channel_delete: legacy.maxChannelDeletes, mass_channel_create: legacy.maxChannelCreates, mass_role_delete: legacy.maxRoleDeletes, mass_role_create: legacy.maxRoleCreates, mass_webhook_create: legacy.maxWebhookCreates, mass_role_update: legacy.maxRoleUpdates };
    return { enabled: !!legacy.enabled, items: Object.entries(map).filter(([, v]) => Number.isFinite(Number(v)) && Number(v) >= 1).map(([id, v]) => ({ id, enabled: !!legacy.enabled, punishment: p, threshold: Math.floor(Number(v)), windowSec: Math.max(1, Math.min(3600, w)) })) };
  }
  importLegacy(guildId, legacy, by) {
    const m = this.legacyMap(legacy); if (!m?.items.length) return 0;
    this.store.db.transaction(() => { for (const it of m.items) this.store.setModule(guildId, 'antinuke', it.id, { enabled: it.enabled, punishment: it.punishment, threshold: it.threshold, windowSec: it.windowSec }, by); })();
    this.store.setSetting(guildId, 'antinuke', { enabled: m.enabled }, by); return m.items.length;
  }
}

module.exports = { Tools, SECTIONS, RANGES };
