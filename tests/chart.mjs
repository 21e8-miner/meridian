// node tests/chart.mjs — where a drawn line is on the real Chart against where its alert reads it
// (web/js/chart.js, alerts.js, the bar axis in util.js), the linked crosshair, and two races in the
// app shell (web/js/app.js), which needs the same DOM stand-in. Synthetic data, no network.
import { check, done } from './fixture.mjs';

// ── a DOM small enough to run chart.js and app.js under node ──
const noop = () => {};
const ctx = new Proxy({}, { get: (t, k) => (k === 'measureText' ? () => ({ width: 10 }) : k in t ? t[k] : noop), set: (t, k, v) => { t[k] = v; return true; } });
class El {
  constructor(tag = 'div') {
    Object.assign(this, { tagName: tag.toUpperCase(), children: [], style: {}, dataset: {}, attrs: {}, className: '', textContent: '', hidden: false, nodeType: 1, clientWidth: 900, clientHeight: 500, parent: null, on: {} });
    const has = (c) => this.className.split(' ').includes(c), add = (c) => { if (!has(c)) this.className += ' ' + c; }, remove = (c) => { this.className = this.className.split(' ').filter((x) => x !== c).join(' '); };
    this.classList = { add, remove, contains: has, toggle: (c, on) => (on ? add(c) : remove(c)) };
  }
  append(...k) { for (const x of k) { if (x && typeof x === 'object') x.parent = this; this.children.push(x); } }
  appendChild(x) { this.append(x); return x; }
  get firstChild() { return this.children[0] || null; }
  removeChild(x) { this.children = this.children.filter((c) => c !== x); }
  remove() { if (this.parent) this.parent.removeChild(this); }
  addEventListener(ev, fn) { (this.on[ev] = this.on[ev] || []).push(fn); } removeEventListener() {}
  setAttribute(k, v) { this.attrs[k] = v; if (k.startsWith('data-')) this.dataset[k.slice(5)] = v; }
  getContext() { return ctx; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 900, bottom: 500, width: 900, height: 500 }; }
  querySelector() { return null; } querySelectorAll() { return []; } contains() { return false; } closest() { return null; }
  focus() {} blur() {} click() {} select() {}
}
const storage = {}, intervals = [], byId = new Map(), sent = [];
{
  const g = globalThis;
  g.document = { createElement: (t) => new El(t), createTextNode: (s) => ({ nodeType: 3, text: s }), getElementById: (id) => { if (!byId.has(id)) byId.set(id, new El('div')); return byId.get(id); },
    querySelector: () => null, querySelectorAll: () => [], addEventListener: noop, removeEventListener: noop, documentElement: new El('html'), body: new El('body'), hidden: false, activeElement: null, title: '' };
  g.localStorage = { getItem: (k) => (k in storage ? storage[k] : null), setItem: (k, v) => { storage[k] = String(v); }, removeItem: (k) => { delete storage[k]; }, key: (i) => Object.keys(storage)[i], get length() { return Object.keys(storage).length; } };
  g.window = g; g.addEventListener = noop; g.removeEventListener = noop;
  g.getComputedStyle = () => ({ getPropertyValue: () => '#123456' });
  g.ResizeObserver = class { observe() {} disconnect() {} };
  g.requestAnimationFrame = noop; g.devicePixelRatio = 1; g.innerWidth = 1200; g.innerHeight = 800;
  g.location = { hash: '', href: 'http://127.0.0.1/', hostname: '127.0.0.1', reload: noop };
  g.history = { replaceState: (a, b, hash) => { g.location.hash = hash; } };
  g.setInterval = (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; }; g.clearInterval = noop; // the test fires the app's beats itself
  // every message a socket is sent, so the test can see what the app follows
  g.WebSocket = class { constructor(url) { this.url = String(url); this.readyState = 1; setTimeout(() => this.onopen && this.onopen(), 0); } send(m) { sent.push(String(m)); } close() { this.readyState = 3; } addEventListener() {} };
  g.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) }); // replaced before the app is loaded
}
const until = async (cond, what) => { for (let k = 0; k < 2000; k++) { if (cond()) return true; await new Promise((ok) => setTimeout(ok, 1)); } check('waited for: ' + what, false); return false; };

