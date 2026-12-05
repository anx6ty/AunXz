'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os'); const fs = require('node:fs'); const path = require('node:path');
const Database = require('better-sqlite3');
const { Collection, PermissionsBitField, PermissionFlagsBits: PF, ChannelType: CT, AuditLogEvent: AL } = require('discord.js');
const { makeEnv, makeGuild, addMember, makeRole, makeChannel, logChannel, acts, PF: _PF } = require('./_securityMock');
const C = require('../security/catalog');
const { Store, ConfigError, MIGRATIONS } = require('../security/store');

function setup(o = {}) {
  const env = makeEnv(o); const g = makeGuild(env); const log = logChannel(env, g, 'default');
  const atk = addMember(g, '200000000000000001', {}); const { store } = env.sec;
  store.setSetting(g.id, 'antinuke', { enabled: true, dmOwner: false });
  const enable = (id, patch = {}) => store.setModule(g.id, 'antinuke', id, { enabled: true, ...patch }, 'tester');
  return { env, g, log, atk, store, enable, an: env.sec.antinuke, core: env.sec.core };
}
const rolePlain = (g, id, perms = 0n, extra = {}) => ({ id, name: `r${id.slice(-3)}`, guild: g, managed: false, rawPosition: 5, color: 0, hoist: false, mentionable: false, icon: null, permissions: new PermissionsBitField(perms), ...extra });
const chPlain = (g, id, o = {}) => ({ id, name: `c${id.slice(-3)}`, type: CT.GuildText, guild: g, parentId: null, rawPosition: 1, topic: null, nsfw: false, rateLimitPerUser: 0, permissionOverwrites: { cache: new Collection((o.ow || []).map(x => [x.id, { id: x.id, allow: { bitfield: x.allow || 0n }, deny: { bitfield: x.deny || 0n } }])) }, ...o.props });
const idsOf = spec => spec.hits.map(h => h.id);

// ------------------------------------------------------------------ store
test('store: migrations are idempotent and persistence survives a restart', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aunxz-')), 'sec.sqlite');
  let db = new Database(file); let s = new Store(db);
  assert.equal(s.schemaVersion(), MIGRATIONS.length); new Store(db); assert.equal(s.schemaVersion(), MIGRATIONS.length);
  const g = '700000000000000009';
  s.setModule(g, 'antinuke', 'channel_delete', { enabled: true, punishment: 'kick', threshold: 2, windowSec: 12, exemptUsers: ['200000000000000005'] }, '100000000000000002');
  s.setSetting(g, 'antinuke', { enabled: true, timeoutMinutes: 15 }, '100000000000000002'); s.wlAdd(g, 'user', '200000000000000005', 'antinuke', { by: '1'.padEnd(18, '1') });
  db.close(); db = new Database(file); s = new Store(db);
  const m = s.getModule(g, 'antinuke', 'channel_delete');
  assert.deepEqual([m.enabled, m.punishment, m.threshold, m.windowSec, m.exemptUsers, m.updatedBy, m.version], [true, 'kick', 2, 12, ['200000000000000005'], '100000000000000002', 1]);
  assert.equal(s.getSetting(g, 'antinuke').timeoutMinutes, 15); assert.equal(s.wlList(g, 'antinuke').length, 1);
  assert.equal(s.getModule('700000000000000010', 'antinuke', 'channel_delete').enabled, false, 'config is per guild');
});
test('store: validation rejects invalid punishments, numbers, ids and unknown modules', () => {
  const env = makeEnv(); const s = env.sec.store; const g = '700000000000000009';
  assert.throws(() => s.setModule(g, 'antinuke', 'nickname_change', { punishment: 'lockdown' }), ConfigError); // lockdown offered only for severe events
  assert.throws(() => s.setModule(g, 'antinuke', 'channel_delete', { threshold: 0 }), /whole number/);
  assert.throws(() => s.setModule(g, 'antinuke', 'channel_delete', { exemptRoles: ['abc'] }), /valid ID/);
  assert.throws(() => s.setModule(g, 'antinuke', 'nope', { enabled: true }), /Unknown/);
  assert.throws(() => s.setModule(g, 'automod', 'caps', { punishment: 'ban' }), ConfigError); // ban not offered for low-severity filters
  assert.throws(() => s.setSetting(g, 'raid', { autoLockdownLevel: 9 }), ConfigError);
  assert.throws(() => s.setSetting(g, 'raid', { bogus: 1 }), /Unknown setting/);
  assert.throws(() => s.wlAdd(g, 'user', '200000000000000005', 'all'), /universal bypass/);
});
test('store: cache invalidation, whitelist expiry, incident numbering, counters and broken-row safety', () => {
  const env = makeEnv(); const s = env.sec.store; const g = '700000000000000009';
  assert.equal(s.getModule(g, 'antinuke', 'role_delete').enabled, false); s.setModule(g, 'antinuke', 'role_delete', { enabled: true }); assert.equal(s.getModule(g, 'antinuke', 'role_delete').enabled, true);
  s.wlAdd(g, 'user', '200000000000000005', 'automod', { expiresAt: env.clock.t + 1000 });
  assert.ok(s.wlMatch(g, '200000000000000005', [], 'automod')); assert.equal(s.wlMatch(g, '200000000000000005', [], 'antinuke'), null, 'scoped, not universal');
  env.advance(2000); assert.equal(s.wlMatch(g, '200000000000000005', [], 'automod'), null, 'temporary entry expired');
  const a = s.addIncident(g, { system: 'antinuke', eventId: 'x' }); const b = s.addIncident(g, { system: 'antinuke', eventId: 'y' }); assert.equal(b, a + 1);
  assert.equal(s.addIncident('700000000000000010', { system: 'automod', eventId: 'z' }), 1, 'case numbers are per guild');
  s.bump(g, 'automod.deleted', 3); s.bump(g, 'automod.deleted'); assert.equal(s.counters(g, 0)['automod.deleted'], 4);
  env.sec.store.db.prepare("INSERT INTO sec_modules(guildId,system,id,enabled,punishment,settings) VALUES(?,?,?,?,?,?)").run(g, 'antinuke', 'member_ban', 1, 'explode', '{not json'); s.invalidate(g);
  const broken = s.getModule(g, 'antinuke', 'member_ban'); assert.equal(broken.punishment, 'ban', 'falls back to a safe default'); assert.ok(broken.problems.length >= 1);
});

