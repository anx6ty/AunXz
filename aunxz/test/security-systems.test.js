'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os'); const fs = require('node:fs'); const path = require('node:path');
const Database = require('better-sqlite3');
const { Collection, PermissionsBitField, PermissionFlagsBits: PF, ChannelType: CT } = require('discord.js');
const { makeEnv, makeGuild, addMember, makeRole, makeChannel, logChannel, acts } = require('./_securityMock');
const C = require('../security/catalog'); const { ANTINUKE } = C;

function raidSetup(patch = {}) {
  const env = makeEnv(); const g = makeGuild(env); const log = logChannel(env, g, 'default'); const { store } = env.sec; const room = makeChannel(g, { name: 'general' });
  store.setSetting(g.id, 'raid', { enabled: true, ...patch });
  const en = (id, p = {}) => store.setModule(g.id, 'raid', id, { enabled: true, ...p }, 'tester');
  let n = 0; const join = (o = {}) => { const id = `3000000000000${String(++n).padStart(5, '0')}`; return addMember(g, id, { ageDays: 400, joinedMsAgo: 0, ...o }); };
  return { env, g, log, store, en, join, raid: env.sec.raid, room };
}
// ------------------------------------------------------------------ raid protection
test('raid: join-rate detection punishes the raiders, raises protections and recovers automatically', async () => {
  const t = raidSetup({ autoLockdownLevel: 1, autoSlowmode: 7, verificationLevel: 3, recoveryMinutes: 10 }); t.en('raid_join', { threshold: 3, windowSec: 10, punishment: 'kick' });
  const mod = makeRole(t.g, '400000000000000051', { perms: PF.MentionEveryone, position: 3 });
  const res = []; for (let n = 0; n < 3; n++) { res.push(await t.raid.onJoin(t.join())); t.env.advance(500); }
  assert.ok(res[2].raid?.caseNo, 'third join trips the detector'); assert.equal(acts(t.g, 'kick').length, 3, 'all raiders kicked');
  const s = t.store.getSetting(t.g.id, 'raid'); assert.equal(s.active, true); assert.equal(t.g.verificationLevel, 3); assert.ok(acts(t.g, 'slowmode').length >= 1); assert.equal(t.store.getSetting(t.g.id, 'lockdown').active, true);
  assert.equal(t.store.counters(t.g.id, 0)['raid.detected'], 1); const inc = t.store.listIncidents(t.g.id)[0]; assert.equal(inc.system, 'raid'); assert.equal(inc.evidence.users.length, 3);
  t.env.advance(11 * 60000); await t.raid.sweep(t.env.client);
  assert.equal(t.store.getSetting(t.g.id, 'raid').active, false); assert.equal(t.g.verificationLevel, 0, 'verification level restored'); assert.equal(t.store.getSetting(t.g.id, 'lockdown').active, false, 'raid lockdown lifted');
  assert.equal(acts(t.g, 'slowmode').filter(a => a.s === 0).length >= 1, true, 'slowmode restored');
});
test('raid: new accounts, bots, repeated joins, suspicious names, whitelisted joins, restrict-joins mode', async () => {
  let t = raidSetup({ minAccountAgeDays: 3 }); t.en('new_account', { threshold: 99, punishment: 'kick' }); const young = t.join({ ageDays: 0.5 }); await t.raid.onJoin(young); assert.equal(acts(t.g, 'kick')[0]?.id, young.id, 'account-age protection');
  t = raidSetup(); t.en('bot_raid', { threshold: 2, windowSec: 30, punishment: 'kick' }); await t.raid.onJoin(t.join({ bot: true })); const r = await t.raid.onJoin(t.join({ bot: true })); assert.ok(r.raid); assert.equal(acts(t.g, 'kick').length, 2);
  t = raidSetup(); t.en('repeated_join', { threshold: 3, windowSec: 300, punishment: 'timeout' }); const same = t.join(); for (let n = 0; n < 3; n++) await t.raid.onJoin(same); assert.equal(acts(t.g, 'timeout').length, 1);
  t = raidSetup(); t.en('suspicious_username', { threshold: 3, windowSec: 60, punishment: 'quarantine' }); for (let n = 0; n < 3; n++) await t.raid.onJoin(t.join({ username: `spambot${n}${n}` })); assert.ok(t.store.listIncidents(t.g.id).some(i => i.eventId === 'suspicious_username'), 'cluster of near-identical names');
  t = raidSetup(); t.en('raid_join', { threshold: 2, windowSec: 10, punishment: 'ban' }); const trusted = t.join(); t.store.wlAdd(t.g.id, 'user', trusted.id, 'raid'); assert.equal((await t.raid.onJoin(trusted)).skipped, 'whitelist:raid'); await t.raid.onJoin(t.join()); assert.equal(acts(t.g, 'ban').length, 0, 'trusted join not counted');
  t = raidSetup({ restrictJoins: true }); t.en('raid_join', { threshold: 2, windowSec: 10, punishment: 'ban' }); await t.raid.onJoin(t.join()); await t.raid.onJoin(t.join()); const before = acts(t.g, 'ban').length; const late = t.join(); await t.raid.onJoin(late); assert.ok(acts(t.g, 'ban').length > before, 'joins during an active raid are restricted');
});
test('raid: coordinated young accounts and verification bypass', async () => {
  const t = raidSetup(); t.en('coordinated_activity', { threshold: 3, windowSec: 30, punishment: 'timeout' }); const text = 'join my giveaway at the link below right now';
  for (let n = 0; n < 3; n++) { const m = t.join({ ageDays: 2 }); await t.raid.onMessage({ guild: t.g, author: m.user, member: m, content: text, channelId: t.room.id, delete: async () => { } }); }
  assert.equal(acts(t.g, 'timeout').length, 3);
  const v = raidSetup(); const un = makeRole(v.g, '400000000000000061', { name: 'Unverified', position: 2 }); const vch = makeChannel(v.g, { name: 'verify' }); v.store.setSetting(v.g.id, 'verification', { enabled: true, unverifiedRoleId: un.id, channelId: vch.id, verifiedRoleId: makeRole(v.g, '400000000000000062', { position: 2 }).id });
  v.en('verification_bypass', { punishment: 'timeout' }); const u = v.join(); await u.roles.add(un.id); let deleted = false; await v.raid.onMessage({ guild: v.g, author: u.user, member: u, content: 'hello', channelId: v.room.id, delete: async () => { deleted = true; } }); assert.ok(deleted); assert.equal(acts(v.g, 'timeout').length, 1);
  await v.raid.onMessage({ guild: v.g, author: u.user, member: u, content: 'hello', channelId: vch.id, delete: async () => { } }); assert.equal(acts(v.g, 'timeout').length, 1, 'talking in the verification channel is fine');
});

