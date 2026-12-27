import test from 'node:test'; import assert from 'node:assert/strict';
import { makeWorker } from '../worker/index.js';
import { viaFetch } from '../worker/via-fetch.js';
const worker = makeWorker(viaFetch);
const get = (q, h = {}) => worker.fetch(new Request('https://w/eta?stops=' + q, { headers: h }), { ALLOWED_ORIGINS: 'https://ok.example' });
const reply = o => async () => new Response(JSON.stringify(o));
test('фільтрує лінії, кешує, дозволяє лише свою сторінку', async t => {
  let n = 0; t.mock.method(globalThis, 'fetch', async () => { n++; return new Response(JSON.stringify({ success: true, lineas: [{ id: '473', tiempo: '4', destino: 'X' }, { id: '14', tiempo: '1', destino: 'Y' }] })); });
  const r = await get('101', { origin: 'https://ok.example' }), j = await r.json();
  assert.deepEqual(j.stops['101'].lines, [{ line: '473', eta: 4, dest: 'X' }]); assert.equal(r.headers.get('access-control-allow-origin'), 'https://ok.example');
  assert.equal((await get('101', { origin: 'https://bad.example' })).headers.get('access-control-allow-origin'), null); assert.equal(n, 1);
});
test('відкидає чужі запити', async () => {
  for (const q of ['', 'abc', '1,../x', Array.from({ length: 41 }, (_, i) => i + 1).join()]) assert.equal((await get(q)).status, 400);
});
test('збій TITSA дає 502', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('blocked', { status: 403 })); assert.equal((await get('201,202')).status, 502);
  t.mock.method(globalThis, 'fetch', reply({ success: false })); assert.equal((await get('203')).status, 502);
});
