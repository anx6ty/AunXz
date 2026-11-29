'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Matches full grapheme-level Unicode emojis including ZWJ sequences, variation selectors, keycaps, flags, and standard Discord button arrows.
const UNICODE_EMOJI_SOURCE =
  '(?:[#*0-9]\\uFE0F?\\u20E3|\\p{Regional_Indicator}{2}|(?:\\p{Extended_Pictographic}|\\u2139\\uFE0F?|\\u2699\\uFE0F?|\\u26D4|\\u2705|\\u274C|\\u2716\\uFE0F?|\\u270F\\uFE0F?|\\u26A0\\uFE0F?|\\u267B\\uFE0F?|\\u26AA|\\u25AB\\uFE0F?|\\u25C0\\uFE0F?|\\u25B6\\uFE0F?|\\u23EE\\uFE0F?|\\u23ED\\uFE0F?|\\u23F3|\\u23F1\\uFE0F?)(?:\\uFE0F|\\uFE0E|[\\u{1F3FB}-\\u{1F3FF}]|\\u200D(?:\\p{Extended_Pictographic}|[\\u2600-\\u27BF])(?:\\uFE0F|[\\u{1F3FB}-\\u{1F3FF}])?)*)';
const CUSTOM_EMOJI_SOURCE = '<(a?):([A-Za-z0-9_~.-]{1,64}):(\\d{15,25})>';
const COMBINED_EMOJI_RE = new RegExp(`${CUSTOM_EMOJI_SOURCE}|${UNICODE_EMOJI_SOURCE}`, 'gu');

const SINGLE_UNICODE_RE = new RegExp(`^${UNICODE_EMOJI_SOURCE}$`, 'u');
const SINGLE_CUSTOM_RE = new RegExp(`^${CUSTOM_EMOJI_SOURCE}$`);

const LOCATION_TYPES = [
  'embed_title',
  'embed_description',
  'embed_footer',
  'embed_field',
  'button',
  'select_option',
  'modal',
  'components_v2',
  'channel_status',
  'message_content',
  'other'
];

const LOCATION_LABELS = {
  embed_title: 'Embed title',
  embed_description: 'Embed description',
  embed_footer: 'Embed footer',
  embed_field: 'Embed field',
  button: 'Button',
  select_option: 'Select option',
  modal: 'Modal',
  components_v2: 'Components V2',
  channel_status: 'Channel name / status / topic',
  message_content: 'Message content',
  other: 'Other'
};

function validateEmojiInput(raw) {
  const value = String(raw || '').trim();
  if (!value) {
    return { valid: false, reason: 'Emoji value cannot be empty.' };
  }
  const customMatch = value.match(SINGLE_CUSTOM_RE);
  if (customMatch) {
    const animated = customMatch[1] === 'a';
    const name = customMatch[2];
    const id = customMatch[3];
    if (!/^[A-Za-z0-9_]{2,32}$/.test(name)) {
      return { valid: false, reason: 'Custom emoji name must be 2–32 alphanumeric/underscore characters.' };
    }
    if (!/^\d{17,20}$/.test(id)) {
      return { valid: false, reason: 'Custom emoji ID must be a valid 17–20 digit Discord snowflake.' };
    }
    return {
      valid: true,
      type: 'custom',
      value,
      customName: name,
      customId: id,
      animated
    };
  }
  // Reject ordinary ASCII/punctuation/whitespace/decorative text
  if (/^[\x20-\x7E]+$/.test(value)) {
    return { valid: false, reason: 'Plain ASCII characters and punctuation are not valid emojis.' };
  }
  // Normalize variation selector check via Intl.Segmenter if available
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    const segs = [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(value)].map(s => s.segment);
    if (segs.length !== 1) {
      return { valid: false, reason: 'Enter exactly one Unicode emoji or one custom Discord emoji (<:name:id>).' };
    }
  }
  if (!SINGLE_UNICODE_RE.test(value)) {
    return { valid: false, reason: 'Input is not a recognized Unicode emoji or custom Discord emoji.' };
  }
  // Reject non-emoji plain symbols like '•', '─', '│', '·', '✦', '→'
  const cp = value.codePointAt(0);
  if (cp && (cp === 0x2022 || cp === 0x00B7 || cp === 0x2500 || cp === 0x2502 || cp === 0x2726 || cp === 0x2192)) {
    return { valid: false, reason: 'Decorative punctuation/box characters cannot be used as emojis.' };
  }
  return {
    valid: true,
    type: 'unicode',
    value,
    customName: null,
    customId: null,
    animated: false
  };
}

