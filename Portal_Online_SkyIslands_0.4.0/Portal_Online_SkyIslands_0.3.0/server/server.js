import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { RoomHub } from './room-hub.js';
import { WebSocketPeer } from './websocket-peer.js';
import { handleAuthRequest, handleSocialRequest, authDatabaseReady, authenticateSession } from './auth.js';
import { handleSecurityRequest } from './account-security.js';
import { handlePlatformRequest, platformServicesReady } from './platform-services.js';
import { setPresence, touchPresence, clearPresence } from './presence.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_ROOT = path.join(ROOT, 'portal-web');
const PORT = Number.parseInt(process.env.PORTAL_PORT || process.env.PORT || '8080', 10);
const HOST = process.env.PORTAL_HOST || '0.0.0.0';
const hub = new RoomHub();
const activePeers = new Set();
function refreshPeerPresence(peer) {
  const userId = peer.portalUser?.id;
  const member = hub.membership.get(peer);
  if (!userId || !member) { if (userId) clearPresence(userId, peer); return; }
  const room = hub.rooms.get(member.roomCode);
  if (!room) { clearPresence(userId, peer); return; }
  setPresence(userId, peer, { gameId: room.gameId, roomCode: room.roomCode, roomPublic: room.isPublic });
}
const serverStartedAt = Date.now();
const gameTick = setInterval(() => hub.tick(), 1000);
gameTick.unref?.();
const MIME = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'], ['.json', 'application/json; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'], ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'], ['.ico', 'image/x-icon'], ['.cpworld', 'text/plain; charset=utf-8'],
]);

function sendJson(res, status, data) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8', 'content-length': body.length,
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff'
  });
  res.end(body);
}

async function serveStatic(req, res) {
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://portal.local').pathname); }
  catch { return sendJson(res, 400, { error: 'Bad URL.' }); }
  if (pathname === '/healthz') return sendJson(res, 200, { ok: true, service: 'portal-online-play', uptimeSeconds: Math.floor((Date.now() - serverStartedAt) / 1000), ...hub.getStats() });
  let requested = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.resolve(WEB_ROOT, `.${requested}`);
  const relative = path.relative(WEB_ROOT, filePath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return sendJson(res, 403, { error: 'Forbidden.' });
  try {
    let info = await stat(filePath);
    let finalPath = filePath;
    if (info.isDirectory()) {
      finalPath = path.join(filePath, 'index.html');
      info = await stat(finalPath);
    }
    if (!info.isFile()) return sendJson(res, 404, { error: 'Not found.' });
    const body = await readFile(finalPath);
    const extension = path.extname(finalPath).toLowerCase();
    res.writeHead(200, {
      'content-type': MIME.get(extension) || 'application/octet-stream',
      'content-length': body.length,
      'cache-control': extension === '.cpworld' || extension === '.json' ? 'no-cache' : 'public, max-age=300',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
      'cross-origin-resource-policy': 'same-origin'
    });
    res.end(body);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return sendJson(res, 404, { error: 'Not found.' });
    console.error('Static file error:', error);
    sendJson(res, 500, { error: 'Could not serve this file.' });
  }
}

const server = http.createServer((req, res) => {
  let requestPath = '/';
  try { requestPath = new URL(req.url, 'http://portal.local').pathname; } catch {}
  if (requestPath === '/api/webhooks/stripe' || requestPath.startsWith('/api/catalog') || requestPath.startsWith('/api/games/') || requestPath.startsWith('/api/developer/') || requestPath.startsWith('/api/moderation/') || requestPath.startsWith('/api/bytes/') || requestPath.startsWith('/api/reports/') || requestPath.startsWith('/api/servers/') || requestPath.startsWith('/api/matchmaking/') || requestPath.startsWith('/api/studio/')) {
    void handlePlatformRequest(req, res, requestPath);
    return;
  }
  if (requestPath.startsWith('/api/security/')) {
    void handleSecurityRequest(req, res, requestPath);
    return;
  }
  if (requestPath.startsWith('/api/auth/')) {
    void handleAuthRequest(req, res, requestPath);
    return;
  }
  if (requestPath.startsWith('/api/friends') || requestPath.startsWith('/api/blocks')) {
    void handleSocialRequest(req, res, requestPath);
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'GET only.' });
  if (req.method === 'HEAD') {
    const originalEnd = res.end.bind(res);
    res.end = (chunk, encoding, callback) => originalEnd(undefined, encoding, callback);
  }
  void serveStatic(req, res);
});

