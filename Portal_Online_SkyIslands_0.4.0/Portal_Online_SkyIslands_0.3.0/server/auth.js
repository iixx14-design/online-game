import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import argon2 from 'argon2';
import pg from 'pg';
import { verifyTwoFactorCode } from './account-security.js';
import { getPresence } from './presence.js';

const { Pool } = pg;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SESSION_DAYS = 30;
const SESSION_COOKIE = 'portal_session';
const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL, max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000 })
  : null;

let initialized = false;
let initialization;
const attempts = new Map();
const passwordOptions = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };
// A dummy hash keeps unknown-account login attempts on the same Argon2 verification path.
const dummyPasswordHash = argon2.hash(randomBytes(32).toString('hex'), passwordOptions);

function sha256(value) {
  return createHash('sha256').update(value).digest();
}

function json(res, status, data, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders
  });
  res.end(body);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16_384) throw Object.assign(new Error('Request too large.'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw Object.assign(new Error('Invalid JSON body.'), { status: 400 });
  }
}

async function ensureDatabase() {
  if (!pool) throw Object.assign(new Error('Account services are not configured.'), { status: 503 });
  if (initialized) return;
  if (!initialization) {
    initialization = (async () => {
      const client = await pool.connect();
      let locked = false;
      try {
        // Multiple app instances may boot simultaneously; serialize the first schema migration.
        await client.query("SELECT pg_advisory_lock(hashtext('portal_platform_schema_v1'))");
        locked = true;
        if (!initialized) {
          const sql = await readFile(path.join(ROOT, 'migrations', '001_platform_foundation.sql'), 'utf8');
          await client.query(sql);
          const servicesSql = await readFile(path.join(ROOT, 'migrations', '002_portal_services.sql'), 'utf8');
          await client.query(servicesSql);
          initialized = true;
        }
      } finally {
        if (locked) await client.query("SELECT pg_advisory_unlock(hashtext('portal_platform_schema_v1'))");
        client.release();
      }
    })().catch((error) => {
      initialization = null;
      throw error;
    });
  }
  await initialization;
}
function requestAllowed(req) {
  if (process.env.NODE_ENV !== 'production') return true;
  const origin = req.headers.origin;
  if (!origin) return false;
  try { return new URL(origin).host === req.headers.host; }
  catch { return false; }
}

function rateLimited(req, action) {
  if (process.env.NODE_ENV === 'test') return false;
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
  const key = action + ':' + ip;
  const now = Date.now();
  // Bound memory use when an attacker rotates source addresses.
  if (attempts.size > 10_000) {
    for (const [attemptKey, value] of attempts) {
      if (now - value.start > 15 * 60_000) attempts.delete(attemptKey);
    }
  }
  const record = attempts.get(key);
  if (!record || now - record.start > 15 * 60_000) {
    attempts.set(key, { start: now, count: 1 });
    return false;
  }
  record.count += 1;
  return record.count > (action === 'login' ? 12 : 5);
}

