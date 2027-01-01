import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('Portal preloads nearby official destination scenes with a bounded cache', async () => {
  const app = await read('../portal-web/js/app.js');
  const universe = await read('../portal-web/js/universe-experience.js');
  assert.match(app, /LOCATION_SCENE_CACHE_LIMIT = 12/);
  assert.match(app, /locationSceneCache/);
  assert.match(app, /locationSceneRequests/);
  assert.match(app, /async function prefetchLocationScenes/);
  assert.match(app, /game\.creator !== 'Portal Team'/);
  assert.match(app, /prefetchLocationScenes: \(locationIds\) => prefetchLocationScenes\(locationIds\)/);
  assert.match(universe, /prefetchLocationScenes/);
});

test('connected-region movement keeps one multiplayer session and global coordinates', async () => {
  const app = await read('../portal-web/js/app.js');
  const multiplayer = await read('../portal-web/js/multiplayer.js');
  const hub = await read('../server/room-hub.js');
  assert.match(app, /function getMultiplayerRoomGameId\(gameId = currentGame\?\.id\)/);
  assert.match(app, /PORTAL_CONNECTED_WORLD_ROOM_ID/);
  assert.match(app, /quickJoinPublicRoomAndWait\(getPlayerDisplayName\(\), getMultiplayerRoomGameId\(game\.id\)\)/);
  assert.match(app, /pauseUntilJoined: travelSession/);
  assert.match(app, /async function switchConnectedWorldRegion\(regionId, options = \{\}\)/);
  assert.match(app, /updatePortalConnectedWorldStreaming\(currentScene, currentPlayer\.position, region\.id\)/);
  const regionSwitch = app.match(/async function switchConnectedWorldRegion\([\s\S]*?\n\}/)?.[0] || '';
  assert.ok(regionSwitch);
  assert.doesNotMatch(regionSwitch, /quickJoinPublicRoom|joinRoom\(/);
  assert.match(multiplayer, /async quickJoinPublicRoomAndWait\(/);
  assert.match(hub, /PORTAL_CONNECTED_WORLD_MAX_PLAYERS = 16/);
  assert.match(app, /LOCATION_SCENE_CACHE_LIMIT = 12/);
  assert.match(app, /speedMultiplier: id === 'portal-pulse-courier' \? 2\.35 : 1\.7/);
});

test('planet and activity travel save the current location before the region handoff', async () => {
  const app = await read('../portal-web/js/app.js');
  assert.match(app, /if \(travelSession && !options\.locationSaved\) await savePlayerLocation\(true\)/);
  assert.match(app, /if \(currentGame\?\.id\) await savePlayerLocation\(true\)/);
  assert.match(app, /travelSession: Boolean\(currentGame\?\.id && !playerView\.hidden\)/);
});
