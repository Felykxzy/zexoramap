// ZexoraMap proxy for a squaremap server (tested against the squaremap 1.4.4 file layout).
// It adds CORS and an optional access key, keeps the last good copy of tiles in D1
// and asks the Minecraft server as rarely as possible.
const WORLD = /^minecraft_(overworld|the_nether|the_end)$/;
const TILE = /^\/tiles\/(minecraft_[a-z_]+)\/(\d)\/(-?\d{1,6})_(-?\d{1,6})\.png$/;
const MAX_TILE = 1_900_000, MAX_STORED = 2500;
const mem = new Map();
const ready = new WeakSet(), migrated = new WeakSet();

async function db(env) {
  if (!ready.has(env.DB)) {
    await env.DB.batch([
      env.DB.prepare('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, t INTEGER NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS tiles (k TEXT PRIMARY KEY, body BLOB NOT NULL, etag TEXT, v TEXT, t INTEGER NOT NULL)'),
      env.DB.prepare('CREATE TABLE IF NOT EXISTS queue (k TEXT PRIMARY KEY, p INTEGER NOT NULL)'),
    ]);
    ready.add(env.DB);
  }
  return env.DB;
}
const kvGet = async (env, k) => (await db(env)).prepare('SELECT v, t FROM kv WHERE k = ?1').bind(k).first();
const kvPut = async (env, k, v) => (await db(env)).prepare('INSERT INTO kv (k, v, t) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = ?2, t = ?3').bind(k, v, Date.now()).run();

const source = (env, path, headers) => fetch(env.SOURCE.replace(/\/$/, '') + path, { headers: { 'User-Agent': 'ZexoraMap/0.2', ...headers }, signal: AbortSignal.timeout(6000), redirect: 'manual' });

/** JSON from the server with a short cache; falls back to the last good copy when the server is off. */
export async function json(env, path, ttl, valid) {
  const key = env.SOURCE + path, now = Date.now();
  let m = mem.get(key);
  if (m && now - m.checked < (m.online ? ttl : Math.max(ttl, 10000))) return m;
  // Only completed values can safely be shared across Worker requests.
  const live = path === "/tiles/players.json";
  const run = (async () => {
    try {
      const r = await source(env, path);
      if (!r.ok) throw new Error('status ' + r.status);
      const text = await r.text();
      if (text.length > 1_000_000) throw new Error('too large');
      const data = JSON.parse(text); // Aternos shows an HTML page while the server sleeps
      if (!valid(data)) throw new Error('unexpected shape');
      const saved = m?.saved ?? 0, changed = text !== m?.text;
      const next = { online: true, data, text, checked: Date.now(), seen: Date.now(), saved };
      // Writes are limited so that the free D1 quota is never a problem.
      if (!live && now - saved > 60000 && (changed || now - saved > 600000)) { try { await kvPut(env, path, text); next.saved = now; } catch { /* fresh data is still usable */ } }
      mem.set(key, next); return next;
    } catch {
      const row = live || m?.data ? null : await kvGet(env, path).catch(() => null);
      let fallback = null;
      if (row) try { const parsed = JSON.parse(row.v); if (valid(parsed)) fallback = parsed; } catch {}
      const next = { online: false, data: live ? null : m?.data ?? fallback, checked: Date.now(), seen: m?.seen ?? row?.t ?? null, saved: m?.saved ?? 0 };
      mem.set(key, next); return next;
    }
  })();
  return run;
}

const isSettings = d => Array.isArray(d?.worlds);
const isWorld = d => typeof d?.zoom?.max === 'number';
const isPlayers = d => Array.isArray(d?.players);
const isChanges = d => typeof d?.epoch === 'string' && Array.isArray(d?.changes);
const num = v => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 3e7 ? v : undefined);

