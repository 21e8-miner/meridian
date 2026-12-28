// node tests/engine.mjs — backtest engine, rule evaluation, simulation glue, yearly table, sweep.
import { runBacktest, summarize } from '../web/js/engine.js';
import { evalRuleset, evalCond, cmp, price, num, ind, newRuleset, requiredTfs, describeCond, describeRuleset, operandLabel, condTf, usedParam, sweepValues, unusedTagNote, ruleBuilder } from '../web/js/conditions.js';
import { formatRuleset, parseRuleset } from '../web/js/formula.js';
import { compile } from '../web/js/studio.js';
import { registerIndicator, highest, atr, roc, indLabel } from '../web/js/ta.js';
import { aggregate, adjust } from '../web/js/data.js';
import { simulate } from '../web/js/sim.js';
import { yearly, knobs, sweep, getPath, setPath, splitAudit, monteCarlo, costSensitivity } from '../web/js/research.js';
import { IND, defaultParams, sma, calcIndicator, cleanParams } from '../web/js/ta.js';
import { parseWorkspace, toCsv } from '../web/js/util.js';
import { dailyBars, cut, check, done } from './fixture.mjs';

const d = dailyBars(), n = d.t.length, T = new Array(n).fill(true), F = new Array(n).fill(false);
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

// ── fills and accounting ──
{ const s = summarize(d, runBacktest(d, T, F, { from: n - 1000 })); check('always-long equals holding from the next open', near(s.netPct, (d.c[n - 1] / d.o[n - 999] - 1) * 100)); check('buy & hold reference', near(s.buyHold, (d.c[n - 1] / d.c[n - 1000] - 1) * 100)); }
{ const s = summarize(d, runBacktest(d, T, F, { side: 'short', from: n - 1000 })); check('short earns the mirror of the move', near(s.netPct, (1 - d.c[n - 1] / d.o[n - 999]) * 100)); }
const e = F.slice(), x = F.slice(); e[n - 50] = true; x[n - 40] = true;
{ const r = runBacktest(d, e, x, {}), t = r.trades[0]; check('entry and exit at the open after the signal', r.trades.length === 1 && t.entryI === n - 49 && t.entryP === d.o[n - 49] && t.exitI === n - 39 && t.exitP === d.o[n - 39] && t.reason === 'signal'); check('trade P&L matches equity', near(r.equity[n - 1] - 10000, t.pnl)); check('equity flat before entry and after exit', r.equity[n - 51] === 10000 && r.equity[n - 39] === r.equity[n - 1]); }
{ const a = summarize(d, runBacktest(d, e, x, { feeBps: 10 })), b = summarize(d, runBacktest(d, e, x, {})); const t = runBacktest(d, e, x, {}).trades[0]; check('fees: 10 bps on the entry notional and on the exit notional', near(b.netPct - a.netPct, 0.1 * (1 + t.exitP / t.entryP), 1e-9), (b.netPct - a.netPct).toFixed(4)); }
{ const r = runBacktest(d, e, x, { slipBps: 5 }), t = r.trades[0]; check('slippage worsens both fills', near(t.entryP, d.o[n - 49] * 1.0005) && near(t.exitP, d.o[n - 39] * 0.9995)); }
{ const r = runBacktest(d, e, x, { sizePct: 50 }), full = runBacktest(d, e, x, {}); check('half size, half the P&L', near(r.trades[0].pnl * 2, full.trades[0].pnl)); }
{ const r = runBacktest(d, e, F, {}); check('open trade is marked, not booked', r.trades.length === 1 && r.trades[0].open && r.position && near(r.equity[n - 1], 10000 + r.trades[0].pnl)); }
{ const last = F.slice(); last[n - 1] = true; check('a signal on the final bar cannot fill', runBacktest(d, last, F, {}).trades.length === 0); }
// ── stops, targets, trailing, time exits ──
{ const r = runBacktest(d, T, F, { stopPct: 2, from: n - 2000 }), st = r.trades.filter((t) => t.reason === 'stop'); check('stop: loss is the stop, or worse only on a gap', st.length > 20 && st.every((t) => t.pnlPct <= -2 + 1e-9 && (near(t.exitP, t.entryP * 0.98) || t.exitP === d.o[t.exitI]))); check('stop fills never above the stop', st.every((t) => t.exitP <= t.entryP * 0.98 + 1e-9)); }
{ const r = runBacktest(d, T, F, { targetPct: 3, stopPct: 3, from: n - 2000 }), tg = r.trades.filter((t) => t.reason === 'target'); check('target: gain is the target, or better on a gap', tg.length > 20 && tg.every((t) => t.pnlPct >= 3 - 1e-9 && t.exitP >= t.entryP * 1.03 - 1e-9)); }
{ const r = runBacktest(d, T, F, { stopPct: 1, targetPct: 1, from: n - 2000 }); let both = 0, good = true; for (const t of r.trades) { if (t.open) continue; const i = t.exitI, hitS = d.l[i] <= t.entryP * 0.99, hitT = d.h[i] >= t.entryP * 1.01; const gapT = i !== t.entryI && d.o[i] >= t.entryP * 1.01, gapS = i !== t.entryI && d.o[i] <= t.entryP * 0.99; if (hitS && hitT && !gapT && !gapS) { both++; if (t.reason !== 'stop') good = false; } if (gapT && (t.reason !== 'target' || t.exitP !== d.o[i])) good = false; if (gapS && (t.reason !== 'stop' || t.exitP !== d.o[i])) good = false; } check('stop wins inside one bar; a gap at the open fills at the open', good && both > 0, `${both} such bars`); }
{ const r = runBacktest(d, T, F, { trailPct: 4, from: n - 2000 }), tr = r.trades.filter((t) => t.reason === 'trail'); let good = tr.length > 20; for (const t of tr) { let best = t.entryP; for (let i = t.entryI; i < t.exitI; i++) best = Math.max(best, d.h[i]); const lvl = best * 0.96; if (!(near(t.exitP, lvl) || (t.exitP === d.o[t.exitI] && t.exitP < lvl))) good = false; } check('trailing stop follows the best price up to the prior bar', good, `${tr.length} trail exits`); }
{ const r = runBacktest(d, T, F, { maxBars: 5, from: n - 500 }); check('time exit after N bars at the close', r.trades.filter((t) => !t.open).every((t) => t.bars === 5 && t.exitP === d.c[t.exitI] && t.reason === 'time')); }
{ const r = runBacktest(d, T, F, { side: 'short', stopPct: 2, targetPct: 2, from: n - 2000 }), st = r.trades.filter((t) => t.reason === 'stop'), tg = r.trades.filter((t) => t.reason === 'target'); check('short: stop above entry, target below', st.length > 20 && tg.length > 20 && st.every((t) => t.exitP >= t.entryP * 1.02 - 1e-9 && t.pnlPct <= -2 + 1e-9) && tg.every((t) => t.exitP <= t.entryP * 0.98 + 1e-9 && t.pnlPct >= 2 - 1e-9), `${st.length} stops, ${tg.length} targets`); }
// ── review findings (regressions) ──
{ const b = { t: [0, 1, 2, 3].map((k) => k * 86400), o: [100, 100, 106, 100], h: [101, 101, 107, 100], l: [99, 99, 94, 100], c: [100, 100, 95, 100], v: [1, 1, 1, 1] }, r = runBacktest(b, [true, false, false, false], [false, false, false, false], { stopPct: 5, targetPct: 5 }); check('a bar that opens above the target fills the target at the open, even if it later trades to the stop', r.trades[0].reason === 'target' && r.trades[0].exitP === 106); }
{ const b = { t: [0, 1, 2, 3, 4, 5].map((k) => k * 86400), o: [100, 100, 350, 300, 300, 150], h: [100, 100, 350, 300, 300, 150], l: [100, 100, 350, 300, 300, 150], c: [100, 350, 350, 300, 300, 150], v: [1, 1, 1, 1, 1, 1] }, r = runBacktest(b, [true, false, true, true, false, false], [false, true, false, false, false, false], { side: 'short' }); check('no new position once equity is gone', r.trades.length === 1 && r.equity[5] < 0 && r.equity[5] === r.equity[2], `${r.trades.length} trade, equity ${r.equity[5]}`); }
{ const w = aggregate(d, '1w'), rs = newRuleset([cmp(price('close'), 'xup', ind('sma', { len: 10 }), '1w')]), m = evalRuleset(rs, d, new Map([['1w', w]])).mask, wk = evalCond(cmp(price('close'), 'xup', ind('sma', { len: 10 })), w); let runs = 0, longRun = false; for (let i = 0; i < n - 1; i++) { if (m[i]) { runs++; if (m[i + 1]) longRun = true; } } check('a weekly cross counts once on daily bars, at the week close', !longRun && Math.abs(runs - wk.filter(Boolean).length) <= 1 && runs > 20, `${runs} daily bars for ${wk.filter(Boolean).length} weekly crosses`); const st = evalRuleset(newRuleset([cmp(price('close'), 'gt', ind('sma', { len: 10 }), '1w')]), d, new Map([['1w', w]])).mask; check('a weekly state still holds all week', st.filter(Boolean).length > runs * 4); }
// ── no lookahead through rules + engine ──
const entry = newRuleset([cmp(price('close'), 'gt', ind('sma', { len: 200 })), cmp(ind('rsi', { len: 2 }), 'lt', num(10))]), exit = newRuleset([cmp(ind('rsi', { len: 2 }), 'gt', num(70))]);
{ const full = runBacktest(d, evalRuleset(entry, d).mask, evalRuleset(exit, d).mask, { stopPct: 5, trailPct: 8 }), c = cut(d, n - 300), part = runBacktest(c, evalRuleset(entry, c).mask, evalRuleset(exit, c).mask, { stopPct: 5, trailPct: 8 }).trades.filter((t) => !t.open); check('trades are unchanged when the future is removed', part.length > 20 && part.every((t, i) => t.entryI === full.trades[i].entryI && t.exitI === full.trades[i].exitI && near(t.pnl, full.trades[i].pnl, 1e-12)), `${part.length} trades`); }
// ── rule evaluation ──
{ const a = evalCond(cmp(price('close'), 'xup', ind('sma', { len: 20 })), d), s = sma(d.c, 20); let good = true, cnt = 0; for (let i = 21; i < n; i++) { const want = d.c[i] > s[i] && d.c[i - 1] <= s[i - 1]; if (a[i] !== want) good = false; if (want) cnt++; } check('crosses above', good && cnt > 20, `${cnt} crosses`); }
{ const a = evalCond(cmp(price('close'), 'gt', { ...price('high'), offset: 1 }), d); let good = true; for (let i = 1; i < n; i++) if (a[i] !== d.c[i] > d.h[i - 1]) good = false; check('bars-ago offset', good && a[0] === false); }
{ const a = evalCond(cmp(price('volume'), 'gt', { ...ind('volume', { len: 20 }, 'avg'), mult: 1.5 }), d), av = sma(d.v, 20); let good = true; for (let i = 20; i < n; i++) if (a[i] !== d.v[i] > 1.5 * av[i]) good = false; check('multiplier', good); }
{ const A = cmp(ind('rsi', { len: 14 }), 'lt', num(30)), B = cmp(price('close'), 'gt', ind('sma', { len: 50 })), all = evalRuleset(newRuleset([A, B], 'all'), d), any = evalRuleset(newRuleset([A, B], 'any'), d); let good = true; for (let i = 0; i < n; i++) { if (all.mask[i] !== (all.per[0][i] && all.per[1][i])) good = false; if (any.mask[i] !== (any.per[0][i] || any.per[1][i])) good = false; } check('ALL and ANY combine conditions', good && any.mask.filter(Boolean).length > all.mask.filter(Boolean).length); }
check('an empty rule set never fires', evalRuleset(newRuleset([]), d).mask.every((v) => !v));
check('a rule on a timeframe that is not loaded reads false', evalRuleset(newRuleset([cmp(price('close'), 'gt', num(0), '1w')]), d, new Map()).mask.every((v) => !v));
{ const w = aggregate(d, '1w'), m = evalRuleset(newRuleset([cmp(price('close'), 'gt', ind('sma', { len: 30 }), '1w')]), d, new Map([['1w', w]])).mask, ws = sma(w.c, 30); let good = true; for (let i = n - 500; i < n - 1; i++) { let j = 0; while (j + 1 < w.t.length && w.t[j + 1] <= d.t[i]) j++; const k = d.t[i + 1] >= (w.t[j + 1] ?? Infinity) ? j : j - 1; if (m[i] !== w.c[k] > ws[k]) good = false; } check('weekly rule on daily bars uses the last closed week', good); }
{ const k = cmp(price('close'), 'gt', num(0), '5m'), m = evalRuleset(newRuleset([k]), d).mask; check('a lower timeframe than the chart falls back to the chart', m.every(Boolean)); }
// ── simulate: window, dividends ──
const c = { tf: '1d', years: '5', side: 'long', entry, exit, stopPct: 0, targetPct: 0, trailPct: 0, maxBars: 10, capital: 10000, sizePct: 100, feeBps: 0, slipBps: 0 };
{ const { res } = simulate(d, new Map(), c); check('history window starts where asked', Math.abs((d.t[n - 1] - d.t[res.from]) / 31557600 - 5) < 0.02 && res.trades.every((t) => t.entryI > res.from)); }
{ const a = adjust(d), plain = simulate(d, new Map(), { ...c, entry: newRuleset([cmp(price('close'), 'gt', num(0))]), exit: newRuleset([]), maxBars: 0 }), tot = simulate(a, new Map(), { ...c, entry: newRuleset([cmp(price('close'), 'gt', num(0))]), exit: newRuleset([]), maxBars: 0 }); check('dividends raise a held position’s return', tot.stats.netPct > plain.stats.netPct * 1.05 && tot.stats.buyHold > plain.stats.buyHold, `${plain.stats.netPct.toFixed(1)}% → ${tot.stats.netPct.toFixed(1)}%`); }
// ── yearly table ──
{ const { res, stats } = simulate(d, new Map(), c), y = yearly(d, res); const comp = y.reduce((p, r) => p * (1 + r.ret / 100), 1), bh = y.reduce((p, r) => p * (1 + r.bh / 100), 1); check('yearly returns compound to the total', near((comp - 1) * 100, stats.netPct) && near((bh - 1) * 100, stats.buyHold)); check('yearly trades add up', y.reduce((s, r) => s + r.trades, 0) === res.trades.length && y.length >= 5 && y.length <= 6); }
// ── sweep ──
{ const ks = knobs(c, IND, defaultParams), k = ks.find((q) => q.label.includes('Enter #2 · compared value')); check('sweepable settings found', ks.length === 4 + 5 && !!k && getPath(c, k.path) === 10, ks.map((q) => q.label).join(' | '));
  const sw = sweep(d, new Map(), c, k, [5, 10, 15, 20]); let good = true; for (const r of sw.rows) { const cc = JSON.parse(JSON.stringify(c)); setPath(cc, k.path, r.v); const { res, stats } = simulate(d, new Map(), cc); if (!near((1 + r.is.net / 100) * (1 + r.oos.net / 100), 1 + stats.netPct / 100) || r.is.trades + r.oos.trades !== res.trades.length) good = false; }
  check('in-sample × out-of-sample = the whole run', good); check('sweep leaves the strategy untouched', getPath(c, k.path) === 10); check('split is 70 / 30', Math.abs((sw.split - sw.from) / (n - sw.from) - 0.7) < 0.001 && near((1 + sw.bhIs / 100) * (1 + sw.bhOos / 100), d.c[n - 1] / d.c[sw.from])); }
