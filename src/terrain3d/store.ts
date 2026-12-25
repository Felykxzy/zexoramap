import { decodeRegion } from './core.ts';

export interface StoreOptions {
  max?: number; parallel?: number; timeoutMs?: number; fetchFn?: typeof fetch;
  onLoad?: (key: string) => void; onError?: (key: string, error: unknown) => void;
}

/** Ключ региона: "rx.rz". В кэше null означает, что файла нет (404). */
export class TerrainStore {
  cache = new Map<string, Int16Array | null>();
  private active = new Map<string, AbortController>();
  private queue: string[] = [];
  private failed = new Map<string, number>();
  private wanted = new Set<string>();
  private base: string;
  private o: StoreOptions;

  constructor(base: string, options: StoreOptions = {}) {
    this.base = base.replace(/\/?$/, '/');
    this.o = options;
  }

  /** Список в порядке важности: ближние первыми. */
  want(keys: string[]) {
    this.wanted = new Set(keys);
    for (const [key, ctrl] of this.active) if (!this.wanted.has(key)) { ctrl.abort(); this.active.delete(key); }
    for (const key of keys) {
      const hit = this.cache.get(key);
      if (hit !== undefined) { this.cache.delete(key); this.cache.set(key, hit); }
    }
    this.queue = keys.filter(k => !this.cache.has(k) && !this.active.has(k) && !(Date.now() - (this.failed.get(k) ?? 0) < 15000));
    this.pump();
  }

  dispose() { this.want([]); this.cache.clear(); }

  private pump() {
    while (this.active.size < (this.o.parallel ?? 3) && this.queue.length) void this.load(this.queue.shift()!);
  }

  private async load(key: string) {
    const ctrl = new AbortController();
    this.active.set(key, ctrl);
    const timer = setTimeout(() => ctrl.abort(), this.o.timeoutMs ?? 10000);
    try {
      const res = await (this.o.fetchFn ?? ((u, i) => fetch(u, i)))(`${this.base}r.${key}.bin`, { signal: ctrl.signal });
      if (!res.ok && res.status !== 404) throw new Error('HTTP ' + res.status);
      const data = res.ok ? decodeRegion(await res.arrayBuffer()) : null;
      if (this.active.get(key) !== ctrl) return;
      this.cache.set(key, data);
      for (const old of this.cache.keys()) {
        if (this.cache.size <= (this.o.max ?? 24)) break;
        if (!this.wanted.has(old)) this.cache.delete(old);
      }
      this.o.onLoad?.(key);
    } catch (error) {
      if (this.active.get(key) === ctrl) { this.failed.set(key, Date.now()); this.o.onError?.(key, error); }
    } finally {
      clearTimeout(timer);
      if (this.active.get(key) === ctrl) this.active.delete(key);
      this.pump();
    }
  }
}
