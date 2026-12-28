const RADIUS = 0.35;
const HALF_HEIGHT = 0.9;
const GROUND_Y = HALF_HEIGHT;
const MOVE_SPEED = 5.8;
const JUMP_SPEED = 8.8;
const GRAVITY = 18;
const WORLD_LIMIT = 5000;
const SKIN = 0.002;
const PI = Math.PI;
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const half = (value) => Math.max(0.001, Math.abs(value) * 0.5);
const isSpawnMarker = (name) => /^Spawn(?:\s+\d+)?$/i.test(String(name || ''));
const solid = (e) => e.active && !isSpawnMarker(e.name) && !e.name.startsWith('Player ') && !e.name.startsWith('Vehicle:');

export function createPlayer(scene, spawnIndex = 0) {
  const spawnIndexSafe = Math.max(0, Math.trunc(Number(spawnIndex) || 0));
  const indexedSpawn = scene.entities.find((e) => e.active && e.name.toLowerCase() === `spawn ${spawnIndexSafe + 1}`);
  const spawn = indexedSpawn || scene.entities.find((e) => e.active && e.name === 'Spawn');
  const spawnOffsets = [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2], [2, 2], [-2, 2], [2, -2]];
  const [offsetX, offsetZ] = spawnOffsets[((Math.trunc(spawnIndex) || 0) % spawnOffsets.length + spawnOffsets.length) % spawnOffsets.length];
  const desired = spawn
    ? [spawn.position[0] + offsetX, spawn.position[1] + HALF_HEIGHT, spawn.position[2] + offsetZ]
    : [offsetX, GROUND_Y, 5 + offsetZ];
  const state = { position: [...desired], velocity: [0, 0, 0], yaw: spawn?.rotation?.[1] || 0, facingYaw: spawn?.rotation?.[1] || 0, pitch: 0.02, grounded: true, walkPhase: 0, jumpLatch: false };
  if (overlaps(scene, state.position)) {
    let found = false;
    for (let ring = 1; ring <= 8 && !found; ring++) {
      for (let step = 0; step < 16; step++) {
        const a = step * 2 * PI / 16;
        const candidate = [desired[0] + Math.cos(a) * ring * 1.25, GROUND_Y, desired[2] + Math.sin(a) * ring * 1.25];
        if (!overlaps(scene, candidate)) { state.position = candidate; found = true; break; }
      }
    }
  }
  return state;
}

export function restorePlayerLocation(scene, player, location) {
  if (!player || !scene || !Array.isArray(location?.position) || location.position.length !== 3
    || !location.position.every((value) => Number.isFinite(Number(value)))) return player;
  const position = location.position.map(Number);
  if (Math.abs(position[0]) > WORLD_LIMIT || Math.abs(position[2]) > WORLD_LIMIT
    || position[1] < -100 || position[1] > WORLD_LIMIT) return player;
  const restored = {
    ...player,
    position,
    velocity: [0, 0, 0],
    yaw: Number.isFinite(Number(location.yaw)) ? Number(location.yaw) : player.yaw,
    facingYaw: Number.isFinite(Number(location.facingYaw)) ? Number(location.facingYaw) : player.facingYaw,
    grounded: false,
    flying: false,
    jumpLatch: false
  };
  if (overlaps(scene, restored.position)) return player;
  restored.grounded = Math.abs(restored.position[1] - GROUND_Y) < 0.15;
  return restored;
}

function overlaps(scene, p) {
  for (const e of scene.entities) {
    if (!solid(e)) continue;
    const d = e.position, s = e.scale;
    if (Math.abs(p[0] - d[0]) < RADIUS + half(s[0]) - 1e-8
      && Math.abs(p[1] - d[1]) < HALF_HEIGHT + half(s[1]) - 1e-8
      && Math.abs(p[2] - d[2]) < RADIUS + half(s[2]) - 1e-8) return true;
  }
  return false;
}

