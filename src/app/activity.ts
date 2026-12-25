/** Activity layer: where players have been. Nothing is requested while both layers are off. */
import { toScreen, type View } from '../map/math.ts';
import { $, el, tr, store, parse, say, type Request } from './util.ts';
import { DIMENSIONS } from './players.ts';

export interface Sample { t: number; id: string; name: string; world: string; x: number; y: number; z: number; n: number }
export interface Filter { period: 'hour' | 'day' | 'week'; player: string; ymin: number | null; ymax: number | null }

/** Splits samples into walks: a pause, a teleport or a new world starts a new line. */
export function routes(samples: Sample[]) {
  const last = new Map<string, Sample>(), open = new Map<string, Sample[]>(), out: Sample[][] = [];
  for (const s of [...samples].sort((a, b) => a.t - b.t)) {
    const p = last.get(s.id);
    if (!p || s.t - p.t > 180000 || s.world !== p.world || Math.hypot(s.x - p.x, s.z - p.z) > 160) { const line = [s]; open.set(s.id, line); out.push(line); }
    else open.get(s.id)!.push(s);
    last.set(s.id, s);
  }
  return out;
}
export const colorOf = (id: string) => `hsl(${[...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)} 85% 62%)`;

export function createActivity(c: { view: View; request: Request; world: () => string; redraw: () => void; layers: () => { heat: boolean; routes: boolean }; admin: () => boolean; login: () => Promise<boolean>; send: (method: string, path: string, body?: object) => Promise<unknown> }) {
  const filter: Filter = { period: 'day', player: '', ymin: null, ymax: null, ...parse(store.get('activity'), {}) };
  let samples: Sample[] = [], lines: Sample[][] = [], players: { id: string; name: string }[] = [], enabled = false, available = true, sign = '', timer = 0, serial = 0;

  const on = () => c.layers().heat || c.layers().routes;
  async function load() {
    clearTimeout(timer);
    const mine = ++serial;
    if (!on() || !c.admin()) {
      samples = []; lines = []; players = []; filter.player = ''; store.set('activity', JSON.stringify(filter));
      panel(); c.redraw(); return;
    }
    if (!document.hidden) try {
      const q = new URLSearchParams({ world: c.world(), period: filter.period, player: filter.player });
      if (filter.ymin !== null) q.set('ymin', String(filter.ymin));
      if (filter.ymax !== null) q.set('ymax', String(filter.ymax));
      const d = await c.send('GET', '/api/history?' + q) as { enabled: boolean; samples: Sample[]; players: typeof players } | null;
      if (mine !== serial || !c.admin()) return;
      if (d) { enabled = d.enabled; samples = d.samples; players = d.players; lines = routes(samples); }
      else { samples = []; lines = []; players = []; }
      badge(); panel(); c.redraw();
    } catch { /* next round */ }
    if (mine === serial) timer = window.setTimeout(load, 30000);
  }
  async function status() {
    try { const r = await c.request('/api/history/status'); available = r.ok; if (r.ok) enabled = (await r.json()).enabled; badge(); panel(); } catch { /* unknown */ }
  }
  function badge() {
    const b = $('#recording'); b.hidden = !enabled;
    b.textContent = '● ' + tr('Идёт запись маршрутов', 'Триває запис маршрутів', 'Movement is being recorded');
  }

  async function toggle() {
    if (!c.admin() && !(await c.login())) return;
    if (!enabled) {
      const notice = tr('Внимание: карта сайта записывает маршруты игроков (хранятся до 7 дней).', 'Увага: карта сайту записує маршрути гравців (зберігаються до 7 днів).', 'Notice: the web map records player routes (kept for up to 7 days).');
      // The site cannot write into the game chat without a plugin, so the admin tells players.
      if (!confirm(tr('Сначала предупредите игроков. Напишите в чат сервера:\n\n', 'Спочатку попередьте гравців. Напишіть у чат сервера:\n\n', 'Tell the players first. Post in the server chat:\n\n') + '/say ' + notice + '\n\n' + tr('Уже предупредили? Включить запись?', 'Вже попередили? Увімкнути запис?', 'Done? Start recording?'))) return;
    }
    if (await c.send('POST', '/api/history/config', { enabled: !enabled, notified: !enabled })) { enabled = !enabled; badge(); panel(); void load(); }
  }
  async function clear() {
    if (!confirm(tr('Удалить всю историю перемещений?', 'Видалити всю історію переміщень?', 'Delete all movement history?'))) return;
    if (await c.send('DELETE', '/api/history')) { say(tr('История очищена', 'Історію очищено', 'History cleared')); samples = []; lines = []; c.redraw(); void load(); }
  }

  /** The filter block inside the settings panel. */
  function panel() {
    const box = document.querySelector<HTMLElement>('#activity'); if (!box) return;
    const count = box.querySelector('#activityCount'), total = () => `${DIMENSIONS[c.world()]?.()} · ${samples.length} ${tr('точек', 'точок', 'points')}`;
    if (count) count.textContent = total();
    if (c.admin() && box.contains(document.activeElement) && document.activeElement?.tagName === 'INPUT') return;
    const next = JSON.stringify([available, enabled, on(), c.admin(), players, filter, samples.length]);
    if (next === sign && box.childElementCount) return; sign = next;
    const save = () => { store.set('activity', JSON.stringify({ ...filter, player: '' })); void load(); };
    const select = (value: string, options: [string, string][], set: (v: string) => void) => { const s = el('select', { onchange: () => { set(s.value); save(); } }, ...options.map(([v, text]) => el('option', { value: v, textContent: text }))); s.value = value; return s; };
    const height = (key: 'ymin' | 'ymax', placeholder: string) => { const i = el('input', { type: 'number', inputMode: 'text', placeholder, value: filter[key] === null ? '' : String(filter[key]) }); i.onchange = () => { i.blur(); filter[key] = i.value.trim() === '' || !Number.isFinite(Number(i.value)) ? null : Number(i.value); save(); }; return i; };
    const button = (text: string, onclick: () => void) => el('button', { className: 'row', textContent: text, onclick });
    const note = (text: string) => el('div', { className: 'note', textContent: text });
    if (!c.admin()) return box.replaceChildren(
      button('🔒 ' + tr('История · Войти как админ', 'Історія · Увійти як адмін', 'History · Admin login'), () => void c.login()));
    if (!available) return box.replaceChildren(note(tr('История недоступна: нужен обновлённый посредник', 'Історія недоступна: потрібен оновлений посередник', 'History needs the updated Worker')));
    box.replaceChildren(
      note(enabled ? tr('Запись включена', 'Запис увімкнено', 'Recording is on') : tr('Запись выключена', 'Запис вимкнено', 'Recording is off')),
      ...(on() ? [
        el('div', { className: 'row' }, select(filter.period, [['hour', tr('Час', 'Година', 'Hour')], ['day', tr('Сутки', 'Доба', 'Day')], ['week', tr('Неделя', 'Тиждень', 'Week')]], v => (filter.period = v as Filter['period'])),
          select(filter.player, [['', tr('Все игроки', 'Усі гравці', 'All players')], ...players.map(p => [p.id, p.name] as [string, string])], v => (filter.player = v))),
        el('div', { className: 'xz' }, 'Y', height('ymin', tr('от', 'від', 'from')), '–', height('ymax', tr('до', 'до', 'to'))),
        Object.assign(note(total()), { id: 'activityCount' }),
      ] : []),
      button(enabled ? tr('Выключить запись (админ)', 'Вимкнути запис (адмін)', 'Stop recording (admin)') : tr('Включить запись (админ)', 'Увімкнути запис (адмін)', 'Start recording (admin)'), () => void toggle()),
      ...(c.admin() ? [button(tr('Очистить историю', 'Очистити історію', 'Clear history'), () => void clear())] : []));
  }

  function draw(g: CanvasRenderingContext2D, w: number, h: number) {
    if (!c.admin()) return;
    const layers = c.layers(), world = c.world();
    if (layers.heat) {
      const r = Math.max(6, Math.min(40, 10 * c.view.ppb));
      g.fillStyle = '#ff5a1f';
      for (const s of samples) {
        if (s.world !== world) continue;
        const p = toScreen(c.view, w, h, s.x + .5, s.z + .5);
        if (p.x < -r || p.y < -r || p.x > w + r || p.y > h + r) continue;
        g.globalAlpha = Math.min(.5, .1 + Math.log2(1 + s.n) * .05);
        g.beginPath(); g.arc(p.x, p.y, r, 0, Math.PI * 2); g.fill();
      }
      g.globalAlpha = 1;
    }
    if (layers.routes) {
      g.lineWidth = 2.5; g.lineJoin = g.lineCap = 'round';
      for (const line of lines) {
        if (line[0].world !== world || line.length < 2) continue;
        g.strokeStyle = colorOf(line[0].id); g.beginPath();
        line.forEach((s, i) => { const p = toScreen(c.view, w, h, s.x + .5, s.z + .5); if (i) g.lineTo(p.x, p.y); else g.moveTo(p.x, p.y); });
        g.stroke();
      }
    }
  }
  window.addEventListener('zx-admin', () => void load());
  return { draw, panel, load, status };
}
