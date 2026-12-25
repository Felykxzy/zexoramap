import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
// @ts-expect-error plain JS worker
import worker, { mirror } from '../worker/worker.js';

/** D1 look-alike on a real SQLite database, so the SQL itself is tested. */
function d1() {
  const db = new DatabaseSync(':memory:');
  const prepare = (sql: string) => {
    let args: any[] = [];
    const st = () => db.prepare(sql.replace(/\?(\d)/g, ':p$1'));
    const named = () => Object.fromEntries(args.map((a, i) => [`p${i + 1}`, a]).filter(([k]) => sql.includes('?' + String(k).slice(1))));
    const run = () => (args.length ? st().run(named()) : st().run());
    const s = { bind: (...a: any[]) => ((args = a), s), run: async () => run(), first: async () => (args.length ? st().get(named()) : st().get()) ?? null, all: async () => ({ results: args.length ? st().all(named()) : st().all() }) };
    return s;
  };
  return { prepare, batch: async (l: any[]) => Promise.all(l.map(x => x.run())) };
}

// Imitation of the files squaremap writes. It stands in for the server only inside tests.
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 1]);
let up = true, hits: string[] = [];
let players: any[] = [{ name: 'Tester', uuid: '0'.repeat(8) + 'a'.repeat(4) + '4' + 'b'.repeat(19), world: 'minecraft_overworld', x: 1, y: 2, z: 3, yaw: 90 }];
globalThis.fetch = (async (input: any, init?: any) => {
  const url = new URL(input);
  if (url.host === 'api.geysermc.org') return Response.json({ texture_id: 'abc123' });
  hits.push(url.pathname);
  if (!up) return new Response('<html>offline</html>');
  const p = url.pathname;
  if (p === '/tiles/settings.json') return Response.json({ worlds: [{ name: 'minecraft_overworld', order: 0 }] });
  if (p.endsWith('/settings.json')) return Response.json({ zoom: { max: 3 }, spawn: { x: 5, z: 6 } });
  if (p === '/tiles/players.json') return Response.json({ max: 20, players });
  if (p.endsWith('changes.json')) return Response.json({ epoch: 'e1', seq: 2, dropped: 0, changes: [[1, 3, 0, 0], [2, 3, 1, 0]] });
  if (p.includes('/9_9')) return new Response('');
  if (init?.headers?.['If-None-Match'] === '"a"') return new Response(null, { status: 304 });
  return new Response(png, { headers: { ETag: '"a"' } });
}) as typeof fetch;

let n = 0;
const make = (extra = {}) => ({ SOURCE: `https://s${n++}.test`, DB: d1(), ...extra });
const call = (env: object, path: string, key?: string) => worker.fetch(new Request('https://w' + path, { headers: key ? { 'X-View-Key': key } : {} }), env);

