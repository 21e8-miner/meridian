// Indicator Studio: write indicators in JavaScript. Saved scripts join the indicator registry,
// so they work on charts and inside scanner / strategy / alert conditions.
import { h, clear, store, toast, uid } from './util.js';
import * as T from './ta.js';
import { api } from './api.js';

const SAMPLES = [
  { id: 'sample-spread', name: 'EMA Spread %', code: `// Distance between a fast and a slow EMA, as a percent of price.
const fast = input('Fast', 12, { step: 1, min: 1 });
const slow = input('Slow', 48, { step: 1, min: 1 });
const f = ta.ema(close, fast), s = ta.ema(close, slow);
plot(f.map((v, i) => (v - s[i]) / close[i] * 100), { name: 'Spread %', style: 'hist', colorBy: 'sign' });
hline(0);
` },
  { id: 'sample-chandelier', name: 'Chandelier Stop', code: `// Trailing stop: highest high of the lookback minus a multiple of ATR.
overlay();
const len = input('Length', 22, { step: 1, min: 1 });
const mult = input('ATR multiple', 3, { step: 0.1, min: 0 });
const hh = ta.highest(high, len), a = ta.atr(len);
plot(hh.map((v, i) => v - mult * a[i]), { name: 'Long stop', color: '#59c9a5' });
` },
];
const DOC = `Your script runs once per chart load with these in scope:

  open, high, low, close, volume, time   arrays, oldest first (time = seconds)
  input(name, default)                   a number the user can edit in settings, used as typed;
                                         one handed to a helper as a length is a whole number
  input(name, default, { step, min, max })   step: 1 makes it a whole number; min / max bound it
  plot(series, { name, color, style, colorBy })
        style: 'line' | 'hist' | 'dots' | 'step'      colorBy: 'sign'
  overlay()                              draw on the price pane (default: own pane)
  hline(value)                           dashed guide line in the pane

  ta.sma(a, n)  ta.ema(a, n)  ta.wma(a, n)  ta.hma(a, n)  ta.rma(a, n)
  ta.stdev(a, n)  ta.highest(a, n)  ta.lowest(a, n)  ta.zscore(a, n)
  ta.rsi(a, n)  ta.roc(a, n)  ta.change(a, n)  ta.linreg(a, n)
  ta.atr(n)  ta.tr()  ta.vwap(anchor)  ta.macd(a, fast, slow, signal)
  ta.bollinger(a, n, mult)  ta.crossUp(a, b)  ta.crossDown(a, b)
  ta.shift(a, k)   series delayed by k bars (k >= 0)

Lengths (n, fast, slow, signal) are rounded to whole bars and are never below 1, and k is never
below 0: a helper cannot read later bars. An input passed straight to a helper as a length is
whole and at least 1 (0 for k) in its settings box, label and sweeps too. A length you compute
(len * 2) is rounded inside the helper only: declare such an input with { step: 1, min: 1 }.

Every plotted series must have one value per bar; use NaN where undefined.
Use only data at or before index i to compute value i, or scans and backtests
built on the indicator will look into the future.`;

let scripts = null;
const load = () => (scripts = store.get('scripts', null) || JSON.parse(JSON.stringify(SAMPLES)));
const persist = () => store.set('scripts', scripts);
const slug = (s) => 'custom:' + s.id;

function synthetic(n = 320) {
  const b = { symbol: 'TEST', tf: '1d', t: [], o: [], h: [], l: [], c: [], v: [], meta: {} };
  let p = 100, seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < n; i++) { const o = p, c = o * (1 + (rnd() - 0.48) * 0.03), hi = Math.max(o, c) * (1 + rnd() * 0.01), lo = Math.min(o, c) * (1 - rnd() * 0.01); b.t.push(86400 * (19000 + i)); b.o.push(o); b.h.push(hi); b.l.push(lo); b.c.push(c); b.v.push(1e6 * (0.5 + rnd())); p = c; }
  return b;
}

