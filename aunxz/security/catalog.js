'use strict';
// AunXz Security — catalogues (Antinuke events, Raid modules), punishments, dangerous permissions, presets.
const { PermissionFlagsBits } = require('discord.js');

const BRAND = { title: 'AunXz Security', footer: 'AunXz Security System', color: 0x5865f2, ok: 0x2ecc71, bad: 0xe74c3c, warn: 0xf1c40f, info: 0x5865f2 };
const EMOJI = {
  on: process.env.SEC_EMOJI_ENABLED || '🟢',
  off: process.env.SEC_EMOJI_DISABLED || '🔴',
  shield: '🛡️', warn: '⚠️', ok: '✅', no: '❌', lock: '🔒', log: '📜', user: '👤', bolt: '⚡'
};

const PUNISH_LABEL = {
  delete: 'Delete Message', warn: 'Warn', timeout: 'Timeout', kick: 'Kick', ban: 'Ban',
  strip_roles: 'Strip Dangerous Roles', quarantine: 'Quarantine', lockdown: 'Server Lockdown'
};
const PUNISH_DESC = {
  delete: 'Remove the offending message only.',
  warn: 'Record a warning and notify the member (no removal).',
  timeout: 'Temporarily time the member out.',
  kick: 'Remove the member from the server.',
  ban: 'Ban the member from the server.',
  strip_roles: 'Remove roles that carry dangerous permissions (roles below the bot only).',
  quarantine: 'Remove access roles and apply the configured quarantine role.',
  lockdown: 'Activate the configured emergency lockdown level.'
};

// [flag name, display label]
const DANGEROUS_PERMS = [
  ['Administrator', 'Administrator'], ['ManageGuild', 'Manage Server'], ['ManageRoles', 'Manage Roles'],
  ['ManageChannels', 'Manage Channels'], ['BanMembers', 'Ban Members'], ['KickMembers', 'Kick Members'],
  ['ManageWebhooks', 'Manage Webhooks'], ['ManageMessages', 'Manage Messages'], ['MentionEveryone', 'Mention Everyone'],
  ['ModerateMembers', 'Moderate Members'], ['ManageThreads', 'Manage Threads'], ['ManageEvents', 'Manage Events'],
  ['ManageGuildExpressions', 'Manage Expressions'], ['ViewAuditLog', 'View Audit Log']
].filter(([k]) => PermissionFlagsBits[k] !== undefined);

function dangerousIn(bitfield) {
  const bits = BigInt(bitfield || 0);
  if (bits & PermissionFlagsBits.Administrator) return DANGEROUS_PERMS.map(p => p[0]);
  return DANGEROUS_PERMS.filter(([k]) => bits & PermissionFlagsBits[k]).map(p => p[0]);
}
function dangerousMask(names) { return (names || []).reduce((a, k) => a | (PermissionFlagsBits[k] || 0n), 0n); }

const CATEGORIES = {
  member: 'Member & Moderation', channel: 'Channels', role: 'Roles', webhook: 'Webhooks', server: 'Server Configuration',
  invite: 'Invites', bot: 'Bots & Integrations', assets: 'Server Assets', smart: 'Intelligent Detection'
};
const CAT_LETTER = { member: 'A', channel: 'B', role: 'C', webhook: 'D', server: 'E', invite: 'F', bot: 'G', assets: 'H', smart: 'I' };

