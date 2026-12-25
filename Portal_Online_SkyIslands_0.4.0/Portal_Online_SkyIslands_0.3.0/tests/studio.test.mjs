import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createStudioScene, serializeStudioScene, radiansToDegrees, degreesToRadians } from '../portal-web/js/studio.js';
import { parseScene } from '../portal-web/js/scene.js';

test('Portal Studio starts with a valid editable world', () => {
  const scene = createStudioScene();
  assert.equal(scene.entities.length, 2);
  assert.equal(scene.entities[0].name, 'Spawn');
  assert.equal(scene.entities[1].name, 'Baseplate');
  assert.equal(parseScene(serializeStudioScene(scene)).entities.length, 2);
});

test('Studio exports object names, active state and all transforms to cpworld', () => {
  const scene = createStudioScene();
  scene.entities.push({
    id: 3, active: false, name: 'Purple "Test" Block',
    position: [3, 4, -5], rotation: [0, 45, 0], scale: [2, 3, 4]
  });
  const exported = parseScene(serializeStudioScene(scene));
  const object = exported.entities[2];
  assert.equal(object.name, 'Purple "Test" Block');
  assert.equal(object.active, false);
  assert.deepEqual(object.position, [3, 4, -5]);
  assert.deepEqual(object.rotation, [0, 45, 0]);
  assert.deepEqual(object.scale, [2, 3, 4]);
});

test('Studio refuses duplicate IDs and zero-sized parts before export', () => {
  const duplicate = createStudioScene();
  duplicate.entities.push({ ...duplicate.entities[0], name: 'Duplicate ID' });
  assert.throws(() => serializeStudioScene(duplicate), /invalid ID or name/);
  const zeroSize = createStudioScene();
  zeroSize.entities[0].scale[1] = 0;
  assert.throws(() => serializeStudioScene(zeroSize), /zero size/);
});

