'use strict';

const SORT_CONFIG = {
  membership: {
    title: 'SORT MEMBERSHIPS',
    description: 'Choose how user memberships should be ordered.',
    options: [
      ['az', 'A–Z', 'Username ascending'],
      ['za', 'Z–A', 'Username descending'],
      ['custom', 'Custom order', 'Owner-managed saved order'],
      ['newest', 'Newest first', 'Recently granted or updated memberships'],
      ['oldest', 'Oldest first', 'Earliest membership start date'],
      ['expiring_soon', 'Expiring soon', 'Nearest expiry first'],
      ['expiring_later', 'Expiring later', 'Furthest expiry first'],
      ['expired_first', 'Expired first', 'Expired memberships before active ones'],
      ['active_first', 'Active first', 'Active memberships before expired ones'],
      ['lifetime_first', 'Lifetime first', 'Lifetime plans before dated plans'],
      ['most_servers', 'Most servers', 'Users who own the most AunXz servers'],
      ['fewest_servers', 'Fewest servers', 'Users who own the fewest AunXz servers'],
      ['premium_first', 'Premium plan first', 'Premium, Supporter, Partner'],
      ['supporter_first', 'Supporter plan first', 'Supporter, Premium, Partner'],
      ['partner_first', 'Partner plan first', 'Partner, Premium, Supporter'],
      ['recently_updated', 'Recently updated', 'Most recently changed membership records']
    ]
  },
  blacklist: {
    title: 'SORT BLACKLIST',
    description: 'Choose how globally restricted users should be ordered.',
    options: [
      ['az', 'A–Z', 'Username ascending'],
      ['za', 'Z–A', 'Username descending'],
      ['custom', 'Custom order', 'Owner-managed saved order'],
      ['newest', 'Newest first', 'Most recently blacklisted'],
      ['oldest', 'Oldest first', 'Earliest blacklist case'],
      ['most_servers', 'Most affected servers', 'Users who own the most AunXz servers'],
      ['least_servers', 'Least affected servers', 'Users who own the fewest AunXz servers'],
      ['reason_first', 'Reason provided first', 'Entries with a specific reason first'],
      ['no_reason_first', 'No reason first', 'Entries without a custom reason first'],
      ['recently_updated', 'Recently updated', 'Most recently edited blacklist entries'],
      ['case_az', 'Case ID A–Z', 'Blacklist case identifier ascending'],
      ['case_za', 'Case ID Z–A', 'Blacklist case identifier descending']
    ]
  },
  servers: {
    title: 'SORT SERVERS',
    description: 'Server activity uses recorded command usage. Alive means at least one recorded command in the last 30 days.',
    options: [
      ['az', 'A–Z', 'Server name ascending'],
      ['za', 'Z–A', 'Server name descending'],
      ['custom', 'Custom order', 'Owner-managed saved order'],
      ['popular_first', 'Popular first', 'Largest member count first'],
      ['popular_last', 'Popular last', 'Smallest member count first'],
      ['most_commands', 'Most commands used first', 'Highest recorded bot command usage'],
      ['least_commands', 'Lowest commands used first', 'Lowest recorded bot command usage'],
      ['dead_first', 'Dead servers first', 'No recorded command use in the last 30 days'],
      ['alive_first', 'Alive servers first', 'At least one recorded command in the last 30 days'],
      ['oldest', 'Oldest server first', 'Earliest server creation date'],
      ['newest', 'Newest server first', 'Latest server creation date'],
      ['oldest_joined', 'Joined earliest first', 'AunXz joined the server earliest'],
      ['newest_joined', 'Joined latest first', 'AunXz joined the server most recently'],
      ['owner_az', 'Owner A–Z', 'Server owner username ascending'],
      ['owner_za', 'Owner Z–A', 'Server owner username descending'],
      ['most_boosts', 'Most boosts first', 'Highest server boost count'],
      ['least_boosts', 'Lowest boosts first', 'Lowest server boost count']
    ]
  },
  emoji: {
    title: 'SORT EMOJI REGISTRY',
    description: 'Choose how registered emoji keys and their usage records should be ordered.',
    options: [
      ['az', 'A–Z', 'Registry key ascending'],
      ['za', 'Z–A', 'Registry key descending'],
      ['custom', 'Custom order', 'Owner-managed saved order'],
      ['most_used', 'Most used first', 'Static occurrences plus runtime uses'],
      ['least_used', 'Least used first', 'Lowest total recorded usage'],
      ['most_static', 'Most source uses first', 'Highest source-code occurrence count'],
      ['least_static', 'Lowest source uses first', 'Lowest source-code occurrence count'],
      ['most_runtime', 'Most live uses first', 'Highest runtime use count'],
      ['least_runtime', 'Lowest live uses first', 'Lowest runtime use count'],
      ['most_locations', 'Most locations first', 'Largest number of indexed source locations'],
      ['least_locations', 'Fewest locations first', 'Smallest number of indexed source locations'],
      ['recently_modified', 'Recently modified', 'Latest emoji override first'],
      ['oldest_modified', 'Oldest modified', 'Earliest emoji override first'],
      ['custom_first', 'Custom emoji first', 'Custom Discord emojis before Unicode'],
      ['unicode_first', 'Unicode first', 'Unicode emojis before custom emojis'],
      ['modified', 'Modified only', 'Show only emoji keys with an override']
    ]
  }
};

function ensureCustomOrderSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS owner_list_custom_order (
      domain TEXT NOT NULL,
      itemId TEXT NOT NULL,
      position INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,
      PRIMARY KEY (domain, itemId)
    );
    CREATE INDEX IF NOT EXISTS idx_owner_list_custom_order
      ON owner_list_custom_order(domain, position);
  `);
}

function customOrderMap(db, domain) {
  ensureCustomOrderSchema(db);
  const rows = db.prepare('SELECT itemId, position FROM owner_list_custom_order WHERE domain=?').all(domain);
  return new Map(rows.map(row => [String(row.itemId), Number(row.position)]));
}

function applyCustomOrder(db, domain, rows, idOf, fallbackCompare) {
  const positions = customOrderMap(db, domain);
  return [...rows].sort((a, b) => {
    const aid = String(idOf(a));
    const bid = String(idOf(b));
    const ap = positions.has(aid) ? positions.get(aid) : Number.MAX_SAFE_INTEGER;
    const bp = positions.has(bid) ? positions.get(bid) : Number.MAX_SAFE_INTEGER;
    if (ap !== bp) return ap - bp;
    if (ap !== Number.MAX_SAFE_INTEGER) return fallbackCompare ? fallbackCompare(a, b) : aid.localeCompare(bid);
    return fallbackCompare ? fallbackCompare(a, b) : aid.localeCompare(bid);
  });
}

function moveCustomOrder(db, domain, itemId, direction, orderedIds) {
  ensureCustomOrderSchema(db);
  const ids = [...new Set((orderedIds || []).map(x => String(x)))];
  const id = String(itemId);
  if (!ids.includes(id)) throw new Error('That item is not present in the current list.');

  const now = Date.now();
  const select = db.prepare('SELECT position FROM owner_list_custom_order WHERE domain=? AND itemId=?');
  const insert = db.prepare('INSERT OR IGNORE INTO owner_list_custom_order(domain,itemId,position,updatedAt) VALUES(?,?,?,?)');
  const update = db.prepare('UPDATE owner_list_custom_order SET position=?, updatedAt=? WHERE domain=? AND itemId=?');
  const ordered = ids.map(itemId => ({ itemId, position: select.get(domain, itemId)?.position }));
  let next = ordered.reduce((max, row) => row.position === undefined ? max : Math.max(max, Number(row.position)), -1) + 10;
  for (const row of ordered) {
    if (row.position === undefined) {
      insert.run(domain, row.itemId, next, now);
      row.position = next;
      next += 10;
    }
  }

  const index = ids.indexOf(id);
  const targetIndex = direction === 'up' ? index - 1 : index + 1;
  if (targetIndex < 0 || targetIndex >= ids.length) return false;
  const current = ordered[index].position;
  const target = ordered[targetIndex].position;
  update.run(target, now, domain, id);
  update.run(current, now, domain, ids[targetIndex]);
  return true;
}

function buildSortFormPayload({ domain, session, prefix }) {
  const v2ui = require('./v2ui');
  const config = SORT_CONFIG[domain];
  if (!config) throw new Error(`Unknown sort domain: ${domain}`);
  const current = session.sort || config.options[0][0];
  const selected = session.pendingSort || null;
  const select = new v2ui.StringSelectMenuBuilder()
    .setCustomId(`${prefix}:sortselect:${session.token}`)
    .setPlaceholder('Select a sort type…')
    .addOptions(config.options.map(([value, label, description]) => ({
      label: label.slice(0, 100),
      value,
      description: description.slice(0, 100),
      ...(value === selected ? { default: true } : {})
    })));
  const blocks = [
    { type: 'text', content: `## ${config.title}\n${config.description}\n-# Current sort: **${config.options.find(x => x[0] === current)?.[1] || current}**\n-# Selected: **${config.options.find(x => x[0] === selected)?.[1] || 'Nothing selected'}**` },
    { type: 'separator', divider: true },
    { type: 'row', row: new v2ui.ActionRowBuilder().addComponents(select) },
    { type: 'row', row: new v2ui.ActionRowBuilder().addComponents(
      new v2ui.ButtonBuilder().setCustomId(`${prefix}:sort:${session.token}:apply`).setLabel('Apply Sort').setStyle(v2ui.ButtonStyle.Primary).setDisabled(!selected),
      new v2ui.ButtonBuilder().setCustomId(`${prefix}:sort:${session.token}:cancel`).setLabel('Cancel').setStyle(v2ui.ButtonStyle.Secondary)
    ) }
  ];
  return v2ui.v2Payload({ container: v2ui.buildContainer({ accentColor: v2ui.DEFAULT_COLORS.info, blocks }), ephemeral: true });
}

function sortLabel(domain, value) {
  return SORT_CONFIG[domain]?.options.find(option => option[0] === value)?.[1] || String(value || 'default');
}

module.exports = {
  SORT_CONFIG,
  ensureCustomOrderSchema,
  customOrderMap,
  applyCustomOrder,
  moveCustomOrder,
  buildSortFormPayload,
  sortLabel
};