function toComponentEmojiPayload(raw, client = null) {
  const parsed = validateEmojiInput(raw);
  if (!parsed.valid) {
    return { valid: false, reason: parsed.reason, payload: null };
  }
  if (parsed.type === 'unicode') {
    return { valid: true, type: 'unicode', payload: parsed.value };
  }
  // Custom emoji object shape required by Discord.js components
  if (client && client.emojis?.cache) {
    const found = client.emojis.cache.get(parsed.customId);
    if (!found) {
      // Bot may not have access to this custom emoji in any joined guild
      return {
        valid: true,
        accessible: false,
        type: 'custom',
        payload: { id: parsed.customId, name: parsed.customName, animated: parsed.animated },
        warning: `Custom emoji ${parsed.value} is not in AunXz's current guild emoji cache.`
      };
    }
    if (found.available === false) {
      return {
        valid: false,
        reason: `Custom emoji ${parsed.value} is currently unavailable on Discord.`,
        payload: null
      };
    }
  }
  return {
    valid: true,
    accessible: true,
    type: 'custom',
    payload: { id: parsed.customId, name: parsed.customName, animated: parsed.animated }
  };
}

function extractEmojisFromText(text) {
  if (typeof text !== 'string' || !text) return [];
  const results = [];
  COMBINED_EMOJI_RE.lastIndex = 0;
  let m;
  while ((m = COMBINED_EMOJI_RE.exec(text)) !== null) {
    const token = m[0];
    // Skip accidental matches on plain digits/symbols without FE0F/20E3
    if (/^[0-9#*]$/.test(token)) continue;
    results.push({
      raw: token,
      index: m.index,
      type: m[3] ? 'custom' : 'unicode',
      animated: m[1] === 'a',
      customName: m[2] || null,
      customId: m[3] || null
    });
  }
  return results;
}

/**
 * Lightweight JS lexer that tokenizes source code while distinguishing comments,
 * strings, template literals, and regexes so we never confuse comments/regexes with UI literals.
 */
function tokenizeJs(source) {
  const tokens = [];
  const len = source.length;
  let i = 0;
  let line = 1;

  const REGEX_PRECEDERS = new Set(['(', '[', '{', ',', ';', ':', '=', '!', '?', '&', '|', '^', '~', '+', '-', '*', '/', '%', '<', '>', 'return', 'throw', 'case', 'in', 'of', 'typeof', 'void', 'delete', 'await', 'yield', '=>']);

  function prevSignificant() {
    for (let k = tokens.length - 1; k >= 0; k--) {
      if (tokens[k].type !== 'comment') return tokens[k];
    }
    return null;
  }

  function readString(quote) {
    const startLine = line;
    const start = i;
    i++; // skip opening quote
    let val = '';
    while (i < len) {
      const ch = source[i];
      if (ch === '\\') {
        const next = source[i + 1] ?? '';
        if (next === 'n') val += '\n';
        else if (next === 'r') val += '\r';
        else if (next === 't') val += '\t';
        else if (next === 'u') {
          if (source[i + 2] === '{') {
            const end = source.indexOf('}', i + 3);
            if (end > i + 3) {
              const cp = parseInt(source.slice(i + 3, end), 16);
              if (!Number.isNaN(cp)) val += String.fromCodePoint(cp);
              i = end + 1;
              continue;
            }
          } else {
            const hex = source.slice(i + 2, i + 6);
            if (/^[0-9a-fA-F]{4}$/.test(hex)) {
              val += String.fromCharCode(parseInt(hex, 16));
              i += 6;
              continue;
            }
          }
          val += next;
        } else {
          if (next === '\n') line++;
          val += next;
        }
        i += 2;
        continue;
      }
      if (ch === '\n') line++;
      if (ch === quote) {
        i++;
        break;
      }
      val += ch;
      i++;
    }
    tokens.push({ type: 'string', value: val, raw: source.slice(start, i), line: startLine, start, end: i });
  }

  function readTemplatePart(isStart) {
    const startLine = line;
    const start = i;
    i++; // skip ` or }
    let val = '';
    let closed = false;
    while (i < len) {
      const ch = source[i];
      if (ch === '\\') {
        const next = source[i + 1] ?? '';
        if (next === 'n') val += '\n';
        else if (next === 'r') val += '\r';
        else if (next === 't') val += '\t';
        else if (next === 'u') {
          if (source[i + 2] === '{') {
            const end = source.indexOf('}', i + 3);
            if (end > i + 3) {
              const cp = parseInt(source.slice(i + 3, end), 16);
              if (!Number.isNaN(cp)) val += String.fromCodePoint(cp);
              i = end + 1;
              continue;
            }
          } else {
            const hex = source.slice(i + 2, i + 6);
            if (/^[0-9a-fA-F]{4}$/.test(hex)) {
              val += String.fromCharCode(parseInt(hex, 16));
              i += 6;
              continue;
            }
          }
          val += next;
        } else {
          if (next === '\n') line++;
          val += next;
        }
        i += 2;
        continue;
      }
      if (ch === '$' && source[i + 1] === '{') {
        i += 2;
        tokens.push({ type: 'template_chunk', value: val, raw: source.slice(start, i), line: startLine, isStart, hasExpr: true, start, end: i });
        return 'expr';
      }
      if (ch === '`') {
        i++;
        closed = true;
        break;
      }
      if (ch === '\n') line++;
      val += ch;
      i++;
    }
    tokens.push({ type: 'template_chunk', value: val, raw: source.slice(start, i), line: startLine, isStart, hasExpr: false, closed, start, end: i });
    return 'end';
  }

  const templateStack = [];

  while (i < len) {
    const ch = source[i];
    if (ch === '\n') {
      line++;
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    // Line comment
    if (ch === '/' && source[i + 1] === '/') {
      const start = i;
      while (i < len && source[i] !== '\n') i++;
      tokens.push({ type: 'comment', raw: source.slice(start, i), line });
      continue;
    }
    // Block comment
    if (ch === '/' && source[i + 1] === '*') {
      const startLine = line;
      const start = i;
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') line++;
        i++;
      }
      i += 2;
      tokens.push({ type: 'comment', raw: source.slice(start, i), line: startLine });
      continue;
    }
    // Strings
    if (ch === '\'' || ch === '"') {
      readString(ch);
      continue;
    }
    // Template literal start
    if (ch === '`') {
      const res = readTemplatePart(true);
      if (res === 'expr') templateStack.push(0); // brace depth inside ${...}
      continue;
    }
    // Track braces for template expressions
    if (templateStack.length > 0) {
      if (ch === '{') {
        templateStack[templateStack.length - 1]++;
        tokens.push({ type: 'punct', value: '{', line });
        i++;
        continue;
      }
      if (ch === '}') {
        if (templateStack[templateStack.length - 1] === 0) {
          templateStack.pop();
          const res = readTemplatePart(false);
          if (res === 'expr') templateStack.push(0);
          continue;
        }
        templateStack[templateStack.length - 1]--;
        tokens.push({ type: 'punct', value: '}', line });
        i++;
        continue;
      }
    }
    // Regex literal vs division
    if (ch === '/') {
      const prev = prevSignificant();
      const isRegex = !prev || (prev.type === 'punct' && REGEX_PRECEDERS.has(prev.value)) || (prev.type === 'ident' && REGEX_PRECEDERS.has(prev.value));
      if (isRegex) {
        const startLine = line;
        const start = i;
        i++;
        let inClass = false;
        while (i < len) {
          const c = source[i];
          if (c === '\\') {
            i += 2;
            continue;
          }
          if (c === '[') inClass = true;
          else if (c === ']') inClass = false;
          else if (c === '/' && !inClass) {
            i++;
            while (i < len && /[a-z]/i.test(source[i])) i++;
            break;
          } else if (c === '\n') {
            break;
          }
          i++;
        }
        tokens.push({ type: 'regex', raw: source.slice(start, i), line: startLine });
        continue;
      }
    }
    // Arrow =>
    if (ch === '=' && source[i + 1] === '>') {
      tokens.push({ type: 'punct', value: '=>', line });
      i += 2;
      continue;
    }
    // Identifiers / numbers
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      while (i < len && /[A-Za-z0-9_$]/.test(source[i])) i++;
      tokens.push({ type: 'ident', value: source.slice(start, i), line, start, end: i });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i;
      while (i < len && /[0-9a-fA-FxXoObBn._]/.test(source[i])) i++;
      tokens.push({ type: 'number', value: source.slice(start, i), line });
      continue;
    }
    tokens.push({ type: 'punct', value: ch, line });
    i++;
  }
  return tokens;
}

function classifyLocation(tokens, idx) {
  // Look backward up to ~30 tokens for method call / object property context
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  const enclosingCalls = [];
  const enclosingProps = [];

  for (let k = idx - 1; k >= Math.max(0, idx - 60); k--) {
    const t = tokens[k];
    if (t.type === 'comment') continue;
    if (t.type === 'punct') {
      if (t.value === ')') parenDepth++;
      else if (t.value === '(') {
        if (parenDepth > 0) parenDepth--;
        else {
          const fnTok = tokens[k - 1];
          if (fnTok && fnTok.type === 'ident') {
            enclosingCalls.push(fnTok.value);
          }
        }
      } else if (t.value === '}') braceDepth++;
      else if (t.value === '{') {
        if (braceDepth > 0) braceDepth--;
      } else if (t.value === ']') bracketDepth++;
      else if (t.value === '[') {
        if (bracketDepth > 0) bracketDepth--;
      } else if (t.value === ':' && parenDepth >= 0 && braceDepth === 0) {
        const keyTok = tokens[k - 1];
        if (keyTok && (keyTok.type === 'ident' || keyTok.type === 'string')) {
          enclosingProps.push(keyTok.value);
        }
      }
    }
  }

  const calls = enclosingCalls.join(' ').toLowerCase();
  const props = enclosingProps.join(' ').toLowerCase();

  // Direct check for Embed constructors and builders
  if (enclosingCalls.includes('setTitle') || enclosingCalls.includes('base') || enclosingCalls.includes('okEmbed') || enclosingCalls.includes('warnEmbed') || enclosingCalls.includes('errorEmbed') || enclosingCalls.includes('infoEmbed')) {
    const primary = enclosingCalls[0];
    if (primary === 'setDescription') return { locationType: 'embed_description', propertyPath: 'embed.description' };
    if (primary === 'setFooter') return { locationType: 'embed_footer', propertyPath: 'embed.footer' };
    if (primary === 'setAuthor') return { locationType: 'embed_title', propertyPath: 'embed.author.name' };
    if (primary === 'addFields') return { locationType: 'embed_field', propertyPath: 'embed.fields[]' };
    // Check if inside second argument of okEmbed(title, desc)
    if (['okEmbed', 'warnEmbed', 'errorEmbed', 'infoEmbed'].includes(primary)) {
      // Count commas at depth 0 between call '(' and idx
      let d = 0, commas = 0;
      for (let m = idx - 1; m >= Math.max(0, idx - 50); m--) {
        const tok = tokens[m];
        if (tok.value === ')' || tok.value === '}' || tok.value === ']') d++;
        else if (tok.value === '(' || tok.value === '{' || tok.value === '[') {
          if (d === 0) break;
          d--;
        } else if (tok.value === ',' && d === 0) commas++;
      }
      return commas === 0
        ? { locationType: 'embed_title', propertyPath: `${primary}.title` }
        : { locationType: 'embed_description', propertyPath: `${primary}.description` };
    }
    return { locationType: 'embed_title', propertyPath: 'embed.title' };
  }

  if (enclosingCalls.some(name => ['setStatus', 'setTopic'].includes(name))) {
    const call = enclosingCalls.find(name => ['setStatus', 'setTopic'].includes(name));
    return { locationType: 'channel_status', propertyPath: `channel.${call}` };
  }
  if ((enclosingProps.includes('status') || enclosingProps.includes('topic')) && (calls.includes('channel') || calls.includes('voice'))) {
    return { locationType: 'channel_status', propertyPath: 'channel.status/topic' };
  }
  if (enclosingCalls.includes('setName') && (calls.includes('channel') || calls.includes('voice') || calls.includes('guildchannel'))) {
    return { locationType: 'channel_status', propertyPath: 'channel.name' };
  }

  if (enclosingCalls.includes('setDescription')) return { locationType: 'embed_description', propertyPath: 'embed.description' };
  if (enclosingCalls.includes('setFooter') || enclosingProps.includes('footer')) return { locationType: 'embed_footer', propertyPath: 'embed.footer' };
  if (enclosingCalls.includes('addFields')) return { locationType: 'embed_field', propertyPath: 'embed.fields[]' };
  if (enclosingCalls.includes('setAuthor')) return { locationType: 'embed_title', propertyPath: 'embed.author.name' };

  if (enclosingCalls.includes('TextDisplayBuilder') || enclosingCalls.includes('noticeContainer') || enclosingCalls.includes('buildContainer') || enclosingCalls.includes('section') || props.includes('texts')) {
    return { locationType: 'components_v2', propertyPath: 'v2.textDisplay' };
  }

  if (enclosingCalls.includes('addOptions') || enclosingCalls.includes('setPlaceholder') || enclosingCalls.includes('StringSelectMenuBuilder')) {
    if (enclosingProps.includes('emoji')) return { locationType: 'select_option', propertyPath: 'select.options[].emoji' };
    if (enclosingProps.includes('description')) return { locationType: 'select_option', propertyPath: 'select.options[].description' };
    if (enclosingCalls.includes('setPlaceholder')) return { locationType: 'select_option', propertyPath: 'select.placeholder' };
    return { locationType: 'select_option', propertyPath: 'select.options[].label' };
  }

  if (enclosingCalls.includes('ButtonBuilder') || enclosingCalls.includes('setEmoji') || enclosingCalls.includes('setLabel')) {
    if (enclosingCalls.includes('setEmoji') || enclosingProps.includes('emoji')) return { locationType: 'button', propertyPath: 'button.emoji' };
    if (enclosingCalls.includes('setLabel') || enclosingProps.includes('label')) return { locationType: 'button', propertyPath: 'button.label' };
    return { locationType: 'button', propertyPath: 'button' };
  }

  if (enclosingCalls.includes('ModalBuilder') || enclosingCalls.includes('TextInputBuilder') || enclosingCalls.includes('buildTextModal') || enclosingCalls.includes('setTitle') && calls.includes('modal')) {
    return { locationType: 'modal', propertyPath: 'modal' };
  }

  if (enclosingCalls.includes('setContent') && calls.includes('textdisplay')) {
    return { locationType: 'components_v2', propertyPath: 'v2.textDisplay' };
  }

  if (enclosingProps.includes('content') || enclosingCalls.includes('send') || enclosingCalls.includes('reply') || enclosingCalls.includes('editReply') || enclosingCalls.includes('followUp')) {
    return { locationType: 'message_content', propertyPath: 'message.content' };
  }

  if (enclosingProps.includes('title')) return { locationType: 'embed_title', propertyPath: 'embed.title' };
  if (enclosingProps.includes('description')) return { locationType: 'embed_description', propertyPath: 'embed.description' };
  if (enclosingProps.includes('name') || enclosingProps.includes('value')) return { locationType: 'embed_field', propertyPath: 'embed.fields[]' };
  if (enclosingProps.includes('emoji')) return { locationType: 'button', propertyPath: 'component.emoji' };
  if (enclosingProps.includes('label')) return { locationType: 'button', propertyPath: 'component.label' };

  return { locationType: 'other', propertyPath: enclosingCalls[0] || enclosingProps[0] || 'literal' };
}

function isIgnoredNonUiContext(tokens, idx, rawValue) {
  // Skip DEFAULT_EMOJIS / EMOJI_REGISTRY definitions, regex/sanitizer checks, and pure test/comment patterns
  const lookback = tokens.slice(Math.max(0, idx - 12), idx).map(t => t.value || '').join(' ');
  if (/DEFAULT_EMOJIS|EMOJI_CATALOG|EMOJI_ALIASES|IGNORED_LITERALS|validateEmojiInput/.test(lookback)) return true;
  // Skip standalone emoji validation / example placeholders in modal placeholders
  const prevProp = tokens[idx - 1]?.value === ':' ? tokens[idx - 2]?.value : null;
  if (prevProp === 'emoji' && lookback.includes('Placeholder')) return false;
  // Skip bare Unicode variation selector or zero-width joiner artifacts
  if (!rawValue || /^[\uFE0E\uFE0F\u200D]+$/.test(rawValue)) return true;
  return false;
}

function scanSourceText(source, fileLabel) {
  const tokens = tokenizeJs(source);
  const literalFindings = [];
  const keyLookupFindings = [];

  let currentModule = fileLabel;
  let currentCommand = null;
  let currentFunc = null;
  let inRegistryTable = false;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'comment') continue;

    // Detect __modules["name"] = function
    if (t.type === 'ident' && t.value === '__modules' && tokens[i + 1]?.value === '[' && tokens[i + 2]?.type === 'string') {
      currentModule = tokens[i + 2].value;
      currentCommand = null;
      currentFunc = null;
      inRegistryTable = false;
    }

    // Skip DEFAULT_EMOJIS / BUILTIN_EMOJI_DEFS object literal blocks so registry defaults don't count as hard-coded UI usages
    if (t.type === 'ident' && (t.value === 'DEFAULT_EMOJIS' || t.value === 'BUILTIN_EMOJI_DEFS') && tokens[i + 1]?.value === '=') {
      inRegistryTable = true;
      continue;
    }
    if (inRegistryTable && t.type === 'punct' && t.value === ';') {
      inRegistryTable = false;
      continue;
    }
    if (inRegistryTable) continue;

    // Track slash command definition: new SlashCommandBuilder().setName('x') or S('x', ...)
    if (t.type === 'ident' && t.value === 'SlashCommandBuilder') {
      for (let k = i + 1; k < Math.min(tokens.length, i + 15); k++) {
        if (tokens[k].type === 'ident' && tokens[k].value === 'setName' && tokens[k + 1]?.value === '(' && tokens[k + 2]?.type === 'string') {
          currentCommand = `/${tokens[k + 2].value}`;
          break;
        }
      }
    }
    if (t.type === 'ident' && t.value === 'S' && tokens[i + 1]?.value === '(' && tokens[i + 2]?.type === 'string') {
      currentCommand = `/${tokens[i + 2].value}`;
    }

    // Track function declarations for readable owner labels
    if (t.type === 'ident' && t.value === 'function' && tokens[i + 1]?.type === 'ident') {
      currentFunc = tokens[i + 1].value;
    }

    // Track registry key lookups: emoji('KEY'), ui.emoji('KEY'), ui.componentEmoji('KEY'), emojiFn('KEY'), em('KEY')
    if (t.type === 'ident' && (t.value === 'emoji' || t.value === 'componentEmoji' || t.value === 'emojiFn' || t.value === 'em') && tokens[i + 1]?.value === '(' && tokens[i + 2]?.type === 'string') {
      const key = tokens[i + 2].value;
      const loc = classifyLocation(tokens, i + 2);
      const ownerLabel = currentCommand || (currentFunc ? `${currentModule}:${currentFunc}` : currentModule);
      keyLookupFindings.push({
        key,
        file: fileLabel,
        module: currentModule,
        ownerLabel,
        line: t.line,
        locationType: loc.locationType,
        propertyPath: loc.propertyPath
      });
      continue;
    }

    if (t.type === 'string' || t.type === 'template_chunk') {
      const emojis = extractEmojisFromText(t.value);
      if (!emojis.length) continue;
      if (isIgnoredNonUiContext(tokens, i, t.value)) continue;
      const loc = classifyLocation(tokens, i);
      const ownerLabel = currentCommand || (currentFunc ? `${currentModule}:${currentFunc}` : currentModule);
      for (const em of emojis) {
        literalFindings.push({
          raw: em.raw,
          type: em.type,
          animated: em.animated,
          customName: em.customName,
          customId: em.customId,
          file: fileLabel,
          module: currentModule,
          ownerLabel,
          line: t.line,
          locationType: loc.locationType,
          propertyPath: loc.propertyPath,
          snippet: t.value.replace(/\s+/g, ' ').slice(0, 90)
        });
      }
    }
  }

  return { literalFindings, keyLookupFindings };
}

