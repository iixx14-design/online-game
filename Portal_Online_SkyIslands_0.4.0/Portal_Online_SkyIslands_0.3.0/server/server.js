import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, stat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { RoomHub } from './room-hub.js';
import { WebSocketPeer } from './websocket-peer.js';
import { authenticateMultiplayerToken, getPortalDatabase, handleAccountRequest, initializeAccounts, isRegisteredPortalUsername, maintainPortalEvents } from './accounts.js';
import { PortalClusterBus } from './cluster-bus.js';
import { applySecurityHeaders, isAllowedWebSocketOrigin } from './security.js';
import { generateVoiceTurnCredentials } from './voice-turn.js';
const accountsInitialization = initializeAccounts().catch((error) => {
  console.error('Portal account database initialization failed:', error);
  return false;
});

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_ROOT = path.join(ROOT, 'portal-web');
const PORT = Number.parseInt(process.env.PORTAL_PORT || process.env.PORT || '8080', 10);
const HOST = process.env.PORTAL_HOST || '0.0.0.0';
const hub = new RoomHub();
let clusterBus = null;
const remotePeers = new Map();
const localPeersById = new Map();
const activePeers = new Set();
const remotePeerSweepTimer = setInterval(() => {
  const cutoff = Date.now() - 65_000;
  let changed = false;
  for (const [key, proxy] of remotePeers) {
    if (Number(proxy.lastHeartbeatAt || 0) >= cutoff) continue;
    hub.disconnect(proxy);
    remotePeers.delete(key);
    changed = true;
  }
  if (changed) void clusterBus?.syncRooms();
}, 10_000);
remotePeerSweepTimer.unref?.();
const serverStartedAt = Date.now();
const MAX_ACTIVE_PEERS = (() => {
  const configured = Number.parseInt(process.env.PORTAL_MAX_WEBSOCKET_CONNECTIONS || '250', 10);
  return Number.isFinite(configured) ? Math.max(10, Math.min(1000, configured)) : 250;
})();
const gameTick = setInterval(() => hub.tick(), 1000);
const eventMaintenanceTimer = setInterval(() => {
  void maintainPortalEvents().catch((error) => console.error('Portal event maintenance failed:', error?.message || error));
}, 30_000);
gameTick.unref?.();
eventMaintenanceTimer.unref?.();
const MIME = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'], ['.json', 'application/json; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'], ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'], ['.ico', 'image/x-icon'], ['.wasm', 'application/wasm'], ['.cpworld', 'text/plain; charset=utf-8'],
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
  if (pathname === '/healthz') return sendJson(res, 200, { ok: true, service: 'portal-online-play', cluster: clusterBus?.connected ? 'connected' : 'single-instance' });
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
      'cache-control': ['.cpworld', '.json', '.html', '.css', '.js', '.svg', '.webmanifest'].includes(extension) ? 'no-cache' : 'public, max-age=300',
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

const POLYHAVEN_MODELS = new Set([
  'modular_urban_apartments_facade',
  'modular_factory_facade',
  'street_lamp_02'
]);
const polyHavenFilesCache = new Map();

async function servePolyHavenModelFiles(req, res, pathname) {
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'GET only.' });
  const slug = pathname.slice('/api/universe/assets/'.length);
  if (!POLYHAVEN_MODELS.has(slug)) return sendJson(res, 404, { error: 'This model is not in the Portal asset allowlist.' });
  try {
    let payload = polyHavenFilesCache.get(slug);
    if (!payload || payload.expiresAt < Date.now()) {
      const response = await fetch('https://api.polyhaven.com/files/' + encodeURIComponent(slug), {
        headers: {
          'User-Agent': 'Portal/0.4.0 (https://github.com/iixx14-design/online-game; immersive 3D universe asset loader)',
          'Accept': 'application/json'
        },
        signal: AbortSignal.timeout(12000)
      });
      if (!response.ok) throw new Error('Poly Haven returned HTTP ' + response.status);
      const files = await response.json();
      const modelFile = ['1k', '2k', '4k', '8k']
        .map((resolution) => files?.gltf?.[resolution]?.gltf)
        .find((file) => file && typeof file.url === 'string' && file.url.startsWith('https://dl.polyhaven.org/'));
      if (!modelFile) throw new Error('No supported glTF download was found for ' + slug);
      payload = {
        slug,
        url: modelFile.url,
        size: Number(modelFile.size) || 0,
        source: 'Poly Haven',
        license: 'CC0',
        page: 'https://polyhaven.com/a/' + slug
      };
      polyHavenFilesCache.set(slug, { ...payload, expiresAt: Date.now() + 24 * 60 * 60 * 1000 });
    }
    return sendJson(res, 200, payload);
  } catch (error) {
    console.error('Portal model metadata request failed:', slug, error?.message || error);
    return sendJson(res, 502, { error: 'This 3D environment model is temporarily unavailable.' });
  }
}

