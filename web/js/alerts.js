// Alerts (price level, drawn line, rule set) and paper bots. Checked once a minute while the app is open;
// price and line alerts on a symbol that follows a live market (a coin's exchange, or Hyperliquid) are also checked on every trade.
import { h, add, clear, store, bus, toast, uid, fmtPrice, fmtStamp, fmtPct, lineValue, srcName, idxOfTime, wallNow } from './util.js';
import { getBars, own, tfLabel, TFS, isIntraday } from './data.js';
import { ruleBuilder, evalRuleset, requiredTfs, usesVolume, describeRuleset, newRuleset, cmp, ind, num } from './conditions.js';
import { prepare, simulate } from './sim.js';
import { api } from './api.js';
import { follows, prints, trading, catchUp, roundPx, REGULAR } from './stream.js';
import { feedOf, feedName } from './coins.js';
import { sessionOpen, shortOfClose, officialClose } from './static.js';

let list = store.get('alerts', []), bots = store.get('bots', []), log = store.get('alertlog', []), unseen = store.get('alerts.unseen', 0);
let root = null, timer = null, busy = false, again = false;
const persist = () => { store.set('alerts', list); store.set('bots', bots); store.set('alertlog', log.slice(0, 200)); store.set('alerts.unseen', unseen); bus.emit('alerts'); badge(); if (root) draw(); };
function badge() { const b = typeof document === 'undefined' ? null : document.getElementById('alert-badge'); if (!b) return; b.hidden = !unseen; b.textContent = unseen; }

// What the checks read and how they tell the user; tests put stand-ins here.
export const io = {
  getBars,
  latest: () => undefined, // the newest trade the page has heard of a market (app.js)
  notify(msg) {
    toast(msg, 'ok', 9000);
    try { if (window.Notification && Notification.permission === 'granted') new Notification('Meridian alert', { body: msg }); } catch { /* notifications unavailable */ }
  },
};
// An alert is judged by what a chart of the same bars would show, whatever is on screen.
const read = async (symbol, tf, o = {}) => { const b = await io.getBars(symbol, tf, o); return o.live === false ? b : catchUp(own(b), io.latest); };
// The bars of a very cheap coin whose exchange did not answer have one figure (coins.js, refine): no rule is judged by them.
const exact = (byTf, symbol) => { if ([...byTf.values()].some((b) => b.meta.coarse)) throw new Error(`no exact prices from ${feedName(feedOf(symbol))} just now; checked again in a minute`); };
function fire(msg, symbol, tf) {
  log.unshift({ at: Date.now(), msg, symbol, tf }); unseen++;
  io.notify(msg);
}
export const peek = () => ({ list, bots, log, watch }); // for tests

export const priceLevels = (symbol) => list.filter((a) => a.active && a.kind === 'price' && a.symbol === symbol).map((a) => ({ price: a.price, label: '' }));
export function addPriceAlert(symbol, price) { list.unshift({ id: uid(), kind: 'price', symbol, price: Number(price), active: true, side: null, created: Date.now() }); persist(); tick(); }
// `log`: the panel was on a log scale, where the drawn line is straight in log-price. The alert keeps the
// scale it was made on: switching the panel's scale later moves the line on screen, not the alert.
export function addLineAlert(symbol, tf, d, log = false) { list.unshift({ id: uid(), kind: 'line', symbol, tf, type: d.type, pts: d.pts.map((p) => ({ ...p })), log: !!log && d.type !== 'hline', active: true, side: null, created: Date.now() }); persist(); tick(); }
export function addRuleAlert(symbol, tf, rs, repeat) { list.unshift({ id: uid(), kind: 'rules', symbol, tf, rs: JSON.parse(JSON.stringify(rs)), repeat: !!repeat, active: true, lastT: null, created: Date.now() }); persist(); tick(); }
export function addBot(b) { bots.unshift({ id: uid(), active: true, seen: 0, created: Date.now(), ...b }); persist(); tick(); }

