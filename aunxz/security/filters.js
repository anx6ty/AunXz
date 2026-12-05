'use strict';
// AunXz AutoMod — filter catalogue + pure detectors + anti-bypass normalisation.
// Detectors are pure: (analysis, cfg, env) -> null | { reason, evidence }.  Nothing here talks to Discord.

// ------------------------------------------------------------------ normalisation
const INVISIBLE = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0]/g;
const CONF = {};
const addConf = (to, chars) => { for (const c of chars) CONF[c] = to; };
addConf('a', 'аαａɑ'); addConf('e', 'еεе℮'); addConf('o', 'оοοဝ'); addConf('p', 'рρ'); addConf('c', 'сϲ');
addConf('x', 'хχ'); addConf('y', 'уγ'); addConf('i', 'іιı|'); addConf('s', 'ѕ'); addConf('j', 'ј'); addConf('d', 'ԁ');
addConf('g', 'ɡ'); addConf('v', 'νѵ'); addConf('k', 'κк'); addConf('n', 'ηп'); addConf('u', 'μυ'); addConf('t', 'τт');
addConf('h', 'һн'); addConf('m', 'м'); addConf('b', 'βв'); addConf('l', 'ӏ');
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '+': 't', '€': 'e' };
const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function baseNormalize(s) {
  s = String(s ?? '').normalize('NFKC').replace(INVISIBLE, '');
  s = s.normalize('NFD').replace(/\p{M}+/gu, '').normalize('NFC').toLowerCase();
  let out = '';
  for (const ch of s) out += CONF[ch] || ch;
  return out;
}
function joinSpaced(s) {
  return s.replace(/(?<![\p{L}\p{N}])(?:\p{L}[\s._\-*,|]{1,2}){2,}\p{L}(?![\p{L}\p{N}])/gu, m => m.replace(/[\s._\-*,|]/g, ''));
}
function leetMap(s) {
  return s.split(/(\s+)/).map(tok => {
    if (tok.length < 3 || !/\p{L}/u.test(tok) || !/[013457@$+€]|\p{L}!\p{L}/u.test(tok)) return tok;
    return tok.replace(/(?<=\p{L})!(?=\p{L})/gu, 'i').replace(/[013457@$+€]/g, c => LEET[c] || c);
  }).join('');
}
function normalizeText(s) {
  const base = baseNormalize(s);
  const spaced = joinSpaced(base);
  return { base, spaced, leet: leetMap(spaced) };
}
const reCache = new Map();
function tolerantRe(word) {
  let r = reCache.get(word);
  if (r) return r;
  const base = baseNormalize(word).replace(/[^\p{L}\p{N}]/gu, '');
  let src = '';
  for (const run of base.match(/(.)\1*/gsu) || []) src += run.length > 1 ? `${esc(run[0])}{${run.length},}` : `${esc(run[0])}+`;
  r = new RegExp(`(?<![\\p{L}\\p{N}])${src}(?![\\p{L}\\p{N}])`, 'u');
  if (reCache.size > 2000) reCache.clear();
  reCache.set(word, r);
  return r;
}
function plainRe(word) {
  const key = `p:${word}`;
  let r = reCache.get(key);
  if (!r) { r = new RegExp(`(?<![\\p{L}\\p{N}])${esc(word.toLowerCase())}(?![\\p{L}\\p{N}])`, 'u'); reCache.set(key, r); }
  return r;
}
// Returns { word, mode } where mode = 'plain' (exact) or 'bypass' (found only after normalisation).
function findWord(text, norm, words) {
  const lower = String(text || '').toLowerCase();
  for (const w of words || []) {
    const word = String(w || '').trim();
    if (word.length < 3) continue;
    if (plainRe(word).test(lower)) return { word, mode: 'plain' };
  }
  for (const w of words || []) {
    const word = String(w || '').trim();
    if (word.length < 3) continue;
    const re = tolerantRe(word);
    if (re.test(norm.base) || re.test(norm.spaced) || re.test(norm.leet)) return { word, mode: 'bypass' };
  }
  return null;
}

