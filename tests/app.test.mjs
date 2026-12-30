import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { buildConfig, DEFAULT_CONFIG, renderConfigModule } from '../scripts/build-config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_SRC = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
const CONFIG_SRC = fs.readFileSync(path.join(ROOT, 'js', 'config.js'), 'utf8');
const THREE_HOURS_MS = 3 * 60 * 60 * 1000;

/* ==========================================================================
   Minimal Safe DOM + Storage + History Sandbox for Real js/app.js
   Throws immediately if ANY code ever writes element.innerHTML!
   ========================================================================== */
function createMemoryStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    clear() { map.clear(); },
    dump() { return Object.fromEntries(map.entries()); }
  };
}

class MockClassList {
  constructor() { this.set = new Set(); }
  add(...names) { names.forEach((n) => n && this.set.add(n)); }
  remove(...names) { names.forEach((n) => this.set.delete(n)); }
  contains(n) { return this.set.has(n); }
  toggle(n, force) {
    if (force === undefined) {
      if (this.set.has(n)) { this.set.delete(n); return false; }
      this.set.add(n); return true;
    }
    if (force) this.set.add(n); else this.set.delete(n);
    return force;
  }
}

class MockElement {
  constructor(tag, id = '') {
    this.tagName = String(tag).toUpperCase();
    this.id = id;
    this._className = '';
    this.classList = new MockClassList();
    this.attributes = new Map();
    this.children = [];
    this.parentNode = null;
    this.listeners = new Map();
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.type = '';
    this.name = '';
    this.checked = false;
    this.src = '';
    this.href = '';
    this.alt = '';
    this._textContent = '';
    this.offsetWidth = 100;
    this.noValidate = false;
  }

  get className() {
    return Array.from(this.classList.set).join(' ');
  }
  set className(val) {
    this.classList.set.clear();
    String(val || '').split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c));
  }

  get innerHTML() {
    throw new Error('innerHTML getter forbidden in security test!');
  }
  set innerHTML(_v) {
    throw new Error('SECURITY FAILURE: innerHTML assignment detected!');
  }

  get textContent() {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }
  set textContent(val) {
    this.children = [];
    this._textContent = String(val ?? '');
  }

  get firstChild() { return this.children[0] || null; }

  setAttribute(k, v) {
    const key = String(k).toLowerCase();
    const val = String(v);
    this.attributes.set(key, val);
    if (key === 'id') this.id = val;
    if (key === 'class') this.className = val;
    if (key === 'type') this.type = val;
    if (key === 'name') this.name = val;
    if (key === 'href') this.href = val;
    if (key === 'src') this.src = val;
    if (key === 'alt') this.alt = val;
  }
  getAttribute(k) {
    const key = String(k).toLowerCase();
    if (key === 'id') return this.id || null;
    if (key === 'type') return this.type || null;
    if (key === 'name') return this.name || null;
    return this.attributes.has(key) ? this.attributes.get(key) : null;
  }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  replaceChild(next, prev) {
    const idx = this.children.indexOf(prev);
    if (idx >= 0) {
      this.children[idx] = next;
      next.parentNode = this;
      prev.parentNode = null;
    }
    return prev;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatchEvent(evt) {
    evt.target = evt.target || this;
    evt.preventDefault = evt.preventDefault || (() => {});
    evt.stopPropagation = evt.stopPropagation || (() => {});
    const list = this.listeners.get(evt.type) || [];
    for (const fn of list) fn(evt);
  }
  click() {
    if (this.disabled) return;
    if (this.type === 'radio' && this.name) {
      // Uncheck siblings sharing the same radio name across the document
      const root = this._ownerDoc;
      if (root) {
        for (const node of root._walkAll()) {
          if (node.tagName === 'INPUT' && node.type === 'radio' && node.name === this.name) {
            node.checked = false;
          }
        }
      }
      this.checked = true;
      this.dispatchEvent({ type: 'change' });
    }
    this.dispatchEvent({ type: 'click' });
    if (this.type === 'submit' && this.parentNode) {
      let cur = this;
      while (cur && cur.tagName !== 'FORM') cur = cur.parentNode;
      if (cur) cur.dispatchEvent({ type: 'submit' });
    }
  }
  focus() {}
  scrollIntoView() {}
  matches(selector) { return matchesSelector(this, selector); }
  querySelector(sel) { return queryAll(this, sel)[0] || null; }
  querySelectorAll(sel) { return queryAll(this, sel); }
}