const { Chart } = await import('../web/js/chart.js');
const alerts = await import('../web/js/alerts.js');
const { idxOfTime, timeOfIdx, barSpan, lineValue } = await import('../web/js/util.js');
const real = { ...alerts.io }, said = [];
alerts.io.notify = (m) => said.push(m);

const meta = { name: 'Synthetic', tz: 'America/New_York', type: 'EQUITY', open: false, asof: 0 };
const mkB = (tf, symbol = 'GEO') => ({ symbol, tf, t: [], o: [], h: [], l: [], c: [], v: [], meta });
const push = (b, t, p) => { b.t.push(t); b.o.push(p); b.h.push(p * 1.002); b.l.push(p * 0.998); b.c.push(p); b.v.push(1); };
const days = []; for (let d = Date.UTC(2026, 1, 2) / 1000; days.length < 200; d += 86400) { const wd = new Date(d * 1000).getUTCDay(); if (wd && wd !== 6) days.push(d); } // weekdays from Monday 2026-02-02
const dow = (t) => new Date(t * 1000).getUTCDay(), iso = (t) => new Date(t * 1000).toISOString().slice(0, 16);
const chartOf = (b, opt = {}) => { const ch = new Chart(new El('div')); ch.setOptions({ volume: false, ...opt }); ch.setBars(b); return ch; };
// The price a two-point line passes at bar index i, read back from the pixels the canvas strokes.
const screenAt = (ch, d, i) => { ch.render(); const [x1, y1] = ch.ptXY(d.pts[0]), [x2, y2] = ch.ptXY(d.pts[1]); return ch.priceOf(y1 + ((y2 - y1) * (ch.xOf(i) - x1)) / (x2 - x1)); };
// The alert made from that line on a panel showing `bars`, after its first check.
const alertOn = async (bars, d, log) => { alerts.peek().list.length = 0; alerts.io.getBars = async () => bars; alerts.addLineAlert(bars.symbol, bars.tf, d, log); await until(() => alerts.peek().list[0].side, 'the alert to be checked'); return alerts.peek().list[0]; };
const rel = (a, b) => Math.abs(a / b - 1);

