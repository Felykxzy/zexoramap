/** The real server map: flat squaremap tiles on a canvas, with live players. */
import './style.css';
import { MAX_TILT, toScreen, toGround, rotate, footprint, type Cam } from './camera.ts';
import type { Config } from './boot.ts';
import { head, type PlayerData } from './players.ts';
import { setupMarks } from './marks.ts';
import { t, setLang, getLang, LANGS, type Key } from './i18n.ts';

interface World { name: string; zoom: number; spawn: { x: number; z: number } }
interface Player { name: string; uuid: string; skin?: string; world?: string; x?: number; y?: number; z?: number; yaw?: number }
interface Tile { img?: HTMLImageElement | ImageBitmap; at: number; used: number; version: string; loading: boolean; stale: boolean }

const DIMS: Record<string, Key> = { minecraft_overworld: 'overworld', minecraft_the_nether: 'nether', minecraft_the_end: 'end' };
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: object = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] { const e = document.createElement(tag); Object.assign(e, props); e.append(...kids); return e; }
const store = { get: (k: string) => { try { return localStorage.getItem('zx.' + k); } catch { return null; } }, set: (k: string, v: string) => { try { localStorage.setItem('zx.' + k, v); } catch { /* private mode */ } } };

export function start(config: Config) {
  const source = config.source!.replace(/\/$/, ''), api = (config.api ?? '').replace(/\/$/, '');
  setLang(store.get('lang') ?? (navigator.language.startsWith('uk') ? 'uk' : navigator.language.startsWith('en') ? 'en' : 'ru'));
  // The key travels in the #fragment, so it is never sent to GitHub or written to server logs.
  const fromLink = new URLSearchParams(location.hash.slice(1)).get('key');
  if (fromLink) { store.set('key', fromLink); history.replaceState(null, '', location.pathname + location.search); }
  const request = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) => fetch(api + path, { ...init, headers: { ...(store.get('key') ? { 'X-View-Key': store.get('key')! } : {}), ...init.headers }, signal: AbortSignal.timeout(15000), cache: 'no-store' });

  let worlds: World[] = Object.keys(DIMS).map(name => ({ name, zoom: 3, spawn: { x: 0, z: 0 } }));
  let world = 'minecraft_overworld', placed = false;
  const view = { x: 0, z: 0, ppb: 1 };
  try { const v = JSON.parse(store.get('live') ?? ''); Object.assign(view, { x: +v.x || 0, z: +v.z || 0, ppb: Math.min(16, Math.max(1 / 32, +v.ppb || 1)) }); if (DIMS[v.world]) world = v.world; placed = true; } catch { /* first visit */ }
  const current = () => worlds.find(w => w.name === world) ?? worlds[0];

  // ---------- camera ----------
  const cam: Cam = { tilt: 0, bearing: 0, dist: innerHeight * 2.5 };
  let mode3d = false, turn = 0;
  const offset = (px: number, py: number) => toGround(cam, px - innerWidth / 2, py - innerHeight / 2);
  const locate = (px: number, py: number) => { const [dx, dy] = offset(px, py); return { x: view.x + dx / view.ppb, z: view.z + dy / view.ppb }; };
  const project = (x: number, z: number) => { const p = toScreen(cam, (x - view.x) * view.ppb, (z - view.z) * view.ppb); return { ...p, x: p.x + innerWidth / 2, y: p.y + innerHeight / 2 }; };
  function steer(tilt: number, bearing: number) {
    cancelAnimationFrame(turn);
    cam.tilt = Math.max(0, Math.min(MAX_TILT, tilt)); cam.bearing = ((bearing % 360) + 360) % 360; dirty = true;
    $('#compass svg').style.transform = `rotate(${cam.bearing}deg)`;
  }
  function glide(tilt: number, bearing: number) {
    const t0 = cam.tilt, b0 = cam.bearing, db = ((bearing - b0 + 540) % 360) - 180, start = performance.now();
    const step = (now: number) => {
      const p = Math.max(0, Math.min(1, (now - start) / 600)), k = p * p * (3 - 2 * p);
      steer(t0 + (tilt - t0) * k, b0 + db * k);
      if (p < 1) turn = requestAnimationFrame(step);
    };
    turn = requestAnimationFrame(step);
  }
  function setMode(on: boolean) {
    mode3d = on; store.set('mode', on ? '3d' : '2d'); $('#compass').hidden = !on;
    for (const b of document.querySelectorAll<HTMLElement>('#modes button')) b.classList.toggle('on', b.dataset.mode === (on ? '3d' : '2d'));
    glide(on ? 45 : 0, 0);
  }

  // ---------- tiles ----------
  const canvas = $<HTMLCanvasElement>('#map'), g = canvas.getContext('2d')!;
  const tiles = new Map<string, Tile>();
  let loading = 0, dirty = true;
  const versions = new Map<string, { epoch: string; seq: number }>();

  function direct(path: string, tile: Tile) {
    return new Promise<void>(done => {
      const img = new Image(); img.referrerPolicy = 'no-referrer';
      img.onload = () => { tile.img = img; done(); };
      img.onerror = () => done(); // nothing rendered there, or the server sleeps: keep what we had
      // A new address every two minutes picks up changed blocks.
      img.src = `${source}${path}?t=${Math.floor(Date.now() / 120000)}`;
    });
  }
  async function load(path: string, tile: Tile) {
    tile.loading = true; tile.stale = false; loading++;
    try {
      if (!api) await direct(path, tile);
      else {
        const r = await request(path + (tile.version ? `?v=${tile.version}` : ''));
        if (r.status === 200) { const bmp = await createImageBitmap(await r.blob()); if (tile.img instanceof ImageBitmap) tile.img.close(); tile.img = bmp; }
        else if (r.status === 503) await direct(path, tile);
      }
    } catch { if (!tile.img) await direct(path, tile); }
    tile.loading = false; tile.at = Date.now(); loading--; dirty = true;
  }

  function draw() {
    const w = innerWidth, h = innerHeight;
    cam.dist = h * 2.5;
    const flat = !cam.tilt && !cam.bearing, f = footprint(cam, w, h);
    // Cap the backing store: iOS limits canvas size, and phones have little fill rate.
    const budget = matchMedia('(pointer: coarse)').matches ? 4e6 : 9e6;
    const dpr = Math.min(devicePixelRatio, 2, Math.sqrt(budget / (f.width * f.height)));
    const cw = Math.round(f.width * dpr), ch = Math.round(f.height * dpr);
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    Object.assign(canvas.style, {
      left: `${w / 2 + f.left}px`, top: `${h / 2 + f.top}px`, width: `${f.width}px`, height: `${f.height}px`,
      transformOrigin: `${-f.left}px ${-f.top}px`, transform: flat ? 'none' : `perspective(${cam.dist}px) rotateX(${cam.tilt}deg)`,
    });
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, f.width, f.height); g.imageSmoothingEnabled = false;
    g.translate(-f.left, -f.top); g.rotate(cam.bearing * Math.PI / 180); g.translate(-w / 2, -h / 2);
    // Ground area to fill, in the unrotated pixels used below.
    const corners = [[f.left, f.top], [f.left + f.width, f.top], [f.left, f.top + f.height], [f.left + f.width, f.top + f.height]].map(([x, y]) => rotate(x, y, -cam.bearing));
    const x0 = Math.min(...corners.map(c => c[0])), x1 = Math.max(...corners.map(c => c[0])), y0 = Math.min(...corners.map(c => c[1])), y1 = Math.max(...corners.map(c => c[1]));
    const max = current().zoom;
    let z = Math.max(0, Math.min(max, Math.ceil(max + Math.log2(view.ppb) - .01)));
    // A tilted view sees more ground: use coarser tiles so it never asks for more than 2D would.
    const count = (z: number, ax: number, bx: number, ay: number, by: number) => { const s = 512 * 2 ** (max - z) * view.ppb, ox = view.x * view.ppb, oz = view.z * view.ppb; return (Math.floor((ox + bx) / s) - Math.floor((ox + ax) / s) + 1) * (Math.floor((oz + by) / s) - Math.floor((oz + ay) / s) + 1); };
    if (!flat) { const limit = count(z, -w / 2, w / 2, -h / 2, h / 2); while (z > 0 && count(z, x0, x1, y0, y1) > limit) z--; }
    const size = 512 * 2 ** (max - z), px = size * view.ppb;
    const left = view.x - w / 2 / view.ppb, top = view.z - h / 2 / view.ppb;
    const now = Date.now(), wanted: [number, string, Tile][] = [];
    for (let ty = Math.floor((view.z + y0 / view.ppb) / size); ty * size < view.z + y1 / view.ppb; ty++) for (let tx = Math.floor((view.x + x0 / view.ppb) / size); tx * size < view.x + x1 / view.ppb; tx++) {
      const path = `/tiles/${world}/${z}/${tx}_${ty}.png`;
      let tile = tiles.get(path);
      if (!tile) tiles.set(path, (tile = { at: 0, used: now, version: '', loading: false, stale: true }));
      tile.used = now;
      // Missing tiles are retried sooner than loaded ones are refreshed.
      if (!tile.loading && (tile.stale || now - tile.at > (tile.img ? 120000 : 30000))) wanted.push([Math.hypot((tx + .5) * size - view.x, (ty + .5) * size - view.z), path, tile]);
      const sx = Math.round((tx * size - left) * view.ppb), sy = Math.round((ty * size - top) * view.ppb);
      const ex = Math.round(((tx + 1) * size - left) * view.ppb), ey = Math.round(((ty + 1) * size - top) * view.ppb);
      if (tile.img) g.drawImage(tile.img, sx, sy, ex - sx + (flat ? 0 : .5), ey - sy + (flat ? 0 : .5));
      else for (let up = 1; up <= z; up++) { // show a zoomed-out parent while loading
        const n = 2 ** up, parent = tiles.get(`/tiles/${world}/${z - up}/${Math.floor(tx / n)}_${Math.floor(ty / n)}.png`);
        if (!parent?.img) continue;
        const s = 512 / n; g.drawImage(parent.img, (((tx % n) + n) % n) * s, (((ty % n) + n) % n) * s, s, s, sx, sy, px, px); break;
      }
    }
    wanted.sort((a, b) => a[0] - b[0]);
    for (const [, path, tile] of wanted) { if (loading >= 4) break; void load(path, tile); }
    if (tiles.size > 220) for (const [k, v] of [...tiles].sort((a, b) => a[1].used - b[1].used).slice(0, tiles.size - 180)) if (!v.loading) { if (v.img instanceof ImageBitmap) v.img.close(); tiles.delete(k); }
  }

  async function pollChanges() {
    if (api && !document.hidden) {
      try {
        const name = world, v = versions.get(name);
        const r = await request(`/api/changes?world=${name}&epoch=${v?.epoch ?? ''}&seq=${v?.seq ?? 0}`);
        if (r.ok) {
          const c: { epoch: string; seq: number; reset: boolean; tiles: [number, number, number][] } = await r.json();
          if (c.epoch) {
            const version = `${c.epoch}.${c.seq}`;
            const mark = (tile: Tile) => { tile.version = version; tile.stale = true; };
            // After a server restart everything on screen is checked again.
            if (c.reset && v) for (const [k, tile] of tiles) if (k.startsWith(`/tiles/${name}/`)) mark(tile);
            for (const [z, x, y] of c.tiles) { const tile = tiles.get(`/tiles/${name}/${z}/${x}_${y}.png`); if (tile) mark(tile); }
            versions.set(name, c); dirty = true;
          }
        }
      } catch { /* next round */ }
    }
    setTimeout(pollChanges, 10000);
  }

  // ---------- players ----------
  let players: Player[] = [], following: string | null = null;
  let status: Key | 'stored' = api ? 'error' : 'noapi';
  const markers = new Map<string, { el: HTMLElement; x: number; z: number; p: Player }>();

  function setPlayers(list: Player[]) {
    players = list;
    const seen = new Set<string>();
    for (const p of list) {
      if (p.x === undefined || p.z === undefined) continue;
      seen.add(p.uuid);
      let m = markers.get(p.uuid);
      if (!m) {
        const e = el('button', { className: 'player', onclick: () => pick(p.uuid) }, el('b'), head(p as unknown as PlayerData), el('span', { textContent: p.name }));
        $('#markers').append(e); markers.set(p.uuid, (m = { el: e, x: p.x, z: p.z, p }));
      }
      if (m.p.world !== p.world || Math.hypot(p.x - m.x, p.z - m.z) > 64) { m.x = p.x; m.z = p.z; }
      m.p = p;
    }
    for (const [id, m] of markers) if (!seen.has(id)) { m.el.remove(); markers.delete(id); }
    if (following && !seen.has(following)) following = null;
    showStatus(); renderPlayers();
  }
  function pick(uuid: string) {
    const p = players.find(p => p.uuid === uuid); if (!p || p.x === undefined) return;
    following = following === uuid ? null : uuid;
    setWorld(p.world!, false); view.x = p.x; view.z = p.z!; view.ppb = Math.max(view.ppb, 3); dirty = true; renderPlayers();
  }
  function showStatus() {
    const s = $('#status');
    s.className = 'panel chip ' + (status === 'stored' ? 'offline' : status);
    s.textContent = status === 'stored' ? t('offline') : t(status);
    $('#playersBtn').textContent = `${t('players')} · ${players.length}`;
  }
  function renderPlayers() {
    const box = $('#players'); if (box.hidden) return;
    box.replaceChildren(...(players.length ? players.map(p => {
      const where = p.x === undefined ? t('hidden') : `${p.x} ${p.y} ${p.z} · ${t(DIMS[p.world!] ?? 'overworld')}`;
      const row = el('button', { className: 'row' + (following === p.uuid ? ' on' : ''), onclick: () => pick(p.uuid) }, head(p as unknown as PlayerData), el('span', {}, p.name, el('small', { textContent: where })));
      if (p.x !== undefined) row.append(el('small', { textContent: t(following === p.uuid ? 'stop' : 'follow') }));
      return row;
    }) : [el('div', { className: 'note', textContent: t('nobody') })]));
  }
  let fails = 0;
  async function pollState() {
    if (!document.hidden) {
      try {
        const r = await request('/api/state');
        if (r.status === 401) { status = 'denied'; setPlayers([]); }
        else {
          if (!r.ok) throw new Error(String(r.status));
          const s: { online: boolean; worlds: World[]; players: Player[] } = await r.json();
          if (s.worlds.length) {
            worlds = s.worlds; fillWorlds();
            if (!placed) { placed = true; view.x = current().spawn.x; view.z = current().spawn.z; dirty = true; }
          }
          status = s.online ? 'live' : 'stored'; fails = 0; setPlayers(s.players);
        }
      } catch { if (++fails > 2) { status = 'error'; setPlayers([]); } }
    }
    setTimeout(pollState, status === 'live' ? (players.length ? 1500 : 5000) : 15000);
  }

  // ---------- menu ----------
  function renderMenu() {
    const menu = $('#menu'); if (menu.hidden) return;
    const lang = el('select', { onchange: () => { setLang(lang.value); store.set('lang', lang.value); translate(); } }, ...LANGS.map(v => el('option', { value: v, textContent: { ru: 'Русский', uk: 'Українська', en: 'English' }[v] })));
    lang.value = getLang();
    menu.replaceChildren(
      el('label', { className: 'row' }, el('span', { textContent: t('language') }), lang),
      el('button', { className: 'row', textContent: t('full'), hidden: !document.documentElement.requestFullscreen, onclick: () => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()) }),
    );
  }
  function fillWorlds() {
    const sel = $<HTMLSelectElement>('#dim');
    sel.replaceChildren(...worlds.map(w => el('option', { value: w.name, textContent: t(DIMS[w.name] ?? 'overworld') })));
    sel.value = world;
  }
  function setWorld(name: string, recentre = true) {
    if (name === world || !DIMS[name]) return;
    world = name; $<HTMLSelectElement>('#dim').value = name;
    if (recentre) { following = null; view.x = current().spawn.x; view.z = current().spawn.z; }
    marks.render(); dirty = true;
  }
  function translate() {
    $<HTMLInputElement>('#q').placeholder = t('search');
    fillWorlds(); showStatus(); renderPlayers(); renderMenu(); marks.render();
  }

  // ---------- input ----------
  const pointers = new Map<number, { x: number; y: number }>();
  const zoomAt = (factor: number, px = innerWidth / 2, py = innerHeight / 2) => {
    const next = Math.min(16, Math.max(1 / 32, view.ppb * factor));
    if (!following) { const [dx, dy] = offset(px, py); view.x += dx * (1 / view.ppb - 1 / next); view.z += dy * (1 / view.ppb - 1 / next); }
    view.ppb = next; dirty = true;
  };
  const pan = (x: number, y: number, nx: number, ny: number) => {
    if (following) { following = null; renderPlayers(); }
    const a = offset(x, y), b = offset(nx, ny); view.x += (a[0] - b[0]) / view.ppb; view.z += (a[1] - b[1]) / view.ppb; dirty = true;
  };
  let turning = false, gesture: '' | 'tilt' | 'pinch' = '';
  const starts = new Map<number, { x: number; y: number }>();
  canvas.addEventListener('pointerdown', e => {
    // Right drag (or Ctrl + drag) turns and tilts the 3D view.
    turning = mode3d && e.pointerType === 'mouse' && (e.button === 2 || (e.button === 0 && e.ctrlKey));
    if (e.button && !turning) return;
    marks.cancel(); cancelAnimationFrame(turn); if (mode3d) steer(cam.tilt, cam.bearing);
    canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); $('#menu').hidden = $('#players').hidden = true;
    gesture = ''; starts.clear(); for (const [id, p] of pointers) starts.set(id, { ...p });
  });
  canvas.addEventListener('pointermove', e => {
    const p = pointers.get(e.pointerId), at = locate(e.clientX, e.clientY);
    $('#coords').textContent = `X ${Math.floor(at.x)}  Z ${Math.floor(at.z)}`;
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (turning) steer(cam.tilt - dy * .3, cam.bearing + dx * .4);
    else if (pointers.size === 1) pan(p.x, p.y, e.clientX, e.clientY);
    else if (pointers.size === 2) {
      const [otherId, o] = [...pointers].find(([id]) => id !== e.pointerId)!;
      const d0 = Math.hypot(p.x - o.x, p.y - o.y), d1 = Math.hypot(e.clientX - o.x, e.clientY - o.y);
      // Two fingers sliding up or down together tilt; anything else zooms, turns and moves.
      if (!gesture) {
        const a = starts.get(e.pointerId)!, b = starts.get(otherId)!, ay = e.clientY - a.y, by = o.y - b.y;
        if (Math.abs(ay) > 12 && Math.abs(by) > 12) gesture = mode3d && ay * by > 0 && Math.abs(ay) > Math.abs(e.clientX - a.x) && Math.abs(by) > Math.abs(o.x - b.x) && Math.abs(d1 - Math.hypot(a.x - b.x, a.y - b.y)) < 30 ? 'tilt' : 'pinch';
        else if (Math.abs(d1 - Math.hypot(a.x - b.x, a.y - b.y)) > 25 || Math.abs(e.clientX - a.x) > 25) gesture = 'pinch';
      }
      if (gesture === 'tilt') steer(cam.tilt - dy * .2, cam.bearing);
      else if (gesture === 'pinch') {
        const mx = (e.clientX + o.x) / 2, my = (e.clientY + o.y) / 2;
        pan((p.x + o.x) / 2, (p.y + o.y) / 2, mx, my);
        if (d0 > 10 && d1 > 10) {
          zoomAt(d1 / d0, mx, my);
          if (mode3d) {
            const before = locate(mx, my);
            steer(cam.tilt, cam.bearing + (Math.atan2(e.clientY - o.y, e.clientX - o.x) - Math.atan2(p.y - o.y, p.x - o.x)) * 180 / Math.PI);
            const after = locate(mx, my); if (!following) { view.x += before.x - after.x; view.z += before.z - after.z; }
          }
        }
      }
    }
    p.x = e.clientX; p.y = e.clientY;
  });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(ev, e => pointers.delete((e as PointerEvent).pointerId));
  canvas.addEventListener('wheel', e => { e.preventDefault(); zoomAt(Math.exp(-Math.max(-100, Math.min(100, e.deltaY)) * .002), e.clientX, e.clientY); }, { passive: false });
  canvas.addEventListener('dblclick', e => zoomAt(2, e.clientX, e.clientY));
  addEventListener('resize', () => (dirty = true));
  $('#zin').onclick = () => zoomAt(1.6);
  $('#zout').onclick = () => zoomAt(1 / 1.6);
  $('#dim').onchange = e => setWorld((e.target as HTMLSelectElement).value);
  $('#menuBtn').onclick = () => { $('#players').hidden = true; $('#menu').hidden = !$('#menu').hidden; renderMenu(); };
  $('#playersBtn').onclick = () => { $('#menu').hidden = true; $('#players').hidden = !$('#players').hidden; renderPlayers(); };
  $<HTMLFormElement>('#search').onsubmit = e => {
    e.preventDefault();
    const q = $<HTMLInputElement>('#q').value.trim(), n = q.match(/-?\d+/g)?.map(Number);
    const p = q && players.find(p => p.name.toLowerCase().includes(q.toLowerCase()));
    if (p) pick(p.uuid);
    else if (n && n.length >= 2 && /^[-\d\s,;xyz:=]+$/i.test(q)) { following = null; view.x = n[0]; view.z = n[n.length >= 3 ? 2 : 1]; view.ppb = Math.max(view.ppb, 2); dirty = true; }
    $<HTMLInputElement>('#q').blur();
  };
  const marks = setupMarks({
    api, view, canvas, request, world: () => world, spawn: () => current().spawn,
    project, locate, go: (name, x, z) => { following = null; setWorld(name, false); renderPlayers(); }, redraw: () => (dirty = true),
  });
  $('#modes [data-mode="iso"]').hidden = true;
  for (const b of document.querySelectorAll<HTMLElement>('#modes button')) b.onclick = () => setMode(b.dataset.mode === '3d');
  $('#compass').onclick = () => glide(45, 0);
  $('#compass').title = 'Reset camera';
  setMode(store.get('mode') === '3d');

  let last = performance.now(), redraw = 0;
  function frame(now: number) {
    const dt = Math.min(.1, (now - last) / 1000); last = now;
    const k = 1 - Math.exp(-dt * 3);
    for (const m of markers.values()) { m.x += (m.p.x! - m.x) * k; m.z += (m.p.z! - m.z) * k; }
    if (following) {
      const m = markers.get(following);
      if (m) { setWorld(m.p.world!, false); if (Math.hypot(view.x - m.x, view.z - m.z) > .05) { view.x = m.x; view.z = m.z; dirty = true; } }
    }
    if (dirty || now - redraw > 1000) { dirty = false; redraw = now; draw(); }
    for (const m of markers.values()) {
      // +0.5: squaremap reports whole block positions.
      const at = project(m.x + .5, m.z + .5);
      m.el.hidden = m.p.world !== world || !at.visible;
      m.el.style.transform = `translate(${at.x}px,${at.y}px)`; m.el.style.zIndex = String(Math.round(at.y) + 10000);
      (m.el.firstChild as HTMLElement).style.transform = `rotate(${(m.p.yaw ?? 0) + 180 + cam.bearing}deg)`;
    }
    marks.frame();
    const nice = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find(n => n * view.ppb >= 50) ?? 2000;
    $('#scale i').style.width = nice * view.ppb + 'px'; $('#scale span').textContent = `${nice} m`;
    requestAnimationFrame(frame);
  }
  setInterval(() => store.set('live', JSON.stringify({ ...view, world })), 2000);
  requestAnimationFrame(frame);
  translate();
  if (api) { void pollState(); void pollChanges(); }
  (window as any).zx = { view, tiles, markers, cam };
}
