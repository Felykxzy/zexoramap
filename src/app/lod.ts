/** Which tiles a view needs: sharp close to the camera, coarser towards the horizon. */
import { rotate, footprint, type Cam } from './camera.ts';
export type Quality = 'low' | 'medium' | 'high' | 'ultra';
export const QUALITY: Record<Quality, { dpr: number; leaves: number; cache: number; parallel: number }> = {
  low: { dpr: .75, leaves: 24, cache: 80, parallel: 2 }, medium: { dpr: 1, leaves: 48, cache: 140, parallel: 4 },
  high: { dpr: 2, leaves: 96, cache: 220, parallel: 4 }, ultra: { dpr: 3, leaves: 180, cache: 320, parallel: 6 },
};
export interface Leaf { z: number; x: number; y: number; d: number }
export const level = (max: number, pixelsPerBlock: number) => Math.max(0, Math.min(max, Math.ceil(max + Math.log2(pixelsPerBlock) - .01)));

export function select(cam: Cam, view: { x: number; z: number; ppb: number }, w: number, h: number, max: number, dpr: number, limit: number): Leaf[] {
  const f = footprint(cam, w, h), tilt = cam.tilt * Math.PI / 180;
  for (;; dpr /= 1.5) {
    const out: Leaf[] = [];
    const visit = (z: number, x: number, y: number) => {
      const size = 512 * 2 ** (max - z);
      const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([i, j]) => rotate(((x + i) * size - view.x) * view.ppb, ((y + j) * size - view.z) * view.ppb, cam.bearing));
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      if (Math.max(...xs) <= f.left || Math.min(...xs) >= f.left + f.width || Math.max(...ys) <= f.top || Math.min(...ys) >= f.top + f.height) return;
      const near = Math.min(Math.max(...ys), h * .7), scale = cam.dist / Math.max(cam.dist * .3, cam.dist - near * Math.sin(tilt));
      if (z < level(max, view.ppb * scale * dpr)) { for (const i of [0, 1]) for (const j of [0, 1]) visit(z + 1, x * 2 + i, y * 2 + j); return; }
      out.push({ z, x, y, d: Math.hypot((x + .5) * size - view.x, (y + .5) * size - view.z) });
    };
    const root = 512 * 2 ** max, reach = Math.hypot(f.width, f.height) / view.ppb;
    for (let x = Math.floor((view.x - reach) / root); x * root < view.x + reach; x++) for (let y = Math.floor((view.z - reach) / root); y * root < view.z + reach; y++) visit(0, x, y);
    if (out.length <= limit || dpr < .1) return out;
  }
}
