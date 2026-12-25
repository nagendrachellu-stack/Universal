import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { createSqliteStore } from '../lib/sqlite-store.mjs';
import { createServerlessStore } from '../lib/serverless-store.mjs';
import { handleApiRequest } from '../lib/router.mjs';
import { verifyPassword } from '../lib/auth.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

function createTestClient(store) {
  return async function reqJson(_base, urlPath, { method = 'GET', token = null, body = null } = {}) {
    const rawBody = body !== null ? JSON.stringify(body) : '';
    const req = Readable.from(rawBody ? [rawBody] : []);
    req.url = urlPath;
    req.method = method;
    req.headers = { host: 'localhost' };
    if (token) req.headers.authorization = `Bearer ${token}`;
    if (body !== null) req.headers['content-type'] = 'application/json';

    const headers = {};
    let chunks = '';
    let resolved;
    const done = new Promise(r => { resolved = r; });
    const res = {
      statusCode: 200,
      setHeader(k, v) { headers[k.toLowerCase()] = v; },
      writeHead(code, h = {}) { this.statusCode = code; Object.assign(headers, h); },
      end(chunk = '') {
        if (chunk) chunks += String(chunk);
        let parsed = {};
        try { parsed = chunks ? JSON.parse(chunks) : {}; } catch {}
        resolved({ status: this.statusCode, data: parsed, headers });
      }
    };

    await handleApiRequest(req, res, store);
    return done;
  };
}

test('Legacy schema migration backfills product_code & inventory without data loss', () => {
  const legacyDb = '/tmp/uef_legacy_mig_test.db';
  if (fs.existsSync(legacyDb)) fs.unlinkSync(legacyDb);
  const raw = new DatabaseSync(legacyDb);
  raw.exec(`
    CREATE TABLE products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      brand TEXT DEFAULT '',
      model TEXT DEFAULT '',
      mrp REAL NOT NULL,
      store_price REAL NOT NULL,
      offer_price REAL NOT NULL,
      savings REAL NOT NULL,
      warranty TEXT DEFAULT '1 Year Warranty'
    );
    INSERT INTO products (name, brand, model, mrp, store_price, offer_price, savings)
    VALUES ('Legacy TV', 'LG', '43UQ', 40000, 34000, 31000, 9000);
  `);
  raw.close();

  const migrated = createSqliteStore(legacyDb);
  assert.ok(migrated.migrations.includes('products.product_code'));
  assert.ok(migrated.migrations.includes('products.free_offer'));
  assert.ok(migrated.migrations.includes('products.active'));
  assert.ok(migrated.migrations.some(m => m.includes('backfilled 1 product_code')));
  assert.ok(migrated.migrations.some(m => m.includes('initialized 1 inventory')));
  const rows = migrated.listProducts({ status: 'all' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].product_code, 'UEF-0001');
  assert.equal(rows[0].stock_qty, 0);
  migrated.close();

  // Re-opening must be idempotent with 0 extra migrations and 0 duplicate inventory rows
  const secondOpen = createSqliteStore(legacyDb);
  assert.equal(secondOpen.migrations.length, 0);
  assert.equal(secondOpen.listProducts({ status: 'all' }).length, 1);
  secondOpen.close();
  if (fs.existsSync(legacyDb)) fs.unlinkSync(legacyDb);
});

