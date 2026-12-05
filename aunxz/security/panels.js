'use strict';
// AunXz Security — interactive dashboards, configuration screens and the component/modal router.
const D = require('discord.js');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, RoleSelectMenuBuilder, UserSelectMenuBuilder, ChannelSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ChannelType: CT, PermissionFlagsBits: PF, AttachmentBuilder } = D;
const C = require('./catalog');
const F = require('./filters');
const ui = require('./ui');
const { validPunishments, ConfigError, LOG_CATS } = require('./store');
const { LEVELS } = require('./lockdown');
const { SECTIONS, RANGES } = require('./tools');

const SYS = { an: 'antinuke', am: 'automod', rd: 'raid' };
const SYS_TITLE = { antinuke: 'Antinuke Protection', automod: 'Auto Moderation', raid: 'Raid Protection' };
const PAGE = 10;
const B = ButtonStyle;
const row = (...c) => new ActionRowBuilder().addComponents(...c);
const btn = (id, label, style = B.Secondary, o = {}) => { const b = new ButtonBuilder().setCustomId(id).setLabel(ui.clip(label, 80)).setStyle(style); if (o.disabled) b.setDisabled(true); if (o.emoji) b.setEmoji(o.emoji); return b; };
const strSel = (id, ph, options, o = {}) => new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(ui.clip(ph, 100)).setMinValues(o.min ?? 1).setMaxValues(o.max ?? 1).addOptions(options.slice(0, 25).map(x => ({ label: ui.clip(x.label, 100), value: String(x.value), description: x.description ? ui.clip(x.description, 100) : undefined, default: !!x.default })));
const TEXT_CH = [CT.GuildText, CT.GuildAnnouncement];
const modal = (id, title, fields) => new ModalBuilder().setCustomId(id).setTitle(ui.clip(title, 45)).addComponents(...fields.map(f => row(new TextInputBuilder().setCustomId(f.id).setLabel(ui.clip(f.label, 45)).setStyle(f.long ? TextInputStyle.Paragraph : TextInputStyle.Short).setRequired(!!f.required).setValue(String(f.value ?? '').slice(0, f.max || 1000)).setMaxLength(f.max || 1000).setPlaceholder(ui.clip(f.ph || '', 100)))));
const csv = s => String(s || '').split(/[\n,]+/).map(x => x.trim()).filter(Boolean);
const ids = s => csv(s).map(x => x.replace(/[<@&#!>]/g, ''));
const num = (s, name, lo, hi) => { const n = Number(String(s).trim()); if (!Number.isInteger(n) || n < lo || n > hi) throw new ConfigError(`${name} must be a whole number between ${lo} and ${hi}`); return n; };
const catKeys = sys => sys === 'antinuke' ? Object.keys(C.CATEGORIES) : sys === 'automod' ? Object.keys(F.FCATS) : ['raid'];
const catName = (sys, k) => sys === 'antinuke' ? `${C.CAT_LETTER[k]}. ${C.CATEGORIES[k]}` : sys === 'automod' ? F.FCATS[k] : 'Raid Detection';
const metas = sys => sys === 'antinuke' ? C.ANTINUKE : sys === 'automod' ? F.FILTERS : C.RAID;
const catOf = (sys, m) => (sys === 'raid' ? 'raid' : m.cat);

class Panels {
  constructor(sec) { this.sec = sec; this.drafts = new Map(); this.picks = new Map(); }
  get store() { return this.sec.store; }
  pages(sys) { const out = []; for (const k of catKeys(sys)) { const items = metas(sys).filter(m => catOf(sys, m) === k); for (let i = 0; i < items.length; i += PAGE) out.push({ cat: k, items: items.slice(i, i + PAGE), part: Math.floor(i / PAGE) + 1, parts: Math.ceil(items.length / PAGE) }); } return out; }
  // ------------------------------------------------------------------ permissions & responses
  canConfigure(i) { return !!i.guild && (i.guild.ownerId === i.user.id || i.memberPermissions?.has(PF.Administrator) || i.memberPermissions?.has(PF.ManageGuild)); }
  isAdmin(i) { return !!i.guild && (i.guild.ownerId === i.user.id || i.memberPermissions?.has(PF.Administrator)); }
  async send(i, payload) {
    const p = { ...payload }; if (!p.components) p.components = [];
    if (i.isMessageComponent?.() || (i.isModalSubmit?.() && i.isFromMessage?.())) return (i.deferred || i.replied) ? i.editReply(p) : i.update(p);
    if (i.deferred || i.replied) return i.editReply(p);
    return i.reply({ ...p, ephemeral: true });
  }
  async fail(i, title, text) { const p = { embeds: [ui.errEmbed(title, text)], components: [], ephemeral: true }; try { return (i.deferred || i.replied) ? await i.followUp(p) : await i.reply(p); } catch { return null; } }
  deny(i, admin) { return this.fail(i, 'Missing Permissions', admin ? 'This action requires **Administrator** (or being the server owner).' : 'You need **Manage Server** or **Administrator** to use AunXz Security.'); }

  // ------------------------------------------------------------------ dashboard
  dashboard(guild, notice) {
    const st = this.store; const g = guild.id; const L = ui.status;
    const an = st.getSetting(g, 'antinuke'); const am = st.getSetting(g, 'automod'); const rd = st.getSetting(g, 'raid'); const vf = st.getSetting(g, 'verification'); const ld = st.getSetting(g, 'lockdown');
    const ean = st.enabledCount(g, 'antinuke'); const eam = st.enabledCount(g, 'automod'); const erd = st.enabledCount(g, 'raid');
    const total = (an.enabled ? ean : 0) + (am.enabled ? eam : 0) + (rd.enabled ? erd : 0) + (vf.enabled ? 1 : 0);
    const recent = st.listIncidents(g, { limit: 3 }); const pun = st.listIncidents(g, { limit: 3, punished: true }); const wl = st.wlList(g);
    const eng = st.getSetting(g, 'engine');
    const fields = [
      { name: 'Antinuke', value: `${L(an.enabled)} ${an.enabled ? 'Active' : 'Off'} • ${ean} events enabled`, inline: true },
      { name: 'AutoMod', value: `${L(am.enabled)} ${am.enabled ? 'Active' : 'Off'} • ${eam} filters enabled`, inline: true },
      { name: 'Raid Protection', value: `${L(rd.enabled)} ${rd.active ? '🚨 **RAID ACTIVE**' : rd.enabled ? 'Active' : 'Off'} • ${erd} modules`, inline: true },
      { name: 'Verification', value: `${L(vf.enabled)} ${vf.enabled ? `Active (${vf.mode})` : 'Off'}`, inline: true },
      { name: 'Lockdown', value: ld.active ? `${C.EMOJI.lock} **Level ${ld.level}** since ${ui.ts(ld.startedAt)}` : `${C.EMOJI.off} Not active`, inline: true },
      { name: 'Protection modules', value: `**${total}** enabled & operating${eng.testMode ? '\n🧪 Test mode ON (not enforcing)' : ''}`, inline: true },
      { name: 'Recent incidents', value: recent.map(x => `\`#${x.caseNo}\` ${ui.labelOf(x.system, x.eventId)} ${ui.ts(x.detectedAt)}`).join('\n') || 'None yet', inline: false },
      { name: 'Recent punishments', value: pun.map(x => `\`#${x.caseNo}\` ${x.actorId ? ui.mention(x.actorId) : 'n/a'} → ${ui.plabel(x.executedPunishment)} ${x.success === false ? '(failed)' : ''}`).join('\n') || 'None', inline: false },
      { name: 'Trusted users', value: wl.length ? `${wl.length} entr${wl.length === 1 ? 'y' : 'ies'}: ${wl.slice(0, 5).map(e => e.targetType === 'user' ? `<@${e.targetId}>` : `<@&${e.targetId}>`).join(' ')}` : 'Only the server owner is exempt', inline: false },
      { name: 'Configuration', value: `Logs: ${LOG_CATS.filter(c => st.logChannel(g, c)).length}/${LOG_CATS.length} channels • Schema v${st.schemaVersion()}`, inline: false }
    ];
    return { embeds: [ui.embed({ title: 'Security Dashboard', description: `${notice ? `${notice}\n\n` : ''}Central control for **${guild.name}**. Every status below comes from saved configuration.`, fields })], components: [
      row(btn('sec:dash:go:an', 'Antinuke', B.Primary, { emoji: '🛡️' }), btn('sec:dash:go:am', 'Automod', B.Primary, { emoji: '🤖' }), btn('sec:dash:go:rd', 'Raid Protection', B.Primary, { emoji: '🚨' }), btn('sec:dash:go:vf', 'Verification', B.Primary, { emoji: '✅' })),
      row(btn('sec:dash:go:lg', 'Security Logs', B.Secondary, { emoji: '📜' }), btn('sec:dash:go:tu', 'Trusted Users', B.Secondary, { emoji: '⭐' }), btn('sec:dash:go:adv', 'Advanced Settings', B.Secondary, { emoji: '⚙️' }), btn('sec:dash:go:ld', 'Emergency Lockdown', B.Danger, { emoji: '🔒' }))] };
  }

  // ------------------------------------------------------------------ list panels (antinuke / automod / raid)
  listPanel(guild, s, page = 0, o = {}) {
    const sys = SYS[s]; const st = this.store; const g = guild.id; const pages = this.pages(sys); page = Math.max(0, Math.min(pages.length - 1, page)); const pg = pages[page];
    const master = st.getSetting(g, sys); const mods = st.allModules(g, sys); const all = [...mods.values()];
    const lines = pg.items.map(m => { const c = mods.get(m.id); return `${ui.status(master.enabled && c.enabled)} **${m.label}** — ${ui.plabel(c.punishment)}`; });
    const last = all.filter(m => m.updatedAt).sort((a, b) => b.updatedAt - a.updatedAt)[0];
    const intro = sys === 'antinuke' ? 'Detects destructive actions using Gateway events and **audit-log correlation**. Nobody is punished on an uncertain match.' : sys === 'automod' ? 'Real-time message, link, media and profile filters with anti-bypass normalisation.' : 'Watches join patterns and account signals, then responds automatically and recovers by itself.';
    const desc = [o.notice, `${ui.status(master.enabled)} **${SYS_TITLE[sys]} is ${master.enabled ? 'ON' : 'OFF'}**${master.enabled ? '' : ' — nothing below is operating until you switch it on'}${sys === 'raid' && master.active ? '\n🚨 **Raid mode is ACTIVE**' : ''}`, intro, '', ...lines].filter(x => x !== undefined && x !== null).join('\n');
    const embed = ui.embed({ title: SYS_TITLE[sys], description: desc, color: ui.SYS_COLOR[sys] || C.BRAND.color, footer: `Page ${page + 1}/${pages.length} • ${catName(sys, pg.cat)}${pg.parts > 1 ? ` (${pg.part}/${pg.parts})` : ''} • ${all.filter(m => m.enabled).length}/${all.length} enabled${last ? ` • last change ${new Date(last.updatedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC` : ''}` });
    if (o.pick) {
      const items = metas(sys).filter(m => catOf(sys, m) === pg.cat);
      return { embeds: [embed], components: [row(strSel(`sec:l:${s}:sel:${page}`, `Choose a ${sys === 'antinuke' ? 'protection event' : sys === 'automod' ? 'filter' : 'module'} to configure…`, items.map(m => { const c = mods.get(m.id); return { label: `${ui.status(master.enabled && c.enabled)} ${m.label}`.replace(/^(\S+) /, '$1 '), value: m.id, description: `${ui.plabel(c.punishment)} • ${c.threshold}${c.windowSec ? `/${c.windowSec}s` : ''}` }; }))), row(btn(`sec:l:${s}:page:${page}`, 'Back', B.Secondary))] };
    }
    const nav = [btn(`sec:l:${s}:page:${page - 1}`, 'Previous', B.Secondary, { disabled: page === 0 }), btn(`sec:l:${s}:page:${page + 1}`, 'Next', B.Secondary, { disabled: page >= pages.length - 1 })];
    const masterBtn = btn(`sec:l:${s}:master:${page}`, master.enabled ? `Turn ${SYS_TITLE[sys].split(' ')[0]} OFF` : `Turn ${SYS_TITLE[sys].split(' ')[0]} ON`, master.enabled ? B.Danger : B.Success);
    const comps = [];
    if (s === 'an') comps.push(row(btn(`sec:l:an:pick:${page}`, 'Configure Events', B.Primary), btn(`sec:l:an:all:1:${page}`, 'Enable All', B.Success), btn(`sec:l:an:all:0:${page}`, 'Disable All', B.Danger)), row(...nav, btn(`sec:an:set`, 'Protection Settings'), btn('sec:l:an:logs:0', 'View Logs')), row(masterBtn, btn('sec:dash:go:home', 'Dashboard')));
    if (s === 'am') comps.push(row(btn(`sec:l:am:pick:${page}`, 'Configure Filters', B.Primary), btn(`sec:l:am:all:1:${page}`, 'Enable All', B.Success), btn(`sec:l:am:all:0:${page}`, 'Disable All', B.Danger)), row(...nav, btn('sec:am:wl', 'Whitelist Settings'), btn('sec:am:adv', 'Advanced Settings')), row(masterBtn, btn('sec:l:am:logs:0', 'View Logs'), btn('sec:dash:go:home', 'Dashboard')));
    if (s === 'rd') comps.push(row(btn('sec:rd:on', 'Enable Raid Protection', B.Success, { disabled: master.enabled }), btn('sec:rd:off', 'Disable Raid Protection', B.Danger, { disabled: !master.enabled }), btn('sec:rd:thr', 'Configure Thresholds', B.Primary), btn('sec:dash:go:ld', 'Emergency Lockdown', B.Danger)), row(btn(`sec:l:rd:pick:0`, 'Configure Modules', B.Primary), btn('sec:rd:resp', 'Response Settings'), btn('sec:rd:end', 'End Raid Mode', B.Secondary, { disabled: !master.active }), btn('sec:l:rd:logs:0', 'View Logs')), row(btn('sec:dash:go:home', 'Dashboard')));
    if (s !== 'rd' && pages.length > 1) comps.push(row(strSel(`sec:l:${s}:cat`, 'Jump to category…', catKeys(sys).map(k => ({ label: catName(sys, k), value: k, default: k === pg.cat })))));
    return { embeds: [embed], components: comps };
  }

  // ------------------------------------------------------------------ module configuration
  draftKey(i, s, id) { return `${i.guildId}:${i.user.id}:${s}:${id}`; }
  getDraft(i, s, id) { const k = this.draftKey(i, s, id); const d = this.drafts.get(k); if (d && Date.now() - d.at < 900000) return d; const n = { patch: {}, at: Date.now(), page: d?.page ?? 0 }; this.drafts.set(k, n); if (this.drafts.size > 300) for (const [kk, v] of this.drafts) if (Date.now() - v.at > 900000) this.drafts.delete(kk); return n; }
  moduleScreen(guild, s, id, draft, notice) {
    const sys = SYS[s]; const meta = metas(sys).find(m => m.id === id); const cur = this.store.getModule(guild.id, sys, id); const v = { ...cur, ...draft.patch }; const dirty = Object.keys(draft.patch).length > 0;
    const master = this.store.getSetting(guild.id, sys).enabled; const valid = validPunishments(sys, id);
    const thLabel = sys === 'automod' ? meta.thLabel : sys === 'raid' ? 'joins/accounts' : (meta.kind === 'single' ? 'action(s)' : 'actions');
    const fields = [
      { name: 'Status', value: `${ui.status(v.enabled)} ${v.enabled ? 'Enabled' : 'Disabled'}${v.enabled && !master ? ` — but the ${SYS_TITLE[sys]} master switch is OFF` : ''}`, inline: true },
      { name: 'Punishment', value: ui.plabel(v.punishment), inline: true },
      { name: 'Threshold', value: `${v.threshold} ${thLabel}`, inline: true },
      { name: 'Timeframe', value: v.windowSec ? `${v.windowSec} seconds` : '—', inline: true },
      ...(sys === 'automod' ? [{ name: 'Cooldown', value: `${v.cooldownSec}s`, inline: true }, { name: 'Also delete message', value: v.settings.alsoDelete === false ? 'No' : 'Yes', inline: true }] : [{ name: 'Alerts', value: v.alerts ? 'On' : 'Off', inline: true }]),
      { name: 'Exemptions', value: `Roles: ${v.exemptRoles.length} • Users: ${v.exemptUsers.length} • Channels: ${v.exemptChannels.length}\n(Trusted users/roles from \`/security whitelist\` also apply.)` },
      { name: 'Description', value: `${meta.desc}${meta.via ? `\n*Detection: ${meta.via}*` : ''}` },
      ...(sys === 'automod' && v.message ? [{ name: 'Custom response', value: ui.clip(v.message, 200) }] : []),
      { name: 'Valid punishments', value: valid.map(ui.plabel).join(' • ') },
      { name: 'Last modified', value: cur.updatedAt ? `${ui.mention(cur.updatedBy)} ${ui.ts(cur.updatedAt)} • v${cur.version}` : 'Never (defaults)' }
    ];
    if (meta.x?.length) fields.splice(4, 0, ...meta.x.map(x => ({ name: x.label, value: String(v.settings?.x?.[x.k] ?? x.def), inline: true })));
    const base = `sec:m:${s}:${id}`;
    const embed = ui.embed({ title: meta.label, description: [notice, dirty ? '✏️ **Unsaved changes** — press **Save** to apply them.' : null].filter(Boolean).join('\n') || 'Adjust this protection, then press **Save**.', fields, color: v.enabled ? C.BRAND.ok : C.BRAND.warn, footer: dirty ? 'Unsaved changes' : undefined });
    return { embeds: [embed], components: [
      row(strSel(`${base}:pun`, 'Change Punishment', valid.map(p => ({ label: ui.plabel(p), value: p, description: C.PUNISH_DESC[p], default: p === v.punishment })))),
      row(btn(`${base}:tog`, v.enabled ? 'Disable' : 'Enable', v.enabled ? B.Danger : B.Success), btn(`${base}:thr`, 'Threshold & Timeframe', B.Primary), btn(`${base}:ex`, 'Exemptions'), btn(`${base}:msg`, sys === 'automod' ? 'Custom Message' : 'Extra Settings', B.Secondary, { disabled: sys === 'antinuke' || (sys === 'raid' && !meta.x?.length) }), btn(`${base}:alr`, sys === 'automod' ? (v.settings.alsoDelete === false ? 'Also Delete: Off' : 'Also Delete: On') : `Alerts: ${v.alerts ? 'On' : 'Off'}`)),
      row(btn(`${base}:save`, 'Save', B.Success, { disabled: !dirty }), btn(`${base}:reset`, 'Reset to Defaults', B.Danger), btn(`${base}:cancel`, dirty ? 'Cancel' : 'Back', B.Secondary))] };
  }
  exemptScreen(guild, s, id, draft) {
    const sys = SYS[s]; const cur = this.store.getModule(guild.id, sys, id); const v = { ...cur, ...draft.patch }; const base = `sec:m:${s}:${id}`; const meta = metas(sys).find(m => m.id === id);
    const r = new RoleSelectMenuBuilder().setCustomId(`${base}:exr`).setPlaceholder('Exempt roles').setMinValues(0).setMaxValues(25); if (v.exemptRoles.length) r.setDefaultRoles(v.exemptRoles.slice(0, 25));
    const u = new UserSelectMenuBuilder().setCustomId(`${base}:exu`).setPlaceholder('Exempt users').setMinValues(0).setMaxValues(25); if (v.exemptUsers.length) u.setDefaultUsers(v.exemptUsers.slice(0, 25));
    const c = new ChannelSelectMenuBuilder().setCustomId(`${base}:exc`).setPlaceholder('Ignored channels').setMinValues(0).setMaxValues(25).setChannelTypes([...TEXT_CH, CT.GuildVoice, CT.GuildForum, CT.GuildCategory]); if (v.exemptChannels.length) c.setDefaultChannels(v.exemptChannels.slice(0, 25));
    return { embeds: [ui.embed({ title: `${meta.label} — Exemptions`, description: 'Pick who/where this protection ignores. Selections stay as **unsaved changes** until you press Save on the previous screen.\n\n⚠️ The server owner and the bot are always exempt; trusted users from `/security whitelist` apply separately.', fields: [{ name: 'Current', value: `Roles: ${v.exemptRoles.map(x => `<@&${x}>`).join(' ') || '—'}\nUsers: ${v.exemptUsers.map(x => `<@${x}>`).join(' ') || '—'}\nChannels: ${v.exemptChannels.map(x => `<#${x}>`).join(' ') || '—'}` }] })], components: [row(r), row(u), row(c), row(btn(`${base}:back`, 'Done', B.Success))] };
  }

  // ------------------------------------------------------------------ misc screens
  antinukeSettings(guild, notice) {
    const g = guild.id; const s = this.store.getSetting(g, 'antinuke'); const lg = this.store.logChannel(g, 'antinuke');
    const q = new RoleSelectMenuBuilder().setCustomId('sec:an:qrole').setPlaceholder('Quarantine role (used by the Quarantine punishment)').setMinValues(0).setMaxValues(1); if (s.quarantineRoleId) q.setDefaultRoles([s.quarantineRoleId]);
    const ch = new ChannelSelectMenuBuilder().setCustomId('sec:an:logch').setPlaceholder('Antinuke log channel').setMinValues(0).setMaxValues(1).setChannelTypes(TEXT_CH); if (lg) ch.setDefaultChannels([lg]);
    return { embeds: [ui.embed({ title: 'Antinuke — Protection Settings', description: [notice, 'Global behaviour of the Antinuke engine. Individual events are configured from the list.'].filter(Boolean).join('\n'), fields: [
      { name: 'Master switch', value: `${ui.status(s.enabled)} ${s.enabled ? 'ON' : 'OFF'}`, inline: true }, { name: 'DM owner on severe incidents', value: s.dmOwner ? 'Yes' : 'No', inline: true }, { name: 'Auto-recovery snapshots', value: s.recovery ? 'On (deleted channels/roles can be recreated)' : 'Off', inline: true },
      { name: 'Timeout length', value: `${s.timeoutMinutes} min`, inline: true }, { name: 'Lockdown level (for “Server lockdown” punishment)', value: `Level ${s.lockdownLevel}`, inline: true }, { name: 'Alert de-duplication', value: `${s.alertCooldownSec}s`, inline: true },
      { name: 'Last modified', value: s._meta.updatedAt ? `${ui.mention(s._meta.updatedBy)} ${ui.ts(s._meta.updatedAt)}` : 'Never', inline: false }] })], components: [
      row(btn('sec:an:tog:enabled', s.enabled ? 'Turn OFF' : 'Turn ON', s.enabled ? B.Danger : B.Success), btn('sec:an:tog:dmOwner', `DM Owner: ${s.dmOwner ? 'On' : 'Off'}`), btn('sec:an:tog:recovery', `Recovery: ${s.recovery ? 'On' : 'Off'}`), btn('sec:an:num', 'Punishment Options', B.Primary), btn('sec:dash:go:tu', 'Trusted Users')),
      row(ch), row(q), row(btn('sec:l:an:page:0', 'Back'))] };
  }
  automodWhitelist(guild, notice) {
    const G = this.store.getSetting(guild.id, 'automod');
    const r = new RoleSelectMenuBuilder().setCustomId('sec:am:wr').setPlaceholder('Roles AutoMod ignores').setMinValues(0).setMaxValues(25); if (G.exemptRoles.length) r.setDefaultRoles(G.exemptRoles.slice(0, 25));
    const u = new UserSelectMenuBuilder().setCustomId('sec:am:wu').setPlaceholder('Users AutoMod ignores').setMinValues(0).setMaxValues(25); if (G.exemptUsers.length) u.setDefaultUsers(G.exemptUsers.slice(0, 25));
    const c = new ChannelSelectMenuBuilder().setCustomId('sec:am:wc').setPlaceholder('Channels AutoMod ignores').setMinValues(0).setMaxValues(25).setChannelTypes([...TEXT_CH, CT.GuildVoice, CT.GuildForum, CT.GuildCategory]); if (G.exemptChannels.length) c.setDefaultChannels(G.exemptChannels.slice(0, 25));
    return { embeds: [ui.embed({ title: 'AutoMod — Whitelist Settings', description: [notice, 'These apply to **every** AutoMod filter. Per-filter exemptions are on each filter screen. Server owner is always exempt; trusted users (`/security whitelist`, scope *automod*) are exempt too.'].filter(Boolean).join('\n'), fields: [{ name: 'Ignored roles', value: G.exemptRoles.map(x => `<@&${x}>`).join(' ') || '—' }, { name: 'Ignored users', value: G.exemptUsers.map(x => `<@${x}>`).join(' ') || '—' }, { name: 'Ignored channels', value: G.exemptChannels.map(x => `<#${x}>`).join(' ') || '—' }] })], components: [row(r), row(u), row(c), row(btn('sec:l:am:page:0', 'Back'))] };
  }
  automodAdvanced(guild, notice) {
    const g = guild.id; const G = this.store.getSetting(g, 'automod'); const lg = this.store.logChannel(g, 'automod');
    const q = new RoleSelectMenuBuilder().setCustomId('sec:am:qrole').setPlaceholder('Quarantine role').setMinValues(0).setMaxValues(1); if (G.quarantineRoleId) q.setDefaultRoles([G.quarantineRoleId]);
    const ch = new ChannelSelectMenuBuilder().setCustomId('sec:am:logch').setPlaceholder('AutoMod log channel').setMinValues(0).setMaxValues(1).setChannelTypes(TEXT_CH); if (lg) ch.setDefaultChannels([lg]);
    const f = (a) => (a.length ? ui.clip(a.slice(0, 6).join(', ') + (a.length > 6 ? ` +${a.length - 6}` : ''), 120) : '—');
    return { embeds: [ui.embed({ title: 'AutoMod — Advanced Settings', description: [notice, 'Domain allowlist/blocklist and word lists are shared by all filters. Unknown domains are **not** blocked just for being unfamiliar — only blocklisted, look-alike or pattern-matched ones are.'].filter(Boolean).join('\n'), fields: [
      { name: 'Allowed domains', value: f(G.allowDomains), inline: true }, { name: 'Blocked domains', value: f(G.blockDomains), inline: true }, { name: 'Allowed invite codes', value: f(G.allowedInvites), inline: true },
      { name: 'Custom words', value: `${G.customWords.length} word(s)`, inline: true }, { name: 'Slur words', value: `${G.slurWords.length} word(s)`, inline: true }, { name: 'Extra bad words', value: `${G.badWords.length} word(s)`, inline: true },
      { name: 'Protected names (impersonation)', value: f(G.protectedNames), inline: true }, { name: 'Protected role IDs', value: f(G.protectedRoles), inline: true }, { name: 'Timeout length', value: `${G.timeoutMinutes} min`, inline: true },
      { name: 'Default response', value: ui.clip(G.defaultMessage, 200) }] })], components: [
      row(btn('sec:am:m:dom', 'Domains & Invites', B.Primary), btn('sec:am:m:words', 'Word Lists', B.Primary), btn('sec:am:m:ident', 'Protected Identities', B.Primary), btn('sec:am:m:msg', 'Messages & Timeout', B.Primary)),
      row(q), row(ch), row(btn('sec:l:am:page:0', 'Back'))] };
  }
  advanced(guild, cat, notice) {
    const g = guild.id; const eng = this.store.getSetting(g, 'engine'); const cats = [...LOG_CATS, 'default']; cat = cats.includes(cat) ? cat : 'default';
    const cur = this.store.getSetting(g, 'logs').channels?.[cat]; const ch = new ChannelSelectMenuBuilder().setCustomId(`sec:adv:logch:${cat}`).setPlaceholder(`Channel for “${cat}” logs`).setMinValues(0).setMaxValues(1).setChannelTypes(TEXT_CH); if (cur) ch.setDefaultChannels([cur]);
    const chans = this.store.getSetting(g, 'logs').channels || {};
    return { embeds: [ui.embed({ title: 'Advanced Settings', description: [notice, 'Log channels, test mode and quick links to the other security tools.'].filter(Boolean).join('\n'), fields: [
      { name: 'Log channels', value: cats.map(c => `${c === cat ? '▶' : '•'} **${c}**: ${chans[c] ? `<#${chans[c]}>` : '—'}`).join('\n') },
      { name: 'Global test mode', value: eng.testMode ? '🧪 **ON** — detections run and are logged, but **no punishment is enforced**' : 'Off — punishments are enforced', inline: true }] })], components: [
      row(strSel('sec:adv:logcat', 'Pick a log category to edit', cats.map(c => ({ label: c, value: c, default: c === cat })))), row(ch),
      row(btn('sec:adv:test', eng.testMode ? 'Test Mode: ON' : 'Test Mode: OFF', eng.testMode ? B.Danger : B.Secondary), btn('sec:adv:go:ps', 'Presets'), btn('sec:adv:go:hl', 'Health Check'), btn('sec:adv:go:st', 'Statistics'), btn('sec:adv:go:tl', 'Timeline')),
      row(btn('sec:dash:go:home', 'Back'))] };
  }
  raidResponse(guild, notice) {
    const s = this.store.getSetting(guild.id, 'raid');
    const q = new RoleSelectMenuBuilder().setCustomId('sec:rd:qrole').setPlaceholder('Quarantine role for raiders / new members').setMinValues(0).setMaxValues(1); if (s.quarantineRoleId) q.setDefaultRoles([s.quarantineRoleId]);
    const n = new RoleSelectMenuBuilder().setCustomId('sec:rd:nroles').setPlaceholder('Roles to ping when a raid is detected').setMinValues(0).setMaxValues(5); if (s.notifyRoleIds.length) n.setDefaultRoles(s.notifyRoleIds.slice(0, 5));
    return { embeds: [ui.embed({ title: 'Raid — Response Settings', description: [notice, 'What happens automatically when a raid is detected, and how it recovers.'].filter(Boolean).join('\n'), color: ui.SYS_COLOR.raid, fields: [
      { name: 'Auto lockdown', value: s.autoLockdownLevel ? `Level ${s.autoLockdownLevel}` : 'Off', inline: true }, { name: 'Auto slowmode', value: s.autoSlowmode ? `${s.autoSlowmode}s` : 'Off', inline: true }, { name: 'Raise verification level', value: s.verificationLevel ? `to ${s.verificationLevel}` : 'Off', inline: true },
      { name: 'Quarantine new members during raid', value: s.quarantineNew ? 'Yes' : 'No', inline: true }, { name: 'Restrict joins during raid', value: s.restrictJoins ? 'Yes (new joiners are punished immediately)' : 'No', inline: true }, { name: 'Raid notification', value: s.notify ? 'On' : 'Off', inline: true },
      { name: 'Recovery', value: `Automatic after ${s.recoveryMinutes} min without new detections`, inline: false }] })], components: [
      row(btn('sec:rd:tog:quarantineNew', `Quarantine New: ${s.quarantineNew ? 'On' : 'Off'}`), btn('sec:rd:tog:restrictJoins', `Restrict Joins: ${s.restrictJoins ? 'On' : 'Off'}`), btn('sec:rd:tog:notify', `Notify: ${s.notify ? 'On' : 'Off'}`), btn('sec:rd:resp:num', 'Response Numbers', B.Primary)),
      row(q), row(n), row(btn('sec:l:rd:page:0', 'Back'))] };
  }
  verificationPanel(guild, notice) {
    const g = guild.id; const s = this.store.getSetting(g, 'verification'); const prob = this.sec.verification.problems(guild);
    const vr = new RoleSelectMenuBuilder().setCustomId('sec:vs:vrole').setPlaceholder('Verified role (given after passing)').setMinValues(0).setMaxValues(1); if (s.verifiedRoleId) vr.setDefaultRoles([s.verifiedRoleId]);
    const ur = new RoleSelectMenuBuilder().setCustomId('sec:vs:urole').setPlaceholder('Unverified role (isolates new members)').setMinValues(0).setMaxValues(1); if (s.unverifiedRoleId) ur.setDefaultRoles([s.unverifiedRoleId]);
    const ch = new ChannelSelectMenuBuilder().setCustomId('sec:vs:chan').setPlaceholder('Verification channel').setMinValues(0).setMaxValues(1).setChannelTypes(TEXT_CH); if (s.channelId) ch.setDefaultChannels([s.channelId]);
    return { embeds: [ui.embed({ title: 'Verification', color: ui.SYS_COLOR.verification, description: [notice, 'New members are isolated with the **Unverified** role until they pass the check. **Auto-Configure** creates the roles and channel and hides other channels from Unverified for you (undoable).'].filter(Boolean).join('\n'), fields: [
      { name: 'Status', value: `${ui.status(s.enabled)} ${s.enabled ? 'Enabled' : 'Disabled'}`, inline: true }, { name: 'Mode', value: s.mode === 'button' ? 'Button' : s.mode === 'captcha' ? 'Text CAPTCHA (code)' : 'Question', inline: true }, { name: 'Timeout', value: `${s.timeoutMinutes} min`, inline: true },
      { name: 'Roles', value: `Verified: ${s.verifiedRoleId ? `<@&${s.verifiedRoleId}>` : '—'}\nUnverified: ${s.unverifiedRoleId ? `<@&${s.unverifiedRoleId}>` : '—'}`, inline: true }, { name: 'Channel', value: s.channelId ? `<#${s.channelId}>` : '—', inline: true }, { name: 'Checks', value: `Min account age: ${s.minAccountAgeDays}d • Suspicious accounts: ${s.blockSuspicious ? 'blocked' : 'allowed'}\nAttempts: ${s.maxAttempts} • On fail: ${s.failAction === 'kick' ? 'kick' : 'nothing'}`, inline: false },
      { name: prob.length ? `${C.EMOJI.warn} Setup problems` : `${C.EMOJI.ok} Setup`, value: prob.length ? prob.map(x => `• ${x}`).join('\n') : 'Complete — post the panel and enable verification.' }, { name: 'Last modified', value: s._meta.updatedAt ? `${ui.mention(s._meta.updatedBy)} ${ui.ts(s._meta.updatedAt)}` : 'Never' }] })], components: [
      row(btn('sec:vs:tog', s.enabled ? 'Disable' : 'Enable', s.enabled ? B.Danger : B.Success, { disabled: !s.enabled && prob.length > 0 }), btn('sec:vs:mode', `Mode: ${s.mode}`, B.Primary), btn('sec:vs:auto', 'Auto-Configure', B.Primary), btn('sec:vs:post', 'Post Panel'), btn('sec:vs:undo', 'Undo Auto-Setup', B.Secondary)),
      row(btn('sec:vs:msgs', 'Messages & Question'), btn('sec:vs:lim', 'Limits'), btn('sec:dash:go:home', 'Back')), row(vr), row(ur), row(ch)] };
  }
  trustedScreen(guild, scope = 'antinuke', notice) {
    const list = this.store.wlList(guild.id, scope); const scopes = ['antinuke', 'automod', 'raid', 'verification', 'other'];
    const u = new UserSelectMenuBuilder().setCustomId(`sec:tu:addu:${scope}`).setPlaceholder(`Add trusted users to “${scope}”`).setMinValues(1).setMaxValues(10);
    const r = new RoleSelectMenuBuilder().setCustomId(`sec:tu:addr:${scope}`).setPlaceholder(`Add trusted roles to “${scope}”`).setMinValues(1).setMaxValues(10);
    const comps = [row(strSel('sec:tu:scope', 'Choose the module scope', scopes.map(x => ({ label: x, value: x, default: x === scope })))), row(u), row(r)];
    if (list.length) comps.push(row(strSel(`sec:tu:rm:${scope}`, 'Remove an entry…', list.slice(0, 25).map(e => ({ label: `${e.targetType} ${e.targetId}`, value: `${e.targetType}:${e.targetId}`, description: e.expiresAt ? `expires ${new Date(e.expiresAt).toISOString().slice(0, 16)} UTC` : 'permanent' })))));
    comps.push(row(btn('sec:dash:go:home', 'Back')));
    return { embeds: [ui.embed({ title: 'Trusted Users', description: [notice, `Scope **${scope}**. Trust is **per module** — there is no universal bypass. The server owner is always exempt. Use \`/security whitelist add … duration:\` for temporary entries.`].filter(Boolean).join('\n'), fields: [{ name: `Trusted for ${scope} (${list.length})`, value: list.slice(0, 20).map(e => `${e.targetType === 'user' ? `<@${e.targetId}>` : `<@&${e.targetId}>`}${e.expiresAt ? ` ⏳ ${ui.ts(e.expiresAt)}` : ''}${e.addedBy ? ` — by <@${e.addedBy}>` : ''}`).join('\n') || 'Nobody (owner only)' }] })], components: comps };
  }
  lockdownScreen(guild, level, notice) {
    const g = guild.id; const s = this.store.getSetting(g, 'lockdown'); level = level || s.level || 1; const ch = this.sec.lockdown.changes(g);
    return { embeds: [ui.embed({ title: 'Emergency Lockdown', color: ui.SYS_COLOR.lockdown, description: [notice, s.active ? `${C.EMOJI.lock} **Lockdown ACTIVE — level ${s.level}** since ${ui.ts(s.startedAt)}${s.reason ? `\nReason: ${ui.clip(s.reason, 200)}` : ''}` : `${C.EMOJI.off} No lockdown active.`, '', `**Selected: ${LEVELS[level].name}**\n${LEVELS[level].desc}`, '', 'Every change is journaled; **Disable** restores only what the lockdown changed and leaves anything someone else edited since.'].filter(Boolean).join('\n'), fields: [{ name: 'Journal', value: ch.id ? `\`${ch.id}\` • ${ch.list.length} change(s), ${ch.list.filter(c => !c.restoredAt).length} active` : 'No lockdown recorded yet', inline: true }, { name: 'Config', value: `Slowmode ${s.slowmodeSec}s • ${s.restrictChannels.length || 'auto'} lock channel(s) • tighten Antinuke: ${s.tightenThresholds ? 'yes' : 'no'}`, inline: true }] })], components: [
      row(strSel('sec:ld:lvl', 'Lockdown level', [1, 2, 3].map(l => ({ label: LEVELS[l].name, value: String(l), description: ui.clip(LEVELS[l].desc, 100), default: l === level })))),
      row(btn(`sec:ld:on:${level}`, s.active && s.level >= level ? 'Already Active' : 'Enable Lockdown', B.Danger, { disabled: s.active && s.level >= level }), btn('sec:ld:off', 'Disable Lockdown', B.Success, { disabled: !s.active }), btn('sec:ld:cfg', 'Configure Lockdown', B.Primary), btn('sec:ld:chg:0', 'View Changes'), btn('sec:dash:go:home', 'Back'))] };
  }
  lockdownConfig(guild, view = 'perms', notice) {
    const s = this.store.getSetting(guild.id, 'lockdown'); const mk = (id, ph, B2, def, types) => { const m = new B2().setCustomId(id).setPlaceholder(ph).setMinValues(0).setMaxValues(25); if (def?.length) { if (types === 'ch') m.setDefaultChannels(def.slice(0, 25)); else m.setDefaultRoles(def.slice(0, 5)); } return m; };
    const rc = mk('sec:ld:rch', 'Channels locked at Level 2 (empty = all text channels @everyone can use)', ChannelSelectMenuBuilder, s.restrictChannels, 'ch').setChannelTypes([...TEXT_CH, CT.GuildForum]);
    const sc = mk('sec:ld:sch', 'Channels slowed at Level 1 (empty = first 50 text channels)', ChannelSelectMenuBuilder, s.slowmodeChannels, 'ch').setChannelTypes(TEXT_CH);
    const nr = new RoleSelectMenuBuilder().setCustomId('sec:ld:nroles').setPlaceholder('Roles to alert when a lockdown starts').setMinValues(0).setMaxValues(5); if (s.notifyRoleIds.length) nr.setDefaultRoles(s.notifyRoleIds);
    const emerg = view === 'emerg'; const cur = emerg ? s.emergencyPerms : s.restrictedPerms;
    const ps = strSel(`sec:ld:perms:${view}`, emerg ? 'Permissions stripped at Level 3' : 'Permissions removed at Level 1', C.DANGEROUS_PERMS.map(([k, l]) => ({ label: l, value: k, default: cur.includes(k) })), { min: 0, max: C.DANGEROUS_PERMS.length });
    return { embeds: [ui.embed({ title: 'Lockdown — Configuration', color: ui.SYS_COLOR.lockdown, description: [notice, 'Trusted roles (`/security whitelist`, scope *antinuke*) are never stripped. Roles above the bot cannot be edited.'].filter(Boolean).join('\n'), fields: [{ name: 'Level 1 removes', value: s.restrictedPerms.join(', ') || '—' }, { name: 'Level 3 strips', value: s.emergencyPerms.join(', ') || '—' }, { name: 'Numbers', value: `Slowmode ${s.slowmodeSec}s • auto-expire ${s.autoExpireMinutes ? `${s.autoExpireMinutes} min` : 'never'} • tighten Antinuke thresholds: ${s.tightenThresholds ? 'yes' : 'no'}` }] })], components: [row(rc), row(sc), row(nr), row(ps), row(btn('sec:ld:num', 'Numbers', B.Primary), btn(`sec:ld:cfg:${emerg ? 'perms' : 'emerg'}`, emerg ? 'Edit Level 1 perms' : 'Edit Level 3 perms'), btn('sec:ld:tight', `Tighten Antinuke: ${s.tightenThresholds ? 'Yes' : 'No'}`), btn('sec:ld:back', 'Back'))] };
  }

  // ------------------------------------------------------------------ incident / case rendering
  incidentList(guild, o = {}) {
    const page = o.page || 0; const list = this.store.listIncidents(guild.id, { system: o.system, userId: o.userId, limit: 8, offset: page * 8, includeTests: o.tests });
    const total = this.store.countIncidents(guild.id, { system: o.system });
    const emb = ui.embed({ title: o.title || 'Security Incidents', description: list.map(x => `\`#${x.caseNo}\` ${ui.ts(x.detectedAt)} **${ui.labelOf(x.system, x.eventId)}** — ${x.actorId ? ui.mention(x.actorId) : 'unattributed'}${x.executedPunishment ? ` → ${ui.plabel(x.executedPunishment)}${x.success === false ? ' ⚠️' : ''}` : ''}${x.reviewed ? ' ✅' : ''}${x.testMode ? ' 🧪' : ''}`).join('\n') || 'No incidents recorded.', footer: `Page ${page + 1}/${Math.max(1, Math.ceil(total / 8))} • ${total} total` });
    const key = `${o.system || 'all'}`; const comps = [];
    if (list.length) comps.push(row(strSel(`sec:lg:view`, 'Open an incident…', list.map(x => ({ label: `#${x.caseNo} ${ui.labelOf(x.system, x.eventId)}`, value: String(x.caseNo), description: `${x.actorTag || x.actorId || 'unattributed'}` })))));
    comps.push(row(btn(`sec:lg:page:${key}:${page - 1}`, 'Previous', B.Secondary, { disabled: page === 0 }), btn(`sec:lg:page:${key}:${page + 1}`, 'Next', B.Secondary, { disabled: (page + 1) * 8 >= total }), btn('sec:dash:go:home', 'Dashboard')));
    return { embeds: [emb], components: comps };
  }
  logsScreen(guild, system) {
    const cats = [['all', 'All'], ['antinuke', 'Antinuke'], ['automod', 'Automod'], ['raid', 'Raid'], ['verification', 'Verification'], ['lockdown', 'Lockdown']];
    const p = this.incidentList(guild, { system: system === 'all' ? undefined : system, title: `Security Logs — ${cats.find(c => c[0] === system)?.[1] || 'All'}` });
    p.components.unshift(row(strSel('sec:lg:cat', 'Log category', cats.map(([v, l]) => ({ label: l, value: v, default: v === system })))));
    return p;
  }
  async incidentView(guild, caseNo, mode = 'view') {
    const inc = this.store.getIncident(guild.id, caseNo); if (!inc) return { embeds: [ui.errEmbed('Incident not found', `No incident #${caseNo} in this server.`)], components: [] };
    if (mode === 'evid') return { embeds: [ui.embed({ title: `Evidence — Incident #${inc.caseNo}`, fields: [{ name: 'Evidence', value: '```json\n' + ui.clip(JSON.stringify(inc.evidence, null, 1), 900) + '\n```' }, { name: 'Audit-log correlation', value: '```json\n' + ui.clip(JSON.stringify(inc.audit, null, 1), 500) + '\n```' }, { name: 'Whitelisted?', value: inc.whitelisted ? 'Yes' : 'No', inline: true }, { name: 'Reviewed by admin?', value: inc.reviewed ? `Yes — ${ui.mention(inc.reviewedBy)} ${ui.ts(inc.reviewedAt)}` : 'Not yet', inline: true }] })], components: [ui.incidentButtons(inc.caseNo, inc.reviewed)] };
    if (mode === 'user') {
      if (!inc.actorId) return { embeds: [ui.warnEmbed('No user', 'This incident could not be attributed to a user.')], components: [] };
      const m = guild.members.cache.get(inc.actorId) || await guild.members.fetch(inc.actorId).catch(() => null); const hist = this.store.listIncidents(guild.id, { userId: inc.actorId, limit: 5 });
      return { embeds: [ui.embed({ title: `User — ${inc.actorTag || inc.actorId}`, thumb: inc.actorAvatar || undefined, fields: [{ name: 'Account', value: `${ui.mention(inc.actorId)} \`${inc.actorId}\`\n${m ? `Joined ${ui.ts(m.joinedTimestamp)}` : 'Not in server'}\nCreated ${ui.ts(m?.user?.createdTimestamp)}`, inline: true }, { name: 'Standing', value: `Risk score: **${this.store.getRisk(guild.id, inc.actorId).toFixed(1)}** (signal only)\nTrusted: ${['antinuke', 'automod', 'raid', 'verification', 'other'].filter(s => this.store.wlMatch(guild.id, inc.actorId, this.sec.core.roleIds(m), s)).join(', ') || 'no'}`, inline: true }, { name: 'Recent incidents', value: hist.map(x => `\`#${x.caseNo}\` ${ui.labelOf(x.system, x.eventId)} ${ui.ts(x.detectedAt)}`).join('\n') || '—' }] })], components: [ui.incidentButtons(inc.caseNo, inc.reviewed)] };
    }
    return { embeds: [ui.incidentEmbed(inc)], components: [ui.incidentButtons(inc.caseNo, inc.reviewed), ...(inc.executedPunishment && inc.success && !inc.testMode && inc.evidence?.removedRoles?.length ? [row(btn(`sec:inc:release:${inc.caseNo}`, 'Restore Removed Roles', B.Danger))] : [])] };
  }
  exportCase(guild, caseNo) { const inc = this.store.getIncident(guild.id, caseNo); if (!inc) return null; return new AttachmentBuilder(Buffer.from(JSON.stringify({ exportedAt: new Date().toISOString(), guildId: guild.id, incident: inc, riskScoreNow: inc.actorId ? this.store.getRisk(guild.id, inc.actorId) : null }, null, 2)), { name: `aunxz-case-${inc.caseNo}.json` }); }
  timelineScreen(guild, page = 0, userId) {
    const rows = this.store.listTimeline(guild.id, { limit: 12, offset: page * 12, userId }); const icon = { incident: '🚨', config: '⚙️', lockdown: '🔒', raid: '⚔️', verification: '✅', recovery: '♻️' };
    return { embeds: [ui.embed({ title: `Activity Timeline${userId ? ` — <@${userId}>` : ''}`, description: rows.map(r => `${icon[r.kind] || '•'} ${ui.ts(r.ts, 'f')} — ${ui.clip(r.summary, 160)}${r.actorId ? ` (<@${r.actorId}>)` : ''}`).join('\n') || 'No events recorded yet.', footer: `Page ${page + 1}` })], components: [row(btn(`sec:tl:${page - 1}:${userId || '-'}`, 'Newer', B.Secondary, { disabled: page === 0 }), btn(`sec:tl:${page + 1}:${userId || '-'}`, 'Older', B.Secondary, { disabled: rows.length < 12 }), btn('sec:dash:go:home', 'Dashboard'))] };
  }
  statsScreen(guild, key = '7d') {
    const s = this.sec.tools.stats(guild, key); const max = Math.max(1, ...Object.values(s.bySystem));
    const top = s.top.map(t => `${ui.bar(t.n, s.top[0].n, 8)} ${ui.labelOf(t.system, t.eventId)} — **${t.n}**`).join('\n') || 'No triggers in this period.';
    return { embeds: [ui.embed({ title: `Statistics — ${s.label}`, fields: [
      { name: 'Threats detected', value: `**${s.threats}**`, inline: true }, { name: 'Punishments', value: `**${s.punishments}**`, inline: true }, { name: 'Unauthorized actions', value: `**${s.unauthorized}**`, inline: true },
      { name: 'Spam messages deleted', value: `**${s.spamDeleted}**`, inline: true }, { name: 'Suspicious links blocked', value: `**${s.linksBlocked}**`, inline: true }, { name: 'Raids detected', value: `**${s.raids}**`, inline: true },
      { name: 'Members verified', value: `**${s.verified}** (${s.verifyFailed} failed)`, inline: true }, { name: 'Lockdowns / recoveries', value: `**${s.lockdowns}** / **${s.recovered}**`, inline: true }, { name: 'Modules enabled', value: `AN ${s.modules.antinuke} • AM ${s.modules.automod} • RD ${s.modules.raid}`, inline: true },
      { name: `Threat activity (${s.unit}ly)`, value: `\`${ui.spark(s.series)}\`` }, { name: 'By system', value: Object.entries(s.bySystem).map(([k, v]) => `\`${k.padEnd(12)}\` ${ui.bar(v, max, 10)} ${v}`).join('\n') }, { name: 'Most triggered protections', value: top },
      { name: 'Recent incidents', value: s.recent.map(x => `\`#${x.caseNo}\` ${ui.labelOf(x.system, x.eventId)} ${ui.ts(x.detectedAt)}`).join('\n') || '—' }] })], components: [row(...Object.entries(RANGES).map(([k, r]) => btn(`sec:st:${k}`, r.label, k === key ? B.Primary : B.Secondary)), btn('sec:dash:go:home', 'Back'))] };
  }
  healthScreen(guild) {
    const h = this.sec.tools.health(guild, this.sec.client); const icon = { ok: C.EMOJI.ok, warn: C.EMOJI.warn, fail: C.EMOJI.no };
    const lines = h.checks.map(c => `${icon[c.status]} **${c.title}** — ${ui.clip(c.detail, 150)}${c.status !== 'ok' && c.fix ? `\n   ↳ *${ui.clip(c.fix, 120)}*` : ''}`);
    const body = []; let acc = 0; for (const l of lines) { if (acc + l.length > 3500) { body.push('…more checks omitted'); break; } body.push(l); acc += l.length; }
    return { embeds: [ui.embed({ title: `Health Check — ${h.score}%`, description: body.join('\n'), color: h.score >= 80 ? C.BRAND.ok : h.score >= 50 ? C.BRAND.warn : C.BRAND.bad })], components: [row(btn('sec:hl:go', 'Re-check', B.Primary), btn('sec:dash:go:home', 'Dashboard'))] };
  }
  presetsScreen(guild, notice) {
    return { embeds: [ui.embed({ title: 'Security Presets', description: [notice, 'Pick a preset to **preview** exactly what changes. Nothing is applied until you confirm, an automatic backup is taken first, and everything stays customisable afterwards.', '', ...Object.values(C.PRESETS).map(p => `**${p.label}** — ${p.desc}`)].filter(Boolean).join('\n') })], components: [row(strSel('sec:ps:pick', 'Choose a preset to preview…', Object.entries(C.PRESETS).map(([k, p]) => ({ label: p.label, value: k, description: ui.clip(p.desc, 100) })))), row(btn('sec:dash:go:home', 'Back'))] };
  }
  recoveryScreen(guild, notice) {
    const list = this.sec.tools.listRecoverable(guild);
    return { embeds: [ui.embed({ title: 'Automatic Recovery', description: [notice, list.length ? list.map(r => `\`${r.id}\` ${r.kind === 'role' ? '🎭' : '📁'} **${r.name}** — deleted ${ui.ts(r.deletedAt)}${r.actorId ? ` by <@${r.actorId}>` : ''}`).join('\n') : 'No deleted channels or roles have been snapshotted.', '', 'Recovery recreates the channel/role with its saved settings. Message history, role membership and overwrites that referenced a deleted role cannot be restored by Discord.'].filter(Boolean).join('\n') })], components: list.length ? [row(strSel('sec:rc:pick', 'Recreate…', list.slice(0, 25).map(r => ({ label: `${r.kind}: ${r.name}`, value: String(r.id), description: `deleted ${new Date(r.deletedAt).toISOString().slice(0, 16)} UTC` }))))] : [] };
  }
  confirm(title, text, yesId, noId, yesLabel = 'Confirm') { return { embeds: [ui.warnEmbed(title, text)], components: [row(btn(yesId, yesLabel, B.Danger), btn(noId, 'Cancel', B.Secondary))] }; }
}

module.exports = { Panels, SYS, PAGE, row, btn, strSel, modal, csv, ids, num, catKeys };
