import test from 'node:test';
import assert from 'node:assert/strict';
import { parseScene } from '../portal-web/js/scene.js';
import { sceneToCpworld } from '../server/platform-services.js';

function world(version, rows, terrain = 'TERRAIN 0 2 2 2\n0 0 0 0') {
  return `CODEPILOT_SCENE ${version}
${rows.length}
${rows.join('\n')}
${terrain}
`;
}

test('reads version 3 shape, colour and material properties', () => {
  const scene = parseScene(world(3, [
    '1 1 "Spawn" 0 0 5 0 0 0 1 1 1 box -1 -1 -1 standard',
    '2 1 "Glass Ball" 4 2 -3 0 0 0 2 2 2 sphere 0.12 0.45 0.9 glass',
    '3 1 "Metal Cylinder" 0 1 0 0 0 0 1 3 1 cylinder 0.4 0.5 0.6 metal',
    '4 1 "Ramp" 0 0 0 0 0 0 4 1 4 wedge 0.2 0.7 0.3 neon'
  ], 'TERRAIN 1 2 2 2\n0 1 2 3'));
  assert.equal(scene.version, 3);
  assert.deepEqual(scene.entities.map(entity => entity.shape), ['box','sphere','cylinder','wedge']);
  assert.deepEqual(scene.entities[0].color, null);
  assert.deepEqual(scene.entities[1].color, [0.12,0.45,0.9]);
  assert.equal(scene.entities[1].material, 'glass');
  assert.equal(scene.entities[2].material, 'metal');
  assert.equal(scene.entities[3].material, 'neon');
  assert.equal(scene.terrain.enabled, true);
  assert.deepEqual(scene.terrain.heights, [0,1,2,3]);
});

test('older version 2 scenes remain compatible', () => {
  const scene = parseScene(world(2, [
    '1 1 "Spawn" 0 0 5 0 0 0 1 1 1',
    '2 1 "Old Block" 0 1 0 0 0 0 2 2 2'
  ]));
  assert.equal(scene.entities[1].shape, 'box');
  assert.equal(scene.entities[1].color, null);
  assert.equal(scene.entities[1].material, 'standard');
});

test('rejects unsupported version 3 shapes and materials', () => {
  assert.throws(() => parseScene(world(3, [
    '1 1 "Bad Shape" 0 0 0 0 0 0 1 1 1 pyramid -1 -1 -1 standard'
  ])), /unsupported shape/i);
  assert.throws(() => parseScene(world(3, [
    '1 1 "Bad Material" 0 0 0 0 0 0 1 1 1 box 0.2 0.3 0.4 liquid'
  ])), /unsupported material/i);
});


test('publishing conversion preserves custom geometry and appearance in Portal Player scenes', () => {
  const serialized = sceneToCpworld({
    entities: [
      { id: 1, active: true, name: 'Spawn', position: [0,0,4], rotation: [0,0,0], scale: [1,1,1] },
      { id: 2, active: true, name: 'Blue Sphere', position: [2,3,0], rotation: [0,0,0], scale: [2,2,2], shape: 'sphere', color: [0.1,0.3,0.9], material: 'glass' }
    ],
    terrain: { enabled: true, width: 2, depth: 2, cellSize: 2, heights: [0,1,2,3] }
  });
  const scene = parseScene(serialized);
  assert.equal(serialized.startsWith('CODEPILOT_SCENE 3'), true);
  assert.equal(scene.entities[1].shape, 'sphere');
  assert.deepEqual(scene.entities[1].color, [0.1,0.3,0.9]);
  assert.equal(scene.entities[1].material, 'glass');
  assert.deepEqual(scene.terrain.heights, [0,1,2,3]);
});

test('publishing conversion rejects unsupported object materials', () => {
  assert.throws(() => sceneToCpworld({
    entities: [{ id: 1, name: 'Invalid', position: [0,0,0], rotation: [0,0,0], scale: [1,1,1], shape: 'box', material: 'liquid' }]
  }), /unsupported object material/i);
});
