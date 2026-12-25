export const REGION = 512, NO_DATA = -32768, MIN_Y = -64;

export const regionOf = (v: number) => Math.floor(v / REGION);
export const localOf = (v: number) => ((Math.floor(v) % REGION) + REGION) % REGION;

export function decodeRegion(buf: ArrayBuffer): Int16Array {
  if (buf.byteLength !== REGION * REGION * 2) throw new Error('bad region size: ' + buf.byteLength);
  const view = new DataView(buf), out = new Int16Array(REGION * REGION);
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true);
  return out;
}

export function heightAt(data: Int16Array, x: number, z: number): number | null {
  const h = data[localOf(z) * REGION + localOf(x)];
  return h === NO_DATA ? null : h;
}

/** null: нет данных. Карта высот — снимок, поэтому это лишь оценка. */
export function belowSurface(playerY: number, surface: number | null): boolean | null {
  return surface === null ? null : playerY < surface - 1;
}

/** Шаг сетки по расстоянию от камеры до ближайшей точки региона. bias > 1 — ниже качество. */
export function lodStep(distance: number, bias = 1): number {
  const d = distance * bias;
  return d < 300 ? 1 : d < 700 ? 2 : d < 1500 ? 4 : d < 3000 ? 8 : 16;
}

export interface Neighbours { east?: Int16Array | null; south?: Int16Array | null; southEast?: Int16Array | null }

/** Координаты локальные: x,z = 0..512. UV совпадают с тайлом 512×512 (texture.flipY = false). */
export function buildMesh(data: Int16Array, step: number, n: Neighbours = {}) {
  const side = REGION / step + 1;
  const pos: number[] = [], uv: number[] = [], index: number[] = [];
  const valid: boolean[] = [];
  const sample = (x: number, z: number) => {
    const ox = x === REGION, oz = z === REGION;
    const other = ox && oz ? n.southEast : ox ? n.east : oz ? n.south : null;
    if (other) return other[(oz ? 0 : z) * REGION + (ox ? 0 : x)];
    return data[Math.min(z, REGION - 1) * REGION + Math.min(x, REGION - 1)];
  };
  const vertex = (x: number, y: number, z: number) => {
    pos.push(x, y, z); uv.push(x / REGION, z / REGION);
    return pos.length / 3 - 1;
  };
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
    const h = sample(i * step, j * step);
    valid.push(h !== NO_DATA);
    vertex(i * step, h === NO_DATA ? MIN_Y : h + 1, j * step);
  }
  for (let j = 0; j < side - 1; j++) for (let i = 0; i < side - 1; i++) {
    const a = j * side + i, b = a + 1, c = a + side, d = c + 1;
    if (valid[a] && valid[b] && valid[c] && valid[d]) index.push(a, c, b, b, c, d);
  }
  // «Юбки» по краям закрывают щели между разными уровнями детализации.
  const last = side - 1;
  const edges = [(k: number) => k, (k: number) => last * side + k, (k: number) => k * side, (k: number) => k * side + last];
  for (const at of edges) for (let k = 0; k < last; k++) {
    const p = at(k), q = at(k + 1);
    if (!valid[p] || !valid[q]) continue;
    const [a, b] = [p, q].map(v => vertex(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]));
    const [c, d] = [p, q].map(v => vertex(pos[v * 3], MIN_Y, pos[v * 3 + 2]));
    index.push(a, c, b, b, c, d);
  }
  return { positions: new Float32Array(pos), uvs: new Float32Array(uv), indices: new Uint32Array(index) };
}