const PORTAL_VEHICLE_MODEL_URLS = Object.freeze({
  // Verified CC0 Mint GLBs whose materials reference embedded PBR maps.
  'modern-sedan': 'https://mint.gg/free-3d-models/download/blue-sedan-car.glb',
  'hot-hatch': 'https://mint.gg/free-3d-models/download/blue-hatchback-car.glb',
  // Keep existing CC0 vehicles available for older saved scenes and the Nexus.
  'hover-car': 'https://tevy.dev/models/hover-car/v1/lod0.glb',
  'electric-gt': 'https://tevy.dev/models/electric-gt/v1/lod0.glb',
  shuttle: 'https://tevy.dev/models/scifi-shuttle/v1/lod0.glb',
  rover: 'https://tevy.dev/models/planetary-rover/v1/lod0.glb'
});
function inspectPortalGlbMaterials(bytes) {
  try {
    if (!Buffer.isBuffer(bytes) || bytes.length < 20 || bytes.toString('ascii', 0, 4) !== 'glTF') return null;
    let offset = 12;
    let document = null;
    while (offset + 8 <= bytes.length) {
      const chunkLength = bytes.readUInt32LE(offset);
      const chunkType = bytes.readUInt32LE(offset + 4);
      const chunkStart = offset + 8;
      if (chunkStart + chunkLength > bytes.length) return null;
      if (chunkType === 0x4e4f534a) {
        document = JSON.parse(bytes.toString('utf8', chunkStart, chunkStart + chunkLength).trim());
        break;
      }
      offset = chunkStart + chunkLength;
    }
    if (!document) return null;
    const materials = Array.isArray(document.materials) ? document.materials : [];
    const images = Array.isArray(document.images) ? document.images : [];
    const textures = Array.isArray(document.textures) ? document.textures : [];
    const count = (selector) => materials.filter(selector).length;
    return {
      materialCount: materials.length,
      textureCount: textures.length,
      imageCount: images.length,
      meshCount: Array.isArray(document.meshes) ? document.meshes.length : 0,
      skinCount: Array.isArray(document.skins) ? document.skins.length : 0,
      animationCount: Array.isArray(document.animations) ? document.animations.length : 0,
      embeddedImageCount: images.filter((image) =>
        Number.isInteger(image?.bufferView) || /^data:/i.test(String(image?.uri || ''))).length,
      baseColorMaterialCount: count((material) => Boolean(material?.pbrMetallicRoughness?.baseColorTexture)),
      metallicRoughnessMaterialCount: count((material) => Boolean(material?.pbrMetallicRoughness?.metallicRoughnessTexture)),
      normalMaterialCount: count((material) => Boolean(material?.normalTexture)),
      occlusionMaterialCount: count((material) => Boolean(material?.occlusionTexture)),
      emissiveMaterialCount: count((material) => Boolean(material?.emissiveTexture))
    };
  } catch {
    return null;
  }
}

const PORTAL_AVATAR_ASSET_URLS = Object.freeze({
  // CC0 high-detail human avatars from Grab3D. Their original PBR maps are
  // restored through the same parser fallback as Portal's road-car textures.
  'man-base': 'https://grab3d.com/dl/man-base-character-rigged/man-base-character-rigged.glb',
  'woman-base': 'https://grab3d.com/dl/woman-base-character-rigged/woman-base-character-rigged.glb',
  // This CC0 character is an animation donor only. Its mesh is never shown.
  'movement-donor': 'https://grab3d.com/dl/cozy-villager-doctor-rigged/cozy-villager-doctor-rigged.glb',
  // CC0 everyday accessories from Innerscene, with embedded materials.
  'baseball-cap': 'https://www.innerscene.com/api/library/baseball-cap-plain-72dd756d/download',
  headphones: 'https://www.innerscene.com/api/library/travel-fold-on-ear-headphones-93b9fe55/download'
});
const portalAvatarAssetCache = new Map();

async function fetchPortalAvatarModel(sourceUrl, slug) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    try {
      response = await fetch(sourceUrl, {
        headers: { 'User-Agent': 'Portal/0.4.0 (CC0 avatar model asset proxy)', 'Accept': '*/*' },
        signal: AbortSignal.timeout(15000)
      });
    } catch (error) {
      lastError = error;
      if (attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
      continue;
    }
    if (response.ok) return response;
    const failure = new Error('Avatar model host returned HTTP ' + response.status + ' for ' + slug);
    if (response.status !== 429 && response.status < 500) throw failure;
    lastError = failure;
    if (attempt === 2) throw failure;
    await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
  }
  throw lastError || new Error('Avatar model host could not be reached for ' + slug);
}

