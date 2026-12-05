'use strict';
// Mocked Discord objects for functional security tests (real discord.js builders/bitfields, fake gateway + REST).
const { Collection, PermissionsBitField, PermissionFlagsBits: PF, ChannelType: CT, IntentsBitField, GatewayIntentBits } = require('discord.js');
const { EventEmitter } = require('node:events');
const Database = require('better-sqlite3');

const BASIC = PF.ViewChannel | PF.SendMessages | PF.ReadMessageHistory | PF.AddReactions | PF.Connect;
let seq = 1000;
const nid = () => String(++seq + 100000000000000000n.toString().length ? (900000000000000000n + BigInt(++seq)).toString() : '');

function makeEnv(o = {}) {
  const clock = { t: 1_700_000_000_000 };
  const sqlite = new Database(o.file || ':memory:');
  const client = new EventEmitter();
  client.user = { id: '800000000000000001', tag: 'AunXz#0001' };
  client.users = { fetch: async id => ({ id, send: async () => { } }) };
  client.isReady = () => true; client.guilds = { cache: new Collection() };
  client.options = { intents: new IntentsBitField(Object.values(GatewayIntentBits).filter(x => typeof x === 'number')) };
  const sec = require('../security').create({ sqlite, client, now: () => clock.t, sleep: async () => { }, auditDelays: [0, 0], queueGap: 0, legacy: o.legacy || {} });
  sec.core.client = client;
  return { clock, sqlite, client, sec, advance(ms) { clock.t += ms; } };
}
function makeRole(g, id, { name = 'role', perms = 0n, position = 1, managed = false } = {}) {
  const r = { id, name, guild: g, managed, position, rawPosition: position, color: 0, hoist: false, mentionable: false, icon: null, permissions: new PermissionsBitField(perms) };
  r.setPermissions = async p => { r.permissions = new PermissionsBitField(p); g._actions.push({ type: 'rolePerms', id, bits: BigInt(p) }); return r; };
  r.setPosition = async p => { r.position = p; r.rawPosition = p; return r; };
  r.toString = () => `<@&${id}>`; g.roles.cache.set(id, r); return r;
}
function makeChannel(g, { id = nid(), name = 'chan', type = CT.GuildText, parentId = null, rate = 0 } = {}) {
  const ch = { id, name, type, guild: g, parentId, rawPosition: 0, rateLimitPerUser: rate, topic: null, nsfw: false, sent: [], _ow: new Collection() };
  ch.permissionOverwrites = {
    cache: ch._ow,
    edit: async (tid, perms) => {
      let ow = ch._ow.get(tid); let allow = ow ? BigInt(ow.allow.bitfield) : 0n; let deny = ow ? BigInt(ow.deny.bitfield) : 0n;
      for (const [k, v] of Object.entries(perms)) { const b = PF[k]; if (v === true) { allow |= b; deny &= ~b; } else if (v === false) { deny |= b; allow &= ~b; } else { allow &= ~b; deny &= ~b; } }
      ch._ow.set(tid, { id: tid, type: 0, allow: new PermissionsBitField(allow), deny: new PermissionsBitField(deny) }); g._actions.push({ type: 'overwrite', channel: ch.id, tid, perms });
    },
    delete: async tid => { ch._ow.delete(tid); }
  };
  ch.setRateLimitPerUser = async s => { ch.rateLimitPerUser = s; g._actions.push({ type: 'slowmode', channel: ch.id, s }); };
  ch.permissionsFor = role => { const ow = ch._ow.get(g.id); let bits = BASIC; if (ow) bits = (bits & ~BigInt(ow.deny.bitfield)) | BigInt(ow.allow.bitfield); return new PermissionsBitField(bits); };
  ch.send = async p => { const m = { id: nid(), ...p, delete: async () => { } }; ch.sent.push(m); return m; };
  ch.isTextBased = () => type === CT.GuildText || type === CT.GuildAnnouncement;
  ch.fetchWebhooks = async () => new Collection(); ch.messages = { fetch: async () => null };
  g.channels.cache.set(id, ch); return ch;
}
function makeGuild(env, { id = '700000000000000001', ownerId = '100000000000000001', botPos = 50 } = {}) {
  const g = { id, name: 'Test Guild', ownerId, client: env.client, _audit: [], _actions: [], verificationLevel: 0 };
  g.roles = { cache: new Collection(), create: async o => { const r = makeRole(g, nid(), { name: o.name, perms: BigInt(o.permissions || 0n), position: 1 }); g._actions.push({ type: 'roleCreate', id: r.id, name: o.name }); return r; } };
  g.roles.everyone = makeRole(g, id, { name: '@everyone', perms: BASIC, position: 0 });
  g.members = { cache: new Collection(), me: null, fetch: async uid => { const m = g.members.cache.get(uid); if (!m) throw new Error('Unknown Member'); return m; }, ban: async (uid, opts) => { g._actions.push({ type: 'ban', id: uid, via: 'guild', opts }); } };
  g.channels = { cache: new Collection(), fetch: async cid => g.channels.cache.get(cid) || null, create: async o => { const ch = makeChannel(g, { name: o.name, type: o.type, parentId: o.parent }); g._actions.push({ type: 'channelCreate', id: ch.id, name: o.name }); return ch; } };
  let a = 0; g.audit = (action, executorId, targetId, extra = {}) => { const e = { id: `AUD${++a}`, action, createdTimestamp: env.clock.t, executorId, executor: { id: executorId, tag: `u${executorId}`, username: `u${executorId}`, displayAvatarURL: () => 'https://x/a.png' }, targetId, target: { id: targetId, name: extra.targetName }, changes: extra.changes || [], extra: extra.extra }; g._audit.push(e); return e; };
  g.fetchAuditLogs = async ({ type, limit = 50 }) => ({ entries: new Collection(g._audit.filter(e => e.action === type).slice(-limit).reverse().map(e => [e.id, e])) });
  g.invites = { fetch: async () => new Collection() }; g.setVerificationLevel = async l => { g.verificationLevel = l; };
  const botRole = makeRole(g, nid(), { name: 'AunXz', perms: PF.Administrator, position: botPos });
  g.members.me = addMember(g, env.client.user.id, { roles: [botRole.id], bot: true });
  const owner = addMember(g, ownerId, {}); g.fetchOwner = async () => owner;
  env.client.guilds.cache.set(id, g); return g;
}
function addMember(g, id, { roles = [], bot = false, ageDays = 400, joinedMsAgo = 86400000 * 30, nickname = null, username = null, avatar = 'x' } = {}) {
  const now = g.client ? 0 : 0; void now;
  const m = { id, guild: g, nickname, joinedTimestamp: Date.now() - joinedMsAgo, communicationDisabledUntilTimestamp: null, _noPerm: false, premiumSince: null };
  m.user = { id, tag: `${username || 'user' + id.slice(-4)}#0`, username: username || `user${id.slice(-4)}`, globalName: null, bot, avatar, createdTimestamp: Date.now() - ageDays * 86400000, displayAvatarURL: () => 'https://x/a.png', send: async c => { (m.dms ||= []).push(c); } };
  m.displayName = nickname || m.user.username; m.dms = []; m.send = (...a) => m.user.send(...a);
  const cache = new Collection(); cache.set(g.id, g.roles.everyone); for (const r of roles) if (g.roles.cache.get(r)) cache.set(r, g.roles.cache.get(r));
  m.roles = { cache, get highest() { return [...cache.values()].sort((x, y) => y.position - x.position)[0]; }, add: async (rid, reason) => { for (const r of [].concat(rid)) { const role = g.roles.cache.get(r); if (!role) throw new Error('Unknown Role'); cache.set(r, role); g._actions.push({ type: 'roleAdd', id, role: r }); } }, remove: async (rid, reason) => { for (const r of [].concat(rid)) { cache.delete(r); g._actions.push({ type: 'roleRemove', id, role: r }); } } };
  Object.defineProperty(m, 'permissions', { get: () => new PermissionsBitField([...cache.values()].reduce((a, r) => a | BigInt(r.permissions.bitfield), 0n)) });
  const above = () => id !== g.ownerId && !m._noPerm && g.members.me && m.roles.highest.position < g.members.me.roles.highest.position;
  for (const k of ['kickable', 'bannable', 'moderatable', 'manageable']) Object.defineProperty(m, k, { get: above });
  m.timeout = async (ms, reason) => { m.communicationDisabledUntilTimestamp = Date.now() + ms; g._actions.push({ type: 'timeout', id, ms, reason }); };
  m.kick = async reason => { g._actions.push({ type: 'kick', id, reason }); g.members.cache.delete(id); };
  m.ban = async o => { g._actions.push({ type: 'ban', id, via: 'member', opts: o }); g.members.cache.delete(id); };
  g.members.cache.set(id, m); return m;
}
function logChannel(env, g, cat = 'default') { const ch = makeChannel(g, { name: `log-${cat}` }); env.sec.store.setSetting(g.id, 'logs', { channels: { ...env.sec.store.getSetting(g.id, 'logs').channels, [cat]: ch.id } }, null, { silent: true }); return ch; }
const acts = (g, type) => g._actions.filter(a => a.type === type);

