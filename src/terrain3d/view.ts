import { REGION, MIN_Y, regionOf, heightAt, lodStep, buildBlocks, project3, unproject3, type View3 } from './core.ts';
import { TerrainStore } from './store.ts';
import type { Quality } from '../app/lod.ts';

const BIAS = { low: 3, medium: 1.8, high: 1, ultra: .6 }, COUNT = { low: 9, medium: 16, high: 25, ultra: 36 };
export type TileFn = (rx: number, rz: number, level: number, distance: number) => { img: TexImageSource; u: number; v: number; s: number } | null;

const VS = `#version 300 es
in vec3 p; in vec2 uv; in float light;
uniform vec3 off; uniform vec4 rot; uniform vec4 screen; uniform vec3 tex;
out vec2 t; out float l;
void main(){
  vec3 d=(p+off)*screen.w;
  float gx=d.x*rot.x-d.z*rot.y, gy=d.x*rot.y+d.z*rot.x, D=screen.z;
  float k=D-gy*rot.w-d.y*rot.z, n=D*.05, f=D*20.;
  gl_Position=vec4(gx*2.*D/screen.x, -(gy*rot.z-d.y*rot.w)*2.*D/screen.y, (f+n)/(f-n)*k-2.*f*n/(f-n), k);
  t=tex.xy+uv*tex.z; l=light;
}`;
const FS = `#version 300 es
precision mediump float;
in vec2 t; in float l; uniform sampler2D map; uniform bool has; out vec4 c;
void main(){ vec3 b=has?texture(map,t).rgb:vec3(.36,.45,.34); c=vec4(b*l,1.); }`;