// ── stats ──
{ const r = runBacktest(d, T, F, { from: n - 1000 }), s = summarize(d, r); let peak = -Infinity, dd = 0; for (let i = n - 1000; i < n; i++) { peak = Math.max(peak, r.equity[i]); dd = Math.min(dd, (r.equity[i] / peak - 1) * 100); } check('max drawdown', near(s.maxDD, dd) && s.maxDD < 0); check('exposure and CAGR', s.exposure > 99 && near(Math.pow(1 + s.cagr / 100, s.years), 1 + s.netPct / 100)); }
{ const r = runBacktest(d, evalRuleset(entry, d).mask, evalRuleset(exit, d).mask, {}), s = summarize(d, r), w = r.trades.filter((t) => t.pnl > 0); check('win rate and profit factor', near(s.winRate, (w.length / r.trades.length) * 100) && near(s.profitFactor, w.reduce((a, t) => a + t.pnl, 0) / -r.trades.filter((t) => t.pnl <= 0).reduce((a, t) => a + t.pnl, 0))); }
{ const s = summarize(d, runBacktest(d, F, F, {})); check('no trades: zero return, no NaN in headline numbers', s.netPct === 0 && s.maxDD === 0 && s.trades === 0 && s.exposure === 0); }
// ── settings cannot reach into the future ──
{ const c2 = cut(d, n - 40); let good = true; for (const [id, bad] of [['roc', { len: -5 }], ['mom', { len: -5 }], ['chg', { len: -3 }], ['ichimoku', { shift: -26 }], ['sma', { len: 0 }], ['rsi', { len: 2.6 }], ['donchian', { len: 1e9 }]]) { const a = calcIndicator(id, d, bad), b = calcIndicator(id, c2, bad); for (const k of Object.keys(b)) for (let i = 0; i < c2.t.length; i++) { const x = a[k][i], y = b[k][i]; if ((x === x || y === y) && Math.abs(x - y) > 1e-9) good = false; } } check('out-of-range settings are clamped, not run', good && cleanParams(IND.get('roc'), { len: -5 }).len === 1 && cleanParams(IND.get('rsi'), { len: 2.6 }).len === 3 && cleanParams(IND.get('bb'), { mult: 2.5 }).mult === 2.5 && cleanParams(IND.get('vwap'), { anchor: 'nope' }).anchor === 'session'); }
// ── custom indicators (Indicator Studio): settings as typed, and no way to read later bars ──
const custom = (id, code) => { const def = compile({ id, name: id, code }); registerIndicator(def); return def; };
{ const code = (opts) => `overlay(); const len = input('Length', 22${opts}); const mult = input('ATR multiple', 3); const hh = ta.highest(high, len), a = ta.atr(len); plot(hh.map((v, i) => v - mult * a[i]));`;
  const def = custom('t-chand', code('')), at = (p) => calcIndicator(def.id, d, p).p0[n - 1], want = highest(d.h, 22)[n - 1] - 2.5 * atr(d, 22)[n - 1];
  check('custom input with a whole default keeps a fractional setting', near(at({ Length: 22, 'ATR multiple': 2.5 }), want, 1e-12) && at({ Length: 22, 'ATR multiple': 2.5 }) !== at({ Length: 22, 'ATR multiple': 3 }) && cleanParams(def, { 'ATR multiple': 2.5 })['ATR multiple'] === 2.5, `${at({ Length: 22, 'ATR multiple': 2.5 })} vs ${want}`);
  const five = [2, 2.5, 3, 3.5, 4].map((m) => at({ Length: 22, 'ATR multiple': m }));
  check('a sweep of a fractional custom input runs every value it lists', new Set(five).size === 5 && sweepValues({ entry: { conds: [cmp(price('close'), 'gt', ind(def.id))] } }, { path: ['entry', 'conds', 0, 'b', 'params', 'ATR multiple'] }, [2, 2.5, 3, 3.5, 4]).length === 5);
  const whole = custom('t-chand-whole', code(', { step: 1, min: 1, max: 60 }')), lbl = (p) => indLabel(whole, p);
  check('input(name, def, { step, min, max }) opts in to whole numbers and bounds, and the label shows the value used', whole.params[0].step === 1 && whole.params[0].min === 1 && whole.params[0].max === 60 && def.params[1].min === undefined && def.params[1].step === 'any'
    && lbl({ Length: 22.6, 'ATR multiple': 2.5 }) === 't-chand-whole(23, 2.5)' && lbl({ Length: -4, 'ATR multiple': 3 }) === 't-chand-whole(1, 3)' && lbl({ Length: 500, 'ATR multiple': 3 }) === 't-chand-whole(60, 3)'
    && near(calcIndicator(whole.id, d, { Length: 22.6, 'ATR multiple': 2.5 }).p0[n - 1], highest(d.h, 23)[n - 1] - 2.5 * atr(d, 23)[n - 1], 1e-12)
    && near(whole.calc(d, { Length: 500, 'ATR multiple': 3 }).p0[n - 1], highest(d.h, 60)[n - 1] - 3 * atr(d, 60)[n - 1], 1e-12), lbl({ Length: 22.6, 'ATR multiple': 2.5 })); }
{ // Property: the value at bar i is the same with and without the bars after i, for any setting,
  // through every helper that takes a length or an offset, and for lengths the script computes itself.
  const c2 = cut(d, n - 40), one = ['sma', 'ema', 'wma', 'hma', 'rma', 'stdev', 'highest', 'lowest', 'zscore', 'rsi', 'roc', 'change', 'linreg', 'shift'];
  const scripts = [...one.map((k) => [k, `const len = input('Length', 10); plot(ta.${k}(close, len));`]),
    ['atr', `const len = input('Length', 10); plot(ta.atr(len));`],
    ['macd', `const len = input('Length', 10); const m = ta.macd(close, len, len * 2, len); plot(m.macd); plot(m.signal); plot(m.hist);`],
    ['bollinger', `const len = input('Length', 10); const b = ta.bollinger(close, len, 2); plot(b.upper); plot(b.lower);`],
    ['computed', `const len = input('Length', 10); plot(ta.roc(close, len - 20)); plot(ta.shift(close, 3 - len)); plot(ta.change(close, -len)); plot(ta.shift(close, -5));`]];
  const bad = [];
  for (const [k, code] of scripts) { const def = custom('t-look-' + k, code); for (const v of [-25, -3, -1, -0.4, 0, 0.5, 2.5, 7.49, 30]) { const a = calcIndicator(def.id, d, { Length: v }), b = calcIndicator(def.id, c2, { Length: v }); if (a.__error || b.__error) { bad.push(`${k}(${v}): ${a.__error || b.__error}`); continue; } for (const o of Object.keys(b)) for (let i = 0; i < c2.t.length; i++) { const x = a[o][i], y = b[o][i]; if ((x === x || y === y) && !(Math.abs(x - y) <= 1e-9)) { bad.push(`${k}(${v}).${o}[${i}]`); break; } } } }
  check('a custom indicator never reads later bars, for negative, zero and fractional settings', bad.length === 0, bad.slice(0, 6).join(' | '));
  const mom = IND.get('custom:t-look-roc'), neg = calcIndicator(mom.id, d, { Length: -3 }).p0, r1 = roc(d.c, 1), r3 = roc(d.c, 3), frac = calcIndicator(mom.id, d, { Length: 2.5 }).p0;
  check('a negative or fractional length handed to a helper runs as a whole length of 1 or more', neg.every((v, i) => (v !== v && r1[i] !== r1[i]) || v === r1[i]) && frac.every((v, i) => (v !== v && r3[i] !== r3[i]) || v === r3[i]) && neg[n - 1] === neg[n - 1]);
  let msg = ''; try { compile({ id: 't-nolen', name: 'x', code: 'plot(ta.sma(close));' }); } catch (err) { msg = err.message; } check('a helper called without a length says so', /ta\.sma needs a number of bars/.test(msg), msg); }
