// node tests/chart.mjs — where a drawn line is on the real Chart against where its alert reads it
// (web/js/chart.js, alerts.js, the bar axis in util.js), the linked crosshair, and two races in the
// app shell (web/js/app.js), which needs the same DOM stand-in. Synthetic data, no network.
import { check, done, pricing } from './fixture.mjs';

// ── a DOM small enough to run chart.js and app.js under node ──
const noop = () => {};
let wrote = null; // [text, x, y, align] of what is written while it is a list
const ctx = new Proxy({}, { get: (t, k) => (k === 'measureText' ? (s) => ({ width: wrote ? 6 * String(s).length : 10 }) : k === 'fillText' ? (s, x, y) => { if (wrote) wrote.push([String(s), x, y, t.textAlign]); } : k in t ? t[k] : noop), set: (t, k, v) => { t[k] = v; return true; } });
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
const storage = {}, intervals = [], byId = new Map(), sent = [], socks = [], asked = [], onShow = [];
{
  const g = globalThis;
  g.document = { createElement: (t) => new El(t), createTextNode: (s) => ({ nodeType: 3, text: s }), getElementById: (id) => { if (!byId.has(id)) byId.set(id, new El('div')); return byId.get(id); },
    querySelector: () => null, querySelectorAll: () => [], addEventListener: (ev, fn) => { if (ev === 'visibilitychange') onShow.push(fn); }, removeEventListener: noop, documentElement: new El('html'), body: new El('body'), hidden: false, activeElement: null, title: '' };
  g.localStorage = { getItem: (k) => (k in storage ? storage[k] : null), setItem: (k, v) => { storage[k] = String(v); }, removeItem: (k) => { delete storage[k]; }, key: (i) => Object.keys(storage)[i], get length() { return Object.keys(storage).length; } };
  g.window = g; g.addEventListener = noop; g.removeEventListener = noop;
  g.getComputedStyle = () => ({ getPropertyValue: () => '#123456' });
  g.ResizeObserver = class { observe() {} disconnect() {} };
  g.requestAnimationFrame = noop; g.devicePixelRatio = 1; g.innerWidth = 1200; g.innerHeight = 800;
  g.location = { hash: '', href: 'http://127.0.0.1/', hostname: '127.0.0.1', reload: noop };
  g.history = { replaceState: (a, b, hash) => { g.location.hash = hash; } };
  g.setInterval = (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; }; g.clearInterval = noop; // the test fires the app's beats itself
  // every message a socket is sent, so the test can see what the app follows
  g.WebSocket = class { constructor(url) { this.url = String(url); this.readyState = 1; socks.push(this); setTimeout(() => this.onopen && this.onopen(), 0); } send(m) { sent.push(String(m)); } close() { this.readyState = 3; } addEventListener() {} };
  g.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) }); // replaced before the app is loaded
}
const until = async (cond, what) => { for (let k = 0; k < 2000; k++) { if (cond()) return true; await new Promise((ok) => setTimeout(ok, 1)); } check('waited for: ' + what, false); return false; };

const { Chart } = await import('../web/js/chart.js');
const alerts = await import('../web/js/alerts.js');
const { idxOfTime, timeOfIdx, barSpan, lineValue } = await import('../web/js/util.js');
const { REGULAR } = await import('../web/js/stream.js');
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

// ── a future on the day it changes contract: up from its own close, though under the old contract's ──
{
  const roll = (tf) => { const b = mkB(tf, 'CL=F'); days.slice(-60).forEach((t, i) => push(b, t, i < 59 ? 90 : 88)); return { ...b, meta: { ...meta, type: 'FUTURE', prev: { t: b.t[59], c: 87 } } }; };
  const seen = (b) => { const ch = chartOf(b), tags = []; ch.th = { ...ch.th, up: '#00aa00', down: '#aa0000' }; ch.axisTag = (y, text, bg) => tags.push(bg); ch.render(); ch.lgI = null; ch.updateLegend(); return { tag: tags[0], legend: ch.lgO.innerHTML }; };
  const d = seen(roll('1d')), w = seen(roll('1w'));
  check('chart on a roll day: legend and price tag say up 1.15% from the new contract\'s own close', d.legend.includes('(+1.15%)') && d.legend.includes('class="up"') && d.tag === '#00aa00', `${d.tag} ${d.legend.slice(-160)}`);
  check('... a weekly bar is measured against the week before it', w.legend.includes('(-2.22%)') && w.tag === '#aa0000', `${w.tag} ${w.legend.slice(-160)}`);
}