// lens: { input name: floor } for the inputs that are bar counts (see lengthInputs); trace: find them.
function execute(fn, bars, params, lens, trace) {
  const rec = { inputs: [], plots: [], levels: [], overlay: false, lens: {} }, tags = new Map();
  // Every length and offset a script hands a helper is made whole and kept at or above its floor
  // here, whatever the setting or the script's own arithmetic gave: a negative one would index
  // a[i - len] forward in time, and a scan or backtest on the indicator would trade on the future.
  const bars_ = (v, min, what) => { if (tags.has(v)) { const k = tags.get(v); rec.lens[k] = Math.max(rec.lens[k] || 0, min); } const x = Math.round(Number(v)); if (x !== x) throw new Error(`${what} needs a number of bars, got ${v}`); return Math.max(min, x); };
  const len = (v, what) => bars_(v, 1, what);
  const ta = {
    change: (a, n = 1) => T.change(a, len(n, 'ta.change')), linreg: (a, n) => T.linreg(a, len(n, 'ta.linreg')).value, atr: (n = 14) => T.atr(bars, len(n, 'ta.atr')), tr: () => T.trueRange(bars),
    vwap: (anchor) => T.vwap(bars, anchor), macd: (a, f, s, g) => T.macd(a, len(f, 'ta.macd'), len(s, 'ta.macd'), len(g, 'ta.macd')), bollinger: (a, n, m) => T.bollinger(a, len(n, 'ta.bollinger'), m), crossUp: T.crossUp, crossDown: T.crossDown,
    shift: (a, k = 1) => { const d = bars_(k, 0, 'ta.shift'); return a.map((_, i) => (i - d >= 0 ? a[i - d] : NaN)); },
  };
  for (const k of ['sma', 'ema', 'wma', 'hma', 'rma', 'stdev', 'highest', 'lowest', 'zscore', 'rsi', 'roc']) ta[k] = (a, n) => T[k](a, len(n, 'ta.' + k));
  fn(bars.o, bars.h, bars.l, bars.c, bars.v, bars.t, ta,
    (name, def, opts) => {
      // A setting is used as typed unless the script asks for more: { step: 1 } makes it a whole number, min / max bound it.
      const o = opts && typeof opts === 'object' ? opts : {}, q = { k: String(name), label: String(name), def: Number(def), step: Number(o.step) > 0 ? Number(o.step) : 'any' };
      for (const b of ['min', 'max']) if (o[b] != null && Number.isFinite(Number(o[b]))) q[b] = Number(o[b]);
      // An input the helpers use as a bar count is one in its descriptor, whatever the script declared, so
      // the settings box, label, formula text and sweep rows show the number the helper runs.
      if (lens && lens[q.k] != null) { q.step = 1; q.min = Math.max(lens[q.k], Math.ceil(q.min == null ? lens[q.k] : q.min)); if (q.max != null) q.max = Math.max(q.min, Math.floor(q.max)); }
      rec.inputs.push(q);
      // Tracing: each input gets a value nothing else in the script will produce, to be recognised in a helper.
      if (trace) { const t = q.def + (2 * rec.inputs.length - 1) / 8192; if (t === t && t !== q.def && !tags.has(t)) tags.set(t, q.k); return t; }
      return T.cleanParams({ params: [q] }, params && params[q.k] != null ? { [q.k]: params[q.k] } : null)[q.k];
    },
    (series, opts = {}) => { rec.plots.push({ series, ...opts }); },
    (v) => rec.levels.push(Number(v)),
    (v = true) => { rec.overlay = !!v; });
  const n = bars.t.length;
  rec.plots.forEach((p, i) => { if (!Array.isArray(p.series) || p.series.length !== n) throw new Error(`plot ${i + 1} must be an array with one value per bar (got ${Array.isArray(p.series) ? p.series.length + ' values for ' + n + ' bars' : typeof p.series})`); });
  if (!rec.plots.length) throw new Error('the script never called plot()');
  return rec;
}

// Which inputs reach a length or offset argument of a helper unchanged, and the lowest value that
// helper runs (1 for a length, 0 for ta.shift). Found by running the script once with a marked value
// per input, not by matching defaults (a multiple of 3 beside ta.sma(close, 3) is not a length). A
// value the script derives (len * 2) is not the input: that input stays as declared and the helper
// clamps what it is handed. A script that cannot run on the marked values keeps its inputs as declared.
function lengthInputs(fn) { try { return execute(fn, synthetic(), null, null, true).lens; } catch { return {}; } }

