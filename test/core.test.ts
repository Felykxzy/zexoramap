import test from 'node:test';
import assert from 'node:assert/strict';
import { convert, classify, fillHidden, type Manifest } from '../src/core/convert.ts';
import { unpack, readChunk } from '../src/core/chunk.ts';
import { decodeTile, encodeTile, idx, W } from '../src/core/tile.ts';
import { gunzip } from '../src/core/bytes.ts';
import { pack } from '../tools/nbt-write.ts';
import { buildRegion, demoWorld } from '../tools/demo-world.ts';
import { zipSync } from 'fflate';

const collect = async (zip: Uint8Array, previous?: Record<string, Uint8Array>) => {
  const files: Record<string, Uint8Array> = {}; let reads = 0;
  const m = await convert(new Blob([zip as BlobPart]), {
    write: (p, d) => { files[p] = d; },
    previous: previous ? { manifest: JSON.parse(new TextDecoder().decode(previous['manifest.json'])) as Manifest, read: async p => { reads++; return previous[p] ?? null; } } : undefined,
  });
  return { m, files, reads };
};

test('unpacks packed long arrays for every bit width', () => {
  for (let bits = 1; bits <= 12; bits++) {
    const v = Array.from({ length: 4096 }, (_, i) => (i * 7) % (1 << bits));
    assert.deepEqual([...unpack(pack(v, bits), bits, 4096)], v);
  }
});
test('recognises old, Paper and 26.1+ dimension folders', () => {
  const d = (p: string) => classify(p)?.dim;
  assert.equal(d('world/region/r.0.0.mca'), 'overworld');
  assert.equal(d('world_nether/DIM-1/region/r.0.0.mca'), 'nether');
  assert.equal(d('world_the_end/DIM1/region/r.-1.2.mca'), 'end');
  assert.equal(d('world/dimensions/minecraft/the_nether/region/r.0.0.mca'), 'nether');
  assert.equal(d('world/dimensions/minecraft/overworld/region/r.0.0.mca'), 'overworld');
  assert.equal(d('world/entities/r.0.0.mca'), undefined);
  assert.equal(d('world/dimensions/mymod/moon/region/r.0.0.mca'), undefined);
});
test('reads block ids from a real-format region', async () => {
  const region = buildRegion(0, 0, 1, 0, 16, (x, y) => (y === 3 && x === 5 ? 'gold_block' : y < 3 ? 'stone' : 'air'), () => 'plains');
  const c = (await readChunk(region, 0, 0))!, s = c.sections.get(0)!;
  const v = unpack(s.data!, 4, 4096);
  assert.equal(s.palette[v[(3 << 8) | 5]], 'gold_block');
  assert.equal(s.palette[v[0]], 'stone');
});
test('caves are hidden, the surface is kept, tiles round-trip', () => {
  const h = 8, vox = new Uint16Array(W * W * h), pal = ['air', 'stone@hidden', 'stone'];
  for (let y = 0; y < 5; y++) for (let z = 0; z < W; z++) for (let x = 0; x < W; x++) vox[idx(x, y, z)] = 2;
  vox[idx(10, 2, 10)] = 0;
  fillHidden(vox, h, pal);
  assert.equal(vox[idx(10, 2, 10)], 1, 'cave filled');
  assert.equal(vox[idx(10, 4, 10)], 2, 'surface kept');
  const back = decodeTile(encodeTile({ minY: -64, height: h, ids: vox, biomes: new Uint8Array(W * W) }));
  assert.equal(back.minY, -64); assert.deepEqual(back.ids, vox);
});
test('imports all dimensions and reuses unchanged regions', async () => {
  const first = await collect(demoWorld());
  assert.deepEqual(Object.keys(first.m.dims).sort(), ['end', 'nether', 'overworld']);
  const tile = decodeTile(await gunzip(first.files['overworld/t/0.0.bin.gz']));
  assert.ok([...new Set(tile.ids)].some(i => first.m.palette[i] === 'bricks' || first.m.palette[i] === 'stone_bricks'), 'building present');
  const second = await collect(demoWorld(), first.files);
  assert.ok(second.reads > 0);
  assert.deepEqual(second.m.dims, first.m.dims);
  assert.deepEqual(Object.keys(second.files).sort(), Object.keys(first.files).sort());
});
test('rejects broken input with a clear message', async () => {
  await assert.rejects(collect(new Uint8Array(100)), /not a ZIP/);
  await assert.rejects(collect(zipSync({ 'a.txt': new Uint8Array(1) })), /no region/);
  await assert.rejects(collect(zipSync({ 'world/region/r.0.0.mca': new Uint8Array(12288).fill(255) })), /no readable chunks/);
});
