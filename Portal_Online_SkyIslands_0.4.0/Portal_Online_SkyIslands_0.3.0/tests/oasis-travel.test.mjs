import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { parseScene } from '../portal-web/js/scene.js';
import { createPlayer, restorePlayerLocation } from '../portal-web/js/player-runtime.js';

const root = new URL('../', import.meta.url);

async function source(path) {
  return readFile(new URL(path, root), 'utf8');
}

test('every OASIS planet has a parseable world and both parked vehicles', async () => {
  const planets = [
    ['planet-vesper', 'ember', 50],
    ['planet-verdant', 'verdant', 70],
    ['planet-cryostation', 'frost', 90],
    ['planet-solara', 'solara', 120],
    ['planet-aetheris', 'aetheris', 140],
    ['planet-cinderfall', 'cinderfall', 160],
    ['planet-meridian', 'meridian', 190],
    ['planet-lumen', 'lumen', 210]
  ];
  const catalog = JSON.parse(await source('portal-web/games/catalog.json'));
  for (const [gameId, planetId, cost] of planets) {
    const game = catalog.games.find((entry) => entry.id === gameId);
    assert.ok(game, gameId + ' must be in the Portal catalogue');
    assert.equal(game.mode, 'planet');
    assert.equal(game.planetId, planetId);
    assert.equal(game.travelCostBytes, cost);
    const scene = parseScene(await source('portal-web/games/' + gameId + '.cpworld'));
    assert.ok(scene.entities.some((entity) => entity.name === 'Spawn'));
    assert.ok(scene.entities.some((entity) => entity.name === 'Player Vehicle Seat:nexus-drift-skiff'));
    assert.ok(scene.entities.some((entity) => entity.name === 'Player Vehicle Seat:portal-pulse-courier'));
    assert.ok(scene.entities.some((entity) => entity.name.startsWith('Vehicle:portal-pulse-courier:')));
  }
});

test('saved player positions restore into the selected world and reset movement velocity', () => {
  const scene = parseScene(`CODEPILOT_SCENE 2
2
1 1 "Spawn" 0 0 0 0 0 0 1 1 1
2 1 "Baseplate" 0 -0.5 0 0 0 0 64 1 64
TERRAIN 0 17 17 2
${Array.from({ length: 17 }, () => Array(17).fill('0').join(' ')).join('\n')}
`);
  const original = createPlayer(scene);
  const restored = restorePlayerLocation(scene, original, {
    position: [8, 0.9, -6], yaw: 1.2, facingYaw: 1.1
  });
  assert.deepEqual(restored.position, [8, 0.9, -6]);
  assert.equal(restored.yaw, 1.2);
  assert.equal(restored.facingYaw, 1.1);
  assert.deepEqual(restored.velocity, [0, 0, 0]);
  assert.equal(restored.grounded, true);
});

test('saved positions reject unsafe coordinates and collision overlaps', () => {
  const scene = parseScene(`CODEPILOT_SCENE 2
2
1 1 "Spawn" 0 0 0 0 0 0 1 1 1
2 1 "Baseplate" 0 -0.5 0 0 0 0 64 1 64
TERRAIN 0 17 17 2
${Array.from({ length: 17 }, () => Array(17).fill('0').join(' ')).join('\n')}
`);
  const original = createPlayer(scene);
  assert.equal(restorePlayerLocation(scene, original, { position: [9000, 0.9, 0], yaw: 0 }), original);
  assert.equal(restorePlayerLocation(scene, original, { position: [0, 0.2, 0], yaw: 0 }), original);
});

test('server exposes authenticated location saves and server-priced, transactional planet travel', async () => {
  const server = await source('server/accounts.js');
  assert.match(server, /CREATE TABLE IF NOT EXISTS portal_player_locations/);
  assert.match(server, /pathname === '\/api\/universe\/location'/);
  assert.match(server, /pathname === '\/api\/universe\/travel'/);
  assert.match(server, /FOR UPDATE/);
  assert.match(server, /planet_travel/);
  assert.match(server, /portal-pulse-courier/);
  assert.match(server, /teleportCost: 50/);
  assert.match(server, /teleportCost: 120/);
  assert.match(server, /teleportCost: 140/);
  assert.match(server, /teleportCost: 210/);
});


test('server forwards OASIS travel POST requests to the account API instead of the static GET-only handler', async () => {
  const server = await source('server/server.js');
  assert.match(server, /pathname\.startsWith\('\/api\/universe\/'\)/);
  assert.match(server, /await handleAccountRequest\(req, res, pathname, hub, clusterBus\)/);
});