test('SQLite migration preserves existing DB records, handles RBAC, Inventory, Printing, Invoices & Backup', async () => {
  const dbCopy = '/tmp/uef_integration_test.db';
  if (fs.existsSync(dbCopy)) fs.unlinkSync(dbCopy);
  fs.copyFileSync(path.join(ROOT, 'universal_electronics.db'), dbCopy);

  // Set isolated test-only legacy SHA-256 hashes on the temp copy so tests never depend on live credentials
  const testAdminPass = 'TestAdminPass!99';
  const testStaffPass = 'TestStaffPass!99';
  const prepDb = new DatabaseSync(dbCopy);
  prepDb.prepare("UPDATE user_profiles SET password_hash = ? WHERE username = 'admin'")
    .run(crypto.createHash('sha256').update(testAdminPass).digest('hex'));
  prepDb.prepare("UPDATE user_profiles SET password_hash = ? WHERE username = 'staff'")
    .run(crypto.createHash('sha256').update(testStaffPass).digest('hex'));
  prepDb.close();

  const store = createSqliteStore(dbCopy);
  const reqJson = createTestClient(store);
  const baseUrl = '';

  try {
    // 1. Existing records & migrations preserved (idempotent on already-migrated DB)
    assert.ok(Array.isArray(store.migrations));
    assert.equal(store.listBatches().legacy.length, 7, 'Existing 7 print_history rows preserved');

    // 2. Unauthenticated requests blocked
    const unauth = await reqJson(baseUrl, '/api/products');
    assert.equal(unauth.status, 401);

    // 3. Admin & Staff login, role spoofing rejection, scrypt upgrade
    const spoofAttempt = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'staff', password: testStaffPass, selectedRole: 'ADMIN' }
    });
    assert.equal(spoofAttempt.status, 403);

    const adminLogin = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: testAdminPass, selectedRole: 'ADMIN' }
    });
    assert.equal(adminLogin.status, 200);
    assert.ok(adminLogin.data.token);
    const adminToken = adminLogin.data.token;

    // Verify password transparently upgraded to scrypt
    const inspectDb = new DatabaseSync(dbCopy);
    const adminHash = inspectDb.prepare("SELECT password_hash FROM user_profiles WHERE username = 'admin'").get().password_hash;
    assert.ok(adminHash.startsWith('scrypt$'), 'Legacy SHA-256 upgraded to salted scrypt on login');
    assert.equal(verifyPassword(testAdminPass, adminHash).valid, true);
    inspectDb.close();

    const staffLogin = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'staff', password: testStaffPass, selectedRole: 'STAFF' }
    });
    assert.equal(staffLogin.status, 200);
    const staffToken = staffLogin.data.token;

    // 4. Direct Staff RBAC authorization checks (must return 403 on all Admin APIs)
    const adminOnlyCalls = [
      ['/api/stats', 'GET'],
      ['/api/products', 'GET'],
      ['/api/products', 'POST'],
      ['/api/products/1', 'PUT'],
      ['/api/products/1/status', 'PATCH'],
      ['/api/products/1/inventory', 'PATCH'],
      ['/api/inventory', 'GET'],
      ['/api/inventory/movements', 'GET'],
      ['/api/products/bulk-action', 'POST'],
      ['/api/products/bulk-import', 'POST'],
      ['/api/products/1/history', 'GET'],
      ['/api/templates', 'POST'],
      ['/api/users', 'GET'],
      ['/api/users', 'POST'],
      ['/api/settings', 'GET'],
      ['/api/settings', 'PUT'],
      ['/api/audit-logs', 'GET'],
      ['/api/backup', 'GET'],
      ['/api/backup/restore', 'POST']
    ];
    for (const [endpoint, method] of adminOnlyCalls) {
      const r = await reqJson(baseUrl, endpoint, { method, token: staffToken, body: method === 'GET' ? null : {} });
      assert.equal(r.status, 403, `STAFF must receive 403 on ${method} ${endpoint}`);
    }

    // Staff allowed endpoints
    assert.equal((await reqJson(baseUrl, '/api/runtime-config', { token: staffToken })).status, 200);
    assert.equal((await reqJson(baseUrl, '/api/templates', { token: staffToken })).status, 200);
    assert.equal((await reqJson(baseUrl, '/api/batches', { token: staffToken })).status, 200);
    assert.equal((await reqJson(baseUrl, '/api/invoices', { token: staffToken })).status, 200);

    // 5. Product CRUD, SKU validation, Price Calculations, Inventory & Missing Inventory Recovery
    const p1Res = await reqJson(baseUrl, '/api/products', {
      method: 'POST',
      token: adminToken,
      body: {
        product_code: 'SAM-55Q',
        name: 'Samsung 55" QLED TV',
        brand: 'Samsung',
        category: 'Television',
        model: 'QA55Q60D',
        mrp: 89900,
        online_price: 68900,
        store_price: 64900,
        offer_price: 57990,
        free_offer: 'Free Wall Mount',
        exchange_offer: 'Up to ₹5,000 Off',
        warranty: '2 Years Warranty\n4K Neural Processor',
        stock_qty: 8,
        reorder_level: 3
      }
    });
    assert.equal(p1Res.status, 201);
    assert.equal(p1Res.data.online_price, 68900);
    assert.equal(p1Res.data.exchange_offer, 'Up to ₹5,000 Off');
    assert.equal(p1Res.data.savings, 31910);
    assert.equal(p1Res.data.stock_qty, 8);
    assert.equal(p1Res.data.active, 1);

    // Duplicate SKU blocked cleanly without raw SQL errors
    const dupRes = await reqJson(baseUrl, '/api/products', {
      method: 'POST',
      token: adminToken,
      body: { product_code: 'sam-55q', name: 'Dup TV', mrp: 10000, store_price: 9000, offer_price: 8000 }
    });
    assert.equal(dupRes.status, 409);
    assert.ok(!dupRes.data.error.includes('SQLITE'), 'Never expose SQLite errors');

    // Update product price -> triggers price_history
    const updRes = await reqJson(baseUrl, `/api/products/${p1Res.data.id}`, {
      method: 'PUT',
      token: adminToken,
      body: {
        product_code: 'SAM-55Q',
        name: 'Samsung 55" QLED TV',
        brand: 'Samsung',
        category: 'Television',
        model: 'QA55Q60D',
        mrp: 89900,
        online_price: 65900,
        store_price: 62900,
        offer_price: 55990,
        free_offer: 'Free Wall Mount',
        warranty: '2 Years Warranty',
        stock_qty: 10,
        reorder_level: 3
      }
    });
    assert.equal(updRes.status, 200);
    assert.equal(updRes.data.online_price, 65900);
    assert.equal(updRes.data.savings, 33910);
    assert.equal(updRes.data.stock_qty, 10);
    const histRes = await reqJson(baseUrl, `/api/products/${p1Res.data.id}/history`, { token: adminToken });
    assert.equal(histRes.data.length, 1);
    assert.equal(histRes.data[0].new_online_price, 65900);

    // Search & Brand filtering & Pagination
    const searchRes = await reqJson(baseUrl, '/api/products?paginate=1&q=SAM-55Q&brand=Samsung&category=Television', { token: adminToken });
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.data.total, 1);
    assert.equal(searchRes.data.items[0].product_code, 'SAM-55Q');
    assert.ok(searchRes.data.categories.includes('Television'));

    // Simulate missing inventory record safely (without duplicate rows)
    const invTestDb = new DatabaseSync(dbCopy);
    invTestDb.prepare('DELETE FROM inventory WHERE product_id = ?').run(p1Res.data.id);
    invTestDb.close();
    const afterMissing = await reqJson(baseUrl, '/api/products', { token: adminToken });
    assert.equal(afterMissing.data[0].stock_qty, 0);
    assert.equal(afterMissing.data[0].missing_inventory, true);
    const healInv = await reqJson(baseUrl, `/api/products/${p1Res.data.id}/inventory`, {
      method: 'PATCH',
      token: adminToken,
      body: { stock_qty: 12, reserved_qty: 2, damaged_qty: 1, reorder_level: 2, movement_type: 'restock', note: 'Initial count' }
    });
    assert.equal(healInv.status, 200);
    assert.equal(healInv.data.stock_qty, 12);
    assert.equal(healInv.data.reserved_qty, 2);
    assert.equal(healInv.data.damaged_qty, 1);
    assert.equal(healInv.data.available_qty, 9);

    // Reject reserved + damaged exceeding on-hand stock
    const badInv = await reqJson(baseUrl, `/api/products/${p1Res.data.id}/inventory`, {
      method: 'PATCH',
      token: adminToken,
      body: { stock_qty: 5, reserved_qty: 4, damaged_qty: 2 }
    });
    assert.equal(badInv.status, 400);

    // Atomic delta adjustment & stock movement ledger
    const adjInv = await reqJson(baseUrl, `/api/products/${p1Res.data.id}/inventory`, {
      method: 'PATCH',
      token: adminToken,
      body: { mode: 'adjust', delta: -1, movement_type: 'sale', note: 'Showroom sale' }
    });
    assert.equal(adjInv.status, 200);
    assert.equal(adjInv.data.stock_qty, 11);
    assert.equal(adjInv.data.available_qty, 8);
    const invOverview = await reqJson(baseUrl, '/api/inventory', { token: adminToken });
    assert.equal(invOverview.status, 200);
    assert.equal(invOverview.data.summary.availableUnits, 8);
    const movRes = await reqJson(baseUrl, '/api/inventory/movements?type=sale', { token: adminToken });
    assert.equal(movRes.status, 200);
    assert.ok(movRes.data.some(m => m.qty_delta === -1 && m.note === 'Showroom sale'));

    // 6. Printing batches (including multi-quantity) NEVER modifies inventory stock
    const printRes = await reqJson(baseUrl, '/api/batches', {
      method: 'POST',
      token: staffToken,
      body: {
        batch_name: '4-Tag Showroom Batch',
        action_type: 'Bulk A4 Print',
        sheet_layout: 'A4-portrait-4-lg',
        template_name: 'Royal Navy & Gold',
        items: [{ ...adjInv.data, qty: 4 }]
      }
    });
    assert.equal(printRes.status, 201);
    assert.equal(printRes.data.total_tags, 4);
    const stockCheck = await reqJson(baseUrl, '/api/products', { token: adminToken });
    assert.equal(stockCheck.data[0].stock_qty, 11, 'Printing must never change stock quantity');
    assert.equal(stockCheck.data[0].available_qty, 8, 'Printing must never change available stock');
    const batchDetail = await reqJson(baseUrl, `/api/batches/${printRes.data.id}?detail=1`, { token: staffToken });
    assert.equal(batchDetail.data.items.length, 1);
    assert.equal(batchDetail.data.items[0].qty, 4);
    assert.equal(batchDetail.data.batch.template_name, 'Royal Navy & Gold');
    assert.equal(batchDetail.data.items[0].brand, 'Samsung');
    assert.equal(batchDetail.data.items[0].model, 'QA55Q60D');
    assert.equal(batchDetail.data.items[0].free_offer, 'Free Wall Mount');

    const batchFilterRes = await reqJson(baseUrl, '/api/batches?paginate=1&q=Royal%20Navy', { token: staffToken });
    assert.equal(batchFilterRes.status, 200);
    assert.ok(batchFilterRes.data.items.length >= 1);

    const singlePrintRes = await reqJson(baseUrl, '/api/batches', {
      method: 'POST',
      token: staffToken,
      body: {
        batch_name: 'Single PVC Tag',
        action_type: 'Print Single Tag',
        sheet_layout: '75x116mm',
        items: [{ ...adjInv.data, qty: 1 }]
      }
    });
    assert.equal(singlePrintRes.status, 201);
    const singleFilterRes = await reqJson(baseUrl, '/api/batches?paginate=1&layout=single', { token: staffToken });
    assert.ok(singleFilterRes.data.items.some(b => b.id === singlePrintRes.data.id), 'layout=single must match 75x116mm batches');
    const a4FilterRes = await reqJson(baseUrl, '/api/batches?paginate=1&layout=portrait-4-lg', { token: staffToken });
    assert.ok(a4FilterRes.data.items.some(b => b.id === printRes.data.id), 'layout=portrait-4-lg must match A4-portrait-4-lg batches');

    // 7. Template management preserves historical batches
    const tplCreate = await reqJson(baseUrl, '/api/templates', {
      method: 'POST',
      token: adminToken,
      body: { name: 'Diwali Emerald', base_style: 'shop-slip-emerald', config_json: { nameSize: 11, align: 'left', showLogo: false }, is_default: 0 }
    });
    assert.equal(tplCreate.status, 201);
    const tplDelete = await reqJson(baseUrl, `/api/templates/${tplCreate.data.id}`, { method: 'DELETE', token: adminToken });
    assert.equal(tplDelete.status, 200);
    assert.equal((await reqJson(baseUrl, `/api/batches/${printRes.data.id}?detail=1`, { token: staffToken })).status, 200);

    // 8. Product Deactivate & Restore + Bulk Import
    const deact = await reqJson(baseUrl, `/api/products/${p1Res.data.id}/status`, {
      method: 'PATCH', token: adminToken, body: { active: false }
    });
    assert.equal(deact.data.active, 0);
    assert.equal((await reqJson(baseUrl, '/api/products?status=active', { token: adminToken })).data.length, 0);
    await reqJson(baseUrl, `/api/products/${p1Res.data.id}/status`, {
      method: 'PATCH', token: adminToken, body: { active: true }
    });

    const bulkImport = await reqJson(baseUrl, '/api/products/bulk-import', {
      method: 'POST',
      token: adminToken,
      body: {
        items: [
          { product_code: 'LG-FRIDGE', name: 'LG Double Door 260L', brand: 'LG', mrp: 32000, store_price: 27000, offer_price: 24990, stock_qty: 4 },
          { product_code: 'LG-FRIDGE', name: 'Duplicate SKU', mrp: 1000, store_price: 900, offer_price: 800 }
        ]
      }
    });
    assert.equal(bulkImport.status, 201);
    assert.equal(bulkImport.data.imported, 1);
    assert.equal(bulkImport.data.skipped, 1);

    // 9. Concurrent GST Invoice creation produces unique sequential invoice numbers & exact tax totals
    const concurrentInvoices = await Promise.all(
      [1, 2, 3, 4, 5].map(idx =>
        reqJson(baseUrl, '/api/invoices', {
          method: 'POST',
          token: staffToken,
          body: {
            invoiceDate: '2026-12-14',
            custName: `Customer ${idx}`,
            custAddress: 'Darsi - 523247',
            sgstRate: 9,
            cgstRate: 9,
            igstRate: 0,
            items: [{ desc: `LG 43" LED TV`, model: '43UQ7500', serial: `SN-${idx}`, qty: 1, rate: 25000 }]
          }
        })
      )
    );
    const numbers = concurrentInvoices.map(r => r.data.invoice_no);
    assert.deepEqual(numbers, ['1', '2', '3', '4', '5']);
    assert.equal(concurrentInvoices[0].data.taxable_value, 25000);
    assert.equal(concurrentInvoices[0].data.grand_total, 29500);

    // Duplicate manual invoice no rejected cleanly
    const dupInv = await reqJson(baseUrl, '/api/invoices', {
      method: 'POST',
      token: staffToken,
      body: { invoiceNo: '3', items: [{ desc: 'Item', qty: 1, rate: 1000 }] }
    });
    assert.equal(dupInv.status, 409);

    // Reload invoice and verify update with 0% GST rates stays 0
    const updInv = await reqJson(baseUrl, `/api/invoices/${concurrentInvoices[0].data.id}`, {
      method: 'PUT',
      token: staffToken,
      body: {
        invoiceNo: '1',
        invoiceDate: '2026-12-14',
        custName: 'Customer 1 Edited',
        sgstRate: 0,
        cgstRate: 0,
        igstRate: 0,
        items: [{ desc: 'Mattress 75x48"', qty: 1, rate: 11000 }]
      }
    });
    assert.equal(updInv.status, 200);
    assert.equal(updInv.data.sgst_rate, 0);
    assert.equal(updInv.data.grand_total, 11000);

    // Dashboard stats aggregate real DB salesSummary, inventory & recentInvoices
    const statsRes = await reqJson(baseUrl, '/api/stats', { token: adminToken });
    assert.equal(statsRes.status, 200);
    assert.equal(statsRes.data.totalProducts, 2);
    assert.equal(statsRes.data.salesSummary.invoiceCount, 5);
    assert.equal(statsRes.data.salesSummary.totalRevenue, 129000);
    assert.equal(statsRes.data.recentInvoices.length, 5);
    assert.ok(Array.isArray(statsRes.data.lowStockProducts));

    // 10. Audit Logs & Backup / Restore
    const logsRes = await reqJson(baseUrl, '/api/audit-logs', { token: adminToken });
    assert.equal(logsRes.status, 200);
    assert.ok(logsRes.data.length >= 6);

    const backupRes = await reqJson(baseUrl, '/api/backup', { token: adminToken });
    assert.equal(backupRes.status, 200);
    assert.ok(backupRes.data.products.length >= 2);
    assert.equal(backupRes.data.invoices.length, 5);

    // 11. Restore round-trip into a fresh DB
    const restoreDb = '/tmp/uef_restore_test.db';
    if (fs.existsSync(restoreDb)) fs.unlinkSync(restoreDb);
    const restoreStore = createSqliteStore(restoreDb);
    const restored = restoreStore.restoreBackup(backupRes.data, { username: 'admin', role: 'ADMIN' });
    assert.equal(restored.restoredProducts, backupRes.data.products.length);
    assert.equal(restored.restoredInvoices, 5);
    restoreStore.close();
    if (fs.existsSync(restoreDb)) fs.unlinkSync(restoreDb);
  } finally {
    store.close();
    if (fs.existsSync(dbCopy)) fs.unlinkSync(dbCopy);
  }
});

