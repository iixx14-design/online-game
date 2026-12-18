import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hasDatabase = Boolean(process.env.DATABASE_URL);

async function freePort() {
  return await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

test('account registration, session, logout and login work against PostgreSQL', { skip: !hasDatabase }, async (t) => {
  const port = await freePort();
  const child = spawn(process.execPath, ['server/server.js'], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'test', PORTAL_HOST: '127.0.0.1', PORTAL_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  t.after(() => child.kill('SIGTERM'));

  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (response.ok && output.includes('Account database: connected')) { ready = true; break; }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(ready, true, `server and PostgreSQL should become ready. Output: ${output}`);

  const base = `http://127.0.0.1:${port}`;
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const username = `Portal_${suffix}`.slice(0, 20);
  const email = `portal_${suffix}@example.test`;
  const password = 'correct horse battery staple 42!';

  const register = await fetch(`${base}/api/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, email, password })
  });
  assert.equal(register.status, 201);
  const registered = await register.json();
  assert.equal(registered.user.username, username);
  assert.match(register.headers.get('set-cookie') || '', /HttpOnly/);
  const cookie = (register.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookie.startsWith('portal_session='));

  const me = await fetch(`${base}/api/auth/me`, { headers: { cookie } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).user.username, username);

  const duplicate = await fetch(`${base}/api/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, email: email.toUpperCase(), password })
  });
  assert.equal(duplicate.status, 409);

  const logout = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie } });
  assert.equal(logout.status, 200);
  const revoked = await fetch(`${base}/api/auth/me`, { headers: { cookie } });
  assert.equal(revoked.status, 401);

  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identity: email, password })
  });
  assert.equal(login.status, 200);
  const newCookie = (login.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(newCookie.startsWith('portal_session='));

  const sessions = await fetch(`${base}/api/auth/sessions`, { headers: { cookie: newCookie } });
  const sessionList = await sessions.json();
  assert.equal(sessions.status, 200, JSON.stringify(sessionList));
  assert.equal(sessionList.sessions.length, 1);
  assert.equal(sessionList.sessions[0].is_current, true);

  const nativeLogin = await fetch(`${base}/api/auth/native-login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identity: email, password })
  });
  assert.equal(nativeLogin.status, 200);
  const nativeData = await nativeLogin.json();
  assert.ok(nativeData.accessToken);
  assert.equal(nativeData.user.username, username);
  const nativeMe = await fetch(`${base}/api/auth/me`, { headers: { authorization: `Bearer ${nativeData.accessToken}` } });
  assert.equal(nativeMe.status, 200);
  assert.equal((await nativeMe.json()).user.username, username);

  const webviewHandoff = await fetch(`${base}/api/auth/native-webview?game=sky-islands-survival&quickJoin=1`, {
    headers: { authorization: `Bearer ${nativeData.accessToken}` },
    redirect: 'manual'
  });
  assert.equal(webviewHandoff.status, 303);
  assert.match(webviewHandoff.headers.get('location') || '', /game=sky-islands-survival.*quickJoin=1/);
  const webviewCookie = (webviewHandoff.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(webviewCookie.startsWith('portal_session='));
  const webviewMe = await fetch(`${base}/api/auth/me`, { headers: { cookie: webviewCookie } });
  assert.equal(webviewMe.status, 200);

  const nativeSessions = await fetch(`${base}/api/auth/sessions`, { headers: { cookie: newCookie } });
  const nativeSessionRows = (await nativeSessions.json()).sessions;
  assert.ok(nativeSessionRows.some((session) => session.session_type === 'native'));
  assert.ok(nativeSessionRows.some((session) => session.session_type === 'browser' && session.is_current));

  const secondUsername = `Friend_${suffix}`.slice(0, 20);
  const secondRegister = await fetch(`${base}/api/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: secondUsername, email: `friend_${suffix}@example.test`, password })
  });
  assert.equal(secondRegister.status, 201);
  const secondCookie = (secondRegister.headers.get('set-cookie') || '').split(';')[0];

  const request = await fetch(`${base}/api/friends/requests`, {
    method: 'POST', headers: { cookie: newCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ username: secondUsername })
  });
  assert.equal(request.status, 201);
  const requestData = await request.json();
  const incoming = await fetch(`${base}/api/friends`, { headers: { cookie: secondCookie } });
  assert.equal(incoming.status, 200);
  const incomingData = await incoming.json();
  assert.equal(incomingData.incoming.length, 1);
  assert.equal(incomingData.incoming[0].username, username);

  const accept = await fetch(`${base}/api/friends/requests/${requestData.request.id}/accept`, {
    method: 'POST', headers: { cookie: secondCookie }
  });
  assert.equal(accept.status, 200);
  const friends = await fetch(`${base}/api/friends`, { headers: { cookie: newCookie } });
  assert.equal((await friends.json()).friends.length, 1);

  const secondMe = await fetch(`${base}/api/auth/me`, { headers: { cookie: secondCookie } });
  const secondUserId = (await secondMe.json()).user.id;
  const block = await fetch(`${base}/api/blocks/${secondUserId}`, {
    method: 'POST', headers: { cookie: newCookie }
  });
  assert.equal(block.status, 200);
  const afterBlock = await fetch(`${base}/api/friends`, { headers: { cookie: newCookie } });
  assert.equal((await afterBlock.json()).friends.length, 0);
  const blockedRequest = await fetch(`${base}/api/friends/requests`, {
    method: 'POST', headers: { cookie: secondCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ username })
  });
  assert.equal(blockedRequest.status, 403);

  const thirdUsername = `Third_${suffix}`.slice(0, 20);
  const thirdRegister = await fetch(`${base}/api/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: thirdUsername, email: `third_${suffix}@example.test`, password })
  });
  assert.equal(thirdRegister.status, 201);
  const outgoingRequest = await fetch(`${base}/api/friends/requests`, {
    method: 'POST', headers: { cookie: newCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ username: thirdUsername })
  });
  assert.equal(outgoingRequest.status, 201);
  const outgoingId = (await outgoingRequest.json()).request.id;
  const cancel = await fetch(`${base}/api/friends/requests/${outgoingId}/cancel`, {
    method: 'POST', headers: { cookie: newCookie }
  });
  assert.equal(cancel.status, 200);
  const afterCancel = await fetch(`${base}/api/friends`, { headers: { cookie: newCookie } });
  assert.equal((await afterCancel.json()).outgoing.length, 0);

  const wrongPassword = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identity: username, password: 'not the password' })
  });
  assert.equal(wrongPassword.status, 401);

  const nativeLogout = await fetch(`${base}/api/auth/native-logout`, {
    method: 'POST', headers: { authorization: `Bearer ${nativeData.accessToken}` }
  });
  assert.equal(nativeLogout.status, 200);
  const nativeRevoked = await fetch(`${base}/api/auth/me`, { headers: { authorization: `Bearer ${nativeData.accessToken}` } });
  assert.equal(nativeRevoked.status, 401);
  const webviewRevoked = await fetch(`${base}/api/auth/me`, { headers: { cookie: webviewCookie } });
  assert.equal(webviewRevoked.status, 401);

  const logoutAll = await fetch(`${base}/api/auth/logout-all`, {
    method: 'POST', headers: { cookie: secondCookie }
  });
  assert.equal(logoutAll.status, 200);
  const secondRevoked = await fetch(`${base}/api/auth/me`, { headers: { cookie: secondCookie } });
  assert.equal(secondRevoked.status, 401);

  const invalid = await fetch(`${base}/api/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'x', email: 'bad', password: 'short' })
  });
  assert.equal(invalid.status, 400);
});