test('state: real shape, hidden coordinates, Bedrock skin', async () => {
  const env = make();
  const s: any = await (await call(env, '/api/state')).json();
  assert.equal(s.online, true); assert.equal(s.players[0].x, 1); assert.equal(s.worlds[0].spawn.x, 5);
  players = [{ name: '.Phone', uuid: '0000000000000000000900000000000a', world: 'minecraft_overworld', x: 1, y: 2, z: 3 }];
  const hidden: any = await (await call(make({ HIDE_COORDS: 'true' }), '/api/state')).json();
  assert.equal(hidden.players[0].x, undefined); assert.match(hidden.players[0].skin, /texture\/abc123$/);
});
test('access key protects players and tiles', async () => {
  const env = make({ VIEW_KEY: 'k' });
  for (const p of ['/api/state', '/api/check', '/tiles/minecraft_overworld/3/0_0.png']) assert.equal((await call(env, p)).status, 401);
  assert.equal((await call(env, '/api/state', 'k')).status, 200);
});
test('tiles are cached, revalidated and kept while the server is off', async () => {
  const env = make(), path = '/tiles/minecraft_overworld/3/0_0.png';
  hits = [];
  assert.equal((await call(env, path)).status, 200);
  assert.equal((await call(env, path)).status, 200);
  assert.equal(hits.length, 1, 'second view comes from the database');
  assert.equal((await call(env, path + '?v=e1.2')).status, 200);
  assert.equal(hits.length, 2);
  up = false;
  const r = await call(env, path + '?v=e2.0');
  assert.equal(r.status, 200); assert.deepEqual(new Uint8Array(await r.arrayBuffer()), png);
  assert.equal((await call(env, '/tiles/minecraft_overworld/3/5_5.png')).status, 503, 'an offline page is never stored');
  const s: any = await (await call(env, '/api/state')).json();
  assert.equal(s.online, false); assert.deepEqual(s.players, []);
  up = true;
  assert.equal((await call(make(), '/tiles/minecraft_overworld/3/9_9.png')).status, 204);
});
test('changes are reported since the last seen number', async () => {
  const env = make();
  const first: any = await (await call(env, '/api/changes?world=minecraft_overworld')).json();
  assert.equal(first.reset, true);
  const next: any = await (await call(env, '/api/changes?world=minecraft_overworld&epoch=e1&seq=1')).json();
  assert.deepEqual(next.tiles, [[3, 1, 0]]);
});
test('rejects other paths', async () => {
  const env = make();
  assert.equal((await call(env, '/tiles/../server.properties')).status, 404);
  assert.equal((await call(env, '/tiles/minecraft_moon/3/0_0.png')).status, 404);
  assert.equal((await call(env, '/api/changes?world=x')).status, 400);
});
test('background mirror walks down the zoom levels', async () => {
  const env = make();
  let total = 0; for (let i = 0; i < 4; i++) total += await mirror(env, 10);
  assert.equal(total, 40);
  const count: any = await env.DB.prepare('SELECT COUNT(*) AS n FROM tiles').first();
  assert.ok(count.n >= 30);
});

test('markers: everyone reads, only the signed-in admin writes', async () => {
  const env = make({ ADMIN_KEY: 'secret-pass' });
  const req = (method: string, path: string, body?: object, token?: string) => worker.fetch(new Request('https://w' + path, { method, body: body && JSON.stringify(body), headers: token ? { Authorization: 'Bearer ' + token } : {} }), env);
  const mark = { world: 'minecraft_overworld', x: 10, z: -20, name: 'Дом', note: '', cat: 'home', color: '#58a6ff', icon: '🏠', spawn: true };
  const all = async () => ((await (await req('GET', '/api/marks')).json()) as any).marks;
  assert.equal((await req('POST', '/api/marks', mark)).status, 403);
  assert.equal((await req('POST', '/api/marks', mark, `${Date.now() + 9999}.forged`)).status, 403);
  assert.equal((await req('POST', '/api/login', { password: 'no' })).status, 403);
  const { token }: any = await (await req('POST', '/api/login', { password: 'secret-pass' })).json();
  const { id }: any = await (await req('POST', '/api/marks', mark, token)).json();
  await req('POST', '/api/marks', { ...mark, name: 'Новый спавн' }, token);
  assert.equal((await all()).filter((m: any) => m.spawn).length, 1);
  assert.equal((await req('PUT', '/api/marks/' + id, { ...mark, x: 99 }, token)).status, 200);
  assert.equal((await all()).find((m: any) => m.id === id).x, 99);
  assert.equal((await req('POST', '/api/marks', { ...mark, color: 'red' }, token)).status, 400);
  assert.equal((await req('DELETE', '/api/marks/' + id, undefined, token)).status, 200);
  assert.equal((await all()).length, 1);
  for (let i = 0; i < 8; i++) await req('POST', '/api/login', { password: 'no' });
  assert.equal((await req('POST', '/api/login', { password: 'secret-pass' })).status, 429);
});
