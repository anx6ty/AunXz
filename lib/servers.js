'use strict';

const { PermissionFlagsBits, ChannelType, GuildVerificationLevel, GuildMFALevel } = require('discord.js');
const v2ui = require('./v2ui');
const listSorting = require('./listSorting');

const INFO_SECTIONS = [
  ['overview', 'Overview', 'Guild ID, creation date, owner, members, join date'],
  ['members', 'Members', 'Total, human, and bot counts (when available)'],
  ['channels', 'Channels', 'Text, voice, and category channel counts'],
  ['roles', 'Roles', 'Total roles and highest role summary'],
  ['boosts', 'Boosts', 'Server boost tier and boost count'],
  ['emojis', 'Emojis', 'Custom emoji and sticker counts'],
  ['security', 'Security', 'Verification level and MFA requirement'],
  ['bot_permissions', 'Bot Permissions', 'Actual permissions AunXz holds in this server'],
  ['aunxz_activity', 'AunXz Activity', 'Stored command usage, mod logs, and logging config'],
  ['membership', 'Membership', 'Active plan, status, and expiry']
];

const SORT_LABELS = {
  newest: 'newest server',
  oldest: 'oldest server',
  oldest_joined: 'joined earliest',
  newest_joined: 'joined latest',
  popular_first: 'popular first',
  popular_last: 'popular last',
  most_commands: 'most commands used',
  least_commands: 'lowest commands used',
  dead_first: 'dead servers first',
  alive_first: 'alive servers first',
  custom: 'custom order',
  owner_az: 'owner A–Z',
  owner_za: 'owner Z–A',
  most_boosts: 'most boosts',
  least_boosts: 'least boosts',
  az: 'A–Z',
  za: 'Z–A'
};

class ServersDashboardService {
  constructor(db, { membershipService, blacklistService, emojiFn = null, auditFn = null } = {}) {
    this.db = db;
    listSorting.ensureCustomOrderSchema(this.db);
    this.membershipService = membershipService;
    this.blacklistService = blacklistService;
    this.emojiFn = emojiFn || (key => require('./emojiRegistry').BUILTIN_EMOJI_DEFS.find(d => d.key === key)?.defaultValue || '');
    this.auditFn = auditFn;
  }

  em(key) {
    try {
      return this.emojiFn ? this.emojiFn(key) : '';
    } catch {
      return '';
    }
  }

  async resolveOwnerSummary(client, guild) {
    if (!guild) return { id: null, label: 'Unavailable', username: '', avatarUrl: null, createdAt: null };
    const ownerId = guild.ownerId ? String(guild.ownerId) : null;
    if (!ownerId) return { id: null, label: 'Unavailable', username: '', avatarUrl: null, createdAt: null };
    let user = client?.users?.cache?.get(ownerId) || null;
    if (!user && typeof guild.fetchOwner === 'function') {
      const member = await guild.fetchOwner().catch(() => null);
      user = member?.user || null;
    }
    if (!user && client?.users?.fetch) {
      user = await client.users.fetch(ownerId).catch(() => null);
    }
    if (!user) {
      return { id: ownerId, label: `${ownerId}`, username: '', avatarUrl: null, createdAt: null };
    }
    const tag = user.tag && !String(user.tag).endsWith('#0') ? user.tag : (user.username || user.tag || ownerId);
    return {
      id: ownerId,
      label: `${tag} (${ownerId})`,
      username: tag,
      avatarUrl: typeof user.displayAvatarURL === 'function' ? user.displayAvatarURL({ size: 256 }) : null,
      createdAt: user.createdTimestamp || null
    };
  }

