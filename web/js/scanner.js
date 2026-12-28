// Market scanner: filters on daily values plus multi-factor, multi-timeframe rules, run across a
// symbol list. On the shared page the filters and the presets (unchanged, on the daily timeframe)
// are answered at once from each build's screening file (web/js/screen.js, tools/screen.mjs);
// other rules download the history they need, for the symbols that passed the filters.
import { h, clear, appendAll, store, toast, fmtPrice, valueDigits, fmtPct, fmtVol, fmtNum, downloadText, toCsv, prevClose } from './util.js';
import { TFS, TF, tfLabel, getBatch, universes, backend, screenFiles } from './data.js';
import { IND, sma } from './ta.js';
import { ruleBuilder, requiredTfs, describeRuleset, operandLabel, leftValue, condTf } from './conditions.js';
import { PRESETS, presetOf, scanLimit, matchAgo, SCREEN_COLS, FILTER_OPS, validFilters, passes, screenRow, mergeScreens, rowObject, describeFilters, AGO_DEPTH, staleSyms, csvNum } from './screen.js';
import { calendarOf } from './markets.js';
import { api } from './api.js';
import * as lighter from './lighter.js';

const SAVE_CAP = 500; // symbols 'Save as watchlist' keeps: the sidebar loads a quote for each one
let cfg, resEl, statusEl, barEl, rows = [], sortK = 'chg', desc = true, cols = [], runId = 0;
const persist = () => store.set('scan.cfg', cfg);
let UNI = {}, uniReady = false, shared = false, screenOK = null; // screenOK: is there a screening file (null: not known yet)
let hintCost = null, hintInstant = null; // the two notes about what a run will cost: updated in place, never by rebuilding the panel
// Lighter's lists: null until its API has answered, false when it did not (asked again when the menu is opened)
let LTR = null, ltrAsk = null;
const isLtr = (name) => String(name).startsWith('Lighter: ');
const loadLtr = () => (ltrAsk = ltrAsk || lighter.lists().then((l) => { LTR = l; }).catch(() => { LTR = LTR || false; }).finally(() => { ltrAsk = null; }));
const lists = () => ({ ...UNI, ...(LTR || {}), ...Object.fromEntries(Object.entries(api.watchlists()).map(([k, v]) => ['Watchlist: ' + k, v])) });
const COL = Object.fromEntries(SCREEN_COLS.map((c) => [c.k, c]));
// The value a rule compared, in the units it is in: a volume, a price (an average or a band is one too), or an indicator's own.
export const operandText = (o, v, sym) => (o.type === 'price' && o.field === 'volume' ? fmtVol(v) : o.type === 'price' || (IND.get(o.id) || {}).overlay ? fmtPrice(v, sym) : fmtNum(v, valueDigits(v)));
const FMT = { price: (x, sym) => fmtPrice(x, sym), pct: (x) => fmtPct(x), vol: fmtVol, usd: (x) => (x == null ? '–' : '$' + fmtVol(x)), num: (x) => fmtNum(x, 2) };
// the screening columns a result table shows, besides any a filter reads
const SHOWN = ['last', 'chg', 'm1', 'ytd', 'dv', 'rvol', 'rsi', 's200', 'hi52'];
// a build time in the reader's own clock, with the date when it is not today's
const buildTime = (ts) => { const d = new Date(ts * 1000), hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); return d.toDateString() === new Date().toDateString() ? hm : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${hm}`; };

// Can this run be answered from the screening files alone? (an unchanged preset, daily, a short look-back)
const isInstant = () => shared && !isLtr(cfg.universe) && screenOK !== false && cfg.tf === '1d' && !!presetOf(cfg.rs) && cfg.within <= AGO_DEPTH;
// The notes under the filters say what the run will cost. Editing a value must not rebuild the
// panel: the change event of a field fires as the pointer goes down on 'Run scan', and a rebuilt
// button would never receive that click.
function updateHints() {
  if (!hintCost) return;
  if (isLtr(cfg.universe)) {
    const n = (lists()[cfg.universe] || []).length, tfs = requiredTfs(cfg.rs, cfg.tf), kinds = new Set((cfg.rs.conds.length ? tfs : []).map((t) => (t === '4h' ? t : TF[t].base)));
    if (!cfg.rs.conds.length || validFilters(cfg.filters).length) kinds.add('1d');
    const min = Math.ceil((n * kinds.size) / lighter.SCAN_PACE) - 1; // (the first minute's requests go out at once)
    hintInstant.hidden = true; hintCost.hidden = false;
    hintCost.textContent = `Lighter's own markets, read from its public API as you scan: perpetual contracts that trade around the clock, so prices and volume are Lighter's, not the stock exchange's.${min > 0 ? ` It answers 60 requests a minute, so a first scan of ${n} markets takes ${min === 1 ? 'about a minute' : `up to ${min} minutes`}; hourly and longer bars are reused for ten minutes.` : ''}${cfg.rs.conds.length && tfs.includes('1mo') ? ' Its history is too short for monthly bars.' : ''}`;
    return;
  }
  const n = (lists()[cfg.universe] || []).length, instant = isInstant(), cost = shared && n > 250 && cfg.rs.conds.length > 0 && !instant;
  hintCost.hidden = !cost;
  hintCost.textContent = cost ? `${n} symbols: conditions other than an unchanged preset on the daily timeframe download about 0.13 MB of history a symbol${validFilters(cfg.filters).length ? ', for the symbols that pass the filters' : ` (${Math.round(n * 0.13)} MB here; filters narrow it first)`}.` : '';
  hintInstant.hidden = !(instant && cfg.rs.conds.length > 0);
}