// ------------------------------------------------------------------ every antinuke event has a working detector
test('antinuke: every catalogue event is produced by a gateway handler (table-driven)', () => {
  const { an, g } = setup(); const covered = new Set(); const spec = (name, args) => { const s = an.SPECS[name](args); assert.ok(s, `${name} produced no spec`); return s; };
  const expect = (name, args, want) => { const ids = idsOf(spec(name, args)); for (const w of want) { assert.ok(ids.includes(w), `${name} should emit ${w}, got ${ids}`); covered.add(w); } };
  const U = { id: '300000000000000001', tag: 'victim#0' }; const bot = { id: '300000000000000002', bot: true, tag: 'b#0' };
  expect('guildBanAdd', [{ guild: g, user: U }], ['member_ban', 'mass_ban', 'dangerous_moderation']);
  expect('guildBanRemove', [{ guild: g, user: U }], ['member_unban']);
  expect('guildMemberRemove', [{ guild: g, id: U.id, user: U }], ['member_kick', 'mass_kick']);
  const mem = (o = {}) => ({ id: U.id, guild: g, user: U, partial: false, nickname: null, communicationDisabledUntilTimestamp: null, roles: { cache: new Collection() }, ...o });
  expect('guildMemberUpdate', [mem(), mem({ communicationDisabledUntilTimestamp: Date.now() + 60000 })], ['member_timeout', 'mass_timeout']);
  expect('guildMemberUpdate', [mem({ communicationDisabledUntilTimestamp: Date.now() + 60000 }), mem()], ['timeout_removed']);
  expect('guildMemberUpdate', [mem(), mem({ nickname: 'new' })], ['nickname_change', 'mass_nickname']);
  const admin = rolePlain(g, '400000000000000001', PF.Administrator); const mod = rolePlain(g, '400000000000000002', PF.BanMembers);
  expect('guildMemberUpdate', [mem({ user: bot }), mem({ user: bot, roles: { cache: new Collection([[admin.id, admin]]) } })], ['mass_role_assign', 'role_dangerous_assign', 'role_dangerous_bot', 'bot_admin_granted']);
  expect('guildMemberUpdate', [mem({ roles: { cache: new Collection([[mod.id, mod]]) } }), mem()], ['role_remove', 'mass_role_remove']);
  expect('channelCreate', [chPlain(g, '500000000000000001')], ['channel_create', 'mass_channel_create']);
  expect('channelCreate', [chPlain(g, '500000000000000002', { props: { type: CT.GuildCategory } })], ['category_create']);
  expect('channelDelete', [chPlain(g, '500000000000000003')], ['channel_delete', 'mass_channel_delete']);
  expect('channelDelete', [chPlain(g, '500000000000000004', { props: { type: CT.GuildCategory } })], ['category_delete']);
  const base = chPlain(g, '500000000000000005');
  expect('channelUpdate', [base, { ...base, name: 'renamed' }], ['channel_rename', 'channel_update', 'mass_channel_update']);
  expect('channelUpdate', [base, { ...base, rawPosition: 9 }], ['channel_position']);
  expect('channelUpdate', [base, { ...base, topic: 'x' }], ['channel_settings']);
  const forum = chPlain(g, '500000000000000006', { props: { type: CT.GuildForum, availableTags: [] } });
  expect('channelUpdate', [forum, { ...forum, availableTags: [{ name: 'a' }] }], ['forum_settings']);
  const withEveryone = chPlain(g, '500000000000000007', { ow: [{ id: g.id, deny: PF.SendMessages }] });
  expect('channelUpdate', [base, { ...base, permissionOverwrites: withEveryone.permissionOverwrites }], ['channel_permissions', 'channel_overwrites']);
  const cat = chPlain(g, '500000000000000008', { props: { type: CT.GuildCategory } });
  expect('channelUpdate', [cat, { ...cat, permissionOverwrites: withEveryone.permissionOverwrites }], ['category_permissions']);
  const th = { id: '510000000000000001', name: 't', guild: g, parentId: base.id, locked: false, archived: false, rateLimitPerUser: 0, autoArchiveDuration: 60 };
  expect('threadCreate', [th, true], ['thread_create', 'mass_thread_create']); expect('threadDelete', [th], ['thread_delete']); expect('threadUpdate', [th, { ...th, locked: true }], ['thread_settings']);
  expect('roleCreate', [rolePlain(g, '400000000000000010', PF.Administrator)], ['role_create', 'mass_role_create', 'role_admin_grant', 'role_dangerous_grant']);
  expect('roleDelete', [rolePlain(g, '400000000000000011')], ['role_delete', 'mass_role_delete']);
  const r0 = rolePlain(g, '400000000000000012', 0n); const r1 = (o) => ({ ...r0, ...o });
  expect('roleUpdate', [r0, r1({ name: 'renamed' })], ['role_rename', 'role_update', 'mass_role_update']);
  expect('roleUpdate', [r0, r1({ permissions: new PermissionsBitField(PF.ManageRoles) })], ['role_permissions', 'role_dangerous_grant']);
  expect('roleUpdate', [r0, r1({ permissions: new PermissionsBitField(PF.Administrator) })], ['role_admin_grant']);
  const adminR = rolePlain(g, '400000000000000013', PF.Administrator);
  expect('roleUpdate', [adminR, { ...adminR, color: 5 }], ['admin_role_modified']);
  expect('roleUpdate', [r0, r1({ rawPosition: 9 })], ['role_hierarchy']);
  // webhooks / integrations: hits come from the matched audit entry
  const wh = an.SPECS.webhooksUpdate([{ guild: g, id: '500000000000000009', name: 'x' }]);
  const whEntry = (action, changes = []) => ({ action, targetId: 'W1', target: { name: 'hook' }, changes });
  for (const [a, ch, want] of [[AL.WebhookCreate, [], ['webhook_create', 'mass_webhook_create']], [AL.WebhookDelete, [], ['webhook_delete']], [AL.WebhookUpdate, [{ key: 'name' }], ['webhook_update', 'webhook_rename']], [AL.WebhookUpdate, [{ key: 'channel_id' }], ['webhook_channel']]]) { const ids = wh.fromEntry(whEntry(a, ch)).map(h => h.id); for (const w of want) { assert.ok(ids.includes(w), `webhook ${w}`); covered.add(w); } }
  const ig = an.SPECS.guildIntegrationsUpdate([g]); for (const [a, w] of [[AL.IntegrationCreate, 'integration_create'], [AL.IntegrationUpdate, 'integration_update'], [AL.IntegrationDelete, 'integration_delete']]) { assert.deepEqual(ig.fromEntry({ action: a, targetId: 'I' }).map(h => h.id), [w]); covered.add(w); }
  expect('applicationCommandPermissionsUpdate', [{ guildId: g.id, applicationId: 'A1' }], ['app_permissions']);
  // guild settings
  const gu = (o = {}) => ({ id: g.id, name: 'n', icon: 'i', banner: 'b', description: 'd', verificationLevel: 0, defaultMessageNotifications: 0, explicitContentFilter: 0, mfaLevel: 0, vanityURLCode: null, widgetEnabled: false, widgetChannelId: null, systemChannelId: null, systemChannelFlags: { bitfield: 0 }, rulesChannelId: null, publicUpdatesChannelId: null, features: [], ...o });
  for (const [patch, want] of [[{ name: 'x' }, 'guild_name'], [{ icon: 'z' }, 'guild_icon'], [{ banner: 'z' }, 'guild_banner'], [{ description: 'z' }, 'guild_description'], [{ verificationLevel: 3 }, 'guild_verification'], [{ defaultMessageNotifications: 1 }, 'guild_notifications'], [{ explicitContentFilter: 2 }, 'guild_moderation'], [{ mfaLevel: 1 }, 'guild_security'], [{ vanityURLCode: 'abc' }, 'guild_vanity'], [{ widgetEnabled: true }, 'guild_widget'], [{ systemChannelId: '1'.repeat(18) }, 'guild_system_channel'], [{ rulesChannelId: '1'.repeat(18) }, 'guild_community'], [{ features: ['COMMUNITY'] }, 'guild_features']]) expect('guildUpdate', [gu(), gu(patch)], [want, 'mass_config']);
  expect('guildUpdate', [gu(), gu({ vanityURLCode: 'abc' })], ['vanity_unauthorized']);
  const inv = { guild: g, code: 'abc', maxAge: 0, maxUses: 0, inviterId: '200000000000000001', inviter: { id: '200000000000000001' } };
  expect('inviteCreate', [inv], ['invite_create', 'mass_invite_create', 'invite_spam', 'invite_suspicious']); expect('inviteDelete', [inv], ['invite_delete']);
  expect('guildMemberAdd', [{ guild: g, id: bot.id, user: bot, permissions: new PermissionsBitField(PF.Administrator) }], ['bot_added', 'bot_added_admin', 'integration_suspicious']);
  const asset = { id: '520000000000000001', name: 'e', guild: g };
  expect('emojiCreate', [asset], ['emoji_create', 'mass_emoji_create']); expect('emojiDelete', [asset], ['emoji_delete', 'mass_emoji_delete']); expect('emojiUpdate', [asset, { ...asset, name: 'f' }], ['emoji_update']);
  expect('stickerCreate', [asset], ['sticker_create', 'mass_sticker_change']); expect('stickerDelete', [asset], ['sticker_delete']); expect('stickerUpdate', [asset, { ...asset, name: 'f' }], ['sticker_update']);
  expect('guildScheduledEventCreate', [asset], ['event_create']); expect('guildScheduledEventDelete', [asset], ['event_delete']); expect('guildScheduledEventUpdate', [asset, { ...asset, name: 'f' }], ['event_update']);
  expect('stageInstanceCreate', [asset], ['stage_config']);
  expect('voiceStateUpdate', [{ guild: g, id: U.id, channelId: 'V1' }, { guild: g, id: U.id, channelId: null }], ['voice_disconnect']);
  expect('voiceStateUpdate', [{ guild: g, id: U.id, channelId: 'V1' }, { guild: g, id: U.id, channelId: 'V2' }], ['voice_move']);
  const emitted = new Set([...covered, 'webhook_unauthorized_use', 'webhook_suspicious']); // the last two come from messageCreate (tested below)
  const missing = C.ANTINUKE.filter(e => e.cat !== 'smart' && !emitted.has(e.id)).map(e => e.id);
  assert.deepEqual(missing, [], 'events without a detector');
});