function scanRepository(rootDir) {
  const targets = [];
  const pushIfExists = (rel) => {
    const abs = path.join(rootDir, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      targets.push({ rel, abs });
    }
  };

  pushIfExists('index.js');
  const libDir = path.join(rootDir, 'lib');
  if (fs.existsSync(libDir)) {
    for (const f of fs.readdirSync(libDir).sort()) {
      if (f.endsWith('.js') && f !== 'emojiScanner.js' && f !== 'emojiRegistry.js') {
        pushIfExists(path.join('lib', f));
      }
    }
  }
  // Also scan standalone modules that are not duplicates of index.js bundled sections
  for (const standalone of ['advancedLogging.js', 'nexora.js', 'template.js', 'embedsystem.js']) {
    pushIfExists(standalone);
  }

  const allLiterals = [];
  const allLookups = [];
  const seenModuleSources = new Set();

  for (const t of targets) {
    const src = fs.readFileSync(t.abs, 'utf8');
    // Avoid double-counting standalone files if they match the bundled module name already scanned in index.js
    if (t.rel === 'index.js') {
      const { literalFindings, keyLookupFindings } = scanSourceText(src, t.rel);
      for (const f of literalFindings) seenModuleSources.add(f.module);
      for (const f of keyLookupFindings) seenModuleSources.add(f.module);
      allLiterals.push(...literalFindings);
      allLookups.push(...keyLookupFindings);
    } else {
      const modAlias = t.rel === 'advancedLogging.js' ? 'logging.js' : t.rel;
      if (seenModuleSources.has(modAlias)) continue;
      const { literalFindings, keyLookupFindings } = scanSourceText(src, t.rel);
      allLiterals.push(...literalFindings);
      allLookups.push(...keyLookupFindings);
    }
  }

  return {
    scannedFiles: targets.map(t => t.rel),
    literalFindings: allLiterals,
    keyLookupFindings: allLookups
  };
}

module.exports = {
  LOCATION_TYPES,
  LOCATION_LABELS,
  validateEmojiInput,
  toComponentEmojiPayload,
  extractEmojisFromText,
  tokenizeJs,
  scanSourceText,
  scanRepository
};
