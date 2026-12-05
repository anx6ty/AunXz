'use strict';
// AunXz Security — component/modal router and slash-command execution.
const { SlashCommandBuilder, PermissionFlagsBits: PF } = require('discord.js');
const C = require('./catalog');
const F = require('./filters');
const ui = require('./ui');
const { ConfigError, LOG_CATS, validPunishments } = require('./store');
const { LEVELS } = require('./lockdown');
const { SECTIONS, RANGES } = require('./tools');
const { SYS, row, btn, modal, csv, ids, num, catKeys } = require('./panels');

const ADMIN_AREAS = new Set(['ps', 'rc', 'bk', 'wl']);
const meta = (sys, id) => (sys === 'antinuke' ? C.ANTINUKE_BY_ID : sys === 'automod' ? F.FILTER_BY_ID : C.RAID_BY_ID)[id];

class Router {
  constructor(sec, panels) { this.sec = sec; this.p = panels; }
  get store() { return this.sec.store; }

  async cfgLog(i, text) { try { await this.sec.core.sendLog(i.guild, 'config', { embeds: [ui.embed({ title: 'Configuration Changed', description: `${ui.mention(i.user.id)}: ${ui.clip(text, 500)}`, color: C.BRAND.info })] }); } catch { /* optional */ } }
  setting(i, key, patch, text) { this.store.setSetting(i.guildId, key, patch, i.user.id); if (text) this.cfgLog(i, text); }

  // ------------------------------------------------------------------ entry point for every sec: interaction
  async handle(i) {
    const id = i.customId; if (!id?.startsWith('sec:')) return false;
    if (id.startsWith('sec:vf:')) return this.sec.verification.handle(i);
    const parts = id.split(':'); const area = parts[1];
    try {
      if (!i.guild) { await this.p.fail(i, 'Server only', 'Security panels only work inside a server.'); return true; }
      if (!this.p.canConfigure(i)) { await this.p.deny(i); return true; }
      if (ADMIN_AREAS.has(area) && !this.p.isAdmin(i)) { await this.p.deny(i, true); return true; }
      await this.route(i, area, parts.slice(2));
    } catch (e) {
      if (e instanceof ConfigError) await this.p.fail(i, 'Invalid value', e.message);
      else { console.warn('[security] interaction error:', e); await this.p.fail(i, 'Something went wrong', ui.clip(e.message || String(e), 200)); }
    }
    return true;
  }
  async route(i, area, a) {
    const m = this[`r_${area}`]; if (!m) return this.p.fail(i, 'Unknown control', 'This control is no longer available. Run the command again.');
    return m.call(this, i, a);
  }
  async show(i, payload) { return this.p.send(i, payload); }
  async needAdmin(i) { if (this.p.isAdmin(i)) return true; await this.p.deny(i, true); return false; }

