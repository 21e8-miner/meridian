// Data backend for the shared static site (GitHub Pages), where there is no Meridian server.
//
// Exchange history comes from a snapshot a scheduled job publishes next to the page
// (data/<tf>/<symbol>.json, see tools/snapshot.py). The page then brings each series up to the
// second by itself, projecting from Hyperliquid, which a browser is allowed to read directly.
//
// The functions below are a line-for-line port of the live-fill code in server.py. Keep the two in
// step: tests/parity.mjs runs both on the same inputs and compares the results.

const HL = 'https://api.hyperliquid.xyz/info';
export const SEC = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '1d': 86400 };
const STOCK_TYPES = ['EQUITY', 'ETF'];
const MAX_PROXY_MINUTES = 15000;
const ANCHOR_SLACK = 120; // seconds the shared 1-minute anchor may sit behind a chart's own newest print (server.py: fresh_anchor)
import { usLastClose, usHoliday, usEarlyClose, usCloseMin, dayCloseSec, futuresHalt, weekday } from './calendar.js';
import { tapeOf, grow } from './tape.js';

const LAG_MIN = 20;

export function round(x) { const a = Math.abs(x); return Number(x.toFixed(a >= 100 ? 3 : a >= 1 ? 4 : 8)); }
export function hlCoin(symbol) { const s = String(symbol).trim(); return s.slice(0, 4).toLowerCase() === 'xyz:' && s.length > 4 ? 'xyz:' + s.slice(4).toUpperCase() : null; }
const isCrypto = (s) => s.endsWith('-USD') || s.endsWith('-USDT');

// ── time zones: seconds to add to a UTC time to get the wall clock there ──
const offCache = new Map(), fmts = new Map();
export function tzOffset(tz, utc) {
  const key = tz + '|' + Math.floor(utc / 3600); // by the hour, not the day: a clock change happens inside a UTC day
  let off = offCache.get(key);
  if (off === undefined) {
    let f = fmts.get(tz);
    if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); fmts.set(tz, f); }
    const p = {}; for (const x of f.formatToParts(new Date(Math.floor(utc) * 1000))) p[x.type] = Number(x.value);
    off = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000 - Math.floor(utc);
    offCache.set(key, off);
  }
  return off;
}
export function wallFn(tz) { let zone = tz || 'America/New_York'; try { tzOffset(zone, 0); } catch { zone = 'America/New_York'; } return (utc) => Math.floor(utc) + tzOffset(zone, utc); }

// ── market sessions (server.py: session_open) ──
// Regular hours of the other markets listed, by ticker suffix: [time zone, open, close] in local
// minutes of the day (server.py: WORLD_SESSIONS; lunch breaks count as open, holidays are not known).
const WORLD_SESSIONS = {
  '.T': ['Asia/Tokyo', 540, 930], '.HK': ['Asia/Hong_Kong', 570, 960], '.L': ['Europe/London', 480, 990],
  '.DE': ['Europe/Berlin', 540, 1050], '.PA': ['Europe/Paris', 540, 1050], '.AS': ['Europe/Amsterdam', 540, 1050],
  '.MC': ['Europe/Madrid', 540, 1050], '.MI': ['Europe/Rome', 540, 1050], '.SW': ['Europe/Zurich', 540, 1050],
  '.ST': ['Europe/Stockholm', 540, 1050], '.AX': ['Australia/Sydney', 600, 960], '.NS': ['Asia/Kolkata', 555, 930],
  '.TO': ['America/Toronto', 570, 960], '.KS': ['Asia/Seoul', 540, 930],
};
const WORLD_INDEX = { '^N225': '.T', '^HSI': '.HK', '^FTSE': '.L', '^GDAXI': '.DE', '^STOXX50E': '.DE', '^FCHI': '.PA', '^AXJO': '.AX', '^BSESN': '.NS', '^GSPTSE': '.TO', '^KS11': '.KS' };
export function worldSession(symbol) {
  let key = WORLD_INDEX[symbol];
  if (key === undefined) { const i = symbol.lastIndexOf('.'); key = i > 0 ? symbol.slice(i) : null; }
  return (key && WORLD_SESSIONS[key]) || null;
}
// CME's coin futures do not stop for the night or for most of the weekend (server.py: COIN_FUTURES).
const COIN_FUTURES = ['BTC', 'MBT', 'ETH', 'MET', 'SOL', 'XRP'];
export const coinFuture = (symbol) => symbol.endsWith('=F') && COIN_FUTURES.includes(symbol.slice(0, -2).toUpperCase());
// The trade date (its midnight) of a future's trade at wall-clock time w: it begins at 18:00 the evening
// before, and what trades on a weekend belongs to Monday; and when the trade date of the daily bar at t begins.
export function tradeDay(w) { const n = Math.floor((w + 6 * 3600) / 86400), wd = weekday(n); return (n + (wd >= 5 ? 7 - wd : 0)) * 86400; }
export const tradeDayStart = (t) => t - (weekday(Math.floor(t / 86400)) === 0 ? 54 : 6) * 3600;