async function servePortalAvatarAsset(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'GET only.' });
  const slug = pathname.slice('/api/universe/avatars/'.length);
  const sourceUrl = PORTAL_AVATAR_ASSET_URLS[slug];
  if (!sourceUrl) return sendJson(res, 404, { error: 'This avatar model is not in the Portal CC0 asset allowlist.' });
  try {
    let cached = portalAvatarAssetCache.get(slug);
    // Avatar GLBs are immutable CC0 assets. Keep them for the lifetime of this
    // process instead of forcing an avoidable third-party download every day.
    if (!cached) {
      const response = await fetchPortalAvatarModel(sourceUrl, slug);
      const contentType = response.headers.get('content-type') || 'unspecified';
      const bytes = Buffer.from(await response.arrayBuffer());
      const isCharacter = slug === 'man-base' || slug === 'woman-base';
      const isAnimationDonor = slug === 'movement-donor';
      const requiresRigAndClips = isCharacter || isAnimationDonor;
      const maxBytes = isCharacter ? 16 * 1024 * 1024 : 3 * 1024 * 1024;
      if (bytes.length < 20 || bytes.length > maxBytes || bytes.toString('ascii', 0, 4) !== 'glTF') {
        throw new Error('Avatar model response is not a valid GLB within the asset size limit (type: ' + contentType.slice(0, 100) + ', bytes: ' + bytes.length + ').');
      }
      const glbInfo = inspectPortalGlbMaterials(bytes);
      if (!glbInfo || glbInfo.meshCount < 1) {
        throw new Error('The selected avatar GLB does not contain a renderable mesh.');
      }
      if (requiresRigAndClips && (glbInfo.skinCount < 1 || glbInfo.animationCount < 1)) {
        throw new Error('The selected character asset must include a skinned rig and animation clips.');
      }
      if (isCharacter && glbInfo.embeddedImageCount < 1) {
        throw new Error('The selected player avatar must include embedded texture images.');
      }
      cached = { bytes };
      portalAvatarAssetCache.set(slug, cached);
      console.info('Portal cached CC0 avatar asset:', slug, bytes.length, 'bytes;', JSON.stringify(glbInfo));
    }
    res.writeHead(200, {
      'content-type': 'model/gltf-binary',
      'content-length': cached.bytes.length,
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'same-origin'
    });
    if (req.method === 'HEAD') return res.end();
    return res.end(cached.bytes);
  } catch (error) {
    console.error('Portal CC0 avatar model request failed:', slug, error?.message || error);
    return sendJson(res, 502, { error: 'This Portal avatar model is temporarily unavailable.' });
  }
}

const portalVehicleModelCache = new Map();

async function servePortalVehicleModel(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'GET only.' });
  const slug = pathname.slice('/api/universe/vehicles/'.length);
  const sourceUrl = PORTAL_VEHICLE_MODEL_URLS[slug];
  if (!sourceUrl) return sendJson(res, 404, { error: 'This vehicle model is not in the Portal asset allowlist.' });
  try {
    let cached = portalVehicleModelCache.get(slug);
    if (!cached || cached.expiresAt < Date.now()) {
      const response = await fetch(sourceUrl, {
        headers: { 'User-Agent': 'Portal/0.4.0 (CC0 vehicle model asset proxy)', 'Accept': '*/*' },
        signal: AbortSignal.timeout(20000)
      });
      if (!response.ok) throw new Error('Vehicle model host returned HTTP ' + response.status);
      // Do not trust a vendor MIME label for a binary asset. Some static hosts
      // serve GLBs as application/octet-stream, model/gltf-binary, or
      // application/gltf-buffer. The GLB magic and bounded size are authoritative.
      const contentType = response.headers.get('content-type') || 'unspecified';
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length < 20 || bytes.length > 12 * 1024 * 1024 || bytes.toString('ascii', 0, 4) !== 'glTF') {
        throw new Error('Vehicle model response is not a valid, suitably sized GLB file (type: ' + contentType.slice(0, 100) + ', bytes: ' + bytes.length + ').');
      }
      const glbMaterials = inspectPortalGlbMaterials(bytes);
      console.info('Portal cached CC0 vehicle model:', slug, bytes.length, 'bytes; source type:', contentType.slice(0, 100),
        '; GLB material textures:', glbMaterials ? JSON.stringify(glbMaterials) : 'could not inspect GLB JSON');
      if (['modern-sedan', 'hot-hatch'].includes(slug)
        && (!glbMaterials || glbMaterials.baseColorMaterialCount < 1 || glbMaterials.embeddedImageCount < 1)) {
        throw new Error('The selected road-car GLB is missing an embedded base-colour material texture.');
      }
      cached = { bytes, expiresAt: Date.now() + 24 * 60 * 60 * 1000 };
      portalVehicleModelCache.set(slug, cached);
    }
    res.writeHead(200, {
      'content-type': 'model/gltf-binary',
      'content-length': cached.bytes.length,
      'cache-control': 'public, max-age=300',
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'same-origin'
    });
    if (req.method === 'HEAD') return res.end();
    return res.end(cached.bytes);
  } catch (error) {
    console.error('Portal CC0 vehicle model request failed:', slug, error?.message || error);
    return sendJson(res, 502, { error: 'This Portal vehicle model is temporarily unavailable.' });
  }
}