// ── checked on every trade ──
// A price or line alert whose symbol follows a live market (a coin, a future's live estimate, an
// XYZ: chart) need not wait for the minute: `watch` keeps, per alert, the market and ratio its last
// check found, and when it found them. A stock's overnight estimate is left out: trades of a
// perpetual are not prints of the stock. (The minute check is another matter: a price alert reads the
// session's close there, a line alert the bars of the chart it was drawn on, estimates included,
// and says so when it fires on one.)
const STALE_SIDE = 120, waiting = new Map(); // seconds; alert id -> when it began waiting for a quote to take its side from
const seen = new Map(); // rule alert id -> its newest bar at the last check (in memory only: a page opened days later does not tell of old crosses)
const watch = new Map(); // alert id -> { coin, ratio, asof, at }
// Alerts judged by the bars of an intraday chart, estimates and all, hear the stock's own prints too, though no trade is
// held against their level: at night the bars are read without the newest of them (stream.js, applyPrint).
const hears = new Map(); // alert id -> feed
// A watch is only as good as its last check: the ratio and a sloping line's level go stale. Past
// this age (the minute check has failed three times running) trades stop counting.
export const WATCH_MAX_AGE = 200000;
export function watchFor(bars, nowMs = Date.now()) {
  const f = follows(bars);
  // a stock, index or currency in its regular session, on real bars: its own prints, pushed by Yahoo
  if (!f && bars.meta && bars.meta.open && prints(bars)) return { coin: prints(bars), ratio: 1, asof: bars.meta.asof || 0, at: nowMs, regular: true };
  if (!f || f.kind === 'ext') return null; // (a future's stand-in counts only while the future trades: see onTick)
  return { coin: f.coin, ratio: f.ratio, asof: bars.live ? bars.live.asof : (bars.meta && bars.meta.asof) || 0, at: nowMs };
}
// Does a trade say anything about alert `a`? (A pre-market or after-hours print is not the session's price.)
const counts = (a, w, coin, px, atMs, hours) => !(w && w.regular && hours !== REGULAR) && !!(a.active && a.side && w && w.coin === coin && px > 0 && a.level > 0) && atMs / 1000 > w.asof && atMs - w.at <= WATCH_MAX_AGE;
// The side a trade puts the price on when that is a cross of alert `a`'s level, else null.
export function liveCross(a, w, coin, px, atMs, hours) {
  if (!counts(a, w, coin, px, atMs, hours)) return null;
  const side = px * w.ratio >= a.level ? 'above' : 'below';
  return side === a.side ? null : side;
}
// The newest price an alert can be judged by, and when it was the price (s): the bars', one pushed since
// they were read, or the one the alert was last judged by (`a.lastPx` at `a.asof`, kept with it). The
// shared page's bars are as old as its last build, a quarter of an hour or more: held against a side
// that a live quote has set since, they would show a cross that never happened.
const heard = new Map(); // market -> { any, session }: the newest price pushed for it, and the newest of a regular session
function newest(a, bars, w) {
  const lv = bars.live && !(bars.live.kind === 'ext' && !isIntraday(bars.tf)) ? bars.live : null; // (a daily close is the session's, whatever has traded since)
  const b = lv ? (lv.isEst ? Math.max(lv.asof, lv.tick || 0) : lv.print || lv.asof - (lv.anchorAge || 0)) : bars.meta && bars.meta.asof; // (a print is as old as itself, not as the poll that found nothing newer)
  let q = bars.now ? { px: bars.now.price, at: bars.now.at, live: true } : { px: bars.c[bars.c.length - 1], at: b || Date.now() / 1000 }; // (`now`: a price past the end of the bars, drawn beside them)
  if (!lv && !bars.now && b && isClose(a.symbol, b) && !(prints(bars) && isIntraday(bars.tf) && a.asof > b)) return { px: officialClose(bars), at: b }; // the close itself: no estimate made around it is news
  const coin = w ? w.coin : prints(bars), h = coin && heard.get(coin), l = h && (w && !w.regular ? h.any : h.session);
  if (l && l.at > q.at && trading(a.symbol, l.at * 1000)) q = { px: l.px * (w ? w.ratio : 1), at: l.at, live: true };
  return a.asof > q.at && a.lastPx > 0 ? { px: a.lastPx, at: a.asof, live: true } : q;
}
// Did the session that the market is shut after now end at `at` (s)? Not one before it: a copy can be days old.
function isClose(symbol, at, now = Date.now() / 1000) {
  if (sessionOpen(symbol, now, 0) || sessionOpen(symbol, at + 120, 0)) return false;
  for (let u = now - 900; u > at + 120; u -= 900) if (sessionOpen(symbol, u, 0)) return false;
  return true;
}
export function streamCoins() { const out = new Set(); for (const a of list) { const w = a.active && watch.get(a.id); if (w) out.add(w.coin); if (a.active && hears.has(a.id)) out.add(hears.get(a.id)); } return out; }
export function onTick(coin, px, atMs, candle) {
  const l = io.latest(coin);
  if (l && l.sure === false) return; // (a fund's first quote, or one far off after a long silence: the next will tell)
  let changed = false;
  if (coin.startsWith('yh:')) px = roundPx(px); // (Yahoo's prices are 32-bit: 70.10 comes as 70.0999984741)
  const hours = candle ? candle.hours : undefined;
  if (px > 0) { const now = { px, at: atMs / 1000 }, had = heard.get(coin); heard.set(coin, { any: now, session: hours === REGULAR ? now : had && had.session }); }
  for (const a of list) {
    const w = watch.get(a.id);
    if (!w || w.coin !== coin || !trading(a.symbol, atMs)) continue;
    if (a.active && w.level) a.level = w.level(atMs / 1000);
    if (a.active && !a.side && w && w.first && w.coin === coin && px > 0 && a.level > 0 && Date.now() - atMs < STALE_SIDE * 1000 && !(w.regular && hours !== REGULAR)) {
      a.side = px * w.ratio >= a.level ? 'above' : 'below'; a.lastPx = px * w.ratio; a.asof = atMs / 1000; w.first = false; waiting.delete(a.id); changed = true; continue;
    }
    if (!counts(a, w, coin, px, atMs, hours)) continue;
    const side = liveCross(a, w, coin, px, atMs, hours);
    a.lastPx = px * w.ratio; a.asof = atMs / 1000; // (in memory: a trade that changes nothing is not saved)
    if (!side) continue;
    a.active = false; a.firedAt = Date.now(); changed = true;
    fire(`${a.symbol} crossed ${side} ${a.kind === 'line' ? 'your line at ' : ''}${fmtPrice(a.level, a.symbol)} (last ${fmtPrice(a.lastPx, a.symbol)}, live)`, a.symbol, a.tf);
  }
  if (changed) persist();
}

