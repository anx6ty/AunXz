'use strict';
// AunXz Security — shared visual language (embeds, status lines, incident cards, text charts).
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const C = require('./catalog');
const F = require('./filters');

const clip = (s, n = 1000) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const sec = ms => Math.floor(ms / 1000);
const ts = (ms, style = 'R') => (ms ? `<t:${sec(ms)}:${style}>` : '—');
const status = on => (on ? C.EMOJI.on : C.EMOJI.off);
const plabel = p => C.PUNISH_LABEL[p] || p || '—';
const mention = id => (id ? `<@${id}>` : 'Unknown');
const SYS_LABEL = { antinuke: 'Antinuke', automod: 'AutoMod', raid: 'Raid Protection', verification: 'Verification', lockdown: 'Lockdown' };
const SYS_COLOR = { antinuke: 0xe74c3c, automod: 0xf39c12, raid: 0xe67e22, verification: 0x2ecc71, lockdown: 0x992d22 };

function embed({ title, description, color, fields, footer, thumb, timestamp } = {}) {
  const e = new EmbedBuilder().setColor(color ?? C.BRAND.color).setTitle(clip(title ? `${C.EMOJI.shield} ${C.BRAND.title} — ${title}` : `${C.EMOJI.shield} ${C.BRAND.title}`, 250));
  if (description) e.setDescription(clip(description, 3900));
  if (fields?.length) e.addFields(fields.slice(0, 25).map(f => ({ name: clip(f.name, 250), value: clip(f.value || '—', 1024), inline: !!f.inline })));
  e.setFooter({ text: footer ? `${C.BRAND.footer} • ${footer}` : C.BRAND.footer });
  if (thumb) e.setThumbnail(thumb);
  if (timestamp) e.setTimestamp(timestamp === true ? new Date() : timestamp);
  return e;
}
const okEmbed = (t, d) => embed({ title: t, description: `${C.EMOJI.ok} ${d}`, color: C.BRAND.ok });
const errEmbed = (t, d) => embed({ title: t, description: `${C.EMOJI.no} ${d}`, color: C.BRAND.bad });
const warnEmbed = (t, d) => embed({ title: t, description: `${C.EMOJI.warn} ${d}`, color: C.BRAND.warn });

function labelOf(system, id) {
  if (system === 'antinuke') return C.ANTINUKE_BY_ID[id]?.label || id;
  if (system === 'automod') return F.FILTER_BY_ID[id]?.label || id;
  if (system === 'raid') return C.RAID_BY_ID[id]?.label || id;
  return id;
}
function incidentEmbed(inc, o = {}) {
  const t = inc.threshold || {}; const a = inc.audit || {};
  const exec = inc.testMode ? `🧪 Test — would execute **${plabel(inc.configuredPunishment)}**` : inc.executedPunishment ? `${inc.success === false ? C.EMOJI.no : C.EMOJI.ok} **${plabel(inc.executedPunishment)}**${inc.success === false ? ' (failed)' : ''}` : 'None executed';
  const fields = [
    { name: 'Responsible', value: inc.actorId ? `${mention(inc.actorId)} \`${inc.actorId}\`${inc.whitelisted ? '\n⭐ Whitelisted' : ''}` : 'Unknown / not attributable', inline: true },
    { name: 'Action', value: clip(inc.action || labelOf(inc.system, inc.eventId), 200), inline: true },
    { name: 'Target / Resource', value: clip([inc.targetDesc || inc.targetId, inc.resource].filter(Boolean).join('\n') || '—', 300), inline: true },
    { name: 'Detection', value: clip(inc.reason || '—', 400) },
    { name: 'Threshold', value: t.limit ? `${t.count ?? '?'} / ${t.limit} within ${t.windowSec}s` : '—', inline: true },
    { name: 'Punishment', value: `Configured: **${plabel(inc.configuredPunishment)}**\nExecuted: ${exec}`, inline: true },
    { name: 'Audit Log', value: `${a.status || 'n/a'}${a.confidence ? ` (${a.confidence})` : ''}${a.delayMs != null ? ` • ${a.delayMs}ms` : ''}`, inline: true }
  ];
  if (inc.reviewed) fields.push({ name: 'Reviewed', value: `${C.EMOJI.ok} by ${mention(inc.reviewedBy)} ${ts(inc.reviewedAt)}`, inline: true });
  if (inc.risk != null) fields.push({ name: 'Risk score', value: `${Number(inc.risk).toFixed(1)} (signal only)`, inline: true });
  return embed({
    title: `Incident #${inc.caseNo} • ${SYS_LABEL[inc.system] || inc.system}`, description: `**${labelOf(inc.system, inc.eventId)}** ${inc.testMode ? '• 🧪 TEST MODE' : ''}\nDetected ${ts(inc.detectedAt, 'f')}`,
    color: inc.testMode ? C.BRAND.info : (SYS_COLOR[inc.system] || C.BRAND.bad), fields, thumb: inc.actorAvatar || undefined, footer: `Guild ${inc.guildId}`
  });
}
function incidentButtons(caseNo, reviewed = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`sec:inc:view:${caseNo}`).setLabel('View Incident').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`sec:inc:user:${caseNo}`).setLabel('View User').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`sec:inc:evid:${caseNo}`).setLabel('View Evidence').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`sec:inc:rev:${caseNo}`).setLabel(reviewed ? 'Reviewed' : 'Mark Reviewed').setStyle(ButtonStyle.Success).setDisabled(!!reviewed),
    new ButtonBuilder().setCustomId(`sec:inc:export:${caseNo}`).setLabel('Export Case').setStyle(ButtonStyle.Secondary)
  );
}
const BLOCKS = '▁▂▃▄▅▆▇█';
const spark = arr => { const m = Math.max(1, ...arr); return arr.map(n => (n ? BLOCKS[Math.min(7, Math.ceil((n / m) * 7))] : '▁')).join(''); };
const bar = (n, max, w = 12) => { const f = max ? Math.round((n / max) * w) : 0; return '█'.repeat(f) + '░'.repeat(w - f); };
function parseDuration(s) {
  const m = /^(\d+)\s*(m|h|d|w)?$/i.exec(String(s || '').trim()); if (!m) return null;
  return Number(m[1]) * ({ m: 60000, h: 3600000, d: 86400000, w: 604800000 }[(m[2] || 'h').toLowerCase()]);
}

module.exports = { clip, ts, sec, status, plabel, mention, embed, okEmbed, errEmbed, warnEmbed, incidentEmbed, incidentButtons, spark, bar, labelOf, parseDuration, SYS_LABEL, SYS_COLOR };