// ── an input a helper takes as a bar count is one in its descriptor, without the script opting in ──
{ const P = (id, code) => custom(id, code).params, bare = (q) => q.step === 'any' && q.min === undefined, whole = (q, min) => q.step === 1 && q.min === min;
  const leg = custom('t-legacy', `const len = input('Length', 20); plot(ta.sma(close, len)); overlay();`), o = (v) => ind(leg.id, { Length: v }), cfg = { entry: newRuleset([cmp(price('close'), 'gt', o(20))]), exit: newRuleset([]) };
  const k = knobs(cfg, IND, defaultParams).find((x) => x.path.includes('Length')), s13 = sma(d.c, 13), run = (v) => calcIndicator(leg.id, d, { Length: v }).p0;
  check('a length input declared without options is whole and at least 1: label, text and sweep rows show the length that runs', whole(leg.params[0], 1) && leg.params[0].max === undefined
    && operandLabel(o(12.5)) === 't-legacy(13)' && operandLabel(o(-3)) === 't-legacy(1)' && operandLabel(o(0)) === 't-legacy(1)' && formatRuleset(newRuleset([cmp(price('close'), 'gt', o(12.5))])) === 'close > custom:t-legacy(13)'
    && run(12.5).every((v, i) => v === s13[i] || (v !== v && s13[i] !== s13[i])) && run(-3)[n - 1] === sma(d.c, 1)[n - 1]
    && JSON.stringify(sweepValues(cfg, k, [12.6, 13, 13.4, -3, 0, 1])) === '[13,1]' && k.step === 1, `${JSON.stringify(leg.params)} ${operandLabel(o(12.5))} ${JSON.stringify(sweepValues(cfg, k, [12.6, 13, 13.4, -3, 0, 1]))}`);
  const sh = custom('t-delay', `const k = input('Delay', 2); plot(ta.shift(close, k));`), both = P('t-delay-len', `const x = input('X', 5); plot(ta.shift(ta.ema(close, x), x));`);
  check('an input used as a shift offset is whole with a floor of 0, and of 1 when it is also a length', whole(sh.params[0], 0) && indLabel(sh, { Delay: -2 }) === 't-delay(0)' && indLabel(sh, { Delay: 2.4 }) === 't-delay(2)' && calcIndicator(sh.id, d, { Delay: -2 }).p0[n - 1] === d.c[n - 1] && whole(both[0], 1), JSON.stringify([sh.params, both]));
  const mix = P('t-mix', `const len = input('Length', 3); const mult = input('Multiple', 3); const lvl = input('Level', 3); const a = ta.atr(len), m = ta.sma(close, 3); plot(m.map((v, i) => v + mult * a[i] - lvl));`);
  check('an input never handed to a helper as a length keeps fractions, even with the same default as one that is, or as a length written in the script', whole(mix[0], 1) && bare(mix[1]) && bare(mix[2]), JSON.stringify(mix));
  const der = custom('t-derived', `const len = input('Length', 10); plot(ta.sma(close, len * 2));`), s5 = sma(d.c, 5), got = calcIndicator(der.id, d, { Length: 2.6 }).p0;
  check('an input the script derives a length from stays as declared, and the helper still rounds and floors what it is handed', bare(der.params[0]) && got[n - 1] === s5[n - 1] && calcIndicator(der.id, d, { Length: -4 }).p0[n - 1] === sma(d.c, 1)[n - 1], JSON.stringify(der.params));
  const dec = P('t-declared', `const len = input('Length', 20, { step: 0.5, min: 0.5, max: 30.5 }); const m = input('Mult', 2, { step: 0.5, min: 0.5, max: 4.5 }); plot(ta.ema(close, len).map((v) => v * m));`);
  check('a declared fractional step or bound on a length input is made whole; other declared inputs are left alone', whole(dec[0], 1) && dec[0].max === 30 && dec[1].step === 0.5 && dec[1].min === 0.5 && dec[1].max === 4.5 && whole(P('t-declared-hi', `plot(ta.rsi(close, input('Length', 14, { min: 5 })));`)[0], 5), JSON.stringify(dec));
  const macd = P('t-macd-in', `const m = ta.macd(close, input('Fast', 12), input('Slow', 26), input('Signal', 9)); const b = ta.bollinger(close, input('BB', 20), input('Width', 2)); plot(m.hist); plot(b.upper);`);
  check('every length argument of a helper is recognised, and a width is not one', macd.slice(0, 4).every((q) => whole(q, 1)) && bare(macd[4]), JSON.stringify(macd));
  const odd = P('t-odd', `const len = input('Length', 20); const w = new Array(len).fill(1); plot(ta.sma(close, len).map((v) => v * w[0]));`);
  check('a script that cannot run on a fractional value still compiles, with its inputs as declared', odd.length === 1 && bare(odd[0]), JSON.stringify(odd)); }
