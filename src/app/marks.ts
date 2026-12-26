/** Shared markers: everyone sees them, only the admin (checked by the Worker) changes them. */
import { coord, distance, toScreen, toWorld, type View } from '../map/math.ts';
import { getLang } from './i18n.ts';
import type { PlayerData } from './head.ts';
import { DIMENSIONS } from './players.ts';
import { $, el, tr, store, parse, say, copy, sheet, type Request } from './util.ts';

interface Mark { id?: string; world: string; x: number; z: number; y?: number | null; name: string; note: string; cat: string; color: string; icon: string; spawn: number | boolean }
interface Ctx {
  iso: (x: number, z: number) => void;
  api: string; canvas: HTMLCanvasElement; view: View; request: Request; visible: () => boolean;
  world: () => string; spawn: () => { x: number; z: number } | null; go: (world: string) => void; fly: (x: number, z: number) => void;
  redraw: () => void; players: () => PlayerData[];
}
const CATS: Record<string, [string, string, string, string]> = {
  spawn: ['⭐', 'Спавн', 'Спавн', 'Spawn'], home: ['🏠', 'Дом', 'Дім', 'Home'], farm: ['🌾', 'Ферма', 'Ферма', 'Farm'], village: ['🏘️', 'Деревня', 'Село', 'Village'],
  portal: ['🌀', 'Портал', 'Портал', 'Portal'], mine: ['⛏️', 'Шахта', 'Шахта', 'Mine'], base: ['🏰', 'База', 'База', 'Base'], other: ['📍', 'Другое', 'Інше', 'Other'],
};
const ICONS = ['⭐', '🏠', '🌾', '🏘️', '🌀', '⛏️', '🏰', '📍', '💎', '⚔️', '🐄', '🌲', '⚓', '🔥', '🛒', '❗'];
const COLORS = ['#f2cc60', '#58a6ff', '#3fb950', '#f85149', '#bc8cff', '#ff9e64', '#39c5cf', '#e6edf3'];
const catName = (k: string) => CATS[k][{ ru: 1, uk: 2, en: 3 }[getLang()]];
const xyz = (m: { x: number; y?: number | null; z: number }) => `X ${coord(m.x)}  Y ${m.y == null ? '—' : coord(m.y)}  Z ${coord(m.z)}`;

