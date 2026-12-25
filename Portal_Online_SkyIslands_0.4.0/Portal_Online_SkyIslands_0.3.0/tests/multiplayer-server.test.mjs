import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RoomHub } from '../server/room-hub.js';
import { applySecurityHeaders, isAllowedWebSocketOrigin } from '../server/security.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

function waitForMessage(socket, type, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Timed out waiting for WebSocket message ${type}.`)), timeoutMs);
    const listener = (event) => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.type !== type) return;
      clearTimeout(timeout);
      socket.removeEventListener('message', listener);
      resolve(message);
    };
    socket.addEventListener('message', listener);
  });
}

test('HTTP server serves the player and WebSocket rooms work end-to-end', async (t) => {
  const port = await freePort();
  const child = spawn(process.execPath, ['server/server.js'], {
    cwd: ROOT,
    // This is an isolated HTTP/WebSocket smoke test. Keep it independent of the
    // hosted database: Render build workers may not be able to reach private DBs.
    env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: '', PORTAL_HOST: '127.0.0.1', PORTAL_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let childOutput = '';
  child.stdout.on('data', (chunk) => { childOutput += chunk.toString(); });
  child.stderr.on('data', (chunk) => { childOutput += chunk.toString(); });
  t.after(() => { if (child.exitCode === null) child.kill('SIGTERM'); });

  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null || child.signalCode !== null) break;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (response.ok) { ready = true; break; }
    } catch { /* server still starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(
    ready,
    true,
    `server should start; child exit=${child.exitCode ?? child.signalCode ?? 'still running'}; output: ${childOutput}`
  );
  const page = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy') || '', /default-src 'self'/);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(page.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.ok((page.headers.get('permissions-policy') || '').includes('microphone=(self)'));
  assert.ok((page.headers.get('permissions-policy') || '').includes('camera=()'));
  assert.match(await page.text(), /PORTAL/);
  const catalog = await (await fetch(`http://127.0.0.1:${port}/games/catalog.json`)).json();
  assert.ok(catalog.games.some((game) => game.id === 'sky-islands-survival'));
  const skyScene = await fetch(`http://127.0.0.1:${port}/games/sky-islands-survival.cpworld`);
  assert.equal(skyScene.status, 200);
  assert.match(await skyScene.text(), /Floating Island West/);

  const host = new WebSocket(`ws://127.0.0.1:${port}/multiplayer`);
  await new Promise((resolve, reject) => { host.addEventListener('open', resolve, { once: true }); host.addEventListener('error', reject, { once: true }); });
  const heartbeatPromise = waitForMessage(host, 'heartbeat_ack');
  host.send(JSON.stringify({ type: 'heartbeat', at: Date.now() }));
  await heartbeatPromise;
  const createdPromise = waitForMessage(host, 'room_created');
  host.send(JSON.stringify({ type: 'create', name: 'Host', gameId: 'portal-first-world' }));
  const created = await createdPromise;

  const guest = new WebSocket(`ws://127.0.0.1:${port}/multiplayer`);
  await new Promise((resolve, reject) => { guest.addEventListener('open', resolve, { once: true }); guest.addEventListener('error', reject, { once: true }); });
  const joinedPromise = waitForMessage(guest, 'room_joined');
  const arrivalPromise = waitForMessage(host, 'player_joined');
  guest.send(JSON.stringify({ type: 'join', roomCode: created.roomCode, name: 'Friend', gameId: 'portal-first-world' }));
  const joined = await joinedPromise;
  await arrivalPromise;
  assert.equal(joined.players.length, 2);

  const updatePromise = waitForMessage(host, 'player_state');
  guest.send(JSON.stringify({ type: 'state', state: { position: [3, 0.9, -2], yaw: 1, pitch: 0.2, walkPhase: 1, grounded: true } }));
  const update = await updatePromise;
  assert.deepEqual(update.player.state.position, [3, 0.9, -2]);

  const publicHost = new WebSocket('ws://127.0.0.1:' + port + '/multiplayer');
  await new Promise((resolve, reject) => { publicHost.addEventListener('open', resolve, { once: true }); publicHost.addEventListener('error', reject, { once: true }); });
  const publicCreatedPromise = waitForMessage(publicHost, 'room_created');
  publicHost.send(JSON.stringify({ type: 'create_public', name: 'Public Host', gameId: 'portal-first-world' }));
  const publicCreated = await publicCreatedPromise;
  const serverList = await (await fetch('http://127.0.0.1:' + port + '/api/servers?gameId=portal-first-world')).json();
  assert.equal(serverList.servers.length, 1);
  assert.equal(serverList.servers[0].roomCode, publicCreated.roomCode);

  const publicGuest = new WebSocket('ws://127.0.0.1:' + port + '/multiplayer');
  await new Promise((resolve, reject) => { publicGuest.addEventListener('open', resolve, { once: true }); publicGuest.addEventListener('error', reject, { once: true }); });
  const publicJoinedPromise = waitForMessage(publicGuest, 'room_joined');
  publicGuest.send(JSON.stringify({ type: 'join', roomCode: publicCreated.roomCode, name: 'Chat Guest', gameId: 'portal-first-world' }));
  const publicJoined = await publicJoinedPromise;
  assert.equal(publicJoined.players.length, 2);
  assert.ok(Array.isArray(publicJoined.chatHistory));
  const chatPromise = waitForMessage(publicGuest, 'chat_message');
  publicHost.send(JSON.stringify({ type: 'chat', text: 'Hello server!' }));
  const chat = await chatPromise;
  assert.equal(chat.message.text, 'Hello server!');
  publicHost.close(); publicGuest.close();

    host.close(); guest.close();
});


