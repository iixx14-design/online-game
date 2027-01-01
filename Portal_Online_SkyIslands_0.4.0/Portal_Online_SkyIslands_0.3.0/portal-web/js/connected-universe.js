// Shared physical layout for Portal's connected, walkable world.
export const PORTAL_CONNECTED_REGION_LAYOUT = Object.freeze([
  Object.freeze({ id: "portal-plaza", title: "Portal Nexus", x: 0, z: 0, halfExtent: 60, mode: "", roomId: "portal-plaza" }),
  Object.freeze({ id: "portal-first-world", title: "Nexus Training District", x: 0, z: 145, halfExtent: 32, mode: "", roomId: "portal-first-world" }),
  Object.freeze({ id: "planet-vesper", title: "Vesper", x: -150, z: 0, halfExtent: 48, mode: "planet", roomId: "planet-vesper" }),
  Object.freeze({ id: "planet-verdant", title: "Verdant Reach", x: 0, z: -150, halfExtent: 48, mode: "planet", roomId: "planet-verdant" }),
  Object.freeze({ id: "planet-cryostation", title: "Cryostation", x: 150, z: 0, halfExtent: 48, mode: "planet", roomId: "planet-cryostation" }),
  Object.freeze({ id: "sky-platforms", title: "Cloudwalk Park", x: 150, z: -150, halfExtent: 28, mode: "", roomId: "sky-platforms" }),
  Object.freeze({ id: "planet-solara", title: "Solara Dunes", x: 0, z: -300, halfExtent: 48, mode: "planet", roomId: "planet-solara" }),
  Object.freeze({ id: "planet-aetheris", title: "Aetheris", x: -300, z: -300, halfExtent: 54, mode: "planet", roomId: "planet-aetheris" }),
  Object.freeze({ id: "planet-cinderfall", title: "Cinderfall", x: -300, z: -150, halfExtent: 50, mode: "planet", roomId: "planet-cinderfall" }),
  Object.freeze({ id: "planet-meridian", title: "Meridian Prime", x: 150, z: -300, halfExtent: 58, mode: "planet", roomId: "planet-meridian" }),
  Object.freeze({ id: "planet-lumen", title: "Lumen Station", x: 300, z: -300, halfExtent: 52, mode: "planet", roomId: "planet-lumen" })
]);

export const PORTAL_CONNECTED_WORLD_ROOM_ID = "portal-connected-world";
export const PORTAL_CONNECTED_WORLD_STREAM_RADIUS = 225;
export const PORTAL_CONNECTED_WORLD_REGION_HYSTERESIS = 24;

// Starway links are the actual walkable/driveable routes between Portal's regions.
// The Atlas uses this same graph to show a sensible multi-leg route.
export const PORTAL_CONNECTED_TRAVEL_LINKS = Object.freeze([
  Object.freeze(["portal-plaza", "portal-first-world"]),
  Object.freeze(["portal-plaza", "planet-vesper"]),
  Object.freeze(["portal-plaza", "planet-verdant"]),
  Object.freeze(["portal-plaza", "planet-cryostation"]),
  Object.freeze(["planet-verdant", "sky-platforms"]),
  Object.freeze(["planet-verdant", "planet-solara"]),
  Object.freeze(["planet-vesper", "planet-cinderfall"]),
  Object.freeze(["planet-cinderfall", "planet-aetheris"]),
  Object.freeze(["planet-aetheris", "planet-solara"]),
  Object.freeze(["sky-platforms", "planet-meridian"]),
  Object.freeze(["planet-cryostation", "planet-meridian"]),
  Object.freeze(["planet-solara", "planet-meridian"]),
  Object.freeze(["planet-meridian", "planet-lumen"]),
  Object.freeze(["planet-cryostation", "planet-lumen"])
]);
const REGION_LINKS = PORTAL_CONNECTED_TRAVEL_LINKS;

const byId = new Map(PORTAL_CONNECTED_REGION_LAYOUT.map((region) => [region.id, region]));
const isSpawn = (entity) => /^Spawn(?:\s+\d+)?$/i.test(String(entity?.name || ""));

export function isPortalConnectedWorldLocation(gameOrId) {
  const id = typeof gameOrId === "string" ? gameOrId : gameOrId?.id;
  return byId.has(String(id || ""));
}

export function getPortalConnectedRegion(regionId) {
  return byId.get(String(regionId || "")) || null;
}

