/** Minimal big-endian NBT reader. Long arrays are returned as raw bytes (no BigInt). */
export type Tag = any;
const td = new TextDecoder();
export function parseNbt(buf: Uint8Array): Tag {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let p = 0, depth = 0;
  const need = (n: number) => { if (n < 0 || p + n > buf.length) throw new Error('corrupt NBT'); };
  const str = () => { need(2); const n = dv.getUint16(p); p += 2; need(n); const s = td.decode(buf.subarray(p, p + n)); p += n; return s; };
  const i32 = () => { need(4); const v = dv.getInt32(p); p += 4; return v; };
  function read(type: number): Tag {
    switch (type) {
      case 1: need(1); return dv.getInt8(p++);
      case 2: need(2); p += 2; return dv.getInt16(p - 2);
      case 3: return i32();
      case 4: need(8); p += 8; return Number(dv.getBigInt64(p - 8));
      case 5: need(4); p += 4; return dv.getFloat32(p - 4);
      case 6: need(8); p += 8; return dv.getFloat64(p - 8);
      case 7: { const n = i32(); need(n); p += n; return buf.subarray(p - n, p); }
      case 8: return str();
      case 9: {
        need(1); const t = buf[p++], n = i32(); need(t === 0 ? 0 : n);
        if (++depth > 64) throw new Error('NBT too deep');
        const a = []; for (let i = 0; i < n; i++) a.push(read(t)); depth--; return a;
      }
      case 10: {
        if (++depth > 64) throw new Error('NBT too deep');
        const o: Record<string, Tag> = Object.create(null);
        for (;;) { need(1); const t = buf[p++]; if (!t) break; const k = str(); o[k] = read(t); }
        depth--; return o;
      }
      case 11: { const n = i32(); need(n * 4); const a = new Int32Array(n); for (let i = 0; i < n; i++) a[i] = i32(); return a; }
      case 12: { const n = i32(); need(n * 8); p += n * 8; return buf.subarray(p - n * 8, p); }
      default: throw new Error('unknown NBT tag ' + type);
    }
  }
  need(1); const t = buf[p++]; str(); return read(t);
}