// ------------------------------------------------------------------ pipeline: thresholds, correlation, exemptions
const chDelete = (t, id, name = 'c') => ({ id, name, type: CT.GuildText, guild: t.g, parentId: null, permissionOverwrites: { cache: new Collection() }, rawPosition: 1 });
test('antinuke: threshold detection — 3 role deletions in 15s bans, fewer or slower does not', async () => {
  const t = setup(); t.enable('mass_role_delete', { threshold: 3, windowSec: 15, punishment: 'ban' });
  const del = async n => { const id = `40000000000000010${n}`; t.g.audit(AL.RoleDelete, t.atk.id, id); return t.an.dispatch('roleDelete', [rolePlain(t.g, id)]); };
  await del(1); await del(2); assert.equal(acts(t.g, 'ban').length, 0);
  t.env.advance(16000); await del(3); assert.equal(acts(t.g, 'ban').length, 0, 'window expired, counter restarted');
  await del(4); const r = await del(5);
  assert.equal(acts(t.g, 'ban').length, 1); assert.equal(acts(t.g, 'ban')[0].id, t.atk.id);
  const inc = t.store.listIncidents(t.g.id)[0];
  assert.equal(inc.eventId, 'mass_role_delete'); assert.equal(inc.actorId, t.atk.id); assert.deepEqual([inc.threshold.count, inc.threshold.limit, inc.threshold.windowSec], [3, 3, 15]);
  assert.equal(inc.configuredPunishment, 'ban'); assert.equal(inc.executedPunishment, 'ban'); assert.equal(inc.success, true); assert.equal(inc.audit.status, 'matched'); assert.equal(inc.whitelisted, false); assert.ok(inc.actorAvatar);
  assert.ok(t.log.sent.length >= 1 && t.log.sent[0].components.length === 1, 'alert posted with moderator buttons');
});
test('antinuke: independent thresholds per event + single-event threshold of 1', async () => {
  const t = setup(); t.enable('channel_delete', { threshold: 1, windowSec: 10, punishment: 'kick' });
  t.g.audit(AL.ChannelDelete, t.atk.id, '500000000000000021'); await t.an.dispatch('channelDelete', [chDelete(t, '500000000000000021')]);
  assert.equal(acts(t.g, 'kick').length, 1); assert.equal(acts(t.g, 'ban').length, 0);
});
test('antinuke: owner, bot itself and whitelisted users are never punished', async () => {
  const t = setup(); t.enable('channel_delete', { punishment: 'ban' });
  const del = async (who, id) => { t.env.advance(20000); t.g.audit(AL.ChannelDelete, who, id); return t.an.dispatch('channelDelete', [chDelete(t, id)]); };
  await del(t.g.ownerId, '500000000000000031'); await del(t.env.client.user.id, '500000000000000032');
  t.store.wlAdd(t.g.id, 'user', t.atk.id, 'antinuke', { by: t.g.ownerId }); const r = await del(t.atk.id, '500000000000000033');
  assert.equal(acts(t.g, 'ban').length, 0); assert.equal(t.store.listIncidents(t.g.id).length, 0);
  t.store.wlRemove(t.g.id, 'user', t.atk.id, 'antinuke'); await del(t.atk.id, '500000000000000034'); assert.equal(acts(t.g, 'ban').length, 1, 'protection resumes once trust is removed');
});
test('antinuke: whitelist via role and via module-level exemption; trust is scoped to antinuke', async () => {
  const t = setup(); t.enable('channel_delete', { punishment: 'ban' });
  const staff = makeRole(t.g, '400000000000000099', { name: 'staff', position: 10 }); const m2 = addMember(t.g, '200000000000000002', { roles: [staff.id] });
  t.store.wlAdd(t.g.id, 'role', staff.id, 'antinuke'); t.g.audit(AL.ChannelDelete, m2.id, '500000000000000041'); await t.an.dispatch('channelDelete', [chDelete(t, '500000000000000041')]); assert.equal(acts(t.g, 'ban').length, 0);
  const m3 = addMember(t.g, '200000000000000003', {}); t.store.wlAdd(t.g.id, 'user', m3.id, 'automod'); t.g.audit(AL.ChannelDelete, m3.id, '500000000000000042'); await t.an.dispatch('channelDelete', [chDelete(t, '500000000000000042')]); assert.equal(acts(t.g, 'ban').length, 1, 'automod trust does not exempt from antinuke');
  const m4 = addMember(t.g, '200000000000000004', {}); t.enable('channel_delete', { exemptUsers: [m4.id] }); t.g.audit(AL.ChannelDelete, m4.id, '500000000000000043'); await t.an.dispatch('channelDelete', [chDelete(t, '500000000000000043')]); assert.equal(acts(t.g, 'ban').length, 1);
});
test('antinuke: uncertain audit-log matches never cause punishment', async () => {
  const t = setup(); t.enable('channel_delete', { punishment: 'ban' }); t.enable('member_kick', { punishment: 'ban' });
  await t.an.dispatch('channelDelete', [chDelete(t, '500000000000000051')]); // no audit entry at all
  assert.equal(acts(t.g, 'ban').length, 0); const inc = t.store.listIncidents(t.g.id)[0]; assert.equal(inc.executedPunishment, null); assert.match(inc.reason, /could not be confirmed/); assert.equal(inc.actorId, null);
  t.g.audit(AL.ChannelDelete, t.atk.id, '500000000000000052'); t.g.audit(AL.ChannelDelete, '200000000000000009', '500000000000000052');
  t.env.advance(40000); await t.an.dispatch('channelDelete', [chDelete(t, '500000000000000052')]); assert.equal(acts(t.g, 'ban').length, 0, 'ambiguous executors');
  await t.an.dispatch('guildMemberRemove', [{ guild: t.g, id: '300000000000000077', user: { id: '300000000000000077' } }]); assert.equal(acts(t.g, 'ban').length, 0, 'a leave is not a kick without an audit entry');
  assert.equal(t.store.listIncidents(t.g.id).filter(i => i.eventId === 'member_kick').length, 0);
  // an entry for another target / too old must not match
  t.g.audit(AL.ChannelDelete, t.atk.id, '500000000000000099'); t.env.advance(120000); const res = await t.core.correlate(t.g, { types: [AL.ChannelDelete], targetId: '500000000000000053', since: t.env.clock.t }); assert.equal(res.status, 'none');
});
test('antinuke: audit-log correlation tolerates delays, missing permission, and queue/rate limits', async () => {
  const t = setup(); const real = t.g.fetchAuditLogs; let calls = 0;
  t.g.fetchAuditLogs = async o => { calls++; if (calls < 2) return { entries: new Collection() }; return real(o); };
  t.g.audit(AL.RoleDelete, t.atk.id, '400000000000000061'); const r = await t.core.correlate(t.g, { types: [AL.RoleDelete], targetId: '400000000000000061', since: t.env.clock.t });
  assert.equal(r.status, 'matched'); assert.ok(r.attempts >= 2, 'retried after the entry was not yet visible'); assert.equal(r.executorId, t.atk.id);
  const again = await t.core.correlate(t.g, { types: [AL.RoleDelete], targetId: '400000000000000061', since: t.env.clock.t }); assert.equal(again.status, 'none', 'entries are consumed once');
  const me = t.g.members.me; me.roles.highest.permissions = new PermissionsBitField(0n);
  assert.equal((await t.core.correlate(t.g, { types: [AL.RoleDelete], since: t.env.clock.t })).status, 'no_permission');
  assert.equal(await t.core.limiter.take('x', 2, 1000, 0), true); assert.equal(await t.core.limiter.take('x', 2, 1000, 0), true); assert.equal(await t.core.limiter.take('x', 2, 1000, 0), false, 'per-guild rate limit');
});
test('antinuke: duplicate gateway events are processed once', async () => {
  const t = setup(); t.enable('mass_channel_delete', { threshold: 2, windowSec: 10, punishment: 'ban' });
  t.g.audit(AL.ChannelDelete, t.atk.id, '500000000000000071'); const c = chDelete(t, '500000000000000071');
  await t.an.dispatch('channelDelete', [c]); const dup = await t.an.dispatch('channelDelete', [c]); assert.equal(dup.skipped, 'duplicate_event'); assert.equal(acts(t.g, 'ban').length, 0);
  t.g.audit(AL.ChannelDelete, t.atk.id, '500000000000000072'); await t.an.dispatch('channelDelete', [chDelete(t, '500000000000000072')]); assert.equal(acts(t.g, 'ban').length, 1);
});
test('antinuke: role hierarchy — failure is reported, not hidden', async () => {
  const t = setup(); t.enable('channel_delete', { punishment: 'ban' }); const high = makeRole(t.g, '400000000000000088', { position: 90 }); const m = addMember(t.g, '200000000000000008', { roles: [high.id] });
  t.g.audit(AL.ChannelDelete, m.id, '500000000000000081'); await t.an.dispatch('channelDelete', [chDelete(t, '500000000000000081')]);
  assert.equal(acts(t.g, 'ban').length, 0); const inc = t.store.listIncidents(t.g.id)[0]; assert.equal(inc.success, false); assert.match(inc.evidence.punishDetail, /hierarchy/);
});
test('antinuke: master switch and disabled modules do nothing; recovery snapshot saved on delete', async () => {
  const t = setup(); t.store.setSetting(t.g.id, 'antinuke', { enabled: false }); t.enable('channel_delete', { punishment: 'ban' });
  t.g.audit(AL.ChannelDelete, t.atk.id, '500000000000000091'); assert.equal((await t.an.dispatch('channelDelete', [chDelete(t, '500000000000000091')])).skipped, 'master_off'); assert.equal(acts(t.g, 'ban').length, 0);
  t.store.setSetting(t.g.id, 'antinuke', { enabled: true }); t.env.advance(1000); t.g.audit(AL.ChannelDelete, t.atk.id, '500000000000000092');
  await t.an.dispatch('channelDelete', [chDelete(t, '500000000000000092', 'important')]); const snaps = t.store.listResources(t.g.id); assert.equal(snaps[0].name, 'important');
  const rec = await t.env.sec.tools.recover(t.g, snaps[0].id, t.g.ownerId); assert.ok(rec.ok); assert.equal(acts(t.g, 'channelCreate')[0].name, 'important'); assert.equal((await t.env.sec.tools.recover(t.g, snaps[0].id, 'x')).ok, false, 'cannot restore twice');
});

