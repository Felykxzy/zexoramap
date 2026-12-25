import test from 'node:test';
import assert from 'node:assert/strict';
import { select, level, QUALITY } from '../src/app/lod.ts';
const view = { x: -700, z: 300, ppb: .6 };
test('retina screens get native tiles', () => { assert.equal(level(3, .5), 2); assert.equal(level(3, .5 * 2), 3); });
test('near ground is at least as detailed as far ground, within the limit', () => {
  for (const bearing of [0, 130]) for (const q of Object.values(QUALITY)) {
    const list = select({ tilt: 60, bearing, dist: 2000 }, view, 1280, 800, 3, q.dpr, q.leaves);
    assert.ok(list.length && list.length <= q.leaves);
    const by = [...list].sort((a, b) => a.d - b.d); assert.ok(by[0].z >= by.at(-1)!.z);
  }
});
