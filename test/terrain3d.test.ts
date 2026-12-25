import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REGION, NO_DATA, regionOf, localOf, decodeRegion, heightAt, belowSurface, lodStep, buildMesh, buildBlocks, project3, unproject3 } from '../src/terrain3d/core.ts';
import { toScreen } from '../src/app/camera.ts';
import { TerrainStore } from '../src/terrain3d/store.ts';

const flat = (h: number) => new Int16Array(REGION * REGION).fill(h);
const wait = () => new Promise(r => setTimeout(r, 20));

test('отрицательные координаты', () => {
  assert.deepEqual([regionOf(-1), localOf(-1), regionOf(-512), localOf(-512), regionOf(-512.5)], [-1, 511, -1, 0, -2]);
});
test('декодирование Int16 LE и пропуски', () => {
  const buf = new ArrayBuffer(524288), v = new DataView(buf);
  v.setInt16((2 * 512 + 3) * 2, -12, true); v.setInt16(0, NO_DATA, true);
  const d = decodeRegion(buf);
  assert.equal(heightAt(d, 3, 2), -12);
  assert.equal(heightAt(d, 0, 0), null);
  assert.throws(() => decodeRegion(new ArrayBuffer(4)));
});
test('граница с соседом и UV', () => {
  const m = buildMesh(flat(10), 16, { east: flat(50) });
  const i = 512 / 16; // правый верхний угол
  assert.deepEqual([m.positions[i * 3], m.positions[i * 3 + 1], m.uvs[i * 2]], [512, 51, 1]);
});
test('нет данных — нет геометрии', () => {
  assert.equal(buildMesh(flat(NO_DATA), 16).indices.length, 0);
});
test('LOD и подземный игрок', () => {
  assert.deepEqual([lodStep(0), lodStep(1000), lodStep(9999)], [1, 4, 16]);
  assert.deepEqual([belowSurface(20, 64), belowSurface(65, 64), belowSurface(0, null)], [true, false, null]);
});
test('404 кэшируется, сбой сервера сообщается', async () => {
  let errors = 0;
  const store = new TerrainStore('http://x', {
    fetchFn: (async (u: string) => new Response(null, { status: u.includes('0.0') ? 404 : 530 })) as typeof fetch,
    onError: () => errors++,
  });
  store.want(['0.0', '1.0']); await wait();
  assert.equal(store.cache.get('0.0'), null);
  assert.equal(store.cache.has('1.0'), false);
  assert.equal(errors, 1);
});
test('устаревший запрос отменяется, память освобождается', async () => {
  let aborted = false;
  const store = new TerrainStore('http://x', {
    fetchFn: ((_: string, i: RequestInit) => new Promise((_r, reject) =>
      i.signal!.addEventListener('abort', () => { aborted = true; reject(new Error('abort')); }))) as typeof fetch,
  });
  store.want(['0.0']); store.dispose(); await wait();
  assert.equal(aborted, true);
  assert.equal(store.cache.size, 0);
});
test('ступени: только горизонтальные и вертикальные грани', () => {
  const d = flat(10);
  for (let z = 0; z < REGION; z++) d.fill(20, z * REGION + 256, (z + 1) * REGION);
  const v = buildBlocks(d, 16);
  for (let i = 0; i < v.length; i += 18) {
    const same = [0, 1, 2].filter(a => v[i + a] === v[i + 6 + a] && v[i + a] === v[i + 12 + a]);
    assert.ok(same.length >= 1);
  }
  assert.equal(buildBlocks(flat(NO_DATA), 16).length, 0);
});
test('3D-камера: совпадает с 2.5D и обратима', () => {
  const v = { x: -700, z: 300, y: 70, ppb: 2, bearing: 33, tilt: 50, dist: 2000, w: 1280, h: 800 };
  const a = project3(v, -650, 70, 340), b = toScreen(v, 100, 80);
  assert.ok(Math.abs(a.x - 640 - b.x) < 1e-6 && Math.abs(a.y - 400 - b.y) < 1e-6);
  const s = project3(v, -640, 95, 310), p = unproject3(v, s.x, s.y, 95);
  assert.ok(Math.abs(p.x + 640) < 1e-6 && Math.abs(p.z - 310) < 1e-6);
});
