import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { inspectPortalModelGlb } from '../server/accounts.js';
import { canPlaceCommunityModel, canEquipImportedCharacter } from '../server/planet-ownership.js';

function makeGlb(document) {
  const jsonSource = Buffer.from(JSON.stringify(document), 'utf8');
  const jsonLength = Math.ceil(jsonSource.length / 4) * 4;
  const json = Buffer.alloc(jsonLength, 0x20);
  jsonSource.copy(json);
  const binary = Buffer.alloc(128, 0);
  const header = Buffer.alloc(12);
  header.write('glTF', 0, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + json.length + 8 + binary.length, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(json.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binaryHeader = Buffer.alloc(8);
  binaryHeader.writeUInt32LE(binary.length, 0);
  binaryHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header,jsonHeader,json,binaryHeader,binary]);
}

function validGlb(overrides = {}) {
  return makeGlb({
    asset: { version: '2.0' },
    buffers: [{ byteLength: 128 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 128 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
    ...overrides
  });
}

function riggedGlb(animation = {
  name: 'Idle',
  samplers: [{ input: 3, output: 4, interpolation: 'LINEAR' }],
  channels: [{ sampler: 0, target: { node: 1, path: 'rotation' } }]
}) {
  return validGlb({
    accessors: [
      { bufferView:0,componentType:5126,count:3,type:'VEC3' },
      { bufferView:0,componentType:5123,count:3,type:'VEC4' },
      { bufferView:0,componentType:5126,count:3,type:'VEC4' },
      { bufferView:0,componentType:5126,count:2,type:'SCALAR',min:[0],max:[1] },
      { bufferView:0,componentType:5126,count:2,type:'VEC4' }
    ],
    meshes: [{ primitives:[{attributes:{POSITION:0,JOINTS_0:1,WEIGHTS_0:2}}] }],
    nodes: [{mesh:0,skin:0},{},{},{},{}],
    skins: [{joints:[1,2,3,4]}],
    animations: [animation]
  });
}

test('Portal accepts an embedded, static GLB prop and reports its mesh metadata', () => {
  const info = inspectPortalModelGlb(validGlb(), 'prop');
  assert.equal(info.meshCount, 1);
  assert.equal(info.primitiveCount, 1);
  assert.equal(info.skinCount, 0);
});

test('Portal accepts a rigged character with a real animation channel targeting its skeleton', () => {
  const info = inspectPortalModelGlb(riggedGlb(), 'character');
  assert.equal(info.skinCount, 1);
  assert.equal(info.jointCount, 4);
  assert.equal(info.animationCount, 1);
});

test('characters, NPCs and creatures reject empty or non-skeletal animation clips', () => {
  const emptyClip = { name:'Idle', samplers:[], channels:[] };
  const meshOnlyClip = {
    name:'Idle',
    samplers:[{ input:3, output:4 }],
    channels:[{ sampler:0, target:{ node:0, path:'rotation' } }]
  };
  const brokenSampler = {
    name:'Idle',
    samplers:[{ input:99, output:4 }],
    channels:[{ sampler:0, target:{ node:1, path:'rotation' } }]
  };
  for (const category of ['character','npc','creature']) {
    assert.throws(() => inspectPortalModelGlb(riggedGlb(emptyClip), category), /playable animation channel/);
    assert.throws(() => inspectPortalModelGlb(riggedGlb(meshOnlyClip), category), /playable animation channel/);
    assert.throws(() => inspectPortalModelGlb(riggedGlb(brokenSampler), category), /playable animation channel/);
  }
});

test('characters, NPCs and creatures must contain a skinned skeleton', () => {
  for (const category of ['character','npc','creature']) {
    assert.throws(() => inspectPortalModelGlb(validGlb(), category), /real skinned mesh/);
  }
  assert.throws(() => inspectPortalModelGlb(validGlb({skins:[{joints:[0]}]}), 'npc'), /JOINTS_0, WEIGHTS_0/);
  const rigged = inspectPortalModelGlb(riggedGlb(), 'npc');
  assert.equal(rigged.skinCount,1);
});

test('Portal blocks external texture and buffer links inside uploaded GLBs', () => {
  assert.throws(() => inspectPortalModelGlb(validGlb({
    images: [{ uri: 'https://example.com/image.png' }]
  }), 'prop'), /embedded PNG, JPEG or WebP/);
  assert.throws(() => inspectPortalModelGlb(validGlb({
    buffers: [{ uri: 'https://example.com/mesh.bin', byteLength: 4 }]
  }), 'prop'), /External model files/);
});

test('Portal blocks unsupported compression and malformed GLB containers', () => {
  assert.throws(() => inspectPortalModelGlb(validGlb({
    extensionsUsed: ['KHR_draco_mesh_compression']
  }), 'prop'), /compression extension/);
  const broken = Buffer.from(validGlb());
  broken.writeUInt32LE(broken.length + 8, 8);
  assert.throws(() => inspectPortalModelGlb(broken, 'prop'), /glTF 2.0 binary model/);
});

test('only approved models can be placed and another creator needs planet opt-in', () => {
  assert.equal(canPlaceCommunityModel({
    actorId:'owner',planetOwnerId:'owner',modelOwnerId:'owner',
    modelStatus:'draft',allowCommunityModels:false
  }), false);
  assert.equal(canPlaceCommunityModel({
    actorId:'owner',planetOwnerId:'owner',modelOwnerId:'creator',
    modelStatus:'approved',allowCommunityModels:false
  }), true);
  assert.equal(canPlaceCommunityModel({
    actorId:'owner',planetOwnerId:'owner',modelOwnerId:'owner',
    modelStatus:'approved',allowCommunityModels:false
  }), true);
  assert.equal(canPlaceCommunityModel({
    actorId:'creator',planetOwnerId:'owner',modelOwnerId:'creator',
    modelStatus:'approved',allowCommunityModels:false
  }), false);
  assert.equal(canPlaceCommunityModel({
    actorId:'creator',planetOwnerId:'owner',modelOwnerId:'creator',
    modelStatus:'approved',allowCommunityModels:true
  }), true);
});

test('Portal model API stores assets, moderates uploads and exposes the placement route', async () => {
  const accounts = await readFile(new URL('../server/accounts.js',import.meta.url),'utf8');
  const html = await readFile(new URL('../portal-web/index.html',import.meta.url),'utf8');
  const moduleSource = await readFile(new URL('../portal-web/js/portal-model-library.js',import.meta.url),'utf8');
  const renderer = await readFile(new URL('../portal-web/js/renderer.js',import.meta.url),'utf8');
  assert.match(accounts,/CREATE TABLE IF NOT EXISTS portal_model_assets/);
  assert.match(accounts,/creator_confirmed_rights BOOLEAN NOT NULL DEFAULT FALSE/);
  assert.match(accounts,/rightsConfirmed/);
  assert.match(accounts,/CREATE TABLE IF NOT EXISTS portal_planet_model_placements/);
  assert.match(accounts,/status='pending'/);
  assert.match(accounts,/authorizePortalModelPlacement/);
  assert.match(html,/portalModelPreviewCanvas/);
  assert.match(html,/portalModelModerationQueue/);
  assert.match(moduleSource,/\/api\/creator\/models/);
  assert.match(moduleSource,/\/api\/universe\/planets/);
  assert.match(renderer,/syncNativePlanetModels/);
});


test('only the creator own approved animated human character can be equipped as a player avatar', () => {
  const allowed = {
    actorId:'creator-a', modelOwnerId:'creator-a', modelStatus:'approved',
    category:'character', animationCount:2
  };
  assert.equal(canEquipImportedCharacter(allowed), true);
  assert.equal(canEquipImportedCharacter({ ...allowed, modelOwnerId:'creator-b' }), false);
  assert.equal(canEquipImportedCharacter({ ...allowed, modelStatus:'pending' }), false);
  assert.equal(canEquipImportedCharacter({ ...allowed, category:'npc' }), false);
  assert.equal(canEquipImportedCharacter({ ...allowed, animationCount:0 }), false);
});

test('avatar editor and renderer use approved imported player character models', async () => {
  const accounts = await readFile(new URL('../server/accounts.js',import.meta.url),'utf8');
  const avatarCreator = await readFile(new URL('../portal-web/js/avatar-creator.js',import.meta.url),'utf8');
  const renderer = await readFile(new URL('../portal-web/js/renderer.js',import.meta.url),'utf8');
  const html = await readFile(new URL('../portal-web/index.html',import.meta.url),'utf8');
  assert.match(accounts,/canEquipImportedCharacter/);
  assert.match(accounts,/selections\.customModelId = customModelId/);
  assert.match(accounts,/category,status,animation_count AS "animationCount"/);
  assert.match(avatarCreator,/\/api\/creator\/models/);
  assert.match(avatarCreator,/customModelId: customModelId \|\| null/);
  assert.match(renderer,/\/api\/universe\/models\//);
  assert.match(renderer,/avatarTemplateKey/);
  assert.match(renderer,/nativeAvatarModelRequests/);
  assert.match(html,/portalAvatarCharacterModels/);
});


test('multiplayer preserves a valid imported avatar model ID while keeping the five body-part fields filtered', async () => {
  const roomHub = await readFile(new URL('../server/room-hub.js',import.meta.url),'utf8');
  assert.match(roomHub,/value\?\.customModelId/);
  assert.match(roomHub,/avatar\.customModelId = customModelId/);
  assert.match(roomHub,/0-9a-f\]\{8\}/);
});
