import { createHash, randomBytes, createCipheriv, createDecipheriv, createHmac, timingSafeEqual } from 'node:crypto';
import argon2 from 'argon2';
import pg from 'pg';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const { Pool } = pg;
const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL, max: 4, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000 }) : null;
const COOKIE = 'portal_session';
const hash = (value) => createHash('sha256').update(value).digest();
const passwordOptions = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };
const securityAttempts = new Map();
function limitSecurity(key, maximum, windowMs) {
  if (process.env.NODE_ENV === 'test') return false;
  const now = Date.now(), current = securityAttempts.get(key);
  if (!current || current.resetAt <= now) {
    securityAttempts.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  current.count++;
  if (current.count > maximum) return true;
  return false;
}

let schemaReady = false;
let schemaInitialization = null;

function reply(res, status, value, headers = {}) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
  res.end(body);
}
async function body(req) {
  const parts = []; let size = 0;
  for await (const part of req) { size += part.length; if (size > 32_768) throw Object.assign(new Error('Request too large.'), { status: 413 }); parts.push(part); }
  try { const data = JSON.parse(Buffer.concat(parts).toString('utf8')); if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(); return data; }
  catch { throw Object.assign(new Error('Invalid request body.'), { status: 400 }); }
}
async function ensureDb() {
  if (!pool) throw Object.assign(new Error('Account database is not configured.'), { status: 503 });
  if (schemaReady) return;
  if (!schemaInitialization) {
    schemaInitialization = (async () => {
      const client = await pool.connect();
      let locked = false;
      try {
        await client.query("SELECT pg_advisory_lock(hashtext('portal_platform_schema_v1'))");
        locked = true;
        if (!schemaReady) {
          const sql = await readFile(path.join(ROOT, 'migrations', '002_portal_services.sql'), 'utf8');
          await client.query(sql);
          schemaReady = true;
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
    const at = part.indexOf('=');
    if (at >= 0 && part.slice(0, at).trim() === COOKIE) return part.slice(at + 1).trim();
  }
  return '';
}
async function userFor(req) {
  const token = cookie(req);
  if (!token || token.length > 128) return null;
  const result = await pool.query(`SELECT u.id, u.username, u.email, u.email_verified_at, u.account_status, s.id AS session_id
    FROM user_sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.account_status = 'active' LIMIT 1`, [hash(token)]);
  return result.rows[0] || null;
}
function allowedOrigin(req) {
  if (process.env.NODE_ENV !== 'production') return true;
  try { return Boolean(req.headers.origin) && new URL(req.headers.origin).host === req.headers.host; } catch { return false; }
}
function encryptionKey() {
  const value = process.env.PORTAL_TOTP_ENCRYPTION_KEY || '';
  const key = Buffer.from(value, 'base64');
  if (key.length !== 32) throw Object.assign(new Error('Two-factor setup is disabled until PORTAL_TOTP_ENCRYPTION_KEY is set to a base64-encoded 32-byte key.'), { status: 503 });
  return key;
}
function base32Encode(buffer) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, value = 0, output = '';
  for (const byte of buffer) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { output += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits) output += alphabet[(value << (5 - bits)) & 31];
  return output;
}
function base32Decode(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, value = 0; const out = [];
  for (const char of String(text).replace(/=+$/g, '').toUpperCase()) {
    const index = alphabet.indexOf(char); if (index < 0) throw new Error('Invalid authenticator secret.');
    value = (value << 5) | index; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function encryptSecret(secret) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return { ciphertext, iv, tag: cipher.getAuthTag() };
}
function decryptSecret(row) {
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), row.secret_iv);
  decipher.setAuthTag(row.secret_tag);
  return Buffer.concat([decipher.update(row.secret_ciphertext), decipher.final()]).toString('utf8');
}
function totp(secret, step) {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  const number = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(number).padStart(6, '0');
}
async function verifyTotp(userId, code) {
  if (!/^\d{6}$/.test(String(code || ''))) return false;
  const result = await pool.query('SELECT * FROM user_totp WHERE user_id = $1 AND enabled = true', [userId]);
  if (!result.rowCount) return true;
  const row = result.rows[0], secret = decryptSecret(row), stepNow = Math.floor(Date.now() / 30_000);
  for (const step of [stepNow - 1, stepNow, stepNow + 1]) {
    const expected = Buffer.from(totp(secret, step)), supplied = Buffer.from(String(code));
    if (expected.length === supplied.length && timingSafeEqual(expected, supplied) && step > Number(row.last_used_step)) {
      await pool.query('UPDATE user_totp SET last_used_step = $2, updated_at = now() WHERE user_id = $1', [userId, step]);
      return true;
    }
  }
  return false;
}
export async function verifyTwoFactorCode(userId, code) {
  await ensureDb();
  const result = await pool.query('SELECT enabled FROM user_totp WHERE user_id = $1', [userId]);
  if (!result.rows[0]?.enabled) return true;
  return verifyTotp(userId, code);
}
async function sendPortalEmail({ to, subject, text, html }) {
  const required = ['SMTP_HOST', 'SMTP_FROM'];
  if (required.some((key) => !process.env[key])) throw Object.assign(new Error('Email delivery is not configured. Set SMTP_HOST and SMTP_FROM (and SMTP_USER/SMTP_PASS when required).'), { status: 503 });
  const nodemailer = (await import('nodemailer')).default;
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE || '').toLowerCase() === 'true',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || '' } : undefined,
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000
  });
  await transport.sendMail({ from: process.env.SMTP_FROM, to, subject, text, html });
  transport.close();
}
function publicUrl(req) {
  const configured = process.env.PORTAL_PUBLIC_URL;
  if (configured) return configured.replace(/\/$/, '');
  if (process.env.NODE_ENV !== 'production' && req.headers.origin) return String(req.headers.origin).replace(/\/$/, '');
  throw Object.assign(new Error('Set PORTAL_PUBLIC_URL to your Portal website address.'), { status: 503 });
}
async function newToken(table, userId, lifetime) {
  const token = randomBytes(32).toString('base64url');
  await pool.query(`INSERT INTO ${table} (user_id, token_hash, expires_at) VALUES ($1, $2, now() + $3::interval)`, [userId, hash(token), lifetime]);
  return token;
}
async function sendVerification(req, user) {
  const token = await newToken('email_verification_tokens', user.id, '24 hours');
  const link = `${publicUrl(req)}/?verifyEmail=${encodeURIComponent(token)}`;
  await sendPortalEmail({ to: user.email, subject: 'Verify your Portal email', text: `Verify your Portal email by opening this link: ${link}\nThis link expires in 24 hours. If you did not create this account, ignore this email.`, html: `<p>Verify your Portal email:</p><p><a href="${link}">Verify email address</a></p><p>This link expires in 24 hours.</p>` });
}
export async function handleSecurityRequest(req, res, pathname) {
  if (!pathname.startsWith('/api/security/')) return false;
  if (req.method !== 'POST') { reply(res, 405, { error: 'POST required.' }, { allow: 'POST' }); return true; }
  try {
    await ensureDb();
    if (!allowedOrigin(req)) { reply(res, 403, { error: 'Request origin was not accepted.' }); return true; }
    const data = await body(req);
    const user = await userFor(req);

    if (pathname === '/api/security/email/resend') {
      if (!user) { reply(res, 401, { error: 'Sign in first.' }); return true; }
      if (user.email_verified_at) { reply(res, 200, { ok: true, message: 'Your email is already verified.' }); return true; }
      if (limitSecurity('verify:' + user.id, 3, 60 * 60 * 1000)) { reply(res, 429, { error: 'Too many verification emails were requested. Try again later.' }); return true; }
      await sendVerification(req, user);
      reply(res, 200, { ok: true, message: 'Verification email sent. Check your inbox and spam folder.' }); return true;
    }

    if (pathname === '/api/security/email/verify') {
      const token = typeof data.token === 'string' ? data.token : '';
      if (token.length < 20 || token.length > 128) { reply(res, 400, { error: 'Verification link is invalid or expired.' }); return true; }
      const result = await pool.query(`UPDATE email_verification_tokens SET used_at = now()
        WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id`, [hash(token)]);
      if (!result.rowCount) { reply(res, 400, { error: 'Verification link is invalid or expired.' }); return true; }
      await pool.query('UPDATE users SET email_verified_at = now(), updated_at = now() WHERE id = $1', [result.rows[0].user_id]);
      await pool.query('UPDATE email_verification_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL', [result.rows[0].user_id]);
      reply(res, 200, { ok: true, message: 'Email verified. You can now use Portal social and creator services.' }); return true;
    }

    if (pathname === '/api/security/password/forgot') {
      const identity = typeof data.identity === 'string' ? data.identity.trim().toLowerCase() : '';
      if (!identity || identity.length > 254) { reply(res, 400, { error: 'Enter the email address or username on your account.' }); return true; }
      if (limitSecurity('reset:' + hash(identity).toString('hex'), 5, 60 * 60 * 1000)) {
        reply(res, 200, { ok: true, message: 'If that account exists and email delivery is configured, a password reset email will be sent.' }); return true;
      }
      const result = await pool.query(`SELECT id, email FROM users WHERE (email_normalized = $1 OR username_normalized = $1)
        AND account_status = 'active' LIMIT 1`, [identity]);
      if (result.rowCount) {
        const token = await newToken('password_reset_tokens', result.rows[0].id, '30 minutes');
        const link = `${publicUrl(req)}/?resetPassword=${encodeURIComponent(token)}`;
        try {
          await sendPortalEmail({ to: result.rows[0].email, subject: 'Reset your Portal password', text: `Reset your Portal password using this link: ${link}\nThis link expires in 30 minutes. If you did not request this, ignore this email.`, html: `<p>Reset your Portal password:</p><p><a href="${link}">Reset password</a></p><p>This link expires in 30 minutes.</p>` });
        } catch (mailError) {
          console.error('Portal password reset email delivery failed:', mailError.message);
        }
      }
      reply(res, 200, { ok: true, message: 'If that account exists and email delivery is configured, a password reset email will be sent.' }); return true;
    }

    if (pathname === '/api/security/password/reset') {
      const token = typeof data.token === 'string' ? data.token : '';
      const password = typeof data.password === 'string' ? data.password : '';
      if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 1024) { reply(res, 400, { error: 'Password must be at least 12 characters.' }); return true; }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const found = await client.query('SELECT id, user_id FROM password_reset_tokens WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() FOR UPDATE', [hash(token)]);
        if (!found.rowCount) { await client.query('ROLLBACK'); reply(res, 400, { error: 'Reset link is invalid or expired.' }); return true; }
        const userId = found.rows[0].user_id, passwordHash = await argon2.hash(password, passwordOptions);
        await client.query('UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1', [userId, passwordHash]);
        await client.query('UPDATE password_reset_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL', [userId]);
        await client.query('UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
        await client.query('UPDATE user_sessions SET revoked_at = now() WHERE id IN (SELECT webview_session_id FROM native_access_tokens WHERE user_id = $1 AND webview_session_id IS NOT NULL)', [userId]);
        await client.query('UPDATE native_access_tokens SET revoked_at = now(), webview_session_id = NULL WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      reply(res, 200, { ok: true, message: 'Password changed. Sign in with your new password.' }); return true;
    }

    if (pathname === '/api/security/2fa/setup') {
      if (!user) { reply(res, 401, { error: 'Sign in first.' }); return true; }
      const existingTotp = await pool.query('SELECT enabled FROM user_totp WHERE user_id = $1', [user.id]);
      if (existingTotp.rows[0]?.enabled) { reply(res, 409, { error: 'Two-factor authentication is already enabled. Disable it first to replace the authenticator.' }); return true; }
      const secret = base32Encode(randomBytes(20)), encrypted = encryptSecret(secret);
      await pool.query(`INSERT INTO user_totp (user_id, secret_ciphertext, secret_iv, secret_tag, enabled, last_used_step)
        VALUES ($1, $2, $3, $4, false, 0)
        ON CONFLICT (user_id) DO UPDATE SET secret_ciphertext = EXCLUDED.secret_ciphertext, secret_iv = EXCLUDED.secret_iv,
        secret_tag = EXCLUDED.secret_tag, enabled = false, last_used_step = 0, updated_at = now()`,
        [user.id, encrypted.ciphertext, encrypted.iv, encrypted.tag]);
      const issuer = 'Portal', label = encodeURIComponent(`${issuer}:${user.email}`);
      reply(res, 200, { secret, otpauthUrl: `otpauth://totp/${label}?secret=${secret}&issuer=Portal&algorithm=SHA1&digits=6&period=30`, message: 'Add this account to an authenticator app, then confirm with a six-digit code.' }); return true;
    }

    if (pathname === '/api/security/2fa/enable') {
      if (!user) { reply(res, 401, { error: 'Sign in first.' }); return true; }
      if (limitSecurity('2fa-enable:' + user.id, 10, 15 * 60 * 1000)) { reply(res, 429, { error: 'Too many authenticator attempts. Try again later.' }); return true; }
      const record = await pool.query('SELECT * FROM user_totp WHERE user_id = $1', [user.id]);
      if (!record.rowCount || !/^[0-9]{6}$/.test(String(data.code || ''))) { reply(res, 400, { error: 'Start setup and enter a six-digit code.' }); return true; }
      const secret = decryptSecret(record.rows[0]), step = Math.floor(Date.now() / 30_000);
      const matched = [step - 1, step, step + 1].some((candidate) => totp(secret, candidate) === String(data.code));
      if (!matched) { reply(res, 400, { error: 'That authenticator code is not valid. Try the current code.' }); return true; }
      await pool.query('UPDATE user_totp SET enabled = true, last_used_step = $2, updated_at = now() WHERE user_id = $1', [user.id, step]);
      reply(res, 200, { ok: true, enabled: true }); return true;
    }

    if (pathname === '/api/security/2fa/disable') {
      if (!user) { reply(res, 401, { error: 'Sign in first.' }); return true; }
      if (limitSecurity('2fa-disable:' + user.id, 5, 15 * 60 * 1000)) { reply(res, 429, { error: 'Too many authenticator attempts. Try again later.' }); return true; }
      const result = await pool.query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
      const passwordOk = await argon2.verify(result.rows[0].password_hash, String(data.password || '')).catch(() => false);
      if (!passwordOk || !(await verifyTotp(user.id, data.code))) { reply(res, 401, { error: 'Password or authenticator code is incorrect.' }); return true; }
      await pool.query('DELETE FROM user_totp WHERE user_id = $1', [user.id]);
      reply(res, 200, { ok: true, enabled: false }); return true;
    }

    if (pathname === '/api/security/account/delete') {
      if (!user) { reply(res, 401, { error: 'Sign in first.' }); return true; }
      if (String(data.confirmation || '') !== 'DELETE') { reply(res, 400, { error: 'Type DELETE to confirm account deletion.' }); return true; }
      if (limitSecurity('account-delete:' + user.id, 5, 60 * 60 * 1000)) { reply(res, 429, { error: 'Too many account deletion attempts. Try again later.' }); return true; }
      const result = await pool.query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
      const passwordOk = await argon2.verify(result.rows[0].password_hash, String(data.password || '')).catch(() => false);
      if (!passwordOk) { reply(res, 401, { error: 'Password is incorrect.' }); return true; }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('UPDATE users SET account_status = $2, username = $3, username_normalized = $3, email = $4, email_normalized = $4, password_hash = $5, updated_at = now() WHERE id = $1',
          [user.id, 'deleted', `deleted_${user.id.replaceAll('-', '').slice(0, 12)}`, `deleted+${user.id}@example.invalid`, await argon2.hash(randomBytes(32).toString('hex'), passwordOptions)]);
        await client.query('UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [user.id]);
        await client.query('UPDATE native_access_tokens SET revoked_at = now(), webview_session_id = NULL WHERE user_id = $1 AND revoked_at IS NULL', [user.id]);
        await client.query("UPDATE games SET visibility = 'private', moderation_status = 'disabled', updated_at = now() WHERE creator_id = $1", [user.id]);
        await client.query('DELETE FROM profiles WHERE user_id = $1', [user.id]);
        await client.query('DELETE FROM friendships WHERE user_low = $1 OR user_high = $1', [user.id]);
        await client.query('DELETE FROM friend_requests WHERE sender_id = $1 OR receiver_id = $1', [user.id]);
        await client.query('DELETE FROM user_blocks WHERE blocker_id = $1 OR blocked_id = $1', [user.id]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
      reply(res, 200, { ok: true }, { 'set-cookie': 'portal_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + secure }); return true;
    }

    reply(res, 404, { error: 'Unknown security endpoint.' }); return true;
  } catch (error) {
    console.error('Portal account security error:', error.message);
    reply(res, error.status || 503, { error: error.status ? error.message : 'Account security service is temporarily unavailable.' });
    return true;
  }
}
