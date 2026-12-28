// A stand-in page for tests that open a view (tests/view.mjs): a small DOM, a clock that moves only when a
// test moves it, sockets that behave like the feeds', and a published site. What a view does (mount, load,
// follow, repaint) is the real code. It takes over the globals, so: one page a process, imported first.
import { pricing } from './fixture.mjs';
const real = { setImmediate: globalThis.setImmediate, setTimeout: globalThis.setTimeout };

// ── elements: only what the views use ──
class Item {
  constructor(type, name) { this.nodeType = type; this.nodeName = name; this.up = null; }
  remove() { if (this.up) this.up.removeChild(this); }
  replaceWith(o) { const p = this.up, i = p.childNodes.indexOf(this); o.remove(); p.childNodes.splice(i, 1, o); o.up = p; this.up = null; }
}
class Text extends Item { constructor(s) { super(3, '#text'); this.data = String(s); } get textContent() { return this.data; } set textContent(v) { this.data = String(v); } }
class Element extends Item {
  constructor(tag) { super(1, tag.toUpperCase()); Object.assign(this, { localName: tag, childNodes: [], attrs: new Map(), style: {}, dataset: {}, on: new Map(), hidden: false }); }
  get className() { return this.attrs.get('class') ?? ''; } set className(v) { this.attrs.set('class', String(v)); }
  get attributes() { return [...this.attrs].map(([name, value]) => ({ name, value })); }
  getAttribute(k) { return this.attrs.get(k) ?? null; } hasAttribute(k) { return this.attrs.has(k); } removeAttribute(k) { this.attrs.delete(k); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v); }
  append(...xs) { for (const x of xs) { const n = x.nodeType ? x : new Text(x); n.remove(); this.childNodes.push(n); n.up = this; } }
  removeChild(c) { this.childNodes.splice(this.childNodes.indexOf(c), 1); c.up = null; return c; }
  get firstChild() { return this.childNodes[0] ?? null; } get lastChild() { return this.childNodes.at(-1) ?? null; }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { for (const c of [...this.childNodes]) c.remove(); if (v !== '') this.append(String(v)); }
  addEventListener(k, f) { this.on.set(k, [...(this.on.get(k) || []), f]); }
  fire(k, e = {}) { for (const f of this.on.get(k) || []) f(e); }
  is(sel) { return sel.startsWith('.') ? this.className.split(/\s+/).includes(sel.slice(1)) : this.localName === sel; }
  querySelectorAll(sel) { return this.childNodes.flatMap((c) => (c.nodeType === 1 ? [...(c.is(sel) ? [c] : []), ...c.querySelectorAll(sel)] : [])); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  closest(sel) { return this.is(sel) ? this : this.up ? this.up.closest(sel) : null; }
  matches() { return false; } // (nothing is under the pointer)
  getBoundingClientRect() { return { left: 0, top: 0, right: 1000, bottom: 600, width: 1000, height: 600 }; }
  get clientWidth() { return 1000; } get clientHeight() { return 600; } get offsetWidth() { return 180; } get offsetHeight() { return 80; }
  get offsetParent() { return this; } // (the view is on screen)
}
const heard = new Map(), kept = new Map();
globalThis.document = {
  hidden: false, documentElement: new Element('html'), body: new Element('body'), createElement: (t) => new Element(t), createTextNode: (s) => new Text(s), getElementById: () => null, querySelectorAll: () => [],
  addEventListener: (k, f) => { heard.set(k, [...(heard.get(k) || []), f]); }, removeEventListener() {},
};
globalThis.window = globalThis; globalThis.addEventListener = () => {}; globalThis.getComputedStyle = () => ({ getPropertyValue: () => '#123456' });
globalThis.localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, String(v)); }, removeItem: (k) => { kept.delete(k); } };

// ── the clock ──
let ms = 0, ids = 0; const due = new Map();
Date.now = () => ms;
const timer = (every) => (f, d = 0) => { due.set(++ids, { t: ms + Math.max(0, d), f, every: every ? d : 0, n: ids }); return ids; };
globalThis.setTimeout = timer(false); globalThis.setInterval = timer(true);
globalThis.clearTimeout = globalThis.clearInterval = (id) => { due.delete(id); };
const turns = async (k) => { while (k-- > 0) await new Promise((go) => real.setImmediate(go)); };
export const now = () => ms / 1000, startAt = (s) => { ms = s * 1000; };
// Everything due in the next `s` seconds happens, in order.
export async function later(s) {
  for (const end = ms + s * 1000; ;) {
    const [id, x] = [...due].filter(([, y]) => y.t <= end).sort(([, a], [, b]) => a.t - b.t || a.n - b.n)[0] || [];
    if (!x) { ms = end; return turns(6); }
    ms = Math.max(ms, x.t); if (x.every) x.t = ms + x.every; else due.delete(id);
    x.f(); await turns(2);
  }
}

