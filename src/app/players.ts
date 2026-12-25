/** Live players: icons over the map, the list, the info card and follow mode. */
import { toScreen, glideAt, retarget, coord, facing, distance, type View, type Glide } from '../map/math.ts';
import { head, type PlayerData } from './head.ts';
import { bar } from './icons.ts';
import { $, el, tr, copy, sheet } from './util.ts';

export interface Shown { hearts: boolean; armor: boolean; coords: boolean; height: boolean; names: boolean }
interface Marker { el: HTMLElement; arrow: HTMLElement; tag: HTMLElement; glide: Glide; p: PlayerData; sign: string }
export const DIMENSIONS: Record<string, () => string> = {
  minecraft_overworld: () => tr('Обычный мир', 'Звичайний світ', 'Overworld'),
  minecraft_the_nether: () => tr('Незер', 'Незер', 'Nether'),
  minecraft_the_end: () => tr('Энд', 'Енд', 'End'),
};

export function createPlayers(c: {
  view: View; show: Shown; world: () => string; go: (world: string) => void; fly: (x: number, z: number) => void;
  redraw: () => void; addMark: (p: PlayerData) => void; canMark: () => boolean;
}) {
  const layer = $('#markers'), markers = new Map<string, Marker>();
  let list: PlayerData[] = [], selected: string | null = null, following: string | null = null, listSign = '', cardSign = '';

  const where = (p: PlayerData) => (p.x === undefined ? tr('координаты скрыты', 'координати приховані', 'coordinates hidden') : `X ${coord(p.x)}  Y ${coord(p.y!)}  Z ${coord(p.z!)}`);
  const signature = (p: PlayerData) => [p.name, p.skin, p.health, p.armor, p.y, c.show.hearts, c.show.armor, c.show.height, c.show.names].join('|');

  function tag(m: Marker) {
    const p = m.p, sign = signature(p);
    if (sign === m.sign) return;
    m.sign = sign;
    const name = [c.show.names ? p.name : '', c.show.height && p.y !== undefined ? `Y ${coord(p.y)}` : ''].filter(Boolean).join(' · ');
    m.tag.replaceChildren(
      ...(c.show.armor && p.armor ? [bar('armor', p.armor)] : []),
      ...(c.show.hearts && p.health !== undefined ? [bar('heart', p.health)] : []),
      ...(name ? [el('span', { textContent: name })] : []));
  }

  function set(next: PlayerData[], now = performance.now()) {
    list = next;
    const seen = new Set<string>();
    for (const p of next) {
      if (p.x === undefined || p.z === undefined) continue;
      seen.add(p.uuid);
      let m = markers.get(p.uuid);
      if (m && m.p.skin !== p.skin) { m.el.remove(); m = undefined; }
      if (!m) {
        const arrow = el('b'), label = el('div', { className: 'tag' });
        const button = el('button', { className: 'player', title: p.name, onclick: () => select(p.uuid) }, arrow, head(p), label);
        layer.append(button);
        markers.set(p.uuid, (m = { el: button, arrow, tag: label, p, sign: '', glide: { fx: p.x, fz: p.z, tx: p.x, tz: p.z, start: now, duration: 0 } }));
      }
      // A change of dimension is a jump, not a walk.
      m.glide = m.p.world !== p.world ? { fx: p.x, fz: p.z, tx: p.x, tz: p.z, start: now, duration: 0 } : retarget(m.glide, p.x, p.z, now);
      m.p = p; tag(m);
    }
    for (const [id, m] of markers) if (!seen.has(id)) { m.el.remove(); markers.delete(id); }
    if (following && !seen.has(following)) following = null;
    render(); c.redraw();
  }

  function select(uuid: string) {
    const p = list.find(p => p.uuid === uuid); if (!p) return;
    selected = uuid; cardSign = ''; following = null; sheet('card'); render();
    if (p.x !== undefined) { c.go(p.world!); c.fly(p.x + .5, p.z! + .5); }
  }
  function follow(uuid: string | null) { following = uuid; cardSign = ''; render(); c.redraw(); }

  function renderList() {
    const box = $('#players'); if (box.hidden) return;
    const sign = JSON.stringify([list, following, c.show]);
    if (sign === listSign) return; listSign = sign;
    box.replaceChildren(...(list.length ? list.map(p => el('button', { className: 'row' + (following === p.uuid ? ' on' : ''), onclick: () => select(p.uuid) },
      head(p), el('span', {}, p.name, el('small', { textContent: (c.show.coords || p.x === undefined ? where(p) + ' · ' : '') + (p.world ? DIMENSIONS[p.world]?.() ?? '' : '') }),
        el('div', { className: 'vitals' },
          ...(c.show.hearts && p.health !== undefined ? [bar('heart', p.health)] : []),
          ...(c.show.armor && p.armor ? [bar('armor', p.armor)] : [])))))
      : [el('div', { className: 'note', textContent: tr('Никого нет онлайн', 'Нікого немає онлайн', 'Nobody online') })]));
  }

  function renderCard() {
    const box = $('#card'); if (box.hidden) return;
    const p = list.find(p => p.uuid === selected);
    if (!p) { box.hidden = true; selected = null; return; }
    const others = p.x === undefined ? [] : list.filter(o => o.uuid !== p.uuid && o.world === p.world && o.x !== undefined);
    const sign = JSON.stringify([p, others, following, c.show, c.canMark()]);
    if (sign === cardSign) return; cardSign = sign;
    const line = (text: string) => el('div', { className: 'note', textContent: text });
    const action = (text: string, onclick: () => void, className = 'row') => el('button', { className, textContent: text, onclick });
    const meters = (n: number) => `${Math.round(n)} ${tr('бл.', 'бл.', 'blocks')}`;
    box.replaceChildren(
      el('div', { className: 'row' }, head(p), el('span', {}, p.name, el('small', { textContent: p.world ? DIMENSIONS[p.world]?.() ?? '' : '' })), action('✕', () => { selected = null; follow(null); box.hidden = true; }, 'close')),
      ...(p.health === undefined ? [line(tr('Здоровье сервер не передаёт', 'Здоров’я сервер не передає', 'The server does not send health'))]
        : [el('div', { className: 'stat' }, bar('heart', p.health), el('small', { textContent: `${p.health} HP` }))]),
      ...(p.armor === undefined ? [] : [el('div', { className: 'stat' }, bar('armor', p.armor), el('small', { textContent: `${p.armor}` }))]),
      line(where(p)),
      ...(p.x === undefined ? [] : [el('small', { className: 'hint', textContent: tr('squaremap передаёт только целые блоки', 'squaremap передає лише цілі блоки', 'squaremap sends whole blocks only') })]),
      ...(p.yaw === undefined ? [] : [line(tr('Смотрит: ', 'Дивиться: ', 'Facing: ') + facing(p.yaw))]),
      ...others.map(o => { const d = distance(p as { x: number; y: number; z: number }, o as { x: number; y: number; z: number }); return line(`↔ ${o.name}: ${meters(d.flat)}${d.space === null ? '' : ` · 3D ${meters(d.space)}`}`); }),
      ...(p.x === undefined ? [] : [
        action(following === p.uuid ? tr('Не следить', 'Не стежити', 'Stop following') : tr('Следить', 'Стежити', 'Follow'), () => follow(following === p.uuid ? null : p.uuid), 'primary'),
        action('⧉ ' + tr('Копировать координаты', 'Копіювати координати', 'Copy coordinates'), () => void copy(`${coord(p.x!)} ${coord(p.y!)} ${coord(p.z!)}`)),
        ...(c.canMark() ? [action('📍 ' + tr('Метка на этом месте', 'Мітка на цьому місці', 'Marker here'), () => c.addMark(p))] : []),
      ]));
  }
  function render() { $('#playersBtn').textContent = `${tr('Игроки', 'Гравці', 'Players')} · ${list.length}`; renderList(); renderCard(); }

  return {
    set, select, render,
    get list() { return list; },
    get following() { return following; },
    unfollow() { if (following) follow(null); },
    refresh() { listSign = cardSign = ''; for (const m of markers.values()) { m.sign = ''; tag(m); } render(); },
    search(q: string) { const p = list.find(p => p.name.toLowerCase().includes(q.toLowerCase())); if (p) select(p.uuid); return !!p; },
    /** Moves the icons. Returns true while something is still moving. */
    frame(now: number, w: number, h: number, dpr: number) {
      let moving = false;
      const f = following ? markers.get(following) : null;
      if (f) { const at = glideAt(f.glide, now); c.go(f.p.world!); c.view.x = at.x + .5; c.view.z = at.z + .5; }
      for (const m of markers.values()) {
        const at = glideAt(m.glide, now); moving ||= !at.done;
        // +0.5: squaremap reports the block, the icon stands in its middle.
        const s = toScreen(c.view, w, h, at.x + .5, at.z + .5);
        const hidden = m.p.world !== c.world() || s.x < -80 || s.y < -80 || s.x > w + 80 || s.y > h + 80;
        m.el.hidden = hidden; if (hidden) continue;
        // Whole device pixels keep heads and hearts sharp.
        m.el.style.transform = `translate(${Math.round(s.x * dpr) / dpr}px,${Math.round(s.y * dpr) / dpr}px)`;
        m.arrow.hidden = m.p.yaw === undefined;
        m.arrow.style.transform = `rotate(${(m.p.yaw ?? 0) + 180}deg)`;
      }
      return moving;
    },
  };
}
