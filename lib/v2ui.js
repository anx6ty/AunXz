'use strict';

const crypto = require('node:crypto');
const {
  ContainerBuilder,
  TextDisplayBuilder,
  SectionBuilder,
  ThumbnailBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags
} = require('discord.js');

const DEFAULT_COLORS = {
  info: 0x5865F2,
  success: 0x22C55E,
  warning: 0xF59E0B,
  danger: 0xEF4444
};

function clip(text, max = 3900) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  return s.slice(0, Math.max(0, max - 1)) + '…';
}

function isValidSnowflake(value) {
  return /^\d{17,20}$/.test(String(value || '').trim());
}

function parseUserInputId(raw) {
  const s = String(raw || '').trim();
  const mention = s.match(/^<@!?(\d{17,20})>$/);
  if (mention) return mention[1];
  if (isValidSnowflake(s)) return s;
  return null;
}

function toUnix(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n / 1000);
}

function buildContainer({ accentColor = DEFAULT_COLORS.info, blocks = [] } = {}) {
  const container = new ContainerBuilder();
  if (typeof accentColor === 'number') {
    container.setAccentColor(accentColor);
  }
  for (const block of blocks) {
    if (!block) continue;
    if (block.type === 'text') {
      const content = clip(block.content, 4000);
      if (content) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
    } else if (block.type === 'section') {
      const section = new SectionBuilder();
      for (const line of (block.texts || []).slice(0, 3)) {
        const content = clip(line, 4000);
        if (content) section.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
      }
      if (block.thumbnailUrl && /^https?:\/\//i.test(block.thumbnailUrl)) {
        section.setThumbnailAccessory(new ThumbnailBuilder().setURL(block.thumbnailUrl));
      } else if (block.accessoryButton) {
        section.setButtonAccessory(block.accessoryButton);
      }
      // SectionBuilder in Discord Components V2 requires an accessory; fall back to TextDisplay if none is usable.
      if ((block.thumbnailUrl && /^https?:\/\//i.test(block.thumbnailUrl)) || block.accessoryButton) {
        container.addSectionComponents(section);
      } else {
        for (const line of block.texts || []) {
          const content = clip(line, 4000);
          if (content) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
        }
      }
    } else if (block.type === 'separator') {
      container.addSeparatorComponents(
        new SeparatorBuilder()
          .setDivider(block.divider !== false)
          .setSpacing(block.large ? SeparatorSpacingSize.Large : SeparatorSpacingSize.Small)
      );
    } else if (block.type === 'row') {
      const row = block.row;
      if (row) {
        const json = typeof row.toJSON === 'function' ? row.toJSON() : row;
        if (Array.isArray(json?.components) && json.components.length > 0 && json.components.length <= 5) {
          container.addActionRowComponents(row);
        }
      }
    }
  }
  return container;
}

function v2Payload({ container, containers, ephemeral = true, files = [] } = {}) {
  const list = containers || (container ? [container] : []);
  let flags = MessageFlags.IsComponentsV2;
  if (ephemeral) flags |= MessageFlags.Ephemeral;
  const out = { components: list, flags };
  if (files && files.length) out.files = files;
  return out;
}

function noticeContainer({ title, body, note = null, accentColor = DEFAULT_COLORS.info, rows = [] } = {}) {
  const lines = [];
  if (title) lines.push(String(title));
  if (body) lines.push(String(body));
  if (note) lines.push(`-# ${String(note)}`);
  const blocks = [{ type: 'text', content: lines.join('\n') }];
  if (rows.length) {
    blocks.push({ type: 'separator', divider: true });
    for (const row of rows) blocks.push({ type: 'row', row });
  }
  return buildContainer({ accentColor, blocks });
}

function getSupportUrl(db) {
  try {
    const cfg = db?.getOwnerConfig?.() || {};
    const candidate = String(cfg.supportUrl || process.env.SUPPORT_URL || '').trim();
    if (/^https:\/\/[^\s<>"]+$/i.test(candidate)) {
      return candidate;
    }
  } catch { }
  return null;
}

class PanelSessionStore {
  constructor({ ttlMs = 15 * 60 * 1000, maxSessions = 500 } = {}) {
    this.ttlMs = ttlMs;
    this.maxSessions = maxSessions;
    this.map = new Map();
  }

  create(ownerId, data = {}) {
    this.prune();
    const token = crypto.randomBytes(5).toString('hex');
    const session = {
      token,
      ownerId: String(ownerId),
      createdAt: Date.now(),
      expiresAt: Date.now() + this.ttlMs,
      ...data
    };
    this.map.set(token, session);
    return session;
  }

  get(token) {
    const s = this.map.get(String(token || ''));
    if (!s) return null;
    if (Date.now() > s.expiresAt) {
      this.map.delete(s.token);
      return null;
    }
    s.expiresAt = Date.now() + this.ttlMs;
    return s;
  }

  delete(token) {
    this.map.delete(String(token || ''));
  }

  prune() {
    const now = Date.now();
    for (const [k, v] of this.map) {
      if (now > v.expiresAt) this.map.delete(k);
    }
    while (this.map.size >= this.maxSessions) {
      const oldestKey = this.map.keys().next().value;
      if (!oldestKey) break;
      this.map.delete(oldestKey);
    }
  }
}

async function validateOwnerSession({ interaction, store, token, isOwner, emojiFn }) {
  const errEmoji = emojiFn ? emojiFn('AUNXZ_ERROR') : '';
  const prefix = errEmoji ? `${errEmoji} ` : '';
  if (!isOwner(interaction.user?.id)) {
    await safeRespond(interaction, v2Payload({
      container: noticeContainer({
        title: `${prefix}Owner Only`,
        body: 'This control panel is restricted to authorized AunXz bot owners.',
        accentColor: DEFAULT_COLORS.danger
      }),
      ephemeral: true
    }));
    return null;
  }
  const session = store.get(token);
  if (!session) {
    await safeRespond(interaction, v2Payload({
      container: noticeContainer({
        title: `${prefix}Panel Expired`,
        body: 'This panel session has expired or was closed. Run the command again to open a fresh panel.',
        accentColor: DEFAULT_COLORS.warning
      }),
      ephemeral: true
    }));
    return null;
  }
  if (String(session.ownerId) !== String(interaction.user?.id)) {
    await safeRespond(interaction, v2Payload({
      container: noticeContainer({
        title: `${prefix}Not Your Panel`,
        body: 'Only the bot owner who opened this panel can interact with it.',
        accentColor: DEFAULT_COLORS.danger
      }),
      ephemeral: true
    }));
    return null;
  }
  return session;
}

function stripEphemeralFlag(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  if (typeof payload.flags === 'number' && (payload.flags & MessageFlags.Ephemeral)) {
    return { ...payload, flags: payload.flags & ~MessageFlags.Ephemeral };
  }
  return payload;
}

async function safeRespond(interaction, payload) {
  try {
    if (interaction.deferred && !interaction.replied) {
      return await interaction.editReply(stripEphemeralFlag(payload));
    }
    if (interaction.replied) {
      return await interaction.followUp(payload);
    }
    return await interaction.reply(payload);
  } catch {
    return null;
  }
}

async function safeUpdate(interaction, payload) {
  try {
    if (interaction.isMessageComponent?.() && !interaction.deferred && !interaction.replied) {
      return await interaction.update(stripEphemeralFlag(payload));
    }
    if (interaction.deferred && !interaction.replied) {
      return await interaction.editReply(stripEphemeralFlag(payload));
    }
    if (interaction.replied) {
      return await interaction.followUp(payload);
    }
    return await interaction.reply(payload);
  } catch {
    return await safeRespond(interaction, payload);
  }
}

function buildTextModal({ customId, title, fields = [] }) {
  const modal = new ModalBuilder()
    .setCustomId(String(customId).slice(0, 100))
    .setTitle(clip(title, 45));
  for (const f of fields.slice(0, 5)) {
    const input = new TextInputBuilder()
      .setCustomId(String(f.customId).slice(0, 100))
      .setLabel(clip(f.label, 45))
      .setStyle(f.paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(Boolean(f.required));
    if (f.placeholder) input.setPlaceholder(clip(f.placeholder, 100));
    if (f.value !== undefined && f.value !== null && String(f.value).length > 0) {
      input.setValue(clip(String(f.value), f.maxLength || 4000));
    }
    if (f.minLength) input.setMinLength(f.minLength);
    if (f.maxLength) input.setMaxLength(f.maxLength);
    modal.addComponents(new ActionRowBuilder().addComponents(input));
  }
  return modal;
}

module.exports = {
  DEFAULT_COLORS,
  clip,
  isValidSnowflake,
  parseUserInputId,
  toUnix,
  buildContainer,
  v2Payload,
  noticeContainer,
  getSupportUrl,
  PanelSessionStore,
  validateOwnerSession,
  safeRespond,
  safeUpdate,
  buildTextModal,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder
};
