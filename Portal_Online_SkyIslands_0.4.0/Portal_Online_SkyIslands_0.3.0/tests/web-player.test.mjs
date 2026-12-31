import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseScene, makeDemoScene, formatBytesBalance } from '../portal-web/js/scene.js';
import { createPlayer, stepPlayer } from '../portal-web/js/player-runtime.js';
import { PortalRenderer, transformPortalPoint, restorePortalRoadCarBaseColorMaps } from '../portal-web/js/renderer.js';
import {
  addRecentlyPlayedGame, getFavoriteGames, getRecentlyPlayedGames,
  loadGameLibrary, saveGameLibrary, toggleFavoriteGame
} from '../portal-web/js/game-library.js';

const demo = makeDemoScene();
const baseScene = (extra = '') => parseScene(`CODEPILOT_SCENE 2
${extra.trim() ? 3 : 2}
1 1 "Spawn" 0 0 0 0 0 0 1 1 1
2 1 "Baseplate" 0 -0.5 0 0 0 0 64 1 64
${extra}TERRAIN 0 17 17 2
${Array.from({ length: 17 }, () => Array(17).fill('0').join(' ')).join('\n')}
`);

test('loads the sample Portal scene with its objects and terrain block', async () => {
  const text = await readFile(new URL('../portal-web/games/first-world.cpworld', import.meta.url), 'utf8');
  const scene = parseScene(text);
  assert.equal(scene.entities.length, 8);
  assert.equal(scene.entities[0].name, 'Spawn');
  assert.equal(scene.terrain.width, 17);
  assert.equal(scene.terrain.enabled, false);
});

test('rejects invalid scene headers and truncated transforms', () => {
  assert.throws(() => parseScene('NOT_A_SCENE'), /not a Portal-compatible/);
  assert.throws(() => parseScene('CODEPILOT_SCENE 2\n1\n1 1 "Broken" 0'), /Scene ended/);
});

test('parses quoted object names with spaces and escaped quotes', () => {
  const scene = parseScene('CODEPILOT_SCENE 1\n1\n1 1 "A \\\"quoted\\\" part" 0 0 0 0 0 0 1 1 1');
  assert.equal(scene.entities[0].name, 'A "quoted" part');
});

test('player moves forward and lands after jumping', () => {
  const scene = baseScene();
  let player = createPlayer(scene);
  const startZ = player.position[2];
  for (let i = 0; i < 20; i++) player = stepPlayer(scene, player, { moveZ: 1 }, 1 / 60);
  assert.ok(player.position[2] < startZ - 0.5, 'forward input should move toward negative Z');
  player = stepPlayer(scene, player, { jump: true }, 1 / 60);
  assert.ok(player.position[1] > 0.9, 'jump should lift the player');
  for (let i = 0; i < 100; i++) player = stepPlayer(scene, player, {}, 1 / 60);
  assert.equal(player.grounded, true);
  assert.ok(Math.abs(player.position[1] - 0.9) < 0.02);
});


test('camera-relative movement follows the rotated camera direction', () => {
  const scene = baseScene();
  let player = createPlayer(scene);
  player = { ...player, yaw: Math.PI / 2, facingYaw: 0 };
  const start = [...player.position];
  for (let i = 0; i < 30; i++) player = stepPlayer(scene, player, { moveZ: 1 }, 1 / 60);
  assert.ok(player.position[0] > start[0] + 1, 'forward should move along the camera direction after orbiting');
  assert.ok(Math.abs(player.position[2] - start[2]) < 0.2, 'forward should not keep moving along the old world axis');
  assert.ok(Math.abs(player.facingYaw - Math.PI / 2) < 0.2, 'avatar should turn to face its travel direction');
});

test('portal camera transform maps a view through its linked endpoint with a half-turn', () => {
  const mapped=transformPortalPoint([12,4,8],{x:10,y:2,z:5,yaw:0},{x:-4,y:3,z:8,yaw:0});
  assert.ok(Math.abs(mapped[0]+6)<1e-9);
  assert.ok(Math.abs(mapped[1]-5)<1e-9);
  assert.ok(Math.abs(mapped[2]-5)<1e-9);
});

