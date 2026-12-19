/* Tests for lib/db.js with a stand-in for the Postgres pool: when the schema
   runs, when it must not, and that no query can hang.

   Run: node test/db.test.mjs
*/

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { SCHEMA } from '../lib/schema.js';

process.env.DATABASE_URL = 'postgres://test/test';

let passed = 0, failed = 0, copy = 0;
async function test(name, fn) {
  try { await fn(); console.log('  ok   ' + name); passed++; }
  catch (e) { console.log('  FAIL ' + name + '\n       ' + e.message); failed++; }
}

/* A fresh lib/db.js (its own "already checked" state) on a fake pool. */
async function freshDb({ missing = [0], failOn = null } = {}) {
  const log = [], released = [], answers = missing.slice();
  let options;
  const run = async (sql) => {
    log.push(sql);
    if (failOn && sql.includes(failOn)) throw new Error('boom');
    if (/AS missing/.test(sql)) {
      const m = answers.length > 1 ? answers.shift() : answers[0];
      if (m instanceof Error) throw m;
      return { rows: [{ missing: String(m) }] };
    }
    return { rows: [] };
  };
  pg.Pool = class {
    constructor(o) { options = o; }
    on() {}
    query(sql) { return run(sql); }
    async connect() { return { query: run, release: (e) => released.push(e) }; }
  };
  const db = await import('../lib/db.js?copy=' + (++copy));
  return { db, log, released, options: () => options };
}

console.log('\nlib/db.js');

await test('a database that is up to date is never sent the schema', async () => {
  const { db, log } = await freshDb();
  await db.query('SELECT 1');
  await db.query('SELECT 2');
  assert.equal(log.length, 3);                       // one check, two queries
  assert.ok(!log.some((s) => /ALTER TABLE|CREATE TABLE|DROP INDEX|BEGIN/.test(s)));
});

await test('requests arriving together share one check', async () => {
  const { db, log } = await freshDb();
  await Promise.all([1, 2, 3, 4, 5].map((n) => db.query('SELECT ' + n)));
  assert.equal(log.filter((s) => /AS missing/.test(s)).length, 1);
});

await test('a database missing something gets the whole schema, in one transaction', async () => {
  const { db, log, released } = await freshDb({ missing: [2] });
  await db.query('SELECT 1');
  assert.deepEqual(log.slice(1), ['BEGIN', "SET LOCAL lock_timeout = '5s'", SCHEMA, 'COMMIT', 'SELECT 1']);
  assert.deepEqual(released, [undefined]);
});

await test('if the schema fails, the connection is thrown away and the error reported', async () => {
  const { db, log, released } = await freshDb({ missing: [1], failOn: 'CREATE TABLE IF NOT EXISTS players' });
  await assert.rejects(db.query('SELECT 1'), /boom/);
  assert.ok(released[0] instanceof Error);
  assert.ok(!log.includes('COMMIT'));
});

await test('a failed check is tried again on the next request', async () => {
  const { db } = await freshDb({ missing: [new Error('down'), 0] });
  await assert.rejects(db.query('SELECT 1'), /down/);
  await db.query('SELECT 1');
});

await test('every query has a time limit, well under the function limit', async () => {
  const { db, options } = await freshDb();
  await db.query('SELECT 1');
  const max = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')).functions['api/*.js'].maxDuration;
  assert.ok(options().query_timeout > 0);
  // Worst sign-up: the rate limit check times out, then the save does.
  assert.ok((options().query_timeout * 2 + options().connectionTimeoutMillis) / 1000 < max);
});

await test('the check covers everything the schema creates', async () => {
  const { db } = await freshDb();
  const { tables, columns, indexes } = db.schemaParts(SCHEMA);
  const count = (re) => (SCHEMA.match(re) || []).length;
  assert.equal(tables.length, count(/CREATE TABLE/g));
  assert.equal(columns.length, count(/ADD COLUMN/g));
  assert.equal(indexes.length, count(/CREATE (UNIQUE )?INDEX/g));
  assert.ok(columns.includes('players.card_delivered_at'));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