  // ------------------------------------------------------------------ dashboard navigation
  async r_dash(i, [, to]) {
    const g = i.guild;
    const map = { home: () => this.p.dashboard(g), an: () => this.p.listPanel(g, 'an', 0), am: () => this.p.listPanel(g, 'am', 0), rd: () => this.p.listPanel(g, 'rd', 0), vf: () => this.p.verificationPanel(g), lg: () => this.p.logsScreen(g, 'all'), tu: () => this.p.trustedScreen(g, 'antinuke'), adv: () => this.p.advanced(g, 'default'), ld: () => this.p.lockdownScreen(g) };
    return this.show(i, map[to]());
  }
  // ------------------------------------------------------------------ list panels
  async r_l(i, [s, act, x, y]) {
    const g = i.guild; const sys = SYS[s]; const page = Number(act === 'all' || act === 'allc' ? y : x) || 0;
    if (act === 'page') return this.show(i, this.p.listPanel(g, s, Number(x)));
    if (act === 'pick') return this.show(i, this.p.listPanel(g, s, Number(x), { pick: true }));
    if (act === 'cat') { const idx = this.p.pages(sys).findIndex(pg => pg.cat === i.values[0]); return this.show(i, this.p.listPanel(g, s, Math.max(0, idx))); }
    if (act === 'sel') { const d = this.p.getDraft(i, s, i.values[0]); d.page = Number(x); d.patch = {}; return this.show(i, this.p.moduleScreen(g, s, i.values[0], d)); }
    if (act === 'master') { const cur = this.store.getSetting(g.id, sys); this.setting(i, sys, { enabled: !cur.enabled }, `${SYS_NAME[sys]} master switch ${!cur.enabled ? 'enabled' : 'disabled'}`); return this.show(i, this.p.listPanel(g, s, Number(x), { notice: `${C.EMOJI.ok} Master switch is now **${!cur.enabled ? 'ON' : 'OFF'}**.` })); }
    if (act === 'all') {
      const n = this.store.allModules(g.id, sys).size;
      return this.show(i, this.p.confirm(x === '1' ? `Enable all ${n} ${sys} modules?` : `Disable all ${n} ${sys} modules?`, x === '1' ? 'Every module is switched on **with its current punishment** (defaults are strict for destructive events). An automatic backup is taken first. You can still tune each module afterwards.' : 'Every module is switched off. An automatic backup is taken first.', `sec:l:${s}:allc:${x}:${y}`, `sec:l:${s}:page:${y}`, x === '1' ? 'Enable All' : 'Disable All'));
    }
    if (act === 'allc') {
      this.sec.tools.createBackup(g, `Before ${x === '1' ? 'enable' : 'disable'}-all (${sys})`, [sys], i.user.id, 'auto');
      const idsAll = [...this.store.allModules(g.id, sys).keys()]; this.store.bulkSetModules(g.id, sys, idsAll, { enabled: x === '1' }, i.user.id, `${sys}: ${x === '1' ? 'enabled' : 'disabled'} all ${idsAll.length} modules`);
      this.cfgLog(i, `${x === '1' ? 'Enabled' : 'Disabled'} all ${sys} modules`);
      return this.show(i, this.p.listPanel(g, s, page, { notice: `${C.EMOJI.ok} ${x === '1' ? 'Enabled' : 'Disabled'} **${idsAll.length}** modules.${x === '1' && !this.store.getSetting(g.id, sys).enabled ? ' ⚠️ The master switch is still OFF — turn it on to activate them.' : ''}` }));
    }
    if (act === 'logs') return this.show(i, this.p.logsScreen(g, sys));
  }
  // ------------------------------------------------------------------ module config screens
  async r_m(i, [s, id, act]) {
    const g = i.guild; const sys = SYS[s]; const mt = meta(sys, id); if (!mt) return this.p.fail(i, 'Unknown module', id);
    const d = this.p.getDraft(i, s, id); const cur = this.store.getModule(g.id, sys, id); const v = () => ({ ...cur, ...d.patch });
    const screen = n => this.show(i, this.p.moduleScreen(g, s, id, d, n));
    if (act === 'tog') { d.patch.enabled = !v().enabled; return screen(); }
    if (act === 'pun') { d.patch.punishment = i.values[0]; return screen(); }
    if (act === 'alr') { if (sys === 'automod') d.patch.settings = { ...(d.patch.settings || cur.settings), alsoDelete: v().settings.alsoDelete === false }; else d.patch.alerts = !v().alerts; return screen(); }
    if (act === 'thr') {
      const f = [{ id: 'threshold', label: sys === 'automod' ? `Threshold (${mt.thLabel})` : 'Threshold (count)', value: v().threshold, required: true, max: 6 }, { id: 'windowSec', label: 'Timeframe (seconds)', value: v().windowSec, required: true, max: 6 }];
      if (sys === 'automod') f.push({ id: 'cooldownSec', label: 'Cooldown between punishments (sec)', value: v().cooldownSec, required: true, max: 6 });
      if (sys !== 'antinuke') for (const x of (mt.x || []).slice(0, 2)) f.push({ id: `x_${x.k}`, label: x.label, value: v().settings?.x?.[x.k] ?? x.def, required: true, max: 6 });
      return i.showModal(modal(`sec:m:${s}:${id}:thrm`, `${ui.clip(mt.label, 30)} — Limits`, f));
    }
    if (act === 'thrm') {
      const p = { threshold: num(i.fields.getTextInputValue('threshold'), 'Threshold', 1, 100000), windowSec: num(i.fields.getTextInputValue('windowSec'), 'Timeframe', 1, sys === 'raid' ? 86400 : 3600) };
      if (sys === 'automod') p.cooldownSec = num(i.fields.getTextInputValue('cooldownSec'), 'Cooldown', 0, 86400);
      const xs = {}; for (const x of (mt.x || []).slice(0, 2)) { try { xs[x.k] = num(i.fields.getTextInputValue(`x_${x.k}`), x.label, 0, 100000); } catch (e) { if (e instanceof ConfigError) throw e; } }
      this.store.validateModulePatch(sys, id, p); Object.assign(d.patch, p); if (Object.keys(xs).length) d.patch.settings = { ...(d.patch.settings || cur.settings), x: { ...(cur.settings.x || {}), ...xs } };
      return screen();
    }
    if (act === 'msg') {
      if (sys === 'automod') return i.showModal(modal(`sec:m:${s}:${id}:msgm`, 'Custom response message', [{ id: 'message', label: 'Message ({user} {reason} {filter})', value: v().message || '', long: true, max: 300, ph: 'Leave empty to use the default response' }]));
      return screen();
    }
    if (act === 'msgm') { d.patch.message = i.fields.getTextInputValue('message').trim() || null; this.store.validateModulePatch(sys, id, { message: d.patch.message }); return screen(); }
    if (act === 'ex') return this.show(i, this.p.exemptScreen(g, s, id, d));
    if (act === 'exr' || act === 'exu' || act === 'exc') { d.patch[{ exr: 'exemptRoles', exu: 'exemptUsers', exc: 'exemptChannels' }[act]] = [...i.values]; return this.show(i, this.p.exemptScreen(g, s, id, d)); }
    if (act === 'back') return screen();
    if (act === 'cancel') { this.p.drafts.delete(this.p.draftKey(i, s, id)); return this.show(i, this.p.listPanel(g, s, d.page || 0)); }
    if (act === 'save') {
      const before = cur; const after = this.store.setModule(g.id, sys, id, d.patch, i.user.id); this.p.drafts.delete(this.p.draftKey(i, s, id));
      const diff = this.store.diffModule(before, after); this.cfgLog(i, `${mt.label}: ${diff.join(', ') || 'saved (no change)'}`);
      const nd = this.p.getDraft(i, s, id); nd.page = d.page; return this.show(i, this.p.moduleScreen(g, s, id, nd, `${C.EMOJI.ok} **Saved.** ${diff.join(', ') || 'No changes.'}${!this.store.getSetting(g.id, sys).enabled && after.enabled ? `\n⚠️ The ${sys} master switch is OFF, so this will not run yet.` : ''}`));
    }
    if (act === 'reset') return this.show(i, this.p.confirm(`Reset ${mt.label}?`, 'This restores the default punishment, threshold, timeframe and clears exemptions/custom messages for this module only.', `sec:m:${s}:${id}:resetgo`, `sec:m:${s}:${id}:back`, 'Reset'));
    if (act === 'resetgo') { this.store.resetModule(g.id, sys, id, i.user.id); this.p.drafts.delete(this.p.draftKey(i, s, id)); this.cfgLog(i, `${mt.label} reset to defaults`); const nd = this.p.getDraft(i, s, id); nd.page = d.page; return this.show(i, this.p.moduleScreen(g, s, id, nd, `${C.EMOJI.ok} Reset to defaults.`)); }
  }
  // ------------------------------------------------------------------ antinuke settings
  async r_an(i, [act, k]) {
    const g = i.guild; const gid = g.id; const back = n => this.show(i, this.p.antinukeSettings(g, n));
    if (act === 'set') return back();
    if (act === 'legacy') { const n = this.sec.tools.importLegacy(gid, this.sec.legacyConfig?.(gid), i.user.id); this.cfgLog(i, `Imported ${n} legacy antinuke setting(s)`); return this.show(i, this.p.listPanel(g, 'an', 0, { notice: `${C.EMOJI.ok} Imported **${n}** legacy limits (mapped to the mass-action events). Review them below.` })); }
    if (act === 'tog') { const cur = this.store.getSetting(gid, 'antinuke'); this.setting(i, 'antinuke', { [k]: !cur[k] }, `Antinuke ${k} → ${!cur[k]}`); return back(`${C.EMOJI.ok} Updated.`); }
    if (act === 'qrole') { this.setting(i, 'antinuke', { quarantineRoleId: i.values[0] || null }, 'Antinuke quarantine role changed'); return back(`${C.EMOJI.ok} Quarantine role updated.`); }
    if (act === 'logch') { this.setting(i, 'logs', { channels: { ...(this.store.getSetting(gid, 'logs').channels), antinuke: i.values[0] || null } }, 'Antinuke log channel changed'); return back(`${C.EMOJI.ok} Log channel updated.`); }
    if (act === 'num') { const s = this.store.getSetting(gid, 'antinuke'); return i.showModal(modal('sec:an:numm', 'Punishment options', [{ id: 'timeoutMinutes', label: 'Timeout length (minutes)', value: s.timeoutMinutes, required: true, max: 6 }, { id: 'lockdownLevel', label: 'Lockdown level for punishment (1-3)', value: s.lockdownLevel, required: true, max: 1 }, { id: 'alertCooldownSec', label: 'Alert de-duplication (seconds)', value: s.alertCooldownSec, required: true, max: 5 }])); }
    if (act === 'numm') { const p = { timeoutMinutes: num(i.fields.getTextInputValue('timeoutMinutes'), 'Timeout length', 1, 40320), lockdownLevel: num(i.fields.getTextInputValue('lockdownLevel'), 'Lockdown level', 1, 3), alertCooldownSec: num(i.fields.getTextInputValue('alertCooldownSec'), 'Alert de-duplication', 0, 3600) }; this.setting(i, 'antinuke', p, 'Antinuke punishment options changed'); return back(`${C.EMOJI.ok} Saved.`); }
  }
  // ------------------------------------------------------------------ automod settings
  async r_am(i, [act, k]) {
    const g = i.guild; const gid = g.id; const G = () => this.store.getSetting(gid, 'automod');
    if (act === 'wl') return this.show(i, this.p.automodWhitelist(g));
    if (act === 'adv') return this.show(i, this.p.automodAdvanced(g));
    if (act === 'wr' || act === 'wu' || act === 'wc') { const key = { wr: 'exemptRoles', wu: 'exemptUsers', wc: 'exemptChannels' }[act]; this.setting(i, 'automod', { [key]: [...i.values] }, `AutoMod global ${key} updated`); return this.show(i, this.p.automodWhitelist(g, `${C.EMOJI.ok} Saved.`)); }
    if (act === 'qrole') { this.setting(i, 'automod', { quarantineRoleId: i.values[0] || null }, 'AutoMod quarantine role changed'); return this.show(i, this.p.automodAdvanced(g, `${C.EMOJI.ok} Saved.`)); }
    if (act === 'logch') { this.setting(i, 'logs', { channels: { ...this.store.getSetting(gid, 'logs').channels, automod: i.values[0] || null } }, 'AutoMod log channel changed'); return this.show(i, this.p.automodAdvanced(g, `${C.EMOJI.ok} Saved.`)); }
    if (act === 'm') {
      const s = G(); const defs = {
        dom: ['Domains & Invites', [{ id: 'allow', label: 'Allowed domains (comma/newline)', value: s.allowDomains.join(', '), long: true, max: 1000 }, { id: 'block', label: 'Blocked domains', value: s.blockDomains.join(', '), long: true, max: 1000 }, { id: 'inv', label: 'Allowed Discord invite codes', value: s.allowedInvites.join(', '), long: true, max: 500 }]],
        words: ['Word Lists', [{ id: 'custom', label: 'Custom blocked words', value: s.customWords.join(', '), long: true, max: 1500 }, { id: 'slurs', label: 'Slur words (your own list)', value: s.slurWords.join(', '), long: true, max: 1500 }, { id: 'bad', label: 'Extra bad words (Anti Bad Words)', value: s.badWords.join(', '), long: true, max: 1500 }]],
        ident: ['Protected Identities', [{ id: 'names', label: 'Protected names (impersonation)', value: s.protectedNames.join(', '), long: true, max: 800 }, { id: 'roles', label: 'Protected role IDs (role-ping filter)', value: s.protectedRoles.join(', '), long: true, max: 800 }]],
        msg: ['Messages & Timeout', [{ id: 'msg', label: 'Default response ({user} {reason} {filter})', value: s.defaultMessage, long: true, max: 300 }, { id: 'mins', label: 'Timeout length (minutes)', value: s.timeoutMinutes, required: true, max: 6 }]]
      }[k];
      return i.showModal(modal(`sec:am:mm:${k}`, defs[0], defs[1]));
    }
    if (act === 'mm') {
      const f = n => i.fields.getTextInputValue(n); let p;
      if (k === 'dom') p = { allowDomains: csv(f('allow')).map(d => d.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '')), blockDomains: csv(f('block')).map(d => d.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '')), allowedInvites: csv(f('inv')).map(x => x.replace(/^.*\//, '').toLowerCase()) };
      else if (k === 'words') p = { customWords: csv(f('custom')), slurWords: csv(f('slurs')), badWords: csv(f('bad')) };
      else if (k === 'ident') p = { protectedNames: csv(f('names')), protectedRoles: ids(f('roles')) };
      else p = { defaultMessage: f('msg').trim() || '{user}, your message was removed by AunXz AutoMod: {reason}.', timeoutMinutes: num(f('mins'), 'Timeout length', 1, 40320) };
      this.setting(i, 'automod', p, `AutoMod advanced settings (${k}) updated`); return this.show(i, this.p.automodAdvanced(g, `${C.EMOJI.ok} Saved.`));
    }
  }
  // ------------------------------------------------------------------ raid
  async r_rd(i, [act, k]) {
    const g = i.guild; const gid = g.id; const R = () => this.store.getSetting(gid, 'raid'); const list = n => this.show(i, this.p.listPanel(g, 'rd', 0, { notice: n }));
    if (act === 'on' || act === 'off') { this.setting(i, 'raid', { enabled: act === 'on' }, `Raid protection ${act === 'on' ? 'enabled' : 'disabled'}`); return list(`${C.EMOJI.ok} Raid protection **${act === 'on' ? 'enabled' : 'disabled'}**.${act === 'on' && !this.store.enabledCount(gid, 'raid') ? ' ⚠️ No raid modules are enabled yet — use Configure Modules or apply a preset.' : ''}`); }
    if (act === 'thr') {
      const rj = this.store.getModule(gid, 'raid', 'raid_join'); const sa = this.store.getModule(gid, 'raid', 'suspicious_account'); const s = R();
      return i.showModal(modal('sec:rd:thrm', 'Raid thresholds', [{ id: 'joins', label: 'Max joins per timeframe', value: rj.threshold, required: true, max: 5 }, { id: 'win', label: 'Timeframe (seconds)', value: rj.windowSec, required: true, max: 6 }, { id: 'age', label: 'Minimum account age (days, 0=off)', value: s.minAccountAgeDays, required: true, max: 3 }, { id: 'sus', label: 'Max suspicious joins per timeframe', value: sa.threshold, required: true, max: 5 }, { id: 'rec', label: 'Auto-recovery after (minutes)', value: s.recoveryMinutes, required: true, max: 5 }]));
    }
    if (act === 'thrm') {
      const f = n => i.fields.getTextInputValue(n); const p = { joins: num(f('joins'), 'Max joins', 1, 10000), win: num(f('win'), 'Timeframe', 1, 86400), age: num(f('age'), 'Minimum account age', 0, 365), sus: num(f('sus'), 'Max suspicious joins', 1, 10000), rec: num(f('rec'), 'Recovery minutes', 1, 1440) };
      this.store.setModule(gid, 'raid', 'raid_join', { threshold: p.joins, windowSec: p.win }, i.user.id); this.store.setModule(gid, 'raid', 'suspicious_account', { threshold: p.sus }, i.user.id);
      this.setting(i, 'raid', { minAccountAgeDays: p.age, recoveryMinutes: p.rec }, `Raid thresholds updated (${p.joins}/${p.win}s)`); return list(`${C.EMOJI.ok} Thresholds saved.`);
    }
    if (act === 'resp') { if (k === 'num') { const s = R(); return i.showModal(modal('sec:rd:respm', 'Response numbers', [{ id: 'lock', label: 'Auto lockdown level (0=off, 1-3)', value: s.autoLockdownLevel, required: true, max: 1 }, { id: 'slow', label: 'Auto slowmode seconds (0=off)', value: s.autoSlowmode, required: true, max: 5 }, { id: 'ver', label: 'Raise verification level to (0=off, 1-4)', value: s.verificationLevel, required: true, max: 1 }])); } return this.show(i, this.p.raidResponse(g)); }
    if (act === 'respm') { const f = n => i.fields.getTextInputValue(n); this.setting(i, 'raid', { autoLockdownLevel: num(f('lock'), 'Lockdown level', 0, 3), autoSlowmode: num(f('slow'), 'Slowmode', 0, 21600), verificationLevel: num(f('ver'), 'Verification level', 0, 4) }, 'Raid response numbers updated'); return this.show(i, this.p.raidResponse(g, `${C.EMOJI.ok} Saved.`)); }
    if (act === 'tog') { this.setting(i, 'raid', { [k]: !R()[k] }, `Raid ${k} toggled`); return this.show(i, this.p.raidResponse(g, `${C.EMOJI.ok} Updated.`)); }
    if (act === 'qrole') { this.setting(i, 'raid', { quarantineRoleId: i.values[0] || null }, 'Raid quarantine role changed'); return this.show(i, this.p.raidResponse(g, `${C.EMOJI.ok} Saved.`)); }
    if (act === 'nroles') { this.setting(i, 'raid', { notifyRoleIds: [...i.values] }, 'Raid notify roles changed'); return this.show(i, this.p.raidResponse(g, `${C.EMOJI.ok} Saved.`)); }
    if (act === 'end') { const r = await this.sec.raid.recover(g, i.user.id); return list(r.ok ? `${C.EMOJI.ok} Raid mode ended; restored ${r.restored} change(s).` : `${C.EMOJI.no} ${r.error}`); }
  }
  // ------------------------------------------------------------------ verification
  async r_vs(i, [act]) {
    const g = i.guild; const gid = g.id; const V = () => this.store.getSetting(gid, 'verification'); const back = n => this.show(i, this.p.verificationPanel(g, n));
    if (act === 'tog') { const on = !V().enabled; if (on) { const pr = this.sec.verification.problems(g); if (pr.length) return back(`${C.EMOJI.no} Fix first: ${pr.join('; ')}`); } this.setting(i, 'verification', { enabled: on }, `Verification ${on ? 'enabled' : 'disabled'}`); return back(`${C.EMOJI.ok} Verification **${on ? 'enabled' : 'disabled'}**.`); }
    if (act === 'mode') { const modes = ['button', 'captcha', 'question']; this.setting(i, 'verification', { mode: modes[(modes.indexOf(V().mode) + 1) % 3] }, 'Verification mode changed'); return back(`${C.EMOJI.ok} Mode changed. Re-post the panel to refresh its text.`); }
    if (act === 'auto') { if (!(await this.needAdmin(i))) return; await i.deferUpdate(); const r = await this.sec.verification.autoSetup(g, i.user.id); this.cfgLog(i, `Verification auto-setup (${r.ok ? 'ok' : 'failed'})`); return i.editReply(this.p.verificationPanel(g, r.ok ? `${C.EMOJI.ok} Created: ${r.created.join(', ') || 'nothing new'} • Unverified hidden from **${r.isolated}** channel(s).${r.errors.length ? `\n⚠️ ${r.errors.slice(0, 3).join('; ')}` : ''}` : `${C.EMOJI.no} ${r.errors.join('; ')}`)); }
    if (act === 'post') { const r = await this.sec.verification.postPanel(g); return back(r.ok ? `${C.EMOJI.ok} Panel ${r.edited ? 'updated' : 'posted'} in <#${r.channel}>.` : `${C.EMOJI.no} ${r.error}`); }
    if (act === 'undo') { if (!(await this.needAdmin(i))) return; await i.deferUpdate(); const r = await this.sec.verification.undoSetup(g); return i.editReply(this.p.verificationPanel(g, r.none ? 'Nothing to undo.' : `${C.EMOJI.ok} Restored ${r.restored} channel override(s). ${r.conflicts?.length ? `Left ${r.conflicts.length} that someone else changed.` : ''}`)); }
    if (act === 'msgs') { const s = V(); return i.showModal(modal('sec:vs:msgsm', 'Messages & question', [{ id: 'title', label: 'Panel title', value: s.title, required: true, max: 100 }, { id: 'message', label: 'Panel message', value: s.message, long: true, required: true, max: 800 }, { id: 'ok', label: 'Success message', value: s.successMessage, required: true, max: 200 }, { id: 'q', label: 'Question (question mode)', value: s.question, required: true, max: 200 }, { id: 'a', label: 'Accepted answers (comma separated)', value: s.answers.join(', '), long: true, max: 400 }])); }
    if (act === 'msgsm') { const f = n => i.fields.getTextInputValue(n); this.setting(i, 'verification', { title: f('title'), message: f('message'), successMessage: f('ok'), question: f('q'), answers: csv(f('a')) }, 'Verification messages updated'); return back(`${C.EMOJI.ok} Saved. Use **Post Panel** to refresh the channel message.`); }
    if (act === 'lim') { const s = V(); return i.showModal(modal('sec:vs:limm', 'Verification limits', [{ id: 'to', label: 'Session timeout (minutes)', value: s.timeoutMinutes, required: true, max: 5 }, { id: 'age', label: 'Minimum account age (days, 0=off)', value: s.minAccountAgeDays, required: true, max: 3 }, { id: 'att', label: 'Max attempts', value: s.maxAttempts, required: true, max: 2 }, { id: 'fail', label: 'On failure/timeout: none or kick', value: s.failAction, required: true, max: 4 }])); }
    if (act === 'limm') { const f = n => i.fields.getTextInputValue(n); this.setting(i, 'verification', { timeoutMinutes: num(f('to'), 'Timeout', 1, 40320), minAccountAgeDays: num(f('age'), 'Account age', 0, 365), maxAttempts: num(f('att'), 'Attempts', 1, 10), failAction: f('fail').trim().toLowerCase() }, 'Verification limits updated'); return back(`${C.EMOJI.ok} Saved.`); }
    const key = { vrole: 'verifiedRoleId', urole: 'unverifiedRoleId', chan: 'channelId' }[act];
    if (key) { this.setting(i, 'verification', { [key]: i.values[0] || null }, `Verification ${key} changed`); return back(`${C.EMOJI.ok} Saved.`); }
  }
  // ------------------------------------------------------------------ trusted users
  async r_tu(i, [act, scope]) {
    const g = i.guild; const gid = g.id; const T = n => this.show(i, this.p.trustedScreen(g, scope, n));
    if (act === 'scope') return this.show(i, this.p.trustedScreen(g, i.values[0]));
    if (act === 'addu' || act === 'addr') { if (!(await this.needAdmin(i))) return; for (const id of i.values) this.store.wlAdd(gid, act === 'addu' ? 'user' : 'role', id, scope, { by: i.user.id }); this.cfgLog(i, `Trusted ${act === 'addu' ? 'users' : 'roles'} added to ${scope}: ${i.values.length}`); return T(`${C.EMOJI.ok} Added ${i.values.length} to **${scope}**.`); }
    if (act === 'rm') { if (!(await this.needAdmin(i))) return; const [t, id] = i.values[0].split(':'); this.store.wlRemove(gid, t, id, scope, i.user.id); this.cfgLog(i, `Trusted ${t} ${id} removed from ${scope}`); return T(`${C.EMOJI.ok} Removed.`); }
  }
  // ------------------------------------------------------------------ lockdown
  async r_ld(i, [act, x]) {
    const g = i.guild; const gid = g.id; const lock = this.sec.lockdown;
    if (act === 'lvl') return this.show(i, this.p.lockdownScreen(g, Number(i.values[0])));
    if (act === 'on') {
      if (!(await this.needAdmin(i))) return; const lvl = Number(x);
      if (lvl >= 3) return this.show(i, this.p.confirm('Activate Level 3 — Emergency?', LEVELS[3].desc + '\n\nThis strips permissions from non-trusted roles and locks channels for @everyone. It is fully reversible from this panel.', 'sec:ld:onc:3', 'sec:ld:back', 'Activate Level 3'));
      return this.activate(i, lvl);
    }
    if (act === 'onc') { if (!(await this.needAdmin(i))) return; return this.activate(i, Number(x)); }
    if (act === 'off') { if (!(await this.needAdmin(i))) return; await i.deferUpdate(); const r = await lock.deactivate(g, i.user.id); this.cfgLog(i, 'Lockdown disabled'); return i.editReply(this.p.lockdownScreen(g, null, r.ok ? `${C.EMOJI.ok} Lockdown lifted — restored **${r.restored}** change(s).${r.conflicts.length ? `\nLeft untouched (changed by someone else): ${r.conflicts.slice(0, 4).join('; ')}` : ''}${r.skipped.length ? `\nSkipped: ${r.skipped.slice(0, 3).join('; ')}` : ''}` : `${C.EMOJI.no} ${r.error}`)); }
    if (act === 'back') return this.show(i, this.p.lockdownScreen(g));
    if (act === 'cfg') return this.show(i, this.p.lockdownConfig(g, x === 'emerg' ? 'emerg' : 'perms'));
    if (act === 'chg') { const page = Number(x) || 0; const ch = lock.changes(gid); const lines = ch.list.slice(page * 12, page * 12 + 12).map(c => lock.describeChange(g, c)); return this.show(i, { embeds: [ui.embed({ title: 'Lockdown — Recorded Changes', color: ui.SYS_COLOR.lockdown, description: lines.join('\n') || 'No changes recorded.', footer: `${ch.id || 'no journal'} • page ${page + 1}/${Math.max(1, Math.ceil(ch.list.length / 12))}` })], components: [row(btn(`sec:ld:chg:${page - 1}`, 'Previous', 2, { disabled: page === 0 }), btn(`sec:ld:chg:${page + 1}`, 'Next', 2, { disabled: (page + 1) * 12 >= ch.list.length }), btn('sec:ld:back', 'Back'))] }); }
    const cfgBack = n => this.show(i, this.p.lockdownConfig(g, 'perms', n));
    if (act === 'rch') { this.setting(i, 'lockdown', { restrictChannels: [...i.values] }, 'Lockdown restrict channels updated'); return cfgBack(`${C.EMOJI.ok} Saved.`); }
    if (act === 'sch') { this.setting(i, 'lockdown', { slowmodeChannels: [...i.values] }, 'Lockdown slowmode channels updated'); return cfgBack(`${C.EMOJI.ok} Saved.`); }
    if (act === 'nroles') { this.setting(i, 'lockdown', { notifyRoleIds: [...i.values] }, 'Lockdown notify roles updated'); return cfgBack(`${C.EMOJI.ok} Saved.`); }
    if (act === 'perms') { this.setting(i, 'lockdown', { [x === 'emerg' ? 'emergencyPerms' : 'restrictedPerms']: [...i.values] }, `Lockdown ${x} permissions updated`); return this.show(i, this.p.lockdownConfig(g, x, `${C.EMOJI.ok} Saved.`)); }
    if (act === 'tight') { this.setting(i, 'lockdown', { tightenThresholds: !this.store.getSetting(gid, 'lockdown').tightenThresholds }, 'Lockdown threshold tightening toggled'); return cfgBack(`${C.EMOJI.ok} Updated.`); }
    if (act === 'num') { const s = this.store.getSetting(gid, 'lockdown'); return i.showModal(modal('sec:ld:numm', 'Lockdown numbers', [{ id: 'slow', label: 'Level 1 slowmode seconds', value: s.slowmodeSec, required: true, max: 5 }, { id: 'exp', label: 'Auto-expire minutes (0 = never)', value: s.autoExpireMinutes, required: true, max: 5 }])); }
    if (act === 'numm') { this.setting(i, 'lockdown', { slowmodeSec: num(i.fields.getTextInputValue('slow'), 'Slowmode', 0, 21600), autoExpireMinutes: num(i.fields.getTextInputValue('exp'), 'Auto-expire', 0, 10080) }, 'Lockdown numbers updated'); return cfgBack(`${C.EMOJI.ok} Saved.`); }
  }
  async activate(i, lvl) {
    const g = i.guild; await i.deferUpdate(); const r = await this.sec.lockdown.activate(g, lvl, `Manual by ${i.user.tag || i.user.id}`, i.user.id); this.cfgLog(i, `Lockdown level ${lvl} activated`);
    return i.editReply(this.p.lockdownScreen(g, lvl, r.ok ? (r.already ? 'Already active.' : `${C.EMOJI.ok} Lockdown **level ${r.level}** active — ${r.changes} change(s) journaled.${r.errors?.length ? `\n⚠️ Could not apply: ${r.errors.slice(0, 3).join('; ')}` : ''}`) : `${C.EMOJI.no} ${r.error}`));
  }
  // ------------------------------------------------------------------ logs / incidents / timeline / stats / health / presets / recovery / advanced
  async r_lg(i, [act, x, y]) {
    const g = i.guild;
    if (act === 'cat') return this.show(i, this.p.logsScreen(g, i.values[0]));
    if (act === 'page') return this.show(i, { ...this.p.incidentList(g, { system: x === 'all' ? undefined : x, page: Number(y) }) });
    if (act === 'view') return this.show(i, await this.p.incidentView(g, i.values[0]));
  }
  async r_inc(i, [act, n]) {
    const g = i.guild;
    if (act === 'rev') { this.store.markReviewed(g.id, n, i.user.id); this.cfgLog(i, `Incident #${n} marked reviewed`); return this.show(i, await this.p.incidentView(g, n)); }
    if (act === 'export') { const f = this.p.exportCase(g, n); if (!f) return this.p.fail(i, 'Not found', `Incident #${n} not found.`); return i.reply({ content: `📦 Case #${n} exported.`, files: [f], ephemeral: true }); }
    if (act === 'release') { if (!(await this.needAdmin(i))) return; const inc = this.store.getIncident(g.id, n); const roles = (inc?.evidence?.removedRoles || []).filter(r => g.roles.cache.has(r)); const m = inc?.actorId && (g.members.cache.get(inc.actorId) || await g.members.fetch(inc.actorId).catch(() => null)); if (!m) return this.p.fail(i, 'Cannot restore', 'Member is no longer in the server.'); await m.roles.add(roles, `AunXz: restore roles after incident #${n}`); return this.show(i, { embeds: [ui.okEmbed('Roles restored', `Gave back ${roles.length} role(s) to <@${m.id}>.`)], components: [] }); }
    const m = await this.p.incidentView(g, n, act === 'evid' ? 'evid' : act === 'user' ? 'user' : 'view');
    return i.reply({ ...m, ephemeral: true });
  }
  async r_tl(i, [page, u]) { return this.show(i, this.p.timelineScreen(i.guild, Number(page), u === '-' ? undefined : u)); }
  async r_st(i, [k]) { return this.show(i, this.p.statsScreen(i.guild, k)); }
  async r_hl(i) { return this.show(i, this.p.healthScreen(i.guild)); }
  async r_adv(i, [act, x]) {
    const g = i.guild; const gid = g.id;
    if (act === 'logcat') return this.show(i, this.p.advanced(g, i.values[0]));
    if (act === 'logch') { this.setting(i, 'logs', { channels: { ...this.store.getSetting(gid, 'logs').channels, [x]: i.values[0] || null } }, `Log channel for ${x} ${i.values[0] ? 'set' : 'cleared'}`); return this.show(i, this.p.advanced(g, x, `${C.EMOJI.ok} Saved.`)); }
    if (act === 'test') { if (!(await this.needAdmin(i))) return; const on = !this.store.getSetting(gid, 'engine').testMode; this.setting(i, 'engine', { testMode: on }, `Global test mode ${on ? 'ON' : 'OFF'}`); return this.show(i, this.p.advanced(g, 'default', on ? '🧪 Test mode **ON** — nothing will be punished.' : `${C.EMOJI.ok} Test mode OFF — punishments are enforced again.`)); }
    if (act === 'go') return this.show(i, { ps: () => this.p.presetsScreen(g), hl: () => this.p.healthScreen(g), st: () => this.p.statsScreen(g, '7d'), tl: () => this.p.timelineScreen(g, 0) }[x]());
  }
  async r_ps(i, [act, id]) {
    const g = i.guild;
    if (act === 'pick' || act === 'prev') { const pid = i.values?.[0] || id; const plan = this.sec.tools.presetPlan(g.id, pid); return this.show(i, { embeds: [ui.embed({ title: `Preview — ${plan.preset.label}`, description: `${plan.preset.desc}\n\n**${plan.counts.enable}** to enable • **${plan.counts.disable}** to disable • **${plan.changes.length}** total changes. A backup is taken first.\n\n${this.sec.tools.presetPreview(plan)}` })], components: [row(btn(`sec:ps:apply:${pid}`, 'Apply Preset', 3, { disabled: !plan.changes.length }), btn('sec:ps:home', 'Cancel', 2))] }); }
    if (act === 'home') return this.show(i, this.p.presetsScreen(g));
    if (act === 'apply') { await i.deferUpdate(); const r = await this.sec.tools.applyPreset(g, id, i.user.id); this.cfgLog(i, `Preset applied: ${r.plan.preset.label}`); return i.editReply(this.p.presetsScreen(g, `${C.EMOJI.ok} Applied **${r.plan.preset.label}** (${r.plan.changes.length} changes). Backup #${r.backupId} can undo it via \`/security backup restore\`.`)); }
  }
  async r_rc(i, [act]) { if (act === 'pick') { await i.deferUpdate(); const r = await this.sec.tools.recover(i.guild, i.values[0], i.user.id); this.cfgLog(i, `Recovery #${i.values[0]}: ${r.ok ? 'ok' : r.error}`); return i.editReply(this.p.recoveryScreen(i.guild, r.ok ? `${C.EMOJI.ok} Recreated <#${r.created}>${r.created && i.guild.roles.cache.has(r.created) ? ` (<@&${r.created}>)` : ''}. ${r.note}` : `${C.EMOJI.no} ${r.error}`)); } }
  async r_bk(i, [act, id, ...rest]) {
    const g = i.guild;
    if (act === 'cancel') return this.show(i, { embeds: [ui.okEmbed('Cancelled', 'Nothing was restored.')], components: [] });
    if (act === 'go') { await i.deferUpdate(); const r = await this.sec.tools.restoreBackup(g, id, i.user.id, rest[0] && rest[0] !== 'all' ? [rest[0]] : undefined); this.cfgLog(i, `Backup #${id} restored`); return i.editReply({ embeds: [ui.okEmbed('Backup restored', `Backup **#${id}** restored (${r.plan.sections.join(', ')}). A pre-restore backup **#${r.preBackupId}** was saved.${r.permsApplied ? ` Applied ${r.permsApplied} role permission set(s).` : ''}${r.skipped.length ? ` Skipped (hierarchy): ${r.skipped.slice(0, 4).join(', ')}.` : ''}`)], components: [] }); }
  }

  // ------------------------------------------------------------------ slash commands
  async execute(i) {
    const name = i.commandName;
    try {
      if (!i.guild) return await this.p.fail(i, 'Server only', 'Use this command inside a server.');
      if (!this.p.canConfigure(i)) return await this.p.deny(i);
      const sub = i.options.getSubcommand(false); const grp = i.options.getSubcommandGroup(false); const g = i.guild; const P = this.p;
      if (name === 'antinuke') {
        if (sub === 'setup') return await this.showFirst(i, await this.antinukeSetup(i));
        if (sub === 'status') { const s = this.store.getSetting(g.id, 'antinuke'); const mods = [...this.store.allModules(g.id, 'antinuke').values()]; return await this.reply(i, { embeds: [ui.embed({ title: 'Antinuke Status', fields: [{ name: 'Master', value: `${ui.status(s.enabled)} ${s.enabled ? 'ON' : 'OFF'}`, inline: true }, { name: 'Events enabled', value: `${mods.filter(m => m.enabled).length}/${mods.length}`, inline: true }, { name: 'Log channel', value: this.store.logChannel(g.id, 'antinuke') ? `<#${this.store.logChannel(g.id, 'antinuke')}>` : 'not set', inline: true }, { name: 'Enabled events', value: mods.filter(m => m.enabled).map(m => `${C.ANTINUKE_BY_ID[m.id].label} (${ui.plabel(m.punishment)})`).join('\n').slice(0, 1000) || 'None' }] })] }); }
        if (sub === 'configure') { const id = i.options.getString('event', true); if (!C.ANTINUKE_BY_ID[id]) return await this.p.fail(i, 'Unknown event', 'Pick an event from the autocomplete list.'); const d = P.getDraft(i, 'an', id); d.patch = {}; return await this.reply(i, P.moduleScreen(g, 'an', id, d)); }
        if (sub === 'logs') return await this.reply(i, P.logsScreen(g, 'antinuke'));
      }
      if (name === 'automod') {
        if (sub === 'setup') return await this.reply(i, P.listPanel(g, 'am', 0));
        if (sub === 'status') { const s = this.store.getSetting(g.id, 'automod'); const mods = [...this.store.allModules(g.id, 'automod').values()]; return await this.reply(i, { embeds: [ui.embed({ title: 'AutoMod Status', fields: [{ name: 'Master', value: `${ui.status(s.enabled)} ${s.enabled ? 'ON' : 'OFF'}`, inline: true }, { name: 'Filters enabled', value: `${mods.filter(m => m.enabled).length}/${mods.length}`, inline: true }, { name: 'Enabled filters', value: mods.filter(m => m.enabled).map(m => `${F.FILTER_BY_ID[m.id].label} (${ui.plabel(m.punishment)})`).join('\n').slice(0, 1000) || 'None' }] })] }); }
        if (sub === 'configure') { const id = i.options.getString('filter', true); if (!F.FILTER_BY_ID[id]) return await this.p.fail(i, 'Unknown filter', 'Pick a filter from the autocomplete list.'); const d = P.getDraft(i, 'am', id); d.patch = {}; return await this.reply(i, P.moduleScreen(g, 'am', id, d)); }
        if (sub === 'whitelist') return await this.reply(i, P.automodWhitelist(g));
      }
      if (name === 'raidprotection') {
        if (sub === 'setup') return await this.reply(i, P.listPanel(g, 'rd', 0));
        if (sub === 'status') { const s = this.store.getSetting(g.id, 'raid'); const recent = (this.sec.raid.joins.get(g.id) || []).filter(r => Date.now() - r.t < 60000).length; return await this.reply(i, { embeds: [ui.embed({ title: 'Raid Protection Status', color: ui.SYS_COLOR.raid, fields: [{ name: 'Protection', value: `${ui.status(s.enabled)} ${s.enabled ? 'ON' : 'OFF'}`, inline: true }, { name: 'Raid mode', value: s.active ? `🚨 ACTIVE since ${ui.ts(s.activeSince)}\n${ui.clip(s.activeReason || '', 150)}` : 'Normal', inline: true }, { name: 'Modules enabled', value: `${this.store.enabledCount(g.id, 'raid')}/${C.RAID.length}`, inline: true }, { name: 'Joins (last 60s, since restart)', value: String(recent), inline: true }, { name: 'Auto responses', value: `Lockdown: ${s.autoLockdownLevel || 'off'} • Slowmode: ${s.autoSlowmode || 'off'}s • Min age: ${s.minAccountAgeDays}d`, inline: false }] })] }); }
      }
      if (name === 'verification') {
        if (sub === 'setup') return await this.reply(i, P.verificationPanel(g));
        if (sub === 'status') { const s = this.store.getSetting(g.id, 'verification'); const pr = this.sec.verification.problems(g); const pending = this.store.db.prepare("SELECT COUNT(*) n FROM sec_vsessions WHERE guildId=? AND state='pending'").get(g.id).n; return await this.reply(i, { embeds: [ui.embed({ title: 'Verification Status', color: ui.SYS_COLOR.verification, fields: [{ name: 'Status', value: `${ui.status(s.enabled)} ${s.enabled ? `Enabled (${s.mode})` : 'Disabled'}`, inline: true }, { name: 'Pending sessions', value: String(pending), inline: true }, { name: 'Verified so far', value: String(this.store.counters(g.id, 0)['verification.passed'] || 0), inline: true }, { name: 'Problems', value: pr.length ? pr.map(x => `• ${x}`).join('\n') : 'None' }] })] }); }
      }
      if (name === 'security') return await this.security(i, grp, sub);
    } catch (e) {
      if (e instanceof ConfigError) return this.p.fail(i, 'Invalid value', e.message);
      console.warn(`[security] /${name} error:`, e); return this.p.fail(i, 'Command failed', ui.clip(e.message || String(e), 200));
    }
  }
  async reply(i, payload) { return i.reply({ ...payload, ephemeral: true }); }
  async showFirst(i, payload) { return this.reply(i, payload); }
  async antinukeSetup(i) {
    const g = i.guild; const s = this.store.getSetting(g.id, 'antinuke'); const p = this.p.listPanel(g, 'an', 0);
    const legacy = this.sec.legacyConfig?.(g.id);
    if (!s._meta.version && legacy?.enabled && this.sec.tools.legacyMap(legacy).items.length) { p.embeds[0].setDescription(`${p.embeds[0].data.description}\n\n📥 **Legacy antinuke settings found.** Press **Import Legacy** to carry them over (nothing is changed until you do).`); p.components.push(row(btn('sec:an:legacy', 'Import Legacy Settings', 1))); }
    return p;
  }
  async r_wl(i, [act, scope]) {
    if (act !== 'reset') return;
    const n = this.store.wlReset(i.guildId, scope === 'all' ? null : scope, i.user.id); this.cfgLog(i, `Trusted list reset (${scope}): ${n} entries`);
    return this.show(i, { embeds: [ui.okEmbed('Trusted list reset', `Removed **${n}** entr${n === 1 ? 'y' : 'ies'}.`)], components: [] });
  }
  async security(i, grp, sub) {
    const g = i.guild; const P = this.p; const st = this.store;
    if (grp === 'whitelist') {
      if (!this.p.isAdmin(i)) return P.deny(i, true);
      const scope = i.options.getString('scope'); const user = i.options.getUser('user'); const role = i.options.getRole('role');
      if (sub === 'add') { if (!user && !role) throw new ConfigError('Pick a user or a role.'); const dur = i.options.getString('duration'); const ms = dur ? ui.parseDuration(dur) : null; if (dur && !ms) throw new ConfigError('Duration must look like 30m, 12h, 7d or 2w.'); st.wlAdd(g.id, user ? 'user' : 'role', (user || role).id, scope, { by: i.user.id, expiresAt: ms ? Date.now() + ms : null, note: i.options.getString('note') }); return this.reply(i, { embeds: [ui.okEmbed('Trusted', `${user ? `<@${user.id}>` : `<@&${role.id}>`} is now trusted for **${scope}**${ms ? ` until ${ui.ts(Date.now() + ms, 'f')}` : ''}. This is scoped to ${scope} only.`)] }); }
      if (sub === 'remove') { if (!user && !role) throw new ConfigError('Pick a user or a role.'); const n = st.wlRemove(g.id, user ? 'user' : 'role', (user || role).id, scope, i.user.id); return this.reply(i, { embeds: [n ? ui.okEmbed('Removed', `Removed ${n} trust entr${n === 1 ? 'y' : 'ies'}.`) : ui.warnEmbed('Nothing removed', 'No matching entry.')] }); }
      if (sub === 'list') return this.reply(i, P.trustedScreen(g, scope || 'antinuke'));
      if (sub === 'check') { const u = i.options.getUser('user', true); const m = g.members.cache.get(u.id) || await g.members.fetch(u.id).catch(() => null); const rows = ['antinuke', 'automod', 'raid', 'verification', 'other'].map(s => { const ex = this.sec.core.exemption(g, u.id, m, s); return `**${s}**: ${ex.exempt ? `${C.EMOJI.ok} ${ex.reason}${ex.entry?.expiresAt ? ` (until ${ui.ts(ex.entry.expiresAt)})` : ''}` : `${C.EMOJI.no} not exempt`}`; }); return this.reply(i, { embeds: [ui.embed({ title: `Trust check — ${u.tag || u.username}`, description: rows.join('\n'), thumb: u.displayAvatarURL?.() })] }); }
      if (sub === 'reset') return this.reply(i, P.confirm('Reset trusted list?', `Removes **all** ${scope || 'scopes'} whitelist entries. The server owner stays exempt.`, `sec:wl:reset:${scope || 'all'}`, 'sec:bk:cancel', 'Reset'));
    }
    if (grp === 'backup') {
      if (!this.p.isAdmin(i)) return P.deny(i, true);
      if (sub === 'create') { const sec = i.options.getString('section') || 'all'; const sections = sec === 'all' ? SECTIONS : [sec]; const id = this.sec.tools.createBackup(g, i.options.getString('name') || 'Manual backup', sections, i.user.id, 'manual'); return this.reply(i, { embeds: [ui.okEmbed('Backup created', `Backup **#${id}** saved (${sections.join(', ')}).`)] }); }
      if (sub === 'list') { const l = st.listBackups(g.id); return this.reply(i, { embeds: [ui.embed({ title: 'Security Backups', description: l.map(b => `\`#${b.id}\` ${b.kind === 'auto' ? '🤖' : '👤'} **${ui.clip(b.name || 'unnamed', 50)}** — ${b.sections.join(', ')} • ${ui.ts(b.createdAt)}${b.createdBy ? ` by <@${b.createdBy}>` : ''}`).join('\n') || 'No backups yet. Automatic backups are taken before presets, enable/disable-all and restores.' })] }); }
      if (sub === 'delete') { const n = st.deleteBackup(g.id, i.options.getInteger('id', true)); return this.reply(i, { embeds: [n ? ui.okEmbed('Deleted', 'Backup deleted.') : ui.warnEmbed('Not found', 'No such backup.')] }); }
      if (sub === 'restore') { const id = i.options.getInteger('id', true); const section = i.options.getString('section') || 'all'; const plan = this.sec.tools.restorePlan(g, id, section === 'all' ? undefined : [section]); return this.reply(i, { embeds: [ui.warnEmbed(`Restore backup #${id}?`, `**${plan.lines.length}** change(s) would be applied (${plan.sections.join(', ')}):\n\n${plan.lines.slice(0, 20).map(l => `• ${ui.clip(l, 160)}`).join('\n') || 'Nothing differs from the current configuration.'}${plan.lines.length > 20 ? `\n…and ${plan.lines.length - 20} more` : ''}\n\nA backup of the current state is taken first.`)], components: [row(btn(`sec:bk:go:${id}:${section}`, 'Confirm Restore', 4, { disabled: !plan.lines.length }), btn('sec:bk:cancel', 'Cancel', 2))] }); }
    }
    switch (sub) {
      case 'dashboard': return this.reply(i, P.dashboard(g));
      case 'health': return this.reply(i, P.healthScreen(g));
      case 'stats': return this.reply(i, P.statsScreen(g, i.options.getString('range') || '7d'));
      case 'logs': return this.reply(i, P.logsScreen(g, i.options.getString('category') || 'all'));
      case 'incidents': { const u = i.options.getUser('user'); return this.reply(i, P.incidentList(g, { userId: u?.id, system: i.options.getString('system') || undefined, title: u ? `Incidents — ${u.username}` : 'Security Incidents' })); }
      case 'history': { const u = i.options.getUser('user'); return this.reply(i, P.timelineScreen(g, 0, u?.id)); }
      case 'case': return this.reply(i, await P.incidentView(g, i.options.getInteger('id', true)));
      case 'lockdown': return this.reply(i, P.lockdownScreen(g));
      case 'presets': return this.reply(i, P.presetsScreen(g));
      case 'recovery': if (!this.p.isAdmin(i)) return P.deny(i, true); return this.reply(i, P.recoveryScreen(g));
      case 'test': return this.test(i);
    }
  }
  async test(i) {
    const g = i.guild; const kind = i.options.getString('system', true); const target = i.options.getString('target') || ''; const u = i.options.getUser('user') || i.user; const m = g.members.cache.get(u.id) || await g.members.fetch(u.id).catch(() => null);
    await i.deferReply({ ephemeral: true });
    let res; const L = ui.plabel;
    if (kind === 'antinuke') { if (!C.ANTINUKE_BY_ID[target]) throw new ConfigError('Pick an event from the autocomplete list.'); res = await this.sec.antinuke.simulate(g, target, u, m); }
    else if (kind === 'automod') { if (!F.FILTER_BY_ID[target]) throw new ConfigError('Pick a filter from the autocomplete list.'); res = await this.sec.automod.simulate(g, target, u, m); }
    else if (kind === 'text') {
      const text = i.options.getString('text') || target; if (!text) throw new ConfigError('Provide the text to analyse in the `text` option.');
      const hits = this.sec.automod.dryRunText(g, text, u.id, { all: true });
      return i.editReply({ embeds: [ui.embed({ title: 'Test — AutoMod text analysis', description: `Input: \`${ui.clip(text.replace(/`/g, "'"), 200)}\`\nNo message is deleted and nobody is punished.\n\n${hits.length ? hits.map(h => `${ui.status(h.enabled)} **${h.label}** → ${L(h.punishment)} — ${h.reason}${h.enabled ? '' : ' *(filter disabled — would NOT act)*'}`).join('\n') : `${C.EMOJI.ok} No filter would match.`}`, footer: 'Test mode' })] });
    } else if (kind === 'raid') {
      const sus = m ? this.sec.raid.suspicion(m) : { score: 0, reasons: [], ageDays: 0 }; const mods = [...this.store.allModules(g.id, 'raid').values()].filter(x => x.enabled);
      return i.editReply({ embeds: [ui.embed({ title: 'Test — Raid evaluation', description: `Suspicion score for <@${u.id}>: **${sus.score}/10** ${sus.reasons.length ? `(${sus.reasons.join(', ')})` : ''}\nEnabled modules: ${mods.map(x => x.id).join(', ') || 'none'}\nRaid protection is ${this.store.getSetting(g.id, 'raid').enabled ? 'ON' : 'OFF'}. Use \`/security test system:antinuke\` to exercise the alert pipeline.` })] });
    }
    const lines = [res.wouldTrigger ? `${C.EMOJI.warn} **Would trigger** — configured punishment: **${L(res.punishment)}**` : `${C.EMOJI.ok} **Would NOT trigger** — ${res.reason}`, res.detail ? `Simulation: ${res.detail}` : null, res.caseNo ? `A test incident **#${res.caseNo}** was recorded and posted to your log channel so you can verify notifications. No member was punished.` : null].filter(Boolean);
    return i.editReply({ embeds: [ui.embed({ title: `Test — ${res.label}`, description: lines.join('\n\n'), fields: [{ name: 'Tested user', value: `<@${u.id}>`, inline: true }, { name: 'Enabled', value: ui.status(res.enabled), inline: true }, { name: 'Master', value: ui.status(res.master), inline: true }, ...(res.exempt ? [{ name: 'Exempt', value: res.exempt, inline: true }] : [])], footer: 'Test mode — nothing enforced' })] });
  }
  async handleAutocomplete(i) {
    if (!['antinuke', 'automod', 'security'].includes(i.commandName)) return false;
    const f = i.options.getFocused(true); const q = String(f.value || '').toLowerCase(); let pool = [];
    if (f.name === 'event') pool = C.ANTINUKE.map(e => [`${C.CAT_LETTER[e.cat]} · ${e.label}`, e.id]);
    else if (f.name === 'filter') pool = F.FILTERS.map(e => [e.label, e.id]);
    else if (f.name === 'target') { const k = i.options.getString('system'); pool = k === 'antinuke' ? C.ANTINUKE.map(e => [e.label, e.id]) : k === 'automod' ? F.FILTERS.map(e => [e.label, e.id]) : []; }
    else return false;
    await i.respond(pool.filter(([l, v]) => l.toLowerCase().includes(q) || v.includes(q)).slice(0, 25).map(([name, value]) => ({ name: name.slice(0, 100), value }))).catch(() => { });
    return true;
  }
}
const SYS_NAME = { antinuke: 'Antinuke', automod: 'AutoMod', raid: 'Raid protection' };