function groundAt(scene, x, z) {
  const t = scene.terrain;
  if (!t?.enabled) return -Infinity;
  const gx = x / t.cellSize + (t.width - 1) * 0.5;
  const gz = z / t.cellSize + (t.depth - 1) * 0.5;
  const x0 = Math.floor(gx), z0 = Math.floor(gz);
  const tx = gx - x0, tz = gz - z0;
  const at = (ix, iz) => (ix < 0 || iz < 0 || ix >= t.width || iz >= t.depth) ? 0 : t.heights[iz * t.width + ix] ?? 0;
  const a = at(x0, z0) * (1 - tx) + at(x0 + 1, z0) * tx;
  const b = at(x0, z0 + 1) * (1 - tx) + at(x0 + 1, z0 + 1) * tx;
  return a * (1 - tz) + b * tz;
}

function recover(scene, state) {
  if (!overlaps(scene, state.position)) return;
  const origin = [...state.position];
  let found = false;
  for (let ring = 1; ring <= 16 && !found; ring++) {
    for (let spoke = 0; spoke < 24; spoke++) {
      const a = spoke * 2 * PI / 24;
      const c = [origin[0] + Math.cos(a) * ring * 0.25, origin[1], origin[2] + Math.sin(a) * ring * 0.25];
      if (!overlaps(scene, c)) { state.position = c; found = true; break; }
    }
  }
  for (let lift = 1; lift <= 12 && !found; lift++) {
    const c = [origin[0], origin[1] + lift * 0.25, origin[2]];
    if (!overlaps(scene, c)) { state.position = c; found = true; }
  }
  if (!found) {
    const spawn = scene.entities.find((e) => e.active && e.name === 'Spawn');
    state.position = spawn ? [spawn.position[0], spawn.position[1] + HALF_HEIGHT + 0.1, spawn.position[2]] : [0, GROUND_Y, 5];
  }
  state.velocity = [0, 0, 0];
  state.grounded = state.position[1] <= GROUND_Y + 1e-4;
}