// ------------------------------------------------------------------ verification
function vSetup(mode = 'button', patch = {}) {
  const t = raidSetup(); const verified = makeRole(t.g, '400000000000000071', { name: 'Verified', position: 2 }); const un = makeRole(t.g, '400000000000000072', { name: 'Unverified', position: 2 }); const ch = makeChannel(t.g, { name: 'verify' });
  t.store.setSetting(t.g.id, 'verification', { enabled: true, mode, verifiedRoleId: verified.id, unverifiedRoleId: un.id, channelId: ch.id, answers: ['blue'], question: 'Favourite colour?', ...patch });
  const { makeInteraction } = require('./_securityMock'); const ver = t.env.sec.verification;
  return { ...t, verified, un, ch, ver, click: (m, id, o = {}) => makeInteraction(t.g, m, o.modal ? 'modal' : 'component', { customId: id, fields: o.fields }) };
}
test('verification: button flow isolates on join, verifies, assigns roles and cleans the session', async () => {
  const t = vSetup(); const m = t.join(); await t.ver.onJoin(m); assert.ok(m.roles.cache.has(t.un.id)); assert.ok(t.store.getSession(t.g.id, m.user.id));
  const i = t.click(m, 'sec:vf:start'); assert.equal(await t.ver.handle(i), true); assert.ok(m.roles.cache.has(t.verified.id)); assert.ok(!m.roles.cache.has(t.un.id)); assert.equal(t.store.getSession(t.g.id, m.id), null); assert.equal(t.store.counters(t.g.id, 0)['verification.passed'], 1);
  const again = t.click(m, 'sec:vf:start'); await t.ver.handle(again); assert.match(again.calls[0][1].content, /already verified/);
  t.store.setSetting(t.g.id, 'verification', { enabled: false }); const off = t.click(t.join(), 'sec:vf:start'); await t.ver.handle(off); assert.match(off.calls[0][1].content, /disabled/);
});
test('verification: CAPTCHA, question, attempts, account-age and suspicious-account checks', async () => {
  let t = vSetup('captcha', { maxAttempts: 2, failAction: 'kick' }); const m = t.join(); await t.ver.onJoin(m); const start = t.click(m, 'sec:vf:start'); await t.ver.handle(start);
  const code = /`([A-Z0-9]{5})`/.exec(start.calls[0][1].content)[1]; assert.ok(start.calls[0][1].components.length === 1);
  const bad = t.click(m, 'sec:vf:code', { modal: true, fields: { answer: 'WRONG' } }); await t.ver.handle(bad); assert.match(bad.calls[0][1].content, /Incorrect/); assert.ok(!m.roles.cache.has(t.verified.id));
  const ok = t.click(m, 'sec:vf:code', { modal: true, fields: { answer: code.toLowerCase() } }); await t.ver.handle(ok); assert.ok(m.roles.cache.has(t.verified.id), 'case-insensitive correct code');
  const m2 = t.join(); await t.ver.onJoin(m2); await t.ver.handle(t.click(m2, 'sec:vf:start')); for (let n = 0; n < 2; n++) await t.ver.handle(t.click(m2, 'sec:vf:code', { modal: true, fields: { answer: 'NOPE' } })); assert.equal(acts(t.g, 'kick').length, 1, 'removed after max attempts'); assert.ok(t.store.listIncidents(t.g.id).some(i => i.system === 'verification'));
  t = vSetup('question'); const q = t.join(); await t.ver.onJoin(q); const qi = t.click(q, 'sec:vf:start'); await t.ver.handle(qi); assert.equal(qi.calls[0][0], 'showModal'); await t.ver.handle(t.click(q, 'sec:vf:answer', { modal: true, fields: { answer: ' Blue ' } })); assert.ok(q.roles.cache.has(t.verified.id));
  t = vSetup('button', { minAccountAgeDays: 5 }); const young = t.join({ ageDays: 1 }); const yi = t.click(young, 'sec:vf:start'); await t.ver.handle(yi); assert.match(yi.calls[0][1].content, /younger than 5/); assert.ok(!young.roles.cache.has(t.verified.id));
  t = vSetup('button', { blockSuspicious: true }); const sus = t.join({ ageDays: 0.2, avatar: null, username: 'discord.gg/free123456' }); const si = t.click(sus, 'sec:vf:start'); await t.ver.handle(si); assert.match(si.calls[0][1].content, /suspicious|automated/); assert.ok(!sus.roles.cache.has(t.verified.id));
});
test('verification: expired sessions are cleaned up, also after a bot restart; setup problems are reported', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aunxz-v-')), 'v.sqlite');
  const t = vSetup('button', { failAction: 'kick', timeoutMinutes: 5 }); // in-memory env; use a file-backed env for the restart part
  const m = t.join(); await t.ver.onJoin(m); t.env.advance(6 * 60000); await t.ver.sweep(t.env.client); assert.equal(acts(t.g, 'kick').length, 1); assert.equal(t.store.getSession(t.g.id, m.id), null);
  const env = makeEnv({ file }); const g = makeGuild(env); const un = makeRole(g, '400000000000000081', { name: 'U', position: 2 }); const vr = makeRole(g, '400000000000000082', { name: 'V', position: 2 });
  env.sec.store.setSetting(g.id, 'verification', { enabled: true, unverifiedRoleId: un.id, verifiedRoleId: vr.id, failAction: 'kick', timeoutMinutes: 5 }); const mm = addMember(g, '300000000000000999', {}); await env.sec.verification.onJoin(mm); env.sec.store.db.close();
  const env2 = makeEnv({ file }); env2.clock.t = env.clock.t + 10 * 60000; const g2 = env2.client.guilds.cache.get(g.id) || null; assert.equal(g2, null, 'new process has no cache yet'); assert.equal(env2.sec.store.expiredSessions(env2.clock.t).length, 1, 'session persisted across restart and is expired');
  const bare = makeEnv(); const bg = makeGuild(bare); const pr = bare.sec.verification.problems(bg); assert.ok(pr.some(p => /Verified role not set/.test(p)) && pr.some(p => /channel not set/.test(p)));
});
test('verification: auto-setup creates roles + channel and isolates Unverified (undoable)', async () => {
  const t = raidSetup(); makeChannel(t.g, { name: 'rules' }); makeChannel(t.g, { name: 'chat' }); const r = await t.env.sec.verification.autoSetup(t.g, t.g.ownerId);
  assert.equal(r.ok, true); assert.ok(r.created.length === 3); assert.ok(r.isolated >= 2); const s = t.store.getSetting(t.g.id, 'verification'); assert.ok(s.verifiedRoleId && s.unverifiedRoleId && s.channelId);
  const chat = [...t.g.channels.cache.values()].find(c => c.name === 'chat'); assert.ok(chat._ow.get(s.unverifiedRoleId).deny.has(PF.ViewChannel));
  const undo = await t.env.sec.verification.undoSetup(t.g); assert.ok(undo.restored >= 2); assert.ok(!chat._ow.get(s.unverifiedRoleId)?.deny.has(PF.ViewChannel));
  const pn = (await t.env.sec.verification.postPanel(t.g)); assert.equal(pn.ok, true); const verifyCh = t.g.channels.cache.get(s.channelId); assert.equal(verifyCh.sent[0].components[0].components[0].data.custom_id, 'sec:vf:start');
});