  getGuildUsage(guildId) {
    const sinceDay = new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);
    try {
      return this.db.prepare(`
        SELECT COALESCE(SUM(ok + fail), 0) AS totalCommands,
               COALESCE(SUM(CASE WHEN day >= ? THEN ok + fail ELSE 0 END), 0) AS recentCommands,
               MAX(lastUsed) AS lastCommandAt
        FROM command_usage WHERE guildId=?
      `).get(sinceDay, String(guildId)) || { totalCommands: 0, recentCommands: 0, lastCommandAt: 0 };
    } catch {
      return { totalCommands: 0, recentCommands: 0, lastCommandAt: 0 };
    }
  }

  collectGuilds(client, { search = '', sort = 'newest', page = 1, pageSize = 5 } = {}) {
    const rawGuilds = client?.guilds?.cache ? [...client.guilds.cache.values()] : [];
    const q = String(search || '').trim().toLowerCase();

    let rows = rawGuilds.map(g => {
      const cachedOwner = client?.users?.cache?.get(g.ownerId);
      const ownerName = cachedOwner ? (cachedOwner.tag || cachedOwner.username || '') : '';
      const joinedAt = g.joinedTimestamp || g.members?.me?.joinedTimestamp || 0;
      const memberCount = Number.isFinite(g.memberCount) ? g.memberCount : (g.members?.cache?.size || 0);
      const createdAt = Number(g.createdTimestamp || g.createdAt?.getTime?.() || 0);
      const usage = this.getGuildUsage(g.id);
      const totalCommands = Number(usage.totalCommands || 0);
      const recentCommands = Number(usage.recentCommands || 0);
      const hasMembership = this.membershipService.hasActiveMembership(g.id, g.ownerId);
      return {
        guild: g,
        id: g.id,
        name: g.name || `Server ${g.id}`,
        ownerId: g.ownerId ? String(g.ownerId) : '',
        ownerName,
        memberCount,
        joinedAt,
        createdAt,
        totalCommands,
        recentCommands,
        lastCommandAt: Number(usage.lastCommandAt || 0),
        isAlive: recentCommands > 0,
        boostCount: Number(g.premiumSubscriptionCount || 0),
        hasMembership
      };
    });

    if (q) {
      rows = rows.filter(r =>
        r.name.toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q) ||
        r.ownerId.toLowerCase().includes(q) ||
        r.ownerName.toLowerCase().includes(q)
      );
    }

    const nameCompare = (a, b) => a.name.localeCompare(b.name);
    if (sort === 'oldest') rows.sort((a, b) => a.createdAt - b.createdAt || nameCompare(a, b));
    else if (sort === 'newest') rows.sort((a, b) => b.createdAt - a.createdAt || nameCompare(a, b));
    else if (sort === 'oldest_joined') rows.sort((a, b) => a.joinedAt - b.joinedAt || nameCompare(a, b));
    else if (sort === 'newest_joined') rows.sort((a, b) => b.joinedAt - a.joinedAt || nameCompare(a, b));
    else if (sort === 'popular_first') rows.sort((a, b) => b.memberCount - a.memberCount || nameCompare(a, b));
    else if (sort === 'popular_last') rows.sort((a, b) => a.memberCount - b.memberCount || nameCompare(a, b));
    else if (sort === 'most_commands') rows.sort((a, b) => b.totalCommands - a.totalCommands || nameCompare(a, b));
    else if (sort === 'least_commands') rows.sort((a, b) => a.totalCommands - b.totalCommands || nameCompare(a, b));
    else if (sort === 'dead_first') rows.sort((a, b) => Number(a.isAlive) - Number(b.isAlive) || a.recentCommands - b.recentCommands || nameCompare(a, b));
    else if (sort === 'alive_first') rows.sort((a, b) => Number(b.isAlive) - Number(a.isAlive) || b.recentCommands - a.recentCommands || nameCompare(a, b));
    else if (sort === 'owner_az') rows.sort((a, b) => a.ownerName.localeCompare(b.ownerName) || nameCompare(a, b));
    else if (sort === 'owner_za') rows.sort((a, b) => b.ownerName.localeCompare(a.ownerName) || nameCompare(a, b));
    else if (sort === 'most_boosts') rows.sort((a, b) => b.boostCount - a.boostCount || nameCompare(a, b));
    else if (sort === 'least_boosts') rows.sort((a, b) => a.boostCount - b.boostCount || nameCompare(a, b));
    else if (sort === 'custom') rows = listSorting.applyCustomOrder(this.db, 'servers', rows, row => row.id, nameCompare);
    else if (sort === 'za') rows.sort((a, b) => nameCompare(b, a));
    else rows.sort(nameCompare);

    const total = rows.length;
    const totalAll = rawGuilds.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(totalPages, Math.max(1, Number(page) || 1));
    const items = rows.slice((safePage - 1) * pageSize, safePage * pageSize);

    return { items, total, totalAll, page: safePage, totalPages };
  }

  moveServerCustomOrder(guildId, direction, client) {
    const rows = this.collectGuilds(client, { search: '', sort: 'custom', page: 1, pageSize: 100000 }).items;
    return listSorting.moveCustomOrder(this.db, 'servers', guildId, direction, rows.map(row => row.id));
  }

  buildListPayload({ session, client, search = '', sort = 'newest', page = 1 } = {}) {
    const res = this.collectGuilds(client, { search, sort, page, pageSize: 5 });
    const sortLabel = listSorting.sortLabel('servers', sort) || SORT_LABELS[sort] || 'A–Z';
    const blocks = [
      {
        type: 'text',
        content: [
          `## AUNXZ SERVERS`,
          `-# Currently serving ${res.totalAll} Discord server${res.totalAll === 1 ? '' : 's'}${search ? ` (${res.total} matching "${search}")` : ''}`,
          `-# Page ${res.page}/${res.totalPages} • Sorted by ${sortLabel}`
        ].join('\n')
      }
    ];

    if (!res.items.length) {
      blocks.push({ type: 'separator', divider: true });
      blocks.push({ type: 'text', content: search ? 'No servers matched your search query.' : 'AunXz is not currently in any Discord servers.' });
    } else {
      for (const item of res.items) {
        blocks.push({ type: 'separator', divider: false });
        const badge = item.hasMembership ? ` ${this.em('AUNXZ_DIAMOND')}` : '';
        const joinedText = item.joinedAt ? `Joined <t:${v2ui.toUnix(item.joinedAt)}:R>` : 'Join date unavailable';
        blocks.push({
          type: 'section',
          texts: [`**${v2ui.clip(item.name, 80)}**${badge}\n${item.memberCount.toLocaleString('en-US')} members • ${item.totalCommands.toLocaleString('en-US')} commands\n${joinedText} • ${item.isAlive ? 'Active in last 30 days' : 'No command use in last 30 days'}`],
          accessoryButton: new v2ui.ButtonBuilder().setCustomId(`axsrv:panel:${session.token}:${item.id}:view`).setLabel('...').setStyle(v2ui.ButtonStyle.Secondary)
        });
      }
    }

    const token = session.token;
    blocks.push({ type: 'separator', divider: true });

    blocks.push({
      type: 'row',
      row: new v2ui.ActionRowBuilder().addComponents(
        new v2ui.ButtonBuilder().setCustomId(`axsrv:list:${token}:search`).setLabel('Search').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axsrv:list:${token}:sort`).setLabel('Sort').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axsrv:list:${token}:refresh`).setLabel('Refresh').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axsrv:list:${token}:close`).setLabel('Close').setStyle(v2ui.ButtonStyle.Danger)
      )
    });

    blocks.push({
      type: 'row',
      row: new v2ui.ActionRowBuilder().addComponents(
        new v2ui.ButtonBuilder().setCustomId(`axsrv:list:${token}:first`).setLabel('⏮️').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(res.page <= 1),
        new v2ui.ButtonBuilder().setCustomId(`axsrv:list:${token}:prev`).setLabel('《').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(res.page <= 1),
        new v2ui.ButtonBuilder().setCustomId(`axsrv:list:${token}:page`).setLabel(`${res.page}/${res.totalPages}`).setStyle(v2ui.ButtonStyle.Secondary).setDisabled(true),
        new v2ui.ButtonBuilder().setCustomId(`axsrv:list:${token}:next`).setLabel('》').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(res.page >= res.totalPages),
        new v2ui.ButtonBuilder().setCustomId(`axsrv:list:${token}:last`).setLabel('⏭️').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(res.page >= res.totalPages)
      )
    });

    return v2ui.v2Payload({
      container: v2ui.buildContainer({ accentColor: v2ui.DEFAULT_COLORS.info, blocks }),
      ephemeral: true
    });
  }

  buildOwnedByUserPayload({ session, client, userId, page = 1 } = {}) {
    const all = [...(client?.guilds?.cache?.values?.() || [])]
      .filter(g => String(g.ownerId) === String(userId))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const pageSize = 5;
    const totalPages = Math.max(1, Math.ceil(all.length / pageSize));
    const safePage = Math.min(totalPages, Math.max(1, Number(page) || 1));
    const items = all.slice((safePage - 1) * pageSize, safePage * pageSize);
    const blocks = [{ type: 'section', texts: [`## USER SERVERS\n-# Owned by <@${userId}> (${userId})\n-# ${all.length} server(s) that AunXz is currently in • Page ${safePage}/${totalPages}`], accessoryButton: new v2ui.ButtonBuilder().setCustomId(`axms:detail:${session.token}:${userId}:view`).setStyle(v2ui.ButtonStyle.Secondary).setEmoji(this.em('AUNXZ_PREV') || '↩️') }];
    if (!items.length) {
      blocks.push({ type: 'separator', divider: true });
      blocks.push({ type: 'text', content: 'No servers owned by this user are currently in AunXz.' });
    } else {
      for (const guild of items) {
        blocks.push({ type: 'separator', divider: true });
        blocks.push({ type: 'text', content: `**${v2ui.clip(guild.name, 80)}**${this.membershipService.hasActiveMembership(guild.id, userId) ? ` ${this.em('AUNXZ_DIAMOND')}` : ''}\n-# ${guild.id} • ${(guild.memberCount || 0).toLocaleString('en-US')} members\n-# AunXz joined ${guild.joinedTimestamp ? `<t:${v2ui.toUnix(guild.joinedTimestamp)}:R>` : 'at an unknown time'}` });
      }
    }
    blocks.push({ type: 'separator', divider: true });
    blocks.push({ type: 'row', row: new v2ui.ActionRowBuilder().addComponents(
      new v2ui.ButtonBuilder().setCustomId(`axms:servers:${session.token}:${userId}:prev`).setLabel('《').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(safePage <= 1),
      new v2ui.ButtonBuilder().setCustomId(`axms:servers:${session.token}:${userId}:page`).setLabel(`${safePage}/${totalPages}`).setStyle(v2ui.ButtonStyle.Secondary).setDisabled(true),
      new v2ui.ButtonBuilder().setCustomId(`axms:servers:${session.token}:${userId}:next`).setLabel('》').setStyle(v2ui.ButtonStyle.Secondary).setDisabled(safePage >= totalPages)
    ) });
    return v2ui.v2Payload({ container: v2ui.buildContainer({ accentColor: v2ui.DEFAULT_COLORS.info, blocks }), ephemeral: true });
  }

  async buildControlPanelPayload({ session, client, guildId, showBack = true } = {}) {
    const guild = client?.guilds?.cache?.get(guildId) || await client?.guilds?.fetch?.(guildId).catch(() => null);
    if (!guild) {
      return v2ui.v2Payload({
        container: v2ui.noticeContainer({
          title: `${this.em('AUNXZ_WARNING')} Server Unavailable`,
          body: `AunXz is no longer in server \`${guildId}\`.`,
          accentColor: v2ui.DEFAULT_COLORS.warning,
          rows: showBack ? [
            new v2ui.ActionRowBuilder().addComponents(
              new v2ui.ButtonBuilder().setCustomId(`axsrv:panel:${session.token}:${guildId}:back`).setLabel('Back').setStyle(v2ui.ButtonStyle.Secondary)
            )
          ] : []
        }),
        ephemeral: true
      });
    }

    const owner = await this.resolveOwnerSummary(client, guild);
    const joinedAt = guild.joinedTimestamp || guild.members?.me?.joinedTimestamp || null;
    const memberCount = Number.isFinite(guild.memberCount) ? guild.memberCount.toLocaleString('en-US') : 'Unavailable';
    const iconUrl = typeof guild.iconURL === 'function' ? guild.iconURL({ size: 256 }) : null;
    const activeMembership = this.membershipService.hasActiveMembership(guild.id, guild.ownerId);
    const ownerBlacklisted = owner.id ? this.blacklistService.isUserBlacklisted(owner.id) : false;

    const headerText = [
      `## ${v2ui.clip(guild.name.toUpperCase(), 70)}${activeMembership ? ` ${this.em('AUNXZ_DIAMOND')}` : ''}`,
      `-# ${guild.id} • ${memberCount} members`,
      `-# Owner: ${owner.label}`,
      `-# AunXz joined: ${joinedAt ? `<t:${v2ui.toUnix(joinedAt)}:R>` : 'Unavailable'}`
    ].join('\n');

    const token = session.token;
    const row1 = new v2ui.ActionRowBuilder().addComponents(
      new v2ui.ButtonBuilder().setCustomId(`axsrv:panel:${token}:${guild.id}:leave`).setLabel('Leave').setStyle(v2ui.ButtonStyle.Danger),
      new v2ui.ButtonBuilder().setCustomId(`axsrv:panel:${token}:${guild.id}:info`).setLabel('Server Info').setStyle(v2ui.ButtonStyle.Primary),
      new v2ui.ButtonBuilder().setCustomId(`axsrv:panel:${token}:${guild.id}:invite`).setLabel('Invite').setStyle(v2ui.ButtonStyle.Secondary),
      new v2ui.ButtonBuilder().setCustomId(`axsrv:panel:${token}:${guild.id}:ownerinfo`).setLabel('Owner Info').setStyle(v2ui.ButtonStyle.Secondary)
    );

    const row2Buttons = [
      new v2ui.ButtonBuilder()
        .setCustomId(`axsrv:panel:${token}:${guild.id}:blacklist_owner`)
        .setLabel(ownerBlacklisted ? 'Owner Blacklisted' : 'Blacklist Owner')
        .setStyle(v2ui.ButtonStyle.Danger)
        .setDisabled(ownerBlacklisted || !owner.id),
      new v2ui.ButtonBuilder()
        .setCustomId(`axsrv:panel:${token}:${guild.id}:membership`)
        .setLabel(activeMembership ? 'Manage Membership' : 'Add Membership')
        .setStyle(v2ui.ButtonStyle.Secondary),
      new v2ui.ButtonBuilder()
        .setCustomId(`axsrv:panel:${token}:${guild.id}:notice`)
        .setLabel('Send Notice')
        .setStyle(v2ui.ButtonStyle.Secondary)
        .setDisabled(!owner.id),
      new v2ui.ButtonBuilder()
        .setCustomId(`axsrv:panel:${token}:${guild.id}:config`)
        .setLabel('View Configuration')
        .setStyle(v2ui.ButtonStyle.Secondary)
    ];
    if (showBack) {
      row2Buttons.push(
        new v2ui.ButtonBuilder().setCustomId(`axsrv:panel:${token}:${guild.id}:back`).setLabel('Back').setStyle(v2ui.ButtonStyle.Secondary)
      );
    }

    const blocks = [
      iconUrl ? { type: 'section', texts: [headerText], thumbnailUrl: iconUrl } : { type: 'text', content: headerText },
      { type: 'separator', divider: true },
      { type: 'row', row: row1 },
      { type: 'row', row: new v2ui.ActionRowBuilder().addComponents(...row2Buttons) },
      ...(showBack ? [{ type: 'row', row: new v2ui.ActionRowBuilder().addComponents(
        new v2ui.ButtonBuilder().setCustomId(`axsrv:panel:${token}:${guild.id}:moveup`).setLabel('Move Up in Custom Order').setStyle(v2ui.ButtonStyle.Secondary),
        new v2ui.ButtonBuilder().setCustomId(`axsrv:panel:${token}:${guild.id}:movedown`).setLabel('Move Down in Custom Order').setStyle(v2ui.ButtonStyle.Secondary)
      ) }] : [])
    ];

    return v2ui.v2Payload({
      container: v2ui.buildContainer({ accentColor: v2ui.DEFAULT_COLORS.info, blocks }),
      ephemeral: true
    });
  }

  async buildServerInfoPayload({ session, client, guildId, section = 'overview' } = {}) {
    const guild = client?.guilds?.cache?.get(guildId) || await client?.guilds?.fetch?.(guildId).catch(() => null);
    if (!guild) {
      return v2ui.v2Payload({
        container: v2ui.noticeContainer({
          title: `${this.em('AUNXZ_WARNING')} Server Unavailable`,
          body: `AunXz is no longer in server \`${guildId}\`.`,
          accentColor: v2ui.DEFAULT_COLORS.warning
        }),
        ephemeral: true
      });
    }

    const owner = await this.resolveOwnerSummary(client, guild);
    const iconUrl = typeof guild.iconURL === 'function' ? guild.iconURL({ size: 256 }) : null;
    const channels = guild.channels?.cache;
    const roles = guild.roles?.cache;
    const joinedAt = guild.joinedTimestamp || guild.members?.me?.joinedTimestamp || null;

    let sectionTitle = 'Overview';
    let lines = [];

    if (section === 'members') {
      sectionTitle = 'Members';
      const total = Number.isFinite(guild.memberCount) ? guild.memberCount : null;
      const cached = guild.members?.cache;
      const cacheComplete = Boolean(cached && total !== null && cached.size >= total);
      const humans = cacheComplete ? [...cached.values()].filter(m => !m.user?.bot).length : null;
      const bots = cacheComplete ? [...cached.values()].filter(m => m.user?.bot).length : null;
      lines = [
        `-# Total members: ${total !== null ? total.toLocaleString('en-US') : 'Unavailable'}`,
        `-# Humans: ${humans !== null ? humans.toLocaleString('en-US') : 'Unavailable (full member cache not loaded)'}`,
        `-# Bots: ${bots !== null ? bots.toLocaleString('en-US') : 'Unavailable (full member cache not loaded)'}`
      ];
    } else if (section === 'channels') {
      sectionTitle = 'Channels';
      if (!channels) {
        lines = ['-# Channel data: Unavailable'];
      } else {
        const vals = [...channels.values()];
        const textCount = vals.filter(c => c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement).length;
        const voiceCount = vals.filter(c => c.type === ChannelType.GuildVoice || c.type === ChannelType.GuildStageVoice).length;
        const catCount = vals.filter(c => c.type === ChannelType.GuildCategory).length;
        lines = [
          `-# Total channels: ${vals.length}`,
          `-# Text / Announcement: ${textCount}`,
          `-# Voice / Stage: ${voiceCount}`,
          `-# Categories: ${catCount}`
        ];
      }
    } else if (section === 'roles') {
      sectionTitle = 'Roles';
      if (!roles) {
        lines = ['-# Role data: Unavailable'];
      } else {
        const nonEveryone = [...roles.values()].filter(r => r.id !== guild.id).sort((a, b) => (b.position || 0) - (a.position || 0));
        const top = nonEveryone.slice(0, 10).map(r => `${r.name}`).join(', ') || 'None';
        lines = [
          `-# Total roles (excluding @everyone): ${nonEveryone.length}`,
          `-# Highest roles: ${v2ui.clip(top, 300)}`
        ];
      }
    } else if (section === 'boosts') {
      sectionTitle = 'Boosts';
      lines = [
        `-# Boost level: Tier ${guild.premiumTier ?? 0}`,
        `-# Boost count: ${guild.premiumSubscriptionCount ?? 0}`
      ];
    } else if (section === 'emojis') {
      sectionTitle = 'Emojis';
      lines = [
        `-# Custom emojis: ${guild.emojis?.cache ? guild.emojis.cache.size : 'Unavailable'}`,
        `-# Custom stickers: ${guild.stickers?.cache ? guild.stickers.cache.size : 'Unavailable'}`
      ];
    } else if (section === 'security') {
      sectionTitle = 'Security';
      const verMap = {
        [GuildVerificationLevel.None]: 'None',
        [GuildVerificationLevel.Low]: 'Low',
        [GuildVerificationLevel.Medium]: 'Medium',
        [GuildVerificationLevel.High]: 'High',
        [GuildVerificationLevel.VeryHigh]: 'Highest'
      };
      const mfaMap = {
        [GuildMFALevel.None]: 'Not required',
        [GuildMFALevel.Elevated]: '2FA required for moderators'
      };
      lines = [
        `-# Verification level: ${verMap[guild.verificationLevel] ?? String(guild.verificationLevel ?? 'Unavailable')}`,
        `-# MFA requirement: ${mfaMap[guild.mfaLevel] ?? String(guild.mfaLevel ?? 'Unavailable')}`
      ];
    } else if (section === 'bot_permissions') {
      sectionTitle = 'Bot Permissions';
      const perms = guild.members?.me?.permissions;
      if (!perms) {
        lines = ['-# Bot permissions: Unavailable'];
      } else {
        const list = perms.toArray();
        const isAdmin = perms.has(PermissionFlagsBits.Administrator);
        lines = [
          `-# Administrator: ${isAdmin ? 'Yes' : 'No'}`,
          `-# Key permissions (${list.length}): ${v2ui.clip(list.slice(0, 18).join(', ') || 'None', 350)}`
        ];
      }
    } else if (section === 'aunxz_activity') {
      sectionTitle = 'AunXz Activity';
      const cmdStats = this.db.prepare('SELECT COALESCE(SUM(ok),0) AS ok, COALESCE(SUM(fail),0) AS fail, MAX(lastUsed) AS lastUsed FROM command_usage WHERE guildId=?').get(guild.id) || {};
      const modEvents = this.db.prepare('SELECT COUNT(*) AS c FROM action_log WHERE guildId=?').get(guild.id)?.c || 0;
      const cfg = this.db.getConfig ? this.db.getConfig(guild.id) : null;
      const logEnabled = cfg?.logging?.enabled !== false && Object.values(cfg?.logging || {}).some(v => typeof v === 'string' && /^\d{17,20}$/.test(v));
      lines = [
        `-# Commands executed: ${(cmdStats.ok || 0) + (cmdStats.fail || 0)} (${cmdStats.ok || 0} ok, ${cmdStats.fail || 0} failed)`,
        `-# Last command: ${cmdStats.lastUsed ? `<t:${v2ui.toUnix(cmdStats.lastUsed)}:R>` : 'Never'}`,
        `-# Stored moderation events: ${modEvents}`,
        `-# Logging configured: ${cfg ? (logEnabled ? 'Yes' : 'Not configured') : 'Unavailable'}`
      ];
    } else if (section === 'membership') {
      sectionTitle = 'Membership';
      const m = this.membershipService.getMembershipByUserId(guild.ownerId);
      if (!m || m.status === 'removed') {
        lines = ['-# Membership: None'];
      } else {
        lines = [
          `-# Plan: ${m.plan}`,
          `-# Status: ${m.status === 'active' ? 'Active' : 'Expired'}`,
          `-# Expiry: ${m.isLifetime ? 'Lifetime' : (m.expiresAt ? `<t:${v2ui.toUnix(m.expiresAt)}:F> (<t:${v2ui.toUnix(m.expiresAt)}:R>)` : 'Unavailable')}`
        ];
      }
    } else {
      sectionTitle = 'Overview';
      lines = [
        `-# ID: ${guild.id}`,
        `-# Created: ${guild.createdTimestamp ? `<t:${v2ui.toUnix(guild.createdTimestamp)}:D>` : 'Unavailable'}`,
        `-# Owner: ${owner.label}`,
        `-# Members: ${Number.isFinite(guild.memberCount) ? guild.memberCount.toLocaleString('en-US') : 'Unavailable'}`,
        `-# AunXz joined: ${joinedAt ? `<t:${v2ui.toUnix(joinedAt)}:R>` : 'Unavailable'}`,
        `-# Channels: ${channels ? channels.size : 'Unavailable'} • Roles: ${roles ? Math.max(0, roles.size - 1) : 'Unavailable'} • Boost level: ${guild.premiumTier ?? 0}`
      ];
    }

    const headerText = `## SERVER INFO • ${v2ui.clip(guild.name, 70)} (${sectionTitle})\n${lines.join('\n')}`;
    const token = session.token;
    const select = new v2ui.StringSelectMenuBuilder()
      .setCustomId(`axsrv:info:${token}:${guild.id}`)
      .setPlaceholder('Select a server information section…')
      .addOptions(INFO_SECTIONS.map(([value, label, description]) => ({
        label,
        value,
        description,
        default: value === section
      })));

    const blocks = [
      iconUrl ? { type: 'section', texts: [headerText], thumbnailUrl: iconUrl } : { type: 'text', content: headerText },
      { type: 'separator', divider: true },
      { type: 'row', row: new v2ui.ActionRowBuilder().addComponents(select) },
      {
        type: 'row',
        row: new v2ui.ActionRowBuilder().addComponents(
          new v2ui.ButtonBuilder().setCustomId(`axsrv:panel:${token}:${guild.id}:view`).setLabel('Back').setStyle(v2ui.ButtonStyle.Secondary)
        )
      }
    ];

    return v2ui.v2Payload({
      container: v2ui.buildContainer({ accentColor: v2ui.DEFAULT_COLORS.info, blocks }),
      ephemeral: true
    });
  }

  async buildOwnerInfoPayload({ session, client, guildId } = {}) {
    const guild = client?.guilds?.cache?.get(guildId) || await client?.guilds?.fetch?.(guildId).catch(() => null);
    if (!guild) {
      return v2ui.v2Payload({
        container: v2ui.noticeContainer({
          title: `${this.em('AUNXZ_WARNING')} Server Unavailable`,
          body: `AunXz is no longer in server \`${guildId}\`.`,
          accentColor: v2ui.DEFAULT_COLORS.warning
        }),
        ephemeral: true
      });
    }

    const owner = await this.resolveOwnerSummary(client, guild);
    const sharedCount = owner.id ? this.blacklistService.getOwnedGuilds(client, owner.id).length : 0;
    const isBlacklisted = owner.id ? this.blacklistService.isUserBlacklisted(owner.id) : false;

    const headerText = [
      `## SERVER OWNER • ${v2ui.clip(owner.username || owner.id || 'Unavailable', 60)}${owner.id ? ` • \`${owner.id}\`` : ''}`,
      `-# Account created: ${owner.createdAt ? `<t:${v2ui.toUnix(owner.createdAt)}:D>` : 'Unavailable'}`,
      `-# Servers shared with AunXz (owned): ${sharedCount}`,
      `-# Blacklisted: ${isBlacklisted ? 'Yes' : 'No'}`
    ].join('\n');

    const blocks = [
      owner.avatarUrl ? { type: 'section', texts: [headerText], thumbnailUrl: owner.avatarUrl } : { type: 'text', content: headerText },
      { type: 'separator', divider: true },
      {
        type: 'row',
        row: new v2ui.ActionRowBuilder().addComponents(
          new v2ui.ButtonBuilder().setCustomId(`axsrv:panel:${session.token}:${guild.id}:view`).setLabel('Back').setStyle(v2ui.ButtonStyle.Secondary)
        )
      }
    ];

    return v2ui.v2Payload({
      container: v2ui.buildContainer({ accentColor: isBlacklisted ? v2ui.DEFAULT_COLORS.danger : v2ui.DEFAULT_COLORS.info, blocks }),
      ephemeral: true
    });
  }

  buildLeaveConfirmPayload({ session, guild }) {
    return v2ui.v2Payload({
      container: v2ui.noticeContainer({
        title: `## ${this.em('AUNXZ_WARNING')} Leave ${v2ui.clip(guild.name, 80)}?`,
        body: 'AunXz will leave this server.',
        note: `Server ID: ${guild.id} • This action cannot be undone from this panel.`,
        accentColor: v2ui.DEFAULT_COLORS.danger,
        rows: [
          new v2ui.ActionRowBuilder().addComponents(
            new v2ui.ButtonBuilder().setCustomId(`axsrv:panel:${session.token}:${guild.id}:leave_confirm`).setLabel('Confirm Leave').setStyle(v2ui.ButtonStyle.Danger),
            new v2ui.ButtonBuilder().setCustomId(`axsrv:panel:${session.token}:${guild.id}:view`).setLabel('Cancel').setStyle(v2ui.ButtonStyle.Secondary)
          )
        ]
      }),
      ephemeral: true
    });
  }

  async createOrGetInvite({ client, guildId, actorId = null }) {
    const guild = client?.guilds?.cache?.get(guildId) || await client?.guilds?.fetch?.(guildId).catch(() => null);
    if (!guild) return { ok: false, error: 'AunXz is no longer in that server.' };
    const me = guild.members?.me;
    if (me?.permissions?.has(PermissionFlagsBits.ManageGuild) && guild.invites?.fetch) {
      const existing = await guild.invites.fetch().catch(() => null);
      const first = existing?.first?.();
      if (first?.url) {
        return { ok: true, url: first.url, existing: true };
      }
    }
    const channel = guild.channels?.cache?.find?.(c =>
      c.isTextBased?.() &&
      typeof c.createInvite === 'function' &&
      c.permissionsFor?.(me)?.has(PermissionFlagsBits.CreateInstantInvite)
    );
    if (!channel) {
      return { ok: false, error: 'AunXz lacks Manage Server or Create Invite permissions in any text channel.' };
    }
    const created = await channel.createInvite({ maxAge: 86400, maxUses: 1, unique: true, reason: `AunXz /servers invite requested by ${actorId || 'owner'}` }).catch(() => null);
    if (!created?.url) {
      return { ok: false, error: 'Discord rejected invite creation.' };
    }
    this.auditFn?.({ userId: actorId, command: 'servers_invite', guildId });
    return { ok: true, url: created.url, existing: false };
  }

  buildConfigurationPayload({ session, guild }) {
    const cfg = this.db.getConfig ? this.db.getConfig(guild.id) : {};
    const m = this.membershipService.getMembershipByUserId(guild.ownerId);
    const lines = [
      `-# Prefix: \`${cfg.prefix || '!'}\``,
      `-# Maintenance mode: ${cfg.maintenance ? 'ON' : 'OFF'}`,
      `-# Antinuke: ${cfg.antinuke?.enabled ? 'Enabled' : 'Disabled'} • Antilink: ${cfg.antilink?.enabled ? 'Enabled' : 'Disabled'} • Antispam: ${cfg.antispam?.enabled ? 'Enabled' : 'Disabled'}`,
      `-# Automod: ${cfg.automod?.enabled !== false ? 'Enabled' : 'Disabled'} • Badword: ${cfg.antibadword?.enabled !== false ? 'Enabled' : 'Disabled'}`,
      `-# Leveling: ${cfg.leveling?.enabled ? 'Enabled' : 'Disabled'} • VoiceMaster: ${cfg.voicemaster?.enabled ? 'Enabled' : 'Disabled'}`,
      `-# Welcome: ${cfg.welcome?.enabled ? 'Enabled' : 'Disabled'} • GreetMessage: ${cfg.greetmessage?.enabled ? 'Enabled' : 'Disabled'} • GreetVoice: ${cfg.greetvoice?.enabled ? 'Enabled' : 'Disabled'}`,
      `-# Ticket channel/category: ${cfg.ticket?.categoryId ? `Category ${cfg.ticket.categoryId}` : 'Not set'}`,
      `-# Membership: ${m && m.isActive ? `${m.plan} (Active)` : 'None'}`
    ];

    return v2ui.v2Payload({
      container: v2ui.noticeContainer({
        title: `## CONFIGURATION • ${v2ui.clip(guild.name, 70)}`,
        body: lines.join('\n'),
        note: `Server ID: ${guild.id} • Non-secret AunXz settings only`,
        accentColor: v2ui.DEFAULT_COLORS.info,
        rows: [
          new v2ui.ActionRowBuilder().addComponents(
            new v2ui.ButtonBuilder().setCustomId(`axsrv:panel:${session.token}:${guild.id}:view`).setLabel('Back').setStyle(v2ui.ButtonStyle.Secondary)
          )
        ]
      }),
      ephemeral: true
    });
  }
}

module.exports = {
  INFO_SECTIONS,
  SORT_LABELS,
  ServersDashboardService
};