async function bedrockSkin(env, uuid) {
  // Floodgate UUIDs are 16 zeros followed by the Xbox user id in hex.
  if (!/^0{16}[0-9a-f]{16}$/i.test(uuid)) return undefined;
  const xuid = BigInt('0x' + uuid.slice(16)).toString(), k = 'skin:' + xuid;
  if (mem.has(k)) return mem.get(k) || undefined;
  let row = await kvGet(env, k);
  if (!row || Date.now() - row.t > 86400000) {
    let v = row?.v ?? '';
    try {
      const r = await fetch('https://api.geysermc.org/v2/skin/' + xuid, { signal: AbortSignal.timeout(3000) });
      const id = r.ok ? (await r.json()).texture_id : '';
      if (/^[0-9a-f]+$/i.test(id)) v = 'https://textures.minecraft.net/texture/' + id;
    } catch { /* head falls back to a letter */ }
    await kvPut(env, k, v); row = { v };
  }
  mem.set(k, row.v);
  return row.v || undefined;
}

export async function state(env) {
  const [settings, players] = await Promise.all([json(env, '/tiles/settings.json', 60000, isSettings), json(env, '/tiles/players.json', 1500, isPlayers)]);
  const worlds = [];
  for (const w of (settings.data?.worlds ?? []).filter(w => WORLD.test(w?.name)).sort((a, b) => a.order - b.order)) {
    const s = (await json(env, `/tiles/${w.name}/settings.json`, 60000, isWorld)).data;
    worlds.push({ name: w.name, zoom: Math.min(8, s?.zoom?.max ?? 3), spawn: num(s?.spawn?.x) === undefined || num(s?.spawn?.z) === undefined ? null : { x: s.spawn.x, z: s.spawn.z } });
  }
  // Never show stale positions as live ones.
  const list = players.online ? players.data.players.slice(0, 100) : [];
  const out = await Promise.all(list.filter(p => typeof p?.name === 'string' && WORLD.test(p.world)).map(async p => {
    const uuid = /^[0-9a-f]{32}$/i.test(p.uuid) ? p.uuid : '';
    const base = { name: p.name.slice(0, 40), uuid: uuid || p.name, skin: await bedrockSkin(env, uuid).catch(() => undefined) };
    return env.HIDE_COORDS === 'true' ? base : { ...base, world: p.world, x: num(p.x), y: num(p.y), z: num(p.z), yaw: num(p.yaw), health: num(p.health), armor: num(p.armor) };
  }));
  return { online: players.online, seen: players.seen, worlds, players: out };
}

async function changes(env, url) {
  const world = url.searchParams.get('world') ?? '';
  if (!WORLD.test(world)) return null;
  const c = await json(env, `/tiles/${world}/changes.json`, 5000, isChanges);
  if (!c.data) return { epoch: '', seq: 0, reset: false, tiles: [] };
  const epoch = url.searchParams.get('epoch'), seq = Number(url.searchParams.get('seq')) || 0;
  const reset = epoch !== c.data.epoch || seq < c.data.dropped;
  return { epoch: c.data.epoch, seq: c.data.seq, reset, tiles: reset ? [] : c.data.changes.filter(t => t[0] > seq).map(t => [t[1], t[2], t[3]]) };
}

const isPng = b => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;

/** Returns {body} for a picture, {empty} where the map has nothing, or {down} with no stored copy. */
export async function tile(env, path, version) {
  const d = await db(env);
  const row = await d.prepare('SELECT body, etag, v, t FROM tiles WHERE k = ?1').bind(path).first();
  const stored = row && new Uint8Array(row.body);
  if (row && (version ? row.v === version : Date.now() - row.t < 300000)) return { body: stored };
  const settingsDown = mem.get(env.SOURCE + '/tiles/players.json');
  if (settingsDown && !settingsDown.online && Date.now() - settingsDown.checked < 10000) return row ? { body: stored, stale: true } : { down: true };
  try {
    const r = await source(env, path, row?.etag ? { 'If-None-Match': row.etag } : {});
    if (r.status === 304 && row) {
      await d.prepare('UPDATE tiles SET v = ?2, t = ?3 WHERE k = ?1').bind(path, version, Date.now()).run();
      return { body: stored };
    }
    if (!r.ok) throw new Error('status ' + r.status);
    const body = new Uint8Array(await r.arrayBuffer());
    // squaremap answers a missing tile with an empty 200.
    if (!body.length) {
      if (row) await d.prepare('DELETE FROM tiles WHERE k = ?1').bind(path).run();
      return { empty: true };
    }
    if (!isPng(body)) throw new Error('not a picture');
    if (body.length <= MAX_TILE) {
      await d.prepare('INSERT INTO tiles (k, body, etag, v, t) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(k) DO UPDATE SET body = ?2, etag = ?3, v = ?4, t = ?5')
        .bind(path, body, r.headers.get('ETag'), version, Date.now()).run();
    }
    return { body };
  } catch {
    return row ? { body: stored, stale: true } : { down: true };
  }
}

