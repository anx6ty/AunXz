'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Collection, AuditLogEvent: AL, PermissionFlagsBits: PF } = require('discord.js');
const F = require('../security/filters');
const { makeEnv, makeGuild, addMember, makeRole, makeChannel, logChannel, acts } = require('./_securityMock');

// ---- pure detector harness
function run(id, msgs, { G = {}, row = null, mod = {} } = {}) {
  const tr = new F.Tracker(); const f = F.FILTER_BY_ID[id]; const cfg = F.resolveCfg(f, row); let t = 1_000_000; let out = null;
  const Gd = { allowDomains: [], blockDomains: [], customWords: [], slurWords: [], badWords: [], allowedInvites: [], protectedNames: [], protectedRoles: [], ...G };
  msgs.forEach((m, n) => {
    t += m.dt ?? 500; const a = F.analyze({ content: '', mentions: { users: 0, roles: [] }, ...m }); a.id = `m${n}`; a.authorId = m.u || 'U1'; a.channelId = m.ch || 'C1'; Object.assign(a, m.set || {});
    tr.push('G', m.u || 'U1', F.toRecord(a, t, a.id)); if (a.len >= 20) tr.pushHash('G', a.hash, m.u || 'U1', t, a.accountAgeDays);
    const env = { G: Gd, recent: w => tr.recent('G', m.u || 'U1', w, t), usersWithHash: w => tr.usersWithHash('G', a.hash, w, t) };
    out = F.DETECTORS[id](a, { ...cfg, ...mod }, env);
  });
  return out;
}
const rep = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const img = (name = 'a.png', s = 1) => ({ name, contentType: 'image/png', size: s });
const POS = {
  spam: () => rep(5, i => ({ content: `msg ${i} hello` })), rapid: () => rep(4, i => ({ content: `x${i}`, dt: 200 })), repeated: () => rep(3, () => ({ content: 'buy my stuff now' })),
  duplicate: () => rep(3, i => ({ content: 'join the giveaway now please', ch: `C${i}` })), flood: () => rep(3, () => ({ content: 'a b '.repeat(250) })), emoji_spam: () => [{ content: '😀'.repeat(10) }],
  sticker_spam: () => rep(3, () => ({ stickers: 1 })), attachment_spam: () => rep(2, i => ({ attachments: rep(3, j => img(`f${i}${j}.png`)) })), link_spam: () => rep(4, i => ({ content: `see https://example.org/${i}` })),
  mention_spam: () => rep(3, () => ({ content: 'hey', mentions: { users: 3, roles: [] } })), char_spam: () => [{ content: 'a'.repeat(20) }], zalgo: () => [{ content: `x${'\u0300\u0301\u0302\u0303\u0304\u0305\u0306\u0307'}` }],
  empty: () => [{ content: '\u200b\u200b' }], wall_of_text: () => [{ content: 'word '.repeat(400) }], copypaste: () => [{ content: 'This is a long copypasta text. '.repeat(10), u: 'U1' }, { content: 'This is a long copypasta text. '.repeat(10), u: 'U2' }].map(m => m), line_spam: () => [{ content: rep(16, i => `l${i}`).join('\n') }],
  webhook_spam: () => rep(6, i => ({ content: `h${i}`, set: { isWebhook: true } })), reaction_spam: () => rep(8, () => ({ content: '' })),
  caps: () => [{ content: 'THIS IS ALL CAPS MESSAGE' }], mass_mentions: () => [{ content: 'x', mentions: { users: 5, roles: [] } }], everyone: () => [{ content: '@everyone hi' }], here: () => [{ content: 'hey @here' }],
  role_mentions: () => [{ content: 'x', mentions: { users: 0, roles: ['R1'] } }], mass_role_pings: () => [{ content: 'x', mentions: { users: 0, roles: ['R1', 'R2', 'R3'] } }],
  bad_words: () => [{ content: 'you idiot' }], custom_words: () => [{ content: 'I like banana' }], profanity: () => [{ content: 'what the fuck' }], slurs: () => [{ content: 'a zzzword here' }], insults: () => [{ content: 'you moron' }], bypass_words: () => [{ content: 'f u c k' }],
  unicode_abuse: () => [{ content: '𝐇𝐞𝐥𝐥𝐨 𝐰𝐨𝐫𝐥𝐝' }], invisible: () => [{ content: 'a\u200bb\u200bc\u200bd' }], spoofed: () => [{ content: 'раypal support' }], symbols: () => [{ content: '!@#$%^&*()_+!@#$' }], punctuation: () => [{ content: 'wow!!!!!!!!!!' }],
  links: () => [{ content: 'check https://example.org/x' }], discord_invites: () => [{ content: 'come discord.gg/abcdef' }], external_invites: () => [{ content: 'join t.me/joinchat/AAAA1234' }], advertisement: () => [{ content: 'join my server discord.gg/abc' }],
  website_ad: () => [{ content: 'see https://example.org/x', joinedHours: 2 }], phishing: () => [{ content: 'https://discord-nitro-gift.com/claim' }], scam_links: () => [{ content: 'free nitro at https://cool-site.org/x' }], malicious_domains: () => [{ content: 'http://evil.com/a' }],
  shorteners: () => [{ content: 'https://bit.ly/abc' }], repeated_links: () => rep(3, () => ({ content: 'https://example.org/same' })), domain_spoofing: () => [{ content: 'https://dlscord.com/gift' }], unauthorized_promo: () => [{ content: 'follow me on my youtube' }], affiliate: () => [{ content: 'https://shop.com/item?ref=abc' }],
  image_spam: () => rep(5, i => ({ attachments: [img(`i${i}.png`)] })), video_spam: () => rep(3, i => ({ attachments: [{ name: `v${i}.mp4`, contentType: 'video/mp4', size: 1 }] })), gif_spam: () => rep(4, i => ({ attachments: [{ name: `g${i}.gif`, contentType: 'image/gif', size: 1 }] })),
  file_spam: () => rep(3, i => ({ attachments: [{ name: `d${i}.pdf`, contentType: 'application/pdf', size: 1 }] })), suspicious_attachments: () => [{ attachments: [{ name: 'invoice.pdf.exe', size: 1 }] }], excessive_media: () => [{ attachments: rep(8, i => img(`m${i}.png`)) }],
  repeated_attachments: () => rep(3, () => ({ attachments: [img('same.png', 42)] })), spoiler_spam: () => [{ content: rep(6, i => `||s${i}||`).join(' ') }],
  ghost_ping: () => [{ content: 'hey <@1>', mentions: { users: 1, roles: [] }, set: { ageSec: 5 } }], mass_edit: () => rep(6, () => ({ content: 'e' })), mass_delete: () => rep(10, () => ({ content: 'd' })), webhook_messages: () => [{ content: '@everyone win', set: { isWebhook: true } }],
  impersonation: () => [{ set: { profile: { userId: 'X', names: ['Admin'], protectedIdentities: [{ id: 'A1', names: ['Admin'] }] } } }], nickname_abuse: () => [{ set: { profile: { userId: 'X', names: ['join discord.gg/abc'] } } }], profile_ad: () => [{ set: { profile: { userId: 'X', names: ['DM me for promo'] } } }],
  raid_messages: () => [{ content: 'join discord.gg/spam', joinedHours: 0.05 }], new_account_spam: () => rep(4, i => ({ content: `x${i}`, accountAgeDays: 1 })), scam_patterns: () => [{ content: 'free nitro gift for you' }], bot_spam: () => rep(8, i => ({ content: `b${i}`, authorBot: true })), unauthorized_role_pings: () => [{ content: 'x', mentions: { users: 0, roles: ['STAFF'] } }]
};
const G_FOR = { custom_words: { customWords: ['banana'] }, slurs: { slurWords: ['zzzword'] }, malicious_domains: { blockDomains: ['evil.com'] }, unauthorized_role_pings: { protectedRoles: ['STAFF'] } };

