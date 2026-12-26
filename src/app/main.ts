import { tactical } from './tactical.ts';
/** ZexoraMap 4: a sharp flat map of the real server with live players. */
import './style.css';
import { toWorld, toScreen, zoomAround, clampPpb, visibleTiles, type View } from '../map/math.ts';
import { createTiles, type Picture, type Loader } from '../map/tiles.ts';
import { createPlayers, DIMENSIONS } from './players.ts';
import type { PlayerData } from './head.ts';
import { setupMarks } from './marks.ts';
import { createActivity } from './activity.ts';
import { setLang, getLang, LANGS } from './i18n.ts';
import { $, el, tr, store, parse, sheet } from './util.ts';

interface Config { source?: string; api?: string }
interface World { name: string; zoom: number; spawn: { x: number; z: number } | null }

const lode = $<HTMLDialogElement>('#lode');
const suspended = () => document.hidden || lode.open;
let config: Config = {};
try { config = await (await fetch('./config.json', { cache: 'no-cache' })).json(); } catch { /* reported below */ }
const api = (config.api ?? '').replace(/\/$/, '');
setLang(store.get('lang') ?? (navigator.language.startsWith('uk') ? 'uk' : navigator.language.startsWith('en') ? 'en' : 'ru'));
const gate=$<HTMLFormElement>('#gate'), feedback=$('#loginHint');
const auth=():Record<string,string>=>({Authorization:'Bearer '+(store.get('admin')??'')});
function lockMap(){
  for(const k of ['admin','sharedmarks','activity','view4','worlds'])store.set(k,'');
  location.reload();
}
async function unlock(){
  if(store.get('admin')){
    try{
      const r=await fetch(api+'/api/session',{headers:auth(),cache:'no-store',signal:AbortSignal.timeout(10000)});
      if(r.ok&&(await r.json()))return;
    }catch{feedback.textContent='Нет связи. Попробуй ещё раз.';}
  }
  await new Promise<void>(resolve=>{
    gate.onsubmit=async e=>{
      e.preventDefault();
      const field=$<HTMLInputElement>('#pass'), submit=$<HTMLButtonElement>('#enter');
      submit.disabled=true;feedback.textContent='Проверяем…';
      try{
        const r=await fetch(api+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:field.value}),signal:AbortSignal.timeout(15000)});
        if(!r.ok){feedback.textContent=r.status===429?'Слишком много попыток. Подожди 15 минут.':r.status===403?'Неверный пароль':'Сервис недоступен';return;}
        const data=await r.json();
        if(!data.token)throw Error();
        store.set('admin',data.token);field.value='';
        if(store.get('admin')!==data.token){feedback.textContent='Разреши хранение данных сайта';return;}
        gate.onsubmit=null;resolve();
      }catch{feedback.textContent='Нет связи. Попробуй ещё раз.';}finally{submit.disabled=false;}
    };
  });
}
if(api!=='https://zexoramap.stasikyarosh2000.workers.dev')throw Error('Map API configuration unavailable');
await unlock();
gate.remove();document.body.classList.remove('locked');
window.addEventListener('zx-admin',()=>{if(!store.get('admin'))lockMap();});
window.addEventListener('storage',e=>{if(e.key==='zx.admin'&&!e.newValue)location.reload();});
const request = async (path:string,init:RequestInit & {headers?:Record<string,string>}={})=>{
  const res=await fetch(api+path,{...init,headers:{...auth(),...init.headers},signal:init.signal??AbortSignal.timeout(15000),cache:'no-store'});
  if(res.status===401)lockMap();
  return res;
};
// ---------- settings ----------
const show = { hearts: true, armor: true, coords: true, height: true, marks: true, names: true, heat: false, routes: false, chunks: false, fps: false, ...parse<Record<string, boolean>>(store.get('show'), {}) };