// ── what is shown is what is computed ──
{ const o = ind('sma', { len: 1500 }), rs = newRuleset([cmp(price('close'), 'gt', o)]), big = dailyBars(1700, 5), v = calcIndicator('sma', big, { len: 1500 }).value;
  check('a length above its maximum is labelled as the length that is computed', v.findIndex((x) => x === x) === 999 && operandLabel(o) === 'SMA(1000)' && describeRuleset(rs, '1d') === 'Close is above SMA(1000)' && operandLabel(ind('rsi', { len: 2.6 })) === 'RSI(3)' && operandLabel(ind('roc', { len: -5 })) === 'ROC(1)' && operandLabel(ind('bb', { len: 20, mult: 2.5 })).startsWith('BB(20, 2.5)'), `${describeRuleset(rs, '1d')} | ${operandLabel(ind('rsi', { len: 2.6 }))}`);
  const c2 = { entry: rs, exit: newRuleset([]) }, k = { path: ['entry', 'conds', 0, 'b', 'params', 'len'] }, vals = sweepValues(c2, k, [800, 900, 1000, 1100, 1200, 1300, 1400, 20.4, 20]);
  // sweep() itself runs the settings as run, whoever calls it, and a knob's step is a number even for a custom input's 'any'
  { const cs = { ...c, entry: newRuleset([cmp(price('close'), 'gt', ind('sma', { len: 20 }))]) }, ks = knobs(cs, IND, defaultParams).find((x) => x.path.includes('len')), rows = sweep(d, new Map(), cs, ks, [20.4, 20, 1500, 1000, 19.6, 0]).rows.map((r) => r.v);
    check('sweep() runs each setting once, labelled as run, for any caller', JSON.stringify(rows) === '[20,1000,1]', JSON.stringify(rows));
    const any = custom('t-any', `const m = input('Multiple', 3); plot(close.map((v) => v * m));`), kk = knobs({ entry: newRuleset([cmp(price('close'), 'gt', ind(any.id))]), exit: newRuleset([]) }, IND, defaultParams);
    check('a knob step is always a number: a custom input with no step is fractional (0.1)', any.params[0].step === 'any' && kk.every((x) => typeof x.step === 'number' && x.step > 0) && kk[kk.length - 1].step === 0.1 && kk[kk.length - 1].step + 1 === 1.1 && ks.step === 1, JSON.stringify(kk.map((x) => x.step))); }
  check('sweep rows are the settings as run: values that run as the same setting are one row', JSON.stringify(vals) === '[800,900,1000,20]' && usedParam(o, 'len', 1500) === 1000 && usedParam(o, 'len', 0) === 1 && JSON.stringify(sweepValues(c2, { path: ['stopPct'] }, [0.5, 1, 1.5])) === '[0.5,1,1.5]' && JSON.stringify(sweepValues({ entry: newRuleset([cmp(ind('rsi'), 'lt', num(30))]) }, { path: ['entry', 'conds', 0, 'b', 'value'] }, [25.5, 1500])) === '[25.5,1500]', JSON.stringify(vals)); }