// The drawn line's price at the newest bar, by the chart's own geometry (util.js) and on the scale it was drawn on.
// Where a price came after the newest bar on the same day (`when`, s: the shared page's bars end with its last build) the line is read on
// the bar that will hold it. A line with an end on a bar outside the session goes on from where it stood, bar by bar (`run`): at the open
// those bars leave the chart, and what is left between its ends is a fraction of a bar.
function lineLevel(a, bars, when, check = false) {
  const T = bars.t, n = T.length - 1, w = isIntraday(bars.tf) ? wallNow(bars.meta.tz, when * 1000) : 0, lv = bars.live, at = (i) => lineValue(T, a, i, a.log);
  const i = w > T[n] && Math.floor(w / 86400) === Math.floor(T[n] / 86400) ? Math.max(n, Math.floor(idxOfTime(T, w))) : n;
  if (!a.run && !(lv && lv.kind === 'ext' && lv.from != null && a.pts.length > 1 && a.pts.some((p) => p.t >= lv.from && p.t <= T[n]))) return at(i);
  const r = a.run || { t: T[n], p: at(n), by: a.log ? Math.log(at(n + 1) / at(n)) : at(n + 1) - at(n) }, on = (k) => (a.log ? r.p * Math.exp(k * r.by) : r.p + k * r.by);
  let k = 0; while (k <= n && T[n - k] > r.t) k++; // bars since
  if (check) a.run = { t: T[n], p: on(k), by: r.by };
  return on(k + i - n);
}

