// Чиста логіка: з «хвилин до зупинки» обчислює, де автобус. Час усюди в хвилинах від півночі (Canarias).
import { LOST_MAX_MIN } from './config.js';

const TZ = new Intl.DateTimeFormat('en-GB', { timeZone: 'Atlantic/Canary', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
export function canary(ms) {
  const p = Object.fromEntries(TZ.formatToParts(ms).map(x => [x.type, x.value]));
  return { date: p.year + p.month + p.day, min: +p.hour * 60 + +p.minute + +p.second / 60 };
}
const shiftDate = (d, n) => new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6) + n)).toISOString().slice(0, 10).replaceAll('-', '');

// Рейси на сьогодні, вчорашні нічні (25:25 = 01:25) і завтрашні ранкові.
export function tripsFor(data, date) {
  const out = [];
  for (const [n, off] of [[-1, -1440], [0, 0], [1, 1440]]) {
    const sv = new Set(data.dates[shiftDate(date, n)] || []);
    for (const t of data.trips) if (sv.has(t.service)) {
      const times = off ? t.times.map(x => x + off) : t.times;
      if (times.at(-1) > -120 && times[0] < 1440 + 600) out.push({ ...t, key: t.id + '@' + n, times });
    }
  }
  return out.sort((a, b) => a.times[0] - b.times[0]);
}

// Основний варіант маршруту на зараз: той, яким їде найближчий за часом рейс.
export function mainPattern(data, trips, line, dir, now) {
  let best = null;
  for (const t of trips) if (t.line === line && t.dir === dir) {
    const gap = now < t.times[0] ? t.times[0] - now : Math.max(0, now - t.times.at(-1));
    const score = gap - data.patterns[t.pattern].stops.length / 100;
    if (!best || score < best.score) best = { score, id: t.pattern };
  }
  return best && data.patterns[best.id];
}

// Які зупинки опитувати: кожна n-на, плюс наша, плюс передостання (на останній прибуття API не показує).
export function sampleStops(pattern, every, extra = []) {
  const n = pattern.stops.length, set = new Set();
  pattern.stops.forEach((s, i) => { if ((i % every === 1 && i < n - 1) || i === n - 2 || extra.includes(s.id)) set.add(s.id); });
  return [...set];
}

// obs: [{stop, eta, at}] для однієї лінії й напрямку → групи спостережень одного автобуса.
// start = «віртуальний час виїзду»: у автобуса, що їде за профілем, він однаковий для всіх зупинок попереду.
export function cluster(pattern, obs) {
  const pts = [];
  for (const o of obs) {
    const i = pattern.stops.findIndex(s => s.id === o.stop);
    if (i >= 0) pts.push({ i, stop: o.stop, eta: o.eta, at: o.at, arr: o.at + o.eta, start: o.at + o.eta - pattern.stops[i].t });
  }
  pts.sort((a, b) => a.i - b.i);
  const groups = [];
  for (const p of pts) {
    const g = groups.at(-1);
    // Кожен попередній автобус уздовж маршруту виїхав помітно раніше: стрибок start означає іншу машину.
    if (g && Math.abs(p.start - g.at(-1).start) < 7) g.push(p); else groups.push([p]);
  }
  return groups.map(g => {
    const near = g.reduce((a, b) => (b.eta < a.eta ? b : a));   // найближча зупинка дає найточнішу позицію
    return { start: near.start, near, arrivals: Object.fromEntries(g.map(p => [p.stop, p.arr])), at: near.at };
  });
}

export class Tracker {
  constructor() { this.tracks = new Map(); }   // ключ рейсу → {trip, start, seen, arrivals}

  // Оновлення після одного циклу опитування. okStops: зупинки, які справді відповіли.
  update({ trips, pattern, line, dir, obs, now }) {
    const mine = trips.filter(t => t.line === line && t.dir === dir);
    const used = new Set();
    for (const c of cluster(pattern, obs)) {
      const cand = mine.filter(t => !used.has(t.key)).map(t => {
        const tr = this.tracks.get(t.key), late = c.start - t.times[0];
        // Уже відомий автобус шукаємо біля його останнього стану, новий: у розкладі. Випередження рідше за запізнення.
        const cost = tr ? Math.abs(c.start - tr.start) - 3 : (late < 0 ? -late * 2 : late);
        return { t, cost };
      }).sort((a, b) => a.cost - b.cost)[0];
      if (!cand || cand.cost > 40) continue;
      const { t } = cand; used.add(t.key);
      const old = this.tracks.get(t.key);
      const start = old && now - old.seen < 3 ? old.start * 0.35 + c.start * 0.65 : c.start;
      this.tracks.set(t.key, { trip: t, line, dir, pattern: pattern.id, start, seen: now, arrivals: c.arrivals });
    }
    for (const [k, tr] of this.tracks) if (now - tr.seen > 90 || tr.seen - now > 720) this.tracks.delete(k);
  }

