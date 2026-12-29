// Lighter's perpetual markets (LIGHTER:BTC, LIGHTER:NVDA, …), read by the page itself from the exchange's
// public API (docs.lighter.xyz) with or without a Meridian server: it needs no key and answers any page.
// It takes 60 requests a minute from one address and one market's bars are one request, so every
// request here is paced, and what was read is kept and only topped up.
import { store } from './util.js';

const API = 'https://mainnet.zklighter.elliot.ai/api/v1/';
const SEC = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400 };
const PAGE = 500; // bars in one answer, at most
const DEEP = 4; // answers a chart's history is made of
export const SCAN_PACE = 45, PACE = 55; // requests a minute: a scan leaves some for the chart being looked at
const MINUTE = 61000;
export const TOP = 40; // markets in the 'most traded' list: one scan of them fits in a minute's requests
// what a test replaces
export const io = { fetch: (u) => fetch(u), now: () => Date.now(), wait: (ms) => new Promise((r) => setTimeout(r, ms)) };

export const isLighter = (s) => /^LIGHTER:./i.test(String(s || ''));
const nameOf = (s) => String(s).slice(8).toUpperCase();

// ── the pace ── (the times of the last minute's requests, shared by this browser's tabs)
let mine = [], pausedTo = 0;
const recent = () => { const now = io.now(); return (store.get('lighter.calls', null) || mine).filter((t) => t > now - MINUTE && t <= now); };
export const room = (cap = SCAN_PACE) => (io.now() < pausedTo ? 0 : Math.max(0, cap - recent().length));
async function turn(cap, stop) {
  for (;;) {
    if (stop && stop()) throw new Error('stopped');
    const calls = recent(), now = io.now();
    if (now >= pausedTo && calls.length < cap) { mine = [...calls, now]; store.set('lighter.calls', mine); return; }
    const due = Math.max(pausedTo, calls.length < cap ? 0 : calls[calls.length - cap] + MINUTE);
    await io.wait(Math.min(1000, Math.max(20, due - now))); // (short waits: a scan that was replaced stops at once)
  }
}
async function ask(path, { cap = PACE, stop } = {}) {
  for (let tries = 0; ; tries++) {
    await turn(cap, stop);
    const r = await io.fetch(API + path);
    if (r.status === 429 || r.status === 405) { // over the limit (another program at this address counts too): it asks for a minute's rest
      pausedTo = io.now() + MINUTE;
      if (tries < 2) continue;
      throw new Error('Lighter is limiting requests; try again in a minute');
    }
    if (!r.ok) throw new Error(`Lighter: HTTP ${r.status}`);
    const j = await r.json();
    if (j.code !== 200) throw new Error(j.message || 'Lighter gave no answer');
    return j;
  }
}

// ── the markets ──
// Lighter files each market under a number; the names are ours. One it adds later goes under 'other'.
const GROUPS = { 2: 'crypto', 5: 'US stocks, funds & indexes', 6: 'Asian stocks & funds', 3: 'commodities', 4: 'currencies' };
const ORDER = [...Object.values(GROUPS), 'private companies & other'];
let held = null, asking = null; // { at, by: Map(name -> { id, name, last, turnover, group }) }
export function markets(maxAge = 3600000) {
  if (held && io.now() - held.at < maxAge) return Promise.resolve(held);
  if (!asking) asking = ask('orderBookDetails?filter=perp').then((j) => {
    const by = new Map();
    for (const x of j.order_book_details || []) {
      if (x.status !== 'active') continue;
      const name = String(x.symbol).toUpperCase();
      by.set(name, { id: x.market_id, name, last: Number(x.last_trade_price) || 0, turnover: Number(x.daily_quote_token_volume) || 0, mark: Number(x.mark_price) || 0, index: Number(x.index_price) || 0, group: GROUPS[x.strategy_index] || ORDER[ORDER.length - 1] });
    }
    if (!by.size) throw new Error('Lighter listed no markets');
    return (held = { at: io.now(), by });
  }).finally(() => { asking = null; });
  return asking;
}
// The lists the Scanner offers, the busiest market first in each: { name: [symbol] }.
export async function lists() {
  const all = [...(await markets()).by.values()].sort((a, b) => b.turnover - a.turnover || (a.name < b.name ? -1 : 1)), out = {};
  const put = (k, l) => { if (l.length) out['Lighter: ' + k] = l.map((m) => 'LIGHTER:' + m.name); };
  put('most traded', all.slice(0, TOP));
  for (const g of ORDER) put(g, all.filter((m) => m.group === g));
  put('every market', all);
  return out;
}
// Markets whose name fits what is being typed; asks Lighter only when its prefix is typed or its list is already here.
export async function search(q) {
  const u = q.trim().toUpperCase(), typed = u.startsWith('LIGHTER'), name = u.replace(/^LIGHTER:?/, '');
  if (!typed && (!held || name.length < 2)) return [];
  const hits = [...(await markets()).by.values()].filter((m) => m.name.includes(name));
  const rank = (m) => (m.name === name ? 0 : m.name.startsWith(name) ? 1 : 2);
  return hits.sort((a, b) => rank(a) - rank(b) || b.turnover - a.turnover).slice(0, typed ? 8 : 2)
    .map((m) => ({ symbol: 'LIGHTER:' + m.name, name: `${m.name} perpetual · live 24/7`, type: 'Perp', exch: 'Lighter' }));
}