// ── the feeds ──
export const sockets = [];
globalThis.WebSocket = class {
  constructor(url) { this.url = url; this.readyState = 0; this.on = new Set(); sockets.push(this); setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen(); } }, 30); }
  send(raw) { const m = JSON.parse(raw); for (const s of m.subscribe || []) this.on.add(s); for (const s of m.unsubscribe || []) this.on.delete(s); }
  close() { if (this.readyState !== 3) { this.readyState = 3; this.onclose(); } }
};
// A quote pushed by Yahoo to whoever has asked for the symbol; true if anyone had. `prev` is the close its change is against.
export function quote(id, price, prev, at = now() - 1, hours = 1) {
  const to = sockets.filter((s) => s.readyState === 1 && s.url.includes('finance.yahoo') && s.on.has(id));
  for (const s of to) s.onmessage({ data: JSON.stringify({ type: 'pricing', message: pricing(id, price, Math.round(at * 1000), hours, prev) }) });
  return to.length > 0;
}

// ── the published site ──
export const site = { generated: 0, symbols: [], live: {}, rows: {}, files: {}, candles: {} }; // candles: pair -> Coinbase's rows
export const reply = (v) => ({ ok: true, status: 200, json: async () => structuredClone(v), arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(v)).buffer });
const missing = { ok: false, status: 404, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
globalThis.askedFor = [];
globalThis.fetch = async (url) => {
  askedFor.push(String(url));
  const cb = /^https:\/\/api\.exchange\.coinbase\.com\/products\/([^/]+)\/candles/.exec(String(url)); if (cb) return site.candles[cb[1]] ? reply(site.candles[cb[1]]) : missing;
  const p = String(url).split('?')[0], names = site.symbols.map((s) => s.symbol), series = /^data\/(\w+\/.+)\.json\.gz$/.exec(p);
  if (p === 'universe.json') return reply({ sectors: [], stocks: {}, families: {} });
  if (p === 'data/stamp.json') return reply({ generated: site.generated, catalog: names.join() });
  if (p === 'data/catalog.json') return reply({ gz: 1, live: site.live, stocks: {}, shards: [], indexes: {}, families: {}, sectors: [], symbols: site.symbols, file: Object.fromEntries(names.map((s) => [s, s])) });
  if (p === 'data/pack.json') return reply({ generated: site.generated, s: site.rows });
  return series && site.files[series[1]] ? reply(site.files[series[1]]) : missing;
};

// The Markets view, opened on `list`, and what can be read off it.
export async function markets(list, watchlists = {}) {
  localStorage.setItem('meridian.mk.cfg', JSON.stringify({ list, period: '1D', size: 'eq' }));
  const { api } = await import('../web/js/api.js'), view = await import('../web/js/markets.js'), root = new Element('section');
  api.watchlists = () => watchlists;
  let open = false; view.mount(root).then(() => { open = true; });
  for (let i = 0; i < 500 && !open; i++) { await turns(1); if (i % 20 === 19) await new Promise((go) => real.setTimeout(go, 2)); }
  const tile = (sym) => root.querySelectorAll('.tile').find((x) => x.dataset.sym === sym);
  return {
    tile: (sym) => { const t = tile(sym), pct = t && t.querySelector('span'); return t ? (pct && pct.textContent) || 'gray' : 'no tile'; },
    share: (sym) => { const t = tile(sym); return t ? parseFloat(t.style.width) * parseFloat(t.style.height) : 0; }, stat: () => root.querySelector('.stat').textContent, text: () => root.textContent,
    note: () => root.querySelector('.mk-note').textContent,
    tip: (sym) => { const map = root.querySelector('.hmap'); map.fire('mousemove', { target: tile(sym), clientX: 5, clientY: 5 }); const s = root.querySelector('.hmap-tip').textContent; map.fire('mouseleave'); return s; },
    pick: async (name) => { root.querySelector('select').fire('change', { target: { value: name } }); await turns(12); },
    hide: async (yes) => { document.hidden = yes; for (const f of heard.get('visibilitychange') || []) f(); await turns(12); },
  };
}
