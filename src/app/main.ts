import * as THREE from 'three';
import './style.css';
import type { Manifest, Dim } from '../core/convert.ts';
import { World, type Source, type Quality } from './world.ts';
import { Players, head, type Feed } from './players.ts';
import { t, setLang, getLang, LANGS, type Key } from './i18n.ts';
import ImportWorker from './import.worker.ts?worker';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: object = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] { const e = document.createElement(tag); Object.assign(e, props); e.append(...kids); return e; }
const store = { get: (k: string) => { try { return localStorage.getItem('zx.' + k); } catch { return null; } }, set: (k: string, v: string) => { try { localStorage.setItem('zx.' + k, v); } catch { /* private mode */ } } };

setLang(store.get('lang') ?? (navigator.language.startsWith('uk') ? 'uk' : navigator.language.startsWith('en') ? 'en' : 'ru'));

// ---------- data source ----------
const base = new URL('./data/', location.href).href;
const httpSource = (v: string): Source => ({
  bytes: async p => { const r = await fetch(`${base}${p}?v=${v}`); if (!r.ok) throw new Error(`${r.status} ${p}`); return new Uint8Array(await r.arrayBuffer()); },
  url: async p => `${base}${p}?v=${v}`,
});
let objectUrls: string[] = [];
const memorySource = (files: Record<string, Uint8Array>): Source => {
  const urls = new Map<string, string>();
  return {
    bytes: async p => { if (!files[p]) throw new Error('missing ' + p); return files[p].slice(); },
    url: async p => { let u = urls.get(p); if (!u) { u = URL.createObjectURL(new Blob([files[p] as BlobPart], { type: 'image/png' })); urls.set(p, u); objectUrls.push(u); } return u; },
  };
};

// ---------- view ----------
type Mode = '2d' | '3d' | 'iso';
const PRESET: Record<Mode, { pitch: number; fov: number; yaw?: number }> = { '2d': { pitch: 89.9, fov: 4, yaw: 0 }, '3d': { pitch: 48, fov: 50 }, iso: { pitch: 35.264, fov: 4, yaw: 45 } };
const view = { x: 0, y: 72, z: 0, span: 190, yaw: -25, pitch: 48, fov: 50 };
const goal = { ...view };
let mode: Mode = '3d', dim: Dim = 'overworld', following: string | null = null;

const canvas = $<HTMLCanvasElement>('#map');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: devicePixelRatio < 2, powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
THREE.ColorManagement.enabled = false;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 1, 1, 50000);
const SKY: Record<Dim, number> = { overworld: 0x8fb8e8, nether: 0x2a0d0d, end: 0x0b0814 };

const QUALITY: Record<string, Quality> = { low: { radius: 130, ratio: 1, shadows: false }, medium: { radius: 210, ratio: 1.5, shadows: true }, high: { radius: 330, ratio: 2, shadows: true } };
let qualityChoice = store.get('quality') ?? 'auto';
let autoLevel = matchMedia('(pointer:coarse)').matches ? 'low' : 'medium';
const quality = () => QUALITY[qualityChoice === 'auto' ? autoLevel : qualityChoice] ?? QUALITY.medium;

let manifest: Manifest | null = null, source: Source, world: World | null = null;

function resize() {
  renderer.setPixelRatio(Math.min(devicePixelRatio, quality().ratio));
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
}

async function openDim(d: Dim, recentre = true) {
  if (!manifest?.dims[d]) return;
  world?.dispose(); if (world) scene.remove(world.group);
  dim = d;
  const w = new World(manifest, d, source, quality); world = w;
  scene.add(w.group); scene.background = new THREE.Color(SKY[d]);
  if (recentre) { const [x, y, z] = manifest.dims[d]!.spawn; const hasOrigin = manifest.dims[d]!.regions.some(r => r.x === 0 && r.z === 0); Object.assign(goal, hasOrigin ? { x: 0, y, z: 0 } : { x, y, z }); Object.assign(view, goal); }
  $<HTMLSelectElement>('#dim').value = d; renderMarks();
  await w.init();
}

async function useManifest(m: Manifest, s: Source) {
  manifest = m; source = s;
  const sel = $<HTMLSelectElement>('#dim'); sel.replaceChildren(...(['overworld', 'nether', 'end'] as Dim[]).filter(d => m.dims[d]).map(d => el('option', { value: d, textContent: t(d) })));
  banner();
  await openDim(m.dims[dim] ? dim : (sel.value as Dim), !location.hash);
}

