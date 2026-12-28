// Markets: a whole list at a glance - breadth, a heat map grouped by sector, sector table, movers.
//
// Everything here is computed from a year of daily closes per symbol. On the shared page those
// arrive in one small file (data/pack.json, written by tools/snapshot.py: pack_row); with a server
// they are cut from ordinary daily bars (packFromBars - the same thing, kept in step by tests).
import { h, clear, morph, store, bus, fmtPrice, fmtPct, fmtDate, clamp, srcName, prevClose } from './util.js';
import { backend, getBatch, universes, stockSectors, portfolios } from './data.js';
import { api } from './api.js';
import { Board, Held, mayStream } from './board.js';
import { coinFuture } from './static.js';
import { isCoin } from './days.js';
import { refine } from './coins.js';

export const PERIODS = [['1D', '1 day'], ['1W', '1 week'], ['1M', '1 month'], ['3M', '3 months'], ['6M', '6 months'], ['YTD', 'year to date'], ['1Y', '1 year']];
// the change, in percent, at which a tile reaches full color
const FULL = { '1D': 3, '1W': 6, '1M': 12, '3M': 20, '6M': 30, YTD: 40, '1Y': 50 };
const PACK_DAYS = 375;
const TYPE_GROUP = { ETF: 'ETFs', FUTURE: 'Futures', INDEX: 'Indexes', CURRENCY: 'Currencies', CRYPTOCURRENCY: 'Crypto', EQUITY: 'Other stocks', MUTUALFUND: 'Mutual funds', MONEYMARKET: 'Money market funds' };

// ───────────────────────── pure parts (tests/markets.mjs) ─────────────────────────
// Daily bars -> the last year of closes, plus the average value traded a day over the 20 bars
// before the newest. That is price x shares for stocks and ETFs, price x contracts for
// a perpetual (XYZ:, LIGHTER:); crypto volume already comes in
// dollars; for indexes, futures and currencies the feed's volume cannot be turned into dollars,
// so there is no figure (0).
export function packFromBars(b) {
  // (another currency: no dollar figure here; the shared page's summary file converts it)
  const n = b.t.length, type = b.meta && b.meta.type, usd = !b.meta || !b.meta.currency || b.meta.currency === 'USD', kind = !usd ? 0 : type === 'EQUITY' || type === 'ETF' || type === 'PERP' ? 1 : type === 'CRYPTOCURRENCY' ? 2 : 0;
  let k = n - 1;
  while (k > 0 && b.t[k - 1] >= b.t[n - 1] - PACK_DAYS * 86400) k--;
  const lo = Math.max(0, n - 21);
  let s = 0;
  for (let i = lo; i < n - 1; i++) s += kind === 1 ? b.c[i] * b.v[i] : kind === 2 ? b.v[i] : 0;
  const prev = b.meta && b.meta.prev;
  return { t: b.t.slice(k), c: b.c.slice(k), dv: Math.floor(s / Math.max(1, n - 1 - lo) + 0.5), ...(prev && prev.t === b.t[n - 1] ? { prev } : {}) };
}
// A row of data/pack.json -> the same shape.
export function decodePack(row) {
  const t = [row.d0 * 86400];
  for (const d of row.dd) t.push(t[t.length - 1] + d * 86400);
  return { t, c: row.c, dv: row.dv, f: row.f, ...(row.pv ? { prev: { t: t[t.length - 1], c: row.pv } } : {}) };
}
// The same calendar day `months` earlier (the month's last day if it has no such day), as seconds.
export function monthsBack(t, months) {
  const d = new Date(t * 1000), mm = d.getUTCMonth() - months, y = d.getUTCFullYear() + Math.floor(mm / 12), m = ((mm % 12) + 12) % 12;
  return Date.UTC(y, m, Math.min(d.getUTCDate(), new Date(Date.UTC(y, m + 1, 0)).getUTCDate())) / 1000;
}
/**
 * What the views show for one symbol. Changes are measured from the last close at or before the
 * start of each period (one calendar week, month, ... before the newest bar; the last bar of the
 * previous year for year to date), so a holiday or a weekend never shortens a period. NaN where
 * the history does not reach back far enough.
 */