const server = http.createServer(async (req, res) => {
  applySecurityHeaders(res);
  const pathname = new URL(req.url || '/', 'http://portal.local').pathname;
  if (pathname === '/api/voice/ice-servers') {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST only.' });
    const authorization = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    const sessionToken = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || '';
    if (!sessionToken || sessionToken.length > 4096) return sendJson(res, 401, { error: 'Sign in to Portal before joining voice.' });
    await accountsInitialization;
    let account;
    try { account = await authenticateMultiplayerToken(sessionToken); }
    catch {
      console.error('Portal voice account verification failed.');
      return sendJson(res, 503, { error: 'Portal could not verify your account right now. Please try again.' });
    }
    if (!account) return sendJson(res, 401, { error: 'Your Portal session has expired. Please sign in again.' });
    if (!account.isAdmin && !['admin', 'owner'].includes(account.role)) {
      return sendJson(res, 403, { error: 'Admin access is required for voice chat.' });
    }
    const turn = await generateVoiceTurnCredentials(process.env.TURNIX_API_TOKEN);
    if (!turn.ok) return sendJson(res, turn.status, { error: turn.error });
    return sendJson(res, 200, { iceServers: turn.iceServers, expiresAt: turn.expiresAt });
  }
  if (pathname.startsWith('/api/universe/assets/')) return servePolyHavenModelFiles(req, res, pathname);
  if (pathname.startsWith('/api/universe/vehicles/')) return servePortalVehicleModel(req, res, pathname);
  if (pathname.startsWith('/api/universe/avatars/')) return servePortalAvatarAsset(req, res, pathname);
    if (pathname === '/api/games' || pathname.startsWith('/api/games/')
    || pathname.startsWith('/api/accounts/') || pathname.startsWith('/api/avatars/')
    || pathname.startsWith('/api/social/') || pathname.startsWith('/api/bytes/')
    || pathname.startsWith('/api/creator/') || pathname.startsWith('/api/admin/')
    || pathname.startsWith('/api/universe/')) {
    await accountsInitialization;
    await handleAccountRequest(req, res, pathname, hub, clusterBus);
    return;
  }
  if (pathname === '/api/servers') {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'GET only.' });
    const url = new URL(req.url || '/', 'http://portal.local');
    const gameId = url.searchParams.get('gameId') || '';
    const servers = clusterBus?.connected
      ? await clusterBus.listPublicRooms(gameId).catch(() => hub.listPublicRooms(gameId))
      : hub.listPublicRooms(gameId);
    return sendJson(res, 200, { servers });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'GET only.' });
  if (req.method === 'HEAD') {
    const originalEnd = res.end.bind(res);
    res.end = (chunk, encoding, callback) => originalEnd(undefined, encoding, callback);
  }
  void serveStatic(req, res);
});


function remotePeerKey(instanceId, peerId) {
  return String(instanceId) + ':' + String(peerId);
}

function createRemotePeer(instanceId, peerId) {
  return {
    portalAccount: null,
    portalSessionToken: '',
    send(raw) {
      void clusterBus?.sendTo(instanceId, { kind: 'peer_frame', peerId, raw });
    }
  };
}

