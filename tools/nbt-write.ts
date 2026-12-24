/** Tiny NBT + Anvil writer, used only to build the demo/test world. */
import { deflateSync } from 'node:zlib';
import { bitsFor } from '../src/core/chunk.ts';
const str = (s: string) => { const b = Buffer.from(s); const h = Buffer.alloc(2); h.writeUInt16BE(b.length); return Buffer.concat([h, b]); };
const int = (n: number) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
export function pack(vals: number[] | Uint16Array, bits: number) {
  const per = Math.floor(64 / bits), out = Buffer.alloc(Math.ceil(vals.length / per) * 8);
  for (let l = 0; l * per < vals.length; l++) { let v = 0n; for (let k = 0; k < per; k++) v |= BigInt(vals[l * per + k] ?? 0) << BigInt(k * bits); out.writeBigUInt64BE(v, l * 8); }
  return out;
}
type T = [number, Buffer];
const compound = (o: Record<string, T>): T => [10, Buffer.concat([...Object.entries(o).map(([k, [t, b]]) => Buffer.concat([Buffer.from([t]), str(k), b])), Buffer.from([0])])];
const list = (t: number, items: T[]): T => [9, Buffer.concat([Buffer.from([items.length ? t : 0]), int(items.length), ...items.map(i => i[1])])];
export interface DemoSection { y: number; palette: { name: string; props?: Record<string, string> }[]; blocks: Uint16Array; biome: string }
export function chunkNbt(sections: DemoSection[]) {
  const secs = sections.map(s => compound({
    Y: [1, Buffer.from([s.y & 255])],
    block_states: compound({
      palette: list(10, s.palette.map(p => compound({ Name: [8, str('minecraft:' + p.name)], ...(p.props ? { Properties: compound(Object.fromEntries(Object.entries(p.props).map(([k, v]) => [k, [8, str(v)] as T]))) } : {}) }))),
      ...(s.palette.length > 1 ? { data: [12, Buffer.concat([int(Math.ceil(4096 / Math.floor(64 / bitsFor(s.palette.length, 4)))), pack(s.blocks, bitsFor(s.palette.length, 4))])] as T } : {}),
    }),
    biomes: compound({ palette: list(8, [[8, str('minecraft:' + s.biome)]]) }),
  }));
  const [, body] = compound({ DataVersion: [3, int(3955)], sections: list(10, secs) });
  return Buffer.concat([Buffer.from([10]), str(''), body]);
}
export function regionFile(chunks: Map<number, Buffer>) {
  const header = Buffer.alloc(8192), parts: Buffer[] = []; let sector = 2;
  for (const [i, nbt] of chunks) {
    const z = deflateSync(nbt), n = Math.ceil((z.length + 5) / 4096), buf = Buffer.alloc(n * 4096);
    buf.writeUInt32BE(z.length + 1, 0); buf[4] = 2; z.copy(buf, 5);
    header.writeUInt32BE((sector << 8) | n, i * 4); sector += n; parts.push(buf);
  }
  return Buffer.concat([header, ...parts]);
}