export function sessionOpen(symbol, utc = Date.now() / 1000, lag = LAG_MIN) {
  if (isCrypto(symbol) || hlCoin(symbol)) return true;
  const w = worldSession(symbol);
  if (w) { // another market: its own clock, not New York's
    const loc = new Date((Math.floor(utc) + tzOffset(w[0], utc)) * 1000), m = loc.getUTCHours() * 60 + loc.getUTCMinutes();
    return (loc.getUTCDay() + 6) % 7 < 5 && (lag ? w[1] - 5 : w[1]) <= m && m <= w[2] + lag;
  }
  const d = new Date((Math.floor(utc) + tzOffset('America/New_York', utc)) * 1000);
  const wd = (d.getUTCDay() + 6) % 7, mins = d.getUTCHours() * 60 + d.getUTCMinutes(); // Monday = 0
  const day = Math.floor(d.getTime() / 86400000); // the New York date, as calendar.js counts days
  if (symbol.endsWith('=F')) {
    const coin = coinFuture(symbol), evening = mins >= 18 * 60;
    if (wd === 5) return coin && mins < lag && futuresHalt(symbol, day - 1) !== 0; // (a coin future's feed ends with Friday: its last minutes are still arriving)
    if (wd === 6 && !(evening || coin)) return false;
    if ((wd === 6 || evening) && futuresHalt(symbol, day + 1) === 0) return false; // no evening session into a day the exchange is shut
    const halt = futuresHalt(symbol, day);
    if (halt !== null && (halt ? halt + lag : 0) <= mins && mins < 18 * 60) return false; // a holiday: shut, or halted early, until the evening
    if (wd === 4) return coin ? halt !== 0 : mins < 17 * 60 + lag;
    return coin || wd === 6 || !(17 * 60 + lag <= mins && mins < 18 * 60);
  }
  if (symbol.endsWith('=X')) {
    if (wd === 5) return false;
    if (wd === 6) return mins >= 17 * 60;
    if (wd === 4) return mins < 17 * 60 + lag;
    return true;
  }
  if (wd >= 5 || usHoliday(day)) return false;
  return (lag ? 9 * 60 + 25 : 9 * 60 + 30) <= mins && mins <= usCloseMin(day) + lag;
}
// Seconds from a daily bar's time to its session's close (server.py: day_close_sec): the US calendar's
// 16:00 or 13:00, or for a stock of another market that market's own close.
export function dayClose(symbol, t) { const w = worldSession(symbol); return w ? w[2] * 60 : dayCloseSec(t); }
// What the US calendar says about today for this instrument (server.py: market_day):
// { holiday: name } when its market is shut for one, { early: closing minute } on a short day, else {}.
export function marketDay(symbol, utc = Date.now() / 1000) {
  if (isCrypto(symbol) || hlCoin(symbol) || worldSession(symbol) || symbol.endsWith('=X')) return {};
  const day = Math.floor((Math.floor(utc) + tzOffset('America/New_York', utc)) / 86400);
  if (symbol.endsWith('=F')) { const halt = futuresHalt(symbol, day); return halt === null ? {} : halt === 0 ? { holiday: usHoliday(day) } : { early: halt }; }
  const name = usHoliday(day);
  return name ? { holiday: name } : usEarlyClose(day) ? { early: 13 * 60 } : {};
}

// ── the live fill (server.py: live_anchor, anchor_from_1m, _merge_minutes, splice_live, stock_minutes, splice_ext) ──
export function liveAnchor(data, tf) {
  const T = data.t, V = data.v;
  let k = T.length - 1;
  while (k >= 0 && !V[k] && (k === 0 || (data.o[k] === data.c[k] && data.c[k] === data.c[k - 1]))) k--;
  if (k < 0) return null;
  const asof = data.meta.asof, asofW = asof ? wallFn(data.meta.tz)(asof) : null;
  if (tf === '1d') {
    const close = T[k] + (coinFuture(data.symbol) ? 18 : 17) * 3600, live = asofW !== null && tradeDayStart(T[k]) <= asofW && asofW < close;
    return [k, live ? asofW : close];
  }
  const end = T[k] + SEC[tf];
  return [k, asofW !== null && asofW >= T[k] ? Math.min(end, asofW) : end];
}

export function anchorFrom1m(m1) {
  const T = m1.t, C = m1.c, V = m1.v;
  let k = T.length - 1;
  while (k >= 0 && !V[k]) k--;
  if (k < 0) return null;
  const asof = m1.meta.asof, asofW = asof ? wallFn(m1.meta.tz)(asof) : null;
  if (asofW !== null && asofW < T[k] + 60 && k > 0) k--;
  return [T[k] + 60, C[k]];
}

// When the regular session's last bar (starting at t) ends (server.py: session_end): the calendar's
// close, not t plus the interval. Hourly stock bars sit on the 09:30 grid, so the last one holds half an hour.
export function sessionEnd(symbol, t, tf) {
  if (tf === '1d') return t + dayClose(symbol, t);
  const end = t + SEC[tf], close = Math.floor(t / 86400) * 86400 + dayClose(symbol, t);
  return t < close ? Math.min(end, close) : end;
}
// The shared 1-minute anchor, or null when that copy is behind the chart's own bars (server.py:
// fresh_anchor): minutes projected from an old anchor would put the proxy's range into real bars.
export function freshAnchor(anchor, data, k, own, tf) {
  if (!anchor) return null;
  const start = tf === '1d' ? tradeDayStart(data.t[k]) : data.t[k]; // where bar k begins
  const floor = data.meta.asof ? Math.max(start, own - ANCHOR_SLACK) : start;
  return anchor[0] >= floor ? anchor : null;
}

// wall-clock time -> is that minute inside the instrument's regular session, the close excluded (server.py: _regular_fn)
export function regularFn(symbol) {
  const w = worldSession(symbol), days = new Map();
  return (wt) => {
    const n = Math.floor(wt / 86400);
    if (!days.has(n)) days.set(n, weekday(n) >= 5 || (!w && usHoliday(n)) ? null : w ? [w[1], w[2]] : [9 * 60 + 30, usCloseMin(n)]);
    const span = days.get(n), m = Math.floor((wt - n * 86400) / 60);
    return span !== null && span[0] <= m && m < span[1];
  };
}
// With `origin`, samples from that time on sit on a grid starting there (the bars after a close inside bar k's interval)
// except the minutes of a later regular session, which are on data's grid again (an old copy of the series under
// current minutes: sessions close at the same minute of the hour, so one origin serves every stretch).
export function mergeMinutes(data, k, mins, tf, origin = null) {
  const interval = SEC[tf], daily = tf === '1d';
  const regular = origin !== null && !daily ? regularFn(data.symbol) : null;
  const T = data.t.slice(0, k + 1), O = data.o.slice(0, k + 1), H = data.h.slice(0, k + 1), L = data.l.slice(0, k + 1), C = data.c.slice(0, k + 1), V = data.v.slice(0, k + 1);
  const flags = [];
  let partial = false;
  for (const [wt, o0, h0, l0, c0, v, est] of mins) {
    const o = round(o0), h = round(h0), l = round(l0), c = round(c0);
    const g = origin !== null && wt >= origin && !(regular && regular(wt)) ? origin : T[k];
    const b = daily ? tradeDay(wt) : g + Math.floor((wt - g) / interval) * interval;
    const last = T.length - 1;
    if (b <= T[last]) {
      H[last] = Math.max(H[last], h, c); L[last] = Math.min(L[last], l, c); C[last] = c; V[last] += v;
      if (last === k) partial = true; else flags[flags.length - 1] = flags[flags.length - 1] && est;
    } else {
      T.push(b); O.push(o); H.push(Math.max(h, o, c)); L.push(Math.min(l, o, c)); C.push(c); V.push(v); flags.push(est);
    }
  }
  const runs = [];
  let prev = -2;
  flags.forEach((f, j) => {
    if (!f) return;
    const t = T[k + 1 + j];
    if (runs.length && prev === j - 1) runs[runs.length - 1][1] = t; else runs.push([t, t]);
    prev = j;
  });
  return { cols: { t: T, o: O, h: H, l: L, c: C, v: V }, partial, added: flags.length, runs };
}