/** Cron job: slowly copies the whole map so it stays visible while the server sleeps. */
export async function mirror(env, limit = 12) {
  const settings = await json(env, '/tiles/settings.json', 0, isSettings);
  if (!settings.online) return 0;
  const d = await db(env);
  const stored = (await d.prepare('SELECT COUNT(*) AS n FROM tiles').first()).n;
  const add = (k, p) => d.prepare('INSERT INTO queue (k, p) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET p = max(p, ?2)').bind(k, p);
  const zoomMax = {};
  const inserts = [];
  for (const w of settings.data.worlds.filter(w => WORLD.test(w?.name))) {
    zoomMax[w.name] = (await json(env, `/tiles/${w.name}/settings.json`, 60000, isWorld)).data?.zoom?.max ?? 3;
    // Once a day start again from the most zoomed-out level.
    const seeded = await kvGet(env, 'seed:' + w.name);
    if (!seeded || Date.now() - seeded.t > 86400000) {
      for (let x = -2; x < 2; x++) for (let z = -2; z < 2; z++) inserts.push(add(`/tiles/${w.name}/0/${x}_${z}.png`, 1));
      await kvPut(env, 'seed:' + w.name, '1');
    }
    const c = (await json(env, `/tiles/${w.name}/changes.json`, 0, isChanges)).data;
    if (!c) continue;
    const last = await kvGet(env, 'cur:' + w.name), [epoch, seq] = (last?.v ?? ':0').split(':');
    const fresh = c.changes.filter(t => epoch !== c.epoch || t[0] > +seq).slice(0, 150);
    for (const [, z, x, y] of fresh) inserts.push(add(`/tiles/${w.name}/${z}/${x}_${y}.png`, 2));
    if (fresh.length) await kvPut(env, 'cur:' + w.name, `${c.epoch}:${fresh[fresh.length - 1][0]}`);
  }
  if (inserts.length) await d.batch(inserts);
  const jobs = (await d.prepare('SELECT k, p FROM queue ORDER BY p DESC, k LIMIT ?1').bind(limit).all()).results;
  let done = 0;
  for (const job of jobs) {
    const m = TILE.exec(job.k);
    if (m && (stored < MAX_STORED || job.p > 1)) {
      const res = await tile(env, job.k, 'mirror-' + Date.now());
      if (res.down || res.stale) break;
      const z = +m[2];
      if (res.body && z < (zoomMax[m[1]] ?? 3)) {
        await d.batch([0, 1].flatMap(dx => [0, 1].map(dy => d.prepare('INSERT OR IGNORE INTO queue (k, p) VALUES (?1, 1)').bind(`/tiles/${m[1]}/${z + 1}/${+m[3] * 2 + dx}_${+m[4] * 2 + dy}.png`))));
      }
    }
    await d.prepare('DELETE FROM queue WHERE k = ?1').bind(job.k).run();
    done++;
  }
  return done;
}

async function check(env) {
  const probe = async path => {
    const started = Date.now();
    try {
      const r = await source(env, path);
      const b = new Uint8Array(await r.arrayBuffer());
      return { path, status: r.status, type: r.headers.get('Content-Type'), bytes: b.length, png: isPng(b), ms: Date.now() - started };
    } catch (e) { return { path, error: String(e.message ?? e), ms: Date.now() - started }; }
  };
  return Promise.all(['/tiles/settings.json', '/tiles/players.json', '/tiles/minecraft_overworld/changes.json', '/tiles/minecraft_overworld/3/0_0.png'].map(probe));
}

