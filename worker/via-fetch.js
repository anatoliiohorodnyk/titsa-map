// Для локального запуску і тестів у Node.
export async function viaFetch(urls) {
  const out = [], queue = urls.map((u, i) => [u, i]);
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let q; (q = queue.shift());) {
      try { const r = await fetch(q[0], { signal: AbortSignal.timeout(10_000), headers: { 'user-agent': 'titsa-map/0.1' } }); out[q[1]] = { status: r.status, body: await r.text() }; }
      catch (e) { out[q[1]] = { error: e.message }; }
    }
  }));
  return out;
}