// ---------------------------------------------------------------------------------------------
// Antinuke catalogue.  kind: 'single' (threshold usually 1) | 'mass' (burst counter) | 'smart' (heuristic)
// sev: 1 low, 2 medium, 3 high (controls which punishments are offered).  via: honest detection source.
// ---------------------------------------------------------------------------------------------
const ANTINUKE = [];
function an(cat, id, label, desc, via, o = {}) {
  ANTINUKE.push({ id, cat, label, desc, via, kind: o.kind || 'single', sev: o.sev || 2, th: o.th || 1, win: o.win || 10, def: o.def || null });
}
const M = (th, win) => ({ kind: 'mass', th, win, sev: 3 });
const GW = (g, a) => `Gateway ${g}` + (a ? ` + Audit Log (${a})` : '');
// A. Member & moderation
an('member', 'member_ban', 'Ban a Member', 'Someone bans a member.', GW('guildBanAdd', 'MemberBanAdd'), { sev: 3 });
an('member', 'member_kick', 'Kick a Member', 'A member is removed by a kick. A leave is only treated as a kick when a matching audit entry exists.', GW('guildMemberRemove', 'MemberKick'), { sev: 3 });
an('member', 'mass_ban', 'Mass Member Bans', 'Several bans by one actor in a short time.', GW('guildBanAdd', 'MemberBanAdd'), M(3, 10));
an('member', 'mass_kick', 'Mass Member Kicks', 'Several kicks by one actor in a short time.', GW('guildMemberRemove', 'MemberKick'), M(3, 10));
an('member', 'member_unban', 'Unban a Member', 'Someone removes a ban.', GW('guildBanRemove', 'MemberBanRemove'), { sev: 2 });
an('member', 'member_timeout', 'Timeout a Member', 'Someone times a member out.', GW('guildMemberUpdate', 'MemberUpdate'), { sev: 2 });
an('member', 'mass_timeout', 'Mass Timeouts', 'Several timeouts by one actor in a short time.', GW('guildMemberUpdate', 'MemberUpdate'), M(4, 10));
an('member', 'timeout_removed', 'Timeout Removed', 'Someone lifts a member timeout.', GW('guildMemberUpdate', 'MemberUpdate'), { sev: 1 });
an('member', 'dangerous_moderation', 'Dangerous Moderation Activity', 'Combined bans, kicks and timeouts by one actor in a short time.', 'Derived from ban/kick/timeout detections', M(6, 20));
an('member', 'role_remove', 'Unauthorized Member Role Removal', 'A non-trusted actor removes a role from a member.', GW('guildMemberUpdate', 'MemberRoleUpdate'), { sev: 2 });
an('member', 'mass_role_remove', 'Mass Member Role Removal', 'Roles removed from many members by one actor.', GW('guildMemberUpdate', 'MemberRoleUpdate'), M(5, 10));
an('member', 'mass_role_assign', 'Mass Member Role Assignment', 'Roles given to many members by one actor.', GW('guildMemberUpdate', 'MemberRoleUpdate'), M(5, 10));
an('member', 'nickname_change', 'Unauthorized Nickname Change', "A non-trusted actor changes someone else's nickname.", GW('guildMemberUpdate', 'MemberUpdate'), { sev: 1 });
an('member', 'mass_nickname', 'Mass Nickname Changes', "Many other members' nicknames changed by one actor.", GW('guildMemberUpdate', 'MemberUpdate'), { kind: 'mass', th: 5, win: 15, sev: 2 });
an('member', 'voice_disconnect', 'Unauthorized Voice Disconnect', 'A non-trusted actor disconnects a member from voice. Discord batches these audit entries.', GW('voiceStateUpdate', 'MemberDisconnect'), { sev: 1 });
an('member', 'voice_move', 'Unauthorized Voice Move', 'A non-trusted actor moves a member between voice channels. Discord batches these audit entries.', GW('voiceStateUpdate', 'MemberMove'), { sev: 1 });
// B. Channels
an('channel', 'channel_create', 'Create a Channel', 'A channel is created.', GW('channelCreate', 'ChannelCreate'), { sev: 2 });
an('channel', 'channel_delete', 'Delete a Channel', 'A channel is deleted.', GW('channelDelete', 'ChannelDelete'), { sev: 3 });
an('channel', 'channel_update', 'Update a Channel', 'Any channel property is changed.', GW('channelUpdate', 'ChannelUpdate'), { sev: 1 });
an('channel', 'channel_rename', 'Rename a Channel', 'A channel is renamed.', GW('channelUpdate', 'ChannelUpdate'), { sev: 1 });
an('channel', 'channel_permissions', 'Channel Permissions Changed', 'Permission overwrites on a channel changed.', GW('channelUpdate', 'ChannelOverwrite*'), { sev: 2 });
an('channel', 'channel_overwrites', '@everyone Overwrites Modified', 'The @everyone overwrite of a channel was modified.', GW('channelUpdate', 'ChannelOverwrite*'), { sev: 3 });
an('channel', 'mass_channel_create', 'Mass Channel Creation', 'Many channels created by one actor.', GW('channelCreate', 'ChannelCreate'), M(3, 10));
an('channel', 'mass_channel_delete', 'Mass Channel Deletion', 'Many channels deleted by one actor.', GW('channelDelete', 'ChannelDelete'), M(2, 10));
an('channel', 'mass_channel_update', 'Mass Channel Updates', 'Many channels edited by one actor.', GW('channelUpdate', 'ChannelUpdate'), M(5, 10));
an('channel', 'channel_position', 'Channel Position Changed', 'A channel was moved.', GW('channelUpdate', 'ChannelUpdate'), { sev: 1 });
an('channel', 'channel_settings', 'Channel Type / Settings Changed', 'Type, topic, NSFW, slowmode, bitrate or user limit changed.', GW('channelUpdate', 'ChannelUpdate'), { sev: 1 });
an('channel', 'category_delete', 'Delete a Category', 'A category is deleted.', GW('channelDelete', 'ChannelDelete'), { sev: 3 });
an('channel', 'category_create', 'Create a Category', 'A category is created.', GW('channelCreate', 'ChannelCreate'), { sev: 2 });
an('channel', 'category_permissions', 'Category Permissions Modified', 'Overwrites on a category changed.', GW('channelUpdate', 'ChannelOverwrite*'), { sev: 2 });
an('channel', 'forum_settings', 'Forum Settings Modified', 'Forum tags, default reaction, sort order or layout changed.', GW('channelUpdate', 'ChannelUpdate'), { sev: 1 });
an('channel', 'thread_create', 'Create a Thread', 'A thread is created.', GW('threadCreate', 'ThreadCreate'), { sev: 1 });
an('channel', 'thread_delete', 'Delete a Thread', 'A thread is deleted.', GW('threadDelete', 'ThreadDelete'), { sev: 1 });
an('channel', 'mass_thread_create', 'Mass Thread Creation', 'Many threads created by one actor.', GW('threadCreate', 'ThreadCreate'), { kind: 'mass', th: 5, win: 10, sev: 2 });
an('channel', 'thread_settings', 'Thread Settings Modified', 'Thread name, lock, archive, slowmode or auto-archive changed.', GW('threadUpdate', 'ThreadUpdate'), { sev: 1 });
// C. Roles
an('role', 'role_create', 'Create a Role', 'A role is created.', GW('roleCreate', 'RoleCreate'), { sev: 2 });
an('role', 'role_delete', 'Delete a Role', 'A role is deleted.', GW('roleDelete', 'RoleDelete'), { sev: 3 });
an('role', 'role_update', 'Update a Role', 'Any role property is changed.', GW('roleUpdate', 'RoleUpdate'), { sev: 1 });
an('role', 'role_rename', 'Rename a Role', 'A role is renamed.', GW('roleUpdate', 'RoleUpdate'), { sev: 1 });
an('role', 'role_permissions', 'Role Permissions Modified', 'The permission set of a role changed.', GW('roleUpdate', 'RoleUpdate'), { sev: 3 });
an('role', 'role_admin_grant', 'Create an Admin Role / Grant Administrator', 'A role is created with, or edited to include, Administrator.', GW('roleCreate/roleUpdate', 'RoleCreate/RoleUpdate'), { sev: 3 });
an('role', 'role_dangerous_grant', 'Give Dangerous Permissions', 'A role gains one of the dangerous permissions (Manage Server, Roles, Channels, Ban/Kick, Webhooks, Messages, Mention Everyone, Moderate, Threads, Events, Expressions, Audit Log).', GW('roleCreate/roleUpdate', 'RoleCreate/RoleUpdate'), { sev: 3 });
an('role', 'role_dangerous_assign', 'Dangerous Role Assigned to a Member', 'A role with dangerous permissions is given to a member.', GW('guildMemberUpdate', 'MemberRoleUpdate'), { sev: 3 });
an('role', 'role_dangerous_bot', 'Dangerous Role Assigned to a Bot', 'A role with dangerous permissions is given to a bot.', GW('guildMemberUpdate', 'MemberRoleUpdate'), { sev: 3 });
an('role', 'admin_role_modified', 'Existing Admin Role Modified', 'A role that already has Administrator was edited.', GW('roleUpdate', 'RoleUpdate'), { sev: 3 });
an('role', 'bot_admin_granted', 'Bot Given Administrator', 'A bot received Administrator through a role.', GW('guildMemberUpdate', 'MemberRoleUpdate'), { sev: 3 });
an('role', 'mass_role_create', 'Mass Role Creation', 'Many roles created by one actor.', GW('roleCreate', 'RoleCreate'), M(3, 10));
an('role', 'mass_role_delete', 'Mass Role Deletion', 'Many roles deleted by one actor.', GW('roleDelete', 'RoleDelete'), M(2, 10));
an('role', 'mass_role_update', 'Mass Role Updates', 'Many roles edited by one actor.', GW('roleUpdate', 'RoleUpdate'), M(4, 10));
an('role', 'role_hierarchy', 'Role Hierarchy Manipulated', 'A role was moved up or down in the hierarchy.', GW('roleUpdate', 'RoleUpdate'), { sev: 2 });
// D. Webhooks
an('webhook', 'webhook_create', 'Create a Webhook', 'A webhook is created.', GW('webhooksUpdate', 'WebhookCreate'), { sev: 2 });
an('webhook', 'webhook_delete', 'Delete a Webhook', 'A webhook is deleted.', GW('webhooksUpdate', 'WebhookDelete'), { sev: 2 });
an('webhook', 'webhook_update', 'Update a Webhook', 'A webhook is modified.', GW('webhooksUpdate', 'WebhookUpdate'), { sev: 2 });
an('webhook', 'webhook_rename', 'Webhook Name Changed', 'A webhook name changed.', GW('webhooksUpdate', 'WebhookUpdate'), { sev: 1 });
an('webhook', 'webhook_channel', 'Webhook Channel Changed', 'A webhook was moved to another channel.', GW('webhooksUpdate', 'WebhookUpdate'), { sev: 2 });
an('webhook', 'mass_webhook_create', 'Mass Webhook Creation', 'Many webhooks created by one actor.', GW('webhooksUpdate', 'WebhookCreate'), M(3, 20));
an('webhook', 'webhook_unauthorized_use', 'Unauthorized Webhook Usage', 'A webhook created by a non-trusted user posts messages.', 'Gateway messageCreate (webhook id) + webhook owner lookup', { sev: 2 });
an('webhook', 'webhook_suspicious', 'Suspicious Webhook Activity', 'A webhook posts a burst of messages or mass mentions.', 'Gateway messageCreate (webhook id)', { kind: 'mass', th: 6, win: 10, sev: 2 });
// E. Server configuration
const GU = a => GW('guildUpdate', a || 'GuildUpdate');
an('server', 'guild_name', 'Server Name Changed', 'The server name changed.', GU(), { sev: 2 });
an('server', 'guild_icon', 'Server Icon Changed', 'The server icon changed.', GU(), { sev: 2 });
an('server', 'guild_banner', 'Server Banner Changed', 'The server banner changed.', GU(), { sev: 2 });
an('server', 'guild_description', 'Server Description Changed', 'The server description changed.', GU(), { sev: 1 });
an('server', 'guild_vanity', 'Server Vanity URL Changed', 'The vanity invite code changed.', GU(), { sev: 3 });
an('server', 'guild_verification', 'Verification Level Changed', 'The verification level changed.', GU(), { sev: 2 });
an('server', 'guild_notifications', 'Notification Settings Changed', 'Default message notifications changed.', GU(), { sev: 1 });
an('server', 'guild_moderation', 'Moderation Settings Changed', 'Explicit content filter changed.', GU(), { sev: 2 });
an('server', 'guild_security', 'Security Settings Changed', 'Required 2FA for moderation (MFA level) changed.', GU(), { sev: 3 });
an('server', 'guild_widget', 'Widget Settings Changed', 'Widget enablement or channel changed.', GU(), { sev: 1 });
an('server', 'guild_system_channel', 'System Channel Changed', 'System, rules or public-updates channel changed.', GU(), { sev: 1 });
an('server', 'guild_community', 'Community Settings Modified', 'Community feature or required community channels changed.', GU(), { sev: 3 });
an('server', 'guild_features', 'Server Features Modified', 'The guild feature list changed.', GU(), { sev: 2 });
an('server', 'mass_config', 'Mass Configuration Changes', 'Many server-settings changes by one actor.', GU(), { kind: 'mass', th: 3, win: 30, sev: 3 });
// F. Invites
an('invite', 'invite_create', 'Create an Invite', 'An invite is created.', GW('inviteCreate', 'InviteCreate'), { sev: 1 });
an('invite', 'invite_delete', 'Delete an Invite', 'An invite is deleted.', GW('inviteDelete', 'InviteDelete'), { sev: 1 });
an('invite', 'mass_invite_create', 'Mass Invite Creation', 'Many invites created by one actor.', GW('inviteCreate', 'InviteCreate'), { kind: 'mass', th: 5, win: 20, sev: 2 });
an('invite', 'vanity_unauthorized', 'Unauthorized Vanity URL Change', 'Same detection as "Vanity URL changed" with its own, stricter punishment slot.', GU(), { sev: 3 });
an('invite', 'invite_suspicious', 'Suspicious Invite Creation', 'Invite with unlimited age and unlimited uses created by a non-trusted actor.', GW('inviteCreate', 'InviteCreate'), { sev: 2 });
an('invite', 'invite_spam', 'Invite Spam', 'A very high invite creation rate.', GW('inviteCreate', 'InviteCreate'), { kind: 'mass', th: 10, win: 60, sev: 2 });
// G. Bots & integrations
an('bot', 'bot_added', 'Unauthorized Bot Added', 'A bot joins through a non-trusted inviter.', GW('guildMemberAdd', 'BotAdd'), { sev: 3 });
an('bot', 'bot_added_admin', 'Bot Added With Administrator', 'A bot joins with an Administrator role.', GW('guildMemberAdd', 'BotAdd'), { sev: 3 });
an('bot', 'integration_create', 'Integration Created', 'An integration is created.', GW('guildIntegrationsUpdate', 'IntegrationCreate'), { sev: 2 });
an('bot', 'integration_update', 'Integration Updated', 'An integration is updated.', GW('guildIntegrationsUpdate', 'IntegrationUpdate'), { sev: 2 });
an('bot', 'integration_delete', 'Integration Deleted', 'An integration is deleted.', GW('guildIntegrationsUpdate', 'IntegrationDelete'), { sev: 2 });
an('bot', 'app_permissions', 'Application Permissions Changed', 'Slash-command permissions of an application changed.', GW('applicationCommandPermissionsUpdate', 'ApplicationCommandPermissionUpdate'), { sev: 2 });
an('bot', 'integration_suspicious', 'Suspicious Third-Party Integration', 'Bot or integration added by a non-trusted actor while the bot holds dangerous permissions.', 'Derived from bot/integration detections', { sev: 3 });
// H. Assets
an('assets', 'emoji_create', 'Create an Emoji', 'An emoji is added.', GW('emojiCreate', 'EmojiCreate'), { sev: 1 });
an('assets', 'emoji_delete', 'Delete an Emoji', 'An emoji is deleted.', GW('emojiDelete', 'EmojiDelete'), { sev: 2 });
an('assets', 'emoji_update', 'Modify an Emoji', 'An emoji is renamed or edited.', GW('emojiUpdate', 'EmojiUpdate'), { sev: 1 });
an('assets', 'mass_emoji_delete', 'Mass Emoji Deletion', 'Many emojis deleted by one actor.', GW('emojiDelete', 'EmojiDelete'), M(3, 10));
an('assets', 'mass_emoji_create', 'Mass Emoji Creation', 'Many emojis created by one actor.', GW('emojiCreate', 'EmojiCreate'), { kind: 'mass', th: 5, win: 10, sev: 2 });
an('assets', 'sticker_create', 'Create a Sticker', 'A sticker is added.', GW('stickerCreate', 'StickerCreate'), { sev: 1 });
an('assets', 'sticker_delete', 'Delete a Sticker', 'A sticker is deleted.', GW('stickerDelete', 'StickerDelete'), { sev: 2 });
an('assets', 'sticker_update', 'Modify a Sticker', 'A sticker is edited.', GW('stickerUpdate', 'StickerUpdate'), { sev: 1 });
an('assets', 'mass_sticker_change', 'Mass Sticker Changes', 'Many sticker changes by one actor.', 'Gateway sticker events + Audit Log', { kind: 'mass', th: 4, win: 10, sev: 2 });
an('assets', 'event_create', 'Create a Scheduled Event', 'A scheduled event is created.', GW('guildScheduledEventCreate', 'GuildScheduledEventCreate'), { sev: 1 });
an('assets', 'event_delete', 'Delete a Scheduled Event', 'A scheduled event is deleted.', GW('guildScheduledEventDelete', 'GuildScheduledEventDelete'), { sev: 2 });
an('assets', 'event_update', 'Modify a Scheduled Event', 'A scheduled event is edited.', GW('guildScheduledEventUpdate', 'GuildScheduledEventUpdate'), { sev: 1 });
an('assets', 'stage_config', 'Stage Configuration Modified', 'A stage instance is created, edited or ended.', GW('stageInstance*', 'StageInstance*'), { sev: 1 });
// I. Intelligent detection (heuristics over the events above)
const S = (id, label, desc, th, win, sev = 3) => an('smart', id, label, desc, 'Heuristic over detected actions', { kind: 'smart', th, win, sev });
S('sus_high_activity', 'Unusually High Admin Activity', 'One actor performs an abnormal number of audited actions.', 25, 60);
S('sus_multi_destructive', 'Multiple Destructive Actions', 'One actor performs several destructive actions (deletes, bans, kicks).', 4, 30);
S('sus_escalation', 'Sudden Permission Escalation', 'An actor creates/edits roles to gain dangerous permissions and applies them.', 2, 60);
S('sus_trusted_compromise', 'Possible Compromised Trusted Account', 'A trusted actor exceeds the emergency ceiling of destructive actions. Observable behaviour only; this is not proof of a hijack.', 8, 15);
S('sus_coordinated', 'Coordinated Destructive Actions', 'Multiple actors perform destructive actions together.', 2, 60);
S('sus_cross_resource', 'Rapid Cross-Resource Changes', 'One actor changes unrelated resource types in a few seconds.', 3, 20, 2);
S('sus_bot_add', 'Suspicious Bot Addition', 'A bot is added shortly before or after other risky actions by the same actor.', 2, 120);
S('sus_bypass_attempt', 'Repeated Bypass Attempts', 'An actor keeps acting after a previous incident or punishment.', 2, 300);