export function mount(el) {
  cfg = store.get('scan.cfg', null) || { tf: '1d', universe: 'Mega caps (30)', within: 1, rs: PRESETS['Uptrend on heavy volume']() };
  if (!Array.isArray(cfg.filters)) cfg.filters = [];
  const left = h('div', { class: 'col cfg' }); resEl = h('div', { class: 'col res' });
  el.append(h('div', { class: 'cols' }, left, resEl));
  // the lists (watchlists change while the view stays mounted): refreshed in place, not by a rebuild
  let scanSel = null;
  const syncLists = () => {
    if (!scanSel) return;
    const L = lists(), sel = scanSel.querySelector('select'); if (uniReady && !L[cfg.universe] && !(isLtr(cfg.universe) && !LTR)) cfg.universe = Object.keys(L)[0];
    const opt = ([k, v]) => h('option', { value: k, selected: cfg.universe === k }, k.includes('(') ? k : `${k} (${v.length})`), all = Object.entries(L), theirs = all.filter(([k]) => isLtr(k));
    // the lists, Lighter's under a heading of their own; one chosen earlier stays chosen while its API has not answered
    clear(sel); sel.append(...all.filter(([k]) => !isLtr(k)).map(opt), h('optgroup', { label: 'Lighter exchange · live perpetuals' }, theirs.length ? theirs.map(opt)
      : h('option', { value: isLtr(cfg.universe) ? cfg.universe : '', disabled: true, selected: isLtr(cfg.universe) }, LTR === false ? 'Lighter did not answer' : 'Loading…')));
    updateHints();
  };
  const filterBox = () => {
    const box = h('div', { class: 'filters' });
    const draw = () => {
      clear(box);
      box.append(h('div', { class: 'row' }, h('b', null, 'Filters'), h('span', { class: 'muted' }, shared ? 'daily values for every symbol, from the latest build' : 'daily values, read with the scan')));
      cfg.filters.forEach((f, i) => box.append(h('div', { class: 'row filter' },
        h('select', { onchange: (e) => { f.k = e.target.value; persist(); updateHints(); } }, SCREEN_COLS.map((c) => h('option', { value: c.k, selected: f.k === c.k }, c.long || c.label))),
        h('select', { onchange: (e) => { f.op = e.target.value; persist(); } }, FILTER_OPS.map((o) => h('option', { value: o.id, selected: f.op === o.id }, o.label))),
        h('input', { type: 'text', inputmode: 'decimal', value: f.v, placeholder: 'e.g. 10M', style: { width: '90px' }, title: 'A number; K, M and B work too (10M = 10,000,000)', onchange: (e) => { f.v = e.target.value.trim(); persist(); updateHints(); } }),
        h('button', { title: 'Remove this filter', onclick: () => { cfg.filters.splice(i, 1); persist(); draw(); updateHints(); } }, '×'))));
      box.append(h('div', { class: 'row' }, h('button', { onclick: () => { cfg.filters.push({ k: 'dv', op: 'gte', v: '10M' }); persist(); draw(); updateHints(); } }, '+ Filter')));
    };
    draw();
    return box;
  };
  const drawCfg = () => {
    clear(left);
    statusEl = h('span', { class: 'muted' }); barEl = h('i');
    scanSel = h('label', { class: 'field' }, 'Scan', h('select', { onfocus: () => { syncLists(); if (LTR === false) loadLtr().then(syncLists); }, onchange: (e) => { cfg.universe = e.target.value; persist(); updateHints(); } }));
    syncLists();
    hintCost = h('p', { class: 'hint' }); hintInstant = h('p', { class: 'hint' }, 'Instant: this preset was run on every symbol in the latest build.');
    appendAll(left, h('h2', null, 'Scanner'), h('p', { class: 'hint' }, 'Find symbols that pass every filter and meet the conditions. Each condition can read its own timeframe; higher-timeframe values count only once that bar has closed.'),
      h('div', { class: 'row' },
        scanSel,
        h('label', { class: 'field' }, 'Timeframe', h('select', { onchange: (e) => { cfg.tf = e.target.value; persist(); drawCfg(); } }, TFS.map((t) => h('option', { value: t.id, selected: cfg.tf === t.id }, t.label)))),
        h('label', { class: 'field', title: 'Match if the rules were met on any of the last N bars' }, 'Within bars', h('input', { type: 'number', min: 1, max: 50, value: cfg.within, onchange: (e) => { cfg.within = Math.max(1, e.target.value | 0); e.target.value = cfg.within; persist(); updateHints(); } })),
        // a preset replaces the conditions, so this one does rebuild the panel (a select's change is not a blur)
        h('label', { class: 'field' }, 'Start from', h('select', { onchange: (e) => { const f = PRESETS[e.target.value]; if (f) { cfg.rs = f(); persist(); drawCfg(); } } }, h('option', { value: '' }, 'Preset…'), Object.keys(PRESETS).map((k) => h('option', { value: k }, k))))),
      // Run sits above everything an edit can resize: a field's change fires as the pointer goes
      // down on the button, and anything above it that grows or shrinks then would move the button
      // from under the click
      h('div', { class: 'row' }, h('button', { class: 'primary', onclick: run }, 'Run scan'), statusEl),
      h('div', { class: 'progress' }, barEl),
      // on the shared page every symbol scanned the slow way is a file to download: say so before a big one
      hintCost, hintInstant,
      filterBox(),
      ruleBuilder(cfg.rs, { title: 'Conditions', baseTf: () => cfg.tf, onChange: () => { persist(); updateHints(); } }),
      shared ? h('p', { class: 'hint' }, 'Daily signals: ', h('a', { href: 'signals.xml', target: '_blank', rel: 'noopener' }, 'a feed'), ' of what each preset matched at the close, for a feed reader.') : null);
    updateHints();
  };
  drawCfg();
  loadLtr().then(syncLists);
  universes().then(async (u) => {
    UNI = u; uniReady = true; shared = !!(await backend()).info(); drawCfg();
    // whether a screening file exists decides what the hints may promise (and it is wanted by the first run anyway)
    if (shared) screenFiles().then((fs) => { screenOK = !!(fs && fs.length); updateHints(); }).catch(() => { screenOK = false; updateHints(); });
  });
  resEl.append(h('div', { class: 'empty' }, 'Run a scan to see matches.'));
}

