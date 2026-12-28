// Coins, live. Yahoo's coin prices run 5-20 s behind and are polled; the exchange they agree with
// (Coinbase, else Kraken: see tools/coin_feeds.py) pushes each trade in about 0.05 s. This file
// knows which pair a coin follows, reads the exchange's own recent candles, and joins them, with the
// minutes built from streamed trades, to the end of a polled series. The sockets are in stream.js.
import { COIN_FEEDS } from './coinfeeds.js';

const NAMES = { cb: 'Coinbase', kr: 'Kraken', yh: 'Yahoo' };
// 'ZEC-USD' -> 'cb:ZEC-USD' or 'kr:NAME/USD'; null when no exchange pair is known for it.
export function feedOf(symbol) {
  const s = String(symbol || '').toUpperCase(), f = Object.hasOwn(COIN_FEEDS, s) ? COIN_FEEDS[s] : null;
  return !f ? null : f === 'cb' ? 'cb:' + s : f === 'kr' ? `kr:${s.slice(0, -4)}/USD` : f;
}
export const feedName = (feed) => NAMES[String(feed).slice(0, 2)] || '';

// ── recent candles from the exchange ──
// A row is [start, open, high, low, close, known to]: times in UTC seconds; `known to` is how far
// into its bar the row reaches (the newest one may still be forming).
const STEPS = { cb: [60, 300, 900, 3600, 21600, 86400], kr: [60, 300, 900, 1800, 3600, 14400, 86400] };
const MOST = { cb: 290, kr: 700 };
export const FRESH = 45;       // seconds a read is used for; streamed trades cover what comes after it
const TIMEOUT = 4000;          // ms: a chart does not wait longer than this for the exchange
const MISSED = 12;             // s: a read that failed is not tried again for so long after it began, and if it ran into
                               // TIMEOUT no other of that exchange is (one chart can want three, and would wait for each)
const reads = new Map();       // feed|step, or feed|step|start for a page further back -> { from, until, rows: promise }
const silent = new Map();      // exchange -> when it may be asked again

