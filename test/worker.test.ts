import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
// @ts-expect-error plain JS worker
import worker, { mirror, record, prune, tick } from '../worker/worker.js';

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

const admin = async (env: any) => {
  const r = await worker.fetch(new Request('https://w/api/login', { method: 'POST', body: JSON.stringify({ password: 'long-admin-password' }) }), env);
  return 'Bearer ' + (await r.json()).token;
};
const send = (env: any, method: string, path: string, token: string, body?: object) =>
  worker.fetch(new Request('https://w' + path, { method, headers: { Authorization: token }, body: body && JSON.stringify(body) }), env);

test('markers: old table gets a height column, old pages keep it, old data survives', async () => {
  const env: any = make({ ADMIN_KEY: 'long-admin-password' });
  await env.DB.prepare('CREATE TABLE marks (id TEXT PRIMARY KEY, world TEXT NOT NULL, x INTEGER NOT NULL, z INTEGER NOT NULL, name TEXT NOT NULL, note TEXT NOT NULL, cat TEXT NOT NULL, color TEXT NOT NULL, icon TEXT NOT NULL, spawn INTEGER NOT NULL)').run();
  await env.DB.prepare("INSERT INTO marks VALUES ('00000000-0000-0000-0000-000000000001','minecraft_overworld',1,2,'Old','','home','#ffffff','x',0)").run();
  const list = async () => ((await (await call(env, '/api/marks')).json()) as any).marks;
  assert.equal((await list())[0].y, null);
  const token = await admin(env);
  const mark = { world: 'minecraft_overworld', x: 1, z: 2, name: 'Old', note: '', cat: 'home', color: '#ffffff', icon: 'x', spawn: 0 };
  const path = '/api/marks/00000000-0000-0000-0000-000000000001';
  assert.equal((await send(env, 'PUT', path, token, { ...mark, y: -12 })).status, 200);
  assert.equal((await list())[0].y, -12);
  assert.equal((await send(env, 'PUT', path, token, mark)).status, 200);
  assert.equal((await list())[0].y, -12, 'a page without y does not erase it');
  assert.equal((await send(env, 'PUT', path, token, { ...mark, y: null })).status, 200);
  assert.equal((await list())[0].y, null);
  assert.equal((await send(env, 'PUT', path, token, { ...mark, y: 'abc' })).status, 400);
});
test('history: off by default, admin only, aggregated, filtered, cleared and pruned', async () => {
  const env: any = make({ ADMIN_KEY: 'long-admin-password' });
  const p = { name: 'Tester', uuid: 'u1', world: 'minecraft_overworld', x: 10, y: 70, z: -3 };
  const t0 = Date.now() - 100000;
  assert.equal(await record(env, [p], t0), 0, 'off by default');
  assert.equal((await send(env, 'POST', '/api/history/config', '', { enabled: true, notified: true })).status, 403);
  const token = await admin(env);
  assert.equal((await send(env, 'POST', '/api/history/config', token, { enabled: true })).status, 400, 'players must be told');
  assert.equal((await send(env, 'POST', '/api/history/config', token, { enabled: true, notified: true })).status, 200);
  assert.equal(await record(env, [p], t0 + 1), 1);
  assert.equal(await record(env, [p], t0 + 5000), 0, 'at most one sample per 15 s');
  await record(env, [p], t0 + 20000);
  await record(env, [{ ...p, x: 100, y: 20 }], t0 + 40000);
  const get = async (q: string) => (await (await send(env, 'GET', '/api/history?world=minecraft_overworld&period=hour' + q, token)).json()) as any;
  const path = '/api/history?world=minecraft_overworld';
  assert.equal((await call(env, path)).status, 403);
  assert.equal((await send(env, 'GET', path, 'Bearer invalid')).status, 403);
  assert.equal((await call(env, '/api/history/status')).status, 200);
  const all = await get('');
  assert.equal(all.samples.length, 2); assert.equal(all.samples.find((s: any) => s.y === 68).n, 2);
  assert.equal((await get('&ymax=30')).samples.length, 1);
  assert.equal((await get('&player=nobody')).samples.length, 0);
  await prune(env, t0 + 8 * 86400000);
  assert.equal((await get('')).samples.length, 0);
  await record(env, [p], t0 + 60000);
  assert.equal((await send(env, 'DELETE', '/api/history', token)).status, 200);
  assert.equal((await get('')).samples.length, 0);
  assert.equal((await call(make({ HIDE_COORDS: 'true' }), '/api/history/status')).status, 200);
});
test('the minute job asks the server nothing while recording is off', async () => {
  const env: any = make(); hits = [];
  await tick(env, Date.UTC(2026, 0, 1, 10, 1));
  assert.equal(hits.length, 0);
});
test('tiles: browser revalidation and forgetting tiles of a replaced world', async () => {
  const env: any = make(), path = '/tiles/minecraft_overworld/3/0_0.png';
  const first = await call(env, path);
  const etag = first.headers.get('ETag')!;
  const again = await worker.fetch(new Request('https://w' + path, { headers: { 'If-None-Match': etag } }), env);
  assert.equal(again.status, 304);
  await env.DB.prepare('INSERT INTO tiles (k, body, etag, v, t) VALUES (?1, ?2, NULL, ?3, 0)').bind('/tiles/minecraft_overworld/3/9_9.png', png, '').run();
  assert.equal((await call(env, '/tiles/minecraft_overworld/3/9_9.png')).status, 204);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM tiles').first()).n, 1);
});

test('private map requires a session for every layer and both friends can update the same plan', async()=>{
  const env=make({ADMIN_KEY:'long-admin-password',PRIVATE_MAP:'true'});
  for(const path of ['/api/state','/api/marks','/api/plans','/api/history/status','/api/check','/api/changes','/tiles/minecraft_overworld/3/0_0.png'])
    assert.equal((await call(env,path)).status,401);
  const a=await admin(env), b=await admin(env);
  assert.equal((await send(env,'GET','/api/session',a)).status,200);
  assert.equal((await send(env,'GET','/api/session',a+'x')).status,401);
  const path='/api/plans';
  for(const [kind,n] of [['pin',1],['arrow',2],['area',3],['route',4]] as const){
    const obj={kind,world:'minecraft_overworld',points:Array.from({length:n},(_,i)=>[i-1,i*i]),color:'#ffaabb',note:'shared'};
    assert.equal((await send(env,'POST',path,a,{...obj,points:[]})).status,400);
    assert.equal((await send(env,'POST',path,a,obj)).status,200);
    const plan=((await (await send(env,'GET',path,b)).json()) as any).plans[0];
    assert.equal(plan.note,'shared');
    assert.equal((await send(env,'PUT',path,b,{...plan,note:'updated'})).status,200);
    assert.equal((await send(env,'DELETE',path,a,plan)).status,412);
    assert.equal((await send(env,'DELETE',path,b,{...plan,rev:2})).status,200);
  }
});
