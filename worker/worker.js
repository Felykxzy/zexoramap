// ZexoraMap API — paste this whole file into a Cloudflare Worker.
// Bindings: D1 database as DB. Secrets: SERVER_SECRET (required), VIEW_KEY (optional).
// Variables: ALLOWED_ORIGIN, HIDE_COORDS="true", SQUAREMAP_URL (all optional).
const WORLDS = { NORMAL: 'overworld', NETHER: 'nether', THE_END: 'end', minecraft_overworld: 'overworld', minecraft_the_nether: 'nether', minecraft_the_end: 'end' };
const MAX_BODY = 64 * 1024;
let ready = false;

async function same(a, b) {
  const h = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([h(a), h(b)]);
  return x.reduce((d, v, i) => d | (v ^ y[i]), 0) === 0;
}
const num = (v, max) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max ? Math.round(v * 100) / 100 : null);

export function clean(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 100).flatMap(p => {
    if (!p || typeof p.name !== 'string' || !/^[.*]?[A-Za-z0-9_ ]{1,32}$/.test(p.name)) return [];
    const world = WORLDS[p.world], x = num(p.x, 3e7), y = num(p.y, 4096), z = num(p.z, 3e7);
    if (!world || x === null || z === null) return [];
    const skin = typeof p.skin === 'string' ? p.skin.replace(/^http:/, 'https:') : '';
    return [{
      name: p.name, uuid: /^[0-9a-f-]{32,36}$/i.test(p.uuid) ? p.uuid : p.name, world, x, y: y ?? 64, z, yaw: num(p.yaw, 1e4) ?? 0,
      ...(/^https:\/\/textures\.minecraft\.net\/texture\/[0-9a-f]+$/i.test(skin) ? { skin } : {}),
    }];
  });
}

async function db(env) {
  if (!ready) { await env.DB.prepare('CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, body TEXT NOT NULL, updated INTEGER NOT NULL)').run(); ready = true; }
  return env.DB;
}

export default {
  async fetch(req, env) {
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'X-View-Key', 'Access-Control-Max-Age': '86400', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    };
    const json = (data, status = 200) => Response.json(data, { status, headers: cors });
    const path = new URL(req.url).pathname;
    try {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

      if (path === '/api/update' && req.method === 'POST') {
        const auth = req.headers.get('Authorization') || '';
        if (!env.SERVER_SECRET || env.SERVER_SECRET.length < 16 || !(await same(auth, 'Bearer ' + env.SERVER_SECRET))) return json({ error: 'unauthorized' }, 401);
        if (+(req.headers.get('Content-Length') || 0) > MAX_BODY) return json({ error: 'too large' }, 413);
        const text = await req.text();
        if (text.length > MAX_BODY) return json({ error: 'too large' }, 413);
        let data;
        try { data = JSON.parse(text); } catch { return json({ error: 'bad json' }, 400); }
        const players = clean(data && data.players);
        await (await db(env)).prepare('INSERT INTO state (id, body, updated) VALUES (1, ?1, ?2) ON CONFLICT(id) DO UPDATE SET body = ?1, updated = ?2').bind(JSON.stringify(players), Date.now()).run();
        return json({ ok: true, count: players.length });
      }

      if (path === '/api/players' && req.method === 'GET') {
        if (env.VIEW_KEY && !(await same(req.headers.get('X-View-Key') || '', env.VIEW_KEY))) return json({ error: 'unauthorized' }, 401);
        let online = false, players = [];
        if (env.SQUAREMAP_URL) {
          try {
            const r = await fetch(env.SQUAREMAP_URL.replace(/\/$/, '') + '/tiles/players.json', { signal: AbortSignal.timeout(4000) });
            if (r.ok) { players = clean((await r.json()).players); online = true; }
          } catch { /* server is off */ }
        } else {
          const row = await (await db(env)).prepare('SELECT body, updated FROM state WHERE id = 1').first();
          if (row) {
            const list = JSON.parse(row.body), age = Date.now() - row.updated;
            // With players we expect an update every 2 s, an empty server only every 30 s.
            if (age < (list.length ? 12000 : 75000)) { online = true; players = list; }
          }
        }
        if (env.HIDE_COORDS === 'true') players = players.map(({ name, uuid, skin }) => ({ name, uuid, skin, world: 'overworld' }));
        return json({ online, players });
      }
      return json({ error: 'not found' }, 404);
    } catch (e) {
      console.error(e);
      return json({ error: 'server error' }, 500);
    }
  },
};
