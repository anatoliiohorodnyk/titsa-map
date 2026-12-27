import test from 'node:test'; import assert from 'node:assert/strict';
import { Tracker, cluster, view, tripsFor, canary } from '../site/tracker.js';
const ids = ['7228', 'a', 'mid', 'b', 'c', 'd', '7142'], T = [0, 4, 8, 15, 25, 40, 50];
const mk = (id, dir, s) => ({ id, line: '473', dir, stops: s.map((x, i) => ({ id: x, name: x, lat: 0, lon: 0, t: T[i], d: i })), shape: [] });
const out = mk('o', 'out', ids), home = mk('h', 'home', [...ids].reverse());
const trip = (id, dir, t0) => ({ id, line: '473', dir, service: 's', pattern: dir === 'out' ? 'o' : 'h', times: T.map(x => x + t0) });
const data = { dates: { 20261228: ['s'] }, patterns: { o: out, h: home }, trips: [trip('1', 'out', 600), trip('2', 'out', 630), trip('9', 'home', 575)] };
const trips = tripsFor(data, '20261228');
// Найближчий автобус для кожної зупинки, як віддає TITSA. starts: фактичні виїзди.
const sim = (p, starts, now) => p.stops.slice(0, -1).flatMap(s => { const e = starts.map(x => x + s.t - now).filter(x => x >= 0); return e.length ? [{ stop: s.id, at: now, eta: Math.floor(Math.min(...e)) }] : []; });
const up = (tr, now, starts, dir = 'out') => tr.update({ trips, pattern: dir === 'out' ? out : home, line: '473', dir, now, obs: sim(dir === 'out' ? out : home, starts, now) });
const v = (tr, now) => view({ data, trips, tracker: tr, dir: 'out', board: 'mid', alight: '7142', now });

test('два автобуси на маршруті розділяються', () => {
  const c = cluster(out, sim(out, [603, 634], 638));
  assert.equal(c.length, 2); assert.ok(Math.abs(c[1].start - 603) <= 1.1); assert.ok(Math.abs(c[0].start - 634) <= 1.1);
});
test('запізнення і час прибуття', () => {
  const tr = new Tracker(); up(tr, 607, [605, 630]); const r = v(tr, 607).arrivals[0];
  assert.equal(r.status, 'live'); assert.ok(Math.abs(r.eta - 613) <= 1.1, String(r.eta)); assert.ok(Math.abs(r.delay - 5) <= 1); assert.ok(Math.abs(r.arrive - 655) <= 1.1);
});
test('зниклий автобус лишається і їде далі, потім стає «за розкладом»', () => {
  const tr = new Tracker(); up(tr, 606, [605, 630]); up(tr, 609, [630]);
  let r = v(tr, 609).arrivals[0]; assert.equal(r.status, 'lost'); assert.ok(Math.abs(r.eta - 613) <= 1.2);
  assert.equal(v(tr, 609).buses.find(b => b.dir === 'out').status, 'lost');
  up(tr, 611, [605, 630]); assert.equal(v(tr, 611).arrivals[0].status, 'live');
  up(tr, 625, [630]); assert.equal(v(tr, 625).buses.find(b => b.dir === 'out').status, 'plan');
});
test('запізнення зустрічного переноситься на виїзд після розвороту', () => {
  const tr = new Tracker(); up(tr, 632 - 20, [575 + 14], 'home');   // мав прибути 625, буде ~639; виїзд за розкладом 630
  const r = v(tr, 612).arrivals.find(a => a.key.startsWith('2@'));
  // рейс 1 (600) міг узяти цю машину лише якщо вона прибула до нього, тож пара саме з рейсом 2
  assert.ok(r.incoming); assert.ok(Math.abs(r.delay - 11) <= 2, String(r.delay));
});
test('автобус, що пройшов нашу зупинку, зникає зі списку', () => {
  const tr = new Tracker(); up(tr, 615, [600, 630]); assert.ok(!v(tr, 615).arrivals.some(a => a.key.startsWith('1@')));
});
test('нічні рейси і часовий пояс', () => {
  const d = { ...data, trips: [trip('n', 'out', 1525)] };
  assert.equal(tripsFor(d, '20261229')[0].times[0], 85);
  assert.deepEqual(canary(Date.UTC(2026, 6, 1, 23, 30)), { date: '20260702', min: 30 });
});