export function getPortalConnectedTravelRoute(fromRegionId, toRegionId) {
  const from = byId.get(String(fromRegionId || ""));
  const to = byId.get(String(toRegionId || ""));
  if (!from || !to) return null;
  if (from.id === to.id) return { regions: [from.id], distance: 0, legs: 0 };

  const distances = new Map(PORTAL_CONNECTED_REGION_LAYOUT.map((region) => [region.id, Infinity]));
  const previous = new Map();
  const remaining = new Set(byId.keys());
  distances.set(from.id, 0);

  while (remaining.size) {
    let currentId = "";
    let currentDistance = Infinity;
    for (const id of remaining) {
      const distance = distances.get(id);
      if (distance < currentDistance) { currentId = id; currentDistance = distance; }
    }
    if (!currentId || !Number.isFinite(currentDistance)) break;
    remaining.delete(currentId);
    if (currentId === to.id) break;
    for (const [a, b] of REGION_LINKS) {
      const nextId = a === currentId ? b : b === currentId ? a : "";
      if (!nextId || !remaining.has(nextId)) continue;
      const aRegion = byId.get(currentId);
      const bRegion = byId.get(nextId);
      const edgeDistance = Math.hypot(bRegion.x - aRegion.x, bRegion.z - aRegion.z);
      const candidate = currentDistance + edgeDistance;
      if (candidate < distances.get(nextId)) {
        distances.set(nextId, candidate);
        previous.set(nextId, currentId);
      }
    }
  }

  if (!Number.isFinite(distances.get(to.id))) return null;
  const regions = [to.id];
  while (regions[0] !== from.id) {
    const parent = previous.get(regions[0]);
    if (!parent) return null;
    regions.unshift(parent);
  }
  return {
    regions,
    distance: Math.round(distances.get(to.id)),
    legs: Math.max(0, regions.length - 1)
  };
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
  if (!from || !to) throw new Error("Portal Starway references an unknown region.");
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const distance = Math.hypot(dx, dz);
  if (!distance) throw new Error("Portal Starway cannot connect a region to itself.");
  const ux = dx / distance;
  const uz = dz / distance;
  const gap = Math.max(8, distance - from.halfExtent - to.halfExtent);
  const length = gap + 1.2;
  const cx = from.x + ux * (from.halfExtent + gap * 0.5);
  const cz = from.z + uz * (from.halfExtent + gap * 0.5);
  const yaw = Math.atan2(-uz, ux);
  const nx = -uz;
  const nz = ux;
  const label = from.title + " to " + to.title;

  const deck = makeEntity(nextId(), "Portal Starway " + label, [cx, -0.25, cz], [length, 0.5, 20], "#182B49", "metal");
  deck.rotation[1] = yaw;
  entities.push(deck);
  const centerLight = makeEntity(nextId(), "Portal Starway Core Light " + label, [cx, 0.04, cz], [Math.max(4, gap * 0.92), 0.08, 0.65], "#63D9EF", "neon");
  centerLight.rotation[1] = yaw;
  entities.push(centerLight);

  for (const side of [-1, 1]) {
    const rail = makeEntity(
      nextId(), "Portal Starway Rail " + label,
      [cx + nx * side * 10, 0.75, cz + nz * side * 10],
      [length, 1.5, 0.55], "#526D99", "metal"
    );
    rail.rotation[1] = yaw;
    entities.push(rail);
  }

  // Repeating runway marks and beacon pylons make each route read as a journey,
  // rather than one long floating slab. They also provide landmarks while driving.
  for (let travelled = 24; travelled < gap - 12; travelled += 28) {
    const t = travelled - gap * 0.5;
    const px = cx + ux * t;
    const pz = cz + uz * t;
    const dash = makeEntity(nextId(), "Portal Starway Runway Mark " + label, [px, 0.075, pz], [1.4, 0.08, 11], "#A6EFFF", "neon");
    dash.rotation[1] = yaw;
    entities.push(dash);
    for (const side of [-1, 1]) {
      entities.push(makeEntity(
        nextId(), "Portal Starway Beacon " + label,
        [px + nx * side * 13, 1.5, pz + nz * side * 13],
        [0.65, 3, 0.65], "#72DFF2", "neon", "cylinder"
      ));
    }
  }

  for (const end of [-1, 1]) {
    const x = end < 0 ? from.x + ux * (from.halfExtent - 2) : to.x - ux * (to.halfExtent - 2);
    const z = end < 0 ? from.z + uz * (from.halfExtent - 2) : to.z - uz * (to.halfExtent - 2);
    for (const side of [-1, 1]) {
      entities.push(makeEntity(
        nextId(), "Portal Starway Gate Pylon " + label,
        [x + nx * side * 10, 5, z + nz * side * 10],
        [1.5, 10, 1.5], "#8C84F5", "neon", "cylinder"
      ));
    }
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

    const sourceVehicleEntities = region.mode === "planet" && !source.entities.some((entity) => entity?.name?.startsWith("Player Vehicle Seat:"))
      ? (supplied.get("planet-vesper")?.scene?.entities || []).filter((entity) =>
          entity?.name?.startsWith("Player Vehicle Seat:") || entity?.name?.startsWith("Vehicle:"))
      : [];
    for (const entity of [...source.entities, ...sourceVehicleEntities]) {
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
