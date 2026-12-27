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
const reads = new Map();       // feed|step -> { at, from, rows: promise }

async function getJson(url) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), TIMEOUT);
  try {
    const r = await fetch(url, { signal: stop.signal, cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(timer); }
}
async function candles(feed, step, from, now) {
  const kind = feed.slice(0, 2), pair = feed.slice(3), row = (t, o, h, l, c) => [Number(t), Number(o), Number(h), Number(l), Number(c), Math.min(Number(t) + step, now)];
  let out;
  if (kind === 'cb') {
    const iso = (t) => new Date(t * 1000).toISOString();
    const d = await getJson(`https://api.exchange.coinbase.com/products/${encodeURIComponent(pair)}/candles?granularity=${step}&start=${iso(from)}&end=${iso(now)}`);
    out = d.map(([t, l, h, o, c]) => row(t, o, h, l, c));
  } else {
    const d = await getJson(`https://api.kraken.com/0/public/OHLC?pair=${encodeURIComponent(pair)}&interval=${step / 60}&since=${from - 1}`);
    if (d.error && d.error.length) throw new Error(d.error[0]);
    const key = Object.keys(d.result).find((k) => k !== 'last');
    out = (d.result[key] || []).filter((x) => Number(x[7]) > 0).map(([t, o, h, l, c]) => row(t, o, h, l, c)); // Kraken repeats the last price through minutes without a trade
  }
  return out.filter((r) => r[0] >= from - step && r.slice(1, 5).every((x) => x > 0)).sort((a, b) => a[0] - b[0]);
}
// Rows from `from` to now that fit bars of `sec` seconds, or null when the stretch is too long to
// read in one request. One read per pair and step is shared by every chart, for FRESH seconds.
export function recent(feed, from, sec, now = Date.now() / 1000) {
  const kind = feed.slice(0, 2), step = STEPS[kind].find((s) => sec % s === 0 && (now - from) / s <= MOST[kind]);
  if (!step) return null;
  const key = `${feed}|${step}`, hit = reads.get(key);
  if (hit && now - hit.at < FRESH && hit.from <= from) return hit.rows;
  const start = Math.floor((now - MOST[kind] * step) / step) * step, rec = { at: now, from: start };
  rec.rows = candles(feed, step, start, Math.floor(now));
  reads.set(key, rec);
  rec.rows.catch(() => { if (reads.get(key) === rec) reads.delete(key); });
  return rec.rows;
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
export function forget() { reads.clear(); minutes.clear(); } // for tests