// `arrive`: the scale the projection has to end on, where real trades go on from it (only here: the server has no such stretch).
export function spliceLive(data, minutes, symbol, tf, coin, now, anchor = null, arrive = 0) {
  const found = liveAnchor(data, tf);
  if (!found || !minutes.length) return data;
  const [k, own] = found;
  const [at, price] = freshAnchor(anchor, data, k, own, tf) || [own, data.c[k]];
  const wall = wallFn(data.meta.tz);
  const pm = minutes.map(([u, o, h, l, c]) => [wall(u), o, h, l, c, u]);
  let i = -1;
  for (let j = 0; j < pm.length; j++) { if (pm[j][0] <= at - 1) i = j; else break; }
  if (i < 0 || at - 1 - pm[i][0] > 180 || !pm[i][4]) return data;
  const ratio = price / pm[i][4];
  const first = tf === '1d' ? tradeDayStart(data.t[k]) : data.t[k]; // nothing from before bar k may fold into it
  const mins = pm.slice(i + 1).filter((m) => m[0] >= first && sessionOpen(symbol, m[5], 0) && (symbol.endsWith('=F') || sessionOpen(symbol, m[5] + 60, 0))).map(([wt, o, h, l, c]) => [wt, ratio * o, ratio * h, ratio * l, ratio * c, 0, true]);
  if (arrive && Math.abs(arrive / ratio - 1) < 0.05) bridge(mins, 0, at, wall(now), arrive / ratio);
  const { cols, partial, added, runs } = mergeMinutes(data, k, mins, tf);
  if (!partial && !added) return data;
  const out = { ...data, ...cols };
  delete out.a;
  out.live = { kind: 'fill', src: coin, from: partial ? cols.t[k] : cols.t[k + 1], partial, bars: added, est: runs, anchor: at, anchorAge: Math.floor(wall(now) - at), ratio: Number(ratio.toFixed(6)), asof: Math.floor(now), price: cols.c[cols.c.length - 1], isEst: true };
  return out;
}

function bridge(mins, first, start, end, q) {
  const f = (t) => 1 + (q - 1) * Math.min(1, (t - start) / (end - start));
  for (let i = first; i < mins.length; i++) {
    const [t, o0, h, l, c0, v, est] = mins[i], o = o0 * f(t), c = c0 * f(t + 60), mid = f(t + 30);
    mins[i] = [t, o, Math.max(h * mid, o, c), Math.min(l * mid, o, c), c, v, est];
  }
}
export function stockMinutes(rthEnd, rthClose, ext, proxy, nowWall, minGap = 120) {
  const real = new Map(), pmap = new Map();
  for (const r of ext) if (r[0] >= rthEnd) real.set(r[0], r);
  for (const r of proxy) pmap.set(r[0], r);
  const out = [];
  let lastT = rthEnd, lastP = rthClose, ratio = null, run = 0;
  const end = Math.floor(nowWall / 60) * 60;
  for (let m = rthEnd; m <= end; m += 60) {
    const r = real.get(m);
    if (r) {
      if (out.length > run) {
        const near = [60, 120, 180].map((b) => pmap.get(m - b)).find(Boolean), a = pmap.has(m) ? pmap.get(m)[1] : near ? near[4] : 0;
        if (a && r[1]) bridge(out, run, lastT, m, r[1] / (ratio * a));
      }
      out.push([m, r[1], r[2], r[3], r[4], r[5], false]); lastT = m + 60; lastP = r[4]; ratio = null; run = out.length;
    }
    else if (pmap.size && m - lastT >= minGap - 60 && pmap.has(m)) {
      if (ratio === null) {
        ratio = false;
        for (const back of [60, 120, 180]) { const a = pmap.get(lastT - back); if (a && a[4]) { ratio = lastP / a[4]; break; } }
      }
      if (ratio) { const p = pmap.get(m); out.push([m, ratio * p[1], ratio * p[2], ratio * p[3], ratio * p[4], 0, true]); }
    }
  }
  return [out, lastT];
}

// The close of a stock's newest session: the official one where the provider states it (server.py, official_close).
export function officialClose(b) {
  const c = b.c[b.c.length - 1], last = b.meta && b.meta.last;
  return b.tf !== '1d' && last && Math.abs(last / c - 1) < 0.05 ? last : c;
}

export function spliceExt(data, ext, proxy, tf, coin, now) {
  const T = data.t;
  if (!T.length) return data;
  const k = T.length - 1, daily = tf === '1d', wall = wallFn(data.meta.tz);
  const rthEnd = sessionEnd(data.symbol, T[k], tf);
  const rows = [];
  for (let i = 0; i < ext.t.length; i++) if (ext.t[i] >= rthEnd) rows.push([ext.t[i], ext.o[i], ext.h[i], ext.l[i], ext.c[i], ext.v[i]]);
  const pw = proxy.map(([u, o, h, l, c]) => [wall(u), o, h, l, c]);
  const close = officialClose(data), [mins, lastReal0] = stockMinutes(rthEnd, close, rows, pw, wall(now));
  if (!mins.length) return data;
  const lastReal = Math.min(lastReal0, wall(now)), tail = mins[mins.length - 1];
  const live = { kind: 'ext', src: mins.some((m) => m[6]) ? coin : null, anchor: lastReal, anchorAge: Math.floor(wall(now) - lastReal), asof: Math.floor(now), price: round(tail[4]), base: close, isEst: !!tail[6], partial: false, read: Math.floor(ext.fetched || now) };
  // the scale of the newest estimate, or the one the newest print sets, so the page can move it with each live trade
  let p = null; for (let i = pw.length - 1; i >= 0 && !p; i--) if (tail[6] ? pw[i][0] === tail[0] : pw[i][0] < lastReal0 && pw[i][0] >= lastReal0 - 180) p = pw[i];
  if (p && p[4]) { live.src = coin; live.ratio = Number((tail[4] / p[4]).toFixed(6)); }
  if (daily) return { ...data, live: { ...live, from: null, bars: 0, est: [] } };
  const { cols, added, runs } = mergeMinutes(data, k, mins, tf, rthEnd);
  const out = { ...data, ...cols };
  delete out.a;
  out.live = { ...live, from: cols.t[k + 1], bars: added, est: runs };
  return out;
}

