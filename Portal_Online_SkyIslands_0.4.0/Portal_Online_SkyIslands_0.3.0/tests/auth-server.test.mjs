import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hasDatabase = Boolean(process.env.DATABASE_URL);

function base32Decode(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, value = 0; const out = [];
  for (const char of text.replace(/=+$/g, '').toUpperCase()) {
    const index = alphabet.indexOf(char);
    if (index < 0) throw new Error('Bad base32 secret');
    value = (value << 5) | index; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function totpCode(secret, time = Date.now()) {
  const step = Math.floor(time / 30_000);
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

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
    env: {
      ...process.env, NODE_ENV: 'test', PORTAL_HOST: '127.0.0.1', PORTAL_PORT: String(port),
      PORTAL_PUBLIC_URL: `http://127.0.0.1:${port}`,
      PORTAL_TOTP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
      PORTAL_SERVER_REGISTRATION_TOKEN: 'unit-test-server-registration-token-0123456789'
    },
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

  const serverRegistration = await fetch(`${base}/api/servers/register`, {
    method: 'POST',
    headers: { authorization: 'Bearer unit-test-server-registration-token-0123456789', 'content-type': 'application/json' },
    body: JSON.stringify({
      gameId: 'sky-islands-survival', region: 'frankfurt', endpointUrl: 'https://game-server.example.test',
      capacity: 16, processId: 'auth-test-server-' + suffix
    })
  });
  const serverRegistrationBody = await serverRegistration.text();
  assert.equal(serverRegistration.status, 201, serverRegistrationBody);
  const serverData = JSON.parse(serverRegistrationBody);
  const serverList = await fetch(`${base}/api/games/sky-islands-survival/servers`, { headers: { cookie: newCookie } });
  assert.equal(serverList.status, 200);
  assert.ok((await serverList.json()).servers.some((server) => server.id === serverData.serverId));
  const serverReservation = await fetch(`${base}/api/games/sky-islands-survival/servers/${serverData.serverId}/allocate`, {
    method: 'POST', headers: { cookie: newCookie, 'content-type': 'application/json' }, body: '{}'
  });
  assert.equal(serverReservation.status, 200);
  const reservationData = await serverReservation.json();
  assert.ok(reservationData.reservationId);
  assert.ok(reservationData.reservationToken);
  assert.equal(reservationData.endpointUrl, 'https://game-server.example.test');
  const reservationConsume = await fetch(`${base}/api/servers/${serverData.serverId}/reservations/consume`, {
    method: 'POST',
    headers: { authorization: 'Bearer unit-test-server-registration-token-0123456789', 'content-type': 'application/json' },
    body: JSON.stringify({ reservationId: reservationData.reservationId, reservationToken: reservationData.reservationToken })
  });
  assert.equal(reservationConsume.status, 200);
  const consumedReservation = await reservationConsume.json();
  assert.equal(consumedReservation.username, username);
  assert.equal(consumedReservation.gameId, 'sky-islands-survival');

  const sessions = await fetch(`${base}/api/auth/sessions`, { headers: { cookie: newCookie } });
  const sessionList = await sessions.json();
  assert.equal(sessions.status, 200, JSON.stringify(sessionList));
  assert.equal(sessionList.sessions.length, 1);
  assert.equal(sessionList.sessions[0].is_current, true);

  const twoFactorSetup = await fetch(`${base}/api/security/2fa/setup`, {
    method: 'POST', headers: { cookie: newCookie, 'content-type': 'application/json' },
    body: JSON.stringify({})
  });
  assert.equal(twoFactorSetup.status, 200);
  const setupData = await twoFactorSetup.json();
  assert.match(setupData.otpauthUrl, /^otpauth:\/\/totp\//);
  const setupSecret = new URL(setupData.otpauthUrl).searchParams.get('secret');
  assert.ok(setupSecret);
  const futureCode = totpCode(setupSecret, Date.now() + 30_000);
  const twoFactorEnable = await fetch(`${base}/api/security/2fa/enable`, {
    method: 'POST', headers: { cookie: newCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ code: futureCode })
  });
  assert.equal(twoFactorEnable.status, 200, await twoFactorEnable.text());

  const missingTwoFactor = await fetch(`${base}/api/auth/native-login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identity: email, password })
  });
  assert.equal(missingTwoFactor.status, 401);
  const invalidReset = await fetch(`${base}/api/security/password/reset`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: 'not-a-real-reset-token', password: 'a much stronger password 987!' })
  });
  assert.equal(invalidReset.status, 400);

  const nativeLogin = await fetch(`${base}/api/auth/native-login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identity: email, password, twoFactorCode: futureCode })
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

  const deleteRegister = await fetch(`${base}/api/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: `Delete_${suffix}`.slice(0,20), email: `delete_${suffix}@example.test`, password })
  });
  assert.equal(deleteRegister.status, 201);
  const deleteCookie = (deleteRegister.headers.get('set-cookie') || '').split(';')[0];
  const deletion = await fetch(`${base}/api/security/account/delete`, {
    method: 'POST', headers: { cookie: deleteCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ password, confirmation: 'DELETE' })
  });
  assert.equal(deletion.status, 200, await deletion.text());
  const deletedMe = await fetch(`${base}/api/auth/me`, { headers: { cookie: deleteCookie } });
  assert.equal(deletedMe.status, 401);

});