test('client requires an account, automatically restores the saved world, and autosaves location', async () => {
  const app = await source('portal-web/js/app.js');
  const universe = await source('portal-web/js/universe-experience.js');
  assert.match(app, /Sign in or create a Portal account before entering the universe/);
  assert.match(app, /function maybeSpawnPortalPlayer/);
  assert.match(app, /fetch\('\/api\/universe\/location'/);
  assert.match(app, /function savePlayerLocation/);
  assert.match(app, /Date\.now\(\) - lastLocationSaveAt > 8000/);
  assert.match(app, /travelToPlanet: async/);
  assert.match(app, /currentVehicle\?\.lightSpeed/);
  assert.match(universe, /TELEPORT · /);
  assert.match(universe, /LIGHTSPEED · FREE/);
  assert.match(universe, /getPortalConnectedTravelRoute/);
  assert.match(universe, /STARWAY · /);
  assert.match(universe, /is-lightspeed/);
  assert.match(app, /setTimeout\(resolve, 2400\)/);
});


test('Nexus loads only allowlisted Poly Haven CC0 glTF models and exposes the credit', async () => {
  const server = await source('server/server.js');
  const scene = await source('portal-web/js/universe-3d.js');
  const experience = await source('portal-web/js/universe-experience.js');
  assert.match(server, /POLYHAVEN_MODELS = new Set/);
  assert.match(server, /modular_urban_apartments_facade/);
  assert.match(server, /modular_factory_facade/);
  assert.match(server, /startsWith\('\/api\/universe\/assets\/'\)/);
  assert.match(server, /Portal\/0\.4\.0/);
  assert.match(scene, /GLTFLoader/);
  assert.match(scene, /loadPolyHavenModel/);
  assert.match(scene, /kioskTargets/);
  assert.match(scene, /portal:nexus-open-atlas/);
  assert.match(experience, /portal:nexus-open-atlas/);
  assert.match(experience, /POWERED BY POLY HAVEN/);
});


test('Portal planetary travel opens a paginated interactive 3D atlas', async () => {
  const scene = await source('portal-web/js/universe-3d.js');
  const experience = await source('portal-web/js/universe-experience.js');
  assert.match(scene, /function openAtlas\(worlds\)/);
  assert.match(scene, /function renderAtlasPage\(\)/);
  assert.match(scene, /atlasAction = "previous"/);
  assert.match(scene, /atlasAction = "next"/);
  assert.match(scene, /portal:nexus-select-world/);
  assert.match(scene, /portal:nexus-close-atlas/);
  assert.match(experience, /nexusScene\?\.openAtlas/);
  assert.match(experience, /portal:nexus-select-world/);
  assert.match(experience, /document\.body\.classList\.add\("nexus-atlas-open"\)/);
  assert.match(experience, /lightSpeed: Boolean\(state\.vehicle\?\.lightSpeed\)/);
});


test('Portal decodes Meshopt geometry and KTX2 textures for Nexus and planetary vehicle models', async () => {
  const nexus = await source('portal-web/js/universe-3d.js');
  const renderer = await source('portal-web/js/renderer.js');
  const app = await source('portal-web/js/app.js');
  assert.ok(nexus.includes('KTX2Loader'));
  assert.ok(nexus.includes('MeshoptDecoder'));
  assert.ok(nexus.includes('.setKTX2Loader(ktx2Loader)'));
  assert.ok(nexus.includes('.setMeshoptDecoder(MeshoptDecoder)'));
  assert.ok(nexus.includes('.detectSupport(renderer)'));
  assert.ok(renderer.includes('KTX2Loader'));
  assert.ok(renderer.includes('MeshoptDecoder'));
  assert.ok(renderer.includes('.setKTX2Loader(ktx2Loader)'));
  assert.ok(renderer.includes('.setMeshoptDecoder(portalThree.MeshoptDecoder)'));
  assert.ok(renderer.includes('ktx2Loader.detectSupport({ extensions: { has: () => false } })'));
  assert.ok(renderer.includes('isCompressedTexture'));
  assert.ok(renderer.includes('portal:vehicle-model-status'));
  assert.ok(app.includes('portal:vehicle-model-status'));
});

test('Planetary vehicle importer preserves glTF material groups, tangents and decoded PBR textures', async () => {
  const renderer = await source('portal-web/js/renderer.js');
  assert.ok(renderer.includes('textureMap.format !== THREE.RGBAFormat'));
  assert.ok(renderer.includes('textureMap.mipmaps'));
  assert.ok(renderer.includes('gl.texImage2D(gl.TEXTURE_2D, level, gl.RGBA, mip.width, mip.height'));
  assert.ok(renderer.includes('renderGeometry.groups?.length'));
  assert.ok(renderer.includes('materials[group.materialIndex] || materials[0]'));
  assert.ok(renderer.includes('visibleVehicleMeshes'));
  assert.ok(renderer.includes('hasVisibleAncestors(node)'));
  assert.ok(renderer.includes('bounds.union(geometry.boundingBox.clone().applyMatrix4(node.matrixWorld))'));
  assert.ok(renderer.includes('helperMeshName.test(String(node.name || \'\'))'));
  assert.ok(renderer.includes('geometry.computeTangents()'));
  assert.ok(renderer.includes('uMetallicRoughnessTexture'));
  assert.ok(renderer.includes('uNormalTexture'));
  assert.ok(renderer.includes('uEmissiveTexture'));
  assert.ok(renderer.includes('uOcclusionTexture'));
  assert.ok(renderer.includes('linearToSrgb(mix(litColor, sky, fog))'));
  assert.ok(renderer.includes('part.pbr'));
  assert.ok(renderer.includes('gl.isTexture(tex)'));
  assert.ok(renderer.includes('gl.isTexture(cached)'));
  assert.equal(renderer.split("async loadPortalVehicleModels() {").length - 1, 1);
  assert.equal(renderer.split("async loadPortalVehicleModel(loader, THREE, key, url) {").length - 1, 1);
  assert.ok(renderer.includes('materials[group.materialIndex] || materials[0]'));
});

test('Portal planet vehicle anchors load licensed road cars while the Nexus keeps its own city traffic asset', async () => {
  const nexus = await source('portal-web/js/universe-3d.js');
  const renderer = await source('portal-web/js/renderer.js');
  const server = await source('server/server.js');
  const app = await source('portal-web/js/app.js');
  assert.ok(server.includes("'modern-sedan': 'https://mint.gg/free-3d-models/download/blue-sedan-car.glb'"));
  assert.ok(server.includes("'hot-hatch': 'https://mint.gg/free-3d-models/download/blue-hatchback-car.glb'"));
  assert.ok(server.includes("'electric-gt': 'https://tevy.dev/models/electric-gt/v1/lod0.glb'"));
  assert.ok(renderer.includes('await preparePortalRoadCar(gltf, THREE, 4.6)'));
  assert.ok(renderer.includes('const horizontalLength = Math.max(sourceSize.x, sourceSize.z)'));
  assert.ok(renderer.includes('/api/universe/vehicles/modern-sedan'));
  assert.ok(renderer.includes('/api/universe/vehicles/hot-hatch'));
  assert.ok(renderer.includes('nativeVehicleTemplates.set(asset.variant, result.model)'));
  assert.ok(renderer.includes('const variant = entity.name.startsWith("Vehicle:portal-pulse-courier")'));
  assert.ok(renderer.includes('group.scale.setScalar(1)'));
  assert.ok(renderer.includes('vehicleKey = entity.name.startsWith'));
  assert.ok(renderer.includes('if (isVehicleEntity) {'));
  assert.ok(renderer.includes('if (isVehicleHull && vehicleParts)'));
  assert.ok(!renderer.includes('retrying the original CC0 GLB'));
  assert.ok(!renderer.includes('createPortalHoverVehicle'));
  assert.ok(!renderer.includes('portal-procedural-webgl2'));
  assert.ok(nexus.includes('https://tevy.dev/models/electric-gt/v1/lod0.glb'));
  assert.ok(nexus.includes('nexus-electric-gt'));
  assert.ok(nexus.includes('prepareVehicleModel(gtGltf.scene, 4.8)'));
  assert.ok(nexus.includes('prepareVehicleModel(gtGltf.scene, 5.05)'));
  assert.ok(nexus.includes('ship.visible = false'));
  assert.ok(nexus.includes('ship.visible = true'));
  assert.ok(app.includes('portalVehicleModelDiagnostic'));
  assert.ok(app.includes('Portal vehicle texture check'));
  assert.ok(app.includes('Render path:'));
  assert.ok(app.includes('GLB has '));
  assert.ok(app.includes('The GLB contains paint maps, but Three.js could not attach them to the car materials.'));
  assert.ok(app.includes('The downloaded GLB material data contains no base-colour paint slot.'));
});

test('Nexus and planetary vehicle renderers load Three.js only from Portal-hosted modules', async () => {
  const renderer = await source('portal-web/js/renderer.js');
  const nexus = await source('portal-web/js/universe-3d.js');
  const index = await source('portal-web/index.html');
  const packageJson = JSON.parse(await source('package.json'));
  const buildScript = await source('scripts/build-portal-three.mjs');
  assert.ok(renderer.includes("import('../vendor/portal-three.js')"));
  assert.ok(nexus.includes('from "../vendor/portal-three.js"'));
  assert.equal(packageJson.dependencies.three, '0.180.0');
  assert.ok(buildScript.includes('portal-three.js'));
  assert.ok(buildScript.includes('basis'));
  assert.ok(!renderer.includes('cdn.jsdelivr.net/npm/three'));
  assert.ok(!nexus.includes('cdn.jsdelivr.net/npm/three'));
  assert.ok(!index.includes('type="importmap"'));
});

test('Portal postinstall builds the local Three.js bundle and KTX2 decoder assets', async () => {
  const packageJson = JSON.parse(await source('package.json'));
  const buildScript = await source('scripts/build-portal-three.mjs');
  const bundle = await source('portal-web/vendor/portal-three.js');
  const transcoder = await source('portal-web/vendor/basis/basis_transcoder.js');
  const wasm = await stat(new URL('portal-web/vendor/basis/basis_transcoder.wasm', root));
  assert.ok(packageJson.scripts.postinstall.includes('build-portal-three.mjs'));
  assert.ok(bundle.length > 100_000);
  assert.ok(bundle.includes('GLTFLoader'));
  assert.ok(bundle.includes('KTX2Loader'));
  assert.ok(bundle.includes('MeshoptDecoder'));
  assert.ok(transcoder.length > 10_000);
  assert.ok(wasm.size > 100_000);
  assert.ok(buildScript.includes('node_modules'));
});

test('Portal displays model-loader startup, success, and browser module errors', async () => {
  const index = await source('portal-web/index.html');
  const nexus = await source('portal-web/js/universe-3d.js');
  const experience = await source('portal-web/js/universe-experience.js');
  const renderer = await source('portal-web/js/renderer.js');
  assert.ok(index.includes('portal:vehicle-model-status'));
  assert.ok(index.includes('portal:nexus-renderer-status'));
  assert.ok(index.includes('unhandledrejection'));
  assert.ok(index.includes('portalInlineDiagnostics'));
  assert.ok(nexus.includes('status: "loading"'));
  assert.ok(experience.includes('status: "starting"'));
  assert.ok(experience.includes('status: "error"'));
  assert.ok(renderer.includes('status: "loading"'));
});

test('Nexus distinguishes Portal connectivity from public server activity', async () => {
  const server = await source('server/server.js');
  const experience = await source('portal-web/js/universe-experience.js');
  const scene = await source('portal-web/js/universe-3d.js');
  assert.match(server, /pathname === '\/healthz'.*sendJson\(res, 200, \{ ok: true/);
  assert.ok(experience.includes('fetch("/healthz"'));
  assert.ok(experience.includes('online: networkOnline'));
  assert.ok(experience.includes('activityAvailable: liveReady && !liveFailed'));
  assert.ok(experience.includes('PORTAL NETWORK ONLINE'));
  assert.ok(scene.includes('"PORTAL ONLINE"'));
  assert.ok(scene.includes('"PUBLIC SERVER COUNTS UNAVAILABLE"'));
  assert.ok(!scene.includes('"NETWORK OFFLINE"'));
});

test('vehicle renderer updates cannot be trapped behind the old service-worker cache', async () => {
  const worker = await source('portal-web/service-worker.js');
  assert.ok(worker.includes('portal-online-play-1.5.2'));
  assert.ok(worker.includes("const AVATAR_CACHE_NAME = 'portal-avatar-models-v1'"));
  assert.ok(worker.includes('key !== AVATAR_CACHE_NAME'));
  assert.ok(worker.includes("url.pathname.startsWith('/api/universe/avatars/')"));
  assert.ok(worker.includes('await cache.put(request, response.clone())'));
  assert.ok(worker.includes('./js/universe-3d.js'));
  assert.ok(worker.includes("request.destination === 'script'"));
  assert.ok(worker.includes("fetch(request, { cache: 'no-store' })"));
  assert.ok(worker.includes("url.pathname.startsWith('/api/')"));
});
