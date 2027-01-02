import { validatePortalScript } from '../portal-web/js/script-runtime.js';
import { canPlaceCommunityModel, canEquipImportedCharacter } from './planet-ownership.js';
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
const scrypt = promisify(scryptCallback);
const SESSION_DAYS = 30;
const MAX_BODY_BYTES = 16 * 1024;
const attempts = new Map();
// Temporary beta-test price: one planet costs the 1,000 starter Bytes.
// Real-money Byte top-ups remain disabled; adjust these values before launch.
const PORTAL_PLANETS = Object.freeze([
  { id: 'ember', title: 'Vesper', gameId: 'planet-vesper', teleportCost: 50, purchasePriceBytes: 1000 },
  { id: 'verdant', title: 'Verdant Reach', gameId: 'planet-verdant', teleportCost: 70, purchasePriceBytes: 1000 },
  { id: 'frost', title: 'Cryostation', gameId: 'planet-cryostation', teleportCost: 90, purchasePriceBytes: 1000 },
  { id: 'solara', title: 'Solara Dunes', gameId: 'planet-solara', teleportCost: 120, purchasePriceBytes: 1000 },
  { id: 'aetheris', title: 'Aetheris', gameId: 'planet-aetheris', teleportCost: 140 },
  { id: 'cinderfall', title: 'Cinderfall', gameId: 'planet-cinderfall', teleportCost: 160 },
  { id: 'meridian', title: 'Meridian Prime', gameId: 'planet-meridian', teleportCost: 190 },
  { id: 'lumen', title: 'Lumen Station', gameId: 'planet-lumen', teleportCost: 210 }
]);
let poolPromise;

export function calculateByteSplit(grossAmount) {
  if (!Number.isSafeInteger(grossAmount) || grossAmount < 1) {
    throw new TypeError('Byte spending must be a positive whole number.');
  }
  const developerAmount = Math.floor(grossAmount * 0.8);
  return { developerAmount, platformAmount: grossAmount - developerAmount };
}

async function database() {
  if (!process.env.DATABASE_URL) return null;
  if (!poolPromise) {
    poolPromise = import('pg').then(({ default: pg }) => {
      const { Pool } = pg;
      return new Pool({
        connectionString: process.env.DATABASE_URL,
        ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : undefined,
        max: 5,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 5_000,
      });
    }).catch((error) => {
      poolPromise = null;
      throw error;
    });
  }
  return poolPromise;
}

export async function getPortalDatabase() {
  return database();
}


export async function maintainPortalEvents() {
  const db = await database();
  if (!db) return 0;
  const result = await db.query(
    `UPDATE portal_live_events
     SET status=CASE WHEN ends_at<=NOW() THEN 'ended'
                     WHEN starts_at<=NOW() THEN 'live'
                     ELSE status END,
         updated_at=NOW()
     WHERE status IN ('scheduled','live')
       AND ((status='scheduled' AND starts_at<=NOW()) OR (status='live' AND ends_at<=NOW()))
     RETURNING id`
  );
  return result.rowCount;
}

export async function initializeAccounts() {
  const db = await database();
  if (!db) return false;
  await db.query(`
    CREATE TABLE IF NOT EXISTS portal_accounts (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      username VARCHAR(20) NOT NULL,
      username_normalized VARCHAR(20) NOT NULL UNIQUE,
      email VARCHAR(254) NOT NULL,
      email_normalized VARCHAR(254) NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS portal_sessions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      token_hash CHAR(64) NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL,
      last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS portal_sessions_account_idx ON portal_sessions(account_id);
    CREATE INDEX IF NOT EXISTS portal_sessions_expiry_idx ON portal_sessions(expires_at);
    CREATE TABLE IF NOT EXISTS portal_avatars (
      account_id UUID PRIMARY KEY REFERENCES portal_accounts(id) ON DELETE CASCADE,
      selections JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS portal_avatar_item_submissions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      item_id VARCHAR(80) NOT NULL UNIQUE,
      account_id UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      name VARCHAR(48) NOT NULL,
      description VARCHAR(240) NOT NULL DEFAULT '',
      category VARCHAR(16) NOT NULL CHECK (category IN ('face','hair','torso','pants','accessory')),
      style VARCHAR(20) NOT NULL,
      color CHAR(7) NOT NULL,
      secondary_color CHAR(7) NOT NULL,
      price_bytes BIGINT NOT NULL CHECK (price_bytes BETWEEN 1 AND 1000000),
      custom_geometry JSONB NOT NULL DEFAULT '[]'::jsonb,
      status VARCHAR(12) NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft','pending','approved','rejected')),
      fee_bytes INTEGER NOT NULL DEFAULT 0 CHECK (fee_bytes >= 0),
      fee_state VARCHAR(12) NOT NULL DEFAULT 'none'
        CHECK (fee_state IN ('none','reserved','captured','refunded')),
      moderator_note VARCHAR(500) NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      submitted_at TIMESTAMPTZ,
      reviewed_at TIMESTAMPTZ,
      reviewed_by UUID REFERENCES portal_accounts(id) ON DELETE SET NULL
    );
    ALTER TABLE portal_avatar_item_submissions
      ADD COLUMN IF NOT EXISTS custom_geometry JSONB NOT NULL DEFAULT '[]'::jsonb;
    CREATE INDEX IF NOT EXISTS portal_avatar_items_creator_idx
      ON portal_avatar_item_submissions(account_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS portal_avatar_items_queue_idx
      ON portal_avatar_item_submissions(status, submitted_at ASC);
    CREATE TABLE IF NOT EXISTS portal_friend_requests (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      sender_id UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      recipient_id UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      status VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (sender_id <> recipient_id),
      UNIQUE (sender_id, recipient_id)
    );
    CREATE INDEX IF NOT EXISTS portal_friend_requests_incoming_idx
      ON portal_friend_requests(recipient_id, status, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_friends (
      account_a UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      account_b UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (account_a, account_b),
      CHECK (account_a < account_b)
    );
    CREATE INDEX IF NOT EXISTS portal_friends_account_b_idx ON portal_friends(account_b);
    CREATE TABLE IF NOT EXISTS portal_direct_messages (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      sender_id UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      recipient_id UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      body VARCHAR(500) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      read_at TIMESTAMPTZ,
      CHECK (sender_id <> recipient_id),
      CHECK (length(trim(body)) BETWEEN 1 AND 500)
    );
    CREATE INDEX IF NOT EXISTS portal_direct_messages_pair_idx
      ON portal_direct_messages(sender_id, recipient_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS portal_direct_messages_recipient_idx
      ON portal_direct_messages(recipient_id, sender_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_passports (
      account_id UUID PRIMARY KEY REFERENCES portal_accounts(id) ON DELETE CASCADE,
      xp BIGINT NOT NULL DEFAULT 0 CHECK (xp >= 0),
      total_visits BIGINT NOT NULL DEFAULT 0 CHECK (total_visits >= 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS portal_passport_worlds (
      account_id UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      game_id VARCHAR(100) NOT NULL,
      first_visited_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_visited_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      visit_count INTEGER NOT NULL DEFAULT 1 CHECK (visit_count >= 1),
      last_rewarded_at TIMESTAMPTZ,
      PRIMARY KEY (account_id, game_id)
    );
    CREATE TABLE IF NOT EXISTS portal_player_locations (
      account_id UUID PRIMARY KEY REFERENCES portal_accounts(id) ON DELETE CASCADE,
      game_id VARCHAR(100) NOT NULL DEFAULT 'portal-plaza',
      position JSONB NOT NULL DEFAULT '[0,0.9,12]'::jsonb,
      yaw DOUBLE PRECISION NOT NULL DEFAULT 0,
      facing_yaw DOUBLE PRECISION NOT NULL DEFAULT 0,
      vehicle_id VARCHAR(64),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE portal_player_locations ADD COLUMN IF NOT EXISTS vehicle_id VARCHAR(64);
    CREATE INDEX IF NOT EXISTS portal_passport_worlds_recent_idx
      ON portal_passport_worlds(account_id, last_visited_at DESC);
    CREATE TABLE IF NOT EXISTS portal_server_instances (
      instance_id UUID PRIMARY KEY,
      hostname VARCHAR(120) NOT NULL DEFAULT '',
      process_id INTEGER NOT NULL DEFAULT 0,
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      active_connections INTEGER NOT NULL DEFAULT 0 CHECK (active_connections >= 0),
      active_rooms INTEGER NOT NULL DEFAULT 0 CHECK (active_rooms >= 0)
    );
    CREATE INDEX IF NOT EXISTS portal_server_instances_heartbeat_idx
      ON portal_server_instances(last_seen_at DESC);
    CREATE TABLE IF NOT EXISTS portal_cluster_rooms (
      room_code VARCHAR(6) PRIMARY KEY,
      owner_instance_id UUID,
      game_id VARCHAR(100) NOT NULL,
      is_public BOOLEAN NOT NULL DEFAULT FALSE,
      admin_only BOOLEAN NOT NULL DEFAULT FALSE,
      persistent BOOLEAN NOT NULL DEFAULT FALSE,
      player_count INTEGER NOT NULL DEFAULT 0 CHECK (player_count >= 0),
      max_players INTEGER NOT NULL DEFAULT 8 CHECK (max_players BETWEEN 1 AND 64),
      phase VARCHAR(16) NOT NULL DEFAULT 'waiting',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      players JSONB NOT NULL DEFAULT '[]'::jsonb
    );
    CREATE INDEX IF NOT EXISTS portal_cluster_rooms_match_idx
      ON portal_cluster_rooms(game_id, is_public, player_count DESC, created_at ASC);
    CREATE INDEX IF NOT EXISTS portal_cluster_rooms_owner_idx
      ON portal_cluster_rooms(owner_instance_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS portal_live_events (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      created_by UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE RESTRICT,
      game_id VARCHAR(100) NOT NULL,
      title VARCHAR(80) NOT NULL,
      description VARCHAR(1000) NOT NULL DEFAULT '',
      starts_at TIMESTAMPTZ NOT NULL,
      ends_at TIMESTAMPTZ NOT NULL,
      capacity INTEGER NOT NULL DEFAULT 1000 CHECK (capacity BETWEEN 2 AND 10000),
      status VARCHAR(12) NOT NULL DEFAULT 'scheduled'
        CHECK (status IN ('scheduled','live','ended','cancelled')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (ends_at > starts_at)
    );
    CREATE INDEX IF NOT EXISTS portal_live_events_schedule_idx
      ON portal_live_events(status, starts_at ASC, ends_at ASC);
    CREATE TABLE IF NOT EXISTS portal_live_event_attendees (
      event_id UUID NOT NULL REFERENCES portal_live_events(id) ON DELETE CASCADE,
      account_id UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (event_id, account_id)
    );
    CREATE INDEX IF NOT EXISTS portal_live_event_attendees_account_idx
      ON portal_live_event_attendees(account_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_experience_products (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      creator_id UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      game_id VARCHAR(100) NOT NULL,
      title VARCHAR(80) NOT NULL,
      description VARCHAR(600) NOT NULL DEFAULT '',
      product_type VARCHAR(12) NOT NULL CHECK (product_type IN ('pass','item')),
      price_bytes BIGINT NOT NULL CHECK (price_bytes BETWEEN 1 AND 1000000),
      status VARCHAR(12) NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft','pending','approved','rejected')),
      moderator_note VARCHAR(500) NOT NULL DEFAULT '',
      submitted_at TIMESTAMPTZ,
      reviewed_at TIMESTAMPTZ,
      reviewed_by UUID REFERENCES portal_accounts(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS portal_experience_products_public_idx
      ON portal_experience_products(status, game_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS portal_experience_products_creator_idx
      ON portal_experience_products(creator_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS portal_bytes_wallets (
      account_id UUID PRIMARY KEY REFERENCES portal_accounts(id) ON DELETE CASCADE,
      balance BIGINT NOT NULL DEFAULT 1000 CHECK (balance >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS portal_bytes_ledger (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      amount BIGINT NOT NULL,
      balance_after BIGINT NOT NULL,
      entry_type VARCHAR(24) NOT NULL,
      description VARCHAR(160) NOT NULL,
      transaction_id UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS portal_bytes_ledger_account_idx
      ON portal_bytes_ledger(account_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_bytes_transactions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      request_key VARCHAR(80) NOT NULL UNIQUE,
      buyer_id UUID NOT NULL REFERENCES portal_accounts(id),
      developer_id UUID NOT NULL REFERENCES portal_accounts(id),
      gross_amount BIGINT NOT NULL CHECK (gross_amount > 0),
      developer_amount BIGINT NOT NULL CHECK (developer_amount >= 0),
      platform_amount BIGINT NOT NULL CHECK (platform_amount >= 0),
      description VARCHAR(160) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS portal_system_accounts (
      system_key VARCHAR(48) PRIMARY KEY,
      account_id UUID NOT NULL UNIQUE REFERENCES portal_accounts(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS portal_experience_inventory (
      account_id UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      product_id UUID NOT NULL REFERENCES portal_experience_products(id) ON DELETE CASCADE,
      transaction_id UUID REFERENCES portal_bytes_transactions(id),
      purchased_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (account_id, product_id)
    );
    CREATE INDEX IF NOT EXISTS portal_experience_inventory_account_idx
      ON portal_experience_inventory(account_id, purchased_at DESC);
    CREATE TABLE IF NOT EXISTS portal_avatar_inventory (
      account_id UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      item_id VARCHAR(80) NOT NULL,
      transaction_id UUID NOT NULL REFERENCES portal_bytes_transactions(id),
      purchased_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (account_id, item_id)
    );
    CREATE INDEX IF NOT EXISTS portal_avatar_inventory_account_idx
      ON portal_avatar_inventory(account_id, purchased_at DESC);
    CREATE TABLE IF NOT EXISTS portal_game_deletions (
      game_id VARCHAR(100) PRIMARY KEY,
      deleted_by UUID REFERENCES portal_accounts(id),
      deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS portal_publish_requests (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      title VARCHAR(60) NOT NULL,
      description VARCHAR(2000) NOT NULL DEFAULT '',
      project JSONB NOT NULL,
      status VARCHAR(12) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','approved','rejected')),
      moderator_note VARCHAR(500) NOT NULL DEFAULT '',
      submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      reviewed_at TIMESTAMPTZ,
      reviewed_by UUID REFERENCES portal_accounts(id)
    );
    CREATE INDEX IF NOT EXISTS portal_publish_requests_owner_idx
      ON portal_publish_requests(account_id, submitted_at DESC);
    CREATE INDEX IF NOT EXISTS portal_publish_requests_queue_idx
      ON portal_publish_requests(status, submitted_at ASC);
    CREATE TABLE IF NOT EXISTS portal_admin_roles (
      account_id UUID PRIMARY KEY REFERENCES portal_accounts(id) ON DELETE CASCADE,
      role VARCHAR(12) NOT NULL CHECK (role IN ('owner','admin')),
      granted_by UUID REFERENCES portal_accounts(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS portal_account_bans (
      account_id UUID PRIMARY KEY REFERENCES portal_accounts(id) ON DELETE CASCADE,
      banned_by UUID REFERENCES portal_accounts(id) ON DELETE SET NULL,
      reason VARCHAR(500) NOT NULL DEFAULT '',
      banned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS portal_admin_support_requests (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      target_account_id UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      requested_by UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      reason VARCHAR(240) NOT NULL,
      status VARCHAR(12) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','approved','rejected')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      reviewed_at TIMESTAMPTZ,
      reviewed_by UUID REFERENCES portal_accounts(id) ON DELETE SET NULL,
      access_expires_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS portal_admin_support_queue_idx
      ON portal_admin_support_requests(status, created_at ASC);
    CREATE INDEX IF NOT EXISTS portal_admin_support_requester_idx
      ON portal_admin_support_requests(requested_by, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_admin_support_sessions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      token_hash CHAR(64) NOT NULL UNIQUE,
      target_account_id UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      actor_id UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      request_id UUID REFERENCES portal_admin_support_requests(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL,
      last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      revoked_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS portal_admin_support_sessions_target_idx
      ON portal_admin_support_sessions(target_account_id, expires_at);
    CREATE TABLE IF NOT EXISTS portal_admin_audit (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      actor_id UUID REFERENCES portal_accounts(id) ON DELETE SET NULL,
      target_id UUID REFERENCES portal_accounts(id) ON DELETE SET NULL,
      action VARCHAR(32) NOT NULL,
      details JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS portal_admin_audit_created_idx ON portal_admin_audit(created_at DESC);
    ALTER TABLE portal_avatar_inventory ALTER COLUMN transaction_id DROP NOT NULL;
    CREATE TABLE IF NOT EXISTS portal_planet_ownership (
      planet_id VARCHAR(32) PRIMARY KEY,
      game_id VARCHAR(100) NOT NULL UNIQUE,
      owner_id UUID REFERENCES portal_accounts(id) ON DELETE SET NULL,
      purchase_price_bytes BIGINT NOT NULL CHECK (purchase_price_bytes BETWEEN 1 AND 10000000),
      allow_community_models BOOLEAN NOT NULL DEFAULT FALSE,
      purchased_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS portal_planet_ownership_owner_idx
      ON portal_planet_ownership(owner_id) WHERE owner_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS portal_model_assets (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(), creator_id UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      name VARCHAR(64) NOT NULL, description VARCHAR(320) NOT NULL DEFAULT '',
      category VARCHAR(16) NOT NULL CHECK (category IN ('character','npc','creature','vehicle','building','furniture','prop')),
      file_data BYTEA NOT NULL, file_size INTEGER NOT NULL CHECK (file_size BETWEEN 20 AND 12582912),
      creator_confirmed_rights BOOLEAN NOT NULL DEFAULT FALSE,
      mesh_count INTEGER NOT NULL DEFAULT 0, skin_count INTEGER NOT NULL DEFAULT 0,
      animation_count INTEGER NOT NULL DEFAULT 0, texture_count INTEGER NOT NULL DEFAULT 0, joint_count INTEGER NOT NULL DEFAULT 0,
      status VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
      moderator_note VARCHAR(500) NOT NULL DEFAULT '', submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      reviewed_at TIMESTAMPTZ, reviewed_by UUID REFERENCES portal_accounts(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE portal_model_assets ADD COLUMN IF NOT EXISTS creator_confirmed_rights BOOLEAN NOT NULL DEFAULT FALSE;
    CREATE INDEX IF NOT EXISTS portal_model_assets_creator_idx ON portal_model_assets(creator_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS portal_model_assets_review_idx ON portal_model_assets(status, submitted_at ASC);
    CREATE INDEX IF NOT EXISTS portal_model_assets_approved_idx ON portal_model_assets(category, created_at DESC) WHERE status='approved';
    CREATE TABLE IF NOT EXISTS portal_planet_model_placements (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      planet_id VARCHAR(32) NOT NULL REFERENCES portal_planet_ownership(planet_id) ON DELETE CASCADE,
      model_id UUID NOT NULL REFERENCES portal_model_assets(id) ON DELETE CASCADE,
      added_by UUID NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
      position JSONB NOT NULL DEFAULT '[0,0,0]'::jsonb, yaw DOUBLE PRECISION NOT NULL DEFAULT 0,
      scale DOUBLE PRECISION NOT NULL DEFAULT 1 CHECK (scale BETWEEN 0.1 AND 5),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS portal_planet_model_placements_planet_idx ON portal_planet_model_placements(planet_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS portal_planet_model_placements_model_idx ON portal_planet_model_placements(model_id);
  `);
  for (const planet of PORTAL_PLANETS) {
    await db.query(
      `INSERT INTO portal_planet_ownership (planet_id,game_id,purchase_price_bytes)
       VALUES ($1,$2,$3)
       ON CONFLICT (planet_id) DO UPDATE SET
         game_id=EXCLUDED.game_id,
         purchase_price_bytes=CASE WHEN portal_planet_ownership.owner_id IS NULL
           THEN EXCLUDED.purchase_price_bytes ELSE portal_planet_ownership.purchase_price_bytes END`,
      [planet.id, planet.gameId, planet.purchasePriceBytes]
    );
  }
  await ensurePortalStoreAccount(db);
  await ensurePortalAdminRoles(db);
  return true;
}

