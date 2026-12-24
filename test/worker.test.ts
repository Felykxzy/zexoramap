import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain JS worker
import worker from '../worker/worker.js';

let row: any = null;
const DB = { prepare: (sql: string) => { let args: any[] = []; const s = { bind: (...a: any[]) => ((args = a), s), run: async () => { if (sql.startsWith('INSERT')) row = { body: args[0], updated: args[1] }; }, first: async () => row }; return s; } };
const env = { DB, SERVER_SECRET: 'a-long-test-secret-123', VIEW_KEY: 'view' };
const call = (path: string, init: RequestInit = {}, e: object = env) => worker.fetch(new Request('https://x' + path, init), e);
const player = { name: '.Bedrock_Guy', uuid: '00000000-0000-0000-0009-000000000001', world: 'NETHER', x: 1, y: 2, z: 3, yaw: 90, skin: 'http://textures.minecraft.net/texture/abc123' };
const send = (players: unknown, secret = env.SERVER_SECRET) => call('/api/update', { method: 'POST', headers: { Authorization: 'Bearer ' + secret }, body: JSON.stringify({ players }) });
const view = async (e: object = env) => (await call('/api/players', { headers: { 'X-View-Key': 'view' } }, e)).json() as any;

test('rejects wrong or missing secrets and keys', async () => {
  assert.equal((await send([player], 'wrong')).status, 401);
  assert.equal((await call('/api/update', { method: 'POST', body: '{}' })).status, 401);
  assert.equal((await call('/api/players')).status, 401);
});
test('stores sanitised players', async () => {
  assert.equal((await send([player, { ...player, name: '<img onerror=1>' }, { ...player, x: 'no' }, { ...player, skin: 'https://evil.example/a', name: 'Java' }])).status, 200);
  const r = await view();
  assert.equal(r.online, true); assert.equal(r.players.length, 2);
  assert.equal(r.players[0].world, 'nether'); assert.match(r.players[0].skin, /^https:/);
  assert.equal(r.players[1].skin, undefined);
});
test('can hide coordinates', async () => {
  const r = await view({ ...env, HIDE_COORDS: 'true' });
  assert.equal(r.players[0].x, undefined); assert.equal(r.players[0].yaw, undefined);
});
test('a silent server counts as offline', async () => {
  row.updated -= 20000;
  assert.deepEqual(await view(), { online: false, players: [] });
});
test('limits size and bad json', async () => {
  const h = { Authorization: 'Bearer ' + env.SERVER_SECRET };
  assert.equal((await call('/api/update', { method: 'POST', headers: h, body: 'x'.repeat(70000) })).status, 413);
  assert.equal((await call('/api/update', { method: 'POST', headers: h, body: '{' })).status, 400);
});