server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url || '/', 'http://portal.local');
  if (url.pathname !== '/multiplayer' || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') {
    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  const origin = req.headers.origin;
  if (process.env.NODE_ENV === 'production' && !origin) {
    socket.write('HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\n\\r\\n');
    socket.destroy();
    return;
  }
  if (origin) {
    try {
      const parsedOrigin = new URL(origin);
      const secureRequest = Boolean(req.socket.encrypted) || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
      if (parsedOrigin.host !== req.headers.host || (process.env.NODE_ENV === 'production' && parsedOrigin.protocol !== 'https:' && !secureRequest)) throw new Error('Origin mismatch');
    } catch {
      socket.write('HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\n\\r\\n');
      socket.destroy();
      return;
    }
  }
  let authenticatedUser = null;
  try { authenticatedUser = await authenticateSession(req); }
  catch (error) {
    if (process.env.NODE_ENV === 'production') {
      console.error('Multiplayer session check failed:', error.message);
      socket.write('HTTP/1.1 503 Service Unavailable\\r\\nConnection: close\\r\\n\\r\\n');
      socket.destroy();
      return;
    }
  }
  if (process.env.NODE_ENV === 'production' && !authenticatedUser) {
    socket.write('HTTP/1.1 401 Unauthorized\\r\\nConnection: close\\r\\n\\r\\n');
    socket.destroy();
    return;
  }
  const key = req.headers['sec-websocket-key'];
  if (typeof key !== 'string' || req.headers['sec-websocket-version'] !== '13') {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write([
    'HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`, '\r\n'
  ].join('\r\n'));
  const peer = new WebSocketPeer(socket, head);
  peer.portalUser = authenticatedUser ? { id: authenticatedUser.id, username: authenticatedUser.username } : null;
  peer.rateWindowAt = Date.now();
  peer.rateCount = 0;
  activePeers.add(peer);
  peer.on('message', (raw) => {
    if (Buffer.byteLength(raw, 'utf8') > 8192) return peer.close(1009, 'message too large');
    let message;
    try { message = JSON.parse(raw); }
    catch { peer.send(JSON.stringify({ type: 'error', message: 'Invalid message format.' })); return; }
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    if (message.type === 'heartbeat') {
      if (peer.portalUser?.id) touchPresence(peer.portalUser.id, peer);
      peer.send(JSON.stringify({ type: 'heartbeat_ack', serverTime: Date.now() }));
      return;
    }
    // Limit room actions per connection. Movement has its own server-side interval.
    if (['create', 'join', 'quick_join', 'open_cache', 'build_bridge'].includes(message.type)) {
      const now = Date.now();
      if (now - peer.rateWindowAt > 10_000) { peer.rateWindowAt = now; peer.rateCount = 0; }
      peer.rateCount += 1;
      if (peer.rateCount > 18) { peer.send(JSON.stringify({ type: 'error', message: 'Too many actions. Please slow down.' })); return; }
    }
    switch (message.type) {
      case 'create': hub.createRoom(peer, peer.portalUser?.username || message.name, message.gameId); refreshPeerPresence(peer); break;
      case 'quick_join': hub.quickJoinRoom(peer, peer.portalUser?.username || message.name, message.gameId); refreshPeerPresence(peer); break;
      case 'join': hub.joinRoom(peer, message.roomCode, peer.portalUser?.username || message.name, message.gameId); refreshPeerPresence(peer); break;
      case 'state': hub.updateState(peer, message.state); break;
      case 'open_cache': hub.openNearestCache(peer); break;
      case 'build_bridge': hub.buildBridgeBlock(peer); break;
      case 'leave': hub.disconnect(peer); if (peer.portalUser?.id) clearPresence(peer.portalUser.id, peer); peer.send(JSON.stringify({ type: 'left_room' })); break;
      default: peer.send(JSON.stringify({ type: 'error', message: 'Unknown multiplayer command.' }));
    }
  });
  peer.on('close', () => { hub.disconnect(peer); if (peer.portalUser?.id) clearPresence(peer.portalUser.id, peer); activePeers.delete(peer); });
});

function lanAddresses() {
  const addresses = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) addresses.push(entry.address);
    }
  }
  return [...new Set(addresses)];
}

server.listen(PORT, HOST, async () => {
  const databaseReady = await authDatabaseReady();
  const platformReady = await platformServicesReady();
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : PORT;
  console.log('\n==========================================');
  console.log('          PORTAL ONLINE GAME SERVER');
  console.log('==========================================');
  console.log(`This computer: http://localhost:${port}`);
  for (const ip of lanAddresses()) console.log(`Phone / same Wi-Fi: http://${ip}:${port}`);
  if (process.env.RENDER_EXTERNAL_URL) console.log(`Public Portal URL: ${process.env.RENDER_EXTERNAL_URL}`);
  console.log('\nOpen the same public address on both devices after cloud deployment.');
  console.log('Create a room in a game and share its invite link.');
  console.log(`Account database: ${databaseReady ? 'connected' : 'unavailable'}`);
  console.log(`Portal services schema: ${platformReady ? 'ready' : 'unavailable'}`);
  console.log('\nThis server stores active rooms in memory; restarts clear rooms.');
  console.log('Press Ctrl+C to stop the server.\n');
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use. Close the other Portal server or set PORTAL_PORT to another port.`);
  else console.error('Portal server error:', error);
  process.exitCode = 1;
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    clearInterval(gameTick);
    for (const peer of activePeers) peer.close(1001, 'server shutting down');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  });
}