function setMode(m: Mode) {
  mode = m; const p = PRESET[m];
  goal.pitch = p.pitch; goal.fov = p.fov;
  if (p.yaw !== undefined) goal.yaw = view.yaw + ((((p.yaw - view.yaw) % 360) + 540) % 360 - 180);
  document.querySelectorAll<HTMLElement>('#modes button').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
}
const zoom = (f: number) => (goal.span = Math.min(3000, Math.max(16, goal.span * f)));
const flyTo = (x: number, z: number, y = goal.y, span = Math.min(goal.span, 90)) => Object.assign(goal, { x, y, z, span });

// ---------- input ----------
const pointers = new Map<number, { x: number; y: number; button: number }>();
function pan(dx: number, dy: number) {
  following = null; renderPlayers();
  const s = view.span / innerHeight, a = view.yaw * Math.PI / 180;
  const fwd = dy * s / Math.max(.45, Math.sin(view.pitch * Math.PI / 180)), right = dx * s;
  for (const o of [goal, view]) { o.x -= right * Math.cos(a) + fwd * Math.sin(a); o.z -= -right * Math.sin(a) + fwd * Math.cos(a); }
}
const rotate = (dx: number, dy: number) => {
  goal.yaw -= dx * .35; view.yaw = goal.yaw;
  if (mode !== '2d') { goal.pitch = view.pitch = Math.min(89, Math.max(15, goal.pitch + dy * .25)); }
};
canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, button: e.button }); $('#menu').hidden = $('#players').hidden = true; });
canvas.addEventListener('pointermove', e => {
  const p = pointers.get(e.pointerId);
  if (!p) return showCoords(e.clientX, e.clientY);
  if (pointers.size === 1) {
    if (p.button === 2 || e.ctrlKey || e.shiftKey) rotate(e.clientX - p.x, e.clientY - p.y); else pan(e.clientX - p.x, e.clientY - p.y);
  } else if (pointers.size === 2) {
    const o = [...pointers.entries()].find(([id]) => id !== e.pointerId)![1];
    const d0 = Math.hypot(p.x - o.x, p.y - o.y), d1 = Math.hypot(e.clientX - o.x, e.clientY - o.y);
    if (d0 > 10 && d1 > 10) { zoom(d0 / d1); view.span = goal.span; }
    let da = Math.atan2(e.clientY - o.y, e.clientX - o.x) - Math.atan2(p.y - o.y, p.x - o.x);
    da = Math.atan2(Math.sin(da), Math.cos(da));
    goal.yaw += da * 180 / Math.PI; view.yaw = goal.yaw;
    // two fingers moving together vertically change the tilt
    if (Math.abs(p.y - o.y) < 80 && mode !== '2d') goal.pitch = view.pitch = Math.min(89, Math.max(15, goal.pitch + (e.clientY - p.y) * .2));
    else pan((e.clientX - p.x) / 2, (e.clientY - p.y) / 2);
  }
  p.x = e.clientX; p.y = e.clientY;
});
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(ev, e => pointers.delete((e as PointerEvent).pointerId));
canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.exp(Math.max(-100, Math.min(100, e.deltaY)) * .002)); }, { passive: false });
canvas.addEventListener('dblclick', () => zoom(.5));
addEventListener('keydown', e => {
  if ((e.target as HTMLElement).tagName === 'INPUT') return;
  const k: Record<string, () => void> = { ArrowLeft: () => pan(60, 0), ArrowRight: () => pan(-60, 0), ArrowUp: () => pan(0, 60), ArrowDown: () => pan(0, -60), '+': () => zoom(.8), '=': () => zoom(.8), '-': () => zoom(1.25) };
  k[e.key]?.();
});

const ray = new THREE.Raycaster();
let lastCoords = 0;
function showCoords(px: number, py: number) {
  if (!world || performance.now() - lastCoords < 80) return; lastCoords = performance.now();
  ray.setFromCamera(new THREE.Vector2(px / innerWidth * 2 - 1, 1 - py / innerHeight * 2), camera);
  const hit = ray.intersectObject(world.group, true)[0];
  $('#coords').textContent = hit ? `X ${Math.floor(hit.point.x)}  Y ${Math.round(hit.point.y)}  Z ${Math.floor(hit.point.z)}` : '';
}