function cookieHeader(token, clear = false) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  if (clear) return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`;
}

function getCookie(req, name) {
  const cookies = String(req.headers.cookie || '').split(';');
  for (const part of cookies) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return '';
}

function validEmail(value) {
  return typeof value === 'string' && value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

async function createSession(userId, req, res) {
  const token = randomBytes(32).toString('base64url');
  const tokenHash = sha256(token);
  const userAgent = String(req.headers['user-agent'] || '').slice(0, 512);
  await pool.query(
    'INSERT INTO user_sessions (user_id, token_hash, expires_at, user_agent) VALUES ($1, $2, now() + interval \'30 days\', $3)',
    [userId, tokenHash, userAgent]
  );
  res.setHeader('set-cookie', cookieHeader(token));
}

async function currentUser(req) {
  const token = getCookie(req, SESSION_COOKIE);
  if (token && token.length <= 128) {
    const result = await pool.query(
      `SELECT u.id, u.username, u.email, u.email_verified_at, u.role, u.account_status, p.display_name, p.avatar_url,
        s.id AS session_id, s.created_at AS session_created_at, s.last_seen_at AS session_last_seen_at, 'browser' AS session_type
       FROM user_sessions s JOIN users u ON u.id = s.user_id
       LEFT JOIN profiles p ON p.user_id = u.id
       WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
         AND u.account_status = 'active'
       LIMIT 1`,
      [sha256(token)]
    );
    if (result.rowCount) {
      await pool.query('UPDATE user_sessions SET last_seen_at = now() WHERE token_hash = $1', [sha256(token)]);
      const user = result.rows[0];
      const admins = String(process.env.PORTAL_ADMIN_EMAILS || '').split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
      if (admins.includes(String(user.email || '').toLowerCase()) && user.role !== 'admin') {
        await pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [user.id]);
        user.role = 'admin';
      }
      return user;
    }
  }
  const bearer = String(req.headers.authorization || '').match(/^Bearer\s+([A-Za-z0-9_-]{20,128})$/i)?.[1];
  if (!bearer) return null;
  const native = await pool.query(
    `SELECT u.id, u.username, u.email, u.email_verified_at, u.role, u.account_status, p.display_name, p.avatar_url,
      t.id AS session_id, t.created_at AS session_created_at, t.last_used_at AS session_last_seen_at, 'native' AS session_type
     FROM native_access_tokens t JOIN users u ON u.id = t.user_id
     LEFT JOIN profiles p ON p.user_id = u.id
     WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND t.expires_at > now()
       AND u.account_status = 'active'
     LIMIT 1`,
    [sha256(bearer)]
  );
  if (!native.rowCount) return null;
  await pool.query('UPDATE native_access_tokens SET last_used_at = now() WHERE token_hash = $1', [sha256(bearer)]);
  const user = native.rows[0];
  const admins = String(process.env.PORTAL_ADMIN_EMAILS || '').split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
  if (admins.includes(String(user.email || '').toLowerCase()) && user.role !== 'admin') {
    await pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [user.id]);
    user.role = 'admin';
  }
  return user;
}

export async function handleAuthRequest(req, res, pathname) {
  if (!pathname.startsWith('/api/auth/')) return false;
  if (req.method !== 'GET' && req.method !== 'POST') {
    json(res, 405, { error: 'Method not allowed.' }, { allow: 'GET, POST' });
    return true;
  }
  try {
    await ensureDatabase();
    if (req.method === 'POST' && !requestAllowed(req)) {
      json(res, 403, { error: 'Request origin was not accepted.' });
      return true;
    }

    if (pathname === '/api/auth/native-login' && req.method === 'POST') {
      if (rateLimited(req, 'native-login')) { json(res, 429, { error: 'Too many login attempts. Try again later.' }); return true; }
      const body = await readJson(req);
      const identity = typeof body.identity === 'string' ? body.identity.trim().toLowerCase() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      if (!identity || !password || identity.length > 254 || Buffer.byteLength(password, 'utf8') > 1024) {
        json(res, 400, { error: 'Enter your username or email and password.' }); return true;
      }
      const result = await pool.query(
        `SELECT id, username, email, password_hash, email_verified_at, account_status
         FROM users WHERE username_normalized = $1 OR email_normalized = $1 LIMIT 1`, [identity]
      );
      const user = result.rows[0];
      const passwordMatches = await argon2.verify(user?.password_hash || await dummyPasswordHash, password).catch(() => false);
      if (!user || user.account_status !== 'active' || !passwordMatches) {
        json(res, 401, { error: 'Invalid username/email or password.' }); return true;
      }
      const twoFactor = await pool.query('SELECT enabled FROM user_totp WHERE user_id = $1', [user.id]);
      if (twoFactor.rows[0]?.enabled && !(await verifyTwoFactorCode(user.id, body.twoFactorCode))) {
        json(res, 401, { error: 'Enter a valid six-digit authenticator code.' }); return true;
      }
      const accessToken = randomBytes(32).toString('base64url');
      const expiresAt = await pool.query(`INSERT INTO native_access_tokens (user_id, token_hash, expires_at)
        VALUES ($1, $2, now() + interval '30 days') RETURNING expires_at`, [user.id, sha256(accessToken)]);
      json(res, 200, { accessToken, tokenType: 'Bearer', expiresAt: expiresAt.rows[0].expires_at,
        user: { id: user.id, username: user.username, emailVerified: Boolean(user.email_verified_at), role: user.role || 'player' } });
      return true;
    }

    if (pathname === '/api/auth/native-logout' && req.method === 'POST') {
      const bearer = String(req.headers.authorization || '').match(/^Bearer\s+([A-Za-z0-9_-]{20,128})$/i)?.[1];
      if (bearer) {
        const tokenHash = sha256(bearer);
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const token = await client.query('SELECT webview_session_id FROM native_access_tokens WHERE token_hash = $1 AND revoked_at IS NULL FOR UPDATE', [tokenHash]);
          if (token.rowCount && token.rows[0].webview_session_id) await client.query('UPDATE user_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [token.rows[0].webview_session_id]);
          await client.query('UPDATE native_access_tokens SET revoked_at = now(), webview_session_id = NULL WHERE token_hash = $1 AND revoked_at IS NULL', [tokenHash]);
          await client.query('COMMIT');
        } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      }
      json(res, 200, { ok: true }); return true;
    }

    if (pathname === '/api/auth/native-webview' && req.method === 'GET') {
      const user = await currentUser(req);
      if (!user || user.session_type !== 'native') { json(res, 401, { error: 'A valid Portal Player session is required.' }); return true; }
      const sourceUrl = new URL(req.url, 'http://portal.local');
      const game = String(sourceUrl.searchParams.get('game') || '');
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(game)) { json(res, 400, { error: 'Invalid game identifier.' }); return true; }
      const launchParams = new URLSearchParams({ game });
      const joinCode = String(sourceUrl.searchParams.get('join') || '').toUpperCase();
      if (joinCode && /^[A-Z0-9]{4,8}$/.test(joinCode)) launchParams.set('join', joinCode);
      if (sourceUrl.searchParams.get('createRoom') === '1') launchParams.set('createRoom', '1');
      if (sourceUrl.searchParams.get('quickJoin') === '1') launchParams.set('quickJoin', '1');
      const bearer = String(req.headers.authorization || '').match(/^Bearer\s+([A-Za-z0-9_-]{20,128})$/i)?.[1];
      if (!bearer) { json(res, 401, { error: 'Native app session is missing.' }); return true; }
      const token = randomBytes(32).toString('base64url');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const nativeToken = await client.query(`SELECT id, webview_session_id FROM native_access_tokens
          WHERE token_hash = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now() FOR UPDATE`, [sha256(bearer), user.id]);
        if (!nativeToken.rowCount) { await client.query('ROLLBACK'); json(res, 401, { error: 'Native app session expired.' }); return true; }
        if (nativeToken.rows[0].webview_session_id) await client.query('UPDATE user_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [nativeToken.rows[0].webview_session_id]);
        const inserted = await client.query(
          `INSERT INTO user_sessions (user_id, token_hash, expires_at, user_agent)
           VALUES ($1, $2, now() + interval '12 hours', $3) RETURNING id`,
          [user.id, sha256(token), String(req.headers['user-agent'] || 'Portal Player WebView').slice(0, 512)]
        );
        await client.query('UPDATE native_access_tokens SET webview_session_id = $2, last_used_at = now() WHERE id = $1', [nativeToken.rows[0].id, inserted.rows[0].id]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      const location = '/?' + launchParams.toString();
      res.writeHead(303, { location, 'set-cookie': cookieHeader(token), 'cache-control': 'no-store' });
      res.end(); return true;
    }

    if (pathname === '/api/auth/register' && req.method === 'POST') {
      if (rateLimited(req, 'register')) return json(res, 429, { error: 'Too many registration attempts. Try again later.' }), true;
      const body = await readJson(req);
      const username = typeof body.username === 'string' ? body.username.trim() : '';
      const email = typeof body.email === 'string' ? body.email.trim() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) {
        json(res, 400, { error: 'Username must be 3–20 characters using letters, numbers or underscores.' });
        return true;
      }
      if (!validEmail(email)) {
        json(res, 400, { error: 'Enter a valid email address.' });
        return true;
      }
      if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 1024) {
        json(res, 400, { error: 'Password must be at least 12 characters.' });
        return true;
      }
      const passwordHash = await argon2.hash(password, passwordOptions);
      const client = await pool.connect();
      let user;
      try {
        await client.query('BEGIN');
        const inserted = await client.query(
          'INSERT INTO users (username, username_normalized, email, email_normalized, password_hash) VALUES ($1, $2, $3, $4, $5) RETURNING id, username, email_verified_at',
          [username, username.toLowerCase(), email, email.toLowerCase(), passwordHash]
        );
        user = inserted.rows[0];
        await client.query('INSERT INTO profiles (user_id, display_name) VALUES ($1, $2)', [user.id, username]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        if (error.code === '23505') {
          json(res, 409, { error: 'That username or email is already in use.' });
          return true;
        }
        throw error;
      } finally { client.release(); }
      await createSession(user.id, req, res);
      json(res, 201, { user: { id: user.id, username: user.username, emailVerified: false }, message: 'Account created. Email verification is not enabled yet.' });
      return true;
    }

    if (pathname === '/api/auth/login' && req.method === 'POST') {
      if (rateLimited(req, 'login')) return json(res, 429, { error: 'Too many login attempts. Try again later.' }), true;
      const body = await readJson(req);
      const identity = typeof body.identity === 'string' ? body.identity.trim().toLowerCase() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      if (!identity || !password || identity.length > 254 || Buffer.byteLength(password, 'utf8') > 1024) {
        json(res, 400, { error: 'Enter your username or email and password.' });
        return true;
      }
      const result = await pool.query(
        `SELECT id, username, password_hash, email_verified_at, account_status
         FROM users WHERE username_normalized = $1 OR email_normalized = $1 LIMIT 1`,
        [identity]
      );
      const user = result.rows[0];
      const hashToVerify = user?.password_hash || await dummyPasswordHash;
      const passwordMatches = await argon2.verify(hashToVerify, password).catch(() => false);
      const valid = Boolean(user && user.account_status === 'active' && passwordMatches);
      if (!valid) {
        json(res, 401, { error: 'Invalid username/email or password.' });
        return true;
      }
      const twoFactor = await pool.query('SELECT enabled FROM user_totp WHERE user_id = $1', [user.id]);
      if (twoFactor.rows[0]?.enabled && !(await verifyTwoFactorCode(user.id, body.twoFactorCode))) {
        json(res, 401, { error: 'Enter a valid six-digit authenticator code.' });
        return true;
      }
      await createSession(user.id, req, res);
      json(res, 200, { user: { id: user.id, username: user.username, emailVerified: Boolean(user.email_verified_at) } });
      return true;
    }

    if (pathname === '/api/auth/me' && req.method === 'GET') {
      const user = await currentUser(req);
      if (!user) {
        json(res, 401, { error: 'Not signed in.' });
        return true;
      }
      json(res, 200, { user: { id: user.id, username: user.username, displayName: user.display_name || user.username, avatarUrl: user.avatar_url, emailVerified: Boolean(user.email_verified_at) } });
      return true;
    }

    if (pathname === '/api/auth/sessions' && req.method === 'GET') {
      const user = await currentUser(req);
      if (!user) { json(res, 401, { error: 'Not signed in.' }); return true; }
      const result = await pool.query(`SELECT * FROM (
        SELECT id, created_at, last_seen_at, expires_at, user_agent,
          (id = $2 AND $3 = 'browser') AS is_current, 'browser' AS session_type
        FROM user_sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
        UNION ALL
        SELECT id, created_at, last_used_at AS last_seen_at, expires_at, 'Portal Player' AS user_agent,
          (id = $2 AND $3 = 'native') AS is_current, 'native' AS session_type
        FROM native_access_tokens WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
      ) AS active_sessions ORDER BY last_seen_at DESC`, [user.id, user.session_id, user.session_type]);
      json(res, 200, { sessions: result.rows });
      return true;
    }

    const sessionMatch = pathname.match(/^\/api\/auth\/sessions\/([0-9a-f-]{36})$/i);
    if (sessionMatch && req.method === 'DELETE') {
      const user = await currentUser(req);
      if (!user) { json(res, 401, { error: 'Not signed in.' }); return true; }
      const browserResult = await pool.query(`UPDATE user_sessions SET revoked_at = now()
        WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id`, [sessionMatch[1], user.id]);
      const nativeResult = await pool.query(`UPDATE native_access_tokens SET revoked_at = now()
        WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id`, [sessionMatch[1], user.id]);
      const revoked = browserResult.rowCount > 0 || nativeResult.rowCount > 0;
      if (revoked && sessionMatch[1] === user.session_id && user.session_type === 'browser') {
        json(res, 200, { ok: true, revoked: true }, { 'set-cookie': cookieHeader('', true) });
      } else json(res, 200, { ok: true, revoked });
      return true;
    }

    if (pathname === '/api/auth/logout-all' && req.method === 'POST') {
      const user = await currentUser(req);
      if (!user) { json(res, 401, { error: 'Not signed in.' }); return true; }
      await pool.query('UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [user.id]);
      await pool.query('UPDATE native_access_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [user.id]);
      json(res, 200, { ok: true }, { 'set-cookie': cookieHeader('', true) });
      return true;
    }

    if (pathname === '/api/auth/logout' && req.method === 'POST') {
      const token = getCookie(req, SESSION_COOKIE);
      if (token && token.length <= 128) {
        await pool.query('UPDATE user_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL', [sha256(token)]);
      }
      json(res, 200, { ok: true }, { 'set-cookie': cookieHeader('', true) });
      return true;
    }

    json(res, 404, { error: 'Unknown authentication endpoint.' });
    return true;
  } catch (error) {
    console.error('Authentication request failed:', error.message);
    json(res, error.status || 503, { error: error.status ? error.message : 'Account service is temporarily unavailable.', ...(process.env.NODE_ENV === 'test' ? { debug: error.message } : {}) });
    return true;
  }
}

export async function authDatabaseReady() {
  try {
    await ensureDatabase();
    await pool.query('SELECT 1');
    return true;
  } catch (error) {
    console.error('Account database initialization failed:', error.message);
    return false;
  }
}

export async function handleSocialRequest(req, res, pathname) {
  if (!pathname.startsWith('/api/friends') && !pathname.startsWith('/api/blocks')) return false;
  if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
    json(res, 405, { error: 'Method not allowed.' }, { allow: 'GET, POST, DELETE' });
    return true;
  }
  try {
    await ensureDatabase();
    if (req.method !== 'GET' && !requestAllowed(req)) {
      json(res, 403, { error: 'Request origin was not accepted.' });
      return true;
    }
    const user = await currentUser(req);
    if (!user) { json(res, 401, { error: 'Sign in to use friends.' }); return true; }
    if (process.env.NODE_ENV === 'production' && !user.email_verified_at) {
      json(res, 403, { error: 'Verify your email address before using Portal friends.' });
      return true;
    }

    if (pathname === '/api/friends' && req.method === 'GET') {
      const [friends, incoming, outgoing] = await Promise.all([
        pool.query(`SELECT u.id, u.username, p.display_name, p.avatar_url,
            (EXISTS (SELECT 1 FROM user_sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL
              AND s.expires_at > now() AND s.last_seen_at > now() - interval '3 minutes')
             OR EXISTS (SELECT 1 FROM native_access_tokens t WHERE t.user_id = u.id AND t.revoked_at IS NULL
              AND t.expires_at > now() AND t.last_used_at > now() - interval '3 minutes')) AS online,
            active_game.game_id, active_game.game_title
          FROM friendships f
          JOIN users u ON u.id = CASE WHEN f.user_low = $1 THEN f.user_high ELSE f.user_low END
          LEFT JOIN profiles p ON p.user_id = u.id
          LEFT JOIN LATERAL (
            SELECT s.game_id, g.title AS game_title, m.room_code, s.id AS server_id, s.endpoint_url
            FROM game_server_members m
            JOIN game_servers s ON s.id = m.server_id JOIN games g ON g.id = s.game_id
            WHERE m.user_id = u.id AND m.room_code IS NOT NULL
              AND s.last_heartbeat_at > now() - interval '30 seconds'
              AND s.status IN ('ready','full') ORDER BY m.joined_at DESC LIMIT 1
          ) active_game ON true
          WHERE f.user_low = $1 OR f.user_high = $1
          ORDER BY COALESCE(p.display_name, u.username)`, [user.id]),
        pool.query(`SELECT r.id, r.created_at, u.id AS user_id, u.username, p.display_name
          FROM friend_requests r JOIN users u ON u.id = r.sender_id
          LEFT JOIN profiles p ON p.user_id = u.id
          WHERE r.receiver_id = $1 AND r.status = 'pending' ORDER BY r.created_at DESC`, [user.id]),
        pool.query(`SELECT r.id, r.created_at, u.id AS user_id, u.username, p.display_name
          FROM friend_requests r JOIN users u ON u.id = r.receiver_id
          LEFT JOIN profiles p ON p.user_id = u.id
          WHERE r.sender_id = $1 AND r.status = 'pending' ORDER BY r.created_at DESC`, [user.id])
      ]);
      const friendsWithPresence = friends.rows.map((friend) => {
        const presence = getPresence(friend.id);
        return {
          ...friend,
          online: Boolean(presence) || Boolean(friend.online),
          game_id: presence?.gameId || friend.game_id || null,
          game_title: presence ? null : friend.game_title || null,
          room_code: presence?.roomCode || friend.room_code || null,
          server_id: friend.server_id || null,
          endpoint_url: friend.endpoint_url || null
        };
      });
      json(res, 200, { friends: friendsWithPresence, incoming: incoming.rows, outgoing: outgoing.rows });
      return true;
    }

    if (pathname === '/api/friends/requests' && req.method === 'POST') {
      if (rateLimited(req, 'friend-request')) { json(res, 429, { error: 'Too many friend requests. Try again later.' }); return true; }
      const body = await readJson(req);
      const target = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
      if (!/^[a-z0-9_]{3,20}$/.test(target)) { json(res, 400, { error: 'Enter a valid username.' }); return true; }
      const result = await pool.query('SELECT id FROM users WHERE username_normalized = $1 AND account_status = $2', [target, 'active']);
      const recipient = result.rows[0];
      if (!recipient) { json(res, 404, { error: 'User not found.' }); return true; }
      if (recipient.id === user.id) { json(res, 400, { error: 'You cannot add yourself.' }); return true; }
      const blocked = await pool.query(`SELECT 1 FROM user_blocks WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1)`, [user.id, recipient.id]);
      if (blocked.rowCount) { json(res, 403, { error: 'This friend request cannot be sent.' }); return true; }
      const existingFriend = await pool.query('SELECT 1 FROM friendships WHERE user_low = LEAST($1::uuid, $2::uuid) AND user_high = GREATEST($1::uuid, $2::uuid)', [user.id, recipient.id]);
      if (existingFriend.rowCount) { json(res, 409, { error: 'You are already friends.' }); return true; }
      const pending = await pool.query(`SELECT id, sender_id FROM friend_requests WHERE status = 'pending' AND ((sender_id = $1 AND receiver_id = $2) OR (sender_id = $2 AND receiver_id = $1)) LIMIT 1`, [user.id, recipient.id]);
      if (pending.rowCount) {
        if (pending.rows[0].sender_id === recipient.id) {
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            await client.query(`UPDATE friend_requests SET status = 'accepted', updated_at = now() WHERE id = $1 AND status = 'pending'`, [pending.rows[0].id]);
            await client.query('INSERT INTO friendships (user_low, user_high) VALUES (LEAST($1::uuid, $2::uuid), GREATEST($1::uuid, $2::uuid)) ON CONFLICT DO NOTHING', [user.id, recipient.id]);
            await client.query('COMMIT');
          } catch (error) { await client.query('ROLLBACK'); throw error; }
          finally { client.release(); }
          json(res, 200, { ok: true, accepted: true });
          return true;
        }
        json(res, 409, { error: 'A request is already pending.' }); return true;
      }
      const created = await pool.query(`INSERT INTO friend_requests (sender_id, receiver_id) VALUES ($1, $2) RETURNING id, created_at`, [user.id, recipient.id]);
      json(res, 201, { request: { id: created.rows[0].id, username: target, createdAt: created.rows[0].created_at } });
      return true;
    }

    const requestMatch = pathname.match(/^\/api\/friends\/requests\/([0-9a-f-]{36})\/(accept|decline|cancel)$/i);
    if (requestMatch && req.method === 'POST') {
      const [, requestId, action] = requestMatch;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const found = await client.query(`SELECT id, sender_id, receiver_id FROM friend_requests WHERE id = $1 AND ${action === 'cancel' ? 'sender_id' : 'receiver_id'} = $2 AND status = 'pending' FOR UPDATE`, [requestId, user.id]);
        if (!found.rowCount) { await client.query('ROLLBACK'); json(res, 404, { error: 'Pending request not found.' }); return true; }
        const request = found.rows[0];
        await client.query('UPDATE friend_requests SET status = $2, updated_at = now() WHERE id = $1', [requestId, action === 'accept' ? 'accepted' : action === 'cancel' ? 'cancelled' : 'declined']);
        if (action === 'accept') {
          const blocked = await client.query('SELECT 1 FROM user_blocks WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1)', [user.id, request.sender_id]);
          if (blocked.rowCount) { await client.query('ROLLBACK'); json(res, 403, { error: 'This request cannot be accepted.' }); return true; }
          await client.query('INSERT INTO friendships (user_low, user_high) VALUES (LEAST($1::uuid, $2::uuid), GREATEST($1::uuid, $2::uuid)) ON CONFLICT DO NOTHING', [user.id, request.sender_id]);
        }
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
      json(res, 200, { ok: true, status: action === 'accept' ? 'accepted' : action === 'cancel' ? 'cancelled' : 'declined' });
      return true;
    }

    const directJoinMatch = pathname.match(/^\/api\/friends\/([0-9a-f-]{36})\/join$/i);
    if (directJoinMatch && req.method === 'POST') {
      const targetId = directJoinMatch[1];
      const relationship = await pool.query(`SELECT 1 FROM friendships f
        WHERE ((f.user_low = $1 AND f.user_high = $2) OR (f.user_low = $2 AND f.user_high = $1))
        AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE
          (b.blocker_id = $1 AND b.blocked_id = $2) OR (b.blocker_id = $2 AND b.blocked_id = $1))`, [user.id, targetId]);
      if (!relationship.rowCount) { json(res, 403, { error: 'You can only join a friend who is still on your friends list.' }); return true; }
      const dedicated = await pool.query(`SELECT s.game_id, m.room_code, s.id AS server_id
        FROM game_server_members m JOIN game_servers s ON s.id = m.server_id
        WHERE m.user_id = $1 AND m.room_code IS NOT NULL
          AND s.last_heartbeat_at > now() - interval '30 seconds'
          AND s.status IN ('ready','full') AND s.current_players < s.capacity
        ORDER BY s.current_players::decimal / s.capacity, s.created_at LIMIT 1`, [targetId]);
      if (dedicated.rowCount) {
        json(res, 200, { gameId: dedicated.rows[0].game_id, roomCode: dedicated.rows[0].room_code, serverId: dedicated.rows[0].server_id });
        return true;
      }
      const presence = getPresence(targetId);
      if (!presence) { json(res, 409, { error: 'Your friend is not currently in a Portal game.' }); return true; }
      json(res, 200, { gameId: presence.gameId, roomCode: presence.roomCode });
      return true;
    }

    const friendMatch = pathname.match(/^\/api\/friends\/([0-9a-f-]{36})$/i);
    if (friendMatch && req.method === 'DELETE') {
      const result = await pool.query('DELETE FROM friendships WHERE user_low = LEAST($1::uuid, $2::uuid) AND user_high = GREATEST($1::uuid, $2::uuid)', [user.id, friendMatch[1]]);
      json(res, 200, { ok: true, removed: result.rowCount > 0 });
      return true;
    }

    const blockMatch = pathname.match(/^\/api\/blocks\/([0-9a-f-]{36})$/i);
    if (blockMatch && req.method === 'POST') {
      if (blockMatch[1] === user.id) { json(res, 400, { error: 'You cannot block yourself.' }); return true; }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [user.id, blockMatch[1]]);
        await client.query('DELETE FROM friendships WHERE user_low = LEAST($1::uuid, $2::uuid) AND user_high = GREATEST($1::uuid, $2::uuid)', [user.id, blockMatch[1]]);
        await client.query(`UPDATE friend_requests SET status = 'cancelled', updated_at = now()
          WHERE status = 'pending' AND ((sender_id = $1 AND receiver_id = $2) OR (sender_id = $2 AND receiver_id = $1))`, [user.id, blockMatch[1]]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
      json(res, 200, { ok: true, blocked: true });
      return true;
    }
    if (blockMatch && req.method === 'DELETE') {
      await pool.query('DELETE FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2', [user.id, blockMatch[1]]);
      json(res, 200, { ok: true, blocked: false });
      return true;
    }
    json(res, 404, { error: 'Unknown social endpoint.' });
    return true;
  } catch (error) {
    console.error('Social request failed:', error.message);
    json(res, error.status || 503, { error: error.status ? error.message : 'Social service is temporarily unavailable.' });
    return true;
  }
}

export async function authenticateSession(req) {
  await ensureDatabase();
  return currentUser(req);
}
