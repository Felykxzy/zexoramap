import { inflateRaw } from './bytes.ts';
export interface Entry { name: string; crc: number; size: number; csize: number; method: number; offset: number }
const u8 = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
/** Reads only the central directory; entries are unpacked one by one, so large worlds do not fill memory. */
export async function listZip(file: Blob): Promise<Entry[]> {
  const tail = await u8(file.slice(Math.max(0, file.size - 65557)));
  const tv = new DataView(tail.buffer);
  let e = tail.length - 22;
  while (e >= 0 && tv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a ZIP file');
  const count = tv.getUint16(e + 10, true), size = tv.getUint32(e + 12, true), off = tv.getUint32(e + 16, true);
  if (off === 0xffffffff || count === 0xffff) throw new Error('ZIP64 archives are not supported');
  const cd = await u8(file.slice(off, off + size)), dv = new DataView(cd.buffer), td = new TextDecoder();
  const out: Entry[] = []; let p = 0;
  for (let i = 0; i < count; i++) {
    const n = dv.getUint16(p + 28, true), x = dv.getUint16(p + 30, true), c = dv.getUint16(p + 32, true);
    out.push({ name: td.decode(cd.subarray(p + 46, p + 46 + n)).replace(/\\/g, '/'), method: dv.getUint16(p + 10, true), crc: dv.getUint32(p + 16, true), csize: dv.getUint32(p + 20, true), size: dv.getUint32(p + 24, true), offset: dv.getUint32(p + 42, true) });
    p += 46 + n + x + c;
  }
  return out;
}
export async function readEntry(file: Blob, e: Entry): Promise<Uint8Array> {
  if (e.size > 256 * 1024 * 1024) throw new Error('entry too large: ' + e.name);
  const h = await u8(file.slice(e.offset, e.offset + 30)), dv = new DataView(h.buffer);
  const start = e.offset + 30 + dv.getUint16(26, true) + dv.getUint16(28, true);
  const data = await u8(file.slice(start, start + e.csize));
  if (e.method === 0) return data;
  if (e.method === 8) return inflateRaw(data);
  throw new Error('unsupported ZIP compression');
}