export function compile(s) {
  const fn = new Function('open', 'high', 'low', 'close', 'volume', 'time', 'ta', 'input', 'plot', 'hline', 'overlay', '"use strict";\n' + s.code);
  const lens = lengthInputs(fn), probe = execute(fn, synthetic(), null, lens);
  return {
    id: slug(s), name: s.name, short: s.name, group: 'Custom', overlay: probe.overlay, rev: Date.now(),
    // no rounding inferred from a whole default: input('ATR multiple', 3) must be able to take 2.5.
    // Whole and floored only where a helper takes the input as a bar count (lengthInputs).
    params: probe.inputs,
    outputs: probe.plots.map((p, i) => ({ k: 'p' + i, label: p.name || `Plot ${i + 1}`, color: p.color || T.PALETTE[i % T.PALETTE.length], style: p.style || 'line', colorBy: p.colorBy })),
    levels: probe.levels,
    calc: (bars, params) => { const r = execute(fn, bars, params, lens); return Object.fromEntries(r.plots.map((p, i) => ['p' + i, p.series])); },
  };
}

export function loadCustomIndicators() {
  load();
  for (const s of scripts) { try { T.registerIndicator(compile(s)); } catch (e) { console.warn(`Custom indicator “${s.name}” did not compile:`, e.message); } }
}

let sel = null, el = null;
export function mount(root) {
  el = root; load(); sel = scripts[0] || null;
  draw();
}
function draw() {
  clear(el);
  const left = h('div', { class: 'col cfg' }), right = h('div', { class: 'col res' });
  el.append(h('div', { class: 'cols' }, left, right));
  left.append(h('h2', null, 'Indicator Studio'), h('p', { class: 'hint' }, 'Write an indicator in JavaScript. Once saved it appears under “Custom” everywhere indicators are used: charts, scans, strategies and alerts.'),
    h('div', { class: 'row' }, h('button', { onclick: () => { const s = { id: uid(), name: 'My indicator', code: `// Describe your idea, then plot it.\nconst len = input('Length', 20, { step: 1, min: 1 });\nplot(ta.sma(close, len), { name: 'Average' });\noverlay();\n` }; scripts.push(s); sel = s; persist(); draw(); } }, '+ New indicator')));
  for (const s of scripts) left.append(h('div', { class: 'list-item' + (s === sel ? ' sel' : ''), style: { cursor: 'pointer' }, onclick: () => { sel = s; draw(); } },
    h('div', { class: 't' }, h('b', null, s.name), h('small', null, T.IND.has(slug(s)) ? 'compiled' : 'not compiled')),
    h('button', { class: 'icon-btn', title: 'Delete', onclick: (e) => { e.stopPropagation(); scripts = scripts.filter((x) => x !== s); T.unregisterIndicator(slug(s)); if (sel === s) sel = scripts[0] || null; persist(); api.refreshCharts(); draw(); } }, '✕')));
  left.append(h('h4', null, 'Reference'), h('pre', { class: 'doc' }, DOC));
  if (!sel) { right.append(h('div', { class: 'empty' }, 'Create an indicator to start.')); return; }
  const name = h('input', { type: 'text', value: sel.name, style: { width: '280px' } });
  const code = h('textarea', { class: 'code', spellcheck: 'false' }); code.value = sel.code;
  const status = h('div', { class: 'hint', style: { marginTop: '8px' } });
  code.addEventListener('keydown', (e) => { if (e.key === 'Tab') { e.preventDefault(); const s = code.selectionStart; code.setRangeText('  ', s, code.selectionEnd, 'end'); } });
  const saveIt = () => {
    sel.name = name.value.trim() || 'Untitled'; sel.code = code.value; persist();
    try {
      const def = compile(sel); T.registerIndicator(def); api.refreshCharts();
      status.className = 'hint up'; status.textContent = `Compiled: ${def.outputs.length} plot${def.outputs.length === 1 ? '' : 's'}, ${def.params.length} input${def.params.length === 1 ? '' : 's'}, ${def.overlay ? 'price overlay' : 'own pane'}.`;
      return def;
    } catch (e) { T.unregisterIndicator(slug(sel)); status.className = 'hint dn'; status.textContent = 'Error: ' + e.message; return null; }
  };
  right.append(h('div', { class: 'row' }, h('label', { class: 'field' }, 'Name', name), h('span', { class: 'spacer' }),
    h('button', { class: 'primary', onclick: () => { if (saveIt()) { const l = el.querySelector('.list-item.sel b'); if (l) l.textContent = sel.name; } } }, 'Save & compile'),
    h('button', { onclick: () => { const def = saveIt(); if (!def) return; api.addIndicator(def.id); toast(`Added “${sel.name}” to the chart.`, 'ok'); } }, 'Add to chart')),
    code, status);
}
