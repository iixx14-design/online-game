import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPortalPool, ensurePortalDbSchema } from './db-pool.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pool = createPortalPool({ max: 8 });
const SESSION_COOKIE = 'portal_session';
const hash = (value) => createHash('sha256').update(value).digest();
const platformAttempts = new Map();
function platformRateLimited(key, maximum, windowMs) {
  const now = Date.now(), current = platformAttempts.get(key);
  if (!current || current.resetAt <= now) {
    platformAttempts.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  current.count++;
  return current.count > maximum;
}
let schemaReady = false;
let schemaInitialization;

function send(res, status, data, headers = {}) {
  const output = Buffer.from(JSON.stringify(data));
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': output.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
  res.end(output);
}
async function readBody(req, limit = 1_100_000) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > limit) throw Object.assign(new Error('Request body is too large.'), { status: 413 }); chunks.push(chunk); }
  try { const data = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(); return data; }
  catch { throw Object.assign(new Error('Invalid JSON body.'), { status: 400 }); }
}
async function readRaw(req, limit = 1_100_000) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > limit) throw Object.assign(new Error('Webhook payload is too large.'), { status: 413 }); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
async function ensureSchema() {
  if (!pool) throw Object.assign(new Error('Portal database is not configured.'), { status: 503 });
  if (schemaReady) return;
  if (!schemaInitialization) {
    schemaInitialization = (async () => {
      const client = await pool.connect(); let locked = false;
      try {
        await ensurePortalDbSchema(client);
        await client.query("SELECT pg_advisory_lock(hashtext('portal_platform_schema_v1'))"); locked = true;
        if (!schemaReady) {
          const sql = await readFile(path.join(ROOT, 'migrations', '002_portal_services.sql'), 'utf8');
          await client.query(sql); schemaReady = true;
        }
      } finally {
        if (locked) await client.query("SELECT pg_advisory_unlock(hashtext('portal_platform_schema_v1'))");
        client.release();
      }
    })().catch((error) => { schemaInitialization = null; throw error; });
  }
  await schemaInitialization;
}
function cookie(req) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const index = part.indexOf('=');
    if (index >= 0 && part.slice(0, index).trim() === SESSION_COOKIE) return part.slice(index + 1).trim();
  }
  return '';
}
async function getUser(req) {
  let user = null;
  const sessionToken = cookie(req);
  if (sessionToken && sessionToken.length <= 128) {
    const result = await pool.query(`SELECT u.id, u.username, u.email, u.email_verified_at, u.role, u.account_status
      FROM user_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.account_status = 'active' LIMIT 1`, [hash(sessionToken)]);
    user = result.rows[0] || null;
  }
  if (!user) {
    const studioToken = String(req.headers.authorization || '').match(/^Bearer\s+([A-Za-z0-9_-]{20,128})$/i)?.[1];
    if (studioToken) {
      const result = await pool.query(`SELECT u.id, u.username, u.email, u.email_verified_at, u.role, u.account_status, t.id AS access_token_id
        FROM studio_access_tokens t JOIN users u ON u.id = t.user_id
        WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND t.expires_at > now() AND u.account_status = 'active' LIMIT 1`, [hash(studioToken)]);
      user = result.rows[0] || null;
      if (user?.access_token_id) await pool.query('UPDATE studio_access_tokens SET last_used_at = now() WHERE id = $1', [user.access_token_id]);
    }
  }
  if (!user) return null;
  const admins = String(process.env.PORTAL_ADMIN_EMAILS || '').split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
  if (user.role !== 'admin' && admins.includes(user.email.toLowerCase())) {
    await pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [user.id]);
    user.role = 'admin';
  }
  return user;
}
function originAllowed(req) {
  if (/^Bearer\s+[A-Za-z0-9_-]{20,128}$/i.test(String(req.headers.authorization || ''))) return true;
  if (process.env.NODE_ENV !== 'production') return true;
  try { return Boolean(req.headers.origin) && new URL(req.headers.origin).host === req.headers.host; } catch { return false; }
}
async function requireUser(req, res, verified = true) {
  const user = await getUser(req);
  if (!user) { send(res, 401, { error: 'Sign in to continue.' }); return null; }
  if (verified && process.env.NODE_ENV === 'production' && !user.email_verified_at) {
    send(res, 403, { error: 'Verify your email address before using creator, marketplace or multiplayer services.' });
    return null;
  }
  return user;
}
function admin(user, res) {
  if (!['moderator', 'admin'].includes(user.role)) { send(res, 403, { error: 'Moderator access required.' }); return false; }
  return true;
}
function parsePacks() {
  try {
    const values = JSON.parse(process.env.PORTAL_BYTES_PACKS_JSON || '[]');
    if (!Array.isArray(values)) return [];
    return values.filter((x) => x && /^[a-z0-9_-]{2,40}$/.test(x.id) && Number.isSafeInteger(x.bytes) && x.bytes > 0 && Number.isSafeInteger(x.priceMinor) && x.priceMinor > 0 && /^[a-z]{3}$/.test(x.currency || 'eur'));
  } catch { return []; }
}
function stripeSecret() { return process.env.STRIPE_SECRET_KEY || ''; }
function validServerCredential(req) {
  const expected = process.env.PORTAL_SERVER_REGISTRATION_TOKEN || '';
  const supplied = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  return Boolean(expected) && supplied.length === expected.length &&
    timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}
