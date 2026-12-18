import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_ID = '123e4567-e89b-12d3-a456-426614174000';
const USER_ID = '123e4567-e89b-12d3-a456-426614174001';
const TOKEN = 'unit-test-server-registration-token-0123456789';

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
async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return {}; }
}
function send(res, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': body.length });
  res.end(body);
}
function waitForMessage(socket, type, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Timed out waiting for WebSocket message ' + type)), timeoutMs);
    const listener = (event) => {
      let value;
      try { value = JSON.parse(event.data); } catch { return; }
      if (value.type !== type) return;
      clearTimeout(timeout);
      socket.removeEventListener('message', listener);
      resolve(value);
    };
    socket.addEventListener('message', listener);
  });
}
async function waitReady(url, child, output) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error('Game server exited early: ' + output());
    try {
      const response = await fetch(url + '/healthz');
      if (response.ok) {
        const health = await response.json();
        if (health.ready) return health;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Dedicated game server did not become ready: ' + output());
}

test('dedicated Portal game server registers, authenticates one-use joins and persists room membership', async (t) => {
  const apiCalls = [];
  const control = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://control.local');
    const auth = req.headers.authorization || '';
    if (auth !== 'Bearer ' + TOKEN) return send(res, 401, { error: 'bad server credential' });
    const data = await readJson(req);
    apiCalls.push({ method: req.method, path: url.pathname, data });
    if (req.method === 'POST' && url.pathname === '/api/servers/register') {
      assert.equal(data.gameId, 'portal-test-world');
      assert.equal(data.processId, 'unit-test-instance');
      return send(res, 201, { serverId: SERVER_ID });
    }
    if (req.method === 'POST' && url.pathname === '/api/servers/' + SERVER_ID + '/heartbeat') {
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/servers/' + SERVER_ID + '/reservations/consume') {
      if (data.reservationId !== '123e4567-e89b-12d3-a456-426614174002' || data.reservationToken !== 'valid-one-use-reservation-token') {
        return send(res, 400, { error: 'reservation is invalid' });
      }
      return send(res, 200, {
        userId: USER_ID, username: 'PortalTester', gameId: 'portal-test-world', serverId: SERVER_ID
      });
    }
    if (req.method === 'POST' && url.pathname === '/api/servers/' + SERVER_ID + '/members') {
      return send(res, 200, { ok: true });
    }
    if (req.method === 'DELETE' && url.pathname === '/api/servers/' + SERVER_ID + '/members/' + USER_ID) {
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'unknown test endpoint' });
  });
  const controlPort = await freePort();
  await new Promise((resolve) => control.listen(controlPort, '127.0.0.1', resolve));
  t.after(() => control.close());

  const gamePort = await freePort();
  const gameUrl = 'http://127.0.0.1:' + gamePort;
  let output = '';
  const child = spawn(process.execPath, ['server/game-server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(gamePort),
      PORTAL_HOST: '127.0.0.1',
      PORTAL_PUBLIC_API_URL: 'http://127.0.0.1:' + controlPort,
      PORTAL_SERVER_REGISTRATION_TOKEN: TOKEN,
      PORTAL_GAME_ID: 'portal-test-world',
      PORTAL_SERVER_REGION: 'frankfurt',
      PORTAL_SERVER_CAPACITY: '16',
      PORTAL_SERVER_PUBLIC_URL: gameUrl,
      PORTAL_SERVER_PROCESS_ID: 'unit-test-instance'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  t.after(() => { if (child.exitCode === null) child.kill('SIGTERM'); });

  const health = await waitReady(gameUrl, child, () => output);
  assert.equal(health.gameId, 'portal-test-world');
  assert.equal(health.serverId, SERVER_ID);

  const socket = new WebSocket('ws://127.0.0.1:' + gamePort + '/multiplayer');
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const authPromise = waitForMessage(socket, 'server_authenticated');
  const roomPromise = waitForMessage(socket, 'room_created');
  socket.send(JSON.stringify({
    type: 'server_auth',
    reservationId: '123e4567-e89b-12d3-a456-426614174002',
    reservationToken: 'valid-one-use-reservation-token',
    intent: 'create',
    gameId: 'portal-test-world',
    name: 'IgnoredClientName'
  }));
  const authenticated = await authPromise;
  const room = await roomPromise;
  assert.equal(authenticated.serverId, SERVER_ID);
  assert.equal(room.gameId, 'portal-test-world');
  assert.equal(room.players[0].name, 'PortalTester');
  assert.match(room.roomCode, /^[A-HJ-NP-Z2-9]{6}$/);

  for (let attempt = 0; attempt < 30 && !apiCalls.some((call) => call.path === '/api/servers/' + SERVER_ID + '/members'); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const membership = apiCalls.find((call) => call.path === '/api/servers/' + SERVER_ID + '/members');
  assert.ok(membership);
  assert.equal(membership.data.userId, USER_ID);
  assert.equal(membership.data.roomCode, room.roomCode);

  const heartbeat = waitForMessage(socket, 'heartbeat_ack');
  socket.send(JSON.stringify({ type: 'heartbeat', at: Date.now() }));
  await heartbeat;
  socket.close();
  for (let attempt = 0; attempt < 30 && !apiCalls.some((call) => call.method === 'DELETE'); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(apiCalls.some((call) => call.method === 'DELETE' && call.path.endsWith('/members/' + USER_ID)));
});
