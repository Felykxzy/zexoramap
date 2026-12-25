/** Draws the tilted ground straight at screen resolution: no oversized canvas, no second resample. */
import type { Cam } from './camera.ts';
export function createGL(before: HTMLCanvasElement) {
  const canvas = document.createElement('canvas'); canvas.id = 'map3d';
  const gl = canvas.getContext('webgl2', { antialias: false });
  if (!gl) return null;
  before.before(canvas);
  const program = gl.createProgram()!;
  for (const [type, src] of [
    [gl.VERTEX_SHADER, `#version 300 es
      uniform vec4 quad, uv; uniform vec2 screen; uniform float tilt, bearing, dist; out vec2 t;
      void main() { vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1); vec2 p = quad.xy + c * quad.zw; t = uv.xy + c * uv.zw;
        float s = sin(bearing), k = cos(bearing); vec2 g = vec2(p.x * k - p.y * s, p.x * s + p.y * k);
        gl_Position = vec4(2. * g.x * dist / screen.x, -2. * g.y * cos(tilt) * dist / screen.y, 0., dist - g.y * sin(tilt)); }`],
    [gl.FRAGMENT_SHADER, `#version 300 es
      precision highp float; uniform sampler2D tex; in vec2 t; out vec4 color; void main() { color = texture(tex, t); }`],
  ] as [number, string][]) { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(program, s); }
  gl.linkProgram(program); gl.useProgram(program);
  const u = Object.fromEntries(['quad', 'uv', 'screen', 'tilt', 'bearing', 'dist'].map(n => [n, gl.getUniformLocation(program, n)]));
  const textures = new Map<TexImageSource, WebGLTexture | null>();
  function texture(img: TexImageSource) {
    let t = textures.get(img);
    if (t === undefined) {
      t = gl!.createTexture()!; gl!.bindTexture(gl!.TEXTURE_2D, t);
      try {
        gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, gl!.RGBA, gl!.UNSIGNED_BYTE, img); gl!.generateMipmap(gl!.TEXTURE_2D);
        for (const [k, v] of [[gl!.TEXTURE_MAG_FILTER, gl!.NEAREST], [gl!.TEXTURE_MIN_FILTER, gl!.LINEAR_MIPMAP_NEAREST], [gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE], [gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE]]) gl!.texParameteri(gl!.TEXTURE_2D, k, v);
      } catch { gl!.deleteTexture(t); t = null; } // a picture without CORS cannot become a texture
      textures.set(img, t);
    }
    return t;
  }
  return {
    begin(cam: Cam, w: number, h: number, dpr: number) {
      canvas.hidden = false;
      const cw = Math.round(w * dpr), ch = Math.round(h * dpr);
      if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
      gl.viewport(0, 0, cw, ch); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform2f(u.screen, w, h); gl.uniform1f(u.tilt, cam.tilt * Math.PI / 180); gl.uniform1f(u.bearing, cam.bearing * Math.PI / 180); gl.uniform1f(u.dist, cam.dist);
    },
    draw(img: TexImageSource, x: number, y: number, size: number, u0: number, v0: number, part: number) {
      const t = texture(img); if (!t) return;
      gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform4f(u.quad, x, y, size, size); gl.uniform4f(u.uv, u0, v0, part, part); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    sweep(alive: Set<unknown>) { for (const [img, t] of textures) if (!alive.has(img)) { gl.deleteTexture(t); textures.delete(img); } },
    hide() { canvas.hidden = true; },
  };
}
