import * as THREE from 'three';
import type { Dim } from '../core/convert.ts';
export interface PlayerData { name: string; uuid: string; world: Dim; x?: number; y?: number; z?: number; yaw?: number; skin?: string }
export interface Feed { online: boolean; players: PlayerData[] }
export interface Marker { data: PlayerData; el: HTMLElement; pos: THREE.Vector3; target: THREE.Vector3; yaw: number }

export function head(p: PlayerData): HTMLElement {
  const h = document.createElement('div'); h.className = 'head';
  if (p.skin && /^https:\/\/textures\.minecraft\.net\/texture\/[0-9a-f]+$/i.test(p.skin)) {
    for (const cls of ['face', 'hat']) { const i = document.createElement('i'); i.className = cls; i.style.backgroundImage = `url("${p.skin}")`; h.append(i); }
  } else {
    const img = new Image(); img.alt = ''; img.referrerPolicy = 'no-referrer';
    // Real Mojang accounts have version 4 UUIDs; offline ones can only be looked up by name.
    const id = /^[0-9a-f]{12}4[0-9a-f]{19}$/i.test(p.uuid) ? p.uuid : p.name.replace(/^\./, '');
    img.src = `https://mc-heads.net/avatar/${encodeURIComponent(id)}/32`;
    img.onerror = () => { img.remove(); h.textContent = p.name.replace(/^\./, '')[0]?.toUpperCase() ?? '?'; };
    h.append(img);
  }
  return h;
}

export class Players {
  markers = new Map<string, Marker>();
  list: PlayerData[] = [];
  constructor(private layer: HTMLElement, private onPick: (uuid: string) => void) {}
  set(list: PlayerData[]) {
    this.list = list;
    const seen = new Set<string>();
    for (const p of list) {
      if (p.x === undefined || p.z === undefined) continue;
      seen.add(p.uuid);
      const to = new THREE.Vector3(p.x, p.y ?? 70, p.z);
      let m = this.markers.get(p.uuid);
      if (!m) {
        const el = document.createElement('button'); el.className = 'player';
        const arrow = document.createElement('b'), name = document.createElement('span'); name.textContent = p.name;
        el.append(arrow, head(p), name); el.onclick = () => this.onPick(p.uuid);
        this.layer.append(el);
        m = { data: p, el, pos: to.clone(), target: to, yaw: p.yaw ?? 0 }; this.markers.set(p.uuid, m);
      }
      // Teleports and dimension changes jump instead of gliding across the world.
      if (m.data.world !== p.world || m.pos.distanceTo(to) > 64) m.pos.copy(to);
      m.data = p; m.target = to;
    }
    for (const [id, m] of this.markers) if (!seen.has(id)) { m.el.remove(); this.markers.delete(id); }
  }
  frame(dt: number, camera: THREE.Camera, camYaw: number, dim: Dim, w: number, h: number) {
    const v = new THREE.Vector3(), k = 1 - Math.exp(-dt * 3);
    for (const m of this.markers.values()) {
      m.pos.lerp(m.target, k);
      m.yaw += (((((m.data.yaw ?? 0) - m.yaw) % 360) + 540) % 360 - 180) * k;
      v.set(m.pos.x, m.pos.y + 2, m.pos.z).project(camera);
      const show = m.data.world === dim && v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1;
      m.el.hidden = !show;
      if (!show) continue;
      m.el.style.transform = `translate(${(v.x + 1) * w / 2}px,${(1 - v.y) * h / 2}px)`;
      (m.el.firstChild as HTMLElement).style.transform = `rotate(${m.yaw + 180 + camYaw}deg)`;
    }
  }
}