// ── a timeframe tag is shown only where it is used ──
{ const w = aggregate(d, '1w'), low = cmp(ind('rsi', { len: 14 }), 'lt', num(40), '1d'), high = cmp(ind('rsi', { len: 14 }), 'lt', num(40), '1mo'), plain = cmp(ind('rsi', { len: 14 }), 'lt', num(40));
  const a = evalRuleset(newRuleset([low]), w).mask, b = evalRuleset(newRuleset([plain]), w).mask;
  check('a tag at or below the chart timeframe runs on the chart timeframe and is not shown as its own', requiredTfs(newRuleset([low]), '1w').join() === '1w' && a.every((v, i) => v === b[i]) && a.some(Boolean) && condTf(low, '1w') === '1w'
    && describeCond(low, '1w') === 'RSI(14) is below 40' && describeCond(cmp(price('close'), 'gt', num(1), '1w'), '1w') === 'Close is above 1' && describeCond({ kind: 'candle', tf: '1d', pattern: 'any_bull', within: 1 }, '1w') === 'Any bullish candlestick within 1 bar' && describeRuleset(newRuleset([low, plain]), '1mo') === 'RSI(14) is below 40  AND  RSI(14) is below 40', describeCond(low, '1w'));
  check('a tag above the chart timeframe, or with no chart timeframe given, is still shown', condTf(high, '1w') === '1mo' && describeCond(high, '1w') === 'RSI(14) is below 40 · ' + describeCond(high).split(' · ')[1] && describeCond(high).includes(' · ') && describeCond(low).includes(' · ') && describeCond(low, '1h').includes(' · ') && !describeCond(plain, '1w').includes(' · '), describeCond(high, '1w')); }
