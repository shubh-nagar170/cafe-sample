/* ==========================================================================
   Melt & Crisp — Production QR-Table Ordering Application
   Safe DOM builder architecture with strict URL & storage validation.
   ========================================================================== */

(function () {
  'use strict';

  var TABLE_KEY = 'ca_table';
  var CART_KEY = 'ca_cart';
  var USER_KEY = 'ca_user';
  var TTL_MS = 3 * 60 * 60 * 1000;
  var MENU_TIMEOUT_MS = 12000;
  var ORDER_TIMEOUT_MS = 15000;
  var ALLOWED_IFRAME_HOSTS = ['docs.google.com', 'www.google.com', 'maps.google.com'];

  var rawCfg = (typeof window !== 'undefined' && window.CAFE_CONFIG) ? window.CAFE_CONFIG : {};
  var CONFIG = {
    apiUrl: typeof rawCfg.apiUrl === 'string' ? rawCfg.apiUrl.trim() : '',
    upiId: typeof rawCfg.upiId === 'string' ? rawCfg.upiId.trim() : '',
    whatsapp: typeof rawCfg.whatsapp === 'string' ? rawCfg.whatsapp.replace(/\D+/g, '') : '',
    cafeName: typeof rawCfg.cafeName === 'string' && rawCfg.cafeName.trim() ? rawCfg.cafeName.trim() : 'Sage & Spoon',
    address: typeof rawCfg.address === 'string' ? rawCfg.address : '14 Botanical Lane, Indiranagar, Bengaluru 560038',
    openHour: typeof rawCfg.openHour === 'number' ? rawCfg.openHour : 8,
    closeHour: typeof rawCfg.closeHour === 'number' ? rawCfg.closeHour : 22,
    maxTable: typeof rawCfg.maxTable === 'number' ? rawCfg.maxTable : 50,
    fallbackMenu: Array.isArray(rawCfg.fallbackMenu) ? rawCfg.fallbackMenu : []
  };

  var isDemoMode = !CONFIG.apiUrl;

  var state = {
    menu: [],
    activeFilter: 'all',
    searchQuery: '',
    sortMode: 'featured',
    cart: [],
    cartTimestamp: 0,
    user: null,
    orderMode: null,
    pendingCheckout: false,
    pendingRid: null,
    selectedPayment: 'Online Pay',
    sheetOpen: false,
    sheetView: null,
    qvOpen: false,
    payOpen: false,
    navOpen: false,
    historyDepth: 0,
    ignorePop: false,
    lastOrder: null,
    submitting: false,
    checkoutError: '',
    loginError: '',
    accountEditing: false,
    toastTimer: null,
    lastFocusEl: null
  };

  function $(sel, root) {
    return (root || document).querySelector(sel);
  }

  function $$(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clearChildren(node) {
    if (!node) return;
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function formatINR(amount) {
    var n = Math.round(Number(amount) || 0);
    return '\u20B9' + n.toLocaleString('en-IN');
  }

  function generateRid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    var part = function () {
      return Math.floor((1 + Math.random()) * 0x10000).toString(16).slice(1);
    };
    return 'rid-' + Date.now().toString(16) + '-' + part() + part() + '-' + part();
  }

  function safeReadStorage(store, key) {
    try {
      if (!store) return null;
      return store.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function safeWriteStorage(store, key, value) {
    try {
      if (!store) return;
      store.setItem(key, value);
    } catch (e) {
      // Ignore storage quota or restricted mode errors
    }
  }

  function safeRemoveStorage(store, key) {
    try {
      if (!store) return;
      store.removeItem(key);
    } catch (e) {
      // Ignore storage errors
    }
  }

  function getSessionStorage() {
    try {
      return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
    } catch (e) {
      return null;
    }
  }

  function getLocalStorage() {
    try {
      return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch (e) {
      return null;
    }
  }

  /* ---------- URL & Embed Security Validators ---------- */
  function safeImageUrl(raw) {
    if (typeof raw !== 'string') return '';
    var trimmed = raw.trim();
    if (!trimmed) return '';
    // Block control chars, protocol-relative URLs, and dangerous schemes
    if (/[\u0000-\u001F\u007F]/.test(trimmed)) return '';
    if (trimmed.indexOf('//') === 0) return '';
    if (/^(javascript|data|vbscript|blob|file):/i.test(trimmed)) return '';
    if (/^https?:\/\//i.test(trimmed)) {
      try {
        var parsed = new URL(trimmed);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          return parsed.toString();
        }
        return '';
      } catch (e) {
        return '';
      }
    }
    // Safe relative path (must not contain colon before first slash)
    var firstSlash = trimmed.indexOf('/');
    var firstColon = trimmed.indexOf(':');
    if (firstColon !== -1 && (firstSlash === -1 || firstColon < firstSlash)) {
      return '';
    }
    if (trimmed.indexOf('..') !== -1) return '';
    return trimmed;
  }

  function safeIframeUrl(raw) {
    if (typeof raw !== 'string') return '';
    var trimmed = raw.trim();
    if (!trimmed) return '';
    try {
      var parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:') return '';
      var host = parsed.hostname.toLowerCase();
      if (ALLOWED_IFRAME_HOSTS.indexOf(host) === -1) return '';
      return parsed.toString();
    } catch (e) {
      return '';
    }
  }

  function buildUpiPayUrl(orderId, total) {
    if (!CONFIG.upiId) return '';
    var params = new URLSearchParams();
    params.set('pa', CONFIG.upiId);
    params.set('pn', CONFIG.cafeName);
    params.set('am', String(Math.round(Number(total) || 0)));
    params.set('cu', 'INR');
    params.set('tn', 'Order ' + orderId);
    return 'upi://pay?' + params.toString();
  }

  /* ---------- Silent QR Table System (sessionStorage, 3h TTL) ---------- */
  function parseTableNumber(raw) {
    if (raw === null || raw === undefined) return null;
    var trimmed = String(raw).trim();
    if (!trimmed) return null;
    if (trimmed.indexOf('-') !== -1) return null;
    var digits = trimmed.replace(/\D+/g, '');
    if (!digits) return null;
    var num = parseInt(digits, 10);
    if (!isFinite(num) || num < 1 || num > CONFIG.maxTable) return null;
    return String(num);
  }

  function clearStoredTable() {
    safeRemoveStorage(getSessionStorage(), TABLE_KEY);
  }

  function saveStoredTable(tableNum) {
    var payload = JSON.stringify({ v: String(tableNum), t: Date.now() });
    safeWriteStorage(getSessionStorage(), TABLE_KEY, payload);
  }

  function getActiveTable() {
    var raw = safeReadStorage(getSessionStorage(), TABLE_KEY);
    if (!raw) return null;
    try {
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') {
        clearStoredTable();
        return null;
      }
      var ts = Number(parsed.t);
      if (!isFinite(ts) || Date.now() - ts >= TTL_MS) {
        clearStoredTable();
        return null;
      }
      var clean = parseTableNumber(parsed.v);
      if (!clean) {
        clearStoredTable();
        return null;
      }
      return clean;
    } catch (e) {
      clearStoredTable();
      return null;
    }
  }

  function initTableFromUrl() {
    if (typeof window === 'undefined' || !window.location) return;
    var search = window.location.search || '';
    if (!search) return;
    var params;
    try {
      params = new URLSearchParams(search);
    } catch (e) {
      return;
    }
    if (!params.has('table')) return;

    var rawTable = params.get('table');
    var parsedTable = parseTableNumber(rawTable);
    if (parsedTable) {
      saveStoredTable(parsedTable);
    } else {
      clearStoredTable();
    }

    // Strip ?table= from URL bar while preserving other params and #hash.
    params.delete('table');
    var remaining = params.toString();
    var pathname = window.location.pathname || '/';
    var hash = window.location.hash || '';
    var nextUrl = pathname + (remaining ? '?' + remaining : '') + hash;
    try {
      if (window.history && typeof window.history.replaceState === 'function') {
        window.history.replaceState(null, '', nextUrl);
      }
    } catch (e) {
      // Ignore replaceState failures in restricted contexts
    }
  }

  /* ---------- Cross-Tab Cart Persistence (localStorage, 3h TTL) ---------- */
  function loadCart() {
    var raw = safeReadStorage(getLocalStorage(), CART_KEY);
    if (!raw) {
      state.cart = [];
      state.cartTimestamp = 0;
      return;
    }
    try {
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) {
        safeRemoveStorage(getLocalStorage(), CART_KEY);
        state.cart = [];
        state.cartTimestamp = 0;
        return;
      }
      var ts = Number(parsed.t);
      if (!isFinite(ts) || Date.now() - ts >= TTL_MS) {
        safeRemoveStorage(getLocalStorage(), CART_KEY);
        state.cart = [];
        state.cartTimestamp = 0;
        return;
      }
      var cleaned = [];
      for (var i = 0; i < parsed.items.length; i++) {
        var entry = parsed.items[i];
        var itemName = entry && typeof entry.name === 'string' ? entry.name.trim() : '';
        var qty = parseInt(entry && entry.qty, 10);
        if (itemName && isFinite(qty) && qty > 0 && qty <= 50) {
          cleaned.push({ name: itemName, qty: qty });
        }
      }
      if (!cleaned.length) {
        safeRemoveStorage(getLocalStorage(), CART_KEY);
        state.cart = [];
        state.cartTimestamp = 0;
        return;
      }
      state.cart = cleaned;
      state.cartTimestamp = ts;
    } catch (e) {
      safeRemoveStorage(getLocalStorage(), CART_KEY);
      state.cart = [];
      state.cartTimestamp = 0;
    }
  }

  function persistCartMutation() {
    // Cart mutations reset pending RID and update timestamp only on actual changes.
    state.pendingRid = null;
    if (!state.cart.length) {
      state.cartTimestamp = 0;
      safeRemoveStorage(getLocalStorage(), CART_KEY);
      return;
    }
    state.cartTimestamp = Date.now();
    var minimal = [];
    for (var i = 0; i < state.cart.length; i++) {
      minimal.push({ name: state.cart[i].name, qty: state.cart[i].qty });
    }
    safeWriteStorage(getLocalStorage(), CART_KEY, JSON.stringify({ items: minimal, t: state.cartTimestamp }));
  }

  function clearCartCompletely() {
    state.cart = [];
    state.cartTimestamp = 0;
    state.pendingRid = null;
    safeRemoveStorage(getLocalStorage(), CART_KEY);
    syncAllCartViews(false);
  }

  function ensureFreshCart() {
    if (!state.cart.length) return;
    if (!state.cartTimestamp || Date.now() - state.cartTimestamp >= TTL_MS) {
      state.cart = [];
      state.cartTimestamp = 0;
      state.pendingRid = null;
      safeRemoveStorage(getLocalStorage(), CART_KEY);
      syncAllCartViews(false);
    }
  }

  /* ---------- Lightweight User Account (localStorage, no table) ---------- */
  function cleanPhone(raw) {
    var digits = String(raw || '').replace(/\D+/g, '');
    if (digits.length === 12 && digits.indexOf('91') === 0) return digits.slice(2);
    if (digits.length === 11 && digits.indexOf('0') === 0) return digits.slice(1);
    return digits;
  }

  function loadUser() {
    var raw = safeReadStorage(getLocalStorage(), USER_KEY);
    if (!raw) {
      state.user = null;
      return;
    }
    try {
      var parsed = JSON.parse(raw);
      var name = parsed && typeof parsed.name === 'string' ? parsed.name.trim() : '';
      var phone = cleanPhone(parsed && parsed.phone);
      if (name && /^\d{10}$/.test(phone)) {
        state.user = { name: name, phone: phone };
      } else {
        safeRemoveStorage(getLocalStorage(), USER_KEY);
        state.user = null;
      }
    } catch (e) {
      safeRemoveStorage(getLocalStorage(), USER_KEY);
      state.user = null;
    }
  }

  function saveUser(name, phone) {
    state.user = { name: String(name).trim(), phone: cleanPhone(phone) };
    safeWriteStorage(getLocalStorage(), USER_KEY, JSON.stringify({
      name: state.user.name,
      phone: state.user.phone
    }));
    renderNavAccount();
  }

  function logoutUser() {
    state.user = null;
    state.accountEditing = false;
    state.loginError = '';
    safeRemoveStorage(getLocalStorage(), USER_KEY);
    renderNavAccount();
    if (state.sheetOpen && (state.sheetView === 'checkout' || state.sheetView === 'account')) {
      state.pendingCheckout = state.sheetView === 'checkout';
      showSheetView('login');
    }
    showToast('Logged out');
  }

  function renderNavAccount() {
    var btn = $('#nav-account-btn');
    var label = $('#nav-account-label');
    var logoutBtn = $('#nav-logout-btn');
    var mobBtn = $('#mobile-account-btn');
    var mobLogout = $('#mobile-logout-btn');

    if (state.user) {
      var firstName = state.user.name.split(/\s+/)[0] || state.user.name;
      if (label) label.textContent = '\uD83D\uDC64 ' + firstName;
      if (btn) btn.setAttribute('aria-label', 'Account for ' + state.user.name);
      if (logoutBtn) logoutBtn.hidden = false;
      if (mobBtn) mobBtn.textContent = '\uD83D\uDC64 ' + state.user.name;
      if (mobLogout) mobLogout.hidden = false;
    } else {
      if (label) label.textContent = 'Login';
      if (btn) btn.setAttribute('aria-label', 'Login to your account');
      if (logoutBtn) logoutBtn.hidden = true;
      if (mobBtn) mobBtn.textContent = 'Login';
      if (mobLogout) mobLogout.hidden = true;
    }
  }

  /* ---------- Menu Normalization & Fetch ---------- */
  function normalizeMenuItem(raw, idx) {
    var name = String((raw && (raw.n || raw.name)) || '').trim();
    var price = Number(raw && (raw.p !== undefined ? raw.p : raw.price));
    if (!name || !isFinite(price) || price <= 0) return null;

    var cat = String((raw && (raw.c || raw.category)) || 'bowls').trim().toLowerCase();
    var desc = String((raw && (raw.d || raw.description)) || '').trim();
    var shortNote = String((raw && raw.short) || desc).trim();
    if (shortNote.length > 52) shortNote = shortNote.slice(0, 49).trim() + '\u2026';

    return {
      id: idx,
      c: cat,
      n: name,
      d: desc || name,
      short: shortNote || name,
      p: Math.round(price),
      i: String((raw && raw.i) || '\uD83E\uDD57'),
      img: safeImageUrl(raw && (raw.img || raw.image)),
      alt: String((raw && raw.alt) || name),
      badge: typeof (raw && raw.badge) === 'string' ? raw.badge : '',
      spicy: Boolean(raw && raw.spicy),
      veg: raw && typeof raw.veg === 'boolean' ? raw.veg : true,
      tags: Array.isArray(raw && raw.tags) ? raw.tags.map(String) : []
    };
  }

  function setMenuFromList(list) {
    var normalized = [];
    for (var i = 0; i < list.length; i++) {
      var item = normalizeMenuItem(list[i], i);
      if (item) normalized.push(item);
    }
    state.menu = normalized;
    updateFilterCounts();
    renderMenu();
    syncCartBadges(false);
  }

  function findMenuItemByName(name) {
    var target = String(name || '').trim().toLowerCase();
    for (var i = 0; i < state.menu.length; i++) {
      if (state.menu[i].n.toLowerCase() === target) return state.menu[i];
    }
    return null;
  }

  function showMenuNotice(text, showRetry) {
    var box = $('#menu-notice');
    var msg = $('#menu-notice-text');
    var retry = $('#menu-retry-btn');
    if (!box || !msg || !retry) return;
    if (!text) {
      box.hidden = true;
      return;
    }
    msg.textContent = text;
    retry.hidden = !showRetry;
    box.hidden = false;
  }

  function renderMenuSkeleton() {
    var grid = $('#product-grid');
    if (!grid) return;
    clearChildren(grid);
    for (var i = 0; i < 4; i++) {
      var card = el('div', 'skeleton-card');
      card.setAttribute('aria-hidden', 'true');
      card.appendChild(el('div', 'skeleton-block skeleton-media'));
      card.appendChild(el('div', 'skeleton-block skeleton-line'));
      card.appendChild(el('div', 'skeleton-block skeleton-line short'));
      card.appendChild(el('div', 'skeleton-block skeleton-btn'));
      grid.appendChild(card);
    }
  }

  function fetchMenuFromApi() {
    if (isDemoMode) {
      showMenuNotice('', false);
      setMenuFromList(CONFIG.fallbackMenu);
      return Promise.resolve();
    }

    renderMenuSkeleton();
    showMenuNotice('', false);

    var sep = CONFIG.apiUrl.indexOf('?') === -1 ? '?' : '&';
    var url = CONFIG.apiUrl + sep + 'action=menu';
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, MENU_TIMEOUT_MS) : null;

    return fetch(url, controller ? { signal: controller.signal } : undefined)
      .then(function (res) {
        if (!res.ok) throw new Error('Menu unavailable');
        return res.json();
      })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        if (!data || !Array.isArray(data.menu) || data.menu.length === 0) {
          throw new Error('Menu empty');
        }
        showMenuNotice('', false);
        setMenuFromList(data.menu);
      })
      .catch(function () {
        if (timer) clearTimeout(timer);
        showMenuNotice('Showing our saved menu because the live menu could not be reached.', true);
        setMenuFromList(CONFIG.fallbackMenu);
      });
  }

  function updateFilterCounts() {
    var counts = { all: state.menu.length, bowls: 0, coffee: 0, sweet: 0 };
    for (var i = 0; i < state.menu.length; i++) {
      var cat = state.menu[i].c;
      if (counts[cat] !== undefined) counts[cat] += 1;
    }
    var setCnt = function (id, val) {
      var node = $(id);
      if (node) node.textContent = String(val);
    };
    setCnt('#count-all', counts.all);
    setCnt('#count-bowls', counts.bowls);
    setCnt('#count-coffee', counts.coffee);
    setCnt('#count-sweet', counts.sweet);
  }

  function getQtyForName(name) {
    var target = String(name || '').toLowerCase();
    for (var i = 0; i < state.cart.length; i++) {
      if (state.cart[i].name.toLowerCase() === target) return state.cart[i].qty;
    }
    return 0;
  }

  function getCartTotals() {
    ensureFreshCart();
    var count = 0;
    var total = 0;
    for (var i = 0; i < state.cart.length; i++) {
      var entry = state.cart[i];
      var item = findMenuItemByName(entry.name);
      if (!item) continue;
      count += entry.qty;
      total += entry.qty * item.p;
    }
    return { count: count, total: total };
  }

  /* ---------- Cart Mutations ---------- */
  function addItemByName(name, deltaQty) {
    ensureFreshCart();
    var item = findMenuItemByName(name);
    if (!item) return;
    var addQty = parseInt(deltaQty, 10) || 1;
    var found = null;
    for (var i = 0; i < state.cart.length; i++) {
      if (state.cart[i].name.toLowerCase() === item.n.toLowerCase()) {
        found = state.cart[i];
        break;
      }
    }
    if (found) {
      found.qty = Math.min(50, found.qty + addQty);
    } else {
      state.cart.push({ name: item.n, qty: Math.min(50, addQty) });
    }
    persistCartMutation();
    syncAllCartViews(true);
    showToast('Added ' + item.n);
  }

  function changeItemQty(name, delta) {
    ensureFreshCart();
    var target = String(name || '').toLowerCase();
    for (var i = 0; i < state.cart.length; i++) {
      if (state.cart[i].name.toLowerCase() === target) {
        state.cart[i].qty += delta;
        if (state.cart[i].qty <= 0) {
          state.cart.splice(i, 1);
        } else if (state.cart[i].qty > 50) {
          state.cart[i].qty = 50;
        }
        persistCartMutation();
        syncAllCartViews(delta > 0);
        return;
      }
    }
    if (delta > 0) addItemByName(name, delta);
  }

  function removeItemByName(name) {
    var target = String(name || '').toLowerCase();
    state.cart = state.cart.filter(function (entry) {
      return entry.name.toLowerCase() !== target;
    });
    persistCartMutation();
    syncAllCartViews(false);
  }

  function syncCartBadges(bump) {
    var totals = getCartTotals();
    var headerCount = $('#header-bag-count');
    if (headerCount) {
      headerCount.textContent = String(totals.count);
      if (bump) {
        headerCount.classList.remove('bump');
        void headerCount.offsetWidth;
        headerCount.classList.add('bump');
        setTimeout(function () { headerCount.classList.remove('bump'); }, 260);
      }
    }

    var floatBar = $('#floating-bag-bar');
    if (floatBar) {
      if (totals.count > 0) {
        floatBar.hidden = false;
        $('#floating-bag-count').textContent = String(totals.count);
        $('#floating-bag-text').textContent = totals.count === 1 ? 'View Cart · 1 item' : 'View Cart · ' + totals.count + ' items';
        $('#floating-bag-total').textContent = formatINR(totals.total);
      } else {
        floatBar.hidden = true;
      }
    }
  }

  function syncAllCartViews(bump) {
    renderMenu();
    syncCartBadges(bump);
    if (state.sheetOpen && state.sheetView === 'checkout') {
      if (!state.cart.length) {
        showSheetView('empty');
      } else {
        renderCheckoutView();
      }
    }
  }

  /* ---------- Safe Media Element Builder ---------- */
  function createEmojiFallback(item, onOpen) {
    var fallback = el('div', 'img-emoji-fallback', item.i || '\uD83C\uDF54');
    fallback.setAttribute('role', 'button');
    fallback.setAttribute('tabindex', '0');
    fallback.setAttribute('aria-label', 'View details for ' + item.n);
    if (onOpen) {
      fallback.addEventListener('click', onOpen);
      fallback.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      });
    }
    return fallback;
  }

  function createMenuImage(item, onOpen) {
    var validUrl = safeImageUrl(item.img);
    if (!validUrl) return createEmojiFallback(item, onOpen);

    var img = document.createElement('img');
    img.src = validUrl;
    img.alt = item.alt || item.n;
    img.width = 864;
    img.height = 1152;
    img.loading = 'lazy';
    img.decoding = 'async';
    if (onOpen) {
      img.setAttribute('role', 'button');
      img.setAttribute('tabindex', '0');
      img.setAttribute('aria-label', 'View details for ' + item.n);
      img.addEventListener('click', onOpen);
      img.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      });
    }
    img.addEventListener('error', function () {
      if (img.parentNode) {
        img.parentNode.replaceChild(createEmojiFallback(item, onOpen), img);
      }
    });
    return img;
  }

  /* ---------- Menu Rendering ---------- */
  function getFilteredItems() {
    var q = state.searchQuery.trim().toLowerCase();
    var list = state.menu.filter(function (item) {
      var catMatch = state.activeFilter === 'all' || item.c === state.activeFilter;
      var textMatch = !q ||
        item.n.toLowerCase().indexOf(q) !== -1 ||
        item.d.toLowerCase().indexOf(q) !== -1 ||
        item.short.toLowerCase().indexOf(q) !== -1;
      return catMatch && textMatch;
    });
    if (state.sortMode === 'price-asc') {
      list = list.slice().sort(function (a, b) { return a.p - b.p; });
    } else if (state.sortMode === 'price-desc') {
      list = list.slice().sort(function (a, b) { return b.p - a.p; });
    }
    return list;
  }

  function renderMenu() {
    var grid = $('#product-grid');
    var empty = $('#empty-search');
    if (!grid || !empty) return;
    clearChildren(grid);

    var items = getFilteredItems();
    if (!items.length) {
      empty.hidden = false;
      return;
    }
    empty.hidden = true;

    for (var i = 0; i < items.length; i++) {
      grid.appendChild(buildProductCard(items[i]));
    }
  }

  function buildProductCard(item) {
    var qty = getQtyForName(item.n);
    var card = el('article', 'product-card');
    card.setAttribute('data-item-name', item.n);

    var media = el('div', 'product-media');
    var openDetails = function () { openQuickView(item.n); };
    media.appendChild(createMenuImage(item, openDetails));

    var dietMark = el('span', item.veg ? 'diet-mark' : 'diet-mark nonveg');
    dietMark.setAttribute('title', item.veg ? 'Vegetarian' : 'Non-vegetarian');
    dietMark.setAttribute('aria-label', item.veg ? 'Vegetarian' : 'Non-vegetarian');
    media.appendChild(dietMark);

    if (qty === 0) {
      var quickBtn = el('button', 'quick-add-hover', '+ Quick Add · ' + formatINR(item.p));
      quickBtn.type = 'button';
      quickBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        addItemByName(item.n, 1);
      });
      media.appendChild(quickBtn);
    }

    var meta = el('div', 'product-meta');
    if (item.badge) {
      meta.appendChild(el('span', 'product-badge' + (item.spicy ? ' spicy' : ''), item.badge));
    }
    var top = el('div', 'product-top');

    var nameBtn = el('button', 'product-name', item.n);
    nameBtn.type = 'button';
    nameBtn.addEventListener('click', openDetails);
    top.appendChild(nameBtn);
    top.appendChild(el('span', 'product-price', formatINR(item.p)));

    var note = el('p', 'product-note', item.short);
    var action = el('div', 'product-action');

    if (qty > 0) {
      var stepper = el('div', 'card-stepper');
      stepper.setAttribute('aria-label', 'Quantity for ' + item.n);

      var decBtn = el('button', '', '\u2212');
      decBtn.type = 'button';
      decBtn.setAttribute('aria-label', 'Remove one ' + item.n);
      decBtn.addEventListener('click', function () { changeItemQty(item.n, -1); });

      var qtySpan = el('span', '', qty + ' in cart');

      var incBtn = el('button', '', '+');
      incBtn.type = 'button';
      incBtn.setAttribute('aria-label', 'Add one more ' + item.n);
      incBtn.addEventListener('click', function () { changeItemQty(item.n, 1); });

      stepper.appendChild(decBtn);
      stepper.appendChild(qtySpan);
      stepper.appendChild(incBtn);
      action.appendChild(stepper);
    } else {
      var addBtn = el('button', 'btn-card-add', 'Add');
      addBtn.type = 'button';
      addBtn.addEventListener('click', function () { addItemByName(item.n, 1); });
      action.appendChild(addBtn);
    }

    meta.appendChild(top);
    meta.appendChild(note);
    meta.appendChild(action);

    card.appendChild(media);
    card.appendChild(meta);
    return card;
  }

  /* ---------- Toast ---------- */
  function showToast(message) {
    var toast = $('#toast');
    if (!toast) return;
    toast.textContent = message;
    toast.hidden = false;
    requestAnimationFrame(function () { toast.classList.add('show'); });
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      toast.classList.remove('show');
      setTimeout(function () {
        if (!toast.classList.contains('show')) toast.hidden = true;
      }, 250);
    }, 2200);
  }

  /* ---------- History API Stack (Phone Back Button, NO table in state) ---------- */
  function pushModalHistory(kind) {
    state.historyDepth += 1;
    try {
      if (window.history && typeof window.history.pushState === 'function') {
        window.history.pushState({ modal: kind }, '');
      }
    } catch (e) {
      // Ignore history pushState errors
    }
  }

  function unwindHistory(steps) {
    if (steps <= 0) return;
    state.ignorePop = true;
    state.historyDepth = Math.max(0, state.historyDepth - steps);
    try {
      if (window.history && typeof window.history.go === 'function') {
        window.history.go(-steps);
      }
    } catch (e) {
      // Ignore history go errors
    }
    setTimeout(function () {
      state.ignorePop = false;
    }, 150);
  }

  function handlePopState() {
    if (state.ignorePop) {
      state.ignorePop = false;
      return;
    }
    if (state.payOpen) {
      state.historyDepth = Math.max(0, state.historyDepth - 1);
      hidePaymentModalDOM();
      return;
    }
    if (state.qvOpen) {
      state.historyDepth = Math.max(0, state.historyDepth - 1);
      hideQvModalDOM();
      return;
    }
    if (state.sheetOpen) {
      state.historyDepth = Math.max(0, state.historyDepth - 1);
      hideSheetModalDOM();
      return;
    }
    if (state.navOpen) {
      hideMobileNavDOM();
    }
  }

  /* ---------- Modal Visibility Helpers (zero inline styles) ---------- */
  function lockBodyScroll(locked) {
    if (!document.body || !document.body.classList) return;
    document.body.classList.toggle('no-scroll', locked);
  }

  function setSheetHeader(eyebrowText, titleText) {
    var eb = $('#sheet-eyebrow');
    var ti = $('#sheet-title');
    if (eb) eb.textContent = eyebrowText;
    if (ti) ti.textContent = titleText;
  }

  function openSheetModal(viewName) {
    state.lastFocusEl = document.activeElement;
    var sheet = $('#order-sheet');
    var backdrop = $('#sheet-backdrop');
    var wasOpen = state.sheetOpen;
    state.sheetOpen = true;
    if (!wasOpen) {
      pushModalHistory('sheet');
    }
    if (backdrop) {
      backdrop.hidden = false;
      requestAnimationFrame(function () { backdrop.classList.add('open'); });
    }
    if (sheet) {
      sheet.hidden = false;
      sheet.setAttribute('aria-hidden', 'false');
      requestAnimationFrame(function () { sheet.classList.add('open'); });
    }
    var bagBtn = $('#bag-open-btn');
    if (bagBtn) bagBtn.setAttribute('aria-expanded', 'true');
    lockBodyScroll(true);
    showSheetView(viewName);
    var closeBtn = $('#sheet-close-btn');
    if (closeBtn && typeof closeBtn.focus === 'function') closeBtn.focus();
  }

  function hideSheetModalDOM() {
    state.sheetOpen = false;
    state.sheetView = null;
    state.accountEditing = false;
    state.checkoutError = '';
    state.loginError = '';
    var sheet = $('#order-sheet');
    var backdrop = $('#sheet-backdrop');
    if (sheet) {
      sheet.classList.remove('open');
      sheet.setAttribute('aria-hidden', 'true');
      sheet.hidden = true;
    }
    if (backdrop) {
      backdrop.classList.remove('open');
      backdrop.hidden = true;
    }
    var bagBtn = $('#bag-open-btn');
    if (bagBtn) bagBtn.setAttribute('aria-expanded', 'false');
    if (!state.qvOpen && !state.payOpen && !state.navOpen) {
      lockBodyScroll(false);
    }
    if (state.lastFocusEl && typeof state.lastFocusEl.focus === 'function') {
      state.lastFocusEl.focus();
    }
  }

  function closeSheetViaUI() {
    var depthToPop = state.historyDepth;
    if (state.payOpen) hidePaymentModalDOM();
    hideSheetModalDOM();
    if (depthToPop > 0) unwindHistory(depthToPop);
  }

  function openMobileNav() {
    state.lastFocusEl = document.activeElement;
    state.navOpen = true;
    var nav = $('#mobile-nav');
    var bd = $('#mobile-nav-backdrop');
    if (bd) {
      bd.hidden = false;
      requestAnimationFrame(function () { bd.classList.add('open'); });
    }
    if (nav) {
      nav.classList.add('open');
      nav.setAttribute('aria-hidden', 'false');
    }
    var btn = $('#mobile-menu-open');
    if (btn) btn.setAttribute('aria-expanded', 'true');
    lockBodyScroll(true);
  }

  function hideMobileNavDOM() {
    state.navOpen = false;
    var nav = $('#mobile-nav');
    var bd = $('#mobile-nav-backdrop');
    if (nav) {
      nav.classList.remove('open');
      nav.setAttribute('aria-hidden', 'true');
    }
    if (bd) {
      bd.classList.remove('open');
      bd.hidden = true;
    }
    var btn = $('#mobile-menu-open');
    if (btn) btn.setAttribute('aria-expanded', 'false');
    if (!state.sheetOpen && !state.qvOpen && !state.payOpen) lockBodyScroll(false);
  }

  /* ---------- Checkout Gate Pipeline ---------- */
  function startCheckoutFlow() {
    ensureFreshCart();
    if (!state.cart.length) {
      state.pendingCheckout = false;
      openSheetModal('empty');
      return;
    }
    state.pendingCheckout = true;
    var table = getActiveTable();
    if (!table && state.orderMode !== 'takeaway') {
      openSheetModal('gate');
      return;
    }
    if (!state.user) {
      openSheetModal('login');
      return;
    }
    openSheetModal('checkout');
  }

  function openAccountFromNav() {
    state.pendingCheckout = false;
    state.accountEditing = false;
    state.loginError = '';
    if (state.user) {
      openSheetModal('account');
    } else {
      openSheetModal('login');
    }
  }

  /* ---------- Unified Sheet Views ---------- */
  function showSheetView(view) {
    state.sheetView = view;
    if (view === 'empty') renderEmptyCartView();
    else if (view === 'gate') renderOrderGateView();
    else if (view === 'login') renderLoginView();
    else if (view === 'account') renderAccountView();
    else if (view === 'checkout') renderCheckoutView();
    else if (view === 'receipt') renderReceiptView();
  }

  function renderEmptyCartView() {
    setSheetHeader('Cart', 'Your Cart');
    var body = $('#sheet-body');
    clearChildren(body);

    var wrap = el('div', 'sheet-center');
    wrap.appendChild(el('div', 'sheet-icon-circle', '\uD83D\uDECD\uFE0F'));
    wrap.appendChild(el('p', 'sheet-lead', 'Your cart is empty right now.'));
    wrap.appendChild(el('p', 'sheet-subnote', 'Add bowls, sourdough toast, coffee or bakes to get started.'));

    var actions = el('div', 'sheet-actions');
    var browseBtn = el('button', 'btn btn-primary btn-full', 'Browse the Menu');
    browseBtn.type = 'button';
    browseBtn.addEventListener('click', function () {
      closeSheetViaUI();
      var menu = $('#menu');
      if (menu && typeof menu.scrollIntoView === 'function') menu.scrollIntoView({ behavior: 'smooth' });
    });
    actions.appendChild(browseBtn);
    wrap.appendChild(actions);
    body.appendChild(wrap);
  }

  function renderOrderGateView() {
    setSheetHeader('Before You Order', 'Dine-In or Takeaway');
    var body = $('#sheet-body');
    clearChildren(body);

    var wrap = el('div', 'sheet-center');
    wrap.appendChild(el('div', 'sheet-icon-circle', '\uD83D\uDCF1'));
    wrap.appendChild(el('p', 'sheet-lead', 'For dine-in, please scan the QR code on your table using your phone camera.'));
    wrap.appendChild(el('p', 'sheet-subnote', 'Your selected cart items stay saved while you scan.'));

    var actions = el('div', 'sheet-actions');
    var takeawayBtn = el('button', 'btn btn-primary btn-full', 'Choose Takeaway');
    takeawayBtn.type = 'button';
    takeawayBtn.id = 'gate-takeaway-btn';
    takeawayBtn.addEventListener('click', function () {
      state.orderMode = 'takeaway';
      state.pendingCheckout = true;
      if (!state.user) {
        showSheetView('login');
      } else {
        showSheetView('checkout');
      }
    });

    var backBtn = el('button', 'btn btn-outline btn-full', 'Back to Menu');
    backBtn.type = 'button';
    backBtn.addEventListener('click', closeSheetViaUI);

    actions.appendChild(takeawayBtn);
    actions.appendChild(backBtn);
    wrap.appendChild(actions);
    body.appendChild(wrap);
  }

  function renderLoginView() {
    setSheetHeader('Account', 'Login');
    var body = $('#sheet-body');
    clearChildren(body);

    var form = el('form', 'sheet-form');
    form.id = 'login-form';
    form.noValidate = true;

    form.appendChild(el('p', 'sheet-subnote', 'Enter your name and 10-digit phone number to continue.'));

    var nameField = el('div', 'form-field');
    var nameLabel = el('label', '', 'Full name');
    nameLabel.setAttribute('for', 'login-name');
    var nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.id = 'login-name';
    nameInput.name = 'name';
    nameInput.placeholder = 'Your full name';
    nameInput.autocomplete = 'name';
    nameInput.required = true;
    nameField.appendChild(nameLabel);
    nameField.appendChild(nameInput);

    var phoneField = el('div', 'form-field');
    var phoneLabel = el('label', '', 'Phone number (10 digits)');
    phoneLabel.setAttribute('for', 'login-phone');
    var phoneInput = document.createElement('input');
    phoneInput.type = 'tel';
    phoneInput.id = 'login-phone';
    phoneInput.name = 'phone';
    phoneInput.placeholder = '9876543210';
    phoneInput.autocomplete = 'tel';
    phoneInput.inputMode = 'numeric';
    phoneInput.maxLength = 14;
    phoneInput.required = true;
    phoneField.appendChild(phoneLabel);
    phoneField.appendChild(phoneInput);

    form.appendChild(nameField);
    form.appendChild(phoneField);

    if (state.loginError) {
      form.appendChild(el('p', 'form-error', state.loginError));
    }

    var submitBtn = el('button', 'btn btn-primary btn-full', 'Login');
    submitBtn.type = 'submit';

    var backBtn = el('button', 'btn btn-outline btn-full', 'Back');
    backBtn.type = 'button';
    backBtn.addEventListener('click', closeSheetViaUI);

    form.appendChild(submitBtn);
    form.appendChild(backBtn);

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var nameVal = nameInput.value.trim();
      var phoneVal = cleanPhone(phoneInput.value);
      if (nameVal.length < 2) {
        state.loginError = 'Please enter your name.';
        renderLoginView();
        return;
      }
      if (!/^\d{10}$/.test(phoneVal)) {
        state.loginError = 'Please enter a valid 10-digit phone number.';
        renderLoginView();
        return;
      }
      state.loginError = '';
      saveUser(nameVal, phoneVal);
      showToast('Welcome, ' + nameVal.split(/\s+/)[0]);

      if (state.cart.length > 0) {
        var hasTableOrTakeaway = Boolean(getActiveTable()) || state.orderMode === 'takeaway';
        if (state.pendingCheckout || hasTableOrTakeaway) {
          showSheetView('checkout');
        } else {
          state.pendingCheckout = true;
          showSheetView('gate');
        }
      } else {
        showSheetView('account');
      }
    });

    body.appendChild(form);
  }

  function renderAccountView() {
    if (!state.user) {
      showSheetView('login');
      return;
    }
    setSheetHeader('Account', 'My Account');
    var body = $('#sheet-body');
    clearChildren(body);

    if (state.accountEditing) {
      var form = el('form', 'sheet-form');
      form.id = 'account-edit-form';
      form.noValidate = true;

      var nameField = el('div', 'form-field');
      var nameLabel = el('label', '', 'Full name');
      nameLabel.setAttribute('for', 'edit-name');
      var nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.id = 'edit-name';
      nameInput.value = state.user.name;
      nameInput.required = true;
      nameField.appendChild(nameLabel);
      nameField.appendChild(nameInput);

      var phoneField = el('div', 'form-field');
      var phoneLabel = el('label', '', 'Phone number (10 digits)');
      phoneLabel.setAttribute('for', 'edit-phone');
      var phoneInput = document.createElement('input');
      phoneInput.type = 'tel';
      phoneInput.id = 'edit-phone';
      phoneInput.value = state.user.phone;
      phoneInput.inputMode = 'numeric';
      phoneInput.maxLength = 14;
      phoneInput.required = true;
      phoneField.appendChild(phoneLabel);
      phoneField.appendChild(phoneInput);

      form.appendChild(nameField);
      form.appendChild(phoneField);

      if (state.loginError) {
        form.appendChild(el('p', 'form-error', state.loginError));
      }

      var saveBtn = el('button', 'btn btn-primary btn-full', 'Save Changes');
      saveBtn.type = 'submit';
      var cancelBtn = el('button', 'btn btn-outline btn-full', 'Cancel');
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', function () {
        state.accountEditing = false;
        state.loginError = '';
        renderAccountView();
      });

      form.appendChild(saveBtn);
      form.appendChild(cancelBtn);

      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var nextName = nameInput.value.trim();
        var nextPhone = cleanPhone(phoneInput.value);
        if (nextName.length < 2) {
          state.loginError = 'Please enter your name.';
          renderAccountView();
          return;
        }
        if (!/^\d{10}$/.test(nextPhone)) {
          state.loginError = 'Please enter a valid 10-digit phone number.';
          renderAccountView();
          return;
        }
        state.loginError = '';
        state.accountEditing = false;
        saveUser(nextName, nextPhone);
        showToast('Details updated');
        renderAccountView();
      });

      body.appendChild(form);
      return;
    }

    var card = el('div', 'account-card');
    var initial = state.user.name.charAt(0).toUpperCase() || 'U';
    card.appendChild(el('div', 'account-avatar', initial));
    var info = el('div', 'account-card-info');
    info.appendChild(el('h3', 'selectable', state.user.name));
    info.appendChild(el('p', 'account-card-phone selectable', '+91 ' + state.user.phone));
    info.appendChild(el('span', 'status-badge-green', 'Logged in'));
    card.appendChild(info);

    var actions = el('div', 'sheet-actions');
    var editBtn = el('button', 'btn btn-outline btn-full', 'Edit Details');
    editBtn.type = 'button';
    editBtn.addEventListener('click', function () {
      state.accountEditing = true;
      state.loginError = '';
      renderAccountView();
    });

    var logoutBtn = el('button', 'btn btn-danger-outline btn-full', 'Logout');
    logoutBtn.type = 'button';
    logoutBtn.addEventListener('click', logoutUser);

    actions.appendChild(editBtn);
    actions.appendChild(logoutBtn);

    body.appendChild(card);
    body.appendChild(actions);
  }

  function renderCheckoutView() {
    ensureFreshCart();
    if (!state.cart.length) {
      showSheetView('empty');
      return;
    }
    if (!state.user) {
      state.pendingCheckout = true;
      showSheetView('login');
      return;
    }

    setSheetHeader('Checkout', 'Your Order');
    var body = $('#sheet-body');
    clearChildren(body);

    // 1. Compact account strip (no redundant Name/Phone inputs)
    var strip = el('div', 'account-strip');
    var stripInfo = el('span', 'account-strip-info selectable', '\uD83D\uDC64 ' + state.user.name + ' \u00B7 ' + state.user.phone);
    var stripLogout = el('button', 'account-strip-logout', 'Logout');
    stripLogout.type = 'button';
    stripLogout.id = 'checkout-logout-btn';
    stripLogout.addEventListener('click', logoutUser);
    strip.appendChild(stripInfo);
    strip.appendChild(stripLogout);
    body.appendChild(strip);

    // 2. Order line items + Total
    var list = el('ul', 'bag-items');
    var total = 0;

    for (var i = 0; i < state.cart.length; i++) {
      var entry = state.cart[i];
      var item = findMenuItemByName(entry.name);
      if (!item) continue;
      var lineTotal = item.p * entry.qty;
      total += lineTotal;

      var li = el('li', 'bag-item');
      var validUrl = safeImageUrl(item.img);
      if (validUrl) {
        var thumb = document.createElement('img');
        thumb.src = validUrl;
        thumb.alt = item.n;
        thumb.className = 'bag-item-img';
        thumb.width = 56;
        thumb.height = 70;
        thumb.addEventListener('error', (function (itm, imgNode) {
          return function () {
            if (imgNode.parentNode) {
              imgNode.parentNode.replaceChild(el('div', 'bag-item-emoji', itm.i), imgNode);
            }
          };
        })(item, thumb));
        li.appendChild(thumb);
      } else {
        li.appendChild(el('div', 'bag-item-emoji', item.i));
      }

      var content = el('div', 'bag-item-content');
      var top = el('div', 'bag-item-top');
      top.appendChild(el('span', 'bag-item-name', item.n));
      top.appendChild(el('span', 'bag-item-price', formatINR(lineTotal)));

      var bottom = el('div', 'bag-item-bottom');
      var stepper = el('div', 'mini-stepper');
      var dec = el('button', '', '\u2212');
      dec.type = 'button';
      dec.setAttribute('aria-label', 'Decrease quantity of ' + item.n);
      dec.addEventListener('click', (function (nm) {
        return function () { changeItemQty(nm, -1); };
      })(item.n));

      var q = el('span', '', String(entry.qty));

      var inc = el('button', '', '+');
      inc.type = 'button';
      inc.setAttribute('aria-label', 'Increase quantity of ' + item.n);
      inc.addEventListener('click', (function (nm) {
        return function () { changeItemQty(nm, 1); };
      })(item.n));

      stepper.appendChild(dec);
      stepper.appendChild(q);
      stepper.appendChild(inc);

      var removeBtn = el('button', 'remove-btn', 'Remove');
      removeBtn.type = 'button';
      removeBtn.addEventListener('click', (function (nm) {
        return function () { removeItemByName(nm); };
      })(item.n));

      bottom.appendChild(stepper);
      bottom.appendChild(removeBtn);

      content.appendChild(top);
      content.appendChild(bottom);
      li.appendChild(content);
      list.appendChild(li);
    }

    body.appendChild(list);

    var totals = el('div', 'totals');
    var taxRow = el('div', 'total-row muted-row');
    taxRow.appendChild(el('span', '', 'Taxes & packaging'));
    taxRow.appendChild(el('span', '', 'Included'));
    var grandRow = el('div', 'total-row grand-total');
    grandRow.appendChild(el('span', '', 'Total'));
    grandRow.appendChild(el('span', '', formatINR(total)));
    totals.appendChild(taxRow);
    totals.appendChild(grandRow);
    body.appendChild(totals);

    // 3. Payment Method radio cards
    var payGroup = el('div', 'radio-group');
    payGroup.setAttribute('role', 'radiogroup');
    payGroup.setAttribute('aria-label', 'Payment Method');
    payGroup.appendChild(el('span', 'radio-group-title', 'Payment Method'));

    var options = [
      { value: 'Online Pay', label: 'Online Pay (UPI)', desc: 'Pay via PhonePe, Google Pay, Paytm or Card' },
      { value: 'Counter Pay', label: 'Counter Pay', desc: 'Pay directly at the counter on pickup' }
    ];

    for (var o = 0; o < options.length; o++) {
      var opt = options[o];
      var lbl = el('label', 'radio-card');
      var radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'checkoutPayment';
      radio.value = opt.value;
      radio.checked = state.selectedPayment === opt.value;
      radio.addEventListener('change', (function (val) {
        return function () { state.selectedPayment = val; };
      })(opt.value));

      var txt = el('span', 'radio-card-text');
      txt.appendChild(el('strong', '', opt.label));
      txt.appendChild(el('small', '', opt.desc));

      lbl.appendChild(radio);
      lbl.appendChild(txt);
      payGroup.appendChild(lbl);
    }

    body.appendChild(payGroup);

    if (state.checkoutError) {
      body.appendChild(el('p', 'form-error', state.checkoutError));
    }

    // 4. Actions
    var actions = el('div', 'sheet-actions');
    var placeBtn = el('button', 'btn btn-primary btn-full', state.submitting ? 'Placing order...' : 'Place Order');
    placeBtn.type = 'button';
    placeBtn.id = 'place-order-btn';
    placeBtn.disabled = state.submitting;
    placeBtn.addEventListener('click', submitOrder);

    var backBtn = el('button', 'btn btn-outline btn-full', 'Back to Menu');
    backBtn.type = 'button';
    backBtn.addEventListener('click', closeSheetViaUI);

    actions.appendChild(placeBtn);
    actions.appendChild(backBtn);
    body.appendChild(actions);
  }

  /* ---------- Order Submission ---------- */
  function submitOrder() {
    if (state.submitting) return;
    ensureFreshCart();
    if (!state.cart.length) {
      showSheetView('empty');
      return;
    }

    // Re-check table TTL right before submitting.
    var activeTable = getActiveTable();
    if (!activeTable && state.orderMode !== 'takeaway') {
      state.checkoutError = '';
      showSheetView('gate');
      return;
    }

    if (!state.user) {
      state.pendingCheckout = true;
      showSheetView('login');
      return;
    }

    var tableToSend = activeTable || '';
    var itemsPayload = [];
    var receiptItems = [];
    var computedTotal = 0;

    for (var i = 0; i < state.cart.length; i++) {
      var entry = state.cart[i];
      var item = findMenuItemByName(entry.name);
      if (!item) continue;
      itemsPayload.push({ name: item.n, qty: entry.qty });
      receiptItems.push({ name: item.n, qty: entry.qty, price: item.p });
      computedTotal += item.p * entry.qty;
    }

    var paymentMode = state.selectedPayment === 'Counter Pay' ? 'Counter Pay' : 'Online Pay';
    var paymentStatus = paymentMode === 'Counter Pay' ? 'Pending (Counter)' : 'Pending (Online)';

    if (!state.pendingRid) {
      state.pendingRid = generateRid();
    }

    var bodyPayload = {
      name: state.user.name,
      phone: state.user.phone,
      table: tableToSend,
      consent: false,
      payment: paymentMode,
      paymentStatus: paymentStatus,
      rid: state.pendingRid,
      items: itemsPayload
    };

    if (isDemoMode) {
      var demoId = 'CA' + String(Math.floor(1000 + Math.random() * 9000));
      finalizeOrderSuccess({
        id: demoId,
        total: computedTotal,
        items: receiptItems,
        payment: paymentMode,
        paymentStatus: 'Pending',
        paymentMethod: '',
        paymentRef: '',
        tableForApi: tableToSend,
        demo: true
      });
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      state.checkoutError = 'You appear to be offline. Please check your connection and try again.';
      renderCheckoutView();
      return;
    }

    state.submitting = true;
    state.checkoutError = '';
    renderCheckoutView();

    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, ORDER_TIMEOUT_MS) : null;

    var fetchOpts = {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify(bodyPayload)
    };
    if (controller) fetchOpts.signal = controller.signal;

    fetch(CONFIG.apiUrl, fetchOpts)
      .then(function (res) {
        if (!res.ok) throw new Error('Server returned an error.');
        return res.json();
      })
      .then(function (data) {
        if (timer) clearTimeout(timer);
        state.submitting = false;
        if (!data || data.ok === false || !data.id) {
          state.checkoutError = (data && data.error) ? String(data.error) : 'Could not place your order. Please try again.';
          renderCheckoutView();
          return;
        }
        finalizeOrderSuccess({
          id: String(data.id),
          total: isFinite(Number(data.total)) ? Math.round(Number(data.total)) : computedTotal,
          items: receiptItems,
          payment: paymentMode,
          paymentStatus: 'Pending',
          paymentMethod: '',
          paymentRef: '',
          tableForApi: tableToSend,
          demo: false
        });
      })
      .catch(function (err) {
        if (timer) clearTimeout(timer);
        state.submitting = false;
        if (err && err.name === 'AbortError') {
          state.checkoutError = 'The request timed out. Please try again.';
        } else {
          state.checkoutError = 'Could not reach the kitchen right now. Please try again.';
        }
        renderCheckoutView();
      });
  }

  function finalizeOrderSuccess(orderRecord) {
    orderRecord.timestamp = new Date().toLocaleString('en-IN', {
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit'
    });
    state.lastOrder = orderRecord;
    state.orderMode = null;
    state.pendingCheckout = false;
    state.checkoutError = '';
    clearCartCompletely();
    showSheetView('receipt');
  }

  /* ---------- Receipt View (NEVER displays table number) ---------- */
  function renderReceiptView() {
    var order = state.lastOrder;
    if (!order) {
      showSheetView('empty');
      return;
    }

    setSheetHeader('Receipt', order.paymentStatus === 'Paid' ? 'Order Confirmed' : 'Order Placed');
    var body = $('#sheet-body');
    clearChildren(body);

    var head = el('div', 'receipt-head');
    head.appendChild(el('div', 'sheet-icon-circle success', '\u2713'));
    head.appendChild(el('span', 'receipt-ref selectable', order.id));
    head.appendChild(el('p', 'receipt-time', order.timestamp));
    if (order.demo) {
      head.appendChild(el('span', 'receipt-demo-note', 'Demo mode — sample order preview'));
    }
    body.appendChild(head);

    var isPaid = order.paymentStatus === 'Paid';
    var badgeText = 'Payment: ' + order.payment + ' \u00B7 ' + (isPaid ? 'Paid' : 'Pending');
    body.appendChild(el('div', 'payment-badge ' + (isPaid ? 'paid' : 'pending'), badgeText));

    var itemsList = el('ul', 'receipt-items');
    for (var i = 0; i < order.items.length; i++) {
      var itm = order.items[i];
      var li = el('li', 'receipt-item');
      li.appendChild(el('span', '', itm.qty + ' \u00D7 ' + itm.name));
      li.appendChild(el('span', 'receipt-item-price', formatINR(itm.price * itm.qty)));
      itemsList.appendChild(li);
    }
    body.appendChild(itemsList);

    var totalRow = el('div', 'total-row grand-total');
    totalRow.appendChild(el('span', '', 'Total'));
    totalRow.appendChild(el('span', '', formatINR(order.total)));
    body.appendChild(totalRow);

    if (isPaid) {
      if (order.paymentRef) {
        body.appendChild(el('p', 'receipt-pay-ref selectable', 'Ref: ' + order.paymentRef + (order.paymentMethod ? ' \u00B7 ' + order.paymentMethod : '')));
      }
      body.appendChild(el('p', 'receipt-msg success-msg', 'Payment successful. Thank you for your order!'));
    } else if (order.payment === 'Counter Pay') {
      body.appendChild(el('p', 'receipt-msg', 'Please pay at the counter.'));
    } else {
      body.appendChild(el('p', 'receipt-msg', 'Complete your online payment below.'));
    }

    var actions = el('div', 'sheet-actions receipt-actions');
    if (!isPaid && order.payment === 'Online Pay') {
      var payBtn = el('button', 'btn btn-accent btn-full', 'Pay ' + formatINR(order.total));
      payBtn.type = 'button';
      payBtn.id = 'receipt-pay-btn';
      payBtn.addEventListener('click', openPaymentModal);
      actions.appendChild(payBtn);

      var upiHref = buildUpiPayUrl(order.id, order.total);
      if (upiHref) {
        var upiLink = el('a', 'btn btn-outline btn-full', 'Open UPI App');
        upiLink.href = upiHref;
        actions.appendChild(upiLink);
      }
    }

    var newOrderBtn = el('button', 'btn btn-outline btn-full', 'New Order');
    newOrderBtn.type = 'button';
    newOrderBtn.id = 'new-order-btn';
    newOrderBtn.addEventListener('click', function () {
      state.lastOrder = null;
      state.orderMode = null;
      state.pendingCheckout = false;
      clearCartCompletely();
      closeSheetViaUI();
    });

    actions.appendChild(newOrderBtn);
    body.appendChild(actions);
  }

  /* ---------- Sample Phone Payment Sheet (Depth 2) ---------- */
  function openPaymentModal() {
    if (!state.lastOrder || state.lastOrder.paymentStatus === 'Paid') return;
    state.payOpen = true;
    pushModalHistory('payment');

    var title = $('#pay-title');
    if (title) title.textContent = CONFIG.cafeName + ' Pay';
    var meta = $('#pay-order-meta');
    if (meta) meta.textContent = 'Order ' + state.lastOrder.id;
    var amt = $('#pay-amount');
    if (amt) amt.textContent = formatINR(state.lastOrder.total);
    var submit = $('#pay-submit-btn');
    if (submit) submit.textContent = 'Pay ' + formatINR(state.lastOrder.total);

    var modal = $('#pay-modal');
    var bd = $('#pay-backdrop');
    if (bd) {
      bd.hidden = false;
      requestAnimationFrame(function () { bd.classList.add('open'); });
    }
    if (modal) {
      modal.hidden = false;
      modal.setAttribute('aria-hidden', 'false');
      requestAnimationFrame(function () { modal.classList.add('open'); });
    }
    var closeBtn = $('#pay-close-btn');
    if (closeBtn && typeof closeBtn.focus === 'function') closeBtn.focus();
  }

  function hidePaymentModalDOM() {
    state.payOpen = false;
    var modal = $('#pay-modal');
    var bd = $('#pay-backdrop');
    if (modal) {
      modal.classList.remove('open');
      modal.setAttribute('aria-hidden', 'true');
      modal.hidden = true;
    }
    if (bd) {
      bd.classList.remove('open');
      bd.hidden = true;
    }
  }

  function closePaymentViaUI() {
    if (!state.payOpen) return;
    hidePaymentModalDOM();
    if (state.historyDepth > 1) {
      unwindHistory(1);
    } else if (state.historyDepth > 0) {
      unwindHistory(state.historyDepth);
    }
  }

  function confirmSamplePayment(e) {
    e.preventDefault();
    if (!state.lastOrder) return;

    var selectedRadio = $('input[name="payMethod"]:checked', $('#pay-form'));
    var method = selectedRadio ? selectedRadio.value : 'PhonePe / UPI';
    var digits = String(Math.floor(100000 + Math.random() * 900000));
    var paymentRef = 'pay_DEMO' + digits;

    state.lastOrder.paymentStatus = 'Paid';
    state.lastOrder.paymentMethod = method;
    state.lastOrder.paymentRef = paymentRef;

    closePaymentViaUI();
    renderReceiptView();
    showToast('Payment successful');

    if (!isDemoMode) {
      var updatePayload = {
        action: 'payment',
        id: state.lastOrder.id,
        table: state.lastOrder.tableForApi || '',
        payment: 'Online Pay',
        paymentMethod: method,
        paymentStatus: 'Paid',
        paymentRef: paymentRef
      };
      try {
        fetch(CONFIG.apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain' },
          body: JSON.stringify(updatePayload)
        }).catch(function () {
          // Non-blocking payment update
        });
      } catch (err) {
        // Non-blocking
      }
    }
  }

  /* ---------- Quick View Modal ---------- */
  function openQuickView(name) {
    var item = findMenuItemByName(name);
    if (!item) return;

    state.lastFocusEl = document.activeElement;
    var selectedQty = 1;
    var container = $('#qv-content');
    clearChildren(container);

    var photoWrap = el('div', 'qv-photo');
    photoWrap.appendChild(createMenuImage(item, null));

    var body = el('div', 'qv-body');
    var eyebrowText = (item.badge || (item.c === 'bowls' ? 'Kitchen Bowl' : item.c === 'coffee' ? 'Coffee Bar' : 'Sweet Bake')) + ' \u00B7 ' + (item.veg ? 'Veg' : 'Non-Veg');
    body.appendChild(el('span', 'eyebrow', eyebrowText));

    var title = el('h2', 'qv-title', item.n);
    title.id = 'qv-title';
    body.appendChild(title);

    var priceRow = el('div', 'qv-price-row');
    priceRow.appendChild(el('span', 'qv-price', formatINR(item.p)));
    priceRow.appendChild(el('span', 'qv-tax', 'Inclusive of all taxes'));
    body.appendChild(priceRow);

    body.appendChild(el('p', 'qv-desc', item.d));

    if (item.tags && item.tags.length) {
      var tagsWrap = el('div', 'qv-tags');
      for (var t = 0; t < item.tags.length; t++) {
        tagsWrap.appendChild(el('span', 'qv-tag', item.tags[t]));
      }
      body.appendChild(tagsWrap);
    }

    var actions = el('div', 'qv-actions');
    var qtyBox = el('div', 'qv-qty');
    var decBtn = el('button', '', '\u2212');
    decBtn.type = 'button';
    decBtn.setAttribute('aria-label', 'Decrease quantity');
    var qtyVal = el('span', '', String(selectedQty));
    var incBtn = el('button', '', '+');
    incBtn.type = 'button';
    incBtn.setAttribute('aria-label', 'Increase quantity');
    qtyBox.appendChild(decBtn);
    qtyBox.appendChild(qtyVal);
    qtyBox.appendChild(incBtn);

    var addBtn = el('button', 'btn btn-primary', 'Add to Order \u00B7 ' + formatINR(item.p));
    addBtn.type = 'button';

    decBtn.addEventListener('click', function () {
      if (selectedQty > 1) {
        selectedQty -= 1;
        qtyVal.textContent = String(selectedQty);
        addBtn.textContent = 'Add to Order \u00B7 ' + formatINR(item.p * selectedQty);
      }
    });
    incBtn.addEventListener('click', function () {
      if (selectedQty < 20) {
        selectedQty += 1;
        qtyVal.textContent = String(selectedQty);
        addBtn.textContent = 'Add to Order \u00B7 ' + formatINR(item.p * selectedQty);
      }
    });
    addBtn.addEventListener('click', function () {
      addItemByName(item.n, selectedQty);
      closeQvViaUI();
    });

    actions.appendChild(qtyBox);
    actions.appendChild(addBtn);
    body.appendChild(actions);

    container.appendChild(photoWrap);
    container.appendChild(body);

    state.qvOpen = true;
    pushModalHistory('qv');

    var modal = $('#qv-modal');
    var bd = $('#qv-backdrop');
    if (bd) {
      bd.hidden = false;
      requestAnimationFrame(function () { bd.classList.add('open'); });
    }
    if (modal) {
      modal.hidden = false;
      modal.setAttribute('aria-hidden', 'false');
      requestAnimationFrame(function () { modal.classList.add('open'); });
    }
    lockBodyScroll(true);
    var closeBtn = $('#qv-close-btn');
    if (closeBtn && typeof closeBtn.focus === 'function') closeBtn.focus();
  }

  function hideQvModalDOM() {
    state.qvOpen = false;
    var modal = $('#qv-modal');
    var bd = $('#qv-backdrop');
    if (modal) {
      modal.classList.remove('open');
      modal.setAttribute('aria-hidden', 'true');
      modal.hidden = true;
    }
    if (bd) {
      bd.classList.remove('open');
      bd.hidden = true;
    }
    if (!state.sheetOpen && !state.payOpen && !state.navOpen) lockBodyScroll(false);
    if (state.lastFocusEl && typeof state.lastFocusEl.focus === 'function') {
      state.lastFocusEl.focus();
    }
  }

  function closeQvViaUI() {
    if (!state.qvOpen) return;
    hideQvModalDOM();
    if (state.historyDepth > 0) unwindHistory(1);
  }

  /* ---------- Utilities ---------- */
  function setCategoryFilter(filter, shouldScroll) {
    state.activeFilter = filter;
    $$('.filter-tab').forEach(function (tab) {
      var active = tab.getAttribute('data-filter') === filter;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    });
    renderMenu();
    if (shouldScroll) {
      var menu = $('#menu');
      if (menu && typeof menu.scrollIntoView === 'function') {
        menu.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  }

  function copyText(text, msg) {
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        function () { showToast(msg); },
        function () { showToast('Copy unavailable'); }
      );
    } else {
      showToast('Copy unavailable');
    }
  }

  function updateOpenStatus() {
    var pill = $('#open-status');
    var text = $('#open-status-text');
    if (!pill || !text) return;
    var hour = new Date().getHours();
    var isOpen = hour >= CONFIG.openHour && hour < CONFIG.closeHour;
    if (isOpen) {
      pill.classList.remove('closed');
      text.textContent = 'Open now \u00B7 Closes at 10:00 pm';
    } else {
      pill.classList.add('closed');
      text.textContent = 'Closed now \u00B7 Opens daily at 8:00 am';
    }
  }

  function applyBrandConfig() {
    var hb = $('#header-brand-name');
    var mb = $('#mobile-brand-name');
    var fb = $('#footer-brand-name');
    if (hb) hb.textContent = CONFIG.cafeName;
    if (mb) mb.textContent = CONFIG.cafeName;
    if (fb) fb.textContent = CONFIG.cafeName;
  }

  function initScrollReveal() {
    var nodes = $$('.reveal');
    var prefersReduced = false;
    try {
      prefersReduced = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {
      prefersReduced = false;
    }
    if (prefersReduced || typeof IntersectionObserver === 'undefined') {
      nodes.forEach(function (n) { n.classList.add('in'); });
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('in');
          io.unobserve(entry.target);
        }
      });
    }, { threshold: 0.1, rootMargin: '0px 0px -24px 0px' });
    nodes.forEach(function (n) { io.observe(n); });
  }

  function bindEvents() {
    var header = $('#site-header');
    if (header) {
      window.addEventListener('scroll', function () {
        header.classList.toggle('scrolled', window.scrollY > 18);
      }, { passive: true });
    }

    window.addEventListener('popstate', handlePopState);

    var on = function (sel, evt, fn) {
      var node = $(sel);
      if (node) node.addEventListener(evt, fn);
    };

    on('#bag-open-btn', 'click', startCheckoutFlow);
    on('#floating-bag-bar', 'click', startCheckoutFlow);
    on('#visit-open-bag', 'click', startCheckoutFlow);
    on('#footer-open-bag', 'click', startCheckoutFlow);

    on('#sheet-close-btn', 'click', closeSheetViaUI);
    on('#sheet-backdrop', 'click', closeSheetViaUI);

    on('#qv-close-btn', 'click', closeQvViaUI);
    on('#qv-backdrop', 'click', closeQvViaUI);

    on('#pay-close-btn', 'click', closePaymentViaUI);
    on('#pay-cancel-btn', 'click', closePaymentViaUI);
    on('#pay-backdrop', 'click', closePaymentViaUI);
    on('#pay-form', 'submit', confirmSamplePayment);

    on('#nav-account-btn', 'click', openAccountFromNav);
    on('#nav-logout-btn', 'click', logoutUser);

    on('#mobile-menu-open', 'click', openMobileNav);
    on('#mobile-menu-close', 'click', hideMobileNavDOM);
    on('#mobile-nav-backdrop', 'click', hideMobileNavDOM);
    on('#mobile-account-btn', 'click', function () {
      hideMobileNavDOM();
      openAccountFromNav();
    });
    on('#mobile-logout-btn', 'click', function () {
      hideMobileNavDOM();
      logoutUser();
    });

    $$('[data-close-nav]').forEach(function (link) {
      link.addEventListener('click', hideMobileNavDOM);
    });

    on('#menu-retry-btn', 'click', fetchMenuFromApi);

    $$('.filter-tab').forEach(function (tab) {
      tab.addEventListener('click', function () {
        setCategoryFilter(tab.getAttribute('data-filter'), false);
      });
    });

    $$('[data-filter-jump]').forEach(function (node) {
      node.addEventListener('click', function (e) {
        e.preventDefault();
        setCategoryFilter(node.getAttribute('data-filter-jump'), true);
      });
    });

    on('#menu-search', 'input', function (e) {
      state.searchQuery = e.target.value;
      renderMenu();
    });
    on('#menu-sort', 'change', function (e) {
      state.sortMode = e.target.value;
      renderMenu();
    });
    on('#reset-filters-btn', 'click', function () {
      state.searchQuery = '';
      var s = $('#menu-search');
      if (s) s.value = '';
      state.sortMode = 'featured';
      var sr = $('#menu-sort');
      if (sr) sr.value = 'featured';
      setCategoryFilter('all', false);
    });

    on('#copy-address-btn', 'click', function () {
      copyText(CONFIG.address, 'Address copied');
    });

    $$('[data-quick-add-name]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        addItemByName(btn.getAttribute('data-quick-add-name'), 1);
      });
    });

    on('#newsletter-form', 'submit', function (e) {
      e.preventDefault();
      var input = $('#newsletter-email');
      var feedback = $('#newsletter-feedback');
      if (!input || !feedback) return;
      var email = input.value.trim();
      var valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
      if (!valid) {
        feedback.textContent = 'Please enter a valid email address.';
        feedback.classList.add('error');
        return;
      }
      feedback.classList.remove('error');
      feedback.textContent = "You're in — watch out for our next drop.";
      input.value = '';
    });

    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (state.payOpen) closePaymentViaUI();
      else if (state.qvOpen) closeQvViaUI();
      else if (state.sheetOpen) closeSheetViaUI();
      else if (state.navOpen) hideMobileNavDOM();
    });
  }

  function init() {
    initTableFromUrl();
    getActiveTable();
    loadCart();
    loadUser();
    applyBrandConfig();
    renderNavAccount();
    updateOpenStatus();
    bindEvents();
    fetchMenuFromApi();
    initScrollReveal();
  }

  // Expose minimal pure helper namespace for sandbox verification (zero table leak)
  if (typeof window !== 'undefined') {
    window.__CAFE_HELPERS__ = {
      safeImageUrl: safeImageUrl,
      safeIframeUrl: safeIframeUrl,
      parseTableNumber: parseTableNumber
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