function matchesSelector(node, selector) {
  const s = selector.trim();
  if (s.startsWith('#')) return node.id === s.slice(1);
  if (s.startsWith('.')) return node.classList.contains(s.slice(1));
  const attrChecked = s.match(/^input\[name="([^"]+)"\]:checked$/);
  if (attrChecked) {
    return node.tagName === 'INPUT' && node.name === attrChecked[1] && Boolean(node.checked);
  }
  const attrOnly = s.match(/^\[([a-zA-Z0-9\-]+)\]$/);
  if (attrOnly) return node.attributes.has(attrOnly[1].toLowerCase());
  const tagClass = s.match(/^([a-z]+)\.([a-zA-Z0-9\-_]+)$/);
  if (tagClass) {
    return node.tagName === tagClass[1].toUpperCase() && node.classList.contains(tagClass[2]);
  }
  return node.tagName === s.toUpperCase();
}

function walkSubtree(root, out = []) {
  for (const ch of root.children) {
    out.push(ch);
    walkSubtree(ch, out);
  }
  return out;
}

function queryAll(root, selector) {
  const all = walkSubtree(root);
  return all.filter((n) => matchesSelector(n, selector));
}

function createHarness(options = {}) {
  const urlStr = options.url || 'https://example.com/';
  const parsedUrl = new URL(urlStr);
  const nowRef = { value: options.now ?? Date.now() };
  const local = createMemoryStorage(options.localStorage || {});
  const session = createMemoryStorage(options.sessionStorage || {});
  const fetchCalls = [];
  const consoleCalls = [];
  const historyCalls = [];
  const historyStack = [{ state: null, url: parsedUrl.pathname + parsedUrl.search + parsedUrl.hash }];
  let historyIdx = 0;

  const doc = {
    readyState: 'complete',
    title: 'Melt & Crisp — Smash Burgers, Loaded Fries & Thick Shakes',
    activeElement: null,
    listeners: new Map(),
    body: new MockElement('body'),
    _walkAll() { return walkSubtree(this.body); },
    createElement(tag) {
      const node = new MockElement(tag);
      node._ownerDoc = doc;
      return node;
    },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    dispatchEvent(evt) {
      const list = this.listeners.get(evt.type) || [];
      for (const fn of list) fn(evt);
    },
    querySelector(sel) { return queryAll(this.body, sel)[0] || null; },
    querySelectorAll(sel) { return queryAll(this.body, sel); },
    getElementById(id) { return queryAll(this.body, '#' + id)[0] || null; }
  };

  // Seed all essential IDs present in index.html
  const idSpecs = [
    ['header', 'site-header'],
    ['span', 'header-brand-name'],
    ['span', 'mobile-brand-name'],
    ['span', 'footer-brand-name'],
    ['button', 'mobile-menu-open'],
    ['button', 'mobile-menu-close'],
    ['div', 'mobile-nav-backdrop'],
    ['aside', 'mobile-nav'],
    ['button', 'mobile-account-btn'],
    ['button', 'mobile-logout-btn'],
    ['button', 'nav-account-btn'],
    ['span', 'nav-account-label'],
    ['button', 'nav-logout-btn'],
    ['button', 'bag-open-btn'],
    ['span', 'header-bag-count'],
    ['button', 'floating-bag-bar'],
    ['span', 'floating-bag-count'],
    ['span', 'floating-bag-text'],
    ['span', 'floating-bag-total'],
    ['button', 'visit-open-bag'],
    ['button', 'footer-open-bag'],
    ['div', 'menu-notice'],
    ['span', 'menu-notice-text'],
    ['button', 'menu-retry-btn'],
    ['span', 'count-all'],
    ['span', 'count-bowls'],
    ['span', 'count-coffee'],
    ['span', 'count-sweet'],
    ['input', 'menu-search'],
    ['select', 'menu-sort'],
    ['button', 'reset-filters-btn'],
    ['div', 'product-grid'],
    ['div', 'empty-search'],
    ['div', 'open-status'],
    ['span', 'open-status-text'],
    ['button', 'copy-address-btn'],
    ['form', 'newsletter-form'],
    ['input', 'newsletter-email'],
    ['p', 'newsletter-feedback'],
    ['div', 'sheet-backdrop'],
    ['div', 'order-sheet'],
    ['span', 'sheet-eyebrow'],
    ['h2', 'sheet-title'],
    ['button', 'sheet-close-btn'],
    ['div', 'sheet-body'],
    ['div', 'qv-backdrop'],
    ['div', 'qv-modal'],
    ['button', 'qv-close-btn'],
    ['div', 'qv-content'],
    ['div', 'pay-backdrop'],
    ['div', 'pay-modal'],
    ['h2', 'pay-title'],
    ['p', 'pay-order-meta'],
    ['strong', 'pay-amount'],
    ['button', 'pay-close-btn'],
    ['form', 'pay-form'],
    ['button', 'pay-submit-btn'],
    ['button', 'pay-cancel-btn'],
    ['div', 'toast']
  ];

  for (const [tag, id] of idSpecs) {
    const node = doc.createElement(tag);
    node.id = id;
    if (['sheet-backdrop', 'order-sheet', 'qv-backdrop', 'qv-modal', 'pay-backdrop', 'pay-modal', 'toast', 'menu-notice', 'empty-search', 'floating-bag-bar', 'nav-logout-btn', 'mobile-logout-btn', 'mobile-nav-backdrop'].includes(id)) {
      node.hidden = true;
    }
    doc.body.appendChild(node);
  }

  // Add filter tabs & category counters
  for (const f of ['all', 'bowls', 'coffee', 'sweet']) {
    const tab = doc.createElement('button');
    tab.className = f === 'all' ? 'filter-tab active' : 'filter-tab';
    tab.setAttribute('data-filter', f);
    doc.body.appendChild(tab);
  }

  // Add pay method radio inputs inside #pay-form
  const payForm = doc.getElementById('pay-form');
  for (const [idx, method] of ['PhonePe / UPI', 'Google Pay', 'Paytm UPI', 'Card / Wallet'].entries()) {
    const r = doc.createElement('input');
    r.type = 'radio';
    r.name = 'payMethod';
    r.value = method;
    r.checked = idx === 0;
    payForm.appendChild(r);
  }

  const winListeners = new Map();
  const locationObj = {
    pathname: parsedUrl.pathname,
    search: parsedUrl.search,
    hash: parsedUrl.hash,
    href: parsedUrl.href
  };

  const historyObj = {
    get state() { return historyStack[historyIdx].state; },
    replaceState(state, _title, nextUrl) {
      historyCalls.push({ op: 'replaceState', state, nextUrl });
      const u = new URL(nextUrl, 'https://example.com');
      locationObj.pathname = u.pathname;
      locationObj.search = u.search;
      locationObj.hash = u.hash;
      locationObj.href = u.href;
      historyStack[historyIdx] = { state, url: nextUrl };
    },
    pushState(state, _title, nextUrl = '') {
      historyCalls.push({ op: 'pushState', state, nextUrl });
      historyStack.splice(historyIdx + 1);
      historyStack.push({ state, url: nextUrl || locationObj.pathname + locationObj.search + locationObj.hash });
      historyIdx = historyStack.length - 1;
    },
    go(delta) {
      historyCalls.push({ op: 'go', delta });
      const next = Math.max(0, Math.min(historyStack.length - 1, historyIdx + delta));
      if (next !== historyIdx) {
        historyIdx = next;
        const handlers = winListeners.get('popstate') || [];
        handlers.forEach((fn) => fn({ type: 'popstate', state: historyStack[historyIdx].state }));
      }
    }
  };

  const defaultFetch = async (url, opts) => {
    fetchCalls.push({ url, opts });
    if (options.fetchImpl) return options.fetchImpl(url, opts);
    return { ok: true, json: async () => ({ menu: DEFAULT_CONFIG.fallbackMenu }) };
  };

  const FakeDate = class extends Date {
    constructor(...args) { super(...(args.length ? args : [nowRef.value])); }
    static now() { return nowRef.value; }
  };

  const consoleProxy = {
    log: (...a) => consoleCalls.push(['log', ...a]),
    warn: (...a) => consoleCalls.push(['warn', ...a]),
    error: (...a) => consoleCalls.push(['error', ...a]),
    info: (...a) => consoleCalls.push(['info', ...a])
  };

  const timers = [];
  const windowObj = {
    document: doc,
    location: locationObj,
    history: historyObj,
    localStorage: local,
    sessionStorage: session,
    navigator: { onLine: options.onLine !== false },
    scrollY: 0,
    fetch: defaultFetch,
    URL,
    URLSearchParams,
    Date: FakeDate,
    console: consoleProxy,
    crypto: { randomUUID: () => `uuid-${Math.random().toString(16).slice(2, 10)}` },
    matchMedia: () => ({ matches: true }),
    requestAnimationFrame: (cb) => cb(),
    setTimeout: (cb, ms) => {
      timers.push({ cb, ms });
      return timers.length;
    },
    clearTimeout: () => {},
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    }
  };
  windowObj.window = windowObj;

  const ctx = vm.createContext({
    ...windowObj,
    AbortController: class { constructor() { this.signal = {}; } abort() {} }
  });

  // Load config (with optional overrides)
  const cfg = options.config
    ? { ...DEFAULT_CONFIG, ...options.config }
    : null;
  if (cfg) {
    ctx.window.CAFE_CONFIG = cfg;
  } else {
    vm.runInContext(CONFIG_SRC, ctx);
  }
  vm.runInContext(APP_SRC, ctx);

  const flush = () => new Promise((resolve) => setTimeout(resolve, 15));
  const triggerBackButton = () => {
    if (historyIdx > 0) {
      historyIdx -= 1;
      const handlers = winListeners.get('popstate') || [];
      handlers.forEach((fn) => fn({ type: 'popstate', state: historyStack[historyIdx].state }));
    }
  };
  const allText = () => doc.body.textContent;
  const leakCheck = (tableStr) => {
    const t = String(tableStr);
    assert.equal(doc.title.includes(t), false, `Table ${t} leaked in document.title`);
    assert.equal(local.dump().ca_cart?.includes(`"table"`) ?? false, false, 'Table key leaked in ca_cart');
    assert.equal(local.dump().ca_user?.includes(`"table"`) ?? false, false, 'Table key leaked in ca_user');
    for (const call of historyCalls) {
      if (call.op === 'pushState' || call.op === 'replaceState') {
        assert.equal(JSON.stringify(call.state || {}).includes('table'), false, 'Table leaked in history.state');
      }
    }
    assert.equal(consoleCalls.length, 0, 'Unexpected console output');
  };

  return {
    doc, window: windowObj, ctx, local, session, location: locationObj,
    fetchCalls, consoleCalls, historyCalls, historyStack, nowRef,
    flush, triggerBackButton, allText, leakCheck,
    getHistoryIdx: () => historyIdx
  };
}