// ── a price past the newest bar: a line across the chart, which has to be on it ──
{
  const flat = (tf, extra) => { const b = mkB(tf, 'UNG'); days.slice(-60).forEach((t) => push(b, t, 10.15)); return Object.assign(b, extra); }; // the bars span 10.13 to 10.17
  const at = (b, px, back = 0) => { const ch = chartOf(b); ch.view.right -= back; ch.render(); const y = ch.yOf(px); return y > 0 && y < ch.L.main.h; };
  const est = { kind: 'ext', isEst: false, from: null, price: 9.69, base: 10.15 };
  check('chart: the price scale makes room for a price past the newest bar, on daily and intraday charts, above or below', at(flat('1d', { live: est }), 9.69) && at(flat('1d', { live: { ...est, price: 10.8 } }), 10.8) && at(flat('5m', { now: { price: 9.69, at: 1, est: false } }), 9.69));
  // what the badge beside the symbol says of the bars
  const badge = (live) => { const ch = chartOf(flat('5m', { live: { kind: 'ext', from: 0, price: 10.15, base: 10.15, ...live } })), find = (e) => (String(e.className || '').includes('lg-live') ? e : (e.children || []).map(find).find(Boolean)), e = find(ch.legend); return e.title || e.attrs.title; };
  check('chart: the badge explains faded bars only where there are some: a stand-in that is merely known has drawn none', !/Faded/.test(badge({ isEst: false, src: 'xyz:NVDA', ratio: 1, est: [] })) && /Faded bars are stretches with no prints, projected from NVDA/.test(badge({ isEst: false, src: 'xyz:NVDA', ratio: 1, est: [[1, 2]] })) && /Faded/.test(badge({ isEst: true, src: 'xyz:NVDA', ratio: 1, est: [] })) && /Outside regular hours/.test(badge({ isEst: false, src: null, est: [] })), badge({ isEst: false, src: 'xyz:NVDA', ratio: 1, est: [] }));
  { // ... and its word goes with the newest price, from one trade to the next
    const text = (e) => (e.nodeType === 3 ? e.text : e.textContent || (e.children || []).map(text).join('')), word = (ch) => { const find = (e) => (String(e.className || '').includes('lg-live') ? e : (e.children || []).map(find).find(Boolean)), e = find(ch.legend); return e ? text(e) + (e.className.includes('real') ? '' : ' (faded)') : ''; };
    const b = flat('5m', { live: { kind: 'fill', src: 'xyz:NVDA', ratio: 1, isEst: true, price: 10.15, est: [[1, 2]] } }), ch = chartOf(b), told = [word(ch)], after = (f) => { f(); ch.tick(); told.push(word(ch)); };
    after(() => { b.live.isEst = false; }); after(() => { b.live.isEst = true; }); after(() => { b.live = { kind: 'ext', src: null, isEst: false, price: 10.15, base: 10.15, est: [] }; }); after(() => { delete b.live; }); after(() => { b.filled = { src: 'xyz:NVDA', from: b.t[3], to: b.t[5], est: [] }; }); after(() => { b.filled.est.push([b.t[3], b.t[4]]); });
    check('chart: the badge says whether the newest price is an estimate, a print outside the session, or whether only older bars are estimates, and changes with the trade that changes it', told.join() === 'live est (faded),part est,live est (faded),ext hours,,,part est (faded)', told.join());
  }
  // the band of hours outside the session, and the words in it
  const words = (from, px) => { const b = flat('5m', { live: { kind: 'ext', from: 0, price: 10.15, base: 10.15, isEst: false, est: [] }, ...(px ? { now: { price: px, at: 1, est: false } } : {}) }); b.live.from = b.t[from];
    b.l[0] = 9; // (so that the newest price can stand anywhere on the scale)
    const ch = chartOf(b, { volume: true }), all = (wrote = []); ch.render(); wrote = null; const w = ch.L.pw; return { w, at: (s) => { const x = all.find((y) => y[0] === s); return x && { a: x[3] === 'right' ? x[1] - 6 * s.length : x[1], z: x[3] === 'right' ? x[1] : x[1] + 6 * s.length, y: x[2] }; } }; };
  const free = (x, y) => !x || !y || x.z < y.a || y.z < x.a || Math.abs(x.y - y.y) >= 12, NAME = 'outside regular hours', seen = [];
  for (let from = 0; from < 60; from++) for (let c = 900; c <= 1080; c += 2) { const r = words(from, c / 100), name = r.at(NAME) || r.at('ext. hours'), print = r.at('latest print'); seen.push(!!print && (!name || (name.a >= 0 && name.z <= r.w)) && free(name, print)); }
  check('chart: the name of the hours outside the session is never cut off, nor written over the newest price\'s', seen.every(Boolean) && !!words(0, 0).at(NAME) && !!words(50, 0).at('ext. hours') && !words(59, 0).at(NAME), `${seen.filter((x) => !x).length} of ${seen.length}`);
  check('... not when the newest bar is off the screen, nor for an estimate that is in the bars', !at(flat('1d', { live: est }), 9.69, 200) && !at(flat('5m', { live: { ...est, from: 5 } }), 9.69) && !at(flat('5m'), 9.69));
}