// ── funding (the Arbitrage view) ──
// What longs pay shorts in every market now, on Lighter and on the exchanges it follows, in one request:
// Map(name -> { lighter, binance, … }), each a fraction per 8 hours (+: longs pay).
let rates = null;
export async function fundingNow(maxAge = 60000) {
  if (rates && io.now() - rates.at < maxAge) return rates.by;
  const j = await ask('funding-rates'), by = new Map();
  for (const x of j.funding_rates || []) { const k = String(x.symbol).toUpperCase(), r = Number(x.rate); if (r === r) by.set(k, { ...(by.get(k) || {}), [String(x.exchange).toLowerCase()]: r }); }
  rates = { at: io.now(), by };
  return by;
}
// One market's hourly funding over the last eight days, oldest first: [{ t, r: percent an hour, +: longs paid }].
const paid = new Map();
export async function fundingHistory(symbol, { maxAge = 600000, cap = SCAN_PACE, stop } = {}) {
  const name = nameOf(symbol), k = paid.get(name);
  if (k && io.now() - k.at < maxAge) return k.rows;
  const m = (await markets()).by.get(name);
  if (!m) throw new Error(`${name} is not a market on Lighter`);
  const now = Math.floor(io.now() / 1000), j = await ask(`fundings?market_id=${m.id}&resolution=1h&start_timestamp=${now - 8 * 86400}&end_timestamp=${now}&count_back=200`, { cap, stop });
  const rows = (j.fundings || []).map((x) => ({ t: Number(x.timestamp), r: (x.direction === 'short' ? -1 : 1) * Math.abs(Number(x.rate)) })).filter((x) => x.t > 0 && x.r === x.r).sort((a, b) => a.t - b.t);
  paid.set(name, { at: io.now(), rows });
  return rows;
}

// ── the bars ──
const kept = new Map(), running = new Map(); // 'BTC|1d' -> { at, deep, bars }
function shape(name, tf, rows, at) {
  const out = { symbol: 'LIGHTER:' + name, tf, t: [], o: [], h: [], l: [], c: [], v: [] }, sec = SEC[tf];
  for (const x of rows) {
    const t = Math.floor(Number(x.t) / 1000), o = Number(x.o), c = Number(x.c);
    if (!(o > 0 && c > 0) || (out.t.length && t <= out.t[out.t.length - 1])) continue;
    out.t.push(t); out.o.push(o); out.h.push(Math.max(Number(x.h) || 0, o, c)); out.l.push(Math.min(Number(x.l) || o, o, c)); out.c.push(c); out.v.push(Number(x.v || 0));
  }
  if (!out.t.length) throw new Error('no trades yet');
  out.meta = { name: `${name} perpetual (Lighter, live 24/7)`, currency: 'USD', exchange: 'Lighter', type: 'PERP', tz: 'UTC', open: true, asof: Math.min(Math.floor(at / 1000), out.t[out.t.length - 1] + sec) };
  out.stale = false;
  return out;
}
const rowsOf = (b) => b.t.map((t, i) => ({ t: t * 1000, o: b.o[i], h: b.h[i], l: b.l[i], c: b.c[i], v: b.v[i] }));
/**
 * One market's bars at a timeframe Lighter has. A copy younger than `maxAge` is used as it is, an older one is
 * brought up to now with one request. `deep`: a chart's longer history (up to 2,000 bars), else the newest 500.
 */
