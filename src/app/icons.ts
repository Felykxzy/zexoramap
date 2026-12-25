/** Own pixel drawings in a block-game style (not the game's texture files). */
import { hearts } from '../map/math.ts';

const HEART9 = ['.##...##.', '#aa#.#aa#', '#abaa#aa#', '#aaaaaaa#', '#aaaaaaa#', '.#aaaaa#.', '..#aaa#..', '...#a#...', '....#....'];
const ARMOR = ['.##...##.', '#aa###aa#', '#aaaaaaa#', '.#aaaaa#.', '..#aaa#..', '..#aaa#..', '..#aaa#..', '..#####..', '.........'];

function sprite(rows: string[], fill: (char: string, x: number) => string | null) {
  let rects = '';
  rows.forEach((row, y) => [...row.slice(0, 9)].forEach((c, x) => { const color = fill(c, x); if (color) rects += `<rect x="${x}" y="${y}" width="1" height="1" fill="${color}"/>`; }));
  return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9" shape-rendering="crispEdges">${rects}</svg>`);
}
const paint = (main: string, light: string, filled: (x: number) => boolean) => (c: string, x: number) => (c === '#' ? '#111418' : c === '.' ? null : !filled(x) ? '#3a3f46' : c === 'b' ? light : main);
const ICONS = {
  heart: { full: sprite(HEART9, paint('#e8262c', '#ff9ea2', () => true)), half: sprite(HEART9, paint('#e8262c', '#ff9ea2', x => x < 5)), empty: sprite(HEART9, paint('', '', () => false)) },
  armor: { full: sprite(ARMOR, paint('#cfd6de', '#fff', () => true)), half: sprite(ARMOR, paint('#cfd6de', '#fff', x => x < 5)), empty: sprite(ARMOR, paint('', '', () => false)) },
};

export function bar(kind: 'heart' | 'armor', points: number): HTMLElement {
  const box = document.createElement('div'); box.className = 'bar ' + kind;
  box.setAttribute('role', 'img'); box.setAttribute('aria-label', `${kind === 'heart' ? 'HP' : 'Armor'} ${points}`);
  const { row, extra } = hearts(points);
  for (const state of row) { const img = new Image(); img.src = ICONS[kind][state]; img.alt = ''; box.append(img); }
  if (extra) { const more = document.createElement('small'); more.textContent = '+' + extra; box.append(more); }
  return box;
}