// ── labels fine enough to tell apart ──
{
  const { calcIndicator, IND, defaultParams } = await import('../web/js/ta.js'), { operandText } = await import('../web/js/scanner.js'), num = (x) => Number(x.replace(/,/g, ''));
  const series = (symbol, at, step) => { const b = mkB('1d', symbol); days.forEach((d, k) => { const c = at + step * Math.round(20 * Math.sin(k / 9)); b.t.push(d); b.o.push(c - step); b.h.push(c + 2 * step); b.l.push(c - 3 * step); b.c.push(c); b.v.push(1); }); return b; };
  const drawn = (b, inds = []) => { const ch = chartOf(b); ch.setIndicators(inds); const all = (wrote = []); ch.render(); wrote = null; const w = ch.L.pw; // (the labels of the grid, which sit on half pixels; of a chart drawn again with a wider axis, its last pass)
    const axis = [...new Map(all.filter((x) => x[1] === w + 7 && x[2] < ch.L.main.h && x[2] % 1).map((x) => [x[2], x[0]])).entries()]; return { ch, w, axis, pane: all.filter((x) => x[1] === w + 7 && x[2] > ch.L.main.h).map((x) => x[0]), legend: ch.lgO.innerHTML.replace(/<[^>]*>/g, '') }; };
  for (const [sym, at, step] of [['EURUSD=X', 1.068, 0.0002], ['NG=F', 2.955, 0.004], ['6J=F', 0.0062, 0.000002], ['SHIB-USD', 3.09e-6, 3e-8], ['SPY', 740, 0.5], ['SPY', 740, 0.0002]]) {
    const { ch, axis } = drawn(series(sym, at, step)), far = axis.filter(([y, t]) => Math.abs(ch.yOf(num(t)) - y) > 1.2);
    check(`${sym} in steps of ${step}: no two axis labels alike, each beside its own price`, axis.length > 4 && new Set(axis.map((x) => x[1])).size === axis.length && far.length === 0, JSON.stringify(axis));
  }
  const eur = drawn(series('EURUSD=X', 1.068, 0.0002)), last = eur.ch.bars.c.at(-1), was = eur.ch.bars.c.at(-2);
  check('the legend writes open, high, low, close and the change in the market\'s own steps', eur.legend.startsWith(`O ${(last - 0.0002).toFixed(4)} H ${(last + 0.0004).toFixed(4)} L ${(last - 0.0006).toFixed(4)} C ${last.toFixed(4)} ${last >= was ? '+' : ''}${(last - was).toFixed(4)} (`), eur.legend);
  const plain = drawn(series('SPY', 740, 0.5)), shib = drawn(series('SHIB-USD', 3.09e-6, 3e-8));
  check('the axis widens for longer labels, and goes back for the next symbol', shib.w < plain.w && shib.axis.every((x) => 7 + 6 * x[1].length < 900 - shib.w) && (() => { shib.ch.setBars(series('SPY', 740, 0.5)); wrote = []; shib.ch.render(); wrote = null; return shib.ch.L.pw === plain.w; })(), [plain.w, shib.w]);
  const b = series('EURUSD=X', 1.068, 0.0002), pane = (id) => { const def = IND.get(id), m = drawn(b, [{ uid: id, def, label: id, params: defaultParams(def), colors: {}, out: calcIndicator(id, b, defaultParams(def)) }]); return { axis: m.pane, legend: m.ch.lgRows[0].vals.innerHTML.replace(/<[^>]*>/g, '').split(' ') }; }, macd = pane('macd'), atr = pane('atr'), rsi = pane('rsi');
  check('the MACD and ATR of a currency are not rows of zeros; an RSI keeps its two decimals', macd.legend.length === 3 && macd.legend.every((t) => num(t) !== 0) && atr.axis.length === 2 && atr.axis.every((t) => num(t) > 0) && num(atr.legend[0]) > 0 && /^\d+\.\d\d$/.test(rsi.legend[0]), JSON.stringify([macd, atr, rsi]));
  // a coin of a few millionths: an indicator of its differences is a thousand times smaller still
  { const s = series('SHIB-USD', 3.09e-6, 3e-9), m = ((id) => { const def = IND.get(id), params = defaultParams(def); return drawn(s, [{ uid: id, def, label: id, params, colors: {}, out: calcIndicator(id, s, params) }]); }), macd = m('macd'), atr = m('atr'), fine = drawn(series('BONK-USD', 7.07e-6, 3.4e-10));
    const said = macd.ch.lgRows[0].vals.innerHTML.replace(/<[^>]*>/g, '').split(' ');
    check('SHIB: the values of MACD are not zeros, the axis of ATR tells its labels apart and has room for them', said.length === 3 && said.every((t) => num(t) !== 0) && atr.pane.length === 2 && atr.pane[0] !== atr.pane[1] && [...macd.pane, ...atr.pane].every((t) => 7 + 6 * t.length <= 900 - (t === macd.pane[0] ? macd.w : atr.w)), JSON.stringify([said, macd.w, macd.pane, atr.w, atr.pane]));
    check('a quiet coin at 0.000007: the axis takes the ten decimals its steps need, no two labels alike, each beside its price', fine.axis.some((x) => x[1].length === 12) && fine.axis.length > 4 && new Set(fine.axis.map((x) => x[1])).size === fine.axis.length && fine.axis.every(([y, t]) => Math.abs(fine.ch.yOf(num(t)) - y) < 1.2), JSON.stringify(fine.axis));
    const one = (sym, px) => { const b = series(sym, px, 0), d = drawn(b), v = d.axis.map((x) => num(x[1])); return v.length > 2 && v.every((x) => Math.abs(x / px - 1) < 0.02); };
    check('a stretch at one price gets an axis of a percent around it, however small it is', one('SHIB-USD', 3e-6) && one('SPY', 740) && one('EURUSD=X', 1.07)); }
  check('a scan writes what a rule read in its own units', operandText({ type: 'price', field: 'close' }, 1.0681, 'EURUSD=X') === '1.0681' && operandText({ type: 'ind', id: 'sma' }, 2.9551, 'NG=F') === '2.955' && operandText({ type: 'ind', id: 'rsi' }, 61.2345, 'EURUSD=X') === '61.23'
    && operandText({ type: 'ind', id: 'macd' }, 0.00123, 'EURUSD=X') === '0.00123' && operandText({ type: 'price', field: 'volume' }, 2500000, 'SPY') === '2.50M' && operandText({ type: 'price', field: 'close' }, NaN, 'SPY') === '–');
}