export async function bars(symbol, tf, { maxAge = 60000, deep = false, cap = PACE, stop } = {}) {
  const name = nameOf(symbol), key = name + '|' + tf, k = kept.get(key);
  if (k && io.now() - k.at < maxAge && (k.deep || !deep)) return k.bars;
  const job = key + (deep ? '|deep' : ''), on = running.get(job);
  if (on && !(on.stop && on.stop())) return on.p; // (one started by a scan that has since been replaced will not finish)
  const p = (async () => {
    const m = (await markets()).by.get(name);
    if (!m) throw new Error(`${name} is not a market on Lighter`);
    const get = async (from, to) => (await ask(`candles?market_id=${m.id}&resolution=${tf}&start_timestamp=${from}&end_timestamp=${to}&count_back=${PAGE}`, { cap, stop })).c || [];
    const at = io.now(), last = k ? k.bars.t[k.bars.t.length - 1] * 1000 : 0;
    let rows;
    if (k && at - last < (PAGE - 10) * SEC[tf] * 1000) { // the newest bar held was still moving: read again from there
      const add = await get(last, at);
      rows = add.length ? [...rowsOf(k.bars).filter((x) => x.t < add[0].t), ...add] : rowsOf(k.bars);
    } else rows = await get(0, at);
    let whole = !!(k && k.deep && rows.length > PAGE);
    if (deep && !whole) {
      for (let n = 1; n < DEEP && rows.length >= PAGE; n++) {
        const old = (await get(0, rows[0].t - 1)).filter((x) => x.t < rows[0].t);
        rows = [...old, ...rows];
        if (old.length < PAGE - 1) break;
      }
      whole = true;
    }
    const out = shape(name, tf, rows, at);
    kept.set(key, { at, deep: whole, bars: out });
    return out;
  })().finally(() => { if (running.get(job) && running.get(job).p === p) running.delete(job); });
  running.set(job, { p, stop });
  return p;
}

const cut = (b, n) => { const from = b.t.length - n; return from <= 0 ? b : { ...b, ...Object.fromEntries(['t', 'o', 'h', 'l', 'c', 'v'].map((x) => [x, b[x].slice(from)])) }; };
export const SCAN_AGE = 600000; // how old a copy of hourly or longer bars a scan may reuse
/**
 * Many markets, for a scan: { bars: Map, errors }. The newest 500 bars of each whatever else was opened, so a
 * result does not depend on it. `live` is a watchlist asking: daily rows with the last trade of each market from
 * one request for them all; a list too long for the minute's requests fills in over the next refreshes.
 */
export async function batch(symbols, tf, { limit = 0, live = false, maxAge = 60000, onDone, stop } = {}) {
  const out = new Map(), errors = {}, n = Math.min(limit || PAGE, PAGE), queue = [...symbols];
  const age = Math.max(maxAge, SEC[tf] >= 3600 ? SCAN_AGE : 0), row = live && tf === '1d', today = Math.floor(io.now() / 86400000) * 86400;
  let now = null, free = Infinity;
  if (row) { try { now = await markets(50000); } catch { now = held; } free = room(); }
  const worker = async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      try {
        const name = nameOf(s), k = kept.get(name + '|' + tf), have = row && k && k.bars.t[k.bars.t.length - 1] >= today;
        if (row && !have && free-- <= 0) throw new Error('waiting for its turn');
        const b = cut(have ? k.bars : await bars(s, tf, { maxAge: age, cap: SCAN_PACE, stop }), n), m = now && now.by.get(name);
        out.set(s, have && m && m.last > 0 && now.at > k.at ? moved(b, m.last) : b);
      } catch (e) { errors[s] = e.message; }
      if (onDone) onDone();
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return { bars: out, errors };
}
function moved(b, px) {
  const i = b.t.length - 1, c = b.c.slice(), h = b.h.slice(), l = b.l.slice();
  c[i] = px; h[i] = Math.max(h[i], px); l[i] = Math.min(l[i], px);
  return { ...b, c, h, l };
}
