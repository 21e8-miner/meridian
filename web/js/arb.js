// Arbitrage: Lighter's perpetual markets against each other, over several periods at once.
//   Pairs    two markets that move together, and how far the ratio of their prices stands from its own average
//            over a day, three days, a week (hourly bars), a month and three months (daily bars);
//   Funding  what longs pay shorts in each market now and on average over 8 hours, a day and a week, the same
//            market's funding on other exchanges as Lighter reports it, and the perpetual's premium to its index.
// None of it is riskless: a stretched pair can stretch further, and funding is set again every hour. No spread,
// slippage or fee is counted. Everything is read by the page from Lighter's public API (lighter.js).
import { h, clear, bus, store, fmtNum } from './util.js';
import * as lighter from './lighter.js';
import { api } from './api.js';

// ───────────────────────── pure parts (tests/arb.mjs) ─────────────────────────
export const PERIODS = [['1D', '1h', 24], ['3D', '1h', 72], ['1W', '1h', 168], ['1M', '1d', 30], ['3M', '1d', 90]]; // label, bars, how many
const STEP = { '1h': 3600, '1d': 86400 };
export const STRETCHED = 2; // standard deviations from the period's average
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const sd = (a, m = mean(a)) => Math.sqrt(a.reduce((s, v) => s + (v - m) * (v - m), 0) / a.length);

// The bars two series both have: { t, s: log of the price ratio a/b, ra, rb: each one's log return since the
// bar before, where both have that bar too (else NaN) }.
export function join(a, b, step) {
  const out = { t: [], s: [], ra: [], rb: [] };
  if (!a || !b) return out;
  let i = 0, j = 0, pi = -1, pj = -1;
  while (i < a.t.length && j < b.t.length) {
    if (a.t[i] < b.t[j]) i++; else if (a.t[i] > b.t[j]) j++;
    else {
      const next = pi >= 0 && a.t[i] - a.t[pi] === step;
      out.t.push(a.t[i]); out.s.push(Math.log(a.c[i] / b.c[j]));
      out.ra.push(next ? Math.log(a.c[i] / a.c[pi]) : NaN); out.rb.push(next ? Math.log(b.c[j] / b.c[pj]) : NaN);
      pi = i; pj = j; i++; j++;
    }
  }
  return out;
}
// How the two move together: the correlation of their returns over the joined bars (NaN under 30 of them).
export function corr(jn) {
  const x = [], y = [];
  for (let i = 0; i < jn.t.length; i++) if (jn.ra[i] === jn.ra[i] && jn.rb[i] === jn.rb[i]) { x.push(jn.ra[i]); y.push(jn.rb[i]); }
  if (x.length < 30) return NaN;
  const mx = mean(x), my = mean(y), sx = sd(x, mx), sy = sd(y, my);
  if (!(sx > 0 && sy > 0)) return NaN;
  let c = 0; for (let i = 0; i < x.length; i++) c += (x[i] - mx) * (y[i] - my);
  return c / x.length / (sx * sy);
}
// Where the newest ratio stands in the last `n` bars' own distribution, in standard deviations. NaN if the newest
// joined bar is not current (two steps before `now`), or the period is not seven tenths there.
export function zNow(jn, n, step, now) {
  const m = jn.t.length, last = jn.t[m - 1];
  if (!m || last < now - 2 * step) return NaN;
  let k = m; while (k > 0 && jn.t[k - 1] > last - n * step) k--;
  const w = jn.s.slice(k);
  if (w.length < Math.max(12, 0.7 * n)) return NaN;
  const mu = mean(w), dev = sd(w, mu);
  return dev > 0 ? (jn.s[m - 1] - mu) / dev : NaN;
}
// What became of earlier stretches, on the bars given: each time the ratio went `enter` deviations from the average
// of the `n` bars up to then (nothing later is used), did it come back within `exit` of it in the next `horizon` bars?
// A stretch whose `horizon` has not run out yet, and has not come back, is not counted either way.
export function record(jn, n = 30, horizon = 20, enter = STRETCHED, exit = 0.5) {
  const z = jn.s.map((v, i) => { if (i < n - 1) return NaN; const w = jn.s.slice(i - n + 1, i + 1), mu = mean(w), dev = sd(w, mu); return dev > 0 ? (v - mu) / dev : NaN; });
  let seen = 0, back = 0;
  for (let i = n - 1; i < z.length; i++) {
    if (!(Math.abs(z[i]) >= enter)) continue;
    const side = Math.sign(z[i]); let k = i + 1, came = false;
    for (; k < z.length && k <= i + horizon; k++) if (side * z[k] <= exit) { came = true; break; }
    if (came || i + horizon < z.length) { seen++; if (came) back++; }
    i = Math.min(k, i + horizon); // the next one starts after this one has ended
  }
  return { seen, back };
}
/**
 * Every pair of the markets in `hour` (symbol -> hourly bars; `day`: daily bars, which may still be on their way):
 * { a, b, corr, by: 'daily' | 'hourly', z: { '1D': …, … }, top: the period it is furthest out on, n: how many periods it is
 * stretched on to that same side, rich, cheap, rec: { seen, back } on the monthly period }. Pairs that move together less
 * than `minCorr` are left out. Most stretched first.
 */
