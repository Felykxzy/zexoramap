import { listZip, readEntry, type Entry } from './zip.ts';
import { readChunk, unpack, bitsFor, type Chunk } from './chunk.ts';
import { info, biomeTint, textureNames } from './blocks.ts';
import { TILE, W, idx, encodeTile } from './tile.ts';
import { gzip, png, crc32 } from './bytes.ts';

export const FORMAT = 1;
export type Dim = 'overworld' | 'nether' | 'end';
export interface RegionMeta { x: number; z: number; hash: string; tiles: string[] }
export interface DimMeta { regions: RegionMeta[]; spawn: [number, number, number] }
export interface Manifest { format: number; demo: boolean; updated: string; palette: string[]; biomes: string[]; textures: string[]; textureKey: string; dims: Partial<Record<Dim, DimMeta>> }
export interface Options {
  write: (path: string, data: Uint8Array) => Promise<void> | void;
  /** Previously published output, used to skip unchanged regions. */
  previous?: { manifest: Manifest; read: (path: string) => Promise<Uint8Array | null> };
  textures?: Blob;
  averageColor?: (png: Uint8Array) => Promise<[number, number, number]>;
  progress?: (done: number, total: number, label: string) => void;
  demo?: boolean;
}

export function classify(path: string): { dim: Dim; x: number; z: number; rank: number } | null {
  const m = /^(.*?)region\/r\.(-?\d+)\.(-?\d+)\.mca$/.exec(path);
  if (!m || path.startsWith('__MACOSX')) return null;
  const dir = '/' + m[1];
  let dim: Dim;
  if (/\/(DIM-1|dimensions\/minecraft\/the_nether)\/$/.test(dir)) dim = 'nether';
  else if (/\/(DIM1|dimensions\/minecraft\/the_end)\/$/.test(dir)) dim = 'end';
  else if (/\/dimensions\/minecraft\/overworld\/$/.test(dir)) dim = 'overworld';
  else if (/\/(dimensions|DIM-?\d+)\//.test(dir)) return null; // custom dimensions
  else dim = 'overworld';
  // Prefer the 26.1+ layout, then the shallowest folder, if several copies exist.
  return { dim, x: +m[2], z: +m[3], rank: (dir.includes('/dimensions/') ? 0 : 100) + dir.split('/').length };
}

const SKY_LIMIT: Partial<Record<Dim, number>> = { nether: 95 };
const HIDDEN = 1; // palette id for never-visible filler

export async function convert(world: Blob, o: Options): Promise<Manifest> {
  const entries = await listZip(world);
  const byDir = new Map<string, Entry>(entries.map(e => [e.name, e]));
  const found = new Map<string, { e: Entry; dim: Dim; x: number; z: number; rank: number }>();
  for (const e of entries) {
    const c = classify(e.name); if (!c || e.size < 8192) continue;
    const k = `${c.dim}/${c.x}.${c.z}`, old = found.get(k);
    if (!old || c.rank < old.rank) found.set(k, { e, ...c });
  }
  if (!found.size) throw new Error('no region/*.mca files found in this ZIP (Bedrock worlds are not supported)');

  const prev = o.previous?.manifest.format === FORMAT && !o.previous.manifest.demo === !o.demo ? o.previous.manifest : undefined;
  const texEntries = o.textures ? await listZip(o.textures) : [];
  const texByName = new Map<string, Entry>();
  for (const e of texEntries) { const m = /(?:^|\/)assets\/minecraft\/textures\/block\/([a-z0-9_]+)\.png$/.exec(e.name); if (m) texByName.set(m[1], e); }
  const textureKey = texByName.size ? String(crc32(new TextEncoder().encode([...texByName.values()].map(e => e.crc).join()))) : '';

  const palette = prev ? [...prev.palette] : ['air', 'stone@hidden'];
  const ids = new Map(palette.map((n, i) => [n, i]));
  const pid = (n: string) => {
    if (n === 'cave_air' || n === 'void_air') return 0;
    let i = ids.get(n); if (i === undefined) { i = palette.length; palette.push(n); ids.set(n, i); } return i;
  };
  const biomes = prev ? [...prev.biomes] : ['plains'];
  const bid = (n: string) => { let i = biomes.indexOf(n); if (i < 0) { if (biomes.length > 254) return 0; i = biomes.push(n) - 1; } return i; };

  const colors = new Map<string, [number, number, number]>();
  const colorOf = async (name: string) => {
    let c = colors.get(name); if (c) return c;
    const inf = info(name); c = inf.color;
    if (o.averageColor && texByName.size && !name.endsWith('@hidden')) {
      const t = textureNames(name, 'top').find(n => texByName.has(n));
      if (t) c = await o.averageColor(await readEntry(o.textures!, texByName.get(t)!));
    }
    colors.set(name, c); return c;
  };

  const out: Manifest = { format: FORMAT, demo: !!o.demo, updated: new Date().toISOString(), palette, biomes, textures: [], textureKey, dims: {} };
  const regionCache = new Map<string, Uint8Array>();
  const chunkCache = new Map<string, Chunk | null>();
  const regionData = async (key: string) => {
    let d = regionCache.get(key);
    if (!d) { d = await readEntry(world, found.get(key)!.e); regionCache.set(key, d); if (regionCache.size > 6) regionCache.delete(regionCache.keys().next().value!); }
    return d;
  };
  let warned = 0, lastError = '';
  const chunkAt = async (dim: Dim, cx: number, cz: number) => {
    const ck = `${dim}/${cx}.${cz}`; let c = chunkCache.get(ck);
    if (c !== undefined) return c;
    const rk = `${dim}/${cx >> 5}.${cz >> 5}`, f = found.get(rk);
    c = null;
    if (f) {
      try {
        c = await readChunk(await regionData(rk), cx, cz, async () => {
          const x = byDir.get(f.e.name.replace(/r\.[^/]+$/, `c.${cx}.${cz}.mcc`));
          return x ? readEntry(world, x) : null;
        });
      } catch (e: any) { warned++; lastError = e.message; }
    }
    chunkCache.set(ck, c); if (chunkCache.size > 1200) chunkCache.delete(chunkCache.keys().next().value!);
    return c;
  };

  const list = [...found.values()].sort((a, b) => a.dim.localeCompare(b.dim) || a.z - b.z || a.x - b.x);
  let done = 0, produced = 0;

  for (const r of list) {
    const key = `${r.dim}/${r.x}.${r.z}`;
    o.progress?.(done++, list.length, key);
    // ZIP CRCs of the region and its neighbours (their border blocks affect our meshes).
    const hash = String(crc32(new TextEncoder().encode([[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => found.get(`${r.dim}/${r.x + dx}.${r.z + dz}`)?.e.crc ?? 0).join() + textureKey)));
    const dm = (out.dims[r.dim] ??= { regions: [], spawn: [0, 80, 0] });
    const old = prev?.dims[r.dim]?.regions.find(q => q.x === r.x && q.z === r.z);
    if (old && old.hash === hash) {
      const paths = [...old.tiles.map(t => `${r.dim}/t/${t}.bin.gz`), `${r.dim}/m/0/${r.x}.${r.z}.png`, `${r.dim}/h/${r.x}.${r.z}.bin.gz`];
      const data = await Promise.all(paths.map(p => o.previous!.read(p)));
      if (data.every(Boolean)) {
        for (let i = 0; i < paths.length; i++) await o.write(paths[i], data[i]!);
        dm.regions.push(old); produced++; continue;
      }
    }
    const img = new Uint8Array(512 * 512 * 4), top = new Int16Array(512 * 512).fill(-32768), meta: RegionMeta = { x: r.x, z: r.z, hash, tiles: [] };

    for (let tz = 0; tz < 8; tz++) for (let tx = 0; tx < 8; tx++) {
      const ox = r.x * 512 + tx * TILE, oz = r.z * 512 + tz * TILE;
      const chunks: (Chunk | null)[] = [];
      for (let j = -1; j <= 4; j++) for (let i = -1; i <= 4; i++) chunks.push(await chunkAt(r.dim, (ox >> 4) + i, (oz >> 4) + j));
      const inner = chunks.filter((c, n) => c && n % 6 >= 1 && n % 6 <= 4 && n >= 6 && n < 30) as Chunk[];
      if (!inner.length) continue;
      const loaded = chunks.filter(Boolean) as Chunk[];
      const minY = Math.min(...loaded.map(c => c.minS)) * 16;
      let maxY = Math.max(...loaded.map(c => c.maxS)) * 16 + 16;
      maxY = Math.min(maxY, SKY_LIMIT[r.dim] ?? maxY) + 1;
      const height = maxY - minY; if (height < 2) continue;
      const vox = new Uint16Array(W * W * height), bio = new Uint8Array(W * W);
      for (let j = 0; j < 6; j++) for (let i = 0; i < 6; i++) {
        const c = chunks[j * 6 + i]; if (!c) continue;
        const bx = (i - 1) * 16 + 1, bz = (j - 1) * 16 + 1;
        const x0 = Math.max(0, -bx), x1 = Math.min(16, W - bx), z0 = Math.max(0, -bz), z1 = Math.min(16, W - bz);
        if (x0 >= x1 || z0 >= z1) continue;
        for (const s of c.sections.values()) {
          const gids = s.palette.map(pid);
          const vals = s.data && gids.length > 1 ? unpack(s.data, bitsFor(gids.length, 4), 4096) : null;
          const base = s.y * 16 - minY;
          for (let y = 0; y < 16; y++) {
            const yy = base + y; if (yy < 0 || yy >= height - 1) continue;
            for (let z = z0; z < z1; z++) for (let x = x0; x < x1; x++) vox[idx(bx + x, yy, bz + z)] = gids[vals ? vals[(y << 8) | (z << 4) | x] : 0] ?? 0;
          }
        }
        // Surface biome: take it from the section around sea level or the highest one.
        const s = c.sections.get(4) ?? c.sections.get(c.maxS)!;
        const bv = s.bdata && s.bpalette.length > 1 ? unpack(s.bdata, bitsFor(s.bpalette.length, 1), 64) : null;
        for (let z = z0; z < z1; z++) for (let x = x0; x < x1; x++) bio[(bz + z) * W + bx + x] = bid(s.bpalette[bv ? bv[(z >> 2) * 4 + (x >> 2)] : 0]);
      }
      fillHidden(vox, height, palette);
      for (let z = 0; z < TILE; z++) for (let x = 0; x < TILE; x++) {
        let y = height - 1; while (y >= 0 && (vox[idx(x + 1, y, z + 1)] === 0 || info(palette[vox[idx(x + 1, y, z + 1)]]).shape === 'none')) y--;
        if (y < 0) continue;
        const px = tx * TILE + x, pz = tz * TILE + z, name = palette[vox[idx(x + 1, y, z + 1)]], inf = info(name);
        const biome = biomes[bio[(z + 1) * W + x + 1]];
        let c = await colorOf(name);
        if (inf.tint) { const t = biomeTint(biome, inf.tint); c = [c[0] * t[0] / 255, c[1] * t[1] / 255, c[2] * t[2] / 255]; }
        if (inf.shape === 'liquid') {
          let d = 0; while (y - d - 1 >= 0 && info(palette[vox[idx(x + 1, y - d - 1, z + 1)]]).shape === 'liquid') d++;
          const k = Math.max(.55, 1 - d * .04); c = [c[0] * k, c[1] * k, c[2] * k];
        }
        const p = (pz * 512 + px) * 4;
        img[p] = Math.min(255, c[0]); img[p + 1] = Math.min(255, c[1]); img[p + 2] = Math.min(255, c[2]); img[p + 3] = 255;
        top[pz * 512 + px] = y + minY + 1;
      }
      const name = `${r.x * 8 + tx}.${r.z * 8 + tz}`;
      await o.write(`${r.dim}/t/${name}.bin.gz`, await gzip(encodeTile({ minY, height, ids: vox, biomes: bio })));
      meta.tiles.push(name);
    }
    if (!meta.tiles.length) continue;
    // Relief shading for the flat map.
    for (let z = 0; z < 512; z++) for (let x = 0; x < 512; x++) {
      const i = z * 512 + x, h = top[i]; if (h === -32768) continue;
      const n = z && top[i - 512] !== -32768 ? top[i - 512] : h, w = x && top[i - 1] !== -32768 ? top[i - 1] : h;
      const k = 1 + Math.max(-.3, Math.min(.25, ((h - n) + (h - w)) * .07));
      for (let c = 0; c < 3; c++) img[i * 4 + c] = Math.min(255, img[i * 4 + c] * k);
    }
    const heights = new Int16Array(64 * 64);
    for (let z = 0; z < 64; z++) for (let x = 0; x < 64; x++) heights[z * 64 + x] = top[(z * 8 + 4) * 512 + x * 8 + 4];
    await o.write(`${r.dim}/m/0/${r.x}.${r.z}.png`, await png(512, 512, img));
    await o.write(`${r.dim}/h/${r.x}.${r.z}.bin.gz`, await gzip(new Uint8Array(heights.buffer)));
    dm.regions.push(meta); produced++;
  }
  if (!produced) throw new Error('no readable chunks' + (lastError ? ': ' + lastError : ''));

  for (const [dim, dm] of Object.entries(out.dims) as [Dim, DimMeta][]) {
    if (!dm.regions.length) { delete out.dims[dim]; continue; }
    const r = dm.regions.reduce((a, b) => (Math.hypot(a.x + .5, a.z + .5) < Math.hypot(b.x + .5, b.z + .5) ? a : b));
    dm.spawn = [r.x * 512 + 256, dim === 'nether' ? 95 : 80, r.z * 512 + 256];
  }
  for (const name of palette) {
    if (name.endsWith('@hidden')) continue;
    for (const face of ['top', 'side'] as const) {
      const t = textureNames(name, face).find(n => texByName.has(n));
      if (t && !out.textures.includes(t)) { out.textures.push(t); await o.write(`tex/${t}.png`, await readEntry(o.textures!, texByName.get(t)!)); }
    }
  }
  if (warned) console.warn(`${warned} chunks skipped: ${lastError}`);
  await o.write('manifest.json', new TextEncoder().encode(JSON.stringify(out)));
  o.progress?.(list.length, list.length, 'done');
  return out;
}

/** Replace everything that cannot be seen from the sky (caves, ore, rock) with one filler id. */
export function fillHidden(vox: Uint16Array, height: number, palette: string[]) {
  const seen = new Uint8Array(vox.length), opaque = palette.map(n => (info(n).opaque ? 1 : 0));
  const stack = new Int32Array(vox.length); let sp = 0;
  const push = (i: number) => { if (!seen[i]) { seen[i] = 1; if (!opaque[vox[i]]) stack[sp++] = i; } };
  for (let z = 0; z < W; z++) for (let x = 0; x < W; x++) push(idx(x, height - 1, z));
  while (sp) {
    const i = stack[--sp], x = i % W, z = ((i / W) | 0) % W, y = (i / (W * W)) | 0;
    if (x > 0) push(i - 1); if (x < W - 1) push(i + 1); if (z > 0) push(i - W); if (z < W - 1) push(i + W);
    if (y > 0) push(i - W * W); if (y < height - 1) push(i + W * W);
  }
  for (let i = 0; i < vox.length; i++) if (!seen[i]) vox[i] = HIDDEN;
}
