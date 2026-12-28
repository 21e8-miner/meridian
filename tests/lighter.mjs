// Lighter's markets (web/js/lighter.js): the lists, the bars, the pace, and a Scanner run on them.
class Txt { constructor(t) { this.nodeType = 3; this.textContent = t; } }
class El {
  constructor(tag) { this.nodeType = 1; this.tag = tag; this.kids = []; this.style = {}; this.dataset = {}; this.listeners = {}; this.className = ''; this.classList = { contains: () => false, add() {}, remove() {}, toggle() {} }; }
  append(...k) { for (const x of k) this.kids.push(typeof x === 'string' ? new Txt(x) : x); }
  appendChild(x) { this.append(x); return x; }
  addEventListener(n, f) { (this.listeners[n] ||= []).push(f); }
  fire(n) { for (const f of this.listeners[n] || []) f({ target: this }); }
  setAttribute(k, v) { (this.attrs ||= {})[k] = v; } remove() {}
  get firstChild() { return this.kids[0] || null; }
  removeChild(x) { this.kids = this.kids.filter((k) => k !== x); }
  set textContent(v) { this.kids = v === '' ? [] : [new Txt(String(v))]; }
  get textContent() { return this.kids.map((k) => k.textContent).join(''); }
  all(out = []) { for (const k of this.kids) if (k instanceof El) { out.push(k); k.all(out); } return out; }
  querySelectorAll(sel) { return this.all().filter((e) => (sel[0] === '.' ? e.className.split(' ').includes(sel.slice(1)) : e.tag === sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
const mem = new Map();
globalThis.document = { createElement: (t) => new El(t), createTextNode: (t) => new Txt(String(t)), documentElement: new El('html'), body: new El('body'), addEventListener() {}, hidden: false };
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
globalThis.window = globalThis; globalThis.addEventListener = () => {};

const L = await import('../web/js/lighter.js');
const { getBars, getBatch, availableTfs, searchSymbols } = await import('../web/js/data.js');
const { fmtPrice } = await import('../web/js/util.js');
let failed = 0;
const check = (name, ok, got = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' :: ' + got}`); if (!ok) failed++; };

// ── a stand-in exchange with its own clock ──
let now = Date.UTC(2026, 11, 28, 16, 45), calls = [], down = false, limited = 0, onAsk = null, lastBtc = '123.5';
const MIN = 60000, SECS = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400 };
const mkt = (symbol, market_id, strategy_index, q, status = 'active') => ({ symbol, market_id, strategy_index, status, last_trade_price: symbol === 'BTC' ? lastBtc : 50, daily_quote_token_volume: q });
const extra = Array.from({ length: 120 }, (_, i) => mkt('ALT' + i, 1000 + i, 2, 10));
const LISTED = { BTC: 1500, NVDA: 398 }; // days of history
const ids = new Map([[1, 'BTC'], [110, 'NVDA'], [209, 'QCOM']]);
L.io.now = () => now;
// (time passes only when everything else is waiting, to the earliest of what is waited for)
const due = [];
L.io.wait = (ms) => new Promise((res) => { due.push([now + ms, res]); setImmediate(() => { due.sort((x, y) => x[0] - y[0]); const [at, go] = due.shift(); now = Math.max(now, at); go(); }); });
L.io.fetch = async (u) => {
  calls.push({ at: now, u }); if (onAsk) onAsk(u);
  const say = (b, status = 200) => ({ ok: status === 200, status, json: async () => b });
  if (down) throw new TypeError('Failed to fetch');
  if (limited > 0) { limited--; return say({}, 429); }
  const url = new URL(u), q = (k) => url.searchParams.get(k);
  if (url.pathname.endsWith('/orderBookDetails')) return say({ code: 200, order_book_details: [mkt('NVDA', 110, 5, 900), mkt('BTC', 1, 2, 5000), mkt('QCOM', 209, 5, 0), mkt('XAU', 92, 3, 800), mkt('NEWKIND', 500, 77, 1), mkt('POPMART', 204, 6, 9999, 'inactive'), ...extra] });
  const sec = SECS[q('resolution')], who = ids.get(Number(q('market_id'))), n = who === 'QCOM' ? 0 : (LISTED[who] || 1500) * (86400 / sec);
  const end = Math.floor(Number(q('end_timestamp')) / 1000 / sec) * sec, newest = Math.floor(now / 1000 / sec) * sec, first = newest - (n - 1) * sec, from = Math.max(first, Math.ceil(Number(q('start_timestamp')) / 1000 / sec) * sec, end - 499 * sec), c = [];
  for (let t = from; n && t <= end; t += sec) { const p = 100 + 10 * Math.sin(t / sec / 9); c.push({ t: t * 1000, o: p, h: p + 1, l: p - 1, c: p + 0.5, ...(t % 7 ? { v: 10 } : {}) }); }
  return say({ code: 200, c });
};
const busiest = () => Math.max(...calls.map((c) => calls.filter((d) => d.at >= c.at && d.at < c.at + MIN).length));
const candles = () => calls.filter((c) => c.u.includes('candles')).length;

// ── the lists ──
const lists = await L.lists();
check('lists: the busiest first, one a kind, closed markets left out, a kind not seen before under "other"',
  lists['Lighter: most traded'].length === L.TOP && lists['Lighter: most traded'].slice(0, 3).join() === 'LIGHTER:BTC,LIGHTER:NVDA,LIGHTER:XAU' && lists['Lighter: US stocks, funds & indexes'].join() === 'LIGHTER:NVDA,LIGHTER:QCOM'
  && lists['Lighter: commodities'].join() === 'LIGHTER:XAU' && lists['Lighter: private companies & other'].join() === 'LIGHTER:NEWKIND' && lists['Lighter: every market'].length === 125 && !('Lighter: Asian stocks & funds' in lists), JSON.stringify(Object.keys(lists)));
await L.lists();
check('lists: asked for once', calls.length === 1);

// ── a chart ──
const d = await getBars('lighter:btc', '1d');
const rising = (b) => b.t.every((t, i) => !i || t > b.t[i - 1]);
check('chart: joined from answers of 500 bars, in order, without a double, up to today', d.t.length === 1500 && rising(d) && d.t.at(-1) === Date.UTC(2026, 11, 28) / 1000 && candles() === 4, `${d.t.length} ${candles()}`);
check('chart: named, always open, a bar without volume is 0, prices written like a live market\'s', d.symbol === 'LIGHTER:BTC' && d.meta.open && d.meta.tz === 'UTC' && d.v.every((v) => v === 0 || v === 10) && fmtPrice(48390.5, 'LIGHTER:BTC') === '48,390.50' && fmtPrice(0.54399, 'LIGHTER:NZDUSD') === '0.5440');
check('chart: every timeframe can be chosen', (await availableTfs('LIGHTER:BTC')) === null);
let n0 = candles(); now += 70000;
const d2 = await getBars('LIGHTER:BTC', '1d');
check('chart: brought up to now with one request that starts at the newest bar held', candles() === n0 + 1 && d2.t.length === 1500 && calls.at(-1).u.includes(`start_timestamp=${d.t.at(-1) * 1000}`), calls.at(-1).u);
now += 86400000; n0 = candles();
const d3 = await getBars('LIGHTER:BTC', '1d');
check('chart: the next day adds its bar', candles() === n0 + 1 && d3.t.length === 1501 && rising(d3), d3.t.length);
const w = await getBars('LIGHTER:BTC', '1w'), h4 = await getBars('LIGHTER:NVDA', '4h');
check('chart: weekly bars are made from the daily ones, 4-hour ones are Lighter\'s own', candles() === n0 + 5 && w.tf === '1w' && w.t.length > 210 && h4.tf === '4h' && calls.at(-1).u.includes('resolution=4h') && h4.t[1] - h4.t[0] === 14400, `${candles() - n0} ${w.t.length}`);
let err = ''; try { await getBars('LIGHTER:NOPE', '1d'); } catch (e) { err = e.message; }
check('chart: a name Lighter does not have says so', /NOPE is not a market on Lighter/.test(err), err);

// ── many markets ──
now += 3600000; calls = [];
const all = lists['Lighter: every market'], t0 = now;
let last = [0, 0];
const r = await getBatch(all, '1d', { limit: 800, onProgress: (a, b) => { last = [a, b]; } });
check('scan: every market read, one without trades named, progress to the end', r.bars.size === 124 && r.errors['LIGHTER:QCOM'] === 'no trades yet' && last.join() === '125,125', `${r.bars.size} ${JSON.stringify(r.errors)} ${last}`);
check('scan: never more than its share of a minute\'s requests, and no slower than that needs', busiest() <= L.SCAN_PACE && now - t0 < 3 * MIN, `${busiest()} in a minute, ${(now - t0) / 1000} s`);
check('scan: the newest 500 bars of each, whatever a chart had loaded', r.bars.get('LIGHTER:BTC').t.length === 500 && r.bars.get('LIGHTER:NVDA').t.length === 398);
n0 = candles(); await getBatch(all.filter((s) => s !== 'LIGHTER:QCOM'), '1d', { limit: 800 });
check('scan: a second one within ten minutes asks for nothing', candles() === n0);
calls = []; now += 2 * MIN; mem.set('meridian.lighter.calls', JSON.stringify(Array(50).fill(now - 1000)));
const t1 = now; await getBatch(['LIGHTER:XAU'], '5m', {});
check('pace: requests of another tab count', now - t1 > 55000, now - t1);
now += 2 * MIN; limited = 1; const t2 = now, one = await getBatch(['LIGHTER:XAU'], '15m', {});
check('pace: told to slow down, it rests a minute and asks again', one.bars.size === 1 && now - t2 >= MIN, now - t2);
now += 2 * MIN; calls = []; let quit = false; onAsk = () => { if (calls.length === 10) quit = true; };
const cutShort = await getBatch(all, '1h', { stop: () => quit }); onAsk = null;
check('scan: one that was replaced stops asking', calls.length <= 18 && cutShort.bars.size <= 18, calls.length);

// ── a watchlist's rows ──
now += 2 * MIN; lastBtc = '140.25'; n0 = candles();
const live = await getBatch(['LIGHTER:BTC', 'LIGHTER:NVDA'], '1d', { limit: 30, maxAge: 55000, live: true }), b = live.bars.get('LIGHTER:BTC');
check('watchlist: rows take the last trade from one request for all markets', candles() === n0 && b.c.at(-1) === 140.25 && b.h.at(-1) >= 140.25 && b.t.length === 30, `${candles() - n0} ${b && b.c.at(-1)}`);
check('watchlist: what a scan and a chart read stays as it was read', (await getBatch(['LIGHTER:BTC'], '1d', { limit: 30 })).bars.get('LIGHTER:BTC').c.at(-1) !== 140.25);
now += 86400000; calls = [];
const t3 = now, many = await getBatch(all, '1d', { limit: 30, maxAge: 55000, live: true });
check('watchlist: a long one does not wait for all its rows', now - t3 < 2000 && many.bars.size > 30 && many.bars.size <= L.SCAN_PACE && Object.values(many.errors).includes('waiting for its turn'), `${many.bars.size} ${(now - t3) / 1000}`);

// ── the Scanner ──
now += 2 * MIN;
globalThis.fetch = async (url) => ({ ok: true, status: 200, json: async () => (String(url).includes('api/health') ? { ok: true } : String(url).includes('api/search') ? { results: [{ symbol: 'NVDA' }] } : String(url).includes('universe.json') ? { sectors: [], stocks: {} } : { bars: {}, errors: {} }) });
check('search: its prefix lists its markets first, a plain name keeps the stock first', (await searchSymbols('lighter:nv'))[0].symbol === 'LIGHTER:NVDA' && (await searchSymbols('nvda')).map((x) => x.symbol).join() === 'NVDA,LIGHTER:NVDA');
const { api } = await import('../web/js/api.js'), scanner = await import('../web/js/scanner.js'), pause = (ms) => new Promise((res) => setTimeout(res, ms));
api.watchlists = () => ({ L: ['AAA'] });
const mount = async (cfg) => { mem.set('meridian.scan.cfg', JSON.stringify({ tf: '1d', within: 1, filters: [], rs: { mode: 'all', conds: [] }, ...cfg })); const root = new El('div'); scanner.mount(root); await pause(40); return root; };
const run = async (root) => { root.querySelectorAll('button').find((x) => x.textContent === 'Run scan').fire('click'); for (let k = 0; k < 100 && !/match(es)? in /.test(root.textContent); k++) await pause(10); };
const root = await mount({ universe: 'Lighter: US stocks, funds & indexes', filters: [{ k: 'last', op: 'gte', v: '1' }] }), group = root.querySelector('optgroup');
check('Scanner: the menu has Lighter\'s lists under a heading of their own', group && group.kids.length === 6 && group.kids[0].textContent === `Lighter: most traded (${L.TOP})` && root.querySelectorAll('option').some((o) => o.textContent === 'Watchlist: L (1)'), group && group.textContent);
await run(root);
check('Scanner: a scan of one of them finds its matches and names a market without trades', /1 match in 1 symbols · 1 had no data/.test(root.textContent) && root.querySelector('table').textContent.includes('LIGHTER:NVDA') && /No data for: LIGHTER:QCOM/.test(root.textContent), root.textContent.slice(-300));
const rich = await mount({ universe: 'Lighter: US stocks, funds & indexes', filters: [{ k: 'dv', op: 'gte', v: '500' }, { k: 'dv', op: 'lte', v: '1200' }] }); await run(rich);
check('Scanner: a perpetual has a dollar volume (its contracts at their price), so a filter on it can pass', /^1 match/.test(rich.querySelector('h2') && rich.querySelectorAll('h2').at(-1).textContent), rich.textContent.slice(-300));
const big = await mount({ universe: 'Lighter: every market', filters: [{ k: 'last', op: 'gte', v: '1' }] });
check('Scanner: a long list says how long a first scan takes', /first scan of 125 markets takes up to 2 minutes/.test(big.textContent), big.textContent.slice(0, 900));

console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
