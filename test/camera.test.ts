import test from 'node:test';
import assert from 'node:assert/strict';
import { toScreen, toGround, footprint } from '../src/app/camera.ts';

test('flat camera is the old 2D map', () => {
  const cam = { tilt: 0, bearing: 0, dist: 2000 }, p = toScreen(cam, 100, -50);
  assert.deepEqual([p.x, p.y, p.s], [100, -50, 1]);
  assert.deepEqual(footprint(cam, 800, 600), { left: -400, top: -300, width: 800, height: 600 });
});
test('screen and ground positions agree, and the canvas covers the screen', () => {
  for (const [w, h] of [[390, 844], [1280, 800], [2560, 1080]]) for (const tilt of [0, 30, 60]) for (const bearing of [0, 45, 200]) {
    const cam = { tilt, bearing, dist: h * 2.5 }, f = footprint(cam, w, h);
    for (const [x, y] of [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]) {
      const [dx, dy] = toGround(cam, x, y), p = toScreen(cam, dx, dy);
      assert.ok(Math.hypot(p.x - x, p.y - y) < 1e-6);
      const [gx, gy] = toGround({ ...cam, bearing: 0 }, x, y);
      assert.ok(gx >= f.left - 1 && gx <= f.left + f.width + 1 && gy >= f.top - 1 && gy <= f.top + f.height + 1, `${w}x${h} ${tilt} ${bearing}`);
    }
  }
});