test('automod: catalogue and detectors are in sync (no filter without a detector)', () => {
  assert.equal(F.FILTERS.length, 68); for (const f of F.FILTERS) { assert.equal(typeof F.DETECTORS[f.id], 'function', f.id); assert.ok(F.filterPunishments(f).includes(f.def), `${f.id} default punishment must be valid`); }
  assert.deepEqual(Object.keys(F.DETECTORS).filter(k => !F.FILTER_BY_ID[k]), []);
});
for (const f of F.FILTERS) {
  test(`automod detector: ${f.id} triggers on its positive sample`, () => {
    const msgs = POS[f.id]; assert.ok(msgs, `missing sample for ${f.id}`);
    const res = run(f.id, msgs(), { G: G_FOR[f.id] || {} }); assert.ok(res, `${f.id} did not trigger`); assert.ok(res.reason);
  });
}
test('automod: legitimate messages are not flagged (false-positive guard)', () => {
  const clean = ['Hello there, my friend! How is the project going?', 'Café résumé naïve señor', 'I LOVE YOU', 'assassin classic glass passage', 'Check out https://docs.example.org/guide', 'See https://discord.com/channels/1/2 and https://github.com/x/y', 'my-small-blog.net has a nice post: https://my-small-blog.net/post', 'https://www.youtube.com/watch?v=abc'];
  const G = { badWords: [], customWords: ['ass'], allowDomains: [] };
  for (const text of clean) for (const id of ['caps', 'bad_words', 'profanity', 'insults', 'custom_words', 'bypass_words', 'unicode_abuse', 'spoofed', 'zalgo', 'invisible', 'phishing', 'domain_spoofing', 'scam_links', 'malicious_domains', 'shorteners', 'affiliate', 'scam_patterns', 'advertisement', 'unauthorized_promo', 'symbols', 'punctuation', 'char_spam']) assert.equal(run(id, [{ content: text }], { G }), null, `${id} wrongly flagged: ${text}`);
  assert.equal(run('links', [{ content: 'see https://docs.example.org/x' }], { G: { allowDomains: ['example.org'] } }), null, 'allowlisted domains (including subdomains) pass');
  assert.equal(run('discord_invites', [{ content: 'discord.gg/mine' }], { G: { allowedInvites: ['mine'] } }), null, 'allowed invite codes pass');
});
test('automod: anti-bypass normalisation catches obfuscation but keeps whole-word matching', () => {
  const words = ['fuck', 'shit', 'idiot'];
  const bypass = ['f u c k', 'fuuuuuck', 'fuсk', 'f\u200bu\u200bc\u200bk', 'f.u.c.k', 'fück', 'sh1t', 'ѕhit', 'i d i o t', 'ＦＵＣＫ', 'f-u-c-k you'];
  for (const text of bypass) { const n = F.normalizeText(text); const r = F.findWord(text, n, words); assert.ok(r, `should catch: ${text}`); }
  for (const ok of ['shitake mushrooms soup', 'assassin', 'class of 2024', 'scunthorpe', 'idiotic'.slice(0, 0) + 'idle talk']) assert.equal(F.findWord(ok, F.normalizeText(ok), words), null, ok);
  assert.equal(F.findWord('fuck', F.normalizeText('fuck'), words).mode, 'plain'); assert.equal(F.findWord('f u c k', F.normalizeText('f u c k'), words).mode, 'bypass');
  // split across two messages
  assert.ok(run('bypass_words', [{ content: 'what the fu', dt: 300 }, { content: 'ck is this', dt: 300 }]), 'split message');
  assert.equal(run('bypass_words', [{ content: 'I love fu' }, { content: 'nny cats' }]), null, 'normal split text is fine');
});
test('automod: phishing / spoofing logic — unfamiliar domains are not blocked, look-alikes are', () => {
  for (const url of ['https://dlscord.com/gift', 'https://discord-gift.net/x', 'https://xn--dscord-9ya.com/', 'https://steamcommunlty.com/login']) assert.ok(run('domain_spoofing', [{ content: url }]) || run('phishing', [{ content: url }]), url);
  for (const url of ['https://my-new-startup.io/', 'https://discord.com/app', 'https://cdn.discordapp.com/x.png', 'https://store.steampowered.com/app/10']) { assert.equal(run('domain_spoofing', [{ content: url }]), null, url); assert.equal(run('phishing', [{ content: url }]), null, url); }
  assert.equal(run('domain_spoofing', [{ content: 'https://dlscord.com/x' }], { G: { allowDomains: ['dlscord.com'] } }), null, 'allowlist wins');
});
test('automod: tracker memory is bounded', () => {
  const tr = new F.Tracker({ maxUsers: 100 }); for (let u = 0; u < 5000; u++) tr.push('G', `U${u}`, { t: u, id: String(u), kinds: [], att: [], links: [], hosts: [] }); assert.ok(tr.users.size <= 100);
  for (let n = 0; n < 500; n++) tr.push('G', 'spammer', { t: 10000 + n, id: String(n), kinds: [], att: [], links: [], hosts: [] }); assert.ok(tr.users.get('G:spammer').length <= 60);
  tr.sweep(10_000_000); assert.equal(tr.users.size, 0);
});

