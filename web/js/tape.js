// The session of a New York stock or fund as this page has heard it: one-minute bars made from the quotes Yahoo
// pushes (stream.js), each its last trade, at most one a second, with the volume of the day so far. Against the
// exchange's own minutes of 2026-12-28, 9:30 to 9:45, their open, high, low and close were 0 to 3 hundredths of a
// percent off (medians of eight stocks and funds), and the volume within 1%.
//
// They go onto the end of a series (grow) that stops before the present: the shared page's files stop at its last build,
// ten minutes ago or more, and the first answers of a session have no bar of it yet. Only trades, and only where none
// is missing in between: a tape begins when the line starts to listen to a symbol, and again after a break.
import { tzOffset, dayClose } from './static.js';
import { place } from './days.js';

const NY = 'America/New_York', DAY = 86400, OPEN = 570 * 60, TYPES = ['EQUITY', 'ETF'];
const SPAN = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400 };
const HOLE = 20;   // s: a line that was cut off for no longer than this goes on with its tapes
const SLACK = 60;  // s: a tape may begin so long after the last trade a series knows
const MISSED = 60; // s: a series that knows a trade so much newer than the tape's newest says that the tape missed it
const LATE = 180;  // s: the newest minutes of an answer can lack trades that it knows of; older ones, or read later than this, do not
const KEEP = 800;  // minutes: two sessions
const tapes = new Map(); // symbol -> { since, deaf, day, to, px, prev, vol, hi, lo, n, rows }
let count = 0;

const dayAt = (utc) => Math.floor((utc + tzOffset(NY, utc)) / DAY) * DAY;
const utcOf = (wall) => wall - tzOffset(NY, wall + 18000);

// The line began to listen to a symbol at `now` (UTC seconds), or does so again.
export function listen(sym, now) {
  const tp = tapes.get(sym);
  if (tp && tp.deaf && now - tp.deaf <= HOLE) { tp.deaf = 0; return; }
  tapes.set(sym, { since: now, deaf: 0, day: 0, to: 0, px: 0, prev: 0, vol: -1, hi: 0, lo: 0, n: 0, rows: [] });
}
export function leave(sym, at) { const tp = tapes.get(sym); if (tp && !tp.deaf) tp.deaf = at; } // the connection is gone: it has heard nothing since `at`
export const drop = (sym) => tapes.delete(sym); // it no longer listens to it
export const forget = () => tapes.clear(); // for tests
export function tapeOf(sym, now = Date.now() / 1000) {
  const tp = tapes.get(sym);
  if (tp && tp.deaf && now - tp.deaf > HOLE) { tapes.delete(sym); return null; }
  return tp || null;
}

// One trade of the regular session: its price and time, with the day's volume (`vol`) and the close before (`prev`). The
// day's high and low (`hi`, `lo`) come only with a quote that has just moved one of them, perhaps by a trade between two quotes.
export function hear(sym, px, at, { vol = 0, prev = 0, hi = 0, lo = 0 } = {}) {
  const tp = tapes.get(sym);
  if (!tp || !(px > 0) || at < tp.to || at < Math.floor(tp.since / 60) * 60) return;
  const w = at + tzOffset(NY, at), day = Math.floor(w / DAY) * DAY, close = day + dayClose(sym, day);
  if (w < day + OPEN) return;
  if (day !== tp.day) { // heard from its open on, a day has all of its volume and both of its extremes on the tape
    const all = tp.since <= utcOf(day + OPEN) + 2;
    tp.day = day; tp.vol = all ? 0 : -1; tp.hi = tp.lo = all ? px : 0;
  }
  // (the closing print belongs to the session's last minute; the exchange's minutes leave the volume of the closing auction out)
  const t = Math.floor(Math.min(w, close - 1) / 60) * 60, dv = vol > 0 && tp.vol >= 0 && w < close ? Math.max(0, vol - tp.vol) : 0;
  let r = tp.rows[tp.rows.length - 1];
  if (!r || r.t < t) { r = { day, t, o: px, h: px, l: px, c: px, v: 0, cum: 0, to: at }; tp.rows.push(r); if (tp.rows.length > KEEP) { tp.rows.shift(); tp.since = utcOf(tp.rows[0].t); } }
  r.h = Math.max(r.h, px, tp.hi > 0 && hi > tp.hi ? hi : px); r.l = Math.min(r.l, px, lo > 0 && lo < tp.lo ? lo : px);
  if (hi > 0) tp.hi = hi;
  if (lo > 0) tp.lo = lo;
  if (vol > 0) tp.vol = r.cum = vol;
  r.v += dv; r.c = px; r.to = tp.to = at; tp.px = px; if (prev > 0) tp.prev = prev;
  tp.n = ++count;
}

