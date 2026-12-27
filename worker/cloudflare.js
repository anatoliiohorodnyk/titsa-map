// Точка входу для Cloudflare Workers.
import { connect } from 'cloudflare:sockets';
import { makeWorker } from './index.js';
import { getAll } from './titsa-client.js';

const open = async host => { const s = connect({ hostname: host, port: 443 }, { secureTransport: 'off', allowHalfOpen: false }); await s.opened; return s; };
export default makeWorker(async urls => {
  const n = Math.min(4, Math.ceil(urls.length / 4)), out = [];   // до 4 з'єднань, у кожному запити по черзі
  await Promise.all(Array.from({ length: n }, async (_, k) => {
    const idx = urls.map((_, i) => i).filter(i => i % n === k), list = idx.map(i => new URL(urls[i]));
    let res;
    try { res = await getAll(open, list[0].hostname, list.map(u => u.pathname + u.search)); }
    catch (e) { res = list.map(() => ({ error: e.message })); }
    idx.forEach((i, j) => { out[i] = res[j]; });
  }));
  return out;
});