async function ensureDeletedAccount(db) {
  // Keep old Byte transaction references valid without keeping the deleted identity.
  await db.query("SELECT pg_advisory_xact_lock(hashtext('portal-deleted-account'))");
  const existing = await db.query(
    "SELECT account_id FROM portal_system_accounts WHERE system_key='portal-deleted-account'"
  );
  if (existing.rows[0]?.account_id) return existing.rows[0].account_id;

  const marker = randomBytes(6).toString('hex');
  const username = `Deleted${marker}`;
  const email = `deleted-${marker}@system.portal.invalid`;
  const encodedPassword = await passwordHash(randomBytes(32).toString('base64url'));
  const created = await db.query(
    `INSERT INTO portal_accounts
      (username, username_normalized, email, email_normalized, password_hash)
     VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [username, username.toLowerCase(), email, email.toLowerCase(), encodedPassword]
  );
  const accountId = created.rows[0].id;
  await db.query(
    "INSERT INTO portal_system_accounts (system_key, account_id) VALUES ('portal-deleted-account',$1)",
    [accountId]
  );
  await db.query(
    'INSERT INTO portal_bytes_wallets (account_id, balance) VALUES ($1,0) ON CONFLICT (account_id) DO NOTHING',
    [accountId]
  );
  return accountId;
}

async function ensurePortalStoreAccount(db) {
  const existing = await db.query(
    "SELECT account_id FROM portal_system_accounts WHERE system_key='portal-avatar-store'"
  );
  if (existing.rows[0]?.account_id) return existing.rows[0].account_id;

  const username = `PortalStore${randomBytes(4).toString('hex')}`;
  const email = `${username.toLowerCase()}@system.portal.invalid`;
  const password = randomBytes(32).toString('base64url');
  const encodedPassword = await passwordHash(password);
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const prior = await client.query(
      "SELECT account_id FROM portal_system_accounts WHERE system_key='portal-avatar-store' FOR UPDATE"
    );
    if (prior.rows[0]?.account_id) {
      await client.query('COMMIT');
      return prior.rows[0].account_id;
    }
    const created = await client.query(
      `INSERT INTO portal_accounts
        (username, username_normalized, email, email_normalized, password_hash)
       VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [username, username.toLowerCase(), email, email.toLowerCase(), encodedPassword]
    );
    const accountId = created.rows[0].id;
    await client.query(
      "INSERT INTO portal_system_accounts (system_key, account_id) VALUES ('portal-avatar-store',$1)",
      [accountId]
    );
    await client.query(
      'INSERT INTO portal_bytes_wallets (account_id, balance) VALUES ($1,0) ON CONFLICT (account_id) DO NOTHING',
      [accountId]
    );
    await client.query('COMMIT');
    return accountId;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export function validatePublishProject(project) {
  if (!project || typeof project !== 'object' || Array.isArray(project)) return false;
  if (![1, 2, 3, 4].includes(project.version)) return false;
  if (!Array.isArray(project.entities) || project.entities.length > 20000) return false;
  const ids = new Set();
  for (const entity of project.entities) {
    if (!entity || !Number.isSafeInteger(entity.id) || entity.id <= 0 || ids.has(entity.id)) return false;
    ids.add(entity.id);
    if (typeof entity.name !== 'string' || !entity.name.trim() || entity.name.length > 80 || typeof entity.active !== 'boolean') return false;
    for (const key of ['position','rotation','scale']) {
      const values = entity[key];
      if (!Array.isArray(values) || values.length !== 3 || !values.every((value) => typeof value === 'number' && Number.isFinite(value))) return false;
    }
    if (entity.position.some((value) => Math.abs(value) > 5000)) return false;
    if (entity.scale.some((value) => Math.abs(value) < 0.0001 || Math.abs(value) > 10000)) return false;
    if (project.version >= 3) {
      if (!['block', 'sphere', 'cylinder', 'wedge'].includes(entity.shape)) return false;
      if (!(entity.color === 'auto' || (typeof entity.color === 'string' && /^#[0-9a-f]{6}$/i.test(entity.color)))) return false;
      if (!['plastic', 'smoothplastic', 'metal', 'neon'].includes(entity.material)) return false;
    }
    if (project.version >= 4) {
      if (!Number.isSafeInteger(entity.parentId) || entity.parentId < 0) return false;
      if (typeof entity.scriptSource !== 'string' || entity.scriptSource.length > 4000 || !validatePortalScript(entity.scriptSource)) return false;
    }
  }
  if (project.version >= 2) {
    const t = project.terrain;
    if (!t || typeof t !== 'object') return false;
    const width = Number(t.width), depth = Number(t.depth), cellSize = Number(t.cellSize);
    if (!Number.isInteger(width) || !Number.isInteger(depth) || width < 2 || depth < 2 || width > 256 || depth > 256
      || !Number.isFinite(cellSize) || cellSize <= 0.01 || cellSize > 1000) return false;
    if (typeof t.enabled !== 'boolean' || !Array.isArray(t.heights) || t.heights.length !== width * depth
      || !t.heights.every((value) => typeof value === 'number' && Number.isFinite(value))) return false;
  }
  if (project.version >= 4) {
    if (!Array.isArray(project.folders) || project.folders.length > 5000) return false;
    const folders = new Map();
    for (const folder of project.folders) {
      if (!folder || !Number.isSafeInteger(folder.id) || folder.id <= 0 || folders.has(folder.id)
        || !Number.isSafeInteger(folder.parentId) || folder.parentId < 0
        || typeof folder.name !== 'string' || !folder.name.trim() || folder.name.length > 60) return false;
      folders.set(folder.id, folder);
    }
    for (const folder of folders.values()) {
      if (folder.parentId && !folders.has(folder.parentId)) return false;
      const visited = new Set([folder.id]);
      let parentId = folder.parentId;
      let depth = 0;
      while (parentId) {
        if (visited.has(parentId) || ++depth >= 32) return false;
        visited.add(parentId);
        parentId = folders.get(parentId)?.parentId || 0;
      }
    }
    if (project.entities.some((entity) => entity.parentId && !folders.has(entity.parentId))) return false;
    if (typeof project.terrain?.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(project.terrain.color)) return false;
  }
  return true;
}

function send(res, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  res.end(body);
}

async function readJson(req, maxBytes = MAX_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('Request too large.'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw Object.assign(new Error('Send a valid JSON object.'), { status: 400 });
  }
}


async function readBinary(req, maxBytes) {
  const announced = Number(req.headers['content-length'] || 0);
  if (announced > maxBytes) throw Object.assign(new Error('Model file exceeds the 12 MB upload limit.'), { status: 413 });
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('Model file exceeds the 12 MB upload limit.'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export function inspectPortalModelGlb(bytes, category) {
  const supported = new Set(['character','npc','creature','vehicle','building','furniture','prop']);
  if (!supported.has(category)) throw Object.assign(new Error('Choose a supported Portal model category.'), { status: 400 });
  if (!Buffer.isBuffer(bytes) || bytes.length < 20 || bytes.length > 12 * 1024 * 1024) {
    throw Object.assign(new Error('Choose a GLB model between 20 bytes and 12 MB.'), { status: 413 });
  }
  if (bytes.toString('ascii', 0, 4) !== 'glTF' || bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length) {
    throw Object.assign(new Error('This is not a valid glTF 2.0 binary model (GLB).'), { status: 400 });
  }
  let offset = 12, document = null, binaryChunkCount = 0, binaryChunkLength = 0, chunkIndex = 0;
  while (offset + 8 <= bytes.length) {
    const chunkLength = bytes.readUInt32LE(offset);
    const chunkType = bytes.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    if (chunkLength % 4 !== 0 || chunkStart + chunkLength > bytes.length) {
      throw Object.assign(new Error('The GLB contains a truncated or misaligned data chunk.'), { status: 400 });
    }
    if (chunkIndex === 0 && chunkType !== 0x4e4f534a) {
      throw Object.assign(new Error('The GLB JSON metadata must be its first chunk.'), { status: 400 });
    }
    if (chunkType === 0x4e4f534a) {
      if (document || chunkIndex !== 0) throw Object.assign(new Error('The GLB JSON document is duplicated or out of order.'), { status: 400 });
      try { document = JSON.parse(bytes.toString('utf8', chunkStart, chunkStart + chunkLength).replace(/\0+$/g, '').trim()); }
      catch { throw Object.assign(new Error('The GLB model metadata is not valid JSON.'), { status: 400 }); }
    } else if (chunkType === 0x004e4942) {
      binaryChunkCount++;
      binaryChunkLength = chunkLength;
      if (binaryChunkCount > 1 || chunkIndex !== 1) throw Object.assign(new Error('The GLB binary data chunk is duplicated or out of order.'), { status: 400 });
    } else {
      throw Object.assign(new Error('This GLB uses an unsupported container chunk.'), { status: 400 });
    }
    offset = chunkStart + chunkLength;
    chunkIndex++;
  }
  if (offset !== bytes.length || !document || document.asset?.version !== '2.0') {
    throw Object.assign(new Error('The GLB model is incomplete or does not declare glTF 2.0.'), { status: 400 });
  }

  const meshes = Array.isArray(document.meshes) ? document.meshes : [];
  const nodes = Array.isArray(document.nodes) ? document.nodes : [];
  const skins = Array.isArray(document.skins) ? document.skins : [];
  const animations = Array.isArray(document.animations) ? document.animations : [];
  const images = Array.isArray(document.images) ? document.images : [];
  const buffers = Array.isArray(document.buffers) ? document.buffers : [];
  const bufferViews = Array.isArray(document.bufferViews) ? document.bufferViews : [];
  const accessors = Array.isArray(document.accessors) ? document.accessors : [];
  const primitiveCount = meshes.reduce((sum, mesh) => sum + (Array.isArray(mesh.primitives) ? mesh.primitives.length : 0), 0);
  const jointCount = skins.reduce((sum, skin) => sum + (Array.isArray(skin.joints) ? skin.joints.length : 0), 0);
  if (!meshes.length || !primitiveCount) throw Object.assign(new Error('The GLB must contain at least one renderable mesh.'), { status: 400 });
  if (meshes.length > 500 || primitiveCount > 2000 || nodes.length > 5000 || skins.length > 64 || jointCount > 1024 || animations.length > 256 || images.length > 40 || bufferViews.length > 20000 || accessors.length > 20000) {
    throw Object.assign(new Error('This model has too many meshes, nodes, rigs, animations or textures for Portal.'), { status: 400 });
  }
  if (buffers.some((buffer) => buffer.uri)) {
    throw Object.assign(new Error('External model files are not allowed. Geometry must be embedded in the GLB binary chunk.'), { status: 400 });
  }
  if (buffers.length !== 1 || binaryChunkCount !== 1
    || !Number.isInteger(buffers[0]?.byteLength) || buffers[0].byteLength < 1
    || buffers[0].byteLength > binaryChunkLength || binaryChunkLength - buffers[0].byteLength > 3) {
    throw Object.assign(new Error('Portal models must keep all geometry in one embedded GLB binary chunk.'), { status: 400 });
  }
  if (bufferViews.some((view) =>
    !Number.isInteger(view.buffer) || view.buffer !== 0
      || !Number.isInteger(view.byteLength) || view.byteLength < 1
      || !Number.isInteger(view.byteOffset ?? 0) || (view.byteOffset ?? 0) < 0
      || (view.byteOffset ?? 0) + view.byteLength > buffers[0].byteLength)
    || accessors.some((accessor) => !Number.isInteger(accessor.bufferView)
      || accessor.bufferView < 0 || accessor.bufferView >= bufferViews.length)) {
    throw Object.assign(new Error('The GLB contains an invalid geometry buffer reference.'), { status: 400 });
  }
  for (const node of nodes) {
    if (node.mesh !== undefined && (!Number.isInteger(node.mesh) || node.mesh < 0 || node.mesh >= meshes.length)) {
      throw Object.assign(new Error('The GLB contains an invalid node mesh reference.'), { status: 400 });
    }
    if (node.skin !== undefined && (!Number.isInteger(node.skin) || node.skin < 0 || node.skin >= skins.length)) {
      throw Object.assign(new Error('The GLB contains an invalid node skeleton reference.'), { status: 400 });
    }
  }
  for (const skin of skins) {
    if (!Array.isArray(skin.joints) || skin.joints.length === 0
      || skin.joints.some((index) => !Number.isInteger(index) || index < 0 || index >= nodes.length)) {
      throw Object.assign(new Error('The GLB contains an invalid skeleton joint list.'), { status: 400 });
    }
  }
  const validAccessorIndex = (index) => Number.isInteger(index) && index >= 0 && index < accessors.length;
  const componentBytes = new Map([[5120,1],[5121,1],[5122,2],[5123,2],[5125,4],[5126,4]]);
  const typeComponents = new Map([['SCALAR',1],['VEC2',2],['VEC3',3],['VEC4',4],['MAT2',4],['MAT3',9],['MAT4',16]]);
  for (const accessor of accessors) {
    const view = bufferViews[accessor.bufferView];
    const componentSize = componentBytes.get(accessor.componentType);
    const componentCount = typeComponents.get(accessor.type);
    const stride = Number(view?.byteStride || componentSize * componentCount);
    const byteOffset = Number(accessor.byteOffset || 0);
    const elementBytes = componentSize * componentCount;
    const finalByte = byteOffset + stride * (Number(accessor.count) - 1) + elementBytes;
    if (!view || !componentSize || !componentCount
      || !Number.isInteger(accessor.count) || accessor.count < 1 || accessor.count > 2000000
      || !Number.isInteger(byteOffset) || byteOffset < 0
      || !Number.isInteger(stride) || stride < elementBytes || stride > 252
      || finalByte > view.byteLength) {
      throw Object.assign(new Error('The GLB contains an invalid or oversized mesh accessor.'), { status: 400 });
    }
  }
  for (const mesh of meshes) {
    for (const primitive of (Array.isArray(mesh.primitives) ? mesh.primitives : [])) {
      if (!primitive.attributes || !validAccessorIndex(primitive.attributes.POSITION)
        || Object.values(primitive.attributes).some((index) => !validAccessorIndex(index))
        || (primitive.indices !== undefined && !validAccessorIndex(primitive.indices))) {
        throw Object.assign(new Error('The GLB contains an invalid mesh accessor reference.'), { status: 400 });
      }
    }
  }
  for (const image of images) {
    const dataUri = typeof image.uri === 'string' && /^data:image\/(?:png|jpeg|webp);base64,/i.test(image.uri);
    const bufferImage = Number.isInteger(image.bufferView) && typeof image.mimeType === 'string'
      && ['image/png','image/jpeg','image/webp'].includes(image.mimeType.toLowerCase());
    if (!dataUri && !bufferImage) {
      throw Object.assign(new Error('All textures must be embedded PNG, JPEG or WebP images. External image links are not allowed.'), { status: 400 });
    }
  }
  const extensions = Array.isArray(document.extensionsUsed) ? document.extensionsUsed : [];
  if (extensions.includes('KHR_draco_mesh_compression') || extensions.includes('KHR_texture_basisu')) {
    throw Object.assign(new Error('This model uses a compression extension Portal does not currently support. Export standard geometry with embedded PNG, JPEG or WebP textures.'), { status: 400 });
  }
  const hasSkinnedMeshAttributes = meshes.some((mesh) =>
    Array.isArray(mesh.primitives) && mesh.primitives.some((primitive) => {
      const joints = accessors[primitive.attributes?.JOINTS_0];
      const weights = accessors[primitive.attributes?.WEIGHTS_0];
      return validAccessorIndex(primitive.attributes?.JOINTS_0)
        && validAccessorIndex(primitive.attributes?.WEIGHTS_0)
        && joints.type === 'VEC4' && [5121,5123].includes(joints.componentType)
        && weights.type === 'VEC4' && [5121,5123,5126].includes(weights.componentType);
    }));
  const hasReferencedSkin = nodes.some((node) =>
    Number.isInteger(node.mesh) && Number.isInteger(node.skin)
      && node.mesh >= 0 && node.mesh < meshes.length
      && node.skin >= 0 && node.skin < skins.length);
  const riggedCategories = new Set(['character','npc','creature']);
  const skinJointNodes = new Set(skins.flatMap((skin) => Array.isArray(skin.joints) ? skin.joints : []));
  const hasPlayableSkeletonAnimation = animations.some((animation) => {
    if (!animation || !Array.isArray(animation.samplers) || !Array.isArray(animation.channels)) return false;
    return animation.channels.some((channel) => {
      const target = channel?.target;
      if (!target || !Number.isInteger(target.node) || !skinJointNodes.has(target.node)) return false;
      const expectedOutputType = target.path === 'rotation' ? 'VEC4'
        : (target.path === 'translation' || target.path === 'scale') ? 'VEC3' : '';
      if (!expectedOutputType || !Number.isInteger(channel.sampler)
        || channel.sampler < 0 || channel.sampler >= animation.samplers.length) return false;
      const sampler = animation.samplers[channel.sampler];
      const inputIndex = sampler?.input;
      const outputIndex = sampler?.output;
      if (!validAccessorIndex(inputIndex) || !validAccessorIndex(outputIndex)) return false;
      const input = accessors[inputIndex];
      const output = accessors[outputIndex];
      const interpolation = sampler.interpolation || 'LINEAR';
      if (input.componentType !== 5126 || input.type !== 'SCALAR'
        || output.componentType !== 5126 || output.type !== expectedOutputType
        || !['LINEAR','STEP','CUBICSPLINE'].includes(interpolation)) return false;
      const expectedOutputCount = input.count * (interpolation === 'CUBICSPLINE' ? 3 : 1);
      return output.count === expectedOutputCount;
    });
  });
  if (riggedCategories.has(category)
    && (!skins.length || jointCount < 1 || !hasSkinnedMeshAttributes || !hasReferencedSkin)) {
    throw Object.assign(new Error('Character, NPC and creature models must include a real skinned mesh with JOINTS_0, WEIGHTS_0 and a referenced skeleton.'), { status: 400 });
  }
  if (riggedCategories.has(category) && !hasPlayableSkeletonAnimation) {
    throw Object.assign(new Error('Character, NPC and creature models must include at least one playable animation channel targeting their own skeleton.'), { status: 400 });
  }
  if (animations.length > 0 && !skins.length) {
    throw Object.assign(new Error('Animation clips require a skinned character rig.'), { status: 400 });
  }
  return {
    meshCount: meshes.length, primitiveCount, nodeCount: nodes.length, skinCount: skins.length,
    jointCount, animationCount: animations.length, textureCount: images.length
  };
}

function portalModelAssetRow(row) {
  return {
    id: row.id, name: row.name, description: row.description, category: row.category,
    fileSize: Number(row.fileSize ?? row.file_size ?? 0),
    meshCount: Number(row.meshCount ?? row.mesh_count ?? 0),
    skinCount: Number(row.skinCount ?? row.skin_count ?? 0),
    jointCount: Number(row.jointCount ?? row.joint_count ?? 0),
    animationCount: Number(row.animationCount ?? row.animation_count ?? 0),
    textureCount: Number(row.textureCount ?? row.texture_count ?? 0),
    rightsConfirmed: Boolean(row.rightsConfirmed ?? row.creator_confirmed_rights),
    status: row.status, moderatorNote: row.moderatorNote ?? row.moderator_note ?? '',
    creator: row.creator ?? '', submittedAt: row.submittedAt ?? row.submitted_at ?? null,
    createdAt: row.createdAt ?? row.created_at ?? null
  };
}

function sendModelGlb(res, bytes, cacheControl = 'private, no-store') {
  res.writeHead(200, {
    'content-type': 'model/gltf-binary', 'content-length': bytes.length,
    'cache-control': cacheControl, 'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'", 'cross-origin-resource-policy': 'same-origin'
  });
  res.end(bytes);
}

function rateLimited(req, route) {
  const key = `${route}:${req.socket.remoteAddress || 'unknown'}`;
  const now = Date.now();
  let item = attempts.get(key);
  if (!item || now - item.startedAt > 15 * 60_000) {
    item = { startedAt: now, count: 0 };
    attempts.set(key, item);
  }
  item.count += 1;
  if (attempts.size > 5000) {
    for (const [k, v] of attempts) if (now - v.startedAt > 15 * 60_000) attempts.delete(k);
  }
  return item.count > (route === 'register' ? 8 : route === 'passport_visit' ? 60 : 20);
}

async function passwordHash(password, salt = randomBytes(16)) {
  const derived = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt:${salt.toString('hex')}:${Buffer.from(derived).toString('hex')}`;
}

async function verifyPassword(password, encoded) {
  const [scheme, saltHex, hashHex] = String(encoded).split(':');
  if (scheme !== 'scrypt' || !/^[a-f0-9]{32}$/i.test(saltHex || '') || !/^[a-f0-9]{128}$/i.test(hashHex || '')) return false;
  const actual = Buffer.from(await passwordHash(password, Buffer.from(saltHex, 'hex')).then(x => x.split(':')[2]), 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  return timingSafeEqual(actual, expected);
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

function validEmail(value) {
  return typeof value === 'string' && value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function validUsername(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_]{3,20}$/.test(value.trim());
}

function publicAccount(row) {
  const role = row.admin_role || 'player';
  return {
    id: row.id, username: row.username, email: row.email, createdAt: row.created_at,
    role, rank: role === 'owner' ? 1 : role === 'admin' ? 2 : 5,
    rankName: role === 'owner' ? 'OWNER' : role === 'admin' ? 'ADMIN 2' : 'PLAYER',
    isAdmin: role === 'admin' || role === 'owner',
    isOwner: role === 'owner', canFly: role === 'admin' || role === 'owner',
    immortal: role === 'owner', unlimitedBytes: role === 'owner'
  };
}

async function createSession(db, accountId) {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400_000);
  await db.query(
    'INSERT INTO portal_sessions (account_id, token_hash, expires_at) VALUES ($1, $2, $3)',
    [accountId, tokenHash(token), expiresAt]
  );
  return { token, expiresAt: expiresAt.toISOString() };
}

function bearer(req) {
  const header = req.headers.authorization || '';
  const match = /^Bearer ([A-Za-z0-9_-]{40,60})$/.exec(header);
  return match?.[1] || null;
}


export async function authenticateMultiplayerToken(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  const db = await database();
  if (!db) return null;
  const hash = tokenHash(token);
  const result = await db.query(
    `SELECT a.id,a.username,COALESCE(ar.role,'player') AS admin_role
     FROM portal_sessions s
     JOIN portal_accounts a ON a.id=s.account_id
     LEFT JOIN portal_admin_roles ar ON ar.account_id=a.id
     LEFT JOIN portal_account_bans b ON b.account_id=a.id
     WHERE s.token_hash=$1 AND s.expires_at>NOW() AND b.account_id IS NULL`,
    [hash]
  );
  const row = result.rows[0];
  if (row) {
    await db.query('UPDATE portal_sessions SET last_used_at=NOW() WHERE token_hash=$1', [hash]);
    return {
      id: row.id, username: row.username, role: row.admin_role,
      rank: row.admin_role === 'owner' ? 1 : row.admin_role === 'admin' ? 2 : 5,
      rankName: row.admin_role === 'owner' ? 'OWNER' : row.admin_role === 'admin' ? 'ADMIN 2' : 'PLAYER',
      isAdmin: row.admin_role === 'admin' || row.admin_role === 'owner',
      isOwner: row.admin_role === 'owner',
      canFly: row.admin_role === 'admin' || row.admin_role === 'owner',
      immortal: row.admin_role === 'owner',
      unlimitedBytes: row.admin_role === 'owner'
    };
  }

  // This credential is accepted only by the multiplayer gateway. REST account,
  // wallet, creator, moderation and admin routes continue to require portal_sessions.
  const support = await db.query(
    'SELECT target.id,target.username,staff.username AS staff_actor_name,staff_roles.role AS staff_role,ss.id AS support_session_id ' +
    'FROM portal_admin_support_sessions ss ' +
    'JOIN portal_accounts target ON target.id=ss.target_account_id ' +
    'JOIN portal_accounts staff ON staff.id=ss.actor_id ' +
    'JOIN portal_admin_roles staff_roles ON staff_roles.account_id=staff.id ' +
    'LEFT JOIN portal_admin_support_requests sr ON sr.id=ss.request_id ' +
    'LEFT JOIN portal_account_bans banned ON banned.account_id=target.id ' +
    'WHERE ss.token_hash=$1 AND ss.expires_at>NOW() AND ss.revoked_at IS NULL ' +
    'AND banned.account_id IS NULL AND ( ' +
    '(ss.request_id IS NULL AND staff_roles.role=\'owner\') OR ' +
    '(ss.request_id IS NOT NULL AND staff_roles.role IN (\'owner\',\'admin\') ' +
    'AND sr.status=\'approved\' AND sr.access_expires_at>NOW() ' +
    'AND (staff_roles.role=\'owner\' OR sr.requested_by=staff.id)) ) LIMIT 1',
    [hash]
  );
  const supportRow = support.rows[0];
  if (!supportRow) return null;
  await db.query('UPDATE portal_admin_support_sessions SET last_used_at=NOW() WHERE id=$1',[supportRow.support_session_id]);
  return {
    id:supportRow.id, username:supportRow.username, role:'player',
    rank:5, rankName:'PLAYER', isAdmin:false, isOwner:false,
    canFly:false, immortal:false, unlimitedBytes:false,
    isStaffSupportSession:true, supportSessionId:supportRow.support_session_id,
    staffActorName:supportRow.staff_actor_name, staffActorRole:supportRow.staff_role
  };
}

export async function isRegisteredPortalUsername(value) {
  const username = typeof value === 'string' ? value.trim() : '';
  if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) return false;
  const db = await database();
  if (!db) return false;
  const result = await db.query(
    'SELECT 1 FROM portal_accounts WHERE username_normalized=$1 LIMIT 1',
    [username.toLowerCase()]
  );
  return result.rowCount > 0;
}

async function authenticatedAccountId(db, req) {
  const token = bearer(req);
  if (!token) return null;
  const result = await db.query(
    'SELECT account_id FROM portal_sessions WHERE token_hash=$1 AND expires_at>NOW()',
    [tokenHash(token)]
  );
  return result.rows[0]?.account_id || null;
}

// Shared server-side rule for every model placement/import endpoint.
export async function authorizePortalModelPlacement(db, { planetId, actorId, modelOwnerId, modelStatus }) {
  if (!db || !planetId || !actorId || !modelOwnerId) return false;
  const result = await db.query(
    'SELECT owner_id AS "planetOwnerId", allow_community_models AS "allowCommunityModels" ' +
    'FROM portal_planet_ownership WHERE planet_id=$1 LIMIT 1',
    [planetId]
  );
  const planet = result.rows[0];
  return canPlaceCommunityModel({
    actorId, planetOwnerId: planet?.planetOwnerId, modelOwnerId, modelStatus,
    allowCommunityModels: Boolean(planet?.allowCommunityModels)
  });
}

let avatarCatalogPromise;
async function readAvatarCatalog() {
  if (!avatarCatalogPromise) {
    avatarCatalogPromise = readFile(new URL('../portal-web/avatar-items.json', import.meta.url), 'utf8')
      .then((source) => JSON.parse(source));
  }
  return avatarCatalogPromise;
}

const AVATAR_ITEM_STYLES = Object.freeze({
  face: ['smile','wink','cool','sleepy'],
  hair: ['short','swept','spiky','curly'],
  torso: ['tee','hoodie','bomber'],
  pants: ['classic','cargo','track'],
  accessory: ['cap','headphones','halo','headband']
});
const AVATAR_GEOMETRY_TYPES = new Set(['box','sphere','cylinder','wedge']);
const AVATAR_MATERIALS = new Set(['plastic','smoothplastic','metal','neon']);
const AVATAR_GEOMETRY_LIMIT = 24;

function validateAvatarGeometry(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > AVATAR_GEOMETRY_LIMIT) {
    throw Object.assign(new Error('An avatar item can contain up to 24 3D pieces.'), { status: 400 });
  }
  const ids = new Set();
  return value.map((part,index) => {
    if (!part || typeof part !== 'object' || Array.isArray(part)) {
      throw Object.assign(new Error('Every model piece must be a valid 3D shape.'), { status: 400 });
    }
    const id = typeof part.id === 'string' && /^[a-zA-Z0-9_-]{1,32}$/.test(part.id) ? part.id : 'piece_' + index;
    if (ids.has(id)) throw Object.assign(new Error('Every model piece must have its own unique ID.'), { status: 400 });
    ids.add(id);
    const type = typeof part.type === 'string' ? part.type : '';
    const vectors = {};
    for (const key of ['position','rotation','scale']) {
      const vector = part[key];
      if (!Array.isArray(vector) || vector.length !== 3 || !vector.every(Number.isFinite)) {
        throw Object.assign(new Error('Each 3D shape needs valid X, Y and Z transform values.'), { status: 400 });
      }
      const [min,max] = key === 'position' ? [-.75,.75] : key === 'rotation' ? [-180,180] : [.025,.75];
      if (vector.some((number) => number < min || number > max)) {
        throw Object.assign(new Error('A 3D shape transform is outside the safe modelling area.'), { status: 400 });
      }
      vectors[key] = vector.map((number) => Math.round(number * 1000) / 1000);
    }
    const color = typeof part.color === 'string' ? part.color.toUpperCase() : '';
    const material = typeof part.material === 'string' ? part.material : 'plastic';
    if (!AVATAR_GEOMETRY_TYPES.has(type) || !/^#[0-9A-F]{6}$/.test(color) || !AVATAR_MATERIALS.has(material)) {
      throw Object.assign(new Error('Choose a supported shape, colour and material for every model piece.'), { status: 400 });
    }
    return { id,type,...vectors,color,material };
  });
}

function avatarItemId(category, style, color, secondaryColor, suffix) {
  return `ugc_${category}_${style}_${color.slice(1).toLowerCase()}_${secondaryColor.slice(1).toLowerCase()}_${suffix}`;
}

function validateAvatarItemDraft(body) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  const category = typeof body.category === 'string' ? body.category : '';
  const style = typeof body.style === 'string' ? body.style : '';
  const color = typeof body.color === 'string' ? body.color : '';
  const secondaryColor = typeof body.secondaryColor === 'string' ? body.secondaryColor : '';
  const customGeometry = validateAvatarGeometry(body.customGeometry);
  const priceBytes = Number(body.priceBytes);
  if (name.length < 3 || name.length > 48) throw Object.assign(new Error('Item name must be between 3 and 48 characters.'), { status: 400 });
  if (description.length > 240) throw Object.assign(new Error('Description cannot exceed 240 characters.'), { status: 400 });
  if (!Object.hasOwn(AVATAR_ITEM_STYLES, category) || !AVATAR_ITEM_STYLES[category].includes(style)) {
    throw Object.assign(new Error('Choose a supported avatar item category and style.'), { status: 400 });
  }
  if (!/^#[0-9a-f]{6}$/i.test(color) || !/^#[0-9a-f]{6}$/i.test(secondaryColor)) {
    throw Object.assign(new Error('Choose valid colours for your item.'), { status: 400 });
  }
  if (!Number.isSafeInteger(priceBytes) || priceBytes < 1 || priceBytes > 1000000) {
    throw Object.assign(new Error('Set a listing price between 1 and 1,000,000 Bytes.'), { status: 400 });
  }
  return { name, description, category, style, color: color.toUpperCase(), secondaryColor: secondaryColor.toUpperCase(), priceBytes, customGeometry };
}

async function readApprovedAvatarItems(db) {
  const result = await db.query(
    `SELECT r.item_id AS id, r.name, r.description, r.category, r.style,
            r.color, r.secondary_color AS "secondaryColor",
            r.price_bytes AS "priceBytes", r.custom_geometry AS "customGeometry",
            a.username AS creator
     FROM portal_avatar_item_submissions r
     JOIN portal_accounts a ON a.id=r.account_id
     WHERE r.status='approved'
     ORDER BY r.reviewed_at DESC NULLS LAST, r.submitted_at DESC
     LIMIT 500`
  );
  return result.rows.map((row) => ({
    ...row,
    priceBytes: Number(row.priceBytes),
    customGeometry: Array.isArray(row.customGeometry) ? row.customGeometry : [],
    rarity: 'Uncommon',
    unlockedByDefault: false,
    creatorMade: true
  }));
}

function avatarItemSubmissionRow(row) {
  return {
    id: row.id,
    itemId: row.item_id,
    name: row.name,
    description: row.description,
    category: row.category,
    style: row.style,
    color: row.color,
    secondaryColor: row.secondary_color,
    priceBytes: Number(row.price_bytes),
    customGeometry: Array.isArray(row.custom_geometry) ? row.custom_geometry : [],
    status: row.status,
    feeBytes: Number(row.fee_bytes || 0),
    feeState: row.fee_state,
    moderatorNote: row.moderator_note || '',
    submittedAt: row.submitted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function configuredOwnerUsername() {
  return String(process.env.PORTAL_OWNER_USERNAME || 'TheGlitchLord').trim().toLowerCase();
}

function configuredModeratorUsernames() {
  return new Set(String(process.env.PORTAL_MODERATOR_USERNAMES || '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean));
}

async function ensurePortalAdminRoles(db) {
  const ownerName = configuredOwnerUsername();
  const owner = await db.query('SELECT id FROM portal_accounts WHERE username_normalized=$1 LIMIT 1', [ownerName]);
  if (owner.rows[0]) {
    await db.query(
      `INSERT INTO portal_admin_roles (account_id, role) VALUES ($1,'owner')
       ON CONFLICT (account_id) DO UPDATE SET role='owner'`,
      [owner.rows[0].id]
    );
  }
  for (const username of configuredModeratorUsernames()) {
    if (!username || username === ownerName) continue;
    const account = await db.query('SELECT id FROM portal_accounts WHERE username_normalized=$1 LIMIT 1', [username]);
    if (account.rows[0]) await db.query(
      `INSERT INTO portal_admin_roles (account_id,role) VALUES ($1,'admin')
       ON CONFLICT (account_id) DO NOTHING`, [account.rows[0].id]
    );
  }
}

async function getAdminActor(db, req) {
  const token = bearer(req);
  if (!token) return null;
  const result = await db.query(
    `SELECT a.id,a.username,ar.role
     FROM portal_sessions s
     JOIN portal_accounts a ON a.id=s.account_id
     JOIN portal_admin_roles ar ON ar.account_id=a.id
     WHERE s.token_hash=$1 AND s.expires_at>NOW()`,
    [tokenHash(token)]
  );
  return result.rows[0] || null;
}

async function recordAdminAction(db, actor, targetId, action, details = {}) {
  await db.query(
    'INSERT INTO portal_admin_audit (actor_id,target_id,action,details) VALUES ($1,$2,$3,$4::jsonb)',
    [actor.id,targetId || null,action,JSON.stringify(details)]
  );
}

async function getAdminSupportAccount(db, targetId) {
  const result = await db.query(
    `SELECT a.id,a.username,a.created_at AS "createdAt",
            COALESCE(ar.role,'player') AS role,
            (b.account_id IS NOT NULL) AS banned,
            COALESCE(b.reason,'') AS "banReason",
            COALESCE(w.balance,0)::bigint AS balance,
            av.selections AS "avatarSelections",
            (SELECT COUNT(*)::int FROM portal_friends f
              WHERE f.account_a=a.id OR f.account_b=a.id) AS "friendCount",
            (SELECT COUNT(*)::int FROM portal_sessions s
              WHERE s.account_id=a.id AND s.expires_at>NOW()) AS "activeSessions",
            (SELECT COUNT(*)::int FROM portal_avatar_inventory i
              WHERE i.account_id=a.id) AS "avatarItemCount",
            (SELECT COUNT(*)::int FROM portal_publish_requests p
              WHERE p.account_id=a.id) AS "publishRequestCount"
     FROM portal_accounts a
     LEFT JOIN portal_admin_roles ar ON ar.account_id=a.id
     LEFT JOIN portal_account_bans b ON b.account_id=a.id
     LEFT JOIN portal_bytes_wallets w ON w.account_id=a.id
     LEFT JOIN portal_avatars av ON av.account_id=a.id
     WHERE a.id=$1
       AND NOT EXISTS (SELECT 1 FROM portal_system_accounts sa WHERE sa.account_id=a.id)
     LIMIT 1`,
    [targetId]
  );
  const account = result.rows[0];
  return account ? { ...account, balance: Number(account.balance || 0) } : null;
}

async function moderatorAccountId(db, req) {
  const actor = await getAdminActor(db, req);
  return actor?.id || null;
}

async function ensureBytesWallet(db, accountId) {
  await db.query(`
    WITH created AS (
      INSERT INTO portal_bytes_wallets (account_id, balance)
      VALUES ($1, 1000)
      ON CONFLICT (account_id) DO NOTHING
      RETURNING account_id, balance
    )
    INSERT INTO portal_bytes_ledger
      (account_id, amount, balance_after, entry_type, description)
    SELECT account_id, balance, balance, 'beta_grant', 'Free Portal beta test credits'
    FROM created
  `, [accountId]);
}

export async function handleAccountRequest(req, res, pathname, roomHub = null, clusterBus = null) {
  if (pathname !== '/api/games' && !pathname.startsWith('/api/games/')
    && !pathname.startsWith('/api/accounts/') && !pathname.startsWith('/api/avatars/')
    && !pathname.startsWith('/api/social/') && !pathname.startsWith('/api/bytes/')
    && !pathname.startsWith('/api/creator/') && !pathname.startsWith('/api/admin/')
    && !pathname.startsWith('/api/events') && !pathname.startsWith('/api/marketplace')
    && !pathname.startsWith('/api/universe/')
    && pathname !== '/api/passport' && !pathname.startsWith('/api/passport/')) return false;
  try {
    const db = await database();
    if (!db) {
      send(res, 503, { error: 'Accounts are not available yet: the persistent database is not configured.' });
      return true;
    }

    if (pathname === '/api/events' && req.method === 'GET') {
      const accountId = await authenticatedAccountId(db, req);
      const result = await db.query(
        `SELECT e.id, e.game_id AS "gameId", e.title, e.description,
                e.starts_at AS "startsAt", e.ends_at AS "endsAt", e.capacity,
                a.username AS host,
                CASE WHEN e.status='cancelled' THEN 'cancelled'
                     WHEN e.ends_at<=NOW() THEN 'ended'
                     WHEN e.starts_at<=NOW() THEN 'live'
                     ELSE 'scheduled' END AS status,
                COUNT(r.account_id)::int AS "attendeeCount",
                COALESCE(BOOL_OR(r.account_id=$1::uuid),FALSE) AS "isAttending"
         FROM portal_live_events e
         JOIN portal_accounts a ON a.id=e.created_by
         LEFT JOIN portal_live_event_attendees r ON r.event_id=e.id
         WHERE e.ends_at >= NOW() - INTERVAL '24 hours'
           AND e.status<>'cancelled'
         GROUP BY e.id,a.username
         ORDER BY e.starts_at ASC LIMIT 60`,
        [accountId]
      );
      send(res, 200, { events: result.rows });
      return true;
    }

    if (pathname === '/api/events' && req.method === 'POST') {
      const moderator = await getAdminActor(db, req);
      if (!moderator) { send(res, 403, { error: 'OWNER or ADMIN 2 access is required to schedule a Portal event.' }); return true; }
      const body = await readJson(req, 12_000);
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const description = typeof body.description === 'string' ? body.description.trim() : '';
      const gameId = typeof body.gameId === 'string' ? body.gameId.trim() : '';
      const startMs = Date.parse(body.startsAt);
      const endMs = Date.parse(body.endsAt);
      const capacity = Number(body.capacity ?? 1000);
      if (title.length < 3 || title.length > 80) { send(res, 400, { error: 'Event title must be between 3 and 80 characters.' }); return true; }
      if (description.length > 1000) { send(res, 400, { error: 'Event description cannot exceed 1,000 characters.' }); return true; }
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,99}$/.test(gameId)) { send(res, 400, { error: 'Choose a valid Portal destination for the event.' }); return true; }
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < Date.now() + 60_000
        || startMs > Date.now() + 365 * 86400_000 || endMs <= startMs || endMs - startMs > 6 * 3600_000) {
        send(res, 400, { error: 'Choose a start time at least one minute from now and an event duration between one minute and six hours.' });
        return true;
      }
      if (!Number.isInteger(capacity) || capacity < 2 || capacity > 10000) {
        send(res, 400, { error: 'Event capacity must be between 2 and 10,000 players.' }); return true;
      }
      const catalog = JSON.parse(await readFile(new URL('../portal-web/games/catalog.json', import.meta.url), 'utf8'));
      const builtIn = (Array.isArray(catalog.games) ? catalog.games : [])
        .some((game) => game.id === gameId && !game.adminOnly);
      let approvedCommunity = false;
      const match = /^published_([0-9a-f]{32})$/i.exec(gameId);
      if (!builtIn && match) {
        const compact = match[1];
        const publishedId = compact.slice(0,8)+'-'+compact.slice(8,12)+'-'+compact.slice(12,16)+'-'+compact.slice(16,20)+'-'+compact.slice(20);
        const result = await db.query("SELECT 1 FROM portal_publish_requests WHERE id=$1::uuid AND status='approved'", [publishedId]);
        approvedCommunity = result.rowCount > 0;
      }
      if (!builtIn && !approvedCommunity) {
        send(res, 404, { error: 'That event destination is not an approved public Portal world.' });
        return true;
      }
      const result = await db.query(
        `INSERT INTO portal_live_events (created_by,game_id,title,description,starts_at,ends_at,capacity)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING id,game_id AS "gameId",title,description,starts_at AS "startsAt",
                   ends_at AS "endsAt",capacity,status`,
        [moderator.id,gameId,title,description,new Date(startMs),new Date(endMs),capacity]
      );
      await recordAdminAction(db, moderator, null, 'event_scheduled', { eventId: result.rows[0].id, title, gameId });
      send(res, 201, { event: result.rows[0], message: 'Portal event scheduled. Players can now RSVP from the Universe page.' });
      return true;
    }

    const eventCancel = pathname.match(/^\/api\/events\/([0-9a-f-]{36})\/cancel$/i);
    if (eventCancel && req.method === 'POST') {
      const moderator = await getAdminActor(db, req);
      if (!moderator) { send(res, 403, { error: 'Moderator access is required to cancel a Portal event.' }); return true; }
      const updated = await db.query(
        "UPDATE portal_live_events SET status='cancelled',updated_at=NOW() WHERE id=$1 AND status IN ('scheduled','live') RETURNING id,title",
        [eventCancel[1]]
      );
      if (!updated.rowCount) { send(res, 404, { error: 'That upcoming Portal event could not be found.' }); return true; }
      await recordAdminAction(db, moderator, null, 'event_cancelled', { eventId: updated.rows[0].id, title: updated.rows[0].title });
      send(res, 200, { cancelled: true });
      return true;
    }

    const eventRsvp = pathname.match(/^\/api\/events\/([0-9a-f-]{36})\/rsvp$/i);
    if (eventRsvp && (req.method === 'POST' || req.method === 'DELETE')) {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to RSVP to Portal events.' }); return true; }
      if (req.method === 'DELETE') {
        const removed = await db.query(
          'DELETE FROM portal_live_event_attendees r USING portal_live_events e WHERE r.event_id=e.id AND r.event_id=$1 AND r.account_id=$2 AND e.starts_at>NOW() RETURNING r.event_id',
          [eventRsvp[1],accountId]
        );
        send(res, 200, { cancelled: removed.rowCount > 0 });
        return true;
      }
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const found = await client.query(
          "SELECT id,capacity,status,starts_at AS \"startsAt\",ends_at AS \"endsAt\" FROM portal_live_events WHERE id=$1 FOR UPDATE",
          [eventRsvp[1]]
        );
        const event = found.rows[0];
        if (!event || event.status === 'cancelled' || new Date(event.endsAt).getTime() <= Date.now()) {
          await client.query('ROLLBACK');
          send(res, 404, { error: 'That Portal event is no longer accepting RSVPs.' });
          return true;
        }
        const existing = await client.query(
          'SELECT 1 FROM portal_live_event_attendees WHERE event_id=$1 AND account_id=$2',
          [event.id,accountId]
        );
        if (existing.rowCount) {
          const count = await client.query('SELECT COUNT(*)::int AS total FROM portal_live_event_attendees WHERE event_id=$1', [event.id]);
          await client.query('COMMIT');
          send(res, 200, { attending: true, alreadyAttending: true, attendeeCount: count.rows[0].total });
          return true;
        }
        const count = await client.query('SELECT COUNT(*)::int AS total FROM portal_live_event_attendees WHERE event_id=$1', [event.id]);
        if (count.rows[0].total >= event.capacity) {
          await client.query('ROLLBACK');
          send(res, 409, { error: 'This Portal event has reached its player capacity.' });
          return true;
        }
        await client.query('INSERT INTO portal_live_event_attendees (event_id,account_id) VALUES ($1,$2)', [event.id,accountId]);
        await client.query('COMMIT');
        send(res, 200, { attending: true, attendeeCount: count.rows[0].total + 1 });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      return true;
    }

    if (pathname === '/api/avatars/catalog' && req.method === 'GET') {
      const baseCatalog = await readAvatarCatalog();
      const creatorItems = await readApprovedAvatarItems(db);
      send(res, 200, { ...baseCatalog, items: [...baseCatalog.items, ...creatorItems] });
      return true;
    }

    if (pathname === '/api/games' && req.method === 'GET') {
      const result = await db.query(
        `SELECT r.id, r.title, r.description, a.username AS creator
         FROM portal_publish_requests r
         JOIN portal_accounts a ON a.id=r.account_id
         WHERE r.status='approved'
         ORDER BY r.reviewed_at DESC NULLS LAST, r.submitted_at DESC
         LIMIT 500`
      );
      const deleted = await db.query('SELECT game_id FROM portal_game_deletions');
      send(res, 200, { deletedIds: deleted.rows.map((row) => row.game_id), games: result.rows.map((row) => ({
        id: 'published_' + row.id.replace(/-/g, ''),
        title: row.title,
        description: row.description || '',
        creator: row.creator,
        category: 'Community',
        scene: '/api/games/' + row.id + '/scene',
        symbol: '◈',
        accent: 'linear-gradient(135deg,#7654d9,#287e9d)',
        published: true
      })) });
      return true;
    }

    const publishedScene = pathname.match(/^\/api\/games\/([0-9a-f-]{36})\/scene$/i);
    if (publishedScene && req.method === 'GET') {
      const result = await db.query(
        `SELECT project FROM portal_publish_requests
         WHERE id=$1 AND status='approved' LIMIT 1`,
        [publishedScene[1]]
      );
      if (!result.rowCount) { send(res, 404, { error: 'That published game could not be found.' }); return true; }
      send(res, 200, { project: result.rows[0].project });
      return true;
    }

    const deleteGameMatch = pathname.match(/^\/api\/admin\/games\/([A-Za-z0-9_-]{1,100})\/delete$/);
    if (deleteGameMatch && req.method === 'POST') {
      const actor = await getAdminActor(db, req);
      if (!actor || actor.role !== 'owner') { send(res, 403, { error: 'Only the Portal owner can delete games.' }); return true; }
      const body = await readJson(req);
      const gameId = deleteGameMatch[1];
      if (body.confirmation !== gameId) { send(res, 400, { error: 'Game confirmation did not match.' }); return true; }
      const publishedMatch = gameId.match(/^published_([0-9a-f]{32})$/i);
      if (publishedMatch) {
        const uuid = publishedMatch[1].replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
        const result = await db.query(
          "UPDATE portal_publish_requests SET status='rejected', moderator_note='Removed by Portal owner', reviewed_at=NOW(), reviewed_by=$2 WHERE id=$1 AND status='approved' RETURNING id",
          [uuid, actor.id]
        );
        if (!result.rowCount) { send(res, 404, { error: 'Published game not found.' }); return true; }
      } else {
        if (!['sky-islands-survival','portal-first-world','sky-platforms','portal-tag','portal-plaza'].includes(gameId)) {
          send(res, 404, { error: 'Built-in game not found.' }); return true;
        }
        await db.query(
          'INSERT INTO portal_game_deletions (game_id, deleted_by) VALUES ($1,$2) ON CONFLICT (game_id) DO UPDATE SET deleted_by=EXCLUDED.deleted_by, deleted_at=NOW()',
          [gameId, actor.id]
        );
      }
      send(res, 200, { ok: true, deletedId: gameId });
      return true;
    }

    if (pathname === '/api/admin/support/requests' && req.method === 'GET') {
      const actor = await getAdminActor(db, req);
      if (!actor) { send(res,403,{error:'Admin access is required.'}); return true; }
      const result = actor.role === 'owner'
        ? await db.query(
            `SELECT r.id AS "requestId",r.target_account_id AS "targetId",
                    target.username AS "targetUsername",requester.username AS "requesterUsername",
                    r.reason,r.status,r.created_at AS "createdAt",
                    r.access_expires_at AS "accessExpiresAt",
                    (r.status='approved' AND r.access_expires_at>NOW()) AS "accessActive"
             FROM portal_admin_support_requests r
             JOIN portal_accounts target ON target.id=r.target_account_id
             JOIN portal_accounts requester ON requester.id=r.requested_by
             WHERE r.status='pending'
             ORDER BY r.created_at ASC LIMIT 50`
          )
        : await db.query(
            `SELECT r.id AS "requestId",r.target_account_id AS "targetId",
                    target.username AS "targetUsername",requester.username AS "requesterUsername",
                    r.reason,r.status,r.created_at AS "createdAt",
                    r.access_expires_at AS "accessExpiresAt",
                    (r.status='approved' AND r.access_expires_at>NOW()) AS "accessActive"
             FROM portal_admin_support_requests r
             JOIN portal_accounts target ON target.id=r.target_account_id
             JOIN portal_accounts requester ON requester.id=r.requested_by
             WHERE r.requested_by=$1
             ORDER BY r.created_at DESC LIMIT 20`,
            [actor.id]
          );
      send(res,200,{requests:result.rows});
      return true;
    }

    const supportRequestTarget = pathname.match(/^\/api\/admin\/support\/requests\/([0-9a-f-]{36})$/i);
    if (supportRequestTarget && req.method === 'POST') {
      const actor = await getAdminActor(db, req);
      if (!actor) { send(res,403,{error:'Admin access is required.'}); return true; }
      if (actor.role !== 'admin') {
        send(res,403,{error:'OWNER does not need to request support access. Open the account directly.'}); return true;
      }
      const body = await readJson(req);
      const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0,240) : '';
      if (!reason) { send(res,400,{error:'Add a short reason for the support request.'}); return true; }
      const targetResult = await db.query(
        `SELECT a.id,a.username,COALESCE(ar.role,'player') AS role
         FROM portal_accounts a LEFT JOIN portal_admin_roles ar ON ar.account_id=a.id
         WHERE a.id=$1
           AND NOT EXISTS (SELECT 1 FROM portal_system_accounts sa WHERE sa.account_id=a.id)
         LIMIT 1`,
        [supportRequestTarget[1]]
      );
      const target = targetResult.rows[0];
      if (!target || target.role !== 'player') {
        send(res,404,{error:'Support requests are only available for regular player accounts.'}); return true;
      }
      const existing = await db.query(
        `SELECT id,status FROM portal_admin_support_requests
         WHERE target_account_id=$1 AND requested_by=$2
           AND (status='pending' OR (status='approved' AND access_expires_at>NOW()))
         ORDER BY created_at DESC LIMIT 1`,
        [target.id,actor.id]
      );
      if (existing.rows[0]) {
        send(res,409,{error:existing.rows[0].status==='pending'
          ? 'Your request is already waiting for OWNER approval.'
          : 'You already have active support access for this player.'});
        return true;
      }
      const created = await db.query(
        `INSERT INTO portal_admin_support_requests (target_account_id,requested_by,reason)
         VALUES ($1,$2,$3) RETURNING id`,
        [target.id,actor.id,reason]
      );
      await recordAdminAction(db,actor,target.id,'support_access_requested',{
        requestId:created.rows[0].id,reason
      });
      send(res,201,{requestId:created.rows[0].id,message:'Support access request sent to OWNER for approval.'});
      return true;
    }

    const supportDecision = pathname.match(/^\/api\/admin\/support\/requests\/([0-9a-f-]{36})\/decision$/i);
    if (supportDecision && req.method === 'POST') {
      const actor = await getAdminActor(db, req);
      if (!actor || actor.role !== 'owner') {
        send(res,403,{error:'Only OWNER can approve or reject support requests.'}); return true;
      }
      const body = await readJson(req);
      const decision = body.decision === 'approve' ? 'approved' : body.decision === 'reject' ? 'rejected' : '';
      if (!decision) { send(res,400,{error:'Choose approve or reject.'}); return true; }
      const updated = await db.query(
        `UPDATE portal_admin_support_requests
         SET status=$2,reviewed_at=NOW(),reviewed_by=$3,
             access_expires_at=CASE WHEN $2='approved' THEN NOW()+INTERVAL '15 minutes' ELSE NULL END
         WHERE id=$1 AND status='pending'
         RETURNING target_account_id,requested_by`,
        [supportDecision[1],decision,actor.id]
      );
      if (!updated.rows[0]) {
        send(res,404,{error:'That request is no longer waiting for approval.'}); return true;
      }
      await recordAdminAction(db,actor,updated.rows[0].target_account_id,
        decision==='approved'?'support_access_approved':'support_access_rejected',{
          requestId:supportDecision[1],requestedBy:updated.rows[0].requested_by
        });
      send(res,200,{message:decision==='approved'
        ? 'Support access approved for 15 minutes.'
        : 'Support access request rejected.'});
      return true;
    }

    const ownerSupportAccount = pathname.match(/^\/api\/admin\/support\/accounts\/([0-9a-f-]{36})$/i);
    if (ownerSupportAccount && req.method === 'GET') {
      const actor = await getAdminActor(db, req);
      if (!actor || actor.role !== 'owner') {
        send(res,403,{error:'Only OWNER can open support views without approval.'}); return true;
      }
      const account = await getAdminSupportAccount(db,ownerSupportAccount[1]);
      if (!account || account.role === 'owner') {
        send(res,404,{error:'That account is unavailable for support.'}); return true;
      }
      await recordAdminAction(db,actor,account.id,'support_view_opened',{mode:'owner_direct'});
      send(res,200,{account,mode:'owner_direct',accessExpiresAt:null});
      return true;
    }

    const approvedSupportAccount = pathname.match(/^\/api\/admin\/support\/requests\/([0-9a-f-]{36})\/account$/i);
    if (approvedSupportAccount && req.method === 'GET') {
      const actor = await getAdminActor(db, req);
      if (!actor || actor.role !== 'admin') {
        send(res,403,{error:'ADMIN 2 access requires an approved support request.'}); return true;
      }
      const request = await db.query(
        `SELECT r.id,r.target_account_id,r.access_expires_at
         FROM portal_admin_support_requests r
         WHERE r.id=$1 AND r.requested_by=$2 AND r.status='approved'
           AND r.access_expires_at>NOW()
         LIMIT 1`,
        [approvedSupportAccount[1],actor.id]
      );
      if (!request.rows[0]) {
        send(res,403,{error:'This support request has not been approved or its 15-minute access has expired.'}); return true;
      }
      const account = await getAdminSupportAccount(db,request.rows[0].target_account_id);
      if (!account || account.role !== 'player') {
        send(res,404,{error:'That player account is unavailable for support.'}); return true;
      }
      await recordAdminAction(db,actor,account.id,'support_view_opened',{
        mode:'approved_admin2',requestId:request.rows[0].id
      });
      send(res,200,{account,mode:'approved_admin2',requestId:request.rows[0].id,accessExpiresAt:request.rows[0].access_expires_at});
      return true;
    }

    if (pathname === '/api/admin/support/sessions' && req.method === 'POST') {
      const actor = await getAdminActor(db,req);
      if (!actor) { send(res,403,{error:'Admin access is required.'}); return true; }
      const body = await readJson(req);
      let targetId = '';
      let requestId = null;
      let accessExpiresAt = null;
      if (actor.role === 'owner') {
        targetId = typeof body.targetId === 'string' ? body.targetId : '';
      } else {
        requestId = typeof body.requestId === 'string' ? body.requestId : '';
        const approved = await db.query(
          `SELECT id,target_account_id,access_expires_at
           FROM portal_admin_support_requests
           WHERE id=$1 AND requested_by=$2 AND status='approved' AND access_expires_at>NOW()
           LIMIT 1`,
          [requestId,actor.id]
        );
        if (!approved.rows[0]) {
          send(res,403,{error:'ADMIN 2 needs OWNER approval before starting a play-as session.'}); return true;
        }
        targetId = approved.rows[0].target_account_id;
        accessExpiresAt = approved.rows[0].access_expires_at;
      }
      if (!/^[0-9a-f-]{36}$/i.test(targetId)) {
        send(res,400,{error:'Choose a valid player account.'}); return true;
      }
      const targetResult = await db.query(
        `SELECT a.id,a.username,COALESCE(ar.role,'player') AS role,
                (b.account_id IS NOT NULL) AS banned
         FROM portal_accounts a
         LEFT JOIN portal_admin_roles ar ON ar.account_id=a.id
         LEFT JOIN portal_account_bans b ON b.account_id=a.id
         WHERE a.id=$1
           AND NOT EXISTS (SELECT 1 FROM portal_system_accounts sa WHERE sa.account_id=a.id)
         LIMIT 1`,
        [targetId]
      );
      const target = targetResult.rows[0];
      if (!target || target.banned || target.role==='owner' ||
        (actor.role!=='owner' && target.role!=='player')) {
        send(res,404,{error:'That account cannot be opened in staff play mode.'}); return true;
      }
      const active = await db.query(
        `SELECT id FROM portal_admin_support_sessions
         WHERE target_account_id=$1 AND revoked_at IS NULL AND expires_at>NOW()
         LIMIT 1`,
        [target.id]
      );
      if (active.rows[0]) {
        send(res,409,{error:'A staff play session is already active for this player. End it before starting another.'}); return true;
      }
      const token = randomBytes(32).toString('base64url');
      const expiresAt = accessExpiresAt
        ? new Date(Math.min(Date.now()+15*60_000,new Date(accessExpiresAt).getTime()))
        : new Date(Date.now()+15*60_000);
      const created = await db.query(
        `INSERT INTO portal_admin_support_sessions
           (token_hash,target_account_id,actor_id,request_id,expires_at)
         VALUES ($1,$2,$3,$4,$5) RETURNING id,expires_at`,
        [tokenHash(token),target.id,actor.id,requestId,expiresAt]
      );
      const account = await getAdminSupportAccount(db,target.id);
      await recordAdminAction(db,actor,target.id,'support_play_session_started',{
        supportSessionId:created.rows[0].id,requestId
      });
      send(res,201,{
        token,sessionId:created.rows[0].id,expiresAt:created.rows[0].expires_at,
        targetUsername:target.username,account,
        message:'Temporary staff play session created. It can take over only the target account’s active multiplayer character.'
      });
      return true;
    }

    const revokeSupportSession = pathname.match(/^\/api\/admin\/support\/sessions\/([0-9a-f-]{36})\/revoke$/i);
    if (revokeSupportSession && req.method === 'POST') {
      const actor = await getAdminActor(db,req);
      if (!actor) { send(res,403,{error:'Admin access is required.'}); return true; }
      const revoked = await db.query(
        `UPDATE portal_admin_support_sessions
         SET revoked_at=NOW()
         WHERE id=$1 AND revoked_at IS NULL AND (actor_id=$2 OR $3='owner')
         RETURNING target_account_id`,
        [revokeSupportSession[1],actor.id,actor.role]
      );
      if (!revoked.rows[0]) {
        send(res,404,{error:'That staff play session is no longer active.'}); return true;
      }
      await recordAdminAction(db,actor,revoked.rows[0].target_account_id,'support_play_session_ended',{
        supportSessionId:revokeSupportSession[1]
      });
      send(res,200,{ok:true,message:'Staff play session ended.'});
      return true;
    }

    if (pathname === '/api/admin/me' && req.method === 'GET') {
      const actor = await getAdminActor(db, req);
      if (!actor) { send(res, 403, { error: 'Admin access is required.' }); return true; }
      const isOwner = actor.role === 'owner';
      send(res, 200, {
        username: actor.username, role: actor.role, rank: isOwner ? 1 : 2,
        rankName: isOwner ? 'OWNER' : 'ADMIN 2', isOwner,
        unlimitedBytes: isOwner, canFly: true, immortal: isOwner,
        canManageAdmins: isOwner, canDeleteAccounts: isOwner,
        canManageBytes: true, canResetPasswords: true,
        canModeratePlayers: true
      });
      return true;
    }

    if (pathname === '/api/admin/accounts' && req.method === 'GET') {
      const actor = await getAdminActor(db, req);
      if (!actor) { send(res, 403, { error: 'Admin access is required.' }); return true; }
      const query = new URL(req.url || '/', 'http://portal.local').searchParams.get('q')?.trim().slice(0,40) || '';
      const result = await db.query(
        `SELECT a.id,a.username,a.created_at AS "createdAt",
                COALESCE(ar.role,'player') AS role,(b.account_id IS NOT NULL) AS banned,
                COALESCE(b.reason,'') AS "banReason",COALESCE(w.balance,0) AS balance
         FROM portal_accounts a
         LEFT JOIN portal_admin_roles ar ON ar.account_id=a.id
         LEFT JOIN portal_account_bans b ON b.account_id=a.id
         LEFT JOIN portal_bytes_wallets w ON w.account_id=a.id
         WHERE a.username_normalized <> $1
           AND NOT EXISTS (SELECT 1 FROM portal_system_accounts sa WHERE sa.account_id=a.id)
           AND ($2='' OR a.username ILIKE '%' || $2 || '%')
           AND ($3='owner' OR COALESCE(ar.role,'player')='player')
         ORDER BY a.created_at DESC LIMIT 100`,
        [configuredOwnerUsername(),query,actor.role]
      );
      send(res,200,{accounts:result.rows.map(row=>({...row,balance:Number(row.balance)}))});
      return true;
    }

    const adminAccountAction = pathname.match(/^\/api\/admin\/accounts\/([0-9a-f-]{36})\/(ban|unban|bytes|password|grant-admin|revoke-admin|delete)$/i);
    if (adminAccountAction && req.method === 'POST') {
      const actor = await getAdminActor(db,req);
      if (!actor) { send(res,403,{error:'Admin access is required.'}); return true; }
      const [,targetId,actionRaw] = adminAccountAction;
      const action = actionRaw.toLowerCase();
      const admin2Actions = ['ban','unban','bytes','password'];
      if (actor.role !== 'owner' && !admin2Actions.includes(action)) {
        send(res,403,{error:'ADMIN 2 can ban/unban player accounts, adjust Bytes and reset player passwords. This action is OWNER-only.'}); return true;
      }
      if (action === 'delete' && actor.role !== 'owner') {
        send(res,403,{error:'Only the Portal owner can permanently delete accounts.'}); return true;
      }
      const found = await db.query(
        `SELECT a.id,a.username,a.username_normalized,COALESCE(ar.role,'player') AS role,
                EXISTS (SELECT 1 FROM portal_system_accounts sa WHERE sa.account_id=a.id) AS "isSystemAccount"
         FROM portal_accounts a LEFT JOIN portal_admin_roles ar ON ar.account_id=a.id
         WHERE a.id=$1 LIMIT 1`,[targetId]
      );
      const target = found.rows[0];
      if (!target || target.username_normalized===configuredOwnerUsername()
        || target.role === 'owner' || target.isSystemAccount) {
        send(res,404,{error:'That account is unavailable for admin management.'}); return true;
      }
      if (actor.role !== 'owner' && target.role !== 'player') {
        send(res,403,{error:'ADMIN 2 can only moderate regular player accounts, not other administrators.'}); return true;
      }
      if (target.id===actor.id && ['ban','password','grant-admin','revoke-admin','delete'].includes(action)) {
        send(res,400,{error:'You cannot use this action on your own admin account.'}); return true;
      }
      const body = await readJson(req);
      if (action === 'delete') {
        const confirmation = typeof body.confirmation === 'string' ? body.confirmation : '';
        if (confirmation !== target.username) {
          send(res,400,{error:'Type the account username exactly to confirm permanent deletion.'}); return true;
        }

        const client = await db.connect();
        try {
          await client.query('BEGIN');
          const currentActorResult = await client.query(
            `SELECT a.id,a.username,ar.role
             FROM portal_sessions s
             JOIN portal_accounts a ON a.id=s.account_id
             JOIN portal_admin_roles ar ON ar.account_id=a.id
             WHERE s.token_hash=$1 AND s.expires_at>NOW() AND ar.role='owner'
             FOR UPDATE OF s, ar`,
            [tokenHash(bearer(req) || '')]
          );
          const currentActor = currentActorResult.rows[0];
          if (!currentActor) {
            await client.query('ROLLBACK');
            send(res,403,{error:'Only the Portal owner can permanently delete accounts.'}); return true;
          }

          const lockedTargetResult = await client.query(
            `SELECT a.id,a.username,a.username_normalized,COALESCE(ar.role,'player') AS role,
                    EXISTS (SELECT 1 FROM portal_system_accounts sa WHERE sa.account_id=a.id) AS "isSystemAccount"
             FROM portal_accounts a LEFT JOIN portal_admin_roles ar ON ar.account_id=a.id
             WHERE a.id=$1
             FOR UPDATE OF a`,
            [targetId]
          );
          const lockedTarget = lockedTargetResult.rows[0];
          if (!lockedTarget || lockedTarget.username_normalized === configuredOwnerUsername()
            || lockedTarget.role === 'owner' || lockedTarget.isSystemAccount) {
            await client.query('ROLLBACK');
            send(res,404,{error:'That account is protected or unavailable for deletion.'}); return true;
          }
          if (lockedTarget.username !== confirmation) {
            await client.query('ROLLBACK');
            send(res,409,{error:'The account changed before deletion. Refresh the account list and try again.'}); return true;
          }

          const deletedIdentityId = await ensureDeletedAccount(client);
          // Keep historical Byte transactions valid for other accounts while anonymising this identity.
          await client.query(
            `UPDATE portal_bytes_transactions
             SET buyer_id=CASE WHEN buyer_id=$1 THEN $2 ELSE buyer_id END,
                 developer_id=CASE WHEN developer_id=$1 THEN $2 ELSE developer_id END
             WHERE buyer_id=$1 OR developer_id=$1`,
            [targetId,deletedIdentityId]
          );
          // Preserve reviewed submissions but remove the deleted reviewer's identity.
          await client.query(
            'UPDATE portal_publish_requests SET reviewed_by=NULL WHERE reviewed_by=$1',
            [targetId]
          );
          await recordAdminAction(client,currentActor,targetId,'account_deleted',{
            username: lockedTarget.username,
            previousRole: lockedTarget.role
          });
          await client.query('UPDATE portal_planet_ownership SET allow_community_models=FALSE,purchased_at=NULL,updated_at=NOW() WHERE owner_id=$1',[targetId]);
      await client.query('DELETE FROM portal_accounts WHERE id=$1',[targetId]);
          await client.query('COMMIT');
          send(res,200,{deleted:true,message:lockedTarget.username+' and its Portal account data have been permanently deleted.'});
        } catch (error) {
          await client.query('ROLLBACK').catch(() => {});
          throw error;
        } finally {
          client.release();
        }
        return true;
      }
      if (action==='ban') {
        const reason = typeof body.reason==='string' ? body.reason.trim().slice(0,500) : '';
        if (!reason) { send(res,400,{error:'Enter a reason for the ban.'}); return true; }
        await db.query(
          `INSERT INTO portal_account_bans (account_id,banned_by,reason) VALUES ($1,$2,$3)
           ON CONFLICT (account_id) DO UPDATE SET banned_by=$2,reason=$3,banned_at=NOW()`,
          [targetId,actor.id,reason]
        );
        await db.query('DELETE FROM portal_sessions WHERE account_id=$1',[targetId]);
        await recordAdminAction(db,actor,targetId,'ban',{reason});
        send(res,200,{message:target.username+' has been banned.'}); return true;
      }
      if (action==='unban') {
        await db.query('DELETE FROM portal_account_bans WHERE account_id=$1',[targetId]);
        await recordAdminAction(db,actor,targetId,'unban');
        send(res,200,{message:target.username+' has been unbanned.'}); return true;
      }
      if (action==='bytes') {
        const balance = Number(body.balance);
        if (!Number.isSafeInteger(balance)||balance<0) {
          send(res,400,{error:'Enter a whole-number Bytes balance of zero or more.'}); return true;
        }
        await ensureBytesWallet(db,targetId);
        const before = await db.query('SELECT balance FROM portal_bytes_wallets WHERE account_id=$1 FOR UPDATE',[targetId]);
        const oldBalance=Number(before.rows[0]?.balance||0);
        const delta=balance-oldBalance;
        await db.query('UPDATE portal_bytes_wallets SET balance=$2,updated_at=NOW() WHERE account_id=$1',[targetId,balance]);
        if (delta!==0) await db.query(
          `INSERT INTO portal_bytes_ledger (account_id,amount,balance_after,entry_type,description)
           VALUES ($1,$2,$3,'admin_adjustment',$4)`,
          [targetId,delta,balance,'Balance adjusted by Portal admin '+actor.username]
        );
        await recordAdminAction(db,actor,targetId,'bytes',{before:oldBalance,after:balance});
        send(res,200,{message:'Bytes balance updated.',balance}); return true;
      }
      if (action==='password') {
        const password=typeof body.password==='string'?body.password:'';
        if (password.length<10||password.length>128) {
          send(res,400,{error:'New password must be 10–128 characters.'}); return true;
        }
        const hash=await passwordHash(password);
        await db.query('UPDATE portal_accounts SET password_hash=$2,updated_at=NOW() WHERE id=$1',[targetId,hash]);
        await db.query('DELETE FROM portal_sessions WHERE account_id=$1',[targetId]);
        await recordAdminAction(db,actor,targetId,'password_reset');
        send(res,200,{message:'Password changed. The account must sign in again.'}); return true;
      }
      if (action==='grant-admin') {
        await db.query(
          `INSERT INTO portal_admin_roles (account_id,role,granted_by) VALUES ($1,'admin',$2)
           ON CONFLICT (account_id) DO UPDATE SET role='admin',granted_by=$2,created_at=NOW()`,
          [targetId,actor.id]
        );
        await recordAdminAction(db,actor,targetId,'grant_admin');
        send(res,200,{message:target.username+' is now a Portal admin.'}); return true;
      }
      if (action==='revoke-admin') {
        await db.query("DELETE FROM portal_admin_roles WHERE account_id=$1 AND role='admin'",[targetId]);
        await recordAdminAction(db,actor,targetId,'revoke_admin');
        send(res,200,{message:target.username+' no longer has admin access.'}); return true;
      }
      send(res,400,{error:'Unknown admin action.'}); return true;
    }

    if (pathname === '/api/bytes/wallet' && req.method === 'GET') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to view your Bytes wallet.' }); return true; }
      const walletActor = await getAdminActor(db, req);
      await ensureBytesWallet(db, accountId);
      const [wallet, ledger] = await Promise.all([
        db.query('SELECT balance, updated_at FROM portal_bytes_wallets WHERE account_id=$1', [accountId]),
        db.query('SELECT amount, balance_after AS "balanceAfter", entry_type AS "type", description, created_at AS "createdAt" FROM portal_bytes_ledger WHERE account_id=$1 ORDER BY created_at DESC LIMIT 50', [accountId])
      ]);
      const unlimited = walletActor?.role === 'owner';
      send(res, 200, { mode: 'free-beta', paymentsEnabled: false, cashoutsEnabled: false,
        unlimited, balance: unlimited ? null : Number(wallet.rows[0]?.balance || 0), ledger: ledger.rows });
      return true;
    }

    const avatarPurchaseMatch = pathname.match(/^\/api\/bytes\/avatar-items\/([A-Za-z0-9_-]{1,80})\/purchase$/);
    if (avatarPurchaseMatch && req.method === 'POST') {
      const buyerId = await authenticatedAccountId(db, req);
      if (!buyerId) { send(res, 401, { error: 'Sign in to buy avatar items with Bytes.' }); return true; }
      const buyerAdmin = await getAdminActor(db, req);
      const unlimitedBuyer = buyerAdmin?.role === 'owner';
      const body = await readJson(req);
      const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
      if (!/^[A-Za-z0-9_-]{12,80}$/.test(requestId)) {
        send(res, 400, { error: 'A unique purchase request ID is required.' });
        return true;
      }

      const catalog = await readAvatarCatalog();
      const itemId = avatarPurchaseMatch[1];
      let item = catalog.items.find((entry) => entry.id === itemId);
      let developerId = null;
      if (!item) {
        const custom = await db.query(
          `SELECT item_id AS id, name, description, category, style, color,
                  secondary_color AS "secondaryColor", price_bytes AS "priceBytes",
                  account_id AS "creatorAccountId"
           FROM portal_avatar_item_submissions
           WHERE item_id=$1 AND status='approved' LIMIT 1`,
          [itemId]
        );
        const row = custom.rows[0];
        if (row) {
          item = { ...row, priceBytes: Number(row.priceBytes), unlockedByDefault: false, creatorMade: true };
          developerId = row.creatorAccountId;
        }
      }
      if (item) item.priceBytes = Number(item.priceBytes);
      if (!item || item.unlockedByDefault || !Number.isSafeInteger(item.priceBytes) || item.priceBytes < 1) {
        send(res, 404, { error: 'That paid avatar item is not available in the Portal Store.' });
        return true;
      }

      if (!developerId) {
        const store = await db.query(
          "SELECT account_id FROM portal_system_accounts WHERE system_key='portal-avatar-store'"
        );
        developerId = store.rows[0]?.account_id;
      }
      if (!developerId) {
        send(res, 503, { error: 'The Portal Store wallet is not ready yet. Please try again.' });
        return true;
      }

      const client = await db.connect();
      try {
        await client.query('BEGIN');
        await ensureBytesWallet(client, buyerId);
        await client.query(
          'INSERT INTO portal_bytes_wallets (account_id, balance) VALUES ($1,0) ON CONFLICT (account_id) DO NOTHING',
          [developerId]
        );
        const wallet = await client.query(
          'SELECT balance FROM portal_bytes_wallets WHERE account_id=$1 FOR UPDATE',
          [buyerId]
        );
        const currentBalance = Number(wallet.rows[0]?.balance || 0);

        const priorOwnership = await client.query(
          'SELECT 1 FROM portal_avatar_inventory WHERE account_id=$1 AND item_id=$2',
          [buyerId, item.id]
        );
        if (priorOwnership.rowCount) {
          await client.query('COMMIT');
          send(res, 200, { alreadyOwned: true, itemId: item.id, itemName: item.name, balance: unlimitedBuyer ? null : currentBalance, unlimited: unlimitedBuyer });
          return true;
        }

        if (unlimitedBuyer) {
          await client.query('INSERT INTO portal_avatar_inventory (account_id,item_id,transaction_id) VALUES ($1,$2,NULL)', [buyerId,item.id]);
          await recordAdminAction(client,buyerAdmin,buyerId,'owner_avatar_comp',{itemId:item.id});
          await client.query('COMMIT');
          send(res,200,{purchased:true,itemId:item.id,itemName:item.name,spent:0,balance:null,unlimited:true});
          return true;
        }

        const description = `Avatar item: ${item.id}`;
        const priorRequest = await client.query(
          'SELECT id, buyer_id, developer_id, gross_amount, description FROM portal_bytes_transactions WHERE request_key=$1',
          [requestId]
        );
        if (priorRequest.rowCount) {
          const prior = priorRequest.rows[0];
          await client.query('ROLLBACK');
          if (prior.buyer_id !== buyerId || prior.developer_id !== developerId
            || Number(prior.gross_amount) !== item.priceBytes || prior.description !== description) {
            send(res, 409, { error: 'That purchase request ID has already been used.' });
            return true;
          }
          send(res, 409, { error: 'The purchase was recorded, but its item ownership could not be confirmed. Contact Portal support before retrying.' });
          return true;
        }

        const inserted = await client.query(
          `INSERT INTO portal_bytes_transactions
             (request_key, buyer_id, developer_id, gross_amount, developer_amount, platform_amount, description)
           VALUES ($1,$2,$3,$4,0,0,$5)
           ON CONFLICT (request_key) DO NOTHING
           RETURNING id`,
          [requestId, buyerId, developerId, item.priceBytes, description]
        );
        if (!inserted.rowCount) {
          await client.query('ROLLBACK');
          send(res, 409, { error: 'That purchase is already being processed. Refresh your wallet and check your inventory.' });
          return true;
        }

        const debit = await client.query(
          'UPDATE portal_bytes_wallets SET balance=balance-$2, updated_at=NOW() WHERE account_id=$1 AND balance >= $2 RETURNING balance',
          [buyerId, item.priceBytes]
        );
        if (!debit.rowCount) {
          await client.query('ROLLBACK');
          send(res, 402, { error: `Not enough Bytes. ${item.name} costs ${item.priceBytes} B.` });
          return true;
        }

        const { developerAmount, platformAmount } = calculateByteSplit(item.priceBytes);
        const credit = await client.query(
          'UPDATE portal_bytes_wallets SET balance=balance+$2, updated_at=NOW() WHERE account_id=$1 RETURNING balance',
          [developerId, developerAmount]
        );
        if (!credit.rowCount) throw new Error('Portal Store wallet could not be credited.');

        const transactionId = inserted.rows[0].id;
        await client.query(
          'INSERT INTO portal_avatar_inventory (account_id,item_id,transaction_id) VALUES ($1,$2,$3)',
          [buyerId, item.id, transactionId]
        );
        await client.query(
          'UPDATE portal_bytes_transactions SET developer_amount=$2, platform_amount=$3 WHERE id=$1',
          [transactionId, developerAmount, platformAmount]
        );
        await client.query(
          `INSERT INTO portal_bytes_ledger
             (account_id, amount, balance_after, entry_type, description, transaction_id)
           VALUES
             ($1,$2,$3,'avatar_purchase',$4,$5),
             ($6,$7,$8,'developer_earnings',$9,$5)`,
          [buyerId, -item.priceBytes, Number(debit.rows[0].balance), `Bought ${item.name}`, transactionId,
           developerId, developerAmount, Number(credit.rows[0].balance), `Portal Store sale: ${item.name} (80% creator share)`]
        );
        await client.query('COMMIT');
        send(res, 200, {
          purchased: true,
          itemId: item.id,
          itemName: item.name,
          spent: item.priceBytes,
          developerEarned: developerAmount,
          platformShare: platformAmount,
          balance: Number(debit.rows[0].balance), unlimited: false
        });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      return true;
    }

    if (pathname === '/api/bytes/spend' && req.method === 'POST') {
      send(res, 410, { error: 'Direct balance transfers are disabled. Bytes can be spent through actual Portal Store purchases.' });
      return true;
    }


    if (pathname === '/api/marketplace' && req.method === 'GET') {
      const url = new URL(req.url || '/', 'http://portal.local');
      const gameId = url.searchParams.get('gameId') || '';
      const search = (url.searchParams.get('q') || '').trim().slice(0,80);
      const viewerId = await authenticatedAccountId(db, req);
      const result = await db.query(
        `SELECT p.id,p.game_id AS "gameId",p.title,p.description,
                p.product_type AS "productType",p.price_bytes AS "priceBytes",
                a.id AS "creatorAccountId",a.username AS creator,p.created_at AS "createdAt",
                COUNT(i.account_id)::int AS "owners",
                EXISTS(SELECT 1 FROM portal_experience_inventory mine
                       WHERE mine.product_id=p.id AND mine.account_id=$3::uuid) AS owned
         FROM portal_experience_products p
         JOIN portal_accounts a ON a.id=p.creator_id
         LEFT JOIN portal_experience_inventory i ON i.product_id=p.id
         WHERE p.status='approved'
           AND ($1='' OR p.game_id=$1)
           AND ($2='' OR p.title ILIKE '%' || $2 || '%' OR p.description ILIKE '%' || $2 || '%')
         GROUP BY p.id,a.id,a.username
         ORDER BY p.created_at DESC LIMIT 100`,
        [gameId,search,viewerId]
      );
      send(res,200,{products:result.rows.map((row)=>({...row,priceBytes:Number(row.priceBytes)}))});
      return true;
    }


    if (pathname === '/api/marketplace/inventory' && req.method === 'GET') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res,401,{error:'Sign in to see your purchased experience products.'}); return true; }
      const url = new URL(req.url || '/', 'http://portal.local');
      const gameId = url.searchParams.get('gameId') || '';
      const result = await db.query(
        `SELECT p.id,p.game_id AS "gameId",p.title,p.product_type AS "productType",
                i.purchased_at AS "purchasedAt"
         FROM portal_experience_inventory i
         JOIN portal_experience_products p ON p.id=i.product_id
         WHERE i.account_id=$1 AND ($2='' OR p.game_id=$2)
         ORDER BY i.purchased_at DESC LIMIT 200`,
        [accountId,gameId]
      );
      send(res,200,{inventory:result.rows});
      return true;
    }

    if (pathname === '/api/creator/experience-games' && req.method === 'GET') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res,401,{error:'Sign in to list products for your approved experiences.'}); return true; }
      const result = await db.query(
        `SELECT id,title FROM portal_publish_requests
         WHERE account_id=$1 AND status='approved'
         ORDER BY reviewed_at DESC NULLS LAST,submitted_at DESC LIMIT 100`,
        [accountId]
      );
      send(res,200,{games:result.rows.map((row)=>({
        id:'published_'+String(row.id).replaceAll('-',''),
        title:row.title
      }))});
      return true;
    }

    if (pathname === '/api/creator/experience-products' && req.method === 'GET') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res,401,{error:'Sign in to manage your experience products.'}); return true; }
      const result = await db.query(
        `SELECT p.id,p.game_id AS "gameId",p.title,p.description,
                p.product_type AS "productType",p.price_bytes AS "priceBytes",
                p.status,p.moderator_note AS "moderatorNote",
                p.submitted_at AS "submittedAt",p.created_at AS "createdAt",
                COUNT(i.account_id)::int AS "owners",
                (SELECT COUNT(*)::int FROM portal_bytes_transactions t
                 WHERE t.developer_id=p.creator_id AND t.description='Experience product: ' || p.id::text) AS "salesCount",
                (SELECT COALESCE(SUM(t.developer_amount),0) FROM portal_bytes_transactions t
                 WHERE t.developer_id=p.creator_id AND t.description='Experience product: ' || p.id::text) AS "totalEarned"
         FROM portal_experience_products p
         LEFT JOIN portal_experience_inventory i ON i.product_id=p.id
         WHERE p.creator_id=$1
         GROUP BY p.id ORDER BY p.updated_at DESC LIMIT 100`,
        [accountId]
      );
      send(res,200,{products:result.rows.map((row)=>({...row,priceBytes:Number(row.priceBytes),salesCount:Number(row.salesCount||0),totalEarned:Number(row.totalEarned||0)}))});
      return true;
    }

    if (pathname === '/api/creator/experience-products' && req.method === 'POST') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res,401,{error:'Sign in before creating a marketplace listing.'}); return true; }
      const body = await readJson(req,12_000);
      const gameId = typeof body.gameId === 'string' ? body.gameId.trim() : '';
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const description = typeof body.description === 'string' ? body.description.trim() : '';
      const productType = body.productType === 'item' ? 'item' : body.productType === 'pass' ? 'pass' : '';
      const priceBytes = Number(body.priceBytes);
      if (!/^published_[0-9a-f]{32}$/i.test(gameId)) {
        send(res,400,{error:'Marketplace products must belong to one of your approved published experiences.'});
        return true;
      }
      const compact = gameId.slice('published_'.length);
      const publishId = compact.slice(0,8)+'-'+compact.slice(8,12)+'-'+compact.slice(12,16)+'-'+compact.slice(16,20)+'-'+compact.slice(20);
      const ownedGame = await db.query(
        "SELECT 1 FROM portal_publish_requests WHERE id=$1::uuid AND account_id=$2 AND status='approved' LIMIT 1",
        [publishId,accountId]
      );
      if (!ownedGame.rowCount) { send(res,403,{error:'You can only list products for your own approved Portal experiences.'}); return true; }
      if (title.length < 3 || title.length > 80) { send(res,400,{error:'Product title must be between 3 and 80 characters.'}); return true; }
      if (description.length > 600) { send(res,400,{error:'Product description cannot exceed 600 characters.'}); return true; }
      if (!productType) { send(res,400,{error:'Choose a pass or item product type.'}); return true; }
      if (!Number.isSafeInteger(priceBytes) || priceBytes < 1 || priceBytes > 1000000) {
        send(res,400,{error:'Price must be between 1 and 1,000,000 Bytes.'}); return true;
      }
      const productId = typeof body.id === 'string' && /^[0-9a-f-]{36}$/i.test(body.id) ? body.id : '';
      if (productId) {
        const updated = await db.query(
          `UPDATE portal_experience_products
           SET game_id=$3,title=$4,description=$5,product_type=$6,price_bytes=$7,
               status='draft',moderator_note='',submitted_at=NULL,reviewed_at=NULL,
               reviewed_by=NULL,updated_at=NOW()
           WHERE id=$1 AND creator_id=$2 AND status IN ('draft','rejected')
           RETURNING id,game_id AS "gameId",title,description,product_type AS "productType",
                     price_bytes AS "priceBytes",status`,
          [productId,accountId,gameId,title,description,productType,priceBytes]
        );
        if (!updated.rowCount) { send(res,404,{error:'That draft is unavailable or has already been submitted for review.'}); return true; }
        send(res,200,{product:{...updated.rows[0],priceBytes:Number(updated.rows[0].priceBytes)}});
        return true;
      }
      const created = await db.query(
        `INSERT INTO portal_experience_products
           (creator_id,game_id,title,description,product_type,price_bytes,status)
         VALUES ($1,$2,$3,$4,$5,$6,'draft')
         RETURNING id,game_id AS "gameId",title,description,product_type AS "productType",
                   price_bytes AS "priceBytes",status`,
        [accountId,gameId,title,description,productType,priceBytes]
      );
      send(res,201,{product:{...created.rows[0],priceBytes:Number(created.rows[0].priceBytes)},message:'Draft saved. It will remain private until it passes Portal moderation.'});
      return true;
    }

    const experienceSubmit = pathname.match(/^\/api\/creator\/experience-products\/([0-9a-f-]{36})\/submit$/i);
    if (experienceSubmit && req.method === 'POST') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res,401,{error:'Sign in before submitting a marketplace product.'}); return true; }
      const updated = await db.query(
        `UPDATE portal_experience_products
         SET status='pending',submitted_at=NOW(),moderator_note='',updated_at=NOW()
         WHERE id=$1 AND creator_id=$2 AND status IN ('draft','rejected')
         RETURNING id,title,status,submitted_at AS "submittedAt"`,
        [experienceSubmit[1],accountId]
      );
      if (!updated.rowCount) { send(res,404,{error:'That product draft was not found or is already under review.'}); return true; }
      send(res,200,{product:updated.rows[0],message:'Your product is queued for moderation. It will not be purchasable until approved.'});
      return true;
    }

    if (pathname === '/api/creator/moderation/experience-products' && req.method === 'GET') {
      const moderator = await moderatorAccountId(db,req);
      if (!moderator) { send(res,403,{error:'Moderator access is required to review marketplace products.'}); return true; }
      const result = await db.query(
        `SELECT p.id,p.game_id AS "gameId",p.title,p.description,p.product_type AS "productType",
                p.price_bytes AS "priceBytes",p.submitted_at AS "submittedAt",a.username AS creator
         FROM portal_experience_products p
         JOIN portal_accounts a ON a.id=p.creator_id
         WHERE p.status='pending' ORDER BY p.submitted_at ASC LIMIT 100`
      );
      send(res,200,{products:result.rows.map((row)=>({...row,priceBytes:Number(row.priceBytes)}))});
      return true;
    }

    const experienceReview = pathname.match(/^\/api\/creator\/moderation\/experience-products\/([0-9a-f-]{36})\/(approve|reject)$/i);
    if (experienceReview && req.method === 'POST') {
      const moderator = await getAdminActor(db,req);
      if (!moderator) { send(res,403,{error:'Moderator access is required to review marketplace products.'}); return true; }
      const body = await readJson(req);
      const action = experienceReview[2].toLowerCase();
      const note = typeof body.note === 'string' ? body.note.trim().slice(0,500) : '';
      if (action === 'reject' && !note) { send(res,400,{error:'Add a short reason before rejecting a marketplace product.'}); return true; }
      const updated = await db.query(
        `UPDATE portal_experience_products
         SET status=$2,moderator_note=$3,reviewed_at=NOW(),reviewed_by=$4,updated_at=NOW()
         WHERE id=$1 AND status='pending'
         RETURNING id,title,status,moderator_note AS "moderatorNote"`,
        [experienceReview[1],action === 'approve' ? 'approved' : 'rejected',note,moderator.id]
      );
      if (!updated.rowCount) { send(res,404,{error:'That pending marketplace product was not found.'}); return true; }
      await recordAdminAction(db,moderator,null,'experience_product_'+action,{productId:updated.rows[0].id,title:updated.rows[0].title});
      send(res,200,{product:updated.rows[0],message:action === 'approve' ? 'Approved. The experience product is now listed in the Portal Marketplace.' : 'Rejected. The creator can revise and resubmit the draft.'});
      return true;
    }

    if (pathname === '/api/marketplace/purchase' && req.method === 'POST') {
      const buyerId = await authenticatedAccountId(db,req);
      if (!buyerId) { send(res,401,{error:'Sign in before purchasing a Portal experience product.'}); return true; }
      if (rateLimited(req,'marketplace_purchase')) { send(res,429,{error:'Too many marketplace purchase attempts. Try again shortly.'}); return true; }
      const body = await readJson(req,4096);
      const productId = typeof body.productId === 'string' && /^[0-9a-f-]{36}$/i.test(body.productId) ? body.productId : '';
      const requestId = typeof body.requestId === 'string' && /^[A-Za-z0-9_-]{12,60}$/.test(body.requestId) ? 'experience_'+body.requestId : '';
      if (!productId || !requestId) { send(res,400,{error:'A valid marketplace item and purchase request ID are required.'}); return true; }

      const buyerAdmin = await getAdminActor(db,req);
      const unlimitedBuyer = buyerAdmin?.role === 'owner';
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const found = await client.query(
          `SELECT p.id,p.creator_id AS "creatorId",p.title,p.price_bytes AS "priceBytes",
                  p.status,p.game_id AS "gameId"
           FROM portal_experience_products p WHERE p.id=$1 FOR UPDATE`,
          [productId]
        );
        const product = found.rows[0];
        if (!product || product.status !== 'approved') {
          await client.query('ROLLBACK');
          send(res,404,{error:'That experience product is not available in the Portal Marketplace.'});
          return true;
        }
        if (product.creatorId === buyerId) {
          await client.query('ROLLBACK');
          send(res,400,{error:'You cannot purchase your own Portal Marketplace product.'});
          return true;
        }
        const price = Number(product.priceBytes);
        const description = 'Experience product: '+product.id;
        const priorOwnership = await client.query(
          'SELECT 1 FROM portal_experience_inventory WHERE account_id=$1 AND product_id=$2',
          [buyerId,product.id]
        );
        if (priorOwnership.rowCount) {
          const balance = unlimitedBuyer ? null : await client.query('SELECT balance FROM portal_bytes_wallets WHERE account_id=$1',[buyerId]);
          await client.query('COMMIT');
          send(res,200,{alreadyOwned:true,productId:product.id,productTitle:product.title,balance:unlimitedBuyer ? null : Number(balance?.rows[0]?.balance ?? 0),unlimited:unlimitedBuyer});
          return true;
        }

        const priorRequest = await client.query(
          'SELECT id,buyer_id,developer_id,gross_amount,description FROM portal_bytes_transactions WHERE request_key=$1',
          [requestId]
        );
        if (priorRequest.rowCount) {
          const prior = priorRequest.rows[0];
          await client.query('ROLLBACK');
          if (prior.buyer_id !== buyerId || prior.developer_id !== product.creatorId
            || Number(prior.gross_amount) !== price || prior.description !== description) {
            send(res,409,{error:'That marketplace purchase request ID has already been used.'});
            return true;
          }
          send(res,409,{error:'The purchase was recorded but ownership could not be confirmed. Contact Portal support before retrying.'});
          return true;
        }

        if (unlimitedBuyer) {
          await client.query(
            'INSERT INTO portal_experience_inventory (account_id,product_id,transaction_id) VALUES ($1,$2,NULL)',
            [buyerId,product.id]
          );
          await recordAdminAction(client,buyerAdmin,buyerId,'owner_experience_comp',{productId:product.id});
          await client.query('COMMIT');
          send(res,200,{purchased:true,productId:product.id,productTitle:product.title,spent:0,balance:null,unlimited:true});
          return true;
        }

        await ensureBytesWallet(client,buyerId);
        await client.query(
          'INSERT INTO portal_bytes_wallets (account_id,balance) VALUES ($1,0) ON CONFLICT (account_id) DO NOTHING',
          [product.creatorId]
        );
        const wallets = await client.query(
          'SELECT account_id,balance FROM portal_bytes_wallets WHERE account_id=ANY($1::uuid[]) ORDER BY account_id FOR UPDATE',
          [[buyerId,product.creatorId]]
        );
        const buyerWallet = wallets.rows.find((row)=>row.account_id===buyerId);
        const currentBalance = Number(buyerWallet?.balance || 0);
        const debit = await client.query(
          'UPDATE portal_bytes_wallets SET balance=balance-$2,updated_at=NOW() WHERE account_id=$1 AND balance >= $2 RETURNING balance',
          [buyerId,price]
        );
        if (!debit.rowCount) {
          await client.query('ROLLBACK');
          send(res,402,{error:'Not enough Bytes. '+product.title+' costs '+price+' B.'});
          return true;
        }
        const inserted = await client.query(
          `INSERT INTO portal_bytes_transactions
             (request_key,buyer_id,developer_id,gross_amount,developer_amount,platform_amount,description)
           VALUES ($1,$2,$3,$4,0,0,$5) ON CONFLICT (request_key) DO NOTHING RETURNING id`,
          [requestId,buyerId,product.creatorId,price,description]
        );
        if (!inserted.rowCount) {
          await client.query('ROLLBACK');
          send(res,409,{error:'That purchase is already being processed. Refresh your wallet and check your inventory.'});
          return true;
        }
        const {developerAmount,platformAmount}=calculateByteSplit(price);
        const credit = await client.query(
          'UPDATE portal_bytes_wallets SET balance=balance+$2,updated_at=NOW() WHERE account_id=$1 RETURNING balance',
          [product.creatorId,developerAmount]
        );
        if (!credit.rowCount) throw new Error('The creator wallet could not be credited.');
        const transactionId=inserted.rows[0].id;
        await client.query(
          'INSERT INTO portal_experience_inventory (account_id,product_id,transaction_id) VALUES ($1,$2,$3)',
          [buyerId,product.id,transactionId]
        );
        await client.query(
          'UPDATE portal_bytes_transactions SET developer_amount=$2,platform_amount=$3 WHERE id=$1',
          [transactionId,developerAmount,platformAmount]
        );
        await client.query(
          `INSERT INTO portal_bytes_ledger
             (account_id,amount,balance_after,entry_type,description,transaction_id)
           VALUES
             ($1,$2,$3,'experience_purchase',$4,$5),
             ($6,$7,$8,'developer_earnings',$9,$5)`,
          [buyerId,-price,Number(debit.rows[0].balance),'Bought '+product.title,transactionId,
           product.creatorId,developerAmount,Number(credit.rows[0].balance),'Marketplace sale: '+product.title+' (80% creator share)']
        );
        await client.query('COMMIT');
        send(res,200,{
          purchased:true,productId:product.id,productTitle:product.title,
          spent:price,developerEarned:developerAmount,platformShare:platformAmount,
          balance:Number(debit.rows[0].balance),unlimited:false
        });
      } catch(error) {
        await client.query('ROLLBACK').catch(()=>{});
        throw error;
      } finally {
        client.release();
      }
      return true;
    }

    if (pathname === '/api/creator/publish-requests' && req.method === 'GET') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to view your publishing requests.' }); return true; }
      const result = await db.query(
        `SELECT id, title, description, status, moderator_note AS "moderatorNote",
                submitted_at AS "submittedAt", reviewed_at AS "reviewedAt"
         FROM portal_publish_requests WHERE account_id=$1 ORDER BY submitted_at DESC LIMIT 50`,
        [accountId]
      );
      send(res, 200, { requests: result.rows });
      return true;
    }

    if (pathname === '/api/creator/publish-requests' && req.method === 'POST') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in before requesting publication.' }); return true; }
      const body = await readJson(req, 2 * 1024 * 1024);
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const description = typeof body.description === 'string' ? body.description.trim() : '';
      const project = body.project;
      if (title.length < 3 || title.length > 60) { send(res, 400, { error: 'Game title must be between 3 and 60 characters.' }); return true; }
      if (description.length > 2000) { send(res, 400, { error: 'Description cannot exceed 2,000 characters.' }); return true; }
      if (!validatePublishProject(project)) {
        send(res, 400, { error: 'The submitted file is not a valid Portal location.' });
        return true;
      }
      const projectText = JSON.stringify(project);
      if (Buffer.byteLength(projectText, 'utf8') > 1500000) { send(res, 413, { error: 'Game project is too large for a publishing request.' }); return true; }
      const result = await db.query(
        `INSERT INTO portal_publish_requests (account_id, title, description, project)
         VALUES ($1,$2,$3,$4::jsonb)
         RETURNING id, title, description, status, submitted_at AS "submittedAt"`,
        [accountId, title, description, projectText]
      );
      send(res, 201, { request: result.rows[0], message: 'Your game is queued for Portal review. It is not public yet.' });
      return true;
    }

    if (pathname === '/api/creator/avatar-items' && req.method === 'GET') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to manage your avatar items.' }); return true; }
      const result = await db.query(
        `SELECT id,item_id,name,description,category,style,color,secondary_color,
                price_bytes,custom_geometry,status,fee_bytes,fee_state,moderator_note,submitted_at,created_at,updated_at
         FROM portal_avatar_item_submissions
         WHERE account_id=$1 ORDER BY updated_at DESC LIMIT 100`,
        [accountId]
      );
      send(res, 200, { items: result.rows.map(avatarItemSubmissionRow) });
      return true;
    }

    if (pathname === '/api/creator/avatar-items' && req.method === 'POST') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in before saving an avatar item.' }); return true; }
      const body = await readJson(req, 16000);
      const item = validateAvatarItemDraft(body);
      const draftId = typeof body.id === 'string' && /^[0-9a-f-]{36}$/i.test(body.id) ? body.id : '';
      if (draftId) {
        const existing = await db.query(
          'SELECT item_id FROM portal_avatar_item_submissions WHERE id=$1 AND account_id=$2 AND status IN (\'draft\',\'rejected\')',
          [draftId,accountId]
        );
        if (!existing.rowCount) { send(res, 404, { error: 'That draft is unavailable or has already been submitted.' }); return true; }
        const suffix = String(existing.rows[0].item_id).split('_').at(-1);
        const itemId = avatarItemId(item.category,item.style,item.color,item.secondaryColor,/^[a-f0-9]{8}$/i.test(suffix) ? suffix : randomBytes(4).toString('hex'));
        const result = await db.query(
          `UPDATE portal_avatar_item_submissions
           SET item_id=$3,name=$4,description=$5,category=$6,style=$7,color=$8,
               secondary_color=$9,price_bytes=$10,custom_geometry=$11,status='draft',fee_bytes=0,
               fee_state='none',moderator_note='',submitted_at=NULL,reviewed_at=NULL,
               reviewed_by=NULL,updated_at=NOW()
           WHERE id=$1 AND account_id=$2 AND status IN ('draft','rejected')
           RETURNING id,item_id,name,description,category,style,color,secondary_color,
                     price_bytes,custom_geometry,status,fee_bytes,fee_state,moderator_note,submitted_at,created_at,updated_at`,
          [draftId,accountId,itemId,item.name,item.description,item.category,item.style,item.color,item.secondaryColor,item.priceBytes,JSON.stringify(item.customGeometry)]
        );
        if (!result.rowCount) { send(res, 404, { error: 'That draft is unavailable or has already been submitted.' }); return true; }
        send(res, 200, { item: avatarItemSubmissionRow(result.rows[0]) });
        return true;
      }

      const itemId = avatarItemId(item.category,item.style,item.color,item.secondaryColor,randomBytes(4).toString('hex'));
      const result = await db.query(
        `INSERT INTO portal_avatar_item_submissions
           (item_id,account_id,name,description,category,style,color,secondary_color,price_bytes,custom_geometry,status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'draft')
         RETURNING id,item_id,name,description,category,style,color,secondary_color,
                   price_bytes,custom_geometry,status,fee_bytes,fee_state,moderator_note,submitted_at,created_at,updated_at`,
        [itemId,accountId,item.name,item.description,item.category,item.style,item.color,item.secondaryColor,item.priceBytes,JSON.stringify(item.customGeometry)]
      );
      send(res, 201, { item: avatarItemSubmissionRow(result.rows[0]), message: 'Draft saved. It is private until you submit it for review.' });
      return true;
    }

    const avatarItemSubmit = pathname.match(/^\/api\/creator\/avatar-items\/([0-9a-f-]{36})\/submit$/i);
    if (avatarItemSubmit && req.method === 'POST') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in before submitting an avatar item.' }); return true; }
      if (rateLimited(req, 'avatar_item_submit')) { send(res, 429, { error: 'Too many avatar submissions. Try again later.' }); return true; }
      const itemUuid = avatarItemSubmit[1];
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const found = await client.query(
          'SELECT * FROM portal_avatar_item_submissions WHERE id=$1 AND account_id=$2 AND status=\'draft\' FOR UPDATE',
          [itemUuid,accountId]
        );
        const draft = found.rows[0];
        if (!draft) {
          await client.query('ROLLBACK');
          send(res, 404, { error: 'Save this avatar item as a draft before submitting it.' });
          return true;
        }
        if (!Array.isArray(draft.custom_geometry) || draft.custom_geometry.length < 1) {
          await client.query('ROLLBACK');
          send(res, 400, { error: 'Add at least one 3D shape to your item before submitting it.' });
          return true;
        }
        const catalog = await readAvatarCatalog();
        const fee = Number(catalog.uploadPolicy?.feesByCategory?.[draft.category]);
        if (!Number.isSafeInteger(fee) || fee < 0) throw new Error('The avatar item submission fee is not configured.');
        const submitActor = await getAdminActor(client, req);
        const ownerFree = submitActor?.role === 'owner';
        let balanceAfter = null;
        if (!ownerFree && fee > 0) {
          await ensureBytesWallet(client,accountId);
          const wallet = await client.query(
            'SELECT balance FROM portal_bytes_wallets WHERE account_id=$1 FOR UPDATE',
            [accountId]
          );
          if (Number(wallet.rows[0]?.balance || 0) < fee) {
            await client.query('ROLLBACK');
            send(res, 402, { error: `Submitting a ${draft.category} item costs ${fee} Bytes. You do not have enough.` });
            return true;
          }
          const debit = await client.query(
            'UPDATE portal_bytes_wallets SET balance=balance-$2,updated_at=NOW() WHERE account_id=$1 RETURNING balance',
            [accountId,fee]
          );
          balanceAfter = Number(debit.rows[0].balance);
          await client.query(
            `INSERT INTO portal_bytes_ledger (account_id,amount,balance_after,entry_type,description)
             VALUES ($1,$2,$3,'avatar_item_fee',$4)`,
            [accountId,-fee,balanceAfter,`Reserved ${fee} Bytes to review ${draft.name}`]
          );
        }
        const updated = await client.query(
          `UPDATE portal_avatar_item_submissions
           SET status='pending',fee_bytes=$2,fee_state=$3,submitted_at=NOW(),
               moderator_note='',updated_at=NOW()
           WHERE id=$1
           RETURNING id,item_id,name,description,category,style,color,secondary_color,
                     price_bytes,status,fee_bytes,fee_state,moderator_note,submitted_at,created_at,updated_at`,
          [itemUuid,ownerFree ? 0 : fee,ownerFree || fee === 0 ? 'captured' : 'reserved']
        );
        await client.query('COMMIT');
        send(res, 200, { item: avatarItemSubmissionRow(updated.rows[0]), balance: balanceAfter, fee: ownerFree ? 0 : fee, message: 'Avatar item submitted for review. It will not appear in the shop until approved.' });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      return true;
    }

    const avatarItemDelete = pathname.match(/^\/api\/creator\/avatar-items\/([0-9a-f-]{36})$/i);
    if (avatarItemDelete && req.method === 'DELETE') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to remove an avatar draft.' }); return true; }
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const found = await client.query(
          'SELECT * FROM portal_avatar_item_submissions WHERE id=$1 AND account_id=$2 FOR UPDATE',
          [avatarItemDelete[1],accountId]
        );
        const row = found.rows[0];
        if (!row || !['draft','rejected','pending'].includes(row.status)) {
          await client.query('ROLLBACK');
          send(res, 404, { error: 'Only drafts or requests still waiting for review can be removed.' });
          return true;
        }
        let refunded = 0;
        if (row.status === 'pending' && row.fee_state === 'reserved' && Number(row.fee_bytes) > 0) {
          await ensureBytesWallet(client,accountId);
          const credit = await client.query(
            'UPDATE portal_bytes_wallets SET balance=balance+$2,updated_at=NOW() WHERE account_id=$1 RETURNING balance',
            [accountId,Number(row.fee_bytes)]
          );
          refunded = Number(row.fee_bytes);
          await client.query(
            `INSERT INTO portal_bytes_ledger (account_id,amount,balance_after,entry_type,description)
             VALUES ($1,$2,$3,'avatar_item_refund',$4)`,
            [accountId,refunded,Number(credit.rows[0].balance),`Released review fee for ${row.name}`]
          );
        }
        await client.query('DELETE FROM portal_avatar_item_submissions WHERE id=$1',[row.id]);
        await client.query('COMMIT');
        send(res,200,{deleted:true,refunded});
      } catch(error) {
        await client.query('ROLLBACK').catch(()=>{});
        throw error;
      } finally {
        client.release();
      }
      return true;
    }

    if (pathname === '/api/creator/moderation/avatar-items' && req.method === 'GET') {
      const moderator = await getAdminActor(db,req);
      if (!moderator) { send(res,403,{error:'Moderator access is required to review avatar items.'}); return true; }
      const result = await db.query(
        `SELECT r.id,r.item_id AS "itemId",r.name,r.description,r.category,r.style,r.color,
                r.secondary_color AS "secondaryColor",r.price_bytes AS "priceBytes",
                r.fee_bytes AS "feeBytes",r.custom_geometry AS "customGeometry",
                a.username AS creator,r.submitted_at AS "submittedAt"
         FROM portal_avatar_item_submissions r
         JOIN portal_accounts a ON a.id=r.account_id
         WHERE r.status='pending' ORDER BY r.submitted_at ASC LIMIT 100`
      );
      send(res,200,{items:result.rows.map(row=>({...row,priceBytes:Number(row.priceBytes),feeBytes:Number(row.feeBytes)}))});
      return true;
    }

    const avatarItemReview = pathname.match(/^\/api\/creator\/moderation\/avatar-items\/([0-9a-f-]{36})\/(approve|reject)$/i);
    if (avatarItemReview && req.method === 'POST') {
      const moderator = await getAdminActor(db,req);
      if (!moderator) { send(res,403,{error:'Moderator access is required to review avatar items.'}); return true; }
      const noteBody = await readJson(req);
      const note = typeof noteBody.note === 'string' ? noteBody.note.trim().slice(0,500) : '';
      const action = avatarItemReview[2].toLowerCase();
      if (action === 'reject' && !note) { send(res,400,{error:'Add a short reason before rejecting an avatar item.'}); return true; }
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const found = await client.query(
          'SELECT * FROM portal_avatar_item_submissions WHERE id=$1 AND status=\'pending\' FOR UPDATE',
          [avatarItemReview[1]]
        );
        const row = found.rows[0];
        if (!row) {
          await client.query('ROLLBACK');
          send(res,404,{error:'That pending avatar item was not found.'});
          return true;
        }
        let refunded = 0;
        if (action === 'reject' && row.fee_state === 'reserved' && Number(row.fee_bytes) > 0) {
          await ensureBytesWallet(client,row.account_id);
          const credit = await client.query(
            'UPDATE portal_bytes_wallets SET balance=balance+$2,updated_at=NOW() WHERE account_id=$1 RETURNING balance',
            [row.account_id,Number(row.fee_bytes)]
          );
          refunded = Number(row.fee_bytes);
          await client.query(
            `INSERT INTO portal_bytes_ledger (account_id,amount,balance_after,entry_type,description)
             VALUES ($1,$2,$3,'avatar_item_refund',$4)`,
            [row.account_id,refunded,Number(credit.rows[0].balance),`Refunded review fee for rejected item ${row.name}`]
          );
        }
        const newStatus = action === 'approve' ? 'approved' : 'rejected';
        const updated = await client.query(
          `UPDATE portal_avatar_item_submissions
           SET status=$2,fee_state=$3,moderator_note=$4,reviewed_at=NOW(),
               reviewed_by=$5,updated_at=NOW()
           WHERE id=$1
           RETURNING id,item_id,name,status,moderator_note,reviewed_at`,
          [row.id,newStatus,action === 'approve' ? (row.fee_state === 'reserved' ? 'captured' : row.fee_state) : (row.fee_state === 'reserved' ? 'refunded' : row.fee_state),note,moderator.id]
        );
        if (action === 'approve') {
          await client.query(
            'INSERT INTO portal_avatar_inventory (account_id,item_id,transaction_id) VALUES ($1,$2,NULL) ON CONFLICT (account_id,item_id) DO NOTHING',
            [row.account_id,row.item_id]
          );
        }
        await recordAdminAction(client,moderator,row.account_id,'avatar_item_'+action,{itemId:row.item_id,name:row.name,refunded});
        await client.query('COMMIT');
        send(res,200,{item:updated.rows[0],refunded,message:action === 'approve' ? 'Approved. The creator item is now in the Avatar shop.' : 'Rejected. The reserved submission fee has been refunded.'});
      } catch(error) {
        await client.query('ROLLBACK').catch(()=>{});
        throw error;
      } finally {
        client.release();
      }
      return true;
    }

    if (pathname === '/api/creator/moderation/publish-requests' && req.method === 'GET') {
      const moderatorId = await moderatorAccountId(db, req);
      if (!moderatorId) { send(res, 403, { error: 'Moderator access is not enabled for this account.' }); return true; }
      const result = await db.query(
        `SELECT r.id, r.title, r.description, r.project, r.status,
                r.submitted_at AS "submittedAt", a.username AS creator
         FROM portal_publish_requests r
         JOIN portal_accounts a ON a.id=r.account_id
         WHERE r.status='pending'
         ORDER BY r.submitted_at ASC LIMIT 100`
      );
      send(res, 200, { requests: result.rows });
      return true;
    }

    const moderationAction = pathname.match(/^\/api\/creator\/moderation\/publish-requests\/([0-9a-f-]{36})\/(approve|reject)$/i);
    if (moderationAction && req.method === 'POST') {
      const moderatorId = await moderatorAccountId(db, req);
      if (!moderatorId) { send(res, 403, { error: 'Moderator access is not enabled for this account.' }); return true; }
      const [, requestId, action] = moderationAction;
      const body = await readJson(req);
      const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
      const result = await db.query(
        `UPDATE portal_publish_requests
         SET status=$2, moderator_note=$3, reviewed_at=NOW(), reviewed_by=$4
         WHERE id=$1 AND status='pending'
         RETURNING id, title, status, moderator_note AS "moderatorNote", reviewed_at AS "reviewedAt"`,
        [requestId, action.toLowerCase() === 'approve' ? 'approved' : 'rejected', note, moderatorId]
      );
      if (!result.rowCount) { send(res, 404, { error: 'That pending publishing request was not found.' }); return true; }
      send(res, 200, { request: result.rows[0], message: action.toLowerCase() === 'approve'
        ? 'Approved and published! The game is now in the public Portal catalogue for everyone.'
        : 'Rejected. The game remains unpublished.' });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/accounts/register') {
      if (rateLimited(req, 'register')) { send(res, 429, { error: 'Too many registration attempts. Try again later.' }); return true; }
      const body = await readJson(req);
      const username = typeof body.username === 'string' ? body.username.trim() : '';
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = body.password;
      if (!validUsername(username)) { send(res, 400, { error: 'Username must be 3–20 characters and use letters, numbers or underscores.' }); return true; }
      if (!validEmail(email)) { send(res, 400, { error: 'Enter a valid email address.' }); return true; }
      if (typeof password !== 'string' || password.length < 10 || password.length > 128) {
        send(res, 400, { error: 'Password must be at least 10 characters and no more than 128.' }); return true;
      }
      const hash = await passwordHash(password);
      try {
        const created = await db.query(
          'INSERT INTO portal_accounts (username, username_normalized, email, email_normalized, password_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id, username, email, created_at',
          [username, username.toLowerCase(), email, email, hash]
        );
        const session = await createSession(db, created.rows[0].id);
        send(res, 201, { account: publicAccount(created.rows[0]), session });
      } catch (error) {
        if (error.code === '23505') send(res, 409, { error: 'That username or email is already registered.' });
        else throw error;
      }
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/accounts/login') {
      if (rateLimited(req, 'login')) { send(res, 429, { error: 'Too many login attempts. Try again later.' }); return true; }
      const body = await readJson(req);
      const identity = typeof body.identity === 'string' ? body.identity.trim().toLowerCase() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      if (!password || password.length > 128) { send(res, 400, { error: 'Enter a password of no more than 128 characters.' }); return true; }
      const result = await db.query(
        `SELECT a.id,a.username,a.email,a.created_at,a.password_hash,
                COALESCE(ar.role,'player') AS admin_role,(b.account_id IS NOT NULL) AS is_banned
         FROM portal_accounts a
         LEFT JOIN portal_admin_roles ar ON ar.account_id=a.id
         LEFT JOIN portal_account_bans b ON b.account_id=a.id
         WHERE a.username_normalized=$1 OR a.email_normalized=$1 LIMIT 1`,
        [identity]
      );
      const row = result.rows[0];
      const valid = row ? await verifyPassword(password, row.password_hash) : await verifyPassword(password || 'invalid-password-placeholder', 'scrypt:00000000000000000000000000000000:' + '0'.repeat(128));
      if (!row || !valid) { send(res, 401, { error: 'Email/username or password is incorrect.' }); return true; }
      if (row.is_banned) { send(res, 403, { error: 'This Portal account is banned. Contact Portal support if you think this is a mistake.' }); return true; }
      const session = await createSession(db, row.id);
      send(res, 200, { account: publicAccount(row), session });
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/accounts/me') {
      const token = bearer(req);
      if (!token) { send(res, 401, { error: 'Sign in to continue.' }); return true; }
      const result = await db.query(
        `SELECT a.id,a.username,a.email,a.created_at,COALESCE(ar.role,'player') AS admin_role
         FROM portal_sessions s JOIN portal_accounts a ON a.id=s.account_id
         LEFT JOIN portal_admin_roles ar ON ar.account_id=a.id
         WHERE s.token_hash=$1 AND s.expires_at>NOW()`,
        [tokenHash(token)]
      );
      if (!result.rows[0]) { send(res, 401, { error: 'Your session has expired. Please sign in again.' }); return true; }
      await db.query('UPDATE portal_sessions SET last_used_at=NOW() WHERE token_hash=$1', [tokenHash(token)]);
      send(res, 200, { account: publicAccount(result.rows[0]) });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/accounts/logout') {
      const token = bearer(req);
      if (token) await db.query('DELETE FROM portal_sessions WHERE token_hash=$1', [tokenHash(token)]);
      send(res, 200, { ok: true });
      return true;
    }

    if (pathname === '/api/social/friends' && req.method === 'GET') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to see your friends.' }); return true; }
      const [friends, incoming, outgoing] = await Promise.all([
        db.query(`
          SELECT a.id, a.username, f.created_at AS "since"
          FROM portal_friends f
          JOIN portal_accounts a ON a.id = CASE WHEN f.account_a=$1 THEN f.account_b ELSE f.account_a END
          WHERE f.account_a=$1 OR f.account_b=$1
          ORDER BY a.username_normalized
        `, [accountId]),
        db.query(`
          SELECT r.id, a.id AS "accountId", a.username, r.created_at AS "sentAt"
          FROM portal_friend_requests r
          JOIN portal_accounts a ON a.id=r.sender_id
          WHERE r.recipient_id=$1 AND r.status='pending'
          ORDER BY r.created_at DESC
        `, [accountId]),
        db.query(`
          SELECT r.id, a.id AS "accountId", a.username, r.created_at AS "sentAt"
          FROM portal_friend_requests r
          JOIN portal_accounts a ON a.id=r.recipient_id
          WHERE r.sender_id=$1 AND r.status='pending'
          ORDER BY r.created_at DESC
        `, [accountId])
      ]);
      send(res, 200, { friends: friends.rows, incoming: incoming.rows, outgoing: outgoing.rows });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/social/requests') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to send a friend request.' }); return true; }
      if (rateLimited(req, 'friend_request')) { send(res, 429, { error: 'Too many friend requests. Try again later.' }); return true; }
      const body = await readJson(req);
      const username = typeof body.username === 'string' ? body.username.trim() : '';
      if (!validUsername(username)) { send(res, 400, { error: 'Enter a username with 3–20 letters, numbers or underscores.' }); return true; }
      const target = await db.query(
        'SELECT id, username FROM portal_accounts WHERE username_normalized=$1',
        [username.toLowerCase()]
      );
      const recipient = target.rows[0];
      if (!recipient) { send(res, 404, { error: 'No Portal account has that username.' }); return true; }
      if (recipient.id === accountId) { send(res, 400, { error: 'You cannot add yourself.' }); return true; }
      const pair = await db.query(
        'SELECT 1 FROM portal_friends WHERE account_a=LEAST($1::uuid,$2::uuid) AND account_b=GREATEST($1::uuid,$2::uuid)',
        [accountId, recipient.id]
      );
      if (pair.rowCount) { send(res, 409, { error: 'You are already friends.' }); return true; }
      const reverse = await db.query(
        `SELECT id FROM portal_friend_requests
         WHERE sender_id=$1 AND recipient_id=$2 AND status='pending'`,
        [recipient.id, accountId]
      );
      if (reverse.rowCount) { send(res, 409, { error: `${recipient.username} has already sent you a request. Accept it in Friend Requests.` }); return true; }
      const inserted = await db.query(`
        INSERT INTO portal_friend_requests (sender_id, recipient_id, status)
        VALUES ($1,$2,'pending')
        ON CONFLICT (sender_id, recipient_id) DO UPDATE
          SET status='pending', created_at=NOW()
          WHERE portal_friend_requests.status='declined'
        RETURNING id, created_at
      `, [accountId, recipient.id]);
      if (!inserted.rowCount) { send(res, 409, { error: 'A friend request is already waiting for this person.' }); return true; }
      send(res, 201, { request: { id: inserted.rows[0].id, username: recipient.username, sentAt: inserted.rows[0].created_at } });
      return true;
    }

    const requestAction = pathname.match(/^\/api\/social\/requests\/([0-9a-f-]{36})\/(accept|decline)$/i);
    if (requestAction && req.method === 'POST') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to manage friend requests.' }); return true; }
      const [, requestId, action] = requestAction;
      const updated = await db.query(
        `UPDATE portal_friend_requests
         SET status=$1
         WHERE id=$2 AND recipient_id=$3 AND status='pending'
         RETURNING sender_id, recipient_id`,
        [action === 'accept' ? 'accepted' : 'declined', requestId, accountId]
      );
      if (!updated.rowCount) { send(res, 404, { error: 'That friend request is no longer available.' }); return true; }
      if (action === 'accept') {
        const { sender_id: senderId, recipient_id: recipientId } = updated.rows[0];
        await db.query(`
          INSERT INTO portal_friends (account_a, account_b)
          VALUES (LEAST($1::uuid,$2::uuid), GREATEST($1::uuid,$2::uuid))
          ON CONFLICT DO NOTHING
        `, [senderId, recipientId]);
        send(res, 200, { accepted: true });
      } else {
        send(res, 200, { declined: true });
      }
      return true;
    }



    if (pathname === '/api/social/profile' && req.method === 'GET') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to view friend profiles.' }); return true; }
      const url = new URL(req.url || '/', 'http://portal.local');
      const friendId = url.searchParams.get('friend') || '';
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(friendId) || friendId === accountId) {
        send(res, 400, { error: 'Choose a valid Portal friend.' }); return true;
      }
      const friendship = await db.query(
        'SELECT 1 FROM portal_friends WHERE account_a=LEAST($1::uuid,$2::uuid) AND account_b=GREATEST($1::uuid,$2::uuid)',
        [accountId, friendId]
      );
      if (!friendship.rowCount) {
        send(res, 403, { error: 'Player profiles are only available between accepted Portal friends.' });
        return true;
      }
      const [profile, summary, worlds] = await Promise.all([
        db.query(
          'SELECT a.username, a.created_at AS "memberSince", COALESCE(v.selections, \'{}\'::jsonb) AS avatar ' +
          'FROM portal_accounts a LEFT JOIN portal_avatars v ON v.account_id=a.id WHERE a.id=$1',
          [friendId]
        ),
        db.query(
          'SELECT COALESCE(p.xp,0) AS xp, COALESCE(p.total_visits,0) AS "totalVisits", ' +
          '(SELECT COUNT(*) FROM portal_passport_worlds w WHERE w.account_id=$1) AS "uniqueWorlds", ' +
          '(SELECT COALESCE(w.visit_count,0) FROM portal_passport_worlds w WHERE w.account_id=$1 AND w.game_id=\'portal-plaza\') AS "nexusVisits" ' +
          'FROM portal_accounts a LEFT JOIN portal_passports p ON p.account_id=a.id WHERE a.id=$1',
          [friendId]
        ),
        db.query(
          'SELECT game_id AS "gameId", last_visited_at AS "lastVisitedAt", visit_count AS "visitCount" ' +
          'FROM portal_passport_worlds WHERE account_id=$1 ORDER BY last_visited_at DESC LIMIT 5',
          [friendId]
        )
      ]);
      if (!profile.rows[0]) { send(res, 404, { error: 'That Portal account could not be found.' }); return true; }
      const row = summary.rows[0] || {};
      const xp = Math.max(0, Number(row.xp) || 0);
      const totalVisits = Math.max(0, Number(row.totalVisits) || 0);
      const uniqueWorlds = Math.max(0, Number(row.uniqueWorlds) || 0);
      const nexusVisits = Math.max(0, Number(row.nexusVisits) || 0);
      const level = Math.floor(xp / 250) + 1;
      const title = level >= 25 ? 'Portal Legend' : level >= 12 ? 'Nexus Vanguard'
        : level >= 6 ? 'World Walker' : level >= 3 ? 'Gate Runner' : 'New Arrival';
      const badges = [
        { id: 'first-gate', name: 'First Gate', description: 'Enter your first Portal world.', progress: Math.min(uniqueWorlds, 1), goal: 1 },
        { id: 'atlas-explorer', name: 'Atlas Explorer', description: 'Discover five different worlds.', progress: Math.min(uniqueWorlds, 5), goal: 5 },
        { id: 'nexus-regular', name: 'Nexus Regular', description: 'Visit Portal Nexus three times.', progress: Math.min(nexusVisits, 3), goal: 3 },
        { id: 'world-hopper', name: 'World Hopper', description: 'Make twenty world visits.', progress: Math.min(totalVisits, 20), goal: 20 }
      ].map((badge) => ({ ...badge, unlocked: badge.progress >= badge.goal }));
      send(res, 200, {
        profile: {
          username: profile.rows[0].username,
          memberSince: profile.rows[0].memberSince,
          avatar: profile.rows[0].avatar && Object.keys(profile.rows[0].avatar).length ? profile.rows[0].avatar : { face: 'face-classic', hair: 'hair-short', torso: 'torso-portal-tee', pants: 'pants-classic', accessory: 'accessory-none' },
          xp, level, title, totalVisits, uniqueWorlds,
          badges, worlds: worlds.rows
        }
      });
      return true;
    }

    if (pathname === '/api/social/presence' && req.method === 'GET') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to see friend activity.' }); return true; }
      const friends = await db.query(
        'SELECT CASE WHEN account_a=$1 THEN account_b ELSE account_a END AS id ' +
        'FROM portal_friends WHERE account_a=$1 OR account_b=$1 ORDER BY id LIMIT 250',
        [accountId]
      );
      const friendIds = friends.rows.map((row) => row.id);
      const presence = clusterBus?.listAccountPresence
        ? await clusterBus.listAccountPresence(friendIds)
        : (roomHub?.listAccountPresence?.(friendIds) || []);
      send(res, 200, { presence });
      return true;
    }


    if (pathname === '/api/creator/models' && req.method === 'GET') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to view your model library.' }); return true; }
      const result = await db.query(
        `SELECT id,name,description,category,file_size AS "fileSize",mesh_count AS "meshCount",
                skin_count AS "skinCount",joint_count AS "jointCount",animation_count AS "animationCount",
                texture_count AS "textureCount",status,moderator_note AS "moderatorNote",
                submitted_at AS "submittedAt",created_at AS "createdAt"
         FROM portal_model_assets WHERE creator_id=$1 ORDER BY created_at DESC LIMIT 50`,
        [accountId]
      );
      send(res, 200, { models: result.rows.map(portalModelAssetRow) });
      return true;
    }

    if (pathname === '/api/creator/models' && req.method === 'POST') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in before importing a model.' }); return true; }
      if (rateLimited(req, 'portal_model_upload')) { send(res, 429, { error: 'Portal limits model submissions. Try again later.' }); return true; }
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      if (!contentType.startsWith('model/gltf-binary') && !contentType.startsWith('application/octet-stream')) {
        send(res, 415, { error: 'Upload a binary .glb model. Other file formats are not accepted.' }); return true;
      }
      const requestUrl = new URL(req.url || '/', 'http://portal.local');
      const name = String(requestUrl.searchParams.get('name') || '').trim();
      const description = String(requestUrl.searchParams.get('description') || '').trim();
      const category = String(requestUrl.searchParams.get('category') || '').trim().toLowerCase();
      const rightsConfirmed = requestUrl.searchParams.get('rightsConfirmed') === 'true';
      if (!rightsConfirmed) { send(res, 400, { error: 'Confirm that you created this model or have permission to upload and share it.' }); return true; }
      if (name.length < 2 || name.length > 64) { send(res, 400, { error: 'Model names must be between 2 and 64 characters.' }); return true; }
      if (description.length > 320) { send(res, 400, { error: 'Model descriptions cannot exceed 320 characters.' }); return true; }
      if (!/^[\p{L}\p{N} _.'-]+$/u.test(name)) { send(res, 400, { error: 'Use only letters, numbers, spaces and simple punctuation in model names.' }); return true; }
      const bytes = await readBinary(req, 12 * 1024 * 1024);
      const info = inspectPortalModelGlb(bytes, category);
      const quota = await db.query('SELECT COUNT(*)::int AS count,COALESCE(SUM(file_size),0)::bigint AS bytes FROM portal_model_assets WHERE creator_id=$1',[accountId]);
      if (Number(quota.rows[0]?.count || 0) >= 20 || Number(quota.rows[0]?.bytes || 0) + bytes.length > 60 * 1024 * 1024) {
        send(res, 429, { error: 'Your model library is full. The limit is 20 models or 60 MB per account.' }); return true;
      }
      const result = await db.query(
        `INSERT INTO portal_model_assets
          (creator_id,name,description,category,file_data,file_size,mesh_count,skin_count,animation_count,texture_count,joint_count,status,creator_confirmed_rights)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pending',TRUE)
         RETURNING id,name,description,category,file_size AS "fileSize",mesh_count AS "meshCount",
                   skin_count AS "skinCount",joint_count AS "jointCount",animation_count AS "animationCount",
                   texture_count AS "textureCount",status,submitted_at AS "submittedAt",created_at AS "createdAt"`,
        [accountId,name,description,category,bytes,bytes.length,info.meshCount,info.skinCount,info.animationCount,info.textureCount,info.jointCount]
      );
      send(res, 201, { model:portalModelAssetRow(result.rows[0]), message:'Model submitted for review. It will stay private until Portal approves it.' });
      return true;
    }

    if (pathname === '/api/creator/models' && req.method !== 'GET' && req.method !== 'POST') {
      send(res, 405, { error: 'Use GET to view your models or POST to submit a GLB.' }); return true;
    }

    if (pathname === '/api/creator/moderation/models' && req.method === 'GET') {
      const moderator = await getAdminActor(db, req);
      if (!moderator) { send(res, 403, { error: 'Portal moderator access is required to review 3D models.' }); return true; }
      const result = await db.query(
        `SELECT m.id,m.name,m.description,m.category,m.file_size AS "fileSize",
                m.mesh_count AS "meshCount",m.skin_count AS "skinCount",m.joint_count AS "jointCount",
                m.animation_count AS "animationCount",m.texture_count AS "textureCount",
                m.creator_confirmed_rights AS "rightsConfirmed",m.status,m.submitted_at AS "submittedAt",a.username AS creator
         FROM portal_model_assets m JOIN portal_accounts a ON a.id=m.creator_id
         WHERE m.status='pending' ORDER BY m.submitted_at ASC LIMIT 100`
      );
      send(res, 200, { models:result.rows.map(portalModelAssetRow) }); return true;
    }

    const modelModerationContent = pathname.match(/^\/api\/creator\/moderation\/models\/([0-9a-f-]{36})\/content$/i);
    if (modelModerationContent && req.method === 'GET') {
      const moderator = await getAdminActor(db, req);
      if (!moderator) { send(res, 403, { error: 'Portal moderator access is required to preview pending models.' }); return true; }
      const result = await db.query("SELECT file_data FROM portal_model_assets WHERE id=$1 AND status='pending' LIMIT 1",[modelModerationContent[1]]);
      if (!result.rowCount) { send(res, 404, { error: 'That pending model is no longer available.' }); return true; }
      sendModelGlb(res, result.rows[0].file_data); return true;
    }

    const modelModeration = pathname.match(/^\/api\/creator\/moderation\/models\/([0-9a-f-]{36})\/(approve|reject)$/i);
    if (modelModeration && req.method === 'POST') {
      const moderator = await getAdminActor(db, req);
      if (!moderator) { send(res, 403, { error: 'Portal moderator access is required to review 3D models.' }); return true; }
      const body = await readJson(req, 2048);
      const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
      const action = modelModeration[2].toLowerCase();
      if (action === 'reject' && note.length < 3) { send(res, 400, { error: 'Add a short reason when rejecting a model.' }); return true; }
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const found = await client.query('SELECT id,creator_id,name,category,status FROM portal_model_assets WHERE id=$1 FOR UPDATE',[modelModeration[1]]);
        const model = found.rows[0];
        if (!model || model.status !== 'pending') {
          await client.query('ROLLBACK'); send(res, 404, { error: 'That pending model was not found.' }); return true;
        }
        const status = action === 'approve' ? 'approved' : 'rejected';
        const updated = await client.query(
          'UPDATE portal_model_assets SET status=$2,moderator_note=$3,reviewed_at=NOW(),reviewed_by=$4,updated_at=NOW() WHERE id=$1 RETURNING id,name,category,status,moderator_note AS "moderatorNote",reviewed_at AS "reviewedAt"',
          [model.id,status,note,moderator.id]
        );
        if (status === 'rejected') await client.query('DELETE FROM portal_planet_model_placements WHERE model_id=$1',[model.id]);
        await recordAdminAction(client,moderator,model.creator_id,'model_'+status,{modelId:model.id,name:model.name,category:model.category,note});
        await client.query('COMMIT');
        send(res, 200, { model:updated.rows[0], message:status === 'approved' ? 'Model approved. It can now be used where planet permissions allow.' : 'Model rejected and any existing placements removed.' });
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
      finally { client.release(); }
      return true;
    }

    const planetAvailableModels = pathname.match(/^\/api\/universe\/planets\/([a-z0-9_-]{2,32})\/models\/available$/i);
    if (planetAvailableModels && req.method === 'GET') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to place models in a planet.' }); return true; }
      const planetId = planetAvailableModels[1].toLowerCase();
      const planet = await db.query('SELECT owner_id AS "ownerId",allow_community_models AS "allowCommunityModels" FROM portal_planet_ownership WHERE planet_id=$1',[planetId]);
      if (!planet.rowCount) { send(res, 404, { error: 'That planet is not registered in Portal.' }); return true; }
      const isOwner = planet.rows[0].ownerId === accountId;
      const isOpen = Boolean(planet.rows[0].allowCommunityModels);
      const result = isOwner
        ? await db.query(`SELECT m.id,m.name,m.description,m.category,m.mesh_count AS "meshCount",
                    m.skin_count AS "skinCount",m.animation_count AS "animationCount",m.texture_count AS "textureCount",a.username AS creator
             FROM portal_model_assets m JOIN portal_accounts a ON a.id=m.creator_id
             WHERE m.status='approved' ORDER BY m.created_at DESC LIMIT 250`)
        : isOpen
          ? await db.query(`SELECT m.id,m.name,m.description,m.category,m.mesh_count AS "meshCount",
                      m.skin_count AS "skinCount",m.animation_count AS "animationCount",m.texture_count AS "textureCount",a.username AS creator
               FROM portal_model_assets m JOIN portal_accounts a ON a.id=m.creator_id
               WHERE m.status='approved' AND m.creator_id=$1 ORDER BY m.created_at DESC LIMIT 100`,[accountId])
          : {rows:[]};
      send(res,200,{canPlace:isOwner||isOpen,models:result.rows.map(row=>({
        id:row.id,name:row.name,description:row.description,category:row.category,
        meshCount:Number(row.meshCount||0),skinCount:Number(row.skinCount||0),
        animationCount:Number(row.animationCount||0),textureCount:Number(row.textureCount||0),creator:row.creator
      }))});
      return true;
    }

    const planetPlacements = pathname.match(/^\/api\/universe\/planets\/([a-z0-9_-]{2,32})\/models$/i);
    if (planetPlacements && req.method === 'GET') {
      const planetId = planetPlacements[1].toLowerCase();
      const viewerAccountId = await authenticatedAccountId(db, req);
      const result = await db.query(
        `SELECT p.id,p.model_id AS "modelId",m.name,m.category,m.animation_count AS "animationCount",
                p.position,p.yaw,p.scale,p.added_by AS "addedBy",o.owner_id AS "planetOwnerId",a.username AS creator
         FROM portal_planet_model_placements p JOIN portal_model_assets m ON m.id=p.model_id
         JOIN portal_accounts a ON a.id=m.creator_id
         JOIN portal_planet_ownership o ON o.planet_id=p.planet_id
         WHERE p.planet_id=$1 AND m.status='approved' ORDER BY p.created_at ASC LIMIT 250`,
        [planetId]
      );
      send(res,200,{placements:result.rows.map(row=>({
        id:row.id,modelId:row.modelId,name:row.name,category:row.category,
        animationCount:Number(row.animationCount||0),position:row.position,
        yaw:Number(row.yaw||0),scale:Number(row.scale||1),creator:row.creator,
        canRemove:Boolean(viewerAccountId && (viewerAccountId===row.addedBy || viewerAccountId===row.planetOwnerId))
      }))});
      return true;
    }

    if (planetPlacements && req.method === 'POST') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res,401,{error:'Sign in before placing a model.'}); return true; }
      if (rateLimited(req,'portal_model_place')) { send(res,429,{error:'Too many model placements. Try again later.'}); return true; }
      const planetId = planetPlacements[1].toLowerCase();
      const body = await readJson(req,4096);
      const modelId = typeof body.modelId === 'string' && /^[0-9a-f-]{36}$/i.test(body.modelId) ? body.modelId : '';
      const position = body.position;
      const yaw = Number(body.yaw || 0);
      const scale = Number(body.scale ?? 1);
      if (!modelId || !Array.isArray(position) || position.length !== 3
        || !position.every((value) => Number.isFinite(Number(value)))
        || Math.abs(Number(position[0])) > 5000 || Number(position[1]) < -100
        || Number(position[1]) > 5000 || Math.abs(Number(position[2])) > 5000
        || !Number.isFinite(yaw) || Math.abs(yaw) > Math.PI * 100
        || !Number.isFinite(scale) || scale < 0.1 || scale > 5) {
        send(res,400,{error:'Choose a valid model, position, rotation and scale.'}); return true;
      }
      const model = await db.query('SELECT id,creator_id AS "creatorId",status FROM portal_model_assets WHERE id=$1',[modelId]);
      if (!model.rowCount || model.rows[0].status !== 'approved') {
        send(res,404,{error:'That model is not approved or is no longer available.'}); return true;
      }
      const allowed = await authorizePortalModelPlacement(db,{
        planetId,actorId:accountId,modelOwnerId:model.rows[0].creatorId,modelStatus:model.rows[0].status
      });
      if (!allowed) {
        send(res,403,{error:'This planet does not allow you to place that model. You can place your own approved models only when its owner enables community models.'});
        return true;
      }
      const count = await db.query('SELECT COUNT(*)::int AS count FROM portal_planet_model_placements WHERE planet_id=$1',[planetId]);
      if (Number(count.rows[0]?.count||0)>=250) {
        send(res,409,{error:'This planet has reached its current 250-model placement limit.'}); return true;
      }
      const result = await db.query(
        'INSERT INTO portal_planet_model_placements (planet_id,model_id,added_by,position,yaw,scale) VALUES ($1,$2,$3,$4::jsonb,$5,$6) RETURNING id,model_id AS "modelId",position,yaw,scale',
        [planetId,modelId,accountId,JSON.stringify(position.map(Number)),yaw,scale]
      );
      send(res,201,{placement:result.rows[0],message:'Model placed in this Portal planet.'});
      return true;
    }

    const removePlanetPlacement = pathname.match(/^\/api\/universe\/planets\/([a-z0-9_-]{2,32})\/models\/([0-9a-f-]{36})$/i);
    if (removePlanetPlacement && req.method === 'DELETE') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res,401,{error:'Sign in before removing a model.'}); return true; }
      const result = await db.query(
        `DELETE FROM portal_planet_model_placements p
         WHERE p.id=$1 AND p.planet_id=$2 AND (p.added_by=$3 OR EXISTS (
           SELECT 1 FROM portal_planet_ownership o WHERE o.planet_id=p.planet_id AND o.owner_id=$3
         )) RETURNING p.id`,
        [removePlanetPlacement[2],removePlanetPlacement[1].toLowerCase(),accountId]
      );
      if (!result.rowCount) { send(res,404,{error:'That placement was not found or you do not have permission to remove it.'}); return true; }
      send(res,200,{removed:true});
      return true;
    }

    const publicModelContent = pathname.match(/^\/api\/universe\/models\/([0-9a-f-]{36})$/i);
    if (publicModelContent && req.method === 'GET') {
      const result = await db.query("SELECT file_data FROM portal_model_assets WHERE id=$1 AND status='approved' LIMIT 1",[publicModelContent[1]]);
      if (!result.rowCount) { send(res,404,{error:'That approved model is not available.'}); return true; }
      sendModelGlb(res,result.rows[0].file_data,'public, max-age=300');
      return true;
    }

    if (pathname === '/api/universe/planets' && req.method === 'GET') {
      const accountId = await authenticatedAccountId(db, req);
      const result = await db.query(
        'SELECT p.planet_id AS id,p.game_id AS "gameId",p.owner_id AS "ownerId", ' +
        'a.username AS owner,p.purchase_price_bytes AS "purchasePriceBytes", ' +
        'p.allow_community_models AS "allowCommunityModels",p.purchased_at AS "purchasedAt" ' +
        'FROM portal_planet_ownership p LEFT JOIN portal_accounts a ON a.id=p.owner_id'
      );
      const byId = new Map(result.rows.map((row) => [row.id, row]));
      send(res, 200, {
        planets: PORTAL_PLANETS.map((planet) => {
          const row = byId.get(planet.id);
          return {
            id: planet.id, title: planet.title, gameId: planet.gameId,
            purchasePriceBytes: Number(row?.purchasePriceBytes ?? planet.purchasePriceBytes),
            owner: row?.owner || null,
            ownedByYou: Boolean(accountId && row?.ownerId === accountId),
            allowCommunityModels: Boolean(row?.allowCommunityModels),
            purchasedAt: row?.purchasedAt || null
          };
        })
      });
      return true;
    }

    const planetPurchaseMatch = pathname.match(/^\/api\/universe\/planets\/([a-z0-9_-]{2,32})\/purchase$/i);
    if (planetPurchaseMatch && req.method === 'POST') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in before purchasing a planet.' }); return true; }
      const planetId = planetPurchaseMatch[1].toLowerCase();
      const definition = PORTAL_PLANETS.find((item) => item.id === planetId);
      if (!definition) { send(res, 404, { error: 'That planet is not available to purchase.' }); return true; }
      const adminActor = await getAdminActor(db, req);
      const unlimited = adminActor?.role === 'owner';
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['portal-planet-purchase:' + planetId]);
        const ownership = await client.query(
          'SELECT planet_id AS id,game_id AS "gameId",owner_id AS "ownerId", ' +
          'purchase_price_bytes AS "purchasePriceBytes" FROM portal_planet_ownership WHERE planet_id=$1 FOR UPDATE',
          [planetId]
        );
        const planet = ownership.rows[0];
        if (!planet) {
          await client.query('ROLLBACK');
          send(res, 404, { error: 'That planet is not registered in Portal.' });
          return true;
        }
        if (planet.ownerId) {
          await client.query('COMMIT');
          if (planet.ownerId === accountId) {
            send(res, 200, { purchased: true, alreadyOwned: true, planetId, chargedBytes: 0, message: 'You already own this planet.' });
          } else {
            send(res, 409, { error: 'This planet has already been purchased.' });
          }
          return true;
        }

        const price = Number(planet.purchasePriceBytes);
        let balance = null;
        if (!unlimited) {
          await ensureBytesWallet(client, accountId);
          const wallet = await client.query(
            'SELECT balance FROM portal_bytes_wallets WHERE account_id=$1 FOR UPDATE',
            [accountId]
          );
          balance = Number(wallet.rows[0]?.balance || 0);
          if (balance < price) {
            await client.query('ROLLBACK');
            send(res, 402, {
              error: 'You need ' + price.toLocaleString('en-US') + ' Bytes to purchase ' + definition.title + '. Your balance is ' + balance.toLocaleString('en-US') + ' Bytes.',
              requiredBytes: price, balance
            });
            return true;
          }
          balance -= price;
          await client.query(
            'UPDATE portal_bytes_wallets SET balance=$2,updated_at=NOW() WHERE account_id=$1',
            [accountId, balance]
          );
          await client.query(
            'INSERT INTO portal_bytes_ledger (account_id,amount,balance_after,entry_type,description,transaction_id) ' +
            'VALUES ($1,$2,$3,\'planet_purchase\',$4,gen_random_uuid())',
            [accountId, -price, balance, 'Purchased planet ' + definition.title]
          );
        }
        const updated = await client.query(
          'UPDATE portal_planet_ownership SET owner_id=$2,purchased_at=NOW(),updated_at=NOW() ' +
          'WHERE planet_id=$1 AND owner_id IS NULL RETURNING planet_id',
          [planetId, accountId]
        );
        if (!updated.rowCount) throw new Error('Planet ownership changed while the purchase was processing.');
        await client.query('COMMIT');
        send(res, 200, {
          purchased: true, planetId, chargedBytes: unlimited ? 0 : price,
          balance, message: 'You now own ' + definition.title + '.'
        });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      return true;
    }

    const planetSettingsMatch = pathname.match(/^\/api\/universe\/planets\/([a-z0-9_-]{2,32})\/settings$/i);
    if (planetSettingsMatch && req.method === 'POST') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to change planet settings.' }); return true; }
      const planetId = planetSettingsMatch[1].toLowerCase();
      const body = await readJson(req, 2048);
      if (typeof body.allowCommunityModels !== 'boolean') {
        send(res, 400, { error: 'Choose whether approved community models are allowed.' });
        return true;
      }
      const updated = await db.query(
        'UPDATE portal_planet_ownership SET allow_community_models=$3,updated_at=NOW() ' +
        'WHERE planet_id=$1 AND owner_id=$2 RETURNING allow_community_models AS "allowCommunityModels"',
        [planetId, accountId, body.allowCommunityModels]
      );
      if (!updated.rowCount) {
        const exists = await db.query('SELECT owner_id FROM portal_planet_ownership WHERE planet_id=$1', [planetId]);
        if (!exists.rowCount) { send(res, 404, { error: 'That planet is not registered in Portal.' }); return true; }
        send(res, 403, { error: 'Only this planet’s owner can change its model permissions.' });
        return true;
      }
      send(res, 200, {
        saved: true, planetId,
        allowCommunityModels: Boolean(updated.rows[0].allowCommunityModels)
      });
      return true;
    }

    if (pathname === '/api/universe/location' && req.method === 'GET') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to save your place in the Portal universe.' }); return true; }
      const result = await db.query(
        'SELECT game_id AS "gameId", position, yaw, facing_yaw AS "facingYaw", vehicle_id AS "vehicleId", updated_at AS "updatedAt" FROM portal_player_locations WHERE account_id=$1',
        [accountId]
      );
      send(res, 200, { location: result.rows[0] || null });
      return true;
    }

    if (pathname === '/api/universe/location' && req.method === 'POST') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to save your place in the Portal universe.' }); return true; }
      const locationRateKey = 'universe_location:' + accountId;
      const locationNow = Date.now();
      let locationBudget = attempts.get(locationRateKey);
      if (!locationBudget || locationNow - locationBudget.startedAt > 15 * 60_000) {
        locationBudget = { startedAt: locationNow, count: 0 };
        attempts.set(locationRateKey, locationBudget);
      }
      locationBudget.count += 1;
      if (locationBudget.count > 240) { send(res, 429, { error: 'Portal is saving your location too quickly. Try again shortly.' }); return true; }
      const body = await readJson(req, 2048);
      const gameId = typeof body.gameId === 'string' ? body.gameId.trim() : '';
      const position = body.position;
      const yaw = Number(body.yaw ?? 0);
      const facingYaw = Number(body.facingYaw ?? yaw);
      const vehicleId = typeof body.vehicleId === 'string' ? body.vehicleId.trim() : '';
      if (!/^[a-z0-9][a-z0-9_-]{1,99}$/i.test(gameId)
        || !Array.isArray(position) || position.length !== 3
        || !position.every((value) => Number.isFinite(Number(value)))
        || Math.abs(Number(position[0])) > 5000 || Number(position[1]) < -100
        || Number(position[1]) > 5000 || Math.abs(Number(position[2])) > 5000
        || !Number.isFinite(yaw) || !Number.isFinite(facingYaw)) {
        send(res, 400, { error: 'That Portal location is not valid.' }); return true;
      }
      if (vehicleId && !['nexus-drift-skiff', 'portal-pulse-courier'].includes(vehicleId)) {
        send(res, 400, { error: 'That vehicle is not part of the Portal fleet.' }); return true;
      }
      const source = JSON.parse(await readFile(new URL('../portal-web/games/catalog.json', import.meta.url), 'utf8'));
      const builtIn = (Array.isArray(source.games) ? source.games : []).some((game) => game.id === gameId && !game.adminOnly);
      let approvedCommunityWorld = false;
      const publishedMatch = /^published_([0-9a-f]{32})$/i.exec(gameId);
      if (!builtIn && publishedMatch) {
        const compact = publishedMatch[1];
        const publishedId = compact.slice(0, 8) + '-' + compact.slice(8, 12) + '-'
          + compact.slice(12, 16) + '-' + compact.slice(16, 20) + '-' + compact.slice(20);
        const approved = await db.query(
          "SELECT 1 FROM portal_publish_requests WHERE id=$1::uuid AND status='approved' LIMIT 1",
          [publishedId]
        );
        approvedCommunityWorld = approved.rowCount > 0;
      }
      if ((!builtIn && !approvedCommunityWorld) || gameId === 'admin-voice-lounge') {
        send(res, 404, { error: 'That is not a saved public Portal destination.' }); return true;
      }
      if (vehicleId && !gameId.startsWith('planet-')) {
        send(res, 400, { error: 'Vehicles can only be saved in Portal planetary worlds.' }); return true;
      }
      const saved = await db.query(
        'INSERT INTO portal_player_locations (account_id,game_id,position,yaw,facing_yaw,vehicle_id,updated_at) ' +
        'VALUES ($1,$2,$3::jsonb,$4,$5,$6,NOW()) ' +
        'ON CONFLICT (account_id) DO UPDATE SET game_id=EXCLUDED.game_id,position=EXCLUDED.position, ' +
        'yaw=EXCLUDED.yaw,facing_yaw=EXCLUDED.facing_yaw,vehicle_id=EXCLUDED.vehicle_id,updated_at=NOW() ' +
        'RETURNING game_id AS "gameId",position,yaw,facing_yaw AS "facingYaw",vehicle_id AS "vehicleId",updated_at AS "updatedAt"',
        [accountId, gameId, JSON.stringify(position.map(Number)), yaw, facingYaw, vehicleId || null]
      );
      send(res, 200, { saved: true, location: saved.rows[0] });
      return true;
    }

    if (pathname === '/api/universe/travel' && req.method === 'POST') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in before travelling to another Portal planet.' }); return true; }
      if (rateLimited(req, 'planet_travel')) { send(res, 429, { error: 'Too many Portal travel requests. Try again shortly.' }); return true; }
      const body = await readJson(req, 2048);
      const planetId = typeof body.planetId === 'string' ? body.planetId.trim() : '';
      const method = body.method === 'lightspeed' ? 'lightspeed' : body.method === 'teleport' ? 'teleport' : '';
      const planet = PORTAL_PLANETS.find((item) => item.id === planetId);
      if (!planet || !method) { send(res, 400, { error: 'Choose a valid Portal planet and travel method.' }); return true; }

      const actor = await getAdminActor(db, req);
      const unlimited = actor?.role === 'owner';
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const prior = await client.query(
          'SELECT game_id AS "gameId",vehicle_id AS "vehicleId" FROM portal_player_locations WHERE account_id=$1 FOR UPDATE',
          [accountId]
        );
        if (prior.rows[0]?.gameId === planet.gameId) {
          await client.query('COMMIT');
          send(res, 200, { travelled: true, alreadyThere: true, planet, method, chargedBytes: 0, balance: unlimited ? null : undefined });
          return true;
        }
        if (method === 'lightspeed' && prior.rows[0]?.vehicleId !== 'portal-pulse-courier') {
          await client.query('ROLLBACK');
          send(res, 403, { error: 'Lightspeed requires the Portal Pulse Courier. Board it before plotting a lightspeed route.' });
          return true;
        }

        let balance = null;
        const cost = method === 'teleport' ? planet.teleportCost : 0;
        if (!unlimited && cost > 0) {
          await ensureBytesWallet(client, accountId);
          const wallet = await client.query(
            'SELECT balance FROM portal_bytes_wallets WHERE account_id=$1 FOR UPDATE',
            [accountId]
          );
          balance = Number(wallet.rows[0]?.balance || 0);
          if (balance < cost) {
            await client.query('ROLLBACK');
            send(res, 402, { error: 'You need ' + cost + ' Bytes to teleport to ' + planet.title + '. Your balance is ' + balance + ' Bytes.', requiredBytes: cost, balance });
            return true;
          }
          balance -= cost;
          await client.query('UPDATE portal_bytes_wallets SET balance=$2,updated_at=NOW() WHERE account_id=$1', [accountId, balance]);
          await client.query(
            'INSERT INTO portal_bytes_ledger (account_id,amount,balance_after,entry_type,description) VALUES ($1,$2,$3,\'planet_travel\',$4)',
            [accountId, -cost, balance, 'Teleport to ' + planet.title]
          );
        } else if (!unlimited) {
          const wallet = await client.query('SELECT balance FROM portal_bytes_wallets WHERE account_id=$1', [accountId]);
          balance = wallet.rowCount ? Number(wallet.rows[0].balance) : 0;
        }

        await client.query(
          'INSERT INTO portal_player_locations (account_id,game_id,position,yaw,facing_yaw,vehicle_id,updated_at) ' +
          'VALUES ($1,$2,\'[0,0.9,12]\'::jsonb,0,0,NULL,NOW()) ' +
          'ON CONFLICT (account_id) DO UPDATE SET game_id=EXCLUDED.game_id,position=EXCLUDED.position, ' +
          'yaw=0,facing_yaw=0,vehicle_id=NULL,updated_at=NOW()',
          [accountId, planet.gameId]
        );
        await client.query('COMMIT');
        send(res, 200, { travelled: true, planet, method, chargedBytes: unlimited ? 0 : cost, balance: unlimited ? null : balance });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      return true;
    }

    if (pathname === '/api/passport' && req.method === 'GET') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to view your Portal Passport.' }); return true; }
      await db.query(
        'INSERT INTO portal_passports (account_id) VALUES ($1) ON CONFLICT (account_id) DO NOTHING',
        [accountId]
      );
      const [summary, worlds] = await Promise.all([
        db.query('SELECT xp, total_visits AS "totalVisits" FROM portal_passports WHERE account_id=$1', [accountId]),
        db.query(
          'SELECT game_id AS "gameId", first_visited_at AS "firstVisitedAt", ' +
          'last_visited_at AS "lastVisitedAt", visit_count AS "visitCount" ' +
          'FROM portal_passport_worlds WHERE account_id=$1 ORDER BY last_visited_at DESC',
          [accountId]
        )
      ]);
      const row = summary.rows[0] || { xp: 0, totalVisits: 0 };
      const xp = Math.max(0, Number(row.xp) || 0);
      const totalVisits = Math.max(0, Number(row.totalVisits) || 0);
      const uniqueWorlds = worlds.rows.length;
      const nexusVisits = Number(worlds.rows.find((world) => world.gameId === 'portal-plaza')?.visitCount || 0);
      const level = Math.floor(xp / 250) + 1;
      const title = level >= 25 ? 'Portal Legend' : level >= 12 ? 'Nexus Vanguard'
        : level >= 6 ? 'World Walker' : level >= 3 ? 'Gate Runner' : 'New Arrival';
      const badges = [
        { id: 'first-gate', name: 'First Gate', description: 'Enter your first Portal world.', progress: Math.min(uniqueWorlds, 1), goal: 1 },
        { id: 'atlas-explorer', name: 'Atlas Explorer', description: 'Discover five different worlds.', progress: Math.min(uniqueWorlds, 5), goal: 5 },
        { id: 'nexus-regular', name: 'Nexus Regular', description: 'Visit Portal Nexus three times.', progress: Math.min(nexusVisits, 3), goal: 3 },
        { id: 'world-hopper', name: 'World Hopper', description: 'Make twenty world visits.', progress: Math.min(totalVisits, 20), goal: 20 }
      ].map((badge) => ({ ...badge, unlocked: badge.progress >= badge.goal }));
      send(res, 200, {
        passport: {
          xp, level, title, xpIntoLevel: xp % 250, xpToNextLevel: 250 - (xp % 250),
          totalVisits, uniqueWorlds, worlds: worlds.rows, badges
        }
      });
      return true;
    }

    if (pathname === '/api/passport/visit' && req.method === 'POST') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to save your Portal journey.' }); return true; }
      if (rateLimited(req, 'passport_visit')) {
        send(res, 429, { error: 'Too many world visits were recorded. Try again shortly.' });
        return true;
      }
      const body = await readJson(req, 2048);
      const gameId = typeof body.gameId === 'string' ? body.gameId.trim() : '';
      if (!/^[a-z0-9][a-z0-9_-]{1,99}$/i.test(gameId)) {
        send(res, 400, { error: 'Choose a valid Portal destination.' }); return true;
      }
      const catalog = JSON.parse(await readFile(new URL('../portal-web/games/catalog.json', import.meta.url), 'utf8'));
      const builtIn = (Array.isArray(catalog.games) ? catalog.games : [])
        .some((game) => game.id === gameId && !game.adminOnly);
      let approvedCommunityWorld = false;
      const publishedMatch = /^published_([0-9a-f]{32})$/i.exec(gameId);
      if (!builtIn && publishedMatch) {
        const compact = publishedMatch[1];
        const publishedId = compact.slice(0, 8) + '-' + compact.slice(8, 12) + '-'
          + compact.slice(12, 16) + '-' + compact.slice(16, 20) + '-' + compact.slice(20);
        const approved = await db.query(
          "SELECT 1 FROM portal_publish_requests WHERE id=$1::uuid AND status='approved' LIMIT 1",
          [publishedId]
        );
        approvedCommunityWorld = approved.rowCount > 0;
      }
      if (!builtIn && !approvedCommunityWorld) {
        send(res, 404, { error: 'That destination is not an available public Portal world.' });
        return true;
      }
      const localActiveWorld = (roomHub?.listAccountPresence?.([accountId]) || [])
        .some((presence) => presence.gameId === gameId);
      const clusterActiveWorld = clusterBus?.isAccountInGame
        ? await clusterBus.isAccountInGame(accountId, gameId).catch(() => false)
        : false;
      if (!localActiveWorld && !clusterActiveWorld) {
        send(res, 409, { error: 'Join this Portal world before recording it in your Passport.' });
        return true;
      }

      const client = await db.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          'INSERT INTO portal_passports (account_id) VALUES ($1) ON CONFLICT (account_id) DO NOTHING',
          [accountId]
        );
        await client.query('SELECT account_id FROM portal_passports WHERE account_id=$1 FOR UPDATE', [accountId]);
        const previous = await client.query(
          'SELECT (last_rewarded_at IS NULL OR last_rewarded_at < (date_trunc(\'day\', NOW() AT TIME ZONE \'UTC\') AT TIME ZONE \'UTC\')) AS "shouldReward" ' +
          'FROM portal_passport_worlds WHERE account_id=$1 AND game_id=$2 FOR UPDATE',
          [accountId, gameId]
        );
        const firstVisit = previous.rowCount === 0;
        const shouldReward = firstVisit || Boolean(previous.rows[0]?.shouldReward);
        const xpAwarded = firstVisit ? 50 : shouldReward ? 10 : 0;
        await client.query(
          'INSERT INTO portal_passport_worlds ' +
          '(account_id, game_id, first_visited_at, last_visited_at, visit_count, last_rewarded_at) ' +
          'VALUES ($1,$2,NOW(),NOW(),1,NOW()) ' +
          'ON CONFLICT (account_id,game_id) DO UPDATE SET last_visited_at=NOW(), ' +
          'visit_count=portal_passport_worlds.visit_count+1, ' +
          'last_rewarded_at=CASE WHEN $3::boolean THEN NOW() ELSE portal_passport_worlds.last_rewarded_at END',
          [accountId, gameId, shouldReward]
        );
        const updated = await client.query(
          'UPDATE portal_passports SET xp=xp+$2, total_visits=total_visits+1, updated_at=NOW() ' +
          'WHERE account_id=$1 RETURNING xp, total_visits AS "totalVisits"',
          [accountId, xpAwarded]
        );
        await client.query('COMMIT');
        const xp = Number(updated.rows[0]?.xp || 0);
        const totalVisits = Number(updated.rows[0]?.totalVisits || 0);
        send(res, 200, {
          recorded: true, gameId, xpAwarded, xp, level: Math.floor(xp / 250) + 1, totalVisits
        });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      return true;
    }

    if (pathname === '/api/social/messages' && req.method === 'GET') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to view private messages.' }); return true; }
      const url = new URL(req.url || '/', 'http://portal.local');
      const friendId = url.searchParams.get('with') || '';
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(friendId) || friendId === accountId) {
        send(res, 400, { error: 'Choose a valid Portal friend.' }); return true;
      }
      const friendship = await db.query(
        'SELECT 1 FROM portal_friends WHERE account_a=LEAST($1::uuid,$2::uuid) AND account_b=GREATEST($1::uuid,$2::uuid)',
        [accountId, friendId]
      );
      if (!friendship.rowCount) { send(res, 403, { error: 'Private messages are only available between Portal friends.' }); return true; }
      await db.query(
        'UPDATE portal_direct_messages SET read_at=NOW() WHERE sender_id=$2 AND recipient_id=$1 AND read_at IS NULL',
        [accountId, friendId]
      );
      const result = await db.query(
        'SELECT m.id, m.sender_id AS "senderId", sender.username AS "senderUsername", ' +
        'm.recipient_id AS "recipientId", recipient.username AS "recipientUsername", ' +
        'm.body AS text, m.created_at AS "sentAt", m.read_at AS "readAt" ' +
        'FROM portal_direct_messages m ' +
        'JOIN portal_accounts sender ON sender.id=m.sender_id ' +
        'JOIN portal_accounts recipient ON recipient.id=m.recipient_id ' +
        'WHERE (m.sender_id=$1 AND m.recipient_id=$2) OR (m.sender_id=$2 AND m.recipient_id=$1) ' +
        'ORDER BY m.created_at DESC LIMIT 100',
        [accountId, friendId]
      );
      send(res, 200, { messages: result.rows.reverse() });
      return true;
    }

    if (pathname === '/api/social/messages' && req.method === 'POST') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to send private messages.' }); return true; }
      if (rateLimited(req, 'direct_message')) { send(res, 429, { error: 'You are sending messages too quickly. Try again later.' }); return true; }
      const body = await readJson(req, 16 * 1024);
      const friendId = typeof body.recipientId === 'string' ? body.recipientId.trim() : '';
      const rawText = typeof body.text === 'string' ? body.text : '';
      const message = rawText.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(friendId) || friendId === accountId) {
        send(res, 400, { error: 'Choose a valid Portal friend.' }); return true;
      }
      if (!message || message.length > 500) {
        send(res, 400, { error: 'Messages must contain between 1 and 500 characters.' }); return true;
      }
      if (/(https?:\/\/|www\.)/i.test(message)
        || /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(message)
        || /(?:\+?\d[\d ()-]{7,}\d)/.test(message)) {
        send(res, 400, { error: 'For safety, Portal private messages do not allow links, email addresses or phone numbers.' }); return true;
      }
      const friendship = await db.query(
        'SELECT 1 FROM portal_friends WHERE account_a=LEAST($1::uuid,$2::uuid) AND account_b=GREATEST($1::uuid,$2::uuid)',
        [accountId, friendId]
      );
      if (!friendship.rowCount) { send(res, 403, { error: 'Private messages are only available between Portal friends.' }); return true; }
      const inserted = await db.query(
        'INSERT INTO portal_direct_messages (sender_id, recipient_id, body) VALUES ($1,$2,$3) ' +
        'RETURNING id, sender_id AS "senderId", recipient_id AS "recipientId", body AS text, ' +
        'created_at AS "sentAt", read_at AS "readAt"',
        [accountId, friendId, message]
      );
      send(res, 201, { message: inserted.rows[0] });
      return true;
    }

    const friendMatch = pathname.match(/^\/api\/social\/friends\/([0-9a-f-]{36})$/i);
    if (friendMatch && req.method === 'DELETE') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to manage friends.' }); return true; }
      const friendId = friendMatch[1];
      if (friendId === accountId) { send(res, 400, { error: 'Invalid friend account.' }); return true; }
      const removed = await db.query(
        'DELETE FROM portal_friends WHERE account_a=LEAST($1::uuid,$2::uuid) AND account_b=GREATEST($1::uuid,$2::uuid)',
        [accountId, friendId]
      );
      send(res, removed.rowCount ? 200 : 404, removed.rowCount ? { removed: true } : { error: 'Friend not found.' });
      return true;
    }


    if (pathname === '/api/avatars/me') {
      const accountId = await authenticatedAccountId(db, req);
      if (!accountId) { send(res, 401, { error: 'Sign in to manage your character.' }); return true; }
      if (req.method === 'GET') {
        const [result, inventory] = await Promise.all([
          db.query('SELECT selections, updated_at FROM portal_avatars WHERE account_id=$1', [accountId]),
          db.query('SELECT item_id FROM portal_avatar_inventory WHERE account_id=$1 ORDER BY purchased_at ASC', [accountId])
        ]);
        const row = result.rows[0];
        send(res, 200, {
          avatar: row?.selections || null,
          ownedItemIds: inventory.rows.map((entry) => entry.item_id),
          updatedAt: row?.updated_at || null
        });
        return true;
      }
      if (req.method === 'PUT') {
        const body = await readJson(req);
        if (!body.selections || typeof body.selections !== 'object' || Array.isArray(body.selections)) {
          send(res, 400, { error: 'Send a character selection for each body part.' });
          return true;
        }
        const baseCatalog = await readAvatarCatalog();
        const catalog = { ...baseCatalog, items: [...baseCatalog.items, ...(await readApprovedAvatarItems(db))] };
        const inventory = await db.query(
          'SELECT item_id FROM portal_avatar_inventory WHERE account_id=$1',
          [accountId]
        );
        const ownedItems = new Set(inventory.rows.map((entry) => entry.item_id));
        const requestedCustomModelId = body.customModelId == null || body.customModelId === ''
          ? null : body.customModelId;
        let customModelId = null;
        if (requestedCustomModelId !== null) {
          if (typeof requestedCustomModelId !== 'string'
            || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestedCustomModelId)) {
            send(res, 400, { error: 'Choose a valid imported character model.' });
            return true;
          }
          const modelResult = await db.query(
            'SELECT id,creator_id AS "creatorId",category,status,animation_count AS "animationCount" ' +
            'FROM portal_model_assets WHERE id=$1 LIMIT 1',
            [requestedCustomModelId]
          );
          const model = modelResult.rows[0];
          if (!model || !canEquipImportedCharacter({
            actorId: accountId,
            modelOwnerId: model.creatorId,
            modelStatus: model.status,
            category: model.category,
            animationCount: model.animationCount
          })) {
            send(res, 403, {
              error: 'Only your own approved human character with its own animation clips can be equipped.'
            });
            return true;
          }
          customModelId = model.id;
        }
        const selections = {};
        for (const category of catalog.categories) {
          const selectedId = body.selections[category];
          const item = catalog.items.find((entry) => entry.id === selectedId && entry.category === category);
          if (!item) { send(res, 400, { error: `Choose a valid ${category} item.` }); return true; }
          if (!item.unlockedByDefault && !ownedItems.has(item.id)) {
            send(res, 403, { error: `${item.name} is locked. Buy it with Bytes before equipping it.` });
            return true;
          }
          selections[category] = item.id;
        }
        selections.customModelId = customModelId;
        await db.query(
          'INSERT INTO portal_avatars (account_id, selections, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (account_id) DO UPDATE SET selections=EXCLUDED.selections, updated_at=NOW()',
          [accountId, JSON.stringify(selections)]
        );
        send(res, 200, { avatar: selections, saved: true });
        return true;
      }
      send(res, 405, { error: 'Use GET to load or PUT to save your character.' });
      return true;
    }

    send(res, 404, { error: 'Account endpoint not found.' });
    return true;
  } catch (error) {
    if (error?.status) { send(res, error.status, { error: error.message }); return true; }
    console.error('Account request failed:', error);
    send(res, 500, { error: 'The account request could not be completed.' });
    return true;
  }
}
