/* Postgres connection and one-time schema setup.

   Works with any Postgres: Neon, Supabase, or a plain server. Vercel's Neon
   integration sets DATABASE_URL by itself; POSTGRES_URL is accepted too, since
   some integrations set that name instead. */

import pg from 'pg';
import { SCHEMA } from './schema.js';

const CONNECTION = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';

/* No query may hang (outage of 2026-12-17/18: the database ran out of memory
   and every request waited the full 300 seconds). Set here and not as a
   Postgres statement_timeout, which Neon's pooled address ignores. */
const QUERY_TIMEOUT_MS = 10_000;

let pool = null;
let schemaReady = null;

export function isConfigured() {
  return Boolean(CONNECTION);
}

function getPool() {
  if (!CONNECTION) throw new Error('No DATABASE_URL is set on this project.');
  if (!pool) {
    pool = new pg.Pool({
      connectionString: CONNECTION,
      // Verify the server's certificate chain. Checked against Neon: it
      // presents a chain Node trusts, so there is no reason to skip this.
      ssl: true,
      max: 3,                       // serverless: many instances, few each
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 8_000,
      query_timeout: QUERY_TIMEOUT_MS,
    });
    pool.on('error', () => { /* a dropped idle client must not kill the process */ });
  }
  return pool;
}

/* Every table, column and index lib/schema.js creates, read from the text
   itself so the list can never fall behind it. */
export function schemaParts(sql) {
  const tables = [], columns = [], indexes = [];
  for (const m of sql.matchAll(/^CREATE TABLE IF NOT EXISTS (\w+)/gm)) tables.push(m[1]);
  for (const m of sql.matchAll(/^ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+)/gm)) columns.push(m[1] + '.' + m[2]);
  for (const m of sql.matchAll(/^CREATE (?:UNIQUE )?INDEX IF NOT EXISTS (\w+)/gm)) indexes.push(m[1]);
  return { tables, columns, indexes };
}

// Reads the catalog only: takes no lock on the league's tables.
const MISSING = `
  SELECT (SELECT count(*) FROM unnest($1::text[]) AS r(name) WHERE to_regclass(r.name) IS NULL)
       + (SELECT count(*) FROM unnest($2::text[]) AS c(name)
           WHERE NOT EXISTS (
             SELECT 1 FROM pg_attribute a
              WHERE a.attrelid = to_regclass(split_part(c.name, '.', 1))
                AND a.attname = split_part(c.name, '.', 2)
                AND NOT a.attisdropped)) AS missing`;

/* Applies the schema only when something in it is missing. It used to run on
   every new instance, and although each statement is IF NOT EXISTS, ALTER
   TABLE still locks the whole players table. A roster page asking for hundreds
   of photos starts many instances at once, and they queued behind each other. */
async function applySchema() {
  const { tables, columns, indexes } = schemaParts(SCHEMA);
  const { rows } = await getPool().query(MISSING, [tables.concat(indexes), columns]);
  if (Number(rows[0].missing) === 0) return;

  const client = await getPool().connect();
  let failed;
  try {
    await client.query('BEGIN');
    // Give up rather than hold everybody else in line.
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query(SCHEMA);
    await client.query('COMMIT');
  } catch (err) {
    failed = err;
    throw err;
  } finally {
    client.release(failed);          // a failed connection is closed, not reused
  }
}

/* Checked once per warm instance. */
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = applySchema().catch((err) => {
      schemaReady = null;            // let the next request try again
      throw err;
    });
  }
  return schemaReady;
}

export async function query(text, params) {
  await ensureSchema();
  return getPool().query(text, params);
}
