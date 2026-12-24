/** Voxel tile: 64×64 columns plus a 1-block margin, run-length encoded per column. */
export const TILE = 64, W = TILE + 2;
export interface VoxelTile { minY: number; height: number; ids: Uint16Array; biomes: Uint8Array }
export const idx = (x: number, y: number, z: number) => (y * W + z) * W + x;
export function encodeTile(t: VoxelTile): Uint8Array {
  const out: number[] = [t.minY & 0xffff, t.height];
  for (let z = 0; z < W; z++) for (let x = 0; x < W; x++) {
    const at = out.length; out.push(0); let runs = 0;
    for (let y = 0; y < t.height;) { const id = t.ids[idx(x, y, z)]; let n = 1; while (y + n < t.height && t.ids[idx(x, y + n, z)] === id) n++; out.push(id, n); y += n; runs++; }
    out[at] = runs;
  }
  const head = Uint16Array.from(out), res = new Uint8Array(head.byteLength + W * W);
  res.set(new Uint8Array(head.buffer)); res.set(t.biomes, head.byteLength); return res;
}
export function decodeTile(b: Uint8Array): VoxelTile {
  const u = new Uint16Array(b.buffer.slice(b.byteOffset, b.byteOffset + ((b.byteLength - W * W))));
  const minY = (u[0] << 16) >> 16, height = u[1], ids = new Uint16Array(W * W * height);
  let p = 2;
  for (let z = 0; z < W; z++) for (let x = 0; x < W; x++) {
    let y = 0; for (let r = u[p++]; r > 0; r--) { const id = u[p++], n = u[p++]; for (let i = 0; i < n; i++, y++) ids[idx(x, y, z)] = id; }
  }
  return { minY, height, ids, biomes: b.slice(b.byteLength - W * W) };
}