async function handleRemotePeerOpen(envelope) {
  if (!clusterBus?.connected || typeof envelope.from !== 'string'
    || typeof envelope.peerId !== 'string' || !/^[0-9a-f-]{36}$/i.test(envelope.peerId)) return;
  const key = remotePeerKey(envelope.from, envelope.peerId);
  if (remotePeers.has(key)) return;
  const message = envelope.message;
  if (!message || message.type !== 'join' || typeof message.roomCode !== 'string') return;
  if (activePeers.size + remotePeers.size >= MAX_ACTIVE_PEERS) {
    await clusterBus.sendTo(envelope.from, {
      kind: 'peer_frame', peerId: envelope.peerId,
      raw: JSON.stringify({ type: 'error', message: 'This Portal world host is at its connection limit. Try another public server.' })
    });
    return;
  }
  let account = null;
  let playerName = typeof message.name === 'string' ? message.name : 'Player';
  const token = typeof envelope.accountToken === 'string' ? envelope.accountToken : '';
  try {
    await accountsInitialization;
    if (token) {
      account = await authenticateMultiplayerToken(token);
      if (!account) {
        await clusterBus.sendTo(envelope.from, {
          kind: 'peer_frame', peerId: envelope.peerId,
          raw: JSON.stringify({ type: 'error', message: 'Your Portal session has expired. Please sign in again.' })
        });
        return;
      }
      playerName = account.username;
    } else if (await isRegisteredPortalUsername(playerName)) {
      await clusterBus.sendTo(envelope.from, {
        kind: 'peer_frame', peerId: envelope.peerId,
        raw: JSON.stringify({ type: 'error', message: 'That name belongs to a Portal account. Sign in to use it, or choose another nickname.' })
      });
      return;
    }
  } catch (error) {
    console.error('Remote Portal player authentication failed:', error?.message || error);
    return;
  }
  const proxy = createRemotePeer(envelope.from, envelope.peerId);
  proxy.portalSessionToken = token;
  proxy.portalAccount = account;
  proxy.lastHeartbeatAt = Date.now();
  remotePeers.set(key, proxy);
  const joined = hub.joinRoom(proxy, message.roomCode, playerName, message.gameId, account);
  if (!joined) remotePeers.delete(key);
  void clusterBus.syncRooms();
}

async function handleRemotePeerMessage(envelope) {
  const proxy = remotePeers.get(remotePeerKey(envelope.from, envelope.peerId));
  if (!proxy || !envelope.message || typeof envelope.message.type !== 'string') return;
  const message = envelope.message;
  proxy.lastHeartbeatAt = Date.now();
  let membershipChanged = false;
  switch (message.type) {
    case 'state': hub.updateState(proxy, message.state); break;
    case 'chat': hub.sendChat(proxy, message.text); break;
    case 'open_cache': hub.openNearestCache(proxy); break;
    case 'build_bridge': hub.buildBridgeBlock(proxy); break;
    case 'place_portal': hub.placeTagPortal(proxy, message.color); break;
    case 'voice_signal':
      if (!proxy.portalAccount?.isAdmin && !['admin', 'owner'].includes(proxy.portalAccount?.role)) {
        proxy.send(JSON.stringify({ type: 'error', message: 'Admin access is required for voice chat.' }));
        break;
      }
      hub.relayVoiceSignal(proxy, message.targetPlayerId, message.signal);
      break;
    case 'leave':
      hub.disconnect(proxy);
      membershipChanged = true;
      proxy.send(JSON.stringify({ type: 'left_room' }));
      remotePeers.delete(remotePeerKey(envelope.from, envelope.peerId));
      break;
    default:
      proxy.send(JSON.stringify({ type: 'error', message: 'Unknown multiplayer command.' }));
  }
  if (membershipChanged) void clusterBus.syncRooms();
}

async function handleRemotePeerPing(envelope) {
  const proxy = remotePeers.get(remotePeerKey(envelope.from, envelope.peerId));
  if (!proxy || typeof envelope.accountToken !== 'string') return;
  proxy.lastHeartbeatAt = Date.now();
  if (!envelope.accountToken) return;
  try {
    const refreshed = await authenticateMultiplayerToken(envelope.accountToken);
    if (!refreshed) {
      proxy.send(JSON.stringify({ type: 'error', message: 'Your Portal session is no longer active.' }));
      hub.disconnect(proxy);
      remotePeers.delete(remotePeerKey(envelope.from, envelope.peerId));
      return;
    }
    proxy.portalAccount = refreshed;
    hub.refreshPlayerPermissions(proxy, refreshed);
    if (hub.isAdminOnlyMember(proxy) && !refreshed.isAdmin) {
      hub.disconnect(proxy);
      proxy.send(JSON.stringify({ type: 'error', message: 'Your admin access was removed. You have been removed from the Admin Voice Lounge.' }));
      remotePeers.delete(remotePeerKey(envelope.from, envelope.peerId));
    }
  } catch {
    proxy.send(JSON.stringify({ type: 'error', message: 'Portal could not verify your account right now.' }));
  }
}

