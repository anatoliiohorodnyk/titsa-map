import { DIRS, LINES, POLL_MS, MAX_STOPS } from './config.js';
import { Tracker, canary, tripsFor, mainPattern, sampleStops, view } from './tracker.js';

const $ = s => document.querySelector(s), L = window.L;
const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* приватний режим */ } } };
const color = l => getComputedStyle(document.documentElement).getPropertyValue('--l' + l).trim();
const hhmm = m => { const t = ((Math.round(m) % 1440) + 1440) % 1440; return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

let data, api = null, routes, dir = store.get('dir', 'out'), stops = store.get('stops', {}), state = null, at = 0;
const tracker = new Tracker();
let day = null, trips = [], skew = 0, lastOk = 0, lastTry = 0, polling = false, problem = null;
const map = L.map('map', { zoomControl: false, zoomSnap: .25 });
map.attributionControl.setPrefix('');
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap · дані TITSA' }).addTo(map);
const lines = L.layerGroup().addTo(map), busLayer = L.layerGroup().addTo(map), buses = new Map();

const sel = (d = dir) => ({ board: stops[d]?.board || DIRS[d].board, alight: stops[d]?.alight || DIRS[d].alight });
const stopName = id => { for (const p of Object.values(routes.patterns)) { const s = p.stops.find(s => s.id === id); if (s) return s.name; } return id; };
const nice = s => s.toLocaleLowerCase('es').replace(/(^|[\s\-.])(\p{L})/gu, (m, a, b) => a + b.toLocaleUpperCase('es'));

// Хвилини за профілем → точка на лінії маршруту
function locate(p, x) {
  const s = p.stops; let i = 0; while (i < s.length - 2 && s[i + 1].t < x) i++;
  const f = Math.max(0, Math.min(1, (x - s[i].t) / (s[i + 1].t - s[i].t || 1))), d = s[i].d + f * (s[i + 1].d - s[i].d), g = p.shape;
  if (g.length < 2) return [s[i].lat + f * (s[i + 1].lat - s[i].lat), s[i].lon + f * (s[i + 1].lon - s[i].lon)];
  let j = 0; while (j < g.length - 2 && g[j + 1][2] < d) j++;
  const h = Math.max(0, Math.min(1, (d - g[j][2]) / (g[j + 1][2] - g[j][2] || 1)));
  return [g[j][0] + h * (g[j + 1][0] - g[j][0]), g[j][1] + h * (g[j + 1][1] - g[j][1])];
}

function drawRoute() {
  lines.clearLayers(); const { board, alight } = sel(), seen = new Set();
  for (const id of routes.main[dir]) {
    const p = routes.patterns[id];
    L.polyline(p.shape.map(q => [q[0], q[1]]), { color: color(p.line), weight: p.line === '473' ? 6 : 3, opacity: .8 }).addTo(lines);
    for (const s of p.stops) {
      if (seen.has(s.id)) continue; seen.add(s.id);
      const mine = s.id === board || s.id === alight;
      const m = L.circleMarker([s.lat, s.lon], { radius: mine ? 8 : 2.5, color: mine ? '#14272b' : '#51666b', weight: mine ? 4 : 1, fillColor: '#fff', fillOpacity: 1 }).addTo(lines);
      const box = el('div'); box.append(el('b', '', nice(s.name)), el('div', '', 'Зупинка ' + s.id));
      for (const [k, t] of [['board', 'Сідаю тут'], ['alight', 'Виходжу тут']]) {
        const b = el('button', '', t); b.onclick = () => { map.closePopup(); choose(k, s.id); }; box.append(b);
      }
      m.bindPopup(box); if (mine) m.bringToFront();
    }
  }
}
// Зупинки напрямку за порядком руху, з обох ліній
function stopList(d) {
  const [a, ...rest] = routes.main[d].map(id => routes.patterns[id].stops).sort((x, y) => y.length - x.length), out = [...(a || [])];
  for (const r of rest) r.forEach((s, i) => { if (!out.some(o => o.id === s.id)) { const prev = out.findIndex(o => o.id === r[i - 1]?.id); out.splice(prev + 1, 0, s); } });
  return out;
}
function choose(k, id) {
  stops[dir] = { ...stops[dir], [k]: id };
  // Та сама зупинка для дороги назад: зазвичай вона з такою ж назвою через дорогу.
  const other = dir === 'out' ? 'home' : 'out', name = stopName(id), twin = stopList(other).find(s => s.id === id) || stopList(other).find(s => s.name === name);
  if (twin) stops[other] = { ...stops[other], [k === 'board' ? 'alight' : 'board']: twin.id };
  store.set('stops', stops); drawDirs(); drawTrip(); drawRoute(); fit(); refresh(); poll(true);
}
function drawTrip() {
  const list = stopList(dir), { board, alight } = sel(), bi = list.findIndex(s => s.id === board);
  for (const [k, v, opts] of [['board', board, list.slice(0, -1)], ['alight', alight, list.slice(bi + 1)]]) {
    const box = $('#' + k); box.replaceChildren(...opts.map(s => new Option(nice(s.name), s.id, false, s.id === v))); box.onchange = () => choose(k, box.value);
    if (!opts.some(s => s.id === v)) box.selectedIndex = -1;
  }
}
function fit() {
  // Уся поїздка плюс Los Gigantes, де автобуси розвертаються.
  const { board, alight } = sel(), all = routes.main[dir].flatMap(id => routes.patterns[id].stops);
  const pts = [board, alight, '7228'].map(id => all.find(s => s.id === id)).filter(Boolean);
  map.invalidateSize(); if (pts.length) map.fitBounds(pts.map(s => [s.lat, s.lon]), { padding: [26, 26], animate: false });
}

const label = b => (b.dir === 'out' ? '↓' : '↑') + b.line;
function drawBuses() {
  if (!state) return;
  const dt = (Date.now() - at) / 60000, live = new Set();
  for (const b of state.buses) {
    const p = routes.patterns[b.pattern]; live.add(b.key);
    let m = buses.get(b.key); const want = Math.min(b.x + dt, p.stops.at(-1).t);
    const cls = `bus l${b.line} ${b.status}${b.dir === dir ? '' : ' other'}`;
    if (!m) { m = { x: want, mk: L.marker([0, 0], { icon: L.divIcon({ className: cls, html: label(b) }) }) }; m.mk.setLatLng(locate(p, want)).addTo(busLayer).bindPopup(''); buses.set(b.key, m); }
    m.x += Math.abs(want - m.x) > 6 ? want - m.x : (want - m.x) * .12;   // плавно, без стрибків
    m.mk.setLatLng(locate(p, m.x)).setZIndexOffset(b.dir === dir ? 1000 : 0);
    if (m.cls !== cls) { m.cls = cls; m.mk.setIcon(L.divIcon({ className: cls, html: label(b) })); }
    const next = p.stops.find(s => s.t > m.x) || p.stops.at(-1);
    const st = b.status === 'live' ? 'Наживо' : b.status === 'lost' ? `Сигнал зник ${b.age} хв тому, позиція приблизна` : 'Наживо не видно, позиція за розкладом';
    const box = el('div'); box.append(el('b', '', `${b.line} → ${nice(p.stops.at(-1).name)}`), el('div', '', 'Далі: ' + nice(next.name)), el('div', '', st));
    const sig = box.textContent; if (m.sig !== sig) { m.sig = sig; m.mk.setPopupContent(box); }
  }
  for (const [k, m] of buses) if (!live.has(k)) { busLayer.removeLayer(m.mk); buses.delete(k); }
}

function describe(a) {
  if (a.incoming && (a.incoming.delay >= 5 || a.delay >= 3)) return [`Ще їде до Los Gigantes, +${a.incoming.delay} хв. Там буде о ${hhmm(a.incoming.arrives)}`, 'late'];
  if (a.status === 'at-start') return ['За розкладом, ще не виїхав', ''];
  if (a.status === 'plan') return ['За розкладом, наживо не видно', ''];
  const late = a.delay >= 2 ? `запізнюється на ${a.delay} хв` : a.delay <= -2 ? `раніше на ${-a.delay} хв` : 'вчасно';
  return a.status === 'lost' ? [`Сигнал зник ${a.age} хв тому, ${late}`, 'late'] : [`Наживо, ${late}`, a.delay >= 2 ? 'late' : 'ok'];
}
function drawList() {
  if (!state) return;
  const now = state.now + (Date.now() - at) / 60000, box = $('#list');
  const rows = state.arrivals.filter(a => a.eta > now - .7), out = [];
  const best = rows.slice(0, 4).reduce((m, a) => (!m || a.arrive < m.arrive - 1 ? a : m), null);
  rows.slice(0, 5).forEach((a, i) => {
    const r = el('div', 'row' + (i ? '' : ' first') + (['at-start', 'plan'].includes(a.status) ? ' soft' : '')), left = Math.max(0, Math.floor(a.eta - now)), [text, cls] = describe(a);
    const mid = el('div'); mid.append(el('div', 'times', `${hhmm(a.eta)} → ${hhmm(a.arrive)}`), el('div', 'sub ' + cls, text));
    if (i && best === a) mid.append(el('div', 'sub ok', 'Довезе раніше за попередній'));
    const min = el('div', 'min'); if (!left) min.append(el('span', 'now', 'зараз')); else if (left < 60) min.append(String(left), el('small', '', ' хв')); else min.append(`${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`, el('small', '', ' год'));
    r.append(el('div', 'badge l' + a.line, a.line), mid, min); out.push(r);
  });
  if (!rows.length) out.push(el('p', '', 'Найближчі 4 години автобусів немає.'));
  box.replaceChildren(...out);
}
// Стан рахується тут, у телефоні: із розкладу і останніх хвилин від TITSA.
function clock() {
  const c = canary(Date.now() + skew);
  if (c.date !== day) {
    trips = tripsFor(data, c.date); if (day) tracker.tracks.clear(); day = c.date;
    routes = { patterns: data.patterns, main: Object.fromEntries(Object.keys(DIRS).map(d => [d, LINES.map(l => mainPattern(data, trips, l, d, c.min)?.id).filter(Boolean)])) };
  }
  return c.min;
}
function refresh() {
  const now = clock();
  state = view({ data, trips, tracker, dir, ...sel(), now }); at = Date.now();
  $('#foot').textContent = !api ? 'Живі дані ще не під’єднані. Показую розклад.'
    : problem ? problem + ' Показую розклад і останній прогноз.'
    : !lastOk ? 'Шукаю автобуси…' : 'Позиції обчислені з хвилин до зупинок TITSA, це не GPS.';
  drawList(); drawBuses();
}
async function poll(force) {
  if (!api || polling || document.hidden || (!force && Date.now() - lastTry < POLL_MS)) return;
  polling = true; lastTry = Date.now();
  try {
    const now0 = clock(), want = new Set([sel().board]), pats = [];
    for (const d of [dir, dir === 'out' ? 'home' : 'out']) for (const line of LINES) {
      const p = mainPattern(data, trips, line, d, now0); if (!p) continue;
      pats.push({ line, d, p });
      for (const id of sampleStops(p, d === dir ? DIRS[d].sampleEvery : 6)) want.add(id);   // зустрічний напрямок рідше
    }
    const r = await fetch(`${api}/eta?stops=${[...want].slice(0, MAX_STOPS)}`, { signal: AbortSignal.timeout(30000) }), j = await r.json();
    if (!r.ok) { problem = 'TITSA зараз не віддає живих даних.'; return; }
    skew = Math.abs(j.now - Date.now()) > 20000 ? j.now - Date.now() : 0;   // годинник телефона може бути неточним
    const now = clock();
    for (const { line, d, p } of pats) {
      const obs = Object.entries(j.stops).flatMap(([stop, s]) => (s.lines || []).filter(l => l.line === line && DIRS[d].match.test(l.dest)).map(l => ({ stop, eta: l.eta, at: now - (j.now - s.at) / 60000 })));
      tracker.update({ trips, pattern: p, line, dir: d, now, obs });
    }
    lastOk = Date.now(); problem = null;
  } catch { problem = 'Немає зв’язку із сервером живих даних.'; }
  finally { polling = false; refresh(); }
}
function drawDirs() {
  $('#dirs').replaceChildren(...Object.keys(DIRS).map(k => {
    const b = el('button', '', 'До ' + nice(stopName(sel(k).alight)).replace(/^Estación /, '')); b.setAttribute('aria-pressed', k === dir);
    b.onclick = () => { if (dir === k) return; dir = k; store.set('dir', dir); for (const m of buses.values()) busLayer.removeLayer(m.mk); buses.clear(); drawDirs(); drawTrip(); drawRoute(); refresh(); fit(); poll(true); };
    return b;
  }));
}
async function start() {
  try {
    const [g, a] = await Promise.all(['data/gtfs.json', 'data/api.json'].map(async f => { const r = await fetch(f); if (!r.ok) throw new Error(f); return r.json(); }));
    data = g; api = a.url;
  } catch { $('#foot').textContent = 'Не вдалося завантажити розклад. Пробую ще раз…'; return setTimeout(start, 5000); }
  if (!Object.hasOwn(DIRS, dir)) dir = 'out';
  clock(); drawDirs(); drawTrip(); drawRoute(); refresh(); fit(); await poll(true);
  setInterval(() => poll(), 5000); setInterval(() => { if (!document.hidden) { drawBuses(); drawList(); } }, 1000); setInterval(() => { if (!document.hidden) refresh(); }, 10000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { refresh(); poll(); } });
}
start();
