const T = {
  search: ['Поиск: 120 -340 или ник', 'Пошук: 120 -340 або нік', 'Search: 120 -340 or name'],
  players: ['Игроки', 'Гравці', 'Players'],
  nobody: ['Никого нет онлайн', 'Нікого немає онлайн', 'Nobody online'],
  live: ['В реальном времени', 'У реальному часі', 'Live'],
  offline: ['Сервер не в сети', 'Сервер не в мережі', 'Server offline'],
  noapi: ['Игроки не подключены', 'Гравців не підключено', 'Players not connected'],
  denied: ['Нужна ссылка с ключом', 'Потрібне посилання з ключем', 'Access key required'],
  error: ['Нет связи', 'Немає зв’язку', 'Connection lost'],
  follow: ['Следить', 'Стежити', 'Follow'],
  stop: ['Не следить', 'Не стежити', 'Stop following'],
  hidden: ['координаты скрыты', 'координати приховані', 'coordinates hidden'],
  overworld: ['Обычный мир', 'Звичайний світ', 'Overworld'],
  nether: ['Незер', 'Незер', 'Nether'],
  end: ['Энд', 'Енд', 'End'],
  quality: ['Качество', 'Якість', 'Quality'],
  auto: ['Авто', 'Авто', 'Auto'], low: ['Низкое', 'Низька', 'Low'], medium: ['Среднее', 'Середня', 'Medium'], high: ['Высокое', 'Висока', 'High'],
  language: ['Язык', 'Мова', 'Language'],
  marks: ['Метки', 'Мітки', 'Markers'],
  addmark: ['Метка в центре', 'Мітка в центрі', 'Mark the centre'],
  markname: ['Название метки', 'Назва мітки', 'Marker name'],
  share: ['Скопировать ссылку на это место', 'Скопіювати посилання на це місце', 'Copy link to this view'],
  copied: ['Скопировано', 'Скопійовано', 'Copied'],
  update: ['Обновить карту из ZIP', 'Оновити карту з ZIP', 'Update map from ZIP'],
  world: ['ZIP мира (скачан с Aternos)', 'ZIP світу (з Aternos)', 'World ZIP (from Aternos)'],
  jar: ['Необязательно: ваш client.jar или ресурспак', 'Необов’язково: ваш client.jar або ресурспак', 'Optional: your client.jar or resource pack'],
  start: ['Обработать', 'Обробити', 'Process'],
  working: ['Обработка', 'Обробка', 'Processing'],
  ready: ['Готово. Карта показана только вам. Чтобы увидели друзья, скачайте файл и опубликуйте (см. README).', 'Готово. Карту бачите лише ви. Щоб побачили друзі, завантажте файл і опублікуйте (див. README).', 'Done. Only you see this preview. Download the file and publish it (see README).'],
  download: ['Скачать zexora-data.zip', 'Завантажити zexora-data.zip', 'Download zexora-data.zip'],
  failed: ['Ошибка', 'Помилка', 'Error'],
  demo: ['ДЕМО-МИР — это не ваш сервер', 'ДЕМО-СВІТ — це не ваш сервер', 'DEMO WORLD — not your server'],
  nomap: ['Карта ещё не загружена. Откройте меню ⋯ → «Обновить карту из ZIP».', 'Карту ще не завантажено. Меню ⋯ → «Оновити карту з ZIP».', 'No map yet. Open ⋯ → “Update map from ZIP”.'],
  full: ['Во весь экран', 'На весь екран', 'Fullscreen'],
} as const;
export type Key = keyof typeof T;
export const LANGS = ['ru', 'uk', 'en'] as const;
let lang = 0;
export function setLang(l: string) { lang = Math.max(0, LANGS.indexOf(l as any)); document.documentElement.lang = LANGS[lang]; }
export const getLang = () => LANGS[lang];
export const t = (k: Key) => T[k][lang];
