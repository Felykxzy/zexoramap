import { parseNbt } from './nbt.ts';
import { gunzip, inflate } from './bytes.ts';
export interface Section { y: number; palette: string[]; data?: Uint8Array; bpalette: string[]; bdata?: Uint8Array }
export interface Chunk { sections: Map<number, Section>; minS: number; maxS: number }

/** Values are packed into 64-bit longs and never cross a long boundary (Java 1.16+). */
export function unpack(data: Uint8Array, bits: number, count: number): Uint16Array {
  const out = new Uint16Array(count), per = Math.floor(64 / bits), mask = (1 << bits) - 1;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let i = 0; i < count; i++) {
    const l = Math.floor(i / per) * 8; if (l + 8 > data.length) break;
    const s = (i % per) * bits, hi = dv.getUint32(l), lo = dv.getUint32(l + 4);
    out[i] = (s >= 32 ? hi >>> (s - 32) : s + bits <= 32 ? lo >>> s : (lo >>> s) | (hi << (32 - s))) & mask;
  }
  return out;
}
export const bitsFor = (n: number, min: number) => Math.max(min, Math.ceil(Math.log2(n)));
const short = (n: string) => n.replace(/^minecraft:/, '');

/** `external` supplies c.X.Z.mcc payloads for oversized chunks. Returns null if the chunk is absent. */
export async function readChunk(region: Uint8Array, cx: number, cz: number, external?: () => Promise<Uint8Array | null>): Promise<Chunk | null> {
  if (region.length < 8192) return null;
  const dv = new DataView(region.buffer, region.byteOffset, region.byteLength);
  const loc = dv.getUint32(4 * ((cx & 31) + (cz & 31) * 32));
  const off = (loc >>> 8) * 4096;
  if (!off || off + 5 > region.length) return null;
  const len = dv.getUint32(off), type = region[off + 4];
  let data = region.subarray(off + 5, off + 4 + len);
  if (type & 128) { const x = await external?.(); if (!x) return null; data = x; }
  const c = type & 127;
  if (c === 4) throw new Error('LZ4 chunks are not supported: set region-file-compression=deflate in server.properties');
  const raw = c === 1 ? await gunzip(data) : c === 2 ? await inflate(data) : data;
  const root = parseNbt(raw);
  if ((root.DataVersion ?? 0) < 2529) throw new Error('worlds older than Java 1.16 are not supported');
  const lvl = root.sections ? root : root.Level;
  if (!lvl) return null;
  const sections = new Map<number, Section>(); let minS = 99, maxS = -99;
  for (const s of lvl.sections ?? lvl.Sections ?? []) {
    const pal = s.block_states?.palette ?? s.Palette;
    if (!pal) continue;
    const palette = pal.map((b: any) => {
      let n = short(b.Name);
      if (n.endsWith('_slab') && b.Properties?.type === 'top') n += '@top';
      if (n.endsWith('_slab') && b.Properties?.type === 'double') n += '@double';
      if (b.Properties?.waterlogged === 'true' && /seagrass|kelp/.test(n)) n = 'water';
      return n;
    });
    if (palette.length === 1 && palette[0] === 'air') continue;
    sections.set(s.Y, { y: s.Y, palette, data: s.block_states ? s.block_states.data : s.BlockStates, bpalette: (s.biomes?.palette ?? ['plains']).map(short), bdata: s.biomes?.data });
    minS = Math.min(minS, s.Y); maxS = Math.max(maxS, s.Y);
  }
  return sections.size ? { sections, minS, maxS } : null;
}
