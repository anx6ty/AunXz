'use strict';

const https = require('node:https');
const http = require('node:http');
const { SlashCommandBuilder, AttachmentBuilder, PermissionFlagsBits } = require('discord.js');
const v2ui = require('./v2ui');
const listSorting = require('./listSorting');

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
  const adminSetupLocks = new Set();

  // Persist the role AunXz itself created so a later /admin invocation can
  // safely reuse it without accidentally adopting an unrelated same-name role.
  db.exec(`
    CREATE TABLE IF NOT EXISTS owner_admin_role_registry (
      guildId TEXT PRIMARY KEY,
      roleId TEXT NOT NULL UNIQUE,
      createdBy TEXT NOT NULL,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS owner_admin_role_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guildId TEXT NOT NULL,
      roleId TEXT NOT NULL,
      actorId TEXT NOT NULL,
      action TEXT NOT NULL,
      details TEXT,
      createdAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_owner_admin_role_events_guild_time
      ON owner_admin_role_events(guildId, createdAt DESC);
  `);

  const ADMIN_ROLE_NAME = 'AunXz Management team';
  const recordAdminRoleEvent = (guildId, roleId, actorId, action, details = '') => {
    db.prepare(`INSERT INTO owner_admin_role_events
      (guildId, roleId, actorId, action, details, createdAt)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .run(String(guildId), String(roleId), String(actorId), String(action), String(details), Date.now());
  };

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
      .setDescription('[Owner] Manage user-based AunXz memberships.')
      .addSubcommand(s => s
        .setName('add')
        .setDescription('Grant or renew a membership for a Discord user.')
        .addStringOption(o => o.setName('user_id').setDescription('Discord user ID or mention').setRequired(true))
        .addStringOption(o => o.setName('plan').setDescription('Select one of the three plans').setRequired(true).addChoices(
          { name: 'Premium', value: 'Premium' },
          { name: 'Supporter', value: 'Supporter' },
          { name: 'Partner', value: 'Partner' }
        ))
        .addStringOption(o => o.setName('duration').setDescription('Membership duration').setRequired(true).addChoices(
          { name: '7 days', value: '7d' },
          { name: '30 days', value: '30d' },
          { name: '1 year', value: '1y' },
          { name: 'Lifetime', value: 'lifetime' }
        ))
        .addStringOption(o => o.setName('note').setDescription('Optional internal note')))
      .addSubcommand(s => s
        .setName('remove')
        .setDescription('Remove a user membership while preserving its logs.')
        .addStringOption(o => o.setName('user_id').setDescription('Discord user ID or mention').setRequired(true)))
      .addSubcommand(s => s
        .setName('info')
        .setDescription('Open the detail panel for a user membership.')
        .addStringOption(o => o.setName('user_id').setDescription('Discord user ID or mention').setRequired(true)))
      .addSubcommand(s => s.setName('list').setDescription('Browse all user memberships.')),
    async execute(interaction) {
      if (!isOwner(interaction.user?.id)) return denyOwner(interaction);
      const sub = interaction.options.getSubcommand();
      const client = interaction.client;
      const rawId = sub === 'list' ? null : interaction.options.getString('user_id', true);
      const userId = rawId ? v2ui.parseUserInputId(rawId) : null;
      if (sub !== 'list' && !userId) return errReply(interaction, 'Invalid User ID', 'Provide a valid Discord user ID or user mention.');

      if (sub === 'list') {
        const session = sessions.create(interaction.user.id, { domain: 'ms', search: '', sort: 'newest', page: 1 });
        return v2ui.safeRespond(interaction, membershipService.buildListPayload({ session, search: '', sort: 'newest', page: 1, client }));
      }

      if (sub === 'info') {
        const session = sessions.create(interaction.user.id, { domain: 'ms', search: '', sort: 'newest', page: 1, selectedUserId: userId });
        return v2ui.safeRespond(interaction, membershipService.buildDetailPayload({ session, userId, client }));
      }

      if (sub === 'remove') {
        try {
          const removed = membershipService.removeMembership({ userId, actorId: interaction.user.id });
          return v2ui.safeRespond(interaction, v2ui.v2Payload({
            container: v2ui.noticeContainer({
              title: `${em('AUNXZ_SUCCESS')} Membership Removed`,
              body: `Membership for **${v2ui.clip(removed.username || userId, 80)}** (\`${userId}\`) has been removed.`,
              note: 'The membership record and full audit history have been preserved.',
              accentColor: v2ui.DEFAULT_COLORS.success
            }), ephemeral: true
          }));
        } catch (err) { return errReply(interaction, 'Removal Failed', err.message); }
      }

      const plan = interaction.options.getString('plan', true);
      const duration = interaction.options.getString('duration', true);
      const note = interaction.options.getString('note') || '';
      const username = await membershipService.resolveUsername(client, userId, userId);
      try {
        const row = membershipService.addMembership({ userId, username, plan, duration, note, actorId: interaction.user.id });
        const session = sessions.create(interaction.user.id, { domain: 'ms', search: '', sort: 'newest', page: 1, selectedUserId: userId });
        return v2ui.safeRespond(interaction, v2ui.v2Payload({
          container: v2ui.noticeContainer({
            title: `${em('AUNXZ_SUCCESS')} Membership Granted`,
            body: `**${v2ui.clip(username, 80)}** now has the **${row.plan}** plan.`,
            note: `Expiry: ${row.isLifetime ? 'Lifetime' : `<t:${v2ui.toUnix(row.expiresAt)}:F> (<t:${v2ui.toUnix(row.expiresAt)}:R>)`} • Servers owned in AunXz: ${membershipService.countOwnedServers(client, userId)}`,
            accentColor: v2ui.DEFAULT_COLORS.success,
            rows: [new v2ui.ActionRowBuilder().addComponents(new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${userId}:view`).setLabel('Open Membership').setStyle(v2ui.ButtonStyle.Secondary))]
          }), ephemeral: true
        }));
      } catch (err) { return errReply(interaction, 'Membership Failed', err.message); }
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

  const adminCommand = {
    ownerOnly: true,
    data: new SlashCommandBuilder()
      .setName('admin')
      .setDescription('[Owner] Create the AunXz Management team Administrator role and assign it to you.'),
    async execute(interaction) {
      if (!isOwner(interaction.user?.id)) return denyOwner(interaction);
      if (!interaction.guild) {
        return errReply(interaction, 'Server Required', 'Run `/admin` inside the Discord server where you need the management role.');
      }

      await interaction.deferReply({ ephemeral: true }).catch(() => { });
      const guild = interaction.guild;
      const reason = `AunXz /admin requested by ${interaction.user.tag || interaction.user.id} (${interaction.user.id})`;
      const respond = ({ title, body, note = null, accentColor = v2ui.DEFAULT_COLORS.info }) =>
        v2ui.safeRespond(interaction, v2ui.v2Payload({
          container: v2ui.noticeContainer({ title, body, note, accentColor }),
          ephemeral: true
        }));

      if (adminSetupLocks.has(guild.id)) {
        return respond({
          title: `${em('AUNXZ_INFO')} Setup Already Running`,
          body: 'AunXz is already creating or updating the management role in this server. Wait for that operation to finish before running `/admin` again.',
          accentColor: v2ui.DEFAULT_COLORS.info
        });
      }
      adminSetupLocks.add(guild.id);

      try {
        let botMember = await guild.members.fetchMe();
        if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
          return respond({
            title: `${em('AUNXZ_ERROR')} Missing Permission`,
            body: 'AunXz needs **Manage Roles** (or Administrator) to create, position, and assign this role.',
            accentColor: v2ui.DEFAULT_COLORS.danger
          });
        }

        const targetMember = await guild.members.fetch(interaction.user.id).catch(() => null);
        if (!targetMember) {
          return respond({
            title: `${em('AUNXZ_ERROR')} Member Not Found`,
            body: 'I could not fetch your server member record, so no role was changed.',
            accentColor: v2ui.DEFAULT_COLORS.danger
          });
        }

        const registry = db.prepare('SELECT roleId FROM owner_admin_role_registry WHERE guildId = ?').get(guild.id);
        let role = registry?.roleId
          ? await guild.roles.fetch(registry.roleId).catch(() => null)
          : null;
        let created = false;

        if (!role) {
          // Never silently upgrade an unrelated role that happens to share the
          // requested name. Only roles recorded in our database are reusable.
          await guild.roles.fetch();
          const nameCollision = guild.roles.cache.find(r => r.name === ADMIN_ROLE_NAME);
          if (nameCollision) {
            return respond({
              title: `${em('AUNXZ_WARNING')} Role Name Already Exists`,
              body: `A role named **${ADMIN_ROLE_NAME}** already exists, but it is not recorded as an AunXz-created role. For safety, I did not modify it or grant it to anyone. Rename that role, then run \`/admin\` again.`,
              note: `Existing role: ${nameCollision} (\`${nameCollision.id}\`)`,
              accentColor: v2ui.DEFAULT_COLORS.warning
            });
          }

          role = await guild.roles.create({
            name: ADMIN_ROLE_NAME,
            permissions: [PermissionFlagsBits.Administrator],
            hoist: true,
            mentionable: false,
            reason
          });
          const now = Date.now();
          db.prepare(`INSERT INTO owner_admin_role_registry
            (guildId, roleId, createdBy, createdAt, updatedAt)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(guildId) DO UPDATE SET
              roleId = excluded.roleId,
              createdBy = excluded.createdBy,
              createdAt = excluded.createdAt,
              updatedAt = excluded.updatedAt`)
            .run(guild.id, role.id, interaction.user.id, now, now);
          recordAdminRoleEvent(guild.id, role.id, interaction.user.id, 'created', `Created ${ADMIN_ROLE_NAME} with Administrator permission.`);
          created = true;
        } else {
          // A recorded role is safe to maintain. Restore its exact name and
          // permission set if a server administrator changed them afterwards.
          if (!role.editable) {
            return respond({
              title: `${em('AUNXZ_ERROR')} Role Hierarchy Blocked`,
              body: `AunXz cannot manage ${role}. Move AunXz's highest bot role above it, then run `/admin` again.`,
              accentColor: v2ui.DEFAULT_COLORS.danger
            });
          }
          const edits = {};
          if (role.name !== ADMIN_ROLE_NAME) edits.name = ADMIN_ROLE_NAME;
          if (!role.permissions.has(PermissionFlagsBits.Administrator)) edits.permissions = [PermissionFlagsBits.Administrator];
          if (role.hoist !== true) edits.hoist = true;
          if (role.mentionable !== false) edits.mentionable = false;
          if (Object.keys(edits).length) {
            await role.edit({ ...edits, reason });
            recordAdminRoleEvent(guild.id, role.id, interaction.user.id, 'repaired', `Restored role settings: ${Object.keys(edits).join(', ')}.`);
          }
        }

        // Highest position AunXz can set is directly below its own highest role.
        botMember = await guild.members.fetchMe();
        const highestManageablePosition = Math.max(1, botMember.roles.highest.position - 1);
        if (!role.editable) {
          return respond({
            title: `${em('AUNXZ_ERROR')} Role Hierarchy Blocked`,
            body: `The role exists, but AunXz cannot move or assign it because it is not below the bot's highest role. Move AunXz's highest role above **${ADMIN_ROLE_NAME}**, then retry.`,
            accentColor: v2ui.DEFAULT_COLORS.danger
          });
        }
        if (role.position !== highestManageablePosition) {
          await role.setPosition(highestManageablePosition, { reason });
          recordAdminRoleEvent(guild.id, role.id, interaction.user.id, 'positioned', `Moved to highest manageable position (${highestManageablePosition}).`);
        }

        // Give the role to the authorized owner who invoked this command.
        if (!targetMember.roles.cache.has(role.id)) {
          await targetMember.roles.add(role, reason);
        }
        recordAdminRoleEvent(guild.id, role.id, interaction.user.id, 'assigned', `Verified assignment to ${targetMember.id}.`);
        db.prepare('UPDATE owner_admin_role_registry SET updatedAt = ? WHERE guildId = ?').run(Date.now(), guild.id);

        const finalRole = await guild.roles.fetch(role.id).catch(() => role);
        const finalPosition = finalRole?.position ?? role.position;
        return respond({
          title: `${em('AUNXZ_SUCCESS')} Management Role ${created ? 'Created' : 'Ready'}`,
          body: `Created/verified ${finalRole || role} and assigned it to ${targetMember}.`,
          note: `**Role:** ${ADMIN_ROLE_NAME}\n**Permission:** Administrator\n**Position:** ${finalPosition} (highest position AunXz can manage)\n**Assigned to:** ${interaction.user.tag || interaction.user.id} (\`${interaction.user.id}\`)\n**Database:** Role registry and action history saved.`,
          accentColor: v2ui.DEFAULT_COLORS.success
        });
      } catch (err) {
        console.error('[OwnerControl] /admin failed:', err);
        return respond({
          title: `${em('AUNXZ_ERROR')} Could Not Create Management Role`,
          body: String(err?.message || err).slice(0, 1400),
          note: 'Check that AunXz has Manage Roles and that its highest role is above the management role.',
          accentColor: v2ui.DEFAULT_COLORS.danger
        });
      } finally {
        adminSetupLocks.delete(guild.id);
      }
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

  const SORT_DOMAIN_BY_PREFIX = { axms: 'membership', axbl: 'blacklist', axsrv: 'servers', axem: 'emoji' };

  function buildListForPrefix(prefix, session, client) {
    if (prefix === 'axms') return membershipService.buildListPayload({ session, search: session.search || '', sort: session.sort, page: session.page || 1, client });
    if (prefix === 'axbl') return blacklistService.buildListPayload({ session, search: session.search || '', sort: session.sort, page: session.page || 1, client });
    if (prefix === 'axsrv') return serversService.buildListPayload({ session, client, search: session.search || '', sort: session.sort, page: session.page || 1 });
    if (prefix === 'axem') return emojiRegistry.buildListPayload({ session, search: session.search || '', locationType: session.locationType || 'all', sort: session.sort, page: session.page || 1 });
    throw new Error(`Unsupported owner list: ${prefix}`);
  }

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

    // Every owner list uses its own sort catalog and an explicit select/apply form.
    if (kind === 'sortselect' && interaction.isStringSelectMenu?.()) {
      const domain = SORT_DOMAIN_BY_PREFIX[prefix];
      const selected = interaction.values?.[0];
      const allowed = listSorting.SORT_CONFIG[domain]?.options.some(option => option[0] === selected);
      if (!allowed) {
        await errReply(interaction, 'Invalid Sort Type', 'That sort option is not available for this list.', true);
        return true;
      }
      session.pendingSort = selected;
      await v2ui.safeUpdate(interaction, listSorting.buildSortFormPayload({ domain, session, prefix }));
      return true;
    }

    if (kind === 'sort' && interaction.isButton?.()) {
      const domain = SORT_DOMAIN_BY_PREFIX[prefix];
      const action = parts[3];
      if (action === 'cancel') {
        session.pendingSort = null;
        await v2ui.safeUpdate(interaction, buildListForPrefix(prefix, session, client));
        return true;
      }
      if (action === 'apply') {
        const selected = session.pendingSort;
        const allowed = listSorting.SORT_CONFIG[domain]?.options.some(option => option[0] === selected);
        if (!allowed) {
          await errReply(interaction, 'Choose a Sort Type', 'Select one of the sort types before applying.', true);
          return true;
        }
        session.sort = selected;
        session.pendingSort = null;
        session.page = 1;
        await v2ui.safeUpdate(interaction, buildListForPrefix(prefix, session, client));
        return true;
      }
    }

    // ── User Membership Interactions (axms) ────────────────────────────────────
    if (prefix === 'axms') {
      if (kind === 'select' && interaction.isStringSelectMenu?.()) {
        const userId = interaction.values?.[0];
        await v2ui.safeUpdate(interaction, membershipService.buildDetailPayload({ session, userId, client }));
        return true;
      }

      if (kind === 'planselect' && interaction.isStringSelectMenu?.()) {
        const userId = parts[3];
        const plan = interaction.values?.[0];
        try {
          membershipService.changePlan({ userId, plan, actorId: interaction.user.id });
          await v2ui.safeUpdate(interaction, membershipService.buildDetailPayload({ session, userId, client }));
        } catch (err) { await errReply(interaction, 'Plan Change Failed', err.message, true); }
        return true;
      }

      if (kind === 'list' && interaction.isButton?.()) {
        const action = parts[3];
        if (action === 'close') {
          sessions.delete(token);
          await v2ui.safeUpdate(interaction, v2ui.v2Payload({ container: v2ui.noticeContainer({ title: 'Panel Closed', body: 'Membership panel closed.', accentColor: v2ui.DEFAULT_COLORS.info }), ephemeral: true }));
          return true;
        }
        if (action === 'search') {
          await interaction.showModal(v2ui.buildTextModal({
            customId: `axms:modal:${token}:search`, title: 'Search Memberships',
            fields: [{ customId: 'query', label: 'Username, user ID, or plan', required: false, value: session.search || '', placeholder: 'Leave empty to clear search' }]
          }));
          return true;
        }
        if (action === 'sort') {
          session.pendingSort = null;
          await v2ui.safeUpdate(interaction, listSorting.buildSortFormPayload({ domain: 'membership', session, prefix }));
          return true;
        } else if (action === 'prev') session.page = Math.max(1, (session.page || 1) - 1);
        else if (action === 'next') session.page = (session.page || 1) + 1;
        else if (action === 'first') session.page = 1;
        else if (action === 'last') session.page = membershipService.listMemberships({ search: session.search, sort: session.sort, page: 1, pageSize: 5 }).totalPages;
        await v2ui.safeUpdate(interaction, membershipService.buildListPayload({ session, search: session.search, sort: session.sort, page: session.page, client }));
        return true;
      }

      if (kind === 'detail' && interaction.isButton?.()) {
        const userId = parts[3];
        const action = parts[4];
        if (action === 'moveup' || action === 'movedown') {
          try {
            membershipService.moveMembershipCustomOrder(userId, action === 'moveup' ? 'up' : 'down', client);
            await v2ui.safeUpdate(interaction, membershipService.buildDetailPayload({ session, userId, client }));
          } catch (err) { await errReply(interaction, 'Custom Order Failed', err.message, true); }
          return true;
        }
        if (action === 'back' || action === 'backlist') {
          await v2ui.safeUpdate(interaction, membershipService.buildListPayload({ session, search: session.search, sort: session.sort, page: session.page, client }));
          return true;
        }
        if (action === 'view') {
          await v2ui.safeUpdate(interaction, membershipService.buildDetailPayload({ session, userId, client }));
          return true;
        }
        if (action === 'time') {
          session.pendingExpiry = membershipService.getMembershipByUserId(userId)?.expiresAt || (Date.now() + 30 * 86_400_000);
          await v2ui.safeUpdate(interaction, membershipService.buildTimePickerPayload({ session, userId, client }));
          return true;
        }
        if (action === 'dm') {
          await interaction.showModal(v2ui.buildTextModal({
            customId: `axms:modal:${token}:${userId}:dm`, title: 'DM Membership User',
            fields: [{ customId: 'message', label: 'Message to send', required: true, paragraph: true, maxLength: 1800, placeholder: 'Write the message that should be sent to this user…' }]
          }));
          return true;
        }
        if (action === 'plan') {
          await v2ui.safeUpdate(interaction, membershipService.buildPlanPickerPayload({ session, userId, client }));
          return true;
        }
        if (action === 'remove') {
          const m = membershipService.getMembershipByUserId(userId);
          await v2ui.safeUpdate(interaction, v2ui.v2Payload({ container: v2ui.noticeContainer({
            title: `${em('AUNXZ_WARNING')} Remove Membership?`,
            body: `Remove the **${m?.plan || 'membership'}** membership from **${v2ui.clip(m?.username || userId, 80)}** (\`${userId}\`)?`,
            note: 'Entitlement will be revoked; the record and all logs will remain in the database.',
            accentColor: v2ui.DEFAULT_COLORS.danger,
            rows: [new v2ui.ActionRowBuilder().addComponents(
              new v2ui.ButtonBuilder().setCustomId(`axms:detail:${token}:${userId}:remove_confirm`).setLabel('Confirm Remove').setStyle(v2ui.ButtonStyle.Danger),
              new v2ui.ButtonBuilder().setCustomId(`axms:detail:${token}:${userId}:view`).setLabel('Cancel').setStyle(v2ui.ButtonStyle.Secondary)
            )]
          }), ephemeral: true }));
          return true;
        }
        if (action === 'remove_confirm') {
          try {
            membershipService.removeMembership({ userId, actorId: interaction.user.id });
            await v2ui.safeUpdate(interaction, membershipService.buildDetailPayload({ session, userId, client }));
          } catch (err) { await errReply(interaction, 'Removal Failed', err.message, true); }
          return true;
        }
        if (action === 'servers') {
          await v2ui.safeUpdate(interaction, serversService.buildOwnedByUserPayload({ session, client, userId, page: 1 }));
          return true;
        }
        if (action === 'logs') {
          session.historyPage = 1;
          await v2ui.safeUpdate(interaction, membershipService.buildHistoryPayload({ session, userId, page: 1, client }));
          return true;
        }
        if (action === 'extend') {
          try {
            const m = membershipService.getMembershipByUserId(userId);
            if (!m) throw new Error('Membership not found.');
            const base = m.isLifetime ? Date.now() : Math.max(Date.now(), Number(m.expiresAt || 0));
            membershipService.changeExpiry({ userId, expiresAt: base + 30 * 86_400_000, actorId: interaction.user.id, note: 'Extended by 30 days from membership detail panel' });
            await v2ui.safeUpdate(interaction, membershipService.buildDetailPayload({ session, userId, client }));
          } catch (err) { await errReply(interaction, 'Extension Failed', err.message, true); }
          return true;
        }
      }

      if (kind === 'time' && interaction.isButton?.()) {
        const userId = parts[3];
        const action = parts[4];
        if (action === 'cancel') {
          await v2ui.safeUpdate(interaction, membershipService.buildDetailPayload({ session, userId, client }));
          return true;
        }
        if (action === 'type') {
          await interaction.showModal(v2ui.buildTextModal({
            customId: `axms:modal:${token}:${userId}:date`, title: 'Set Membership Expiry',
            fields: [{ customId: 'date', label: 'Date (DD-MM-YY)', required: false, value: '', placeholder: '31-12-26', maxLength: 10 }]
          }));
          return true;
        }
        if (action === 'save') {
          try {
            membershipService.changeExpiry({ userId, expiresAt: session.pendingExpiry, actorId: interaction.user.id, note: 'Expiry changed with date controls' });
            await v2ui.safeUpdate(interaction, membershipService.buildDetailPayload({ session, userId, client }));
          } catch (err) { await errReply(interaction, 'Date Update Failed', err.message, true); }
          return true;
        }
        const delta = action === 'yearback' ? -365 : action === 'monthback' ? -30 : action === 'monthforward' ? 30 : action === 'yearforward' ? 365 : 0;
        if (delta) {
          const next = Number(session.pendingExpiry || Date.now() + 30 * 86_400_000) + delta * 86_400_000;
          session.pendingExpiry = Math.max(Date.now() + 60_000, next);
          await v2ui.safeUpdate(interaction, membershipService.buildTimePickerPayload({ session, userId, client }));
          return true;
        }
      }

      if (kind === 'servers' && interaction.isButton?.()) {
        const userId = parts[3];
        const action = parts[4];
        if (action === 'back') {
          await v2ui.safeUpdate(interaction, membershipService.buildDetailPayload({ session, userId, client }));
          return true;
        }
        session.serverPage = action === 'prev' ? Math.max(1, (session.serverPage || 1) - 1) : (session.serverPage || 1) + 1;
        await v2ui.safeUpdate(interaction, serversService.buildOwnedByUserPayload({ session, client, userId, page: session.serverPage }));
        return true;
      }

      if (kind === 'history' && interaction.isButton?.()) {
        const userId = parts[3];
        const dir = parts[4];
        session.historyPage = dir === 'prev' ? Math.max(1, (session.historyPage || 1) - 1) : (session.historyPage || 1) + 1;
        await v2ui.safeUpdate(interaction, membershipService.buildHistoryPayload({ session, userId, page: session.historyPage, client }));
        return true;
      }

      if (kind === 'modal' && interaction.isModalSubmit?.()) {
        if (parts[3] === 'search') {
          session.search = interaction.fields.getTextInputValue('query').trim();
          session.page = 1;
          await v2ui.safeUpdate(interaction, membershipService.buildListPayload({ session, search: session.search, sort: session.sort, page: 1, client }));
          return true;
        }
        const userId = parts[3];
        const action = parts[4];
        if (action === 'dm') {
          const message = interaction.fields.getTextInputValue('message').trim();
          await interaction.deferReply({ ephemeral: true }).catch(() => {});
          const result = await membershipService.dmUser(client, userId, message, interaction.user.id);
          await v2ui.safeRespond(interaction, v2ui.v2Payload({ container: v2ui.noticeContainer({
            title: result.sent ? `${em('AUNXZ_SUCCESS')} DM Sent` : `${em('AUNXZ_ERROR')} DM Failed`,
            body: result.sent ? `The message was delivered to <@${userId}>.` : `Could not DM <@${userId}>: ${result.error}`,
            note: 'The attempt and result were recorded in membership logs.',
            accentColor: result.sent ? v2ui.DEFAULT_COLORS.success : v2ui.DEFAULT_COLORS.danger,
            rows: [new v2ui.ActionRowBuilder().addComponents(new v2ui.ButtonBuilder().setCustomId(`axms:detail:${token}:${userId}:view`).setLabel('Back to Membership').setStyle(v2ui.ButtonStyle.Secondary))]
          }), ephemeral: true }));
          return true;
        }
        if (action === 'date') {
          const rawDate = interaction.fields.getTextInputValue('date').trim();
          if (!rawDate) {
            await v2ui.safeRespond(interaction, membershipService.buildTimePickerPayload({ session, userId, client }));
            return true;
          }
          try {
            const { parseDateInput } = require('./membership');
            const expiresAt = parseDateInput(rawDate);
            membershipService.changeExpiry({ userId, expiresAt, actorId: interaction.user.id, note: `Expiry manually set to ${rawDate}` });
            await v2ui.safeRespond(interaction, membershipService.buildDetailPayload({ session, userId, client }));
          } catch (err) { await errReply(interaction, 'Invalid Date', err.message); }
          return true;
        }
      }
      return true;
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
          session.pendingSort = null;
          await v2ui.safeUpdate(interaction, listSorting.buildSortFormPayload({ domain: 'blacklist', session, prefix }));
          return true;
        } else if (action === 'first') {
          session.page = 1;
        } else if (action === 'prev') {
          session.page = Math.max(1, (session.page || 1) - 1);
        } else if (action === 'next') {
          session.page = (session.page || 1) + 1;
        } else if (action === 'last') {
          session.page = blacklistService.list({ search: session.search, sort: session.sort, page: 1, pageSize: 4, client }).totalPages;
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
        if (action === 'moveup' || action === 'movedown') {
          try {
            blacklistService.moveBlacklistCustomOrder(userId, action === 'moveup' ? 'up' : 'down', client);
            await v2ui.safeUpdate(interaction, await blacklistService.buildDetailPayload({ session, userId, client }));
          } catch (err) { await errReply(interaction, 'Custom Order Failed', err.message, true); }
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
          session.pendingSort = null;
          await v2ui.safeUpdate(interaction, listSorting.buildSortFormPayload({ domain: 'servers', session, prefix }));
          return true;
        } else if (action === 'first') {
          session.page = 1;
        } else if (action === 'prev') {
          session.page = Math.max(1, (session.page || 1) - 1);
        } else if (action === 'next') {
          session.page = (session.page || 1) + 1;
        } else if (action === 'last') {
          session.page = serversService.collectGuilds(client, { search: session.search, sort: session.sort, page: 1, pageSize: 5 }).totalPages;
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

        if (action === 'moveup' || action === 'movedown') {
          try {
            serversService.moveServerCustomOrder(guildId, action === 'moveup' ? 'up' : 'down', client);
            await v2ui.safeUpdate(interaction, await serversService.buildControlPanelPayload({ session, client, guildId, showBack: true }));
          } catch (err) { await errReply(interaction, 'Custom Order Failed', err.message, true); }
          return true;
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
          const existing = membershipService.getMembershipByUserId(guild.ownerId);
          if (existing && existing.status !== 'removed') {
            await v2ui.safeRespond(interaction, membershipService.buildDetailPayload({ session, userId: guild.ownerId, client }));
            return true;
          }
          await interaction.showModal(v2ui.buildTextModal({
            customId: `axsrv:modal:${token}:${guildId}:add_membership`,
            title: 'Add Owner Membership',
            fields: [
              { customId: 'plan', label: 'Plan (Premium, Supporter, Partner)', required: true, value: 'Premium' },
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
            const username = await membershipService.resolveUsername(client, guild.ownerId, guild.ownerId);
            const row = membershipService.addMembership({
              userId: guild.ownerId,
              username,
              plan,
              duration: isNum ? 'custom-days' : rawDur,
              customDays: isNum ? Number(rawDur) : null,
              note,
              actorId: interaction.user.id
            });
            await v2ui.safeRespond(interaction, v2ui.v2Payload({
              container: v2ui.noticeContainer({
                title: `${em('AUNXZ_SUCCESS')} Membership activated`,
                body: `**${v2ui.clip(username, 80)}** now has the **${row.plan}** plan.`,
                note: `Expiry: ${row.isLifetime ? 'Lifetime' : `<t:${v2ui.toUnix(row.expiresAt)}:R>`} • User ID: ${guild.ownerId} • Granted by: ${interaction.user.id}`, 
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
          session.pendingSort = null;
          await v2ui.safeUpdate(interaction, listSorting.buildSortFormPayload({ domain: 'emoji', session, prefix }));
          return true;
        } else if (action === 'refresh') {
          emojiRegistry.syncFromRepository();
        } else if (action === 'first') {
          session.page = 1;
        } else if (action === 'prev') {
          session.page = Math.max(1, (session.page || 1) - 1);
        } else if (action === 'next') {
          session.page = (session.page || 1) + 1;
        } else if (action === 'last') {
          session.page = emojiRegistry.listEntries({ search: session.search, locationType: session.locationType, sort: session.sort, page: 1, pageSize: 4 }).totalPages;
        }
        await v2ui.safeUpdate(interaction, emojiRegistry.buildListPayload({
          session, search: session.search, locationType: session.locationType, sort: session.sort, page: session.page
        }));
        return true;
      }
      if (kind === 'detail' && interaction.isButton?.()) {
        const key = parts[3];
        const action = parts[4];
        if (action === 'moveup' || action === 'movedown') {
          try {
            emojiRegistry.moveEmojiCustomOrder(key, action === 'moveup' ? 'up' : 'down');
            await v2ui.safeUpdate(interaction, emojiRegistry.buildDetailPayload({ session, key, locationPage: session.locationPage || 1 }));
          } catch (err) { await errReply(interaction, 'Custom Order Failed', err.message, true); }
          return true;
        }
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
    commands: [membershipCommand, blacklistCommand, serversCommand, emojiCommand, adminCommand],
    handleAutocomplete,
    handleInteraction,
    sessions
  };
}

module.exports = {
  createOwnerControlRouter,
  fetchBuffer
};
