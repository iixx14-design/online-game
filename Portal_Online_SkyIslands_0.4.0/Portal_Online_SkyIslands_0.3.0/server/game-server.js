import http from 'node:http';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { RoomHub } from './room-hub.js';
import { WebSocketPeer } from './websocket-peer.js';

const PORT = Number.parseInt(process.env.PORT || process.env.PORTAL_PORT || '8081', 10);
const HOST = process.env.PORTAL_HOST || '0.0.0.0';
const API_BASE = String(process.env.PORTAL_PUBLIC_API_URL || '').replace(/\/+$/, '');
const SERVER_TOKEN = process.env.PORTAL_SERVER_REGISTRATION_TOKEN || '';
const GAME_ID = String(process.env.PORTAL_GAME_ID || '').trim();
const REGION = String(process.env.PORTAL_SERVER_REGION || 'frankfurt').toLowerCase();
const CAPACITY = Number.parseInt(process.env.PORTAL_SERVER_CAPACITY || '48', 10);
const ALLOWED_ORIGIN = String(process.env.PORTAL_ALLOWED_ORIGIN || process.env.PORTAL_PUBLIC_URL || '').replace(/\/+$/, '');
const PROCESS_ID = String(process.env.PORTAL_SERVER_PROCESS_ID ||
  [process.env.RENDER_SERVICE_ID || 'local', process.env.RENDER_INSTANCE_ID || os.hostname()].join(':')).slice(0, 128);
const production = process.env.NODE_ENV === 'production';
const hub = new RoomHub({ maxRooms: 128, maxPlayers: 8 });
const peers = new Set();
const memberships = new Map();
const startedAt = Date.now();
let serverId = '';
let ready = false;
let shuttingDown = false;
let registrationTimer = null;
let heartbeatTimer = null;

if (!API_BASE || !/^https?:\/\//i.test(API_BASE)) throw new Error('PORTAL_PUBLIC_API_URL must be the Portal control-plane HTTPS URL.');
if (production && !API_BASE.startsWith('https://')) throw new Error('Production Portal control-plane connections must use HTTPS.');
if (SERVER_TOKEN.length < 32) throw new Error('PORTAL_SERVER_REGISTRATION_TOKEN must be a long shared secret.');
if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(GAME_ID)) throw new Error('PORTAL_GAME_ID must be the ID of an approved published game.');
if (!/^[a-z0-9-]{2,32}$/.test(REGION)) throw new Error('PORTAL_SERVER_REGION is invalid.');
if (!Number.isInteger(CAPACITY) || CAPACITY < 1 || CAPACITY > 100) throw new Error('PORTAL_SERVER_CAPACITY must be between 1 and 100.');

