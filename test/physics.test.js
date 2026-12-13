const test = require('node:test');
const assert = require('node:assert/strict');
const { movePlayer, toLocal, toWorld } = require('../public/physics.js');

const bunker = { id: 'test', x: 0, z: 0, rotY: 0 };

test('blocks the front wall while keeping the rear entrance open', () => {
  const outside = movePlayer(0, -3, 0, 2.4, [bunker]);
  assert.ok(outside.z < -2.13);
  assert.ok(outside.z > -2.16);

  const entered = movePlayer(0, 3, 0, -1.5, [bunker]);
  assert.equal(entered.z, 1.5);

  const occupied = movePlayer(0, 3, 0, -1.5, [bunker], ['test']);
  assert.ok(occupied.z > 2);
});

test('slides along a side wall instead of stopping diagonal movement', () => {
  const result = movePlayer(-3, 0, 2, 1, [bunker]);
  assert.ok(result.x <= -2.14);
  assert.ok(result.z > 0.8);
});

test('slides along the arena boundary without leaving the play area', () => {
  const result = movePlayer(17.5, 0, 1, 1, []);
  assert.ok(result.x <= 18 - 0.42);
  assert.ok(result.z > 0.8);
});

test('slides against bunkers rotated around the arena', () => {
  const rotatedBunker = { id: 'rotated', x: 9, z: 0, rotY: Math.PI / 2 };
  const start = toWorld(-3, 0, rotatedBunker);
  const end = toWorld(-1, 1, rotatedBunker);
  const result = movePlayer(start.x, start.z, end.x - start.x, end.z - start.z, [rotatedBunker]);
  const local = toLocal(result.x, result.z, rotatedBunker);

  assert.ok(local.x <= -2.13);
  assert.ok(local.z > 0.8);
});