// ------------------------------------------------------------------ lists (deliberately small; admins extend them)
const PROFANITY = ['fuck', 'fucking', 'fucker', 'motherfucker', 'shit', 'bullshit', 'bitch', 'asshole', 'dick', 'cunt', 'bastard', 'piss', 'wanker', 'slut', 'whore'];
const INSULTS = ['idiot', 'stupid', 'moron', 'dumbass', 'loser', 'retard', 'imbecile', 'trash', 'scum', 'pathetic', 'ugly', 'worthless'];
const SHORTENERS = ['bit.ly', 'tinyurl.com', 'goo.gl', 'is.gd', 'cutt.ly', 'rb.gy', 'shorturl.at', 'ow.ly', 'buff.ly', 'tiny.cc', 't.ly', 'rebrand.ly', 'bl.ink', 'v.gd', 'shorte.st', 'adf.ly'];
const OFFICIAL = ['discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net', 'discord.media', 'discord.gift', 'steampowered.com', 'steamcommunity.com', 'roblox.com', 'youtube.com', 'youtu.be', 'twitch.tv', 'twitter.com', 'x.com', 'github.com', 'google.com', 'paypal.com', 'epicgames.com'];
const BRANDS = ['discord', 'steam', 'roblox', 'paypal', 'twitch', 'epicgames', 'nitro'];
const DANGEROUS_EXT = ['exe', 'scr', 'bat', 'cmd', 'com', 'pif', 'js', 'jse', 'vbs', 'vbe', 'wsf', 'ps1', 'msi', 'msp', 'jar', 'lnk', 'apk', 'hta', 'reg', 'dll', 'cpl', 'iso', 'dmg', 'sh', 'appimage'];
const DOC_EXT = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'txt', 'png', 'jpg', 'jpeg', 'gif', 'mp4', 'mov', 'mp3', 'zip'];
const PROMO = [/(join|check\s*out|visit)\s+(my|our|the)\s+(server|channel|community|site|website|store|shop)/i, /(subscribe|follow)\s+(to\s+)?(me|us|my|our)/i, /(dm|pm)\s+(me\s+)?for\s+(promo|ads?|advertis|collab|service|commission|cheap)/i, /\b(selling|buy\s+now|discount|promo\s*code|on\s+sale)\b/i, /(my|our)\s+(youtube|twitch|tiktok|instagram|onlyfans|patreon|telegram)/i, /(free|cheap)\s+(robux|v-?bucks|nitro|followers|subs|accounts?)/i];
const SCAM = [/free\s+(discord\s+)?nitro/i, /nitro\s+(gift|giveaway|drop)/i, /steam\s+(gift|giveaway|wallet)/i, /(claim|get|redeem)\s+(your\s+)?(free\s+)?(gift|reward|prize|airdrop)/i, /\bairdrop\b/i, /double\s+your\s+(crypto|btc|eth|money|investment)/i, /(dm|message)\s+me\s+(for|to)\s+(earn|invest|profit|trade)/i, /guaranteed\s+(profit|returns?|income)/i, /(seed\s*phrase|private\s*key|wallet\s*connect)/i, /you\s+(have\s+)?(been\s+)?(selected|chosen|won)/i, /(hacked|compromised)\s+account.*(click|verify)/i, /\b(crypto|btc|bitcoin)\b.*\b(invest|profit|signals?)\b/i];
const AFFILIATE_Q = /[?&](ref|referral|aff|affiliate|affid|tag|partner|promo|coupon|invite_code)=/i;
const TLDS = 'com|net|org|io|gg|xyz|ru|tk|ml|ga|cf|gq|top|club|info|me|co|link|click|site|online|live|shop|store|app|dev|ly|to|cc|ws|vip|bet|fun|cloud|gift|zip|mov|us|uk|de|fr|tv|ai';
const LINK_RE = new RegExp(`(?:https?:\\/\\/|www\\.)[^\\s<>"'\`]+|(?<![@\\w.-])(?:[a-z0-9-]+\\.)+(?:${TLDS})(?![\\w-])(?:\\/[^\\s<>"'\`]*)?`, 'gi');
const INVITE_RE = /(?:discord(?:app)?\.com\/invite|discord\.gg|discord\.me|dsc\.gg|invite\.gg)\/([a-z0-9-]{2,32})/gi;
const EXT_INVITE_RE = /(?:t\.me\/(?:joinchat\/)?[\w+-]{4,}|chat\.whatsapp\.com\/[\w]{10,}|signal\.group\/[\w#-]{6,}|(?:www\.)?guilded\.gg\/[\w-]+|slack\.com\/join|join\.skype\.com\/[\w]+)/gi;

function parseLinks(content) {
  const out = [];
  const seen = new Set();
  for (const raw0 of String(content || '').replace(/[<>]/g, ' ').match(LINK_RE) || []) {
    const raw = raw0.replace(/[),.;:!?]+$/, '');
    let url;
    try { url = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`); } catch { continue; }
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (!host.includes('.') || seen.has(raw)) continue;
    seen.add(raw);
    out.push({ raw, host, path: url.pathname + url.search, url: url.href, hasAuth: !!(url.username || url.password), isIp: /^\d{1,3}(\.\d{1,3}){3}$/.test(host) });
  }
  return out;
}
const domainIn = (host, list) => (list || []).some(d => { d = String(d).trim().toLowerCase().replace(/^www\./, ''); return d && (host === d || host.endsWith(`.${d}`)); });
function osa(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
// Lookalike analysis of a host against official domains.  Returns reason or null.
function lookalike(host, allow) {
  if (domainIn(host, OFFICIAL) || domainIn(host, allow)) return null;
  if (/(^|\.)xn--/.test(host)) return 'punycode (IDN) domain';
  const labels = host.split('.');
  const sld = labels.length > 1 ? labels[labels.length - 2] : labels[0];
  const clean = baseNormalize(sld).replace(/[^a-z0-9-]/g, '');
  const leeted = clean.replace(/[013457]/g, c => LEET[c]);
  for (const off of OFFICIAL) {
    const brand = off.split('.')[0];
    if (brand.length < 5) continue;
    if (clean !== brand && (osa(leeted, brand) <= 1 || osa(clean, brand) <= 1)) return `looks like ${off}`;
  }
  for (const b of BRANDS) if (b.length >= 5 && clean.includes(b) && clean !== b) return `contains brand "${b}" but is not official`;
  return null;
}

// ------------------------------------------------------------------ analysis
const EMOJI_RE = /<a?:\w{2,32}:\d{15,22}>|\p{Extended_Pictographic}/gu;
function extOf(name) { const m = /\.([a-z0-9]{1,8})$/i.exec(String(name || '')); return m ? m[1].toLowerCase() : ''; }
function kindOf(att) {
  const ct = String(att.contentType || '').toLowerCase(); const ext = extOf(att.name);
  if (ct === 'image/gif' || ext === 'gif') return 'gif';
  if (ct.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'heic'].includes(ext)) return 'image';
  if (ct.startsWith('video/') || ['mp4', 'mov', 'webm', 'mkv', 'avi'].includes(ext)) return 'video';
  return 'file';
}
function fnv(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }

function analyze(m) {
  const content = String(m.content || '');
  const norm = normalizeText(content);
  const letters = (content.match(/\p{L}/gu) || []).length;
  const caps = (content.match(/\p{Lu}/gu) || []).length;
  const attachments = (m.attachments || []).map(x => ({ name: x.name || '', ext: extOf(x.name), kind: kindOf(x), size: x.size || 0 }));
  const links = parseLinks(content);
  const invites = []; let im; INVITE_RE.lastIndex = 0;
  while ((im = INVITE_RE.exec(content))) invites.push(im[1].toLowerCase());
  const nonSpace = content.replace(/\s/g, '');
  const symbols = (nonSpace.match(/[^\p{L}\p{N}]/gu) || []).length;
  const stylized = (content.match(/[\u{1D400}-\u{1D7FF}\uFF21-\uFF3A\uFF41-\uFF5A\u24B6-\u24E9\u{1F130}-\u{1F189}]/gu) || []).length;
  const markRuns = (content.normalize('NFD').match(/[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]\p{M}{3,}/gu) || []).join('');
  const maxRun = Math.max(0, ...(content.match(/(.)\1+/gsu) || []).map(r => [...r].length));
  const punctRun = Math.max(0, ...(content.match(/[!?.,;:*~#$%^&()_+=\-]{2,}/g) || []).map(r => r.length));
  const roles = [...(m.mentions?.roles || [])];
  return {
    content, norm, len: [...content].length, lines: content.split('\n').filter(l => l.trim()).length || (content ? 1 : 0),
    letters, capsPct: letters ? (caps / letters) * 100 : 0,
    emojis: (content.match(EMOJI_RE) || []).length, stickers: m.stickers || 0, embeds: m.embeds || 0,
    attachments, attCount: attachments.length, users: m.mentions?.users || 0, roles,
    everyone: /@everyone/i.test(content), here: /@here\b/i.test(content),
    links, invites, extInvites: content.match(EXT_INVITE_RE) || [],
    spoilers: (content.match(/\|\|[^|]+\|\|/g) || []).length + attachments.filter(x => /^SPOILER_/i.test(x.name)).length,
    zalgo: [...markRuns.normalize('NFD').matchAll(/\p{M}/gu)].length,
    invisible: (content.match(INVISIBLE) || []).length,
    stylized, stylizedPct: letters ? (stylized / letters) * 100 : 0,
    symbolsPct: nonSpace.length ? (symbols / nonSpace.length) * 100 : 0, maxRun, punctRun,
    mixedScript: (norm.base === content.toLowerCase() ? content : content).split(/\s+/).filter(t => t.length >= 3 && /\p{Script=Latin}/u.test(t) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(t)).length,
    hash: fnv(norm.leet.replace(/\s+/g, ' ').trim()), isWebhook: !!m.webhookId, isBot: !!m.authorBot,
    accountAgeDays: m.accountAgeDays ?? null, joinedHours: m.joinedHours ?? null, channelId: m.channelId, hasContent: content.trim().length > 0
  };
}
// History record stored by the tracker for each message.
function toRecord(a, t, id) {
  return { t, id, ch: a.channelId, hash: a.hash, len: a.len, links: a.links.map(l => l.host + l.path), hosts: a.links.map(l => l.host), emojis: a.emojis, stickers: a.stickers,
    att: a.attachments.map(x => `${x.name}:${x.size}`), kinds: a.attachments.map(x => x.kind), mentions: a.users + a.roles.length, tail: a.norm.base.slice(-14), head: a.norm.base.slice(0, 14) };
}

// ------------------------------------------------------------------ tracker (bounded memory)
class Tracker {
  constructor(o = {}) { this.maxUsers = o.maxUsers || 5000; this.maxPer = o.maxPer || 60; this.keep = o.keepMs || 120000; this.users = new Map(); this.hashes = new Map(); }
  push(g, u, rec) {
    const k = `${g}:${u}`; let arr = this.users.get(k);
    if (!arr) { arr = []; this.users.set(k, arr); if (this.users.size > this.maxUsers) this.users.delete(this.users.keys().next().value); }
    arr.push(rec);
    while (arr.length > this.maxPer || (arr[0] && rec.t - arr[0].t > this.keep)) arr.shift();
    return arr;
  }
  recent(g, u, winSec, now = Date.now()) { return (this.users.get(`${g}:${u}`) || []).filter(r => now - r.t <= winSec * 1000); }
  pushHash(g, hash, u, t, age) {
    const k = `${g}:${hash}`; const arr = this.hashes.get(k) || [];
    arr.push({ u, t, age }); while (arr.length && t - arr[0].t > this.keep) arr.shift();
    this.hashes.set(k, arr); if (this.hashes.size > this.maxUsers) this.hashes.delete(this.hashes.keys().next().value);
  }
  usersWithHash(g, hash, winSec, now = Date.now()) { const m = new Map(); for (const e of this.hashes.get(`${g}:${hash}`) || []) if (now - e.t <= winSec * 1000) m.set(e.u, e.age); return m; }
  sweep(now = Date.now()) {
    for (const [k, arr] of this.users) { while (arr.length && now - arr[0].t > this.keep) arr.shift(); if (!arr.length) this.users.delete(k); }
    for (const [k, arr] of this.hashes) { while (arr.length && now - arr[0].t > this.keep) arr.shift(); if (!arr.length) this.hashes.delete(k); }
  }
}

// ------------------------------------------------------------------ catalogue
const FILTERS = [];
const FCATS = { spam: 'Spam Protection', text: 'Text Protection', link: 'Links & Advertisement', media: 'Media Protection', adv: 'Advanced Protection' };
function fl(cat, id, label, desc, o = {}) {
  FILTERS.push({ id, cat, label, desc, th: o.th ?? 1, win: o.win ?? 10, sev: o.sev ?? 1, lv: o.lv ?? 2, def: o.def || 'delete', thLabel: o.thl || 'count', target: o.target || 'message', only: o.only || null, x: o.x || [] });
}
// A. spam
fl('spam', 'spam', 'ANTI SPAM', 'Too many messages from one member in a short time.', { th: 5, win: 5, lv: 1, def: 'timeout', thl: 'messages' });
fl('spam', 'rapid', 'ANTI RAPID MESSAGES', 'Bursts of messages within a couple of seconds.', { th: 4, win: 2, def: 'delete', thl: 'messages' });
fl('spam', 'repeated', 'ANTI REPEATED MESSAGES', 'The same message repeated.', { th: 3, win: 30, lv: 1, def: 'timeout', thl: 'repeats' });
fl('spam', 'duplicate', 'ANTI DUPLICATE MESSAGES', 'The same message posted in several channels.', { th: 3, win: 30, lv: 1, sev: 2, def: 'timeout', thl: 'channels' });
fl('spam', 'flood', 'ANTI MESSAGE FLOOD', 'Too many characters sent in a short time.', { th: 2500, win: 10, def: 'delete', thl: 'characters' });
fl('spam', 'emoji_spam', 'ANTI EMOJI SPAM', 'Too many emojis in one message.', { th: 10, lv: 1, def: 'warn', thl: 'emojis' });
fl('spam', 'sticker_spam', 'ANTI STICKER SPAM', 'Too many stickers in a short time.', { th: 3, win: 10, def: 'delete', thl: 'stickers' });
fl('spam', 'attachment_spam', 'ANTI ATTACHMENT SPAM', 'Too many attachments in a short time.', { th: 6, win: 10, def: 'delete', thl: 'attachments' });
fl('spam', 'link_spam', 'ANTI LINK SPAM', 'Too many links in a short time.', { th: 4, win: 15, lv: 1, def: 'timeout', thl: 'links' });
fl('spam', 'mention_spam', 'ANTI MENTION SPAM', 'Too many mentions across recent messages.', { th: 8, win: 10, lv: 1, def: 'timeout', thl: 'mentions' });
fl('spam', 'char_spam', 'ANTI CHARACTER SPAM', 'One character repeated many times in a row.', { th: 15, lv: 1, def: 'delete', thl: 'repeated chars' });
fl('spam', 'zalgo', 'ANTI ZALGO', 'Stacked combining marks ("zalgo" text).', { th: 6, lv: 1, def: 'delete', thl: 'marks' });
fl('spam', 'empty', 'ANTI EMPTY MESSAGES', 'Messages containing only blank / invisible characters.', { th: 1, def: 'delete' });
fl('spam', 'wall_of_text', 'ANTI WALL OF TEXT', 'Extremely long messages.', { th: 1500, def: 'delete', thl: 'characters' });
fl('spam', 'copypaste', 'ANTI COPY-PASTE SPAM', 'The same long text posted by several members (copypasta).', { th: 2, win: 60, sev: 2, def: 'delete', thl: 'members', x: [{ k: 'minLen', label: 'Minimum length', def: 200 }] });
fl('spam', 'line_spam', 'ANTI LINE SPAM', 'Too many lines in one message.', { th: 15, def: 'delete', thl: 'lines' });
fl('spam', 'webhook_spam', 'ANTI WEBHOOK SPAM', 'A webhook posts too many messages.', { th: 6, win: 10, sev: 2, def: 'delete', thl: 'messages', only: 'webhook' });
fl('spam', 'reaction_spam', 'ANTI REACTION SPAM', 'Too many reactions added in a short time.', { th: 8, win: 10, def: 'timeout', thl: 'reactions', target: 'reaction' });
// B. text
fl('text', 'caps', 'ANTI CAPS', 'Too much capital-letter text.', { th: 70, lv: 1, def: 'delete', thl: '% capitals', x: [{ k: 'minLetters', label: 'Minimum letters', def: 10 }] });
fl('text', 'mass_mentions', 'ANTI MASS MENTIONS', 'Too many user/role mentions in one message.', { th: 5, lv: 1, sev: 2, def: 'timeout', thl: 'mentions' });
fl('text', 'everyone', 'ANTI @EVERYONE', 'Messages containing @everyone.', { lv: 1, def: 'delete' });
fl('text', 'here', 'ANTI @HERE', 'Messages containing @here.', { lv: 1, def: 'delete' });
fl('text', 'role_mentions', 'ANTI ROLE MENTIONS', 'Any role mention.', { lv: 3, def: 'delete', thl: 'roles' });
fl('text', 'mass_role_pings', 'ANTI MASS ROLE PINGS', 'Several roles pinged in one message.', { th: 3, lv: 2, sev: 2, def: 'timeout', thl: 'roles' });
fl('text', 'bad_words', 'ANTI BAD WORDS', 'Built-in profanity + insult lists.', { lv: 2, def: 'delete' });
fl('text', 'custom_words', 'ANTI CUSTOM WORDS', 'Your own blocked words (Advanced Settings).', { lv: 1, def: 'delete' });
fl('text', 'profanity', 'ANTI PROFANITY', 'Built-in profanity list.', { lv: 2, def: 'delete' });
fl('text', 'slurs', 'ANTI SLURS', 'Your slur list (Advanced Settings). AunXz ships no built-in slur list.', { lv: 1, sev: 2, def: 'timeout' });
fl('text', 'insults', 'ANTI INSULTS', 'Built-in insult list.', { lv: 3, def: 'delete' });
fl('text', 'bypass_words', 'ANTI BYPASS WORDS', 'Blocked words hidden with spacing, repeats, symbols, homoglyphs or split messages.', { lv: 2, def: 'delete' });
fl('text', 'unicode_abuse', 'ANTI UNICODE ABUSE', 'Stylised unicode letters (fullwidth, math, circled).', { th: 40, lv: 2, def: 'delete', thl: '% stylised' });
fl('text', 'invisible', 'ANTI INVISIBLE CHARACTERS', 'Zero-width / invisible characters.', { th: 3, lv: 1, def: 'delete', thl: 'characters' });
fl('text', 'spoofed', 'ANTI SPOOFED CHARACTERS', 'Words mixing Latin with look-alike Cyrillic/Greek letters.', { th: 1, lv: 2, def: 'delete', thl: 'words' });
fl('text', 'symbols', 'ANTI EXCESSIVE SYMBOLS', 'Messages made mostly of symbols.', { th: 60, lv: 3, def: 'delete', thl: '% symbols' });
fl('text', 'punctuation', 'ANTI EXCESSIVE PUNCTUATION', 'Long runs of punctuation.', { th: 8, lv: 2, def: 'delete', thl: 'characters' });
// C. links
fl('link', 'links', 'ANTI LINKS', 'Any link that is not on the domain allowlist.', { lv: 3, def: 'delete' });
fl('link', 'discord_invites', 'ANTI DISCORD INVITES', 'Discord invite links (allow specific codes in Advanced Settings).', { lv: 1, def: 'delete' });
fl('link', 'external_invites', 'ANTI EXTERNAL INVITES', 'Invites to other platforms (Telegram, WhatsApp, Signal, Guilded).', { lv: 2, def: 'delete' });
fl('link', 'advertisement', 'ANTI ADVERTISEMENT', 'Promotional phrasing together with a link or invite.', { lv: 1, def: 'delete' });
fl('link', 'website_ad', 'ANTI WEBSITE ADVERTISEMENT', 'Links from members who joined very recently.', { lv: 2, def: 'delete', x: [{ k: 'minHours', label: 'Hours since join', def: 24 }] });
fl('link', 'phishing', 'ANTI PHISHING', 'Phishing patterns: look-alike hosts, @-in-URL tricks, raw IPs, blocklisted domains.', { lv: 1, sev: 3, def: 'ban' });
fl('link', 'scam_links', 'ANTI SCAM LINKS', 'Scam wording (free nitro, airdrops, gifts) combined with a link.', { lv: 1, sev: 3, def: 'ban' });
fl('link', 'malicious_domains', 'ANTI MALICIOUS DOMAINS', 'Domains on your blocklist (no external reputation lookups).', { lv: 1, sev: 3, def: 'ban' });
fl('link', 'shorteners', 'ANTI URL SHORTENERS', 'Link shorteners that hide the destination.', { lv: 3, def: 'delete' });
fl('link', 'repeated_links', 'ANTI REPEATED LINKS', 'The same link posted repeatedly.', { th: 3, win: 60, lv: 2, def: 'delete', thl: 'repeats' });
fl('link', 'domain_spoofing', 'ANTI DOMAIN SPOOFING', 'Hosts that imitate official domains (typos, homoglyphs, punycode).', { lv: 1, sev: 3, def: 'ban' });
fl('link', 'unauthorized_promo', 'ANTI UNAUTHORIZED PROMOTION', 'Self-promotion phrasing without needing a link.', { lv: 2, def: 'delete' });
fl('link', 'affiliate', 'ANTI AFFILIATE SPAM', 'Affiliate / referral parameters in URLs.', { lv: 3, def: 'delete' });
// D. media
fl('media', 'image_spam', 'ANTI IMAGE SPAM', 'Too many images in a short time.', { th: 5, win: 10, lv: 2, def: 'delete', thl: 'images' });
fl('media', 'video_spam', 'ANTI VIDEO SPAM', 'Too many videos in a short time.', { th: 3, win: 15, lv: 2, def: 'delete', thl: 'videos' });
fl('media', 'gif_spam', 'ANTI GIF SPAM', 'Too many GIFs (attachments or Tenor/Giphy links).', { th: 4, win: 10, lv: 2, def: 'delete', thl: 'GIFs' });
fl('media', 'file_spam', 'ANTI FILE SPAM', 'Too many non-media files in a short time.', { th: 3, win: 15, lv: 2, def: 'delete', thl: 'files' });
fl('media', 'suspicious_attachments', 'ANTI SUSPICIOUS ATTACHMENTS', 'Executable/script file types and double extensions (by file name only; contents are not scanned).', { lv: 1, sev: 2, def: 'delete' });
fl('media', 'excessive_media', 'ANTI EXCESSIVE MEDIA', 'Too many attachments in a single message.', { th: 8, lv: 2, def: 'delete', thl: 'attachments' });
fl('media', 'repeated_attachments', 'ANTI REPEATED ATTACHMENTS', 'The same attachment (name and size) repeated.', { th: 3, win: 60, lv: 2, def: 'delete', thl: 'repeats' });
fl('media', 'spoiler_spam', 'ANTI SPOILER SPAM', 'Too many spoiler tags / spoiler attachments.', { th: 6, lv: 2, def: 'delete', thl: 'spoilers' });
// E. advanced
fl('adv', 'ghost_ping', 'ANTI GHOST PING', 'A message with mentions is deleted soon after posting (self-deletes only; moderator deletes are excluded via audit log).', { th: 1, sev: 2, lv: 2, def: 'warn', target: 'event', x: [{ k: 'seconds', label: 'Max message age (sec)', def: 30 }] });
fl('adv', 'mass_edit', 'ANTI MASS EDIT', 'Many message edits in a short time.', { th: 6, win: 10, lv: 3, def: 'timeout', target: 'event', thl: 'edits' });
fl('adv', 'mass_delete', 'ANTI MASS DELETE', 'A member deletes many of their own messages quickly.', { th: 10, win: 10, sev: 2, lv: 3, def: 'timeout', target: 'event', thl: 'deletions' });
fl('adv', 'webhook_messages', 'ANTI SUSPICIOUS WEBHOOK MESSAGES', 'Webhook messages with @everyone, mass mentions, invites or scam wording.', { th: 5, sev: 2, lv: 1, def: 'delete', only: 'webhook', thl: 'mentions' });
fl('adv', 'impersonation', 'ANTI IMPERSONATION', 'Names that imitate the owner, admins, moderators, trusted bots or protected identities.', { sev: 3, lv: 1, def: 'quarantine', target: 'member' });
fl('adv', 'nickname_abuse', 'ANTI NICKNAME ABUSE', 'Nicknames with invites, links, zalgo, invisible characters, hoisting symbols or blocked words.', { sev: 2, lv: 2, def: 'warn', target: 'member' });
fl('adv', 'profile_ad', 'ANTI PROFILE ADVERTISEMENT', 'Advertising in usernames / display names.', { sev: 2, lv: 2, def: 'warn', target: 'member' });
fl('adv', 'raid_messages', 'ANTI RAID MESSAGES', 'Fresh members posting links, invites or mass mentions.', { th: 5, sev: 2, lv: 2, def: 'timeout', thl: 'mentions', x: [{ k: 'minutes', label: 'Minutes since join', def: 10 }] });
fl('adv', 'new_account_spam', 'ANTI NEW ACCOUNT SPAM', 'Very young accounts that burst messages or post links.', { th: 4, win: 10, sev: 2, lv: 2, def: 'timeout', thl: 'messages', x: [{ k: 'maxDays', label: 'Max account age (days)', def: 3 }] });
fl('adv', 'scam_patterns', 'ANTI SCAM MESSAGE PATTERNS', 'Known scam phrasing, scored (no link needed).', { th: 2, sev: 3, lv: 1, def: 'ban', thl: 'score' });
fl('adv', 'bot_spam', 'ANTI BOT MESSAGE SPAM', 'A bot posts too many messages.', { th: 8, win: 10, sev: 2, lv: 3, def: 'delete', only: 'bot', thl: 'messages' });
fl('adv', 'unauthorized_role_pings', 'ANTI UNAUTHORIZED ROLE PINGS', 'Pinging protected / staff roles without permission.', { th: 1, lv: 2, def: 'delete', thl: 'roles' });
const FILTER_BY_ID = Object.fromEntries(FILTERS.map(f => [f.id, f]));

function filterPunishments(f) {
  if (f.only) return ['delete', 'warn'];
  if (f.target === 'member') return f.sev >= 3 ? ['warn', 'timeout', 'quarantine', 'kick', 'ban'] : ['warn', 'timeout', 'quarantine', 'kick'];
  if (f.target === 'event') return f.sev >= 3 ? ['warn', 'timeout', 'kick', 'ban'] : ['warn', 'timeout', 'kick'];
  if (f.target === 'reaction') return ['warn', 'timeout', 'kick'];
  if (f.sev <= 1) return ['delete', 'warn', 'timeout'];
  if (f.sev === 2) return ['delete', 'warn', 'timeout', 'kick', 'quarantine'];
  return ['delete', 'warn', 'timeout', 'kick', 'quarantine', 'ban'];
}

// ------------------------------------------------------------------ detectors
const hit = (reason, evidence) => ({ reason, evidence: evidence || {} });
const sum = (arr, f) => arr.reduce((a, r) => a + f(r), 0);
const countKind = (recs, k) => sum(recs, r => r.kinds.filter(x => x === k).length);
const GIF_HOSTS = ['tenor.com', 'giphy.com', 'media.tenor.com', 'imgur.com/gallery'];
const nonAllowed = (a, G) => a.links.filter(l => !domainIn(l.host, G.allowDomains));
const wordHit = (a, words) => findWord(a.content, a.norm, words);
const D = {};
D.spam = (a, c, e) => { const n = e.recent(c.win).length; return n >= c.th ? hit(`${n} messages in ${c.win}s`, { count: n }) : null; };
D.rapid = (a, c, e) => { const n = e.recent(c.win).length; return n >= c.th ? hit(`${n} messages in ${c.win}s`, { count: n }) : null; };
D.repeated = (a, c, e) => { if (!a.hasContent || a.len < 2) return null; const n = e.recent(c.win).filter(r => r.hash === a.hash).length; return n >= c.th ? hit(`Same message ${n}x in ${c.win}s`, { count: n }) : null; };
D.duplicate = (a, c, e) => { if (!a.hasContent || a.len < 4) return null; const ch = new Set(e.recent(c.win).filter(r => r.hash === a.hash).map(r => r.ch)); return ch.size >= c.th ? hit(`Same message in ${ch.size} channels in ${c.win}s`, { channels: [...ch] }) : null; };
D.flood = (a, c, e) => { const n = sum(e.recent(c.win), r => r.len); return n >= c.th ? hit(`${n} characters in ${c.win}s`, { chars: n }) : null; };
D.emoji_spam = (a, c) => a.emojis >= c.th ? hit(`${a.emojis} emojis in one message`, { emojis: a.emojis }) : null;
D.sticker_spam = (a, c, e) => { const n = sum(e.recent(c.win), r => r.stickers); return n >= c.th ? hit(`${n} stickers in ${c.win}s`, { count: n }) : null; };
D.attachment_spam = (a, c, e) => { const n = sum(e.recent(c.win), r => r.att.length); return n >= c.th ? hit(`${n} attachments in ${c.win}s`, { count: n }) : null; };
D.link_spam = (a, c, e) => { if (!a.links.length) return null; const n = sum(e.recent(c.win), r => r.links.length); return n >= c.th ? hit(`${n} links in ${c.win}s`, { count: n }) : null; };
D.mention_spam = (a, c, e) => { if (!(a.users + a.roles.length)) return null; const n = sum(e.recent(c.win), r => r.mentions); return n >= c.th ? hit(`${n} mentions in ${c.win}s`, { count: n }) : null; };
D.char_spam = (a, c) => a.maxRun >= c.th ? hit(`A character repeated ${a.maxRun} times`, { run: a.maxRun }) : null;
D.zalgo = (a, c) => a.zalgo >= c.th ? hit(`${a.zalgo} stacked combining marks`, { marks: a.zalgo }) : null;
D.empty = a => (!a.hasContent || !a.norm.base.replace(/[\s\p{Cf}]/gu, '').length) && !a.attCount && !a.stickers && !a.embeds && a.content.length > 0 ? hit('Message has no visible content') : null;
D.wall_of_text = (a, c) => a.len >= c.th ? hit(`${a.len} characters`, { len: a.len }) : null;
D.copypaste = (a, c, e) => { if (a.len < (c.x.minLen || 200)) return null; const u = e.usersWithHash(c.win); return u.size >= c.th ? hit(`Identical long text from ${u.size} members in ${c.win}s`, { members: [...u.keys()] }) : null; };
D.line_spam = (a, c) => a.lines >= c.th ? hit(`${a.lines} lines`, { lines: a.lines }) : null;
D.reaction_spam = (a, c, e) => { const n = e.recent(c.win).length; return n >= c.th ? hit(`${n} reactions in ${c.win}s`, { count: n }) : null; };
D.webhook_spam = (a, c, e) => { if (!a.isWebhook) return null; const n = e.recent(c.win).length; return n >= c.th ? hit(`${n} webhook messages in ${c.win}s`, { count: n }) : null; };
D.caps = (a, c) => a.letters >= (c.x.minLetters || 10) && a.capsPct >= c.th ? hit(`${Math.round(a.capsPct)}% capitals`, { pct: Math.round(a.capsPct) }) : null;
D.mass_mentions = (a, c) => { const n = a.users + a.roles.length; return n >= c.th ? hit(`${n} mentions in one message`, { count: n }) : null; };
D.everyone = a => a.everyone ? hit('@everyone in message') : null;
D.here = a => a.here ? hit('@here in message') : null;
D.role_mentions = (a, c) => a.roles.length >= c.th ? hit(`${a.roles.length} role mention(s)`, { roles: a.roles }) : null;
D.mass_role_pings = (a, c) => a.roles.length >= c.th ? hit(`${a.roles.length} roles pinged`, { roles: a.roles }) : null;
const wordFilter = (list) => (a, c, e) => { const r = wordHit(a, typeof list === 'function' ? list(e.G) : list); return r ? hit(`Blocked word (${r.mode})`, { word: r.word, mode: r.mode }) : null; };
D.bad_words = wordFilter(G => [...PROFANITY, ...INSULTS, ...(G.badWords || [])]);
D.custom_words = wordFilter(G => G.customWords || []);
D.profanity = wordFilter(G => [...PROFANITY]);
D.slurs = wordFilter(G => G.slurWords || []);
D.insults = wordFilter(G => [...INSULTS]);
D.bypass_words = (a, c, e) => {
  const G = e.G; const words = [...PROFANITY, ...INSULTS, ...(G.badWords || []), ...(G.customWords || []), ...(G.slurWords || [])];
  const r = wordHit(a, words);
  if (r && r.mode === 'bypass') return hit('Blocked word hidden by obfuscation', { word: r.word });
  if (!r) { // split across two messages: tail of previous + head of this one
    const prev = e.recent(10).filter(x => x.id !== a.id).slice(-1)[0]; const head = a.norm.base.split(/\s+/)[0];
    if (prev && head && prev.tail) {
      const tailTok = prev.tail.split(/\s+/).pop(); const joined = baseNormalize(tailTok + head);
      for (const w of words) { const ww = baseNormalize(w).replace(/[^\p{L}\p{N}]/gu, ''); if (ww.length >= 4 && joined.includes(ww) && !tailTok.includes(ww) && !head.includes(ww)) return hit('Blocked word split across two messages', { word: w }); }
    }
  }
  return null;
};
D.unicode_abuse = (a, c) => a.stylized >= 6 && a.stylizedPct >= c.th ? hit(`${Math.round(a.stylizedPct)}% stylised unicode letters`, { pct: Math.round(a.stylizedPct) }) : null;
D.invisible = (a, c) => a.invisible >= c.th ? hit(`${a.invisible} invisible characters`, { count: a.invisible }) : null;
D.spoofed = (a, c) => a.mixedScript >= c.th ? hit(`${a.mixedScript} word(s) mix Latin with look-alike letters`, { words: a.mixedScript }) : null;
D.symbols = (a, c) => a.len >= 10 && a.symbolsPct >= c.th ? hit(`${Math.round(a.symbolsPct)}% symbols`, { pct: Math.round(a.symbolsPct) }) : null;
D.punctuation = (a, c) => a.punctRun >= c.th ? hit(`Punctuation run of ${a.punctRun}`, { run: a.punctRun }) : null;
D.links = (a, c, e) => { const l = nonAllowed(a, e.G); return l.length >= c.th ? hit(`${l.length} link(s) not on the allowlist`, { hosts: l.map(x => x.host) }) : null; };
D.discord_invites = (a, c, e) => { const bad = a.invites.filter(code => !(e.G.allowedInvites || []).map(x => String(x).toLowerCase()).includes(code)); return bad.length ? hit('Discord invite link', { codes: bad }) : null; };
D.external_invites = a => a.extInvites.length ? hit('External platform invite', { invites: a.extInvites.slice(0, 3) }) : null;
D.advertisement = (a, c, e) => { const promo = PROMO.some(r => r.test(a.content)); const l = nonAllowed(a, e.G); return promo && (l.length || a.invites.length || a.extInvites.length) ? hit('Promotional text with a link/invite', { hosts: l.map(x => x.host) }) : null; };
D.website_ad = (a, c, e) => { const l = nonAllowed(a, e.G); return l.length && a.joinedHours != null && a.joinedHours < (c.x.minHours || 24) ? hit(`Link posted ${Math.round(a.joinedHours)}h after joining`, { hosts: l.map(x => x.host) }) : null; };
D.phishing = (a, c, e) => {
  for (const l of a.links) {
    if (domainIn(l.host, e.G.allowDomains)) continue;
    if (domainIn(l.host, e.G.blockDomains)) return hit('Blocklisted domain', { host: l.host });
    if (l.hasAuth) return hit('Credentials/@ trick in URL', { url: l.raw });
    if (l.isIp && /nitro|steam|discord|login|verify|gift/i.test(l.path)) return hit('Raw IP address with phishing-style path', { url: l.raw });
    const look = lookalike(l.host, e.G.allowDomains);
    if (look && /nitro|gift|steam|login|verify|free|claim|airdrop/i.test(l.raw)) return hit(`Look-alike host with lure keywords (${look})`, { host: l.host });
    if (!domainIn(l.host, OFFICIAL) && /(?:discord|steam)[^/]*(?:nitro|gift)|(?:nitro|gift)[^/]*(?:discord|steam)/i.test(l.host)) return hit('Nitro/gift lure on a non-official host', { host: l.host });
  }
  return null;
};
D.scam_links = (a, c, e) => { const l = nonAllowed(a, e.G); if (!l.length) return null; const s = SCAM.filter(r => r.test(a.content)).length; return s >= 1 ? hit(`Scam wording with a link (${s} pattern${s > 1 ? 's' : ''})`, { hosts: l.map(x => x.host) }) : null; };
D.malicious_domains = (a, c, e) => { const l = a.links.find(x => domainIn(x.host, e.G.blockDomains) && !domainIn(x.host, e.G.allowDomains)); return l ? hit('Domain on blocklist', { host: l.host }) : null; };
D.shorteners = (a, c, e) => { const l = a.links.find(x => domainIn(x.host, SHORTENERS) && !domainIn(x.host, e.G.allowDomains)); return l ? hit('URL shortener', { host: l.host }) : null; };
D.repeated_links = (a, c, e) => { for (const l of a.links) { const key = l.host + l.path; const n = e.recent(c.win).filter(r => r.links.includes(key)).length; if (n >= c.th) return hit(`Same link ${n}x in ${c.win}s`, { host: l.host }); } return null; };
D.domain_spoofing = (a, c, e) => { for (const l of a.links) { const r = lookalike(l.host, e.G.allowDomains); if (r) return hit(`Suspicious host: ${r}`, { host: l.host }); } return null; };
D.unauthorized_promo = a => PROMO.some(r => r.test(a.content)) ? hit('Self-promotion phrasing') : null;
D.affiliate = (a, c, e) => { const l = a.links.find(x => AFFILIATE_Q.test(x.path) && !domainIn(x.host, e.G.allowDomains)); return l ? hit('Affiliate/referral parameter', { host: l.host }) : null; };
const kindSpam = (k) => (a, c, e) => { const n = a.attachments.filter(x => x.kind === k).length; if (!n) return null; const t = countKind(e.recent(c.win), k); return t >= c.th ? hit(`${t} ${k}s in ${c.win}s`, { count: t }) : null; };
D.image_spam = kindSpam('image'); D.video_spam = kindSpam('video'); D.file_spam = kindSpam('file');
D.gif_spam = (a, c, e) => { const n = a.attachments.filter(x => x.kind === 'gif').length + a.links.filter(l => domainIn(l.host, GIF_HOSTS)).length; if (!n) return null; const t = countKind(e.recent(c.win), 'gif') + sum(e.recent(c.win), r => r.hosts.filter(h => domainIn(h, GIF_HOSTS)).length); return t >= c.th ? hit(`${t} GIFs in ${c.win}s`, { count: t }) : null; };
D.suspicious_attachments = a => { for (const f of a.attachments) { const parts = f.name.toLowerCase().split('.'); const dbl = parts.length > 2 && DOC_EXT.includes(parts[parts.length - 2]) && DANGEROUS_EXT.includes(parts[parts.length - 1]); if (DANGEROUS_EXT.includes(f.ext) || dbl) return hit(dbl ? 'Double extension' : 'Executable/script file type', { file: f.name }); } return null; };
D.excessive_media = (a, c) => a.attCount >= c.th ? hit(`${a.attCount} attachments in one message`, { count: a.attCount }) : null;
D.repeated_attachments = (a, c, e) => { if (!a.attCount) return null; const recs = e.recent(c.win); for (const f of a.attachments) { const key = `${f.name}:${f.size}`; const n = recs.filter(r => r.att.includes(key)).length; if (n >= c.th) return hit(`Attachment repeated ${n}x`, { file: f.name }); } return null; };
D.spoiler_spam = (a, c) => a.spoilers >= c.th ? hit(`${a.spoilers} spoilers`, { count: a.spoilers }) : null;
D.ghost_ping = (a, c) => (a.users + a.roles.length > 0 || a.everyone || a.here) && a.ageSec != null && a.ageSec <= (c.x.seconds || 30) ? hit('Mention message deleted shortly after posting', { ageSec: a.ageSec }) : null;
D.mass_edit = (a, c, e) => { const n = e.recent(c.win).length; return n >= c.th ? hit(`${n} edits in ${c.win}s`, { count: n }) : null; };
D.mass_delete = (a, c, e) => { const n = e.recent(c.win).length; return n >= c.th ? hit(`${n} self-deleted messages in ${c.win}s`, { count: n }) : null; };
D.webhook_messages = (a, c) => { if (!a.isWebhook) return null; if (a.everyone || a.here) return hit('Webhook message with @everyone/@here'); if (a.users + a.roles.length >= c.th) return hit('Webhook mass mentions'); if (a.invites.length) return hit('Webhook posting invites'); if (SCAM.some(r => r.test(a.content))) return hit('Webhook scam wording'); return null; };
D.raid_messages = (a, c) => { if (a.joinedHours == null || a.joinedHours * 60 > (c.x.minutes || 10)) return null; if (a.invites.length || a.extInvites.length) return hit('Fresh member posting invites', { minutes: Math.round(a.joinedHours * 60) }); if (a.everyone || a.here) return hit('Fresh member using @everyone/@here'); if (a.users + a.roles.length >= c.th) return hit('Fresh member mass mentions'); if (a.links.length) return hit('Fresh member posting links'); return null; };
D.new_account_spam = (a, c, e) => { if (a.accountAgeDays == null || a.accountAgeDays > (c.x.maxDays || 3)) return null; const n = e.recent(c.win).length; if (n >= c.th) return hit(`New account (${a.accountAgeDays.toFixed(1)}d) sent ${n} messages in ${c.win}s`, { count: n }); if (a.links.length && a.invites.length) return hit('New account posting links and invites'); return null; };
D.scam_patterns = (a, c) => { const hits = SCAM.filter(r => r.test(a.content)).length; const score = hits + (a.links.length ? 1 : 0) + (a.everyone ? 1 : 0); return hits >= 1 && score >= c.th ? hit(`Scam phrasing score ${score}`, { score, patterns: hits }) : null; };
D.bot_spam = (a, c, e) => { if (!a.isBot || a.isWebhook) return null; const n = e.recent(c.win).length; return n >= c.th ? hit(`Bot sent ${n} messages in ${c.win}s`, { count: n }) : null; };
D.unauthorized_role_pings = (a, c, e) => { const prot = (e.G.protectedRoles || []); const hitRoles = a.roles.filter(r => prot.includes(r)); return hitRoles.length >= c.th ? hit('Pinged protected role(s)', { roles: hitRoles }) : null; };
// ---- member-profile detectors.  a = { profile: { userId, names:[...], ownerId, protectedIdentities:[{id,names:[..]}], protectedNames:[..] } }
function profileNames(p) { return (p.names || []).filter(Boolean); }
D.impersonation = (a, c, e) => {
  const p = a.profile; if (!p) return null;
  const ids = [...(p.protectedIdentities || [])];
  for (const n of e.G.protectedNames || []) ids.push({ id: null, names: [n] });
  for (const mine of profileNames(p)) {
    const m = baseNormalize(mine).replace(/[^\p{L}\p{N}]/gu, ''); const m2 = leetMap(baseNormalize(mine)).replace(/[^\p{L}\p{N}]/gu, '');
    if (m.length < 4) continue;
    for (const id of ids) {
      if (id.id && id.id === p.userId) continue;
      for (const name of id.names || []) {
        const t = baseNormalize(name).replace(/[^\p{L}\p{N}]/gu, '');
        if (t.length < 4) continue;
        const exactDiff = mine.normalize('NFKC').toLowerCase() !== String(name).normalize('NFKC').toLowerCase() || true;
        if ((m === t || m2 === t) && exactDiff) return hit(`Name "${mine}" imitates a protected identity`, { name: mine, target: name, targetId: id.id });
        if (t.length >= 6 && (osa(m, t) <= 1 || osa(m2, t) <= 1)) return hit(`Name "${mine}" is near-identical to a protected identity`, { name: mine, target: name, targetId: id.id });
      }
    }
  }
  return null;
};
D.nickname_abuse = (a, c, e) => {
  const p = a.profile; if (!p) return null;
  for (const n of profileNames(p)) {
    const an = analyze({ content: n });
    if (an.invites.length || an.links.length) return hit('Invite/link in name', { name: n });
    if (an.zalgo >= 6) return hit('Zalgo text in name', { name: n });
    if (an.invisible >= 2) return hit('Invisible characters in name', { name: n });
    if (/^[!"#$%&'()*+,\-./:;<=>?@[\]^_`{|}~]/.test(n.trim()) && p.hoist !== false) return hit('Hoisting symbol at start of name', { name: n });
    const w = findWord(n, an.norm, [...PROFANITY, ...(e.G.customWords || []), ...(e.G.slurWords || [])]);
    if (w) return hit('Blocked word in name', { name: n });
  }
  return null;
};
D.profile_ad = (a, c, e) => { const p = a.profile; if (!p) return null; for (const n of profileNames(p)) { const an = analyze({ content: n }); if (an.invites.length || an.extInvites.length || PROMO.some(r => r.test(n)) || /(?:^|\s)(?:dm|pm)\s+(?:me|for)\b/i.test(n) || (an.links.length && !an.links.every(l => domainIn(l.host, e.G.allowDomains)))) return hit('Advertising in name', { name: n }); } return null; };

const DETECTORS = D;
function resolveCfg(f, row) {
  const x = {}; for (const ex of f.x) x[ex.k] = Number(row?.settings?.x?.[ex.k] ?? ex.def);
  return { th: Number(row?.threshold ?? f.th), win: Number(row?.windowSec ?? f.win), x };
}

module.exports = {
  FILTERS, FILTER_BY_ID, FCATS, DETECTORS, filterPunishments, resolveCfg, analyze, toRecord, Tracker,
  normalizeText, baseNormalize, findWord, parseLinks, lookalike, domainIn, osa, PROFANITY, INSULTS, SHORTENERS, OFFICIAL, SCAM, fnv
};
