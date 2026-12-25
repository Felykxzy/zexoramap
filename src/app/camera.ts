/** 2.5D camera: the flat ground tilted by CSS perspective. Screen points are relative to the centre. */
export const MAX_TILT = 60;
export interface Cam { tilt: number; bearing: number; dist: number }
const rad = (d: number) => (d * Math.PI) / 180;
export const rotate = (x: number, y: number, deg: number): [number, number] => { const c = Math.cos(rad(deg)), s = Math.sin(rad(deg)); return [x * c - y * s, x * s + y * c]; };
/** Ground offset (pixels, unrotated) → screen offset and perspective scale. */
export function toScreen(cam: Cam, dx: number, dy: number) {
  const [gx, gy] = rotate(dx, dy, cam.bearing), t = rad(cam.tilt), k = cam.dist - gy * Math.sin(t), s = cam.dist / Math.max(1, k);
  return { x: gx * s, y: gy * Math.cos(t) * s, s, visible: k > cam.dist * .2 };
}
function ground(cam: Cam, x: number, y: number): [number, number] {
  const t = rad(cam.tilt), gy = (y * cam.dist) / Math.max(1, cam.dist * Math.cos(t) + y * Math.sin(t));
  return [(x * (cam.dist - gy * Math.sin(t))) / cam.dist, gy];
}
/** Screen offset → ground offset. */
export const toGround = (cam: Cam, x: number, y: number) => rotate(...ground(cam, x, y), -cam.bearing);
/** Part of the ground the canvas must hold. Sized for the steepest tilt, so tilting never reallocates it. */
export function footprint(cam: Cam, w: number, h: number) {
  if (!cam.tilt && !cam.bearing) return { left: -w / 2, top: -h / 2, width: w, height: h };
  const [gx, gy] = ground({ ...cam, tilt: MAX_TILT }, w / 2, -h / 2);
  const [, low] = ground({ ...cam, tilt: MAX_TILT }, w / 2, h / 2);
  // A turned flat view needs the screen diagonal below and beside the centre.
  const r = Math.hypot(w, h) / 2, half = Math.ceil(Math.max(gx, r)), top = Math.floor(Math.min(gy, -r));
  return { left: -half, top, width: half * 2, height: Math.ceil(Math.max(r, low)) - top };
}