function sendJson(res, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  });
  res.end(body);
}
function serverAuthHeaders() {
  return { authorization: 'Bearer ' + SERVER_TOKEN, 'content-type': 'application/json' };
}
async function controlRequest(path, { method = 'POST', body } = {}) {
  const response = await fetch(API_BASE + path, {
    method,
    headers: serverAuthHeaders(),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10_000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Portal control-plane request failed (' + response.status + ').');
  return result;
}
function publicUrl() {
  const value = String(process.env.PORTAL_SERVER_PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
  if (value) return value;
  if (!production) return 'http://' + (HOST === '0.0.0.0' ? '127.0.0.1' : HOST) + ':' + PORT;
  throw new Error('Render must provide RENDER_EXTERNAL_URL or PORTAL_SERVER_PUBLIC_URL must be configured.');
}
async function registerServer() {
  const endpointUrl = publicUrl();
  const result = await controlRequest('/api/servers/register', {
    body: { gameId: GAME_ID, region: REGION, endpointUrl, capacity: CAPACITY, processId: PROCESS_ID }
  });
  if (!result.serverId) throw new Error('Portal did not return a game-server registration ID.');
  serverId = result.serverId;
  ready = true;
  console.log('Registered dedicated Portal game server', { serverId, gameId: GAME_ID, region: REGION, endpointUrl, capacity: CAPACITY });
  return serverId;
}
async function heartbeat() {
  if (!serverId || shuttingDown) return;
  const players = hub.getStats().players;
  await controlRequest('/api/servers/' + encodeURIComponent(serverId) + '/heartbeat', {
    body: { currentPlayers: players, status: players >= CAPACITY ? 'full' : 'ready' }
  });
  ready = true;
}
async function unregisterServer() {
  if (!serverId) return;
  try {
    await controlRequest('/api/servers/' + encodeURIComponent(serverId) + '/heartbeat', {
      body: { currentPlayers: 0, status: 'offline' }
    });
  } catch (error) {
    console.error('Could not mark dedicated server offline:', error.message);
  }
}
async function consumeReservation(reservationId, reservationToken) {
  if (!/^[0-9a-f-]{36}$/i.test(String(reservationId || '')) || String(reservationToken || '').length < 20) {
    throw new Error('Invalid Portal join reservation.');
  }
  return controlRequest('/api/servers/' + encodeURIComponent(serverId) + '/reservations/consume', {
    body: { reservationId, reservationToken }
  });
}
async function registerMembership(userId, roomCode) {
  await controlRequest('/api/servers/' + encodeURIComponent(serverId) + '/members', {
    body: { userId, gameId: GAME_ID, roomCode }
  });
}
async function removeMembership(userId) {
  try {
    await controlRequest('/api/servers/' + encodeURIComponent(serverId) + '/members/' + encodeURIComponent(userId), { method: 'DELETE' });
  } catch (error) {
    console.error('Could not remove dedicated-server membership:', error.message);
  }
}
function allowedOrigin(origin) {
  if (!production) return true;
  if (!origin || !ALLOWED_ORIGIN) return false;
  try {
    const parsed = new URL(origin);
    const allowed = new URL(ALLOWED_ORIGIN);
    return parsed.origin === allowed.origin && parsed.protocol === 'https:';
  } catch { return false; }
}
function sendProtocolError(socket, status, phrase) {
  try { socket.write('HTTP/1.1 ' + status + ' ' + phrase + '\r\nConnection: close\r\n\r\n'); } catch {}
  socket.destroy();
}
function frameUpgrade(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if (typeof key !== 'string' || req.headers['sec-websocket-version'] !== '13') {
    sendProtocolError(socket, 400, 'Bad Request');
    return null;
  }
  const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write([
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    'Sec-WebSocket-Accept: ' + accept,
    '\r\n'
  ].join('\r\n'));
  return new WebSocketPeer(socket, head);
}
function roomFor(peer) {
  const member = hub.membership.get(peer);
  return member ? hub.rooms.get(member.roomCode) : null;
}
async function joinPeer(peer, authMessage, account) {
  if (authMessage.gameId !== GAME_ID) throw new Error('That reservation is for a different game.');
  const intent = String(authMessage.intent || '');
  if (!['quick_join', 'create', 'join'].includes(intent)) throw new Error('Unsupported multiplayer join intent.');
  const roomCode = String(authMessage.roomCode || '').trim().toUpperCase();
  if (intent === 'join' && !/^[A-HJ-NP-Z2-9]{6}$/.test(roomCode)) throw new Error('Invalid room code.');
  peer.portalUser = { id: account.userId, username: account.username };
  peer.authenticated = true;
  peer.send(JSON.stringify({ type: 'server_authenticated', gameId: GAME_ID, serverId }));
  if (intent === 'quick_join') hub.quickJoinRoom(peer, account.username, GAME_ID);
  else if (intent === 'create') hub.createRoom(peer, account.username, GAME_ID);
  else hub.joinRoom(peer, roomCode, account.username, GAME_ID);
  const member = hub.membership.get(peer);
  const room = roomFor(peer);
  if (!member || !room) throw new Error('The requested Portal room could not be joined.');
  peer.roomCode = room.roomCode;
  await registerMembership(account.userId, room.roomCode);
  memberships.set(peer, account.userId);
}
async function authenticatePeer(peer, message) {
  if (peer.authenticating || peer.authenticated) return;
  peer.authenticating = true;
  try {
    if (message.type !== 'server_auth') throw new Error('A Portal join reservation is required.');
    const account = await consumeReservation(message.reservationId, message.reservationToken);
    if (account.gameId !== GAME_ID || account.serverId !== serverId) throw new Error('Reservation is not assigned to this game server.');
    await joinPeer(peer, message, account);
  } catch (error) {
    peer.send(JSON.stringify({ type: 'error', message: error.message || 'Portal server authentication failed.' }));
    peer.close(1008, 'invalid reservation');
  } finally {
    peer.authenticating = false;
  }
}
function onPeerMessage(peer, raw) {
  if (Buffer.byteLength(raw, 'utf8') > 8192) return peer.close(1009, 'message too large');
  let message;
  try { message = JSON.parse(raw); } catch { peer.close(1007, 'invalid JSON'); return; }
  if (!message || typeof message !== 'object' || Array.isArray(message)) return;
  if (!peer.authenticated) {
    void authenticatePeer(peer, message);
    return;
  }
  if (message.type === 'heartbeat') {
    peer.send(JSON.stringify({ type: 'heartbeat_ack', serverTime: Date.now() }));
    return;
  }
  if (['open_cache', 'build_bridge'].includes(message.type)) {
    const now = Date.now();
    if (now - peer.rateWindowAt > 10_000) { peer.rateWindowAt = now; peer.rateCount = 0; }
    peer.rateCount += 1;
    if (peer.rateCount > 18) { peer.send(JSON.stringify({ type: 'error', message: 'Too many actions. Please slow down.' })); return; }
  }
  switch (message.type) {
    case 'state': hub.updateState(peer, message.state); break;
    case 'open_cache': hub.openNearestCache(peer); break;
    case 'build_bridge': hub.buildBridgeBlock(peer); break;
    case 'leave':
      hub.disconnect(peer);
      peer.close(1000, 'left room');
      break;
    default: peer.send(JSON.stringify({ type: 'error', message: 'Unknown multiplayer command.' }));
  }
}
function removePeer(peer) {
  const userId = memberships.get(peer);
  memberships.delete(peer);
  hub.disconnect(peer);
  if (userId) void removeMembership(userId);
  peers.delete(peer);
}
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url || '/', 'http://game-server.local').pathname;
  if (req.method === 'GET' && pathname === '/healthz') {
    return sendJson(res, ready && !shuttingDown ? 200 : 503, {
      ok: ready && !shuttingDown, service: 'portal-dedicated-game-server', ready: ready && !shuttingDown,
      gameId: GAME_ID, serverId: serverId || null, region: REGION,
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000), ...hub.getStats()
    });
  }
  if (req.method === 'GET' && pathname === '/') {
    return sendJson(res, ready ? 200 : 503, { service: 'portal-dedicated-game-server', ready, gameId: GAME_ID });
  }
  sendJson(res, 404, { error: 'Not found.' });
});
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', 'http://game-server.local');
  if (url.pathname !== '/multiplayer') return sendProtocolError(socket, 404, 'Not Found');
  if (!ready || shuttingDown) return sendProtocolError(socket, 503, 'Service Unavailable');
  if (!allowedOrigin(req.headers.origin)) return sendProtocolError(socket, 403, 'Forbidden');
  const peer = frameUpgrade(req, socket, head);
  if (!peer) return;
  peer.authenticated = false;
  peer.authenticating = false;
  peer.rateWindowAt = Date.now();
  peer.rateCount = 0;
  peers.add(peer);
  const authTimeout = setTimeout(() => {
    if (!peer.authenticated) peer.close(1008, 'join reservation required');
  }, 10_000);
  authTimeout.unref?.();
  peer.on('message', (raw) => onPeerMessage(peer, raw));
  peer.on('close', () => { clearTimeout(authTimeout); removePeer(peer); });
});
const gameTick = setInterval(() => hub.tick(), 1000);
gameTick.unref?.();

