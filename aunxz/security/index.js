'use strict';
// AunXz Security System — composition root.  Plain CommonJS; integrates with the existing bundle via install()/attach().
const { Events } = require('discord.js');
const { Store } = require('./store');
const { Core } = require('./core');
const { Antinuke } = require('./antinuke');
const { Automod } = require('./automod');
const { Raid } = require('./raid');
const { Lockdown } = require('./lockdown');
const { Verification } = require('./verification');
const { Tools, SECTIONS } = require('./tools');
const { Panels } = require('./panels');
const { Router, buildCommands } = require('./router');

const REPLACED = ['antinuke', 'automod']; // legacy commands superseded by the rebuilt dashboards
let current = null;

function create({ sqlite, client = null, now, sleep, auditDelays, queueGap, legacy = {} } = {}) {
  const store = new Store(sqlite, { now });
  const core = new Core({ store, client, now, sleep, auditDelays, queueGap });
  const lockdown = new Lockdown(core);
  const antinuke = new Antinuke(core, { client });
  const automod = new Automod(core);
  const raid = new Raid(core, lockdown);
  const verification = new Verification(core, raid, lockdown);
  const tools = new Tools(core, { verification });
  const sec = { store, core, antinuke, automod, raid, lockdown, verification, tools, client, legacyConfig: legacy.antinukeConfig || null, attached: false };
  core.hooks.lockdown = (guild, level, reason, by) => lockdown.activate(guild, level, reason, by);
  if (legacy.addWarn) core.hooks.warn = (guild, userId, reason) => { try { legacy.addWarn(guild.id, userId, guild.client?.user?.id || 'aunxz', `[AunXz Security] ${reason || 'violation'}`); } catch { /* optional */ } };
  if (legacy.isWhitelisted) core.hooks.legacyWhitelist = (g, u) => { try { return !!legacy.isWhitelisted(g, u); } catch { return false; } };
  sec.panels = new Panels(sec); sec.router = new Router(sec, sec.panels); sec.commands = buildCommands(sec.router);
  return sec;
}

/** Called at module load by the bundle: builds the system and registers the commands (replacing superseded legacy ones). */
function install(commands, sqlite, legacy) {
  current = create({ sqlite, legacy });
  for (const name of REPLACED) { const idx = commands.findIndex(c => c?.data?.name === name); if (idx >= 0) commands.splice(idx, 1); }
  for (const c of current.commands) { const idx = commands.findIndex(x => x?.data?.name === c.data.name); if (idx >= 0) commands.splice(idx, 1); commands.push(c); }
  return current;
}

function autoBackupTick(sec, client) {
  for (const guild of client.guilds.cache.values()) {
    try {
      const g = guild.id; const touched = sec.store.db.prepare('SELECT MAX(updatedAt) t FROM sec_modules WHERE guildId=?').get(g).t || sec.store.db.prepare('SELECT MAX(updatedAt) t FROM sec_settings WHERE guildId=?').get(g).t;
      if (!touched) continue;
      const last = sec.store.db.prepare("SELECT MAX(createdAt) t FROM sec_backups WHERE guildId=? AND kind='auto'").get(g).t || 0;
      if (touched > last && sec.store.now() - last > 86400000) sec.tools.createBackup(guild, 'Daily automatic snapshot', SECTIONS, null, 'auto');
    } catch (e) { console.warn('[security] auto-backup failed:', e.message); }
  }
}

/** Registers gateway listeners and background sweeps. Safe to call once per client. */
function attach(client) {
  const sec = current; if (!sec || sec.attached) return sec; sec.attached = true; sec.client = client; sec.core.client = client; sec.antinuke.opts.client = client;
  sec.antinuke.attach(client); sec.automod.attach(client); sec.raid.attach(client); sec.verification.attach(client);
  const safe = (name, fn) => async () => { try { await fn(); } catch (e) { console.warn(`[security] ${name}:`, e?.message || e); } };
  const timers = [
    setInterval(safe('verification sweep', () => sec.verification.sweep(client)), 60000), setInterval(safe('raid sweep', () => sec.raid.sweep(client)), 30000),
    setInterval(safe('lockdown sweep', () => sec.lockdown.sweep(client)), 60000), setInterval(safe('engine sweep', async () => { sec.antinuke.sweep(); sec.automod.sweep(); }), 60000),
    setInterval(safe('auto backup', async () => { autoBackupTick(sec, client); }), 6 * 3600000), setInterval(safe('purge', async () => { for (const g of client.guilds.cache.keys()) sec.store.purgeOld(90); }), 24 * 3600000)
  ];
  for (const t of timers) t.unref?.();
  sec.timers = timers;
  const onReady = safe('ready', async () => {
    for (const guild of client.guilds.cache.values()) { if (sec.store.getSetting(guild.id, 'raid').enabled && sec.store.getModule(guild.id, 'raid', 'invite_raid').enabled) await sec.raid.refreshInvites(guild); }
    await sec.verification.sweep(client); // bot-restart recovery: expired sessions are cleaned immediately
    await sec.raid.sweep(client); await sec.lockdown.sweep(client);
  });
  if (client.isReady?.()) onReady(); else client.once(Events.ClientReady, onReady);
  return sec;
}
async function handleInteraction(i) { if (!current || !i.customId?.startsWith('sec:')) return false; return current.router.handle(i); }
async function handleAutocomplete(i) { if (!current) return false; return current.router.handleAutocomplete(i); }
function engineActive(guildId, system = 'antinuke') { try { return !!current && !!current.store.getSetting(guildId, system).enabled; } catch { return false; } }
function stop() { if (current?.timers) for (const t of current.timers) clearInterval(t); }

module.exports = { create, install, attach, handleInteraction, handleAutocomplete, engineActive, stop, get current() { return current; } };