const ANTINUKE_BY_ID = Object.fromEntries(ANTINUKE.map(e => [e.id, e]));

function antinukePunishments(ev) {
  const list = ['warn', 'timeout', 'kick', 'ban', 'strip_roles', 'quarantine'];
  if (ev.sev >= 3 || ev.kind !== 'single') list.push('lockdown');
  return list;
}

// ---------------------------------------------------------------------------------------------
// Raid modules
// ---------------------------------------------------------------------------------------------
const RAID = [
  { id: 'raid_join', label: 'Join Raid Detection', desc: 'Too many members join within the timeframe.', th: 10, win: 10, sev: 3, def: 'quarantine', x: [] },
  { id: 'mass_join', label: 'Mass Join Detection', desc: 'A very large join wave over a longer timeframe.', th: 30, win: 60, sev: 3, def: 'kick', x: [] },
  { id: 'new_account', label: 'New Account Raid Detection', desc: 'Several joins from accounts younger than the minimum age.', th: 5, win: 30, sev: 2, def: 'quarantine', x: [] },
  { id: 'suspicious_account', label: 'Suspicious Account Detection', desc: 'Joiners that score as suspicious (very new, default avatar, odd name).', th: 3, win: 30, sev: 2, def: 'quarantine', x: [{ k: 'minScore', label: 'Suspicion score needed (1-10)', def: 4 }] },
  { id: 'bot_raid', label: 'Bot Raid Detection', desc: 'Several bots join in a short time.', th: 2, win: 30, sev: 3, def: 'kick', x: [] },
  { id: 'repeated_join', label: 'Repeated Join Detection', desc: 'The same account joins and leaves repeatedly.', th: 3, win: 300, sev: 2, def: 'timeout', x: [] },
  { id: 'suspicious_username', label: 'Suspicious Username Detection', desc: 'Joiners with invite/link/scam-style names or many near-identical names.', th: 3, win: 60, sev: 2, def: 'quarantine', x: [] },
  { id: 'invite_raid', label: 'Invite Raid Detection', desc: 'Many joins through the same invite code (needs Manage Server to read invite uses).', th: 8, win: 30, sev: 3, def: 'warn', x: [] },
  { id: 'verification_bypass', label: 'Verification Bypass Detection', desc: 'Unverified members talking outside the verification channel or gaining the verified role without a session.', th: 1, win: 60, sev: 3, def: 'quarantine', x: [] },
  { id: 'coordinated_activity', label: 'Coordinated Account Activity', desc: 'Several young accounts post near-identical content in a short time.', th: 3, win: 30, sev: 3, def: 'timeout', x: [{ k: 'maxAgeDays', label: 'Max account age considered (days)', def: 14 }] }
];
const RAID_BY_ID = Object.fromEntries(RAID.map(r => [r.id, r]));
function raidPunishments() { return ['warn', 'timeout', 'kick', 'ban', 'quarantine', 'lockdown']; }

