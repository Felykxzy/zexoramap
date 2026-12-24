/** Pure mesher: voxel tile → two vertex buffers (solid/cutout and translucent). */
import { info, biomeTint } from '../core/blocks.ts';
import { W, TILE, idx, type VoxelTile } from '../core/tile.ts';
export interface Geo { pos: Float32Array; uv: Float32Array; col: Uint8Array; index: Uint32Array }
export const ATLAS_COLS = 32, CELL = 32;

// face: normal, 4 corners (CCW seen from outside), shade
const F: [number[], number[][], number][] = [
  [[0, 1, 0], [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]], 1],
  [[0, -1, 0], [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], .5],
  [[0, 0, 1], [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], .82],
  [[0, 0, -1], [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]], .72],
  [[1, 0, 0], [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]], .66],
  [[-1, 0, 0], [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]], .76],
];
const SUN = [.45, .8, .35];

export function mesh(t: VoxelTile, palette: string[], biomes: string[], atlasRows: number, shadows: boolean): { solid: Geo; water: Geo } {
  const infos = palette.map(info);
  const out = [0, 1].map(() => ({ pos: [] as number[], uv: [] as number[], col: [] as number[], index: [] as number[] }));
  const at = (x: number, y: number, z: number) => x < 0 || z < 0 || x >= W || z >= W || y >= t.height ? 0 : y < 0 ? 1 : t.ids[idx(x, y, z)];
  const solidAt = (x: number, y: number, z: number) => (infos[at(x, y, z)]?.opaque ? 1 : 0);
  const lit = (x: number, y: number, z: number) => {
    for (let s = 1; s < 20; s++) {
      const id = at(Math.floor(x + SUN[0] * s), Math.floor(y + SUN[1] * s), Math.floor(z + SUN[2] * s));
      if (id && infos[id].opaque) return .68;
    }
    return 1;
  };
  for (let y = 0; y < t.height; y++) for (let z = 1; z <= TILE; z++) for (let x = 1; x <= TILE; x++) {
    const id = t.ids[idx(x, y, z)]; if (id < 2) continue; // air and hidden filler
    const inf = infos[id]; if (!inf || inf.shape === 'none') continue;
    const g = out[inf.shape === 'liquid' && palette[id] !== 'lava' ? 1 : 0];
    const biome = biomes[t.biomes[z * W + x]] ?? 'plains';
    const emit = (corners: number[][], faceIndex: number, side: number, shade: number, ao?: number[], uvH: number[] = [0, 1]) => {
      const cell = id * 2 + side, cx = (cell % ATLAS_COLS) * CELL + 8, cy = Math.floor(cell / ATLAS_COLS) * CELL + 8;
      const W_ = ATLAS_COLS * CELL, H_ = atlasRows * CELL;
      const tinted = inf.tint && !(side === 1 && palette[id] === 'grass_block');
      const tint = tinted ? biomeTint(biome, inf.tint!) : [255, 255, 255];
      const base = g.pos.length / 3;
      const us = [0, 1, 1, 0], vs = [uvH[1], uvH[1], uvH[0], uvH[0]];
      corners.forEach((c, i) => {
        g.pos.push(x - 1 + c[0], t.minY + y + c[1], z - 1 + c[2]);
        g.uv.push((cx + us[i] * 16) / W_, (cy + vs[i] * 16) / H_);
        const k = shade * (ao ? ao[i] : 1);
        g.col.push(tint[0] * k, tint[1] * k, tint[2] * k);
      });
      if (ao && ao[0] + ao[2] < ao[1] + ao[3]) g.index.push(base + 1, base + 2, base + 3, base + 1, base + 3, base);
      else g.index.push(base, base + 1, base + 2, base, base + 2, base + 3);
      void faceIndex;
    };
    if (inf.shape === 'cross') {
      for (const q of [[[0, 0, 0], [1, 0, 1], [1, 1, 1], [0, 1, 0]], [[1, 0, 0], [0, 0, 1], [0, 1, 1], [1, 1, 0]]]) {
        emit(q, 0, 1, .95); emit([q[1], q[0], q[3], q[2]], 0, 1, .95);
      }
      continue;
    }
    let lo = [0, 0, 0], hi = [1, 1, 1];
    switch (inf.shape) {
      case 'slab': hi = [1, .5, 1]; break;
      case 'topslab': lo = [0, .5, 0]; break;
      case 'layer': hi = [1, .0625, 1]; break;
      case 'post': lo = [.375, 0, .375]; hi = [.625, 1, .625]; break;
      case 'torch': lo = [.42, 0, .42]; hi = [.58, .62, .58]; break;
      case 'pane': lo = [0, 0, .42]; hi = [1, 1, .58]; if (solidAt(x, y, z - 1) || at(x, y, z + 1) === id) { lo = [.42, 0, 0]; hi = [.58, 1, 1]; } break;
      case 'liquid': if (infos[at(x, y + 1, z)]?.shape !== 'liquid') hi = [1, .88, 1]; break;
    }
    const full = inf.shape === 'cube' || inf.shape === 'liquid';
    for (let f = 0; f < 6; f++) {
      const [n, corners, shade] = F[f];
      const nx = x + n[0], ny = y + n[1], nz = z + n[2], nid = at(nx, ny, nz), ni = infos[nid];
      const flush = n[0] + n[1] + n[2] > 0 ? (n[0] ? hi[0] : n[1] ? hi[1] : hi[2]) === 1 : (n[0] ? lo[0] : n[1] ? lo[1] : lo[2]) === 0;
      if (flush && ni?.opaque) continue;
      if (flush && full && nid === id) continue;
      if (inf.shape === 'liquid' && ni?.shape === 'liquid') continue;
      if (f === 1 && y === 0) continue;
      let ao: number[] | undefined;
      if (inf.shape === 'cube' && inf.opaque) {
        ao = corners.map(c => {
          const d = [0, 1, 2].filter(a => !n[a]);
          const s1 = [nx, ny, nz], s2 = [nx, ny, nz], cr = [nx, ny, nz];
          const a = c[d[0]] ? 1 : -1, b = c[d[1]] ? 1 : -1;
          s1[d[0]] += a; s2[d[1]] += b; cr[d[0]] += a; cr[d[1]] += b;
          const u = solidAt(s1[0], s1[1], s1[2]), v = solidAt(s2[0], s2[1], s2[2]);
          return [.55, .7, .85, 1][u && v ? 0 : 3 - u - v - solidAt(cr[0], cr[1], cr[2])];
        });
      }
      const sun = shadows && (f === 0 || n[0] * SUN[0] + n[2] * SUN[2] > 0) ? lit(x + .5 + n[0] * .6, y + (f === 0 ? hi[1] + .05 : .5), z + .5 + n[2] * .6) : 1;
      emit(corners.map(c => [0, 1, 2].map(a => (c[a] ? hi[a] : lo[a]))), f, f < 2 ? 0 : 1, shade * sun, ao, f < 2 ? [0, 1] : [1 - hi[1], 1 - lo[1]]);
    }
  }
  const pack = (g: (typeof out)[0]): Geo => ({ pos: new Float32Array(g.pos), uv: new Float32Array(g.uv), col: new Uint8Array(g.col), index: new Uint32Array(g.index) });
  return { solid: pack(out[0]), water: pack(out[1]) };
}