// ------------------------------------------------------------------ punishments
test('punishments: every type works, is hierarchy-aware, idempotent and test-mode safe', async () => {
  const t = setup(); const g = t.g; const core = t.core; const dang = makeRole(g, '400000000000000070', { name: 'mod', perms: PF.BanMembers, position: 5 }); const q = makeRole(g, '400000000000000071', { name: 'quarantine', position: 2 });
  const mk = id => addMember(g, id, { roles: [dang.id] });
  const w = mk('200000000000000021'); assert.equal((await core.punish(g, w.id, 'warn', { reason: 'r', member: w })).success, true); assert.equal(w.dms.length, 1);
  const to = mk('200000000000000022'); await core.punish(g, to.id, 'timeout', { member: to, settings: { timeoutMinutes: 7 } }); assert.equal(acts(g, 'timeout')[0].ms, 7 * 60000);
  const k = mk('200000000000000023'); assert.equal((await core.punish(g, k.id, 'kick', { member: k })).success, true); assert.equal(acts(g, 'kick').length, 1);
  const b = mk('200000000000000024'); await core.punish(g, b.id, 'ban', { member: b }); const dup = await core.punish(g, b.id, 'ban', { member: b }); assert.equal(dup.duplicate, true); assert.equal(acts(g, 'ban').length, 1, 'idempotent');
  const s = mk('200000000000000025'); const rs = await core.punish(g, s.id, 'strip_roles', { member: s }); assert.deepEqual(rs.removedRoles, [dang.id]);
  const qm = mk('200000000000000026'); const rq = await core.punish(g, qm.id, 'quarantine', { member: qm, settings: { quarantineRoleId: q.id } }); assert.equal(rq.success, true); assert.ok(qm.roles.cache.has(q.id)); assert.ok(!qm.roles.cache.has(dang.id));
  const ld = await core.punish(g, '200000000000000027', 'lockdown', { lockdownLevel: 1, reason: 'x' }); assert.equal(ld.success, true); assert.equal(t.store.getSetting(g.id, 'lockdown').active, true);
  const off = await core.punish(g, g.ownerId, 'ban', {}); assert.equal(off.skipped, 'owner'); assert.equal((await core.punish(g, t.env.client.user.id, 'kick', {})).skipped, 'self');
  const hi = addMember(g, '200000000000000028', { roles: [makeRole(g, '400000000000000072', { position: 99 }).id] }); assert.equal((await core.punish(g, hi.id, 'timeout', { member: hi })).success, false);
  const dr = mk('200000000000000029'); const before = g._actions.length; const sim = await core.punish(g, dr.id, 'ban', { member: dr, dryRun: true }); assert.equal(sim.dryRun, true); assert.equal(g._actions.length, before);
  t.store.setSetting(g.id, 'engine', { testMode: true }); const gl = await core.punish(g, dr.id, 'kick', { member: dr }); assert.equal(gl.dryRun, true, 'global test mode simulates everything');
});
test('antinuke: /security test simulation never punishes but exercises the alert pipeline', async () => {
  const t = setup(); t.enable('channel_delete', { punishment: 'ban' }); const before = t.g._actions.length;
  const res = await t.an.simulate(t.g, 'channel_delete', t.atk.user, t.atk); assert.equal(res.wouldTrigger, true); assert.equal(res.punishment, 'ban'); assert.equal(t.g._actions.length, before);
  const inc = t.store.getIncident(t.g.id, res.caseNo); assert.equal(inc.testMode, true); assert.ok(t.log.sent.length >= 1);
  assert.equal((await t.an.simulate(t.g, 'channel_delete', { id: t.g.ownerId }, t.g.members.cache.get(t.g.ownerId))).wouldTrigger, false);
  assert.equal((await t.an.simulate(t.g, 'role_delete', t.atk.user, t.atk)).wouldTrigger, false, 'disabled module');
  assert.equal(t.store.countIncidents(t.g.id), 0, 'test incidents do not pollute statistics');
});