export async function tick() {
  if (busy) { again = true; return; } // something was added mid-check: check once more after it
  busy = true;
  let changed = false;
  const listen = (a, b) => { const c = !watch.has(a.id) && isIntraday(b.tf) ? prints(b) : null; if (c === (hears.get(a.id) || null)) return; if (c) hears.set(a.id, c); else hears.delete(a.id); changed = true; };
  try {
    for (const a of list) {
      if (!a.active) continue;
      try {
        if (a.kind === 'price' || a.kind === 'line') {
          // an alert with no side yet (new or re-armed) takes it from a fresh read: a copy up to 50 s
          // old could put the price on the wrong side, and the next trade would then "cross"
          const tf = a.kind === 'line' ? a.tf : '1d', how = { maxAge: a.side ? 50000 : 3000 }, drawn = await read(a.symbol, tf, how);
          // (a stock's session is judged on its own prints. The shared page's projection of it, on a perpetual, only brings the drawn line to the present.)
          const bars = drawn.live && drawn.live.kind === 'fill' && prints(drawn) ? await read(a.symbol, tf, { ...how, live: false }) : drawn;
          if (!a.active || !list.includes(a)) continue; // a trade fired it, or the user paused or deleted it, while the request was out
          const w = watchFor(bars), had = watch.get(a.id); if (w) watch.set(a.id, w); else watch.delete(a.id);
          const ran = a.run && a.run.t, { px, at, live } = newest(a, bars, w), level = a.kind === 'price' ? a.price : lineLevel(a, drawn, at, true), side = px >= level ? 'above' : 'below';
          a.level = level; a.lastPx = px; a.asof = at; if (a.run && a.run.t !== ran) changed = true; if (w && a.kind === 'line') w.level = (t) => lineLevel(a, drawn, t);
          if ((w ? w.coin : null) !== (had ? had.coin : null)) changed = true; // the app follows a different set of markets
          listen(a, drawn);
          const est = bars.live && bars.live.kind === 'ext' && bars.live.isEst ? `, an estimate via ${srcName(bars.live.src)} perp` : '';
          if (a.side && side !== a.side) { fire(`${a.symbol} crossed ${side} ${a.kind === 'line' ? 'your line at ' : ''}${fmtPrice(level, a.symbol)} (last ${fmtPrice(px, a.symbol)}${live ? ', live' : a.kind === 'line' ? est : ''})`, a.symbol, a.tf); a.active = false; a.firedAt = Date.now(); changed = true; }
          else if (!a.side) {
            // bars far behind a market Yahoo pushes (the shared page's are as old as its build) cannot
            // say which side the price is on now: the first fresh quote does, or these bars after 90 s without one.
            // Nor can bars that end before the close of a session just over: the next build does
            const now = Date.now(), asOf = bars.meta.snapshot || bars.stale ? at : Math.max(at, bars.fetched || 0), build = hears.has(a.id) && at <= (bars.meta.snapshot || 0); // (`build`: outside the session, a price nobody has heard anything newer than)
            const stale = ((!!w && w.coin.startsWith('yh:') && sessionOpen(a.symbol, now / 1000, 0)) || build) && now / 1000 - asOf > STALE_SIDE;
            const short = !!(bars.meta.snapshot || bars.stale) && !sessionOpen(a.symbol, now / 1000, 0) && sessionOpen(a.symbol, at, 0) && sessionOpen(a.symbol, at + STALE_SIDE, 0) && shortOfClose(a.symbol, at, now / 1000, (u) => u, bars.meta.snapshot || (bars.stale ? 0 : now / 1000));
            if (stale && !waiting.has(a.id)) waiting.set(a.id, now);
            if (short || (stale && now - waiting.get(a.id) < 90000)) { if (w) w.first = true; }
            else { a.side = side; waiting.delete(a.id); changed = true; if (stale && drawn !== bars) { a.lastPx = drawn.c[drawn.c.length - 1]; a.asof = now / 1000; a.side = a.lastPx >= level ? 'above' : 'below'; } }
          }
        } else {
          const all = async (o) => {
            const m = new Map([[a.tf, await read(a.symbol, a.tf, { maxAge: 50000, ...o })]]);
            for (const tf of requiredTfs(a.rs, a.tf)) if (!m.has(tf)) m.set(tf, await read(a.symbol, tf, { maxAge: 50000, ...o }));
            return m;
          };
          let byTf = await all({});
          // bars a coin's exchange added carry no volume: a rule about volume reads the polled ones only
          if (feedOf(a.symbol) && usesVolume(a.rs, byTf.get(a.tf), byTf)) byTf = await all({ live: false });
          const base = byTf.get(a.tf);
          if (!a.active || !list.includes(a)) continue;
          listen(a, [...byTf.values()].find((b) => isIntraday(b.tf)) || base);
          exact(byTf, a.symbol);
          // (the shared page's bars end with the session before until a build has one of today: nothing to judge yet)
          if ([...byTf.values()].some((b) => isIntraday(b.tf) && b.meta.open && ['EQUITY', 'ETF'].includes(b.meta.type) && b.t[b.t.length - 1] < Math.floor(wallNow(b.meta.tz) / 86400) * 86400)) { a.error = null; continue; }
          const n = base.t.length, { mask } = evalRuleset(a.rs, base, byTf), hit = mask[n - 1], since = seen.get(a.id) || Infinity;
          let i = n - 1; while (!mask[i] && i > 0 && base.t[i - 1] >= since) i--; // bars that have closed, or come with a build, since the last check
          seen.set(a.id, base.t[n - 1]);
          a.state = hit;
          if (mask[i] && a.lastT !== base.t[i]) { a.lastT = base.t[i]; fire(`${a.symbol} ${tfLabel(a.tf)}: ${describeRuleset(a.rs, a.tf)}`, a.symbol, a.tf); if (!a.repeat) { a.active = false; a.firedAt = Date.now(); } changed = true; }
        }
        a.error = null;
      } catch (e) { a.error = e.message; if (watch.delete(a.id)) changed = true; } // no check, no watch: trades are not judged on an old ratio and level
    }
    for (const b of bots) {
      if (!b.active) continue;
      try {
        const { base, byTf } = await prepare(b.symbol, b.cfg, feedOf(b.symbol) ? b.deployedT : undefined);
        exact(byTf, b.symbol);
        let from = base.t.findIndex((t) => t >= b.deployedT); if (from < 0) from = base.t.length - 1;
        const { res, stats } = simulate(base, byTf, b.cfg, { maskBefore: b.deployedT, from });
        const events = res.trades.length * 2 - (res.position ? 1 : 0);
        if (events > (b.seen || 0)) {
          const t = res.trades[res.trades.length - 1];
          fire(t.open ? `Bot “${b.name}”: entered ${t.side} ${b.symbol} at ${fmtPrice(t.entryP, b.symbol)}` : `Bot “${b.name}”: exited ${b.symbol} at ${fmtPrice(t.exitP, b.symbol)} (${fmtPct(t.pnlPct)}, ${t.reason})`, b.symbol, b.tf);
          b.seen = events;
        }
        b.last = { trades: res.trades.map((t) => ({ side: t.side, entryT: t.entryT, entryP: t.entryP, exitT: t.exitT, exitP: t.exitP, pnlPct: t.pnlPct, reason: t.reason, open: t.open })), netPct: stats.netPct, checked: Date.now(), lastBar: base.t[base.t.length - 1] };
        b.error = null; changed = true;
      } catch (e) { b.error = e.message; }
    }
  } finally { busy = false; }
  if (changed) persist(); else if (root) draw();
  if (again) { again = false; tick(); }
}
export function start() { badge(); if (timer) return; timer = setInterval(() => { if (list.some((a) => a.active) || bots.some((b) => b.active)) tick(); }, 60000); setTimeout(tick, 2500); }