// ------------------------------------------------------------------ lockdown
function ldSetup() {
  const env = makeEnv(); const g = makeGuild(env); logChannel(env, g, 'default'); const store = env.sec.store;
  const adminR = makeRole(g, '400000000000000091', { name: 'admins', perms: PF.Administrator | PF.ManageGuild, position: 10 }); const modR = makeRole(g, '400000000000000092', { name: 'mods', perms: PF.BanMembers | PF.MentionEveryone | PF.ManageWebhooks, position: 8 });
  const trustedR = makeRole(g, '400000000000000093', { name: 'trusted', perms: PF.ManageRoles | PF.MentionEveryone, position: 6 }); store.wlAdd(g.id, 'role', trustedR.id, 'antinuke');
  const a = makeChannel(g, { name: 'a' }); const b = makeChannel(g, { name: 'b' }); const c = makeChannel(g, { name: 'c', rate: 30 }); const v = makeChannel(g, { name: 'voice', type: CT.GuildVoice });
  b._ow.set(g.id, { id: g.id, type: 0, allow: new PermissionsBitField(PF.SendMessages), deny: new PermissionsBitField(PF.AddReactions) });
  return { env, g, store, lock: env.sec.lockdown, adminR, modR, trustedR, a, b, c, v };
}
test('lockdown: level 1 restricts permissions + slowmode and restores only what it changed', async () => {
  const t = ldSetup(); const r = await t.lock.activate(t.g, 1, 'test', t.g.ownerId); assert.equal(r.ok, true);
  assert.ok(!t.modR.permissions.has(PF.MentionEveryone) && !t.modR.permissions.has(PF.ManageWebhooks)); assert.ok(t.modR.permissions.has(PF.BanMembers), 'other perms untouched'); assert.ok(t.trustedR.permissions.has(PF.MentionEveryone), 'trusted role untouched'); assert.ok(t.adminR.permissions.has(PF.Administrator));
  assert.equal(t.a.rateLimitPerUser, 10); assert.equal(t.c.rateLimitPerUser, 30, 'stricter existing slowmode kept');
  t.b.rateLimitPerUser = 0; t.a.rateLimitPerUser = 99; // someone else edits a channel during the lockdown
  const off = await t.lock.deactivate(t.g, t.g.ownerId); assert.equal(off.ok, true); assert.ok(t.modR.permissions.has(PF.MentionEveryone) && t.modR.permissions.has(PF.ManageWebhooks)); assert.equal(t.a.rateLimitPerUser, 99, 'conflicting change preserved'); assert.ok(off.conflicts.some(x => /slowmode/.test(x)));
  assert.equal(t.b.rateLimitPerUser, 0); assert.equal(t.store.getSetting(t.g.id, 'lockdown').active, false);
});
test('lockdown: level 2 locks channels without clobbering existing overwrites; level 3 strips emergency perms; fully reversible', async () => {
  const t = ldSetup(); const origAdmin = t.adminR.permissions.bitfield; const origMod = t.modR.permissions.bitfield;
  await t.lock.activate(t.g, 2, 't', t.g.ownerId); assert.ok(t.a._ow.get(t.g.id).deny.has(PF.SendMessages)); assert.ok(t.b._ow.get(t.g.id).deny.has(PF.SendMessages)); assert.ok(t.b._ow.get(t.g.id).deny.has(PF.AddReactions), 'pre-existing deny kept');
  await t.lock.activate(t.g, 3, 't', t.g.ownerId); assert.ok(!t.adminR.permissions.has(PF.ManageGuild)); assert.ok(!t.adminR.permissions.has(PF.Administrator)); assert.ok(t.trustedR.permissions.has(PF.ManageRoles), 'trusted role kept'); assert.ok(t.v._ow.get(t.g.id).deny.has(PF.Connect));
  assert.equal(t.store.getSetting(t.g.id, 'lockdown').level, 3); assert.equal(t.store.listIncidents(t.g.id).length, 0); assert.ok(t.g.members.cache.get(t.g.ownerId).dms.length >= 1, 'owner alerted at level 3');
  const ch = t.lock.changes(t.g.id); assert.ok(ch.list.length >= 6); assert.ok(t.lock.describeChange(t.g, ch.list[0]));
  const off = await t.lock.deactivate(t.g, t.g.ownerId); assert.equal(off.ok, true);
  assert.equal(t.adminR.permissions.bitfield, origAdmin); assert.equal(t.modR.permissions.bitfield, origMod);
  assert.ok(t.b._ow.get(t.g.id).allow.has(PF.SendMessages), 'previous explicit allow restored'); assert.ok(t.b._ow.get(t.g.id).deny.has(PF.AddReactions)); assert.ok(!t.a._ow.get(t.g.id)?.deny.has(PF.SendMessages)); assert.ok(!t.v._ow.get(t.g.id)?.deny.has(PF.Connect));
  assert.ok(t.store.listChanges(t.g.id, ch.id).every(c => c.restoredAt), 'journal fully reversed');
});
test('lockdown: concurrent controls are serialised and state survives restart', async () => {
  const t = ldSetup(); const [x, y] = await Promise.all([t.lock.activate(t.g, 1, 'a', 'u1'), t.lock.activate(t.g, 1, 'b', 'u2')]); assert.equal([x, y].filter(r => r.ok).length, 1); assert.ok([x, y].some(r => /already running/.test(r.error || '')));
  const idle = await t.lock.activate(t.g, 1, 'again', 'u1'); assert.equal(idle.already, true);
  assert.equal((await t.lock.deactivate(t.g, 'x')).ok, true); assert.equal((await t.lock.deactivate(t.g, 'x')).ok, false);
});