// ── the bar axis ──
{
  const D = mkB('1d'), M = mkB('5m'); days.forEach((d, k) => { push(D, d, 50 + k); if (k >= 170) for (let j = 0; j < 78; j++) push(M, d + 34200 + j * 300, 50 + k); });
  let worst = 0;
  for (const T of [D.t, M.t]) { const n = T.length; for (const i of [-400.25, -3, -0.5, 0, 0.25, 1, 77.5, 78, n - 2.75, n - 1, n - 0.5, n + 12, n + 900.5]) worst = Math.max(worst, Math.abs(idxOfTime(T, timeOfIdx(T, i)) - i)); }
  check('time to bar index and back are exact inverses, inside and outside the bars', worst < 1e-6, `worst ${worst}`);
  const ch = chartOf(M), ts = [M.t[0] - 5e6, M.t[0], M.t[100] + 7, M.t[M.t.length - 1] + 4e5];
  check('the chart places a time where the shared helper does', ts.every((t) => ch.tToIdx(t) === idxOfTime(M.t, t)) && ch.idxToT(-7.5) === timeOfIdx(M.t, -7.5) && ch.idxToT(M.t.length + 3) === timeOfIdx(M.t, M.t.length + 3));
  check('outside the bars time is counted at the series\' average rate, not the bar step', Math.abs(barSpan(D.t) - 86400 * 7 / 5) < 2000 && barSpan(M.t) > 1000 && barSpan([5]) === 86400 && barSpan([]) === 86400, `${barSpan(D.t)} ${barSpan(M.t)}`);
  check('a week back from an intraday chart\'s first bar is about five sessions of bars, not a week of 5-minute steps', Math.abs(idxOfTime(M.t, M.t[0] - 7 * 86400) + 5 * 78) < 40, String(idxOfTime(M.t, M.t[0] - 7 * 86400)));

  // ── a line anchored before the intraday history: the same price on the daily and the 5-minute chart ──
  // daily opens rise 1 a session; a ray 1.00 under the opens of sessions 20 and 120
  const d = { id: 'x', type: 'ray', pts: [{ t: days[20], p: 69 }, { t: days[120], p: 169 }] };
  const cd = chartOf(D), cm = chartOf(M);
  let gap = 0, out = [];
  for (const k of [170, 185, 199]) { const a = screenAt(cd, d, k), b = screenAt(cm, d, (k - 170) * 78); gap = Math.max(gap, rel(b, a)); out.push(`${a.toFixed(2)}/${b.toFixed(2)}`); }
  check('daily chart: the ray is 1.00 under each later open', Math.abs(screenAt(cd, d, 199) - 248) < 1e-6);
  check('a line anchored before the 5m history sits within 1.5% of its daily-chart price', gap < 0.015, `daily/5m ${out.join(' ')}`);
  const a = await alertOn(M, d, false);
  check('its alert on the 5m panel reads the level the 5m chart draws', rel(a.level, screenAt(cm, d, M.t.length - 1)) < 1e-9 && rel(cm.lineValueAt(d, M.t[M.t.length - 1]), a.level) < 1e-12, `${a.level}`);

  // ── linked crosshair ──
  cm.setGhost(days[195]);
  check('linked crosshair: a daily bar marks that day\'s first intraday bar', cm.hoverIndex() === (195 - 170) * 78, `${iso(days[195])} -> ${iso(M.t[cm.hoverIndex()])}`);
  cm.setGhost(days[170]);
  check('linked crosshair: the first loaded day is marked too, a day before it is not', cm.hoverIndex() === 0 && (cm.setGhost(days[169]), cm.hoverIndex()) === null);
  { const M2 = mkB('5m'); for (const d of days.slice(171, 174)) for (let j = 0; j < 78; j++) push(M2, d + 34200 + j * 300, 50); // history starts on a Tuesday
    const c2 = chartOf(M2), got = [5, 40, 77].map((j) => (c2.setGhost(days[170] + 34200 + j * 300), c2.hoverIndex()));
    check('linked crosshair: an intraday time in the session before the first loaded bar marks nothing', got.every((i) => i === null) && (c2.setGhost(days[171]), c2.hoverIndex()) === 0 && (c2.setGhost(days[171] + 3600), c2.hoverIndex()) === 0, JSON.stringify(got)); }
  cm.setGhost(M.t[1000] + 120);
  check('linked crosshair: a time inside an intraday bar marks that bar', cm.hoverIndex() === 1000 && (cm.setGhost(M.t[1000]), cm.hoverIndex()) === 1000);
  cm.setGhost(M.t[M.t.length - 1] + 299); const last = cm.hoverIndex(); cm.setGhost(M.t[M.t.length - 1] + 300);
  check('linked crosshair: nothing past the newest bar\'s end', last === M.t.length - 1 && cm.hoverIndex() === null);
  cd.setGhost(M.t[25 * 78 + 5]);
  check('linked crosshair: an intraday bar marks its own day on the daily chart', cd.hoverIndex() === 195, iso(D.t[cd.hoverIndex()]));
  // weekly bars (Mondays): a day late in the week stays in its week
  const W = mkB('1w'); days.forEach((t, k) => { if (dow(t) === 1) push(W, t, 50 + k); });
  const cw = chartOf(W); cw.setGhost(W.t[10] + 4 * 86400);
  check('linked crosshair: a Friday marks its own week on the weekly chart', cw.hoverIndex() === 10);
}

// ── a line alert on a log chart watches the line that is drawn ──
{
  const b = mkB('1d'); days.forEach((d, k) => push(b, d, 50 * Math.exp(k * 0.009)));
  const n = b.t.length, d = { id: 'r', type: 'ray', pts: [{ t: b.t[60], p: b.c[60] * 0.97 }, { t: b.t[120], p: b.c[120] * 0.97 }] }; // 3% under steady growth
  const lin = chartOf(b), log = chartOf(b, { log: true });
  const sLin = screenAt(lin, d, n - 1), sLog = screenAt(log, d, n - 1);
  check('log chart: the ray stays 3% under steady growth; the linear chart draws it far lower', rel(sLog, b.c[n - 1] * 0.97) < 1e-9 && sLin < sLog * 0.9, `log ${sLog.toFixed(2)} linear ${sLin.toFixed(2)}`);
  const aLin = await alertOn(b, d, false);
  check('line alert from a linear panel reads the linear line', rel(aLin.level, sLin) < 1e-9 && !aLin.log, String(aLin.level));
  const aLog = await alertOn(b, d, true);
  check('line alert from a log panel reads the line drawn on it', rel(aLog.level, sLog) < 1e-9 && aLog.log === true && aLog.side === 'above', `${aLog.level} vs ${sLog}`);
  check('the chart\'s own reading of the line follows its scale', rel(log.lineValueAt(d, b.t[n - 1]), sLog) < 1e-9 && rel(lin.lineValueAt(d, b.t[n - 1]), sLin) < 1e-9);
  // the price falls 5%, through the drawn line
  const b2 = { ...b, c: b.c.slice() }; b2.c[n - 1] = b.c[n - 1] * 0.95; alerts.io.getBars = async () => b2; said.length = 0;
  await alerts.tick(); await until(() => !aLog.active, 'the log alert to fire');
  check('a fall through the line drawn on the log chart fires its alert', !aLog.active && said.length === 1 && /crossed below your line/.test(said[0]), said[0]);
  const h = await alertOn(b, { id: 'h', type: 'hline', pts: [{ t: b.t[5], p: 77 }] }, true);
  check('a horizontal line has no scale', h.level === 77 && h.log === false);
  check('a line with a price at or under zero is read linearly', lineValue([0, 10], { type: 'trend', pts: [{ t: 0, p: -2 }, { t: 10, p: 2 }] }, 0.5, true) === 0);
}

