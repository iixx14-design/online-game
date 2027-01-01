import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PORTAL_CONNECTED_REGION_LAYOUT,
  PORTAL_CONNECTED_WORLD_ROOM_ID,
  PORTAL_CONNECTED_WORLD_STREAM_RADIUS,
  PORTAL_CONNECTED_TRAVEL_LINKS,
  getPortalConnectedTravelRoute,
  buildPortalConnectedWorld,
  getPortalConnectedRegion,
  getPortalConnectedRegionAt,
  getPortalConnectedWorldSpawn,
  isPortalConnectedWorldLocation,
  updatePortalConnectedWorldStreaming
} from '../portal-web/js/connected-universe.js';

function sourceScene(regionId) {
  return {
    version: 4,
    entities: [
      {
        id: 1, active: true, name: 'Spawn', position: [1, 0, 8],
        rotation: [0, 0.25, 0], scale: [1, 1, 1], shape: 'sphere',
        color: '#a78bfa', material: 'neon'
      },
      {
        id: 2, active: true, name: 'Landmark ' + regionId, position: [4, 1, -3],
        rotation: [0, 0, 0], scale: [3, 2, 4], shape: 'block',
        color: '#315577', material: 'smoothplastic'
      },
      {
        id: 3, active: false, name: 'Hidden prop ' + regionId, position: [7, 0, 0],
        rotation: [0, 0, 0], scale: [1, 1, 1], shape: 'block',
        color: '#ffffff', material: 'plastic'
      }
    ],
    terrain: { enabled: false, width: 17, depth: 17, cellSize: 2, heights: [] },
    folders: []
  };
}

function buildAll(start = 'portal-plaza') {
  return buildPortalConnectedWorld(
    PORTAL_CONNECTED_REGION_LAYOUT.map((region) => ({ id: region.id, scene: sourceScene(region.id) })),
    start
  );
}

test('the connected Portal world combines all official regions into one global coordinate scene', () => {
  const scene = buildAll();
  const runtime = scene.portalConnectedWorld;
  assert.equal(runtime.regions.length, 11);
  assert.equal(runtime.activeRegionId, 'portal-plaza');
  assert.equal(scene.entities.filter((entity) => entity._portalWorldSpawn && entity.active).length, 1);

  const nexus = runtime.entitiesByRegion.get('portal-plaza').find((entity) => entity.name === 'Landmark portal-plaza');
  const verdant = runtime.entitiesByRegion.get('planet-verdant').find((entity) => entity.name === 'Landmark planet-verdant');
  assert.deepEqual(nexus.position, [4, 1, -3]);
  assert.deepEqual(verdant.position, [4, 1, -153]);
  assert.equal(nexus._portalRegionId, 'portal-plaza');
  assert.equal(verdant._portalRegionId, 'planet-verdant');

  const ids = scene.entities.map((entity) => entity.id);
  assert.equal(new Set(ids).size, ids.length, 'all source and causeway entity IDs must be unique');
  assert.ok(scene.entities.some((entity) => entity.name.startsWith('Portal Starway ')));
  assert.ok(scene.entities.some((entity) => entity.name.startsWith('Portal Starway Runway Mark ')));
  assert.equal(PORTAL_CONNECTED_WORLD_ROOM_ID, 'portal-connected-world');
});

test('each region has a safe global spawn and only the active spawn marker stays active', () => {
  const scene = buildAll('planet-vesper');
  const spawn = getPortalConnectedWorldSpawn(scene, 'planet-vesper');
  assert.deepEqual(spawn.position, [-149, 0, 8]);
  assert.equal(spawn.yaw, 0.25);
  assert.equal(scene.entities.filter((entity) => entity._portalWorldSpawn && entity.active).length, 1);
  assert.equal(getPortalConnectedWorldSpawn(scene, 'missing-region'), null);
});

