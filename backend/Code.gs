/**
 * Sage & Spoon Cafe — Google Apps Script Ordering Backend
 *
 * Deploy steps:
 * 1. Open Google Sheets and create a new spreadsheet.
 * 2. Extensions -> Apps Script -> paste this file into Code.gs.
 * 3. Set OWNER_EMAIL below (optional) and run setup() once.
 * 4. Deploy -> New deployment -> Web app:
 *    - Execute as: Me
 *    - Who has access: Anyone
 * 5. Copy the Web App URL (https://script.google.com/macros/s/.../exec) into
 *    Vercel environment variable API_URL and redeploy.
 */

const CAFE_NAME = 'Sage & Spoon';
const OWNER_EMAIL = ''; // e.g. 'orders@yourdomain.com' (leave empty to skip email alerts)
const MAX_TABLE = 50;
// Raise temporarily during heavy testing, then set back to 5-10 for production launch.
const MAX_ORDERS_PER_HOUR = 10;

const MENU_SHEET_NAME = 'Menu';
const ORDERS_SHEET_NAME = 'Orders';

const MENU_HEADERS = [
  'Category',
  'Name',
  'Description',
  'Price',
  'Icon',
  'Image URL',
  'Available'
];

// Exact 13 columns for Orders tab
const ORDERS_HEADERS = [
  'Time',
  'Order ID',
  'Table',
  'Name',
  'Phone',
  'Items',
  'Total',
  'Status',
  'Payment Mode',
  'Payment Status',
  'Payment Method',
  'Payment Ref',
  'RID'
];

const SEED_MENU = [
  ['bowls', 'Green garden bowl', 'Crisp baby greens layered with fanned ripe avocado, shelled edamame, shaved cucumber ribbons, charred zucchini rounds, toasted pumpkin seeds, fresh lemon and house herb vinaigrette.', 260, '🥗', '', 'Yes'],
  ['bowls', 'Chickpea rice bowl', 'Fluffy herb-infused basmati rice topped with golden roasted spiced chickpeas, charred zucchini, crisp cucumber, pickled red onion ribbons, cilantro and creamy sesame tahini drizzle.', 240, '🍛', '', 'Yes'],
  ['bowls', 'Avocado toast', 'Two thick slices of toasted country sourdough generously topped with smashed ripe avocado, thin pink radish slices, delicate microgreens, toasted sesame seeds and flaky sea salt.', 220, '🥑', '', 'Yes'],
  ['bowls', 'Grilled paneer sandwich', 'Golden-seared spiced paneer folded with fresh mint-coriander chutney, caramelized onions, crisp baby spinach and lightly melted cheese, pressed crisp on rustic sourdough.', 190, '🥪', '', 'Yes'],
  ['coffee', 'Cappuccino', 'Balanced double espresso pulled from freshly roasted small-batch beans, topped with glossy, silky-sweet steamed microfoam and rosetta latte art in stoneware.', 150, '☕', '', 'Yes'],
  ['coffee', 'Cold coffee', 'Smooth bold espresso swirled generously over chilled creamy milk and crystal-clear ice cubes in a tall fluted glass — refreshing, balanced and gently sweet.', 170, '🧋', '', 'Yes'],
  ['sweet', 'Baked cheesecake', 'Slow-baked in small batches until delicately caramelized at the edge and velvety smooth through the center. Served chilled with a sprig of fresh mint.', 210, '🍰', '', 'Yes'],
  ['sweet', 'Banana pancakes', 'Three fluffy golden pancakes stacked high with caramelized banana slices, crushed roasted walnuts, a pat of cultured butter and glossy amber maple drizzle.', 200, '🥞', '', 'Yes']
];

function setup() {
  ensureMenuSheet_();
  ensureOrdersSheet_();
  return 'Setup complete for ' + CAFE_NAME;
}

function ensureMenuSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(MENU_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(MENU_SHEET_NAME);
    sheet.getRange(1, 1, 1, MENU_HEADERS.length).setValues([MENU_HEADERS]);
    sheet.getRange(1, 1, 1, MENU_HEADERS.length).setFontWeight('bold');
    sheet.getRange(2, 1, SEED_MENU.length, MENU_HEADERS.length).setValues(SEED_MENU);
    return sheet;
  }
  ensureHeaders_(sheet, MENU_HEADERS);
  if (sheet.getLastRow() === 1) {
    sheet.getRange(2, 1, SEED_MENU.length, MENU_HEADERS.length).setValues(SEED_MENU);
  }
  return sheet;
}

function ensureOrdersSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(ORDERS_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(ORDERS_SHEET_NAME);
    sheet.getRange(1, 1, 1, ORDERS_HEADERS.length).setValues([ORDERS_HEADERS]);
    sheet.getRange(1, 1, 1, ORDERS_HEADERS.length).setFontWeight('bold');
    sheet.getRange('E:E').setNumberFormat('@');
    return sheet;
  }
  ensureHeaders_(sheet, ORDERS_HEADERS);
  sheet.getRange('E:E').setNumberFormat('@');
  return sheet;
}

function ensureHeaders_(sheet, requiredHeaders) {
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const existing = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (v) {
    return String(v || '').trim();
  });
  let colCursor = existing.filter(function (v) { return v !== ''; }).length;
  for (let i = 0; i < requiredHeaders.length; i++) {
    const h = requiredHeaders[i];
    if (existing.indexOf(h) === -1) {
      colCursor += 1;
      sheet.getRange(1, colCursor).setValue(h).setFontWeight('bold');
      existing.push(h);
    }
  }
}

function safeCell_(val) {
  const str = String(val === null || val === undefined ? '' : val);
  if (/^[=+\-@\t\r]/.test(str)) {
    return "'" + str;
  }
  return str;
}

function sanitizeHttpsUrl_(raw) {
  const url = String(raw || '').trim();
  if (!url) return '';
  if (/^https:\/\/[^\s]+$/i.test(url)) return url;
  return '';
}

function parseTable_(raw) {
  const s = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!s || s.indexOf('-') !== -1) return 'Takeaway';
  const digits = s.replace(/\D+/g, '');
  if (!digits) return 'Takeaway';
  const num = parseInt(digits, 10);
  if (!isFinite(num) || num < 1 || num > MAX_TABLE) return 'Takeaway';
  return String(num);
}

function cleanPhone_(raw) {
  const digits = String(raw || '').replace(/\D+/g, '');
  if (digits.length === 12 && digits.indexOf('91') === 0) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.indexOf('0') === 0) {
    return digits.slice(1);
  }
  return digits;
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getHeaderIndexMap_(sheet) {
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  const map = {};
  for (let i = 0; i < headers.length; i++) {
    const key = String(headers[i] || '').trim();
    if (key) map[key] = i;
  }
  return map;
}

function doGet(e) {
  const action = e && e.parameter ? String(e.parameter.action || '').trim().toLowerCase() : '';
  if (action !== 'menu') {
    return jsonResponse_({ ok: true, service: CAFE_NAME + ' API' });
  }

  const sheet = ensureMenuSheet_();
  const rows = sheet.getDataRange().getValues();
  if (rows.length < 2) {
    return jsonResponse_({ menu: [] });
  }

  const h = getHeaderIndexMap_(sheet);
  const menu = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const available = String(row[h['Available']] || '').trim().toLowerCase();
    if (available !== 'yes') continue;
    const name = String(row[h['Name']] || '').trim();
    const price = Number(row[h['Price']]);
    if (!name || !isFinite(price) || price <= 0) continue;

    menu.push({
      c: String(row[h['Category']] || 'bowls').trim().toLowerCase(),
      n: name,
      d: String(row[h['Description']] || '').trim(),
      p: Math.round(price),
      i: String(row[h['Icon']] || '🥗').trim(),
      img: sanitizeHttpsUrl_(row[h['Image URL']])
    });
  }

  return jsonResponse_({ menu: menu });
}

function doPost(e) {
  let payload;
  try {
    const rawBody = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    payload = JSON.parse(rawBody);
  } catch (err) {
    return jsonResponse_({ ok: false, error: 'Invalid request body. Please try again.' });
  }

  if (!payload || typeof payload !== 'object') {
    return jsonResponse_({ ok: false, error: 'Invalid order data.' });
  }

  if (payload.action === 'payment') {
    return handlePaymentUpdate_(payload);
  }

  return handleOrderCreate_(payload);
}

