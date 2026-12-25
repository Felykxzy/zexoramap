import { getLang } from './i18n.ts';
export const tr = (ru: string, uk: string, en: string) => ({ ru, uk, en })[getLang()];
export const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: object = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] { const e = document.createElement(tag); Object.assign(e, props); e.append(...kids); return e; }
export const store = {
  get: (k: string) => { try { return localStorage.getItem('zx.' + k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem('zx.' + k, v); } catch { /* private mode */ } },
};
export const parse = <T>(s: string | null, fallback: T): T => { try { return JSON.parse(s!) ?? fallback; } catch { return fallback; } };
export type Request = (path: string, init?: RequestInit & { headers?: Record<string, string> }) => Promise<Response>;

let toastTimer = 0;
export function say(text: string) {
  const box = $('#toast'); box.textContent = text; box.hidden = false;
  clearTimeout(toastTimer); toastTimer = window.setTimeout(() => (box.hidden = true), 3500);
}
export async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); say(tr('Скопировано: ', 'Скопійовано: ', 'Copied: ') + text); }
  catch { prompt(tr('Скопируйте', 'Скопіюйте', 'Copy'), text); }
}
/** Only one floating panel at a time, so small screens stay readable. */
export function sheet(id: string | null) {
  for (const s of document.querySelectorAll<HTMLElement>('.sheet')) s.hidden = s.id !== id;
}