async function run() {
  // what this run is about is fixed now: the panel can change while history loads, and a newer
  // run owns the results from the moment it starts
  if (isLtr(cfg.universe) && !LTR) { await loadLtr(); if (!LTR) return toast('Lighter did not answer. Try again in a moment.', 'err'); }
  const universe = cfg.universe, within = cfg.within, ltr = isLtr(universe);
  const all = lists()[universe] || [], rs = JSON.parse(JSON.stringify(cfg.rs)), tf = cfg.tf, filters = validFilters(cfg.filters).map((f) => ({ ...f }));
  if (!rs.conds.length && !filters.length) return toast('Add a filter or a condition.', 'err');
  const me = ++runId, live = () => me === runId;
  if (cfg.filters.length > filters.length) toast('A filter without a number is left out.', 'info');
  clear(resEl); resEl.append(h('div', { class: 'empty' }, 'Scanning…'));
  barEl.style.width = '0%';
  const progress = (label, part = 0, parts = 1) => (d, n) => { if (!live()) return; barEl.style.width = (((part + d / Math.max(1, n)) / parts) * 100).toFixed(0) + '%'; statusEl.textContent = `Loading ${label} ${d} / ${n}`; };
  const errors = {}, files = await screenFiles(), screen = files && files.length ? mergeScreens(files) : null;
  if (!live()) return;
  const preset = presetOf(rs), instant = !!screen && !ltr && tf === '1d' && !!preset && within <= AGO_DEPTH && screen.has(preset);
  // A series that stopped weeks ago (delisted, taken over, halted) is still published: its last
  // bar is not today's, so it is left out of the filters and the matches, and the result says so.
  // Judged against the newest bar of the same calendar (staleSyms), over every screened symbol.
  const ix = (await backend()).info();
  if (!live()) return;
  const dayOf = screen ? screen.days() : new Map(), kinds = new Map(), built = screen ? Math.floor(screen.generated / 86400) : null, left = new Set();
  const kindOf = (s) => { let k = kinds.get(s); if (k === undefined) { const e = ix && ix.by.get(s); kinds.set(s, (k = e ? calendarOf({ sym: s, type: e.type, exch: e.exch, mkt: e.mkt }) : '?' + s)); } return k; };
  let stale = staleSyms(dayOf, kindOf, { built });
  const current = (list) => list.filter((s) => { if (!stale.has(s)) return true; left.add(s); return false; });
  const ctx = { stop: () => !live(), dayOf, kinds, kindOf, built, left, stale: () => stale };
  // screening rows: from the builds' files where they cover a symbol, else from its daily bars
  const rowOf = new Map();
  const rowsFor = async (syms) => {
    const missing = [];
    for (const s of syms) { const r = screen && screen.row(s); if (r) rowOf.set(s, r); else if (!rowOf.has(s)) missing.push(s); }
    if (!missing.length) return;
    const r = await getBatch(missing, '1d', { limit: 800, onProgress: progress('daily data'), stop: ctx.stop });
    for (const [s, b] of r.bars) { if (b.meta && b.meta.coarse) { errors[s] = 'no exact prices'; continue; } const row = rowObject(screenRow(b)); if (!row) continue; rowOf.set(s, row); dayOf.set(s, row.day); if (b.meta && b.meta.type) kinds.set(s, calendarOf({ sym: s, type: b.meta.type, exch: b.meta.exchange })); }
    Object.assign(errors, r.errors);
    stale = staleSyms(dayOf, kindOf, { built });
  };
  let syms = all;
  if (filters.length) { await rowsFor(syms); if (!live()) return; syms = current(syms).filter((s) => passes(rowOf.get(s), filters)); }
  let scanned = [], quick = [];
  if (!rs.conds.length) { await rowsFor(syms); if (!live()) return; quick = current(syms).filter((s) => rowOf.has(s)).map((s) => ({ s, ago: null })); }
  else if (instant) {
    // the preset was run on every symbol a screening file covers; the rest are scanned here
    const covered = current(syms.filter((s) => screen.row(s)));
    for (const s of covered) { const a = screen.ago(preset, s); if (a !== undefined && a < within) quick.push({ s, ago: a }); }
    for (const q of quick) rowOf.set(q.s, screen.row(q.s));
    const rest = syms.filter((s) => !screen.row(s));
    if (rest.length) scanned = await scanSymbols(rest, rs, tf, within, errors, progress, ctx);
  } else scanned = await scanSymbols(syms, rs, tf, within, errors, progress, ctx);
  if (!live()) return;
  // results: screening columns when there are no per-condition values to show
  const fcols = [...new Set(filters.map((f) => f.k))];
  const col = (k, label, f, title = '') => ({ k, label, f, title });
  if (!scanned.length || quick.length) {
    for (const x of scanned) if (!rowOf.has(x.sym) && x.daily) { const r = rowObject(screenRow(x.daily)); if (r) rowOf.set(x.sym, r); }
    rows = [...quick.map((q) => ({ sym: q.s, ...rowOf.get(q.s), ago: q.ago })), ...scanned.map((x) => ({ ...(rowOf.get(x.sym) || {}), ...x.row, sym: x.sym }))];
    const keys = [...SHOWN, ...fcols.filter((k) => !SHOWN.includes(k))];
    cols = [col('sym', 'Symbol', (r) => r.sym), ...keys.map((k) => col(k, COL[k].label, (r) => FMT[COL[k].fmt](r[k], r.sym), COL[k].long)), ...(rs.conds.length && within > 1 ? [col('ago', 'Bars ago', (r) => (r.ago == null ? '–' : String(r.ago)))] : [])];
  } else {
    // a scan from downloaded history: its own columns are on the scan's timeframe; what a filter
    // read is a daily value and gets a column of its own unless the scan is daily too
    const own = ['last', 'chg', 'vol', 'rvol'], daily = tf === '1d', shownF = fcols.filter((k) => !(daily && own.includes(k)));
    rows = scanned.map((x) => ({ ...x.row, ...Object.fromEntries(shownF.map((k) => ['f_' + k, (rowOf.get(x.sym) || {})[k]])) }));
    const cmps = rs.conds.map((c, k) => ({ c, k })).filter((x) => x.c.kind === 'cmp' && x.c.a.type !== 'num'), bar = `of the latest ${tfLabel(tf)} bar`;
    cols = [col('sym', 'Symbol', (r) => r.sym), col('last', 'Last', (r) => fmtPrice(r.last, r.sym), `Close ${bar}`), col('chg', 'Chg %', (r) => fmtPct(r.chg), `Change ${bar}`), col('vol', 'Volume', (r) => fmtVol(r.vol), `Volume ${bar}`), col('rvol', 'Rel vol', (r) => fmtNum(r.rvol, 2), `Volume ${bar} against the 20 before it`),
      ...cmps.map(({ c, k }) => col('c' + k, operandLabel(c.a) + (condTf(c, tf) !== tf ? ` ${tfLabel(condTf(c, tf))}` : ''), (r) => operandText(c.a, r['c' + k], r.sym))),
      ...shownF.map((k) => col('f_' + k, COL[k].label + (daily ? '' : ' (D)'), (r) => FMT[COL[k].fmt](r['f_' + k], r.sym), (COL[k].long || COL[k].label) + (daily ? '' : ' (daily, as the filter read it)'))),
      ...(within > 1 ? [col('ago', 'Bars ago', (r) => String(r.ago))] : [])];
  }
  const nErr = Object.keys(errors).length, how = screen && !ltr && (instant || !rs.conds.length) && !scanned.length ? ` · instant, from the build of ${buildTime(screen.oldest)}` : '';
  statusEl.textContent = `${rows.length} match${rows.length === 1 ? '' : 'es'} in ${all.length - nErr} symbols` + (nErr ? ` · ${nErr} had no data` : '') + (left.size ? ` · ${left.size} left out (series stopped)` : '') + how;
  barEl.style.width = '100%';
  draw(rs, tf, errors, filters, universe, [...left]);
}