// ---------- state ----------
let worlds: World[] = parse(store.get('worlds'), Object.keys(DIMENSIONS).map(name => ({ name, zoom: 3, spawn: null })));
let world = 'minecraft_overworld', placed = false, dirty = true;
const view: View = { x: 0, z: 0, ppb: 1 };
const saved = parse<{ x?: number; z?: number; ppb?: number; world?: string } | null>(store.get('view4'), null);
if (saved) { Object.assign(view, { x: Number(saved.x) || 0, z: Number(saved.z) || 0, ppb: clampPpb(Number(saved.ppb) || 1) }); if (saved.world && DIMENSIONS[saved.world]) world = saved.world; placed = true; }
const current = () => worlds.find(w => w.name === world) ?? worlds[0];
const redraw = () => { dirty = true; wake(); };

// ---------- tiles ----------
const touch = matchMedia('(pointer: coarse)').matches;
const loader: Loader = async (path, version, signal) => {
  const r=await fetch(api+path+(version?'?v='+encodeURIComponent(version):''),{headers:auth(),signal,cache:'no-cache'});
  if(r.status===401)lockMap();
  if (r.status === 204) return null;
  if (!r.ok) throw new Error('status ' + r.status);
  return createImageBitmap(await r.blob());
};
const tiles = createTiles(loader, redraw, { parallel: touch ? 4 : 6, cap: touch ? 72 : 144 });

tiles.pause(suspended());
// ---------- camera ----------
const canvas = $<HTMLCanvasElement>('#map'), g = canvas.getContext('2d', { alpha: false })!;
let fling = { x: 0, y: 0, at: 0 }, zoomTarget: { ppb: number; sx: number; sy: number } | null = null;
let flight: { from: View; to: View; start: number } | null = null;
const stop = () => { flight = null; zoomTarget = null; fling.at = 0; };
function fly(x: number, z: number) { stop(); placed = true; flight = { from: { ...view }, to: { x, z, ppb: view.ppb }, start: performance.now() }; wake(); }
function zoomBy(factor: number, sx = innerWidth / 2, sy = innerHeight / 2) {
  flight = null; fling.at = 0; placed = true;
  zoomTarget = { ppb: clampPpb((zoomTarget?.ppb ?? view.ppb) * factor), sx, sy }; wake();
}
function setWorld(name: string, recentre = false) {
  if (name === world || !DIMENSIONS[name]) return;
  world = name; plans.reset(); stop(); tiles.leave(`/tiles/${name}/`);
  fillWorlds();
  const s = current()?.spawn;
  if (recentre) { players.unfollow(); view.x = s ? s.x + .5 : 0; view.z = s ? s.z + .5 : 0; }
  spawnCard.hidden = true; marks.render(); void activity.load(); redraw();
}

// ---------- spawn ----------
const spawnOf = () => current()?.spawn ?? null;
const spawnCard = el('div', { className: 'card panel', hidden: true });
const spawnLabel = el('span'), spawnIcon = el('i', { textContent: '⌂' });
const spawnEl = el('div', { className: 'spawn', hidden: true }, el('button', { onclick: () => { spawnCard.hidden = !spawnCard.hidden; } }, spawnIcon, spawnLabel), spawnCard);
$('#markers').append(spawnEl);
function renderSpawn() {
  const s = spawnOf();
  spawnLabel.textContent = tr('Спавн', 'Спавн', 'Spawn');
  spawnCard.replaceChildren(el('div', { textContent: s ? `X ${s.x} · Y — · Z ${s.z}` : '' }), el('small', { textContent: tr('Высоту Y сервер не передаёт', 'Висоту Y сервер не передає', 'The server does not send the Y height') }));
}