function handlePaymentUpdate_(payload) {
  const orderId = String(payload.id || '').trim();
  const paymentRef = String(payload.paymentRef || '').trim();
  const paymentMethod = String(payload.paymentMethod || '').trim().slice(0, 60);
  const paymentStatus = String(payload.paymentStatus || 'Paid').trim().slice(0, 40);

  if (!orderId || !paymentRef) {
    return jsonResponse_({ ok: false, error: 'Missing payment reference or order ID.' });
  }

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    const sheet = ensureOrdersSheet_();
    const map = getHeaderIndexMap_(sheet);
    const lastRow = sheet.getLastRow();
    if (lastRow < 2) {
      return jsonResponse_({ ok: false, error: 'Order not found.' });
    }

    const idCol = map['Order ID'] + 1;
    const ids = sheet.getRange(2, idCol, lastRow - 1, 1).getValues();
    let targetRow = -1;
    for (let i = ids.length - 1; i >= 0; i--) {
      if (String(ids[i][0] || '').trim() === orderId) {
        targetRow = i + 2;
        break;
      }
    }

    if (targetRow === -1) {
      return jsonResponse_({ ok: false, error: 'Order not found.' });
    }

    if (map['Payment Status'] !== undefined) {
      sheet.getRange(targetRow, map['Payment Status'] + 1).setValue(safeCell_(paymentStatus));
    }
    if (map['Payment Method'] !== undefined) {
      sheet.getRange(targetRow, map['Payment Method'] + 1).setValue(safeCell_(paymentMethod));
    }
    if (map['Payment Ref'] !== undefined) {
      sheet.getRange(targetRow, map['Payment Ref'] + 1).setValue(safeCell_(paymentRef));
    }

    return jsonResponse_({
      ok: true,
      id: orderId,
      paymentStatus: paymentStatus,
      paymentMethod: paymentMethod,
      paymentRef: paymentRef
    });
  } catch (err) {
    return jsonResponse_({ ok: false, error: 'Could not update payment right now. Please try again.' });
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}