export function parseHl(candles, symbol, coin, tf, now = Date.now() / 1000) {
  const out = { t: [], o: [], h: [], l: [], c: [], v: [] };
  for (const x of candles) {
    const t = Math.floor(Number(x.t) / 1000);
    if (out.t.length && t <= out.t[out.t.length - 1]) continue;
    const o = Number(x.o), h = Number(x.h), l = Number(x.l), c = Number(x.c);
    out.t.push(t); out.o.push(round(o)); out.h.push(round(Math.max(h, o, c))); out.l.push(round(Math.min(l, o, c))); out.c.push(round(c)); out.v.push(Number(x.v || 0));
  }
  if (!out.t.length) throw new Error('no data for symbol');
  const lastT = out.t[out.t.length - 1], forming = now - lastT < SEC[tf];
  return { symbol, tf, ...out, meta: { name: `${coin.split(':')[1]} perpetual (Hyperliquid, live 24/7)`, currency: 'USD', exchange: 'Hyperliquid', type: 'PERP', tz: 'UTC', asof: forming ? Math.floor(now) : lastT + SEC[tf] } };
}

// 15- and 30-minute bars are built here from the snapshot's 5-minute bars.
export function regroup(data, tf) {
  const sec = SEC[tf], out = { ...data, tf, t: [], o: [], h: [], l: [], c: [], v: [] };
  let day = null, first = 0, cur = null, j = -1;
  for (let i = 0; i < data.t.length; i++) {
    const d = Math.floor(data.t[i] / 86400);
    if (d !== day) { day = d; first = data.t[i]; }
    const key = first + Math.floor((data.t[i] - first) / sec) * sec;
    if (key !== cur) { cur = key; j++; out.t.push(key); out.o.push(data.o[i]); out.h.push(data.h[i]); out.l.push(data.l[i]); out.c.push(data.c[i]); out.v.push(data.v[i]); }
    else { if (data.h[i] > out.h[j]) out.h[j] = data.h[i]; if (data.l[i] < out.l[j]) out.l[j] = data.l[i]; out.c[j] = data.c[i]; out.v[j] += data.v[i]; }
  }
  return out;
}

