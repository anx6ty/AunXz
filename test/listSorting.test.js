'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const sorting = require('../lib/listSorting');

function createDb() {
  const raw = new DatabaseSync(':memory:');
  return {
    exec(sql) { return raw.exec(sql); },
    prepare(sql) {
      const stmt = raw.prepare(sql);
      return {
        get(...args) { return stmt.get(...args); },
        all(...args) { return stmt.all(...args); },
        run(...args) { return stmt.run(...args); }
      };
    },
    close() { raw.close(); }
  };
}

test('each owner list has its own documented sort catalog', () => {
  for (const domain of ['membership', 'blacklist', 'servers', 'emoji']) {
    assert.ok(sorting.SORT_CONFIG[domain].options.length >= 10);
    assert.ok(sorting.SORT_CONFIG[domain].options.some(option => option[0] === 'custom'));
  }
  assert.ok(sorting.SORT_CONFIG.servers.options.some(option => option[0] === 'most_commands'));
  assert.ok(sorting.SORT_CONFIG.servers.options.some(option => option[0] === 'dead_first'));
  assert.ok(!sorting.SORT_CONFIG.emoji.options.some(option => option[0] === 'dead_first'));
});

test('custom order is stored persistently and can move entries up or down', () => {
  const db = createDb();
  try {
    const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const compare = (a, b) => a.id.localeCompare(b.id);
    assert.deepEqual(sorting.applyCustomOrder(db, 'servers', rows, row => row.id, compare).map(row => row.id), ['a', 'b', 'c']);
    assert.equal(sorting.moveCustomOrder(db, 'servers', 'a', 'down', ['a', 'b', 'c']), true);
    assert.deepEqual(sorting.applyCustomOrder(db, 'servers', rows, row => row.id, compare).map(row => row.id), ['b', 'a', 'c']);
    assert.equal(sorting.moveCustomOrder(db, 'servers', 'c', 'down', ['b', 'a', 'c']), false);
  } finally {
    db.close();
  }
});
