/** Pure map maths and formatting. Screen coordinates are CSS pixels from the top left corner. */
export interface View { x: number; z: number; ppb: number }
export const MIN_PPB = 1 / 32, MAX_PPB = 32;
export const clampPpb = (v: number) => Math.min(MAX_PPB, Math.max(MIN_PPB, v));
export const toScreen = (v: View, w: number, h: number, x: number, z: number) => ({ x: (x - v.x) * v.ppb + w / 2, y: (z - v.z) * v.ppb + h / 2 });
export const toWorld = (v: View, w: number, h: number, sx: number, sy: number) => ({ x: v.x + (sx - w / 2) / v.ppb, z: v.z + (sy - h / 2) / v.ppb });
/** Zoom so that the block under the screen point stays under it. */
export function zoomAround(v: View, w: number, h: number, ppb: number, sx: number, sy: number) {
  const before = toWorld(v, w, h, sx, sy);
  v.ppb = clampPpb(ppb);
  const after = toWorld(v, w, h, sx, sy);
  v.x += before.x - after.x; v.z += before.z - after.z;
}
/** The tile level that gives at least one image pixel per device pixel, where the server has one. */
export const tileLevel = (max: number, ppb: number, dpr: number) => Math.max(0, Math.min(max, max + Math.ceil(Math.log2(ppb * dpr) - .01)));
export interface TileRef { z: number; x: number; y: number; size: number; distance: number }
export function visibleTiles(v: View, w: number, h: number, max: number, dpr: number): TileRef[] {
  const z = tileLevel(max, v.ppb, dpr), size = 512 * 2 ** (max - z), out: TileRef[] = [];
  const a = toWorld(v, w, h, 0, 0), b = toWorld(v, w, h, w, h);
  for (let x = Math.floor(a.x / size); x * size < b.x; x++) for (let y = Math.floor(a.z / size); y * size < b.z; y++)
    out.push({ z, x, y, size, distance: Math.hypot((x + .5) * size - v.x, (y + .5) * size - v.z) });
  return out.sort((p, q) => p.distance - q.distance);
}

/** squaremap sends whole blocks; decimals are shown only when the data really has them. */
export const coord = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
export interface Point { x: number; z: number; y?: number | null }
export function distance(a: Point, b: Point) {
  const flat = Math.hypot(a.x - b.x, a.z - b.z);
  return { flat, space: a.y == null || b.y == null ? null : Math.hypot(flat, a.y - b.y) };
}
export type Heart = 'full' | 'half' | 'empty';
/** Health points to hearts: two points per heart. More than 20 is returned as `extra`. */
export function hearts(health: number) {
  const hp = Math.max(0, Math.round(health)), row: Heart[] = [];
  for (let i = 0; i < 10; i++) row.push(hp >= i * 2 + 2 ? 'full' : hp === i * 2 + 1 ? 'half' : 'empty');
  return { row, extra: Math.max(0, hp - 20) };
}
/** Minecraft yaw: 0 is south, 90 is west. */
export const facing = (yaw: number) => (['S', 'SW', 'W', 'NW', 'N', 'NE', 'E', 'SE'] as const)[Math.round((((yaw % 360) + 360) % 360) / 45) % 8];

/** Glide from where the icon is now to the new report, in the time until the next one is due. */
export interface Glide { fx: number; fz: number; tx: number; tz: number; start: number; duration: number }
export const glideAt = (g: Glide, now: number) => {
  const p = g.duration ? Math.min(1, Math.max(0, (now - g.start) / g.duration)) : 1;
  return { x: g.fx + (g.tx - g.fx) * p, z: g.fz + (g.tz - g.fz) * p, done: p >= 1 };
};
export function retarget(g: Glide, x: number, z: number, now: number): Glide {
  if (x === g.tx && z === g.tz) return g;
  const at = glideAt(g, now), jump = Math.hypot(x - at.x, z - at.z) > 64;
  const duration = jump ? 0 : Math.min(1800, Math.max(300, now - g.start));
  return { fx: jump ? x : at.x, fz: jump ? z : at.z, tx: x, tz: z, start: now, duration };
}
