import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayer } from '../portal-web/js/player-runtime.js';

for (const shape of ['sphere', 'cylinder']) {
  test(shape + ' collision uses a rounded footprint rather than a square corner', () => {
    const scene = {
      entities: [
        { id: 1, active: true, name: 'Spawn', position: [1.2,0,1.2], rotation: [0,0,0], scale: [1,1,1] },
        { id: 2, active: true, name: 'Round Part', shape, position: [0,.9,0], rotation: [0,0,0], scale: [2,2,2] }
      ],
      terrain: { enabled: false, width: 2, depth: 2, cellSize: 2, heights: [0,0,0,0] }
    };
    const player = createPlayer(scene);
    assert.deepEqual(player.position, [1.2,.9,1.2]);
  });
}

test('box collision keeps its existing rectangular footprint', () => {
  const scene = {
    entities: [
      { id: 1, active: true, name: 'Spawn', position: [1.2,0,1.2], rotation: [0,0,0], scale: [1,1,1] },
      { id: 2, active: true, name: 'Block', shape: 'box', position: [0,.9,0], rotation: [0,0,0], scale: [2,2,2] }
    ],
    terrain: { enabled: false, width: 2, depth: 2, cellSize: 2, heights: [0,0,0,0] }
  };
  const player = createPlayer(scene);
  assert.notDeepEqual(player.position, [1.2,.9,1.2]);
});