// ---------- players ----------
const players = new Players($('#markers'), pick);
let feedState: 'noapi' | 'live' | 'offline' | 'denied' | 'error' = 'noapi';
function pick(uuid: string) {
  const p = players.list.find(p => p.uuid === uuid); if (!p || p.x === undefined) return;
  if (p.world !== dim) void openDim(p.world, false);
  following = following === uuid ? null : uuid;
  flyTo(p.x, p.z!, p.y);
  renderPlayers();
}
function status() {
  const s = $('#status'); s.className = 'panel chip ' + feedState; s.textContent = t(feedState);
  $('#playersBtn').textContent = `${t('players')} · ${players.list.length}`;
}
function renderPlayers() {
  const box = $('#players'); if (box.hidden) return;
  box.replaceChildren(...(players.list.length ? players.list.map(p => {
    const where = p.x === undefined ? t('hidden') : `${Math.floor(p.x)} ${Math.floor(p.y!)} ${Math.floor(p.z!)} · ${t(p.world)}`;
    const b = el('button', { className: 'row' + (following === p.uuid ? ' on' : ''), onclick: () => pick(p.uuid) }, head(p), el('span', {}, p.name, el('small', { textContent: where })));
    if (p.x !== undefined) b.append(el('small', { textContent: t(following === p.uuid ? 'stop' : 'follow') }));
    return b;
  }) : [el('div', { className: 'note', textContent: t('nobody') })]));
}

async function poll() {
  let api = '';
  try { api = (await (await fetch('./config.json', { cache: 'no-cache' })).json()).api ?? ''; } catch { /* optional */ }
  if (!api) return;
  const key = new URLSearchParams(location.search).get('key') ?? '';
  let fails = 0;
  const tick = async () => {
    if (!document.hidden) {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 6000);
      try {
        const r = await fetch(api.replace(/\/$/, '') + '/api/players', { headers: key ? { 'X-View-Key': key } : {}, signal: ctl.signal });
        if (r.status === 401) { feedState = 'denied'; players.set([]); }
        else if (!r.ok) throw new Error(String(r.status));
        else { const f: Feed = await r.json(); feedState = f.online ? 'live' : 'offline'; players.set(f.players); }
        fails = 0;
      } catch { if (++fails > 2) { feedState = 'error'; players.set([]); } }
      finally { clearTimeout(timer); }
      status(); renderPlayers();
    }
    setTimeout(tick, fails ? Math.min(30000, 2000 * fails) : feedState === 'live' && players.list.length ? 1500 : 6000);
  };
  void tick();
}

// ---------- user markers ----------
interface Mark { name: string; x: number; y: number; z: number; dim: Dim }
let marks: Mark[] = []; try { marks = JSON.parse(store.get('marks') ?? '[]'); } catch { /* reset */ }
let markEls: { m: Mark; e: HTMLElement }[] = [];
function renderMarks() {
  markEls.forEach(m => m.e.remove());
  markEls = marks.filter(m => m.dim === dim).map(m => { const e = el('button', { className: 'mark', onclick: () => flyTo(m.x, m.z, m.y) }, el('span', { textContent: m.name })); $('#markers').append(e); return { m, e }; });
}
const saveMarks = () => { store.set('marks', JSON.stringify(marks)); renderMarks(); renderMenu(); };

