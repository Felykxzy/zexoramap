import test from 'node:test';
import assert from 'node:assert/strict';
import { toWorld, toScreen, zoomAround, tileLevel, visibleTiles, coord, distance, hearts, facing, glideAt, retarget } from '../src/map/math.ts';
import { createTiles } from '../src/map/tiles.ts';
import { routes } from '../src/app/activity.ts';

const wait = () => new Promise(r => setTimeout(r, 5));

test('screen and world coordinates, zoom keeps the point under the finger', () => {
  const v = { x: -700, z: 300, ppb: 2 };
  const p = toWorld(v, 390, 844, 10, 20), s = toScreen(v, 390, 844, p.x, p.z);
  assert.ok(Math.abs(s.x - 10) < 1e-9 && Math.abs(s.y - 20) < 1e-9);
  zoomAround(v, 390, 844, 7, 10, 20);
  const q = toWorld(v, 390, 844, 10, 20);
  assert.ok(Math.abs(q.x - p.x) < 1e-9 && Math.abs(q.z - p.z) < 1e-9);
});
test('tile level never gives less than one image pixel per screen pixel where possible', () => {
  assert.deepEqual([tileLevel(3, 1, 1), tileLevel(3, 1, 3), tileLevel(3, .5, 1), tileLevel(3, .5, 2), tileLevel(3, .2, 1), tileLevel(3, 1 / 32, 1)], [3, 3, 2, 3, 1, 0]);
  const t = visibleTiles({ x: -1, z: -1, ppb: 1 }, 800, 600, 3, 1);
  assert.equal(t.length, 4);
  assert.ok(t.every(a => a.x === -1 || a.x === 0));
});
test('coordinates: no invented decimals, honest distances', () => {
  assert.deepEqual([coord(-12), coord(1.5), coord(3.14159)], ['-12', '1.50', '3.14']);
  assert.deepEqual(distance({ x: 0, z: 0, y: 0 }, { x: 3, z: 4, y: 12 }), { flat: 5, space: 13 });
  assert.equal(distance({ x: 0, z: 0 }, { x: 3, z: 4, y: 1 }).space, null);
  assert.deepEqual([facing(0), facing(90), facing(-90), facing(180)], ['S', 'W', 'E', 'N']);
});
test('hearts with halves', () => {
  assert.deepEqual(hearts(20).row.filter(h => h === 'full').length, 10);
  const h = hearts(7);
  assert.deepEqual(h.row.slice(0, 5), ['full', 'full', 'full', 'half', 'empty']);
  assert.equal(hearts(0).row.every(x => x === 'empty'), true);
  assert.equal(hearts(26).extra, 6);
});
test('icons glide to the new position and teleports jump', () => {
  let g = { fx: 0, fz: 0, tx: 0, tz: 0, start: 0, duration: 0 };
  g = retarget(g, 10, 0, 1000);
  assert.equal(glideAt(g, 1000).x, 0);
  assert.equal(glideAt(g, 1500).x, 5);
  assert.equal(glideAt(g, 9000).x, 10);
  assert.equal(retarget(g, 10, 0, 1200), g);
  assert.equal(glideAt(retarget(g, 500, 0, 2000), 2000).x, 500);
});
test('tiles: cancelled when off screen, never older worlds, updated on change', async () => {
  const log: string[] = [], aborted: string[] = [];
  let release = () => {};
  const gate = new Promise<void>(r => (release = r));
  let block = true, time = 0, closed = 0;
  const t = createTiles(async (path, version, signal) => {
    log.push(path + (version && '?' + version));
    signal.addEventListener('abort', () => aborted.push(path));
    if (block) await gate;
    return { close: () => closed++ } as never;
  }, () => {}, { parallel: 2, cap: 4, now: () => time });
  t.want(['/a/1', '/a/2', '/a/3']);
  assert.equal(log.length, 2);
  t.leave('/b/'); t.want(['/b/1']);
  assert.deepEqual(aborted, ['/a/1', '/a/2']);
  block = false; release(); await wait();
  assert.ok(!t.get('/a/1')?.img, 'a cancelled answer is thrown away');
  assert.ok(t.get('/b/1')?.img);
  assert.equal(closed, 2);
  t.change('/b/1', 'e.2'); t.want(['/b/1']); await wait();
  assert.equal(log.at(-1), '/b/1?e.2');
  t.change('/b/2', 'e.3'); t.want(['/b/2']); await wait();
  assert.equal(log.at(-1), '/b/2?e.3', 'a tile first seen after the change asks for the new picture');
  for (let i = 0; i < 20; i++) { time++; t.want([`/b/x${i}`]); await wait(); }
  assert.ok(t.stats().tiles <= 4, 'the cache is bounded');
});
test('tiles: a failure is retried later, not in a loop', async () => {
  let calls = 0, time = 0;
  const t = createTiles(async () => { calls++; throw new Error('down'); }, () => {}, { parallel: 2, cap: 4, now: () => time });
  for (let i = 0; i < 5; i++) { time += 100; t.want(['/a/1']); await wait(); }
  assert.equal(calls, 1);
  time += 20000; t.want(['/a/1']); await wait();
  assert.equal(calls, 2);
  t.retry(); await wait();
  assert.equal(calls, 3);
});
test('routes break on pauses, teleports and other worlds', () => {
  const s = (t: number, x: number, world = 'o', id = 'a') => ({ t, id, name: id, world, x, y: 0, z: 0, n: 1 });
  const lines = routes([s(0, 0), s(15000, 8), s(30000, 900), s(45000, 908), s(999999, 912), s(1010000, 0, 'n'), s(0, 0, 'o', 'b')]);
  assert.deepEqual(lines.map(l => l.length).sort(), [1, 1, 1, 2, 2]);
});

test('hidden tab stops queue, resumes pending refresh and ignores obsolete responses', async () => {
  const requests: AbortSignal[] = [];
  const done: (() => void)[] = [];
  const cache = createTiles(async (_, __, signal) => {
    requests.push(signal);
    await new Promise<void>(resolve => done.push(resolve));
    return {} as never;
  }, () => {}, { parallel: 1, cap: 3 });
  cache.want(['a']); done[0](); await wait();
  cache.change('a', '2'); cache.want(['a','b']);
  cache.pause(true); done[1](); await wait();
  assert.equal(requests[1].aborted, true);
  cache.pump(); assert.equal(requests.length, 2);
  cache.pause(false); assert.equal(requests.length, 3);
  cache.want([]); done[2](); await wait();
  cache.want(['a']); assert.equal(requests.length, 4);
  done[3](); await wait();
  assert.equal(cache.get('a')?.loads, 2);
  assert.equal(cache.stats().running, 0);
});
