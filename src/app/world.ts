/** Streams one dimension: cheap textured relief everywhere, full voxels near the camera. */
import * as THREE from 'three';
import type { Manifest, Dim, RegionMeta } from '../core/convert.ts';
import { gunzip } from '../core/bytes.ts';
import { buildAtlas } from './atlas.ts';
import type { Geo } from './mesh.ts';
import MeshWorker from './mesh.worker.ts?worker';

export interface Source { bytes(path: string): Promise<Uint8Array>; url(path: string): Promise<string> }
export interface Quality { radius: number; ratio: number; shadows: boolean }

interface Region { meta: RegionMeta; mesh?: THREE.Mesh; under?: THREE.Mesh; mask: THREE.DataTexture; loading: boolean }
interface Tile { group: THREE.Group; region: string; bit: number }

export class World {
  group = new THREE.Group();
  private regions = new Map<string, Region>();
  private tiles = new Map<string, Tile | null>();
  private pending = 0;
  private jobs = new Map<number, (r: any) => void>();
  private workers: Worker[] = [];
  private seq = 0;
  private dead = false;
  private atlas?: { tex: THREE.Texture; rows: number };
  private mats: THREE.MeshBasicMaterial[] = [];
  time = { value: 0 };

  constructor(private m: Manifest, private dim: Dim, private src: Source, private q: () => Quality) {
    const n = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 1));
    for (let i = 0; i < n; i++) {
      const w = new MeshWorker();
      w.onmessage = e => { this.jobs.get(e.data.id)?.(e.data); this.jobs.delete(e.data.id); };
      this.workers.push(w);
    }
    for (const meta of m.dims[dim]!.regions) {
      const mask = new THREE.DataTexture(new Uint8Array(64), 8, 8, THREE.RedFormat); mask.needsUpdate = true;
      this.regions.set(`${meta.x}.${meta.z}`, { meta, mask, loading: false });
    }
  }

  async init() {
    this.atlas = await buildAtlas(this.m.palette, this.m.textures, p => this.src.url(p));
    if (this.dead) return this.atlas.tex.dispose();
    const solid = new THREE.MeshBasicMaterial({ map: this.atlas.tex, vertexColors: true, alphaTest: .5 });
    const water = new THREE.MeshBasicMaterial({ map: this.atlas.tex, vertexColors: true, transparent: true, depthWrite: false });
    water.onBeforeCompile = s => {
      s.uniforms.uTime = this.time;
      s.vertexShader = 'varying vec3 vW;\n' + s.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\nvW=(modelMatrix*vec4(transformed,1.)).xyz;');
      s.fragmentShader = 'uniform float uTime; varying vec3 vW;\n' + s.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\ngl_FragColor.rgb*=1.+.07*sin(vW.x*.7+uTime)*sin(vW.z*.9-uTime*.8);');
    };
    this.mats = [solid, water];
  }

  private async loadRegion(r: Region) {
    r.loading = true;
    try {
      const key = `${r.meta.x}.${r.meta.z}`;
      const [img, hb] = await Promise.all([
        this.src.url(`${this.dim}/m/0/${key}.png`).then(u => new THREE.TextureLoader().loadAsync(u)),
        this.src.bytes(`${this.dim}/h/${key}.bin.gz`).then(gunzip),
      ]);
      if (this.dead) return img.dispose();
      img.flipY = false; img.magFilter = THREE.NearestFilter; img.needsUpdate = true;
      const h = new Int16Array(hb.buffer, hb.byteOffset, 4096);
      const geo = new THREE.PlaneGeometry(512, 512, 64, 64), p = geo.attributes.position as THREE.BufferAttribute, uv = geo.attributes.uv as THREE.BufferAttribute;
      for (let j = 0; j <= 64; j++) for (let i = 0; i <= 64; i++) {
        const k = j * 65 + i; let y = h[Math.min(63, j) * 64 + Math.min(63, i)]; if (y === -32768) y = 0;
        p.setXYZ(k, i * 8, y - 1.5, j * 8); uv.setXY(k, i / 64, j / 64);
      }
      geo.computeBoundingSphere();
      const mat = new THREE.MeshBasicMaterial({ map: img, alphaTest: .5, side: THREE.DoubleSide, color: 0xe4e4e4 });
      mat.onBeforeCompile = s => {
        s.uniforms.uMask = { value: r.mask };
        s.fragmentShader = 'uniform sampler2D uMask;\n' + s.fragmentShader.replace('#include <map_fragment>', 'if(texture2D(uMask,vMapUv).r>.5) discard;\n#include <map_fragment>');
      };
      r.mesh = new THREE.Mesh(geo, mat); r.mesh.position.set(r.meta.x * 512, 0, r.meta.z * 512);
      // A flat copy just below the relief hides cracks between regions and detail levels.
      let low = 32767; for (const y of h) if (y !== -32768 && y < low) low = y;
      const flat = new THREE.PlaneGeometry(512, 512).rotateX(Math.PI / 2).translate(256, 0, 256);
      const fuv = flat.attributes.uv as THREE.BufferAttribute, fp = flat.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < fuv.count; i++) fuv.setXY(i, fp.getX(i) / 512, fp.getZ(i) / 512);
      r.under = new THREE.Mesh(flat, new THREE.MeshBasicMaterial({ map: img, alphaTest: .5, side: THREE.DoubleSide, color: 0xc8c8c8 })); r.under.position.set(r.meta.x * 512, (low === 32767 ? 0 : low) - 8, r.meta.z * 512);
      this.group.add(r.mesh, r.under);
    } catch (e) { console.error(e); }
  }

  private async loadTile(name: string, region: string, bit: number) {
    this.tiles.set(name, null); this.pending++;
    try {
      const data = await this.src.bytes(`${this.dim}/t/${name}.bin.gz`);
      const id = ++this.seq;
      const res: any = await new Promise(ok => {
        this.jobs.set(id, ok);
        this.workers[id % this.workers.length].postMessage({ id, data, palette: this.m.palette, biomes: this.m.biomes, rows: this.atlas!.rows, shadows: this.q().shadows }, [data.buffer]);
      });
      if (this.dead || !this.tiles.has(name)) return;
      if (res.error) throw new Error(res.error);
      const [tx, tz] = name.split('.').map(Number), group = new THREE.Group();
      [res.solid, res.water].forEach((g: Geo, i) => {
        if (!g.index.length) return;
        const b = new THREE.BufferGeometry();
        b.setAttribute('position', new THREE.BufferAttribute(g.pos, 3));
        b.setAttribute('uv', new THREE.BufferAttribute(g.uv, 2));
        b.setAttribute('color', new THREE.BufferAttribute(g.col, 3, true));
        b.setIndex(new THREE.BufferAttribute(g.index, 1)); b.computeBoundingSphere();
        const mesh = new THREE.Mesh(b, this.mats[i]); mesh.renderOrder = i; group.add(mesh);
      });
      group.position.set(tx * 64, 0, tz * 64);
      this.group.add(group);
      this.tiles.set(name, { group, region, bit });
      this.setMask(region, bit, 255);
    } catch (e) { console.error(e); }
    finally { this.pending--; }
  }

  private setMask(region: string, bit: number, v: number) {
    const r = this.regions.get(region)!; (r.mask.image.data as Uint8Array)[bit] = v; r.mask.needsUpdate = true;
  }
  private drop(name: string) {
    const t = this.tiles.get(name); this.tiles.delete(name);
    if (!t) return;
    this.group.remove(t.group); t.group.children.forEach(c => (c as THREE.Mesh).geometry.dispose());
    this.setMask(t.region, t.bit, 0);
  }

  update(x: number, z: number, span: number) {
    if (!this.atlas) return;
    const radius = span > 520 ? 0 : Math.min(this.q().radius, Math.max(100, span * 1.1));
    const want: { name: string; region: string; bit: number; d: number }[] = [];
    for (const [key, r] of this.regions) {
      const d = Math.hypot(Math.max(r.meta.x * 512 - x, 0, x - (r.meta.x + 1) * 512), Math.max(r.meta.z * 512 - z, 0, z - (r.meta.z + 1) * 512));
      if (!r.loading && d < Math.max(1500, span * 3)) void this.loadRegion(r);
      if (d > radius) continue;
      for (const name of r.meta.tiles) {
        const [tx, tz] = name.split('.').map(Number), dist = Math.hypot(tx * 64 + 32 - x, tz * 64 + 32 - z);
        if (dist < radius && !this.tiles.has(name)) want.push({ name, region: key, bit: (tz - r.meta.z * 8) * 8 + tx - r.meta.x * 8, d: dist });
      }
    }
    want.sort((a, b) => a.d - b.d);
    for (const w of want) { if (this.pending >= this.workers.length * 2) break; void this.loadTile(w.name, w.region, w.bit); }
    for (const name of [...this.tiles.keys()]) {
      const [tx, tz] = name.split('.').map(Number);
      if (Math.hypot(tx * 64 + 32 - x, tz * 64 + 32 - z) > radius + 96) this.drop(name);
    }
  }
  reload() { for (const n of [...this.tiles.keys()]) this.drop(n); }
  get busy() { return this.pending > 0; }
  get loaded() { return [...this.tiles.values()].filter(Boolean).length; }

  dispose() {
    this.dead = true; this.reload();
    this.workers.forEach(w => w.terminate()); this.jobs.clear();
    for (const r of this.regions.values()) {
      r.mask.dispose(); if (r.under) { r.under.geometry.dispose(); (r.under.material as THREE.Material).dispose(); }
      if (r.mesh) { r.mesh.geometry.dispose(); const m = r.mesh.material as THREE.MeshBasicMaterial; m.map?.dispose(); m.dispose(); }
    }
    this.mats.forEach(m => m.dispose()); this.atlas?.tex.dispose(); this.group.clear();
  }
}