// ── the app shell (the real web/js/app.js) ──
{
  const gates = new Map(), json = (j) => ({ ok: true, status: 200, json: async () => j });
  const now = Math.floor(Date.now() / 1000), today = Math.floor(now / 86400) * 86400;
  const series = (symbol, tf, p0, extra = {}) => { const b = mkB(tf, symbol); for (let i = 300; i > 0; i--) push(b, 1700000000 - i * 86400, p0 + (300 - i) * 0.1); return { ...b, meta: { ...meta, type: 'FUTURE' }, ...extra }; };
  const quote = (symbol, type) => { const b = mkB('1d', symbol); for (let i = 29; i >= 0; i--) push(b, today - i * 86400, 100 + i); return { ...b, meta: { name: symbol, tz: type === 'EQUITY' ? 'America/New_York' : 'UTC', type, open: true, asof: now - 5 } }; };
  globalThis.fetch = async (url) => {
    url = String(url); asked.push(url);
    if (url.includes('api/health')) return json({ ok: true });
    if (url.includes('/api/bars')) {
      const q = new URL('http://x/' + url).searchParams, s = q.get('symbol');
      if (s === 'EEE') return json(evening());
      if (s === 'FFF' || s === 'FFG') return json(shut(s));
      if (s === 'BTC-USD') return q.get('tf') === '1d' ? { ok: false, status: 502, json: async () => ({ error: 'no data' }) } : json(coin(q.get('tf')));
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
  // a stock outside its hours, estimated from its perpetual at 100 (0.5 to the dollar)
  const evening = () => { const b = quote('EEE', 'EQUITY'), at = Math.floor(Date.now() / 1000); return { ...b, meta: { ...b.meta, open: false, asof: at - 7200 }, live: { kind: 'ext', src: 'xyz:EEE', isEst: true, ratio: 0.5, price: 50, base: 129, from: null, est: [], asof: at - 2, read: at - 2, anchor: today, anchorAge: 3600 } }; };
  // a stock that has printed nothing since Tuesday's close
  const TUE = Date.UTC(2026, 11, 15) / 1000, shut = (s) => { const b = mkB('1d', s); for (let i = 29; i >= 0; i--) push(b, TUE - i * 86400, 50); return { ...b, meta: { name: s, tz: 'America/New_York', type: 'EQUITY', open: false, asof: TUE + 21 * 3600 } }; };
  // a coin's last hundred bars, read this moment
  const coin = (tf) => { const sec = tf === '1h' ? 3600 : 60, at = Date.now() / 1000, last = Math.floor(at / sec) * sec, b = mkB(tf, 'BTC-USD'); for (let i = 99; i >= 0; i--) push(b, last - i * sec, 200 - i * 0.1); return { ...b, meta: { name: 'Bitcoin', tz: 'UTC', type: 'CRYPTOCURRENCY', open: true, asof: at } }; };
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

  // ── a refresh the server does not answer: the rows go on with their quotes ──
  { const real = globalThis.fetch, m = sent.length; let tries = 0; globalThis.fetch = async (u) => (String(u).includes('/api/batch') ? (tries++, { ok: false, status: 502, json: async () => ({ error: 'away' }) }) : real(u));
    const realNow = Date.now; Date.now = () => realNow() + 60000; for (let k = 0; k < 24; k++) beat(); await until(() => tries, 'the refresh that fails'); await new Promise((ok) => setTimeout(ok, 60)); Date.now = realNow; globalThis.fetch = real;
    const px = () => { const r = byId.get('watchlist'); const find = (e) => (e && e.className && e.className.split(' ').includes('wl-row') ? e : e && e.children ? e.children.map(find).find(Boolean) : null); return find(r); };
    check('app: a watchlist refresh without an answer leaves the rows their feeds', !subs(m).some((j) => isUnsub(j) && /SPY/.test(names(j))) && !!px(), subs(m).map(names).join(' ')); }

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

  // ── a pushed print: the chart's own copy moves, what the page keeps of the poll does not ──
  const { getBars } = await import('../web/js/data.js'), rest = () => new Promise((ok) => setTimeout(ok, 20)), bars = (from) => asked.slice(from).filter((x) => x.includes('/api/bars') && x.includes('EEE')).length;
  const yahoo = () => socks.filter((x) => x.url.includes('yahoo')).pop(), say = (px, hours, at = Date.now()) => yahoo().onmessage({ data: JSON.stringify({ type: 'pricing', message: pricing('EEE', px, at, hours) }) });
  M.api.openChart('EEE', '1d');
  await until(() => p.chart.bars && p.chart.bars.symbol === 'EEE' && subs(0).some((j) => !isUnsub(j) && /EEE/.test(names(j)) && j.subscribe), 'EEE, and its line');
  say(50.25, 2); const kept = await getBars('EEE', '1d', { maxAge: 60000 });
  check('app: a print moves the chart, not the copy of the poll the page keeps', p.bars.live.price === 50.25 && !p.bars.live.isEst && kept.live.price === 50 && kept.live.isEst && kept !== p.bars, JSON.stringify([p.bars.live, kept.live]));
  const realNow = Date.now; let skip = 5000, n0 = asked.length; Date.now = () => realNow() + skip; beat(); await rest();
  check('app: ... and stands after the next poll', bars(n0) === 1 && p.bars.live.price === 50.25 && !p.bars.live.isEst, JSON.stringify([bars(n0), p.bars.live]));

  // ── a tab in the background polls nothing ──
  document.hidden = true; skip = 35000; n0 = asked.length; beat(); say(50.5, REGULAR); await rest();
  const early = bars(n0); skip = 67000; n0 = asked.length; beat(); say(50.6, REGULAR); await rest();
  check('app: ... but the first print of another session, a minute after the last refresh, brings the bars of that session', early === 0 && bars(n0) === 1, [early, bars(n0)]);
  skip = 85000; n0 = asked.length; document.hidden = false; for (const fn of onShow) fn(); await rest();
  check('app: ... and all is refreshed at once when the tab comes back', bars(n0) === 1, bars(n0));

  // ── a stock's first print after the close: the chart was read when there was none ──
  { let t = (TUE + 23 * 3600) * 1000; Date.now = () => t; const first = [], later = []; // Tuesday 18:00 in New York
    for (const [sym, wait] of [['FFF', 30000], ['FFG', 70000]]) {
      const from = sent.length; M.api.openChart(sym, '1d'); await until(() => p.chart.bars && p.chart.bars.symbol === sym && subs(from).some((j) => !isUnsub(j) && names(j).includes(sym) && j.subscribe), sym + ', and its line');
      const none = !p.bars.live, n = asked.length; t += wait; yahoo().onmessage({ data: JSON.stringify({ type: 'pricing', message: pricing(sym, 50.25, t, 2) }) }); const shown = p.bars.live && p.bars.live.price; await rest();
      const asks = (k) => asked.slice(k).filter((x) => x.includes('/api/bars') && x.includes(sym)).length; first.push([none, shown, asks(n), p.bars.live && p.bars.live.price]);
      const m = asked.length; t += 70000; yahoo().onmessage({ data: JSON.stringify({ type: 'pricing', message: pricing(sym, 50.375, t, 2) }) }); await rest(); later.push([asks(m), p.bars.live.price]);
    }
    check('app: ... which the next ones do not: those bars are the poll\'s to bring', JSON.stringify(later) === '[[0,50.375],[0,50.375]]', JSON.stringify(later));
    check('app: the first print after a close is on the chart at once; where the last poll is over a minute old it also brings the evening\'s bars', JSON.stringify(first) === '[[true,50.25,0,50.25],[true,50.25,1,50.25]]', JSON.stringify(first)); }

  // ── indicators go with the trades, not with the polls ──
  let clock = Math.ceil((realNow() + skip) / 60000) * 60000 + 20000; Date.now = () => clock;
  const ind = (uid, id, len, tf) => ({ uid, id, params: { len }, colors: {}, tf }), at = (k) => p.chart.inds[k].out[p.chart.inds[k].def.outputs[0].k], end = (k) => at(k)[p.bars.t.length - 1], mean = (n) => p.bars.c.slice(-n).reduce((x, y) => x + y, 0) / n;
  p.cfg.inds = [ind('i1', 'sma', 3), ind('i2', 'rsi', 5), ind('i3', 'sma', 3, '1h'), ind('i4', 'sma', 3, '1d')]; // (the daily bars cannot be read)
  const said0 = sent.length; M.api.openChart('BTC-USD', '1m');
  await until(() => p.chart.bars && p.chart.bars.symbol === 'BTC-USD' && p.chart.inds.length === 4 && subs(said0).some((j) => j.type === 'subscribe' && names(j).includes('"ticker"')), 'the coin, its indicators and its line');
  const cb = socks.filter((x) => x.url.includes('coinbase')).pop(), trade = (px) => cb.onmessage({ data: JSON.stringify({ type: 'ticker', product_id: 'BTC-USD', price: String(px), time: new Date(clock).toISOString() }) });
  const again = p.recalc, wait = (ms) => new Promise((ok) => setTimeout(ok, ms)); let runs = 0; p.recalc = function (...a) { runs++; return again.apply(this, a); };
  const rsi0 = end(1); n0 = asked.length; for (let k = 0; k < 40; k++) { clock += 100; trade(190 + k * 0.1); }
  const during = runs; await until(() => runs, 'the indicators to follow'); await wait(20);
  check('app: a burst of trades moves the averages and the RSI once, shortly after', during === 0 && runs === 1 && p.bars.c.at(-1) === 193.9 && Math.abs(end(0) - mean(3)) < 1e-9 && end(1) < rsi0 - 10, JSON.stringify([during, runs, p.bars.c.at(-1), end(0), mean(3), rsi0, end(1)]));
  const legend = () => p.chart.lgRows.map((r) => (r.vals.innerHTML || r.vals.textContent || '').replace(/<[^>]*>/g, '')), first = legend()[0];
  clock += 100; trade(191); await until(() => runs === 2, 'the indicators to follow the next trade');
  check('app: ... which the legend says, and so on with the next', first === ((199.8 + 199.9 + 193.9) / 3).toFixed(2) && legend()[0] === mean(3).toFixed(2) && legend()[0] !== first, JSON.stringify([first, legend()[0], mean(3)]));
  const n1 = p.bars.t.length; clock += 60000; trade(195);
  check('app: a bar a trade has opened has its indicators at once, a higher timeframe\'s among them: no dash in the legend', p.bars.t.length === n1 + 1 && Math.abs(end(0) - mean(3)) < 1e-9 && end(1) > 0 && end(2) > 0 && !legend().slice(0, 3).some((x) => x === '' || x.includes('–')), JSON.stringify([p.bars.t.length - n1, end(0), mean(3), end(1), end(2), legend()]));
  check('app: ... without a request, and one whose bars could not be read still says so', asked.length === n0 && !!p.chart.inds[3].out.__error, JSON.stringify([asked.slice(n0), p.chart.inds[3].out]));
  gates.delete('BBB'); M.api.openChart('BBB', '1d'); await until(() => gates.has('BBB'), 'the request for BBB'); // the chart is blank ...
  let threw = ''; try { trade(196); clock += 60000; trade(197); } catch (e) { threw = String(e); }
  gates.get('BBB')(); await until(() => p.chart.bars && p.chart.bars.symbol === 'BBB' && p.chart.inds.length === 4 && p.chart.inds[0].out.__error === undefined && at(0).length === p.bars.t.length, 'BBB on the chart'); await wait(300);
  check('app: a trade of the symbol being left does no harm to the one that is loading', threw === '' && Math.abs(end(0) - mean(3)) < 1e-9 && p.bars.c.at(-1) > 500, JSON.stringify([threw, end(0), mean(3)]));
  delete p.recalc; p.cfg.inds = [];
  Date.now = realNow;
}
{
  // when a copy was read from the exchange feed stays with it, also through the shorter copies made from it
  const { getBatch, getBars } = await import('../web/js/data.js'), realFetch = globalThis.fetch, doc = (s) => ({ ...mkB('1d', s), t: days, o: days, h: days, l: days, c: days, v: days, fetched: 1234 });
  globalThis.fetch = async (url) => ({ ok: true, status: 200, json: async () => (String(url).includes('/api/batch') ? { bars: { QQQ: doc('QQQ') }, errors: {} } : doc('DIA')) });
  const one = await getBars('DIA', '1d', { maxAge: 0 }), cut = (await getBatch(['DIA'], '1d', { limit: 30, live: true })).bars.get('DIA'), many = (await getBatch(['QQQ'], '1d', { limit: 5, maxAge: 0 })).bars.get('QQQ');
  check('a series keeps the time it was read from the feed', one.fetched === 1234 && cut.t.length === 30 && cut.fetched === 1234 && many.fetched === 1234, JSON.stringify([one.fetched, cut.t.length, cut.fetched, many.fetched]));
  globalThis.fetch = realFetch;
}
// ── indicators while a higher timeframe is being read: they go on with the trades, and only the newest run counts ──
{
  const p = globalThis.__meridian.panels()[0], realFetch = globalThis.fetch, realNow = Date.now; let hold = false, waiting = [], ahead = 0;
  Date.now = () => realNow() + ahead;
  const made = (s, tf) => { const sec = tf === '1d' ? 86400 : 300, last = Math.floor(Date.now() / 1000 / sec) * sec, k = s === 'HTB' ? 1 : 500, b = { symbol: s, tf, t: [], o: [], h: [], l: [], c: [], v: [], meta: { name: s, tz: 'UTC', type: 'EQUITY', open: true, asof: last } };
    for (let i = 299; i >= 0; i--) { const t = last - i * sec, x = k * (130 + 8 * Math.sin(t / sec / 9)); b.t.push(t); b.v.push(10); for (const q of ['o', 'h', 'l', 'c']) b[q].push(x); } return b; };
  globalThis.fetch = async (url) => {
    const u = String(url), json = (j) => ({ ok: true, status: 200, json: async () => j });
    if (!u.includes('/api/bars')) return u.includes('/api/batch') ? json({ bars: {}, errors: {} }) : { ok: false, status: 404, json: async () => ({ error: 'no' }) };
    const q = new URL('http://x/' + u).searchParams; if (hold && q.get('tf') === '1d') await new Promise((ok) => waiting.push(ok));
    return json(made(q.get('symbol'), q.get('tf')));
  };
  const day = () => ({ uid: 'day', id: 'sma', params: { len: 20 }, tf: '1d', colors: {} }), answer = () => { hold = false; waiting.splice(0).forEach((ok) => ok()); };
  const val = (uid) => { const i = p.chart.inds.find((x) => x.uid === uid); return i ? i.out.value[p.bars.t.length - 1] : undefined; }, mean = () => p.bars.c.slice(-5).reduce((a, b) => a + b) / 5, is = (a, b) => Math.abs(a / b - 1) < 1e-9;
  p.cfg.inds = [{ uid: 'own', id: 'sma', params: { len: 5 }, colors: {} }, day()]; globalThis.__meridian.api.openChart('HTA', '5m');
  await until(() => p.bars && p.bars.symbol === 'HTA' && p.chart.inds.length === 2, 'a chart with an indicator of the day');
  ahead = 90000; hold = true; const old = p.bars, poll = p.load({ keepView: true });
  await until(() => p.bars !== old && waiting.length, 'a poll whose day bars are slow');
  p.bars.c[p.bars.c.length - 1] = 80000; p.moved(); await new Promise((ok) => setTimeout(ok, 400)); const moved = is(val('own'), mean());
  { const b = p.bars, t = b.t[b.t.length - 1] + 300; b.t.push(t); b.v.push(0); for (const q of ['o', 'h', 'l', 'c']) b[q].push(81000); } p.moved();
  check('app: while a higher timeframe is read again, the indicators follow trades and a new bar has its values at once', moved && is(val('own'), mean()) && val('day') > 0, [moved, val('own'), mean(), val('day')]);
  p.legendAction('remove', 'day'); await new Promise((ok) => setTimeout(ok, 20)); const gone = p.chart.inds.length; answer(); await poll; await new Promise((ok) => setTimeout(ok, 20));
  check('app: an indicator removed during that read stays removed', gone === 1 && p.chart.inds.map((x) => x.uid).join() === 'own', p.chart.inds.map((x) => x.uid));
  p.cfg.inds.push(day()); await p.compute(); hold = true; globalThis.__meridian.api.openChart('HTB', '5m');
  await until(() => p.bars && p.bars.symbol === 'HTB' && waiting.length, 'the next symbol'); const stale = p.chart.inds.length; answer();
  await until(() => p.chart.inds.length === 2, 'its indicators');
  check('app: another symbol\'s chart never shows the last one\'s indicator values', stale === 0 && is(val('own'), mean()) && val('day') < 200, [stale, val('own'), val('day')]);
  globalThis.fetch = realFetch; Date.now = realNow;
}
done('chart');
process.exit(); // the app's sockets and timers would keep node alive