export function createTerrain(under: HTMLElement, url: string, changed: () => void, failed: (bad: boolean) => void) {
  const canvas = document.createElement('canvas');
  canvas.id = 'terrain'; canvas.hidden = true;
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none';
  under.before(canvas);
  const gl = canvas.getContext('webgl2', { antialias: true });
  if (!gl) { canvas.remove(); return null; }
  const program = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]] as const) {
    const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(program, s);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { canvas.remove(); return null; }
  const at = (n: string) => gl.getAttribLocation(program, n), un = (n: string) => gl.getUniformLocation(program, n);
  const meshes = new Map<string, { vao: WebGLVertexArrayObject; buf: WebGLBuffer; count: number }>();
  const textures = new Map<TexImageSource, WebGLTexture | null>();
  const store = new TerrainStore(url, { max: 44, onLoad: () => { failed(false); changed(); }, onError: () => failed(true) });
  let cam: View3 | null = null;

  const surface = (x: number, z: number) => {
    const data = store.cache.get(`${regionOf(x)}.${regionOf(z)}`);
    return data ? heightAt(data, x, z) : null;
  };
  const drop = (key: string) => { const m = meshes.get(key)!; gl.deleteVertexArray(m.vao); gl.deleteBuffer(m.buf); meshes.delete(key); };

  function mesh(data: Int16Array, step: number) {
    const vertices = buildBlocks(data, step), vao = gl!.createVertexArray()!, buf = gl!.createBuffer()!;
    gl!.bindVertexArray(vao); gl!.bindBuffer(gl!.ARRAY_BUFFER, buf); gl!.bufferData(gl!.ARRAY_BUFFER, vertices, gl!.STATIC_DRAW);
    for (const [name, size, offset] of [['p', 3, 0], ['uv', 2, 12], ['light', 1, 20]] as const) {
      gl!.enableVertexAttribArray(at(name)); gl!.vertexAttribPointer(at(name), size, gl!.FLOAT, false, 24, offset);
    }
    return { vao, buf, count: vertices.length / 6 };
  }
  function texture(img: TexImageSource) {
    let t = textures.get(img);
    if (t !== undefined) return t;
    t = gl!.createTexture()!; gl!.bindTexture(gl!.TEXTURE_2D, t);
    for (const [k, v] of [[gl!.TEXTURE_MIN_FILTER, gl!.NEAREST], [gl!.TEXTURE_MAG_FILTER, gl!.NEAREST], [gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE], [gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE]]) gl!.texParameteri(gl!.TEXTURE_2D, k, v);
    try { gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, gl!.RGBA, gl!.UNSIGNED_BYTE, img); }
    catch { gl!.deleteTexture(t); t = null; } // картинка с чужого сайта без CORS
    textures.set(img, t);
    return t;
  }

  return {
    canvas, store, surface,
    hide() { canvas.hidden = true; store.want([]); },
    project: (x: number, z: number, y?: number) => project3(cam!, x, y ?? (surface(x, z) ?? cam!.y - 1) + 1, z),
    /** Луч сверху вниз: первый блок под пальцем или курсором. */
    pick(px: number, py: number) {
      for (let y = 320; y >= MIN_Y; y--) {
        const p = unproject3(cam!, px, py, y), h = surface(p.x, p.z);
        if (h !== null && h + 1 >= y) return p;
      }
      return unproject3(cam!, px, py, cam!.y);
    },
    draw(view: View3, quality: Quality, tile: TileFn, live: Set<TexImageSource | undefined>) {
      cam = view; canvas.hidden = false;
      const dpr = Math.min(devicePixelRatio, quality === 'low' ? 1 : 2), cw = Math.round(view.w * dpr), ch = Math.round(view.h * dpr);
      if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
      const reach = Math.min(3000, Math.hypot(view.w, view.h) / view.ppb), list: { rx: number; rz: number; d: number }[] = [];
      for (let rx = regionOf(view.x - reach); rx <= regionOf(view.x + reach); rx++)
        for (let rz = regionOf(view.z - reach); rz <= regionOf(view.z + reach); rz++) {
          const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(i => project3(view, (rx + (i & 1)) * REGION, i & 4 ? 320 : MIN_Y, (rz + (i >> 1 & 1)) * REGION));
          if (corners.every(c => !c.visible) || (corners.every(c => c.visible) && (corners.every(c => c.x < 0) || corners.every(c => c.x > view.w) || corners.every(c => c.y < 0) || corners.every(c => c.y > view.h)))) continue;
          const dx = Math.max(rx * REGION - view.x, 0, view.x - (rx + 1) * REGION), dz = Math.max(rz * REGION - view.z, 0, view.z - (rz + 1) * REGION);
          list.push({ rx, rz, d: Math.hypot(dx, dz) });
        }
      list.sort((a, b) => a.d - b.d); list.length = Math.min(list.length, COUNT[quality]);
      store.want(list.map(r => `${r.rx}.${r.rz}`));

      gl.viewport(0, 0, cw, ch); gl.clearColor(.05, .07, .09, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST); gl.useProgram(program);
      const b = view.bearing * Math.PI / 180, t = view.tilt * Math.PI / 180;
      gl.uniform4f(un('rot'), Math.cos(b), Math.sin(b), Math.cos(t), Math.sin(t));
      gl.uniform4f(un('screen'), view.w, view.h, view.dist, view.ppb);
      let built = false;
      const used = new Set<string>();
      for (const { rx, rz, d } of list) {
        const key = `${rx}.${rz}`, data = store.cache.get(key);
        if (!data) continue;
        // Издалека и при сильном отдалении геометрия проще.
        const step = Math.max(lodStep(d + view.dist / view.ppb - 800, BIAS[quality]), view.ppb < .25 ? 8 : view.ppb < .6 ? 4 : view.ppb < 1.2 ? 2 : 1);
        let id = `${key}.${step}`;
        if (!meshes.has(id)) {
          if (!built) { meshes.set(id, mesh(data, step)); built = true; }
          else { changed(); id = [...meshes.keys()].find(k => k.startsWith(key + '.')) ?? ''; }
        }
        const m = meshes.get(id);
        if (!m) continue;
        meshes.delete(id); meshes.set(id, m); used.add(id);
        const img = tile(rx, rz, Math.round(Math.log2(step)), d), tex = img && texture(img.img);
        gl.uniform3f(un('off'), rx * REGION - view.x, -view.y, rz * REGION - view.z);
        gl.uniform3f(un('tex'), img?.u ?? 0, img?.v ?? 0, img?.s ?? 1);
        gl.uniform1i(un('has'), tex ? 1 : 0);
        gl.bindTexture(gl.TEXTURE_2D, tex ?? null);
        gl.bindVertexArray(m.vao); gl.drawArrays(gl.TRIANGLES, 0, m.count);
      }
      for (const id of [...meshes.keys()]) if (meshes.size > COUNT[quality] + 4 && !used.has(id)) drop(id);
      for (const [img, tex] of textures) if (!live.has(img)) { gl.deleteTexture(tex); textures.delete(img); }
    },
  };
}