export function scanPairs(hour, day, { now, minCorr = 0.7 } = {}) {
  const syms = [...hour.keys()], rows = [];
  for (let x = 0; x < syms.length; x++) for (let y = x + 1; y < syms.length; y++) {
    const a = syms[x], b = syms[y], jh = join(hour.get(a), hour.get(b), 3600), jd = join(day.get(a), day.get(b), 86400);
    const cd = corr(jd), byDay = jd.t.length >= 60 && cd === cd, c = byDay ? cd : corr(jh);
    if (!(c >= minCorr)) continue;
    const z = {}; let top = null;
    for (const [id, tf, n] of PERIODS) { z[id] = zNow(tf === '1h' ? jh : jd, n, STEP[tf], now); if (z[id] === z[id] && (!top || Math.abs(z[id]) > Math.abs(z[top]))) top = id; }
    if (!top) continue;
    const side = Math.sign(z[top]) || 1, n = PERIODS.filter(([id]) => side * z[id] >= STRETCHED).length;
    rows.push({ a, b, corr: c, by: byDay ? 'daily' : 'hourly', z, top, n, rich: side > 0 ? a : b, cheap: side > 0 ? b : a, rec: jd.t.length >= 60 ? record(jd) : null });
  }
  return rows.sort((p, q) => q.n - p.n || Math.abs(q.z[q.top]) - Math.abs(p.z[p.top]));
}
// Funding, as a yearly rate in percent (+: longs pay shorts). `hist`: [{ t, r: percent an hour }] oldest first.
export const yearly = (perHour) => perHour * 24 * 365;
export function fundingStats(hist, now) {
  const avg = (hours) => { const w = hist.filter((x) => x.t > now - hours * 3600 && x.t <= now); return w.length ? yearly(mean(w.map((x) => x.r))) : NaN; };
  return { h8: avg(8), d1: avg(24), w1: hist.length && hist[0].t <= now - 6 * 86400 ? avg(168) : NaN };
}
// One market's funding on each exchange (a fraction per 8 hours) -> yearly percent, and the exchange furthest from Lighter's.
// A rate of exactly nothing elsewhere is as likely a market that is shut or not reported as a real rate: no gap is drawn from it.
export function venues(rates) {
  const out = {}; let far = null;
  for (const [k, r] of Object.entries(rates || {})) out[k] = r * 3 * 365 * 100;
  if (out.lighter === out.lighter && out.lighter !== undefined) for (const k of Object.keys(out)) if (k !== 'lighter' && out[k] !== 0 && (!far || Math.abs(out.lighter - out[k]) > Math.abs(far.gap))) far = { on: k, gap: out.lighter - out[k] };
  return { ...out, far };
}
export const premiumBp = (m) => (m && m.mark > 0 && m.index > 0 ? (m.mark / m.index - 1) * 1e4 : NaN);

