import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { canPlaceCommunityModel } from '../server/planet-ownership.js';
import { initPortalPlanetManagement } from '../portal-web/js/planet-management.js';

const read = (relativePath) => readFile(new URL(relativePath, import.meta.url), 'utf8');

test('every built-in destination belongs to the single Portal universe', async () => {
  const catalog = JSON.parse(await read('../portal-web/games/catalog.json'));
  assert.equal(catalog.universe.id, 'portal');
  assert.equal(catalog.universe.name, 'Portal');
  assert.ok(catalog.games.length >= 5);
  for (const location of catalog.games) {
    assert.equal(location.universeId, 'portal', location.id);
    assert.ok(location.locationType, `missing locationType for ${location.id}`);
  }
});

test('activities are attached to existing places, not separate universes', async () => {
  const catalog = JSON.parse(await read('../portal-web/games/catalog.json'));
  const byId = new Map(catalog.games.map((location) => [location.id, location]));
  const activities = catalog.games.filter((location) => location.locationType === 'activity');
  assert.ok(activities.length >= 2);
  for (const activity of activities) {
    const parent = byId.get(activity.parentLocationId);
    assert.ok(parent, `missing parent location for ${activity.id}`);
    assert.equal(parent.universeId, 'portal');
    assert.equal(activity.universeId, parent.universeId);
    assert.ok(activity.parentLocationTitle);
  }
});

test('all approved community contributions are attached to Portal, not new universes', async () => {
  const app = await read('../portal-web/js/app.js');
  assert.match(app, /universeId: 'portal'/);
  assert.match(app, /locationType: typeof location\.locationType === 'string' \? location\.locationType : 'location'/);
  assert.match(app, /data\.universe\?\.id !== 'portal'/);
});

test('the location browser filters by places and its primary action travels', async () => {
  const app = await read('../portal-web/js/app.js');
  const html = await read('../portal-web/index.html');
  assert.match(app, /\(game\.locationType \|\| game\.category\) === activeCategory/);
  assert.match(app, /play\.textContent = 'TRAVEL'/);
  assert.match(html, /data-category="city">Cities/);
  assert.match(html, /data-category="planet">Planets/);
  assert.match(html, /data-category="district">Districts/);
  assert.match(html, /data-category="activity">Activities/);
});

test('the built-in Portal regions are one physical scene with shared multiplayer presence', async () => {
  const app = await read('../portal-web/js/app.js');
  const connected = await read('../portal-web/js/connected-universe.js');
  const renderer = await read('../portal-web/js/renderer.js');
  const server = await read('../server/room-hub.js');
  assert.match(app, /loadConnectedWorldScene\(startingRegionId\)/);
  assert.match(app, /buildPortalConnectedWorld\(entries, startingRegionId\)/);
  assert.match(app, /updateConnectedWorldStreaming\(timestamp\)/);
  assert.match(app, /getMultiplayerRoomGameId\(gameId = currentGame\?\.id\)/);
  assert.match(app, /PORTAL_CONNECTED_WORLD_ROOM_ID/);
  assert.match(app, /quickJoinPublicRoom\(getPlayerDisplayName\(\), getMultiplayerRoomGameId\(game\.id\)\)/);
  assert.match(app, /updatePortalConnectedWorldStreaming\(currentScene, currentPlayer\.position, currentGame\.id\)/);
  assert.match(app, /const planetSky = currentGame\?\.connectedUniverse \? null/);
  assert.match(connected, /PORTAL_CONNECTED_WORLD_STREAM_RADIUS = 225/);
  assert.match(connected, /Portal Causeway/);
  assert.match(connected, /portal-first-world/);
  assert.match(connected, /planet-vesper/);
  assert.match(connected, /planet-verdant/);
  assert.match(connected, /planet-cryostation/);
  assert.match(connected, /planet-solara/);
  assert.match(connected, /sky-platforms/);
  assert.match(renderer, /for\(const entity of scene\.entities\)/);
  assert.match(server, /PORTAL_CONNECTED_WORLD_GAME_ID = 'portal-connected-world'/);
  assert.match(server, /PORTAL_CONNECTED_WORLD_MAX_PLAYERS = 16/);
});