// ---------- menu & import ----------
let importer: Worker | null = null;
let importUi: HTMLElement | null = null;
function renderMenu() {
  const menu = $('#menu'); if (menu.hidden) return;
  const choice = (label: Key, values: string[], cur: string, text: (v: string) => string, on: (v: string) => void) => {
    const s = el('select', { onchange: () => on(s.value) }, ...values.map(v => el('option', { value: v, textContent: text(v) }))); s.value = cur;
    return el('label', { className: 'row' }, el('span', { textContent: t(label) }), s);
  };
  importUi ??= buildImport();
  menu.replaceChildren(
    choice('quality', ['auto', 'low', 'medium', 'high'], qualityChoice, v => t(v as Key), v => { qualityChoice = v; store.set('quality', v); resize(); world?.reload(); }),
    choice('language', [...LANGS], getLang(), v => ({ ru: 'Русский', uk: 'Українська', en: 'English' })[v]!, v => { setLang(v); store.set('lang', v); importUi = null; translate(); }),
    el('button', { className: 'row', textContent: t('full'), hidden: !document.documentElement.requestFullscreen, onclick: () => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()) }),
    el('button', { className: 'row', textContent: t('share'), onclick: async (e: Event) => { history.replaceState(null, '', `#${dim}/${Math.round(goal.x)}/${Math.round(goal.z)}/${Math.round(goal.span)}/${mode}`); try { await navigator.clipboard.writeText(location.href); (e.target as HTMLElement).textContent = t('copied'); } catch { /* address bar has it */ } } }),
    el('h4', { textContent: t('marks') }),
    ...marks.map((m, i) => el('div', { className: 'row' }, el('button', { className: 'row', onclick: async () => { if (m.dim !== dim) await openDim(m.dim, false); flyTo(m.x, m.z, m.y); } }, el('span', {}, m.name, el('small', { textContent: `${m.x} ${m.z} · ${t(m.dim)}` }))), el('button', { textContent: '✕', onclick: () => { marks.splice(i, 1); saveMarks(); } }))),
    el('button', { className: 'row', textContent: '＋ ' + t('addmark'), onclick: () => { const name = prompt(t('markname'))?.trim().slice(0, 40); if (name) { marks.push({ name, x: Math.round(goal.x), y: Math.round(goal.y), z: Math.round(goal.z), dim }); saveMarks(); } } }),
    el('h4', { textContent: t('update') }), importUi,
  );
}
function buildImport() {
  const world_ = el('input', { type: 'file', accept: '.zip' }), tex = el('input', { type: 'file', accept: '.zip,.jar' });
  const out = el('div', { className: 'note' });
  const go = el('button', { className: 'primary', textContent: t('start'), onclick: () => {
    const file = world_.files?.[0]; if (!file) return;
    go.disabled = true; out.textContent = t('working') + '…';
    importer?.terminate(); importer = new ImportWorker();
    const done = () => { go.disabled = false; importer?.terminate(); importer = null; };
    importer.onerror = e => { out.textContent = `${t('failed')}: ${e.message}`; done(); };
    importer.onmessage = async e => {
      const d = e.data;
      if (d.progress !== undefined) out.textContent = `${t('working')} ${Math.round(d.progress * 100)}%`;
      if (d.error) { out.textContent = `${t('failed')}: ${d.error}`; done(); }
      if (d.files) {
        done(); objectUrls.forEach(URL.revokeObjectURL); objectUrls = [];
        const href = URL.createObjectURL(new Blob([d.zip], { type: 'application/zip' })); objectUrls.push(href);
        out.replaceChildren(t('ready'), el('a', { className: 'primary', href, download: 'zexora-data.zip', textContent: t('download') }));
        await useManifest(JSON.parse(new TextDecoder().decode(d.files['manifest.json'])), memorySource(d.files));
      }
    };
    importer.postMessage({ world: file, textures: tex.files?.[0], base });
  } });
  return el('div', {}, el('div', { className: 'note', textContent: t('world') }), world_, el('div', { className: 'note', textContent: t('jar') }), tex, go, out);
}

function banner() {
  const b = $('#banner');
  b.hidden = !!manifest && !manifest.demo;
  b.textContent = manifest ? t('demo') : t('nomap');
}
function translate() {
  document.querySelectorAll<HTMLInputElement>('[data-ph]').forEach(i => (i.placeholder = t(i.dataset.ph as Key)));
  document.querySelectorAll<HTMLOptionElement>('#dim option').forEach(o => (o.textContent = t(o.value as Key)));
  banner(); status(); renderPlayers(); renderMenu();
}

$('#modes').onclick = e => { const m = (e.target as HTMLElement).dataset.mode as Mode; if (m) setMode(m); };
$('#dim').onchange = e => { following = null; void openDim((e.target as HTMLSelectElement).value as Dim); };
$('#zin').onclick = () => zoom(.6);
$('#zout').onclick = () => zoom(1.7);
$('#compass').onclick = () => (goal.yaw = Math.round(view.yaw / 360) * 360);
$('#menuBtn').onclick = () => { $('#players').hidden = true; $('#menu').hidden = !$('#menu').hidden; renderMenu(); };
$('#playersBtn').onclick = () => { $('#menu').hidden = true; $('#players').hidden = !$('#players').hidden; renderPlayers(); };
$<HTMLFormElement>('#search').onsubmit = e => {
  e.preventDefault();
  const q = $<HTMLInputElement>('#q').value.trim(), n = q.match(/-?\d+/g)?.map(Number);
  const p = players.list.find(p => p.name.toLowerCase().includes(q.toLowerCase()) && q);
  if (p) pick(p.uuid);
  else if (n && n.length >= 2 && /^[-\d\s,;xyz:=]+$/i.test(q)) { following = null; n.length >= 3 ? flyTo(n[0], n[2], n[1]) : flyTo(n[0], n[1]); }
  $<HTMLInputElement>('#q').blur();
};

