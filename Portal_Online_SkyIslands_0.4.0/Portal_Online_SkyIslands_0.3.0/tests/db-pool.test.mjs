import test from 'node:test';
import assert from 'node:assert/strict';
import { configurePortalClient, createPortalPool, ensurePortalDbSchema } from '../server/db-pool.js';

async function withDatabaseEnv(values, run) {
  const keys = ['DATABASE_URL', 'PORTAL_DB_SCHEMA'];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) {
    if (Object.hasOwn(values, key)) process.env[key] = values[key];
    else delete process.env[key];
  }
  try {
    return await run();
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
}

test('preview DB configuration rejects unsafe schema names before opening a pool', async () => {
  await withDatabaseEnv({
    DATABASE_URL: 'postgres://portal:unit-test@localhost/portal',
    PORTAL_DB_SCHEMA: 'portal_preview; DROP SCHEMA public'
  }, () => {
    assert.throws(() => createPortalPool(), /lowercase PostgreSQL identifier/);
  });
});

test('preview connections use only their selected schema and create it before migrations', async () => {
  await withDatabaseEnv({
    DATABASE_URL: 'postgres://portal:unit-test@localhost/portal',
    PORTAL_DB_SCHEMA: 'portal_preview'
  }, async () => {
    const statements = [];
    const client = { query: async (sql) => { statements.push(sql); } };
    await configurePortalClient(client);
    await ensurePortalDbSchema(client);
    assert.deepEqual(statements, [
      'SET search_path TO "portal_preview"',
      'CREATE SCHEMA IF NOT EXISTS "portal_preview"'
    ]);
  });
});

test('default DB connections remain unchanged when no schema is configured', async () => {
  await withDatabaseEnv({ DATABASE_URL: 'postgres://portal:unit-test@localhost/portal' }, async () => {
    const statements = [];
    const client = { query: async (sql) => { statements.push(sql); } };
    await configurePortalClient(client);
    await ensurePortalDbSchema(client);
    assert.deepEqual(statements, []);
  });
});