async function handleClusterMessage(envelope) {
  if (!envelope || typeof envelope !== 'object') return;
  if (envelope.kind === 'peer_frame') {
    const peer = localPeersById.get(envelope.peerId);
    if (peer && typeof envelope.raw === 'string') peer.send(envelope.raw);
    return;
  }
  if (envelope.kind === 'peer_close') {
    const peer = localPeersById.get(envelope.peerId);
    if (peer) peer.close(1012, 'Portal world host restarted');
    return;
  }
  if (envelope.kind === 'peer_open') return handleRemotePeerOpen(envelope);
  if (envelope.kind === 'peer_message') return handleRemotePeerMessage(envelope);
  if (envelope.kind === 'peer_ping') return handleRemotePeerPing(envelope);
  if (envelope.kind === 'peer_disconnect') {
    const key = remotePeerKey(envelope.from, envelope.peerId);
    const proxy = remotePeers.get(key);
    if (proxy) hub.disconnect(proxy);
    remotePeers.delete(key);
    void clusterBus?.syncRooms();
  }
}

async function startClusterRuntime() {
  const pool = await getPortalDatabase();
  if (!pool) return false;
  clusterBus = new PortalClusterBus({
    pool,
    hub,
    getActiveConnections: () => activePeers.size + remotePeers.size,
    onMessage: handleClusterMessage,
    onOffline: () => {
      for (const peer of activePeers) {
        if (!peer.clusterRoute) continue;
        peer.send(JSON.stringify({ type: 'error', message: 'The shared Portal world link was interrupted. Rejoin the world to continue.' }));
        peer.close(1012, 'Portal cluster connection interrupted');
      }
    }
  });
  clusterBus.setMessageHandler(handleClusterMessage);
  await clusterBus.start();
  return true;
}

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', 'http://portal.local');
  if (url.pathname !== '/multiplayer' || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') {
    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  if (activePeers.size + remotePeers.size >= MAX_ACTIVE_PEERS) {
    socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nRetry-After: 10\r\n\r\n');
    socket.destroy();
    return;
  }
  if (!isAllowedWebSocketOrigin(req)) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  const connectionTokens = String(req.headers.connection || '').toLowerCase().split(',').map((value) => value.trim());
  const key = req.headers['sec-websocket-key'];
  const decodedKey = typeof key === 'string' ? Buffer.from(key, 'base64') : Buffer.alloc(0);
  if (!connectionTokens.includes('upgrade') || typeof key !== 'string'
    || decodedKey.length !== 16 || decodedKey.toString('base64') !== key
    || req.headers['sec-websocket-version'] !== '13') {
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
  peer.clusterPeerId = randomUUID();
  localPeersById.set(peer.clusterPeerId, peer);
  peer.rateWindowAt = Date.now();
  peer.rateCount = 0;
  peer.messageWindowAt = Date.now();
  peer.messageCount = 0;
  peer.lastHeartbeatAt = 0;
  peer.voiceSignalWindowAt = Date.now();
  peer.voiceSignalCount = 0;
  activePeers.add(peer);
  peer.on('message', async (raw) => {
    const now = Date.now();
    if (now - peer.messageWindowAt >= 10_000) {
      peer.messageWindowAt = now;
      peer.messageCount = 0;
    }
    peer.messageCount += 1;
    if (peer.messageCount > 400) return peer.close(1008, 'message rate exceeded');
    if (Buffer.byteLength(raw, 'utf8') > 8192) return peer.close(1009, 'message too large');
    let message;
    try { message = JSON.parse(raw); }
    catch { peer.send(JSON.stringify({ type: 'error', message: 'Invalid message format.' })); return; }
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    if (message.type === 'heartbeat') {
      if (now - peer.lastHeartbeatAt < 1000) return peer.close(1008, 'heartbeat rate exceeded');
      peer.lastHeartbeatAt = now;
      if (peer.portalSessionToken) {
        try {
          await accountsInitialization;
          const refreshed = await authenticateMultiplayerToken(peer.portalSessionToken);
          if (!refreshed) {
            peer.send(JSON.stringify({ type: 'error', message: 'Your Portal session is no longer active.' }));
            peer.close(4003, 'Portal session revoked');
            return;
          }
          peer.portalAccount = refreshed;
          hub.refreshPlayerPermissions(peer, refreshed);
          if (hub.isAdminOnlyMember(peer) && !refreshed.isAdmin) {
            hub.disconnect(peer);
            peer.send(JSON.stringify({ type: 'error', message: 'Your admin access was removed. You have been removed from the Admin Voice Lounge.' }));
            peer.close(4003, 'Admin access revoked');
            return;
          }
        } catch {
          peer.close(1011, 'Account verification failed');
          return;
        }
      }
      if (peer.clusterRoute && clusterBus?.connected) {
        const ownerAlive = await clusterBus.isInstanceAlive(peer.clusterRoute.ownerInstanceId).catch(() => false);
        if (!ownerAlive) {
          peer.send(JSON.stringify({ type: 'error', message: 'That shared world server restarted. Rejoin to reconnect to its persistent lobby.' }));
          peer.close(1012, 'shared world host unavailable');
          return;
        }
        void clusterBus.sendTo(peer.clusterRoute.ownerInstanceId, {
          kind: 'peer_ping', peerId: peer.clusterRoute.peerId, accountToken: peer.portalSessionToken || ''
        });
      }
      peer.send(JSON.stringify({ type: 'heartbeat_ack', serverTime: Date.now() }));
      return;
    }
    if (message.type === 'voice_signal') {
      if (now - peer.voiceSignalWindowAt >= 10_000) { peer.voiceSignalWindowAt = now; peer.voiceSignalCount = 0; }
      peer.voiceSignalCount += 1;
      if (peer.voiceSignalCount > 240) {
        peer.send(JSON.stringify({ type: 'error', message: 'Too many voice connection updates. Please reconnect voice in a moment.' }));
        return;
      }
    }
    // Limit room actions per connection. Movement has its own server-side interval.
    if (['create', 'create_public', 'join', 'quick_join_public', 'open_cache', 'build_bridge', 'place_portal', 'chat'].includes(message.type)) {
      if (now - peer.rateWindowAt > 10_000) { peer.rateWindowAt = now; peer.rateCount = 0; }
      peer.rateCount += 1;
      if (peer.rateCount > 18) { peer.send(JSON.stringify({ type: 'error', message: 'Too many actions. Please slow down.' })); return; }
    }

    if (peer.clusterRoute) {
      if (message.type === 'voice_signal'
        && !peer.portalAccount?.isAdmin && !['admin', 'owner'].includes(peer.portalAccount?.role)) {
        peer.send(JSON.stringify({ type: 'error', message: 'Admin access is required for voice chat.' }));
        return;
      }
      if (message.type === 'leave') {
        const route = peer.clusterRoute;
        peer.clusterRoute = null;
        void clusterBus?.sendTo(route.ownerInstanceId, { kind: 'peer_disconnect', peerId: route.peerId });
        peer.send(JSON.stringify({ type: 'left_room' }));
        return;
      }
      const sent = await clusterBus?.sendTo(peer.clusterRoute.ownerInstanceId, {
        kind: 'peer_message', peerId: peer.clusterRoute.peerId, message
      });
      if (!sent) {
        peer.send(JSON.stringify({ type: 'error', message: 'The shared world connection is unavailable. Rejoin this world.' }));
        peer.close(1012, 'shared world unavailable');
      }
      return;
    }

    if (message.type === 'support_takeover') {
      if (typeof message.accountToken !== 'string') {
        peer.send(JSON.stringify({type:'error',message:'A valid staff play session is required.'}));
        return;
      }
      try {
        await accountsInitialization;
        const supportAccount = await authenticateMultiplayerToken(message.accountToken);
        if (!supportAccount?.isStaffSupportSession) {
          peer.send(JSON.stringify({type:'error',message:'This staff play session has expired or been revoked.'}));
          return;
        }
        peer.portalSessionToken = message.accountToken;
        peer.portalAccount = supportAccount;
        hub.takeOverSupportPlayer(peer,supportAccount);
      } catch (error) {
        console.error('Portal staff play session could not be verified:',error);
        peer.send(JSON.stringify({type:'error',message:'Portal could not verify the staff play session.'}));
      }
      return;
    }

    let playerName = message.name;
    if (['create', 'create_public', 'join', 'quick_join_public'].includes(message.type)) {
      if (message.accountToken !== undefined && typeof message.accountToken !== 'string') {
        peer.send(JSON.stringify({ type: 'error', message: 'Your Portal sign-in could not be verified. Please sign in again.' }));
        return;
      }
      const accountToken = message.accountToken || '';
      peer.portalSessionToken = accountToken;
      peer.portalAccount = null;
      if (accountToken) {
        try {
          await accountsInitialization;
          const account = await authenticateMultiplayerToken(accountToken);
          if (!account) {
            peer.send(JSON.stringify({ type: 'error', message: 'Your Portal session has expired. Please sign in again.' }));
            return;
          }
          if (account.isStaffSupportSession && !['quick_join_public','join'].includes(message.type)) {
            peer.send(JSON.stringify({type:'error',message:'Staff play sessions can only enter a public Portal game or take over the player’s current live game.'}));
            return;
          }
          peer.portalAccount = account;
          playerName = account.username;
        } catch (error) {
          console.error('Multiplayer account verification failed:', error);
          peer.send(JSON.stringify({ type: 'error', message: 'Portal could not verify your account right now. Please try again.' }));
          return;
        }
      } else {
        try {
          await accountsInitialization;
          if (await isRegisteredPortalUsername(playerName)) {
            peer.send(JSON.stringify({ type: 'error', message: 'That name belongs to a Portal account. Sign in to use it, or choose another nickname.' }));
            return;
          }
        } catch (error) {
          console.error('Multiplayer guest-name check failed:', error);
          peer.send(JSON.stringify({ type: 'error', message: 'Portal could not check that player name right now. Please try again.' }));
          return;
        }
      }
    }

    if (clusterBus?.connected && ['join', 'quick_join_public'].includes(message.type)) {
      let destination = null;
      if (message.type === 'join' && !hub.rooms.has(message.roomCode)) {
        destination = await clusterBus.findRoom(message.roomCode);
      } else if (message.type === 'quick_join_public') {
        destination = await clusterBus.findAvailableRoom(message.gameId);
      }
      if (destination && destination.ownerInstanceId !== clusterBus.instanceId) {
        const route = { ownerInstanceId: destination.ownerInstanceId, peerId: peer.clusterPeerId };
        peer.clusterRoute = route;
        const forwarded = await clusterBus.sendTo(route.ownerInstanceId, {
          kind: 'peer_open',
          peerId: route.peerId,
          accountToken: peer.portalSessionToken || '',
          message: {
            type: 'join',
            roomCode: destination.roomCode,
            gameId: message.gameId,
            name: playerName
          }
        });
        if (!forwarded) {
          peer.clusterRoute = null;
          peer.send(JSON.stringify({ type: 'error', message: 'Portal could not reach that world server. Please try again.' }));
        }
        return;
      }
    }

    switch (message.type) {
      case 'create': hub.createRoom(peer, playerName, message.gameId, false, peer.portalAccount); break;
      case 'create_public': hub.createPublicRoom(peer, playerName, message.gameId, peer.portalAccount); break;
      case 'join': hub.joinRoom(peer, message.roomCode, playerName, message.gameId, peer.portalAccount); break;
      case 'quick_join_public': hub.quickJoinPublicRoom(peer, playerName, message.gameId, peer.portalAccount); break;
      case 'state': hub.updateState(peer, message.state); break;
      case 'open_cache': hub.openNearestCache(peer); break;
      case 'build_bridge': hub.buildBridgeBlock(peer); break;
      case 'place_portal': hub.placeTagPortal(peer, message.color); break;
      case 'chat': hub.sendChat(peer, message.text); break;
      case 'voice_signal':
        if (!peer.portalAccount?.isAdmin && !['admin', 'owner'].includes(peer.portalAccount?.role)) {
          peer.send(JSON.stringify({ type: 'error', message: 'Admin access is required for voice chat.' }));
          break;
        }
        hub.relayVoiceSignal(peer, message.targetPlayerId, message.signal);
        break;
      case 'leave': hub.disconnect(peer); peer.send(JSON.stringify({ type: 'left_room' })); break;
      default: peer.send(JSON.stringify({ type: 'error', message: 'Unknown multiplayer command.' }));
    }
  });
  peer.on('close', () => {
    if (peer.clusterRoute) void clusterBus?.sendTo(peer.clusterRoute.ownerInstanceId, { kind: 'peer_disconnect', peerId: peer.clusterRoute.peerId });
    hub.disconnect(peer);
    activePeers.delete(peer);
    localPeersById.delete(peer.clusterPeerId);
  });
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
  try {
    const accountsReady = await accountsInitialization;
    console.log(accountsReady ? 'Portal account database connected.' : 'Portal accounts disabled: DATABASE_URL is not configured.');
    if (accountsReady) {
      try {
        await startClusterRuntime();
        console.log('Portal persistent-world cluster connected.');
      } catch (clusterError) {
        console.error('Portal cluster is running in single-instance fallback mode:', clusterError?.message || clusterError);
      }
    }
  } catch (error) {
    console.error('Portal account database initialization failed:', error);
  }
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
  console.log('\nPublic world lobbies are persisted in PostgreSQL and can be re-hosted by another Portal instance after a host restart.');
  console.log('Press Ctrl+C to stop the server.\n');
});

server.headersTimeout = 10_000;
server.requestTimeout = 30_000;
server.keepAliveTimeout = 5_000;
server.maxHeadersCount = 50;
server.maxConnections = 500;

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use. Close the other Portal server or set PORTAL_PORT to another port.`);
  else console.error('Portal server error:', error);
  process.exitCode = 1;
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    clearInterval(gameTick);
    clearInterval(eventMaintenanceTimer);
    clearInterval(remotePeerSweepTimer);
    for (const peer of activePeers) peer.close(1001, 'server shutting down');
    const shutdown = Promise.resolve(clusterBus?.stop()).catch((error) => {
      console.error('Portal cluster shutdown failed:', error?.message || error);
    });
    shutdown.finally(() => server.close(() => process.exit(0)));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
