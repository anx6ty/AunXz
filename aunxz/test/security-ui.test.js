'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PermissionFlagsBits: PF, ComponentType } = require('discord.js');
const { makeEnv, makeGuild, addMember, makeRole, makeChannel, logChannel, makeInteraction, cmdOptions, lastPayload, textOf, acts } = require('./_securityMock');
const C = require('../security/catalog'); const F = require('../security/filters');
const { buildCommands } = require('../security/router'); const security = require('../security');

function setup() {
  const env = makeEnv(); const g = makeGuild(env); const log = logChannel(env, g, 'default'); const sec = env.sec; const owner = g.members.cache.get(g.ownerId);
  const modRole = makeRole(g, '400000000000000101', { name: 'mod', perms: PF.ManageGuild, position: 5 }); const mod = addMember(g, '200000000000000101', { roles: [modRole.id] }); const plain = addMember(g, '200000000000000102', {});
  makeChannel(g, { name: 'general' });
  const comp = (id, o = {}, who = owner) => makeInteraction(g, who, 'component', { customId: id, values: o.values });
  const modal = (id, fields, who = owner) => makeInteraction(g, who, 'modal', { customId: id, fields });
  const cmd = (name, map, who = owner) => makeInteraction(g, who, 'command', { commandName: name, options: cmdOptions(map) });
  const press = async (i) => { await sec.router.handle(i); return lastPayload(i); };
  return { env, g, log, sec, owner, mod, plain, comp, modal, cmd, press, store: sec.store };
}
// ---- structural validation of Discord limits for every payload
function checkPayload(p, label) {
  assert.ok(p, `${label}: no payload`); const ids = new Set();
  for (const e of p.embeds || []) { const j = e.toJSON(); assert.ok((j.description || '').length <= 4096, `${label}: description too long`); assert.ok((j.fields || []).length <= 25); let total = (j.title || '').length + (j.description || '').length + (j.footer?.text || '').length; for (const f of j.fields || []) { assert.ok(f.name.length <= 256 && f.value.length <= 1024 && f.value.length > 0, `${label}: bad field ${f.name}`); total += f.name.length + f.value.length; } assert.ok(total <= 6000, `${label}: embed ${total} chars`); }
  assert.ok((p.components || []).length <= 5, `${label}: ${p.components.length} rows`);
  for (const r of p.components || []) { const j = r.toJSON(); assert.ok(j.components.length >= 1 && j.components.length <= 5, `${label}: row size`); const hasSelect = j.components.some(c => c.type !== ComponentType.Button); if (hasSelect) assert.equal(j.components.length, 1, `${label}: select must be alone in its row`);
    for (const c of j.components) { assert.ok(c.custom_id.length <= 100, `${label}: customId too long ${c.custom_id}`); assert.ok(!ids.has(c.custom_id), `${label}: duplicate customId ${c.custom_id}`); ids.add(c.custom_id); if (c.type === ComponentType.Button) assert.ok(c.label && c.label.length <= 80); if (c.options) { assert.ok(c.options.length >= 1 && c.options.length <= 25, `${label}: ${c.options.length} options`); for (const o of c.options) assert.ok(o.label.length <= 100 && (o.description || '').length <= 100 && o.value.length <= 100); } if (c.placeholder) assert.ok(c.placeholder.length <= 150); } }
}
const buttonsOf = p => (p.components || []).flatMap(r => r.toJSON().components.map(c => ({ ...c })));