async function stripeRequest(endpoint, params, idempotencyKey) {
  const response = await fetch('https://api.stripe.com/v1/' + endpoint, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + stripeSecret(), 'content-type': 'application/x-www-form-urlencoded', ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}) },
    body: new URLSearchParams(params)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.error?.message || 'Payment provider request failed.'), { status: 502 });
  return result;
}
function verifyStripeSignature(raw, header) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !header) return false;
  const parts = String(header).split(',').map((part) => part.split('='));
  const timestamp = parts.find((part) => part[0] === 't')?.[1];
  const signatures = parts.filter((part) => part[0] === 'v1').map((part) => part[1]);
  if (!timestamp || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected = createHmac('sha256', secret).update(timestamp + '.' + raw.toString('utf8')).digest();
  return signatures.some((signature) => {
    try { const actual = Buffer.from(signature, 'hex'); return actual.length === expected.length && timingSafeEqual(actual, expected); } catch { return false; }
  });
}
async function processStripeEvent(event) {
  if (event.type === 'checkout.session.completed') {
    const session = event.data?.object;
    if (session?.payment_status !== 'paid' || !session.id) return;
    const userId = session.metadata?.portal_user_id, bytes = Number(session.metadata?.portal_bytes);
    if (!userId || !Number.isSafeInteger(bytes) || bytes <= 0) throw new Error('Stripe session metadata is invalid.');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const order = await client.query('SELECT * FROM bytes_checkout_orders WHERE provider_session_id = $1 FOR UPDATE', [session.id]);
      if (!order.rowCount) throw new Error('No matching Portal Bytes checkout order.');
      if (order.rows[0].status !== 'paid') {
        if (order.rows[0].user_id !== userId || Number(order.rows[0].bytes_amount) !== bytes) throw new Error('Checkout order metadata does not match.');
        await client.query(`INSERT INTO bytes_wallets (user_id, balance_bytes) VALUES ($1, $2)
          ON CONFLICT (user_id) DO UPDATE SET balance_bytes = bytes_wallets.balance_bytes + EXCLUDED.balance_bytes, updated_at = now()`, [userId, bytes]);
        await client.query(`INSERT INTO bytes_transactions (user_id, kind, amount_bytes, balance_delta, reference, idempotency_key, metadata)
          VALUES ($1, 'top_up', $2, $2, $3, $4, $5::jsonb) ON CONFLICT (idempotency_key) DO NOTHING`,
          [userId, bytes, session.id, 'stripe:' + session.id, JSON.stringify({ checkoutSession: session.id, amountTotal: session.amount_total, currency: session.currency })]);
        await client.query("UPDATE bytes_checkout_orders SET status = 'paid', paid_at = now() WHERE id = $1", [order.rows[0].id]);
      }
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  } else if (event.type === 'checkout.session.expired') {
    const session = event.data?.object;
    if (session?.id) await pool.query("UPDATE bytes_checkout_orders SET status = 'expired' WHERE provider_session_id = $1 AND status = 'pending'", [session.id]);
  }
}
function validScene(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entities = value.entities ?? value.objects;
  return Array.isArray(entities) && entities.length <= 20_000 && entities.every((item) => item && typeof item === 'object' && !Array.isArray(item));
}
export function sceneToCpworld(value) {
  const quote = (text) => JSON.stringify(String(text)).slice(1, -1);
  const entities = value.entities ?? value.objects ?? [];
  const rows = ['CODEPILOT_SCENE 3', String(entities.length)];
  entities.forEach((item, index) => {
    const id = Number(item.id ?? index + 1);
    const position = Array.isArray(item.position) ? item.position : [0, 0, 0];
    const rotation = Array.isArray(item.rotation) ? item.rotation : [0, 0, 0];
    const scale = Array.isArray(item.scale) ? item.scale : Array.isArray(item.size) ? item.size : [3, 3, 3];
    const values = [...position, ...rotation, ...scale];
    if (!Number.isSafeInteger(id) || id < 1 || values.length !== 9 || values.some((n) => !Number.isFinite(Number(n))) || scale.some((n) => Number(n) <= 0)) throw new Error('Published scene contains invalid object transforms.');
    const shape = item.shape ?? 'box';
    const material = item.material ?? 'standard';
    const color = item.color == null ? [-1,-1,-1] : item.color;
    if (!['box','sphere','cylinder','wedge'].includes(shape)) throw new Error('Published scene contains an unsupported object shape.');
    if (!['standard','matte','metal','glass','neon'].includes(material)) throw new Error('Published scene contains an unsupported object material.');
    if (!Array.isArray(color) || color.length !== 3 || color.some((channel) => !Number.isFinite(Number(channel)) || !(color.every((v) => Number(v) === -1) || (Number(channel) >= 0 && Number(channel) <= 1)))) throw new Error('Published scene contains an invalid object colour.');
    const appearanceColor = color.every((channel) => Number(channel) === -1) ? [-1,-1,-1] : color.map((channel) => Number(channel));
    rows.push([id, item.active === false ? 0 : 1, '"' + quote(item.name || ('Part ' + id)) + '"',
      ...values.map((n) => Number(n).toString()), shape, ...appearanceColor.map((n) => Number(n).toString()), material].join(' '));
  });
  const terrain = value.terrain || { enabled: false, width: 17, depth: 17, cellSize: 2, heights: Array(289).fill(0) };
  const width = Number(terrain.width || 17), depth = Number(terrain.depth || 17), cellSize = Number(terrain.cellSize || 2);
  if (!Number.isInteger(width) || !Number.isInteger(depth) || width < 2 || depth < 2 || width > 256 || depth > 256 || !Number.isFinite(cellSize) || cellSize <= 0) throw new Error('Published scene terrain is invalid.');
  const heights = Array.isArray(terrain.heights) && terrain.heights.length === width * depth ? terrain.heights : Array(width * depth).fill(0);
  if (heights.some((n) => !Number.isFinite(Number(n)))) throw new Error('Published scene terrain contains invalid heights.');
  rows.push('TERRAIN ' + (terrain.enabled ? 1 : 0) + ' ' + width + ' ' + depth + ' ' + cellSize);
  for (let z = 0; z < depth; z++) rows.push(heights.slice(z * width, (z + 1) * width).join(' '));
  return rows.join('\n') + '\n';
}