function addBurgerViaUI(h) {
  const btns = h.doc.querySelectorAll('button.btn-card-add');
  assert.ok(btns.length > 0, 'Expected at least one Add to Order button');
  btns[0].click();
}

function loginViaUI(h, name = 'Riya Verma', phone = '9876543210') {
  const form = h.doc.getElementById('login-form');
  assert.ok(form, 'Login form should be rendered');
  h.doc.getElementById('login-name').value = name;
  h.doc.getElementById('login-phone').value = phone;
  form.dispatchEvent({ type: 'submit', preventDefault() {} });
}

/* ==========================================================================
   TESTS 1 – 11
   ========================================================================== */

test('1. ?table=3 skips Order Gate, sends table:"3", strips URL, clears cart, hides table everywhere', async () => {
  const posted = [];
  const h = createHarness({
    url: 'https://example.com/?table=3&promo=1#offer',
    config: { apiUrl: 'https://script.google.com/macros/s/TEST/exec' },
    fetchImpl: async (url, opts) => {
      if (opts && opts.method === 'POST') {
        const body = JSON.parse(opts.body);
        posted.push(body);
        return { ok: true, json: async () => ({ ok: true, id: 'MC1234', total: 290, status: 'New' }) };
      }
      return { ok: true, json: async () => ({ menu: DEFAULT_CONFIG.fallbackMenu }) };
    }
  });
  await h.flush();

  // ?table=3 stripped, other query param + hash preserved
  assert.equal(h.location.search, '?promo=1');
  assert.equal(h.location.hash, '#offer');
  assert.equal(JSON.parse(h.session.getItem('ca_table')).v, '3');

  addBurgerViaUI(h);
  h.doc.getElementById('bag-open-btn').click();
  // Skips Order Gate straight to Login
  assert.equal(h.doc.getElementById('sheet-title').textContent, 'Login');

  loginViaUI(h);
  assert.equal(h.doc.getElementById('sheet-title').textContent, 'Your Order');
  h.doc.getElementById('place-order-btn').click();
  await h.flush();

  assert.equal(posted.length, 1);
  assert.equal(posted[0].table, '3');
  assert.equal(posted[0].consent, false);
  assert.equal(h.local.getItem('ca_cart'), null, 'Cart cleared after success');
  assert.equal(h.doc.getElementById('header-bag-count').textContent, '0');
  assert.equal(h.doc.getElementById('sheet-title').textContent, 'Order Placed');
  assert.equal(h.doc.getElementById('sheet-body').textContent.includes('Table 3'), false);
  assert.equal(h.doc.getElementById('sheet-body').textContent.includes('table'), false);
  h.leakCheck('3');
});