  // Стан рейсу: at-start (ще не виїхав), live, lost, done або plan (наживо не бачили).
  state(trip, pattern, now) {
    const tr = this.tracks.get(trip.key), len = pattern.stops.at(-1).t;
    if (!tr) return { status: now < trip.times[0] ? 'at-start' : now > trip.times.at(-1) ? 'done' : 'plan', x: now - trip.times[0], delay: 0 };
    const x = now - tr.start, delay = tr.start - trip.times[0], age = now - tr.seen;
    if (x < 0.3) return { status: 'at-start', x: 0, delay, tr };
    if (x > len - 1.5 && (x > len || age > 1.5)) return { status: 'done', x: len, delay, tr };
    if (age <= 2) return { status: 'live', x, delay, tr };
    return { status: age <= LOST_MAX_MIN ? 'lost' : 'plan', x, delay, age, tr };
  }
}

// Прибуття в Los Gigantes → наступний виїзд звідти тією ж лінією, у порядку черги. Це здогад: у GTFS цього зв'язку немає.
export function pairTurnarounds(trips) {
  const pair = new Map();
  for (const line of new Set(trips.map(t => t.line))) {
    const arr = trips.filter(t => t.line === line && t.dir === 'home').sort((a, b) => a.times.at(-1) - b.times.at(-1));
    const taken = new Set();
    for (const dep of trips.filter(t => t.line === line && t.dir === 'out')) {
      const a = arr.find(t => !taken.has(t.key) && dep.times[0] - t.times.at(-1) >= 1 && dep.times[0] - t.times.at(-1) <= 45);
      if (a) { taken.add(a.key); pair.set(dep.key, a); }
    }
  }
  return pair;
}

export function view({ data, trips, tracker, dir, board, alight, now }) {
  const pairs = dir === 'out' ? pairTurnarounds(trips) : new Map();
  const buses = [], arrivals = [];
  for (const t of trips) {
    const p = data.patterns[t.pattern];
    if (t.times[0] - now > 240 || now - t.times.at(-1) > 90) continue;
    const s = tracker.state(t, p, now);
    if (['live', 'lost', 'plan'].includes(s.status)) buses.push({ key: t.key, line: t.line, dir: t.dir, pattern: p.id, x: +s.x.toFixed(2), status: s.status, delay: Math.round(s.delay), age: s.age ? Math.round(s.age) : 0 });
    if (t.dir !== dir || s.status === 'done') continue;
    const bi = p.stops.findIndex(q => q.id === board), ai = p.stops.findIndex((q, i) => q.id === alight && i > bi);
    if (bi < 0 || ai < 0) continue;
    let extra = s.delay, status = s.status, incoming = null;
    if (status === 'at-start') {
      // Автобус ще не виїхав. Якщо він досі їде назустріч і запізнюється, виїде пізніше за розклад.
      const a = pairs.get(t.key);
      if (a) {
        const as = tracker.state(a, data.patterns[a.pattern], now);
        if (as.tr && ['live', 'lost'].includes(as.status)) {
          const back = a.times.at(-1) + as.delay, ready = back + 2;
          incoming = { delay: Math.round(as.delay), arrives: +back.toFixed(1), key: a.key };
          extra = Math.max(extra, ready - t.times[0], 0);
        }
      }
    }
    const direct = s.tr?.arrivals[board];
    const fresh = direct != null && now - s.tr.seen < 2 && !incoming;
    const eta = fresh ? direct : t.times[bi] + extra;
    if (eta < now - 0.7) continue;
    arrivals.push({ key: t.key, line: t.line, eta: +eta.toFixed(2), sched: t.times[bi], arrive: +(t.times[ai] + (eta - t.times[bi])).toFixed(2), delay: Math.round(eta - t.times[bi]), status, age: s.age ? Math.round(s.age) : 0, incoming, togo: s.status === 'at-start' ? null : +(p.stops[bi].t - s.x).toFixed(1) });
  }
  arrivals.sort((a, b) => a.eta - b.eta);
  return { dir, now, buses, arrivals: arrivals.slice(0, 6) };
}
