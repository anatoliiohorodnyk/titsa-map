// Забирає з сайту TITSA хвилини до прибуття для ліній карти. Нічого не зберігає, крім кешу на кілька секунд.
import { LINES, ETA_URL, CACHE_MS, MAX_STOPS } from '../site/config.js';

const cache = new Map();   // зупинка → {at, promise}

async function fetchStop(id) {
  const r = await fetch(ETA_URL + id, { signal: AbortSignal.timeout(10_000), headers: { 'user-agent': 'titsa-map/0.1' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = JSON.parse(await r.text());
  if (!j.success) throw new Error('success=false');
  const lines = (j.lineas || []).map(l => ({ line: String(l.id), eta: Number(l.tiempo), dest: String(l.destino) }));
  return { at: Date.now(), lines: lines.filter(l => LINES.includes(l.line) && Number.isFinite(l.eta)) };
}
async function getStop(id) {
  const c = cache.get(id);
  if (c && Date.now() - c.at < CACHE_MS) return c.value;
  try { const value = await fetchStop(id); cache.set(id, { at: value.at, value }); if (cache.size > 500) cache.clear(); return value; }
  catch (e) { return { error: e.message }; }
}

export default {
  async fetch(req, env = {}) {
    const url = new URL(req.url), origin = req.headers.get('origin');
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', vary: 'Origin' };
    if (origin && allowed.includes(origin)) headers['access-control-allow-origin'] = origin;
    const json = (status, o) => new Response(JSON.stringify(o), { status, headers });
    if (req.method !== 'GET') return json(405, { error: 'GET only' });
    if (url.pathname !== '/eta') return json(404, { error: 'not found' });
    const ids = [...new Set((url.searchParams.get('stops') || '').split(','))];
    if (ids.length > MAX_STOPS || !ids.every(i => /^\d{1,5}$/.test(i))) return json(400, { error: 'stops: до ' + MAX_STOPS + ' номерів через кому' });
    const stops = {}, queue = [...ids];
    await Promise.all(Array.from({ length: 4 }, async () => { for (let id; (id = queue.shift());) stops[id] = await getStop(id); }));
    const failed = Object.values(stops).filter(s => s.error);
    // Якщо не відповіла більшість зупинок, живих даних зараз немає: сторінка покаже розклад.
    if (failed.length > ids.length / 2) return json(502, { error: 'TITSA: ' + failed[0].error });
    return json(200, { now: Date.now(), stops });
  },
};