test('2. Invalid ?table=abc, ?table=999, and missing table show Order Gate & clear stale sessionStorage; Choose Takeaway sends ""', async () => {
  for (const badUrl of [
    'https://example.com/?table=abc',
    'https://example.com/?table=999',
    'https://example.com/?table=-4',
    'https://example.com/?table=0'
  ]) {
    const h = createHarness({
      url: badUrl,
      sessionStorage: { ca_table: JSON.stringify({ v: '5', t: Date.now() }) }
    });
    await h.flush();
    assert.equal(h.session.getItem('ca_table'), null, `Stale table should clear for ${badUrl}`);
    addBurgerViaUI(h);
    h.doc.getElementById('bag-open-btn').click();
    assert.equal(h.doc.getElementById('sheet-title').textContent, 'Dine-In or Takeaway');
    assert.ok(h.doc.getElementById('sheet-body').textContent.includes('scan the QR code on your table using your phone camera'));
  }

  // Missing table -> Choose Takeaway sends table: ""
  const posted = [];
  const h2 = createHarness({
    url: 'https://example.com/',
    config: { apiUrl: 'https://script.google.com/macros/s/TEST/exec' },
    fetchImpl: async (_url, opts) => {
      if (opts && opts.method === 'POST') {
        posted.push(JSON.parse(opts.body));
        return { ok: true, json: async () => ({ ok: true, id: 'MC5555', total: 290 }) };
      }
      return { ok: true, json: async () => ({ menu: DEFAULT_CONFIG.fallbackMenu }) };
    }
  });
  await h2.flush();
  addBurgerViaUI(h2);
  h2.doc.getElementById('bag-open-btn').click();
  assert.equal(h2.doc.getElementById('sheet-title').textContent, 'Dine-In or Takeaway');
  h2.doc.getElementById('gate-takeaway-btn').click();
  loginViaUI(h2);
  h2.doc.getElementById('place-order-btn').click();
  await h2.flush();
  assert.equal(posted[0].table, '');
});

