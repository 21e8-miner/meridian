// Small DOM + formatting helpers shared by every view.

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'disabled') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

// Like el.append, but skips null/false so callers can write `cond ? node : null`.
export const add = (el, ...kids) => { for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k))); return el; };
export const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };
// el.append(...) for a list that may hold nothing-to-show entries: DOM append would write a null as
// the text "null" (h() already skips them for its children).
export function appendAll(el, ...kids) { el.append(...kids.flat(Infinity).filter((k) => k != null && k !== false)); return el; }
// Makes element `a` look like `b` without replacing what is already there: what the pointer is on, a
// click half made and the scroll position survive an update. Listeners belong on a parent that stays.
export function morph(a, b) {
  if (a.nodeType === 3) { if (a.data !== b.data) a.data = b.data; return; }
  for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
  const old = [...a.childNodes], now = [...b.childNodes];
  now.forEach((n, i) => { const o = old[i]; if (!o) a.append(n); else if (o.nodeName !== n.nodeName) o.replaceWith(n); else morph(o, n); });
  for (const o of old.slice(now.length)) o.remove();
}
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const uid = () => Math.random().toString(36).slice(2, 10);
export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// How many decimals a price is written with, by how finely its own market quotes it: a stock or an index two (four
// under a dollar, six under a cent), a future as many as its contract's tick has, a currency pair four (three from 100
// up, two from 1,000), a coin, an XYZ: or a LIGHTER: market about four figures. Never more than the bars keep (_round in server.py).
const TICK = { NG: 3, QG: 3, SI: 3, SIL: 3, HG: 4, MHG: 4, HO: 4, RB: 4, HE: 3, LE: 3, GF: 3, ZT: 3, ZF: 3, ZN: 3, TN: 3, ZB: 3, UB: 3,
  '6A': 5, '6B': 4, '6C': 5, '6E': 5, '6J': 7, '6M': 5, '6N': 5, '6S': 5 };
export function priceDigits(symbol, p) {
  const s = String(symbol || ''), a = Math.abs(p) || 0, whole = a >= 1 || !a;
  const plain = whole ? 2 : a >= 0.01 ? 4 : 6, four = whole ? 4 : Math.min(8, 3 - Math.floor(Math.log10(a)));
  if (s.endsWith('=F')) return Math.max(plain, Math.min(TICK[s.slice(0, -2)] || 2, a >= 100 ? 3 : whole ? 4 : 8));
  if (s.endsWith('=X')) return a >= 1000 ? 2 : a >= 100 ? 3 : four;
  if (s.endsWith('-USD')) return a >= 10 ? 2 : four;
  if (s.startsWith('XYZ:') || s.startsWith('LIGHTER:')) return a >= 100 ? 2 : a >= 10 ? 3 : four;
  return /^\^(TNX|TYX|FVX|IRX)$/.test(s) ? 3 : plain;
}
// `by`: the symbol whose price this is, or the number of decimals (a change is written like the price it is a change of).
export function fmtPrice(p, by) {
  if (p == null || p !== p) return '–';
  const d = typeof by === 'number' ? by : priceDigits(by, p);
  return p.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}