// What was heard after series `b` was read, onto its end, in place: true if that changed it. `b.meta.asof` is the newest
// trade it holds and moves on with it; `b.heard` notes how much of the tape is on it, and `from` what moment (on the exchange's
// clock) its bars are the trades heard here. For a series on exchange bars only (a live
// estimate at its end is the business of static.js), New York's stocks and funds.
//   • the rest of the day the series ends with, if the tape began no later than the series ends (the newest daily bar takes
//     the newest price of its day in any case);
//   • a later day, if the tape has it from the open on and nothing lies between the two (days.js, place: a session that
//     the series missed, a split).
export function grow(b, now = Date.now() / 1000) {
  const m = b.meta || {}, n = b.t.length, tp = n && !b.live && m.asof > 0 && m.tz === NY && TYPES.includes(m.type) ? tapeOf(b.symbol, now) : null;
  if (!tp || !tp.rows.length || (b.heard && b.heard.n === tp.n)) return false;
  const at = m.asof, said = dayAt(at), long = !SPAN[b.tf] && b.tf !== '1d';
  if (at > Math.max(tp.since, tp.to) + MISSED && now - at > MISSED) { tapes.delete(b.symbol); listen(b.symbol, now); return false; }
  const whole = tp.since <= at + SLACK;
  const copied = b.fetched || m.snapshot || now, wall = (u) => u + tzOffset(NY, u);
  let last = long ? said : Math.floor(b.t[n - 1] / DAY) * DAY, read = whole && said === last ? Infinity : copied, got = false, since = wall(Math.max(at, tp.since));
  if (said === last && (whole || !SPAN[b.tf])) {
    // the last minutes before `at` are gone through again, once
    const from = b.heard || !SPAN[b.tf] || copied - at > LATE ? Infinity : Math.max(b.t[n - 1], wall(at) - LATE);
    for (const r of tp.rows) if (r.day === last && (r.to >= at || r.t >= from) && onto(b, r, at, long, n, tp.since)) got = true;
  }
  if (!long) {
    for (const day of new Set(tp.rows.map((r) => r.day))) {
      if (day <= last) continue;
      if (tp.since > utcOf(day + OPEN) + 2 || !begins(b, day, tp, read, now)) break;
      for (const r of tp.rows) if (r.day === day) onto(b, r, at, long, n, tp.since);
      if (!got) since = day + OPEN;
      last = day; read = Infinity; got = true;
    }
  }
  if (!got) return false;
  if (tp.to < at && b.t.length > n && m.last > 0) close(b, m.last); // (the answer knows a newer price than it has bars, and than the line has brought)
  b.heard = { n: tp.n, day: tp.day, cum: tp.vol, from: b.heard ? b.heard.from : since };
  b.meta = { ...m, asof: Math.max(at, tp.to), last: tp.to >= at ? tp.px : m.last };
  b.tick = Math.max(b.tick || 0, tp.to); delete b.now;
  return true;
}
function close(b, v) {
  const i = b.c.length - 1;
  if (b.a) b.a[i] *= v / b.c[i];
  b.c[i] = v; if (v > b.h[i]) b.h[i] = v; if (v < b.l[i]) b.l[i] = v;
}
// One minute onto the bar it belongs to: the newest one or the next. `n`: how many bars the series had; `since`: when the tape began.
function onto(b, r, at, long, n, since) {
  const i = b.t.length - 1, sec = SPAN[b.tf], start = long ? b.t[i] : !sec ? r.day : r.day + OPEN + Math.floor((r.t - r.day - OPEN) / sec) * sec;
  if (start < b.t[i]) return false;
  if (start > b.t[i]) {
    b.t.push(start); b.o.push(r.o); b.h.push(r.h); b.l.push(r.l); b.c.push(r.c); b.v.push(r.v); if (b.a) b.a.push(r.c);
    return true;
  }
  if (r.h > b.h[i]) b.h[i] = r.h;
  if (r.l < b.l[i]) b.l[i] = r.l;
  if (r.to >= at || i >= n) close(b, r.c);
  // the volume the bar does not have yet: by the day's total when it was last here, else by how much of what was heard of the minute came after `at`
  const from = Math.max(utcOf(r.t), since), more = i >= n ? r.v : b.heard && b.heard.day === r.day ? r.cum - Math.max(b.heard.cum, r.cum - r.v) : r.to > at ? r.v * Math.min(1, (r.to - at) / Math.max(1, r.to - from)) : 0;
  b.v[i] = !sec && !long ? Math.max(b.v[i], r.cum) : sec === 60 && !b.heard && i < n && from > since ? Math.max(b.v[i], r.v) : b.v[i] + Math.max(0, Math.round(more));
  return true;
}
// May day `day` follow the last one of the series? By the rule of the Markets view and the watchlist (days.js).
function begins(b, day, tp, read, now) {
  const of = (i) => Math.floor(b.t[i] / DAY) * DAY, n = b.t.length, end = of(n - 1), said = dayAt(b.meta.asof) === end && b.meta.last > 0;
  let i = n - 1; while (i >= 0 && of(i) === end) i--;
  // the official close of that day, which the last intraday bar can miss: by up to 1% on a busy last minute, and by as much on
  // a short day, whose last hourly row holds trades from after the close. If it was read after the close, the quote says what it was
  const near = (x, k) => Math.abs(x / b.c[n - 1] - 1) < k, done = SPAN[b.tf] && read >= utcOf(end + dayClose(b.symbol, end)) + 1800;
  const c = said && near(b.meta.last, 0.05) ? b.meta.last : done && near(tp.prev, 0.03) ? tp.prev : b.c[n - 1], days = i < 0 ? [end] : [of(i), end];
  const p = place({ sym: b.symbol, type: b.meta.type, p: { t: days, c: i < 0 ? [c] : [b.c[i], c] }, f: read }, { price: tp.px, day, prev: tp.prev, at: tp.to, asof: now });
  return !!p && p.t.length === days.length + 1 && p.c[p.c.length - 2] === c;
}