// ---- pipeline
function setup() {
  const env = makeEnv(); const g = makeGuild(env); const log = logChannel(env, g, 'default'); const ch = makeChannel(g, { name: 'general' });
  const u = addMember(g, '200000000000000001', {}); const { store } = env.sec; store.setSetting(g.id, 'automod', { enabled: true });
  const enable = (id, p = {}) => store.setModule(g.id, 'automod', id, { enabled: true, ...p }, 'tester');
  const msg = (who, content, o = {}) => { const m = { id: String(900000000000000000n + BigInt(Math.floor(Math.random() * 1e9))), guild: g, author: who.user, member: who, content, channelId: ch.id, channel: ch, system: false, attachments: new Collection(), stickers: new Collection(), embeds: [], mentions: { users: new Collection(), roles: new Collection() }, webhookId: null, deleted: false, ...o }; m.delete = async () => { m.deleted = true; }; return m; };
  return { env, g, log, ch, u, store, enable, am: env.sec.automod, msg };
}
test('automod pipeline: spam is deleted, member timed out, incident stored; exemptions respected', async () => {
  const t = setup(); t.enable('spam', { threshold: 4, windowSec: 5, punishment: 'timeout' });
  const ms = []; for (let n = 0; n < 4; n++) { t.env.advance(300); const m = t.msg(t.u, `hello number ${n}`); ms.push(m); await t.am.onMessage(m); }
  assert.ok(ms[3].deleted, 'triggering message deleted'); assert.equal(acts(t.g, 'timeout').length, 1); assert.equal(acts(t.g, 'timeout')[0].ms, 10 * 60000);
  const inc = t.store.listIncidents(t.g.id)[0]; assert.equal(inc.system, 'automod'); assert.equal(inc.eventId, 'spam'); assert.equal(inc.executedPunishment, 'timeout'); assert.equal(inc.success, true); assert.ok(inc.evidence.content);
  assert.ok(t.log.sent.length >= 1); assert.equal(t.store.counters(t.g.id, 0)['automod.deleted'], 1);
  // owner / whitelisted / exempt role / ignored channel are skipped
  const owner = t.g.members.cache.get(t.g.ownerId); for (let n = 0; n < 6; n++) { t.env.advance(100); await t.am.onMessage(t.msg(owner, `o${n}`)); } assert.equal(acts(t.g, 'timeout').length, 1);
  const w = addMember(t.g, '200000000000000002', {}); t.store.wlAdd(t.g.id, 'user', w.id, 'automod'); for (let n = 0; n < 6; n++) { t.env.advance(100); const m = t.msg(w, `w${n}`); await t.am.onMessage(m); assert.equal(m.deleted, false); }
  const staff = makeRole(t.g, '400000000000000031', { position: 3 }); const sm = addMember(t.g, '200000000000000003', { roles: [staff.id] }); t.enable('spam', { exemptRoles: [staff.id] }); for (let n = 0; n < 6; n++) { t.env.advance(100); const m = t.msg(sm, `s${n}`); await t.am.onMessage(m); assert.equal(m.deleted, false); }
  const x = addMember(t.g, '200000000000000004', {}); t.store.setSetting(t.g.id, 'automod', { exemptChannels: [t.ch.id] }); for (let n = 0; n < 6; n++) { t.env.advance(100); const m = t.msg(x, `x${n}`); await t.am.onMessage(m); assert.equal(m.deleted, false); }
});
test('automod pipeline: phishing bans, delete-only filters delete, custom response + master switch', async () => {
  const t = setup(); t.enable('phishing', { punishment: 'ban' }); t.enable('caps', { punishment: 'delete', message: 'Calm down {user} ({filter})' });
  const p = t.msg(t.u, 'free gift https://discord-nitro-gift.com/claim'); const r = await t.am.onMessage(p); assert.ok(p.deleted); assert.equal(acts(t.g, 'ban').length, 1); assert.equal(r.punishment, 'ban');
  const v = addMember(t.g, '200000000000000009', {}); const c = t.msg(v, 'STOP SHOUTING AT EVERYONE HERE'); await t.am.onMessage(c); assert.ok(c.deleted); assert.equal(acts(t.g, 'ban').length, 1);
  assert.match(t.ch.sent.find(s => /Calm down/.test(s.content || ''))?.content || '', /Calm down <@200000000000000009> \(ANTI CAPS\)/);
  t.store.setSetting(t.g.id, 'automod', { enabled: false }); const m2 = t.msg(v, 'ANOTHER LOUD MESSAGE HERE OK'); assert.equal((await t.am.onMessage(m2)).skipped, 'master_off'); assert.equal(m2.deleted, false);
});
test('automod pipeline: cooldown, test mode and webhook handling', async () => {
  const t = setup(); t.enable('char_spam', { punishment: 'timeout', cooldownSec: 60 });
  await t.am.onMessage(t.msg(t.u, 'a'.repeat(30))); await t.am.onMessage(t.msg(t.u, 'b'.repeat(30))); assert.equal(acts(t.g, 'timeout').length, 1, 'cooldown prevents repeated punishment');
  const v = addMember(t.g, '200000000000000010', {}); t.store.setSetting(t.g.id, 'engine', { testMode: true }); const m = t.msg(v, 'c'.repeat(30)); await t.am.onMessage(m); assert.equal(m.deleted, false, 'test mode does not delete'); assert.equal(acts(t.g, 'timeout').length, 1);
  t.store.setSetting(t.g.id, 'engine', { testMode: false }); t.enable('webhook_messages', { punishment: 'delete' }); const wm = t.msg({ user: { id: 'WH1', bot: true, username: 'hook' } }, '@everyone free stuff', { webhookId: 'WH1', member: null }); await t.am.onMessage(wm); assert.ok(wm.deleted);
});
test('automod: ghost ping — audit log distinguishes moderator deletions; uncertain cases never punish', async () => {
  const t = setup(); t.enable('ghost_ping', { punishment: 'warn' });
  const mk = id => { const m = t.msg(t.u, `hey <@${id}>`, { createdTimestamp: t.env.clock.t - 3000 }); m.mentions.users.set(id, { id }); return m; };
  const dm = await t.am.onMessageDelete(mk('300000000000000001')); assert.equal(dm.ghost.caseNo > 0, true); assert.equal(t.u.dms.length, 1, 'self-delete warned');
  t.env.advance(120000); t.g.audit(AL.MessageDelete, '300000000000000009', t.u.id); const mod = await t.am.onMessageDelete(mk('300000000000000002')); assert.equal(mod.ghost.skipped, 'moderator_delete'); assert.equal(t.u.dms.length, 1);
  t.env.advance(120000); t.g.members.me.roles.highest.permissions = new (require('discord.js').PermissionsBitField)(0n); const unc = await t.am.onMessageDelete(mk('300000000000000003')); assert.equal(unc.ghost.uncertain, true); assert.equal(t.u.dms.length, 1, 'no punishment on uncertainty');
});
test('automod: impersonation of owner/admins is detected, the real identity is not', async () => {
  const t = setup(); const ownerM = t.g.members.cache.get(t.g.ownerId); ownerM.user.username = 'BossMan'; ownerM.displayName = 'BossMan';
  const adminRole = makeRole(t.g, '400000000000000041', { perms: PF.Administrator, position: 5 }); const adm = addMember(t.g, '200000000000000020', { roles: [adminRole.id], username: 'Moderator Mike' });
  t.enable('impersonation', { punishment: 'warn' }); t.store.setSetting(t.g.id, 'automod', { protectedNames: ['AunXz Support'] });
  const fake = addMember(t.g, '200000000000000021', { username: 'B0ssMan' }); const r = await t.am.onProfile(fake); assert.ok(r?.caseNo, 'leet look-alike of owner'); assert.equal(fake.dms.length, 1);
  const fake2 = addMember(t.g, '200000000000000022', { username: 'x', nickname: 'Moderator Mike' }); assert.ok((await t.am.onProfile(fake2))?.caseNo, 'exact copy of admin name');
  const fake3 = addMember(t.g, '200000000000000023', { username: 'aunxz  support' }); assert.ok((await t.am.onProfile(fake3))?.caseNo, 'configured protected name');
  assert.equal(await t.am.onProfile(adm), null, 'real admin is not flagged'); assert.equal(await t.am.onProfile(ownerM), null);
  assert.equal(await t.am.onProfile(addMember(t.g, '200000000000000024', { username: 'Totally Different' })), null);
});
test('automod: text dry-run reports matches without acting (used by /security test)', () => {
  const t = setup(); t.enable('bypass_words'); const hits = t.am.dryRunText(t.g, 'you f u c k', t.u.id, { all: true }); assert.ok(hits.some(h => h.id === 'bypass_words' && h.enabled === true)); assert.ok(hits.some(h => h.id === 'profanity' && h.enabled === false));
});
