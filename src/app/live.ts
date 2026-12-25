/** The real server map: flat squaremap tiles on a canvas, with live players. */
import './style.css';
import { MAX_TILT, toScreen, toGround, rotate, footprint, type Cam } from './camera.ts';
import type { Config } from './boot.ts';
import { head, type PlayerData } from './players.ts';
import { select, QUALITY, type Quality } from './lod.ts';
import { createGL } from './gl.ts';
import { createTerrain, type TileFn } from '../terrain3d/view.ts';
import { belowSurface } from '../terrain3d/core.ts';
import { setupMarks } from './marks.ts';
import { t, setLang, getLang, LANGS, type Key } from './i18n.ts';

interface World { name: string; zoom: number; spawn: { x: number; z: number } }
interface Player { name: string; uuid: string; skin?: string; world?: string; x?: number; y?: number; z?: number; yaw?: number; health?: number; armor?: number }
interface Tile { img?: HTMLImageElement | ImageBitmap; at: number; used: number; version: string; loading: boolean; stale: boolean; stop?: AbortController }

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
  const request = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) => fetch(api + path, { ...init, headers: { ...(store.get('key') ? { 'X-View-Key': store.get('key')! } : {}), ...init.headers }, signal: init.signal ?? AbortSignal.timeout(15000), cache: 'no-store' });

  let worlds: World[] = Object.keys(DIMS).map(name => ({ name, zoom: 3, spawn: { x: 0, z: 0 } }));
  let world = 'minecraft_overworld', placed = false;
  const view = { x: 0, z: 0, ppb: 1 };
  try { const v = JSON.parse(store.get('live') ?? ''); Object.assign(view, { x: +v.x || 0, z: +v.z || 0, ppb: Math.min(16, Math.max(1 / 32, +v.ppb || 1)) }); if (DIMS[v.world]) world = v.world; placed = true; } catch { /* first visit */ }
  const current = () => worlds.find(w => w.name === world) ?? worlds[0];

  // ---------- camera ----------
  const cam: Cam = { tilt: 0, bearing: 0, dist: innerHeight * 2.5 };
  let mode3d = false, solid = false, turn = 0, ground = 64;
  const view3 = () => ({ ...view, y: ground, bearing: cam.bearing, tilt: cam.tilt, dist: cam.dist, w: innerWidth, h: innerHeight });
  const is3d = () => solid && !!terrain && world === 'minecraft_overworld';
  const offset = (px: number, py: number) => toGround(cam, px - innerWidth / 2, py - innerHeight / 2);
  const locate = (px: number, py: number) => { if (is3d()) return terrain!.pick(px, py); const [dx, dy] = offset(px, py); return { x: view.x + dx / view.ppb, z: view.z + dy / view.ppb }; };
  const project = (x: number, z: number, y?: number) => { if (is3d()) return terrain!.project(x, z, y); const p = toScreen(cam, (x - view.x) * view.ppb, (z - view.z) * view.ppb); return { ...p, x: p.x + innerWidth / 2, y: p.y + innerHeight / 2 }; };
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
  function setMode(mode: string) {
    // '3d' — прежний режим 2.5D (сохранён для старых настроек), 'solid' — объёмный рельеф.
    solid = mode === 'solid' && !!terrain; if (mode === 'solid' && !terrain) mode = '3d';
    mode3d = mode !== '2d'; store.set('mode', mode); $('#compass').hidden = !mode3d; $('#banner').hidden = true; dirty = true;
    for (const b of document.querySelectorAll<HTMLElement>('#modes button')) b.classList.toggle('on', b.dataset.mode === mode);
    glide(mode3d ? (solid ? 50 : 45) : 0, 0);
  }

  // ---------- settings ----------
  const tr = (ru: string, uk: string, en: string) => ({ ru, uk, en })[getLang()];
  let quality = (store.get('quality') ?? 'high') as Quality; if (!QUALITY[quality]) quality = 'high';
  const show = { coords: store.get('coords') !== '0', names: store.get('names') !== '0', fps: store.get('fps') === '1' };
  const fpsBox = el('div', { id: 'fps', className: 'panel chip', hidden: !show.fps }), card = el('aside', { id: 'card', className: 'panel sheet', hidden: true });
  document.body.append(fpsBox, card);
  const applyShow = () => { document.body.classList.toggle('nonames', !show.names); document.body.classList.toggle('nocoords', !show.coords); fpsBox.hidden = !show.fps; };
  applyShow();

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
    const stop = (tile.stop = new AbortController()), timer = setTimeout(() => stop.abort(), 15000);
    try {
      if (!api) await direct(path, tile);
      else {
        const r = await request(path + (tile.version ? `?v=${tile.version}` : ''), { signal: stop.signal });
        if (r.status === 200) { const bmp = await createImageBitmap(await r.blob()); if (tile.img instanceof ImageBitmap) tile.img.close(); tile.img = bmp; }
        else if (r.status === 503) await direct(path, tile);
      }
    } catch { if (!tile.img && !stop.signal.aborted) await direct(path, tile); }
    clearTimeout(timer); tile.loading = false; tile.at = stop.signal.aborted ? 0 : Date.now(); tile.stale ||= stop.signal.aborted; loading--; dirty = true;
  }

  const gl3 = createGL(canvas);
  const terrain = config.terrain ? createTerrain(canvas, config.terrain, () => (dirty = true), bad => {
    const box = $('#banner'); box.hidden = !bad || !solid; if (!bad || !solid) return;
    box.replaceChildren(tr('Рельеф недоступен', 'Рельєф недоступний', 'Terrain unavailable') + ' ', el('button', { textContent: tr('Открыть 2.5D', 'Відкрити 2.5D', 'Switch to 2.5D'), onclick: () => setMode('3d') }));
  }) : null;
  let shown = new Set<string>();
  function draw3d() {
    const w = innerWidth, h = innerHeight, q = QUALITY[quality], max = current().zoom, now = Date.now();
    cam.dist = h * 2.5;
    const m = following ? markers.get(following) : null;
    ground = m?.p.y ?? (terrain!.surface(view.x, view.z) ?? ground - 1) + 1;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; Object.assign(canvas.style, { left: '0px', top: '0px', width: `${w}px`, height: `${h}px`, transform: 'none' }); }
    gl3?.hide(); canvas.style.opacity = '0'; // остаётся сверху и принимает жесты
    const wanted: [number, string, Tile][] = [], next = new Set<string>();
    const tile: TileFn = (rx, rz, level, d) => {
      for (let up = Math.min(max, level); up <= max; up++) {
        const n = 2 ** up, x = Math.floor(rx / n), y = Math.floor(rz / n), path = `/tiles/${world}/${max - up}/${x}_${y}.png`;
        let t = tiles.get(path);
        if (up === Math.min(max, level)) {
          if (!t) tiles.set(path, (t = { at: 0, used: now, version: '', loading: false, stale: true }));
          next.add(path);
          if (!t.loading && (t.stale || now - t.at > (t.img ? 120000 : 30000))) wanted.push([d, path, t]);
        }
        if (t) t.used = now;
        if (t?.img) return { img: t.img, u: (rx - x * n) / n, v: (rz - y * n) / n, s: 1 / n };
      }
      return null;
    };
    terrain!.draw(view3(), quality, tile, new Set([...tiles.values()].map(t => t.img)));
    for (const path of shown) if (!next.has(path)) tiles.get(path)?.stop?.abort();
    shown = next;
    for (const [, path, t] of wanted.sort((a, b) => a[0] - b[0])) { if (loading >= q.parallel) break; void load(path, t); }
    const cap = Math.max(q.cache, next.size * 2);
    if (tiles.size > cap) for (const [k, v] of [...tiles].sort((a, b) => a[1].used - b[1].used).slice(0, tiles.size - cap)) if (!v.loading) { if (v.img instanceof ImageBitmap) v.img.close(); tiles.delete(k); }
  }
  function draw() {
    if (is3d()) return draw3d();
    terrain?.hide(); canvas.style.opacity = '';
    const w = innerWidth, h = innerHeight, q = QUALITY[quality];
    cam.dist = h * 2.5;
    const flat = !cam.tilt && !cam.bearing, webgl = !flat && gl3, f = webgl || flat ? { left: -w / 2, top: -h / 2, width: w, height: h } : footprint(cam, w, h);
    const want = Math.min(devicePixelRatio, q.dpr), dpr = Math.min(want, Math.sqrt(16e6 / (f.width * f.height)));
    const cw = Math.round(f.width * dpr), ch = Math.round(f.height * dpr);
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    Object.assign(canvas.style, {
      left: `${w / 2 + f.left}px`, top: `${h / 2 + f.top}px`, width: `${f.width}px`, height: `${f.height}px`,
      transformOrigin: `${-f.left}px ${-f.top}px`, transform: flat || webgl ? 'none' : `perspective(${cam.dist}px) rotateX(${cam.tilt}deg)`,
    });
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, f.width, f.height); g.imageSmoothingEnabled = false;
    if (!webgl) { gl3?.hide(); g.translate(-f.left, -f.top); g.rotate(cam.bearing * Math.PI / 180); g.translate(-w / 2, -h / 2); }
    else webgl.begin(cam, w, h, dpr);
    const max = current().zoom, leaves = select(cam, view, w, h, max, want, q.leaves);
    const now = Date.now(), wanted: [number, string, Tile][] = [], next = new Set<string>();
    for (const { z, x, y, d } of leaves) {
      const path = `/tiles/${world}/${z}/${x}_${y}.png`, size = 512 * 2 ** (max - z);
      next.add(path);
      let tile = tiles.get(path);
      if (!tile) tiles.set(path, (tile = { at: 0, used: now, version: '', loading: false, stale: true }));
      tile.used = now;
      if (!tile.loading && (tile.stale || now - tile.at > (tile.img ? 120000 : 30000))) wanted.push([d, path, tile]);
      // Until a tile arrives, stretch the closest loaded parent so the map never blinks.
      let img = tile.img, n = 1;
      for (let up = 1; !img && up <= z; up++) { n = 2 ** up; const p = tiles.get(`/tiles/${world}/${z - up}/${Math.floor(x / n)}_${Math.floor(y / n)}.png`); if (p?.img) { p.used = now; img = p.img; } }
      if (!img) continue;
      const u = (((x % n) + n) % n) / n, v = (((y % n) + n) % n) / n;
      const gx = (x * size - view.x) * view.ppb, gy = (y * size - view.z) * view.ppb, px = size * view.ppb;
      if (webgl) webgl.draw(img, gx, gy, px, u, v, 1 / n);
      else {
        // Both edges are rounded to device pixels, so neighbours meet without a seam.
        const snap = (value: number) => Math.round(value * dpr) / dpr, sx = snap(gx + w / 2), sy = snap(gy + h / 2);
        g.drawImage(img, u * 512, v * 512, 512 / n, 512 / n, sx, sy, snap(gx + px + w / 2) - sx, snap(gy + px + h / 2) - sy);
      }
    }
    // Drop downloads that the camera has already left behind.
    for (const path of shown) if (!next.has(path)) tiles.get(path)?.loading && tiles.get(path)!.stop?.abort();
    shown = next;
    wanted.sort((a, b) => a[0] - b[0]);
    for (const [, path, tile] of wanted) { if (loading >= q.parallel) break; void load(path, tile); }
    const cap = Math.max(q.cache, next.size * 2);
    if (tiles.size > cap) for (const [k, v] of [...tiles].sort((a, b) => a[1].used - b[1].used).slice(0, tiles.size - cap)) if (!v.loading) { if (v.img instanceof ImageBitmap) v.img.close(); tiles.delete(k); }
    gl3?.sweep(new Set([...tiles.values()].map(t => t.img)));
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
    if (selected && !list.some(p => p.uuid === selected)) selected = null;
    for (const m of markers.values()) m.el.querySelector('span')!.replaceChildren(el('i', { textContent: m.p.name + ' ' }), el('em', { textContent: `Y ${m.p.y}` }));
    showStatus(); renderPlayers(); renderCard();
  }
  let selected: string | null = null, flight = 0;
  function pick(uuid: string) {
    const p = players.find(p => p.uuid === uuid); if (!p) return;
    selected = uuid; following = null; $('#players').hidden = true; renderCard(); renderPlayers();
    if (p.x === undefined) return;
    setWorld(p.world!, false); cancelAnimationFrame(flight);
    const from = { x: view.x, z: view.z, ppb: view.ppb }, ppb = Math.max(view.ppb, 3), start = performance.now();
    const step = (now: number) => {
      const t = Math.max(0, Math.min(1, (now - start) / 600)), k = 1 - (1 - t) ** 3;
      view.x = from.x + (p.x! - from.x) * k; view.z = from.z + (p.z! - from.z) * k; view.ppb = from.ppb + (ppb - from.ppb) * k; dirty = true;
      if (t < 1) flight = requestAnimationFrame(step);
    };
    flight = requestAnimationFrame(step);
  }
  function renderCard() {
    const p = players.find(p => p.uuid === selected);
    card.hidden = !p; if (!p) return;
    const line = (text: string) => el('div', { className: 'note', textContent: text });
    card.replaceChildren(
      el('div', { className: 'row' }, head(p as unknown as PlayerData), el('span', { textContent: p.name }), el('button', { textContent: '✕', onclick: () => { selected = following = null; renderCard(); renderPlayers(); } })),
      ...(terrain && p.world === 'minecraft_overworld' && p.y !== undefined && belowSurface(p.y, terrain.surface(p.x!, p.z!)) ? [line(tr('▼ Ниже поверхности (по снимку)', '▼ Нижче поверхні (за знімком)', '▼ Below surface (per snapshot)'))] : []),
      line(p.x === undefined ? t('hidden') : `X ${p.x}  Y ${p.y}  Z ${p.z} · ${t(DIMS[p.world!] ?? 'overworld')}`),
      ...(p.health == null ? [] : [line(`❤ ${p.health}${p.armor == null ? '' : `   🛡 ${p.armor}`}`)]),
      el('button', { className: 'primary', hidden: p.x === undefined, textContent: t(following === p.uuid ? 'stop' : 'follow'), onclick: () => { cancelAnimationFrame(flight); following = following === p.uuid ? null : p.uuid; renderCard(); renderPlayers(); } }));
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
    const pickQ = el('select', { onchange: () => { quality = pickQ.value as Quality; store.set('quality', quality); dirty = true; } }, ...[['low', tr('Низкое', 'Низька', 'Low')], ['medium', tr('Среднее', 'Середня', 'Medium')], ['high', tr('Высокое', 'Висока', 'High')], ['ultra', tr('Ультра', 'Ультра', 'Ultra')]].map(([value, textContent]) => el('option', { value, textContent })));
    pickQ.value = quality;
    const toggle = (key: keyof typeof show, text: string) => { const box = el('input', { type: 'checkbox', checked: show[key], onchange: () => { show[key] = box.checked; store.set(key, box.checked ? '1' : '0'); applyShow(); } }); return el('label', { className: 'row' }, el('span', { textContent: text }), box); };
    menu.replaceChildren(
      el('label', { className: 'row' }, el('span', { textContent: t('quality') }), pickQ),
      toggle('coords', tr('Координаты', 'Координати', 'Coordinates')), toggle('names', tr('Никнеймы', 'Нікнейми', 'Nicknames')), toggle('fps', 'FPS'),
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
    if (following) { following = null; renderPlayers(); renderCard(); }
    cancelAnimationFrame(flight);
    const a = offset(x, y), b = offset(nx, ny); view.x += (a[0] - b[0]) / view.ppb; view.z += (a[1] - b[1]) / view.ppb; dirty = true;
  };
  let speed = { x: 0, y: 0, at: 0 }, zoomLeft = 0, zoomX = 0, zoomY = 0;
  let turning = false, gesture: '' | 'tilt' | 'pinch' = '';
  const starts = new Map<number, { x: number; y: number }>();
  canvas.addEventListener('pointerdown', e => {
    // Right drag (or Ctrl + drag) turns and tilts the 3D view.
    turning = mode3d && e.pointerType === 'mouse' && (e.button === 2 || (e.button === 0 && e.ctrlKey));
    if (e.button && !turning) return;
    speed = { x: 0, y: 0, at: 0 }; zoomLeft = 0; cancelAnimationFrame(flight);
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
    else if (pointers.size === 1) {
      const gap = Math.max(8, e.timeStamp - speed.at); speed = { x: dx / gap, y: dy / gap, at: e.timeStamp };
      pan(p.x, p.y, e.clientX, e.clientY);
    }
    else if (pointers.size === 2) { speed.at = 0;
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
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(ev, e => {
    // A finger that rested before lifting does not throw the map.
    if (pointers.delete((e as PointerEvent).pointerId) && (e.timeStamp - speed.at > 80 || ev !== 'pointerup' || pointers.size)) speed.at = 0;
  });
  canvas.addEventListener('wheel', e => { e.preventDefault(); zoomLeft += -Math.max(-100, Math.min(100, e.deltaY)) * .002; zoomX = e.clientX; zoomY = e.clientY; speed.at = 0; }, { passive: false });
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
  $('#modes [data-mode="solid"]').hidden = !terrain;
  for (const b of document.querySelectorAll<HTMLElement>('#modes button')) b.onclick = () => setMode(b.dataset.mode!);
  $('#compass').onclick = () => glide(solid ? 50 : 45, 0);
  $('#compass').title = 'Reset camera';
  setMode(store.get('mode') ?? '2d');

  let last = performance.now(), redraw = 0, frames = 0, counted = last;
  function frame(now: number) {
    const dt = Math.min(.1, (now - last) / 1000); last = now;
    const k = 1 - Math.exp(-dt * 3);
    if (zoomLeft) { const part = Math.abs(zoomLeft) < .005 ? zoomLeft : zoomLeft * (1 - Math.exp(-dt * 18)); zoomLeft -= part; zoomAt(Math.exp(part), zoomX, zoomY); }
    if (speed.at && !pointers.size) {
      pan(innerWidth / 2, innerHeight / 2, innerWidth / 2 + speed.x * dt * 1000, innerHeight / 2 + speed.y * dt * 1000);
      speed.x *= Math.exp(-dt * 5); speed.y *= Math.exp(-dt * 5); if (Math.hypot(speed.x, speed.y) < .02) speed.at = 0;
    }
    if (show.fps) { frames++; if (now - counted > 1000) { fpsBox.textContent = `${Math.round(frames * 1000 / (now - counted))} FPS`; frames = 0; counted = now; } }
    for (const m of markers.values()) { m.x += (m.p.x! - m.x) * k; m.z += (m.p.z! - m.z) * k; }
    if (following) {
      const m = markers.get(following);
      if (m) { setWorld(m.p.world!, false); if (Math.hypot(view.x - m.x, view.z - m.z) > .05) { view.x = m.x; view.z = m.z; dirty = true; } }
    }
    if (dirty || now - redraw > 1000) { dirty = false; redraw = now; draw(); }
    for (const m of markers.values()) {
      // +0.5: squaremap reports whole block positions.
      const at = project(m.x + .5, m.z + .5, m.p.y);
      m.el.classList.toggle('under', is3d() && belowSurface(m.p.y!, terrain!.surface(m.x, m.z)) === true);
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