// ---------- loop ----------
let last = performance.now(), frames = 0, since = last, good = 0, lastUpdate = 0;
function frame(now: number) {
  const dt = Math.min(.1, (now - last) / 1000); last = now;
  if (following) { const m = players.markers.get(following); if (m) { if (m.data.world !== dim) void openDim(m.data.world, false); Object.assign(goal, { x: m.pos.x, y: m.pos.y, z: m.pos.z }); } else following = null; }
  const k = 1 - Math.exp(-dt * 8);
  for (const key of Object.keys(view) as (keyof typeof view)[]) view[key] += (goal[key] - view[key]) * k;
  const p = view.pitch * Math.PI / 180, a = view.yaw * Math.PI / 180;
  // A very narrow field of view looks orthographic, so modes can blend smoothly with one camera.
  const dist = view.span / (2 * Math.tan(view.fov * Math.PI / 360));
  camera.fov = view.fov; camera.near = Math.max(1, dist - 1500); camera.far = dist + 8000; camera.updateProjectionMatrix();
  camera.position.set(view.x + dist * Math.cos(p) * Math.sin(a), view.y + dist * Math.sin(p), view.z + dist * Math.cos(p) * Math.cos(a));
  camera.lookAt(view.x, view.y, view.z);
  if (world) { world.time.value = now / 1000; if (now - lastUpdate > 150) { lastUpdate = now; world.update(view.x, view.z, view.span); } }
  renderer.render(scene, camera);
  players.frame(dt, camera, view.yaw, dim, innerWidth, innerHeight);
  const v = new THREE.Vector3();
  for (const { m, e } of markEls) { v.set(m.x, m.y + 1, m.z).project(camera); e.hidden = v.z > 1; e.style.transform = `translate(${(v.x + 1) * innerWidth / 2}px,${(1 - v.y) * innerHeight / 2}px)`; }
  $('#compass').firstElementChild!.setAttribute('style', `transform:rotate(${view.yaw}deg)`);
  const perPx = view.span / innerHeight, nice = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find(n => n / perPx >= 50) ?? 2000;
  $('#scale i').style.width = nice / perPx + 'px'; $('#scale span').textContent = `${nice} m`;
  // dynamic quality: react to a few seconds of real frame rate
  frames++;
  if (now - since > 3000) {
    const fps = frames * 1000 / (now - since); frames = 0; since = now;
    if (qualityChoice === 'auto' && !document.hidden) {
      const order = ['low', 'medium', 'high'], i = order.indexOf(autoLevel);
      if (fps < 40 && i > 0) { autoLevel = order[i - 1]; good = -5; resize(); }
      else if (fps > 56 && i < 2) { if (++good >= 3) { autoLevel = order[i + 1]; good = 0; resize(); } }
    }
  }
}

addEventListener('resize', resize);
resize();
const [hd, hx, hz, hs, hm] = location.hash.slice(1).split('/');
if (hz) { dim = (['overworld', 'nether', 'end'].includes(hd) ? hd : 'overworld') as Dim; Object.assign(goal, { x: +hx || 0, z: +hz || 0, span: Math.min(3000, Math.max(16, +hs || 190)) }); Object.assign(view, goal); }
setMode(hm === '2d' || hm === 'iso' ? hm : '3d'); if (hm) Object.assign(view, goal);
renderer.setAnimationLoop(frame);
translate();
(window as any).zx = { view, goal, renderer, players, world: () => world };
(async () => {
  try {
    const r = await fetch(base + 'manifest.json', { cache: 'no-cache' }); if (!r.ok) throw 0;
    const m: Manifest = await r.json(); await useManifest(m, httpSource(encodeURIComponent(m.updated)));
  } catch { banner(); }
})();
void poll();
