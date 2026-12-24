import * as THREE from 'three';
import { info, textureNames } from '../core/blocks.ts';
import { ATLAS_COLS, CELL } from './mesh.ts';

const rnd = (s: number) => () => ((s = (s * 16807) % 2147483647) / 2147483647);
/** Original procedural 16×16 textures, used when the owner did not supply a resource pack. */
function draw(g: CanvasRenderingContext2D, name: string, side: boolean, x0: number, y0: number) {
  const inf = info(name), r = rnd([...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 100003, side ? 7 : 3) + 1);
  let col: number[] = inf.tint ? [205, 205, 205] : inf.color;
  const isGrassSide = name === 'grass_block' && side;
  if (isGrassSide) col = [134, 96, 63];
  if (name === 'water') col = [200, 200, 200];
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    let k = .86 + r() * .28, a = 1, c = col;
    switch (inf.pattern) {
      case 'planks': if (y % 4 === 3 || (x === (y >> 2) * 5 % 16)) k *= .7; break;
      case 'brick': if (y % 4 === 3 || (x + (y >> 2 & 1) * 4) % 8 === 7) k *= .68; break;
      case 'bark': if (side) k = (x % 3 ? 1 : .72) * (.9 + r() * .2); else { k = .9 + (Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5)) | 0) % 2 * .35; } break;
      case 'leaves': k = .65 + r() * .55; if (r() < .18) a = 0; break;
      case 'glass': a = x === 0 || y === 0 || x === 15 || y === 15 || x + y === 6 ? 1 : 0; k = 1.1; break;
      case 'water': k = .93 + Math.sin((x + y * 2) / 2.5) * .06 + r() * .04; a = .7; break;
      case 'plant': {
        const stem = y > 5 && (x * 7 % 5 < 2) && x > 1 && x < 14 && y > 5 + (x * 13 % 6);
        const flower = !inf.tint && inf.color[0] > inf.color[1] * .95 && (x - 8) ** 2 + (y - 5) ** 2 < 11;
        const isStem = !flower && !inf.tint && inf.color[0] > inf.color[1] * .95 && x >= 7 && x <= 8 && y > 6;
        a = stem || flower || isStem ? 1 : 0; if (isStem) c = [70, 130, 50]; break;
      }
    }
    if (isGrassSide && y < 3 + (x * 5 % 3)) c = [122, 170, 75];
    if (!a) continue;
    g.fillStyle = `rgba(${Math.min(255, c[0] * k)},${Math.min(255, c[1] * k)},${Math.min(255, c[2] * k)},${a})`;
    g.fillRect(x0 + x, y0 + y, 1, 1);
  }
}

export async function buildAtlas(palette: string[], textures: string[], url: (p: string) => Promise<string>) {
  const rows = THREE.MathUtils.ceilPowerOfTwo(Math.ceil((palette.length * 2) / ATLAS_COLS));
  const canvas = document.createElement('canvas'); canvas.width = ATLAS_COLS * CELL; canvas.height = rows * CELL;
  const g = canvas.getContext('2d')!; g.imageSmoothingEnabled = false;
  const have = new Set(textures), imgs = new Map<string, HTMLImageElement>();
  await Promise.all(textures.map(async t => { const i = new Image(); i.src = await url(`tex/${t}.png`); await i.decode().then(() => imgs.set(t, i)).catch(() => {}); }));
  for (let id = 1; id < palette.length; id++) for (const side of [0, 1]) {
    const cell = id * 2 + side, x = (cell % ATLAS_COLS) * CELL + 8, y = Math.floor(cell / ATLAS_COLS) * CELL + 8;
    const t = textureNames(palette[id], side ? 'side' : 'top').find(n => have.has(n) && imgs.has(n));
    if (t) g.drawImage(imgs.get(t)!, 0, 0, 16, 16, x, y, 16, 16); else draw(g, palette[id], !!side, x, y);
    // bleed edges into the padding to avoid seams with mipmaps
    for (const [sx, sy, sw, sh, dx, dy, dw, dh] of [[x, y, 1, 16, x - 8, y, 8, 16], [x + 15, y, 1, 16, x + 16, y, 8, 16]]) g.drawImage(canvas, sx, sy, sw, sh, dx, dy, dw, dh);
    g.drawImage(canvas, x - 8, y, 32, 1, x - 8, y - 8, 32, 8); g.drawImage(canvas, x - 8, y + 15, 32, 1, x - 8, y + 16, 32, 8);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false; tex.magFilter = THREE.NearestFilter; tex.minFilter = THREE.NearestMipmapLinearFilter; tex.colorSpace = THREE.NoColorSpace;
  return { tex, rows };
}