export function stepPlayer(scene, old, input, deltaSeconds) {
  const s = { ...old, position: [...old.position], velocity: [...old.velocity] };
  const dt = clamp(Number(deltaSeconds) || 0, 0, 0.05);
  if (dt <= 0) return s;
  recover(scene, s);
  s.yaw += clamp(input.lookX || 0, -2000, 2000) * 0.020;
  s.pitch = clamp(s.pitch - clamp(input.lookY || 0, -2000, 2000) * 0.015, -0.75, 1.15);
  while (s.yaw > PI) s.yaw -= PI * 2;
  while (s.yaw < -PI) s.yaw += PI * 2;

  let mx = clamp(input.moveX || 0, -1, 1), mz = clamp(input.moveZ || 0, -1, 1);
  const magnitude = Math.hypot(mx, mz);
  if (magnitude > 1) { mx /= magnitude; mz /= magnitude; }
  const sy = Math.sin(s.yaw), cy = Math.cos(s.yaw);
  // Movement is always relative to the camera's horizontal facing direction.
  const worldX = mx * cy + mz * sy;
  const worldZ = mx * sy - mz * cy;
  const speed = MOVE_SPEED * Math.max(1, Math.min(1.8, Number(input.speedMultiplier) || 1));
  const totalX = worldX * speed * dt;
  const totalZ = worldZ * speed * dt;
  if (magnitude > 0.05) {
    const desiredFacing = Math.atan2(worldX, worldZ);
    const turn = Math.atan2(Math.sin(desiredFacing - s.facingYaw), Math.cos(desiredFacing - s.facingYaw));
    s.facingYaw += turn * (1 - Math.exp(-14 * dt));
  }
  if (input.jump && s.grounded && !s.jumpLatch) { s.velocity[1] = JUMP_SPEED; s.grounded = false; }
  s.jumpLatch = Boolean(input.jump);
  const maxTravel = Math.max(Math.abs(totalX), Math.abs(totalZ), Math.abs(s.velocity[1] * dt) + 0.5 * GRAVITY * dt * dt);
  const steps = clamp(Math.ceil(maxTravel / 0.16), 1, 16);
  const sub = dt / steps;

  for (let step = 0; step < steps; step++) {
    for (const alongX of [true, false]) {
      const amount = (alongX ? totalX : totalZ) / steps;
      if (Math.abs(amount) < 1e-12) continue;
      const axis = alongX ? 0 : 2, otherAxis = alongX ? 2 : 0;
      const current = s.position[axis], other = s.position[otherAxis];
      let candidate = current + amount;
      for (const e of scene.entities) {
        if (!solid(e)) continue;
        const h = e.scale.map(half);
        const verticalOverlap = Math.abs(s.position[1] - e.position[1]) < HALF_HEIGHT + h[1] - 1e-8;
        const otherOverlap = Math.abs(other - e.position[otherAxis]) < RADIUS + h[otherAxis] - 1e-8;
        if (!verticalOverlap || !otherOverlap) continue;
        const extent = RADIUS + h[axis], center = e.position[axis];
        const minFace = center - extent, maxFace = center + extent;
        const inside = current > minFace && current < maxFace;
        const candidateInside = candidate > minFace && candidate < maxFace;
        if (inside) candidate = amount > 0 ? maxFace + SKIN : minFace - SKIN;
        else if (candidateInside || (amount > 0 && current <= minFace && candidate >= minFace) || (amount < 0 && current >= maxFace && candidate <= maxFace)) {
          candidate = amount > 0 ? minFace - SKIN : maxFace + SKIN;
        }
      }
      s.position[axis] = candidate;
    }
    if (input.fly) {
      const vertical = clamp(Number(input.flyVertical) || 0, -1, 1);
      s.position[1] = clamp(s.position[1] + vertical * MOVE_SPEED * 1.6 * sub, -WORLD_LIMIT / 2, WORLD_LIMIT / 2);
      s.velocity[1] = 0;
      s.grounded = false;
      s.flying = true;
    } else {
      s.flying = false;
      s.velocity[1] -= GRAVITY * sub;
      const previousY = s.position[1];
      const candidateY = previousY + s.velocity[1] * sub;
      let resolvedY = candidateY, landed = false;
      for (const e of scene.entities) {
        if (!solid(e)) continue;
        const h = e.scale.map(half);
        if (Math.abs(s.position[0] - e.position[0]) >= RADIUS + h[0] - 1e-8
          || Math.abs(s.position[2] - e.position[2]) >= RADIUS + h[2] - 1e-8) continue;
        const top = e.position[1] + h[1], bottom = e.position[1] - h[1];
        const previousFeet = previousY - HALF_HEIGHT, candidateFeet = candidateY - HALF_HEIGHT;
        const previousHead = previousY + HALF_HEIGHT, candidateHead = candidateY + HALF_HEIGHT;
        if (s.velocity[1] <= 0 && previousFeet >= top - SKIN && candidateFeet <= top) {
          resolvedY = Math.max(resolvedY, top + HALF_HEIGHT + SKIN); landed = true;
        } else if (s.velocity[1] > 0 && previousHead <= bottom + SKIN && candidateHead >= bottom) {
          resolvedY = Math.min(resolvedY, bottom - HALF_HEIGHT - SKIN); s.velocity[1] = 0;
        }
      }
      const ground = groundAt(scene, s.position[0], s.position[2]);
      if (candidateY - HALF_HEIGHT <= ground && s.velocity[1] <= 0) {
        resolvedY = Math.max(resolvedY, ground + HALF_HEIGHT); landed = true;
      }
      s.position[1] = resolvedY;
      if (landed) { s.velocity[1] = 0; s.grounded = true; }
      else s.grounded = false;
    }
  }
  // Keep falling players below the arena long enough for the multiplayer server
  // to register an elimination. Only recover from invalid numeric state here.
  if (!s.position.every(Number.isFinite) || s.position[1] < -100) {
    const spawn = scene.entities.find((e) => e.active && e.name === 'Spawn');
    s.position = spawn ? [spawn.position[0], spawn.position[1] + HALF_HEIGHT, spawn.position[2]] : [0, GROUND_Y, 5];
    s.velocity = [0, 0, 0]; s.grounded = true;
  }
  const moving = Math.hypot(mx, mz);
  if (moving > 0.05) s.walkPhase = (s.walkPhase || 0) + dt * 9;
  return s;
}

export function playerConstants() { return { radius: RADIUS, halfHeight: HALF_HEIGHT, moveSpeed: MOVE_SPEED, jumpSpeed: JUMP_SPEED, gravity: GRAVITY }; }