test('nearby-region streaming activates nearby scenery and disables distant region collision objects', () => {
  const scene = buildAll('planet-solara');
  assert.equal(PORTAL_CONNECTED_WORLD_STREAM_RADIUS, 225);
  assert.equal(updatePortalConnectedWorldStreaming(scene, [0, 0, -300], 'planet-solara'), true);

  const solara = scene.portalConnectedWorld.entitiesByRegion.get('planet-solara');
  const nexus = scene.portalConnectedWorld.entitiesByRegion.get('portal-plaza');
  const cloudwalk = scene.portalConnectedWorld.entitiesByRegion.get('sky-platforms');
  assert.equal(solara.find((entity) => entity.name === 'Landmark planet-solara').active, true);
  assert.equal(nexus.find((entity) => entity.name === 'Landmark portal-plaza').active, false);
  assert.equal(cloudwalk.find((entity) => entity.name === 'Landmark sky-platforms').active, true);
  assert.equal(nexus.find((entity) => entity.name === 'Hidden prop portal-plaza').active, false);
  assert.ok(scene.portalConnectedWorld.infrastructure.every((entity) => entity.active));
  assert.equal(scene.entities.filter((entity) => entity._portalWorldSpawn && entity.active).length, 1);
});

test('region selection uses hysteresis so the displayed region does not flap at borders', () => {
  assert.equal(getPortalConnectedRegionAt([-85, 0, 0], 'portal-plaza')?.id, 'portal-plaza');
  assert.equal(getPortalConnectedRegionAt([-100, 0, 0], 'portal-plaza')?.id, 'planet-vesper');
  assert.equal(getPortalConnectedRegionAt([0, 0, -150], 'portal-plaza')?.id, 'planet-verdant');
  assert.equal(getPortalConnectedRegion('planet-verdant')?.title, 'Verdant Reach');
  assert.equal(isPortalConnectedWorldLocation('sky-platforms'), true);
  assert.equal(isPortalConnectedWorldLocation('sky-islands-survival'), false);
  assert.equal(isPortalConnectedWorldLocation({ id: 'portal-tag' }), false);
});

test('the expanded Starway graph connects all eleven Portal destinations with shortest routes', () => {
  assert.equal(PORTAL_CONNECTED_REGION_LAYOUT.length, 11);
  assert.ok(PORTAL_CONNECTED_TRAVEL_LINKS.length >= 14);
  for (const id of ['planet-aetheris', 'planet-cinderfall', 'planet-meridian', 'planet-lumen']) {
    assert.equal(isPortalConnectedWorldLocation(id), true);
  }
  const route = getPortalConnectedTravelRoute('portal-plaza', 'planet-lumen');
  assert.deepEqual(route.regions, ['portal-plaza', 'planet-cryostation', 'planet-lumen']);
  assert.equal(route.legs, 2);
  assert.ok(route.distance > 450 && route.distance < 500);
  assert.deepEqual(getPortalConnectedTravelRoute('planet-lumen', 'planet-lumen'), {
    regions: ['planet-lumen'], distance: 0, legs: 0
  });
  assert.equal(getPortalConnectedTravelRoute('not-a-place', 'planet-lumen'), null);
});

test('invalid starts, missing regions and unsupported terrain fail safely', () => {
  assert.throws(() => buildAll('not-a-region'), /valid Portal region/);
  const incomplete = PORTAL_CONNECTED_REGION_LAYOUT.slice(1).map((region) => ({ id: region.id, scene: sourceScene(region.id) }));
  assert.throws(() => buildPortalConnectedWorld(incomplete, 'portal-plaza'), /could not load these connected regions/);
  const entries = PORTAL_CONNECTED_REGION_LAYOUT.map((region) => ({ id: region.id, scene: sourceScene(region.id) }));
  entries[0].scene.terrain.enabled = true;
  assert.throws(() => buildPortalConnectedWorld(entries, 'portal-plaza'), /terrain that has not yet been converted/);
});
