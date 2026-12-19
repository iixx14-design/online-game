import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
    env: { ...process.env, DATABASE_URL: '', PORTAL_HOST: '127.0.0.1', PORTAL_PORT: String(port) },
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
  host.close(); guest.close();
});