// ───────────────────────── view ─────────────────────────
const form = { symbol: '', kind: 'price', price: '', tf: '1d', repeat: false, rs: newRuleset([cmp(ind('rsi', { len: 14 }), 'xup', num(30))]) };
let formEl = null, listEl = null;

export function mount(el) {
  root = el; form.symbol = api.activeSymbol();
  formEl = h('div', { class: 'col cfg' }); listEl = h('div', { class: 'col res' });
  el.append(h('div', { class: 'cols' }, formEl, listEl));
  bus.on('view', (v) => { if (v === 'alerts') { unseen = 0; store.set('alerts.unseen', 0); badge(); draw(); } });
  unseen = 0; store.set('alerts.unseen', 0); badge();
  drawForm(); draw();
}
function drawForm() {
  clear(formEl);
  const notif = window.Notification ? Notification.permission : 'unsupported';
  add(formEl, h('h2', null, 'Alerts & Bots'), h('p', { class: 'hint' }, 'Alerts and paper bots are checked once a minute while this app is open in a browser tab; a price or line alert on a symbol with a live market (most coins, a future with a live estimate, an XYZ: market) is checked on every trade. Right-click a chart to alert on a price or on a line you drew.'),
    h('h4', null, 'New alert'),
    h('div', { class: 'row' },
      h('label', { class: 'field' }, 'Symbol', h('input', { type: 'text', value: form.symbol, style: { width: '96px', textTransform: 'uppercase' }, onchange: (e) => (form.symbol = e.target.value.trim().toUpperCase()) })),
      h('label', { class: 'field' }, 'Type', h('select', { onchange: (e) => { form.kind = e.target.value; drawForm(); } }, h('option', { value: 'price', selected: form.kind === 'price' }, 'Price crosses a level'), h('option', { value: 'rules', selected: form.kind === 'rules' }, 'Multi-factor rule set'))),
      form.kind === 'price' ? h('label', { class: 'field' }, 'Level', h('input', { type: 'number', step: 'any', value: form.price, style: { width: '100px' }, onchange: (e) => (form.price = e.target.value) })) : null,
      form.kind === 'rules' ? h('label', { class: 'field' }, 'Timeframe', h('select', { onchange: (e) => { form.tf = e.target.value; drawForm(); } }, TFS.map((t) => h('option', { value: t.id, selected: form.tf === t.id }, t.label)))) : null,
      form.kind === 'rules' ? h('label', { title: 'Fire again each time a new bar meets the rules' }, h('input', { type: 'checkbox', checked: form.repeat, onchange: (e) => (form.repeat = e.target.checked) }), 'Repeat') : null),
    form.kind === 'rules' ? ruleBuilder(form.rs, { title: 'Alert when', baseTf: () => form.tf }) : null,
    h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => {
      if (!form.symbol) return toast('Enter a symbol.', 'err');
      if (form.kind === 'price') { if (!(Number(form.price) > 0)) return toast('Enter a price level.', 'err'); addPriceAlert(form.symbol, Number(form.price)); }
      else { if (!form.rs.conds.length) return toast('Add at least one condition.', 'err'); addRuleAlert(form.symbol, form.tf, form.rs, form.repeat); }
      toast('Alert created.', 'ok');
    } }, 'Create alert')),
    h('h4', null, 'Desktop notifications'),
    notif === 'granted' ? h('p', { class: 'hint' }, 'Enabled. Alerts also appear in the log on the right.') :
      notif === 'unsupported' ? h('p', { class: 'hint' }, 'This browser does not support notifications; alerts appear in the app only.') :
        h('div', { class: 'row' }, h('button', { onclick: async () => { try { await Notification.requestPermission(); } catch { /* denied */ } drawForm(); } }, 'Enable desktop notifications'), h('span', { class: 'hint', style: { margin: 0 } }, notif === 'denied' ? 'Blocked in browser settings.' : '')),
    h('h4', null, 'Paper bots'), h('p', { class: 'hint' }, 'A bot is a tested strategy tracked forward from the moment you deploy it, with simulated fills at the next bar’s open. No orders are sent anywhere. Deploy one from the Strategy Tester.'));
}
function describe(a) {
  if (a.kind === 'price') return `Price crosses ${fmtPrice(a.price, a.symbol)}`;
  if (a.kind === 'line') return `Price crosses drawn ${a.type === 'hline' ? 'level' : 'line'} (${tfLabel(a.tf)}${a.log ? ', log scale' : ''})${a.level ? ' · now at ' + fmtPrice(a.level, a.symbol) : ''}`;
  return `${tfLabel(a.tf)} · ${describeRuleset(a.rs, a.tf)}${a.repeat ? ' · repeating' : ''}`;
}
function draw() {
  if (!listEl) return;
  clear(listEl);
  listEl.append(h('div', { class: 'row' }, h('h2', null, 'Active alerts'), h('span', { class: 'spacer' }), h('button', { onclick: () => tick() }, 'Check now')));
  if (!list.length) listEl.append(h('div', { class: 'hint' }, 'No alerts yet.'));
  for (const a of list) listEl.append(h('div', { class: 'list-item' },
    h('span', { class: 'pill ' + (a.active ? 'on' : a.firedAt ? 'hit' : '') }, a.active ? 'active' : a.firedAt ? 'triggered' : 'paused'),
    h('div', { class: 't' }, h('b', null, a.symbol), ' ', describe(a), h('small', null, a.error ? 'Error: ' + a.error : a.kind === 'rules' ? (a.state ? 'Rules are met on the latest bar' : 'Rules not met yet') : a.lastPx ? `Last ${fmtPrice(a.lastPx, a.symbol)} · waiting for a cross from ${a.side || '…'}${a.active && watch.has(a.id) ? ' · checked on every trade' : ''}` : 'Waiting for first check')),
    h('button', { onclick: () => api.openChart(a.symbol, a.tf) }, 'Chart'),
    h('button', { onclick: () => { a.active = !a.active; if (a.active) { a.side = null; a.lastT = null; seen.delete(a.id); a.firedAt = null; } persist(); if (a.active) tick(); } }, a.active ? 'Pause' : 'Re-arm'),
    h('button', { class: 'icon-btn', title: 'Delete', onclick: () => { list = list.filter((x) => x !== a); persist(); } }, '✕')));
  listEl.append(h('h2', { style: { marginTop: '18px' } }, 'Paper bots'));
  if (!bots.length) listEl.append(h('div', { class: 'hint' }, 'No bots deployed.'));
  for (const b of bots) {
    const L = b.last, intr = isIntraday(b.tf), open = L && L.trades.find((t) => t.open);
    listEl.append(h('div', { class: 'list-item' },
      h('span', { class: 'pill ' + (b.active ? 'on' : '') }, b.active ? 'running' : 'stopped'),
      h('div', { class: 't' }, h('b', null, b.name),
        h('small', null, b.error ? 'Error: ' + b.error : !L ? 'Waiting for first check' : `Since ${fmtStamp(b.deployedT, intr)} · ${L.trades.length} trade${L.trades.length === 1 ? '' : 's'} · net ${fmtPct(L.netPct)} · ${open ? `in a ${open.side} from ${fmtPrice(open.entryP, b.symbol)}` : 'flat'}`),
        h('small', null, `Enter: ${describeRuleset(b.cfg.entry, b.tf)} · Exit: ${describeRuleset(b.cfg.exit, b.tf)}`)),
      h('button', { onclick: () => (L && L.trades.length ? api.showTrades(b.symbol, b.tf, L.trades) : api.openChart(b.symbol, b.tf)) }, 'Chart'),
      h('button', { onclick: () => { b.active = !b.active; persist(); } }, b.active ? 'Stop' : 'Resume'),
      h('button', { class: 'icon-btn', title: 'Delete', onclick: () => { bots = bots.filter((x) => x !== b); persist(); } }, '✕')));
  }
  listEl.append(h('div', { class: 'row', style: { marginTop: '18px' } }, h('h2', null, 'Log'), h('span', { class: 'spacer' }), log.length ? h('button', { class: 'ghost', onclick: () => { log = []; persist(); } }, 'Clear') : null));
  if (!log.length) listEl.append(h('div', { class: 'hint' }, 'Nothing has triggered yet.'));
  for (const e of log.slice(0, 100)) listEl.append(h('div', { class: 'list-item', style: { cursor: 'pointer' }, onclick: () => api.openChart(e.symbol, e.tf) }, h('span', { class: 'muted' }, new Date(e.at).toLocaleString()), h('div', { class: 't' }, e.msg)));
}