// ---------------------------------------------------------------------------------------------- command definitions
const SCOPES = ['antinuke', 'automod', 'raid', 'verification', 'other'].map(s => ({ name: s, value: s }));
function buildCommands(router) {
  const perm = PF.ManageGuild;
  const scopeOpt = (o, req) => o.addStringOption(x => x.setName('scope').setDescription('Which module the trust applies to').setRequired(!!req).addChoices(...SCOPES));
  const security = new SlashCommandBuilder().setName('security').setDescription('AunXz Security control center').setDefaultMemberPermissions(perm).setDMPermission(false)
    .addSubcommand(s => s.setName('dashboard').setDescription('Open the central security dashboard'))
    .addSubcommand(s => s.setName('health').setDescription('Check permissions, hierarchy, intents and configuration'))
    .addSubcommand(s => s.setName('stats').setDescription('Security statistics').addStringOption(o => o.setName('range').setDescription('Time range').addChoices({ name: 'Last 24 hours', value: '24h' }, { name: 'Last 7 days', value: '7d' }, { name: 'Last 30 days', value: '30d' }, { name: 'All time', value: 'all' })))
    .addSubcommand(s => s.setName('logs').setDescription('Browse security logs').addStringOption(o => o.setName('category').setDescription('Log category').addChoices({ name: 'All', value: 'all' }, { name: 'Antinuke', value: 'antinuke' }, { name: 'Automod', value: 'automod' }, { name: 'Raid', value: 'raid' }, { name: 'Verification', value: 'verification' }, { name: 'Lockdown', value: 'lockdown' })))
    .addSubcommand(s => s.setName('incidents').setDescription('List security incidents').addUserOption(o => o.setName('user').setDescription('Only this user')).addStringOption(o => o.setName('system').setDescription('Only this system').addChoices({ name: 'Antinuke', value: 'antinuke' }, { name: 'Automod', value: 'automod' }, { name: 'Raid', value: 'raid' }, { name: 'Verification', value: 'verification' })))
    .addSubcommand(s => s.setName('history').setDescription('Chronological security timeline').addUserOption(o => o.setName('user').setDescription('Only events by this user')))
    .addSubcommand(s => s.setName('case').setDescription('View one incident').addIntegerOption(o => o.setName('id').setDescription('Incident number').setRequired(true).setMinValue(1)))
    .addSubcommand(s => s.setName('test').setDescription('Test detection + alerts without punishing anyone').addStringOption(o => o.setName('system').setDescription('What to test').setRequired(true).addChoices({ name: 'Antinuke event', value: 'antinuke' }, { name: 'AutoMod filter', value: 'automod' }, { name: 'AutoMod text analysis', value: 'text' }, { name: 'Raid evaluation', value: 'raid' })).addStringOption(o => o.setName('target').setDescription('Event or filter (autocomplete)').setAutocomplete(true)).addStringOption(o => o.setName('text').setDescription('Text to analyse (text mode)').setMaxLength(1000)).addUserOption(o => o.setName('user').setDescription('Act as this user (default: you)')))
    .addSubcommand(s => s.setName('lockdown').setDescription('Emergency lockdown controls'))
    .addSubcommand(s => s.setName('presets').setDescription('Apply a security preset (with preview)'))
    .addSubcommand(s => s.setName('recovery').setDescription('Recreate deleted channels/roles from snapshots'))
    .addSubcommandGroup(gr => gr.setName('whitelist').setDescription('Trusted users and roles (per module, no universal bypass)')
      .addSubcommand(s => scopeOpt(s.setName('add').setDescription('Trust a user or role').addUserOption(o => o.setName('user').setDescription('User')).addRoleOption(o => o.setName('role').setDescription('Role')), true).addStringOption(o => o.setName('duration').setDescription('Optional expiry, e.g. 12h, 7d')).addStringOption(o => o.setName('note').setDescription('Optional note').setMaxLength(100)))
      .addSubcommand(s => scopeOpt(s.setName('remove').setDescription('Remove trust').addUserOption(o => o.setName('user').setDescription('User')).addRoleOption(o => o.setName('role').setDescription('Role'))))
      .addSubcommand(s => scopeOpt(s.setName('list').setDescription('List trusted entries')))
      .addSubcommand(s => s.setName('check').setDescription('Check what a user is exempt from').addUserOption(o => o.setName('user').setDescription('User').setRequired(true)))
      .addSubcommand(s => scopeOpt(s.setName('reset').setDescription('Remove all trust entries'))))
    .addSubcommandGroup(gr => { const sec = o => o.setName('section').setDescription('Which part').addChoices({ name: 'Everything', value: 'all' }, ...SECTIONS.map(x => ({ name: x, value: x }))); return gr.setName('backup').setDescription('Security configuration backups')
      .addSubcommand(s => s.setName('create').setDescription('Create a backup').addStringOption(o => o.setName('name').setDescription('Label').setMaxLength(60)).addStringOption(sec))
      .addSubcommand(s => s.setName('list').setDescription('List backups'))
      .addSubcommand(s => s.setName('restore').setDescription('Preview and restore a backup').addIntegerOption(o => o.setName('id').setDescription('Backup number').setRequired(true).setMinValue(1)).addStringOption(sec))
      .addSubcommand(s => s.setName('delete').setDescription('Delete a backup').addIntegerOption(o => o.setName('id').setDescription('Backup number').setRequired(true).setMinValue(1))); });
  const an = new SlashCommandBuilder().setName('antinuke').setDescription('Configure Antinuke protection').setDefaultMemberPermissions(perm).setDMPermission(false)
    .addSubcommand(s => s.setName('setup').setDescription('Interactive Antinuke dashboard'))
    .addSubcommand(s => s.setName('status').setDescription('Show Antinuke status'))
    .addSubcommand(s => s.setName('configure').setDescription('Configure one protection event').addStringOption(o => o.setName('event').setDescription('Protection event').setRequired(true).setAutocomplete(true)))
    .addSubcommand(s => s.setName('logs').setDescription('Recent Antinuke incidents'));
  const am = new SlashCommandBuilder().setName('automod').setDescription('Configure Auto Moderation').setDefaultMemberPermissions(perm).setDMPermission(false)
    .addSubcommand(s => s.setName('setup').setDescription('Interactive AutoMod dashboard'))
    .addSubcommand(s => s.setName('status').setDescription('Show AutoMod status'))
    .addSubcommand(s => s.setName('configure').setDescription('Configure one filter').addStringOption(o => o.setName('filter').setDescription('AutoMod filter').setRequired(true).setAutocomplete(true)))
    .addSubcommand(s => s.setName('whitelist').setDescription('AutoMod-wide ignored roles, users and channels'));
  const rd = new SlashCommandBuilder().setName('raidprotection').setDescription('Raid protection').setDefaultMemberPermissions(perm).setDMPermission(false)
    .addSubcommand(s => s.setName('setup').setDescription('Interactive raid protection dashboard')).addSubcommand(s => s.setName('status').setDescription('Show raid protection status'));
  const vf = new SlashCommandBuilder().setName('verification').setDescription('Member verification').setDefaultMemberPermissions(perm).setDMPermission(false)
    .addSubcommand(s => s.setName('setup').setDescription('Interactive verification setup')).addSubcommand(s => s.setName('status').setDescription('Show verification status'));
  return [security, an, am, rd, vf].map(data => ({ data, execute: i => router.execute(i), security: true }));
}

module.exports = { Router, buildCommands };
