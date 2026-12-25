/** Shared markers: everyone sees them, only the admin (checked by the Worker) changes them. */
import { getLang } from './i18n.ts';

interface Mark { id?: string; world: string; x: number; z: number; name: string; note: string; cat: string; color: string; icon: string; spawn: number | boolean }
interface Ctx {
  api: string; canvas: HTMLCanvasElement; view: { x: number; z: number; ppb: number };
  request: (path: string, init?: RequestInit & { headers?: Record<string, string> }) => Promise<Response>;
  project: (x: number, z: number) => { x: number; y: number; visible: boolean }; locate: (px: number, py: number) => { x: number; z: number };
  world: () => string; spawn: () => { x: number; z: number }; go: (world: string, x: number, z: number) => void; redraw: () => void;
}
const CATS: Record<string, [string, string, string, string]> = {
  spawn: ['⭐', 'Спавн', 'Спавн', 'Spawn'], home: ['🏠', 'Дом', 'Дім', 'Home'], farm: ['🌾', 'Ферма', 'Ферма', 'Farm'], village: ['🏘️', 'Деревня', 'Село', 'Village'],
  portal: ['🌀', 'Портал', 'Портал', 'Portal'], mine: ['⛏️', 'Шахта', 'Шахта', 'Mine'], base: ['🏰', 'База', 'База', 'Base'], other: ['📍', 'Другое', 'Інше', 'Other'],
};
const ICONS = ['⭐', '🏠', '🌾', '🏘️', '🌀', '⛏️', '🏰', '📍', '💎', '⚔️', '🐄', '🌲', '⚓', '🔥', '🛒', '❗'];
const COLORS = ['#f2cc60', '#58a6ff', '#3fb950', '#f85149', '#bc8cff', '#ff9e64', '#39c5cf', '#e6edf3'];
const WORLDS: Record<string, [string, string, string]> = { minecraft_overworld: ['Обычный мир', 'Звичайний світ', 'Overworld'], minecraft_the_nether: ['Незер', 'Незер', 'Nether'], minecraft_the_end: ['Энд', 'Енд', 'End'] };
const i = () => ({ ru: 0, uk: 1, en: 2 })[getLang()];
const tr = (ru: string, uk: string, en: string) => [ru, uk, en][i()];
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: object = {}, ...kids: (Node | string)[]) { const e = document.createElement(tag); Object.assign(e, props); e.append(...kids); return e; }
const get = (k: string) => { try { return localStorage.getItem('zx.' + k); } catch { return null; } };
const set = (k: string, v: string) => { try { localStorage.setItem('zx.' + k, v); } catch { /* private mode */ } };
const json = <T>(s: string | null, d: T): T => { try { return JSON.parse(s!) ?? d; } catch { return d; } };

