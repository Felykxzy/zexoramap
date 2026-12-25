export const LANGS = ['ru', 'uk', 'en'] as const;
export type Lang = (typeof LANGS)[number];
let lang: Lang = 'ru';
export function setLang(l: string) { lang = LANGS.find(v => v === l) ?? 'ru'; document.documentElement.lang = lang; }
export const getLang = () => lang;