/** Ступенчатый рельеф: плоский верх блоков и вертикальные стены. Вершина: x,y,z,u,v,свет. */
export function buildBlocks(data: Int16Array, step: number): Float32Array {
  const n = REGION / step, h = new Int16Array(n * n), out: number[] = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = data[(j * step + (step >> 1)) * REGION + i * step + (step >> 1)];
  const quad = (p: number[][], u: number[][], light: number) => {
    for (const k of [0, 1, 2, 2, 1, 3]) out.push(p[k][0], p[k][1], p[k][2], u[k][0] / REGION, u[k][1] / REGION, light);
  };
  /** Стена вдоль ребра (x0,z0)-(x1,z1), цвет берётся из ячейки (u,v). */
  const wall = (x0: number, z0: number, x1: number, z1: number, a: number, b: number, u: number, v: number, light: number) => {
    const lo = Math.min(a, b) + 1, hi = Math.max(a, b) + 1, c = [u, v];
    if (lo !== hi) quad([[x0, hi, z0], [x1, hi, z1], [x0, lo, z0], [x1, lo, z1]], [c, c, c, c], light);
  };
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = h[j * n + i];
    if (a === NO_DATA) continue;
    const x = i * step, z = j * step, X = x + step, Z = z + step, mx = x + step / 2, mz = z + step / 2;
    if (i === 0 || h[j * n + i - 1] !== a) { // объединяем ряд одной высоты в один прямоугольник
      let e = i + 1;
      while (e < n && h[j * n + e] === a) e++;
      const r = e * step;
      quad([[x, a + 1, z], [r, a + 1, z], [x, a + 1, Z], [r, a + 1, Z]], [[x, z], [r, z], [x, Z], [r, Z]], 1);
    }
    for (const [di, dj] of [[1, 0], [0, 1]]) {
      if (i + di >= n || j + dj >= n) continue;
      const b = h[(j + dj) * n + i + di];
      if (b === NO_DATA) continue;
      const high = a > b ? [mx, mz] : [mx + di * step, mz + dj * step];
      wall(di ? X : x, di ? z : Z, X, Z, a, b, high[0], high[1], di ? .6 : .76);
    }
    // Края региона и пропусков закрываются до дна: без щелей между регионами и LOD.
    const open = (ii: number, jj: number) => ii < 0 || jj < 0 || ii >= n || jj >= n || h[jj * n + ii] === NO_DATA;
    const floor = MIN_Y - 1;
    if (open(i - 1, j)) wall(x, z, x, Z, a, floor, mx, mz, .6);
    if (open(i + 1, j)) wall(X, z, X, Z, a, floor, mx, mz, .6);
    if (open(i, j - 1)) wall(x, z, X, z, a, floor, mx, mz, .76);
    if (open(i, j + 1)) wall(x, Z, X, Z, a, floor, mx, mz, .76);
  }
  return new Float32Array(out);
}

export interface View3 { x: number; z: number; y: number; ppb: number; bearing: number; tilt: number; dist: number; w: number; h: number }
const trig = (v: View3) => { const b = v.bearing * Math.PI / 180, t = v.tilt * Math.PI / 180; return [Math.cos(b), Math.sin(b), Math.cos(t), Math.sin(t)]; };

/** Мир → экран. При y = v.y совпадает с камерой 2.5D. */
export function project3(v: View3, x: number, y: number, z: number) {
  const [cb, sb, ct, st] = trig(v), dx = (x - v.x) * v.ppb, dz = (z - v.z) * v.ppb, up = (y - v.y) * v.ppb;
  const gx = dx * cb - dz * sb, gy = dx * sb + dz * cb, k = v.dist - gy * st - up * ct, s = v.dist / Math.max(1, k);
  return { x: v.w / 2 + gx * s, y: v.h / 2 + (gy * ct - up * st) * s, k, visible: k > v.dist * .1 };
}

/** Точка мира под экранной точкой на заданной высоте. */
export function unproject3(v: View3, px: number, py: number, y: number) {
  const [cb, sb, ct, st] = trig(v), sx = px - v.w / 2, sy = py - v.h / 2, up = (y - v.y) * v.ppb;
  const gy = (sy * (v.dist - up * ct) + v.dist * up * st) / Math.max(1, v.dist * ct + sy * st);
  const gx = sx * (v.dist - gy * st - up * ct) / v.dist;
  return { x: v.x + (gx * cb + gy * sb) / v.ppb, z: v.z + (gy * cb - gx * sb) / v.ppb };
}
