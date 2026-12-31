// Shared physical layout for Portal's connected, walkable world.
export const PORTAL_CONNECTED_REGION_LAYOUT = Object.freeze([
  Object.freeze({ id: "portal-plaza", title: "Portal Nexus", x: 0, z: 0, halfExtent: 60, mode: "", roomId: "portal-plaza" }),
  Object.freeze({ id: "portal-first-world", title: "Nexus Training District", x: 0, z: 145, halfExtent: 32, mode: "", roomId: "portal-first-world" }),
  Object.freeze({ id: "planet-vesper", title: "Vesper", x: -150, z: 0, halfExtent: 48, mode: "planet", roomId: "planet-vesper" }),
  Object.freeze({ id: "planet-verdant", title: "Verdant Reach", x: 0, z: -150, halfExtent: 48, mode: "planet", roomId: "planet-verdant" }),
  Object.freeze({ id: "planet-cryostation", title: "Cryostation", x: 150, z: 0, halfExtent: 48, mode: "planet", roomId: "planet-cryostation" }),
  Object.freeze({ id: "sky-platforms", title: "Cloudwalk Park", x: 150, z: -150, halfExtent: 28, mode: "", roomId: "sky-platforms" }),
  Object.freeze({ id: "planet-solara", title: "Solara Dunes", x: 0, z: -300, halfExtent: 48, mode: "planet", roomId: "planet-solara" })
]);

export const PORTAL_CONNECTED_WORLD_ROOM_ID = "portal-connected-world";
export const PORTAL_CONNECTED_WORLD_STREAM_RADIUS = 225;
export const PORTAL_CONNECTED_WORLD_REGION_HYSTERESIS = 24;

const REGION_LINKS = Object.freeze([
  ["portal-plaza", "portal-first-world"],
  ["portal-plaza", "planet-vesper"],
  ["portal-plaza", "planet-verdant"],
  ["portal-plaza", "planet-cryostation"],
  ["planet-verdant", "sky-platforms"],
  ["planet-verdant", "planet-solara"]
]);

const byId = new Map(PORTAL_CONNECTED_REGION_LAYOUT.map((region) => [region.id, region]));
const isSpawn = (entity) => /^Spawn(?:\\s+\\d+)?$/i.test(String(entity?.name || ""));

export function isPortalConnectedWorldLocation(gameOrId) {
  const id = typeof gameOrId === "string" ? gameOrId : gameOrId?.id;
  return byId.has(String(id || ""));
}

export function getPortalConnectedRegion(regionId) {
  return byId.get(String(regionId || "")) || null;
}

function makeEntity(id, name, position, scale, color, material = "smoothplastic", shape = "block") {
  return {
    id,
    active: true,
    name,
    position,
    rotation: [0, 0, 0],
    scale,
    shape,
    color,
    material,
    parentId: 0,
    scriptSource: "",
    _portalRegionId: "portal-infrastructure",
    _portalWorldBaseActive: true,
    _portalWorldSpawn: false
  };
}

function addCauseway(entities, nextId, fromId, toId) {
  const from = byId.get(fromId);
  const to = byId.get(toId);
  if (!from || !to) throw new Error("Portal causeway references an unknown region.");
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const distance = Math.hypot(dx, dz);
  if (!distance) throw new Error("Portal causeway cannot connect a region to itself.");
  const ux = dx / distance;
  const uz = dz / distance;
  const gap = Math.max(8, distance - from.halfExtent - to.halfExtent);
  const length = gap + 1.2;
  const cx = from.x + ux * (from.halfExtent + gap * 0.5);
  const cz = from.z + uz * (from.halfExtent + gap * 0.5);
  const alongX = Math.abs(dx) >= Math.abs(dz);
  const floorScale = alongX ? [length, 0.5, 18] : [18, 0.5, length];
  const railScale = alongX ? [length, 1.3, 0.5] : [0.5, 1.3, length];
  const stripeScale = alongX ? [gap * 0.92, 0.08, 0.38] : [0.38, 0.08, gap * 0.92];
  const offsetX = alongX ? 0 : 8.55;
  const offsetZ = alongX ? 8.55 : 0;
  const label = from.title + " to " + to.title;

  entities.push(makeEntity(nextId(), "Portal Causeway " + label, [cx, -0.25, cz], floorScale, "#1b2b49"));
  entities.push(makeEntity(nextId(), "Portal Causeway Light " + label, [cx, 0.04, cz], stripeScale, "#63d9ef", "neon"));
  entities.push(makeEntity(nextId(), "Portal Causeway Rail " + label, [cx + offsetX, 0.65, cz + offsetZ], railScale, "#526d99", "metal"));
  entities.push(makeEntity(nextId(), "Portal Causeway Rail " + label, [cx - offsetX, 0.65, cz - offsetZ], railScale, "#526d99", "metal"));
  for (const end of [-1, 1]) {
    const x = end < 0 ? from.x + ux * (from.halfExtent - 1) : to.x - ux * (to.halfExtent - 1);
    const z = end < 0 ? from.z + uz * (from.halfExtent - 1) : to.z - uz * (to.halfExtent - 1);
    entities.push(makeEntity(nextId(), "Portal Causeway Beacon " + label, [x, 1.3, z], [1.1, 2.6, 1.1], "#69d8f4", "neon", "cylinder"));
  }
}

