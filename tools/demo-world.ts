/** Generates an artificial DEMO world in the real Java 1.21 Anvil format. It is not the user's server. */
import { writeFileSync } from 'node:fs';
import { zipSync } from 'fflate';
import { chunkNbt, regionFile, type DemoSection } from './nbt-write.ts';

export type Gen = (x: number, y: number, z: number) => string;
export function buildRegion(rx: number, rz: number, size: number, minY: number, maxY: number, gen: Gen, biome: (x: number, z: number) => string) {
  const chunks = new Map<number, Buffer>(), from = rx < 0 ? 32 - size : 0, fromZ = rz < 0 ? 32 - size : 0;
  for (let cz = fromZ; cz < fromZ + size; cz++) for (let cx = from; cx < from + size; cx++) {
    const sections: DemoSection[] = [];
    for (let sy = minY >> 4; sy < maxY >> 4; sy++) {
      const names = ['air'], blocks = new Uint16Array(4096);
      for (let i = 0; i < 4096; i++) {
        const n = gen(rx * 512 + cx * 16 + (i & 15), sy * 16 + (i >> 8), rz * 512 + cz * 16 + ((i >> 4) & 15));
        let k = names.indexOf(n); if (k < 0) k = names.push(n) - 1; blocks[i] = k;
      }
      if (names.length === 1) continue;
      sections.push({ y: sy, blocks, biome: biome(rx * 512 + cx * 16, rz * 512 + cz * 16), palette: names.map(n => ({ name: n })) });
    }
    chunks.set(cx + cz * 32, chunkNbt(sections));
  }
  return regionFile(chunks);
}

const hash = (x: number, z: number) => { const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return s - Math.floor(s); };
const height = (x: number, z: number) => Math.round(68 + Math.sin(x / 41) * 6 + Math.cos(z / 33) * 5 + Math.sin((x + z) / 19) * 2 + Math.max(0, 26 - Math.hypot(x - 130, z + 110) / 3));
const overworld: Gen = (x, y, z) => {
  const h = Math.hypot(x, z) < 46 ? 70 : height(x, z);
  // Demo buildings around the origin.
  if (Math.abs(x) <= 8 && Math.abs(z + 6) <= 6 && y > 70 && y <= 82) {
    const wall = Math.abs(x) === 8 || Math.abs(z + 6) === 6;
    if (y <= 76 && wall) return y >= 73 && y <= 74 && (x + z) % 4 === 0 ? 'glass' : Math.abs(x) === 8 && Math.abs(z + 6) === 6 ? 'oak_log' : 'oak_planks';
    if (y > 76 && Math.abs(z + 6) === 82 - y) return 'bricks';
  }
  const tx = x - 24, tz = z - 14, r = Math.hypot(tx, tz);
  if (r < 6 && y > 70 && y < 100) return r > 4.6 ? (y % 6 < 2 && (tx === 0 || tz === 0) ? 'glass' : 'stone_bricks') : y === 98 ? 'glowstone' : 'air';
  if (r < 7 && y >= 100 && y < 108) return r < 108 - y ? 'red_wool' : 'air';
  if (y === 70 && h === 70 && Math.abs(x) < 3 && z > -1 && z < 40) return 'dirt_path';
  if (y === 71 && h === 70 && Math.abs(x) === 4 && z > 0 && z < 40) return z % 8 === 0 ? 'torch' : 'oak_fence';
  if (y > h) {
    if (y <= 63) return 'water';
    const gx = Math.floor(x / 9) * 9 + 4, gz = Math.floor(z / 9) * 9 + 4, gh = height(gx, gz);
    if (Math.hypot(x, z) > 52 && hash(gx, gz) < .28 && gh > 65) {
      if (x === gx && z === gz && y <= gh + 5) return 'oak_log';
      if (y >= gh + 3 && y <= gh + 7 && Math.abs(x - gx) + Math.abs(z - gz) + Math.abs(y - gh - 5) <= 3) return 'oak_leaves';
    }
    if (y === h + 1 && h > 64 && hash(x, z) < .06) return hash(z, x) < .3 ? 'poppy' : 'short_grass';
    return 'air';
  }
  if (y === h) return h < 65 ? 'sand' : h > 92 ? 'snow_block' : 'grass_block';
  return y > h - 3 ? 'dirt' : 'stone';
};
const nether: Gen = (x, y, z) => {
  const floor = 38 + Math.round(Math.sin(x / 17) * 8 + Math.cos(z / 23) * 7);
  if (y <= floor) return y === floor && hash(x, z) < .02 ? 'glowstone' : 'netherrack';
  if (y <= 33) return 'lava';
  return y > 112 + Math.sin(x / 11) * 4 ? 'netherrack' : 'air';
};
const end: Gen = (x, y, z) => {
  const r = Math.hypot(x, z);
  if (r < 100 && y <= 60 && y > 60 - (100 - r) / 3) return 'end_stone';
  return r > 28 && r < 34 && hash(Math.floor(x / 5), Math.floor(z / 5)) < .2 && y > 60 && y < 88 ? 'obsidian' : 'air';
};

export function demoWorld() {
  const files: Record<string, Uint8Array> = {};
  for (const rz of [-1, 0]) for (const rx of [-1, 0]) files[`world/region/r.${rx}.${rz}.mca`] = buildRegion(rx, rz, 14, 32, 112, overworld, x => (x > 140 ? 'taiga' : 'plains'));
  files['world_nether/DIM-1/region/r.0.0.mca'] = buildRegion(0, 0, 8, 16, 128, nether, () => 'nether_wastes');
  files['world_the_end/DIM1/region/r.0.0.mca'] = buildRegion(0, 0, 8, 16, 96, end, () => 'the_end');
  return zipSync(files, { level: 1 });
}
if (process.argv[1]?.endsWith('demo-world.ts')) writeFileSync(process.argv[2] ?? 'demo.zip', demoWorld());
