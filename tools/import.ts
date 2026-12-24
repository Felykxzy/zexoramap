import { openAsBlob } from 'node:fs';
import { mkdir, writeFile, readFile, rm, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { convert, type Manifest } from '../src/core/convert.ts';
const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const demo = process.argv.includes('--demo');
if (!args[0]) { console.log('usage: npm run import -- world.zip [outDir] [client.jar]'); process.exit(1); }
const [zip, outDir = 'public/data', jar] = args, tmp = outDir + '.tmp';
const read = async (p: string) => { try { return new Uint8Array(await readFile(join(outDir, p))); } catch { return null; } };
const mf = await read('manifest.json');
await rm(tmp, { recursive: true, force: true });
const m = await convert(await openAsBlob(zip), {
  demo, textures: jar ? await openAsBlob(jar) : undefined,
  previous: mf ? { manifest: JSON.parse(new TextDecoder().decode(mf)) as Manifest, read } : undefined,
  write: async (p, d) => { await mkdir(dirname(join(tmp, p)), { recursive: true }); await writeFile(join(tmp, p), d); },
  progress: (a, b, l) => console.log(`${a}/${b} ${l}`),
});
await rm(outDir, { recursive: true, force: true }); await rename(tmp, outDir);
console.log('ok', Object.keys(m.dims), m.palette.length, 'blocks');