server.listen(PORT, HOST, async () => {
  console.log('Portal dedicated game server listening on port', PORT);
  try {
    await registerServer();
    heartbeatTimer = setInterval(() => {
      void heartbeat().catch((error) => {
        ready = false;
        console.error('Dedicated game-server heartbeat failed:', error.message);
      });
    }, 10_000);
    heartbeatTimer.unref?.();
  } catch (error) {
    ready = false;
    console.error('Dedicated game-server registration failed:', error.message);
    registrationTimer = setInterval(() => {
      void registerServer().then(() => {
        clearInterval(registrationTimer);
        registrationTimer = null;
        heartbeatTimer = setInterval(() => {
          void heartbeat().catch((heartbeatError) => {
            ready = false;
            console.error('Dedicated game-server heartbeat failed:', heartbeatError.message);
          });
        }, 10_000);
        heartbeatTimer.unref?.();
      }).catch((retryError) => console.error('Dedicated game-server retry failed:', retryError.message));
    }, 15_000);
    registrationTimer.unref?.();
  }
});
server.on('error', (error) => {
  console.error('Dedicated Portal game-server error:', error);
  process.exitCode = 1;
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    ready = false;
    clearInterval(gameTick);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (registrationTimer) clearInterval(registrationTimer);
    for (const peer of peers) peer.close(1001, 'server shutting down');
    void unregisterServer().finally(() => server.close(() => process.exit(0)));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
