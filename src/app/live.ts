/** The real server map: flat squaremap tiles on a canvas, with live players. */
import './style.css';
import type { Config } from './boot.ts';
import { head, type PlayerData } from './players.ts';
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
  const request = (path: string) => fetch(api + path, { headers: store.get('key') ? { 'X-View-Key': store.get('key')! } : {}, signal: AbortSignal.timeout(15000), cache: 'no-store' });

  let worlds: World[] = Object.keys(DIMS).map(name => ({ name, zoom: 3, spawn: { x: 0, z: 0 } }));
  let world = 'minecraft_overworld', placed = false;
  const view = { x: 0, z: 0, ppb: 1 };
  try { const v = JSON.parse(store.get('live') ?? ''); Object.assign(view, { x: +v.x || 0, z: +v.z || 0, ppb: Math.min(16, Math.max(1 / 32, +v.ppb || 1)) }); if (DIMS[v.world]) world = v.world; placed = true; } catch { /* first visit */ }
  const current = () => worlds.find(w => w.name === world) ?? worlds[0];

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
    const w = innerWidth, h = innerHeight, dpr = Math.min(devicePixelRatio, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = w * dpr; canvas.height = h * dpr; }
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h); g.imageSmoothingEnabled = false;
    const max = current().zoom, z = Math.max(0, Math.min(max, Math.ceil(max + Math.log2(view.ppb) - .01)));
    const size = 512 * 2 ** (max - z), px = size * view.ppb;
    const left = view.x - w / 2 / view.ppb, top = view.z - h / 2 / view.ppb;
    const now = Date.now(), wanted: [number, string, Tile][] = [];
    for (let ty = Math.floor(top / size); ty * size < top + h / view.ppb; ty++) for (let tx = Math.floor(left / size); tx * size < left + w / view.ppb; tx++) {
      const path = `/tiles/${world}/${z}/${tx}_${ty}.png`;
      let tile = tiles.get(path);
      if (!tile) tiles.set(path, (tile = { at: 0, used: now, version: '', loading: false, stale: true }));
      tile.used = now;
      // Missing tiles are retried sooner than loaded ones are refreshed.
      if (!tile.loading && (tile.stale || now - tile.at > (tile.img ? 120000 : 30000))) wanted.push([Math.hypot((tx + .5) * size - view.x, (ty + .5) * size - view.z), path, tile]);
      const sx = Math.round((tx * size - left) * view.ppb), sy = Math.round((ty * size - top) * view.ppb);
      const ex = Math.round(((tx + 1) * size - left) * view.ppb), ey = Math.round(((ty + 1) * size - top) * view.ppb);
      if (tile.img) g.drawImage(tile.img, sx, sy, ex - sx, ey - sy);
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

  // ---------- markers, menu ----------
  interface Mark { name: string; x: number; z: number; world: string }
  let marks: Mark[] = []; try { marks = JSON.parse(store.get('livemarks') ?? '[]'); } catch { /* reset */ }
  let markEls: { m: Mark; e: HTMLElement }[] = [];
  function renderMarks() {
    markEls.forEach(x => x.e.remove());
    markEls = marks.filter(m => m.world === world).map(m => { const e = el('button', { className: 'mark', onclick: () => { view.x = m.x; view.z = m.z; dirty = true; } }, el('span', { textContent: m.name })); $('#markers').append(e); return { m, e }; });
    dirty = true;
  }
  const saveMarks = () => { store.set('livemarks', JSON.stringify(marks)); renderMarks(); renderMenu(); };
  function renderMenu() {
    const menu = $('#menu'); if (menu.hidden) return;
    const lang = el('select', { onchange: () => { setLang(lang.value); store.set('lang', lang.value); translate(); } }, ...LANGS.map(v => el('option', { value: v, textContent: { ru: 'Русский', uk: 'Українська', en: 'English' }[v] })));
    lang.value = getLang();
    menu.replaceChildren(
      el('label', { className: 'row' }, el('span', { textContent: t('language') }), lang),
      el('button', { className: 'row', textContent: t('full'), hidden: !document.documentElement.requestFullscreen, onclick: () => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()) }),
      el('h4', { textContent: t('marks') }),
      ...marks.map((m, i) => el('div', { className: 'row' }, el('button', { className: 'row', onclick: () => { setWorld(m.world, false); view.x = m.x; view.z = m.z; dirty = true; } }, el('span', {}, m.name, el('small', { textContent: `${m.x} ${m.z} · ${t(DIMS[m.world] ?? 'overworld')}` }))), el('button', { textContent: '✕', onclick: () => { marks.splice(i, 1); saveMarks(); } }))),
      el('button', { className: 'row', textContent: '＋ ' + t('addmark'), onclick: () => { const name = prompt(t('markname'))?.trim().slice(0, 40); if (name) { marks.push({ name, x: Math.round(view.x), z: Math.round(view.z), world }); saveMarks(); } } }),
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
    renderMarks();
  }
  function translate() {
    $<HTMLInputElement>('#q').placeholder = t('search');
    fillWorlds(); showStatus(); renderPlayers(); renderMenu();
  }

  // ---------- input ----------
  const pointers = new Map<number, { x: number; y: number }>();
  const zoomAt = (factor: number, px = innerWidth / 2, py = innerHeight / 2) => {
    const next = Math.min(16, Math.max(1 / 32, view.ppb * factor));
    if (!following) { view.x += (px - innerWidth / 2) * (1 / view.ppb - 1 / next); view.z += (py - innerHeight / 2) * (1 / view.ppb - 1 / next); }
    view.ppb = next; dirty = true;
  };
  const pan = (dx: number, dy: number) => { if (following) { following = null; renderPlayers(); } view.x -= dx / view.ppb; view.z -= dy / view.ppb; dirty = true; };
  canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); $('#menu').hidden = $('#players').hidden = true; });
  canvas.addEventListener('pointermove', e => {
    const p = pointers.get(e.pointerId);
    $('#coords').textContent = `X ${Math.floor(view.x + (e.clientX - innerWidth / 2) / view.ppb)}  Z ${Math.floor(view.z + (e.clientY - innerHeight / 2) / view.ppb)}`;
    if (!p) return;
    if (pointers.size === 1) pan(e.clientX - p.x, e.clientY - p.y);
    else if (pointers.size === 2) {
      const o = [...pointers].find(([id]) => id !== e.pointerId)![1];
      const d0 = Math.hypot(p.x - o.x, p.y - o.y), d1 = Math.hypot(e.clientX - o.x, e.clientY - o.y);
      pan((e.clientX - p.x) / 2, (e.clientY - p.y) / 2);
      if (d0 > 10 && d1 > 10) zoomAt(d1 / d0, (e.clientX + o.x) / 2, (e.clientY + o.y) / 2);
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
  // Flat tiles only: 3D, isometric view and the compass belong to the 3D mode.
  $('#modes').hidden = true; $('#compass').hidden = true;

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
      m.el.hidden = m.p.world !== world;
      // +0.5: squaremap reports whole block positions.
      m.el.style.transform = `translate(${(m.x + .5 - view.x) * view.ppb + innerWidth / 2}px,${(m.z + .5 - view.z) * view.ppb + innerHeight / 2}px)`;
      (m.el.firstChild as HTMLElement).style.transform = `rotate(${(m.p.yaw ?? 0) + 180}deg)`;
    }
    for (const { m, e } of markEls) e.style.transform = `translate(${(m.x - view.x) * view.ppb + innerWidth / 2}px,${(m.z - view.z) * view.ppb + innerHeight / 2}px)`;
    const nice = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find(n => n * view.ppb >= 50) ?? 2000;
    $('#scale i').style.width = nice * view.ppb + 'px'; $('#scale span').textContent = `${nice} m`;
    requestAnimationFrame(frame);
  }
  setInterval(() => store.set('live', JSON.stringify({ ...view, world })), 2000);
  requestAnimationFrame(frame);
  translate(); renderMarks();
  if (api) { void pollState(); void pollChanges(); }
  (window as any).zx = { view, tiles, markers };
}