// ---------- modules ----------
const players = createPlayers({ view, show, world: () => world, go: setWorld, fly, redraw, addMark: p => marks.atPlayer(p), canMark: () => marks.admin() });
const marks = setupMarks({ iso: openIso, api, canvas, view, request, visible: () => !lode.open && show.marks, world: () => world, spawn: spawnOf, go: name => { players.unfollow(); setWorld(name); }, fly, redraw, players: () => players.list });
const activity = createActivity({ view, request, world: () => world, redraw, layers: () => show, admin: () => marks.admin(), login: () => marks.login(), send: (m, p, b) => marks.send(m, p, b) });

const plans=tactical(view,()=>world,request,redraw,fly,()=>{stop();players.unfollow();});
$('#planToggle').addEventListener('click',()=>sheet(null));
// ---------- drawing ----------
let width = 0, height = 0, ratio = 1;
function resize() {
  width = innerWidth; height = innerHeight;
  // Full device resolution; only very large screens are limited by the browser's canvas size.
  ratio = Math.min(devicePixelRatio || 1, Math.sqrt(16e6 / (width * height)));
  canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
  canvas.style.width = canvas.width / ratio + 'px'; canvas.style.height = canvas.height / ratio + 'px';
  redraw();
}
function draw() {
  g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#0d1117'; g.fillRect(0, 0, canvas.width, canvas.height);
  const info = current(), max = info?.zoom ?? 3, list = visibleTiles(view, width, height, max, ratio);
  const path = (z: number, x: number, y: number) => `/tiles/${world}/${z}/${x}_${y}.png`;
  tiles.want(list.map(t => path(t.z, t.x, t.y)));
  // Edges are rounded to device pixels, so neighbouring tiles meet without a seam.
  const sx = (x: number) => Math.round(((x - view.x) * view.ppb + width / 2) * ratio), sy = (z: number) => Math.round(((z - view.z) * view.ppb + height / 2) * ratio);
  const put = (img: Picture, x: number, y: number, size: number, u = 0, v = 0, part = 1) => {
    const x0 = sx(x * size), y0 = sy(y * size), w = sx((x + 1) * size) - x0, h = sy((y + 1) * size) - y0;
    const shrink = w < 512 * part * .99;
    // Blocks stay crisp when enlarged; smoothing only when a picture is made smaller.
    g.imageSmoothingEnabled = shrink; if (shrink) g.imageSmoothingQuality = 'high';
    g.drawImage(img, u * 512, v * 512, 512 * part, 512 * part, x0, y0, w, h);
  };
  for (const t of list) {
    const tile = tiles.get(path(t.z, t.x, t.y));
    if (tile?.img) { put(tile.img, t.x, t.y, t.size); continue; }
    if (tile?.loads) continue; // the server says there is nothing here
    // While loading, show the closest picture of the same place from another zoom level.
    for (let up = 1; up <= t.z; up++) {
      const n = 2 ** up, px = Math.floor(t.x / n), py = Math.floor(t.y / n), parent = tiles.get(path(t.z - up, px, py));
      if (parent?.img) { put(parent.img, t.x, t.y, t.size, (t.x - px * n) / n, (t.y - py * n) / n, 1 / n); break; }
    }
    if (t.z < max) for (const i of [0, 1]) for (const j of [0, 1]) { const child = tiles.get(path(t.z + 1, t.x * 2 + i, t.y * 2 + j)); if (child?.img) put(child.img, t.x * 2 + i, t.y * 2 + j, t.size / 2); }
  }
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  if (show.chunks && view.ppb * 16 >= 10) {
    const a = toWorld(view, width, height, 0, 0), b = toWorld(view, width, height, width, height);
    g.strokeStyle = 'rgba(255,255,255,.28)'; g.lineWidth = 1 / ratio; g.beginPath();
    for (let x = Math.ceil(a.x / 16) * 16; x < b.x; x += 16) { const s = sx(x) / ratio + .5 / ratio; g.moveTo(s, 0); g.lineTo(s, height); }
    for (let z = Math.ceil(a.z / 16) * 16; z < b.z; z += 16) { const s = sy(z) / ratio + .5 / ratio; g.moveTo(0, s); g.lineTo(width, s); }
    g.stroke();
  }
  activity.draw(g, width, height); plans.draw(g,width,height);
}