function handleOrderCreate_(payload) {
  const name = String(payload.name || '').trim().slice(0, 80);
  const phone = cleanPhone_(payload.phone);
  const rid = String(payload.rid || '').trim().slice(0, 80);
  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  const paymentMode = payload.payment === 'Counter Pay' ? 'Counter Pay' : 'Online Pay';
  const paymentStatus = paymentMode === 'Counter Pay' ? 'Pending (Counter)' : 'Pending (Online)';
  const tableLabel = parseTable_(payload.table);

  if (!name || name.length < 2) {
    return jsonResponse_({ ok: false, error: 'Please enter a valid customer name.' });
  }
  if (!/^\d{10}$/.test(phone)) {
    return jsonResponse_({ ok: false, error: 'Please enter a valid 10-digit phone number.' });
  }
  if (!rawItems.length) {
    return jsonResponse_({ ok: false, error: 'Your cart is empty.' });
  }

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);

    // 5-minute RID deduplication
    const cache = CacheService.getScriptCache();
    if (rid) {
      const cached = cache.get('rid_' + rid);
      if (cached) {
        return jsonResponse_(JSON.parse(cached));
      }
    }

    const menuSheet = ensureMenuSheet_();
    const menuRows = menuSheet.getDataRange().getValues();
    const menuMap = getHeaderIndexMap_(menuSheet);
    const priceByName = {};
    for (let r = 1; r < menuRows.length; r++) {
      const row = menuRows[r];
      const avail = String(row[menuMap['Available']] || '').trim().toLowerCase();
      if (avail !== 'yes') continue;
      const itemName = String(row[menuMap['Name']] || '').trim();
      const price = Number(row[menuMap['Price']]);
      if (itemName && isFinite(price) && price > 0) {
        priceByName[itemName.toLowerCase()] = { name: itemName, price: Math.round(price) };
      }
    }

    // Never trust browser prices; compute total from Sheet only.
    const verifiedItems = [];
    let total = 0;
    for (let i = 0; i < rawItems.length; i++) {
      const entry = rawItems[i];
      const key = String(entry && entry.name || '').trim().toLowerCase();
      const qty = parseInt(entry && entry.qty, 10);
      if (!key || !priceByName[key]) {
        return jsonResponse_({ ok: false, error: 'One or more items are unavailable right now. Please refresh the menu.' });
      }
      if (!isFinite(qty) || qty < 1 || qty > 50) {
        return jsonResponse_({ ok: false, error: 'Invalid item quantity.' });
      }
      const catalog = priceByName[key];
      const lineTotal = catalog.price * qty;
      total += lineTotal;
      verifiedItems.push(qty + 'x ' + catalog.name + ' (Rs.' + lineTotal + ')');
    }

    const ordersSheet = ensureOrdersSheet_();
    const ordersMap = getHeaderIndexMap_(ordersSheet);
    const now = new Date();
    const oneHourAgo = now.getTime() - 3600000;

    const lastRow = ordersSheet.getLastRow();
    if (lastRow >= 2 && MAX_ORDERS_PER_HOUR > 0) {
      const timeCol = ordersMap['Time'] + 1;
      const phoneCol = ordersMap['Phone'] + 1;
      const recentStart = Math.max(2, lastRow - 400);
      const count = lastRow - recentStart + 1;
      const times = ordersSheet.getRange(recentStart, timeCol, count, 1).getValues();
      const phones = ordersSheet.getRange(recentStart, phoneCol, count, 1).getValues();
      let recentCount = 0;
      for (let i = 0; i < count; i++) {
        const ts = times[i][0] instanceof Date ? times[i][0].getTime() : Date.parse(String(times[i][0]));
        const p = cleanPhone_(phones[i][0]);
        if (p === phone && isFinite(ts) && ts >= oneHourAgo) {
          recentCount += 1;
        }
      }
      if (recentCount >= MAX_ORDERS_PER_HOUR) {
        return jsonResponse_({ ok: false, error: 'Order limit reached for this phone number. Please try again later.' });
      }
    }

    const orderId = 'SS' + String(Math.floor(1000 + Math.random() * 9000));
    const totalCols = Math.max(ordersSheet.getLastColumn(), ORDERS_HEADERS.length);
    const rowData = new Array(totalCols).fill('');

    rowData[ordersMap['Time']] = now;
    rowData[ordersMap['Order ID']] = orderId;
    rowData[ordersMap['Table']] = safeCell_(tableLabel);
    rowData[ordersMap['Name']] = safeCell_(name);
    rowData[ordersMap['Phone']] = safeCell_(phone);
    rowData[ordersMap['Items']] = safeCell_(verifiedItems.join(', '));
    rowData[ordersMap['Total']] = total;
    rowData[ordersMap['Status']] = 'New';
    rowData[ordersMap['Payment Mode']] = safeCell_(paymentMode);
    rowData[ordersMap['Payment Status']] = safeCell_(paymentStatus);
    rowData[ordersMap['Payment Method']] = '';
    rowData[ordersMap['Payment Ref']] = '';
    rowData[ordersMap['RID']] = safeCell_(rid);

    const nextRow = ordersSheet.getLastRow() + 1;
    ordersSheet.getRange(nextRow, ordersMap['Phone'] + 1).setNumberFormat('@');
    ordersSheet.getRange(nextRow, 1, 1, totalCols).setValues([rowData]);

    const responseObj = {
      ok: true,
      id: orderId,
      total: total,
      payment: paymentMode,
      paymentStatus: paymentStatus,
      status: 'New'
    };

    if (rid) {
      cache.put('rid_' + rid, JSON.stringify(responseObj), 300);
    }

    if (OWNER_EMAIL) {
      try {
        MailApp.sendEmail({
          to: OWNER_EMAIL,
          subject: '[' + CAFE_NAME + '] New Order ' + orderId + ' (' + tableLabel + ')',
          body: [
            'New order received at ' + CAFE_NAME,
            '--------------------------------',
            'Order ID: ' + orderId,
            'Location: ' + tableLabel,
            'Customer: ' + name + ' (' + phone + ')',
            'Items: ' + verifiedItems.join('\n       '),
            'Total: Rs.' + total,
            'Payment Mode: ' + paymentMode,
            'Payment Status: ' + paymentStatus,
            'Time: ' + now.toISOString()
          ].join('\n')
        });
      } catch (mailErr) {
        // Non-blocking email failure
      }
    }

    // Never return table number in customer JSON response.
    return jsonResponse_(responseObj);
  } catch (err) {
    return jsonResponse_({ ok: false, error: 'Unable to place your order right now. Please try again.' });
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}
