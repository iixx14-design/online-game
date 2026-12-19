import pg from 'pg';

const { Pool } = pg;

function configuredSchema() {
  const schema = String(process.env.PORTAL_DB_SCHEMA || '').trim();
  if (!schema) return '';
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) {
    throw new Error('PORTAL_DB_SCHEMA must be a lowercase PostgreSQL identifier (letters, numbers and underscores only).');
  }
  return schema;
}

export function createPortalPool({ max = 5 } = {}) {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) return null;

  const schema = configuredSchema();
  const options = {
    connectionString,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000
  };

  // SET is awaited for every new pooled connection, so each request and
  // transaction stays inside the selected schema rather than falling back
  // to the live application's public tables.
  if (schema) {
    options.onConnect = configurePortalClient;
  }

  return new Pool(options);
}

export async function configurePortalClient(client) {
  const schema = configuredSchema();
  if (!schema) return;
  await client.query(`SET search_path TO "${schema}"`);
}

export async function ensurePortalDbSchema(client) {
  const schema = configuredSchema();
  if (!schema) return;
  await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
}