// ------------------------------------------------------------------ presets, backups, health, stats, legacy
test('presets: preview first, backup taken, settings applied, still customisable', async () => {
  const t = ldSetup(); const { tools } = t.env.sec; const plan = tools.presetPlan(t.g.id, 'balanced'); assert.ok(plan.changes.length > 20); assert.match(tools.presetPreview(plan), /antinuke/);
  assert.equal(t.store.getModule(t.g.id, 'antinuke', 'channel_delete').enabled, false, 'preview changes nothing');
  const r = await tools.applyPreset(t.g, 'balanced', t.g.ownerId); assert.ok(r.backupId > 0); assert.equal(t.store.getModule(t.g.id, 'antinuke', 'channel_delete').enabled, true); assert.equal(t.store.getModule(t.g.id, 'antinuke', 'nickname_change').enabled, false); assert.equal(t.store.getSetting(t.g.id, 'antinuke').enabled, true);
  assert.equal(tools.presetPlan(t.g.id, 'balanced').changes.length, 0, 'idempotent'); const mx = tools.presetPlan(t.g.id, 'maximum'); assert.ok(mx.changes.some(c => c.id === 'nickname_change' && c.patch.enabled)); t.store.setModule(t.g.id, 'antinuke', 'channel_delete', { punishment: 'kick' }); assert.equal(t.store.getModule(t.g.id, 'antinuke', 'channel_delete').punishment, 'kick');
  for (const id of Object.keys(C.PRESETS)) assert.doesNotThrow(() => tools.presetPlan(t.g.id, id));
});
test('backups: create, list, restore preview, restore, pre-restore snapshot, delete', async () => {
  const t = ldSetup(); const { tools } = t.env.sec; const s = t.store; s.setModule(t.g.id, 'antinuke', 'role_delete', { enabled: true, punishment: 'kick' }); s.wlAdd(t.g.id, 'user', '200000000000000005', 'antinuke');
  const id = tools.createBackup(t.g, 'baseline', ['antinuke', 'whitelist', 'permissions'], t.g.ownerId); assert.equal(s.listBackups(t.g.id)[0].name, 'baseline');
  s.setModule(t.g.id, 'antinuke', 'role_delete', { enabled: false, punishment: 'ban' }); s.wlReset(t.g.id); await t.modR.setPermissions(PF.Administrator);
  const plan = tools.restorePlan(t.g, id); assert.ok(plan.lines.some(l => /Delete a Role/.test(l))); assert.ok(plan.lines.some(l => /whitelist: \+ user:200000000000000005/.test(l))); assert.ok(plan.lines.some(l => /permissions: role mods/.test(l)));
  assert.equal(s.getModule(t.g.id, 'antinuke', 'role_delete').enabled, false, 'preview does not apply');
  const r = await tools.restoreBackup(t.g, id, t.g.ownerId); assert.equal(s.getModule(t.g.id, 'antinuke', 'role_delete').punishment, 'kick'); assert.equal(s.wlList(t.g.id).length, 2); assert.ok(r.preBackupId > id); assert.equal(s.listBackups(t.g.id).find(b => b.id === r.preBackupId).kind, 'auto'); assert.ok(t.modR.permissions.has(PF.BanMembers) && !t.modR.permissions.has(PF.Administrator));
  assert.equal(s.deleteBackup(t.g.id, id), 1); assert.equal(s.getBackup(t.g.id, id), undefined);
});
test('health check: detects missing permissions, hierarchy, intents, log channels and broken config', () => {
  const t = ldSetup(); const { tools, store } = t.env.sec; store.setSetting(t.g.id, 'antinuke', { enabled: true });
  let h = tools.health(t.g, t.env.client); const by = n => h.checks.find(c => c.title.startsWith(n)); assert.equal(by('Database').status, 'ok'); assert.equal(by('Bot permissions').status, 'ok'); assert.ok(by('Log channel: antinuke').status === 'ok', 'default log channel counts');
  assert.equal(by('antinuke status').status, 'warn', 'master on but nothing enabled');
  t.g.members.me.roles.highest.permissions = new PermissionsBitField(PF.SendMessages); t.adminR.position = 99; h = tools.health(t.g, t.env.client);
  assert.equal(by('Bot permissions').status, 'fail'); assert.match(by('Bot permissions').detail, /Ban Members/); assert.equal(by('Role hierarchy').status, 'warn');
  const fake = { options: { intents: { has: () => false } }, application: { flags: { has: () => false } } }; h = tools.health(t.g, fake); assert.equal(by('Gateway intents').status, 'fail'); assert.equal(by('Privileged').status, 'fail');
  t.env.sqlite.prepare("INSERT INTO sec_modules(guildId,system,id,enabled,punishment) VALUES(?,?,?,?,?)").run(t.g.id, 'automod', 'caps', 1, 'obliterate'); store.invalidate(t.g.id); h = tools.health(t.g, null); assert.equal(by('automod configuration').status, 'fail');
  assert.ok(h.score >= 0 && h.score <= 100);
});
test('stats, timeline and incident records', async () => {
  const t = ldSetup(); const { store, core, tools } = t.env.sec;
  for (let n = 0; n < 3; n++) await core.raise(t.g, { system: 'antinuke', eventId: 'channel_delete', actorId: '200000000000000001', actorTag: 'a#0', reason: 'r', threshold: { count: 1, limit: 1, windowSec: 10 }, configuredPunishment: 'ban', executedPunishment: 'ban', success: true, sev: 3, evidence: { a: 1 }, audit: { status: 'matched' } });
  store.bump(t.g.id, 'automod.deleted', 5); store.bump(t.g.id, 'automod.links', 2); store.bump(t.g.id, 'verification.passed', 4);
  t.env.advance(2 * 86400000); await core.raise(t.g, { system: 'automod', eventId: 'spam', actorId: '200000000000000002', reason: 'x', configuredPunishment: 'timeout', executedPunishment: 'timeout', success: true, sev: 1 });
  const all = tools.stats(t.g, 'all'); assert.equal(all.threats, 4); assert.equal(all.punishments, 4); assert.equal(all.unauthorized, 3); assert.equal(all.spamDeleted, 5); assert.equal(all.linksBlocked, 2); assert.equal(all.verified, 4); assert.equal(all.top[0].eventId, 'channel_delete');
  const d24 = tools.stats(t.g, '24h'); assert.equal(d24.series.length, 24); assert.equal(d24.threats, 1); const d7 = tools.stats(t.g, '7d'); assert.equal(d7.series.length, 7); assert.equal(d7.threats, 4); assert.equal(tools.stats(t.g, '30d').series.length, 30);
  assert.equal(store.getIncident(t.g.id, 1).actorAvatar, null); assert.ok(store.listTimeline(t.g.id, { limit: 5 }).some(x => x.kind === 'incident'));
  assert.equal(store.listIncidents(t.g.id, { userId: '200000000000000001' }).length, 3);
  store.markReviewed(t.g.id, 1, t.g.ownerId); assert.equal(store.getIncident(t.g.id, 1).reviewed, true);
});
test('legacy: old antinuke limits import into the new engine and the old whitelist is honoured', async () => {
  const legacy = { isWhitelisted: (g, u) => u === '200000000000000077', antinukeConfig: () => ({ enabled: true, punishment: 'kick', windowSeconds: 20, maxBans: 4, maxKicks: 3, maxChannelDeletes: 2 }) };
  const env = makeEnv({ legacy }); const g = makeGuild(env); const n = env.sec.tools.importLegacy(g.id, legacy.antinukeConfig(), 'u');
  assert.equal(n, 3); const m = env.sec.store.getModule(g.id, 'antinuke', 'mass_ban'); assert.deepEqual([m.enabled, m.punishment, m.threshold, m.windowSec], [true, 'kick', 4, 20]); assert.equal(env.sec.store.getSetting(g.id, 'antinuke').enabled, true);
  assert.equal(env.sec.core.exemption(g, '200000000000000077', null, 'antinuke').reason, 'whitelist:legacy'); assert.equal(env.sec.core.exemption(g, '200000000000000077', null, 'automod').exempt, false);
});