export async function handlePlatformRequest(req, res, pathname) {
  const isPlatform = pathname.startsWith('/api/studio/') || pathname === '/api/catalog' || pathname.startsWith('/api/games/') ||
    pathname.startsWith('/api/developer/') || pathname.startsWith('/api/moderation/') ||
    pathname.startsWith('/api/bytes/') || pathname.startsWith('/api/reports/') ||
    pathname.startsWith('/api/servers/') || pathname.startsWith('/api/matchmaking/');
  if (!isPlatform && pathname !== '/api/webhooks/stripe') return false;
  try {
    await ensureSchema();
    if (req.headers.origin === 'null' && (pathname.startsWith('/api/studio/') || pathname.startsWith('/api/developer/'))) {
      res.setHeader('access-control-allow-origin', 'null');
      res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
      res.setHeader('access-control-allow-headers', 'authorization, content-type');
      res.setHeader('access-control-max-age', '600');
      res.setHeader('vary', 'Origin');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return true; }
    }
    if (req.headers.origin === 'null' && /^Bearer\s+[A-Za-z0-9_-]{20,128}$/i.test(String(req.headers.authorization || ''))) {
      res.setHeader('access-control-allow-origin', 'null');
      res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
      res.setHeader('access-control-allow-headers', 'authorization, content-type');
      res.setHeader('vary', 'Origin');
    }
    if (pathname === '/api/studio/connect' && req.method === 'POST') {
      const ip = String(req.socket?.remoteAddress || 'unknown');
      if (platformRateLimited('studio-pair:' + ip, 12, 10 * 60 * 1000)) {
        send(res, 429, { error: 'Too many Studio pairing attempts. Generate a new code and try again later.' }, { 'access-control-allow-origin': 'null', 'vary': 'Origin' });
        return true;
      }
      const rawCode = (await readRaw(req, 256)).toString('utf8').trim().toUpperCase();
      if (!/^[A-Z0-9_-]{8}$/.test(rawCode)) { send(res, 400, { error: 'Enter the eight-character pairing code shown in Portal.' }, { 'access-control-allow-origin': 'null' }); return true; }
      const client = await pool.connect();
      let accessToken, account;
      try {
        await client.query('BEGIN');
        const pair = await client.query(`SELECT c.user_id, u.username, u.email_verified_at
          FROM studio_pairing_codes c JOIN users u ON u.id = c.user_id
          WHERE c.code_hash = $1 AND c.used_at IS NULL AND c.expires_at > now()
            AND u.account_status = 'active' FOR UPDATE`, [hash(rawCode)]);
        if (!pair.rowCount || !pair.rows[0].email_verified_at) { await client.query('ROLLBACK'); send(res, 400, { error: 'Pairing code expired or unavailable. Generate a new code in Portal.' }, { 'access-control-allow-origin': 'null' }); return true; }
        accessToken = randomBytes(32).toString('base64url');
        account = pair.rows[0];
        await client.query('UPDATE studio_pairing_codes SET used_at = now() WHERE code_hash = $1', [hash(rawCode)]);
        await client.query(`INSERT INTO studio_access_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '14 days')`, [account.user_id, hash(accessToken)]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      send(res, 200, { accessToken, expiresInDays: 14, username: account.username }, { 'access-control-allow-origin': 'null', 'vary': 'Origin' }); return true;
    }

    if (pathname === '/api/webhooks/stripe' && req.method === 'POST') {
      const raw = await readRaw(req);
      if (!verifyStripeSignature(raw, req.headers['stripe-signature'])) { send(res, 400, { error: 'Invalid webhook signature.' }); return true; }
      const event = JSON.parse(raw.toString('utf8'));
      await processStripeEvent(event);
      send(res, 200, { received: true }); return true;
    }
    const studioPairOrigin = pathname === '/api/studio/connect' && req.method === 'POST' && req.headers.origin === 'null';
    if (!originAllowed(req) && !studioPairOrigin && req.method !== 'GET') { send(res, 403, { error: 'Request origin was not accepted.' }); return true; }

    if (pathname === '/api/studio/pair' && req.method === 'POST') {
      const user = await requireUser(req, res); if (!user) return true;
      const code = randomBytes(6).toString('base64url').slice(0, 8).toUpperCase();
      await pool.query('INSERT INTO studio_pairing_codes (code_hash, user_id, expires_at) VALUES ($1, $2, now() + interval \'10 minutes\')', [hash(code), user.id]);
      send(res, 200, { pairingCode: code, expiresInMinutes: 10, message: 'Enter this one-time code in Portal Studio. It can only be used once.' }); return true;
    }

    if (pathname === '/api/catalog' && req.method === 'GET') {
      const viewer = await getUser(req);
      const result = await pool.query(`SELECT g.id, g.title, g.description, g.price_bytes, u.username AS creator, g.current_version,
          (g.price_bytes = 0 OR g.creator_id = $1 OR EXISTS (
            SELECT 1 FROM game_purchases p WHERE p.buyer_id = $1 AND p.game_id = g.id
          )) AS owned
        FROM games g LEFT JOIN users u ON u.id = g.creator_id
        WHERE g.visibility = 'public' AND g.moderation_status = 'approved'
        ORDER BY g.updated_at DESC LIMIT 200`, [viewer?.id || null]);
      send(res, 200, { games: result.rows.map((game) => ({ ...game, owned: Boolean(game.owned), scene: '/api/games/' + encodeURIComponent(game.id) + '/scene' })) }); return true;
    }

    const serversList = pathname.match(/^\/api\/games\/([a-zA-Z0-9_-]{1,64})\/servers$/);
    if (serversList && req.method === 'GET') {
      const user = await requireUser(req, res); if (!user) return true;
      const region = new URL(req.url, 'http://portal.local').searchParams.get('region');
      const result = await pool.query(`SELECT s.id, s.region, s.capacity, s.current_players, s.last_heartbeat_at
        FROM game_servers s JOIN games g ON g.id = s.game_id
        WHERE s.game_id = $1 AND g.visibility = 'public' AND g.moderation_status = 'approved'
          AND s.server_type = 'public' AND s.status IN ('ready','full')
          AND s.endpoint_url IS NOT NULL AND s.last_heartbeat_at > now() - interval '30 seconds'
          AND s.current_players < s.capacity
          AND ($2::text IS NULL OR s.region = $2)
        ORDER BY s.current_players::decimal / s.capacity, s.region, s.created_at`, [serversList[1], region || null]);
      send(res, 200, { gameId: serversList[1], servers: result.rows.map((server) => ({
        id: server.id, region: server.region, capacity: Number(server.capacity),
        currentPlayers: Number(server.current_players), lastHeartbeatAt: server.last_heartbeat_at
      })) }); return true;
    }

    const serverAllocate = pathname.match(/^\/api\/games\/([a-zA-Z0-9_-]{1,64})\/servers\/([0-9a-f-]{36})\/allocate$/i);
    if (serverAllocate && req.method === 'POST') {
      const user = await requireUser(req, res); if (!user) return true;
      const client = await pool.connect(), reservationToken = randomBytes(32).toString('base64url');
      let allocation;
      try {
        await client.query('BEGIN');
        const server = await client.query(`SELECT s.id, s.game_id, s.endpoint_url, s.capacity, s.current_players
          FROM game_servers s JOIN games g ON g.id = s.game_id
          WHERE s.id = $1 AND s.game_id = $2 AND s.server_type = 'public'
            AND s.status IN ('ready','full') AND s.endpoint_url IS NOT NULL
            AND s.last_heartbeat_at > now() - interval '30 seconds'
            AND s.current_players < s.capacity
            AND g.visibility = 'public' AND g.moderation_status = 'approved'
          FOR UPDATE OF s SKIP LOCKED`, [serverAllocate[2], serverAllocate[1]]);
        if (!server.rowCount) { await client.query('ROLLBACK'); send(res, 409, { error: 'That server is full or no longer available. Refresh the server list.' }); return true; }
        const chosen = server.rows[0];
        await client.query(`UPDATE game_servers SET current_players = current_players + 1,
          status = CASE WHEN current_players + 1 >= capacity THEN 'full' ELSE status END, updated_at = now()
          WHERE id = $1`, [chosen.id]);
        const reservation = await client.query(`INSERT INTO server_join_reservations
          (server_id, user_id, reservation_token_hash, expires_at)
          VALUES ($1, $2, $3, now() + interval '60 seconds') RETURNING id, expires_at`,
          [chosen.id, user.id, hash(reservationToken)]);
        allocation = { serverId: chosen.id, gameId: chosen.game_id, endpointUrl: chosen.endpoint_url,
          reservationId: reservation.rows[0].id, reservationToken, expiresAt: reservation.rows[0].expires_at };
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      send(res, 200, allocation); return true;
    }

    const sceneMatch = pathname.match(/^\/api\/games\/([a-zA-Z0-9_-]{1,64})\/scene$/);
    if (sceneMatch && req.method === 'GET') {
      const result = await pool.query(`SELECT v.scene_document, g.creator_id, g.price_bytes
        FROM games g JOIN game_versions v ON v.game_id = g.id AND v.version = g.current_version
        WHERE g.id = $1 AND g.visibility = 'public' AND g.moderation_status = 'approved'`, [sceneMatch[1]]);
      if (!result.rowCount) { send(res, 404, { error: 'Published game not found.' }); return true; }
      const game = result.rows[0];
      if (Number(game.price_bytes) > 0) {
        const buyer = await getUser(req);
        if (!buyer) { send(res, 401, { error: 'Sign in to check game ownership.' }); return true; }
        if (game.creator_id !== buyer.id) {
          const ownership = await pool.query('SELECT 1 FROM game_purchases WHERE buyer_id = $1 AND game_id = $2', [buyer.id, sceneMatch[1]]);
          if (!ownership.rowCount) { send(res, 403, { error: 'This game requires Bytes. Purchase it before playing.' }); return true; }
        }
      }
      const sceneText = sceneToCpworld(game.scene_document);
      const output = Buffer.from(sceneText);
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-length': output.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(output); return true;
    }

    if (pathname === '/api/developer/games' && req.method === 'GET') {
      const user = await requireUser(req, res); if (!user) return true;
      const result = await pool.query('SELECT id, title, description, visibility, moderation_status, price_bytes, current_version, created_at, updated_at FROM games WHERE creator_id = $1 ORDER BY updated_at DESC', [user.id]);
      send(res, 200, { games: result.rows }); return true;
    }
    if (pathname === '/api/developer/games' && req.method === 'POST') {
      const user = await requireUser(req, res); if (!user) return true;
      const data = await readBody(req);
      const title = typeof data.title === 'string' ? data.title.trim() : '';
      const description = typeof data.description === 'string' ? data.description.trim() : '';
      const price = data.priceBytes === undefined ? 0 : Number(data.priceBytes);
      if (title.length < 3 || title.length > 80 || description.length > 2000 || !Number.isSafeInteger(price) || price < 0 || !validScene(data.scene)) {
        send(res, 400, { error: 'Provide a 3–80 character title, a description under 2,000 characters, a valid scene document, and a non-negative whole-number Bytes price.' }); return true;
      }
      const id = 'game_' + randomBytes(12).toString('hex');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`INSERT INTO games (id, creator_id, title, description, visibility, moderation_status, price_bytes, current_version)
          VALUES ($1, $2, $3, $4, 'private', 'pending', $5, 1)`, [id, user.id, title, description, price]);
        await client.query('INSERT INTO game_versions (game_id, version, scene_document) VALUES ($1, 1, $2::jsonb)', [id, JSON.stringify(data.scene)]);
        await client.query("UPDATE users SET role = CASE WHEN role = 'player' THEN 'developer' ELSE role END WHERE id = $1", [user.id]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      send(res, 201, { game: { id, title, description, visibility: 'private', moderationStatus: 'pending', priceBytes: price, version: 1 }, message: 'Draft saved. Submit it for moderation when it is ready.' }); return true;
    }

    const submitMatch = pathname.match(/^\/api\/developer\/games\/([a-zA-Z0-9_-]{1,64})\/submit$/);
    if (submitMatch && req.method === 'POST') {
      const user = await requireUser(req, res); if (!user) return true;
      const result = await pool.query(`UPDATE games SET visibility = 'public', moderation_status = 'pending', updated_at = now()
        WHERE id = $1 AND creator_id = $2 AND moderation_status <> 'disabled' RETURNING id, title`, [submitMatch[1], user.id]);
      if (!result.rowCount) { send(res, 404, { error: 'Draft not found or it cannot be submitted.' }); return true; }
      send(res, 200, { ok: true, message: 'Submitted for review. The game will appear publicly only after moderator approval.' }); return true;
    }

    const versionMatch = pathname.match(/^\/api\/developer\/games\/([a-zA-Z0-9_-]{1,64})\/versions$/);
    if (versionMatch && req.method === 'POST') {
      const user = await requireUser(req, res); if (!user) return true;
      const data = await readBody(req);
      if (!validScene(data.scene)) { send(res, 400, { error: 'A valid scene document is required.' }); return true; }
      const client = await pool.connect();
      let version;
      try {
        await client.query('BEGIN');
        const game = await client.query('SELECT id, current_version FROM games WHERE id = $1 AND creator_id = $2 FOR UPDATE', [versionMatch[1], user.id]);
        if (!game.rowCount) { await client.query('ROLLBACK'); send(res, 404, { error: 'Game not found.' }); return true; }
        version = Number(game.rows[0].current_version) + 1;
        await client.query('INSERT INTO game_versions (game_id, version, scene_document) VALUES ($1, $2, $3::jsonb)', [game.rows[0].id, version, JSON.stringify(data.scene)]);
        await client.query("UPDATE games SET current_version = $2, visibility = 'private', moderation_status = 'pending', updated_at = now() WHERE id = $1", [game.rows[0].id, version]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      send(res, 201, { ok: true, version, message: 'New version saved privately and returned to moderation review.' }); return true;
    }

    if (pathname === '/api/moderation/games' && req.method === 'GET') {
      const user = await requireUser(req, res); if (!user || !admin(user, res)) return true;
      const result = await pool.query(`SELECT g.id, g.title, g.description, g.created_at, u.username AS creator
        FROM games g LEFT JOIN users u ON u.id = g.creator_id
        WHERE g.moderation_status = 'pending' ORDER BY g.created_at ASC LIMIT 100`);
      send(res, 200, { games: result.rows }); return true;
    }
    const moderationMatch = pathname.match(/^\/api\/moderation\/games\/([a-zA-Z0-9_-]{1,64})\/decision$/);
    if (moderationMatch && req.method === 'POST') {
      const user = await requireUser(req, res); if (!user || !admin(user, res)) return true;
      const data = await readBody(req), action = data.action, reason = typeof data.reason === 'string' ? data.reason.slice(0, 2000) : '';
      const status = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : action === 'disable' ? 'disabled' : null;
      if (!status) { send(res, 400, { error: 'Action must be approve, reject or disable.' }); return true; }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const game = await client.query('UPDATE games SET moderation_status = $2, visibility = $3, updated_at = now() WHERE id = $1 RETURNING id', [moderationMatch[1], status, status === 'approved' ? 'public' : 'private']);
        if (!game.rowCount) { await client.query('ROLLBACK'); send(res, 404, { error: 'Game not found.' }); return true; }
        await client.query('INSERT INTO moderation_actions (moderator_id, game_id, action, reason) VALUES ($1, $2, $3, $4)', [user.id, moderationMatch[1], status, reason]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      send(res, 200, { ok: true, status }); return true;
    }

    if (pathname === '/api/reports/users' && req.method === 'POST') {
      const user = await requireUser(req, res); if (!user) return true;
      const data = await readBody(req), reportedUserId = String(data.userId || '');
      const category = String(data.category || '').slice(0, 40), details = String(data.details || '').slice(0, 2000);
      if (!/^[0-9a-f-]{36}$/i.test(reportedUserId) || !/^[a-z0-9_-]{2,40}$/i.test(category) || reportedUserId === user.id) { send(res, 400, { error: 'Choose a valid user and report category.' }); return true; }
      const target = await pool.query("SELECT 1 FROM users WHERE id = $1 AND account_status = 'active'", [reportedUserId]);
      if (!target.rowCount) { send(res, 404, { error: 'User not found.' }); return true; }
      const report = await pool.query('INSERT INTO user_reports (reporter_id, reported_user_id, category, details) VALUES ($1, $2, $3, $4) RETURNING id', [user.id, reportedUserId, category, details]);
      send(res, 201, { ok: true, reportId: report.rows[0].id }); return true;
    }
    const userDecision = pathname.match(/^\/api\/moderation\/users\/([0-9a-f-]{36})\/decision$/i);
    if (userDecision && req.method === 'POST') {
      const moderator = await requireUser(req, res); if (!moderator || !admin(moderator, res)) return true;
      const data = await readBody(req), action = String(data.action || ''), reason = String(data.reason || '').slice(0, 2000);
      if (!['warn','suspend','restore'].includes(action)) { send(res, 400, { error: 'Action must be warn, suspend or restore.' }); return true; }
      if (userDecision[1] === moderator.id) { send(res, 400, { error: 'Moderators cannot apply this action to their own account.' }); return true; }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const target = await client.query("SELECT id, account_status FROM users WHERE id = $1 AND account_status <> 'deleted' FOR UPDATE", [userDecision[1]]);
        if (!target.rowCount) { await client.query('ROLLBACK'); send(res, 404, { error: 'Active account not found.' }); return true; }
        if (action === 'suspend') {
          await client.query("UPDATE users SET account_status = 'suspended', updated_at = now() WHERE id = $1", [userDecision[1]]);
          await client.query('UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userDecision[1]]);
          await client.query('UPDATE user_sessions SET revoked_at = now() WHERE id IN (SELECT webview_session_id FROM native_access_tokens WHERE user_id = $1 AND webview_session_id IS NOT NULL)', [userDecision[1]]);
          await client.query('UPDATE native_access_tokens SET revoked_at = now(), webview_session_id = NULL WHERE user_id = $1 AND revoked_at IS NULL', [userDecision[1]]);
        } else if (action === 'restore') {
          await client.query("UPDATE users SET account_status = 'active', updated_at = now() WHERE id = $1 AND account_status = 'suspended'", [userDecision[1]]);
        }
        await client.query('INSERT INTO moderation_actions (moderator_id, target_user_id, action, reason) VALUES ($1, $2, $3, $4)', [moderator.id, userDecision[1], action === 'warn' ? 'warned' : action === 'suspend' ? 'suspended' : 'restored', reason || (action === 'restore' ? 'Account restored.' : '')]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      send(res, 200, { ok: true, action }); return true;
    }

    if (pathname === '/api/moderation/reports' && req.method === 'GET') {
      const user = await requireUser(req, res); if (!user || !admin(user, res)) return true;
      const result = await pool.query(`SELECT r.id, r.reported_user_id, r.category, r.details, r.status, r.created_at,
        a.username AS reporter, b.username AS reported_user
        FROM user_reports r JOIN users a ON a.id = r.reporter_id JOIN users b ON b.id = r.reported_user_id
        WHERE r.status IN ('open','reviewing') ORDER BY r.created_at ASC LIMIT 100`);
      send(res, 200, { reports: result.rows }); return true;
    }

    if (pathname === '/api/bytes/packs' && req.method === 'GET') {
      const packs = parsePacks().map((pack) => ({
        id: pack.id, name: pack.name || (pack.bytes + ' Portal Bytes'),
        bytes: pack.bytes, priceMinor: pack.priceMinor, currency: pack.currency || 'eur'
      }));
      send(res, 200, { packs }); return true;
    }

    const reportDecision = pathname.match(/^\/api\/moderation\/reports\/([0-9a-f-]{36})\/decision$/i);
    if (reportDecision && req.method === 'POST') {
      const user = await requireUser(req, res); if (!user || !admin(user, res)) return true;
      const data = await readBody(req), action = String(data.action || ''), reason = String(data.reason || '').slice(0, 2000);
      if (!['actioned','dismissed','reviewing'].includes(action)) { send(res, 400, { error: 'Action must be actioned, dismissed or reviewing.' }); return true; }
      const result = await pool.query("UPDATE user_reports SET status = $2 WHERE id = $1 AND status IN ('open','reviewing') RETURNING id, reported_user_id", [reportDecision[1], action]);
      if (!result.rowCount) { send(res, 404, { error: 'Open report not found.' }); return true; }
      await pool.query('INSERT INTO moderation_actions (moderator_id, report_id, action, reason) VALUES ($1, $2, $3, $4)', [user.id, reportDecision[1], action === 'actioned' ? 'warned' : 'dismissed', reason]);
      send(res, 200, { ok: true, status: action }); return true;
    }

    if (pathname === '/api/bytes/wallet' && req.method === 'GET') {
      const user = await requireUser(req, res); if (!user) return true;
      const wallet = await pool.query('SELECT balance_bytes, developer_earnings_bytes FROM bytes_wallets WHERE user_id = $1', [user.id]);
      const transactions = await pool.query('SELECT kind, amount_bytes, balance_delta, earnings_delta, created_at FROM bytes_transactions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30', [user.id]);
      send(res, 200, { balanceBytes: Number(wallet.rows[0]?.balance_bytes || 0), developerEarningsBytes: Number(wallet.rows[0]?.developer_earnings_bytes || 0), transactions: transactions.rows }); return true;
    }
    if (pathname === '/api/bytes/checkout' && req.method === 'POST') {
      const user = await requireUser(req, res); if (!user) return true;
      if (!stripeSecret() || !process.env.STRIPE_WEBHOOK_SECRET) { send(res, 503, { error: 'Bytes checkout is not enabled. The platform owner must configure Stripe checkout and webhook secrets first.' }); return true; }
      const data = await readBody(req), pack = parsePacks().find((item) => item.id === data.packId);
      if (!pack) { send(res, 400, { error: 'That Bytes pack is not available.' }); return true; }
      const base = (process.env.PORTAL_PUBLIC_URL || '').replace(/\/$/, '');
      if (!base) { send(res, 503, { error: 'PORTAL_PUBLIC_URL must be configured before checkout.' }); return true; }
      const orderId = randomUUID();
      const session = await stripeRequest('checkout/sessions', {
        mode: 'payment',
        success_url: base + '/?checkout=success',
        cancel_url: base + '/?checkout=cancelled',
        'line_items[0][quantity]': '1',
        'line_items[0][price_data][currency]': pack.currency || 'eur',
        'line_items[0][price_data][unit_amount]': String(pack.priceMinor),
        'line_items[0][price_data][product_data][name]': pack.name || (pack.bytes + ' Portal Bytes'),
        customer_email: user.email,
        'metadata[portal_user_id]': user.id,
        'metadata[portal_bytes]': String(pack.bytes),
        'metadata[portal_order_id]': orderId
      }, 'portal-bytes-' + orderId);
      await pool.query(`INSERT INTO bytes_checkout_orders (id, user_id, provider_session_id, bytes_amount, amount_minor, currency)
        VALUES ($1, $2, $3, $4, $5, $6)`, [orderId, user.id, session.id, pack.bytes, pack.priceMinor, pack.currency || 'eur']);
      send(res, 200, { checkoutUrl: session.url, orderId, bytes: pack.bytes }); return true;
    }

    const purchaseMatch = pathname.match(/^\/api\/games\/([a-zA-Z0-9_-]{1,64})\/purchase$/);
    if (purchaseMatch && req.method === 'POST') {
      const buyer = await requireUser(req, res); if (!buyer) return true;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const game = await client.query(`SELECT id, creator_id, price_bytes FROM games WHERE id = $1
          AND visibility = 'public' AND moderation_status = 'approved' FOR SHARE`, [purchaseMatch[1]]);
        if (!game.rowCount || Number(game.rows[0].price_bytes) <= 0) { await client.query('ROLLBACK'); send(res, 404, { error: 'Paid published game not found.' }); return true; }
        const item = game.rows[0], price = Number(item.price_bytes), developerShare = Math.floor(price * 0.8), platformShare = price - developerShare;
        if (item.creator_id === buyer.id) { await client.query('ROLLBACK'); send(res, 400, { error: 'You cannot buy your own game.' }); return true; }
        const already = await client.query('SELECT 1 FROM game_purchases WHERE buyer_id = $1 AND game_id = $2', [buyer.id, item.id]);
        if (already.rowCount) { await client.query('ROLLBACK'); send(res, 409, { error: 'You already own this game.' }); return true; }
        const buyerWallet = await client.query('SELECT balance_bytes FROM bytes_wallets WHERE user_id = $1 FOR UPDATE', [buyer.id]);
        const balance = Number(buyerWallet.rows[0]?.balance_bytes || 0);
        if (balance < price) { await client.query('ROLLBACK'); send(res, 402, { error: 'Not enough Bytes. Add Bytes to your wallet first.' }); return true; }
        await client.query('UPDATE bytes_wallets SET balance_bytes = balance_bytes - $2, updated_at = now() WHERE user_id = $1', [buyer.id, price]);
        await client.query(`INSERT INTO bytes_wallets (user_id, developer_earnings_bytes) VALUES ($1, $2)
          ON CONFLICT (user_id) DO UPDATE SET developer_earnings_bytes = bytes_wallets.developer_earnings_bytes + EXCLUDED.developer_earnings_bytes, updated_at = now()`, [item.creator_id, developerShare]);
        await client.query('INSERT INTO game_purchases (buyer_id, developer_id, game_id, price_bytes) VALUES ($1, $2, $3, $4)', [buyer.id, item.creator_id, item.id, price]);
        await client.query(`INSERT INTO bytes_transactions (user_id, kind, amount_bytes, balance_delta, reference, metadata)
          VALUES ($1, 'game_purchase', $2, $3, $4, $5::jsonb)`, [buyer.id, price, -price, item.id, JSON.stringify({ developerShare, platformShare })]);
        if (developerShare > 0) await client.query(`INSERT INTO bytes_transactions (user_id, kind, amount_bytes, earnings_delta, reference, metadata)
          VALUES ($1, 'developer_revenue', $2, $2, $3, $4::jsonb)`, [item.creator_id, developerShare, item.id, JSON.stringify({ sharePercent: 80, grossBytes: price })]);
        if (platformShare > 0) await client.query(`INSERT INTO portal_bytes_ledger (kind, amount_bytes, reference, metadata)
          VALUES ('platform_revenue', $1, $2, $3::jsonb) ON CONFLICT (reference) DO NOTHING`,
          [platformShare, 'game:' + item.id + ':buyer:' + buyer.id, JSON.stringify({ sharePercent: 20, grossBytes: price, gameId: item.id, buyerId: buyer.id })]);
        await client.query('COMMIT');
        send(res, 200, { ok: true, purchased: true, chargedBytes: price, developerEarningsBytes: developerShare, remainingBytes: balance - price });
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      return true;
    }

    if (pathname === '/api/matchmaking/allocate' && req.method === 'POST') {
      const user = await requireUser(req, res); if (!user) return true;
      const data = await readBody(req), gameId = String(data.gameId || ''), region = /^[a-z0-9-]{2,32}$/.test(String(data.region || '')) ? data.region : 'frankfurt';
      const published = await pool.query("SELECT 1 FROM games WHERE id = $1 AND visibility = 'public' AND moderation_status = 'approved'", [gameId]);
      if (!published.rowCount) { send(res, 404, { error: 'Published game not found.' }); return true; }
      const client = await pool.connect(); let result;
      const reservationToken = randomBytes(32).toString('base64url');
      try {
        await client.query('BEGIN');
        const server = await client.query(`SELECT id, endpoint_url, capacity, current_players FROM game_servers
          WHERE game_id = $1 AND region = $2 AND server_type = 'public' AND status = 'ready'
            AND endpoint_url IS NOT NULL AND last_heartbeat_at > now() - interval '30 seconds'
            AND current_players < capacity ORDER BY current_players::decimal / capacity, created_at
          LIMIT 1 FOR UPDATE SKIP LOCKED`, [gameId, region]);
        if (!server.rowCount) {
          await client.query('ROLLBACK');
          const fleet = await pool.query(`SELECT endpoint_url, status, last_heartbeat_at FROM game_servers
            WHERE game_id = $1 AND region = $2 AND server_type = 'public' AND endpoint_url IS NOT NULL
            ORDER BY last_heartbeat_at DESC`, [gameId, region]);
          const waking = fleet.rows.find((row) =>
            ['offline','stopping','starting'].includes(row.status) ||
            !row.last_heartbeat_at ||
            (Date.now() - new Date(row.last_heartbeat_at).getTime()) > 30_000
          );
          if (waking) {
            void fetch(waking.endpoint_url.replace(/\/$/, '') + '/healthz', { signal: AbortSignal.timeout(3_000) })
              .catch(() => {});
            send(res, 503, { error: 'Your dedicated game server is waking up. Wait about a minute, then press Quick Play again.' });
          } else if (fleet.rowCount) {
            send(res, 503, { error: 'All dedicated game servers for this game are at capacity. Try again shortly or add another server process.' });
          } else {
            send(res, 503, { error: 'No dedicated game server is deployed for this game and region yet.' });
          }
          return true;
        }
        const chosen = server.rows[0];
        await client.query('UPDATE game_servers SET current_players = current_players + 1, status = CASE WHEN current_players + 1 >= capacity THEN \'full\' ELSE status END, updated_at = now() WHERE id = $1', [chosen.id]);
        const reservation = await client.query('INSERT INTO server_join_reservations (server_id, user_id, reservation_token_hash, expires_at) VALUES ($1, $2, $3, now() + interval \'60 seconds\') RETURNING id, expires_at', [chosen.id, user.id, hash(reservationToken)]);
        result = { serverId: chosen.id, endpointUrl: chosen.endpoint_url, reservationId: reservation.rows[0].id, reservationToken, expiresAt: reservation.rows[0].expires_at };
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      send(res, 200, result); return true;
    }

    const reservationConsume = pathname.match(/^\/api\/servers\/([0-9a-f-]{36})\/reservations\/consume$/i);
    if (reservationConsume && req.method === 'POST') {
      if (!validServerCredential(req)) { send(res, 401, { error: 'Invalid server registration credential.' }); return true; }
      const serverId = reservationConsume[1], data = await readBody(req);
      const reservationId = String(data.reservationId || ''), token = String(data.reservationToken || '');
      if (!/^[0-9a-f-]{36}$/i.test(reservationId) || token.length < 20 || token.length > 128) {
        send(res, 400, { error: 'Invalid join reservation.' }); return true;
      }
      const client = await pool.connect();
      let account;
      try {
        await client.query('BEGIN');
        const found = await client.query(`SELECT r.user_id, s.game_id, s.id AS server_id, u.username
          FROM server_join_reservations r
          JOIN game_servers s ON s.id = r.server_id
          JOIN users u ON u.id = r.user_id
          WHERE r.id = $1 AND r.server_id = $2 AND r.reservation_token_hash = $3
            AND r.consumed_at IS NULL AND r.expires_at > now()
            AND s.status IN ('ready','full') AND u.account_status = 'active'
            FOR UPDATE OF r`, [reservationId, serverId, hash(token)]);
        if (!found.rowCount) {
          await client.query('ROLLBACK');
          send(res, 400, { error: 'Reservation expired, already used or assigned to another server.' });
          return true;
        }
        account = found.rows[0];
        await client.query('UPDATE server_join_reservations SET consumed_at = now() WHERE id = $1', [reservationId]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      send(res, 200, { userId: account.user_id, username: account.username, gameId: account.game_id, serverId: account.server_id });
      return true;
    }

    const serverMembers = pathname.match(/^\/api\/servers\/([0-9a-f-]{36})\/members$/i);
    if (serverMembers && req.method === 'POST') {
      if (!validServerCredential(req)) { send(res, 401, { error: 'Invalid server registration credential.' }); return true; }
      const serverId = serverMembers[1], data = await readBody(req);
      const userId = String(data.userId || ''), gameId = String(data.gameId || ''), roomCode = String(data.roomCode || '').toUpperCase();
      if (!/^[0-9a-f-]{36}$/i.test(userId) || !/^[a-zA-Z0-9_-]{1,64}$/.test(gameId) || !/^[A-HJ-NP-Z2-9]{6}$/.test(roomCode)) {
        send(res, 400, { error: 'Invalid dedicated-server membership.' }); return true;
      }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const registered = await client.query("SELECT id FROM game_servers WHERE id = $1 AND game_id = $2 AND status IN ('ready','full') FOR UPDATE", [serverId, gameId]);
        if (!registered.rowCount) { await client.query('ROLLBACK'); send(res, 404, { error: 'Dedicated server is not registered for this game.' }); return true; }
        await client.query('DELETE FROM game_server_members WHERE user_id = $1 AND server_id <> $2', [userId, serverId]);
        await client.query(`INSERT INTO game_server_members (server_id, user_id, room_code)
          VALUES ($1, $2, $3)
          ON CONFLICT (server_id, user_id) DO UPDATE SET room_code = EXCLUDED.room_code, joined_at = now()`,
          [serverId, userId, roomCode]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      send(res, 200, { ok: true, serverId, gameId, roomCode }); return true;
    }

    const removeServerMember = pathname.match(/^\/api\/servers\/([0-9a-f-]{36})\/members\/([0-9a-f-]{36})$/i);
    if (removeServerMember && req.method === 'DELETE') {
      if (!validServerCredential(req)) { send(res, 401, { error: 'Invalid server registration credential.' }); return true; }
      const removed = await pool.query('DELETE FROM game_server_members WHERE server_id = $1 AND user_id = $2 RETURNING user_id', [removeServerMember[1], removeServerMember[2]]);
      send(res, 200, { ok: true, removed: removed.rowCount > 0 }); return true;
    }

    if (pathname === '/api/servers/register' && req.method === 'POST') {
      if (!validServerCredential(req)) { send(res, 401, { error: 'Invalid server registration credential.' }); return true; }
      const data = await readBody(req), gameId = String(data.gameId || ''), region = String(data.region || 'frankfurt');
      const endpointUrl = String(data.endpointUrl || ''), processId = String(data.processId || '').slice(0, 128);
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(gameId) || !/^[a-z0-9-]{2,32}$/.test(region) ||
          !Number.isInteger(data.capacity) || data.capacity < 1 || data.capacity > 100 || !processId) {
        send(res, 400, { error: 'Invalid server registration details.' }); return true;
      }
      let parsed;
      try { parsed = new URL(endpointUrl); } catch { send(res, 400, { error: 'A valid server endpoint URL is required.' }); return true; }
      if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:') { send(res, 400, { error: 'Production game server endpoints must use HTTPS.' }); return true; }
      const game = await pool.query("SELECT 1 FROM games WHERE id = $1 AND moderation_status = 'approved' AND visibility = 'public'", [gameId]);
      if (!game.rowCount) { send(res, 404, { error: 'Published game not found.' }); return true; }
      const client = await pool.connect();
      let registeredId;
      try {
        await client.query('BEGIN');
        const registered = await client.query(`INSERT INTO game_servers
          (id, game_id, server_type, status, region, capacity, current_players, endpoint_url, process_id, last_heartbeat_at, updated_at)
          VALUES ($1, $2, 'public', 'ready', $3, $4, 0, $5, $6, now(), now())
          ON CONFLICT (process_id) WHERE process_id IS NOT NULL AND process_id <> ''
          DO UPDATE SET game_id = EXCLUDED.game_id, server_type = 'public', status = 'ready',
            region = EXCLUDED.region, capacity = EXCLUDED.capacity, current_players = 0,
            endpoint_url = EXCLUDED.endpoint_url, last_heartbeat_at = now(), updated_at = now()
          RETURNING id`, [randomUUID(), gameId, region, data.capacity, endpointUrl, processId]);
        registeredId = registered.rows[0].id;
        // RoomHub is process-local. A restarted instance must not advertise old rooms
        // or keep players reserved against state that no longer exists in memory.
        await client.query('DELETE FROM game_server_members WHERE server_id = $1', [registeredId]);
        await client.query(`UPDATE server_join_reservations SET consumed_at = now()
          WHERE server_id = $1 AND consumed_at IS NULL`, [registeredId]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      send(res, 201, { serverId: registeredId, status: 'ready' }); return true;
    }

    const heartbeatMatch = pathname.match(/^\/api\/servers\/([0-9a-f-]{36})\/heartbeat$/i);
    if (heartbeatMatch && req.method === 'POST') {
      if (!validServerCredential(req)) { send(res, 401, { error: 'Invalid server registration credential.' }); return true; }
      const data = await readBody(req), players = Number(data.currentPlayers), status = ['ready','full','stopping','offline'].includes(data.status) ? data.status : 'ready';
      if (!Number.isInteger(players) || players < 0 || players > 100) { send(res, 400, { error: 'Invalid player count.' }); return true; }
      const updated = await pool.query(`UPDATE game_servers s SET
        current_players = LEAST(s.capacity, GREATEST($2,
          (SELECT count(*)::integer FROM server_join_reservations r
            WHERE r.server_id = s.id AND r.consumed_at IS NULL AND r.expires_at > now()))),
        status = CASE WHEN $3 IN ('offline','stopping') THEN $3
          WHEN GREATEST($2, (SELECT count(*)::integer FROM server_join_reservations r
            WHERE r.server_id = s.id AND r.consumed_at IS NULL AND r.expires_at > now())) >= s.capacity THEN 'full'
          ELSE 'ready' END,
        last_heartbeat_at = now(), updated_at = now()
        WHERE s.id = $1 RETURNING s.id, s.capacity, s.current_players`, [heartbeatMatch[1], players, status]);
      if (!updated.rowCount) { send(res, 404, { error: 'Server registration not found.' }); return true; }
      send(res, 200, { ok: true, server: updated.rows[0] }); return true;
    }

    const roomAllocate = pathname.match(/^\/api\/matchmaking\/rooms\/([A-HJ-NP-Z2-9]{6})\/allocate$/i);
    if (roomAllocate && req.method === 'POST') {
      const user = await requireUser(req, res); if (!user) return true;
      const roomCode = roomAllocate[1].toUpperCase();
      const region = /^[a-z0-9-]{2,32}$/.test(String(req.headers['x-portal-region'] || '')) ? String(req.headers['x-portal-region']) : 'frankfurt';
      const client = await pool.connect(), reservationToken = randomBytes(32).toString('base64url');
      let allocation;
      try {
        await client.query('BEGIN');
        const server = await client.query(`SELECT s.id, s.game_id, s.endpoint_url, s.capacity, s.current_players
          FROM game_server_members m JOIN game_servers s ON s.id = m.server_id
          WHERE m.room_code = $1 AND s.region = $2 AND s.status IN ('ready','full')
            AND s.endpoint_url IS NOT NULL AND s.last_heartbeat_at > now() - interval '30 seconds'
            AND s.current_players < s.capacity
            AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE
              (b.blocker_id = $3 AND b.blocked_id = m.user_id) OR (b.blocker_id = m.user_id AND b.blocked_id = $3))
          ORDER BY s.current_players::decimal / s.capacity, s.created_at
          LIMIT 1 FOR UPDATE OF s SKIP LOCKED`, [roomCode, region, user.id]);
        if (!server.rowCount) { await client.query('ROLLBACK'); send(res, 404, { error: 'That room is no longer available to join.' }); return true; }
        const chosen = server.rows[0];
        await client.query(`UPDATE game_servers SET current_players = current_players + 1,
          status = CASE WHEN current_players + 1 >= capacity THEN 'full' ELSE status END, updated_at = now() WHERE id = $1`, [chosen.id]);
        const reservation = await client.query(`INSERT INTO server_join_reservations (server_id, user_id, reservation_token_hash, expires_at)
          VALUES ($1, $2, $3, now() + interval '60 seconds') RETURNING id, expires_at`, [chosen.id, user.id, hash(reservationToken)]);
        allocation = { serverId: chosen.id, gameId: chosen.game_id, endpointUrl: chosen.endpoint_url,
          roomCode, reservationId: reservation.rows[0].id, reservationToken, expiresAt: reservation.rows[0].expires_at };
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      send(res, 200, allocation); return true;
    }

    if (pathname === '/api/matchmaking/leave' && req.method === 'POST') {
      const user = await requireUser(req, res); if (!user) return true;
      const client = await pool.connect();
      let removed = 0;
      try {
        await client.query('BEGIN');
        const memberships = await client.query('DELETE FROM game_server_members WHERE user_id = $1 RETURNING server_id', [user.id]);
        removed = memberships.rowCount;
        for (const row of memberships.rows) {
          await client.query(`UPDATE game_servers SET current_players = GREATEST(0, current_players - 1),
            status = CASE WHEN status = 'full' THEN 'ready' ELSE status END, updated_at = now() WHERE id = $1`, [row.server_id]);
        }
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      send(res, 200, { ok: true, removed }); return true;
    }

    if (pathname === '/api/matchmaking/reservations/consume' && req.method === 'POST') {
      const user = await requireUser(req, res); if (!user) return true;
      const data = await readBody(req), token = String(data.reservationToken || ''), id = String(data.reservationId || '');
      if (token.length < 20 || token.length > 128) { send(res, 400, { error: 'Invalid reservation.' }); return true; }
      const client = await pool.connect();
      let serverId;
      try {
        await client.query('BEGIN');
        const result = await client.query(`UPDATE server_join_reservations SET consumed_at = now()
          WHERE id = $1 AND user_id = $2 AND reservation_token_hash = $3 AND consumed_at IS NULL AND expires_at > now()
          RETURNING server_id`, [id, user.id, hash(token)]);
        if (!result.rowCount) { await client.query('ROLLBACK'); send(res, 400, { error: 'Reservation expired or already used.' }); return true; }
        serverId = result.rows[0].server_id;
        const previous = await client.query('SELECT server_id FROM game_server_members WHERE user_id = $1', [user.id]);
        await client.query('DELETE FROM game_server_members WHERE user_id = $1 AND server_id <> $2', [user.id, serverId]);
        for (const row of previous.rows) {
          if (row.server_id === serverId) continue;
          await client.query(`UPDATE game_servers SET current_players = GREATEST(0, current_players - 1),
            status = CASE WHEN status = 'full' THEN 'ready' ELSE status END, updated_at = now()
            WHERE id = $1`, [row.server_id]);
        }
        await client.query(`INSERT INTO game_server_members (server_id, user_id)
          VALUES ($1, $2) ON CONFLICT (server_id, user_id) DO UPDATE SET joined_at = now()`, [serverId, user.id]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      send(res, 200, { ok: true, serverId }); return true;
    }

    send(res, 404, { error: 'Portal service route not found.' }); return true;
  } catch (error) {
    console.error('Portal platform service failed:', error.message);
    send(res, error.status || 503, { error: error.status ? error.message : 'Portal service is temporarily unavailable.' });
    return true;
  }
}
export async function platformServicesReady() {
  try { await ensureSchema(); return true; }
  catch (error) { console.error('Portal services schema unavailable:', error.message); return false; }
}
