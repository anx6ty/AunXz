import { db } from "@/db";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

const commands: [string, string][] = [
  ["/security dashboard · health · stats · logs · incidents · history · case · test · lockdown · presets · recovery", "Central control centre with interactive navigation"],
  ["/security whitelist add · remove · list · check · reset", "Per-module trust (antinuke / automod / raid / verification / other), temporary entries, no universal bypass"],
  ["/security backup create · list · restore · delete", "Snapshots, restore preview, automatic pre-restore backup"],
  ["/antinuke setup · status · configure · logs", "106 protection events, paginated dashboard, per-event punishment / threshold / timeframe / exemptions"],
  ["/automod setup · status · configure · whitelist", "68 filters with anti-bypass normalisation and domain allow/block lists"],
  ["/raidprotection setup · status", "10 raid modules, automatic response and recovery"],
  ["/verification setup · status", "Button, text-CAPTCHA and question verification with auto-configure"],
];

const columns: { title: string; tone: string; items: string[] }[] = [
  {
    title: "Implemented & tested (mocked Discord)",
    tone: "border-emerald-300 bg-emerald-50",
    items: [
      "Antinuke: all 98 gateway/audit events covered by a table-driven test; thresholds, audit correlation, owner/bot/whitelist exemptions, hierarchy, duplicate protection",
      "7 punishments (warn, timeout, kick, ban, strip roles, quarantine, lockdown) + dry-run / global test mode",
      "8 heuristic detectors, risk score (signal only), deleted channel/role recovery",
      "AutoMod: 68 filters with positive samples + false-positive guards, bypass detection, ghost ping, impersonation",
      "Raid: 10 detectors, auto lockdown/slowmode/verification level, automatic recovery",
      "Verification flows, expiry cleanup (also after restart), auto-configure + undo",
      "Lockdown L1–L3 with journal and surgical restore",
      "Dashboards respect Discord limits; every button on the main screens is click-tested",
      "Migrations, validated config, cache invalidation, restart persistence",
      "Backups + restore preview, presets + preview, health check, stats, timeline, incident buttons",
    ],
  },
  {
    title: "Partially implemented",
    tone: "border-amber-300 bg-amber-50",
    items: [
      "Voice disconnect/move: Discord batches those audit entries — only fresh entries are attributable",
      "Invite-raid detection needs Manage Server and is rate limited",
      "Permission snapshots: role permissions only (no channel overwrites)",
      "AntiSlurs ships no built-in slur list; profanity/insult lists are small by design",
      "CAPTCHA is a text code challenge, not an image",
      "Recovery recreates structure only (no messages / role members)",
    ],
  },
  {
    title: "Blocked by Discord · not implemented · not performed",
    tone: "border-rose-300 bg-rose-50",
    items: [
      "Blocked: no actor for integrations/webhook/position cascades — reported as unattributed, nobody punished",
      "Blocked: stolen-token detection is impossible; only observable patterns are used",
      "Not implemented: native Discord AutoMod rule sync",
      "Not implemented: media content scanning and link-reputation lookups",
      "Not performed: live-server integration tests (no bot token / guild here)",
      "26 pre-existing failures in nexora/template/embedsystem suites also fail on the untouched upstream checkout",
    ],
  },
];

const steps = [
  "Copy aunxz/security, the patched index.js, test/_securityMock.js, test/security-*.test.js and .env.example into the AunXz repo.",
  "npm install (no new dependencies) → npm test.",
  "Developer Portal → enable the Server Members and Message Content privileged intents.",
  "Give the bot View Audit Log, Manage Roles/Channels/Server, Kick/Ban/Moderate, Manage Messages/Webhooks (or Administrator) and drag its role above every staff role.",
  "node index.js — commands register on startup (set GUILD_ID for instant guild registration). Tables migrate automatically.",
  "In Discord: /security health → /security presets → /antinuke setup → set log channels → /security whitelist add → /security test.",
];

export default async function HomePage() {
  let dbOk = true;
  try {
    await db.execute(sql`select 1`);
  } catch {
    dbOk = false;
  }

  return (
    <main className="min-h-screen bg-slate-950 px-6 py-12 text-slate-100">
      <div className="mx-auto max-w-6xl space-y-10">
        <header className="space-y-3">
          <p className="text-sm uppercase tracking-[0.12em] text-indigo-300">AunXz Security System</p>
          <h1 className="text-4xl font-semibold leading-tight">Elite Discord security, rebuilt for AunXz</h1>
          <p className="max-w-3xl text-slate-300">
            The Discord.js v14 / CommonJS / SQLite implementation lives in <code className="rounded bg-slate-800 px-1.5 py-0.5">aunxz/security</code>, hooked into the
            existing bundle with seven small edits. This page is the delivery report; the full version is in <code className="rounded bg-slate-800 px-1.5 py-0.5">aunxz/SECURITY.md</code>.
          </p>
          <div className="flex flex-wrap gap-3 text-sm">
            <span className="rounded-full bg-emerald-500/15 px-3 py-1 text-emerald-300">125 security tests passing</span>
            <span className="rounded-full bg-indigo-500/15 px-3 py-1 text-indigo-300">100 / 100 global slash commands (Discord max)</span>
            <span className={`rounded-full px-3 py-1 ${dbOk ? "bg-emerald-500/15 text-emerald-300" : "bg-rose-500/15 text-rose-300"}`}>
              Preview database: {dbOk ? "reachable" : "unavailable"}
            </span>
          </div>
        </header>

        <section className="space-y-4">
          <h2 className="text-2xl font-semibold">Command structure</h2>
          <div className="overflow-hidden rounded-2xl border border-slate-800">
            {commands.map(([cmd, desc]) => (
              <div key={cmd} className="grid gap-1 border-b border-slate-800 bg-slate-900/60 px-5 py-4 last:border-b-0 md:grid-cols-[2fr_3fr] md:gap-6">
                <code className="text-sm text-indigo-200">{cmd}</code>
                <p className="text-sm text-slate-300">{desc}</p>
              </div>
            ))}
          </div>
          <p className="text-sm text-slate-400">
            The old <code>/antinuke</code> and <code>/automod</code> were superseded (legacy limits import with one button). <code>/whitelist</code>, <code>/antilink</code>,{" "}
            <code>/antispam</code>, <code>/antiraid</code>, <code>/antibot</code>, <code>/antiwebhook</code> and every other command are untouched; the legacy whitelist is still honoured.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-2xl font-semibold">Status report</h2>
          <div className="grid gap-4 lg:grid-cols-3">
            {columns.map((c) => (
              <div key={c.title} className={`rounded-2xl border p-5 text-slate-900 ${c.tone}`}>
                <h3 className="mb-3 text-base font-semibold">{c.title}</h3>
                <ul className="list-disc space-y-2 pl-5 text-sm">
                  {c.items.map((i) => (
                    <li key={i}>{i}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>

        <section className="space-y-4">
          <h2 className="text-2xl font-semibold">Deployment</h2>
          <ol className="list-decimal space-y-2 rounded-2xl border border-slate-800 bg-slate-900/60 p-6 pl-10 text-sm text-slate-200">
            {steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </section>
      </div>
    </main>
  );
}