// ---------- frame loop: runs only while something changes ----------
let running = false, last = 0, frames = 0, counted = 0;
function wake() { if (!running && !suspended()) { running = true; last = performance.now(); requestAnimationFrame(frame); } }
function frame(now: number) {
  if (suspended()) { running = false; return; }
  const dt = Math.min(.05, Math.max(0, (now - last) / 1000)); last = now;
  if (flight) {
    const p = Math.min(1, Math.max(0, (now - flight.start) / 600)), k = 1 - (1 - p) ** 3, { from, to } = flight;
    view.x = from.x + (to.x - from.x) * k; view.z = from.z + (to.z - from.z) * k; dirty = true;
    if (p === 1) flight = null;
  }
  if (zoomTarget) {
    const left = Math.log(zoomTarget.ppb / view.ppb), done = Math.abs(left) < .004;
    const next = done ? zoomTarget.ppb : view.ppb * Math.exp(left * (1 - Math.exp(-dt * 16)));
    if (players.following) view.ppb = next; else zoomAround(view, width, height, next, zoomTarget.sx, zoomTarget.sy);
    if (done) zoomTarget = null; dirty = true;
  }
  if (fling.at && !pointers.size) {
    view.x -= fling.x * dt * 1000 / view.ppb; view.z -= fling.y * dt * 1000 / view.ppb;
    fling.x *= Math.exp(-dt * 5); fling.y *= Math.exp(-dt * 5); if (Math.hypot(fling.x, fling.y) < .02) fling.at = 0;
    dirty = true;
  }
  const before = `${view.x}/${view.z}`;
  const walking = players.frame(now, width, height, ratio);
  if (`${view.x}/${view.z}` !== before) dirty = true;
  if (dirty) {
    dirty = false; draw();
    marks.frame(width, height, ratio);
    const s = spawnOf(); spawnEl.hidden = !s || !show.marks;
    if (s) { const p = toScreen(view, width, height, s.x + .5, s.z + .5); spawnEl.style.transform = `translate(${Math.round(p.x * ratio) / ratio}px,${Math.round(p.y * ratio) / ratio}px)`; }
    const nice = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find(n => n * view.ppb >= 50) ?? 2000;
    $('#scale i').style.width = nice * view.ppb + 'px'; $('#scale span').textContent = `${nice} m`;
  }
  if (show.fps) { frames++; if (now - counted > 1000) { $('#fps').textContent = `${Math.round(frames * 1000 / (now - counted))} FPS`; frames = 0; counted = now; } }
  if (show.fps || walking || flight || zoomTarget || fling.at || dirty) requestAnimationFrame(frame);
  else running = false;
}
// Icon movement needs frames; a slow tick also refreshes old tiles.
setInterval(tiles.pump, 5000);