// ------------------------------------------------------------------ intelligent detection
test('antinuke: suspicious-activity heuristics (multi-destructive, coordinated, compromised trusted account)', async () => {
  const t = setup(); t.enable('sus_multi_destructive', { threshold: 4, windowSec: 30, punishment: 'ban' });
  for (let n = 1; n <= 4; n++) { const id = `5000000000000001${n}0`; t.g.audit(AL.ChannelDelete, t.atk.id, id); await t.an.handle(t.g, { source: 't', hits: [{ id: 'channel_delete', targetId: id }], audit: { types: [AL.ChannelDelete], targetId: id }, since: t.env.clock.t }); }
  assert.equal(acts(t.g, 'ban').length, 1); assert.equal(t.store.listIncidents(t.g.id)[0].eventId, 'sus_multi_destructive');
  const c = setup(); c.enable('sus_coordinated', { threshold: 2, windowSec: 60, punishment: 'kick' }); const a2 = addMember(c.g, '200000000000000044', {});
  for (const who of [c.atk, a2]) for (let n = 0; n < 3; n++) { const id = `5100000000000${who.id.slice(-3)}${n}0`; c.g.audit(AL.RoleDelete, who.id, id); await c.an.handle(c.g, { source: 't', hits: [{ id: 'role_delete', targetId: id }], audit: { types: [AL.RoleDelete], targetId: id }, since: c.env.clock.t }); }
  assert.equal(acts(c.g, 'kick').length, 2, 'both coordinating actors actioned');
  const w = setup(); const dang = makeRole(w.g, '400000000000000090', { perms: PF.ManageGuild, position: 4 }); const trusted = addMember(w.g, '200000000000000055', { roles: [dang.id] });
  w.store.wlAdd(w.g.id, 'user', trusted.id, 'antinuke'); w.enable('sus_trusted_compromise', { threshold: 8, windowSec: 15, punishment: 'strip_roles' });
  for (let n = 0; n < 8; n++) { const id = `5200000000000001${n}0`; w.g.audit(AL.ChannelDelete, trusted.id, id); await w.an.handle(w.g, { source: 't', hits: [{ id: 'channel_delete', targetId: id }], audit: { types: [AL.ChannelDelete], targetId: id }, since: w.env.clock.t }); }
  assert.equal(acts(w.g, 'roleRemove').length, 1, 'trusted account is only stripped after the emergency ceiling'); const inc = w.store.listIncidents(w.g.id)[0]; assert.equal(inc.whitelisted, true);
});
test('antinuke: unauthorized webhook usage is attributed through the webhook owner', async () => {
  const t = setup(); t.enable('webhook_unauthorized_use', { punishment: 'ban' });
  const ch = makeChannel(t.g, { name: 'general' }); ch.fetchWebhooks = async () => new Collection([['W9', { id: 'W9', owner: { id: t.atk.id, tag: 'atk#0' } }]]);
  await t.an.onWebhookMessage({ guild: t.g, webhookId: 'W9', channel: ch, channelId: ch.id, content: 'hi', author: { username: 'hook' }, mentions: { users: new Collection() } });
  assert.equal(acts(t.g, 'ban').length, 1);
});
test('antinuke: listeners attach to every gateway event the engine handles', () => {
  const t = setup(); const names = t.an.attach(t.env.client); for (const n of names) assert.ok(t.env.client.listenerCount(n) >= 1, n);
  assert.ok(names.length >= 28);
});