test('Portal Tag surfaces carry paired endpoints and use texture-backed world views', async () => {
  const app=await readFile(new URL('../portal-web/js/app.js',import.meta.url),'utf8');
  const renderer=await readFile(new URL('../portal-web/js/renderer.js',import.meta.url),'utf8');
  assert.match(app,/portalId:String\(playerId\)\+':'\+color/);
  assert.match(app,/portalTarget:destination\?/);
  assert.match(renderer,/framebufferTexture2D/);
  assert.match(renderer,/renderScenePass\(/);
  assert.match(renderer,/drawPortalSurface\(/);
});

test('remote avatar animation measures movement from a stable position snapshot', () => {
  const renderer = Object.create(PortalRenderer.prototype);
  renderer.avatarMotion = new Map();
  const smoothedPosition = [0, 0.9, 0];
  const player = { position: smoothedPosition, grounded: true };
  renderer.avatarMotionFor('remote:friend', player, 1 / 60);

  smoothedPosition[0] = 0.5;
  const motion = renderer.avatarMotionFor('remote:friend', player, 1 / 60);
  assert.ok(motion.walk > 0, 'moving remote avatar should enter its walk animation');
  assert.deepEqual(motion.position, [0.5, 0.9, 0]);
});

test('a scene without terrain has no invisible world-wide floor', () => {
  const scene = parseScene(`CODEPILOT_SCENE 2\n1\n1 1 "Spawn" 0 0 0 0 0 0 1 1 1\nTERRAIN 0 17 17 2\n${Array.from({ length: 17 }, () => Array(17).fill('0').join(' ')).join('\n')}\n`);
  let player = createPlayer(scene);
  for (let i = 0; i < 90; i++) player = stepPlayer(scene, player, {}, 1 / 60);
  assert.ok(player.position[1] < -12, `player should fall below the multiplayer elimination height, got y=${player.position[1]}`);
});

test('Sky Islands Survival has reachable stepping stones between the outer and core islands', async () => {
  const text = await readFile(new URL('../portal-web/games/sky-islands-survival.cpworld', import.meta.url), 'utf8');
  const scene = parseScene(text);
  const bridges = scene.entities.filter((entity) => entity.name.startsWith('Cloud Bridge'));
  assert.equal(bridges.length, 4);
  assert.ok(bridges.every((bridge) => Math.max(bridge.scale[0], bridge.scale[2]) >= 6));
});


test('the west island spawn can jump onto its first cloud stepping stone', async () => {
  const text = await readFile(new URL('../portal-web/games/sky-islands-survival.cpworld', import.meta.url), 'utf8');
  const scene = parseScene(text);
  let player = createPlayer(scene, 0);
  for (let i = 0; i < 60; i++) player = stepPlayer(scene, player, { moveZ: 1 }, 1 / 60);
  assert.ok(player.position[0] < -12.2, 'player should reach the west island edge');
  player = stepPlayer(scene, player, { moveZ: 1, jump: true }, 1 / 60);
  for (let i = 0; i < 75; i++) player = stepPlayer(scene, player, { moveZ: 1 }, 1 / 60);
  assert.ok(player.position[0] > -10.7, `player should cross onto the cloud step, got x=${player.position[0]}`);
  assert.ok(player.position[1] > 0.7, 'player should be standing on or above the raised bridge step');
});

test('wall collision prevents moving through a solid block', () => {
  const scene = baseScene('3 1 "Wall" 0 2 -5 0 0 0 6 4 1\n');
  let player = createPlayer(scene);
  for (let i = 0; i < 120; i++) player = stepPlayer(scene, player, { moveZ: 1 }, 1 / 60);
  assert.ok(player.position[2] > -4.2, `player should stop before wall, got z=${player.position[2]}`);
});

test('spawning inside geometry recovers to a free nearby position', () => {
  const scene = baseScene('3 1 "Spawn blocker" 0 0.9 0 0 0 0 3 3 3\n');
  const player = createPlayer(scene);
  assert.ok(Math.hypot(player.position[0], player.position[2]) > 0.1, 'spawn recovery should move away from the blocking object');
});

test('Byte denominations switch only at the specified wallet thresholds', () => {
  assert.equal(formatBytesBalance(999), '999 B');
  assert.equal(formatBytesBalance(1000), '1 kB');
  assert.equal(formatBytesBalance(25000), '25 kB');
  assert.equal(formatBytesBalance(1000000), '1 MB');
  assert.equal(formatBytesBalance(1000000000), '1 GB');
  assert.equal(formatBytesBalance(1000000000000), '1 TB');
});

test('friend room players receive separate spawn slots', () => {
  const scene = baseScene();
  const first = createPlayer(scene, 0);
  const second = createPlayer(scene, 1);
  assert.ok(Math.abs(second.position[0] - first.position[0]) >= 1.9, 'the second player should not spawn directly on top of the host');
});

test('Sky Islands Survival scene has four indexed spawn markers and cache pickups', async () => {
  const text = await readFile(new URL('../portal-web/games/sky-islands-survival.cpworld', import.meta.url), 'utf8');
  const scene = parseScene(text);
  assert.equal(scene.entities.filter((entity) => /^Spawn [1-4]$/.test(entity.name)).length, 4);
  assert.equal(scene.entities.filter((entity) => entity.name.startsWith('Treasure Cache')).length, 4);
  assert.ok(scene.entities.some((entity) => entity.name === 'Core Island'));
  const secondPlayer = createPlayer(scene, 1);
  assert.ok(secondPlayer.position[0] > 15, 'second player should start on the east island');
  assert.ok(secondPlayer.yaw < -1, 'east island spawn should face toward the middle');
});

test('Sky Islands catalog entry points to its scene and declares the game mode', async () => {
  const catalog = JSON.parse(await readFile(new URL('../portal-web/games/catalog.json', import.meta.url), 'utf8'));
  const game = catalog.games.find((entry) => entry.id === 'sky-islands-survival');
  assert.ok(game);
  assert.equal(game.mode, 'sky-islands');
  assert.equal(game.scene, './games/sky-islands-survival.cpworld');
});

test('Render Portal Player exposes browser account registration and sign-in', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');

  assert.match(html, /id="accountModal"/);
  assert.match(html, /id="accountForm"/);
  assert.match(html, /id="accountUsername"/);
  assert.match(app, /fetch\(registering \? '\/api\/accounts\/register' : '\/api\/accounts\/login'/);
  assert.match(app, /fetch\('\/api\/accounts\/me'/);
  assert.match(app, /fetch\('\/api\/accounts\/logout'/);
  assert.match(app, /localStorage\.setItem\(ACCOUNT_TOKEN_KEY/);
  assert.match(css, /\.account-card/);
  assert.match(css, /\.account-status\.error/);
});

test('Render Portal Player keeps its touch controls and mobile account layout', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');

  assert.match(html, /id="touchControls"/);
  assert.match(html, /id="joystickZone"/);
  assert.match(html, /id="jumpButton"/);
  assert.match(html, /class="mobile-nav"/);
  assert.match(css, /@media \(max-width: 640px\)/);
  assert.match(css, /\.account-modal/);
  assert.match(css, /\.touch-controls \{ display:block;/);
  assert.match(css, /env\(safe-area-inset-bottom\)/);
});

test('Portal PWA cache is versioned for the account and mobile player update', async () => {
  const sw = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');
  assert.match(sw, /portal-online-play-1\.4\.5/);
  assert.match(sw, /portal-online-play-1\.1\.4/);
});


test('Portal character creator exposes separate starter slots and account-backed profile saving', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const creator = await readFile(new URL('../portal-web/js/avatar-creator.js', import.meta.url), 'utf8');
  const accounts = await readFile(new URL('../server/accounts.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server/server.js', import.meta.url), 'utf8');
  const hub = await readFile(new URL('../server/room-hub.js', import.meta.url), 'utf8');
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');

  assert.match(html, /id="avatarView"/);
  assert.match(html, /id="editCharacterButton"/);
  for (const slot of ['face', 'hair', 'torso', 'pants', 'accessory']) {
    assert.match(creator, new RegExp(slot));
  }
  assert.match(creator, /fetch\('\/api\/avatars\/me'/);
  assert.match(creator, /method: 'PUT'/);
  assert.match(accounts, /CREATE TABLE IF NOT EXISTS portal_avatars/);
  assert.match(accounts, /pathname === '\/api\/avatars\/me'/);
  assert.match(accounts, /item\.unlockedByDefault/);
  assert.match(server, /pathname\.startsWith\('\/api\/avatars\/'\)/);
  assert.match(app, /avatar: avatarSelections/);
  assert.match(hub, /avatar: safeAvatar\(value\.avatar\)/);
  assert.match(renderer, /player\.avatar/);
});

test('avatar creator and controls include compact mobile layouts', async () => {
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  assert.match(css, /\.avatar-modal/);
  assert.match(css, /\.avatar-builder-layout \{ grid-template-columns:1fr;/);
  assert.match(css, /\.avatar-slot-tabs/);
});

test('Portal item options create a real visual thumbnail for every clothing and face item', async () => {
  const creator = await readFile(new URL('../portal-web/js/avatar-creator.js', import.meta.url), 'utf8');
  assert.match(creator, /function itemArtwork\(item\)/);
  assert.match(creator, /createElementNS\(SVG_NS/);
  assert.match(creator, /button\.append\(itemArtwork\(item\)\)/);
  assert.match(creator, /Preview only/);
  assert.match(creator, /function isSaveable\(\)/);
  assert.match(creator, /button\.disabled = busy/);
});

test('Portal keeps CC0 avatar models cached across app updates and server restarts', async () => {
  const worker = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server/server.js', import.meta.url), 'utf8');
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');

  assert.match(worker, /const AVATAR_CACHE_NAME = 'portal-avatar-models-v1'/);
  assert.match(worker, /url\.pathname\.startsWith\('\/api\/universe\/avatars\/'\)/);
  assert.ok(worker.includes('cache.put(request, response.clone())'));
  assert.ok(worker.includes('key !== AVATAR_CACHE_NAME'));
  assert.ok(server.includes('for (let attempt = 0; attempt < 3; attempt++)'));
  assert.ok(server.includes("'cache-control': 'public, max-age=31536000, immutable'"));
  const avatarHandler = server.slice(server.indexOf('async function servePortalAvatarAsset'), server.indexOf('const portalVehicleModelCache'));
  assert.ok(!avatarHandler.includes('expiresAt'));
  assert.ok(renderer.includes('/api/universe/avatars/man-base?v=1'));
  assert.ok(renderer.includes('/api/universe/avatars/woman-base?v=1'));
});

test('Portal loads textured human avatars and never retargets a foreign idle pose', async () => {
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server/server.js', import.meta.url), 'utf8');
  const threeEntry = await readFile(new URL('../scripts/portal-three-entry.js', import.meta.url), 'utf8');
  const assetNotes = await readFile(new URL('../portal-web/CC0-AVATAR-ASSETS.md', import.meta.url), 'utf8');

  assert.ok(server.includes("const PORTAL_AVATAR_ASSET_URLS = Object.freeze({"));
  assert.ok(server.includes("'man-base': 'https://grab3d.com/dl/man-base-character-rigged/man-base-character-rigged.glb'"));
  assert.ok(server.includes("'woman-base': 'https://grab3d.com/dl/woman-base-character-rigged/woman-base-character-rigged.glb'"));
  assert.ok(server.includes("'movement-donor': 'https://grab3d.com/dl/cozy-villager-doctor-rigged/cozy-villager-doctor-rigged.glb'"));
  assert.ok(server.includes("'baseball-cap': 'https://www.innerscene.com/api/library/baseball-cap-plain-72dd756d/download'"));
  assert.ok(server.includes("headphones: 'https://www.innerscene.com/api/library/travel-fold-on-ear-headphones-93b9fe55/download'"));
  assert.ok(server.includes("if (pathname.startsWith('/api/universe/avatars/')) return servePortalAvatarAsset(req, res, pathname);"));
  assert.ok(server.includes('requiresRigAndClips && (glbInfo.skinCount < 1 || glbInfo.animationCount < 1)'));
  assert.ok(server.includes('isCharacter && glbInfo.embeddedImageCount < 1'));

  assert.ok(threeEntry.includes('three/addons/utils/SkeletonUtils.js'));
  assert.ok(threeEntry.includes('cloneSkinnedModel'));
  assert.ok(threeEntry.includes('retargetClip'));
  assert.ok(renderer.includes('this.cloneSkinnedModel = portalThree.cloneSkinnedModel'));
  assert.ok(renderer.includes('this.retargetAvatarClip = portalThree.retargetClip'));
  assert.ok(renderer.includes('this.loadPortalAvatarModels(avatarLoader, THREE, portalThree)'));
  assert.ok(renderer.includes('restorePortalRoadCarBaseColorMaps(gltf, THREE)'));
  assert.ok(renderer.includes('textureStats.baseColorTextureCount'));
  assert.ok(renderer.includes('const mixer = new THREE.AnimationMixer(model)'));
  assert.ok(renderer.includes('const walkClip = findClip(/walk/)'));
  assert.ok(renderer.includes('const jumpClip = findClip(/jump/)'));
  assert.ok(renderer.includes('const waveClip = findClip(/wave/)'));
  assert.ok(renderer.includes('retargetNativeAvatarClips(targetTemplate, donorTemplate)'));
  assert.ok(renderer.includes("{ key: 'jump', pattern: /jump/i }"));
  assert.ok(renderer.includes("{ key: 'wave', pattern: /wave/i }"));
  assert.ok(!renderer.includes("{ key: 'idle', pattern: /idle|stand|breath/i }"));
  assert.ok(renderer.includes('template.animations = [...template.animations, ...retargeted]'));
  assert.ok(renderer.includes('never replace its neutral bind-pose idle'));
  assert.ok(renderer.includes('this.nativeAvatarAnimationDonor = prepared'));
  assert.ok(renderer.includes("'accessory-cap': 'cap'"));
  assert.ok(renderer.includes("'accessory-headphones': 'headphones'"));
  assert.ok(renderer.includes('this.nativeAvatarMaxVisible = 4'));
  assert.ok(renderer.includes('renderNativeAvatarPreview(avatar, yaw, width, height)'));
  assert.ok(!renderer.includes('avatarUsesLegacyParts'));
  assert.ok(renderer.includes('Saved face, hair, clothing and custom-item IDs must not force players'));
  assert.ok(assetNotes.includes('CC0'));
  assert.ok(assetNotes.includes('animation donor only'));
});

test('Portal game menu offers a one-shot wave emote and relays only the safe animation name', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const hub = await readFile(new URL('../server/room-hub.js', import.meta.url), 'utf8');
  assert.match(html, /id="waveEmoteButton"/);
  assert.match(app, /currentPlayer\.emote = 'wave'/);
  assert.match(app, /emote: currentPlayer\.emote === 'wave' \? 'wave' : ''/);
  assert.match(hub, /emote: value\.emote === 'wave' \? 'wave' : ''/);
});

test('Portal Tag is locked to first-person, while every other game can zoom from third-person into first-person', async () => {
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  assert.ok(renderer.includes('const forcedFirstPerson = options.firstPerson === true || this.forceFirstPerson;'));
  assert.ok(renderer.includes('const firstPerson = forcedFirstPerson || this.cameraDistance <= FIRST_PERSON_ZOOM_DISTANCE;'));
  assert.ok(renderer.includes('const MIN_CAMERA_DISTANCE = 0.55;'));
  assert.ok(renderer.includes('const FIRST_PERSON_ZOOM_DISTANCE = 0.9;'));
  assert.ok(renderer.includes('showLocalAvatar:!firstPerson'));
  assert.ok(renderer.includes('if(firstPerson){'));
  assert.ok(renderer.includes('if (!forcedFirstPerson) {'));
  assert.ok(renderer.includes('if (this.forceFirstPerson) {'));
  assert.ok(renderer.includes('setCameraMode(firstPerson)'));
  assert.ok(app.includes("firstPerson: currentGame?.mode === 'portal-tag'"));
  assert.ok(app.includes('zoom all the way into first-person'));
  assert.ok(app.includes('lastPinchDistance - distance'));
  assert.ok(html.includes('id="cameraZoomIn"'));
  assert.ok(html.includes('id="cameraZoomOut"'));
  assert.ok(html.includes('SWIPE RIGHT SIDE TO LOOK'));
});


test('avatar editor preview uses the same interactive WebGL renderer as the live game', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const creator = await readFile(new URL('../portal-web/js/avatar-creator.js', import.meta.url), 'utf8');
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  assert.match(html, /id="avatarPreviewCanvas"/);
  assert.match(creator, /new PortalRenderer\(previewCanvas\)/);
  assert.match(creator, /renderAvatarPreview\(selections, previewYaw, dt\)/);
  assert.match(creator, /pointermove/);
  assert.match(renderer, /renderAvatarPreview\(avatar, yaw = 0, dt = 1 \/ 60\)/);
  assert.match(css, /avatar-preview-canvas/);
  assert.match(html, /DRAG TO ROTATE/);
});


test('camera look is fast and responsive on mouse and touch', async () => {
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const runtime = await readFile(new URL('../portal-web/js/player-runtime.js', import.meta.url), 'utf8');
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  assert.ok(app.includes('input.lookX += dx * .40;'));
  assert.ok(app.includes('input.lookY += dy * .40;'));
  assert.ok(runtime.includes('* 0.020;'));
  assert.ok(runtime.includes('* 0.015, -0.75, 1.15)'));
  assert.ok(renderer.includes('Math.exp(-55*delta)'));
  assert.ok(renderer.includes('options.smoothTime??.035'));
});


test('Portal Tag locks only the desktop mouse and shows a white centre crosshair until unlocked', async () => {
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  assert.match(app, /currentGame\?\.mode !== 'portal-tag'/);
  assert.match(app, /canvas\.requestPointerLock\(\)/);
  assert.match(app, /document\.pointerLockElement === canvas/);
  assert.match(app, /document\.addEventListener\('pointerlockchange'/);
  assert.match(app, /document\.addEventListener\('mousemove'/);
  assert.match(app, /event\.movementX/);
  assert.match(app, /document\.exitPointerLock\?\.\(\)/);
  assert.match(app, /event\.code === 'Escape'/);
  assert.match(html, /id="cameraCrosshair"[^>]*hidden/);
  assert.match(css, /\.camera-crosshair/);
  assert.match(css, /\.game-stage\.camera-pointer-locked/);
  assert.match(app, /matchMedia\('\(hover: hover\) and \(pointer: fine\)'\)/);
});


test('other games lock the mouse and show the centre dot at first-person zoom, releasing when zoomed back out', async () => {
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  assert.match(renderer, /isZoomedFirstPerson\(\)/);
  assert.match(app, /function isNonPortalFirstPerson\(\)/);
  assert.match(app, /function syncZoomMouseLock\(\)/);
  assert.match(app, /if \(isNonPortalFirstPerson\(\)\)/);
  assert.match(app, /else if \(document\.pointerLockElement === canvas\)/);
  assert.match(app, /zoomCamera\(event\.deltaY \* \.012\)/);
  assert.match(app, /zoomCamera\(-1\.1\)/);
  assert.match(app, /zoomCamera\(1\.1\)/);
  assert.match(app, /currentGame\.mode !== 'portal-tag' && !isNonPortalFirstPerson\(\)/);
  assert.match(app, /event\.movementX/);
  assert.match(html, /id="cameraCrosshair"[^>]*hidden/);
  assert.match(css, /\.camera-crosshair/);
  assert.match(css, /\.game-stage\.camera-pointer-locked/);
});

test('camera reset restores default follow distance and first-person FOV', async () => {
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  assert.match(renderer, /resetCamera\(\)[\s\S]*?cameraAngles = null/);
  assert.match(renderer, /fieldOfView = 76/);
});

test('Portal player avatar uses organic R15-style articulated body meshes', async () => {
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  assert.match(renderer, /const HUMAN_HEAD_PROFILE =/);
  assert.match(renderer, /const HUMAN_TORSO_PROFILE =/);
  assert.match(renderer, /const HUMAN_PELVIS_PROFILE =/);
  assert.match(renderer, /const HUMAN_CAPSULE_PROFILE =/);
  assert.match(renderer, /function profileMeshData\(profile, segments = 36\)/);
  assert.match(renderer, /this\.avatarHead=createMesh\(gl,profileMeshData\(HUMAN_HEAD_PROFILE,40\)\)/);
  assert.match(renderer, /this\.avatarTorso=createMesh\(gl,profileMeshData\(HUMAN_TORSO_PROFILE,40\)\)/);
  assert.match(renderer, /drawPart\(this\.avatarTorso \|\| this\.avatarBeveledPart/);
  assert.match(renderer, /drawPart\(this\.avatarCapsule \|\| this\.avatarBeveledPart/);
  assert.match(renderer, /const shoulderLocal = \[side\*\.285,\.405,0\]/);
  assert.match(renderer, /const hip = \[side\*\.135,-\.145,0\]/);
  assert.match(renderer, /const segmentBetween = \(start,end,width,depth,paint,material='fabric'\)/);
  assert.doesNotMatch(renderer, /part\(\[0,\.305,0\],\[\.57,\.39,\.335\],shirt/);
});

test('Portal mobile install is configured as a home-screen app on iOS and Android', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  const manifest = JSON.parse(await readFile(new URL('../portal-web/manifest.webmanifest', import.meta.url), 'utf8'));
  const sw = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');

  assert.match(html, /apple-mobile-web-app-capable/);
  assert.match(html, /apple-mobile-web-app-title/);
  assert.match(app, /beforeinstallprompt/);
  assert.match(app, /In Safari, tap Share, then choose Add to Home Screen/);
  assert.match(app, /appinstalled/);
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.display_override.includes('standalone'));
  assert.match(css, /\.player-toolbar \{ height:54px;/);
  assert.match(css, /\.jump-button \{ width:68px;/);
  assert.match(sw, /portal-online-play-1\.1\.4/);
});

test('Portal logo uses a deep navy pixel frame and a purple pixel swirl', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const icon = await readFile(new URL('../portal-web/icons/portal.svg', import.meta.url), 'utf8');
  const manifest = JSON.parse(await readFile(new URL('../portal-web/manifest.webmanifest', import.meta.url), 'utf8'));
  const sw = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');

  assert.ok(html.includes('<span class="brand-mark" aria-hidden="true"><img src="./icons/portal.svg" alt=""></span>'));
  assert.ok(icon.includes('fill="#020617"'));
  assert.ok(icon.includes('stroke="#0b1740"'));
  assert.ok(icon.includes('fill="#05091d"'));
  assert.ok(icon.includes('id="portalPixels"'));
  assert.ok(icon.includes('stroke="#7c20d5"'));
  assert.ok(icon.includes('stroke="#c04bff"'));
  assert.ok(icon.includes('shape-rendering="crispEdges"'));
  assert.equal(manifest.icons[0].src, './icons/portal.svg');
  assert.match(sw,/const CACHE_NAME = 'portal-online-play-1.4.5'/);
});


test('Portal home hero uses the shared pixel Nether portal logo', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  const sw = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');

  assert.ok(html.includes('<img class="hero-portal-logo" src="./icons/portal.svg"'));
  assert.ok(!html.includes('portal-ring'));
  assert.ok(!html.includes('orb-one'));
  assert.ok(css.includes('.hero-portal-logo'));
  assert.ok(css.includes('background:rgba(95,25,180,.2)'));
  assert.ok(!css.includes('border-color: rgba(75,211,234,.5)'));
  assert.ok(css.includes('background:#55119c'));
  assert.match(sw,/const CACHE_NAME = 'portal-online-play-1.4.5'/);
});


test('Portal has standalone Avatar and Friends pages and removes the About page', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const avatar = await readFile(new URL('../portal-web/js/avatar-creator.js', import.meta.url), 'utf8');

  assert.ok(html.includes('id="avatarView"'));
  assert.ok(html.includes('id="friendsView"'));
  assert.ok(html.includes('data-view="avatar"'));
  assert.ok(html.includes('data-view="friends"'));
  assert.ok(!html.includes('data-view="about"'));
  assert.ok(!html.includes('aboutSection'));
  assert.ok(!html.includes('avatarModal'));
  assert.ok(app.includes('function openAvatarPage()'));
  assert.ok(app.includes('function loadSocialData()'));
  assert.ok(app.includes('/api/social/requests'));
  assert.ok(avatar.includes("const modal = $('#avatarView')"));
});

test('Portal public server browser and Roblox-style in-game menu expose their actions', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const multiplayer = await readFile(new URL('../portal-web/js/multiplayer.js', import.meta.url), 'utf8');
  const hub = await readFile(new URL('../server/room-hub.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server/server.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  const sw = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');

  for (const id of ['serversView','serverList','createPublicServerButton','gameMenuButton','gameMenuOverlay','gamePlayerList','gameChatForm','resetCharacterButton','leaveExperienceButton']) {
    assert.ok(html.includes('id="' + id + '"'), 'missing ' + id);
  }
  assert.ok(app.includes('openServersForGame'));
  assert.ok(app.includes('function renderGamePlayerList()'));
  assert.ok(app.includes('function sendGameChatMessage(event)'));
  assert.ok(app.includes('wireSocial();'));
  assert.ok(multiplayer.includes('createPublicRoom(name, gameId)'));
  assert.ok(multiplayer.includes('sendChat(text)'));
  assert.ok(hub.includes('listPublicRooms(gameId'));
  assert.ok(hub.includes('sendChat(socket, rawText)'));
  assert.ok(server.includes("pathname === '/api/servers'"));
  assert.ok(css.includes('.game-menu-overlay'));
  assert.ok(css.includes('.social-columns'));
  assert.match(sw,/const CACHE_NAME = 'portal-online-play-1.4.5'/);
});

test('Portal account service creates persistent friend request and friendship tables', async () => {
  const accounts = await readFile(new URL('../server/accounts.js', import.meta.url), 'utf8');
  assert.ok(accounts.includes('CREATE TABLE IF NOT EXISTS portal_friend_requests'));
  assert.ok(accounts.includes('CREATE TABLE IF NOT EXISTS portal_friends'));
  assert.ok(accounts.includes("pathname === '/api/social/friends'"));
  assert.ok(accounts.includes('portal_friend_requests'));
  assert.ok(accounts.includes('portal_friends'));
});


test('In-game toolbar uses one menu button instead of the old back, Friends and duplicate reset buttons', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');

  assert.equal((html.match(/id="gameMenuButton"/g) || []).length, 1);
  assert.match(html, /id="gameMenuButton"[^>]*>☰/);
  assert.doesNotMatch(html, /id="backButton"|id="friendsButton"|id="resetButton"/);
  assert.ok(html.includes('id="invitePlayersButton"'));
  assert.ok(html.includes('id="resetCharacterButton"'));
  assert.ok(html.includes('id="leaveExperienceButton"'));
  assert.ok(app.includes("$('#invitePlayersButton').addEventListener('click'"));
  assert.ok(app.includes("$('#gameMenuButton').addEventListener('click'"));
  assert.ok(!app.includes("$('#backButton')"));
  assert.ok(!app.includes("$('#friendsButton')"));
  assert.ok(!app.includes("$('#resetButton')"));
  assert.ok(css.includes('.game-menu-button'));
  assert.ok(css.includes('.game-menu-invite'));
});


test('Portal in-game Chat is a separate toolbar action and opens its own mobile-friendly panel', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  const sw = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');

  const toolbar = html.slice(html.indexOf('<div class="player-toolbar">'), html.indexOf('<section class="game-stage"'));
  assert.ok(toolbar.indexOf('id="gameMenuButton"') < toolbar.indexOf('id="gameChatButton"'));
  assert.ok(toolbar.indexOf('id="gameChatButton"') < toolbar.indexOf('id="playingGameTitle"'));
  assert.match(html, /id="gameChatOverlay"/);
  assert.match(html, /id="gameChatPanel"/);
  assert.doesNotMatch(html, /data-game-menu-tab|id="gameChatPanel"[^>]*hidden/);
  assert.ok(html.indexOf('id="gameChatOverlay"') > html.indexOf('id="gameMenuOverlay"'));
  assert.ok(app.includes("$('#gameChatButton').addEventListener('click', openGameChat)"));
  assert.ok(app.includes("$('#closeGameChatButton').addEventListener('click', closeGameChat)"));
  assert.ok(app.includes("$('#gameChatOverlay').addEventListener('click'"));
  assert.ok(app.includes("function openGameChat()"));
  assert.ok(app.includes("function closeGameChat()"));
  assert.ok(app.includes("if (!$('#gameChatOverlay').hidden) closeGameChat()"));
  assert.ok(css.includes('.player-toolbar-nav'));
  assert.ok(css.includes('.game-chat-card'));
  assert.ok(css.includes('height:48px;min-width:0;font-size:16px'));
  assert.ok(css.includes('env(safe-area-inset-bottom)'));
  assert.match(sw, /portal-online-play-1\.1\.4/);
});


test('Portal Play uses public matchmaking and signed-in Portal usernames for multiplayer identity', async () => {
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const multiplayer = await readFile(new URL('../portal-web/js/multiplayer.js', import.meta.url), 'utf8');
  const hub = await readFile(new URL('../server/room-hub.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server/server.js', import.meta.url), 'utf8');
  const accounts = await readFile(new URL('../server/accounts.js', import.meta.url), 'utf8');

  assert.match(app, /play\.addEventListener\('click', \(\) => playGame\(game\)\)/);
  assert.match(app, /function getPlayerDisplayName\(\)[\s\S]*?portalAccount\?\.username/);
  assert.match(app, /getAuthToken: \(\) => portalAccountToken/);
  assert.match(app, /quickJoinPublicRoom\(getPlayerDisplayName\(\), game\.id\)/);
  assert.match(multiplayer, /type: 'quick_join_public'/);
  assert.match(multiplayer, /accountToken: this\.#readAuthToken\(\)/);
  assert.match(hub, /quickJoinPublicRoom\(socket, rawName, rawGameId, portalAccount = null\)/);
  assert.match(server, /case 'quick_join_public': hub\.quickJoinPublicRoom\(peer, playerName, message\.gameId, peer\.portalAccount\)/);
  assert.match(server, /authenticateMultiplayerToken\(accountToken\)/);
  assert.match(accounts, /export async function authenticateMultiplayerToken\(token\)/);
});


test('Portal multiplayer prevents guests from claiming a registered account username', async () => {
  const accounts = await readFile(new URL('../server/accounts.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server/server.js', import.meta.url), 'utf8');

  assert.match(accounts, /export async function isRegisteredPortalUsername\(value\)/);
  assert.match(accounts, /username_normalized=\$1 LIMIT 1/);
  assert.match(server, /isRegisteredPortalUsername\(playerName\)/);
  assert.match(server, /That name belongs to a Portal account/);
});


test('Portal admin controls work on touchscreens and the mobile navigation fits narrow screens', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  const sw = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');

  assert.match(html, /id="adminFlyTouchControls"/);
  assert.match(html, /id="adminFlyUpButton"/);
  assert.match(html, /id="adminFlyDownButton"/);
  assert.match(app, /pointerdown/);
  assert.match(app, /adminFlyUpPressed/);
  assert.match(app, /adminFlyDownPressed/);
  assert.match(app, /adminFlyTouchControls/);
  assert.match(css, /\.admin-fly-touch-controls\[hidden\]/);
  assert.match(css, /grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /\.mobile-nav-item \{ flex:1 1 0; min-width:0/);
  assert.match(sw, /portal-online-play-1\.1\.4/);
});


test('Portal renderer builds an articulated avatar with sculpted body, face, hair, outfit and accessories', async () => {
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  const hub = await readFile(new URL('../server/room-hub.js', import.meta.url), 'utf8');
  for (const component of [
    'HUMAN_HEAD_PROFILE','HUMAN_TORSO_PROFILE','HUMAN_PELVIS_PROFILE',
    'avatarHead','avatarTorso','avatarCapsule','avatarSmileCurve'
  ]) {
    assert.ok(renderer.includes(component), 'missing sculpted avatar component: ' + component);
  }
  for (const style of ['hair-spiky','hair-curly','face-cool','face-sleepy','torso-hoodie','torso-bomber','pants-cargo','pants-track','accessory-headphones','accessory-halo']) {
    assert.ok(renderer.includes(style), 'missing avatar style: ' + style);
  }
  assert.match(renderer, /torsoSpherePart\(\[0,\.535,0\],\[\.145,\.17,\.135\],skin/);
  assert.match(renderer, /drawCustomGeometry\('face'/);
  assert.match(renderer, /drawCustomGeometry\('accessory'/);
  assert.match(hub, /'face-cool'.*'face-sleepy'/);
  assert.match(hub, /'hair-spiky'.*'hair-curly'/);
  assert.match(hub, /'torso-hoodie'.*'torso-bomber'/);
  assert.match(hub, /'pants-cargo'.*'pants-track'/);
  assert.match(hub, /'accessory-cap'.*'accessory-headphones'.*'accessory-halo'/);
});

test('Portal avatars smoothly transition between idle, walking, jumping, flying and landing poses', async () => {
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  const sw = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');

  assert.match(renderer, /avatarMotionFor\(key, player, dt\)/);
  assert.match(renderer, /walkTarget/);
  assert.match(renderer, /motion\.walk \+=/);
  assert.match(renderer, /motion\.air \+=/);
  assert.match(renderer, /motion\.landing/);
  assert.match(renderer, /armRaise/);
  assert.match(renderer, /kneeBend/);
  assert.match(renderer, /const torsoPoint = offset => rotateAroundX\(offset,torsoPivot,bodyPitch\)/);
  assert.match(renderer, /const headPoint = offset => torsoPoint\(rotateAroundX\(offset,headPivot,headTilt\)\)/);
  assert.match(renderer, /const segmentBetween = \(start,end,width,depth,paint,material='fabric'\)/);
  assert.match(renderer, /const armPoint = \(origin,length,raise,swing,side\)/);
  assert.match(renderer, /const liftTarget = flying \? 1\.52 : 2\.62/);
  assert.match(renderer, /segmentBetween\(shoulder,elbow/);
  assert.match(renderer, /segmentBetween\(elbow,wrist/);
  assert.match(renderer, /const palmTipLocal = armPoint\(wristLocal/);
  assert.match(renderer, /landingSquash/);
  assert.match(renderer, /drawHeadMesh/);
  assert.match(renderer, /drawCustomGeometry\('accessory',\[0,1\.10,0\],'head'\)/);
  assert.match(renderer, /this\.avatarMotion\?\.clear\(\)/);
  assert.match(css, /portalAvatarPreviewIdle/);
  assert.match(css, /portalAvatarLeftArm/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(sw, /portal-online-play-1\.1\.4/);
});


test('Portal avatar uses a sculpted head profile and curved, surface-aware facial details', async () => {
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  const sw = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');

  assert.ok(renderer.includes('function profileMeshData(profile, segments = 36)'));
  assert.ok(renderer.includes('function sphereData('));
  assert.ok(renderer.includes('function hairCapData('));
  assert.ok(renderer.includes('function hairSpikeData('));
  assert.ok(renderer.includes('avatarPart=createMesh(gl,roundedCubeData(.075,9))'));
  assert.ok(renderer.includes('drawPart(this.avatarHead || this.avatarSphere,headPoint(offset),size,paint,bodyPitch+headTilt+rotationX,rotationZ)'));
  assert.ok(renderer.includes('avatarHairCap=createMesh(gl,hairCapData())'));
  assert.ok(renderer.includes('avatarHairSpike=createMesh(gl,hairSpikeData())'));
  assert.ok(renderer.includes('avatarHairLock=createMesh(gl,hairLockData())'));
  assert.ok(renderer.includes('headPart([0,.785,.005],[.50,.50,.45],skin'));
  assert.ok(renderer.includes('HUMAN_HEAD_PROFILE'));
  assert.ok(renderer.includes('Facial details follow the sculpted jaw and cheek profile'));
  assert.ok(renderer.includes('Hairline follows the forehead and temples; broad swept locks create a proper fringe'));
  assert.ok(css.includes('The avatar editor uses the real in-game renderer'));
  assert.match(sw,/const CACHE_NAME = 'portal-online-play-1.4.5'/);
});

test('avatar head uses a shaped profile while hair styles remain fitted around a shared scalp', async () => {
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  assert.ok(renderer.includes('drawPart(this.avatarHead || this.avatarSphere,headPoint(offset),size,paint,bodyPitch+headTilt+rotationX,rotationZ)'));
  assert.ok(renderer.includes('headPart([0,.785,.005],[.50,.50,.45],skin'));
  assert.ok(renderer.includes('hairCap([0,1.015,-.012],[.515,.30,.49],hair)'));
  assert.ok(renderer.includes('const hairSphere = (offset,size,rotationZ=0)'));
  assert.ok(renderer.includes('headSpherePart(offset,size,hair,0,rotationZ,\'hair\')'));
  assert.ok(renderer.includes('hairLock([-.085,.935,.235],[.35,.235,.14],-.15)'));
  assert.ok(renderer.includes('function hairLockData(radialSegments = 12)'));
  assert.ok(renderer.includes('hairSpike([-.035,1.17,-.02]'));
  assert.ok(renderer.includes('hairSphere([0,1.095,.285],[.245,.12,.14])'));
  assert.match(renderer, /Short textured bangs: wide overlapping locks, not bead-like side pieces/);
  assert.match(renderer, /Hairline follows the forehead and temples; broad swept locks create a proper fringe/);
  assert.ok(renderer.includes('renderAvatarPreview(avatar, yaw = 0, dt = 1 / 60)'));
});

test('Portal halo accessory is a single circular 3D ring with no crossbars', async () => {
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  assert.match(renderer, /function haloRingData\(ringSegments = 40, tubeSegments = 12\)/);
  assert.match(renderer, /this\.avatarHaloRing=createMesh\(gl,haloRingData\(\)\)/);
  assert.match(renderer, /accessoryStyle === 'halo'[\s\S]*?this\.avatarHaloRing/);
  assert.ok(renderer.includes('[.68,.45,.60]'));
  assert.ok(renderer.includes('[0,1.375,0]'));
  assert.doesNotMatch(renderer, /part\(\[0,1\.11,0\],\[\.45,\.022,\.04\]/);
});

test('Portal head contour guides face placement and the mouth is one continuous curve', async () => {
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  assert.ok(renderer.includes('const faceZ = (x,y,lift=.004) => {'));
  assert.ok(renderer.includes('let lower = HUMAN_HEAD_PROFILE[0], upper = HUMAN_HEAD_PROFILE'));
  assert.ok(renderer.includes('const rx = lower[1] + (upper[1]-lower[1]) * amount'));
  assert.ok(renderer.includes('const SMILE_CURVE_POINTS'));
  assert.ok(renderer.includes('function facialCurveData(points, radius = .055, sides = 8)'));
  assert.ok(renderer.includes('this.avatarSmileCurve=createMesh(gl,facialCurveData(SMILE_CURVE_POINTS,.055,10))'));
  assert.ok(renderer.includes('drawHeadMesh(this.avatarSmileCurve || this.avatarBrowCurve || this.avatarSphere'));
  assert.doesNotMatch(renderer, /Five tiny rounded marks form a restrained U-shaped smile/);
  assert.doesNotMatch(renderer, /const headRadius = \.25/);
});

test('Portal avatars use softer anatomy, layered facial features and realistic surface lighting', async () => {
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  const sw = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');

  assert.match(renderer, /uniform mat3 uNormalMatrix/);
  assert.match(renderer, /gl\.uniformMatrix3fv\(p\.normal,false,normalMatrix\)/);
  assert.match(renderer, /uMaterial > 3\.5 && uMaterial < 4\.5/);
  assert.match(renderer, /uMaterial > 4\.5 && uMaterial < 5\.5/);
  assert.match(renderer, /uMaterial > 5\.5 && uMaterial < 6\.5/);
  assert.match(renderer, /roundedCubeData\(\.16,12\)/);
  assert.match(renderer, /sphereData\(latitudeBands = 24, longitudeBands = 32\)/);
  assert.match(renderer, /const eyeWhite =/);
  assert.match(renderer, /const irisColor =/);
  assert.match(renderer, /A soft nose bridge and tip/);
  assert.match(renderer, /headSpherePart\(\[side\*\.235,\.785,\.006\],\[\.067,\.105,\.070\],skin/);
  assert.match(renderer, /A rounded toe cap, tongue and restrained lace details/);
  assert.match(sw, /const CACHE_NAME = 'portal-online-play-1\.4\.5'/);
  assert.match(sw, /portal-online-play-1\.1\.5/);
  assert.match(sw, /portal-online-play-1\.1\.4/);
  assert.match(renderer, /const eyeOpen = Math\.max\(\.12,1-blinkAmount\*\.94\)/);
  assert.match(renderer, /const breathing = Math\.sin\(motion\.time \* 2\.15\)/);
});

test('Portal short fringe strands overlap the scalp instead of floating in front of the face', async () => {
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  assert.ok(renderer.includes('hairLock([-.085,.935,.235],[.35,.235,.14],-.15)'));
  assert.ok(renderer.includes('hairLock([.105,.925,.240],[.29,.215,.14],.16)'));
  assert.ok(renderer.includes('hairLock([.015,.965,.232],[.20,.16,.13],.02)'));
});

 
test('Portal browser scripts contain no stale eyeZ references', async () => {
  const scriptPaths = [
    '../portal-web/js/app.js',
    '../portal-web/js/renderer.js',
    '../portal-web/js/player-runtime.js',
    '../portal-web/js/multiplayer.js',
    '../portal-web/js/avatar-creator.js',
    '../portal-web/js/avatar-item-workshop.js'
  ];
  for (const scriptPath of scriptPaths) {
    const source = await readFile(new URL(scriptPath, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /\\beyeZ\\b/, `stale eyeZ reference in ${scriptPath}`);
  }
});


test('Portal desktop Studio nav is not shown in touch navigation', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  const mobileNav = html.slice(html.indexOf('<nav class="mobile-nav"'));
  assert.match(html, /id="studioNavButton" data-view="studio"/);
  assert.doesNotMatch(mobileNav, /data-view="studio"/);
  assert.match(css, /#studioNavButton\s*\{\s*display:none!important;/);
  assert.match(css, /pointer:coarse/);
});


test('approved community games appear for everyone and load their saved Portal scene', async () => {
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server/accounts.js', import.meta.url), 'utf8');
  const dispatcher = await readFile(new URL('../server/server.js', import.meta.url), 'utf8');
  assert.match(app, /fetch\('\/api\/games', \{ cache: 'no-store' \}\)/);
  assert.match(app, /game\.published === true/);
  assert.match(app, /window\.setInterval\(\(\) => \{\s*if \(activeView === 'discover' && playerView\.hidden\) void refreshPublishedCatalog\(\);\s*\}, 30_000\)/);
  assert.match(app, /serializeStudioScene\(payload\.project/);
  assert.match(server, /WHERE r\.status='approved'/);
  assert.match(server, /published_' \+ row\.id\.replace/);
  assert.match(server, /WHERE id=\$1 AND status='approved'/);
  assert.match(server, /Approved and published!/);
  assert.match(dispatcher, /pathname === '\/api\/games' \|\| pathname\.startsWith\('\/api\/games\/'\)/);
});

test('Play joins public matchmaking and manual Servers only offers selection or server creation', async () => {
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  assert.match(app, /play\.addEventListener\('click', \(\) => playGame\(game\)\)/);
  assert.match(app, /multiplayerClient\.quickJoinPublicRoom\(getPlayerDisplayName\(\), game\.id\)/);
  assert.match(app, /function joinPublicServer\(roomCode\)/);
  assert.doesNotMatch(html, /id="quickJoinServerButton"/);
  assert.doesNotMatch(app, /quickJoinServerButton/);
});

test('Studio sends its edited world directly to the publishing review queue', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const studio = await readFile(new URL('../portal-web/js/studio.js', import.meta.url), 'utf8');
  assert.match(html, /id="studioProjectDescription"/);
  assert.match(html, /id="studioPublishRequestButton"/);
  assert.match(app, /onRequestPublish: async \(scene, title, description\)/);
  assert.match(app, /creatorApi\('\/api\/creator\/publish-requests'/);
  assert.match(studio, /onRequestPublish\(sceneCopy, safeName\(nameField\.value\), descriptionField\.value\.trim\(\)\)/);
});


test('Portal Tag blue and orange portal placement controls remain visible and tappable on mobile', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  const sw = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');

  assert.match(html, /id="placeBluePortalButton"[^>]*>BLUE PORTAL/);
  assert.match(html, /id="placeOrangePortalButton"[^>]*>ORANGE PORTAL/);
  assert.match(app, /placeBluePortalButton'\)\.hidden = false/);
  assert.match(app, /placeOrangePortalButton'\)\.hidden = false/);
  assert.match(app, /placeTagPortal\('blue'\)/);
  assert.match(app, /placeTagPortal\('orange'\)/);
  assert.match(app, /tap BLUE PORTAL or ORANGE PORTAL/);
  assert.match(css, /\.sky-mode-hud:has\(#placeBluePortalButton:not\(\[hidden\]\)\) \.sky-actions/);
  assert.match(css, /#placeBluePortalButton,#placeOrangePortalButton \{\s*min-height:48px/);
  assert.doesNotMatch(css, /\.sky-mode-hud:has\(#openCacheButton\[hidden\]\) \.sky-actions \{ display:none/);
  assert.match(sw, /portal-online-play-1\.1\.4/);
});


test('Admin Voice Lounge is hidden from regular users and gates WebRTC voice relay on the server', async () => {
  const catalog=JSON.parse(await readFile(new URL('../portal-web/games/catalog.json',import.meta.url),'utf8'));
  const world=catalog.games.find((entry)=>entry.id==='admin-voice-lounge');
  assert.ok(world);assert.equal(world.adminOnly,true);assert.match(world.sceneData,/^CODEPILOT_SCENE 3/);
  const scene=parseScene(world.sceneData);assert.ok(scene.entities.length>=25);
  const html=await readFile(new URL('../portal-web/index.html',import.meta.url),'utf8');
  const app=await readFile(new URL('../portal-web/js/app.js',import.meta.url),'utf8');
  const multiplayer=await readFile(new URL('../portal-web/js/multiplayer.js',import.meta.url),'utf8');
  const hub=await readFile(new URL('../server/room-hub.js',import.meta.url),'utf8');
  const server=await readFile(new URL('../server/server.js',import.meta.url),'utf8');
  const sw=await readFile(new URL('../portal-web/service-worker.js',import.meta.url),'utf8');
  assert.match(html,/id="adminVoiceHud"/);assert.match(html,/id="adminVoiceEnableButton"/);
  assert.match(html,/id="adminVoiceMuteButton"/);assert.match(html,/id="adminVoiceSpeakerButton"/);assert.match(html,/id="adminVoiceLeaveButton"/);
  assert.match(app,/!game\.adminOnly \|\| isPortalAdmin\(\)/);
  assert.match(app,/startAdminVoiceForRoom/);
  assert.doesNotMatch(app,/adminVoiceChat\?\.addPeer\(message\.player\)/);
  assert.match(html,/Direct peer-to-peer voice may reveal your network IP/);
  assert.match(html,/Join voice \+ enable mic/);
  assert.match(multiplayer,/navigator\.mediaDevices\?\.getUserMedia/);
  assert.match(multiplayer,/pc\.addTrack\(localTrack, this\.localStream\)/);
  assert.match(multiplayer,/const localTrack = this\.localStream\?\.getAudioTracks\?\.\(\)\[0\]/);
  assert.match(multiplayer,/resumeAudioOutput\(\)/);assert.match(multiplayer,/Tap Enable speaker/);
  assert.match(multiplayer,/if \(!this\.localStream\) throw new Error\('Allow microphone access before joining voice\.'/);
  assert.match(multiplayer,/type: 'ready_ack'/);
  assert.match(hub,/ADMIN_VOICE_GAME_ID/);assert.match(hub,/relayVoiceSignal/);
  assert.match(server,/case 'voice_signal'/);assert.match(sw,/portal-online-play-1\.1\.4/);
});


test('Portal Library stores favourites and keeps the most recent games in order', () => {
  const storage = {
    value: null,
    getItem(key) { assert.equal(key, 'portal.player.library.v1'); return this.value; },
    setItem(key, value) { assert.equal(key, 'portal.player.library.v1'); this.value = value; }
  };
  let library = loadGameLibrary(storage);
  library = toggleFavoriteGame(library, 'sky-islands-survival');
  library = toggleFavoriteGame(library, 'portal-tag');
  library = toggleFavoriteGame(library, 'sky-islands-survival');
  library = toggleFavoriteGame(library, 'sky-islands-survival');
  library = addRecentlyPlayedGame(library, 'portal-tag');
  library = addRecentlyPlayedGame(library, 'sky-platforms');
  library = addRecentlyPlayedGame(library, 'portal-tag');

  assert.deepEqual(library.favorites, ['sky-islands-survival', 'portal-tag']);
  assert.deepEqual(library.recentlyPlayed, ['portal-tag', 'sky-platforms']);
  assert.equal(saveGameLibrary(library, storage), true);
  assert.deepEqual(loadGameLibrary(storage), library);

  const games = [
    { id: 'sky-islands-survival', title: 'Sky Islands' },
    { id: 'portal-tag', title: 'Portal Tag' },
    { id: 'sky-platforms', title: 'Sky Platforms' }
  ];
  assert.deepEqual(getFavoriteGames(games, library).map((game) => game.id), ['sky-islands-survival', 'portal-tag']);
  assert.deepEqual(getRecentlyPlayedGames(games, library).map((game) => game.id), ['portal-tag', 'sky-platforms']);
});

test('Portal Library safely ignores corrupt, duplicate and invalid saved game IDs', () => {
  const storage = {
    getItem() { return '{not valid json'; },
    setItem() { throw new Error('storage is disabled'); }
  };
  assert.deepEqual(loadGameLibrary(storage), { favorites: [], recentlyPlayed: [] });
  const clean = loadGameLibrary({
    getItem() {
      return JSON.stringify({
        favorites: ['portal-tag', 'portal-tag', '../private', 42],
        recentlyPlayed: ['sky-platforms', 'sky-platforms', '']
      });
    }
  });
  assert.deepEqual(clean, { favorites: ['portal-tag'], recentlyPlayed: ['sky-platforms'] });
  assert.equal(saveGameLibrary(clean, storage), false);
});

test('Portal Discover and Library expose saved favourites and recently played filters', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const serviceWorker = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');
  assert.match(html, /data-category="Recently played"/);
  assert.match(html, /id="browseFromLibraryButton"/);
  assert.match(app, /getFavoriteGames\(catalog, gameLibrary\)/);
  assert.match(app, /toggleFavoriteGame\(gameLibrary, game\.id\)/);
  assert.match(app, /rememberRecentlyPlayed\(gameId\)/);
  assert.match(serviceWorker, /portal-online-play-1\.2\.1/);
  assert.match(serviceWorker, /\.\/js\/game-library\.js/);
});


test('Portal mobile player exposes responsive touch controls across phones and tablets', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal-refresh.css', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  const sw = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');

  assert.match(html, /id="joystickZone"/);
  assert.match(html, /id="jumpButton"/);
  assert.match(css, /@media \(pointer: coarse\), \(max-width: 640px\)/);
  assert.match(css, /\.touch-controls\s*\{\s*display: block/);
  assert.match(css, /env\(safe-area-inset-left\)/);
  assert.match(css, /orientation: landscape/);
  assert.match(css, /\.player-toolbar \.icon-button\s*\{[\s\S]*?min-width: 44px/);
  assert.match(app, /const base = zone\.querySelector\('\.joystick-base'\)/);
  assert.match(app, /document\.addEventListener\('visibilitychange'/);
  assert.match(app, /function clearTouchInputState\(\)/);
  assert.match(renderer, /const maxRatio = window\.matchMedia\?\.\('\(pointer: coarse\)'\)\.matches \? 1\.6 : 1\.8/);
  assert.match(sw, /const CACHE_NAME = 'portal-online-play-1\.4\.5'/);
});


test('Portal Universe arrival hub and World Gate use real Portal destinations and public server data', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const universe = await readFile(new URL('../portal-web/js/universe-experience.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal-universe.css', import.meta.url), 'utf8');
  const serviceWorker = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');

  assert.match(html, /css\/portal-universe\.css/);
  assert.match(html, /js\/universe-experience\.js/);
  assert.match(html, /id="worldGateButton"/);
  assert.match(app, /window\.PortalExperienceBridge = Object\.freeze/);
  assert.match(app, /portal:catalog-updated/);
  assert.match(app, /portal:game-entered/);
  assert.match(universe, /fetch\("\/api\/servers"/);
  assert.match(universe, /available\.forEach\(\(g\) => grid\.append\(tile\(g, false\)\)\)/);
  assert.doesNotMatch(universe, /slice\(0, 12\)/);
  assert.match(universe, /launchWorld/);
  assert.match(universe, /KeyG/);
  assert.match(universe, /refreshLive\(true\)/);
  assert.match(css, /@media\(max-width:700px\)/);
  assert.match(serviceWorker, /portal-online-play-1\.2\.9/);
});


test('Portal Plaza is a real multiplayer social hub with a valid playable scene', async () => {
  const catalogue = JSON.parse(await readFile(new URL('../portal-web/games/catalog.json', import.meta.url), 'utf8'));
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const universe = await readFile(new URL('../portal-web/js/universe-experience.js', import.meta.url), 'utf8');
  const serviceWorker = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');
  const accounts = await readFile(new URL('../server/accounts.js', import.meta.url), 'utf8');
  const plazaEntry = catalogue.games.find((game) => game.id === 'portal-plaza');
  assert.ok(plazaEntry, 'Portal Plaza should be in the built-in catalogue');
  assert.equal(plazaEntry.status, 'online-preview');
  assert.equal(plazaEntry.scene, './games/portal-plaza.cpworld');
  const source = await readFile(new URL('../portal-web/games/portal-plaza.cpworld', import.meta.url), 'utf8');
  const scene = parseScene(source);
  assert.ok(scene.entities.length >= 150, 'the Plaza should contain a substantial authored environment');
  assert.equal(scene.entities[0].name, 'Spawn');
  assert.ok(scene.entities.some((entity) => entity.name === 'Explore gate inner field'));
  assert.match(app, /quickJoinPublicRoom\(getPlayerDisplayName\(\), game\.id\)/);
  assert.match(universe, /const preferred = \["portal-plaza"/);
  assert.match(universe, /universeEnterPlazaButton/);
  assert.match(universe, /event\.code === "KeyE"/);
  assert.match(universe, /snapshot\?\.currentGameId === "portal-plaza"/);
  assert.match(app, /playerPosition: Array\.isArray\(currentPlayer\?\.position\)/);
  assert.match(serviceWorker, /portal-plaza\.cpworld/);
  assert.match(serviceWorker, /portal-online-play-1\.2\.9/);
  assert.ok(accounts.includes("'portal-tag','portal-plaza'].includes(gameId)"));
});


test('Portal private messages are friend-only, stored server-side and responsive in the Friends page', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal-universe.css', import.meta.url), 'utf8');
  const accounts = await readFile(new URL('../server/accounts.js', import.meta.url), 'utf8');

  for (const id of ['directMessageContacts','directMessageThread','directMessageComposer','directMessageInput','directMessageSendButton']) {
    assert.ok(html.includes('id="' + id + '"'), 'missing ' + id);
  }
  assert.match(app, /function renderDirectMessageContacts\(\)/);
  assert.match(app, /function loadDirectMessages\(silent = false\)/);
  assert.match(app, /function sendDirectMessage\(event\)/);
  assert.match(app, /\/api\/social\/messages\?with=/);
  assert.match(app, /setInterval\(\(\) => \{\s*if \(activeView === 'friends' && portalAccountToken\) \{\s*void loadSocialPresence\(\)\.then\(\(\) => renderPortalFriendList\(\)\);\s*if \(activeDirectMessageFriend\) void loadDirectMessages\(true\);\s*\}\s*\}, 10_000\)/);
  assert.match(css, /\.direct-message-panel/);
  assert.match(css, /@media\(max-width:700px\)/);
  assert.match(accounts, /CREATE TABLE IF NOT EXISTS portal_direct_messages/);
  assert.match(accounts, /if \(pathname === '\/api\/social\/messages' && req\.method === 'GET'\)/);
  assert.match(accounts, /if \(pathname === '\/api\/social\/messages' && req\.method === 'POST'\)/);
  assert.match(accounts, /rateLimited\(req, 'direct_message'\)/);
  assert.match(accounts, /Private messages are only available between Portal friends/);
  assert.match(accounts, /email addresses or phone numbers/);
  assert.match(accounts, /LIMIT 100/);
});


test('Portal Friends shows live friend worlds and only offers joins for public servers', async () => {
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const accounts = await readFile(new URL('../server/accounts.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server/server.js', import.meta.url), 'utf8');
  const roomHub = await readFile(new URL('../server/room-hub.js', import.meta.url), 'utf8');

  assert.match(app, /function loadSocialPresence\(\)/);
  assert.match(app, /function joinFriendPublicServer\(presence\)/);
  assert.match(app, /presence\?\.isPublic && presence\.isJoinable && presence\.roomCode/);
  assert.match(app, /\/api\/social\/presence/);
  assert.match(accounts, /if \(pathname === '\/api\/social\/presence' && req\.method === 'GET'\)/);
  assert.match(accounts, /roomHub\?\.listAccountPresence\?\.\(friendIds\)/);
  assert.match(server, /handleAccountRequest\(req, res, pathname, hub, clusterBus\)/);
  assert.match(roomHub, /listAccountPresence\(accountIds = \[\]\)/);
  assert.match(roomHub, /roomCode: room\.isPublic \? room\.roomCode : null/);
  assert.match(roomHub, /isJoinable: Boolean\(room\.isPublic/);
  assert.match(roomHub, /if \(room\.adminOnly\) continue/);
});


test('Portal Nexus delivers a persistent cross-world Passport and an expanded shared-universe hub', async () => {
  const catalogue = JSON.parse(await readFile(new URL('../portal-web/games/catalog.json', import.meta.url), 'utf8'));
  const sceneSource = await readFile(new URL('../portal-web/games/portal-plaza.cpworld', import.meta.url), 'utf8');
  const scene = parseScene(sceneSource);
  const accounts = await readFile(new URL('../server/accounts.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const universe = await readFile(new URL('../portal-web/js/universe-experience.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal-universe.css', import.meta.url), 'utf8');
  const sw = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');

  const nexus = catalogue.games.find((game) => game.id === 'portal-plaza');
  assert.equal(nexus.title, 'Portal Nexus');
  assert.equal(nexus.category, 'Social Universe');
  assert.ok(scene.entities.length >= 400, 'Portal Nexus should have a substantial authored city environment');
  assert.ok(scene.entities.some((entity) => entity.name === 'Nexus north skyway deck'));
  assert.ok(scene.entities.some((entity) => entity.name === 'Nexus atlas hologram screen'));
  assert.ok(scene.entities.some((entity) => entity.name === 'Nexus hover shuttle hull'));
  assert.ok(scene.entities.some((entity) => entity.name === 'Nexus fountain water surface'));

  assert.ok(accounts.includes('CREATE TABLE IF NOT EXISTS portal_passports'));
  assert.ok(accounts.includes('CREATE TABLE IF NOT EXISTS portal_passport_worlds'));
  assert.ok(accounts.includes("pathname === '/api/passport' && req.method === 'GET'"));
  assert.ok(accounts.includes("pathname === '/api/passport/visit' && req.method === 'POST'"));
  assert.ok(accounts.includes("rateLimited(req, 'passport_visit')"));
  assert.ok(accounts.includes('last_rewarded_at IS NULL'));
  assert.ok(accounts.includes("AT TIME ZONE \\'UTC\\'"));
  assert.ok(!accounts.includes("ORDER BY last_visited_at DESC LIMIT 100"));
  assert.ok(accounts.includes("game.id === gameId && !game.adminOnly"));
  assert.ok(accounts.includes("roomHub?.listAccountPresence?.([accountId]) || []"));
  assert.ok(accounts.includes("Join this Portal world before recording it in your Passport."));
  assert.ok(app.includes("portal:world-session-ready"));
  assert.ok(app.includes("window.dispatchEvent(new Event('portal:world-session-ready'))"));
  assert.ok(universe.includes('window.addEventListener("portal:world-session-ready"'));
  assert.ok(app.includes('loadPassport: async () =>'));
  assert.ok(app.includes('async function openFriendPassport(friend)'));
  assert.ok(app.includes('/api/social/profile?friend='));
  assert.ok(app.includes('friendPassportPanel'));
  assert.ok(accounts.includes("pathname === '/api/social/profile' && req.method === 'GET'"));
  assert.ok(accounts.includes('Player profiles are only available between accepted Portal friends.'));
  assert.ok(accounts.includes('memberSince'));
  const friendProfileRoute = accounts.slice(accounts.indexOf("pathname === '/api/social/profile'"), accounts.indexOf("pathname === '/api/social/presence'"));
  assert.ok(!friendProfileRoute.includes('a.email'));
  assert.ok(!friendProfileRoute.includes('password_hash'));
  assert.ok(css.includes('.friend-passport-panel'));
  assert.ok(css.includes('.friend-passport-avatar'));
  assert.ok(app.includes('recordWorldVisit: async (gameId) =>'));
  assert.ok(app.includes("portal:account-updated"));
  assert.ok(universe.includes('window.addEventListener("portal:account-updated", sync);'));
  assert.ok(universe.includes('function renderPassport()'));
  assert.ok(universe.includes('function recordPassportVisit(gameId)'));
  assert.ok(universe.includes('universePassportSlot'));
  assert.ok(accounts.includes("name: 'First Gate'"));
  assert.ok(css.includes('.universe-passport-slot'));
  assert.ok(css.includes('@media(max-width:700px)'));
  assert.ok(sw.includes('portal-online-play-1.2.9'));
});


test('Portal adds a moderated world marketplace, creator products and a live events calendar', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const universe = await readFile(new URL('../portal-web/js/universe-experience.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal-universe.css', import.meta.url), 'utf8');
  const sw = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');
  const accounts = await readFile(new URL('../server/accounts.js', import.meta.url), 'utf8');

  for (const id of ['marketplaceView','marketplaceGrid','marketplaceSearch','experienceProductForm',
    'experienceProductGame','experienceProductSubmit','myExperienceProducts','experienceProductModerationPanel',
    'eventManagerPanel','eventScheduleForm','eventManagerEvents']) {
    assert.ok(html.includes('id="' + id + '"'), 'missing ' + id);
  }
  assert.ok(html.includes('data-view="marketplace"'));
  assert.ok(app.includes("marketplaceView.hidden = view !== 'marketplace'"));
  assert.ok(app.includes("function loadMarketplace()"));
  assert.ok(app.includes("function submitExperienceProduct(event)"));
  assert.ok(app.includes("function loadExperienceProductModeration()"));
  assert.ok(app.includes("function submitPortalEvent(event)"));
  assert.ok(app.includes("rsvpEvent: async (eventId) =>"));
  assert.ok(app.includes("cancelEventRsvp: async (eventId) =>"));
  assert.ok(app.includes("function purchaseMarketplaceProduct(product)"));
  assert.ok(universe.includes("function renderEvents()"));
  assert.ok(universe.includes("function updateEventRsvp(event, cancel)"));
  assert.ok(universe.includes("id=\"universeEventsList\""));
  assert.ok(universe.includes("portal:events-updated"));
  assert.ok(css.includes(".marketplace-product-card"));
  assert.ok(css.includes(".universe-event-card"));
  assert.ok(css.includes("@media(max-width:640px)"));
  assert.ok(sw.includes("portal-online-play-1.2.9"));

  assert.ok(accounts.includes("CREATE TABLE IF NOT EXISTS portal_live_events"));
  assert.ok(accounts.includes("CREATE TABLE IF NOT EXISTS portal_live_event_attendees"));
  assert.ok(accounts.includes("pathname === '/api/events' && req.method === 'POST'"));
  assert.ok(accounts.includes("pathname === '/api/events' && req.method === 'GET'"));
  assert.ok(accounts.includes("pathname === '/api/marketplace' && req.method === 'GET'"));
  assert.ok(accounts.includes("pathname === '/api/marketplace/purchase' && req.method === 'POST'"));
  assert.ok(accounts.includes("portal_experience_products"));
  assert.ok(accounts.includes("status='approved'"));
  assert.ok(accounts.includes("calculateByteSplit(price)"));
  assert.ok(accounts.includes("developerAmount,platformAmount"));
  assert.ok(accounts.includes("portal_experience_inventory"));
  assert.ok(accounts.includes("roomHub = null, clusterBus = null"));
  assert.ok(accounts.includes("pathname === '/api/marketplace/inventory' && req.method === 'GET'"));
  assert.ok(accounts.includes('i.account_id=$1 AND ($2=\'\' OR p.game_id=$2)'));
  assert.ok(accounts.includes('AS "salesCount"'));
  assert.ok(accounts.includes('AS "totalEarned"'));
  assert.ok(accounts.includes('GROUP BY p.id,a.id,a.username'));
  assert.ok(accounts.includes("SET game_id=$3,title=$4,description=$5,product_type=$6,price_bytes=$7"));
  assert.ok(app.includes('loadExperienceInventory: async (gameId = \'\') =>'));
  assert.ok(app.includes("experienceProductId"));
  assert.ok(app.includes("loadExperienceInventoryFor(game.id)"));
  assert.ok(app.includes("loadExperienceInventoryFor(selectedServerGame.id)"));
  assert.ok(app.includes("getPlayerInventory: () => currentExperienceInventory"));
  assert.ok(app.includes("'PRODUCT ID · ' + product.id"));
  assert.ok(app.includes("Edit draft"));

});


test('Portal server supports shared multi-instance public room routing and orphan lobby recovery', async () => {
  const cluster = await readFile(new URL('../server/cluster-bus.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server/server.js', import.meta.url), 'utf8');
  const roomHub = await readFile(new URL('../server/room-hub.js', import.meta.url), 'utf8');
  const accounts = await readFile(new URL('../server/accounts.js', import.meta.url), 'utf8');

  assert.ok(cluster.includes("const CHANNEL = 'portal_cluster_bus'"));
  assert.ok(cluster.includes("LISTEN ' + CHANNEL"));
  assert.ok(cluster.includes('pg_notify($1,$2)'));
  assert.ok(cluster.includes('MAX_NOTIFY_BYTES = 7800'));
  assert.ok(cluster.includes('portal_cluster_rooms'));
  assert.ok(cluster.includes('portal_server_instances'));
  assert.ok(cluster.includes('FOR UPDATE OF r SKIP LOCKED'));
  assert.ok(cluster.includes('async findAvailableRoom(gameId)'));
  assert.ok(cluster.includes('async listAccountPresence(accountIds = [])'));
  assert.ok(cluster.includes('async isAccountInGame(accountId, gameId)'));
  assert.ok(cluster.includes('async isInstanceAlive(instanceId)'));
  assert.ok(cluster.includes('lastRoomSnapshot'));
  assert.ok(server.includes("kind: 'peer_open'"));
  assert.ok(server.includes("kind: 'peer_message'"));
  assert.ok(server.includes("kind: 'peer_ping'"));
  assert.ok(server.includes("kind: 'peer_disconnect'"));
  assert.ok(server.includes('remotePeerSweepTimer'));
  assert.ok(server.includes('getActiveConnections: () => activePeers.size + remotePeers.size'));
  assert.ok(server.includes("handleAccountRequest(req, res, pathname, hub, clusterBus)"));
  assert.ok(roomHub.includes('persistent: Boolean(isPublic)'));
  assert.ok(roomHub.includes('restorePersistentRoom(rawRoomCode, rawGameId'));
  assert.ok(roomHub.includes('listClusterRooms()'));
  assert.ok(accounts.includes('portal_cluster_rooms'));
});


test('Portal vehicle load diagnostics expose visible mesh, triangle and dimension data', async () => {
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  const nexus = await readFile(new URL('../portal-web/js/universe-3d.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  assert.ok(renderer.includes('meshCount: visibleVehicleMeshes.length'));
  assert.ok(renderer.includes('triangleCount'));
  assert.ok(renderer.includes("pipeline: 'planet-webgl'"));
  assert.ok(nexus.includes('vehicleMeshCount'));
  assert.ok(nexus.includes('vehicleTriangleCount'));
  assert.ok(nexus.includes('pipeline: "nexus-three"'));
  assert.ok(html.includes("detail.triangleCount"));
  assert.ok(html.includes("' visible meshes'"));
});


test('Portal restores an embedded base-colour texture from the GLTF parser when a material map is missing', async () => {
  const texture = { colorSpace: '', needsUpdate: false };
  const material = { map: null, needsUpdate: false };
  const mesh = { isMesh: true, material };
  const scene = { traverse(callback) { callback(mesh); } };
  const parser = {
    json: {
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      textures: [{}],
      images: [{ bufferView: 0 }]
    },
    associations: new Map([[material, { materials: 0 }]]),
    async assignTexture(params, slot, textureInfo, colorSpace) {
      assert.equal(slot, 'map');
      assert.equal(textureInfo.index, 0);
      assert.equal(colorSpace, 'srgb');
      params.map = texture;
      return texture;
    }
  };
  const result = await restorePortalRoadCarBaseColorMaps({ scene, parser }, { SRGBColorSpace: 'srgb' });
  assert.equal(material.map, texture);
  assert.equal(texture.colorSpace, 'srgb');
  assert.equal(texture.needsUpdate, true);
  assert.equal(material.needsUpdate, true);
  assert.equal(result.glbBaseColorMaterialCount, 1);
  assert.equal(result.glbEmbeddedImageCount, 1);
  assert.equal(result.restoredBaseColorMapCount, 1);
});

test('Portal falls back to the GLTF texture dependency when assignTexture rejects', async () => {
  const texture = { colorSpace: '', needsUpdate: false };
  const material = { map: null, needsUpdate: false };
  const mesh = { isMesh: true, material };
  const scene = { traverse(callback) { callback(mesh); } };
  const parser = {
    json: {
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      textures: [{}],
      images: [{ bufferView: 0 }]
    },
    associations: new Map([[material, { materials: 0 }]]),
    async assignTexture() {
      throw new Error('simulated material-parameter assignment failure');
    },
    async getDependency(type, index) {
      assert.equal(type, 'texture');
      assert.equal(index, 0);
      return texture;
    }
  };
  const result = await restorePortalRoadCarBaseColorMaps({ scene, parser }, { SRGBColorSpace: 'srgb' });
  assert.equal(material.map, texture);
  assert.equal(texture.colorSpace, 'srgb');
  assert.equal(texture.needsUpdate, true);
  assert.equal(material.needsUpdate, true);
  assert.equal(result.restoredBaseColorMapCount, 1);
});

test('Portal directly decodes the embedded GLB image when the Three.js texture loader cannot', async () => {
  const material = { map: null, needsUpdate: false };
  const mesh = { isMesh: true, material };
  const scene = { traverse(callback) { callback(mesh); } };
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]).buffer;
  const parser = {
    json: {
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      textures: [{ source: 0, sampler: 0 }],
      samplers: [{ wrapS: 33071, wrapT: 10497, magFilter: 9729, minFilter: 9987 }],
      images: [{ bufferView: 0, mimeType: 'image/png' }]
    },
    associations: new Map([[material, { materials: 0 }]]),
    async assignTexture() { throw new Error('simulated Three.js texture loader failure'); },
    async getDependency(type, index) {
      if (type === 'texture') throw new Error('simulated texture decode failure');
      assert.equal(type, 'bufferView');
      assert.equal(index, 0);
      return bytes;
    }
  };
  class Texture {
    constructor(image) {
      this.image = image;
      this.offset = { set(x, y) { this.x = x; this.y = y; } };
      this.repeat = { set(x, y) { this.x = x; this.y = y; } };
      this.needsUpdate = false;
    }
    updateMatrix() {}
  }
  const bitmap = { width: 256, height: 128 };
  const THREE = {
    SRGBColorSpace: 'srgb',
    ClampToEdgeWrapping: 1001,
    MirroredRepeatWrapping: 1002,
    RepeatWrapping: 1000,
    NearestFilter: 1003,
    LinearFilter: 1006,
    NearestMipmapNearestFilter: 1004,
    LinearMipmapNearestFilter: 1005,
    NearestMipmapLinearFilter: 1007,
    LinearMipmapLinearFilter: 1008,
    Texture
  };
  let decodedBlobType = '';
  const result = await restorePortalRoadCarBaseColorMaps(
    { scene, parser },
    THREE,
    { createImageBitmap: async (blob) => {
      decodedBlobType = blob.type;
      assert.equal(blob.size, 8);
      return bitmap;
    } }
  );
  assert.equal(decodedBlobType, 'image/png');
  assert.equal(material.map.image, bitmap);
  assert.equal(material.map.flipY, false);
  assert.equal(material.map.colorSpace, 'srgb');
  assert.equal(material.map.wrapS, THREE.ClampToEdgeWrapping);
  assert.equal(material.map.wrapT, THREE.RepeatWrapping);
  assert.equal(material.map.needsUpdate, true);
  assert.equal(material.needsUpdate, true);
  assert.equal(result.restoredBaseColorMapCount, 1);
});

test('planet vehicle anchors render real sedan and textured hatchback GLBs without stretching to physics boxes', async () => {
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const sw = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');
  const server = await readFile(new URL('../server/server.js', import.meta.url), 'utf8');
  assert.ok(renderer.includes("canvas.getContext('webgl2'"));
  assert.ok(renderer.includes('new THREE.WebGLRenderer({'));
  assert.ok(renderer.includes('context: this.gl'));
  assert.ok(renderer.includes('async function preparePortalRoadCar(gltf, THREE, targetLength = 4.6)'));
  assert.ok(renderer.includes('new THREE.GLTFLoader()') || renderer.includes('new portalThree.GLTFLoader()'));
  assert.ok(renderer.includes('/api/universe/vehicles/modern-sedan?asset=blue-sedan-car-v1'));
  assert.ok(renderer.includes('/api/universe/vehicles/hot-hatch?asset=blue-hatchback-car-v1'));
  assert.ok(renderer.includes('url: "/api/universe/vehicles/modern-sedan?asset=blue-sedan-car-v1"'));
  assert.ok(renderer.includes('url: "/api/universe/vehicles/hot-hatch?asset=blue-hatchback-car-v1"'));
  assert.ok(renderer.includes('resourceBaseUrl: "https://mint.gg/free-3d-models/download/"'));
  assert.ok(renderer.includes('loader.setResourcePath(asset.resourceBaseUrl)'));
  assert.ok(renderer.includes('baseColorTextureCount'));
  assert.ok(renderer.includes('material.map.needsUpdate = true'));
  assert.ok(renderer.includes('function portalRoadCarTextureStats(root)'));
  assert.ok(renderer.includes('restorePortalRoadCarBaseColorMaps'));
  assert.ok(renderer.includes('parser.assignTexture'));
  assert.ok(renderer.includes('assignmentError = error'));
  assert.ok(renderer.includes('decodePortalRoadCarEmbeddedImage'));
  assert.ok(renderer.includes('new THREE.Texture(image)'));
  assert.ok(renderer.includes('assetErrors.join(" | ")'));
  assert.ok(renderer.includes('glbBaseColorMaterialCount'));
  assert.ok(!renderer.includes('retrying the original CC0 GLB'));
  assert.ok(renderer.includes('decodedMaterialTextureCount'));
  assert.ok(renderer.includes('const result = await this.loadPortalVehicleModel'));
  assert.ok(renderer.includes('baseColorImageCount'));
  assert.ok(renderer.includes('textureStats: prepared.map'));
  assert.ok(renderer.includes('nativeVehicleTemplates'));
  assert.ok(renderer.includes('"nexus-drift-skiff"'));
  assert.ok(renderer.includes('"portal-pulse-courier"'));
  assert.ok(renderer.includes('this.renderNativeVehicleModels(scene, this.cameraEye, this.cameraTarget'));
  assert.ok(renderer.includes('renderer.autoClear = false'));
  assert.ok(renderer.includes('renderer.setViewport(0, 0, width, height)'));
  assert.ok(renderer.includes('this.nativeVehicleRenderer?.setSize(w,h,false)'));
  assert.ok(!renderer.includes('renderer.setSize(width, height, false)'));
  assert.ok(renderer.includes('renderer.render(vehicleScene, vehicleCamera)'));
  assert.ok(renderer.includes('nativeVehicleGpuReportSent'));
  assert.ok(renderer.includes('nativeVehicleModelsReady'));
  assert.ok(renderer.includes('const vehicleModelsAvailable = Boolean(templates?.size && this.nativeVehicleModelsReady);'));
  assert.ok(renderer.includes('const avatarModelsAvailable = Boolean(this.nativeAvatarModelsReady && this.nativeAvatarTemplates?.size);'));
  assert.ok(renderer.includes('(!vehicleModelsAvailable && !avatarModelsAvailable && !phoneJoyConHands)'));
  assert.ok(renderer.includes('this.nativeVehicleModelsReady = true'));
  assert.ok(renderer.includes('portal:vehicle-render-status'));
  assert.ok(app.includes('portalVehicleRenderDiagnostic'));
  assert.ok(app.includes('appendPortalVehicleRenderDiagnostic'));
  assert.ok(sw.includes("portal-online-play-1.4.5"));
  assert.ok(renderer.includes('renderer.info?.render?.calls'));
  assert.ok(renderer.includes('geometry.attributes?.uv'));
  assert.ok(renderer.includes('vehicleEntityNames'));
  assert.ok(renderer.includes('stage: renderError ? "threw" : "rendered"'));
  assert.ok(app.includes("portal:vehicle-render-status"));
  assert.ok(app.includes("Scene vehicle entities:"));
  assert.ok(app.includes("GPU car pass:"));
  assert.ok(renderer.includes('group.scale.setScalar(1)'));
  assert.ok(renderer.includes('const horizontalLength = Math.max(sourceSize.x, sourceSize.z)'));
  assert.ok(server.includes("'modern-sedan': 'https://mint.gg/free-3d-models/download/blue-sedan-car.glb'"));
  assert.ok(server.includes("'hot-hatch': 'https://mint.gg/free-3d-models/download/blue-hatchback-car.glb'"));
  assert.ok(server.includes('function inspectPortalGlbMaterials(bytes)'));
  assert.ok(server.includes('baseColorMaterialCount'));
  assert.ok(!renderer.includes('createPortalHoverVehicle'));
});