test('public matchmaking joins an available server and creates another when full', () => {
  const hub = new RoomHub({ maxPlayers: 2 });
  const makeSocket = () => ({
    messages: [],
    send(raw) { this.messages.push(JSON.parse(raw)); }
  });

  const first = makeSocket();
  hub.quickJoinPublicRoom(first, 'FirstPlayer', 'match-test');
  const firstMessage = first.messages.at(-1);
  assert.equal(firstMessage.type, 'room_created');

  const second = makeSocket();
  hub.quickJoinPublicRoom(second, 'SecondPlayer', 'match-test');
  const secondMessage = second.messages.at(-1);
  assert.equal(secondMessage.type, 'room_joined');
  assert.equal(secondMessage.roomCode, firstMessage.roomCode);

  const third = makeSocket();
  hub.quickJoinPublicRoom(third, 'ThirdPlayer', 'match-test');
  const thirdMessage = third.messages.at(-1);
  assert.equal(thirdMessage.type, 'room_created');
  assert.notEqual(thirdMessage.roomCode, firstMessage.roomCode);

  const servers = hub.listPublicRooms('match-test');
  assert.equal(servers.length, 1, 'full servers should not appear in the joinable server list');
  assert.equal(servers[0].roomCode, thirdMessage.roomCode);
  assert.equal(servers[0].playerCount, 1);

  const otherGame = makeSocket();
  hub.quickJoinPublicRoom(otherGame, 'OtherGamePlayer', 'another-game');
  assert.equal(otherGame.messages.at(-1).type, 'room_created');
  assert.equal(hub.listPublicRooms('another-game').length, 1);
});


test('security headers and WebSocket origin checks enforce same-origin defaults', () => {
  const captured = new Map();
  applySecurityHeaders({ setHeader(name, value) { captured.set(name.toLowerCase(), value); } }, { NODE_ENV: 'production' });
  assert.match(captured.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(captured.get('content-security-policy'), /wasm-unsafe-eval/);
  assert.match(captured.get('content-security-policy'), /upgrade-insecure-requests/);
  assert.match(captured.get('strict-transport-security'), /max-age=31536000/);
  assert.equal(captured.get('x-frame-options'), 'DENY');

  assert.equal(isAllowedWebSocketOrigin(
    { headers: { origin: 'https://portal.example', host: 'portal.example' } },
    { NODE_ENV: 'production' }
  ), true);
  assert.equal(isAllowedWebSocketOrigin(
    { headers: { origin: 'https://attacker.example', host: 'portal.example' } },
    { NODE_ENV: 'production' }
  ), false);
  assert.equal(isAllowedWebSocketOrigin(
    { headers: { origin: 'http://portal.example', host: 'portal.example' } },
    { NODE_ENV: 'production' }
  ), false);
  assert.equal(isAllowedWebSocketOrigin(
    { headers: { host: 'portal.example' } },
    { NODE_ENV: 'production' }
  ), false);
  assert.equal(isAllowedWebSocketOrigin(
    { headers: { host: 'portal.example' } },
    { NODE_ENV: 'test' }
  ), true);
  assert.equal(isAllowedWebSocketOrigin(
    { headers: { origin: 'https://play.example', host: 'portal.example' } },
    { NODE_ENV: 'production', PORTAL_ALLOWED_ORIGINS: 'https://play.example' }
  ), true);
});
