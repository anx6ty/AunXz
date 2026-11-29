'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { DatabaseSync } = require('node:sqlite');

// The membership service data methods do not need Discord builders. Stub only its
// UI dependency so these database tests remain runnable without loading Discord.
const originalLoad = Module._load;
const membershipModulePath = require.resolve('../lib/membership');
Module._load = function(request, parent, isMain) {
  if (request === './v2ui' && parent?.filename === membershipModulePath) return {};
  return originalLoad.call(this, request, parent, isMain);
};
const { MembershipService, DEFAULT_PLANS, parseDateInput } = require('../lib/membership');
Module._load = originalLoad;

function createDb() {
  const raw = new DatabaseSync(':memory:');
  return {
    raw,
    exec(sql) { return raw.exec(sql); },
    prepare(sql) {
      const statement = raw.prepare(sql);
      return {
        get(...args) { return statement.get(...args); },
        all(...args) { return statement.all(...args); },
        run(...args) { return statement.run(...args); }
      };
    },
    transaction(fn) {
      return (...args) => {
        raw.exec('BEGIN');
        try {
          const result = fn(...args);
          raw.exec('COMMIT');
          return result;
        } catch (error) {
          raw.exec('ROLLBACK');
          throw error;
        }
      };
    },
    close() { raw.close(); }
  };
}

const OWNER_ID = '223456789012345678';
const USER_ID = '123456789012345678';

test('user memberships support the three plans, expiry changes, DM history, and removal', () => {
  const db = createDb();
  try {
    const service = new MembershipService(db);
    assert.deepEqual(service.getConfiguredPlans(), ['Premium', 'Supporter', 'Partner']);
    assert.deepEqual(DEFAULT_PLANS, ['Premium', 'Supporter', 'Partner']);

    let row = service.addMembership({ userId: USER_ID, username: 'sample-user', plan: 'Premium', duration: '30d', actorId: OWNER_ID });
    assert.equal(row.status, 'active');
    assert.equal(row.addedBy, OWNER_ID);

    row = service.changePlan({ userId: USER_ID, plan: 'Supporter', actorId: OWNER_ID });
    assert.equal(row.plan, 'Supporter');

    const expiry = Date.now() + 90 * 86_400_000;
    row = service.changeExpiry({ userId: USER_ID, expiresAt: expiry, actorId: OWNER_ID });
    assert.equal(row.expiresAt, expiry);

    service.recordDM({ userId: USER_ID, actorId: OWNER_ID, sent: true, details: 'Membership information sent.' });
    const history = service.getHistory(USER_ID, 20);
    assert.equal(history[0].action, 'dm_sent');
    assert.ok(history.some(item => item.action === 'plan_changed'));
    assert.ok(history.some(item => item.action === 'time_changed'));

    row = service.removeMembership({ userId: USER_ID, actorId: OWNER_ID });
    assert.equal(row.status, 'removed');
    assert.equal(service.getHistory(USER_ID, 20)[0].action, 'removed');
  } finally {
    db.close();
  }
});

test('membership plan and date validation reject invalid values', () => {
  const db = createDb();
  try {
    const service = new MembershipService(db);
    assert.throws(() => service.validatePlan('Free'), /Choose one of these plans/);
    assert.throws(() => parseDateInput('31-02-30'), /calendar date does not exist/);
    assert.throws(() => service.addMembership({ userId: USER_ID, plan: 'Free', duration: '30d' }), /Choose one of these plans/);
  } finally {
    db.close();
  }
});

test('legacy server memberships migrate to the server owner once and preserve source rows', async () => {
  const db = createDb();
  try {
    db.exec(`CREATE TABLE memberships (
      guildId TEXT PRIMARY KEY,
      plan TEXT NOT NULL DEFAULT '30 Days',
      durationDays INTEGER NOT NULL DEFAULT 30,
      createdAt INTEGER NOT NULL,
      expiresAt INTEGER NOT NULL,
      note TEXT NOT NULL DEFAULT ''
    )`);
    const createdAt = Date.now();
    db.prepare('INSERT INTO memberships (guildId, plan, durationDays, createdAt, expiresAt, note) VALUES (?, ?, ?, ?, ?, ?)')
      .run('333456789012345678', '30 Days', 30, createdAt, createdAt + 30 * 86_400_000, 'legacy-note');

    const guild = { id: '333456789012345678', ownerId: USER_ID, name: 'Legacy Server' };
    const client = {
      guilds: { cache: new Map([[guild.id, guild]]) },
      users: { cache: new Map() }
    };
    const service = new MembershipService(db);

    const first = await service.migrateLegacyGuildMemberships(client);
    const second = await service.migrateLegacyGuildMemberships(client);
    const row = service.getMembershipByUserId(USER_ID);

    assert.equal(first.migrated, 1);
    assert.equal(second.alreadyProcessed, 1);
    assert.equal(row.plan, 'Premium');
    assert.equal(service.getHistory(USER_ID, 20).length, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memberships').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM legacy_membership_migrations').get().n, 1);
  } finally {
    db.close();
  }
});

test('membership lists support system-specific sorts and persistent custom ordering', () => {
  const db = createDb();
  try {
    const service = new MembershipService(db);
    service.addMembership({ userId: '123456789012345678', username: 'Alpha', plan: 'Premium', duration: '30d', actorId: OWNER_ID });
    service.addMembership({ userId: '223456789012345679', username: 'Bravo', plan: 'Supporter', duration: '7d', actorId: OWNER_ID });
    service.addMembership({ userId: '323456789012345670', username: 'Charlie', plan: 'Partner', duration: '1y', actorId: OWNER_ID });

    assert.deepEqual(service.listMemberships({ sort: 'az' }).items.map(row => row.username), ['Alpha', 'Bravo', 'Charlie']);
    assert.deepEqual(service.listMemberships({ sort: 'za' }).items.map(row => row.username), ['Charlie', 'Bravo', 'Alpha']);
    assert.deepEqual(service.listMemberships({ sort: 'premium_first' }).items.map(row => row.plan), ['Premium', 'Supporter', 'Partner']);

    service.moveMembershipCustomOrder('123456789012345678', 'down');
    assert.deepEqual(service.listMemberships({ sort: 'custom' }).items.map(row => row.username), ['Bravo', 'Alpha', 'Charlie']);
  } finally {
    db.close();
  }
});