// ───────────────────────── network ─────────────────────────
async function post(body) {
  const ask = () => fetch(HL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let r = await ask();
  if (r.status === 429) { await new Promise((ok) => setTimeout(ok, 1500)); r = await ask(); } // over its allowance, which refills all the time: once more
  if (!r.ok) throw new Error(`live market HTTP ${r.status}`);
  return r.json();
}
const hlCandles = (coin, interval, startS, endS) => post({ type: 'candleSnapshot', req: { coin, interval, startTime: Math.floor(startS) * 1000, endTime: Math.floor(endS) * 1000 } });

const HL_KEEP = 120; // seconds: minutes read this recently stand in when Hyperliquid does not answer (server.py: HL_KEEP)
const HL_PAUSE = 5; // seconds a failed read speaks for every chart that wanted the same (server.py: _hl_once)
// A fund's own 1-minute bars from startS on as (utc, o, h, l, c), like a live market's candles (server.py: fund_minutes).
export function fundMinutes(m1, startS) {
  const wall = wallFn(m1.meta.tz), out = [];
  for (let i = m1.t.length - 1; i >= 0; i--) {
    const w = m1.t[i];
    let u = 2 * w - wall(w); // by the offset at about that time ...
    u += w - wall(u); // ... and by the one at that very time
    if (u < startS) break;
    out.push([u, m1.o[i], m1.h[i], m1.l[i], m1.c[i]]);
  }
  return out.reverse();
}
// The snapshot keeps a fund's minutes in two files: the sessions', and the prints around them (after the last
// bar, and the half hour before the newest session: tools/snapshot.py, ext_prints).
async function fundSeries(symbol) {
  const m1 = await loadFile('1m', symbol);
  let x = null; try { x = await loadFile('x1m', symbol); } catch { /* none in the snapshot */ }
  return x && x.t.length ? { ...joinMinutes(m1, x), fetched: Math.max(m1.fetched || 0, x.fetched || 0) } : m1;
}
// Two series of minutes as one, in order of time; where both have a minute, the first one's.
export function joinMinutes(a, b) {
  const have = new Set(a.t), rows = [...a.t.map((t, i) => [t, a, i]), ...b.t.map((t, i) => [t, b, i]).filter(([t]) => !have.has(t))].sort((p, q) => p[0] - q[0]);
  return { ...a, ...Object.fromEntries(['t', 'o', 'h', 'l', 'c', 'v'].map((k) => [k, rows.map(([, d, i]) => d[k][i])])) };
}
const proxyFailed = new Map(); // coin -> { at, e }
const proxyCache = new Map(); // coin -> { at, first, rows, pending }
const row = (c) => [Math.floor(Number(c.t) / 1000), Number(c.o), Number(c.h), Number(c.l), Number(c.c)];
export async function proxyMinutes(coin, startS) {
  if (coin.startsWith('yh:')) return fundMinutes(await fundSeries(coin.slice(3)), startS);
  const hit = proxyCache.get(coin), now = Date.now() / 1000;
  if (hit && hit.pending) { try { await hit.pending; } catch { /* retried below */ } return proxyMinutes(coin, startS); }
  if (hit && now - hit.at < 3 && hit.first <= startS) return hit.rows;
  const bad = proxyFailed.get(coin);
  if (bad && now - bad.at < HL_PAUSE) {
    if (hit && hit.first <= startS && now - hit.at < HL_KEEP) return hit.rows;
    throw bad.e;
  }
  const work = (async () => {
    let rows, first;
    if (hit && hit.first <= startS && hit.rows.length && now - hit.rows[hit.rows.length - 1][0] < 4000 * 60) {
      const fresh = (await hlCandles(coin, '1m', hit.rows[hit.rows.length - 1][0] - 180, now + 60)).map(row);
      rows = fresh.length ? hit.rows.filter((r) => r[0] < fresh[0][0]).concat(fresh) : hit.rows; first = hit.first;
    } else {
      rows = []; first = Math.floor(startS);
      let cur = first;
      for (let n = 0; n < 4; n++) {
        const page = (await hlCandles(coin, '1m', cur, now + 60)).map(row).filter((r) => !rows.length || r[0] > rows[rows.length - 1][0]);
        rows = rows.concat(page);
        if (page.length < 4900 || now - rows[rows.length - 1][0] < 180) break;
        cur = rows[rows.length - 1][0];
      }
    }
    return { at: Date.now() / 1000, first, rows };
  })();
  proxyCache.set(coin, { ...(hit || { at: 0, first: Infinity, rows: [] }), pending: work });
  try { const fresh = await work; proxyCache.set(coin, fresh); return fresh.rows; }
  catch (e) {
    proxyFailed.set(coin, { at: Date.now() / 1000, e });
    if (hit) proxyCache.set(coin, { at: hit.at, first: hit.first, rows: hit.rows }); else proxyCache.delete(coin);
    if (hit && hit.first <= startS && now - hit.at < HL_KEEP) return hit.rows;
    throw e;
  }
}

// The two stretches a daily chart or a watchlist row needs (server.py: proxy_ends): around the last
// real print, for the scale, and the newest minutes, for the price. Hyperliquid allows an address
// 1,200 units a minute and charts candles by the count, so a watchlist of whole weekends runs out.
const endsCache = new Map(); // coin|last or coin|tail -> { at, rows: promise }
export async function proxyEnds(coin, lastUtc) {
  const now = Date.now() / 1000, hit = proxyCache.get(coin);
  if (now - lastUtc < 90 * 60 || (hit && hit.first <= lastUtc - 600 && hit.rows.length && now - hit.rows[hit.rows.length - 1][0] < 90 * 60)) return proxyMinutes(coin, lastUtc - 600);
  const stretch = (key, start, end, keep) => {
    let got = endsCache.get(key);
    if (!got || now - got.at >= keep) {
      const old = got, mine = got = { at: now, rows: null };
      got.rows = hlCandles(coin, '1m', start, end).then((r) => r.map(row)).catch((e) => {
        if (endsCache.get(key) === mine) { if (old) endsCache.set(key, old); else endsCache.delete(key); }
        if (old && now - old.at < HL_KEEP) return old.rows;
        throw e;
      });
      endsCache.set(key, got);
    }
    return got.rows;
  };
  const [anchor, tail] = await Promise.all([stretch(`${coin}|${lastUtc}`, lastUtc - 600, lastUtc + 60, 6 * 3600), stretch(`${coin}|tail`, now - 1800, now + 60, 3)]);
  if (!tail.length) return proxyMinutes(coin, lastUtc - 600); // nothing traded lately: the newest candle is further back
  return anchor.filter((r) => r[0] < tail[0][0]).concat(tail);
}

// ── the snapshot ──
// data/stamp.json is tiny and says when the snapshot was built and which symbol list goes with it;
// the list itself (data/catalog.json) is fetched again only when that changes.
// The data set can live on more than one site (tools/snapshot.py --part): this page's own, plus
// the "shards" its catalog names, each with its own stamp, catalog and files. They are merged into
// one index. A symbol can have some timeframes on one site and the rest on another (the broad
// tier's daily history on the data site, its hourly here): it remembers which site has each
// (`bases`, timeframe -> site). A shard that cannot be read leaves its files out (or keeps the copy
// read before) and the rest of the page works.
let index = null, indexAt = 0, hlNames = null;
const sites = new Map(); // base ('' = this site) -> { id, generated, cat }
const down = new Set();  // data sites that could not be read at the last look
const files = new Map(); // "tf|SYM" -> { g, data }
async function getJson(url, opts) { const r = await fetch(url, opts); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); }
async function readSite(base) {
  const st = await getJson(`${base}data/stamp.json?m=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' });
  const old = sites.get(base);
  const cat = old && old.id === st.catalog ? old.cat : await getJson(`${base}data/catalog.json?c=${st.catalog}`);
  const changed = !old || old.id !== st.catalog;
  sites.set(base, { id: st.catalog, generated: st.generated, cat });
  return changed;
}
const TF_ORDER = ['1m', '5m', '1h', '1d', 'x1m'];
// Catalogs of several sites -> one index. `list` is [[base, catalog]], this page's own first: where
// two sites have the same timeframe of a symbol, the first one's is used. Exported for tests.
export function mergeSites(list) {
  const main = list[0][1], ix = { ...main, symbols: [], file: {}, families: {}, indexes: {} };
  const by = new Map();
  for (const [base, cat] of list) {
    for (const e of cat.symbols) {
      const have = by.get(e.symbol);
      if (!have) {
        const x = { ...e, tfs: [...e.tfs], bases: Object.fromEntries(e.tfs.map((tf) => [tf, base])) };
        by.set(e.symbol, x); ix.symbols.push(x); ix.file[e.symbol] = cat.file[e.symbol];
        continue;
      }
      for (const tf of e.tfs) if (!(tf in have.bases)) { have.bases[tf] = base; have.tfs.push(tf); }
      have.tfs.sort((a, b) => TF_ORDER.indexOf(a) - TF_ORDER.indexOf(b));
      if (have.sector == null && e.sector != null) have.sector = e.sector;
    }
    // lists (fund families, world indexes) are the union of what each site publishes
    for (const key of ['families', 'indexes']) {
      for (const [name, v] of Object.entries(cat[key] || {})) {
        const cur = ix[key][name], members = (key === 'families' ? v : v.members) || [];
        if (!cur) { ix[key][name] = key === 'families' ? [...members] : { ...v, members: [...members] }; continue; }
        const into = key === 'families' ? cur : cur.members, seen = new Set(into);
        for (const m of members) if (!seen.has(m)) into.push(m);
      }
    }
  }
  ix.by = by;
  return ix;
}
const merge = () => mergeSites([...sites].map(([base, site]) => [base, site.cat]));
async function loadIndex(force = false) {
  if (index && !force && Date.now() - indexAt < 60000) return index;
  try {
    let changed = await readSite('');
    for (const sh of sites.get('').cat.shards || []) {
      try { changed = (await readSite(sh.base)) || changed; if (down.delete(sh.base)) changed = true; }
      catch (e) { if (!down.has(sh.base)) console.warn(`data site ${sh.base} unavailable:`, e.message); down.add(sh.base); }
    }
    if (!index || changed) index = merge();
    index.generated = sites.get('').generated; indexAt = Date.now();
  } catch (e) { if (!index) throw new Error('the shared data set could not be loaded (' + e.message + ')'); }
  return index;
}
// what a symbol has on the shared page, in words: 'daily and hourly history', 'daily history'
const WORD = { '1d': 'daily', '1h': 'hourly', '5m': 'five-minute', '1m': 'one-minute' };
export const kept = (tfs) => {
  const w = ['1d', '1h', '5m', '1m'].filter((t) => tfs.includes(t)).map((t) => WORD[t]);
  return `${w.length > 1 ? w.slice(0, -1).join(', ') + ' and ' + w[w.length - 1] : w[0] || 'no'} history`;
};
// The published file format (tools/snapshot.py: encode_series): bar times as gaps in bar steps,
// the adjusted close as runs of a factor. Plain files pass through unchanged.
export function decodeSeries(d) {
  if (!d || !d.enc) return d;
  const out = {};
  for (const k of Object.keys(d)) if (!['enc', 't0', 'step', 'dt', 'af'].includes(k)) out[k] = d[k];
  if (d.t0 != null) { const t = [d.t0]; for (const g of d.dt) t.push(t[t.length - 1] + g * d.step); out.t = t; }
  if (d.af) {
    const a = [], c = d.c;
    d.af.forEach(([start, f], k) => { const end = k + 1 < d.af.length ? d.af[k + 1][0] : c.length; for (let i = start; i < end; i++) a.push(round(c[i] * f)); });
    out.a = a;
  }
  return out;
}
// Series files are gzip-compressed on sites built since that change (<name>.json.gz, the
// catalog says "gz"), plain JSON before. The bytes are read whatever the name says: a server may
// also have compressed them again on the way, or not at all.
const GZ = (b) => b.length > 1 && b[0] === 0x1f && b[1] === 0x8b;
export async function readJsonBytes(bytes) {
  let b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (GZ(b) && typeof DecompressionStream === 'undefined') throw new Error('this browser cannot read the shared data (it needs Chrome 80, Safari 16.4, Firefox 113 or newer)');
  while (GZ(b)) b = new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  return JSON.parse(new TextDecoder().decode(b));
}
// One series file by its path without extension; the other name is tried if this site's files
// are not where its catalog says (a page holding a catalog from before the switch). null: none.
export async function fetchSeries(path, gz, q = '', get = fetch) {
  for (const ext of gz ? ['.json.gz', '.json'] : ['.json', '.json.gz']) {
    const r = await get(path + ext + q);
    if (r.ok) return readJsonBytes(await r.arrayBuffer());
    if (r.status !== 404) throw new Error(`HTTP ${r.status}`);
  }
  return null;
}
// How many decoded series the page keeps in memory besides the ones being loaded. Without a bound
// a scan of every symbol held over a gigabyte for the life of the tab; a series dropped here is
// read again through the browser's own cache.
const FILES_KEPT = 600;
const DOWN_MSG = 'this part of the shared data is on a second site that cannot be read right now; try again in a minute';
function remember(key, entry) {
  files.delete(key); files.set(key, entry); // newest last
  if (files.size <= FILES_KEPT) return;
  for (const [k, v] of files) { if (files.size <= FILES_KEPT) break; if (!v.p) files.delete(k); }
}
export const cachedSeries = () => files.size; // for tests
async function loadFile(tf, symbol) {
  const ix = await loadIndex(), key = tf + '|' + symbol, hit = files.get(key), e = ix.by.get(symbol);
  if (!e || !e.tfs.includes(tf)) {
    // while a data site cannot be read, what it holds looks like something this symbol does not have
    // (only a data site never read can hide timeframes; only the broad tier is split across sites)
    if ([...down].some((b) => !sites.has(b)) && (!e || e.tier === 3) && tf !== 'x1m') throw Object.assign(new Error(DOWN_MSG), { code: 'down' });
    throw Object.assign(new Error(e && tf !== 'x1m' ? `${symbol} has ${kept(e.tfs)} on the shared page; shorter timeframes are kept for the most traded symbols` : `${symbol}: no ${tf} data in the shared set`), { code: 'tf' });
  }
  // the build this request belongs to is the build of the site that holds the file (a data site
  // rebuilds on its own schedule); the index object is updated in place, so take it now
  const base = (e.bases && e.bases[tf]) ?? e.base ?? '', site = sites.get(base), g = (site && site.generated) || ix.generated;
  if (hit && hit.g === g) { if (!hit.p) remember(key, hit); return hit.p || hit.data; }
  // core files change with every build; the rest change a few times an hour at most, so they are
  // left to the browser's own cache (the site serves them as fresh for ten minutes)
  const q = e.tier === 1 || !e.tier ? `?g=${g}` : '';
  const p = fetchSeries(`${base}data/${tf}/${ix.file[symbol]}`, !!(site && site.cat.gz), q).then((d) => { if (!d) throw new Error(`${symbol}: no ${tf} data in the shared set`); return decodeSeries(d); });
  files.set(key, { g, p }); // callers that arrive while it loads share the one request
  const mine = () => { const cur = files.get(key); return cur && cur.p === p; }; // not replaced by a newer build's request
  try { const data = await p; if (mine()) remember(key, { g, data }); return data; }
  catch (err) {
    if (mine()) files.delete(key);
    if (down.has(base)) throw Object.assign(new Error(DOWN_MSG), { code: 'down' });
    throw err;
  }
}
// Start loading what addLive will need besides the symbol's own bars (server.py: warm), so a chart
// waits for its slowest request and not for their sum. Failures are met, and handled, by addLive.
function warm(symbol, tf, ix, now) {
  const quiet = (p) => { p.catch(() => {}); }, shut = !sessionOpen(symbol, now, 0);
  if (ix.stocks[symbol] && shut) {
    quiet(loadFile('x1m', symbol));
    if (tf !== '1d') quiet(proxyMinutes(ix.stocks[symbol], usLastClose(wallFn()(now)) - tzOffset('America/New_York', now) - 7200 - 3600)); // the hour: a clock change in between
  } else if (ix.live[symbol] && fillOpen(symbol, ix, now)) { // as addLive: until the delayed feed has caught up with a close
    if (tf !== '1m') quiet(loadFile('1m', symbol));
    quiet(proxyMinutes(ix.live[symbol], now - 3600));
  }
}
const EMPTY = { t: [], o: [], h: [], l: [], c: [], v: [] };
// A future's delayed feed is still ~10 minutes short of a close just passed: its estimate stays until the
// lag has run out (server.py: _add_live). Stocks switch to their extended-hours prints at the close itself.
const fillOpen = (symbol, ix, now) => sessionOpen(symbol, now, ix.live[symbol] ? LAG_MIN : 0);
// A shut market whose snapshot (last print at wall-clock `own`) stops inside the session that has just ended.
// The server reads the feed again every few seconds and can go by the clock; a published snapshot is replaced
// when the next build lands, so here the estimate stays until the snapshot itself has reached the close.
// Not when the market has opened again since: that copy is days old, and a shut market does not ask for days.
// Nor when it was read (`read`) once the feed had caught up with the close: it has all there is, and a thin
// contract's last trade was simply some minutes before the end.
export function shortOfClose(symbol, own, now, toUtc, read = 0) {
  const first = toUtc(Math.ceil(own / 60) * 60); // the first whole minute the snapshot has not got
  if (now - first > 5 * 86400 || !sessionOpen(symbol, first, 0)) return false;
  let open = 0; // back from now in steps shorter than any break: shut, then open all the way to `first`
  for (let u = Math.floor(now / 60) * 60 - 900; u > first; u -= 900) { if (sessionOpen(symbol, u, 0)) open = open || u + 900; else if (open) return false; }
  return !(read > (open || first + 900) + LAG_MIN * 60);
}

// A copy read during the session that has ended since stops at its own minute. Its stand-in takes it on to the
// close, from where whatever comes after is measured (until the page has heard the close itself: stream.js, endOfDay).
const SETTLED = 300; // seconds after a close: a copy read later has it, whenever the last trade was
async function toClose(data, found, coin, toUtc) {
  const { symbol, tf, meta } = data, last = data.t[data.t.length - 1], end = toUtc(Math.floor(last / 86400) * 86400 + dayClose(symbol, last)), now = Date.now() / 1000;
  if (!found || !(meta.asof < end) || now < end || (data.fetched || 0) > end + SETTLED || now - meta.asof > MAX_PROXY_MINUTES * 60) return data;
  const out = await carried(data, found, coin, toUtc, end);
  return out === data ? data : { ...out, meta: { ...meta, last: out.c[out.c.length - 1] } };
}
// `data` taken on to the moment `end` by its stand-in, and there to `meet`, a price and its time, if it has to.
async function carried(data, found, coin, toUtc, end, meet = null) {
  const { symbol, tf } = data;
  let anchor = null;
  try { anchor = anchorFrom1m(tf === '1m' ? data : await loadFile('1m', symbol)); } catch { /* this timeframe's own last print */ }
  anchor = freshAnchor(anchor, data, found[0], found[1], tf);
  const rows = await proxyMinutes(coin, toUtc(anchor ? anchor[0] : found[1]) - 300), next = meet && rows.find((r) => r[0] >= meet.at);
  return spliceLive(data, rows.filter((r) => r[0] < end), symbol, tf, coin, end, anchor, next ? meet.price / next[1] : 0);
}

// A stock or fund whose session this page hears (tape.js): its file is taken on with the trades themselves. A page opened
// after the file was read has not heard what came in between: the stand-in fills that stretch, if there is one, from
// the scale of the file's last price to the scale of the first trade heard (`filled`). null: neither can be had yet.
async function taped(data, tp, found, coin, toUtc) {
  const { symbol, tf, meta } = data, out = copyBars(data);
  if (grow(out) || (tp.since <= meta.asof + 60 && tapeOf(symbol) === tp)) return out; // (nothing newer, for one that hears all there is, is as good)
  const from = Math.floor(tp.since / 60) * 60, first = tp.rows.find((r) => r.to >= from), wall = wallFn(meta.tz);
  if (!coin || !found || !first || !(from > meta.asof) || from - meta.asof > MAX_PROXY_MINUTES * 60) return null;
  const across = await carried(data, found, coin, toUtc, from, { price: first.o, at: toUtc(first.t) });
  if (across === data) return null;
  const { live, ...bars } = across, sec = SEC[tf], till = wall(from), since = Math.max(wall(meta.asof), Math.floor(till / 86400) * 86400 + 34200);
  // (a bar that real trades go on with is no estimate any more)
  const est = live.est.map(([a, z]) => { while (z >= a && z + sec > till) z -= sec; return [a, z]; }).filter(([a, z]) => z >= a);
  Object.assign(out, bars, { fetched: Infinity, meta: { ...meta, asof: from }, filled: { src: coin, from: Math.min(since, till), to: till, est } }); // (read, as it were, when the trades begin)
  if (!grow(out)) return null;
  out.fetched = data.fetched;
  return out;
}

async function addLive(data, ix) {
  const symbol = data.symbol, tf = data.tf, now = Date.now() / 1000;
  const coin = ix.live[symbol] || ix.stocks[symbol] || null, stock = STOCK_TYPES.includes(data.meta.type);
  if ((!coin && !stock) || !SEC[tf] || !data.t.length) return data;
  try {
    const wall = wallFn(data.meta.tz);
    const toUtc = (w) => { const u = Math.floor(w - (wall(now) - now)); return u + Math.floor(w - wall(u)); }; // by the offset then, not now: the clocks may have changed over the weekend
    const found = coin ? liveAnchor(data, tf) : null, tp = stock ? tapeOf(symbol) : null;
    let mine = null;
    if (tp && tp.rows.length) { try { mine = await taped(data, tp, found, coin, toUtc); } catch (e) { console.warn(`proxy unavailable for ${symbol}:`, e.message); } }
    if (sessionOpen(symbol, now, 0) || (ix.live[symbol] && found && shortOfClose(symbol, found[1], now, toUtc, data.fetched || ix.generated))) {
      if (mine) return mine;
      // the snapshot is minutes old: project the stretch since its last exchange print
      if (!found) return data;
      let anchor = null;
      try { anchor = anchorFrom1m(tf === '1m' ? data : await loadFile('1m', symbol)); } catch { /* use this timeframe's own last print */ }
      anchor = freshAnchor(anchor, data, found[0], found[1], tf); // an old copy would also ask for hours of proxy
      const start = toUtc(anchor ? anchor[0] : found[1]) - 300;
      if (now - start > MAX_PROXY_MINUTES * 60) return data;
      const minutes = await proxyMinutes(coin, start);
      if (coin.startsWith('yh:') && sessionOpen(symbol, now, 0) && !(minutes.length && now - minutes[minutes.length - 1][0] < 6 * 3600)) return data; // it trades again and its fund does not yet (Sunday evening): Friday's last print says nothing about now
      const out = spliceLive(data, minutes, symbol, tf, coin, now, anchor);
      if (out !== data && coin.startsWith('yh:')) out.live.asof = Math.min(out.live.asof, (await fundSeries(coin.slice(3))).fetched || ix.generated); // as new as the fund's prints: its pushed quotes move it on from there
      return out;
    }
    if (stock && data.meta.tz === 'America/New_York') { // (abroad nothing prints outside the session but its own closing auction)
      // outside regular hours: the snapshot's extended-hours prints, then estimates where it has a proxy
      let ext = EMPTY, proxy = [], day = mine || data;
      if (!coin && !(ix.by.get(symbol) || { tfs: [] }).tfs.includes('x1m')) return day; // no extended prints kept and nothing to project from
      try { ext = await loadFile('x1m', symbol); } catch { /* none in the snapshot */ }
      if (coin && !mine) { try { day = await toClose(data, found, coin, toUtc); } catch (e) { console.warn(`proxy unavailable for ${symbol}:`, e.message); } }
      const end = sessionEnd(symbol, day.t[day.t.length - 1], tf), start = toUtc(end) - 300, { live: till, ...bars } = day;
      if (coin && now - start <= MAX_PROXY_MINUTES * 60) { try { proxy = tf === '1d' ? await proxyEnds(coin, toUtc(Math.max(end, ext.t.length ? ext.t[ext.t.length - 1] + 60 : 0))) : await proxyMinutes(coin, start); } catch (e) { console.warn(`proxy unavailable for ${symbol}:`, e.message); } }
      const out = spliceExt(bars, ext, proxy, tf, coin, now);
      if (out === bars) return day; // the first minute after the close, still as in the session
      if (!till) return out;
      out.live.short = till.anchor;
      if (tf !== '1d') Object.assign(out.live, { from: till.from, partial: till.partial, bars: till.bars + out.live.bars, est: [...till.est, ...out.live.est] });
      return out;
    }
  } catch (e) { console.warn(`live fill failed for ${symbol}:`, e.message); }
  return data;
}

// ───────────────────────── backend interface (same shape as the server's responses) ─────────────────────────
function copyBars(d) { const out = { ...d }; for (const k of ['t', 'o', 'h', 'l', 'c', 'v', 'a']) if (Array.isArray(d[k])) out[k] = d[k].slice(); return out; }
export const mode = 'static';
export async function init() { await loadIndex(true); return index; }
export function info() { return index; }

export async function bars(symbol, tf, live = true) {
  symbol = symbol.toUpperCase();
  const coin = hlCoin(symbol), now = Date.now() / 1000;
  if (coin) {
    const d = parseHl(await hlCandles(coin, tf, now - 5000 * SEC[tf], now), symbol, coin, tf, now);
    d.meta.open = true;
    return d;
  }
  const ix = await loadIndex();
  if (!ix.by.has(symbol)) throw new Error(`not in the shared data set (${ix.symbols.length} symbols). Live markets work too: try XYZ100. Run Meridian locally for any symbol.`);
  const src = tf === '15m' || tf === '30m' ? '5m' : tf;
  if (live) warm(symbol, tf, ix, now);
  let data = await loadFile(src, symbol);
  const fetched = data.fetched || ix.generated; // when this series was read from the exchange feed
  if (src !== tf) data = regroup(data, tf);
  const filled = live ? await addLive(data, ix) : data;
  const out = live && filled === data ? copyBars(filled) : filled; // pushed quotes write into a chart's arrays: never the kept file's
  return { ...out, meta: { ...out.meta, open: sessionOpen(symbol, now), ...marketDay(symbol, now), snapshot: fetched } };
}

// Which stored timeframes a symbol has here (null = any: a live market).
export function tfs(symbol) {
  if (hlCoin(symbol) || !index) return null;
  const e = index.by.get(symbol.toUpperCase());
  return e ? e.tfs : [];
}

// A year of daily closes for every symbol in one file, for the Markets view.
// `broad`: also the broad tier's file (pages published before it was split have it all in one)
const packAt = {};
export async function pack(broad = false) {
  await loadIndex();
  const get = async (base, name) => {
    const g = (sites.get(base) || {}).generated, key = base + name, hit = packAt[key];
    if (hit && hit.g === g) return hit.data;
    const data = await getJson(`${base}data/${name}?g=${g}`); packAt[key] = { g, data }; return data;
  };
  const main = await get('', 'pack.json');
  if (!broad) return main;
  const s = { ...main.s }, parts = [main.generated];
  // the broad tier's summary is on its data site, or on this one when there is no data site
  const own = !(sites.get('').cat.shards || []).length;
  const want = own ? [''] : (sites.get('').cat.shards || []).map((sh) => sh.base);
  for (const base of want) {
    // `key` says which builds the rows came from, with a mark for a part that could not be read:
    // the Markets view compares it to know whether there is anything new (a data-site build, or
    // a part that failed last time and reads now)
    // a summary missing on the page's own site is "none there" (a build that kept everything in pack.json), not a part that failed
    try { const p = await get(base, 'pack-broad.json'); Object.assign(s, p.s); parts.push(p.generated); } catch (e) { if (!(own && e.message === 'HTTP 404')) parts.push('x'); }
  }
  return { generated: main.generated, key: parts.join('|'), partial: parts.includes('x'), s };
}

// Every site's screening file (tools/screen.mjs), this site's first. A site without one (an older
// build, or a data site that cannot be read) is left out: the Scanner downloads its files instead.
const screenAt = {};
export async function screens() {
  await loadIndex();
  const out = [];
  for (const [base, site] of sites) {
    const hit = screenAt[base];
    if (hit && hit.g === site.generated) { out.push(hit.data); continue; }
    try { const data = await getJson(`${base}data/screen.json?g=${site.generated}`); screenAt[base] = { g: site.generated, data }; out.push(data); } catch { /* none there */ }
  }
  return out;
}

export async function batch(symbols, tf, limit = 0, live = false) {
  const out = { bars: {}, errors: {} }, queue = symbols.slice();
  const worker = async () => {
    for (;;) {
      const s = queue.shift(); if (!s) return;
      try {
        let d = await bars(s, tf, live);
        if (limit > 0 && d.t.length > limit) { d = { ...d }; for (const k of ['t', 'o', 'h', 'l', 'c', 'v', 'a']) if (d[k]) d[k] = d[k].slice(-limit); }
        out.bars[s] = d;
      } catch (e) { out.errors[s] = e.message; }
    }
  };
  await Promise.all(Array.from({ length: 12 }, worker));
  return out;
}

export async function search(q) {
  const ix = await loadIndex(), u = q.trim().toUpperCase();
  if (!u) return [];
  const rank = (s) => (s.symbol === u ? 0 : s.symbol.startsWith(u) ? 1 : 2);
  const hits = ix.symbols.filter((s) => s.symbol.includes(u) || (s.name || '').toUpperCase().includes(u)).sort((a, b) => rank(a) - rank(b) || a.symbol.localeCompare(b.symbol)).slice(0, 8)
    .map((s) => ({ symbol: s.symbol, name: s.name, type: s.type === 'EQUITY' ? 'Equity' : s.type, exch: s.exch }));
  if (!hlNames) { try { hlNames = (await post({ type: 'meta', dex: 'xyz' })).universe.filter((x) => !x.isDelisted).map((x) => x.name.split(':')[1]); } catch { hlNames = null; } }
  const ql = u.replace('XYZ:', ''), live = (hlNames || []).filter((n) => n.startsWith(ql) || (ql.length >= 3 && n.includes(ql))).sort((a, b) => (a !== ql) - (b !== ql) || a.length - b.length).slice(0, 4)
    .map((n) => ({ symbol: 'XYZ:' + n, name: `${n} perpetual · live 24/7`, type: 'Perp', exch: 'Hyperliquid' }));
  const exact = live.filter((r) => r.symbol === 'XYZ:' + ql);
  return exact.concat(hits, live.filter((r) => !exact.includes(r)));
}
