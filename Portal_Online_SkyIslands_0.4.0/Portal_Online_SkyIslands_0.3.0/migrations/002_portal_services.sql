-- Portal platform services: verification, recovery, 2FA, game publishing,
-- moderation, Bytes ledger, Stripe checkout records, and persistent server control plane.
BEGIN;

ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'player';
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('player','developer','moderator','admin'));

ALTER TABLE games ADD COLUMN IF NOT EXISTS price_bytes BIGINT NOT NULL DEFAULT 0 CHECK (price_bytes >= 0);
ALTER TABLE games ADD COLUMN IF NOT EXISTS current_version INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS user_totp (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret_ciphertext BYTEA NOT NULL,
  secret_iv BYTEA NOT NULL,
  secret_tag BYTEA NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT false,
  last_used_step BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS game_versions (
  game_id VARCHAR(64) NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  scene_document JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (game_id, version)
);

CREATE TABLE IF NOT EXISTS moderation_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  moderator_id UUID NOT NULL REFERENCES users(id),
  game_id VARCHAR(64) REFERENCES games(id) ON DELETE SET NULL,
  report_id UUID REFERENCES user_reports(id) ON DELETE SET NULL,
  target_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK (action IN ('approved','rejected','disabled','dismissed','warned','suspended')),
  reason VARCHAR(2000) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE moderation_actions ADD COLUMN IF NOT EXISTS target_user_id UUID REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE moderation_actions DROP CONSTRAINT IF EXISTS moderation_actions_action_check;
ALTER TABLE moderation_actions ADD CONSTRAINT moderation_actions_action_check
  CHECK (action IN ('approved','rejected','disabled','dismissed','warned','suspended','restored'));

CREATE TABLE IF NOT EXISTS bytes_wallets (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  balance_bytes BIGINT NOT NULL DEFAULT 0 CHECK (balance_bytes >= 0),
  developer_earnings_bytes BIGINT NOT NULL DEFAULT 0 CHECK (developer_earnings_bytes >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bytes_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('top_up','game_purchase','developer_revenue','platform_revenue','refund','adjustment')),
  amount_bytes BIGINT NOT NULL CHECK (amount_bytes > 0),
  balance_delta BIGINT NOT NULL DEFAULT 0,
  earnings_delta BIGINT NOT NULL DEFAULT 0,
  reference TEXT,
  idempotency_key TEXT UNIQUE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bytes_transactions_user_idx ON bytes_transactions(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS portal_bytes_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL CHECK (kind IN ('platform_revenue','refund','adjustment')),
  amount_bytes BIGINT NOT NULL CHECK (amount_bytes > 0),
  reference TEXT NOT NULL UNIQUE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bytes_checkout_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'stripe',
  provider_session_id TEXT UNIQUE,
  bytes_amount BIGINT NOT NULL CHECK (bytes_amount > 0),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  currency CHAR(3) NOT NULL DEFAULT 'eur',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','expired','failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS game_purchases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  developer_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id VARCHAR(64) NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  price_bytes BIGINT NOT NULL CHECK (price_bytes > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (buyer_id, game_id)
);

ALTER TABLE game_servers ADD COLUMN IF NOT EXISTS endpoint_url TEXT;
ALTER TABLE game_servers ADD COLUMN IF NOT EXISTS process_id TEXT;
ALTER TABLE game_servers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE UNIQUE INDEX IF NOT EXISTS game_servers_process_id_unique_idx
  ON game_servers(process_id) WHERE process_id IS NOT NULL AND process_id <> '';

ALTER TABLE game_server_members ADD COLUMN IF NOT EXISTS room_code VARCHAR(8);
CREATE INDEX IF NOT EXISTS game_server_members_room_code_idx
  ON game_server_members(room_code) WHERE room_code IS NOT NULL;

DELETE FROM game_server_members a USING game_server_members b
WHERE a.user_id = b.user_id AND a.server_id < b.server_id;
CREATE UNIQUE INDEX IF NOT EXISTS game_server_members_user_unique_idx
  ON game_server_members(user_id);
CREATE INDEX IF NOT EXISTS game_servers_live_region_idx
  ON game_servers(game_id, region, current_players, last_heartbeat_at)
  WHERE server_type = 'public' AND status = 'ready';

CREATE TABLE IF NOT EXISTS server_join_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id UUID NOT NULL REFERENCES game_servers(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reservation_token_hash BYTEA NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS server_reservations_expiry_idx
  ON server_join_reservations(expires_at) WHERE consumed_at IS NULL;

CREATE TABLE IF NOT EXISTS studio_pairing_codes (
  code_hash BYTEA PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_pairing_expiry_idx ON studio_pairing_codes(expires_at) WHERE used_at IS NULL;

CREATE TABLE IF NOT EXISTS studio_access_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash BYTEA NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_access_user_idx ON studio_access_tokens(user_id, expires_at) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS native_access_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash BYTEA NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS native_access_user_idx ON native_access_tokens(user_id, expires_at) WHERE revoked_at IS NULL;

ALTER TABLE native_access_tokens ADD COLUMN IF NOT EXISTS webview_session_id UUID REFERENCES user_sessions(id) ON DELETE SET NULL;

-- System-owned sample game used to exercise the dedicated-server stack.
-- It is a single starter world, not a game template for user-created projects.
INSERT INTO games (id, creator_id, title, description, visibility, moderation_status, price_bytes, current_version)
VALUES (
  'sky-islands-survival', NULL, 'Sky Islands Survival',
  'Portal sample world: explore floating islands, discover treasure caches and build cloud bridges with friends.',
  'public', 'approved', 0, 1
) ON CONFLICT (id) DO NOTHING;

INSERT INTO game_versions (game_id, version, scene_document)
VALUES ('sky-islands-survival', 1, '{"version":2,"entities":[{"id":1,"active":true,"name":"Spawn 1","position":[-18,0,0],"rotation":[0,1.5707963,0],"scale":[1,1,1]},{"id":2,"active":true,"name":"Spawn 2","position":[18,0,0],"rotation":[0,-1.5707963,0],"scale":[1,1,1]},{"id":3,"active":true,"name":"Spawn 3","position":[0,0,-18],"rotation":[0,3.1415927,0],"scale":[1,1,1]},{"id":4,"active":true,"name":"Spawn 4","position":[0,0,18],"rotation":[0,0,0],"scale":[1,1,1]},{"id":5,"active":true,"name":"Floating Island West","position":[-18,-0.5,0],"rotation":[0,0,0],"scale":[12,1,12]},{"id":6,"active":true,"name":"Floating Island East","position":[18,-0.5,0],"rotation":[0,0,0],"scale":[12,1,12]},{"id":7,"active":true,"name":"Floating Island North","position":[0,-0.5,-18],"rotation":[0,0,0],"scale":[12,1,12]},{"id":8,"active":true,"name":"Floating Island South","position":[0,-0.5,18],"rotation":[0,0,0],"scale":[12,1,12]},{"id":9,"active":true,"name":"Island Rock West","position":[-18,-2,0],"rotation":[0,0,0],"scale":[9,2.2,9]},{"id":10,"active":true,"name":"Island Rock East","position":[18,-2,0],"rotation":[0,0,0],"scale":[9,2.2,9]},{"id":11,"active":true,"name":"Island Rock North","position":[0,-2,-18],"rotation":[0,0,0],"scale":[9,2.2,9]},{"id":12,"active":true,"name":"Island Rock South","position":[0,-2,18],"rotation":[0,0,0],"scale":[9,2.2,9]},{"id":13,"active":true,"name":"Treasure Cache West","position":[-20,0.7,3],"rotation":[0,0,0],"scale":[1.4,1.4,1.4]},{"id":14,"active":true,"name":"Treasure Cache East","position":[20,0.7,-3],"rotation":[0,0,0],"scale":[1.4,1.4,1.4]},{"id":15,"active":true,"name":"Treasure Cache North","position":[3,0.7,-20],"rotation":[0,0,0],"scale":[1.4,1.4,1.4]},{"id":16,"active":true,"name":"Treasure Cache South","position":[-3,0.7,20],"rotation":[0,0,0],"scale":[1.4,1.4,1.4]},{"id":17,"active":true,"name":"Core Island","position":[0,-0.5,0],"rotation":[0,0,0],"scale":[11,1,11]},{"id":18,"active":true,"name":"Cloud Bridge West","position":[-8.75,0.05,0],"rotation":[0,0,0],"scale":[6,0.5,3]},{"id":19,"active":true,"name":"Cloud Bridge East","position":[8.75,0.05,0],"rotation":[0,0,0],"scale":[6,0.5,3]},{"id":20,"active":true,"name":"Cloud Bridge North","position":[0,0.05,-8.75],"rotation":[0,0,0],"scale":[3,0.5,6]},{"id":21,"active":true,"name":"Cloud Bridge South","position":[0,0.05,8.75],"rotation":[0,0,0],"scale":[3,0.5,6]}],"terrain":{"enabled":false,"width":17,"depth":17,"cellSize":2,"heights":[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]}}'::jsonb)
ON CONFLICT (game_id, version) DO NOTHING;

COMMIT;