// The rules on each symbol, from downloaded history: [{ sym, row, daily }] for the matches.
// `ctx` (see run): symbols whose series has stopped are not scanned and are added to ctx.left.
async function scanSymbols(syms, rs, tf, within, errors, progress, ctx) {
  const tfs = requiredTfs(rs, tf), data = new Map();
  let step = 0;
  for (const t of tfs) {
    const r = await getBatch(syms, t, { limit: scanLimit(tfs, t), onProgress: progress(`${tfLabel(t)} data`, step, tfs.length), stop: ctx.stop });
    data.set(t, r.bars); Object.assign(errors, r.errors); step++;
  }
  const cmps = rs.conds.map((c, k) => ({ c, k })).filter((x) => x.c.kind === 'cmp' && x.c.a.type !== 'num'), out = [];
  // By the newest bar of what was just read, against its kind's. A weekly or monthly bar is dated
  // at its start (a series a month gone would still be in the newest monthly bar but one), so
  // those are judged by the daily bars they were made from: the same download, read again as it is.
  const made = TF[tf].base === '1d' && tf !== '1d', newest = made ? (await getBatch(syms, '1d', { limit: scanLimit(tfs, tf) })).bars : data.get(tf), days = new Map(ctx.dayOf);
  for (const s of syms) { const b = newest.get(s); if (!b || !b.t.length) continue; days.set(s, Math.floor(b.t[b.t.length - 1] / 86400)); if (b.meta && b.meta.type) ctx.kinds.set(s, calendarOf({ sym: s, type: b.meta.type, exch: b.meta.exchange })); }
  const stopped = staleSyms(days, ctx.kindOf, { built: ctx.built }), known = ctx.stale();
  for (const s of syms) {
    if (stopped.has(s) || known.has(s)) { ctx.left.add(s); continue; }
    const base = data.get(tf).get(s), byTf = new Map(tfs.map((t) => [t, data.get(t).get(s)]));
    if ([...byTf.values()].some((b) => b && b.meta && b.meta.coarse)) { errors[s] = 'no exact prices'; continue; } // (coins.js, refine)
    const ago = matchAgo(rs, base, byTf, within);
    if (ago < 0) continue;
    const n = base.t.length, av = sma(base.v, 20)[n - 2];
    const row = { sym: s, last: base.c[n - 1], chg: (base.c[n - 1] / prevClose(base) - 1) * 100, vol: base.v[n - 1], rvol: av ? base.v[n - 1] / av : NaN, ago };
    for (const { c, k } of cmps) { const b = byTf.get(condTf(c, tf)); row['c' + k] = b ? leftValue(c, b) : NaN; }
    out.push({ sym: s, row, daily: tf === '1d' ? base : null });
  }
  return out;
}