async function getJson(url) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), TIMEOUT);
  try {
    const r = await fetch(url, { signal: stop.signal, cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(timer); }
}
async function candles(feed, step, from, end, now = end) {
  const kind = feed.slice(0, 2), pair = feed.slice(3), row = (t, o, h, l, c) => [Number(t), Number(o), Number(h), Number(l), Number(c), Math.min(Number(t) + step, now)];
  let out;
  if (kind === 'cb') {
    const iso = (t) => new Date(t * 1000).toISOString();
    const d = await getJson(`https://api.exchange.coinbase.com/products/${encodeURIComponent(pair)}/candles?granularity=${step}&start=${iso(from)}&end=${iso(end)}`);
    out = d.map(([t, l, h, o, c]) => row(t, o, h, l, c));
  } else {
    const d = await getJson(`https://api.kraken.com/0/public/OHLC?pair=${encodeURIComponent(pair)}&interval=${step / 60}&since=${from - 1}`);
    if (d.error && d.error.length) throw new Error(d.error[0]);
    const key = Object.keys(d.result).find((k) => k !== 'last');
    out = (d.result[key] || []).filter((x) => Number(x[7]) > 0).map(([t, o, h, l, c]) => row(t, o, h, l, c)); // Kraken repeats the last price through minutes without a trade
  }
  return out.filter((r) => r[0] >= from - step && r.slice(1, 5).every((x) => x > 0)).sort((a, b) => a[0] - b[0]);
}
function read(key, until, now, feed, step, from, end) {
  const rec = { made: now, from, until, rows: now < silent.get(feed) ? Promise.reject(new Error(`${feedName(feed)} did not answer`)) : candles(feed, step, from, end, now) };
  reads.set(key, rec);
  rec.rows.then((x) => { if (!x.length) rec.until = Math.min(rec.until, now + FRESH); }, () => {});
  rec.rows.catch((e) => { rec.until = now + MISSED; if (e.name === 'AbortError') silent.set(feed, now + MISSED); });
  return rec.rows;
}
// Rows from `from` to now that fit bars of `sec` seconds, or null when the stretch is too long to
// read in one request. One read per pair and step is shared by every chart, for FRESH seconds.
export function recent(feed, from, sec, now = Date.now() / 1000, since = 0) {
  const kind = feed.slice(0, 2), step = STEPS[kind].find((s) => sec % s === 0 && (now - from) / s <= MOST[kind]);
  if (!step) return null;
  const key = `${feed}|${step}`, hit = reads.get(key);
  if (hit && now < hit.until && hit.from <= from && (hit.made >= since || hit.until < hit.made + FRESH)) return hit.rows;
  return read(key, now + FRESH, now, feed, step, Math.floor((now - MOST[kind] * step) / step) * step, Math.floor(now));
}
// Coinbase's rows of a stretch before that one, by whole pages. A page read a minute after its end is kept: its candles are over.
async function earlier(feed, step, from, to, now) {
  const len = MOST.cb * step, out = [];
  for (let a = Math.floor(from / len) * len; a < to; a += len) {
    const key = `${feed}|${step}|${a}`, hit = reads.get(key);
    out.push(...await (hit && now < hit.until ? hit.rows : read(key, now > a + len + 60 ? Infinity : now + FRESH, now, feed, step, a, a + len - step)));
  }
  return out;
}

// The close of one UTC day (given by its start, in seconds) on the coin's exchange, or 0.
export async function closeOf(feed, day) {
  if (!STEPS[feed.slice(0, 2)]) return 0;
  const r = (await candles(feed, 86400, day, day + 86400)).find((x) => x[0] === day);
  return r ? r[4] : 0;
}

// ── minutes built from streamed trades ──
const minutes = new Map(); // feed -> Map(minute start -> row)
// `first`: the first trade since subscribing. What was kept before it may end in a hole, so it goes.
export function note(feed, px, tMs, first = false) {
  if (!(px > 0) || !(tMs > 0)) return;
  if (first) minutes.delete(feed);
  let m = minutes.get(feed); if (!m) minutes.set(feed, (m = new Map()));
  const at = tMs / 1000, k = Math.floor(at / 60) * 60, r = m.get(k);
  if (!r) { m.set(k, [k, px, px, px, px, at]); if (m.size > 400) m.delete(m.keys().next().value); return; }
  if (px > r[2]) r[2] = px;
  if (px < r[3]) r[3] = px;
  if (at >= r[5]) { r[4] = px; r[5] = at; }
}
export const noted = (feed, from = 0) => [...(minutes.get(feed) || new Map()).values()].filter((r) => r[0] >= from).sort((a, b) => a[0] - b[0]);

// ── joined onto a series ──
// Rows (in time order) onto the end of series `b`, in place: bars it lacks are added (without volume:
// one exchange's is not comparable with Yahoo's total), its last bar takes the rows' range, and
// their close when they know more than `asof`. Its other bars are left alone.
export function mergeRows(b, rows, sec, asof) {
  const open = new Set([b.t[b.t.length - 1]]); // the bars rows may still change
  for (const [t, o, hi, lo, c, to] of rows) {
    const k = Math.floor(t / sec) * sec;
    let i = b.t.length; while (i > 0 && b.t[i - 1] > k) i--;
    if (i > 0 && b.t[i - 1] === k) {
      i--; if (!open.has(k)) continue;
      if (hi > b.h[i]) b.h[i] = hi;
      if (lo < b.l[i]) b.l[i] = lo;
      if (to > asof) b.c[i] = c;
      if (b.c[i] > b.h[i]) b.h[i] = b.c[i];
      if (b.c[i] < b.l[i]) b.l[i] = b.c[i];
    } else if (i > 0) {
      b.t.splice(i, 0, k); b.o.splice(i, 0, o); b.h.splice(i, 0, hi); b.l.splice(i, 0, lo); b.c.splice(i, 0, c); b.v.splice(i, 0, 0);
      open.add(k);
    }
  }
}
// Yahoo keeps six decimals. Of a coin at 0.000003 that is one figure: it closes at 3e-06 day after day, and a move of a
// tenth is lost or doubled. The bars of such a coin are its exchange's own, for as far back as one request reaches, or to
// `since` (s) and a page before it, from which the averages start (a paper bot's record, which must not change behind it).
// meta.exact: the first of them; meta.coarse: there are none (the exchange did not answer), and no rule should be judged.
const COARSE = 1e-4; // (from here down a step of the sixth decimal is over 1%)
export const tiny = (symbol, px) => px < COARSE && !!feedOf(symbol);
export async function refine(b, sec, clock = () => Date.now() / 1000, since = Infinity) {
  const feed = feedOf(b.symbol), n = b.t.length;
  if (!n || !feed) return b;
  const kind = feed.slice(0, 2), step = STEPS[kind].filter((s) => sec % s === 0).pop(), now = clock(), near = Math.ceil((now - (MOST[kind] - 1) * step) / sec) * sec;
  const from = kind === 'cb' ? Math.min(near, Math.max(b.t[0], Math.floor(since / sec) * sec - MOST.cb * sec)) : near; // (Kraken has no older ones to ask for)
  if (!b.c.some((c, i) => (i === n - 1 || b.t[i] >= from) && c < COARSE)) return b;
  let rows = [];
  try { rows = await recent(feed, near, sec, now, b.t[n - 1]); if (from < near) rows = [...await earlier(feed, step, from, near, now), ...rows]; } catch { rows = []; }
  const own = new Map(); // bar start -> [open, high, low, close, known to]
  for (const [t, o, hi, lo, c, to] of rows) {
    const k = Math.floor(t / sec) * sec, r = own.get(k); if (k < from) continue;
    if (!r) own.set(k, [o, hi, lo, c, to]); else { r[1] = Math.max(r[1], hi); r[2] = Math.min(r[2], lo); r[3] = c; r[4] = to; }
  }
  const out = { ...b }, first = b.t.findIndex((t) => own.has(t)); delete out.a; // coins pay no dividends: adjusted = close
  if (first < 0) { out.meta = { ...b.meta, coarse: true }; return out; }
  out.meta = { ...b.meta, exact: b.t[first] };
  for (const k of ['o', 'h', 'l', 'c']) out[k] = b[k].slice();
  let r = null; // a bar without a candle (nobody traded, or it is newer than the read) stands at the last price
  for (let i = first; i < n; i++) { r = own.get(b.t[i]) || [r[3], r[3], r[3], r[3], r[4]]; [out.o[i], out.h[i], out.l[i], out.c[i]] = r; }
  // Yahoo's newest price has all its figures: where it is the later one, it is the newest bar's
  if (b.meta.asof > r[4]) { const c = out.c[n - 1] = b.c[n - 1]; out.h[n - 1] = Math.max(r[1], c); out.l[n - 1] = Math.min(r[2], c); }
  return out;
}
// Start reading what freshen will want, beside the series' own request.
export function warm(symbol) { const f = feedOf(symbol); if (f) { const p = recent(f, Date.now() / 1000 - 3600, 60); if (p) p.catch(() => {}); } }

// A coin's polled series brought up to now from its exchange. Always a copy (its arrays may be shared
// with the exchange-bars view backtests read). If the exchange cannot be read, the streamed minutes
// still count; `gap` marks a series too old to join up, which then must not follow trades either.
export async function freshen(b, sec, clock = () => Date.now() / 1000) {
  const feed = feedOf(b.symbol), n = b.t.length;
  if (!feed || !n) return b;
  const out = { ...b, meta: { ...b.meta } }; delete out.a; // coins pay no dividends: adjusted = close
  for (const k of ['t', 'o', 'h', 'l', 'c', 'v']) out[k] = b[k].slice();
  const asof = b.meta.asof || Math.min(clock(), b.t[n - 1] + sec), from = Math.floor((asof - 300) / 60) * 60, ask = recent(feed, from, sec);
  let rows = null;
  if (ask) { try { rows = await ask; } catch { /* the streamed minutes, or nothing */ } }
  const now = clock(), mine = noted(feed, from), last = rows && rows.length ? rows[rows.length - 1] : null;
  // joined if the exchange answered, or nothing much is missing, or the streamed minutes reach back far enough
  if (!rows && now - asof > 180 && !(mine.length && mine[0][0] <= asof)) { out.gap = true; return out; }
  // streamed minutes only after what the exchange already told: its candles are complete
  const all = [...(rows || []).filter((r) => r[5] > from), ...mine.filter((r) => !last || r[5] > last[5])];
  const before = out.c[n - 1];
  if (all.some((r) => r[4] > before * 5 || r[4] < before / 5)) { out.gap = true; return out; } // not the same coin any more
  mergeRows(out, all, sec, asof);
  for (const r of all) if (r[5] > (out.meta.asof || 0)) out.meta.asof = Math.min(now, r[5]);
  return out;
}
export function forget() { reads.clear(); silent.clear(); minutes.clear(); } // for tests