async function allowed(env, req) {
  if (!env.VIEW_KEY) return true;
  const h = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [a, b] = await Promise.all([h(req.headers.get('X-View-Key') ?? ''), h(env.VIEW_KEY)]);
  return a.reduce((d, v, i) => d | (v ^ b[i]), 0) === 0;
}

// ---------- shared markers ----------
const CATS = ['spawn', 'home', 'farm', 'village', 'portal', 'mine', 'base', 'other'];
const enc = s => new TextEncoder().encode(s);
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const sha = async s => hex(await crypto.subtle.digest('SHA-256', enc(s)));
const sign = async (env, exp) => hex(await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', enc(env.ADMIN_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), enc('admin.' + exp)));
async function isAdmin(env, req) {
  const [exp, sig] = (req.headers.get('Authorization') ?? '').replace('Bearer ', '').split('.');
  return !!env.ADMIN_KEY && Number(exp) > Date.now() && (await sha(sig ?? '')) === (await sha(await sign(env, exp)));
}
async function marksDb(env) {
  const d = await db(env);
  await d.prepare('CREATE TABLE IF NOT EXISTS marks (id TEXT PRIMARY KEY, world TEXT NOT NULL, x INTEGER NOT NULL, z INTEGER NOT NULL, name TEXT NOT NULL, note TEXT NOT NULL, cat TEXT NOT NULL, color TEXT NOT NULL, icon TEXT NOT NULL, spawn INTEGER NOT NULL)').run();
  // Migration: one new optional column. The previous Worker ignores it, so rolling back is safe.
  if (!migrated.has(env.DB)) {
    const columns = (await d.prepare("SELECT name FROM pragma_table_info('marks')").all()).results;
    if (!columns.some(c => c.name === 'y')) await d.prepare('ALTER TABLE marks ADD COLUMN y INTEGER').run().catch(e => { if (!/duplicate column/i.test(String(e))) throw e; });
    migrated.add(env.DB);
  }
  return d;
}
const height = v => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 4096 ? Math.round(Number(v)) : undefined);
function clean(b) {
  const name = String(b?.name ?? '').trim().slice(0, 40), x = Math.round(b?.x), z = Math.round(b?.z);
  if (!name || height(b.y) === undefined || !WORLD.test(b.world) || !CATS.includes(b.cat) || !/^#[0-9a-f]{6}$/i.test(b.color) || num(x) === undefined || num(z) === undefined) return null;
  return [b.world, x, z, name, String(b.note ?? '').trim().slice(0, 300), b.cat, b.color, String(b.icon ?? '📍').slice(0, 8), b.spawn ? 1 : 0];
}
async function marksApi(env, req, path, reply) {
  if (path === '/api/login') {
    if (req.method !== 'POST') return reply({ error: 'method' }, 405);
    if (!env.ADMIN_KEY) return reply({ error: 'not configured' }, 503);
    const k = 'fail:' + (req.headers.get('CF-Connecting-IP') ?? '?'), row = await kvGet(env, k);
    const fails = row && Date.now() - row.t < 900000 ? Number(row.v) : 0;
    if (fails >= 8) return reply({ error: 'too many attempts' }, 429);
    const body = await req.json().catch(() => null);
    if ((await sha(String(body?.password ?? ''))) !== (await sha(env.ADMIN_KEY))) { await kvPut(env, k, String(fails + 1)); return reply({ error: 'password' }, 403); }
    const exp = Date.now() + 30 * 86400000;
    return reply({ token: `${exp}.${await sign(env, exp)}` });
  }
  const id = path.slice('/api/marks/'.length), d = await marksDb(env);
  if (req.method === 'GET' && path === '/api/marks') return reply({ marks: (await d.prepare('SELECT * FROM marks ORDER BY name').all()).results });
  if (!(await isAdmin(env, req))) return reply({ error: 'admin only' }, 403);
  if (req.method === 'DELETE' && id) { await d.prepare('DELETE FROM marks WHERE id = ?1').bind(id).run(); return reply({ ok: true }); }
  const create = req.method === 'POST' && path === '/api/marks';
  if (!create && !(req.method === 'PUT' && id)) return reply({ error: 'method' }, 405);
  const text = await req.text(); let body = null;
  if (text.length < 4000) try { body = JSON.parse(text); } catch { /* rejected below */ }
  const v = body && clean(body);
  if (!v) return reply({ error: 'bad marker' }, 400);
  if (create && (await d.prepare('SELECT COUNT(*) AS n FROM marks').first()).n >= 500) return reply({ error: 'limit' }, 409);
  const old = create ? null : await d.prepare('SELECT y FROM marks WHERE id = ?1').bind(id).first();
  if (!create && !old) return reply({ error: 'not found' }, 404);
  // An older page does not send y at all: keep the stored height then.
  const y = 'y' in body ? height(body.y) : old?.y ?? null;
  const key = create ? crypto.randomUUID() : id;
  // One chosen spawn per world. The Minecraft spawn itself is never touched.
  if (v[8]) await d.prepare('UPDATE marks SET spawn = 0 WHERE world = ?1').bind(v[0]).run();
  await d.prepare('INSERT OR REPLACE INTO marks (id, world, x, z, name, note, cat, color, icon, spawn, y) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)').bind(key, ...v, y).run();
  return reply({ id: key });
}

// ---------- movement history (off until an admin turns it on) ----------
const STEP = 15000, KEEP = 7 * 86400000, MAX_ROWS = 50000, MAX_ANSWER = 6000;
const sampled = new WeakMap(), flags = new WeakMap();
async function historyDb(env) {
  const d = await db(env);
  await d.batch([
    d.prepare('CREATE TABLE IF NOT EXISTS history (t INTEGER NOT NULL, seen INTEGER NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, world TEXT NOT NULL, x INTEGER NOT NULL, y INTEGER NOT NULL, z INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (id, t))'),
    d.prepare('CREATE INDEX IF NOT EXISTS history_seen ON history (seen)'),
    d.prepare('CREATE INDEX IF NOT EXISTS history_time ON history (world, seen)'),
  ]);
  return d;
}
async function recording(env) {
  if (env.HIDE_COORDS === 'true') return false;
  const hit = flags.get(env.DB);
  if (hit && !hit.on && Date.now() - hit.at < 30000) return hit.on;
  const on = (await kvGet(env, 'history:on'))?.v === '1';
  flags.set(env.DB, { on, at: Date.now() });
  return on;
}
/** Stores where players are. Standing still grows one row instead of adding new ones. */
export async function record(env, players, now = Date.now()) {
  if (now - (sampled.get(env.DB) ?? 0) < STEP || !(await recording(env))) return 0;
  sampled.set(env.DB, now);
  const d = await historyDb(env);
  let written = 0;
  for (const p of players) {
    if (p.x === undefined || p.y === undefined || p.z === undefined) continue;
    // Positions are kept to a 4 block grid.
    const x = Math.floor(p.x / 4) * 4, y = Math.floor(p.y / 4) * 4, z = Math.floor(p.z / 4) * 4;
    const last = await d.prepare('SELECT t, seen, world, x, y, z FROM history WHERE id = ?1 ORDER BY t DESC LIMIT 1').bind(p.uuid).first();
    if (last && now - last.seen < STEP - 1000) continue;
    if (last && last.world === p.world && last.x === x && last.y === y && last.z === z && now - last.seen < 120000 && now - last.t < 600000)
      await d.prepare('UPDATE history SET seen = ?3, n = n + 1 WHERE id = ?1 AND t = ?2').bind(p.uuid, last.t, now).run();
    else await d.prepare('INSERT OR IGNORE INTO history (t, seen, id, name, world, x, y, z, n) VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, 1)').bind(now, p.uuid, p.name, p.world, x, y, z).run();
    written++;
  }
  return written;
}
export async function prune(env, now = Date.now()) {
  const d = await historyDb(env);
  await d.prepare('DELETE FROM history WHERE seen < ?1').bind(now - KEEP).run();
  await d.prepare('DELETE FROM history WHERE rowid IN (SELECT rowid FROM history ORDER BY seen DESC LIMIT -1 OFFSET ?1)').bind(MAX_ROWS).run();
}
async function historyApi(env, req, url, reply) {
  const path = url.pathname;
  if (req.method === 'GET' && path === '/api/history/status') return reply({ enabled: await recording(env) });
  if (!(await isAdmin(env, req))) return reply({ error: 'admin only' }, 403);
  if (req.method === 'GET' && path === '/api/history') {
    const world = url.searchParams.get('world') ?? '';
    if (!WORLD.test(world)) return reply({ error: 'world' }, 400);
    if (env.HIDE_COORDS === 'true') return reply({ enabled: false, samples: [], players: [] });
    const span = { hour: 3600000, day: 86400000, week: KEEP }[url.searchParams.get('period')] ?? 86400000;
    const bound = (name, fallback) => { const v = url.searchParams.get(name); return v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : fallback; };
    const d = await historyDb(env), since = Date.now() - span;
    const player = (url.searchParams.get('player') ?? '').slice(0, 40);
    const rows = (await d.prepare('SELECT t, id, name, world, x, y, z, n FROM history WHERE world = ?1 AND seen >= ?2 AND (?3 = \'\' OR id = ?3) AND y >= ?4 AND y <= ?5 ORDER BY seen DESC LIMIT ?6')
      .bind(world, since, player, bound('ymin', -100000), bound('ymax', 100000), MAX_ANSWER).all()).results;
    const players = (await d.prepare('SELECT id, max(name) AS name FROM history WHERE world = ?1 AND seen >= ?2 GROUP BY id ORDER BY name LIMIT 200').bind(world, since).all()).results;
    return reply({ enabled: await recording(env), samples: rows, players });
  }
  if (req.method === 'POST' && path === '/api/history/config') {
    const body = await req.json().catch(() => null), on = body?.enabled === true;
    if (on && body.notified !== true) return reply({ error: 'players must be told first' }, 400);
    if (on && env.HIDE_COORDS === 'true') return reply({ error: 'coordinates are hidden' }, 409);
    await kvPut(env, 'history:on', on ? '1' : '0'); flags.set(env.DB, { on, at: Date.now() });
    if (on) await historyDb(env);
    return reply({ enabled: on });
  }
  if (req.method === 'DELETE' && path === '/api/history') { const d = await historyDb(env); await d.prepare('DELETE FROM history').run(); return reply({ ok: true }); }
  return reply({ error: 'method' }, 405);
}

/** Runs every minute. The map copy and cleanup keep their old five minute rhythm. */
export async function tick(env, time) {
  // Nothing extra is asked of the Minecraft server while recording is off.
  if (await recording(env)) { const s = await state(env); if (s.online) await record(env, s.players); }
  if (new Date(time).getUTCMinutes() % 5 === 0) { await mirror(env); await prune(env); }
}

async function plansApi(env, req, url, reply) {
  if (!(await isAdmin(env, req))) return reply({error:'login'},401);
  const d = await db(env);
  await d.prepare('CREATE TABLE IF NOT EXISTS plans (id TEXT PRIMARY KEY, data TEXT NOT NULL, rev INTEGER NOT NULL)').run();
  const list = async () => (await d.prepare('SELECT * FROM plans ORDER BY rowid').all()).results.map(row=>({...JSON.parse(row.data),id:row.id,rev:row.rev}));
  if (req.method === 'GET') return reply({plans:await list()});
  if (!['POST','PUT','DELETE'].includes(req.method)) return reply({},405);
  const text = await req.text();
  if (text.length>8192) return reply({},413);
  let b;
  try { b=JSON.parse(text); } catch { return reply({},400); }
  const id=req.method==='POST'?crypto.randomUUID():b?.id;
  if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id)) return reply({},400);
  if(req.method!=='POST' && !Number.isSafeInteger(b.rev)) return reply({},400);
  let result;
  if(req.method==='DELETE') {
    result=await d.prepare('DELETE FROM plans WHERE id=?1 AND rev=?2').bind(id,b.rev).run();
  } else {
    const {world,kind,points,note,color}=b??{};
    if(!WORLD.test(world)||typeof world!=='string'||!['pin','arrow','route','area'].includes(kind)||
       typeof note!=='string'||note.length>400||typeof color!=='string'||!/^#[0-9a-f]{6}$/i.test(color)||
       !Array.isArray(points)||points.length>80||points.length<(kind==='pin'?1:kind==='area'?3:2)||
       (kind==='pin'&&points.length!==1)||(kind==='arrow'&&points.length!==2)||
       !points.every(p=>Array.isArray(p)&&p.length===2&&p.every(v=>Number.isInteger(v)&&num(v)!==undefined))) return reply({},400);
    const data=JSON.stringify({world,kind,points,note,color});
    result=req.method==='POST'
      ?await d.prepare('INSERT INTO plans(id,data,rev) SELECT ?1,?2,1 WHERE (SELECT count(*) FROM plans)<150').bind(id,data).run()
      :await d.prepare('UPDATE plans SET data=?1,rev=rev+1 WHERE id=?2 AND rev=?3').bind(data,id,b.rev).run();
  }
  if(!(result.meta?.changes??result.changes)) return reply({},req.method==='POST'?409:412);
  return reply({plans:await list()});
}