// ---------------------------------------------------------------------------------------------
// Presets (plans are computed from catalogue metadata, then previewed and applied by tools.js)
// ---------------------------------------------------------------------------------------------
const PRESETS = {
  balanced: { label: 'Balanced Security', desc: 'High-severity and mass actions are punished; everyday admin work is untouched.', an: { minSev: 3, mass: true, punish: { 3: 'ban', 2: 'timeout', 1: 'warn' }, scale: 1 }, am: { lv: 1 }, raid: { minAge: 3, joins: 10, win: 10, lockdown: 0 } },
  strict: { label: 'Strict Security', desc: 'Also watches medium-severity actions and uses tighter bursts.', an: { minSev: 2, mass: true, punish: { 3: 'ban', 2: 'kick', 1: 'warn' }, scale: 0.6 }, am: { lv: 2 }, raid: { minAge: 7, joins: 7, win: 10, lockdown: 1 } },
  maximum: { label: 'Maximum Protection', desc: 'Every protection on, shortest bursts, lockdown on raids. Expect more false positives.', an: { minSev: 1, mass: true, punish: { 3: 'ban', 2: 'ban', 1: 'timeout' }, scale: 0.4 }, am: { lv: 3 }, raid: { minAge: 14, joins: 5, win: 10, lockdown: 2 } },
  community: { label: 'Community Server', desc: 'Friendly defaults for social servers: core filters, soft punishments for chat rules.', an: { minSev: 3, mass: true, punish: { 3: 'ban', 2: 'timeout', 1: 'warn' }, scale: 1 }, am: { lv: 1, skip: ['links', 'repeated_links'] }, raid: { minAge: 3, joins: 12, win: 10, lockdown: 0 } },
  gaming: { label: 'Gaming Server', desc: 'Lets chat run fast; focuses on scams, invites, mass mentions and raids.', an: { minSev: 3, mass: true, punish: { 3: 'ban', 2: 'timeout', 1: 'warn' }, scale: 1 }, am: { only: ['mass_mentions', 'discord_invites', 'phishing', 'scam_links', 'scam_patterns', 'everyone', 'suspicious_attachments', 'spam'] }, raid: { minAge: 1, joins: 15, win: 10, lockdown: 0 } },
  large: { label: 'Large Public Server', desc: 'Higher join thresholds, broader automod, and automatic lockdown for large attacks.', an: { minSev: 2, mass: true, punish: { 3: 'ban', 2: 'kick', 1: 'warn' }, scale: 0.8 }, am: { lv: 2 }, raid: { minAge: 5, joins: 25, win: 10, lockdown: 1 } }
};

module.exports = {
  BRAND, EMOJI, PUNISH_LABEL, PUNISH_DESC, DANGEROUS_PERMS, dangerousIn, dangerousMask, CATEGORIES, CAT_LETTER,
  ANTINUKE, ANTINUKE_BY_ID, antinukePunishments, RAID, RAID_BY_ID, raidPunishments, PRESETS
};