// ───────────────────────── the view ─────────────────────────
export const CAP = 40; // markets read for one list: two requests each for pairs, one for funding, of the 60 a minute Lighter takes
const VENUE = { binance: 'Binance', bybit: 'Bybit', hyperliquid: 'Hyperliquid' };
let el = null, cfg = null, lists = {}, seq = 0, state = { pairs: null, funding: null, note: '', at: 0 };
const save = () => store.set('arb.cfg', cfg);
const bare = (s) => s.replace(/^LIGHTER:/, '');
function heat(v, full) {
  if (v !== v) return '';
  return `background: color-mix(in srgb, var(--${v >= 0 ? 'up' : 'down'}) ${Math.round(Math.min(0.85, (Math.abs(v) / full) * 0.85) * 100)}%, transparent)`;
}
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const pct = (v, d = 1) => (v === v && v !== undefined ? (v > 0 ? '+' : '') + fmtNum(v, d) + '%' : '–');

export async function mount(root) {
  el = root;
  cfg = { list: '', tab: 'pairs', corr: 0.7, show: 'stretched', sort: 'last', ...(store.get('arb.cfg', null) || {}) };
  el.append(h('div', { class: 'col res', style: { width: '100%' } }, h('div', { class: 'empty' }, 'Reading Lighter\'s markets…')));
  try { lists = await lighter.lists(); } catch (e) { clear(el).append(h('div', { class: 'empty' }, 'Lighter\'s markets could not be read: ' + e.message)); return; }
  if (!lists[cfg.list]) cfg.list = Object.keys(lists)[0];
  bus.on('theme', () => { if (el.classList.contains('on')) draw(); });
  load();
}

async function load() {
  const my = ++seq, stop = () => my !== seq, syms = (lists[cfg.list] || []).slice(0, CAP), tab = cfg.tab;
  const say = (s) => { if (!stop()) { state.note = s; const n = el.querySelector('.arb-note'); if (n) n.textContent = s; } };
  state = { ...state, [tab]: null, note: 'Reading…', at: 0 }; draw();
  try {
    if (tab === 'pairs') {
      let done = 0; const tick = (what) => () => say(`Reading ${what} bars: ${++done} of ${syms.length} markets (Lighter takes 60 requests a minute)…`);
      const hr = await lighter.batch(syms, '1h', { stop, onDone: tick('hourly') }); if (stop()) return;
      const scan = (day) => ({ rows: scanPairs(hr.bars, day, { now: Date.now() / 1000, minCorr: 0.5 }), read: hr.bars.size, failed: Object.keys(hr.errors).length, daily: day.size > 0 });
      state.pairs = scan(new Map()); draw();
      done = 0; const dy = await lighter.batch(syms, '1d', { stop, onDone: tick('daily') }); if (stop()) return;
      state.pairs = scan(dy.bars);
    } else {
      const [mk, rates] = await Promise.all([lighter.markets(60000), lighter.fundingNow()]); if (stop()) return;
      const rows = syms.map((s) => ({ sym: s, m: mk.by.get(bare(s)), v: venues(rates.get(bare(s))), st: null }));
      state.funding = { rows, whole: false }; draw();
      let done = 0; const queue = [...rows];
      await Promise.all(Array.from({ length: 6 }, async () => {
        for (let r = queue.shift(); r; r = queue.shift()) {
          try { r.st = fundingStats(await lighter.fundingHistory(r.sym, { stop }), Date.now() / 1000); } catch { r.st = {}; }
          if (stop()) return;
          say(`Reading a week of funding: ${++done} of ${rows.length} markets…`); if (done % 8 === 0) draw();
        }
      }));
      if (stop()) return; state.funding.whole = true;
    }
    state.at = Date.now(); state.note = ''; draw();
  } catch (e) { if (!stop()) { state.note = 'Could not be read: ' + e.message; draw(); } }
}