// ---------- server ----------
let status: 'live' | 'offline' | 'error' | 'denied' | 'noapi' | 'wait' = api ? 'wait' : 'noapi', fails = 0, stateTimer = 0, changeTimer = 0;
function showStatus() {
  const s = $('#status'); s.className = 'panel chip ' + status;
  s.textContent = { live: tr('В реальном времени', 'У реальному часі', 'Live'), offline: tr('Сервер не в сети', 'Сервер не в мережі', 'Server offline'), error: tr('Нет связи, повторяю…', 'Немає зв’язку, повторюю…', 'Reconnecting…'), denied: tr('Нужна ссылка с ключом', 'Потрібне посилання з ключем', 'Access key required'), noapi: tr('Игроки не подключены', 'Гравців не підключено', 'Players not connected'), wait: tr('Подключаюсь…', 'Підключаюся…', 'Connecting…') }[status];
}
let asking = false;
async function pollState() {
  clearTimeout(stateTimer);
  if (suspended() || asking) return;
  asking = true;
  const was = status;
  try {
    const r = await request('/api/state');
    if (r.status === 401) { status = 'denied'; players.set([]); }
    else {
      if (!r.ok) throw new Error(String(r.status));
      const s: { online: boolean; worlds: World[]; players: PlayerData[] } = await r.json();
      if (s.worlds.length && JSON.stringify(s.worlds) !== JSON.stringify(worlds)) { worlds = s.worlds; store.set('worlds', JSON.stringify(worlds)); fillWorlds(); renderSpawn(); redraw(); }
      const spawn = spawnOf();
      if (!placed && spawn) { placed = true; view.x = spawn.x + .5; view.z = spawn.z + .5; redraw(); }
      status = s.online ? 'live' : 'offline'; fails = 0; if (s.players.length || players.list.length || was !== status) players.set(s.players);
      if (s.online && was !== 'live' && was !== 'wait') tiles.retry();
    }
  } catch {
    // A single lost answer changes nothing; a longer silence hides players who may have left.
    if (++fails > 2) { status = 'error'; if (players.list.length) players.set([]); }
  }
  asking = false; if (was !== status) showStatus();
  const delay = status === 'live' ? (players.list.length ? 1500 : 5000) : fails ? Math.min(15000, 1500 * 2 ** (fails - 1)) : 15000;
  stateTimer = window.setTimeout(pollState, delay);
}
const versions = new Map<string, { epoch: string; seq: number }>();
let checking = false;
async function pollChanges() {
  clearTimeout(changeTimer);
  if (suspended() || checking) return;
  checking = true;
  try {
    const name = world, v = versions.get(name);
    const r = await request(`/api/changes?world=${name}&epoch=${v?.epoch ?? ''}&seq=${v?.seq ?? 0}`);
    if (r.ok) {
      const c: { epoch: string; seq: number; reset: boolean; tiles: [number, number, number][] } = await r.json();
      if (c.epoch) {
        const version = `${c.epoch}.${c.seq}`;
        if (c.reset && v) tiles.reset(`/tiles/${name}/`, version);
        for (const [z, x, y] of c.tiles) tiles.change(`/tiles/${name}/${z}/${x}_${y}.png`, version);
        versions.set(name, c);
        if (c.tiles.length || c.reset) redraw();
      }
    }
  } catch { /* next round */ }
  checking = false;
  changeTimer = window.setTimeout(pollChanges, status === 'offline' || status === 'error' ? 15000 : 5000);
}
const reconnect = () => { if (!api || suspended()) return; fails = 0; tiles.retry(); void pollState(); void pollChanges(); void activity.load(); void marks.refresh(); };
addEventListener('online', reconnect);
document.addEventListener('visibilitychange', () => { tiles.pause(suspended()); if (!suspended()) { reconnect(); redraw(); } else saveView(); });