// ── a line drawn into the space right of the newest bar: alert and chart agree whatever the last gap ──
for (const n of [196, 198, 200]) {
  const b = mkB('1d'); days.slice(0, n).forEach((d) => push(b, d, 100));
  const d = { id: 'f', type: 'ray', pts: [{ t: b.t[n - 11], p: 100 }, { t: b.t[n - 1] + 5 * 86400, p: 115 }] };
  const ch = chartOf(b); ch.view.right = n + 20;
  const s = screenAt(ch, d, n - 1), a = await alertOn(b, d, false);
  check(`future anchor, newest bar a ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dow(b.t[n - 1])]}: the alert reads the level on screen`, Math.abs(a.level - s) < 1e-6 && a.level > 100 && a.level < 115, `screen ${s.toFixed(3)} alert ${a.level.toFixed(3)}`);
}
// ── a point drawn right of the newest bar is on that bar when it arrives ──
{
  // 5m stock chart, 30 sessions and today up to 10:00: a line from 09:30 at 100 to 12 bars ahead (11:00) at 109
  const b = mkB('5m', 'FUT'); days.slice(0, 31).forEach((d, k) => { for (let j = 0; j < (k < 30 ? 78 : 7); j++) push(b, d + 34200 + j * 300, 108); });
  const n0 = b.t.length, ch = chartOf(b), at = days[30] + 34200;
  const d = { id: 's', type: 'trend', pts: [{ t: b.t[n0 - 7], p: 100 }, { t: ch.idxToT(n0 - 1 + 12), p: 109 }] }; // as the chart saves the click
  check('5m chart at 10:00: a point 12 bars right of the newest bar is saved as 11:00', d.pts[1].t === at + 18 * 300, iso(d.pts[1].t));
  check('the rest of the session is counted at the bar step, the time past its close at the average rate', Math.abs(idxOfTime(b.t, at + 77 * 300) - (n0 - 1 + 71)) < 1e-9 && Math.abs(idxOfTime(b.t, at + 77 * 300 + 10 * barSpan(b.t)) - (n0 - 1 + 81)) < 1e-9 && barSpan(b.t) > 1000, String(idxOfTime(b.t, at + 77 * 300 + 10 * barSpan(b.t)) - n0 + 1));
  let worst = 0; for (const j of [0, 0.5, 12, 70.75, 71, 71.25, 80, 4000.5]) worst = Math.max(worst, Math.abs(idxOfTime(b.t, timeOfIdx(b.t, n0 - 1 + j)) - (n0 - 1 + j)));
  check('time to bar index and back stay exact inverses across the session\'s end', worst < 1e-6, `worst ${worst}`);
  for (let j = 7; j < 19; j++) push(b, at + j * 300, 108); // the 12 bars arrive
  const c2 = chartOf(b), n = b.t.length, a = await alertOn(b, d, false);
  check('when those 12 bars have arrived the point is on the newest bar', Math.abs(c2.tToIdx(d.pts[1].t) - (n - 1)) < 1e-9, String(c2.tToIdx(d.pts[1].t) - (n - 1)));
  check('and its alert reads the price the line was drawn to (109), with 108 below it', Math.abs(a.level - 109) < 1e-9 && a.side === 'below' && Math.abs(screenAt(c2, d, n - 1) - 109) < 1e-6, `${a.level} ${a.side}`);
  // daily chart, newest bar a Monday: four bars ahead is that Friday; a week ahead is five bars, give or take the weekend
  const D = mkB('1d'); days.slice(0, 196).forEach((t) => push(D, t, 100));
  const m = D.t.length, mon = D.t[m - 1], fri = timeOfIdx(D.t, m - 1 + 4), wk = idxOfTime(D.t, mon + 7 * 86400) - (m - 1);
  days.slice(196, 200).forEach((t) => push(D, t, 100));
  check('daily chart, newest bar a Monday: a point 4 bars ahead is saved as that Friday and is on Friday\'s bar', dow(mon) === 1 && fri === mon + 4 * 86400 && idxOfTime(D.t, fri) === D.t.length - 1 && wk > 4.5 && wk < 6.5, `${iso(fri)} week ${wk}`); // (the weekend right after the week is counted at the average rate: 6.1 bars where 5 will come)
  // a market that never closes: every bar ahead is one step, however far
  const C = mkB('5m', 'COIN'), C1 = mkB('1d', 'COIN'); for (let j = 0; j < 4000; j++) { push(C, days[0] + j * 300, 5); push(C1, days[0] + j * 86400, 5); }
  check('round-the-clock coin: a point N bars ahead is N bar steps ahead', [1, 12, 500, 5000].every((j) => timeOfIdx(C.t, 3999 + j) === C.t[3999] + j * 300 && timeOfIdx(C1.t, 3999 + j) === C1.t[3999] + j * 86400 && idxOfTime(C.t, C.t[3999] + j * 300) === 3999 + j));
}
alerts.peek().list.length = 0; Object.assign(alerts.io, real, { notify: noop });