test('3. Refresh keeps table & cart within 3h; both expire after 3h without extending cart TTL', async () => {
  const start = 1700000000000;
  const freshTs = start - 60 * 60 * 1000;
  const hFresh = createHarness({
    now: start,
    sessionStorage: { ca_table: JSON.stringify({ v: '7', t: freshTs }) },
    localStorage: { ca_cart: JSON.stringify({ items: [{ name: 'Green garden bowl', qty: 2 }], t: freshTs }) }
  });
  await hFresh.flush();
  // Refresh must NOT rewrite/extend t
  assert.equal(JSON.parse(hFresh.local.getItem('ca_cart')).t, freshTs);
  assert.equal(hFresh.doc.getElementById('header-bag-count').textContent, '2');
  assert.equal(JSON.parse(hFresh.session.getItem('ca_table')).v, '7');

  // Expired after 3 hours
  const expiredTs = start - THREE_HOURS_MS - 1000;
  const hExp = createHarness({
    now: start,
    sessionStorage: { ca_table: JSON.stringify({ v: '7', t: expiredTs }) },
    localStorage: { ca_cart: JSON.stringify({ items: [{ name: 'Green garden bowl', qty: 2 }], t: expiredTs }) }
  });
  await hExp.flush();
  assert.equal(hExp.session.getItem('ca_table'), null);
  assert.equal(hExp.local.getItem('ca_cart'), null);
  assert.equal(hExp.doc.getElementById('header-bag-count').textContent, '0');
});