test('Studio is desktop-only and not listed in mobile navigation', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  const mobileNav = html.slice(html.indexOf('<nav class=\"mobile-nav\"'));
  assert.match(html, /id=\"studioNavButton\" data-view=\"studio\"/);
  assert.match(html, /id=\"studioView\"/);
  assert.doesNotMatch(mobileNav, /data-view=\"studio\"/);
  assert.match(app, /view === 'studio'.*window\.innerWidth <= 900/s);
  assert.match(app, /studioEditor\?\.setVisible\(view === 'studio'\)/);
  assert.match(css, /#studioNavButton\s*\{\s*display:none!important;/);
  assert.match(css, /pointer:coarse/);
});

test('Studio has transform inspector, hierarchy, local draft save and playtest actions', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const studio = await readFile(new URL('../portal-web/js/studio.js', import.meta.url), 'utf8');
  assert.match(html, /id=\"studioHierarchy\"/);
  assert.match(html, /data-transform=\"position\.0\"/);
  assert.match(html, /data-transform=\"rotation\.1\"/);
  assert.match(html, /data-transform=\"scale\.2\"/);
  assert.match(studio, /localStorage\.setItem\(STORAGE_KEY/);
  assert.match(studio, /onPlaytest\(sceneCopy, safeName\(nameField\.value\)\)/);
  assert.match(studio, /createObjectURL/);
  assert.match(studio, /readAs|file\.text\(\)/);
  assert.match(studio, /function copyScene\(scene\) \{\s*return parseScene\(serializeStudioScene\(scene\)\);\s*\}/);
});

test('Studio viewport can render without drawing a player avatar', async () => {
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  const studio = await readFile(new URL('../portal-web/js/studio.js', import.meta.url), 'utf8');
  assert.match(renderer, /options\.showLocalAvatar !== false/);
  assert.match(studio, /showLocalAvatar:\s*false/);
});


test('Studio exposes undo/redo, object search, grid snapping and keyboard editing controls', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const studio = await readFile(new URL('../portal-web/js/studio.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  assert.match(html, /id="studioUndoButton"/);
  assert.match(html, /id="studioRedoButton"/);
  assert.match(html, /id="studioSnapSize"/);
  assert.match(html, /id="studioHierarchySearch"/);
  assert.match(html, /id="studioResetViewButton"/);
  assert.match(studio, /function captureHistory\(\)/);
  assert.match(studio, /function travelHistory\(offset\)/);
  assert.match(studio, /Math\.round\(value \/ snapSize\) \* snapSize/);
  assert.match(studio, /event\.key === 'F2'/);
  assert.match(studio, /key === 'd'/);
  assert.match(css, /\.studio-snap-field/);
});

test('Studio uses a ribbon-based creator workspace with Toolbox, viewport and docked Explorer/Properties', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  const studio = await readFile(new URL('../portal-web/js/studio.js', import.meta.url), 'utf8');
  for (const tab of ['home', 'model', 'test', 'view']) {
    assert.match(html, new RegExp('data-studio-ribbon-tab="' + tab + '"'));
    assert.match(html, new RegExp('data-studio-ribbon-panel="' + tab + '"'));
  }
  assert.match(html, /id="studioToolbox"/);
  assert.match(html, /id="studioExplorerPanel"/);
  assert.match(html, /id="studioPropertiesPanel"/);
  assert.match(html, /id="studioCanvas"/);
  assert.match(html, /id="studioPlaytestButton"/);
  assert.match(html, /id="studioPublishRequestButton"/);
  assert.match(css, /\.studio-ribbon-tabs/);
  assert.match(css, /grid-template-areas:"toolbox viewport dock"/);
  assert.match(studio, /data-studio-panel-toggle/);
  assert.match(studio, /function rotateSelected\(degrees\)/);
  assert.match(studio, /function scaleSelected\(factor\)/);
  assert.match(studio, /function resetSelectedTransform\(\)/);
});

test('Studio captures the mouse only inside the viewport and releases it when Studio closes', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const studio = await readFile(new URL('../portal-web/js/studio.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  assert.match(html, /id="studioMouseLockButton"/);
  assert.match(studio, /canvas\.requestPointerLock\(\)/);
  assert.match(studio, /document\.pointerLockElement === canvas/);
  assert.match(studio, /document\.exitPointerLock\?\.\(\)/);
  assert.match(studio, /event\.movementX/);
  assert.match(studio, /pointerlockchange/);
  assert.match(studio, /pointerlockerror/);
  assert.match(studio, /if \(!visible\)[\s\S]*?exitPointerLock/);
  assert.match(css, /\.studio-canvas\.is-pointer-locked/);
});

test('Studio keeps a visible custom cursor while native mouse capture is active', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const studio = await readFile(new URL('../portal-web/js/studio.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  assert.match(html, /id="studioCapturedCursor"/);
  assert.match(html, /studioCapturedCursor[\s\S]*?<svg/);
  assert.match(studio, /function setCapturedCursorPosition\(x, y\)/);
  assert.match(studio, /capturedCursor\.hidden = !locked/);
  assert.match(studio, /capturedCursorPosition\.x \+ dx/);
  assert.match(studio, /capturedCursorPosition\.y \+ dy/);
  assert.match(studio, /visible cursor follows movement/);
  assert.match(css, /\.studio-captured-cursor/);
  assert.match(css, /pointer-events:none/);
});

test('Studio rotation inspector converts degrees to the engine radian format', () => {
  assert.equal(radiansToDegrees(Math.PI / 2), 90);
  assert.equal(degreesToRadians(90), Math.PI / 2);
  assert.equal(Math.round(radiansToDegrees(degreesToRadians(135))), 135);
});



test('Studio v4 saves and restores primitive shape, colour, material, scripts and folders', () => {
  const scene = createStudioScene();
  scene.entities.push({
    id: 8, active: true, name: 'Neon sphere', shape: 'sphere', color: '#b36cff', material: 'neon',
    position: [3, 4, -5], rotation: [0, 0, 0], scale: [2, 2, 2]
  });
  const serialized = serializeStudioScene(scene);
  assert.match(serialized, /^CODEPILOT_SCENE 4/m);
  const restored = parseScene(serialized).entities.find((entity) => entity.id === 8);
  assert.equal(restored.shape, 'sphere');
  assert.equal(restored.color, '#b36cff');
  assert.equal(restored.material, 'neon');
  assert.deepEqual(restored.position, [3, 4, -5]);
});

test('Studio remains compatible with older v2 scenes without appearance fields', () => {
  const olderScene = [
    'CODEPILOT_SCENE 2',
    '1',
    '3 1 "Legacy block" 1 2 3 0 0 0 4 5 6',
    'TERRAIN 0 2 2 2',
    '0 0',
    '0 0'
  ].join('\n');
  const legacy = parseScene(olderScene).entities[0];
  assert.equal(legacy.shape, 'block');
  assert.equal(legacy.color, 'auto');
  assert.equal(legacy.material, 'plastic');
});


test('Studio provides real primitive insertion, appearance controls and mesh rendering', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const studio = await readFile(new URL('../portal-web/js/studio.js', import.meta.url), 'utf8');
  const renderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
  for (const shape of ['block', 'sphere', 'cylinder', 'wedge']) {
    assert.match(html, new RegExp('data-studio-add="' + shape + '"'));
    assert.match(html, new RegExp('value="' + shape + '"'));
  }
  assert.match(html, /id="studioObjectColor"/);
  assert.match(html, /id="studioObjectMaterial"/);
  assert.match(studio, /function inverseRotateAndScale\(vector, entity\)/);
  assert.match(studio, /function cylinderRayDistance\(origin, direction\)/);
  assert.match(studio, /function wedgeRayDistance\(origin, direction\)/);
  assert.match(renderer, /function cylinderData\(/);
  assert.match(renderer, /function wedgeData\(/);
  assert.match(renderer, /entity\.color\),entity\.material/);
});


test('Studio v4 round-trips nested folders, terrain colour and Lua source', () => {
  const scene = createStudioScene();
  scene.folders.push(
    { id: 11, parentId: 0, name: 'Props' },
    { id: 12, parentId: 11, name: 'Animated' }
  );
  scene.terrain.enabled = true;
  scene.terrain.color = '#638c4f';
  scene.terrain.heights[0] = 1.25;
  scene.entities.push({
    id: 13, active: true, name: 'Spinner', shape: 'cylinder', color: '#b36cff', material: 'metal',
    parentId: 12,
    scriptSource: 'function onStart()\n  print("hello, portal")\n  part:SetColor("#b36cff")\n  part:MoveTo(2, 3, 4)\nend\n\nfunction onUpdate(dt)\n  part:Rotate(0, math.rad(30) * dt, 0)\nend',
    position: [2, 3, 4], rotation: [0, 0, 0], scale: [2, 2, 2]
  });
  const restored = parseScene(serializeStudioScene(scene));
  const spinner = restored.entities.find((entity) => entity.id === 13);
  assert.deepEqual(restored.folders, [
    { id: 11, parentId: 0, name: 'Props' },
    { id: 12, parentId: 11, name: 'Animated' }
  ]);
  assert.equal(spinner.parentId, 12);
  assert.match(spinner.scriptSource, /part:MoveTo\(2, 3, 4\)/);
  assert.equal(restored.terrain.color, '#638c4f');
  assert.equal(restored.terrain.heights[0], 1.25);
});


test('Studio limits folder nesting so the Explorer stays safe to render', () => {
  const scene = createStudioScene();
  scene.folders = Array.from({ length: 32 }, (_, index) => ({
    id: index + 1,
    parentId: index === 0 ? 0 : index,
    name: 'Folder ' + (index + 1)
  }));
  assert.doesNotThrow(() => serializeStudioScene(scene));
  scene.folders.push({ id: 33, parentId: 32, name: 'Too deep' });
  assert.throws(() => serializeStudioScene(scene), /32 levels/);
});

test('Studio rejects cycles in nested folder data before export', () => {
  const scene = createStudioScene();
  scene.folders = [
    { id: 1, parentId: 2, name: 'First' },
    { id: 2, parentId: 1, name: 'Second' }
  ];
  assert.throws(() => serializeStudioScene(scene), /cycle/);
});

test('Studio UI exposes folder hierarchy, terrain tools, Lua 5.4 and playtest controls', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const studio = await readFile(new URL('../portal-web/js/studio.js', import.meta.url), 'utf8');
  const app = await readFile(new URL('../portal-web/js/app.js', import.meta.url), 'utf8');
  const sw = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');
  assert.match(html, /data-studio-ribbon-tab="terrain"/);
  assert.match(html, /Lua 5\.4/);
  for (const id of ['studioNewFolderButton','studioRenameFolderButton','studioDeleteFolderButton','studioObjectFolder','studioObjectScript','studioApplyScriptButton','studioTerrainEnableButton','studioTerrainRadius','studioTerrainStrength','studioTerrainColor','studioPlaytestPauseButton','studioPlaytestRestartButton','studioPlaytestStopButton']) {
    assert.ok(html.includes('id="' + id + '"'), 'missing ' + id);
  }
  assert.match(studio, /function createFolder\(\)/);
  assert.match(studio, /function deleteSelectedFolder\(\)/);
  assert.match(studio, /function applyTerrainBrush\(event\)/);
  assert.match(studio, /async function applySelectedScript\(\)/);
  assert.match(studio, /validatePortalLua\(source\)/);
  assert.match(app, /function attachGameScripts\(scene\)/);
  assert.match(app, /scriptRuntime\?\.step\(dt\)/);
  assert.match(app, /function toggleStudioPlaytestPause\(\)/);
  assert.match(app, /returnToStudio \? 'studio' : 'discover'/);
  assert.match(sw, /portal-online-play-1\.1\.3/);
  assert.match(sw, /vendor\/portal-lua\.js/);
  assert.match(sw, /vendor\/glue\.wasm/);
});

test('Studio provides viewport selection, transform gizmos and W/E/R/F editing shortcuts', async () => {
  const html = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');
  const studio = await readFile(new URL('../portal-web/js/studio.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../portal-web/css/portal.css', import.meta.url), 'utf8');
  assert.match(html, /id="studioGizmo"/);
  assert.match(html, /data-studio-tool-mode="move"/);
  assert.match(html, /data-studio-tool-mode="rotate"/);
  assert.match(html, /data-studio-tool-mode="scale"/);
  assert.match(studio, /function raycastEntity\(clientX, clientY\)/);
  assert.match(studio, /function updateGizmo\(\)/);
  assert.match(studio, /function beginGizmoDrag\(event\)/);
  assert.match(studio, /function moveGizmoDrag\(event\)/);
  assert.match(studio, /function focusSelected\(\)/);
  assert.match(studio, /key === 'w' \|\| key === 'e' \|\| key === 'r'/);
  assert.match(studio, /if \(key === 'f'\)/);
  assert.match(studio, /event.button !== 2/);
  assert.match(css, /\.studio-gizmo/);
});
