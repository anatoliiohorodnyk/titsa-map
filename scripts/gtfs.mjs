// Завантажує GTFS TITSA і лишає тільки потрібні лінії. Без залежностей.
import { inflateRawSync } from 'node:zlib';
import { LINES, GTFS_URL, STATION, TERMINUS } from '../site/config.js';

function unzip(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('GTFS: не zip-файл');
  const files = {};
  let p = buf.readUInt32LE(e + 16);
  for (let n = buf.readUInt16LE(e + 10); n > 0; n--) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
    const nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42), name = buf.toString('utf8', p + 46, p + 46 + nl);
    files[name] = () => {
      const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
      const raw = buf.subarray(start, start + size);
      return method === 0 ? raw : inflateRawSync(raw);
    };
    p += 46 + nl + xl + cl;
  }
  return files;
}

function splitCsv(line) {
  if (!line.includes('"')) return line.split(',');
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += c; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur); return out;
}

function* rows(buf) {
  let pos = 0, head = null;
  while (pos < buf.length) {
    let nl = buf.indexOf(10, pos); if (nl < 0) nl = buf.length;
    const line = buf.toString('utf8', pos, nl).replace(/^\uFEFF/, '').replace(/\r$/, '');
    pos = nl + 1;
    if (!line) continue;
    const c = splitCsv(line);
    if (!head) { head = c; continue; }
    const o = {}; head.forEach((h, i) => { o[h] = c[i]; }); yield o;
  }
}

const mins = t => { const [h, m, s] = t.split(':').map(Number); return h * 60 + m + (s || 0) / 60; };
const median = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

const R = Math.PI / 180;
// Проєкція зупинки на лінію маршруту, лише вперед від попередньої зупинки.
function project(shape, lat, lon, from) {
  const k = Math.cos(lat * R); let best = null;
  for (let i = from; i < shape.length - 1; i++) {
    const [aLat, aLon, aD] = shape[i], [bLat, bLon, bD] = shape[i + 1];
    const dx = (bLon - aLon) * k, dy = bLat - aLat, px = (lon - aLon) * k, py = lat - aLat;
    const l2 = dx * dx + dy * dy, f = l2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / l2)) : 0;
    const m = Math.hypot(px - f * dx, py - f * dy) * 111320;
    if (!best || m < best.m) best = { m, i, d: aD + f * (bD - aD) };
    // Перший добрий мінімум: далі маршрут може ще раз пройти поруч.
    else if (best.m < 40 && aD - best.d > 400) break;
  }
  return best;
}

export function build(files) {
  const need = n => { if (!files[n]) throw new Error('GTFS: немає ' + n); return files[n](); };
  const route = {}; for (const r of rows(need('routes.txt'))) if (LINES.includes(r.route_short_name)) route[r.route_id] = r.route_short_name;
  const trips = {}; for (const r of rows(need('trips.txt'))) if (route[r.route_id]) trips[r.trip_id] = { line: route[r.route_id], service: r.service_id, shape: r.shape_id, st: [] };
  const services = new Set(Object.values(trips).map(t => t.service)), dates = {};
  for (const r of rows(need('calendar_dates.txt'))) if (r.exception_type === '1' && services.has(r.service_id)) (dates[r.date] ??= []).push(r.service_id);
  for (const r of rows(need('stop_times.txt'))) { const t = trips[r.trip_id]; if (t) t.st.push([+r.stop_sequence, r.stop_id, mins(r.arrival_time)]); }
  const stopInfo = {}; for (const r of rows(need('stops.txt'))) stopInfo[r.stop_id] = r;
  const wanted = new Set(Object.values(trips).map(t => t.shape)), shapes = {};
  for (const r of rows(need('shapes.txt'))) if (wanted.has(r.shape_id)) (shapes[r.shape_id] ??= []).push([+r.shape_pt_sequence, +r.shape_pt_lat, +r.shape_pt_lon, +r.shape_dist_traveled]);

  const patterns = {}, outTrips = [];
  for (const [id, t] of Object.entries(trips)) {
    if (!t.st.length) continue;
    t.st.sort((a, b) => a[0] - b[0]);
    const dir = t.st[0][1] === TERMINUS ? 'out' : 'home';
    // Туди показуємо маршрут до Estación Costa Adeje, далі він нам не потрібен.
    const cut = dir === 'out' ? t.st.findIndex(s => s[1] === STATION) : -1;
    const st = cut >= 0 ? t.st.slice(0, cut + 1) : t.st;
    const key = [t.line, dir, t.shape, st.map(s => s[1]).join('.')].join('|');
    const p = patterns[key] ??= { id: 'p' + Object.keys(patterns).length, line: t.line, dir, shape: t.shape, ids: st.map(s => s[1]), all: [] };
    p.all.push(st.map(s => s[2] - st[0][2]));
    outTrips.push({ id, line: t.line, dir, service: t.service, pattern: p.id, times: st.map(s => +s[2].toFixed(2)) });
  }
  const pats = {};
  for (const p of Object.values(patterns)) {
    const shape = (shapes[p.shape] || []).sort((a, b) => a[0] - b[0]).map(s => s.slice(1));
    let from = 0, last = -1, lastD = 0;
    const stops = p.ids.map((id, i) => {
      const s = stopInfo[id], lat = +s.stop_lat, lon = +s.stop_lon;
      const pr = shape.length > 1 ? project(shape, lat, lon, from) : null;
      if (pr) { from = pr.i; lastD = Math.max(lastD, pr.d); }
      last = Math.max(last + 0.05, median(p.all.map(a => a[i])));   // хвилини від початку, строго зростають
      return { id, name: s.stop_name.replace(/\s*\(T\)\s*$/, '').trim(), lat, lon, t: +last.toFixed(2), d: +lastD.toFixed(0) };
    });
    const end = stops.at(-1).d;
    pats[p.id] = { id: p.id, line: p.line, dir: p.dir, stops, shape: shape.filter(s => s[2] <= end + 1).map(([a, b, d]) => [+a.toFixed(5), +b.toFixed(5), Math.round(d)]) };
  }
  return { builtAt: Date.now(), dates, patterns: pats, trips: outTrips };
}

export async function download() {
  const r = await fetch(GTFS_URL, { signal: AbortSignal.timeout(120_000), headers: { 'user-agent': 'titsa-map/0.1' } });
  if (!r.ok) throw new Error('GTFS: HTTP ' + r.status);
  return build(unzip(Buffer.from(await r.arrayBuffer())));
}
