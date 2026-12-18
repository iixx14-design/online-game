import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import argon2 from 'argon2';
import pg from 'pg';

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
  if (!token || token.length > 128) return null;
  const result = await pool.query(
    `SELECT u.id, u.username, u.email_verified_at, u.account_status, p.display_name, p.avatar_url
     FROM user_sessions s JOIN users u ON u.id = s.user_id
     LEFT JOIN profiles p ON p.user_id = u.id
     WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
       AND u.account_status = 'active'
     LIMIT 1`,
    [sha256(token)]
  );
  if (!result.rowCount) return null;
  await pool.query('UPDATE user_sessions SET last_seen_at = now() WHERE token_hash = $1', [sha256(token)]);
  return result.rows[0];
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
    json(res, error.status || 503, { error: error.status ? error.message : 'Account service is temporarily unavailable.' });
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