export function stats(p) {
  const { t, c } = p, n = c.length, last = c[n - 1], T = t[n - 1];
  const baseAt = (cut) => { let i = n - 1; while (i >= 0 && t[i] > cut) i--; return i >= 0 ? c[i] : NaN; };
  const pct = (b) => (b > 0 ? (last / b - 1) * 100 : NaN);
  const chg = {
    '1D': pct(prevClose(p)), '1W': pct(baseAt(T - 7 * 86400)), '1M': pct(baseAt(monthsBack(T, 1))), '3M': pct(baseAt(monthsBack(T, 3))),
    '6M': pct(baseAt(monthsBack(T, 6))), YTD: pct(baseAt(Date.UTC(new Date(T * 1000).getUTCFullYear(), 0, 1) / 1000 - 1)), '1Y': pct(baseAt(monthsBack(T, 12))),
  };
  const mean = (len) => { if (n < len) return NaN; let s = 0; for (let i = n - len; i < n; i++) s += c[i]; return s / len; };
  const m50 = mean(50), m200 = mean(200);
  // the 52-week range of closes; needs most of a year of history to mean anything
  const from = monthsBack(T, 12);
  let hi = -Infinity, lo = Infinity, cnt = 0;
  for (let i = n - 1; i >= 0 && t[i] >= from; i--) { if (c[i] > hi) hi = c[i]; if (c[i] < lo) lo = c[i]; cnt++; }
  const year = cnt >= 150;
  return { last, t: T, chg, above50: m50 === m50 ? last > m50 : null, above200: m200 === m200 ? last > m200 : null, atHigh: year && last >= hi, atLow: year && last <= lo, fromHigh: year ? (last / hi - 1) * 100 : NaN, dv: p.dv };
}
export function median(xs) {
  const a = xs.filter((x) => x === x).sort((x, y) => x - y), n = a.length;
  return n ? (n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2) : NaN;
}
// Breadth of a set of rows (each { s: stats }) over one period.
export function breadth(rows, period, get = (r) => r.s.chg[period]) {
  const ch = rows.map(get).filter((x) => x === x), share = (k) => { const v = rows.map((r) => r.s[k]).filter((x) => x !== null); return v.length ? (v.filter(Boolean).length / v.length) * 100 : NaN; };
  return { n: ch.length, up: ch.filter((x) => x > 0).length, down: ch.filter((x) => x < 0).length, median: median(ch), above50: share('above50'), above200: share('above200'), highs: rows.filter((r) => r.s.atHigh).length, lows: rows.filter((r) => r.s.atLow).length };
}
// Which calendar a row trades on, for comparing newest bars: rows on different calendars are never
// compared (Tokyo has Friday's bar while New York is shut for a holiday; a coin future has Monday's
// from Friday evening on). From the type and the exchange's name as the feed gives it (catalog `exch`, series
// meta.exchange), so the shared page and a server agree. An exchange not listed is its own calendar.
const US_EXCH = ['NYSE', 'NasdaqGS', 'NasdaqGM', 'NasdaqCM', 'NYSE American', 'NYSEArca', 'Cboe US', 'TXSE', 'BATS', 'Nasdaq', 'OTC Markets', 'Nasdaq GIDS', 'Cboe Indices', 'Chicago Options', 'DJI', 'SNP'];
const CME_EXCH = ['CME', 'CBOT', 'NY Mercantile', 'COMEX'];
export function calendarOf(r) {
  const type = r.type || '', exch = r.exch || '';
  if (type === 'CRYPTOCURRENCY') return 'coin';
  if (type === 'CURRENCY') return 'fx';
  if (type === 'FUTURE') return coinFuture(r.sym || '') ? 'future|coin' : 'future|' + (CME_EXCH.includes(exch) ? 'CME' : exch);
  return (type === 'INDEX' ? 'index|' : type === 'EQUITY' || type === 'ETF' ? 'stock|' : type + '|') + (US_EXCH.includes(exch) ? 'US' : exch || r.mkt || '');
}
// Rows read within this many seconds of each other count as read together (one build reads its
// core list over a few minutes, in no fixed order).
const READ_TOGETHER = 300;
const STOPPED_DAYS = 7; // a market back from its longest closure (Golden Week: six days from bar to bar) is re-read in turns; the rows not yet reached have not stopped (screen.js: STALE_DAYS)
/**
 * Marks each row `old`: its newest bar is older than the newest bar on its calendar, AND it was
 * read before any row that has that bar (the wider lists are refreshed in turns, so some copies
 * predate the session). Its "1 day" change is then the session before's and must not be mixed in.
 * A row read no earlier than a holder of the newer bar simply has no such session (a holiday of
 * its own, a market that opens later): that is its newest day, not a stale copy. Unless it is
 * more than a week behind (longer than any market here shuts): that series has stopped (a delisting, a halt), however lately
 * it was read, and is marked `stopped` as well. Rows are
 * { sym, type, exch, mkt, f: when read (s), p: the closes read then, q: its live price if it has
 * one, s: { t: newest bar } }. A live price tells to the second when the feed had the new session
 * (not when the session began: some markets' quotes come a quarter of an hour late). Returns how many
 * are old.
 */