export function setupMarks(c: Ctx) {
  let marks: Mark[] = json(get('sharedmarks'), []), token = get('admin') ?? '';
  const off = new Set<string>(json(get('hiddencats'), [] as string[]));
  let els: { m: Mark; e: HTMLElement }[] = [], moving: Mark | null = null, anim = 0;
  const list = el('aside', { id: 'marklist', className: 'panel sheet', hidden: true }), form = el('aside', { id: 'markform', className: 'panel sheet', hidden: true }), toast = el('div', { id: 'toast', className: 'panel chip', hidden: true });
  const listBtn = el('button', { className: 'panel round', textContent: '📌', onclick: () => { form.hidden = true; list.hidden = !list.hidden; render(); } });
  const homeBtn = el('button', { className: 'panel round', textContent: '⭐', onclick: () => { const s = marks.find(m => m.spawn && m.world === c.world()) ?? { ...c.spawn(), world: c.world() }; fly(s); } });
  document.querySelector('.side')!.append(listBtn, homeBtn);
  document.body.append(list, form, toast);
  let timer = 0;
  const say = (text: string) => { toast.textContent = text; toast.hidden = false; clearTimeout(timer); timer = window.setTimeout(() => (toast.hidden = true), 3500); };

  function fly(m: { world: string; x: number; z: number }) {
    c.go(m.world, m.x, m.z); list.hidden = true; cancelAnimationFrame(anim);
    const from = { ...c.view }, ppb = Math.max(from.ppb, 2), start = performance.now();
    const step = (now: number) => {
      const p = Math.min(1, (now - start) / 700), k = 1 - (1 - p) ** 3;
      Object.assign(c.view, { x: from.x + (m.x - from.x) * k, z: from.z + (m.z - from.z) * k, ppb: from.ppb + (ppb - from.ppb) * k }); c.redraw();
      if (p < 1) anim = requestAnimationFrame(step);
    };
    anim = requestAnimationFrame(step);
  }
  async function send(method: string, path: string, body?: object) {
    try {
      const r = await c.request(path, { method, body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token } });
      if (r.ok) return await r.json();
      if (r.status === 403 && path !== '/api/login') { token = ''; set('admin', ''); }
      say(r.status === 403 ? tr('Нет доступа: войдите заново', 'Немає доступу: увійдіть знову', 'Access denied: sign in again') : r.status === 429 ? tr('Слишком много попыток, подождите 15 минут', 'Забагато спроб, зачекайте 15 хвилин', 'Too many attempts, wait 15 minutes') : r.status === 503 ? tr('Пароль админа ещё не задан', 'Пароль адміна ще не задано', 'Admin password is not set yet') : tr('Ошибка', 'Помилка', 'Error') + ' ' + r.status);
    } catch { say(tr('Нет связи', 'Немає зв’язку', 'Connection lost')); }
    return null;
  }
  async function refresh() {
    if (!document.hidden) try {
      const r = await c.request('/api/marks');
      if (r.ok) { const next = (await r.json()).marks; if (JSON.stringify(next) !== JSON.stringify(marks)) { marks = next; set('sharedmarks', JSON.stringify(next)); render(); } }
    } catch { /* keep the last copy */ }
  }
  async function save(m: Mark) {
    if (!(await send(m.id ? 'PUT' : 'POST', '/api/marks' + (m.id ? '/' + m.id : ''), m))) return false;
    await refresh(); return true;
  }
  function edit(source: Mark) {
    if (!token) return view(source);
    const m = { ...source }; list.hidden = true; form.hidden = false;
    const name = el('input', { value: m.name, maxLength: 40, placeholder: tr('Название', 'Назва', 'Name') });
    const note = el('textarea', { value: m.note, maxLength: 300, rows: 2, placeholder: tr('Описание', 'Опис', 'Description') });
    const x = el('input', { type: 'number', value: String(m.x) }), z = el('input', { type: 'number', value: String(m.z) });
    const spawn = el('input', { type: 'checkbox', checked: !!m.spawn });
    const pickRow = (values: string[], key: 'icon' | 'color') => {
      const box = el('div', { className: 'picks' });
      const paint = () => box.replaceChildren(...values.map(v => { const b = el('button', { type: 'button', className: m[key] === v ? 'on' : '', textContent: key === 'icon' ? v : '', onclick: () => { m[key] = v; paint(); } }); if (key === 'color') b.style.background = v; return b; }));
      paint(); return box;
    };
    let icons = pickRow(ICONS, 'icon');
    const cat = el('select', { onchange: () => { m.cat = cat.value; m.icon = CATS[m.cat][0]; const next = pickRow(ICONS, 'icon'); icons.replaceWith(next); icons = next; } }, ...Object.entries(CATS).map(([v, n]) => el('option', { value: v, textContent: n[i() + 1] })));
    cat.value = m.cat;
    const read = () => Object.assign(m, { name: name.value.trim(), note: note.value, x: Number(x.value), z: Number(z.value), spawn: spawn.checked });
    const button = (text: string, onclick: () => void, className = 'row') => el('button', { type: 'button', textContent: text, className, onclick });
    form.replaceChildren(name, note, cat, icons, pickRow(COLORS, 'color'), el('div', { className: 'xz' }, 'X', x, 'Z', z),
      el('label', { className: 'row' }, spawn, tr('Сделать спавном на карте', 'Зробити спавном на карті', 'Use as map spawn')),
      button(tr('Сохранить', 'Зберегти', 'Save'), async () => { if (!read().name) return name.focus(); if (await save(m)) form.hidden = true; }, 'primary'),
      ...(m.id ? [
        button(tr('Переместить на карте', 'Перемістити на карті', 'Move on map'), () => { moving = read(); form.hidden = true; say(tr('Нажмите на новое место', 'Натисніть на нове місце', 'Tap the new place')); }),
        button(tr('Удалить', 'Видалити', 'Delete'), async () => { if (confirm(tr('Удалить метку?', 'Видалити мітку?', 'Delete marker?')) && (await send('DELETE', '/api/marks/' + m.id))) { form.hidden = true; await refresh(); } }),
      ] : []),
      button(tr('Закрыть', 'Закрити', 'Close'), () => (form.hidden = true)));
  }
  function view(m: Mark) {
    list.hidden = true; form.hidden = false;
    form.replaceChildren(el('h4', { textContent: `${m.icon} ${m.name}` }), el('div', { className: 'note', textContent: m.note }), el('div', { className: 'note', textContent: `X ${m.x}  Z ${m.z} · ${WORLDS[m.world]?.[i()]}` }), el('button', { className: 'row', textContent: tr('Закрыть', 'Закрити', 'Close'), onclick: () => (form.hidden = true) }));
  }
  async function login() {
    const password = prompt(tr('Пароль администратора', 'Пароль адміністратора', 'Admin password'));
    const r = password && (await send('POST', '/api/login', { password }));
    if (r) { token = r.token; set('admin', token); render(); }
  }
  // Markers that used to live only in this browser can be shared by the admin.
  async function upload() {
    const old: { name: string; x: number; z: number; world: string }[] = json(get('livemarks'), []);
    while (old.length) { if (!(await save({ ...old[0], note: '', cat: 'other', color: COLORS[0], icon: '📍', spawn: 0 }))) break; old.shift(); set('livemarks', JSON.stringify(old)); }
    render();
  }
  function render() {
    els.forEach(x => x.e.remove());
    els = marks.filter(m => m.world === c.world() && !off.has(m.cat)).map(m => {
      const e = el('button', { className: 'mark', onclick: () => edit(m) }, el('b', { textContent: m.icon }), el('span', { textContent: m.name }));
      e.style.setProperty('--c', m.color); document.querySelector('#markers')!.append(e); return { m, e };
    });
    c.redraw(); if (list.hidden) return;
    const chips = el('div', { className: 'cats' }, ...Object.entries(CATS).map(([k, n]) => el('button', { className: off.has(k) ? '' : 'on', textContent: `${n[0]} ${n[i() + 1]}`, onclick: () => { if (!off.delete(k)) off.add(k); set('hiddencats', JSON.stringify([...off])); render(); } })));
    const rows = marks.filter(m => !off.has(m.cat)).map(m => el('div', { className: 'row' },
      el('button', { className: 'row', onclick: () => fly(m) }, m.icon, el('span', {}, m.name, el('small', { textContent: `${m.x} ${m.z} · ${WORLDS[m.world]?.[i()]}` }))),
      el('button', { textContent: token ? '✎' : 'ⓘ', onclick: () => edit(m) })));
    const action = (text: string, onclick: () => void) => el('button', { className: 'row', textContent: text, onclick });
    list.replaceChildren(el('h4', { textContent: tr('Метки', 'Мітки', 'Markers') }), chips,
      ...(rows.length ? rows : [el('div', { className: 'note', textContent: tr('Меток пока нет', 'Міток поки немає', 'No markers yet') })]),
      ...(token && json<unknown[]>(get('livemarks'), []).length ? [action(tr('Сделать мои старые метки общими', 'Зробити мої старі мітки спільними', 'Share my old markers'), upload)] : []),
      token ? action(tr('Выйти из режима админа', 'Вийти з режиму адміна', 'Sign out'), () => { token = ''; set('admin', ''); render(); }) : action('🔒 ' + tr('Режим администратора', 'Режим адміністратора', 'Admin mode'), login));
  }

  // ---------- long press (touch), right click (mouse), tap to move ----------
  let press = 0, down: { x: number; y: number } | null = null, opened = 0;
  const cancel = () => clearTimeout(press);
  const at = (px: number, py: number) => { const p = c.locate(px, py); return { world: c.world(), x: Math.floor(p.x), z: Math.floor(p.z) }; };
  function create(px: number, py: number) {
    cancel(); if (Date.now() - opened < 800) return; opened = Date.now();
    if (!token) return say(tr('Метки добавляет админ: 📌 → Режим администратора', 'Мітки додає адмін: 📌 → Режим адміністратора', 'Only the admin adds markers: 📌 → Admin mode'));
    edit({ ...at(px, py), name: '', note: '', cat: 'other', color: COLORS[0], icon: '📍', spawn: 0 });
  }
  let right: { x: number; y: number } | null = null, mouse = false;
  // A mouse creates on release, so that a right drag can turn the 3D view instead.
  c.canvas.addEventListener('contextmenu', e => { e.preventDefault(); if (!mouse) create(e.clientX, e.clientY); });
  c.canvas.addEventListener('pointerdown', e => {
    cancelAnimationFrame(anim); cancel(); mouse = e.pointerType === 'mouse';
    right = mouse && e.button === 2 ? { x: e.clientX, y: e.clientY } : null;
    if (e.button || !e.isPrimary) { down = null; return; }
    down = { x: e.clientX, y: e.clientY };
    if (e.pointerType !== 'mouse' && !moving) press = window.setTimeout(() => create(e.clientX, e.clientY), 550);
  });
  c.canvas.addEventListener('pointermove', e => { if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10) { down = null; cancel(); } });
  c.canvas.addEventListener('pointerup', e => {
    cancel();
    if (right && Math.hypot(e.clientX - right.x, e.clientY - right.y) < 6) create(e.clientX, e.clientY);
    right = null;
    if (moving && down) { const m = { ...moving, ...at(e.clientX, e.clientY) }; moving = null; edit(m); }
    down = null;
  });
  c.canvas.addEventListener('pointercancel', cancel);

  if (c.api) { void refresh(); setInterval(refresh, 20000); }
  return {
    render, cancel,
    frame() {
      for (const { m, e } of els) { const p = c.project(m.x + .5, m.z + .5); e.hidden = !p.visible; e.style.transform = `translate(${p.x}px,${p.y}px)`; e.style.zIndex = String(Math.round(p.y) + 10000); }
    },
  };
}