function draw() {
  if (!el) return;
  const list = lists[cfg.list] || [], box = h('div', { class: 'col res', style: { width: '100%' } });
  const seg = (key, opts, then) => h('div', { class: 'seg' }, opts.map(([v, l, tip]) => h('button', { class: cfg[key] === v ? 'on' : '', title: tip || '', onclick: () => { cfg[key] = v; save(); then(); } }, l)));
  const pick = (key, opts, label, num) => h('label', { class: 'field' }, label, h('select', { onchange: (e) => { cfg[key] = num ? Number(e.target.value) : e.target.value; save(); draw(); } }, opts.map(([v, l]) => h('option', { value: v, selected: cfg[key] === v }, l))));
  box.append(h('div', { class: 'row' }, h('h2', null, 'Arbitrage · Lighter'),
    h('select', { title: 'Which of Lighter\'s markets', onchange: (e) => { cfg.list = e.target.value; save(); load(); } }, Object.keys(lists).map((k) => h('option', { value: k, selected: k === cfg.list }, k.replace(/^Lighter: /, '') + ` (${Math.min(lists[k].length, CAP)}${lists[k].length > CAP ? ' busiest' : ''})`))),
    seg('tab', [['pairs', 'Pairs', 'Markets that move together, and how far apart they stand now'], ['funding', 'Funding', 'What longs pay shorts, over several periods and on other exchanges']], load),
    h('span', { class: 'spacer' }),
    cfg.tab === 'pairs' ? [pick('corr', [[0.5, '0.5'], [0.7, '0.7'], [0.85, '0.85'], [0.95, '0.95']], 'Move together at least', true), pick('show', [['stretched', 'Stretched now'], ['all', 'Every pair']], 'Show')]
      : pick('sort', [['last', 'Funding now'], ['w1', '1-week average'], ['gap', 'Gap to another exchange'], ['prem', 'Premium to index']], 'Largest'),
    h('button', { onclick: load, title: 'Read Lighter again' }, 'Refresh')),
  h('p', { class: 'hint arb-note' }, state.note || (state.at ? `Read at ${clock(state.at)}.` : '')));
  if (list.length > CAP) box.append(h('p', { class: 'hint' }, `This list has ${list.length} markets; the ${CAP} most traded are read, which is what Lighter's limit of 60 requests a minute allows in a minute or two.`));
  box.append(cfg.tab === 'pairs' ? pairsBlock() : fundingBlock());
  clear(el).append(box);
}

function pairsBlock() {
  const p = state.pairs; if (!p) return h('div', { class: 'empty' }, 'Reading…');
  const fit = p.rows.filter((r) => r.corr >= cfg.corr), rows = (cfg.show === 'stretched' ? fit.filter((r) => r.n > 0) : fit).slice(0, 200);
  const open = (s) => (e) => { e.stopPropagation(); api.openChart(s, '1h'); };
  const tbl = h('table', { class: 'grid' }, h('thead', null, h('tr', null, h('th', null, 'Pair'), h('th', { title: 'Correlation of the two markets\' returns: daily ones where there are 60 days of both, else hourly' }, 'Together'),
    PERIODS.map(([id, tf, n]) => h('th', { title: `The price ratio now against its last ${n} ${tf === '1h' ? 'hourly' : 'daily'} bars, in standard deviations. Above zero: the first market is dear against the second.` }, id)),
    h('th', { title: `Periods on which the pair is ${STRETCHED} deviations out, to the same side` }, 'Periods'), h('th', { class: 'l' }, 'Reading'),
    h('th', { title: `Earlier times the ratio was ${STRETCHED} deviations from its 30-day average on daily bars, and how many of them came back within half a deviation in the next 20 days. Judged only on what was known then.` }, 'Came back'))),
  h('tbody', null, rows.map((r) => h('tr', { onclick: open(r.a), title: 'Open the first market\'s hourly chart' },
    h('td', null, h('b', { onclick: open(r.a) }, bare(r.a)), ' / ', h('b', { onclick: open(r.b), title: 'Open this market\'s hourly chart' }, bare(r.b))),
    h('td', { title: `${r.by} returns` }, fmtNum(r.corr, 2)),
    PERIODS.map(([id]) => h('td', { style: heat(r.z[id], 3) }, r.z[id] === r.z[id] ? (r.z[id] > 0 ? '+' : '') + r.z[id].toFixed(1) : (p.daily || PERIODS.find((x) => x[0] === id)[1] === '1h' ? '–' : '…'))),
    h('td', null, r.n ? String(r.n) : ''),
    h('td', { class: 'l' }, r.n ? `${bare(r.rich)} dear, ${bare(r.cheap)} cheap` : h('span', { class: 'muted' }, 'in line')),
    h('td', null, r.rec && r.rec.seen ? `${r.rec.back} of ${r.rec.seen}` : h('span', { class: 'muted' }, p.daily ? 'no record' : '…'))))));
  return h('div', null,
    h('p', { class: 'hint' }, `${p.read} markets read${p.failed ? `, ${p.failed} without bars` : ''}; ${fit.length} pairs move together at ${cfg.corr} or more${cfg.show === 'stretched' ? `, ${rows.length} of them stretched now` : ''}${rows.length === 200 ? ' (first 200 shown)' : ''}. `
      + `Each figure is how far the ratio of the two prices stands from its own average over that period, in standard deviations: 1D, 3D and 1W on hourly bars, 1M and 3M on daily bars${p.daily ? '' : ' (still being read)'}. `
      + `A pair stretched on several periods at once is the candidate: sell the dear one and buy the cheap one in equal dollars, and it pays if the ratio comes back. It need not: this is a statistical reading, not a locked-in profit, and no spread, slippage or funding is counted.`),
    rows.length ? tbl : h('div', { class: 'empty' }, cfg.show === 'stretched' ? 'No pair in this list is stretched just now. "Every pair" shows them all.' : 'No two markets in this list move together that closely.'));
}