export function markOld(rows) {
  const newest = new Map(), read = new Map(), own = (r) => !r.q || (!!r.p && r.p.t[r.p.t.length - 1] === r.s.t); // the newest bar is in the copy itself
  const saw = (r) => Math.min(own(r) ? r.f - READ_TOGETHER : Infinity, r.q ? r.q.asof : Infinity);
  for (const r of rows) { r.cal = calendarOf(r); if (!(r.s.t <= newest.get(r.cal))) newest.set(r.cal, r.s.t); }
  for (const r of rows) if (r.s.t === newest.get(r.cal) && saw(r) > 0 && !(saw(r) >= read.get(r.cal))) read.set(r.cal, saw(r)); // the earliest read that saw the newest bar
  const session = newest.get('stock|US'); // a mutual fund has one price a day, out in the evening: until then its newest change is the day before's
  let n = 0;
  for (const r of rows) {
    r.stopped = r.s.t < newest.get(r.cal) - STOPPED_DAYS * 86400;
    r.old = r.stopped || (r.type === 'MUTUALFUND' && r.s.t < session) || (r.s.t < newest.get(r.cal) && !(r.f >= read.get(r.cal)));
    if (r.old) n++;
  }
  return n;
}
// Where a list's figures come from and how old they are, at `now` (s). `built`: when they were read;
// `behind`: how many rows lack the newest session; `shared`, `partial`: the published site, and whether part of it could not be read.
// (A time of another day comes with its date: when the publishing job stops, or over a weekend, the time alone would pass for today's.)
const clock = (s, now, sec) => {
  const d = new Date(s * 1000), today = d.toDateString() === new Date(now * 1000).toDateString();
  return (today ? '' : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ', ') + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(sec ? { second: '2-digit' } : {}) });
};
export function sourceNote(rows, { now, shared = false, built = 0, behind = 0, partial = false }) {
  if (!rows.length) return '';
  const live = [], rest = [];
  for (const r of rows) (r.q && now - r.q.asof < 180 && now - r.q.at < 3600 ? live : rest).push(r); // (a quote of another day can be sent again)
  const fs = rest.map((r) => r.f).filter(Boolean), lo = clock(Math.min(...fs), now), hi = clock(Math.max(...fs), now), est = live.filter((r) => r.q.est).length;
  const old = now - Math.min(...fs) > 18 * 3600; // (then a quarter of an hour is not what matters)
  const behindBy = live.map((r) => r.q.asof - r.q.at).filter((x) => x > 90), fast = live.length - behindBy.length, min = Math.round(median(behindBy) / 60);
  const read = shared ? `read ${lo === hi ? `at ${hi}` : `between ${lo} and ${hi}`} your time` : `as of ${clock(built, now)}`;
  let s = !live.length ? `Exchange quotes ${read}${old ? '.' : '; the feed runs up to 15 minutes late.'}`
    : !fast ? `Delayed quotes as they arrive, about ${min} min behind the exchange: ${live.length} of ${rows.length}.`
    : `Live: ${fast} of ${rows.length}${est ? `, ${est === fast ? 'all' : est} estimated from a market that trades alongside` : ''}${behindBy.length ? `; ${behindBy.length} more on quotes about ${min} min behind` : ''}.`;
  if (live.length && rest.length) s += ` The rest ${read}${old ? '' : ', up to 15 minutes late'}.`;
  if (behind) s += ` ${behind} ${behind === 1 ? 'symbol has' : 'symbols have'} no bar for the newest session yet: gray on the 1-day view.`;
  if (shared && partial) s += ' Part of this list is on a second data site that could not be read just now; its symbols appear when it answers.';
  return s;
}
// A portfolio's change over a period with what it holds now: its worth against the worth of the same shares at the
// start. Holdings without a figure (no price, too short a history) are left out; `part` is the share of `total` counted.
export function weighted(rows, of, total) {
  let now = 0, then = 0;
  for (const r of rows) { const x = of(r); if (r.worth && x === x && x > -100) { now += r.worth; then += r.worth / (1 + x / 100); } }
  return { chg: then > 0 ? (now / then - 1) * 100 : NaN, part: total > 0 ? now / total : 0 };
}
/**
 * Squarified treemap (Bruls, Huizing, van Wijk): lays items out in a rectangle with areas in
 * proportion to their `v`, keeping tiles as close to square as it can. Returns [{ item, x, y, w, h }].
 */
export function treemap(items, x, y, w, h) {
  const out = [], list = items.filter((it) => it.v > 0), total = list.reduce((s, it) => s + it.v, 0);
  if (!total || w <= 0 || h <= 0) return out;
  const k = (w * h) / total, rest = list.map((it) => ({ it, a: it.v * k })).sort((p, q) => q.a - p.a);
  let i = 0;
  while (i < rest.length) {
    const short = Math.min(w, h), row = [];
    let sum = 0, best = Infinity, j = i;
    while (j < rest.length) {
      const a = rest[j].a, s2 = sum + a, mx = row.length ? row[0].a : a;
      const worst = Math.max((short * short * mx) / (s2 * s2), (s2 * s2) / (short * short * a));
      if (row.length && worst > best) break;
      best = worst; sum = s2; row.push(rest[j]); j++;
    }
    const thick = sum / short;
    if (w >= h) { let yy = y; for (const r of row) { const hh = r.a / thick; out.push({ item: r.it, x, y: yy, w: thick, h: hh }); yy += hh; } x += thick; w -= thick; }
    else { let xx = x; for (const r of row) { const ww = r.a / thick; out.push({ item: r.it, x: xx, y, w: ww, h: thick }); xx += ww; } y += thick; h -= thick; }
    i = j;
  }
  return out;
}
// Diverging color: neutral gray at no change, growing toward the up or down hue. Returns [r, g, b].
const hex = (s) => { const m = /^#?([0-9a-f]{6})$/i.exec(s.trim()); const v = m ? parseInt(m[1], 16) : 0x808080; return [(v >> 16) & 255, (v >> 8) & 255, v & 255]; };
export function tileRgb(pct, full, mid, up, down) {
  if (!(pct === pct)) return mid;
  const x = clamp(pct / full, -1, 1), a = Math.pow(Math.abs(x), 0.75), to = x >= 0 ? up : down;
  return mid.map((m, k) => Math.round(m + (to[k] - m) * a));
}
const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };

// ───────────────────────── the view ─────────────────────────
let root, cfg, lists = {}, rows = [], bySym = new Map(), loadedFor = null, loadSeq = 0, focus = null, timer = null, shared = false, built = 0, behind = 0;
const persist = () => store.set('mk.cfg', cfg);
// Your own holdings (the local app only): the list's name in the menu -> what the sheet says
const OWN = 'Portfolio: ';
let books = {};
const book = () => books[cfg.list] || null;
const sizing = () => (book() ? cfg.own || 'pos' : cfg.size); // (a portfolio has a third way, and remembers its own choice)
const setBooks = (all) => { books = Object.fromEntries(Object.entries(all).map(([k, v]) => [OWN + k, v])); return Object.fromEntries(Object.entries(books).map(([k, v]) => [k, (v.held || []).map((x) => x.sym)])); };
const money = (v) => (v >= 1e9 ? `$${(v / 1e9).toFixed(1)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(0)}M` : `$${Math.round(v / 1e3)}K`);
// Group by sector; a list that mixes markets groups the foreign ones by their index instead, so
// Japan's banks and America's are not one tile group
let mixed = false;
// What a tile says: the symbol without what the provider adds to it ('HYPE32196-USD' is HYPE, 'NQ=F' is NQ)
export const tileName = (sym, type) => (type === 'CRYPTOCURRENCY' ? sym.replace(/-[A-Z]+$/, '').replace(/([A-Z])\d{4,5}$/, '$1') : sym.replace(/=[FX]$/, ''));
const groupOf = (r) => (mixed && r.mkt ? r.mkt : r.sector || r.mkt || TYPE_GROUP[r.type] || 'Other');
const val = (r) => (cfg.period === '1D' && r.old ? NaN : r.s.chg[cfg.period]); // see markOld()

// ── live prices (board.js) ──
// They arrive while the view is on screen, and only then.
const held = new Held(stats);
let board = null, followed = null, painting = 0;
const showing = () => !!(root && root.offsetParent) && !document.hidden;
function take(sym, q) {
  if (held.take(sym, q, bySym.get(sym)) && !painting) painting = setTimeout(repaint, rows.length > 1200 ? 1500 : 500);
}
function follow() {
  const on = showing() && loadedFor === cfg.list && mayStream() ? rows : null;
  if (on === followed) return;
  followed = on;
  if (!board) board = new Board(take);
  board.follow(on ? [...on].sort((a, b) => (book() ? b.worth - a.worth : 0) || (b.s.dv || 0) - (a.s.dv || 0)) : []); // the largest tiles are heard first
}

let builtKey = null, partial = false;
async function load() {
  const my = ++loadSeq, be = await backend(), ix = be.info();
  if (book()) { const all = await portfolios(); if (my !== loadSeq) return; if (all[cfg.list.slice(OWN.length)]) Object.assign(lists, setBooks(all)); } // (the sheet may have been saved since; if the server does not answer, the last reading stays)
  const syms = lists[cfg.list] || [], mine = new Map(((book() || {}).held || []).map((x) => [x.sym, x]));
  let stamp = 0, nextKey = null;
  const { sectors, stocks } = await stockSectors();
  const out = [], add = (r) => { r.s = stats(r.p); out.push(r); };
  if (ix) {
    const pk = await be.pack(syms.some((s) => { const e = ix.by.get(s); return e && e.tier === 3; }));
    if (my !== loadSeq) return;
    const key = pk.key ?? pk.generated; // every site the rows came from (a data site rebuilds on its own)
    if (key === builtKey && loadedFor === cfg.list) return finer(my); // nothing new since the last look
    stamp = pk.generated; nextKey = key; partial = !!pk.partial;
    for (const sym of syms) {
      const row = pk.s[sym], e = ix.by.get(sym); if (!row || !e) continue;
      const p = decodePack(row);
      add({ sym, name: e.name, type: e.type, exch: e.exch || '', sector: e.sector != null ? ix.sectors[e.sector] : null, mkt: e.mkt || null, cur: e.cur || null, f: p.f, p });
    }
  } else {
    const st = root.querySelector('.mk-note');
    const { bars } = await getBatch(syms, '1d', { limit: 400, maxAge: 240000, onProgress: (d, n) => { if (st && my === loadSeq && d < n) st.textContent = `Loading ${d} of ${n}…`; } });
    stamp = Date.now() / 1000;
    for (const sym of syms) {
      const b = bars.get(sym); if (!b || b.t.length < 2) continue;
      add({ sym, name: b.meta.name || sym, type: b.meta.type, exch: b.meta.exchange || '', sector: stocks[sym] != null ? sectors[stocks[sym]] : null, f: b.fetched || stamp, p: packFromBars(b), worth: mine.has(sym) ? mine.get(sym).value : 0 });
    }
  }
  if (my !== loadSeq) return; // a newer request owns the view; this one must leave no trace
  if ((book() || {}).wait) setTimeout(() => { if (my === loadSeq && showing()) load().catch(() => {}); }, 5000); // (until you have answered macOS)
  const again = loadedFor === cfg.list && rows.length > 0 && out.length > 0;
  built = stamp; builtKey = nextKey;
  for (const r of out) held.onto(r);
  behind = markOld(out);
  mixed = new Set(out.map((r) => r.mkt || '')).size > 1;
  rows = out; bySym = new Map(rows.map((r) => [r.sym, r])); loadedFor = cfg.list;
  if (again && drawn) { drawn(); repaint(); } else draw(); // the same list read again: nothing the user has open is closed
  follow();
  if (ix) finer(my);
}
// The summary file has Yahoo's closes. Those of a coin worth a few millionths have one figure, yesterday's among them, which
// today's change is measured from: its exchange's own take their place once they are read (coins.js, refine).
async function finer(my) {
  const own = async (r) => {
    const p = r.p, b = await refine({ symbol: r.sym, t: p.t, o: p.c, h: p.c, l: p.c, c: p.c, meta: { asof: r.f } }, 86400);
    if (!b.meta.exact || my !== loadSeq) return false;
    if (r.p !== p) return own(r); // its day has ended meanwhile: the same candles onto that
    r.own = true; r.p = { ...p, c: b.c }; r.s = stats(r.p); r.q = null; held.onto(r); return true;
  };
  if ((await Promise.all(rows.filter((r) => isCoin(r) && !r.own).map(own))).includes(true)) repaint();
}