// ── helpers ──
check('csv quoting', toCsv([['a', 'b,c', 'say "hi"'], [1, null, 2.5]]) === 'a,"b,c","say ""hi"""\n1,,2.5\n');
{ const ok = JSON.stringify({ app: 'meridian', data: { 'meridian.theme': '"dark"', 'other.key': '1', 'meridian.x': '[1,2]' } }); check('workspace file: keeps only its own keys', parseWorkspace(ok).length === 2); let m = ''; try { parseWorkspace('{"app":"x","data":{}}'); } catch (err) { m = err.message; } check('workspace file: rejects strangers', /not a Meridian/.test(m)); m = ''; try { parseWorkspace(JSON.stringify({ app: 'meridian', data: { 'meridian.a': '{bad' } })); } catch (err) { m = err.message; } check('workspace file: rejects damaged items', /damaged/.test(m)); }
// ── stress test: IS/OOS split audit, Monte Carlo resampling, execution cost sensitivity ──
{
  const { res, stats } = simulate(d, new Map(), c);
  const sp = splitAudit(d, res);
  check('splitAudit: IS × OOS compounds to full run (strategy and buy & hold)',
    near((1 + sp.is.netPct / 100) * (1 + sp.oos.netPct / 100), 1 + stats.netPct / 100) &&
    near((1 + sp.is.buyHold / 100) * (1 + sp.oos.buyHold / 100), 1 + stats.buyHold / 100));
  check('splitAudit: trade counts sum and windows abut cleanly',
    sp.is.trades + sp.oos.trades === res.trades.length && sp.is.to + 1 === sp.oos.from &&
    Math.abs((sp.split - sp.from) / (n - sp.from) - 0.7) < 0.002);
  check('splitAudit: efficiency matches OOS CAGR / IS CAGR',
    sp.is.cagr > 0 ? near(sp.efficiency, sp.oos.cagr / sp.is.cagr) : Number.isNaN(sp.efficiency));
  const emptySp = splitAudit(d, runBacktest(d, F, F, {}));
  check('splitAudit: zero-trade run produces clean zeros and NaN efficiency',
    emptySp.is.netPct === 0 && emptySp.oos.netPct === 0 && emptySp.is.trades === 0 && emptySp.oos.trades === 0 && Number.isNaN(emptySp.efficiency));
}
{
  const { res, stats } = simulate(d, new Map(), { ...c, sizePct: 50 });
  const mc1 = monteCarlo(d, res, { trials: 400, seed: 123, sizePct: 50 });
  const mc2 = monteCarlo(d, res, { trials: 400, seed: 123, sizePct: 50 });
  const mc3 = monteCarlo(d, res, { trials: 400, seed: 999, sizePct: 50 });
  check('monteCarlo: deterministic for the same seed', JSON.stringify(mc1) === JSON.stringify(mc2));
  check('monteCarlo: different seed changes draws', mc1.net.p50 !== mc3.net.p50 || mc1.sharpe.p50 !== mc3.sharpe.p50);
  check('monteCarlo: quantile ordering and bounds hold',
    mc1.net.p5 <= mc1.net.p25 && mc1.net.p25 <= mc1.net.p50 && mc1.net.p50 <= mc1.net.p75 && mc1.net.p75 <= mc1.net.p95 &&
    mc1.maxDD.p5 <= mc1.maxDD.p50 && mc1.maxDD.p50 <= mc1.maxDD.p95 && mc1.maxDD.p95 <= 0 &&
    mc1.probLoss >= 0 && mc1.probLoss <= 100);
  const fanOrdered = mc1.fan.steps.every((_, j) => mc1.fan.p5[j] <= mc1.fan.p50[j] + 1e-9 && mc1.fan.p50[j] <= mc1.fan.p95[j] + 1e-9);
  const lastActual = mc1.fan.actual[mc1.fan.actual.length - 1];
  check('monteCarlo: equity fan is ordered and actual terminal equity matches backtest',
    fanOrdered && near(lastActual, res.equity[n - 1], 1e-4), `actual ${lastActual.toFixed(2)} vs ${res.equity[n - 1].toFixed(2)}`);
  check('monteCarlo: block-bootstrap Sharpe matches observed and has ordered 95% CI',
    near(mc1.sharpe.observed, stats.sharpe, 1e-9) &&
    mc1.sharpe.ci95Lo <= mc1.sharpe.p5 && mc1.sharpe.p5 <= mc1.sharpe.p50 && mc1.sharpe.p50 <= mc1.sharpe.p95 && mc1.sharpe.p95 <= mc1.sharpe.ci95Hi &&
    mc1.sharpe.probPositive >= 0 && mc1.sharpe.probPositive <= 100);
  // Regression: drawdowns were measured only at trade closes, so they looked shallower than the
  // report's. Replaying the trades in their real order must give the report's drawdown exactly.
  for (const risk of [{}, { maxBars: 0 }, { stopPct: 3, targetPct: 6, maxBars: 0 }]) {
    const cfg = { ...c, sizePct: 50, ...risk }, run = simulate(d, new Map(), cfg), mc = monteCarlo(d, run.res, { trials: 50, seed: 3, sizePct: 50 });
    check(`monteCarlo: trades in their real order give the report's max drawdown (${Object.keys(risk).join(' + ') || 'time exit'})`,
      run.res.trades.length > 0 && near(mc.maxDD.actual, run.stats.maxDD, 1e-9), `${mc.maxDD.actual} vs ${run.stats.maxDD}`);
  }
  const emptyMc = monteCarlo(d, runBacktest(d, F, F, {}), { trials: 100, seed: 7 });
  check('monteCarlo: zero trades handled without NaN in return/DD',
    emptyMc.trades === 0 && emptyMc.net.p50 === 0 && emptyMc.maxDD.p5 === 0 && emptyMc.probLoss === 0 && Number.isNaN(emptyMc.sharpe.observed));
  // Synthetic constant-return trades verify exact compounding, zero DD, and 0% / 100% loss probability.
  const synthRes = { capital: 10000, from: 0, equity: d.c.map(() => 10000), trades: Array.from({ length: 20 }, () => ({ pnlPct: 2 })) };
  const winMc = monteCarlo(d, synthRes, { trials: 200, seed: 1 });
  const loseMc = monteCarlo(d, { ...synthRes, trades: Array.from({ length: 20 }, () => ({ pnlPct: -2 })) }, { trials: 200, seed: 1 });
  check('monteCarlo: constant +2% / -2% trades give exact 0% / 100% loss probability and zero DD on winners',
    winMc.probLoss === 0 && winMc.maxDD.p5 === 0 && near(winMc.net.p5, winMc.net.p95) &&
    near(winMc.net.p50, (Math.pow(1.02, 20) - 1) * 100) && loseMc.probLoss === 100 && loseMc.net.p95 < 0);
}
{
  const cCost = { ...c, feeBps: 3, slipBps: 2 };
  const cs = costSensitivity(d, new Map(), cCost, { levels: [0, 5, 10, 15, 25, 40, 60], maxBreakevenBps: 200 });
  const mono = cs.rows.every((r, i) => i === 0 || r.netPct <= cs.rows[i - 1].netPct + 1e-9);
  // A round trip of rt bps, split per side 3 : 2 between fee and slippage like the config.
  const at = (rt, cfg = cCost) => simulate(d, new Map(), { ...cfg, feeBps: (rt / 2) * 0.6, slipBps: (rt / 2) * 0.4 }).stats.netPct;
  const s0 = simulate(d, new Map(), { ...cCost, feeBps: 0, slipBps: 0 }).stats;
  check('costSensitivity: net return decreases monotonically with friction and matches simulate()',
    mono && near(cs.rows[0].netPct, s0.netPct) && near(cs.rows[2].netPct, simulate(d, new Map(), cCost).stats.netPct) && near(cs.rows[4].netPct, at(25)) &&
    cs.currentRtBps === 10 && near(cs.feeShare, 0.6) && cCost.feeBps === 3);
  // Regression: friction was all booked as a fee, but slippage moves the entry price and so the
  // stop and target levels; with them set the curve missed the report at the configured cost.
  for (const risk of [{ stopPct: 3, targetPct: 6 }, { trailPct: 4 }]) {
    const cfg = { ...cCost, ...risk, feeBps: 5, slipBps: 10, maxBars: 0 }, sens = costSensitivity(d, new Map(), cfg, { levels: [0, 30] });
    const report = simulate(d, new Map(), cfg).stats.netPct;
    check(`costSensitivity: at the configured cost the curve is the report (${Object.keys(risk).join(' + ')})`, near(sens.rows[1].netPct, report), `${sens.rows[1].netPct} vs ${report}`);
  }
  check('costSensitivity: with no cost configured every level is a fee', costSensitivity(d, new Map(), c, { levels: [0] }).feeShare === 1);
  if (cs.breakevenBps > 0 && Number.isFinite(cs.breakevenBps)) {
    const atBe = at(cs.breakevenBps), belowBe = at(Math.max(0, cs.breakevenBps - 0.5)), aboveBe = at(cs.breakevenBps + 0.5);
    check('costSensitivity: bisected breakeven friction crosses 0% accurately',
      Math.abs(atBe) < 0.1 && belowBe > 0 && aboveBe <= 0, `breakeven ${cs.breakevenBps} bps -> ${atBe.toFixed(3)}%`);
  } else {
    check('costSensitivity: breakeven friction is valid (0 or Infinity)', cs.breakevenBps === 0 || cs.breakevenBps === Infinity);
  }
  const losing = costSensitivity(d, new Map(), { ...cCost, side: 'short', entry: newRuleset([cmp(price('close'), 'gt', num(0))]), exit: newRuleset([]), maxBars: 0 });
  check('costSensitivity: unprofitable strategy at 0 bps has 0 breakeven friction', losing.rows[0].netPct < 0 && losing.breakevenBps === 0);
}
// ── the editable formula box keeps a stored tag that this chart does not use, and says so ──
{ check('the note names the tags a chart does not use', /^W is not above the chart timeframe \(M\): that condition uses/.test(unusedTagNote(parseRuleset('rsi(14) < 40 @1w and close > sma(50)'), '1mo')) && unusedTagNote(parseRuleset('rsi(14) < 40 @1w and close > sma(50)'), '1d') === '' && /^D, 1h is .*\(W\): those conditions use/.test(unusedTagNote(parseRuleset('rsi(14) < 40 @1d and close > sma(50) @1h and close > 1 @1mo and close > 2 @1w'), '1w')) && unusedTagNote(parseRuleset('close > 1'), '1w') === '', unusedTagNote(parseRuleset('rsi(14) < 40 @1w and close > sma(50)'), '1mo'));
  class El { constructor(tag) { this.nodeType = 1; this.tag = tag; this.kids = []; this.style = {}; this.className = ''; this.on = {}; this.attrs = {}; this._t = ''; }
    append(...k) { this.kids.push(...k); } addEventListener(e, f) { (this.on[e] ||= []).push(f); } setAttribute(k, v) { this.attrs[k] = v; }
    get firstChild() { return this.kids[0] || null; }
    // as in a browser: a box typed in tells of its change when it is left, and also when it is taken off the page
    blur() { if (this.typed) { this.typed = false; this.fire('change'); } }
    removeChild(x) { for (const e of x.nodeType === 1 ? [x, ...x.all()] : []) e.blur(); if (!this.kids.includes(x)) throw new Error('no longer a child of this node'); this.kids = this.kids.filter((k) => k !== x); }
    set textContent(v) { this._t = String(v); this.kids = []; } get textContent() { return this._t + this.kids.map((k) => (k.nodeType === 3 ? k.text : k.textContent)).join(''); }
    all(out = []) { for (const k of this.kids) if (k.nodeType === 1) { out.push(k); k.all(out); } return out; }
    one(cls) { return this.all().find((e) => e.className.split(' ').includes(cls)); } fire(e, ev = {}) { for (const f of this.on[e] || []) f({ target: this, preventDefault() {}, ...ev }); } }
  const had = ['document', 'localStorage'].map((k) => [k, globalThis[k]]);
  globalThis.document = { createElement: (t) => new El(t), createTextNode: (s) => ({ nodeType: 3, text: s }), activeElement: null }; globalThis.localStorage = { getItem: () => null, setItem() {} };
  try {
    const rs = parseRuleset('rsi(14) < 40 @1w and close > sma(50)'); let tf = '1mo', calls = 0; const root = ruleBuilder(rs, { baseTf: () => tf, onChange: () => calls++ }), box = () => root.one('rb-formula'), note = () => root.one('rb-err').textContent;
    const shown = box().value, drawn = note();
    box().value = shown.replace('sma(50)', 'sma(60)'); box().typed = true; box().fire('keydown', { key: 'Enter' });
    check('editing the formula box keeps a tag the chart does not use, and the note is there on draw and after the edit', shown === 'rsi(14) < 40 @1w and close > sma(50)' && /^W is not above the chart timeframe \(M\)/.test(drawn) && rs.conds[0].tf === '1w' && rs.conds[1].b.params.len === 60 && box().value === 'rsi(14) < 40 @1w and close > sma(60)' && /^W is not above/.test(note()) && calls === 1, `box "${shown}" note "${drawn}" tf ${rs.conds[0].tf} after "${note()}"`);
    const tfSel = root.one('tfsel'); root.all().find((e) => e.tag === 'select' && e !== tfSel && !e.attrs.title).fire('change', { target: { value: 'all' } });
    const kept = note(), full = box().value; tf = '1d'; root.redraw();
    check('the note survives a change made in the builder, and goes when the chart timeframe makes the tag count', /^W is not above/.test(kept) && full.includes('@1w') && note() === '' && box().value.includes('@1w') && describeRuleset(rs, '1mo') === 'RSI(14) is below 40  AND  Close is above SMA(60)', `"${kept}" "${note()}"`);
    box().value = 'close >'; box().fire('change');
    check('a rule that does not parse still shows its error in the note', note() !== '' && !/not above/.test(note()) && rs.conds.length === 2, note());
  } finally { for (const [k, v] of had) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } } }
done('engine');