// ── the app shell (the real web/js/app.js) ──
{
  const gates = new Map(), json = (j) => ({ ok: true, status: 200, json: async () => j });
  const now = Math.floor(Date.now() / 1000), today = Math.floor(now / 86400) * 86400;
  const series = (symbol, tf, p0, extra = {}) => { const b = mkB(tf, symbol); for (let i = 300; i > 0; i--) push(b, 1700000000 - i * 86400, p0 + (300 - i) * 0.1); return { ...b, meta: { ...meta, type: 'FUTURE' }, ...extra }; };
  const quote = (symbol, type) => { const b = mkB('1d', symbol); for (let i = 29; i >= 0; i--) push(b, today - i * 86400, 100 + i); return { ...b, meta: { name: symbol, tz: type === 'EQUITY' ? 'America/New_York' : 'UTC', type, open: true, asof: now - 5 } }; };
  globalThis.fetch = async (url) => {
    url = String(url);
    if (url.includes('api/health')) return json({ ok: true });
    if (url.includes('/api/bars')) {
      const q = new URL('http://x/' + url).searchParams, s = q.get('symbol');
      if (s === 'BBB' || s === 'DDD') await new Promise((ok) => gates.set(s, ok)); // these answer when the test says so
      if (s === 'DDD') return { ok: false, status: 502, json: async () => ({ error: 'no data' }) };
      // AAA has a live estimate, as a future does: such a chart refreshes on every 5 s beat
      return json(series(s, q.get('tf'), s === 'AAA' ? 100 : 500, s === 'AAA' ? { live: { kind: 'fill', src: 'xyz:XYZ100', from: 1700000000 - 86400, asof: 1, est: [], anchor: 0, anchorAge: 0 } } : {}));
    }
    if (url.includes('/api/batch')) {
      const syms = new URL('http://x/' + url).searchParams.get('symbols').split(',');
      if (syms.some((x) => x.endsWith('-USD'))) await new Promise((ok) => gates.set('coins', ok)); // the coin list is the slow one
      return json({ bars: Object.fromEntries(syms.map((s) => [s, quote(s, s.endsWith('-USD') ? 'CRYPTOCURRENCY' : 'EQUITY')])), errors: {} });
    }
    if (url.includes('universe.json')) return json({ sectors: [], stocks: {} });
    return { ok: false, status: 404, json: async () => ({ error: 'not in this test' }) };
  };
  const stored = (sym) => JSON.parse(storage['meridian.draw.' + sym] || '[]');
  storage['meridian.panels'] = JSON.stringify([{ symbol: 'AAA', tf: '1d', type: 'candles', log: false, volume: true, vp: false, adj: false, inds: [], auto: {} }]);
  storage['meridian.watchlists'] = JSON.stringify({ Default: [] });
  storage['meridian.draw.AAA'] = JSON.stringify([{ id: 'aaa-line', type: 'hline', pts: [{ t: 1699000000, p: 123.45 }] }]);
  await import('../web/js/app.js');
  const M = globalThis.__meridian;
  await until(() => M && M.panels()[0] && M.panels()[0].chart.bars, 'the first chart');
  const p = M.panels()[0], beat = intervals.find((i) => i.ms === 5000).fn;
  M.api.showTrades('AAA', '1d', [{ side: 'long', entryT: 1699000000, entryP: 120, exitT: 1699500000, exitP: 125, pnlPct: 4.2, reason: 'exit' }]);
  await until(() => p.chart.bars && p.chart.trades.length === 1, 'the trade markers');
  check('app: a chart opens with its symbol\'s drawings and trade markers', p.chart.bars.symbol === 'AAA' && p.chart.drawings.length === 1 && p.chart.drawings[0].id === 'aaa-line' && p.chart.trades.length === 1);

  // an ordinary refresh of the chart on screen keeps the view, the drawings and the markers
  p.chart.view.right = 123.5; beat();
  await new Promise((ok) => setTimeout(ok, 30));
  check('app: a refresh of the symbol on screen keeps view, drawings and markers', p.chart.view.right === 123.5 && p.chart.drawings.length === 1 && p.chart.trades.length === 1 && p.chart.bars.symbol === 'AAA');

  // the user picks BBB; while its bars are on their way the 5 s beat fires
  M.api.openChart('BBB', '1d');
  await until(() => gates.has('BBB'), 'the request for BBB');
  beat();
  await new Promise((ok) => setTimeout(ok, 10));
  gates.get('BBB')();
  await until(() => p.chart.bars && p.chart.bars.symbol === 'BBB', 'BBB on the chart');
  await new Promise((ok) => setTimeout(ok, 10));
  check('app: a refresh during a symbol switch leaves no drawing or trade marker of the old symbol', p.chart.drawings.length === 0 && p.chart.trades.length === 0, JSON.stringify(p.chart.drawings.map((d) => d.id)) + ` ${p.chart.trades.length} trades`);
  p.chart.addDrawing({ type: 'hline', pts: [{ t: 1699900000, p: 520 }] });
  check('app: a line drawn on the new symbol is saved alone, the old symbol\'s stay its own', stored('BBB').length === 1 && stored('BBB')[0].pts[0].p === 520 && stored('AAA').length === 1 && stored('AAA')[0].id === 'aaa-line', storage['meridian.draw.BBB']);

  // a load that failed is tried again by the beat as a full load: the drawings come with the bars
  storage['meridian.draw.CCC'] = JSON.stringify([{ id: 'ccc-line', type: 'hline', pts: [{ t: 1699000000, p: 510 }] }]);
  M.api.openChart('DDD', '1d');
  await until(() => gates.has('DDD'), 'the request for DDD');
  gates.get('DDD')();
  await until(() => p.bars === null && /DDD/.test(p.chart.msgEl.textContent) && !/Loading/.test(p.chart.msgEl.textContent), 'the failed load');
  p.cfg.symbol = 'CCC'; // (what the next load reads; a symbol that answers)
  const msgs = [], setMessage = p.chart.setMessage; p.chart.setMessage = function (m) { msgs.push(String(m)); return setMessage.apply(this, arguments); };
  for (let k = 0; k < 12; k++) beat(); // a chart with no bars is refreshed once a minute
  await until(() => p.chart.bars && p.chart.bars.symbol === 'CCC', 'CCC on the chart');
  await new Promise((ok) => setTimeout(ok, 10));
  p.chart.setMessage = setMessage;
  check('app: that refresh is quiet, it never shows \'Loading\'', !msgs.some((m) => /Loading/.test(m)) && !/Loading/.test(p.chart.msgEl.textContent), JSON.stringify(msgs));
  check('app: the refresh after a failed load brings the symbol\'s drawings with its bars', p.chart.drawings.length === 1 && p.chart.drawings[0].id === 'ccc-line', JSON.stringify(p.chart.drawings.map((d) => d.id)));

  // "Alert when price crosses this line" on a log panel: the alert is told the scale
  { const d = { id: 'tl', type: 'trend', pts: [{ t: p.bars.t[100], p: 505 }, { t: p.bars.t[200], p: 520 }] }, text = (el) => el.children.map((k) => (k && k.text) || '').join('');
    const pick = (log) => { p.cfg.log = log; p.chart.cb.onContext({ x: 10, y: 10, price: 500, t: p.bars.t[250], barT: p.bars.t[250], drawing: d });
      const m = document.body.children.filter((e) => e.className === 'ctx-menu').pop(), b = m.children.find((e) => e.children && /crosses this line/.test(text(e))); b.on.click[0](); return alerts.peek().list[0]; };
    const onLog = pick(true), onLin = pick(false);
    check('app: a line alert made on a log panel carries the log scale, one from a linear panel does not', onLog.kind === 'line' && onLog.log === true && onLin.kind === 'line' && onLin.log === false && onLog !== onLin);
    alerts.peek().list.length = 0; }

  // ── indicator settings: the box shows and stores the length that is computed (1 to 1000, whole) ──
  { const c = { uid: 'set1', id: 'sma', params: { len: 1500 }, colors: {} }; p.cfg.inds.push(c); p.legendAction('settings', 'set1');
    const find = (el, ok, out = []) => { if (el && el.children) { if (ok(el)) out.push(el); for (const k of el.children) find(k, ok, out); } return out; };
    const back = document.body.children.filter((e) => e.className === 'modal-back').pop(), inp = find(back, (e) => e.attrs.type === 'number')[0], type = (v) => { inp.value = v; inp.on.change[0]({ target: inp }); return inp.value; };
    const opened = inp.value, over = type('1500'), frac = type('20.4'), under = type('-3'), blank = type(''), kept = type('34');
    find(back, (e) => e.className === 'primary')[0].on.click[0]();
    check('app: the indicator settings box shows and stores the value that is computed', opened === 1000 && inp.attrs.max === 1000 && over === 1000 && frac === 20 && under === 1 && blank === 50 && kept === 34 && c.params.len === 34, JSON.stringify([opened, inp.attrs.max, over, frac, under, blank, kept, c.params]));
    p.cfg.inds = p.cfg.inds.filter((x) => x !== c); }

  // ── two watchlist refreshes in flight: the older list's answer arrives last ──
  const subs = (from) => sent.slice(from).map((m) => { try { return JSON.parse(m); } catch { return {}; } });
  const names = (j) => JSON.stringify(j), isUnsub = (j) => /unsub/i.test(names(j));
  M.api.setWatchlist('Coins', ['BTC-USD']); // the user opens the coin list ...
  await until(() => gates.has('coins'), 'the coin list\'s request');
  M.api.setWatchlist('Stocks', ['SPY']); // ... and moves on to the stock list before it has loaded
  await until(() => subs(0).some((j) => !isUnsub(j) && /SPY/.test(names(j))), 'SPY to be followed');
  const mark = sent.length;
  gates.get('coins')(); // now the coin list's answer arrives
  await new Promise((ok) => setTimeout(ok, 60));
  const late = subs(mark);
  check('app: an older watchlist\'s late answer does not unfollow the list on screen', !late.some((j) => isUnsub(j) && /SPY/.test(names(j))), late.map(names).join(' '));
  check('app: nor does it follow the list that was left', !late.some((j) => !isUnsub(j) && /BTC/.test(names(j))), late.map(names).join(' '));
  beat(); // (the rows still tick: nothing throws with the newer list's quotes in place)

  // ── the same with an empty list on screen: it asks for nothing, yet it too outdates the older request ──
  gates.delete('coins');
  M.api.setWatchlist('Coins2', ['ETH-USD']);
  await until(() => gates.has('coins'), 'the second coin list\'s request');
  M.api.setWatchlist('Empty', []);
  await new Promise((ok) => setTimeout(ok, 20));
  const mark2 = sent.length;
  gates.get('coins')();
  await new Promise((ok) => setTimeout(ok, 60));
  const late2 = subs(mark2);
  check('app: an older watchlist\'s late answer follows nothing while an empty list is on screen', !late2.some((j) => !isUnsub(j) && /ETH/.test(names(j))), late2.map(names).join(' '));
}
done('chart');
process.exit(); // the app's sockets and timers would keep node alive