export function buildPortalConnectedWorld(regionScenes, startingRegionId) {
  const entries = Array.isArray(regionScenes) ? regionScenes : [];
  const supplied = new Map(entries.filter((entry) => entry?.id && entry?.scene).map((entry) => [entry.id, entry]));
  const start = byId.get(String(startingRegionId || ""));
  if (!start) throw new Error("Choose a valid Portal region before building the connected world.");

  const missing = PORTAL_CONNECTED_REGION_LAYOUT.filter((region) => !supplied.has(region.id));
  if (missing.length) {
    throw new Error("Portal could not load these connected regions: " + missing.map((region) => region.title).join(", "));
  }

  let nextEntityId = 1_000_000;
  const nextId = () => nextEntityId++;
  const entities = [];
  const entitiesByRegion = new Map();
  const spawnByRegion = new Map();

  for (const region of PORTAL_CONNECTED_REGION_LAYOUT) {
    const entry = supplied.get(region.id);
    const source = entry.scene;
    if (!Array.isArray(source.entities)) throw new Error("The " + region.title + " scene has no valid object list.");
    if (source.terrain?.enabled) {
      throw new Error("The " + region.title + " region uses terrain that has not yet been converted to connected-world terrain.");
    }
    const group = [];
    const sourceSpawn = source.entities.find((entity) => entity?.active !== false && isSpawn(entity));
    const spawnLocal = sourceSpawn?.position || [0, 0, 8];
    const spawn = {
      position: [Number(spawnLocal[0]) + region.x, Number(spawnLocal[1]) || 0, Number(spawnLocal[2]) + region.z],
      yaw: Number(sourceSpawn?.rotation?.[1]) || 0
    };
    spawnByRegion.set(region.id, spawn);

    for (const entity of source.entities) {
      if (!entity || isSpawn(entity)) continue;
      const position = Array.isArray(entity.position) ? [...entity.position] : [0, 0, 0];
      position[0] = Number(position[0]) + region.x;
      position[2] = Number(position[2]) + region.z;
      const copy = {
        ...entity,
        id: nextId(),
        active: entity.active !== false,
        position,
        rotation: Array.isArray(entity.rotation) ? [...entity.rotation] : [0, 0, 0],
        scale: Array.isArray(entity.scale) ? [...entity.scale] : [1, 1, 1],
        parentId: 0,
        _portalRegionId: region.id,
        _portalWorldBaseActive: entity.active !== false,
        _portalWorldSpawn: false
      };
      entities.push(copy);
      group.push(copy);
    }

    const spawnEntity = makeEntity(nextId(), "Spawn", spawn.position, [1, 1, 1], "#a78bfa", "neon", "sphere");
    spawnEntity.active = region.id === start.id;
    spawnEntity.rotation[1] = spawn.yaw;
    spawnEntity._portalRegionId = region.id;
    spawnEntity._portalWorldSpawn = true;
    entities.push(spawnEntity);
    group.push(spawnEntity);
    entitiesByRegion.set(region.id, group);
  }

  const linksStart = entities.length;
  for (const [fromId, toId] of REGION_LINKS) addCauseway(entities, nextId, fromId, toId);
  const sceneStart = supplied.get(start.id).scene;
  const scene = {
    version: 4,
    entities,
    terrain: { ...(sceneStart.terrain || {}), enabled: false },
    folders: []
  };
  scene.portalConnectedWorld = {
    activeRegionId: start.id,
    regions: PORTAL_CONNECTED_REGION_LAYOUT,
    entitiesByRegion,
    spawnByRegion,
    infrastructure: entities.slice(linksStart),
    createdEntityCount: entities.length
  };
  updatePortalConnectedWorldStreaming(scene, spawnByRegion.get(start.id).position, start.id);
  return scene;
}

export function getPortalConnectedWorldSpawn(scene, regionId) {
  const spawn = scene?.portalConnectedWorld?.spawnByRegion?.get(String(regionId || ""));
  return spawn ? { position: [...spawn.position], yaw: spawn.yaw } : null;
}

export function getPortalConnectedRegionAt(position, currentRegionId = "") {
  if (!Array.isArray(position) || position.length < 3 || !position.every((value) => Number.isFinite(Number(value)))) return getPortalConnectedRegion(currentRegionId);
  let nearest = null;
  let nearestDistance = Infinity;
  for (const region of PORTAL_CONNECTED_REGION_LAYOUT) {
    const distance = Math.hypot(Number(position[0]) - region.x, Number(position[2]) - region.z);
    if (distance < nearestDistance) {
      nearest = region;
      nearestDistance = distance;
    }
  }
  const current = getPortalConnectedRegion(currentRegionId);
  if (current) {
    const currentDistance = Math.hypot(Number(position[0]) - current.x, Number(position[2]) - current.z);
    if (currentDistance <= nearestDistance + PORTAL_CONNECTED_WORLD_REGION_HYSTERESIS) return current;
  }
  return nearest;
}

export function updatePortalConnectedWorldStreaming(scene, position, activeRegionId = "") {
  const runtime = scene?.portalConnectedWorld;
  if (!runtime) return false;
  const activeId = String(activeRegionId || runtime.activeRegionId || "");
  runtime.activeRegionId = byId.has(activeId) ? activeId : runtime.activeRegionId;
  const x = Number(position?.[0]) || 0;
  const z = Number(position?.[2]) || 0;
  for (const region of PORTAL_CONNECTED_REGION_LAYOUT) {
    const distance = Math.hypot(x - region.x, z - region.z);
    const nearby = distance <= PORTAL_CONNECTED_WORLD_STREAM_RADIUS || region.id === runtime.activeRegionId;
    for (const entity of runtime.entitiesByRegion.get(region.id) || []) {
      entity.active = Boolean(entity._portalWorldBaseActive && (entity._portalWorldSpawn
        ? region.id === runtime.activeRegionId
        : nearby));
    }
  }
  for (const entity of runtime.infrastructure) entity.active = true;
  return true;
}