// ---------- menu ----------
function renderMenu() {
  const menu = $('#menu'); if (menu.hidden) return;
  const toggle = (key: keyof typeof show, text: string) => {
    const box = el('input', { type: 'checkbox', checked: show[key], onchange: () => {
      show[key] = box.checked; store.set('show', JSON.stringify(show)); $('#fps').hidden = !show.fps;
      if (key === 'marks') { marks.render(); void marks.refresh(); }
      if (key === 'heat' || key === 'routes') { void activity.load(); activity.panel(); }
      players.refresh(); applyShow(); redraw();
    } });
    box.dataset.key = key;
    return el('label', { className: 'row' }, el('span', { textContent: text }), box);
  };
  const lang = el('select', { onchange: () => { setLang(lang.value); store.set('lang', lang.value); translate(); } }, ...LANGS.map(v => el('option', { value: v, textContent: { ru: 'Русский', uk: 'Українська', en: 'English' }[v] })));
  lang.value = getLang();
  menu.replaceChildren(
    el('button',{className:'row',textContent:'Выйти из карты',onclick:lockMap}),
    el('h4', { textContent: tr('Игроки', 'Гравці', 'Players') }),
    toggle('hearts', tr('Сердечки игроков', 'Серця гравців', 'Player hearts')), toggle('armor', tr('Броня', 'Броня', 'Armor')),
    toggle('coords', tr('Координаты', 'Координати', 'Coordinates')), toggle('height', tr('Высота игроков', 'Висота гравців', 'Player height')),
    toggle('names', tr('Никнеймы', 'Нікнейми', 'Nicknames')), el('h4', { textContent: tr('Карта', 'Мапа', 'Map') }), toggle('marks', tr('Метки', 'Мітки', 'Markers')),
    toggle('chunks', tr('Границы чанков', 'Межі чанків', 'Chunk borders')),
    el('h4', { textContent: tr('Активность', 'Активність', 'Activity') }),
    toggle('heat', tr('Тепловая карта', 'Теплова карта', 'Heat map')), toggle('routes', tr('Маршруты игроков', 'Маршрути гравців', 'Player routes')),
    el('div', { id: 'activity' }), el('h4', { textContent: 'ZexoraMap · 4.1' }), toggle('fps', 'FPS'),
    el('label', { className: 'row' }, el('span', { textContent: tr('Язык', 'Мова', 'Language') }), lang),
    el('button', { className: 'row', textContent: tr('Во весь экран', 'На весь екран', 'Fullscreen'), hidden: !document.documentElement.requestFullscreen, onclick: () => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()) }));
  activity.panel(); void activity.status();
}
const applyShow = () => { $('#coords').hidden = !show.coords; $('#fps').hidden = !show.fps; };
const dimButton = $<HTMLButtonElement>('#dim'), picker = $('#worldPicker');
function closePicker(focus = false) {
  picker.hidden = true;
  dimButton.setAttribute('aria-expanded', 'false');
  if (focus) dimButton.focus({ preventScroll: true });
}
function fillWorlds() {
  $('#open3d').hidden = world !== 'minecraft_overworld';
  const isoLabel = tr('3D · Изометрия', '3D · Ізометрія', '3D · Isometric');
  $('#open3d').title = isoLabel;
  $('.lodeBar strong').textContent = isoLabel;
  $('#external3d').textContent = tr('Отдельно ↗', 'Окремо ↗', 'New tab ↗');
  const title = tr('Выбрать мир', 'Обрати світ', 'Choose dimension');
  dimButton.textContent = DIMENSIONS[world]?.() ?? world;
  dimButton.title = title;
  picker.setAttribute('aria-label', title);
  picker.replaceChildren(...worlds.filter(w => DIMENSIONS[w.name]).map(({ name }) => {
    const button = el('button', { textContent: DIMENSIONS[name](), onclick: () => {
      closePicker(true);
      if (name !== world) setWorld(name, true);
    } });
    button.dataset.world = name;
    button.setAttribute('aria-pressed', String(world === name));
    return button;
  }));
}
dimButton.onclick = () => {
  if (!picker.hidden) return closePicker();
  sheet(null); spawnCard.hidden = true;
  picker.hidden = false;
  dimButton.setAttribute('aria-expanded', 'true');
  picker.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
};
const dismissWorlds = (e: Event) => {
  if (!picker.hidden && e.target instanceof Node && !dimButton.parentElement?.contains(e.target)) closePicker();
};
document.addEventListener('pointerdown', dismissWorlds, true);
document.addEventListener('focusin', dismissWorlds);
picker.addEventListener('keydown', e => {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  e.preventDefault();
  const items = [...picker.querySelectorAll('button')];
  const i = items.findIndex(b => b === document.activeElement);
  items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
});
function translate() {
  $<HTMLInputElement>('#q').placeholder = tr('Поиск: 120 -340 или ник', 'Пошук: 120 -340 або нік', 'Search: 120 -340 or name');
  for (const [id, label] of Object.entries({
    menuBtn: tr('Настройки','Налаштування','Settings'), marksBtn: tr('Метки','Мітки','Markers'),
    spawnBtn: tr('К спавну','До спавну','Go to spawn'), zin: tr('Приблизить','Наблизити','Zoom in'), zout: tr('Отдалить','Віддалити','Zoom out'),
  })) { const b = $('#' + id); b.title = label; b.setAttribute('aria-label', label); }
  fillWorlds(); showStatus(); renderSpawn(); players.refresh(); marks.render(); renderMenu();
}