const noteText = () => sourceNote(rows, { now: Date.now() / 1000, shared, built, behind, partial }) + bookNote();
// What of a portfolio the view cannot show, and how old its sheet is
function bookNote() {
  const b = book(); if (!b || !b.held) return '';
  const got = new Set(rows.map((r) => r.sym)), lost = b.held.filter((x) => !got.has(x.sym)), n = b.unpriced.n + lost.length, v = b.unpriced.value + lost.reduce((s, x) => s + x.value, 0);
  return ` Holdings as saved ${new Date(b.saved * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.${n ? ` ${n} without a price here (bonds, private holdings, delisted), ${(v / b.total * 100).toFixed(1)}% of the value.` : ''}`;
}

function theme() {
  const cs = getComputedStyle(document.documentElement), v = (k) => cs.getPropertyValue(k).trim(), light = document.documentElement.dataset.theme === 'light';
  return { mid: hex(light ? '#d9dee5' : '#2a323d'), up: hex(light ? '#0f9a74' : '#16b88c'), down: hex(light ? '#d8443c' : '#e5564e'), upCss: v('--up'), downCss: v('--down') };
}
const css = (rgb) => `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`, pc = (x) => (x === x ? `${x.toFixed(0)}%` : '–');

// The list's figures over the chosen period: breadth, groups by their median, strongest and weakest
function summarize() {
  const groups = new Map();
  for (const r of rows) { const g = groupOf(r); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(r); }
  if (focus && !groups.has(focus)) focus = null;
  const rank = (g) => (g.b.median === g.b.median ? g.b.median : -1e9);
  const gstats = [...groups].map(([name, list]) => ({ name, list, b: breadth(list, cfg.period, val) })).sort((a, b) => rank(b) - rank(a));
  const pool = (focus ? groups.get(focus) : rows).filter((r) => val(r) === val(r)).sort((a, b) => val(b) - val(a)), k = Math.min(10, Math.floor(pool.length / 2));
  return { br: breadth(rows, cfg.period, val), gstats, top: pool.slice(0, k), low: pool.slice(-k).reverse() };
}
function statsBlock({ br }) {
  const per = cfg.period, own = book() ? weighted(rows, val, book().total) : null, tile = (label, value, sub, cls) => h('div', { class: 'stat' }, h('small', null, label), h('b', { class: cls || '' }, value), sub ? h('span', { class: 'muted' }, sub) : null);
  return h('div', { class: 'stats' },
    own ? tile(`Portfolio · ${per}`, fmtPct(own.chg), per === '1D' ? `by value, ${pc(own.part * 100)} of it counted` : `today's holdings, ${pc(own.part * 100)} counted`, own.chg >= 0 ? 'up' : 'dn') : null,
    tile(`Advancing · ${per}`, br.n ? `${br.up} of ${br.n}` : '–', br.n ? `${pc((br.up / br.n) * 100)} up, ${br.down} down` : ''),
    tile(`Median change · ${per}`, fmtPct(br.median), '', br.median >= 0 ? 'up' : 'dn'),
    tile('Above 50-day average', pc(br.above50), 'of those with 50 days of history'),
    tile('Above 200-day average', pc(br.above200), 'of those with 200 days of history'),
    tile('52-week closing highs / lows', `${br.highs} / ${br.lows}`, 'newest close is the highest or lowest of the year'));
}
// The group table (also the table view of the heat map's group level) and the movers. `keep` is the
// order to hold to: under the pointer the figures move but the rows stay where they are.
let order = null;
function tablesBlock({ gstats, top, low }, keep = null) {
  const per = cfg.period, held = (list, key, was) => { if (!was) return list; const by = new Map(list.map((x) => [x[key], x])); return was.every((k) => by.has(k)) && was.length === list.length ? was.map((k) => by.get(k)) : list; };
  gstats = held(gstats, 'name', keep && keep.groups);
  if (keep) { const still = (syms) => syms.map((s) => bySym.get(s)).filter((r) => r && val(r) === val(r)); if (keep.top.length === top.length) { top = still(keep.top); low = still(keep.low); } }
  order = { groups: gstats.map((g) => g.name), top: top.map((r) => r.sym), low: low.map((r) => r.sym) };
  const maxAbs = Math.max(0.01, ...gstats.map((g) => Math.abs(g.b.median) || 0));
  const gt = h('table', { class: 'grid mk-groups' }, h('thead', null, h('tr', null, h('th', null, gstats.length > 1 ? 'Group' : 'List'), h('th', null, `Median ${per}`), h('th', { class: 'l' }, ''), h('th', { title: 'Share of the group that is up over the period' }, 'Up'), h('th', { title: 'Share of the group above its 50-day average' }, '> 50-day'), h('th', { title: 'Symbols in the group' }, 'N'))),
    h('tbody', null, gstats.map((g) => {
      const m = g.b.median, wd = m === m ? (Math.abs(m) / maxAbs) * 50 : 0;
      return h('tr', { class: focus === g.name ? 'cur' : '', title: 'Show only this group in the heat map', 'data-group': g.name },
        h('td', null, g.name), h('td', { class: m >= 0 ? 'up' : 'dn' }, fmtPct(m)),
        h('td', { class: 'l' }, h('div', { class: 'dbar' }, h('i', { style: { width: wd + '%', [m >= 0 ? 'left' : 'right']: '50%', background: m >= 0 ? th.upCss : th.downCss } }))),
        h('td', null, g.b.n ? pc((g.b.up / g.b.n) * 100) : '–'), h('td', null, pc(g.b.above50)), h('td', null, String(g.list.length)));
    })));
  const mv = (title, list) => h('div', null, h('h4', null, title), h('table', { class: 'grid' }, h('tbody', null, list.map((r) => h('tr', { 'data-sym': r.sym },
    h('td', null, h('b', null, r.sym)), h('td', { class: 'l muted mk-name' }, r.name), h('td', null, fmtPrice(r.s.last, r.sym)), h('td', { class: val(r) >= 0 ? 'up' : 'dn' }, fmtPct(val(r))))))));
  return h('div', { class: 'mk-tables' },
    h('div', null, h('h4', null, gstats.length > 1 ? 'By group' : 'Summary'), gt),
    top.length ? mv(`Strongest · ${per}`, top) : null, low.length ? mv(`Weakest · ${per}`, low) : null);
}
const groupTitle = (g) => `${g.name}: median ${fmtPct(g.b.median)} over ${PERIODS.find((p) => p[0] === cfg.period)[1]}. Click to show only this group.`;

