export interface PlayerData { name: string; uuid: string; skin?: string; world?: string; x?: number; y?: number; z?: number; yaw?: number; health?: number; armor?: number }

export function head(p: PlayerData): HTMLElement {
  const h = document.createElement('div'); h.className = 'head';
  if (p.skin && /^https:\/\/textures\.minecraft\.net\/texture\/[0-9a-f]+$/i.test(p.skin)) {
    for (const cls of ['face', 'hat']) { const i = document.createElement('i'); i.className = cls; i.style.backgroundImage = `url("${p.skin}")`; h.append(i); }
  } else {
    const img = new Image(); img.alt = ''; img.referrerPolicy = 'no-referrer';
    // Real Mojang accounts have version 4 UUIDs; offline ones can only be looked up by name.
    const id = /^[0-9a-f]{12}4[0-9a-f]{19}$/i.test(p.uuid) ? p.uuid : p.name.replace(/^\./, '');
    img.src = `https://mc-heads.net/avatar/${encodeURIComponent(id)}/64`;
    img.onerror = () => { img.remove(); h.textContent = p.name.replace(/^\./, '')[0]?.toUpperCase() ?? '?'; };
    h.append(img);
  }
  return h;
}