// ---------- input ----------
const pointers = new Map<number, { x: number; y: number }>();
function pan(dx: number, dy: number) { players.unfollow(); flight = null; placed = true; view.x -= dx / view.ppb; view.z -= dy / view.ppb; redraw(); }
function readout(sx: number, sy: number) { if (!show.coords) return; const p = toWorld(view, width, height, sx, sy); $('#coords').textContent = `X ${Math.floor(p.x)}  Z ${Math.floor(p.z)}`; }
// Gestures may start on the map or on an icon lying on it. An icon keeps its tap until the finger moves.
const layer = $('#markers'), starts = new Map<number, { x: number; y: number; icon: boolean }>();
const onMap = (t: EventTarget | null) => t === canvas || (t instanceof Element && layer.contains(t) && !t.closest('.card'));
const grab = (id: number) => { if (!canvas.hasPointerCapture(id)) canvas.setPointerCapture(id); };
addEventListener('pointerdown', e => {
  if (e.button || !onMap(e.target)) return;
  const icon = e.target !== canvas;
  stop(); pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); starts.set(e.pointerId, { x: e.clientX, y: e.clientY, icon });
  fling = { x: 0, y: 0, at: 0 };
  if (!icon) { grab(e.pointerId); sheet(null); spawnCard.hidden = true; readout(e.clientX, e.clientY); }
  if (pointers.size > 1) for (const id of pointers.keys()) grab(id);
});
addEventListener('pointermove', e => {
  const p = pointers.get(e.pointerId);
  if (!p) { if (e.target === canvas) readout(e.clientX, e.clientY); return; }
  const from = starts.get(e.pointerId)!;
  if (from.icon && pointers.size === 1) {
    if (Math.hypot(e.clientX - from.x, e.clientY - from.y) < 8) return;
    from.icon = false; grab(e.pointerId);
  }
  readout(e.clientX, e.clientY);
  if (pointers.size === 1) {
    const dx = e.clientX - p.x, dy = e.clientY - p.y, gap = Math.max(8, e.timeStamp - fling.at);
    fling = { x: dx / gap, y: dy / gap, at: e.timeStamp };
    if (dx || dy) pan(dx, dy);
  } else if (pointers.size === 2) {
    fling.at = 0;
    const o = [...pointers].find(([id]) => id !== e.pointerId)![1];
    const d0 = Math.hypot(p.x - o.x, p.y - o.y), d1 = Math.hypot(e.clientX - o.x, e.clientY - o.y);
    pan((e.clientX - p.x) / 2, (e.clientY - p.y) / 2);
    if (d0 > 10 && d1 > 10) zoomAround(view, width, height, view.ppb * d1 / d0, (e.clientX + o.x) / 2, (e.clientY + o.y) / 2);
  }
  p.x = e.clientX; p.y = e.clientY;
});
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, ev => {
  const e = ev as PointerEvent;
  // A finger that rested before lifting does not throw the map.
  if (pointers.delete(e.pointerId)) { starts.delete(e.pointerId); if (e.timeStamp - fling.at > 80 || type !== 'pointerup' || pointers.size) fling.at = 0; wake(); }
});
addEventListener('wheel', e => { if (!onMap(e.target)) return; e.preventDefault(); zoomBy(Math.exp(-Math.max(-100, Math.min(100, e.deltaY * (e.deltaMode ? 30 : 1))) * .003), e.clientX, e.clientY); }, { passive: false });
addEventListener('resize', resize);
$('#zin').onclick = () => zoomBy(1.6);
$('#zout').onclick = () => zoomBy(1 / 1.6);
for (const box of document.querySelectorAll<HTMLElement>('.sheet')) {
  let drag = -1, start = 0;
  box.addEventListener('touchstart', e => { if (e.target === box && innerWidth <= 640 && e.touches[0].clientY - box.getBoundingClientRect().top < 26) e.preventDefault(); }, { passive: false });
  box.addEventListener('pointerdown', e => {
    if (e.target !== box || e.clientY - box.getBoundingClientRect().top > 26 || innerWidth > 640) return;
    drag = e.pointerId; start = e.clientY; box.setPointerCapture(drag);
  });
  box.addEventListener('pointermove', e => {
    if (drag === e.pointerId) box.style.translate = '0 ' + Math.max(0, e.clientY - start) + 'px';
  });
  box.addEventListener('lostpointercapture', e => {
    if (drag !== e.pointerId) return;
    if (parseFloat(box.style.translate.split(' ')[1] ?? '0') > 65) sheet(null);
    box.style.translate = ''; drag = -1;
  });
}
addEventListener('keydown', e => { if (e.key === 'Escape') { if (!picker.hidden) closePicker(true); sheet(null); spawnCard.hidden = true; } });
$('#open3d').onclick = () => { if (world === 'minecraft_overworld') openIso(view.x, view.z); };
function openIso(x: number, z: number) {
  if (lode.open || !Number.isFinite(x) || !Number.isFinite(z)) return;
  const url = 'https://zexoramap.lodeway.app/#x=' + Math.floor(x) + '&z=' + Math.floor(z);
  $<HTMLAnchorElement>('#external3d').href = url;
  sheet(null); closePicker(); stop(); saveView();
  lode.showModal(); tiles.pause(true);
  lode.append(el('iframe', { title: 'Lodeway · Zexora SMP', referrerPolicy: 'no-referrer', src: url }));
};
$('#back2d').onclick = () => lode.close();
lode.addEventListener('close', () => {
  lode.querySelector('iframe')?.remove();
  tiles.pause(document.hidden); reconnect(); redraw();
});
$('#menuBtn').onclick = () => { sheet($('#menu').hidden ? 'menu' : null); renderMenu(); };
$('#playersBtn').onclick = () => { sheet($('#players').hidden ? 'players' : null); players.render(); };
$('#marksBtn').onclick = () => marks.list();
$('#spawnBtn').onclick = () => { players.unfollow(); marks.goSpawn(); };
$<HTMLFormElement>('#search').onsubmit = e => {
  e.preventDefault();
  const input = $<HTMLInputElement>('#q'), q = input.value.trim(), n = q.match(/-?\d+/g)?.map(Number);
  if (q && !players.search(q) && n && n.length >= 2 && /^[-\d\s,;xyz:=]+$/i.test(q)) { players.unfollow(); fly(n[0] + .5, n[n.length >= 3 ? 2 : 1] + .5); }
  input.blur();
};

let savedView = '';
function saveView() {
  if (!placed) return;
  const next = JSON.stringify({ ...view, world });
  if (savedView !== next) { savedView = next; store.set('view4', next); }
}
setInterval(() => { if (!suspended()) saveView(); }, 2000);
addEventListener('pagehide', saveView);
// A screen moved between monitors can change its pixel density without changing size.
let density = devicePixelRatio;
setInterval(() => { if (!suspended() && devicePixelRatio !== density) { density = devicePixelRatio; resize(); } }, 2000);
resize(); applyShow(); translate();
if (api) { void pollState(); void pollChanges(); void activity.load(); void activity.status(); setInterval(() => { if (!suspended()) void activity.status(); }, 60000); }
(window as unknown as { zx: object }).zx = { view, tiles, players, get world() { return world; }, get running() { return running; } };