// Decimals for an indicator's values of up to that size: two, and more where two would leave nothing of them (the
// MACD of a currency).
export const valueDigits = (v) => { const a = Math.abs(v); return a > 0 && a < 1 ? Math.min(12, 2 - Math.floor(Math.log10(a))) : 2; };
// The clock on the wall in a time zone at that moment, written as seconds like the bars' own times.
export function wallNow(tz, ms = Date.now()) { try { return Date.parse(new Date(ms).toLocaleString('en-US', { timeZone: tz || 'America/New_York' }) + ' UTC') / 1000; } catch { return ms / 1000; } }
// The name shown for the market or fund an estimate moves with: 'xyz:XYZ100' -> 'XYZ100', 'yh:IWM' -> 'IWM', 'BTC' -> 'BTC'.
export const srcName = (src) => String(src || '').split(':').pop();
// The browser tab's title for a chart: its symbol and newest price, so a tab in the background can be
// read at a glance. Outside regular hours a stock shows its extended price, '≈' when that is an estimate.
export function tabTitle(b) {
  const n = b && b.c ? b.c.length : 0;
  if (!n) return 'Meridian';
  const lv = b.live && b.live.kind === 'ext' && b.live.price > 0 ? b.live : b.now ? { price: b.now.price, isEst: b.now.est } : null;
  return `${b.symbol} ${lv && lv.isEst ? '≈' : ''}${fmtPrice(lv ? lv.price : b.c[n - 1], b.symbol)} · Meridian`;
}
// ── a series' bar axis ──
// Drawings are saved by time and placed by bar index. Between two bars a time sits in proportion.
// Outside the loaded bars there is nothing to count, so time turns into bars at the series' own
// average rate, nights, weekends and holidays included: a line anchored before an intraday chart's
// history then slopes as it does on the daily chart, as near as an average allows (the bar step
// would count every night as bars). Right of the newest bar the rest of its own session is still
// counted at the bar step (11:00 is twelve 5-minute bars after 10:00, and a point drawn there must be
// on that bar when it arrives); only past the session's end does the average take over. The chart
// and the alerts both read these, so an alert watches the line that is drawn. idxOfTime and
// timeOfIdx are exact inverses.
// The close bar `i` is measured against: the one before it, except on the day a continuous future changes
// contract, when it is the new contract's own (meta.prev, from server.py: own_close; a daily close, so
// weekly and monthly bars do not use it). `b` can be the row of the Markets view as well ({ t, c, prev }).
export function prevClose(b, i = b.t.length - 1) { const p = b.tf && b.tf !== '1d' ? null : b.prev || (b.meta && b.meta.prev); return p && p.t === b.t[i] ? p.c : i > 0 ? b.c[i - 1] : NaN; }
export function barSpan(T) { const n = T.length; return n > 1 && T[n - 1] > T[0] ? (T[n - 1] - T[0]) / (n - 1) : 86400; }
// The axis right of the newest bar: `k` bars at `step` (what is left of the session), then `span` a bar.
// The step is the median recent gap; a session is a run of bars with no gap of 3 steps or more, and
// the longest recent one says how long the newest has to run (a week of daily bars is a session too).
// A market that never closes has no such gap: k is 0 and span equals step.
const axisMemo = new WeakMap();
function axisAhead(T) {
  const n = T.length; let m = axisMemo.get(T);
  if (m && m.n === n && m.first === T[0] && m.last === T[n - 1]) return m;
  const span = barSpan(T), lo = Math.max(1, n - 3000), g = [];
  for (let i = lo; i < n; i++) g.push(T[i] - T[i - 1]);
  g.sort((a, b) => a - b);
  let step = g.length ? g[g.length >> 1] : span, k = 0;
  if (!(step > 0)) step = span;
  if (step < span) {
    let start = lo - 1, longest = 0;
    for (let i = lo; i < n; i++) if (T[i] - T[i - 1] > 2.5 * step) { longest = Math.max(longest, T[i - 1] - T[start]); start = i; }
    k = Math.max(0, (longest - (T[n - 1] - T[start])) / step);
  }
  m = { n, first: T[0], last: T[n - 1], step, span, k };
  axisMemo.set(T, m);
  return m;
}
export function idxOfTime(T, t) {
  const n = T.length;
  if (t <= T[0]) return (t - T[0]) / barSpan(T);
  if (t >= T[n - 1]) { const a = axisAhead(T), d = t - T[n - 1]; return n - 1 + (d <= a.k * a.step ? d / a.step : a.k + (d - a.k * a.step) / a.span); }
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (T[m] <= t) lo = m; else hi = m; }
  return lo + (t - T[lo]) / (T[hi] - T[lo]);
}
export function timeOfIdx(T, i) {
  const n = T.length;
  if (i <= 0) return T[0] + i * barSpan(T);
  if (i >= n - 1) { const a = axisAhead(T), j = i - (n - 1); return T[n - 1] + (j <= a.k ? j * a.step : a.k * a.step + (j - a.k) * a.span); }
  const f = Math.floor(i);
  return T[f] + (i - f) * (T[f + 1] - T[f]);
}
// Price of a drawn line (hline, trend, ray: `pts` by time) at bar index i. On a log chart the line is
// straight in log-price, so that is where it is read.
export function lineValue(T, d, i, log = false) {
  const a = d.pts[0], b = d.pts[1];
  if (d.type === 'hline' || !b) return a.p;
  const i1 = idxOfTime(T, a.t), i2 = idxOfTime(T, b.t), f = i2 === i1 ? 0 : (i - i1) / (i2 - i1);
  return log && a.p > 0 && b.p > 0 ? Math.exp(Math.log(a.p) + (Math.log(b.p) - Math.log(a.p)) * f) : a.p + (b.p - a.p) * f;
}
export function fmtNum(x, d = 2) {
  if (x == null || x !== x) return '–';
  return x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}