let th = null, tiles = [], labels = new Map(), drawn = null, tipFor = null, parts = null; // what is on screen
// One tile's color and figure
function paintTile(t) {
  const x = val(t.r); if (Object.is(x, t.x)) return;
  t.x = x;
  const rgb = tileRgb(x, FULL[cfg.period], th.mid, th.up, th.down);
  t.el.style.background = css(rgb); t.el.style.color = lum(rgb) > 0.36 ? '#0b0e12' : '#f3f6f9';
  if (t.pct) t.pct.textContent = x === x ? fmtPct(x, Math.abs(x) >= 10 ? 1 : 2) : '';
}
// New prices onto what is on screen. Tiles keep their place: their size is what is traded, not the change.
function repaint() {
  clearTimeout(painting); painting = 0;
  if (!parts || loadedFor !== cfg.list || !showing()) return;
  behind = markOld(rows);
  const v = summarize();
  for (const t of tiles) paintTile(t);
  for (const g of v.gstats) { const el = labels.get(g.name); if (el) { el.title = groupTitle(g); el.lastChild.textContent = fmtPct(g.b.median, 1); } }
  morph(parts.stats, statsBlock(v));
  morph(parts.tables, tablesBlock(v, parts.tables.matches(':hover') ? order : null));
  if (tipFor) fillTip();
  writeNote();
}
// (also by the clock: when the prices stop, nothing else would say so)
function writeNote() { if (parts && loadedFor === cfg.list && showing()) root.querySelector('.mk-note').textContent = noteText(); }
function fillTip() {
  const r = bySym.get(tipFor), tip = parts.tip, x = r && val(r), now = Date.now() / 1000; if (!r) { tip.hidden = true; return; }
  clear(tip);
  tip.append(h('div', null, h('b', null, r.sym), ' ', h('span', { class: 'muted' }, r.name)),
    x === x ? h('div', null, fmtPrice(r.s.last, r.sym) + (r.cur ? ' ' + (r.cur === 'GBp' ? 'pence' : r.cur) : ''), ' ', h('b', { class: x >= 0 ? 'up' : 'dn' }, fmtPct(x)), h('span', { class: 'muted' }, ` over ${PERIODS.find((p) => p[0] === cfg.period)[1]}`))
      : h('div', null, fmtPrice(r.s.last, r.sym), ' ', h('span', { class: 'muted' }, r.old ? `newest bar is ${fmtDate(r.s.t)}: ${r.stopped ? 'this series has stopped' : 'not read yet this session'}` : `no figure for ${PERIODS.find((p) => p[0] === cfg.period)[1]}`)),
    h('div', { class: 'muted' }, PERIODS.filter(([id]) => id !== cfg.period).map(([id]) => `${id} ${fmtPct(r.s.chg[id], 1)}`).join(' · ')),
    ...(r.worth ? [h('div', null, `$${Math.round(r.worth).toLocaleString('en-US')} held · ${(r.worth / book().total * 100).toFixed(2)}% of the portfolio`)] : []),
    h('div', { class: 'muted' }, `${r.s.dv ? `${money(r.s.dv)} a day` : 'no dollar-volume figure'} · ${r.s.atHigh ? '52-week closing high' : r.s.atLow ? '52-week closing low' : r.s.fromHigh === r.s.fromHigh ? `${fmtPct(r.s.fromHigh, 1)} from 52-week high` : 'under a year of history'} · ${r.q && (r.q.est || r.q.asof > r.f) ? (r.q.est ? `estimate via ${srcName(r.q.est)}, ` : 'price of ') + clock(r.q.at, now, true) : `read ${clock(r.f, now)}`}`));
}