test('4. New-tab QR scan keeps cart & uses new table; ca_cart stores ONLY { items:[{name,qty}], t }', async () => {
  const cartRaw = JSON.stringify({ items: [{ name: 'Cappuccino', qty: 1 }], t: Date.now() });
  const h = createHarness({
    url: 'https://example.com/?table=12',
    sessionStorage: {}, // new tab
    localStorage: { ca_cart: cartRaw }
  });
  await h.flush();
  assert.equal(JSON.parse(h.session.getItem('ca_table')).v, '12');
  assert.equal(h.doc.getElementById('header-bag-count').textContent, '1');

  addBurgerViaUI(h);
  const saved = JSON.parse(h.local.getItem('ca_cart'));
  assert.deepEqual(Object.keys(saved).sort(), ['items', 't']);
  for (const item of saved.items) {
    assert.deepEqual(Object.keys(item).sort(), ['name', 'qty']);
  }
});

test('5. Table 5 overwritten by Table 2 QR; table expiry during open checkout redirects to Order Gate on submit', async () => {
  const now = 1700000000000;
  const h = createHarness({
    now,
    url: 'https://example.com/?table=2',
    sessionStorage: { ca_table: JSON.stringify({ v: '5', t: now - 1000 }) },
    localStorage: {
      ca_user: JSON.stringify({ name: 'Arjun', phone: '9876543210' }),
      ca_cart: JSON.stringify({ items: [{ name: 'Green garden bowl', qty: 1 }], t: now })
    }
  });
  await h.flush();
  assert.equal(JSON.parse(h.session.getItem('ca_table')).v, '2');

  h.doc.getElementById('bag-open-btn').click();
  assert.equal(h.doc.getElementById('sheet-title').textContent, 'Your Order');

  // Make the table record older than 3 hours while the cart remains fresh
  h.session.setItem('ca_table', JSON.stringify({ v: '2', t: now - THREE_HOURS_MS - 1000 }));
  h.doc.getElementById('place-order-btn').click();
  assert.equal(h.doc.getElementById('sheet-title').textContent, 'Dine-In or Takeaway');
  assert.equal(h.session.getItem('ca_table'), null);
});

test('6. Login-first checkout routes to Login -> Your Order (no duplicate Name/Phone inputs); Logout preserves cart', async () => {
  const h = createHarness({ url: 'https://example.com/?table=4' });
  await h.flush();
  addBurgerViaUI(h);
  h.doc.getElementById('bag-open-btn').click();
  assert.equal(h.doc.getElementById('sheet-title').textContent, 'Login');

  loginViaUI(h, 'Meera Nair', '9123456789');
  assert.equal(h.doc.getElementById('sheet-title').textContent, 'Your Order');
  assert.equal(h.doc.getElementById('login-name'), null, 'No redundant Name input inside Your Order');
  assert.equal(h.doc.getElementById('login-phone'), null, 'No redundant Phone input inside Your Order');

  // Logout inside checkout returns to Login with cart intact
  h.doc.getElementById('checkout-logout-btn').click();
  assert.equal(h.doc.getElementById('sheet-title').textContent, 'Login');
  assert.equal(h.doc.getElementById('header-bag-count').textContent, '1');
});

test('7. Online Pay / Counter Pay payload fields, sample payment sheet, pay_DEMO ref, Paid badge & action:"payment" POST', async () => {
  const posts = [];
  const h = createHarness({
    url: 'https://example.com/?table=8',
    config: { apiUrl: 'https://script.google.com/macros/s/TEST/exec', upiId: 'melt@okaxis' },
    localStorage: { ca_user: JSON.stringify({ name: 'Kabir', phone: '9988776655' }) },
    fetchImpl: async (_url, opts) => {
      if (opts && opts.method === 'POST') {
        const body = JSON.parse(opts.body);
        posts.push(body);
        if (body.action === 'payment') return { ok: true, json: async () => ({ ok: true }) };
        return { ok: true, json: async () => ({ ok: true, id: 'MC9001', total: 290 }) };
      }
      return { ok: true, json: async () => ({ menu: DEFAULT_CONFIG.fallbackMenu }) };
    }
  });
  await h.flush();
  addBurgerViaUI(h);
  h.doc.getElementById('bag-open-btn').click();
  h.doc.getElementById('place-order-btn').click();
  await h.flush();

  assert.equal(posts[0].payment, 'Online Pay');
  assert.equal(posts[0].paymentStatus, 'Pending (Online)');
  assert.ok(h.doc.getElementById('sheet-body').textContent.includes('Payment: Online Pay · Pending'));
  assert.ok(h.doc.getElementById('receipt-pay-btn'));

  // Confirm UPI deep link present when UPI_ID is set
  const links = h.doc.getElementById('sheet-body').querySelectorAll('a');
  assert.ok(links.some((a) => a.href.startsWith('upi://pay?')));

  // Open payment sheet -> confirm -> Paid badge + ref + action:"payment" POST
  h.doc.getElementById('receipt-pay-btn').click();
  assert.equal(h.doc.getElementById('pay-modal').hidden, false);
  h.doc.getElementById('pay-form').dispatchEvent({ type: 'submit', preventDefault() {} });
  await h.flush();

  assert.equal(h.doc.getElementById('pay-modal').hidden, true);
  assert.ok(h.doc.getElementById('sheet-body').textContent.includes('Payment: Online Pay · Paid'));
  assert.ok(h.doc.getElementById('sheet-body').textContent.includes('Payment successful. Thank you for your order!'));
  assert.match(h.doc.getElementById('sheet-body').textContent, /Ref: pay_DEMO\d{6}/);
  assert.equal(posts[1].action, 'payment');
  assert.equal(posts[1].paymentStatus, 'Paid');
  assert.match(posts[1].paymentRef, /^pay_DEMO\d{6}$/);
});

