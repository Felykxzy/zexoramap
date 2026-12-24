import { zipSync } from 'fflate';
import { convert, type Manifest } from '../core/convert.ts';
self.onmessage = async (e: MessageEvent) => {
  const { world, textures, base } = e.data;
  try {
    const files: Record<string, Uint8Array> = {};
    const read = async (p: string) => { const r = await fetch(base + p, { cache: 'no-cache' }); return r.ok ? new Uint8Array(await r.arrayBuffer()) : null; };
    let previous;
    const mf = await read('manifest.json').catch(() => null);
    if (mf) try { previous = { manifest: JSON.parse(new TextDecoder().decode(mf)) as Manifest, read }; } catch { /* not published yet */ }
    await convert(world, {
      textures, previous,
      write: (p, d) => { files[p] = d; },
      averageColor: async png => {
        const bmp = await createImageBitmap(new Blob([png as BlobPart], { type: 'image/png' }));
        const c = new OffscreenCanvas(16, 16), g = c.getContext('2d')!; g.drawImage(bmp, 0, 0, 16, 16, 0, 0, 16, 16);
        const d = g.getImageData(0, 0, 16, 16).data; let r = 0, gg = 0, b = 0, n = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 20) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; n++; }
        return n ? [r / n, gg / n, b / n] : [128, 128, 128];
      },
      progress: (done, total) => (self as any).postMessage({ progress: done / total }),
    });
    const zip = zipSync(files, { level: 0 });
    (self as any).postMessage({ files, zip }, [zip.buffer]);
  } catch (err: any) { (self as any).postMessage({ error: String(err?.message ?? err) }); }
};
