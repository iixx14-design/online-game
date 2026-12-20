import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
const scrypt = promisify(scryptCallback);
const SESSION_DAYS = 30;
const MAX_BODY_BYTES = 16 * 1024;
const attempts = new Map();
let poolPromise;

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
  `);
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

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('Request too large.'), { status: 413 });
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
  return item.count > (route === 'register' ? 8 : 20);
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
  return { id: row.id, username: row.username, email: row.email, createdAt: row.created_at };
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
    `SELECT a.id, a.username
     FROM portal_sessions s
     JOIN portal_accounts a ON a.id=s.account_id
     WHERE s.token_hash=$1 AND s.expires_at>NOW()`,
    [hash]
  );
  const row = result.rows[0];
  if (!row) return null;
  await db.query('UPDATE portal_sessions SET last_used_at=NOW() WHERE token_hash=$1', [hash]);
  return { id: row.id, username: row.username };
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

let avatarCatalogPromise;
async function readAvatarCatalog() {
  if (!avatarCatalogPromise) {
    avatarCatalogPromise = readFile(new URL('../portal-web/avatar-items.json', import.meta.url), 'utf8')
      .then((source) => JSON.parse(source));
  }
  return avatarCatalogPromise;
}

export async function handleAccountRequest(req, res, pathname) {
  if (!pathname.startsWith('/api/accounts/') && !pathname.startsWith('/api/avatars/') && !pathname.startsWith('/api/social/')) return false;
  try {
    const db = await database();
    if (!db) {
      send(res, 503, { error: 'Accounts are not available yet: the persistent database is not configured.' });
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
        'SELECT id, username, email, created_at, password_hash FROM portal_accounts WHERE username_normalized=$1 OR email_normalized=$1 LIMIT 1',
        [identity]
      );
      const row = result.rows[0];
      const valid = row ? await verifyPassword(password, row.password_hash) : await verifyPassword(password || 'invalid-password-placeholder', 'scrypt:00000000000000000000000000000000:' + '0'.repeat(128));
      if (!row || !valid) { send(res, 401, { error: 'Email/username or password is incorrect.' }); return true; }
      const session = await createSession(db, row.id);
      send(res, 200, { account: publicAccount(row), session });
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/accounts/me') {
      const token = bearer(req);
      if (!token) { send(res, 401, { error: 'Sign in to continue.' }); return true; }
      const result = await db.query(
        'SELECT a.id, a.username, a.email, a.created_at FROM portal_sessions s JOIN portal_accounts a ON a.id=s.account_id WHERE s.token_hash=$1 AND s.expires_at>NOW()',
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
        const result = await db.query('SELECT selections, updated_at FROM portal_avatars WHERE account_id=$1', [accountId]);
        const row = result.rows[0];
        send(res, 200, { avatar: row?.selections || null, updatedAt: row?.updated_at || null });
        return true;
      }
      if (req.method === 'PUT') {
        const body = await readJson(req);
        if (!body.selections || typeof body.selections !== 'object' || Array.isArray(body.selections)) {
          send(res, 400, { error: 'Send a character selection for each body part.' });
          return true;
        }
        const catalog = await readAvatarCatalog();
        const selections = {};
        for (const category of catalog.categories) {
          const selectedId = body.selections[category];
          const item = catalog.items.find((entry) => entry.id === selectedId && entry.category === category);
          if (!item) { send(res, 400, { error: `Choose a valid ${category} item.` }); return true; }
          if (!item.unlockedByDefault) {
            send(res, 403, { error: `${item.name} is locked. Paid avatar items will be available when the Bytes marketplace launches.` });
            return true;
          }
          selections[category] = item.id;
        }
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