export function fmtVol(v) {
  if (v == null || v !== v) return '–';
  const a = Math.abs(v);
  if (a >= 1e12) return (v / 1e12).toFixed(2) + 'T';
  if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return (v / 1e3).toFixed(1) + 'K';
  return String(Math.round(v));
}
export function fmtPct(x, d = 2) {
  if (x == null || x !== x) return '–';
  return (x > 0 ? '+' : '') + x.toFixed(d) + '%';
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n) => (n < 10 ? '0' : '') + n;
// Bar times are exchange wall-clock seconds encoded as UTC, so UTC getters give local time.
export function fmtDate(t) { const d = new Date(t * 1000); return `${MON[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`; }
export function fmtTime(t) { const d = new Date(t * 1000); return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`; }
export function fmtStamp(t, intraday) { return intraday ? `${fmtDate(t)} ${fmtTime(t)}` : fmtDate(t); }
export function fmtIso(t) { const d = new Date(t * 1000); return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`; }
export function fmtIsoTime(t) { const d = new Date(t * 1000); return `${fmtIso(t)} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`; }
export { MON };

// Offer text as a file download (CSV exports, workspace backup).
export function downloadText(name, text, mime = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type: mime })), a = document.createElement('a');
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
// Validate a workspace backup and return its [key, value] pairs. Throws with a reason if it is not one.
export function parseWorkspace(text, prefix = 'meridian.') {
  const j = JSON.parse(text);
  if (!j || j.app !== 'meridian' || typeof j.data !== 'object' || !j.data) throw new Error('not a Meridian workspace file');
  const entries = Object.entries(j.data).filter(([k, v]) => k.startsWith(prefix) && typeof v === 'string');
  for (const [k, v] of entries) { try { JSON.parse(v); } catch { throw new Error(`item “${k}” is damaged`); } }
  if (!entries.length) throw new Error('the file holds no saved items');
  return entries;
}
export function toCsv(rows) { return rows.map((r) => r.map((v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(',')).join('\n') + '\n'; }

const NS = 'meridian.';
export const store = {
  get(k, d) { try { const v = localStorage.getItem(NS + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(NS + k, JSON.stringify(v)); } catch { /* storage full or blocked */ } },
};

const listeners = new Map();
export const bus = {
  on(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev).add(fn); return () => listeners.get(ev).delete(fn); },
  emit(ev, data) { for (const fn of listeners.get(ev) || []) { try { fn(data); } catch (e) { console.error(e); } } },
};

export function toast(msg, kind = 'info', ms = 5000) {
  let box = document.getElementById('toasts');
  if (!box) { box = h('div', { id: 'toasts' }); document.body.append(box); }
  const el = h('div', { class: 'toast ' + kind }, msg);
  box.append(el);
  setTimeout(() => el.remove(), ms);
}

// Modal dialog. Returns { el, close }.
export function modal(title, body, { wide = false, onClose } = {}) {
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); if (onClose) onClose(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const back = h('div', { class: 'modal-back', onmousedown: (e) => { if (e.target === back) close(); } },
    h('div', { class: 'modal' + (wide ? ' wide' : '') },
      h('div', { class: 'modal-head' }, h('h3', null, title), h('button', { class: 'icon-btn', onclick: close, title: 'Close' }, '✕')),
      h('div', { class: 'modal-body' }, body)));
  document.body.append(back);
  document.addEventListener('keydown', onKey);
  return { el: back, close };
}

export function menu(x, y, items) {
  document.querySelectorAll('.ctx-menu').forEach((m) => m.remove());
  const el = h('div', { class: 'ctx-menu' }, items.filter(Boolean).map((it) => it === '-' ? h('div', { class: 'sep' }) :
    h('button', { onclick: () => { el.remove(); it.fn(); } }, it.label)));
  document.body.append(el);
  const r = el.getBoundingClientRect();
  el.style.left = Math.min(x, innerWidth - r.width - 8) + 'px';
  el.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px'; // (one taller than the window scrolls: app.css)
  const off = (e) => { if (!el.contains(e.target)) { el.remove(); document.removeEventListener('mousedown', off, true); } };
  setTimeout(() => document.addEventListener('mousedown', off, true), 0);
  return el;
}

// Draws a simple line chart on a canvas: series = [{values, color, fill?}], shared x.
export function lineChart(canvas, series, { yFmt = (v) => fmtNum(v, 0), xLabels = null, zero = false, height = 220 } = {}) {
  const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth || 600, hh = height;
  canvas.width = w * dpr; canvas.height = hh * dpr; canvas.style.height = hh + 'px';
  const g = canvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, hh);
  const cs = getComputedStyle(document.documentElement), muted = cs.getPropertyValue('--muted').trim(), grid = cs.getPropertyValue('--line').trim();
  let lo = Infinity, hi = -Infinity, n = 0;
  for (const s of series) { n = Math.max(n, s.values.length); for (const v of s.values) if (v === v) { if (v < lo) lo = v; if (v > hi) hi = v; } }
  if (!(hi > lo)) { hi = lo + 1; lo -= 1; }
  if (zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  const pad = (hi - lo) * 0.06; if (!(zero && lo === 0)) lo -= pad; if (!(zero && hi === 0)) hi += pad;
  const L = 8, R = 64, T = 8, B = 20, pw = w - L - R, ph = hh - T - B;
  const X = (i) => L + (n <= 1 ? 0 : (i / (n - 1)) * pw), Y = (v) => T + (1 - (v - lo) / (hi - lo)) * ph;
  g.font = '11px system-ui, sans-serif'; g.textBaseline = 'middle'; g.fillStyle = muted; g.strokeStyle = grid; g.lineWidth = 1;
  for (let k = 0; k <= 4; k++) {
    const v = lo + ((hi - lo) * k) / 4, y = Math.round(Y(v)) + 0.5;
    g.beginPath(); g.moveTo(L, y); g.lineTo(L + pw, y); g.stroke();
    g.fillText(yFmt(v), L + pw + 6, y);
  }
  if (xLabels) {
    g.textBaseline = 'alphabetic';
    const step = Math.max(1, Math.floor(n / 6));
    for (let i = 0; i < n; i += step) g.fillText(xLabels(i), Math.min(X(i), L + pw - 40), hh - 5);
  }
  for (const s of series) {
    g.beginPath(); let started = false;
    for (let i = 0; i < s.values.length; i++) { const v = s.values[i]; if (v !== v) continue; if (!started) { g.moveTo(X(i), Y(v)); started = true; } else g.lineTo(X(i), Y(v)); }
    g.strokeStyle = s.color; g.lineWidth = s.width || 1.5; g.stroke();
    if (s.fill && started) { g.lineTo(X(s.values.length - 1), Y(zero ? 0 : lo)); g.lineTo(X(0), Y(zero ? 0 : lo)); g.closePath(); g.globalAlpha = 0.12; g.fillStyle = s.color; g.fill(); g.globalAlpha = 1; }
  }
}