export default {
  async fetch(req, env, ctx) {
    const headers = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*', 'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'X-View-Key, Authorization, Content-Type', 'Access-Control-Max-Age': '86400', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin',
    };
    const reply = (data, status = 200) => Response.json(data, { status, headers });
    try {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      const url = new URL(req.url);
      if (env.PRIVATE_MAP === 'true' && url.pathname !== '/api/login' && !(await isAdmin(env, req))) return reply({error:'login'},401);
      if (url.pathname === '/api/session') return reply({},await isAdmin(env,req)?200:401);
      if (url.pathname === '/api/plans') return await plansApi(env, req, url, reply);
      if (!(await allowed(env, req))) return reply({ error: 'unauthorized' }, 401);
      if (url.pathname === '/api/login' || /^\/api\/marks(\/[0-9a-f-]{36})?$/.test(url.pathname)) return await marksApi(env, req, url.pathname, reply);
      if (/^\/api\/history(\/(status|config))?$/.test(url.pathname)) return await historyApi(env, req, url, reply);
      if (req.method !== 'GET') return reply({ error: 'method' }, 405);
      if (url.pathname === '/api/state') {
        const s = await state(env);
        // Only live positions, taken from the same request the visitor needed anyway.
        if (s.online && s.players.length) { const job = record(env, s.players).catch(e => console.error(e)); if (ctx?.waitUntil) ctx.waitUntil(job); else await job; }
        return reply(s);
      }
      if (url.pathname === '/api/check') return reply(await check(env));
      if (url.pathname === '/api/changes') { const c = await changes(env, url); return c ? reply(c) : reply({ error: 'world' }, 400); }
      const m = TILE.exec(url.pathname);
      if (m && WORLD.test(m[1])) {
        const v = url.searchParams.get('v') ?? '';
        const res = await tile(env, url.pathname, /^[a-z0-9.-]{0,40}$/i.test(v) ? v : '');
        if (res.body) {
          const etag = `"${hex(await crypto.subtle.digest('SHA-1', res.body))}"`;
          const h = { ...headers, 'Content-Type': 'image/png', ETag: etag, 'Cache-Control': 'private, no-cache', Vary: 'Origin, X-View-Key, Authorization' };
          return req.headers.get('If-None-Match') === etag ? new Response(null, { status: 304, headers: h }) : new Response(res.body, { headers: h });
        }
        return new Response(null, { status: res.empty ? 204 : 503, headers });
      }
      return reply({ error: 'not found' }, 404);
    } catch (e) {
      console.error(e);
      return reply({ error: 'server error' }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(tick(env, event?.scheduledTime ?? Date.now()));
  },
};

