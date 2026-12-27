// Забирає з сайту TITSA хвилини до прибуття для ліній карти. Нічого не зберігає, крім кешу на кілька секунд.
import { LINES, ETA_URL, CACHE_MS, MAX_STOPS } from '../site/config.js';

const cache = new Map();   // зупинка → {at, lines}

function parse(body) {
  const j = JSON.parse(body);
  if (!j.success) throw new Error('success=false');
  const lines = (j.lineas || []).map(l => ({ line: String(l.id), eta: Number(l.tiempo), dest: String(l.destino) }));
  return { at: Date.now(), lines: lines.filter(l => LINES.includes(l.line) && Number.isFinite(l.eta)) };
}

// getMany(urls) → [{status, body} | {error}]: у Workers це власний HTTPS-клієнт, локально звичайний fetch.
export const makeWorker = getMany => ({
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
    const stops = {}, need = [];
    for (const id of ids) { const c = cache.get(id); if (c && Date.now() - c.at < CACHE_MS) stops[id] = c; else need.push(id); }
    if (cache.size > 500) cache.clear();
    const got = need.length ? await getMany(need.map(id => ETA_URL + id)) : [];
    need.forEach((id, i) => {
      try {
        if (got[i].error) throw new Error(got[i].error);
        if (got[i].status !== 200) throw new Error('HTTP ' + got[i].status);
        cache.set(id, stops[id] = parse(got[i].body));
      } catch (e) { stops[id] = { error: e.message }; }
    });
    const failed = Object.values(stops).filter(s => s.error);
    // Якщо не відповіла більшість зупинок, живих даних зараз немає: сторінка покаже розклад.
    if (failed.length > ids.length / 2) return json(502, { error: 'TITSA: ' + failed[0].error });
    return json(200, { now: Date.now(), stops });
  },
});
