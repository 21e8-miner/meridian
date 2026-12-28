// Glue between rules and the backtest engine: load the timeframes a strategy needs, then simulate.
import { getBars, isIntraday } from './data.js';
import { evalRuleset, requiredTfs } from './conditions.js';
import { runBacktest, summarize } from './engine.js';
import { fmtStamp } from './util.js';

// c.adjusted !== false: test on total-return prices (dividends reinvested) where the data has them.
// since: when a paper bot was deployed; a very cheap coin's bars have to be exact from then on (coins.js, refine).
export async function prepare(symbol, c, since) {
  const opt = { adjusted: c.adjusted !== false, live: false, since }; // exchange bars only: no estimates in a backtest
  const base = await getBars(symbol, c.tf, opt), byTf = new Map([[c.tf, base]]);
  for (const tf of new Set([...requiredTfs(c.entry, c.tf), ...requiredTfs(c.exit, c.tf)])) if (!byTf.has(tf)) byTf.set(tf, await getBars(symbol, tf, opt));
  return { base, byTf };
}
// What the reader of a result from bar `from` on has to know of its prices, or '' (a very cheap coin: coins.js, refine).
export function priceNote(base, from) {
  const { exact, coarse } = base.meta;
  if (coarse) return 'The exact prices of this coin could not be read just now. The ones used here have one or two figures: do not rely on this result.';
  return base.t[from] < exact ? `Before ${fmtStamp(exact, isIntraday(base.tf))} the prices of this coin have one or two figures: do not rely on results from before then.` : '';
}
export function simulate(base, byTf, c, extra = {}) {
  const n = base.t.length;
  let from = 0;
  if (Number(c.years) > 0) { const cut = base.t[n - 1] - Number(c.years) * 31557600; while (from < n - 1 && base.t[from] < cut) from++; }
  const entry = evalRuleset(c.entry, base, byTf).mask, exit = evalRuleset(c.exit, base, byTf).mask;
  if (extra.maskBefore != null) for (let i = 0; i < n; i++) if (base.t[i] <= extra.maskBefore) entry[i] = false;
  const res = runBacktest(base, entry, exit, engineOpts(c, extra.from != null ? extra.from : from));
  return { res, stats: summarize(base, res), entry, exit };
}
// The engine settings a strategy config stands for (one place, so every rerun matches the report).
export function engineOpts(c, from) {
  return { side: c.side, stopPct: +c.stopPct || 0, targetPct: +c.targetPct || 0, trailPct: +c.trailPct || 0, maxBars: +c.maxBars || 0, feeBps: +c.feeBps || 0, slipBps: +c.slipBps || 0, capital: +c.capital || 10000, sizePct: +c.sizePct || 100, from };
}