test('8. XSS menu text & javascript: image URL neutralized; API failure fallback; Demo Mode; offline error; distinct RIDs', async () => {
  const h = createHarness({
    url: 'https://example.com/?table=1',
    config: { apiUrl: 'https://script.google.com/macros/s/TEST/exec' },
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        menu: [{
          c: 'bowls',
          n: '<img src=x onerror=alert(1)>',
          d: '<script>evil()</script>',
          p: 200,
          i: '🥗',
          img: 'javascript:alert(1)'
        }]
      })
    })
  });
  await h.flush();
  assert.equal(h.ctx.window.__CAFE_HELPERS__.safeImageUrl('javascript:alert(1)'), '');
  assert.equal(h.ctx.window.__CAFE_HELPERS__.safeImageUrl('data:text/html,<svg/>'), '');
  assert.equal(h.ctx.window.__CAFE_HELPERS__.safeImageUrl('//evil.com/x.jpg'), '');
  assert.equal(h.ctx.window.__CAFE_HELPERS__.safeIframeUrl('https://evil.com/embed'), '');
  assert.equal(h.ctx.window.__CAFE_HELPERS__.safeIframeUrl('http://docs.google.com/a'), '');
  assert.ok(h.ctx.window.__CAFE_HELPERS__.safeIframeUrl('https://docs.google.com/forms/d/1'));
  // Malicious text rendered safely as textContent (zero innerHTML threw!)
  assert.ok(h.doc.getElementById('product-grid').textContent.includes('<img src=x onerror=alert(1)>'));
  assert.equal(h.doc.getElementById('product-grid').querySelectorAll('img').length, 0);

  // API failure triggers fallback notice + Retry button
  const hFail = createHarness({
    config: { apiUrl: 'https://script.google.com/macros/s/FAIL/exec' },
    fetchImpl: async () => { throw new Error('network down'); }
  });
  await hFail.flush();
  assert.equal(hFail.doc.getElementById('menu-notice').hidden, false);
  assert.equal(hFail.doc.getElementById('menu-retry-btn').hidden, false);
  assert.equal(hFail.doc.querySelectorAll('article.product-card').length, 8);

  // Offline error
  const hOff = createHarness({
    url: 'https://example.com/?table=2',
    onLine: false,
    config: { apiUrl: 'https://script.google.com/macros/s/TEST/exec' },
    localStorage: { ca_user: JSON.stringify({ name: 'Sam', phone: '9000000001' }) }
  });
  await hOff.flush();
  addBurgerViaUI(hOff);
  hOff.doc.getElementById('bag-open-btn').click();
  hOff.doc.getElementById('place-order-btn').click();
  assert.ok(hOff.doc.getElementById('sheet-body').textContent.includes('offline'));

  // Distinct RIDs per order
  const rids = [];
  const hRid = createHarness({
    url: 'https://example.com/?table=2',
    config: { apiUrl: 'https://script.google.com/macros/s/TEST/exec' },
    localStorage: { ca_user: JSON.stringify({ name: 'Sam', phone: '9000000001' }) },
    fetchImpl: async (_url, opts) => {
      if (opts && opts.method === 'POST') {
        rids.push(JSON.parse(opts.body).rid);
        return { ok: true, json: async () => ({ ok: true, id: 'MC' + rids.length, total: 290 }) };
      }
      return { ok: true, json: async () => ({ menu: DEFAULT_CONFIG.fallbackMenu }) };
    }
  });
  await hRid.flush();
  addBurgerViaUI(hRid);
  hRid.doc.getElementById('bag-open-btn').click();
  hRid.doc.getElementById('place-order-btn').click();
  await hRid.flush();
  hRid.doc.getElementById('new-order-btn').click();
  addBurgerViaUI(hRid);
  hRid.doc.getElementById('bag-open-btn').click();
  hRid.doc.getElementById('place-order-btn').click();
  await hRid.flush();
  assert.equal(rids.length, 2);
  assert.notEqual(rids[0], rids[1]);
});