function draw(rs, tf, errors, filters, universe, left = []) {
  clear(resEl);
  const what = [describeFilters(filters), rs.conds.length ? describeRuleset(rs, tf) : ''].filter(Boolean).join('  AND  ');
  const sorted = () => rows.slice().sort((a, b) => { const x = a[sortK], y = b[sortK]; return (typeof x === 'string' ? x.localeCompare(y) : (x != null && x === x ? x : -Infinity) - (y != null && y === y ? y : -Infinity)) * (desc ? -1 : 1); });
  resEl.append(h('div', { class: 'row' }, h('h2', null, `${rows.length} match${rows.length === 1 ? '' : 'es'} · ${universe} · ${tfLabel(tf)}`), h('span', { class: 'spacer' }),
    rows.length ? h('button', { title: 'Download these matches as a CSV file', onclick: () => downloadText(`scan-${tf}-${new Date().toISOString().slice(0, 10)}.csv`, toCsv([cols.map((c) => c.label), ...sorted().map((r) => cols.map((c) => csvNum(r[c.k])))]), 'text/csv') }, 'Export CSV') : null,
    rows.length ? h('button', { title: rows.length > SAVE_CAP ? `Saves the first ${SAVE_CAP} by the sorted column` : '', onclick: () => {
      // the watchlist shows a quote for every symbol it holds: keep it to a size that can
      const keep = sorted().slice(0, SAVE_CAP).map((r) => r.sym);
      api.setWatchlist('Scan results', keep);
      toast(rows.length > SAVE_CAP ? `Saved the first ${SAVE_CAP} of ${rows.length} (by the sorted column) to the watchlist “Scan results”. Export CSV has them all.` : 'Saved to the watchlist “Scan results”.', 'ok');
    } }, 'Save as watchlist') : null),
    h('p', { class: 'hint' }, what));
  const nErr = Object.keys(errors || {}).length;
  if (nErr) resEl.append(h('p', { class: 'hint' }, `No data for: ${Object.keys(errors).slice(0, 60).join(', ')}${nErr > 60 ? ` and ${nErr - 60} more` : ''}`));
  if (left.length) resEl.append(h('p', { class: 'hint' }, `Left out, their price series stopped some sessions ago: ${left.slice(0, 60).join(', ')}${left.length > 60 ? ` and ${left.length - 60} more` : ''}`));
  if (!rows.length) { resEl.append(h('div', { class: 'empty' }, 'No symbols meet these conditions right now.')); return; }
  const tbl = h('table', { class: 'grid' });
  const paint = () => {
    clear(tbl);
    rows = sorted();
    tbl.append(h('thead', null, h('tr', null, cols.map((c) => h('th', { onclick: () => { desc = sortK === c.k ? !desc : c.k !== 'sym'; sortK = c.k; paint(); }, title: c.title }, c.label + (sortK === c.k ? (desc ? ' ▾' : ' ▴') : ''))))),
      h('tbody', null, rows.slice(0, 2000).map((r) => h('tr', { onclick: () => api.openChart(r.sym, tf) }, cols.map((c) => h('td', { class: c.k === 'chg' ? (r.chg >= 0 ? 'up' : 'dn') : '' }, c.k === 'sym' ? h('b', null, r.sym) : c.f(r)))))));
  };
  if (!cols.some((c) => c.k === sortK)) sortK = 'chg';
  paint(); resEl.append(tbl);
  if (rows.length > 2000) resEl.append(h('p', { class: 'hint' }, `Showing the first 2,000 of ${rows.length} by the sorted column; Export CSV has them all.`));
}