function draw() {
  if (!root) return;
  const per = cfg.period, perName = PERIODS.find((p) => p[0] === per)[1];
  th = theme(); parts = null; drawn = null; tiles = []; labels = new Map(); tipFor = null; order = null;
  const head = root.querySelector('.mk-head'), body = root.querySelector('.mk-body');
  clear(head); clear(body);
  head.append(h('h2', null, 'Markets'),
    h('select', { title: 'Which list to show', onchange: (e) => { cfg.list = e.target.value; focus = null; persist(); draw(); follow(); load(); } }, Object.keys(lists).map((k) => h('option', { value: k, selected: k === cfg.list }, k))),
    h('div', { class: 'seg', role: 'group', 'aria-label': 'Period' }, PERIODS.map(([id, name]) => h('button', { class: id === per ? 'on' : '', title: `Change over ${name}`, onclick: () => { cfg.period = id; persist(); draw(); } }, id))),
    h('label', { class: 'mk-size', title: `Tile area. ${book() ? 'Position is what you hold of it, as the sheet has it. ' : ''}Dollar volume is the average value traded per day over the last 20 sessions.` }, 'Size by',
      h('select', { onchange: (e) => { cfg[book() ? 'own' : 'size'] = e.target.value; persist(); draw(); } }, [...(book() ? [['pos', 'Position']] : []), ['dv', 'Dollar volume'], ['eq', 'Equal']].map(([v, l]) => h('option', { value: v, selected: sizing() === v }, l)))),
    h('span', { class: 'mk-note muted' }, loadedFor === cfg.list ? noteText() : 'Loading…'));
  if (loadedFor !== cfg.list) return;
  if (!rows.length) { body.append(h('div', { class: 'empty' }, (book() || {}).error ? `This portfolio's sheet cannot be read: ${book().error}.` : 'No data for this list.')); return; }

  const view = summarize(), full = FULL[per];
  const map = h('div', { class: 'hmap', role: 'img', 'aria-label': `Heat map of ${rows.length} symbols colored by change over ${perName}; the same figures are in the tables below.` }), tip = h('div', { class: 'hmap-tip', hidden: true });
  const legend = h('div', { class: 'hmap-legend' }, h('span', null, `−${full}%`), h('i', { style: { background: `linear-gradient(90deg, ${css(th.down)}, ${css(th.mid)}, ${css(th.up)})` } }), h('span', null, `+${full}%`),
    h('span', { class: 'muted' }, `color = change over ${perName} · area = ${{ pos: 'what you hold of it', dv: 'dollars traded a day (20-day average)', eq: 'equal' }[sizing()]}${focus ? '' : ' · click a tile to open its chart'}`),
    focus ? h('button', { class: 'ghost', onclick: () => { focus = null; draw(); } }, `Showing ${focus} only · show all`) : null);
  const lay = () => {
    clear(map); tiles = []; labels = new Map();
    const W = map.clientWidth, H = map.clientHeight; if (W < 40 || H < 40) return;
    const all = summarize().gstats, shown = focus ? all.filter((g) => g.name === focus) : all;
    // symbols with no dollar-volume figure (indexes, futures, currencies) take the typical size
    // the smallest tile: a share of the whole, and at least a twentieth of an average one, so a short
    // list shows every symbol even beside a giant
    const by = sizing(), big = (r) => (by === 'pos' ? r.worth : r.s.dv);
    const count = shown.reduce((q, g) => q + g.list.length, 0), sum = shown.reduce((s, g) => s + g.list.reduce((q, r) => q + (big(r) || 0), 0), 0), floor = Math.max(sum * 0.0004, sum / Math.max(1, count * 20));
    const typical = median(shown.flatMap((g) => g.list.map((r) => big(r) || NaN))) || 1;
    const size = (r) => (by === 'eq' ? 1 : Math.max(big(r) || (by === 'pos' ? 0 : typical), floor, 1));
    const boxes = treemap(shown.map((g) => ({ g, v: g.list.reduce((s, r) => s + size(r), 0) })), 0, 0, W, H);
    for (const bx of boxes) {
      const g = bx.item.g, label = shown.length > 1 && bx.w > 70 && bx.h > 46, top = label ? 15 : 0;
      if (label) { const el = h('div', { class: 'hmap-group', style: { left: bx.x + 2 + 'px', top: bx.y + 1 + 'px', width: bx.w - 4 + 'px' }, title: groupTitle(g), onclick: () => { focus = g.name; draw(); } }, g.name, h('span', null, fmtPct(g.b.median, 1))); labels.set(g.name, el); map.append(el); }
      for (const t of treemap(g.list.map((r) => ({ r, v: size(r) })), bx.x + 1, bx.y + top + 1, bx.w - 2, bx.h - top - 2)) {
        const r = t.item.r, w = t.w - 2, hh = t.h - 2; if (w < 1 || hh < 1) continue;
        const el = h('div', { class: 'tile', 'data-sym': r.sym, style: { left: t.x + 1 + 'px', top: t.y + 1 + 'px', width: w + 'px', height: hh + 'px', fontSize: clamp(Math.min(w / 4.3, hh / 2.5), 9, 19) + 'px' } });
        const pct = w >= 40 && hh >= 31 ? h('span') : null;
        if (w >= 30 && hh >= 15) el.append(h('b', null, tileName(r.sym, r.type)));
        if (pct) el.append(pct);
        const one = { r, el, pct }; paintTile(one); tiles.push(one);
        map.append(el);
      }
    }
  };
  map.addEventListener('mousemove', (e) => {
    const el = e.target.closest('.tile'), sym = el && bySym.has(el.dataset.sym) ? el.dataset.sym : null;
    if (!sym) { tipFor = null; tip.hidden = true; return; }
    if (sym !== tipFor) { tipFor = sym; fillTip(); }
    tip.hidden = false;
    const box = map.getBoundingClientRect(), tw = tip.offsetWidth, thh = tip.offsetHeight;
    tip.style.left = clamp(e.clientX - box.left + 14, 0, Math.max(0, box.width - tw)) + 'px';
    tip.style.top = (e.clientY - box.top + 16 + thh > box.height ? e.clientY - box.top - thh - 10 : e.clientY - box.top + 16) + 'px';
  });
  map.addEventListener('mouseleave', () => { tipFor = null; tip.hidden = true; });
  map.addEventListener('click', (e) => { const el = e.target.closest('.tile'); if (el) api.openChart(el.dataset.sym, '1d'); });
  const tables = tablesBlock(view);
  tables.addEventListener('click', (e) => {
    const tr = e.target.closest('tr'), { sym, group } = tr ? tr.dataset : {};
    if (sym) api.openChart(sym, '1d'); else if (group) { focus = focus === group ? null : group; draw(); }
  });
  parts = { stats: statsBlock(view), tables, tip };
  body.append(parts.stats, legend, h('div', { class: 'hmap-wrap' }, map, tip), tables);
  lay();
  drawn = lay;
}

