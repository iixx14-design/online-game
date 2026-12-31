import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('Portal preloads nearby official destination scenes with a bounded cache', async () => {
  const app = await read('../portal-web/js/app.js');
  const universe = await read('../portal-web/js/universe-experience.js');
  assert.match(app, /LOCATION_SCENE_CACHE_LIMIT = 8/);
  assert.match(app, /locationSceneCache/);
  assert.match(app, /locationSceneRequests/);
  assert.match(app, /async function prefetchLocationScenes/);
  assert.match(app, /game\.creator !== 'Portal Team'/);
  assert.match(app, /prefetchLocationScenes: \(locationIds\) => prefetchLocationScenes\(locationIds\)/);
  assert.match(universe, /prefetchLocationScenes/);
});

test('travelling between regions reuses the existing multiplayer transport and awaits arrival', async () => {
  const app = await read('../portal-web/js/app.js');
  const multiplayer = await read('../portal-web/js/multiplayer.js');
  assert.match(app, /function prepareRegionHandoff\(\)/);
  assert.match(app, /if \(travelSession\) prepareRegionHandoff\(\)/);
  assert.match(app, /quickJoinPublicRoomAndWait\(getPlayerDisplayName\(\), game\.id\)/);
  assert.match(app, /pauseUntilJoined: travelSession/);
  assert.match(app, /gamePaused = false;\s*previousFrame = 0;/);
  assert.match(multiplayer, /async quickJoinPublicRoomAndWait\(/);
  assert.match(multiplayer, /this\.pendingRoomAction/);
  assert.match(multiplayer, /this\.#settlePendingRoomAction\(message\)/);
  assert.match(multiplayer, /this\.#settlePendingRoomAction\(null, error\)/);
});

test('planet and activity travel save the current location before the region handoff', async () => {
  const app = await read('../portal-web/js/app.js');
  assert.match(app, /if \(travelSession && !options\.locationSaved\) await savePlayerLocation\(true\)/);
  assert.match(app, /if \(currentGame\?\.id\) await savePlayerLocation\(true\)/);
  assert.match(app, /travelSession: Boolean\(currentGame\?\.id && !playerView\.hidden\)/);
});