test('Price Tag PDF Dimensions, A4 Layouts, Indian Words & Invoice Design Constraints', async () => {
  const stylesCss = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  const invoiceCss = fs.readFileSync(path.join(ROOT, 'public/invoice.css'), 'utf8');
  const invoiceHtml = fs.readFileSync(path.join(ROOT, 'public/invoice.html'), 'utf8');
  const invoiceJs = fs.readFileSync(path.join(ROOT, 'public/invoice.js'), 'utf8');

  const indexHtml = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  // Verify ERP color tokens, single PVC badge-holder FULL-COLOR tag (75mm x 116mm, 3mm margin, Navy frame), and all 5 A4 print layouts
  assert.ok(stylesCss.includes('#172554') && stylesCss.includes('#2563EB') && stylesCss.includes('#0D9488') && stylesCss.includes('#F8FAFC'));
  assert.ok(stylesCss.includes('width: 75mm;') && stylesCss.includes('height: 116mm;') && stylesCss.includes('padding: 3mm;'));
  assert.ok(stylesCss.includes('border: 1.5px solid #172554;') && stylesCss.includes('print-color-adjust: exact !important;'));
  assert.ok(!stylesCss.includes('grayscale(100%)'), 'Shop logo must render in vivid color for color print');
  assert.ok(indexHtml.includes('sidebar-logo-img') && !indexHtml.includes('>UEF<'), 'Sidebar must show shop logo instead of UEF badge');
  assert.ok(!indexHtml.includes('data-page="templates"') && !indexHtml.includes('id="page-templates"'), 'Templates UI must be removed');
  const brandSvg = fs.readFileSync(path.join(ROOT, 'public/brand-logos.svg'), 'utf8');
  for (const layout of ['orient-portrait-4-lg', 'orient-portrait-4', 'orient-landscape-4', 'orient-portrait', 'orient-landscape', 'cut-dashed']) {
    assert.ok(stylesCss.includes(layout), `Missing CSS print rule: ${layout}`);
  }
  assert.ok(stylesCss.includes('.slip-inner-frame') && stylesCss.includes('.slip-price-box') && stylesCss.includes('.slip-sp-save'));
  for (const brandMark of ['LG', 'SAMSUNG', 'Whirlpool', 'IFB', 'Godrej', 'Haier', 'VOLTAS', 'BLUE STAR', 'ONIDA', 'MITSUBISHI', 'DAIKIN', 'O GENERAL']) {
    assert.ok(brandSvg.includes(brandMark), `Missing vector company logo in brand-logos.svg: ${brandMark}`);
  }
  assert.ok(brandSvg.includes('#1428A0') && brandSvg.includes('#E60012') && brandSvg.includes('#A50034'), 'Brand logos SVG must use vibrant full-color brand accents');
  assert.ok(appJs.includes('/brand-logos.svg'), 'Price tag and PDF renderer must load /brand-logos.svg');
  assert.ok(!appJs.includes("'UNIVERSAL'"), 'Default Brand must never fall back to UNIVERSAL');

  // Extract and execute buildPdfFromJpegs to verify exact 75mm x 116mm PDF MediaBox point dimensions
  const startIdx = appJs.indexOf('function buildPdfFromJpegs(pages)');
  const endIdx = appJs.indexOf('async function downloadTagsPdf');
  const fnCode = appJs.slice(startIdx, endIdx);
  const ctx = { TextEncoder, Blob };
  vm.runInNewContext(fnCode, ctx);

  const singleBlob = ctx.buildPdfFromJpegs([{
    widthPt: (75 / 25.4) * 72,
    heightPt: (116 / 25.4) * 72,
    images: [{ dataBytes: new Uint8Array([1, 2, 3]), wPx: 886, hPx: 1370, xPt: 0, yPt: 0, wPt: 212.60, hPt: 328.82 }]
  }]);
  const singlePdfText = await singleBlob.text();
  assert.ok(singlePdfText.includes('/MediaBox [0 0 212.60 328.82]'), 'Single tag PDF must be 75mm x 116mm (212.60pt x 328.82pt)');

  const a4Blob = ctx.buildPdfFromJpegs([{
    widthPt: 595.28,
    heightPt: 841.89,
    images: [{ dataBytes: new Uint8Array([1, 2, 3]), wPx: 1123, hPx: 1563, xPt: 10, yPt: 10, wPt: 269.57, hPt: 375.15 }]
  }]);
  assert.ok((await a4Blob.text()).includes('/MediaBox [0 0 595.28 841.89]'), 'A4 portrait PDF MediaBox mismatch');

  // Verify Indian numbering system helper
  const wordsStart = invoiceJs.indexOf('function numberToIndianWords(num)');
  const wordsEnd = invoiceJs.indexOf('function formatMoney(val)');
  const wordsCtx = {};
  vm.runInNewContext(invoiceJs.slice(wordsStart, wordsEnd), wordsCtx);
  assert.equal(wordsCtx.numberToIndianWords(89999), 'Eighty Nine Thousand Nine Hundred Ninety Nine Rupees Only');
  assert.equal(wordsCtx.numberToIndianWords(1250000), 'Twelve Lakh Fifty Thousand Rupees Only');
  assert.equal(wordsCtx.numberToIndianWords(0), '');

  // Verify GST Invoice constraints: exact store/bank details, no HSN, no blue, Mandali font, single A4 page
  assert.ok(invoiceHtml.includes('37BIOPL6889H1ZC'));
  assert.ok(invoiceHtml.includes('50200065188333') && invoiceHtml.includes('HDFC0008275'));
  assert.ok(invoiceHtml.includes('+91 9440716777  |  +91 9440989767'));
  assert.ok(invoiceHtml.includes('Proph :- Chellu Narayana'));
  assert.ok(invoiceHtml.includes('Mandali') && invoiceHtml.includes('నియమాలు'));
  assert.ok(!invoiceHtml.includes('>HSN<'), 'HSN column must remain removed');
  assert.ok(invoiceCss.includes('size: A4 portrait;') && invoiceCss.includes('max-height: 294mm;'));
  const sheetCssSlice = invoiceCss.slice(invoiceCss.indexOf('.invoice-sheet {'), invoiceCss.indexOf('.wiz-grid {'));
  assert.ok(!/#172554|#2563EB|#0D9488/i.test(sheetCssSlice), 'Printed .invoice-sheet CSS must stay white/charcoal/beige/red without blue accents');
  assert.ok(!/#[0-9a-f]{0,2}00[0-9a-f]{2}ff|blue|rgb\(0,\s*0/i.test(invoiceCss), 'No blue colors allowed in invoice.css');
  assert.ok(!invoiceJs.includes('value="${desc}"'), 'Invoice input must avoid unescaped value attribute interpolation');

  // Verify Tag HTML rendering includes shop logo + top brands, suppresses ₹0, hides SAVE when offer_price=0, keeps Brand empty by default, supports showSku
  const tplStart = appJs.indexOf('function getBarcodePatternHtml(');
  const tplEnd = appJs.indexOf('const LOCAL_PRINT_CACHE_KEY');
  const tagCtx = {
    document: { getElementById: () => null },
    formatINR: (v) => '₹' + (Number(v) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 }),
    escapeHtml: (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  };
  vm.runInNewContext(appJs.slice(tplStart, tplEnd), tagCtx);

  assert.ok(indexHtml.includes('id="productFreeOfferSelect"') && indexHtml.includes('id="productExchangeOfferSelect"'), 'Studio must include Free Offer and Exchange Offer dropdown selectors');
  assert.ok(indexHtml.includes('id="editorFontSize" min="6.5" max="10.5" step="0.5" value="7.5"'), 'Default Product Name font size must be reduced to 7.5pt');
  assert.ok(!indexHtml.includes('id="editorShowLogo"'), 'Shop name/logo toggle must be removed from Price Tag Studio');
  const slipCssSlice = stylesCss.slice(stylesCss.indexOf('.tpl-showroom-slip'));
  assert.ok(!slipCssSlice.includes('text-overflow: ellipsis'), 'Key Features must wrap without ellipsis truncation');
  assert.ok(!slipCssSlice.includes('-webkit-line-clamp'), 'Product Name must wrap without line-clamp ellipsis');
  assert.ok(slipCssSlice.includes('flex: 1 1 auto;') && slipCssSlice.includes('max-width: 100%;'), 'Footer savings badge must fit cleanly alongside right price box without overlap');
  const emptyTagHtml = tagCtx.buildTagHtml({ name: 'Test Product', brand: '', mrp: 20000, online_price: 0, store_price: 0, offer_price: 0 });
  assert.ok(!emptyTagHtml.includes('/logo.png') && emptyTagHtml.includes('/brand-logos.svg'), 'Price tag must remove shop name/logo while keeping vector brand logos SVG');
  assert.ok(emptyTagHtml.includes('slip-inner-frame') && emptyTagHtml.includes('slip-price-box') && emptyTagHtml.includes('slip-tag-icon'), 'Price tag must include Navy frame and footer white price box with icon');
  assert.ok(!emptyTagHtml.includes('₹0'), 'Empty prices must never display ₹0');
  assert.ok(!emptyTagHtml.includes('SAVE'), 'SAVE pill must not render when offer_price is 0');
  assert.ok(!emptyTagHtml.includes('Free Offer'), 'Free Offer row must stay hidden unless an offer is selected');
  for (const rowLabel of ['Company', 'Product Name', 'Model', 'M.R.P', 'Online Price', 'Our Price', 'Exchange Offer', 'Key Features']) {
    assert.ok(emptyTagHtml.includes(rowLabel), `Shop-fill row ${rowLabel} must stay neatly formatted in preview`);
  }
  assert.ok(emptyTagHtml.includes('has-strike'), 'MRP > 0 must keep strikethrough');
  const fullTagHtml = tagCtx.buildTagHtml({
    product_code: 'SAM-43D4098',
    brand: 'SAMSUNG',
    name: 'Samsung 43" Crystal 4K UHD Smart LED TV with Voice Remote',
    model: 'UA43D4098',
    mrp: 48000,
    online_price: 46500,
    store_price: 46000,
    offer_price: 44000,
    free_offer: '',
    exchange_offer: 'Up to ₹5,000 Off',
    warranty: '3 Years Comprehensive Product Warranty\n10 Years Digital Inverter Compressor Coverage with Stabilizer Free Operation'
  }, '', { showSku: true });
  assert.ok(fullTagHtml.includes('is-product') && fullTagHtml.includes('is-model'), 'Product Name and Model must be rendered in separate rows');
  assert.ok(!fullTagHtml.includes('...'), 'Long Product Name and Key Features must not be truncated with ellipsis');
  assert.ok(fullTagHtml.includes('Samsung 43&quot; Crystal 4K UHD Smart LED TV with Voice Remote') || fullTagHtml.includes('Samsung 43" Crystal 4K UHD Smart LED TV with Voice Remote'));
  assert.ok(fullTagHtml.includes('10 Years Digital Inverter Compressor Coverage with Stabilizer Free Operation'));
  assert.ok(fullTagHtml.includes('slip-barcode-bars') && fullTagHtml.includes('SAM-43D4098'));
  assert.ok(!fullTagHtml.includes('Free Offer'), 'Blank free_offer must not appear on tag');
  assert.ok(fullTagHtml.includes('Exchange Offer') && fullTagHtml.includes('Up to ₹5,000 Off') && fullTagHtml.includes('slip-exchange-badge'));
  assert.ok(fullTagHtml.includes('SAMSUNG') && fullTagHtml.includes('UA43D4098') && fullTagHtml.includes('₹46,500') && fullTagHtml.includes('8% OFF') && fullTagHtml.includes('₹44,000/-'));

  const offerTagHtml = tagCtx.buildTagHtml({
    brand: 'Duroflex',
    name: 'Mist Memory Foam',
    mrp: 24000,
    store_price: 11000,
    offer_price: 9850,
    free_offer: '2 Pillows'
  });
  assert.ok(offerTagHtml.includes('Free Offer') && offerTagHtml.includes('2 Pillows'), 'Selected Free Offer must render on price tag');

  // Verify CSV quoted-field parsing
  const csvFnStart = appJs.indexOf('function parseCsvRow(line)');
  const csvFnEnd = appJs.indexOf('async function loadBatches');
  const csvCtx = {};
  vm.runInNewContext(appJs.slice(csvFnStart, csvFnEnd), csvCtx);
  assert.deepEqual(
    Array.from(csvCtx.parseCsvRow('UEF-1,"LG 43"" LED TV, 4K",LG,UQ7500,40000,32000,29990,5,"Free Mount, HDMI","2 Years"')),
    ['UEF-1', 'LG 43" LED TV, 4K', 'LG', 'UQ7500', '40000', '32000', '29990', '5', 'Free Mount, HDMI', '2 Years']
  );

  // Verify Supabase RLS & public bundle secret hygiene
  const supaSql = fs.readFileSync(path.join(ROOT, 'db/supabase-schema.sql'), 'utf8');
  assert.ok(supaSql.includes('ENABLE ROW LEVEL SECURITY'), 'Supabase schema must enable RLS');
  assert.ok(supaSql.includes('REVOKE ALL ON TABLE public.uef_app_state FROM PUBLIC, anon, authenticated'), 'Supabase must revoke public/anon access');
  assert.ok(supaSql.includes('CREATE POLICY'), 'Supabase schema must define explicit RLS policy');
  for (const pubFile of ['public/index.html', 'public/app.js', 'public/invoice.html', 'public/invoice.js']) {
    const content = fs.readFileSync(path.join(ROOT, pubFile), 'utf8');
    assert.ok(!content.includes('SERVICE_ROLE') && !content.includes('TOKEN_SECRET') && !content.includes('UEF@Admin'), `Frontend file ${pubFile} must never expose secrets`);
  }
});

test('Serverless store parity check (Supabase-ready / tmp fallback)', async () => {
  process.env.INITIAL_ADMIN_PASSWORD = 'ServerlessTestPassword!26';
  process.env.INITIAL_STAFF_PASSWORD = 'StaffTestPassword!26';
  if (fs.existsSync('/tmp/ue_db_v3.json')) fs.unlinkSync('/tmp/ue_db_v3.json');

  const store = createServerlessStore();
  const auth = await store.authenticate('admin', 'ServerlessTestPassword!26', 'ADMIN');
  assert.equal(auth.user.role, 'ADMIN');

  const created = await store.createProduct({
    product_code: 'SV-001',
    name: 'Duroflex Mist Memory Foam',
    brand: 'Duroflex',
    mrp: 24000,
    store_price: 11000,
    offer_price: 9850,
    savings: 14150,
    free_offer: '2 Pillows',
    warranty: '10 Years Warranty',
    stock_qty: 3
  }, auth.user);
  assert.equal(created.product.stock_qty, 3);

  await store.createBatch({ batch_name: 'Print Check', action_type: 'Print Single Tag', template_name: 'Royal Navy & Gold', items: [{ ...created.product, qty: 2 }] }, auth.user);
  assert.equal((await store.getProductById(created.product.id)).stock_qty, 3);
  await store.updateInventory(created.product.id, { mode: 'adjust', delta: 2, reserved_qty: 1, movement_type: 'restock', note: 'Serverless check' }, auth.user);
  const afterSv = await store.getProductById(created.product.id);
  assert.equal(afterSv.stock_qty, 5);
  assert.equal(afterSv.available_qty, 4);
  const svMoves = await store.listInventoryMovements({ product_id: created.product.id });
  assert.ok(svMoves.length >= 2);

  const inv = await store.saveInvoice({
    custName: 'Walk-in',
    sgstRate: 9,
    cgstRate: 9,
    igstRate: 0,
    taxableValue: 10000,
    grandTotal: 11800,
    items: [{ desc: 'Mattress', qty: 1, rate: 10000 }]
  }, auth.user);
  assert.equal(inv.invoice.invoice_no, '1');

  if (fs.existsSync('/tmp/ue_db_v3.json')) fs.unlinkSync('/tmp/ue_db_v3.json');
});
