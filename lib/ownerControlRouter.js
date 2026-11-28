'use strict';

const https = require('node:https');
const http = require('node:http');
const { SlashCommandBuilder, AttachmentBuilder } = require('discord.js');
const v2ui = require('./v2ui');

const MAX_ZIP_DOWNLOAD_BYTES = 5 * 1024 * 1024;

function fetchBuffer(url, maxBytes = MAX_ZIP_DOWNLOAD_BYTES, redirects = 3) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return reject(new Error('Unsupported attachment URL protocol.'));
    }
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.get(parsed, { timeout: 15000 }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(fetchBuffer(res.headers.location, maxBytes, redirects - 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Failed to download attachment (HTTP ${res.statusCode}).`));
      }
      const chunks = [];
      let total = 0;
      res.on('data', chunk => {
        total += chunk.length;
        if (total > maxBytes) {
          req.destroy(new Error(`Attachment exceeds maximum allowed size (${maxBytes} bytes).`));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Attachment download timed out.')));
    req.on('error', reject);
  });
}

function createOwnerControlRouter({
  db,
  isOwner,
  membershipService,
  blacklistService,
  serversService,
  emojiRegistry
}) {
  const sessions = new v2ui.PanelSessionStore({ ttlMs: 20 * 60 * 1000, maxSessions: 600 });

  const em = key => {
    try {
      return emojiRegistry?.emoji(key) || '';
    } catch {
      return '';
    }
  };

  function denyOwner(interaction) {
    return v2ui.safeRespond(interaction, v2ui.v2Payload({
      container: v2ui.noticeContainer({
        title: `${em('AUNXZ_BLOCKED')} Owner Only`,
        body: 'This command is restricted to authorized AunXz bot owners.',
        accentColor: v2ui.DEFAULT_COLORS.danger
      }),
      ephemeral: true
    }));
  }

  function errReply(interaction, title, body, update = false) {
    const payload = v2ui.v2Payload({
      container: v2ui.noticeContainer({
        title: `${em('AUNXZ_ERROR')} ${title}`,
        body,
        accentColor: v2ui.DEFAULT_COLORS.danger
      }),
      ephemeral: true
    });
    return update ? v2ui.safeUpdate(interaction, payload) : v2ui.safeRespond(interaction, payload);
  }

  // ── Slash Command Definitions ───────────────────────────────────────────────

  const membershipCommand = {
    ownerOnly: true,
    data: new SlashCommandBuilder()
      .setName('membership')
      .setDescription('[Owner] Manage AunXz server memberships.')
      .addSubcommand(s => s
        .setName('add')
        .setDescription('Grant or activate a server membership.')
        .addStringOption(o => o.setName('server_id').setDescription('Discord server ID').setRequired(true))
        .addStringOption(o => o.setName('plan').setDescription('Membership plan (Premium, Supporter, Partner)').setRequired(true).setAutocomplete(true))
        .addStringOption(o => o.setName('duration').setDescription('Membership duration').setRequired(true)
          .addChoices(
            { name: '7d (7 days)', value: '7d' },
            { name: '30d (30 days)', value: '30d' },
            { name: '1y (1 year)', value: '1y' },
            { name: 'lifetime', value: 'lifetime' },
            { name: 'custom-days', value: 'custom-days' }
          ))
        .addIntegerOption(o => o.setName('custom_days').setDescription('Days (1-3650) when duration is custom-days').setMinValue(1).setMaxValue(3650))
        .addStringOption(o => o.setName('note').setDescription('Optional internal note'))
        .addBooleanOption(o => o.setName('notify_owner').setDescription('Attempt to DM the server owner with plan details')))
      .addSubcommand(s => s
        .setName('remove')
        .setDescription('Remove a server membership while preserving history.')
        .addStringOption(o => o.setName('server_id').setDescription('Discord server ID').setRequired(true)))
      .addSubcommand(s => s
        .setName('extend')
        .setDescription('Extend an existing server membership.')
        .addStringOption(o => o.setName('server_id').setDescription('Discord server ID').setRequired(true))
        .addStringOption(o => o.setName('duration').setDescription('Extension duration').setRequired(true)
          .addChoices(
            { name: '7d (7 days)', value: '7d' },
            { name: '30d (30 days)', value: '30d' },
            { name: '1y (1 year)', value: '1y' },
            { name: 'lifetime', value: 'lifetime' },
            { name: 'custom-days', value: 'custom-days' }
          ))
        .addIntegerOption(o => o.setName('custom_days').setDescription('Days (1-3650) when duration is custom-days').setMinValue(1).setMaxValue(3650))
        .addStringOption(o => o.setName('note').setDescription('Optional internal note')))
      .addSubcommand(s => s
        .setName('list')
        .setDescription('Browse and manage all server memberships.'))
      .addSubcommand(s => s
        .setName('info')
        .setDescription('Inspect membership details and history for a server.')
        .addStringOption(o => o.setName('server_id').setDescription('Discord server ID').setRequired(true))),
    async execute(interaction) {
      if (!isOwner(interaction.user?.id)) return denyOwner(interaction);
      const sub = interaction.options.getSubcommand();
      const client = interaction.client;

      if (sub === 'list') {
        const session = sessions.create(interaction.user.id, { domain: 'ms', search: '', sort: 'newest', page: 1 });
        return v2ui.safeRespond(interaction, membershipService.buildListPayload({ session, search: '', sort: 'newest', page: 1, client }));
      }

      const serverId = String(interaction.options.getString('server_id', true) || '').trim();
      if (!v2ui.isValidSnowflake(serverId)) {
        return errReply(interaction, 'Invalid Server ID', 'Provide a valid 17–20 digit Discord server ID.');
      }

      if (sub === 'info') {
        const session = sessions.create(interaction.user.id, { domain: 'ms', search: '', sort: 'newest', page: 1, selectedGuildId: serverId });
        return v2ui.safeRespond(interaction, membershipService.buildDetailPayload({ session, guildId: serverId, client, showBack: true }));
      }

      if (sub === 'add') {
        const plan = interaction.options.getString('plan', true);
        const duration = interaction.options.getString('duration', true);
        const customDays = interaction.options.getInteger('custom_days');
        const note = interaction.options.getString('note') || '';
        const notifyOwner = Boolean(interaction.options.getBoolean('notify_owner'));

        const guildName = await membershipService.resolveGuildName(client, serverId, '');
        let row;
        try {
          row = membershipService.addMembership({
            guildId: serverId,
            guildName,
            plan,
            duration,
            customDays,
            note,
            actorId: interaction.user.id
          });
        } catch (err) {
          return errReply(interaction, 'Membership Failed', err.message);
        }

        let dmNote = '';
        if (notifyOwner) {
          const dmRes = await membershipService.notifyGuildOwner(client, serverId, {
            title: `${em('AUNXZ_DIAMOND')} AunXz Membership Activated`,
            body: `**${row.guildName || serverId}** now has the **${row.plan}** plan.\n-# Entitlement: Command cooldown bypass\n-# Expiry: ${row.isLifetime ? 'Lifetime' : `<t:${v2ui.toUnix(row.expiresAt)}:F> (<t:${v2ui.toUnix(row.expiresAt)}:R>)`}`,
            note: `Server ID: ${serverId}`,
            accentColor: v2ui.DEFAULT_COLORS.success
          });
          dmNote = dmRes.sent
            ? `\n-# Owner DM notification: Sent to <@${dmRes.ownerId}>`
            : `\n-# Owner DM notification failed: ${dmRes.error}`;
        }

        const session = sessions.create(interaction.user.id, { domain: 'ms', search: '', sort: 'newest', page: 1, selectedGuildId: serverId });
        const durText = row.isLifetime ? 'Lifetime' : `Expires <t:${v2ui.toUnix(row.expiresAt)}:R>`;
        return v2ui.safeRespond(interaction, v2ui.v2Payload({
          container: v2ui.noticeContainer({
            title: `${em('AUNXZ_SUCCESS')} Membership activated`,
            body: `**${v2ui.clip(row.guildName || serverId, 80)}** now has the **${row.plan}** plan.`,
            note: `Duration: ${durText} • Granted by: ${interaction.user.id}${dmNote}`,
            accentColor: v2ui.DEFAULT_COLORS.success,
            rows: [
              new v2ui.ActionRowBuilder().addComponents(
                new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${serverId}:view`).setLabel('View Membership').setStyle(v2ui.ButtonStyle.Secondary)
              )
            ]
          }),
          ephemeral: true
        }));
      }

      if (sub === 'extend') {
        const duration = interaction.options.getString('duration', true);
        const customDays = interaction.options.getInteger('custom_days');
        const note = interaction.options.getString('note') || '';
        const guildName = await membershipService.resolveGuildName(client, serverId, '');
        let row;
        try {
          row = membershipService.extendMembership({
            guildId: serverId,
            guildName,
            duration,
            customDays,
            note,
            actorId: interaction.user.id
          });
        } catch (err) {
          return errReply(interaction, 'Extend Failed', err.message);
        }
        const session = sessions.create(interaction.user.id, { domain: 'ms', search: '', sort: 'newest', page: 1, selectedGuildId: serverId });
        const durText = row.isLifetime ? 'Lifetime' : `<t:${v2ui.toUnix(row.expiresAt)}:F> (<t:${v2ui.toUnix(row.expiresAt)}:R>)`;
        return v2ui.safeRespond(interaction, v2ui.v2Payload({
          container: v2ui.noticeContainer({
            title: `${em('AUNXZ_SUCCESS')} Membership extended`,
            body: `**${v2ui.clip(row.guildName || serverId, 80)}** (${row.plan}) has been extended.`,
            note: `Expiry: ${durText} • Updated by: ${interaction.user.id}`,
            accentColor: v2ui.DEFAULT_COLORS.success,
            rows: [
              new v2ui.ActionRowBuilder().addComponents(
                new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${serverId}:view`).setLabel('View Membership').setStyle(v2ui.ButtonStyle.Secondary)
              )
            ]
          }),
          ephemeral: true
        }));
      }

      if (sub === 'remove') {
        const existing = membershipService.getMembership(serverId);
        if (!existing || existing.status === 'removed') {
          return errReply(interaction, 'Membership Not Found', `No active or expired membership exists for server \`${serverId}\`.`);
        }
        const session = sessions.create(interaction.user.id, { domain: 'ms', search: '', sort: 'newest', page: 1, selectedGuildId: serverId });
        return v2ui.safeRespond(interaction, v2ui.v2Payload({
          container: v2ui.noticeContainer({
            title: `${em('AUNXZ_WARNING')} Confirm Membership Removal`,
            body: `Remove the **${existing.plan}** membership from **${v2ui.clip(existing.guildName || serverId, 80)}** (\`${serverId}\`)?`,
            note: 'Entitlements will be revoked immediately. Membership audit history will be preserved.',
            accentColor: v2ui.DEFAULT_COLORS.danger,
            rows: [
              new v2ui.ActionRowBuilder().addComponents(
                new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${serverId}:remove_confirm`).setLabel('Confirm Remove').setStyle(v2ui.ButtonStyle.Danger),
                new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${serverId}:view`).setLabel('Cancel').setStyle(v2ui.ButtonStyle.Secondary)
              )
            ]
          }),
          ephemeral: true
        }));
      }
    }
  };

  const blacklistCommand = {
    ownerOnly: true,
    data: new SlashCommandBuilder()
      .setName('blacklist')
      .setDescription('[Owner] Manage the global AunXz user/server-owner blacklist.')
      .addSubcommand(s => s
        .setName('add')
        .setDescription('Globally blacklist a Discord user (blocks servers they own).')
        .addStringOption(o => o.setName('user_id').setDescription('Discord user ID or @mention').setRequired(true))
        .addStringOption(o => o.setName('reason').setDescription('Reason for restriction')))
      .addSubcommand(s => s
        .setName('remove')
        .setDescription('Remove a user from the global blacklist.')
        .addStringOption(o => o.setName('user_id').setDescription('Discord user ID or @mention').setRequired(true)))
      .addSubcommand(s => s
        .setName('list')
        .setDescription('Browse globally blacklisted users.')),
    async execute(interaction) {
      if (!isOwner(interaction.user?.id)) return denyOwner(interaction);
      const sub = interaction.options.getSubcommand();
      const client = interaction.client;

      if (sub === 'list') {
        const session = sessions.create(interaction.user.id, { domain: 'bl', search: '', sort: 'newest', page: 1 });
        return v2ui.safeRespond(interaction, blacklistService.buildListPayload({ session, search: '', sort: 'newest', page: 1, client }));
      }

      const rawUser = interaction.options.getString('user_id', true);
      if (sub === 'add') {
        const reason = interaction.options.getString('reason') || '';
        let res;
        try {
          res = await blacklistService.add({ userId: rawUser, reason, actorId: interaction.user.id, client });
        } catch (err) {
          return errReply(interaction, 'Blacklist Failed', err.message);
        }

        const title = res.status === 'already_blacklisted'
          ? `${em('AUNXZ_INFO')} User already blacklisted`
          : res.status === 'updated_reason'
            ? `${em('AUNXZ_SUCCESS')} Blacklist reason updated`
            : `${em('AUNXZ_SUCCESS')} User blacklisted`;
        const body = res.status === 'already_blacklisted'
          ? `**${v2ui.clip(res.displayName, 80)}** (\`${res.entry.userId}\`) is already on the AunXz blacklist.\n-# Reason: ${v2ui.clip(res.entry.reason, 200)}`
          : `**${v2ui.clip(res.displayName, 80)}** has been ${res.status === 'updated_reason' ? 'updated on' : 'added to'} the AunXz blacklist.`;

        const session = sessions.create(interaction.user.id, { domain: 'bl', search: '', sort: 'newest', page: 1 });
        return v2ui.safeRespond(interaction, v2ui.v2Payload({
          container: v2ui.noticeContainer({
            title,
            body,
            note: `Owned AunXz servers affected: ${res.ownedGuilds.length} • Case: ${res.entry.caseId}`,
            accentColor: res.status === 'already_blacklisted' ? v2ui.DEFAULT_COLORS.warning : v2ui.DEFAULT_COLORS.success,
            rows: [
              new v2ui.ActionRowBuilder().addComponents(
                new v2ui.ButtonBuilder().setCustomId(`axbl:detail:${session.token}:${res.entry.userId}:view`).setLabel('View User').setStyle(v2ui.ButtonStyle.Secondary)
              )
            ]
          }),
          ephemeral: true
        }));
      }

      if (sub === 'remove') {
        let removed;
        try {
          removed = blacklistService.remove({ userId: rawUser, actorId: interaction.user.id });
        } catch (err) {
          return errReply(interaction, 'Removal Failed', err.message);
        }
        const display = removed.lastKnownUsername || removed.userId;
        return v2ui.safeRespond(interaction, v2ui.v2Payload({
          container: v2ui.noticeContainer({
            title: `${em('AUNXZ_SUCCESS')} User removed from blacklist`,
            body: `**${v2ui.clip(display, 80)}** can use AunXz again, subject to the normal server and command permissions.`,
            note: `Case ${removed.caseId} • Audit history preserved`,
            accentColor: v2ui.DEFAULT_COLORS.success
          }),
          ephemeral: true
        }));
      }
    }
  };

  const serversCommand = {
    ownerOnly: true,
    data: new SlashCommandBuilder()
      .setName('servers')
      .setDescription('[Owner] Interactive AunXz server management dashboard.'),
    async execute(interaction) {
      if (!isOwner(interaction.user?.id)) return denyOwner(interaction);
      const session = sessions.create(interaction.user.id, { domain: 'srv', search: '', sort: 'newest', page: 1 });
      return v2ui.safeRespond(interaction, serversService.buildListPayload({
        session,
        client: interaction.client,
        search: '',
        sort: 'newest',
        page: 1
      }));
    }
  };

  const emojiCommand = {
    ownerOnly: true,
    data: new SlashCommandBuilder()
      .setName('emoji')
      .setDescription('[Owner] Browse, customize, export, and import AunXz emojis.')
      .addSubcommand(s => s
        .setName('list')
        .setDescription('Inspect the project-wide AunXz emoji registry and usage index.'))
      .addSubcommand(s => s
        .setName('set')
        .setDescription('Customize a registered emoji key.')
        .addStringOption(o => o.setName('key').setDescription('Registry key (e.g. AUNXZ_SUCCESS)').setRequired(true).setAutocomplete(true))
        .addStringOption(o => o.setName('emoji').setDescription('Unicode emoji or <:name:id> / <a:name:id>').setRequired(true)))
      .addSubcommand(s => s
        .setName('save')
        .setDescription('Export a versioned, checksummed ZIP backup of the emoji registry.'))
      .addSubcommand(s => s
        .setName('load')
        .setDescription('Validate and preview an emoji registry ZIP archive before importing.')
        .addAttachmentOption(o => o.setName('zip').setDescription('Backup ZIP archive from /emoji save').setRequired(true))),
    async execute(interaction) {
      if (!isOwner(interaction.user?.id)) return denyOwner(interaction);
      const sub = interaction.options.getSubcommand();
      const client = interaction.client;

      if (sub === 'list') {
        const session = sessions.create(interaction.user.id, { domain: 'em', search: '', locationType: 'all', sort: 'az', page: 1 });
        return v2ui.safeRespond(interaction, emojiRegistry.buildListPayload({
          session,
          search: '',
          locationType: 'all',
          sort: 'az',
          page: 1
        }));
      }

      if (sub === 'set') {
        const keyInput = interaction.options.getString('key', true);
        const emojiInput = interaction.options.getString('emoji', true);
        let res;
        try {
          res = emojiRegistry.setEmoji(keyInput, emojiInput, interaction.user.id, client);
        } catch (err) {
          return errReply(interaction, 'Invalid Emoji Update', err.message);
        }
        return v2ui.safeRespond(interaction, v2ui.v2Payload({
          container: v2ui.noticeContainer({
            title: `${em('AUNXZ_SUCCESS')} Emoji updated`,
            body: `\`${res.current.key}\` changed from ${res.previous.currentValue} to ${res.current.currentValue}.`,
            note: 'All future AunXz messages using this key will use the new value.',
            accentColor: v2ui.DEFAULT_COLORS.success
          }),
          ephemeral: true
        }));
      }

      if (sub === 'save') {
        const exported = emojiRegistry.exportBackupZip(interaction.user.id);
        const file = new AttachmentBuilder(exported.buffer, { name: exported.filename });
        return v2ui.safeRespond(interaction, v2ui.v2Payload({
          container: v2ui.noticeContainer({
            title: `${em('AUNXZ_SAVE')} Emoji Registry Backup Exported`,
            body: `Exported **${exported.manifest.entryCount}** registered emoji entries in a checksummed ZIP archive (\`${exported.filename}\`).`,
            note: `Format v${exported.manifest.version} • SHA-256: ${exported.manifest.registrySha256.slice(0, 16)}…`,
            accentColor: v2ui.DEFAULT_COLORS.success
          }),
          files: [file],
          ephemeral: true
        }));
      }

      if (sub === 'load') {
        const att = interaction.options.getAttachment('zip', true);
        if (!att?.url) {
          return errReply(interaction, 'Missing Archive', 'Attach a valid ZIP archive exported by `/emoji save`.');
        }
        const nameLower = String(att.name || '').toLowerCase();
        if (!nameLower.endsWith('.zip')) {
          return errReply(interaction, 'Invalid File Type', 'Only `.zip` archives exported by `/emoji save` are accepted.');
        }
        if (att.size && att.size > MAX_ZIP_DOWNLOAD_BYTES) {
          return errReply(interaction, 'File Too Large', `Archive exceeds the ${Math.floor(MAX_ZIP_DOWNLOAD_BYTES / (1024 * 1024))} MB safety limit.`);
        }

        await interaction.deferReply({ ephemeral: true }).catch(() => { });
        let preview;
        try {
          const buf = await fetchBuffer(att.url, MAX_ZIP_DOWNLOAD_BYTES);
          preview = emojiRegistry.previewImportZip(buf, client);
        } catch (err) {
          return errReply(interaction, 'Import Validation Failed', err.message, true);
        }

        const session = sessions.create(interaction.user.id, { domain: 'em_import', preview });
        const addedNames = preview.added.slice(0, 10).map(x => `\`${x.key}\``).join(', ') + (preview.added.length > 10 ? ` (+${preview.added.length - 10} more)` : '');
        const changedNames = preview.changed.slice(0, 10).map(x => `\`${x.key}\``).join(', ') + (preview.changed.length > 10 ? ` (+${preview.changed.length - 10} more)` : '');

        const bodyLines = [
          `**Added:** ${addedNames || 'None'}`,
          `**Changed:** ${changedNames || 'None'}`,
          `**Skipped:** ${preview.skipped.length} entr${preview.skipped.length === 1 ? 'y' : 'ies'} (invalid checksum, unavailable, or unchanged)`
        ];

        return v2ui.safeUpdate(interaction, v2ui.v2Payload({
          container: v2ui.noticeContainer({
            title: `## EMOJI IMPORT PREVIEW`,
            body: bodyLines.join('\n'),
            note: `Added: ${preview.added.length} • Changed: ${preview.changed.length} • Skipped: ${preview.skipped.length}`,
            accentColor: v2ui.DEFAULT_COLORS.info,
            rows: [
              new v2ui.ActionRowBuilder().addComponents(
                new v2ui.ButtonBuilder().setCustomId(`axem:import:${session.token}:confirm`).setLabel('Confirm Import').setStyle(v2ui.ButtonStyle.Success).setDisabled(preview.added.length === 0 && preview.changed.length === 0),
                new v2ui.ButtonBuilder().setCustomId(`axem:import:${session.token}:details`).setLabel('View Details').setStyle(v2ui.ButtonStyle.Secondary),
                new v2ui.ButtonBuilder().setCustomId(`axem:import:${session.token}:cancel`).setLabel('Cancel').setStyle(v2ui.ButtonStyle.Danger)
              )
            ]
          }),
          ephemeral: true
        }));
      }
    }
  };

  // ── Autocomplete ────────────────────────────────────────────────────────────

  async function handleAutocomplete(interaction) {
    if (!interaction.isAutocomplete?.()) return false;
    if (!['membership', 'emoji'].includes(interaction.commandName)) return false;
    if (!isOwner(interaction.user?.id)) {
      await interaction.respond([]).catch(() => { });
      return true;
    }

    const focused = interaction.options.getFocused?.(true);
    const q = String(focused?.value || '').toLowerCase();

    if (interaction.commandName === 'membership' && focused?.name === 'plan') {
      const plans = membershipService.getConfiguredPlans()
        .filter(p => p.toLowerCase().includes(q))
        .slice(0, 25)
        .map(p => ({ name: p, value: p }));
      await interaction.respond(plans).catch(() => { });
      return true;
    }

    if (interaction.commandName === 'emoji' && focused?.name === 'key') {
      const res = emojiRegistry.listEntries({ search: q, page: 1, pageSize: 25 });
      const choices = res.items.map(item => ({
        name: `${item.key} (${item.name}) — ${item.currentValue}`.slice(0, 100),
        value: item.key
      }));
      await interaction.respond(choices).catch(() => { });
      return true;
    }

    await interaction.respond([]).catch(() => { });
    return true;
  }

  // ── Component & Modal Router ────────────────────────────────────────────────

  async function handleInteraction(interaction) {
    const id = interaction.customId;
    if (!id || typeof id !== 'string') return false;

    // Handle Join Log "Manage Server" button (axsrv:joinguild:<guildId>)
    if (interaction.isButton?.() && id.startsWith('axsrv:joinguild:')) {
      if (!isOwner(interaction.user?.id)) {
        await denyOwner(interaction);
        return true;
      }
      if (typeof interaction.deferReply === 'function' && !interaction.deferred && !interaction.replied) {
        await interaction.deferReply({ ephemeral: true }).catch(() => { });
      }
      const guildId = id.split(':')[2];
      const session = sessions.create(interaction.user.id, { domain: 'srv', search: '', sort: 'newest', page: 1 });
      const payload = await serversService.buildControlPanelPayload({ session, client: interaction.client, guildId, showBack: true });
      await v2ui.safeRespond(interaction, payload);
      return true;
    }

    if (!/^(axms|axbl|axsrv|axem):/.test(id)) return false;

    const parts = id.split(':');
    const prefix = parts[0];
    const kind = parts[1];
    const token = parts[2];

    const session = await v2ui.validateOwnerSession({
      interaction,
      store: sessions,
      token,
      isOwner,
      emojiFn: em
    });
    if (!session) return true;

    const client = interaction.client;

    // ── Membership Interactions (axms) ────────────────────────────────────────
    if (prefix === 'axms') {
      if (kind === 'select' && interaction.isStringSelectMenu?.()) {
        const guildId = interaction.values?.[0];
        return v2ui.safeUpdate(interaction, membershipService.buildDetailPayload({ session, guildId, client, showBack: true })), true;
      }
      if (kind === 'list' && interaction.isButton?.()) {
        const action = parts[3];
        if (action === 'close') {
          sessions.delete(token);
          await v2ui.safeUpdate(interaction, v2ui.v2Payload({
            container: v2ui.noticeContainer({ title: 'Panel Closed', body: 'Membership panel closed.', accentColor: v2ui.DEFAULT_COLORS.info }),
            ephemeral: true
          }));
          return true;
        }
        if (action === 'search') {
          const modal = v2ui.buildTextModal({
            customId: `axms:modal:${token}:search`,
            title: 'Search Memberships',
            fields: [{ customId: 'query', label: 'Guild name, Guild ID, or Plan', required: false, value: session.search || '', placeholder: 'Leave empty to clear search' }]
          });
          await interaction.showModal(modal);
          return true;
        }
        if (action === 'sort') {
          const order = ['newest', 'oldest', 'az', 'za'];
          session.sort = order[(order.indexOf(session.sort || 'newest') + 1) % order.length];
          session.page = 1;
        } else if (action === 'prev') {
          session.page = Math.max(1, (session.page || 1) - 1);
        } else if (action === 'next') {
          session.page = (session.page || 1) + 1;
        }
        await v2ui.safeUpdate(interaction, membershipService.buildListPayload({ session, search: session.search, sort: session.sort, page: session.page, client }));
        return true;
      }
      if (kind === 'detail' && interaction.isButton?.()) {
        const guildId = parts[3];
        const action = parts[4];
        if (action === 'back') {
          await v2ui.safeUpdate(interaction, membershipService.buildListPayload({ session, search: session.search, sort: session.sort, page: session.page, client }));
          return true;
        }
        if (action === 'view') {
          await v2ui.safeUpdate(interaction, membershipService.buildDetailPayload({ session, guildId, client, showBack: true }));
          return true;
        }
        if (action === 'history') {
          session.historyPage = 1;
          await v2ui.safeUpdate(interaction, membershipService.buildHistoryPayload({ session, guildId, page: 1 }));
          return true;
        }
        if (action === 'extend') {
          const modal = v2ui.buildTextModal({
            customId: `axms:modal:${token}:${guildId}:extend`,
            title: 'Extend Membership',
            fields: [
              { customId: 'duration', label: 'Duration (7d, 30d, 1y, lifetime, or days)', required: true, placeholder: '30d or 45' },
              { customId: 'note', label: 'Optional note', required: false, maxLength: 300 }
            ]
          });
          await interaction.showModal(modal);
          return true;
        }
        if (action === 'plan') {
          const modal = v2ui.buildTextModal({
            customId: `axms:modal:${token}:${guildId}:plan`,
            title: 'Change Membership Plan',
            fields: [
              { customId: 'plan', label: `Plan (${membershipService.getConfiguredPlans().join(', ')})`, required: true, placeholder: 'Premium' },
              { customId: 'duration', label: 'Optional new duration (blank keeps expiry)', required: false, placeholder: '7d, 30d, 1y, lifetime, or days' },
              { customId: 'note', label: 'Optional note', required: false, maxLength: 300 }
            ]
          });
          await interaction.showModal(modal);
          return true;
        }
        if (action === 'remove') {
          const m = membershipService.getMembership(guildId);
          await v2ui.safeUpdate(interaction, v2ui.v2Payload({
            container: v2ui.noticeContainer({
              title: `${em('AUNXZ_WARNING')} Remove Membership?`,
              body: `Remove **${m?.plan || 'membership'}** from **${v2ui.clip(m?.guildName || guildId, 80)}** (\`${guildId}\`)?`,
              note: 'Entitlements will be revoked immediately; history will be preserved.',
              accentColor: v2ui.DEFAULT_COLORS.danger,
              rows: [
                new v2ui.ActionRowBuilder().addComponents(
                  new v2ui.ButtonBuilder().setCustomId(`axms:detail:${token}:${guildId}:remove_confirm`).setLabel('Confirm Remove').setStyle(v2ui.ButtonStyle.Danger),
                  new v2ui.ButtonBuilder().setCustomId(`axms:detail:${token}:${guildId}:view`).setLabel('Cancel').setStyle(v2ui.ButtonStyle.Secondary)
                )
              ]
            }),
            ephemeral: true
          }));
          return true;
        }
        if (action === 'remove_confirm') {
          try {
            const removed = membershipService.removeMembership({ guildId, actorId: interaction.user.id });
            await v2ui.safeUpdate(interaction, v2ui.v2Payload({
              container: v2ui.noticeContainer({
                title: `${em('AUNXZ_SUCCESS')} Membership Removed`,
                body: `Membership for **${v2ui.clip(removed.guildName || guildId, 80)}** (\`${guildId}\`) has been removed.`,
                note: 'History has been preserved.',
                accentColor: v2ui.DEFAULT_COLORS.success,
                rows: [
                  new v2ui.ActionRowBuilder().addComponents(
                    new v2ui.ButtonBuilder().setCustomId(`axms:detail:${token}:${guildId}:history`).setLabel('View History').setStyle(v2ui.ButtonStyle.Secondary),
                    new v2ui.ButtonBuilder().setCustomId(`axms:detail:${token}:${guildId}:back`).setLabel('Back to List').setStyle(v2ui.ButtonStyle.Secondary)
                  )
                ]
              }),
              ephemeral: true
            }));
          } catch (err) {
            await errReply(interaction, 'Remove Failed', err.message, true);
          }
          return true;
        }
      }
      if (kind === 'history' && interaction.isButton?.()) {
        const guildId = parts[3];
        const dir = parts[4];
        session.historyPage = dir === 'prev' ? Math.max(1, (session.historyPage || 1) - 1) : (session.historyPage || 1) + 1;
        await v2ui.safeUpdate(interaction, membershipService.buildHistoryPayload({ session, guildId, page: session.historyPage }));
        return true;
      }
      if (kind === 'modal' && interaction.isModalSubmit?.()) {
        if (parts[3] === 'search') {
          session.search = interaction.fields.getTextInputValue('query').trim();
          session.page = 1;
          await v2ui.safeUpdate(interaction, membershipService.buildListPayload({ session, search: session.search, sort: session.sort, page: 1, client }));
          return true;
        }
        const guildId = parts[3];
        const action = parts[4];
        const guildName = await membershipService.resolveGuildName(client, guildId, '');
        if (action === 'extend') {
          const rawDur = interaction.fields.getTextInputValue('duration').trim();
          const note = interaction.fields.getTextInputValue('note').trim();
          const isNum = /^\d+$/.test(rawDur);
          try {
            membershipService.extendMembership({
              guildId,
              guildName,
              duration: isNum ? 'custom-days' : rawDur,
              customDays: isNum ? Number(rawDur) : null,
              note,
              actorId: interaction.user.id
            });
            await v2ui.safeUpdate(interaction, membershipService.buildDetailPayload({ session, guildId, client, showBack: true }));
          } catch (err) {
            await errReply(interaction, 'Extend Failed', err.message);
          }
          return true;
        }
        if (action === 'plan') {
          const plan = interaction.fields.getTextInputValue('plan').trim();
          const rawDur = interaction.fields.getTextInputValue('duration').trim();
          const note = interaction.fields.getTextInputValue('note').trim();
          const isNum = /^\d+$/.test(rawDur);
          try {
            membershipService.changePlan({
              guildId,
              guildName,
              plan,
              duration: rawDur ? (isNum ? 'custom-days' : rawDur) : null,
              customDays: isNum ? Number(rawDur) : null,
              note,
              actorId: interaction.user.id
            });
            await v2ui.safeUpdate(interaction, membershipService.buildDetailPayload({ session, guildId, client, showBack: true }));
          } catch (err) {
            await errReply(interaction, 'Plan Update Failed', err.message);
          }
          return true;
        }
      }
    }

    // ── Global Blacklist Interactions (axbl) ──────────────────────────────────
    if (prefix === 'axbl') {
      if (kind === 'select' && interaction.isStringSelectMenu?.()) {
        const userId = interaction.values?.[0];
        await interaction.deferUpdate().catch(() => { });
        await v2ui.safeUpdate(interaction, await blacklistService.buildDetailPayload({ session, userId, client }));
        return true;
      }
      if (kind === 'list' && interaction.isButton?.()) {
        const action = parts[3];
        if (action === 'close') {
          sessions.delete(token);
          await v2ui.safeUpdate(interaction, v2ui.v2Payload({
            container: v2ui.noticeContainer({ title: 'Panel Closed', body: 'Blacklist panel closed.', accentColor: v2ui.DEFAULT_COLORS.info }),
            ephemeral: true
          }));
          return true;
        }
        if (action === 'search') {
          await interaction.showModal(v2ui.buildTextModal({
            customId: `axbl:modal:${token}:search`,
            title: 'Search Blacklist',
            fields: [{ customId: 'query', label: 'Username, User ID, Reason, or Case ID', required: false, value: session.search || '' }]
          }));
          return true;
        }
        if (action === 'sort') {
          const order = ['newest', 'oldest', 'az', 'za'];
          session.sort = order[(order.indexOf(session.sort || 'newest') + 1) % order.length];
          session.page = 1;
        } else if (action === 'prev') {
          session.page = Math.max(1, (session.page || 1) - 1);
        } else if (action === 'next') {
          session.page = (session.page || 1) + 1;
        }
        await v2ui.safeUpdate(interaction, blacklistService.buildListPayload({ session, search: session.search, sort: session.sort, page: session.page, client }));
        return true;
      }
      if (kind === 'detail' && interaction.isButton?.()) {
        const userId = parts[3];
        const action = parts[4];
        if (action === 'back') {
          await v2ui.safeUpdate(interaction, blacklistService.buildListPayload({ session, search: session.search, sort: session.sort, page: session.page, client }));
          return true;
        }
        if (action === 'view') {
          await interaction.deferUpdate().catch(() => { });
          await v2ui.safeUpdate(interaction, await blacklistService.buildDetailPayload({ session, userId, client }));
          return true;
        }
        if (action === 'servers') {
          await v2ui.safeUpdate(interaction, blacklistService.buildTheirServersPayload({ session, userId, client }));
          return true;
        }
        if (action === 'invites') {
          await interaction.deferUpdate().catch(() => { });
          await v2ui.safeUpdate(interaction, await blacklistService.buildInvitesPayload({ session, userId, client }));
          return true;
        }
        if (action === 'history') {
          session.historyPage = 1;
          await v2ui.safeUpdate(interaction, blacklistService.buildHistoryPayload({ session, userId, page: 1 }));
          return true;
        }
        if (action === 'editreason') {
          const entry = blacklistService.getEntry(userId);
          await interaction.showModal(v2ui.buildTextModal({
            customId: `axbl:modal:${token}:${userId}:editreason`,
            title: 'Edit Blacklist Reason',
            fields: [{ customId: 'reason', label: 'New Reason', required: true, paragraph: true, maxLength: 500, value: entry?.reason || '' }]
          }));
          return true;
        }
        if (action === 'dm') {
          await interaction.showModal(v2ui.buildTextModal({
            customId: `axbl:modal:${token}:${userId}:dm`,
            title: 'DM Blacklisted User',
            fields: [{ customId: 'message', label: 'Message to send', required: true, paragraph: true, maxLength: 1500, placeholder: 'Enter official AunXz notice…' }]
          }));
          return true;
        }
        if (action === 'remove') {
          try {
            const removed = blacklistService.remove({ userId, actorId: interaction.user.id });
            await v2ui.safeUpdate(interaction, v2ui.v2Payload({
              container: v2ui.noticeContainer({
                title: `${em('AUNXZ_SUCCESS')} User removed from blacklist`,
                body: `**${v2ui.clip(removed.lastKnownUsername || removed.userId, 80)}** can use AunXz again, subject to the normal server and command permissions.`,
                note: `Case ${removed.caseId} • Audit history preserved`,
                accentColor: v2ui.DEFAULT_COLORS.success,
                rows: [
                  new v2ui.ActionRowBuilder().addComponents(
                    new v2ui.ButtonBuilder().setCustomId(`axbl:detail:${token}:${userId}:history`).setLabel('History').setStyle(v2ui.ButtonStyle.Secondary),
                    new v2ui.ButtonBuilder().setCustomId(`axbl:detail:${token}:${userId}:back`).setLabel('Back to List').setStyle(v2ui.ButtonStyle.Secondary)
                  )
                ]
              }),
              ephemeral: true
            }));
          } catch (err) {
            await errReply(interaction, 'Removal Failed', err.message, true);
          }
          return true;
        }
      }
      if (kind === 'history' && interaction.isButton?.()) {
        const userId = parts[3];
        const dir = parts[4];
        session.historyPage = dir === 'prev' ? Math.max(1, (session.historyPage || 1) - 1) : (session.historyPage || 1) + 1;
        await v2ui.safeUpdate(interaction, blacklistService.buildHistoryPayload({ session, userId, page: session.historyPage }));
        return true;
      }
      if (kind === 'modal' && interaction.isModalSubmit?.()) {
        if (parts[3] === 'search') {
          session.search = interaction.fields.getTextInputValue('query').trim();
          session.page = 1;
          await v2ui.safeUpdate(interaction, blacklistService.buildListPayload({ session, search: session.search, sort: session.sort, page: 1, client }));
          return true;
        }
        const userId = parts[3];
        const action = parts[4];
        if (action === 'editreason') {
          const reason = interaction.fields.getTextInputValue('reason').trim();
          try {
            blacklistService.editReason({ userId, reason, actorId: interaction.user.id });
            await v2ui.safeUpdate(interaction, await blacklistService.buildDetailPayload({ session, userId, client }));
          } catch (err) {
            await errReply(interaction, 'Update Failed', err.message);
          }
          return true;
        }
        if (action === 'dm') {
          const messageText = interaction.fields.getTextInputValue('message').trim();
          await interaction.deferReply({ ephemeral: true }).catch(() => { });
          const res = await blacklistService.dmUser({ client, userId, messageText, actorId: interaction.user.id });
          await v2ui.safeUpdate(interaction, v2ui.v2Payload({
            container: v2ui.noticeContainer({
              title: res.sent ? `${em('AUNXZ_SUCCESS')} DM Delivered` : `${em('AUNXZ_ERROR')} DM Delivery Failed`,
              body: res.sent
                ? `Successfully delivered your message to \`${userId}\`.`
                : `Could not deliver DM to \`${userId}\`: ${res.error}`,
              accentColor: res.sent ? v2ui.DEFAULT_COLORS.success : v2ui.DEFAULT_COLORS.danger
            }),
            ephemeral: true
          }));
          return true;
        }
      }
    }

    // ── /servers Owner Dashboard Interactions (axsrv) ─────────────────────────
    if (prefix === 'axsrv') {
      if (kind === 'select' && interaction.isStringSelectMenu?.()) {
        const guildId = interaction.values?.[0];
        await interaction.deferUpdate().catch(() => { });
        await v2ui.safeUpdate(interaction, await serversService.buildControlPanelPayload({ session, client, guildId, showBack: true }));
        return true;
      }
      if (kind === 'info' && interaction.isStringSelectMenu?.()) {
        const guildId = parts[3];
        const section = interaction.values?.[0] || 'overview';
        await interaction.deferUpdate().catch(() => { });
        await v2ui.safeUpdate(interaction, await serversService.buildServerInfoPayload({ session, client, guildId, section }));
        return true;
      }
      if (kind === 'list' && interaction.isButton?.()) {
        const action = parts[3];
        if (action === 'close') {
          sessions.delete(token);
          await v2ui.safeUpdate(interaction, v2ui.v2Payload({
            container: v2ui.noticeContainer({ title: 'Dashboard Closed', body: 'AunXz `/servers` dashboard closed.', accentColor: v2ui.DEFAULT_COLORS.info }),
            ephemeral: true
          }));
          return true;
        }
        if (action === 'search') {
          await interaction.showModal(v2ui.buildTextModal({
            customId: `axsrv:modal:${token}:global:search`,
            title: 'Search Servers',
            fields: [{ customId: 'query', label: 'Server name, Server ID, or Owner name/ID', required: false, value: session.search || '' }]
          }));
          return true;
        }
        if (action === 'sort') {
          const order = ['newest', 'oldest', 'largest', 'az', 'za'];
          session.sort = order[(order.indexOf(session.sort || 'newest') + 1) % order.length];
          session.page = 1;
        } else if (action === 'prev') {
          session.page = Math.max(1, (session.page || 1) - 1);
        } else if (action === 'next') {
          session.page = (session.page || 1) + 1;
        }
        await v2ui.safeUpdate(interaction, serversService.buildListPayload({ session, client, search: session.search, sort: session.sort, page: session.page }));
        return true;
      }
      if (kind === 'panel' && interaction.isButton?.()) {
        const guildId = parts[3];
        const action = parts[4];
        if (action === 'back') {
          await v2ui.safeUpdate(interaction, serversService.buildListPayload({ session, client, search: session.search, sort: session.sort, page: session.page }));
          return true;
        }
        const guild = client?.guilds?.cache?.get(guildId) || await client?.guilds?.fetch?.(guildId).catch(() => null);
        if (!guild) {
          return errReply(interaction, 'Server Unavailable', `AunXz is no longer in server \`${guildId}\`.`, true);
        }

        if (action === 'view') {
          await interaction.deferUpdate().catch(() => { });
          await v2ui.safeUpdate(interaction, await serversService.buildControlPanelPayload({ session, client, guildId, showBack: true }));
          return true;
        }
        if (action === 'info') {
          await interaction.deferUpdate().catch(() => { });
          await v2ui.safeUpdate(interaction, await serversService.buildServerInfoPayload({ session, client, guildId, section: 'overview' }));
          return true;
        }
        if (action === 'ownerinfo') {
          await interaction.deferUpdate().catch(() => { });
          await v2ui.safeUpdate(interaction, await serversService.buildOwnerInfoPayload({ session, client, guildId }));
          return true;
        }
        if (action === 'config') {
          await v2ui.safeUpdate(interaction, serversService.buildConfigurationPayload({ session, guild }));
          return true;
        }
        if (action === 'invite') {
          await interaction.deferReply({ ephemeral: true }).catch(() => { });
          const inv = await serversService.createOrGetInvite({ client, guildId, actorId: interaction.user.id });
          if (!inv.ok) {
            return errReply(interaction, 'Invite Unavailable', inv.error, true);
          }
          await v2ui.safeUpdate(interaction, v2ui.v2Payload({
            container: v2ui.noticeContainer({
              title: `${em('AUNXZ_LINK')} Server Invite`,
              body: `${inv.url}`,
              note: inv.existing ? 'Retrieved existing invite' : 'Generated temporary 24h single-use invite',
              accentColor: v2ui.DEFAULT_COLORS.success
            }),
            ephemeral: true
          }));
          return true;
        }
        if (action === 'leave') {
          await v2ui.safeUpdate(interaction, serversService.buildLeaveConfirmPayload({ session, guild }));
          return true;
        }
        if (action === 'leave_confirm') {
          const name = guild.name;
          try {
            await guild.leave();
            db.logOwnerAudit?.(interaction.user.id, 'servers_leave', `${name} (${guildId})`, guildId);
            await v2ui.safeUpdate(interaction, v2ui.v2Payload({
              container: v2ui.noticeContainer({
                title: `${em('AUNXZ_SUCCESS')} Left ${v2ui.clip(name, 80)}`,
                body: `AunXz has left **${v2ui.clip(name, 80)}** (\`${guildId}\`).`,
                accentColor: v2ui.DEFAULT_COLORS.success,
                rows: [
                  new v2ui.ActionRowBuilder().addComponents(
                    new v2ui.ButtonBuilder().setCustomId(`axsrv:panel:${token}:${guildId}:back`).setLabel('Back to Servers').setStyle(v2ui.ButtonStyle.Secondary)
                  )
                ]
              }),
              ephemeral: true
            }));
          } catch (err) {
            await errReply(interaction, 'Leave Failed', err.message || 'Discord rejected the leave request.', true);
          }
          return true;
        }
        if (action === 'blacklist_owner') {
          await interaction.showModal(v2ui.buildTextModal({
            customId: `axsrv:modal:${token}:${guildId}:blacklist_owner`,
            title: `Blacklist Owner of ${v2ui.clip(guild.name, 22)}`,
            fields: [
              { customId: 'reason', label: 'Blacklist reason', required: true, paragraph: true, maxLength: 500, placeholder: 'Reason for global blacklist…' }
            ]
          }));
          return true;
        }
        if (action === 'membership') {
          const existing = membershipService.getMembership(guildId);
          if (existing && existing.isActive) {
            // Open the unified membership detail panel!
            await v2ui.safeRespond(interaction, membershipService.buildDetailPayload({ session, guildId, client, showBack: false }));
            return true;
          }
          await interaction.showModal(v2ui.buildTextModal({
            customId: `axsrv:modal:${token}:${guildId}:add_membership`,
            title: 'Add Membership',
            fields: [
              { customId: 'plan', label: `Plan (${membershipService.getConfiguredPlans().join(', ')})`, required: true, value: 'Premium' },
              { customId: 'duration', label: 'Duration (7d, 30d, 1y, lifetime, or days)', required: true, value: '30d' },
              { customId: 'note', label: 'Optional note', required: false, maxLength: 300 }
            ]
          }));
          return true;
        }
        if (action === 'notice') {
          await interaction.showModal(v2ui.buildTextModal({
            customId: `axsrv:modal:${token}:${guildId}:notice`,
            title: 'Send Notice to Server Owner',
            fields: [
              { customId: 'message', label: 'Notice message (max 1500 chars)', required: true, paragraph: true, maxLength: 1500, placeholder: 'Official message from AunXz team…' }
            ]
          }));
          return true;
        }
      }
      if (kind === 'modal' && interaction.isModalSubmit?.()) {
        const guildId = parts[3];
        const action = parts[4];
        if (action === 'search') {
          session.search = interaction.fields.getTextInputValue('query').trim();
          session.page = 1;
          await v2ui.safeUpdate(interaction, serversService.buildListPayload({ session, client, search: session.search, sort: session.sort, page: 1 }));
          return true;
        }
        const guild = client?.guilds?.cache?.get(guildId) || await client?.guilds?.fetch?.(guildId).catch(() => null);
        if (!guild) {
          return errReply(interaction, 'Server Unavailable', `AunXz is no longer in server \`${guildId}\`.`);
        }
        if (action === 'blacklist_owner') {
          const reason = interaction.fields.getTextInputValue('reason').trim();
          await interaction.deferReply({ ephemeral: true }).catch(() => { });
          try {
            const res = await blacklistService.add({ userId: guild.ownerId, reason, actorId: interaction.user.id, client });
            await v2ui.safeUpdate(interaction, v2ui.v2Payload({
              container: v2ui.noticeContainer({
                title: `${em('AUNXZ_SUCCESS')} Server Owner Blacklisted`,
                body: `Owner **${v2ui.clip(res.displayName, 80)}** (\`${res.entry.userId}\`) added to the global blacklist via shared Blacklist service.`,
                note: `Owned AunXz servers affected: ${res.ownedGuilds.length} • Case: ${res.entry.caseId}`,
                accentColor: v2ui.DEFAULT_COLORS.success
              }),
              ephemeral: true
            }));
          } catch (err) {
            await errReply(interaction, 'Blacklist Failed', err.message, true);
          }
          return true;
        }
        if (action === 'add_membership') {
          const plan = interaction.fields.getTextInputValue('plan').trim();
          const rawDur = interaction.fields.getTextInputValue('duration').trim();
          const note = interaction.fields.getTextInputValue('note').trim();
          const isNum = /^\d+$/.test(rawDur);
          try {
            const row = membershipService.addMembership({
              guildId: guild.id,
              guildName: guild.name,
              plan,
              duration: isNum ? 'custom-days' : rawDur,
              customDays: isNum ? Number(rawDur) : null,
              note,
              actorId: interaction.user.id
            });
            await v2ui.safeRespond(interaction, v2ui.v2Payload({
              container: v2ui.noticeContainer({
                title: `${em('AUNXZ_SUCCESS')} Membership activated`,
                body: `**${v2ui.clip(guild.name, 80)}** now has the **${row.plan}** plan.`,
                note: `Expiry: ${row.isLifetime ? 'Lifetime' : `<t:${v2ui.toUnix(row.expiresAt)}:R>`} • Granted by: ${interaction.user.id}`,
                accentColor: v2ui.DEFAULT_COLORS.success
              }),
              ephemeral: true
            }));
          } catch (err) {
            await errReply(interaction, 'Membership Failed', err.message);
          }
          return true;
        }
        if (action === 'notice') {
          const text = interaction.fields.getTextInputValue('message').trim().slice(0, 1500);
          if (!text) return errReply(interaction, 'Invalid Notice', 'Notice message cannot be empty.');
          await interaction.deferReply({ ephemeral: true }).catch(() => { });
          const res = await membershipService.notifyGuildOwner(client, guild.id, {
            title: `${em('AUNXZ_INFO')} Notice regarding ${v2ui.clip(guild.name, 60)}`,
            body: text,
            note: `Sent by AunXz administration • Server ID: ${guild.id}`,
            accentColor: v2ui.DEFAULT_COLORS.info
          });
          db.logOwnerAudit?.(interaction.user.id, 'servers_notice', `${guild.id} (${res.sent ? 'sent' : 'failed'})`, guild.id);
          await v2ui.safeUpdate(interaction, v2ui.v2Payload({
            container: v2ui.noticeContainer({
              title: res.sent ? `${em('AUNXZ_SUCCESS')} Notice Delivered` : `${em('AUNXZ_ERROR')} Notice Delivery Failed`,
              body: res.sent
                ? `Successfully delivered the notice to <@${res.ownerId}>.`
                : `Could not deliver the notice to the owner of **${v2ui.clip(guild.name, 80)}**: ${res.error}`,
              accentColor: res.sent ? v2ui.DEFAULT_COLORS.success : v2ui.DEFAULT_COLORS.danger
            }),
            ephemeral: true
          }));
          return true;
        }
      }
    }

    // ── Emoji Registry Interactions (axem) ────────────────────────────────────
    if (prefix === 'axem') {
      if (kind === 'select' && interaction.isStringSelectMenu?.()) {
        const key = interaction.values?.[0];
        session.selectedKey = key;
        session.locationPage = 1;
        await v2ui.safeUpdate(interaction, emojiRegistry.buildDetailPayload({ session, key, locationPage: 1 }));
        return true;
      }
      if (kind === 'filter' && interaction.isStringSelectMenu?.()) {
        session.locationType = interaction.values?.[0] || 'all';
        session.page = 1;
        await v2ui.safeUpdate(interaction, emojiRegistry.buildListPayload({
          session, search: session.search, locationType: session.locationType, sort: session.sort, page: 1
        }));
        return true;
      }
      if (kind === 'list' && interaction.isButton?.()) {
        const action = parts[3];
        if (action === 'close') {
          sessions.delete(token);
          await v2ui.safeUpdate(interaction, v2ui.v2Payload({
            container: v2ui.noticeContainer({ title: 'Panel Closed', body: 'Emoji registry panel closed.', accentColor: v2ui.DEFAULT_COLORS.info }),
            ephemeral: true
          }));
          return true;
        }
        if (action === 'search') {
          await interaction.showModal(v2ui.buildTextModal({
            customId: `axem:modal:${token}:global:search`,
            title: 'Search Emoji Registry',
            fields: [{ customId: 'query', label: 'Key, name, emoji value, or command', required: false, value: session.search || '' }]
          }));
          return true;
        }
        if (action === 'sort') {
          const order = ['az', 'za', 'most_used', 'recently_modified', 'modified'];
          session.sort = order[(order.indexOf(session.sort || 'az') + 1) % order.length];
          session.page = 1;
        } else if (action === 'refresh') {
          emojiRegistry.syncFromRepository();
        } else if (action === 'prev') {
          session.page = Math.max(1, (session.page || 1) - 1);
        } else if (action === 'next') {
          session.page = (session.page || 1) + 1;
        }
        await v2ui.safeUpdate(interaction, emojiRegistry.buildListPayload({
          session, search: session.search, locationType: session.locationType, sort: session.sort, page: session.page
        }));
        return true;
      }
      if (kind === 'detail' && interaction.isButton?.()) {
        const key = parts[3];
        const action = parts[4];
        if (action === 'back') {
          await v2ui.safeUpdate(interaction, emojiRegistry.buildListPayload({
            session, search: session.search, locationType: session.locationType, sort: session.sort, page: session.page
          }));
          return true;
        }
        if (action === 'view') {
          await v2ui.safeUpdate(interaction, emojiRegistry.buildDetailPayload({ session, key, locationPage: session.locationPage || 1 }));
          return true;
        }
        if (action === 'locprev') {
          session.locationPage = Math.max(1, (session.locationPage || 1) - 1);
          await v2ui.safeUpdate(interaction, emojiRegistry.buildDetailPayload({ session, key, locationPage: session.locationPage }));
          return true;
        }
        if (action === 'locnext') {
          session.locationPage = (session.locationPage || 1) + 1;
          await v2ui.safeUpdate(interaction, emojiRegistry.buildDetailPayload({ session, key, locationPage: session.locationPage }));
          return true;
        }
        if (action === 'change') {
          await interaction.showModal(v2ui.buildTextModal({
            customId: `axem:modal:${token}:${key}:change`,
            title: `Change ${key}`,
            fields: [{
              customId: 'value',
              label: 'Emoji value (Unicode or <:name:id>)',
              required: true,
              placeholder: `${em('AUNXZ_SUCCESS')} or custom Discord emoji syntax`,
              value: emojiRegistry.getEntry(key)?.currentValue || ''
            }]
          }));
          return true;
        }
        if (action === 'reset') {
          const entry = emojiRegistry.getEntry(key);
          await v2ui.safeUpdate(interaction, v2ui.v2Payload({
            container: v2ui.noticeContainer({
              title: `${em('AUNXZ_WARNING')} Reset ${key}?`,
              body: `Restore \`${key}\` from ${entry?.currentValue || '?'} back to its default ${entry?.defaultValue || '?'}?`,
              accentColor: v2ui.DEFAULT_COLORS.warning,
              rows: [
                new v2ui.ActionRowBuilder().addComponents(
                  new v2ui.ButtonBuilder().setCustomId(`axem:detail:${token}:${key}:reset_confirm`).setLabel('Confirm Reset').setStyle(v2ui.ButtonStyle.Danger),
                  new v2ui.ButtonBuilder().setCustomId(`axem:detail:${token}:${key}:view`).setLabel('Cancel').setStyle(v2ui.ButtonStyle.Secondary)
                )
              ]
            }),
            ephemeral: true
          }));
          return true;
        }
        if (action === 'reset_confirm') {
          try {
            emojiRegistry.resetEmoji(key, interaction.user.id);
            await v2ui.safeUpdate(interaction, emojiRegistry.buildDetailPayload({ session, key, locationPage: session.locationPage || 1 }));
          } catch (err) {
            await errReply(interaction, 'Reset Failed', err.message, true);
          }
          return true;
        }
        if (action === 'copy') {
          await v2ui.safeRespond(interaction, v2ui.v2Payload({
            container: v2ui.noticeContainer({
              title: `${em('AUNXZ_KEY')} Registry Key`,
              body: `\`${key}\``,
              note: `Use ui.emoji('${key}') in code or /emoji set key:${key}`,
              accentColor: v2ui.DEFAULT_COLORS.info
            }),
            ephemeral: true
          }));
          return true;
        }
        if (action === 'preview') {
          const entry = emojiRegistry.getEntry(key);
          const comp = emojiRegistry.componentEmoji(key, client);
          const btn = new v2ui.ButtonBuilder()
            .setCustomId(`axem:detail:${token}:${key}:preview_noop`)
            .setLabel('Component Preview')
            .setStyle(v2ui.ButtonStyle.Secondary)
            .setDisabled(true);
          if (comp) btn.setEmoji(comp);

          await v2ui.safeRespond(interaction, v2ui.v2Payload({
            container: v2ui.noticeContainer({
              title: `${em('AUNXZ_VISIBLE')} Emoji Preview • ${key}`,
              body: `**Text rendering:** ${entry?.currentValue || '?'} Sample AunXz heading\n**Component rendering:** ${comp ? 'Valid component emoji attached below' : 'Not usable as a component emoji in current cache'}`,
              accentColor: v2ui.DEFAULT_COLORS.info,
              rows: [new v2ui.ActionRowBuilder().addComponents(btn)]
            }),
            ephemeral: true
          }));
          return true;
        }
      }
      if (kind === 'import' && interaction.isButton?.()) {
        const action = parts[3];
        if (action === 'cancel') {
          sessions.delete(token);
          await v2ui.safeUpdate(interaction, v2ui.v2Payload({
            container: v2ui.noticeContainer({ title: 'Import Cancelled', body: 'No changes were applied to the emoji registry.', accentColor: v2ui.DEFAULT_COLORS.warning }),
            ephemeral: true
          }));
          return true;
        }
        if (action === 'details') {
          const p = session.preview;
          const lines = [
            ...(p.added || []).slice(0, 10).map(a => `+ \`${a.key}\` → ${a.currentValue}`),
            ...(p.changed || []).slice(0, 10).map(c => `~ \`${c.key}\`: ${c.oldValue} → ${c.newValue}`),
            ...(p.skipped || []).slice(0, 10).map(s => `• \`${s.key}\` skipped (${s.reason})`)
          ];
          await v2ui.safeRespond(interaction, v2ui.v2Payload({
            container: v2ui.noticeContainer({
              title: 'Import Breakdown',
              body: lines.join('\n') || 'No entries to show.',
              accentColor: v2ui.DEFAULT_COLORS.info
            }),
            ephemeral: true
          }));
          return true;
        }
        if (action === 'confirm') {
          const res = emojiRegistry.applyImportPreview(session.preview, interaction.user.id);
          sessions.delete(token);
          await v2ui.safeUpdate(interaction, v2ui.v2Payload({
            container: v2ui.noticeContainer({
              title: `${em('AUNXZ_SUCCESS')} Emoji Import Complete`,
              body: `Applied **${res.added}** added and **${res.changed}** updated emoji entries (${res.skipped} skipped).`,
              note: 'All future AunXz messages using these keys will render the imported values.',
              accentColor: v2ui.DEFAULT_COLORS.success
            }),
            ephemeral: true
          }));
          return true;
        }
      }
      if (kind === 'modal' && interaction.isModalSubmit?.()) {
        const key = parts[3];
        const action = parts[4];
        if (action === 'search') {
          session.search = interaction.fields.getTextInputValue('query').trim();
          session.page = 1;
          await v2ui.safeUpdate(interaction, emojiRegistry.buildListPayload({
            session, search: session.search, locationType: session.locationType, sort: session.sort, page: 1
          }));
          return true;
        }
        if (action === 'change') {
          const val = interaction.fields.getTextInputValue('value').trim();
          try {
            const res = emojiRegistry.setEmoji(key, val, interaction.user.id, client);
            await v2ui.safeUpdate(interaction, v2ui.v2Payload({
              container: v2ui.noticeContainer({
                title: `${em('AUNXZ_SUCCESS')} Emoji updated`,
                body: `\`${res.current.key}\` changed from ${res.previous.currentValue} to ${res.current.currentValue}.`,
                note: 'All future AunXz messages using this key will use the new value.',
                accentColor: v2ui.DEFAULT_COLORS.success,
                rows: [
                  new v2ui.ActionRowBuilder().addComponents(
                    new v2ui.ButtonBuilder().setCustomId(`axem:detail:${token}:${key}:view`).setLabel('Back to Emoji').setStyle(v2ui.ButtonStyle.Secondary)
                  )
                ]
              }),
              ephemeral: true
            }));
          } catch (err) {
            await errReply(interaction, 'Invalid Emoji', err.message);
          }
          return true;
        }
      }
    }

    return true;
  }

  return {
    commands: [membershipCommand, blacklistCommand, serversCommand, emojiCommand],
    handleAutocomplete,
    handleInteraction,
    sessions
  };
}

module.exports = {
  createOwnerControlRouter,
  fetchBuffer
};