export async function mount(el) {
  root = el;
  cfg = store.get('mk.cfg', null) || { list: '', period: '1D', size: 'dv' };
  el.append(h('div', { class: 'mk' }, h('div', { class: 'mk-head' }), h('div', { class: 'mk-body' }, h('div', { class: 'empty' }, 'Loading…'))));
  const be = await backend();
  shared = !!be.info();
  const uni = await universes(), wls = Object.fromEntries(Object.entries(api.watchlists()).map(([k, v]) => ['Watchlist: ' + k, v]));
  lists = { ...setBooks(await portfolios()), ...uni, ...wls };
  // start on the S&P 500: it groups by sector and loads quickly
  const names = Object.keys(lists);
  if (!lists[cfg.list]) cfg.list = names.find((k) => k.startsWith('S&P 500')) || names.find((k) => k.startsWith('Large caps')) || names[0];
  let rt = null;
  const relay = () => { clearTimeout(rt); rt = setTimeout(() => { if (drawn && root.offsetParent) drawn(); }, 80); };
  window.addEventListener('resize', relay);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(relay).observe(el);
  bus.on('theme', () => draw());
  bus.on('view', (v) => { if (v === 'markets') { if (drawn) { drawn(); repaint(); } refresh(); } follow(); });
  document.addEventListener('visibilitychange', () => { refresh(); follow(); });
  draw();
  await load().catch((e) => { clear(root.querySelector('.mk-body')).append(h('div', { class: 'empty' }, 'Markets could not load: ' + e.message)); });
  // the shared snapshot is rebuilt every few minutes and costs one small request to check;
  // with a server each refresh is a request per symbol, so it is left at five minutes
  timer = setInterval(() => { if (shared || Date.now() / 1000 - built > Math.max(290, rows.length / 2)) refresh(); }, shared ? 60000 : 300000); // (1,200 holdings: every ten)
  setInterval(writeNote, 60000);
}
function refresh() {
  if (!showing()) return;
  load().catch(() => { /* keep what is shown */ });
}