test('the browser atlas always opens and retries the built-in catalogue when its bridge is empty', async () => {
  const experience = await read('../portal-web/js/universe-experience.js');
  const renderer = await read('../portal-web/js/universe-3d.js');
  assert.match(experience, /\(g\.universeId \|\| "portal"\) === "portal"/);
  assert.match(experience, /PORTAL UNIVERSE ATLAS/);
  assert.match(experience, /Every destination belongs to the same Portal universe/);
  assert.match(experience, /document\.body\.classList\.contains\("nexus-vr-active"\) && nexusScene\?\.openAtlas\?\.\(destinations\)/);
  assert.match(experience, /fetch\("\.\/games\/catalog\.json", \{ cache: "no-store" \}\)/);
  assert.match(experience, /gate\.hidden = false;\s*gate\.style\.display = "grid"/);
  assert.match(experience, /RETRY ATLAS/);
  assert.match(experience, /document\.addEventListener\("click", \(event\) =>/);
  assert.match(experience, /const atlasOpen = Boolean\(\(gate && !gate\.hidden\) \|\| document\.body\.classList\.contains\("nexus-atlas-open"\)\)/);
  assert.ok(experience.includes('const hubScreen = Boolean($("#browseView") && !$("#browseView").hidden'));
  assert.ok(experience.includes('if ((!playerScreen && !hubScreen) || (playerScreen && (chatOpen || gameMenuOpen))) return;'));
  assert.match(renderer, /PORTAL UNIVERSE ATLAS/);
});
test('Portal Studio has been removed from the Player and its build', async () => {
  const html = await read('../portal-web/index.html');
  const app = await read('../portal-web/js/app.js');
  const pkg = JSON.parse(await read('../package.json'));
  const playerCss = await read('../portal-web/css/portal.css');
  const refreshCss = await read('../portal-web/css/portal-refresh.css');
  const serviceWorker = await read('../portal-web/service-worker.js');
  assert.doesNotMatch(html, /studioNavButton|studioView|data-view="studio"|Portal Studio/i);
  assert.doesNotMatch(app, /initPortalStudio|studioPlaytest|studioView|studio\.js/);
  assert.match(app, /world-format\.js/);
  assert.doesNotMatch(playerCss + refreshCss, /\.studio-[a-z-]+/i);
  assert.doesNotMatch(serviceWorker, /studio\.js/);
  assert.match(serviceWorker, /world-format\.js/);
  assert.match(serviceWorker, /portal-online-play-1\.5\.3/);
  assert.ok(!pkg.scripts.test.includes('studio.test.mjs'));
  await assert.rejects(read('../portal-web/js/studio.js'), { code: 'ENOENT' });
  await assert.rejects(read('./studio.test.mjs'), { code: 'ENOENT' });
});

test('region server IDs are documented as infrastructure inside the shared universe', async () => {
  const docs = await read('../docs/portal-shared-worlds-events-marketplace.md');
  assert.match(docs, /one canonical fictional universe: `portal`/);
  assert.match(docs, /location's existing `gameId` is only the API\/runtime identifier/);
  assert.match(docs, /same Portal universe/);
  assert.match(docs, /Portal Studio has been removed/);
});

test('planet management module is available to the Player app', () => {
  assert.equal(typeof initPortalPlanetManagement, 'function');
});

test('planet model permissions are owner-controlled and default closed', () => {
  const ownDraft = canPlaceCommunityModel({
    actorId:'planet-owner',planetOwnerId:'planet-owner',modelOwnerId:'planet-owner',
    modelStatus:'draft',allowCommunityModels:false
  });
  assert.equal(ownDraft,false);
  const ownApproved = canPlaceCommunityModel({
    actorId:'planet-owner',planetOwnerId:'planet-owner',modelOwnerId:'creator',
    modelStatus:'approved',allowCommunityModels:false
  });
  assert.equal(ownApproved,true);
  const ownModelApproved = canPlaceCommunityModel({
    actorId:'planet-owner',planetOwnerId:'planet-owner',modelOwnerId:'planet-owner',
    modelStatus:'approved',allowCommunityModels:false
  });
  assert.equal(ownModelApproved,true);
  const guestDenied = canPlaceCommunityModel({
    actorId:'creator',planetOwnerId:'planet-owner',modelOwnerId:'creator',
    modelStatus:'approved',allowCommunityModels:false
  });
  assert.equal(guestDenied,false);
  const guestAllowed = canPlaceCommunityModel({
    actorId:'creator',planetOwnerId:'planet-owner',modelOwnerId:'creator',
    modelStatus:'approved',allowCommunityModels:true
  });
  assert.equal(guestAllowed,true);
  const unapprovedDenied = canPlaceCommunityModel({
    actorId:'creator',planetOwnerId:'planet-owner',modelOwnerId:'creator',
    modelStatus:'draft',allowCommunityModels:true
  });
  assert.equal(unapprovedDenied,false);
});

test('planet ownership API, database table and purchase safeguards exist', async () => {
  const accounts = await read('../server/accounts.js');
  const html = await read('../portal-web/index.html');
  const moduleSource = await read('../portal-web/js/planet-management.js');
  assert.match(accounts,/CREATE TABLE IF NOT EXISTS portal_planet_ownership/);
  assert.match(accounts,/allow_community_models BOOLEAN NOT NULL DEFAULT FALSE/);
  assert.match(accounts,/pg_advisory_xact_lock/);
  assert.match(accounts,/planet_purchase/);
  assert.match(accounts,/authorizePortalModelPlacement/);
  assert.match(html,/planetOwnershipGrid/);
  assert.match(moduleSource,/\/api\/universe\/planets/);
  assert.match(moduleSource,/allowCommunityModels/);
});