// ---- interactions
function makeInteraction(g, user, kind, o = {}) {
  const calls = []; const member = g.members.cache.get(user.id);
  const i = {
    guild: g, guildId: g.id, user: { id: user.id, tag: user.user?.tag || 'x#0', username: user.user?.username || 'x' }, member, memberPermissions: member?.permissions, customId: o.customId, values: o.values || [], calls,
    isMessageComponent: () => kind !== 'modal' && kind !== 'command', isModalSubmit: () => kind === 'modal', isFromMessage: () => kind === 'modal', isChatInputCommand: () => kind === 'command', isAutocomplete: () => false,
    deferred: false, replied: false,
    reply: async p => { i.replied = true; calls.push(['reply', p]); }, update: async p => { i.replied = true; calls.push(['update', p]); }, editReply: async p => { calls.push(['editReply', p]); }, followUp: async p => { calls.push(['followUp', p]); },
    deferReply: async () => { i.deferred = true; calls.push(['deferReply']); }, deferUpdate: async () => { i.deferred = true; calls.push(['deferUpdate']); }, showModal: async m => { calls.push(['showModal', m]); },
    fields: { getTextInputValue: id => { if (!(id in (o.fields || {}))) throw new Error(`no field ${id}`); return o.fields[id]; } },
    commandName: o.commandName, options: o.options
  };
  return i;
}
function cmdOptions(map = {}) {
  return { getSubcommand: () => map.sub, getSubcommandGroup: () => map.group || null, getString: k => map[k] ?? null, getInteger: k => map[k] ?? null, getUser: k => map[k] ?? null, getRole: k => map[k] ?? null, getFocused: () => ({ name: map.focus, value: map.focusValue || '' }) };
}
const lastPayload = i => { const c = [...i.calls].reverse().find(x => x[1]); return c ? c[1] : null; };
const textOf = p => p ? JSON.stringify([p.embeds?.map(e => e.toJSON ? e.toJSON() : e), p.content]) : '';

module.exports = { makeEnv, makeGuild, addMember, makeRole, makeChannel, logChannel, acts, makeInteraction, cmdOptions, lastPayload, textOf, nid, PF, CT, BASIC };