test('9. Phone Back button (popstate) steps back from payment sheet -> receipt -> closed', async () => {
  const h = createHarness({
    url: 'https://example.com/?table=6',
    localStorage: { ca_user: JSON.stringify({ name: 'Ananya', phone: '9876543210' }) }
  });
  await h.flush();
  addBurgerViaUI(h);
  h.doc.getElementById('bag-open-btn').click();
  assert.equal(h.doc.getElementById('order-sheet').hidden, false);
  h.doc.getElementById('place-order-btn').click();
  h.doc.getElementById('receipt-pay-btn').click();
  assert.equal(h.doc.getElementById('pay-modal').hidden, false);

  // Back #1 closes payment popup, leaves receipt open
  h.triggerBackButton();
  assert.equal(h.doc.getElementById('pay-modal').hidden, true);
  assert.equal(h.doc.getElementById('order-sheet').hidden, false);

  // Back #2 closes receipt sheet cleanly
  h.triggerBackButton();
  assert.equal(h.doc.getElementById('order-sheet').hidden, true);
});

test('10. build-config.mjs applies env overrides and deterministic defaults', () => {
  const def = buildConfig({});
  assert.equal(def.apiUrl, '');
  assert.equal(def.cafeName, 'Sage & Spoon');
  const custom = buildConfig({
    API_URL: 'https://script.google.com/macros/s/ABC/exec',
    UPI_ID: 'demo@upi',
    WHATSAPP: '+91 98765-43210',
    CAFE_NAME: 'Test Diner'
  });
  assert.equal(custom.apiUrl, 'https://script.google.com/macros/s/ABC/exec');
  assert.equal(custom.upiId, 'demo@upi');
  assert.equal(custom.whatsapp, '919876543210');
  assert.equal(custom.cafeName, 'Test Diner');
  assert.equal(buildConfig({ API_URL: 'http://insecure.example' }).apiUrl, '');
  assert.ok(renderConfigModule(custom).includes('window.CAFE_CONFIG ='));
});

test('11. Static security audit: zero inline styles/scripts, zero innerHTML, zero console.*, zero deps, valid vercel.json & Code.gs', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const notFoundHtml = fs.readFileSync(path.join(ROOT, '404.html'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const codeGs = fs.readFileSync(path.join(ROOT, 'backend', 'Code.gs'), 'utf8');

  for (const [name, html] of [['index.html', indexHtml], ['404.html', notFoundHtml]]) {
    assert.equal(/<style[\s>]/i.test(html), false, `${name} must not have <style>`);
    assert.equal(/\sstyle\s*=/i.test(html), false, `${name} must not have inline style=`);
    assert.equal(/\son[a-z]+\s*=/i.test(html), false, `${name} must not have inline on*= handlers`);
    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false, `${name} must not have inline <script>`);
  }

  assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(APP_SRC), false, 'app.js must not use innerHTML');
  assert.equal(/\bconsole\s*\./.test(APP_SRC), false, 'app.js must not use console.*');
  assert.equal(pkg.dependencies, undefined, 'package.json must have zero runtime dependencies');
  assert.equal(pkg.devDependencies, undefined, 'package.json must have zero devDependencies');

  const csp = vercel.headers[0].headers.find((h) => h.key === 'Content-Security-Policy')?.value || '';
  assert.ok(csp.includes("default-src 'self'"));
  assert.ok(csp.includes("script-src 'self'"));
  assert.ok(csp.includes('https://script.google.com'));
  assert.ok(csp.includes("frame-ancestors 'none'"));

  // Validate Code.gs syntax using vm.Script (parses JS without executing Apps Script globals)
  assert.doesNotThrow(() => new vm.Script(codeGs, { filename: 'backend/Code.gs' }));
});
