/** Tile cache: loads what is on screen, cancels what has left it, never mixes worlds. */
export type Picture = CanvasImageSource & { close?: () => void };
/** null: the server says there is no tile there. A rejected promise: could not ask. */
export type Loader = (path: string, version: string, signal: AbortSignal) => Promise<Picture | null>;
export interface Tile { img?: Picture; loadedAt: number; used: number; version: string; stale: boolean; loads: number; failedAt: number; job?: AbortController }

export function createTiles(load: Loader, onChange: () => void, options: { parallel: number; cap: number; now?: () => number }) {
  const tiles = new Map<string, Tile>(), changed = new Map<string, string>();
  const now = options.now ?? (() => Date.now());
  let paused = false;
  let wanted: string[] = [], running = 0;

  const get = (path: string) => tiles.get(path);
  const drop = (path: string) => { const t = tiles.get(path); if (!t) return; t.job?.abort(); t.img?.close?.(); tiles.delete(path); };
  const due = (t: Tile, time: number) => {
    if (t.failedAt) return time - t.failedAt > 10000;
    // The changes feed marks real updates; the timer is a safety net, relaxed after the first recheck.
    return t.stale || time - t.loadedAt > (!t.img ? 60000 : t.loads > 1 ? 600000 : 120000);
  };

  async function start(path: string, t: Tile) {
    const job = (t.job = new AbortController());
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; job.abort(); }, 20000);
    const version = t.version;
    t.stale = false; running++;
    try {
      const img = await load(path, version, job.signal);
      if (job.signal.aborted || tiles.get(path) !== t) img?.close?.();
      else {
        t.img?.close?.(); t.img = img ?? undefined; t.loadedAt = now(); t.loads++; t.failedAt = 0;
        if (t.version !== version) t.stale = true; // changed again while loading
      }
    } catch {
      if (t.job === job && (timedOut || !job.signal.aborted)) t.failedAt = now();
    }
    clearTimeout(timer);
    if (t.job === job) t.job = undefined;
    running--; if (!paused && !job.signal.aborted) onChange(); pump();
  }
  function pump() {
    if (paused) return;
    const time = now();
    for (const path of wanted) {
      if (running >= options.parallel) return;
      const t = tiles.get(path);
      if (t && !t.job && due(t, time)) void start(path, t);
    }
  }

  return {
    get, pump,
    pause(value: boolean) {
      paused = value;
      if (!paused) { pump(); return; }
      for (const t of tiles.values()) if (t.job) {
        t.job.abort(); t.job = undefined; t.stale = true;
      }
    },
    /** Paths on screen, most important first. Downloads of anything else are cancelled. */
    want(paths: string[]) {
      if (paths.length === wanted.length && paths.every((p, i) => wanted[i] === p)) { pump(); return; }
      const keep = new Set(paths), time = now();
      for (const path of wanted) if (!keep.has(path)) { const t = tiles.get(path); if (t?.job) { t.job.abort(); t.job = undefined; t.stale = true; } if (t && !t.img && !t.loads) tiles.delete(path); }
      wanted = paths;
      for (const path of paths) {
        let t = tiles.get(path);
        if (!t) tiles.set(path, (t = { loadedAt: 0, used: 0, version: changed.get(path) ?? '', stale: true, loads: 0, failedAt: 0 }));
        t.used = time;
      }
      pump();
      const cap = Math.max(options.cap, paths.length * 2);
      if (tiles.size > cap) for (const [path] of [...tiles].filter(([p, t]) => !keep.has(p) && !t.job).sort((a, b) => a[1].used - b[1].used).slice(0, tiles.size - cap)) drop(path);
    },
    /** A picture changed on the server. The old one stays visible until the new one arrives. */
    change(path: string, version: string) {
      changed.set(path, version);
      if (changed.size > 4096) changed.delete(changed.keys().next().value!);
      const t = tiles.get(path); if (t) { t.version = version; t.stale = true; t.failedAt = 0; }
    },
    /** The server restarted or the world was replaced: recheck every tile of that world. */
    reset(prefix: string, version: string) {
      for (const key of changed.keys()) if (key.startsWith(prefix)) changed.delete(key);
      for (const [path, t] of tiles) if (path.startsWith(prefix)) { t.version = version; t.stale = true; t.failedAt = 0; }
    },
    /** Retry at once, for example when the connection is back. */
    retry() { for (const t of tiles.values()) if (t.failedAt) { t.failedAt = 0; t.stale = true; } pump(); },
    /** Another world: nothing of the old one may stay in flight. */
    leave(prefix: string) { for (const [path, t] of tiles) if (!path.startsWith(prefix) && t.job) { t.job.abort(); t.job = undefined; t.stale = true; } wanted = wanted.filter(p => p.startsWith(prefix)); },
    stats: () => ({ tiles: tiles.size, loaded: [...tiles.values()].filter(t => t.img).length, running }),
  };
}