export function setupMarks(c: Ctx) {
  let marks: Mark[] = parse(store.get('sharedmarks'), []), token = store.get('admin') ?? '';
  const off = new Set<string>(parse(store.get('hiddencats'), [] as string[]));
  let els: { m: Mark; e: HTMLElement }[] = [], moving: Mark | null = null;

  async function send(method: string, path: string, body?: object) {
    try {
      const r = await c.request(path, { method, body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token } });
      if (r.ok) return await r.json();
      if (r.status === 403 && path !== '/api/login') { token = ''; store.set('admin', ''); window.dispatchEvent(new Event('zx-admin')); }
      say(r.status === 403 ? tr('Нет доступа: войдите заново', 'Немає доступу: увійдіть знову', 'Access denied: sign in again') : r.status === 429 ? tr('Слишком много попыток, подождите 15 минут', 'Забагато спроб, зачекайте 15 хвилин', 'Too many attempts, wait 15 minutes') : r.status === 503 ? tr('Пароль админа ещё не задан', 'Пароль адміна ще не задано', 'Admin password is not set yet') : tr('Ошибка', 'Помилка', 'Error') + ' ' + r.status);
    } catch { say(tr('Нет связи', 'Немає зв’язку', 'Connection lost')); }
    return null;
  }
  async function refresh() {
    if (!document.hidden && c.visible()) try {
      const r = await c.request('/api/marks');
      if (r.ok) { const next = (await r.json()).marks; if (JSON.stringify(next) !== JSON.stringify(marks)) { marks = next; store.set('sharedmarks', JSON.stringify(next)); render(); } }
    } catch { /* keep the last copy */ }
  }
  async function save(m: Mark) {
    if (!(await send(m.id ? 'PUT' : 'POST', '/api/marks' + (m.id ? '/' + m.id : ''), m))) return false;
    await refresh(); return true;
  }
  const show = (m: { world: string; x: number; z: number }) => { sheet(null); c.go(m.world); c.fly(m.x + .5, m.z + .5); };
  const form = () => $('#markform');
  const button = (text: string, onclick: () => void, className = 'row') => el('button', { type: 'button', textContent: text, className, onclick });

  function info(m: Mark) {
    sheet('markform');
    const near = c.players().filter(p => p.world === m.world && p.x !== undefined);
    form().replaceChildren(
      el('div', { className: 'row' }, el('span', {}, `${m.icon} ${m.name}`, el('small', { textContent: `${catName(m.cat) ?? ''} · ${DIMENSIONS[m.world]?.()}` })), button('✕', () => sheet(null), 'close')),
      ...(m.note ? [el('div', { className: 'note', textContent: m.note })] : []),
      el('div', { className: 'note', textContent: xyz(m) }),
      ...near.map(p => { const d = distance(m, p as { x: number; y: number; z: number }); return el('div', { className: 'note', textContent: `↔ ${p.name}: ${Math.round(d.flat)} ${tr('по земле', 'по землі', 'flat')}${d.space === null ? '' : ` · ${Math.round(d.space)} ${tr('с высотой', 'з висотою', 'with height')}`}` }); }),
      ...(m.world === 'minecraft_overworld' ? [button(tr('Открыть в 3D', 'Відкрити у 3D', 'View in 3D'), () => c.iso(m.x, m.z), 'primary')] : []),
      button('⧉ ' + tr('Копировать координаты', 'Копіювати координати', 'Copy coordinates'), () => void copy([m.x, m.y ?? '~', m.z].join(' '))),
      ...(token ? [button('✎ ' + tr('Изменить', 'Змінити', 'Edit'), () => edit(m))] : []));
  }

  function edit(source: Mark) {
    if (!token) return info(source);
    const m = { ...source }; sheet('markform');
    const name = el('input', { value: m.name, maxLength: 40, placeholder: tr('Название', 'Назва', 'Name') });
    const note = el('textarea', { value: m.note, maxLength: 300, rows: 2, placeholder: tr('Описание', 'Опис', 'Description') });
    const num = (value: number | null | undefined) => el('input', { type: 'number', inputMode: 'text', value: value == null ? '' : String(value) });
    const x = num(m.x), y = num(m.y), z = num(m.z);
    y.placeholder = '—';
    const spawn = el('input', { type: 'checkbox', checked: !!m.spawn });
    const pickRow = (values: string[], key: 'icon' | 'color') => {
      const box = el('div', { className: 'picks' });
      const paint = () => box.replaceChildren(...values.map(v => { const b = el('button', { type: 'button', className: m[key] === v ? 'on' : '', textContent: key === 'icon' ? v : '', onclick: () => { m[key] = v; paint(); } }); if (key === 'color') b.style.background = v; return b; }));
      paint(); return box;
    };
    let icons = pickRow(ICONS, 'icon');
    const cat = el('select', { onchange: () => { m.cat = cat.value; m.icon = CATS[m.cat][0]; const next = pickRow(ICONS, 'icon'); icons.replaceWith(next); icons = next; } }, ...Object.keys(CATS).map(v => el('option', { value: v, textContent: catName(v) })));
    cat.value = m.cat;
    const read = () => Object.assign(m, { name: name.value.trim(), note: note.value, x: Number(x.value), y: y.value.trim() === '' ? null : Number(y.value), z: Number(z.value), spawn: spawn.checked });
    form().replaceChildren(name, note, cat, icons, pickRow(COLORS, 'color'), el('div', { className: 'xz' }, 'X', x, 'Y', y, 'Z', z),
      el('label', { className: 'row' }, spawn, el('span', { textContent: tr('Сделать спавном на карте', 'Зробити спавном на карті', 'Use as map spawn') })),
      button(tr('Сохранить', 'Зберегти', 'Save'), async () => { if (!read().name) return name.focus(); if (await save(m)) sheet(null); }, 'primary'),
      ...(m.id ? [
        button(tr('Переместить на карте', 'Перемістити на карті', 'Move on map'), () => { moving = read(); sheet(null); say(tr('Нажмите на новое место', 'Натисніть на нове місце', 'Tap the new place')); }),
        button(tr('Удалить', 'Видалити', 'Delete'), async () => { if (confirm(tr('Удалить метку?', 'Видалити мітку?', 'Delete marker?')) && (await send('DELETE', '/api/marks/' + m.id))) { sheet(null); await refresh(); } }),
      ] : []),
      button(tr('Закрыть', 'Закрити', 'Close'), () => sheet(null)));
  }
  async function login() {
    const password = prompt(tr('Пароль администратора', 'Пароль адміністратора', 'Admin password'));
    const r = password && (await send('POST', '/api/login', { password }));
    if (r) { token = r.token; store.set('admin', token); window.dispatchEvent(new Event('zx-admin')); render(); }
    return !!r;
  }
  // Markers that used to live only in this browser can be shared by the admin.
  async function upload() {
    const old: { name: string; x: number; z: number; world: string }[] = parse(store.get('livemarks'), []);
    while (old.length) { if (!(await save({ ...old[0], note: '', cat: 'other', color: COLORS[0], icon: '📍', spawn: 0 }))) break; old.shift(); store.set('livemarks', JSON.stringify(old)); }
    render();
  }
  function renderList() {
    const list = $('#marklist'); if (list.hidden) return;
    const chips = el('div', { className: 'cats' }, ...Object.keys(CATS).map(k => el('button', { className: off.has(k) ? '' : 'on', textContent: `${CATS[k][0]} ${catName(k)}`, onclick: () => { if (!off.delete(k)) off.add(k); store.set('hiddencats', JSON.stringify([...off])); render(); } })));
    const rows = marks.filter(m => !off.has(m.cat)).map(m => el('div', { className: 'row' },
      el('button', { className: 'row', onclick: () => show(m) }, m.icon, el('span', {}, m.name, el('small', { textContent: `${xyz(m)} · ${DIMENSIONS[m.world]?.()}` }))),
      el('button', { textContent: token ? '✎' : 'ⓘ', onclick: () => edit(m) })));
    list.replaceChildren(el('h4', { textContent: tr('Метки', 'Мітки', 'Markers') }), chips,
      ...(rows.length ? rows : [el('div', { className: 'note', textContent: tr('Меток пока нет', 'Міток поки немає', 'No markers yet') })]),
      ...(token && parse<unknown[]>(store.get('livemarks'), []).length ? [button(tr('Сделать мои старые метки общими', 'Зробити мої старі мітки спільними', 'Share my old markers'), () => void upload())] : []),
      token ? button(tr('Выйти из режима админа', 'Вийти з режиму адміна', 'Sign out'), () => { token = ''; store.set('admin', ''); window.dispatchEvent(new Event('zx-admin')); render(); }) : button('🔒 ' + tr('Режим администратора', 'Режим адміністратора', 'Admin mode'), () => void login()));
  }
  function render() {
    els.forEach(x => x.e.remove());
    els = (c.visible() ? marks.filter(m => m.world === c.world() && !off.has(m.cat)) : []).map(m => {
      const e = el('button', { className: 'mark', onclick: () => info(m) }, el('b', { textContent: m.icon }), el('span', { textContent: m.name }));
      e.style.setProperty('--c', m.color); $('#markers').append(e); return { m, e };
    });
    c.redraw(); renderList();
  }

  // ---------- long press (touch), right click (mouse), tap to move ----------
  let press = 0, down: { x: number; y: number } | null = null, opened = 0;
  const cancel = () => clearTimeout(press);
  const at = (px: number, py: number) => { const p = toWorld(c.view, innerWidth, innerHeight, px, py); return { world: c.world(), x: Math.floor(p.x), z: Math.floor(p.z) }; };
  const blank = { name: '', note: '', cat: 'other', color: COLORS[0], icon: '📍', spawn: 0 };
  const adminOnly = () => say(tr('Метки добавляет админ: 📌 → Режим администратора', 'Мітки додає адмін: 📌 → Режим адміністратора', 'Only the admin adds markers: 📌 → Admin mode'));
  function create(px: number, py: number) {
    cancel(); if (Date.now() - opened < 800) return; opened = Date.now();
    if (!token) return adminOnly();
    edit({ ...at(px, py), y: null, ...blank });
  }
  c.canvas.addEventListener('contextmenu', e => { e.preventDefault(); create(e.clientX, e.clientY); });
  c.canvas.addEventListener('pointerdown', e => {
    cancel();
    if (e.button || !e.isPrimary) { down = null; return; }
    down = { x: e.clientX, y: e.clientY };
    if (e.pointerType !== 'mouse' && !moving) press = window.setTimeout(() => create(e.clientX, e.clientY), 550);
  });
  c.canvas.addEventListener('pointermove', e => { if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10) { down = null; cancel(); } });
  c.canvas.addEventListener('pointerup', e => {
    cancel();
    if (moving && down) { const m = { ...moving, ...at(e.clientX, e.clientY) }; moving = null; edit(m); }
    down = null;
  });
  c.canvas.addEventListener('pointercancel', cancel);

  if (c.api) { void refresh(); setInterval(refresh, 20000); }
  return {
    render, cancel, refresh, login,
    admin: () => !!token,
    send,
    list() { const box = $('#marklist'); sheet(box.hidden ? 'marklist' : null); renderList(); },
    goSpawn() { const s = marks.find(m => m.spawn && m.world === c.world()) ?? c.spawn(); if (s) show({ world: c.world(), ...s }); else say(tr('Спавн пока неизвестен', 'Спавн поки невідомий', 'Spawn is not known yet')); },
    atPlayer(p: PlayerData) { if (p.x === undefined) return; if (!token) return adminOnly(); edit({ world: p.world!, x: p.x, y: p.y ?? null, z: p.z!, ...blank }); },
    frame(w: number, h: number, dpr: number) {
      for (const { m, e } of els) {
        const s = toScreen(c.view, w, h, m.x + .5, m.z + .5);
        e.hidden = s.x < -80 || s.y < -80 || s.x > w + 80 || s.y > h + 80;
        e.style.transform = `translate(${Math.round(s.x * dpr) / dpr}px,${Math.round(s.y * dpr) / dpr}px)`;
      }
    },
  };
}