test('/antinuke setup lists real status + punishment from saved configuration, with the required controls', async () => {
  const t = setup(); t.store.setSetting(t.g.id, 'antinuke', { enabled: true }); t.store.setModule(t.g.id, 'antinuke', 'member_ban', { enabled: true, punishment: 'ban' }, t.owner.id); t.store.setModule(t.g.id, 'antinuke', 'member_kick', { punishment: 'timeout' }, t.owner.id);
  const i = t.cmd('antinuke', { sub: 'setup' }); await t.sec.router.execute(i); const p = lastPayload(i); checkPayload(p, 'antinuke setup'); const d = p.embeds[0].toJSON().description;
  assert.match(d, new RegExp(`${C.EMOJI.on} \\*\\*Ban a Member\\*\\* — Ban`)); assert.match(d, new RegExp(`${C.EMOJI.off} \\*\\*Kick a Member\\*\\* — Timeout`)); assert.match(p.embeds[0].toJSON().title, /AunXz Security/); assert.equal(p.embeds[0].toJSON().footer.text.startsWith('AunXz Security System'), true); assert.equal(i.calls[0][1].ephemeral, true);
  const labels = buttonsOf(p).map(b => b.label); for (const l of ['Configure Events', 'Enable All', 'Disable All', 'Previous', 'Next', 'Protection Settings', 'View Logs']) assert.ok(labels.includes(l), l);
  t.store.setSetting(t.g.id, 'antinuke', { enabled: false }); const off = await t.press(t.comp('sec:l:an:page:0')); assert.ok(!off.embeds[0].toJSON().description.includes(`${C.EMOJI.on} **Ban a Member**`), 'master OFF means nothing is shown as enabled'); assert.match(off.embeds[0].toJSON().description, /is OFF/);
});
test('/automod setup and /raidprotection setup follow the same design with their own controls', async () => {
  const t = setup(); t.store.setSetting(t.g.id, 'automod', { enabled: true }); t.store.setModule(t.g.id, 'automod', 'spam', { enabled: true, punishment: 'timeout' }, t.owner.id); t.store.setModule(t.g.id, 'automod', 'caps', { enabled: true, punishment: 'delete' }, t.owner.id);
  let i = t.cmd('automod', { sub: 'setup' }); await t.sec.router.execute(i); let p = lastPayload(i); checkPayload(p, 'automod'); assert.match(p.embeds[0].toJSON().description, /🟢 \*\*ANTI SPAM\*\* — Timeout/); assert.match(t.sec.panels.listPanel(t.g, 'am', 2).embeds[0].toJSON().description, /🟢 \*\*ANTI CAPS\*\* — Delete Message/);
  const al = buttonsOf(p).map(b => b.label); for (const l of ['Configure Filters', 'Enable All', 'Disable All', 'Previous', 'Next', 'Whitelist Settings', 'Advanced Settings']) assert.ok(al.includes(l), l);
  i = t.cmd('raidprotection', { sub: 'setup' }); await t.sec.router.execute(i); p = lastPayload(i); checkPayload(p, 'raid'); const rl = buttonsOf(p).map(b => b.label); for (const l of ['Enable Raid Protection', 'Disable Raid Protection', 'Configure Thresholds', 'Emergency Lockdown']) assert.ok(rl.includes(l), l);
  i = t.cmd('security', { sub: 'dashboard' }); await t.sec.router.execute(i); p = lastPayload(i); checkPayload(p, 'dashboard'); const dl = buttonsOf(p).map(b => b.label); for (const l of ['Antinuke', 'Automod', 'Raid Protection', 'Verification', 'Security Logs', 'Trusted Users', 'Advanced Settings', 'Emergency Lockdown']) assert.ok(dl.includes(l), l);
  assert.match(textOf(p), /Recent incidents/); assert.match(textOf(p), /Trusted users/);
});
test('every screen respects Discord component/embed limits', () => {
  const t = setup(); const P = t.sec.panels; const g = t.g; const draft = { patch: {}, page: 0 };
  checkPayload(P.dashboard(g), 'dashboard');
  for (const s of ['an', 'am', 'rd']) { const sys = { an: 'antinuke', am: 'automod', rd: 'raid' }[s]; const n = P.pages(sys).length; for (let pg = 0; pg < n; pg++) { checkPayload(P.listPanel(g, s, pg), `${s} page ${pg}`); checkPayload(P.listPanel(g, s, pg, { pick: true }), `${s} pick ${pg}`); } }
  for (const [s, list] of [['an', C.ANTINUKE], ['am', F.FILTERS], ['rd', C.RAID]]) for (const m of list) { checkPayload(P.moduleScreen(g, s, m.id, draft), `module ${m.id}`); }
  checkPayload(P.exemptScreen(g, 'an', 'channel_delete', draft), 'exempt'); checkPayload(P.antinukeSettings(g), 'an settings'); checkPayload(P.automodWhitelist(g), 'am whitelist'); checkPayload(P.automodAdvanced(g), 'am advanced'); checkPayload(P.raidResponse(g), 'raid response'); checkPayload(P.verificationPanel(g), 'verification');
  for (const c of ['antinuke', 'automod', 'raid', 'verification', 'punishment', 'lockdown', 'config', 'default']) checkPayload(P.advanced(g, c), `advanced ${c}`);
  for (const sc of ['antinuke', 'automod', 'raid', 'verification', 'other']) checkPayload(P.trustedScreen(g, sc), `trusted ${sc}`);
  for (const l of [1, 2, 3]) checkPayload(P.lockdownScreen(g, l), `lockdown ${l}`); checkPayload(P.lockdownConfig(g, 'perms'), 'ld cfg'); checkPayload(P.lockdownConfig(g, 'emerg'), 'ld emerg');
  checkPayload(P.incidentList(g), 'incidents'); checkPayload(P.logsScreen(g, 'all'), 'logs'); for (const r of ['24h', '7d', '30d', 'all']) checkPayload(P.statsScreen(g, r), `stats ${r}`); checkPayload(P.healthScreen(g), 'health'); checkPayload(P.presetsScreen(g), 'presets'); checkPayload(P.recoveryScreen(g), 'recovery'); checkPayload(P.timelineScreen(g, 0), 'timeline');
  assert.ok(P.pages('antinuke').length >= 10, 'large catalogue is paginated'); for (const pg of P.pages('antinuke')) assert.ok(pg.items.length <= 10);
});
test('no placeholder controls: every button and select on the main screens is routed and answers', async () => {
  const t = setup(); const P = t.sec.panels; const g = t.g; const screens = [P.dashboard(g), P.listPanel(g, 'an', 0), P.listPanel(g, 'am', 0), P.listPanel(g, 'rd', 0), P.listPanel(g, 'an', 0, { pick: true }), P.moduleScreen(g, 'an', 'channel_delete', { patch: {}, page: 0 }), P.moduleScreen(g, 'am', 'spam', { patch: {}, page: 0 }), P.moduleScreen(g, 'rd', 'raid_join', { patch: {}, page: 0 }), P.antinukeSettings(g), P.automodWhitelist(g), P.automodAdvanced(g), P.raidResponse(g), P.verificationPanel(g), P.advanced(g, 'default'), P.trustedScreen(g, 'automod'), P.lockdownScreen(g, 1), P.lockdownConfig(g, 'perms'), P.statsScreen(g, '7d'), P.healthScreen(g), P.presetsScreen(g), P.timelineScreen(g, 0), P.logsScreen(g, 'all')];
  let n = 0;
  for (const s of screens) for (const c of buttonsOf(s)) {
    if (c.disabled || !c.custom_id.startsWith('sec:')) continue;
    if (/^sec:(ld:on|an:legacy|vs:auto|vs:undo)/.test(c.custom_id)) continue; // heavy/destructive actions exercised in their own tests
    const values = c.options ? [c.options[0].value] : (c.type === ComponentType.Button ? undefined : []);
    const i = t.comp(c.custom_id, { values }); await t.sec.router.handle(i); n++;
    assert.ok(i.calls.length >= 1, `${c.custom_id} produced no response`); const text = textOf(lastPayload(i)); assert.ok(!/Unknown control|Something went wrong/.test(text), `${c.custom_id} -> ${text.slice(0, 200)}`);
  }
  assert.ok(n > 60, `crawled ${n} controls`);
});
test('event configuration flow: select, toggle, punishment, threshold modal, validation, save, reset', async () => {
  const t = setup(); let p = await t.press(t.comp('sec:l:an:pick:0')); const sel = buttonsOf(p)[0]; assert.equal(sel.custom_id, 'sec:l:an:sel:0'); assert.ok(sel.options.length >= 10);
  p = await t.press(t.comp('sec:l:an:sel:0', { values: ['channel_delete'] })); checkPayload(p, 'cfg'); assert.match(textOf(p), /Delete a Channel/); assert.match(textOf(p), /Valid punishments/);
  assert.deepEqual(buttonsOf(p).slice(0, 5).length, 5); const labels = buttonsOf(p).map(b => b.label); for (const l of ['Disable', 'Enable', 'Threshold & Timeframe', 'Exemptions', 'Save', 'Reset to Defaults']) assert.ok(labels.some(x => x === l) || l === 'Disable', l);
  p = await t.press(t.comp('sec:m:an:channel_delete:tog')); assert.match(textOf(p), /Unsaved changes/); assert.equal(t.store.getModule(t.g.id, 'antinuke', 'channel_delete').enabled, false, 'nothing persisted before Save');
  p = await t.press(t.comp('sec:m:an:channel_delete:pun', { values: ['kick'] })); assert.match(textOf(p), /Kick/);
  let i = t.comp('sec:m:an:channel_delete:thr'); await t.sec.router.handle(i); assert.equal(i.calls[0][0], 'showModal'); const mj = i.calls[0][1].toJSON(); assert.deepEqual(mj.components.map(r => r.components[0].custom_id), ['threshold', 'windowSec']); assert.equal(mj.components[0].components[0].value, '1');
  i = t.modal('sec:m:an:channel_delete:thrm', { threshold: 'abc', windowSec: '12' }); await t.sec.router.handle(i); assert.match(textOf(lastPayload(i)), /whole number/); assert.equal(lastPayload(i).ephemeral, true);
  i = t.modal('sec:m:an:channel_delete:thrm', { threshold: '2', windowSec: '12' }); await t.sec.router.handle(i); assert.match(textOf(lastPayload(i)), /2 action/);
  p = await t.press(t.comp('sec:m:an:channel_delete:ex')); checkPayload(p, 'exempt'); await t.press(t.comp('sec:m:an:channel_delete:exu', { values: [t.plain.id] })); await t.press(t.comp('sec:m:an:channel_delete:exr', { values: ['400000000000000101'] }));
  p = await t.press(t.comp('sec:m:an:channel_delete:save')); assert.match(textOf(p), /Saved/); const m = t.store.getModule(t.g.id, 'antinuke', 'channel_delete');
  assert.deepEqual([m.enabled, m.punishment, m.threshold, m.windowSec, m.exemptUsers, m.exemptRoles, m.updatedBy, m.version], [true, 'kick', 2, 12, [t.plain.id], ['400000000000000101'], t.owner.id, 1]); assert.match(textOf(p), new RegExp(`<@${t.owner.id}>`), 'shows who last modified it');
  assert.ok(t.log.sent.some(s => /Configuration Changed/.test(textOf(s))), 'config change logged'); assert.ok(t.store.listTimeline(t.g.id).some(x => x.kind === 'config' && /Delete a Channel/.test(x.summary)));
  p = await t.press(t.comp('sec:m:an:channel_delete:reset')); assert.match(textOf(p), /Reset/); p = await t.press(t.comp('sec:m:an:channel_delete:resetgo')); const r = t.store.getModule(t.g.id, 'antinuke', 'channel_delete'); assert.deepEqual([r.enabled, r.punishment, r.threshold, r.exemptUsers.length], [false, 'ban', 1, 0]);
  const aut = await t.press(t.comp('sec:l:am:sel:0', { values: ['caps'] })); assert.doesNotMatch(textOf(aut), /Ban/, 'ban is not offered for ANTI CAPS'); const punishOpts = buttonsOf(aut)[0].options.map(o => o.value); assert.deepEqual(punishOpts, ['delete', 'warn', 'timeout']);
  const ph = await t.press(t.comp('sec:l:am:sel:0', { values: ['phishing'] })); assert.ok(buttonsOf(ph)[0].options.some(o => o.value === 'ban'));
  await t.sec.router.handle(t.comp('sec:m:am:caps:msg')); const mi = t.comp('sec:m:am:caps:msg'); await t.sec.router.handle(mi); assert.equal(mi.calls[0][0], 'showModal');
  await t.press(t.modal('sec:m:am:caps:msgm', { message: 'Please use fewer capitals, {user}' })); await t.press(t.comp('sec:m:am:caps:save')); assert.equal(t.store.getModule(t.g.id, 'automod', 'caps').message, 'Please use fewer capitals, {user}');
});
test('enable-all / disable-all need confirmation, take a backup and apply to every module; pagination works', async () => {
  const t = setup(); let p = await t.press(t.comp('sec:l:an:all:1:0')); assert.match(textOf(p), /Enable all \d+ antinuke modules/); assert.equal(t.store.enabledCount(t.g.id, 'antinuke'), 0);
  p = await t.press(t.comp('sec:l:an:allc:1:0')); assert.equal(t.store.enabledCount(t.g.id, 'antinuke'), C.ANTINUKE.length); assert.ok(t.store.listBackups(t.g.id).some(b => b.kind === 'auto')); assert.match(textOf(p), /master switch is still OFF/);
  await t.press(t.comp('sec:l:an:allc:0:0')); assert.equal(t.store.enabledCount(t.g.id, 'antinuke'), 0);
  await t.press(t.comp('sec:l:an:master:0')); assert.equal(t.store.getSetting(t.g.id, 'antinuke').enabled, true);
  const n = t.sec.panels.pages('antinuke').length; p = await t.press(t.comp(`sec:l:an:page:${n - 1}`)); assert.match(p.embeds[0].toJSON().footer.text, new RegExp(`Page ${n}/${n}`)); assert.equal(buttonsOf(p).find(b => b.label === 'Next').disabled, true); assert.ok(!buttonsOf(p).find(b => b.label === 'Previous').disabled);
  p = await t.press(t.comp('sec:l:an:cat', { values: ['webhook'] })); assert.match(textOf(p), /Create a Webhook/);
});
test('permission checks: ordinary members and moderators cannot reach admin-only controls', async () => {
  const t = setup(); let i = t.comp('sec:dash:go:an', {}, t.plain); await t.sec.router.handle(i); assert.match(textOf(lastPayload(i)), /Missing Permissions/);
  i = t.cmd('antinuke', { sub: 'setup' }, t.plain); await t.sec.router.execute(i); assert.match(textOf(lastPayload(i)), /Missing Permissions/); assert.equal(t.store.getSetting(t.g.id, 'antinuke').enabled, false);
  i = t.comp('sec:l:an:master:0', {}, t.mod); await t.sec.router.handle(i); assert.equal(t.store.getSetting(t.g.id, 'antinuke').enabled, true, 'Manage Server may configure');
  i = t.comp('sec:ld:on:1', {}, t.mod); await t.sec.router.handle(i); assert.match(textOf(lastPayload(i)), /Administrator/); assert.equal(t.store.getSetting(t.g.id, 'lockdown').active, false, 'lockdown requires Administrator');
  i = t.cmd('security', { group: 'whitelist', sub: 'add', user: { id: t.plain.id }, scope: 'antinuke' }, t.mod); await t.sec.router.execute(i); assert.match(textOf(lastPayload(i)), /Administrator/); assert.equal(t.store.wlList(t.g.id).length, 0);
  i = t.comp('sec:tu:addu:antinuke', { values: [t.plain.id] }, t.mod); await t.sec.router.handle(i); assert.equal(t.store.wlList(t.g.id).length, 0);
  i = t.cmd('security', { group: 'backup', sub: 'restore', id: 1 }, t.mod); await t.sec.router.execute(i); assert.match(textOf(lastPayload(i)), /Administrator/);
  i = t.comp('sec:ps:apply:balanced', {}, t.mod); await t.sec.router.handle(i); assert.equal(t.store.enabledCount(t.g.id, 'antinuke'), 0);
  i = t.comp('sec:bk:go:1:all', {}, t.mod); await t.sec.router.handle(i); assert.match(textOf(lastPayload(i)), /Administrator/);
  i = makeInteraction(t.g, t.owner, 'component', { customId: 'sec:dash:go:an' }); i.guild = null; await t.sec.router.handle(i); assert.match(textOf(lastPayload(i)), /Server only/);
});
test('lockdown panel: enable (level 3 needs confirmation), view changes, disable', async () => {
  const t = setup(); let p = await t.press(t.comp('sec:ld:on:3')); assert.match(textOf(p), /Activate Level 3/); assert.equal(t.store.getSetting(t.g.id, 'lockdown').active, false);
  const i = t.comp('sec:ld:onc:3'); await t.sec.router.handle(i); assert.equal(t.store.getSetting(t.g.id, 'lockdown').level, 3); assert.match(textOf(lastPayload(i)), /Lockdown \*\*level 3\*\* active/);
  p = await t.press(t.comp('sec:ld:chg:0')); assert.match(textOf(p), /Lockdown — Recorded Changes|Recorded Changes/); const off = t.comp('sec:ld:off'); await t.sec.router.handle(off); assert.equal(t.store.getSetting(t.g.id, 'lockdown').active, false); assert.match(textOf(lastPayload(off)), /lifted/);
  p = await t.press(t.comp('sec:ld:lvl', { values: ['2'] })); assert.match(textOf(p), /Level 2 — High Security/);
});
test('modals configure raid thresholds, verification limits, lockdown numbers and automod lists (with validation)', async () => {
  const t = setup(); await t.press(t.modal('sec:rd:thrm', { joins: '12', win: '15', age: '5', sus: '4', rec: '20' })); assert.deepEqual([t.store.getModule(t.g.id, 'raid', 'raid_join').threshold, t.store.getModule(t.g.id, 'raid', 'raid_join').windowSec, t.store.getSetting(t.g.id, 'raid').minAccountAgeDays, t.store.getModule(t.g.id, 'raid', 'suspicious_account').threshold, t.store.getSetting(t.g.id, 'raid').recoveryMinutes], [12, 15, 5, 4, 20]);
  let i = t.modal('sec:rd:thrm', { joins: '0', win: '15', age: '5', sus: '4', rec: '20' }); await t.sec.router.handle(i); assert.match(textOf(lastPayload(i)), /between 1 and 10000/);
  await t.press(t.modal('sec:vs:limm', { to: '30', age: '2', att: '4', fail: 'kick' })); assert.equal(t.store.getSetting(t.g.id, 'verification').failAction, 'kick'); i = t.modal('sec:vs:limm', { to: '30', age: '2', att: '4', fail: 'ban' }); await t.sec.router.handle(i); assert.match(textOf(lastPayload(i)), /none or kick/);
  await t.press(t.modal('sec:ld:numm', { slow: '15', exp: '60' })); assert.equal(t.store.getSetting(t.g.id, 'lockdown').slowmodeSec, 15);
  await t.press(t.modal('sec:am:mm:dom', { allow: 'https://www.Example.org/path, docs.dev', block: 'evil.com', inv: 'discord.gg/mine' })); const G = t.store.getSetting(t.g.id, 'automod'); assert.deepEqual(G.allowDomains, ['example.org', 'docs.dev']); assert.deepEqual(G.allowedInvites, ['mine']);
  await t.press(t.modal('sec:am:mm:words', { custom: 'banana, apple', slurs: '', bad: '' })); assert.deepEqual(t.store.getSetting(t.g.id, 'automod').customWords, ['banana', 'apple']);
  await t.press(t.modal('sec:vs:msgsm', { title: 'Welcome', message: 'Click', ok: 'Done', q: 'Colour?', a: 'blue, Blue ' })); assert.deepEqual(t.store.getSetting(t.g.id, 'verification').answers, ['blue', 'Blue']);
  await t.press(t.comp('sec:adv:logch:antinuke', { values: [t.g.channels.cache.first().id] })); assert.equal(t.store.logChannel(t.g.id, 'antinuke'), t.g.channels.cache.first().id);
  await t.press(t.comp('sec:an:qrole', { values: ['400000000000000101'] })); assert.equal(t.store.getSetting(t.g.id, 'antinuke').quarantineRoleId, '400000000000000101');
});
test('slash command set: no duplicates, legacy antinuke/automod replaced, others preserved, autocomplete works', async () => {
  const t = setup(); const arr = [{ data: { name: 'antinuke' } }, { data: { name: 'automod' } }, { data: { name: 'whitelist' } }, { data: { name: 'ban' } }];
  const cur = security.install(arr, t.env.sqlite, {}); const names = arr.map(c => c.data.name); assert.equal(new Set(names).size, names.length); for (const n of ['security', 'antinuke', 'automod', 'raidprotection', 'verification', 'whitelist', 'ban']) assert.ok(names.includes(n), n);
  assert.ok(arr.find(c => c.data.name === 'antinuke').security, 'new antinuke replaced the legacy one');
  const json = buildCommands(cur.router).map(c => c.data.toJSON()); for (const j of json) { assert.ok(j.description.length <= 100); assert.ok(j.options.length <= 25); }
  const sec = json.find(j => j.name === 'security'); const sub = sec.options.map(o => o.name); for (const n of ['dashboard', 'health', 'stats', 'logs', 'incidents', 'history', 'case', 'test', 'lockdown', 'presets', 'whitelist', 'backup']) assert.ok(sub.includes(n), n);
  assert.deepEqual(sec.options.find(o => o.name === 'whitelist').options.map(o => o.name), ['add', 'remove', 'list', 'check', 'reset']); assert.deepEqual(sec.options.find(o => o.name === 'backup').options.map(o => o.name), ['create', 'list', 'restore', 'delete']);
  assert.deepEqual(json.find(j => j.name === 'antinuke').options.map(o => o.name), ['setup', 'status', 'configure', 'logs']); assert.deepEqual(json.find(j => j.name === 'automod').options.map(o => o.name), ['setup', 'status', 'configure', 'whitelist']);
  const ai = makeInteraction(t.g, t.owner, 'command', { commandName: 'antinuke', options: cmdOptions({ focus: 'event', focusValue: 'channel' }) }); let out = null; ai.respond = async c => { out = c; }; assert.equal(await cur.router.handleAutocomplete(ai), true); assert.ok(out.length >= 3 && out.length <= 25); assert.ok(out.some(o => o.value === 'channel_delete'));
});
test('/security whitelist, backup, test, health, stats and case commands work end to end', async () => {
  const t = setup(); const run = async (map, name = 'security', who = t.owner) => { const i = t.cmd(name, map, who); await t.sec.router.execute(i); return i; };
  let i = await run({ group: 'whitelist', sub: 'add', user: { id: t.plain.id, tag: 'p#0' }, scope: 'automod', duration: '2h' }); assert.match(textOf(lastPayload(i)), /scoped to automod only/); assert.ok(t.store.wlMatch(t.g.id, t.plain.id, [], 'automod').expiresAt > t.env.clock.t);
  i = await run({ group: 'whitelist', sub: 'add', user: { id: t.plain.id }, scope: 'raid', duration: 'soon' }); assert.match(textOf(lastPayload(i)), /Duration must look like/);
  i = await run({ group: 'whitelist', sub: 'check', user: { id: t.plain.id, tag: 'p#0', username: 'p' } }); assert.match(textOf(lastPayload(i)), /automod\*\*: ✅/); assert.match(textOf(lastPayload(i)), /antinuke\*\*: ❌/);
  i = await run({ group: 'whitelist', sub: 'check', user: { id: t.g.ownerId, tag: 'o#0', username: 'o' } }); assert.match(textOf(lastPayload(i)), /owner/);
  i = await run({ group: 'whitelist', sub: 'list', scope: 'automod' }); assert.match(textOf(lastPayload(i)), new RegExp(t.plain.id));
  i = await run({ group: 'whitelist', sub: 'reset', scope: 'automod' }); assert.match(textOf(lastPayload(i)), /Reset trusted list/); await t.press(t.comp('sec:wl:reset:automod')); assert.equal(t.store.wlList(t.g.id, 'automod').length, 0);
  i = await run({ group: 'backup', sub: 'create', name: 'one', section: 'all' }); const id = t.store.listBackups(t.g.id)[0].id; t.store.setModule(t.g.id, 'antinuke', 'role_delete', { enabled: true }); i = await run({ group: 'backup', sub: 'restore', id }); assert.match(textOf(lastPayload(i)), /Delete a Role/); assert.equal(buttonsOf(lastPayload(i))[0].label, 'Confirm Restore');
  i = t.comp(`sec:bk:go:${id}:all`); await t.sec.router.handle(i); assert.equal(t.store.getModule(t.g.id, 'antinuke', 'role_delete').enabled, false); i = await run({ group: 'backup', sub: 'list' }); assert.match(textOf(lastPayload(i)), /one/); i = await run({ group: 'backup', sub: 'delete', id }); assert.match(textOf(lastPayload(i)), /Deleted/);
  t.store.setSetting(t.g.id, 'antinuke', { enabled: true }); t.store.setModule(t.g.id, 'antinuke', 'channel_delete', { enabled: true, punishment: 'ban' }); const before = t.g._actions.length;
  i = await run({ sub: 'test', system: 'antinuke', target: 'channel_delete', user: { id: t.plain.id, tag: 'p#0', username: 'p', displayAvatarURL: () => '' } }); assert.match(textOf(lastPayload(i)), /Would trigger/); assert.equal(t.g._actions.length, before, 'test mode never punishes'); assert.ok(t.log.sent.some(s => /TEST MODE/.test(textOf(s))));
  i = await run({ sub: 'test', system: 'text', text: 'what the f u c k', user: { id: t.plain.id } }); assert.match(textOf(lastPayload(i)), /BYPASS WORDS|BAD WORDS|PROFANITY/);
  i = await run({ sub: 'health' }); assert.match(textOf(lastPayload(i)), /Health Check/); i = await run({ sub: 'stats', range: '24h' }); assert.match(textOf(lastPayload(i)), /Last 24 hours/); i = await run({ sub: 'incidents' }); assert.match(textOf(lastPayload(i)), /Security Incidents/);
  const inc = t.store.listIncidents(t.g.id, { includeTests: true })[0] || { caseNo: 1 }; i = await run({ sub: 'case', id: 9999 }); assert.match(textOf(lastPayload(i)), /not found/);
  i = await run({ sub: 'history' }); assert.match(textOf(lastPayload(i)), /Activity Timeline/);
});
test('incident moderation buttons: view, user, evidence, reviewed, export', async () => {
  const t = setup(); const r = await t.sec.core.raise(t.g, { system: 'antinuke', eventId: 'channel_delete', actorId: t.plain.id, actorTag: 'p#0', actorAvatar: 'https://x/a.png', action: 'Delete a Channel', reason: 'deleted #x', threshold: { count: 1, limit: 1, windowSec: 10 }, configuredPunishment: 'ban', executedPunishment: 'ban', success: true, sev: 3, evidence: { channel: 'x' }, audit: { status: 'matched', confidence: 'high', delayMs: 120 }, whitelisted: false });
  const posted = t.log.sent.at(-1); const ids = posted.components[0].toJSON().components.map(c => c.label); assert.deepEqual(ids, ['View Incident', 'View User', 'View Evidence', 'Mark Reviewed', 'Export Case']);
  let i = t.comp(`sec:inc:view:${r.caseNo}`); await t.sec.router.handle(i); assert.match(textOf(lastPayload(i)), /Incident #1/); assert.match(textOf(lastPayload(i)), /matched/);
  i = t.comp(`sec:inc:evid:${r.caseNo}`); await t.sec.router.handle(i); assert.match(textOf(lastPayload(i)), /channel[^x]{1,12}x/); i = t.comp(`sec:inc:user:${r.caseNo}`); await t.sec.router.handle(i); assert.match(textOf(lastPayload(i)), /Risk score/);
  i = t.comp(`sec:inc:rev:${r.caseNo}`); await t.sec.router.handle(i); const inc = t.store.getIncident(t.g.id, r.caseNo); assert.deepEqual([inc.reviewed, inc.reviewedBy], [true, t.owner.id]);
  i = t.comp(`sec:inc:export:${r.caseNo}`); await t.sec.router.handle(i); const f = lastPayload(i).files[0]; assert.match(f.name, /aunxz-case-1\.json/); assert.equal(JSON.parse(f.attachment.toString()).incident.actorId, t.plain.id);
  const dup = await t.sec.core.raise(t.g, { system: 'antinuke', eventId: 'channel_delete', actorId: t.plain.id, reason: 'again', configuredPunishment: 'ban', sev: 3 }); const sentNow = t.log.sent.length; assert.equal(dup.message, null, 'repeated alert spam is suppressed'); assert.equal(t.log.sent.length, sentNow);
});
test('verification buttons are public (no admin permission needed) and routed through the main router', async () => {
  const t = setup(); const vr = makeRole(t.g, '400000000000000111', { name: 'Verified', position: 2 }); const ch = makeChannel(t.g, { name: 'verify' }); t.store.setSetting(t.g.id, 'verification', { enabled: true, mode: 'button', verifiedRoleId: vr.id, channelId: ch.id });
  const i = t.comp('sec:vf:start', {}, t.plain); assert.equal(await t.sec.router.handle(i), true); assert.ok(t.plain.roles.cache.has(vr.id));
});
