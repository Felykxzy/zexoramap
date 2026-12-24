import { decodeTile } from '../core/tile.ts';
import { gunzip } from '../core/bytes.ts';
import { mesh } from './mesh.ts';
self.onmessage = async (e: MessageEvent) => {
  const { id, data, palette, biomes, rows, shadows } = e.data;
  try {
    const r = mesh(decodeTile(await gunzip(data)), palette, biomes, rows, shadows);
    const t = [r.solid, r.water].flatMap(g => [g.pos.buffer, g.uv.buffer, g.col.buffer, g.index.buffer]);
    (self as any).postMessage({ id, ...r }, t);
  } catch (err: any) { (self as any).postMessage({ id, error: String(err?.message ?? err) }); }
};