function fundingBlock() {
  const f = state.funding; if (!f) return h('div', { class: 'empty' }, 'Reading…');
  const key = { last: (r) => r.v.lighter, w1: (r) => r.st && r.st.w1, gap: (r) => r.v.far && r.v.far.gap, prem: (r) => premiumBp(r.m) }[cfg.sort];
  const size = (r) => { const v = Math.abs(key(r)); return v === v ? v : -1; }, rows = [...f.rows].sort((a, b) => size(b) - size(a));
  const cell = (v, full = 40) => h('td', { style: heat(v, full) }, pct(v));
  const tbl = h('table', { class: 'grid' }, h('thead', null, h('tr', null, h('th', null, 'Market'),
    h('th', { title: 'The perpetual\'s mark price against its index, in hundredths of a percent. Above zero: the perpetual is dearer than what it follows.' }, 'Premium'),
    [['Now', 'The rate for the hour now running, as it stands'], ['8H', 'Average of the last 8 hours'], ['1D', 'Average of the last 24 hours'], ['1W', 'Average of the last 7 days']].map(([l, t]) => h('th', { title: `${t}, as a yearly rate. Above zero: longs pay shorts.` }, l)),
    Object.values(VENUE).map((v) => h('th', { title: `The same market's funding on ${v} now, as Lighter reports it, as a yearly rate` }, v)),
    h('th', { class: 'l', title: 'The exchange whose funding is furthest from Lighter\'s, and what holding opposite positions on the two would collect a year at these rates, before costs' }, 'Widest gap'))),
  h('tbody', null, rows.map((r) => { const st = r.st || {}, wait = r.st ? '–' : '…', far = r.v.far;
    return h('tr', { onclick: () => api.openChart(r.sym, '1h'), title: 'Open its hourly chart' }, h('td', null, h('b', null, bare(r.sym))),
      h('td', { style: heat(premiumBp(r.m), 30) }, premiumBp(r.m) === premiumBp(r.m) ? fmtNum(premiumBp(r.m), 1) + ' bp' : '–'),
      cell(r.v.lighter), r.st ? [cell(st.h8), cell(st.d1), cell(st.w1)] : [h('td', null, wait), h('td', null, wait), h('td', null, wait)],
      Object.keys(VENUE).map((k) => cell(r.v[k])),
      h('td', { class: 'l' }, far && Math.abs(far.gap) >= 0.05 ? `${pct(Math.abs(far.gap))}: ${far.gap > 0 ? `short on Lighter, long on ${VENUE[far.on] || far.on}` : `long on Lighter, short on ${VENUE[far.on] || far.on}`}` : h('span', { class: 'muted' }, far ? 'none' : Object.keys(r.v).some((k) => VENUE[k]) ? 'no rate elsewhere' : 'not listed elsewhere')));
  })));
  return h('div', null,
    h('p', { class: 'hint' }, 'Funding is what longs pay shorts every hour to keep a perpetual near its index; all of it here is shown as a yearly rate, and above zero longs pay. '
      + 'A rate that has held over 8 hours, a day and a week is steadier than the newest hour\'s. A market that pays much more on one exchange than another can be held long on one and short on the other, collecting the gap while it lasts: '
      + 'rates are set again every hour, the two prices can drift apart, and no spread or fee is counted. Other exchanges\' rates are the ones Lighter reports, read as a rate per 8 hours; an exchange showing exactly 0.0% is left out of the gap.'),
    tbl);
}
