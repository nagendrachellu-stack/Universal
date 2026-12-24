import { DatabaseSync } from 'node:sqlite';
import { hashPassword, verifyPassword } from './auth.mjs';
import { ALLOWED_THEMES } from './validation.mjs';

export const DEFAULT_SHOWROOM_THEMES = [
  {
    name: 'Royal Navy & Gold',
    base_style: 'shop-slip',
    config: { nameSize: 10.5, align: 'center', showLogo: true, badgeText: '' },
    is_default: 1
  },
  {
    name: 'Forest Emerald & Mint',
    base_style: 'shop-slip-emerald',
    config: { nameSize: 10.5, align: 'center', showLogo: true, badgeText: '' },
    is_default: 0
  },
  {
    name: 'Royal Burgundy & Amber',
    base_style: 'shop-slip-wine',
    config: { nameSize: 10.5, align: 'center', showLogo: true, badgeText: '' },
    is_default: 0
  },
  {
    name: 'Classic Charcoal (B&W Print)',
    base_style: 'shop-slip-mono',
    config: { nameSize: 10.5, align: 'center', showLogo: true, badgeText: '' },
    is_default: 0
  }
];

function getTableColumns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
}

/**
 * Run idempotent, backward-compatible SQLite migrations on an existing or new DB.
 * Preserves all existing tables and records (products, print_history, batches, users).
 */
export function migrateSqliteDb(db) {
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA journal_mode = WAL;');
  } catch {
    // :memory: databases do not require WAL
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_code TEXT UNIQUE,
      name TEXT NOT NULL,
      brand TEXT DEFAULT '',
      model TEXT DEFAULT '',
      mrp REAL NOT NULL,
      store_price REAL NOT NULL,
      online_price REAL NOT NULL DEFAULT 0,
      offer_price REAL NOT NULL,
      savings REAL NOT NULL,
      warranty TEXT DEFAULT '',
      free_offer TEXT DEFAULT '',
      exchange_offer TEXT DEFAULT '',
      key_features TEXT DEFAULT '',
      description TEXT DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS inventory (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER UNIQUE NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      stock_qty INTEGER NOT NULL DEFAULT 0,
      reorder_level INTEGER NOT NULL DEFAULT 2,
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS price_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      old_mrp REAL,
      new_mrp REAL,
      old_store_price REAL,
      new_store_price REAL,
      old_online_price REAL DEFAULT 0,
      new_online_price REAL DEFAULT 0,
      old_offer_price REAL,
      new_offer_price REAL,
      changed_by TEXT DEFAULT 'admin',
      changed_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS tag_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      base_style TEXT NOT NULL,
      config_json TEXT NOT NULL,
      is_default INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS print_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_name TEXT NOT NULL,
      action_type TEXT NOT NULL,
      total_tags INTEGER DEFAULT 1,
      sheet_layout TEXT DEFAULT 'single',
      created_by TEXT DEFAULT 'admin',
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS print_batch_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL,
      product_id INTEGER,
      product_name TEXT NOT NULL,
      mrp REAL,
      store_price REAL,
      online_price REAL DEFAULT 0,
      offer_price REAL,
      savings REAL
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_no TEXT UNIQUE NOT NULL,
      invoice_no_num INTEGER,
      invoice_date TEXT DEFAULT '',
      cust_name TEXT DEFAULT '',
      cust_address TEXT DEFAULT '',
      cust_phone TEXT DEFAULT '',
      sgst_rate REAL NOT NULL DEFAULT 9,
      cgst_rate REAL NOT NULL DEFAULT 9,
      igst_rate REAL NOT NULL DEFAULT 0,
      taxable_value REAL NOT NULL DEFAULT 0,
      grand_total REAL NOT NULL DEFAULT 0,
      amount_in_words TEXT DEFAULT '',
      items_json TEXT NOT NULL DEFAULT '[]',
      shop_meta_json TEXT NOT NULL DEFAULT '{}',
      bank_meta_json TEXT NOT NULL DEFAULT '{}',
      created_by TEXT DEFAULT 'admin',
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS invoice_counters (
      counter_key TEXT PRIMARY KEY,
      last_num INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor TEXT NOT NULL,
      role TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT DEFAULT '',
      details_json TEXT DEFAULT '{}',
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS user_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('ADMIN', 'STAFF')),
      password_hash TEXT NOT NULL,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS application_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    );
    CREATE TABLE IF NOT EXISTS inventory_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      movement_type TEXT NOT NULL,
      qty_delta INTEGER NOT NULL DEFAULT 0,
      previous_stock INTEGER NOT NULL DEFAULT 0,
      new_stock INTEGER NOT NULL DEFAULT 0,
      previous_reserved INTEGER NOT NULL DEFAULT 0,
      new_reserved INTEGER NOT NULL DEFAULT 0,
      previous_damaged INTEGER NOT NULL DEFAULT 0,
      new_damaged INTEGER NOT NULL DEFAULT 0,
      note TEXT DEFAULT '',
      created_by TEXT DEFAULT 'admin',
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );
  `);

  // Backward-compatible ALTER TABLE migrations for pre-existing products table
  const prodCols = getTableColumns(db, 'products');
  const migrations = [];
  if (!prodCols.includes('product_code')) {
    db.exec('ALTER TABLE products ADD COLUMN product_code TEXT');
    migrations.push('products.product_code');
  }
  if (!prodCols.includes('category')) {
    db.exec("ALTER TABLE products ADD COLUMN category TEXT DEFAULT ''");
    migrations.push('products.category');
  }
  if (!prodCols.includes('free_offer')) {
    db.exec("ALTER TABLE products ADD COLUMN free_offer TEXT DEFAULT ''");
    migrations.push('products.free_offer');
  }
  if (!prodCols.includes('key_features')) {
    db.exec("ALTER TABLE products ADD COLUMN key_features TEXT DEFAULT ''");
    migrations.push('products.key_features');
  }
  if (!prodCols.includes('description')) {
    db.exec("ALTER TABLE products ADD COLUMN description TEXT DEFAULT ''");
    migrations.push('products.description');
  }
  if (!prodCols.includes('active')) {
    db.exec('ALTER TABLE products ADD COLUMN active INTEGER NOT NULL DEFAULT 1');
    migrations.push('products.active');
  }
  if (!prodCols.includes('online_price')) {
    db.exec('ALTER TABLE products ADD COLUMN online_price REAL NOT NULL DEFAULT 0');
    migrations.push('products.online_price');
  }
  if (!prodCols.includes('exchange_offer')) {
    db.exec("ALTER TABLE products ADD COLUMN exchange_offer TEXT DEFAULT ''");
    migrations.push('products.exchange_offer');
  }

  const phCols = getTableColumns(db, 'price_history');
  for (const col of ['old_online_price', 'new_online_price']) {
    if (!phCols.includes(col)) {
      db.exec(`ALTER TABLE price_history ADD COLUMN ${col} REAL DEFAULT 0`);
      migrations.push(`price_history.${col}`);
    }
  }

  const invCols = getTableColumns(db, 'inventory');
  for (const col of ['reserved_qty', 'damaged_qty']) {
    if (!invCols.includes(col)) {
      db.exec(`ALTER TABLE inventory ADD COLUMN ${col} INTEGER NOT NULL DEFAULT 0`);
      migrations.push(`inventory.${col}`);
    }
  }

  const batchCols = getTableColumns(db, 'print_batches');
  if (!batchCols.includes('template_name')) {
    db.exec("ALTER TABLE print_batches ADD COLUMN template_name TEXT DEFAULT ''");
    migrations.push('print_batches.template_name');
  }
  if (!batchCols.includes('status')) {
    db.exec("ALTER TABLE print_batches ADD COLUMN status TEXT DEFAULT 'Completed'");
    migrations.push('print_batches.status');
  }

  // Backward-compatible ALTER TABLE migrations for print_batch_items metadata
  const batchItemCols = getTableColumns(db, 'print_batch_items');
  for (const col of ['brand', 'model', 'free_offer', 'exchange_offer', 'warranty', 'product_code']) {
    if (!batchItemCols.includes(col)) {
      db.exec(`ALTER TABLE print_batch_items ADD COLUMN ${col} TEXT DEFAULT ''`);
      migrations.push(`print_batch_items.${col}`);
    }
  }
  if (!batchItemCols.includes('qty')) {
    db.exec('ALTER TABLE print_batch_items ADD COLUMN qty INTEGER NOT NULL DEFAULT 1');
    migrations.push('print_batch_items.qty');
  }
  if (!batchItemCols.includes('online_price')) {
    db.exec('ALTER TABLE print_batch_items ADD COLUMN online_price REAL DEFAULT 0');
    migrations.push('print_batch_items.online_price');
  }

  // Backfill product_code for existing products without deleting any row
  const missingCodeRows = db.prepare("SELECT id FROM products WHERE product_code IS NULL OR trim(product_code) = ''").all();
  if (missingCodeRows.length) {
    const updCode = db.prepare('UPDATE products SET product_code = ? WHERE id = ?');
    for (const r of missingCodeRows) {
      updCode.run(`UEF-${String(r.id).padStart(4, '0')}`, r.id);
    }
    migrations.push(`backfilled ${missingCodeRows.length} product_code values`);
  }

  // Safely initialize missing inventory rows for existing products (no duplicates)
  const invInit = db.prepare(`
    INSERT OR IGNORE INTO inventory (product_id, stock_qty, reorder_level)
    SELECT id, 0, 2 FROM products
  `).run();
  if (invInit.changes > 0) {
    migrations.push(`initialized ${invInit.changes} inventory rows`);
  }

  // Performance & uniqueness indexes
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_products_code ON products(product_code) WHERE product_code IS NOT NULL AND product_code <> '';
    CREATE INDEX IF NOT EXISTS idx_products_name ON products(name);
    CREATE INDEX IF NOT EXISTS idx_products_brand ON products(brand);
    CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);
    CREATE INDEX IF NOT EXISTS idx_products_active ON products(active);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_product ON inventory(product_id);
    CREATE INDEX IF NOT EXISTS idx_inv_movements_prod ON inventory_movements(product_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_price_history_prod ON price_history(product_id);
    CREATE INDEX IF NOT EXISTS idx_batches_created ON print_batches(created_at);
    CREATE INDEX IF NOT EXISTS idx_batch_items_batch ON print_batch_items(batch_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_no ON invoices(invoice_no);
    CREATE INDEX IF NOT EXISTS idx_invoices_created ON invoices(created_at);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
  `);

  // Seed initial users ONLY from environment variables when empty (never hardcode production passwords)
  const userCount = db.prepare('SELECT COUNT(*) AS c FROM user_profiles').get().c;
  if (userCount === 0 && process.env.INITIAL_ADMIN_PASSWORD) {
    const insUser = db.prepare(
      'INSERT INTO user_profiles (username, full_name, role, password_hash) VALUES (?, ?, ?, ?)'
    );
    insUser.run('admin', 'Store Administrator', 'ADMIN', hashPassword(process.env.INITIAL_ADMIN_PASSWORD));
    if (process.env.INITIAL_STAFF_PASSWORD) {
      insUser.run('staff', 'Store Staff', 'STAFF', hashPassword(process.env.INITIAL_STAFF_PASSWORD));
    }
    migrations.push('seeded initial users from environment');
  }

  // Preserve custom user templates while removing obsolete non-showroom seed rows
  db.prepare("DELETE FROM tag_templates WHERE base_style IN ('classic', 'black-red', 'minimal', 'bold-offer')").run();
  const existingStyles = db.prepare('SELECT base_style FROM tag_templates').all().map(r => r.base_style);
  const hasAnyDefault = db.prepare('SELECT COUNT(*) AS c FROM tag_templates WHERE is_default = 1').get().c > 0;
  const insTpl = db.prepare('INSERT INTO tag_templates (name, base_style, config_json, is_default) VALUES (?, ?, ?, ?)');
  for (const theme of DEFAULT_SHOWROOM_THEMES) {
    if (!existingStyles.includes(theme.base_style)) {
      insTpl.run(theme.name, theme.base_style, JSON.stringify(theme.config), !hasAnyDefault && theme.is_default ? 1 : 0);
      migrations.push(`added template ${theme.base_style}`);
    }
  }

  // Seed default settings non-destructively
  const defaultSettings = {
    shop_name: 'UNIVERSAL ELECTRONICS AND FURNITURES',
    currency_symbol: '₹',
    default_warranty: '',
    require_store_gte_offer: 'true',
    default_template: 'shop-slip',
    print_margin_in: '0.25'
  };
  const insSetting = db.prepare('INSERT OR IGNORE INTO application_settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(defaultSettings)) {
    insSetting.run(k, v);
  }
  db.prepare("UPDATE application_settings SET value = 'shop-slip' WHERE key = 'default_template' AND value NOT IN ('shop-slip','shop-slip-emerald','shop-slip-wine','shop-slip-mono')").run();

  // Initialize invoice counter safely from any existing invoice rows
  const maxInvRow = db.prepare('SELECT COALESCE(MAX(invoice_no_num), 0) AS m FROM invoices').get();
  db.prepare("INSERT OR IGNORE INTO invoice_counters (counter_key, last_num) VALUES ('default', ?)").run(maxInvRow.m || 0);

  return migrations;
}

export function createSqliteStore(dbPath) {
  const db = new DatabaseSync(dbPath);
  const migrations = migrateSqliteDb(db);

  function addAudit(actor, role, action, entityType, entityId = '', details = {}) {
    db.prepare(
      'INSERT INTO audit_logs (actor, role, action, entity_type, entity_id, details_json) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(actor || 'system', role || 'ADMIN', action, entityType, String(entityId || ''), JSON.stringify(details || {}));
  }

  function nextGeneratedProductCode() {
    const row = db.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS nextId FROM products').get();
    let seq = Number(row.nextId) || 1;
    let candidate = `UEF-${String(seq).padStart(4, '0')}`;
    const checkStmt = db.prepare('SELECT 1 FROM products WHERE upper(product_code) = upper(?)');
    while (checkStmt.get(candidate)) {
      seq++;
      candidate = `UEF-${String(seq).padStart(4, '0')}`;
    }
    return candidate;
  }

  function mapProductRow(row) {
    if (!row) return null;
    const stock_qty = Number(row.stock_qty ?? 0);
    const reserved_qty = Number(row.reserved_qty ?? 0);
    const damaged_qty = Number(row.damaged_qty ?? 0);
    const reorder_level = Number(row.reorder_level ?? 2);
    const available_qty = Math.max(0, stock_qty - reserved_qty - damaged_qty);
    return {
      ...row,
      category: String(row.category || ''),
      exchange_offer: String(row.exchange_offer || ''),
      online_price: Number(row.online_price ?? 0),
      stock_qty,
      reserved_qty,
      damaged_qty,
      available_qty,
      reorder_level,
      active: Number(row.active ?? 1),
      missing_inventory: Boolean(row.missing_inventory)
    };
  }

  function recordMovement({ product_id, movement_type, qty_delta, prevStock, nextStock, prevRes, nextRes, prevDam, nextDam, note, actor }) {
    db.prepare(`
      INSERT INTO inventory_movements (
        product_id, movement_type, qty_delta,
        previous_stock, new_stock,
        previous_reserved, new_reserved,
        previous_damaged, new_damaged,
        note, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      product_id,
      movement_type || 'adjustment',
      Number(qty_delta) || 0,
      Number(prevStock) || 0,
      Number(nextStock) || 0,
      Number(prevRes) || 0,
      Number(nextRes) || 0,
      Number(prevDam) || 0,
      Number(nextDam) || 0,
      String(note || '').slice(0, 300),
      actor?.username || 'system'
    );
  }

  return {
    mode: 'SQLite',
    durable: true,
    migrations,
    close() {
      db.close();
    },

    needsBootstrap() {
      return db.prepare('SELECT COUNT(*) AS c FROM user_profiles').get().c === 0;
    },

    bootstrapAdmin({ username, full_name, password }) {
      if (!this.needsBootstrap()) {
        return { status: 403, error: 'Setup is already complete.' };
      }
      const cleanUser = String(username || '').trim();
      const cleanName = String(full_name || '').trim();
      if (!cleanUser || !cleanName || !password || String(password).length < 8) {
        return { status: 400, error: 'Username, full name, and a password of at least 8 characters are required.' };
      }
      const r = db.prepare('INSERT INTO user_profiles (username, full_name, role, password_hash) VALUES (?, ?, ?, ?)')
        .run(cleanUser, cleanName, 'ADMIN', hashPassword(password));
      const user = { id: Number(r.lastInsertRowid), username: cleanUser, full_name: cleanName, role: 'ADMIN' };
      addAudit(cleanUser, 'ADMIN', 'BOOTSTRAP_ADMIN', 'user', user.id, {});
      return { user };
    },

    authenticate(username, password, selectedRole) {
      const user = db.prepare('SELECT * FROM user_profiles WHERE lower(username) = lower(?) AND active = 1').get(String(username || '').trim());
      if (!user) return { status: 401, error: 'Invalid username or password.' };
      const check = verifyPassword(password || '', user.password_hash);
      if (!check.valid) return { status: 401, error: 'Invalid username or password.' };
      if (selectedRole && user.role !== selectedRole) {
        return { status: 403, error: `Access denied: this account is registered as ${user.role}, not ${selectedRole}.` };
      }
      if (check.needsRehash) {
        db.prepare('UPDATE user_profiles SET password_hash = ? WHERE id = ?').run(hashPassword(password), user.id);
      }
      addAudit(user.username, user.role, 'LOGIN', 'auth', user.id, { role: user.role });
      return {
        user: { id: user.id, username: user.username, full_name: user.full_name, role: user.role }
      };
    },

    getSettings() {
      const rows = db.prepare('SELECT key, value FROM application_settings').all();
      const obj = {};
      for (const r of rows) obj[r.key] = r.value;
      return obj;
    },

    updateSettings(updates, actor) {
      const stmt = db.prepare(
        "INSERT INTO application_settings (key, value, updated_at) VALUES (?, ?, datetime('now', 'localtime')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
      );
      for (const [k, v] of Object.entries(updates)) {
        if (['shop_name', 'currency_symbol', 'default_warranty', 'require_store_gte_offer', 'default_template', 'print_margin_in'].includes(k)) {
          stmt.run(k, String(v ?? ''));
        }
      }
      addAudit(actor.username, actor.role, 'UPDATE_SETTINGS', 'settings', '', updates);
      return this.getSettings();
    },

    getStats() {
      const totalProducts = db.prepare('SELECT COUNT(*) AS c FROM products WHERE active = 1').get().c;
      const inactiveProducts = db.prepare('SELECT COUNT(*) AS c FROM products WHERE active = 0').get().c;
      const stockAgg = db.prepare(`
        SELECT
          COALESCE(SUM(COALESCE(i.stock_qty, 0)), 0) AS on_hand,
          COALESCE(SUM(COALESCE(i.reserved_qty, 0)), 0) AS reserved,
          COALESCE(SUM(COALESCE(i.damaged_qty, 0)), 0) AS damaged,
          COALESCE(SUM(MAX(0, COALESCE(i.stock_qty, 0) - COALESCE(i.reserved_qty, 0) - COALESCE(i.damaged_qty, 0))), 0) AS available,
          COALESCE(SUM(CASE WHEN MAX(0, COALESCE(i.stock_qty, 0) - COALESCE(i.reserved_qty, 0) - COALESCE(i.damaged_qty, 0)) <= COALESCE(i.reorder_level, 2) THEN 1 ELSE 0 END), 0) AS low_all,
          COALESCE(SUM(CASE WHEN MAX(0, COALESCE(i.stock_qty, 0) - COALESCE(i.reserved_qty, 0) - COALESCE(i.damaged_qty, 0)) > 0 AND MAX(0, COALESCE(i.stock_qty, 0) - COALESCE(i.reserved_qty, 0) - COALESCE(i.damaged_qty, 0)) <= COALESCE(i.reorder_level, 2) THEN 1 ELSE 0 END), 0) AS low_only,
          COALESCE(SUM(CASE WHEN MAX(0, COALESCE(i.stock_qty, 0) - COALESCE(i.reserved_qty, 0) - COALESCE(i.damaged_qty, 0)) = 0 THEN 1 ELSE 0 END), 0) AS out_of_stock
        FROM products p
        LEFT JOIN inventory i ON i.product_id = p.id
        WHERE p.active = 1
      `).get();

      const totalStockUnits = Number(stockAgg?.on_hand || 0);
      const totalAvailableUnits = Number(stockAgg?.available || 0);
      const totalReservedUnits = Number(stockAgg?.reserved || 0);
      const totalDamagedUnits = Number(stockAgg?.damaged || 0);
      const lowStockCount = Number(stockAgg?.low_all || 0);
      const lowStockOnlyCount = Number(stockAgg?.low_only || 0);
      const outOfStockCount = Number(stockAgg?.out_of_stock || 0);

      const totalGenerated = db.prepare('SELECT COALESCE(SUM(total_tags), 0) AS c FROM print_batches').get().c;
      const totalPrinted = db.prepare("SELECT COALESCE(SUM(total_tags), 0) AS c FROM print_batches WHERE action_type LIKE '%Print%'").get().c;
      const updatedProducts = db.prepare('SELECT COUNT(DISTINCT product_id) AS c FROM price_history').get().c;

      const invAgg = db.prepare(`
        SELECT COUNT(*) AS invoice_count,
               COALESCE(SUM(taxable_value), 0) AS total_taxable,
               COALESCE(SUM(grand_total), 0) AS total_revenue
        FROM invoices
      `).get();
      const totalInvoices = Number(invAgg?.invoice_count || 0);
      const totalRevenue = Number((invAgg?.total_revenue || 0).toFixed(2));
      const totalTaxable = Number((invAgg?.total_taxable || 0).toFixed(2));
      const totalTax = Number(Math.max(0, totalRevenue - totalTaxable).toFixed(2));
      const salesSummary = {
        invoiceCount: totalInvoices,
        totalRevenue,
        totalTaxable,
        totalTax
      };

      const recentProducts = db.prepare(`
        SELECT p.*,
               COALESCE(i.stock_qty, 0) AS stock_qty,
               COALESCE(i.reserved_qty, 0) AS reserved_qty,
               COALESCE(i.damaged_qty, 0) AS damaged_qty,
               COALESCE(i.reorder_level, 2) AS reorder_level
        FROM products p LEFT JOIN inventory i ON i.product_id = p.id
        WHERE p.active = 1 ORDER BY p.id DESC LIMIT 5
      `).all().map(mapProductRow);

      const lowStockProducts = db.prepare(`
        SELECT p.*,
               COALESCE(i.stock_qty, 0) AS stock_qty,
               COALESCE(i.reserved_qty, 0) AS reserved_qty,
               COALESCE(i.damaged_qty, 0) AS damaged_qty,
               COALESCE(i.reorder_level, 2) AS reorder_level
        FROM products p LEFT JOIN inventory i ON i.product_id = p.id
        WHERE p.active = 1
          AND MAX(0, COALESCE(i.stock_qty, 0) - COALESCE(i.reserved_qty, 0) - COALESCE(i.damaged_qty, 0)) <= COALESCE(i.reorder_level, 2)
        ORDER BY MAX(0, COALESCE(i.stock_qty, 0) - COALESCE(i.reserved_qty, 0) - COALESCE(i.damaged_qty, 0)) ASC, p.id DESC
        LIMIT 8
      `).all().map(mapProductRow);

      const recentInvoices = db.prepare(`
        SELECT id, invoice_no, invoice_date, cust_name, cust_phone, taxable_value, grand_total, created_by, created_at
        FROM invoices ORDER BY id DESC LIMIT 5
      `).all();

      const recentBatches = db.prepare('SELECT * FROM print_batches ORDER BY id DESC LIMIT 5').all();
      const brandBreakdown = db.prepare(`
        SELECT CASE WHEN brand = '' THEN 'Unbranded' ELSE brand END AS label, COUNT(*) AS count
        FROM products WHERE active = 1 GROUP BY label ORDER BY count DESC LIMIT 6
      `).all();

      return {
        totalProducts,
        inactiveProducts,
        totalStockUnits,
        totalAvailableUnits,
        totalReservedUnits,
        totalDamagedUnits,
        lowStockCount,
        lowStockOnlyCount,
        outOfStockCount,
        totalGenerated,
        totalPrinted,
        updatedProducts,
        totalInvoices,
        salesSummary,
        recentProducts,
        lowStockProducts,
        recentInvoices,
        recentBatches,
        brandBreakdown
      };
    },

    listProducts({ q = '', brand = '', category = '', filter = 'recent', status = 'active' } = {}) {
      let rows = db.prepare(`
        SELECT p.*,
               COALESCE(i.stock_qty, 0) AS stock_qty,
               COALESCE(i.reserved_qty, 0) AS reserved_qty,
               COALESCE(i.damaged_qty, 0) AS damaged_qty,
               COALESCE(i.reorder_level, 2) AS reorder_level,
               CASE WHEN i.id IS NULL THEN 1 ELSE 0 END AS missing_inventory
        FROM products p
        LEFT JOIN inventory i ON i.product_id = p.id
      `).all().map(mapProductRow);

      if (status === 'active') rows = rows.filter(r => r.active === 1);
      else if (status === 'inactive') rows = rows.filter(r => r.active === 0);

      const ql = q.trim().toLowerCase();
      if (ql) {
        rows = rows.filter(r =>
          String(r.name || '').toLowerCase().includes(ql) ||
          String(r.brand || '').toLowerCase().includes(ql) ||
          String(r.model || '').toLowerCase().includes(ql) ||
          String(r.category || '').toLowerCase().includes(ql) ||
          String(r.product_code || '').toLowerCase().includes(ql)
        );
      }

      const bl = brand.trim().toLowerCase();
      if (bl) rows = rows.filter(r => String(r.brand || '').toLowerCase() === bl);

      const cl = category.trim().toLowerCase();
      if (cl) rows = rows.filter(r => String(r.category || '').toLowerCase() === cl);

      if (filter === 'with-warranty') rows = rows.filter(r => Boolean(r.warranty));
      if (filter === 'no-warranty') rows = rows.filter(r => !r.warranty);
      if (filter === 'low-stock') rows = rows.filter(r => r.available_qty <= r.reorder_level);
      if (filter === 'out-of-stock') rows = rows.filter(r => r.available_qty === 0);
      if (filter === 'in-stock') rows = rows.filter(r => r.available_qty > r.reorder_level);
      if (filter === 'has-reserved') rows = rows.filter(r => r.reserved_qty > 0);
      if (filter === 'has-damaged') rows = rows.filter(r => r.damaged_qty > 0);

      if (filter === 'lowest-price') rows.sort((a, b) => a.offer_price - b.offer_price);
      else if (filter === 'highest-price') rows.sort((a, b) => b.offer_price - a.offer_price);
      else if (filter === 'name-asc') rows.sort((a, b) => String(a.name).localeCompare(String(b.name)));
      else if (filter === 'modified') rows.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
      else if (filter === 'stock-low') rows.sort((a, b) => a.available_qty - b.available_qty);
      else if (filter === 'stock-high') rows.sort((a, b) => b.available_qty - a.available_qty);
      else rows.sort((a, b) => b.id - a.id);

      return rows;
    },

    getProductById(id) {
      const row = db.prepare(`
        SELECT p.*,
               COALESCE(i.stock_qty, 0) AS stock_qty,
               COALESCE(i.reserved_qty, 0) AS reserved_qty,
               COALESCE(i.damaged_qty, 0) AS damaged_qty,
               COALESCE(i.reorder_level, 2) AS reorder_level,
               CASE WHEN i.id IS NULL THEN 1 ELSE 0 END AS missing_inventory
        FROM products p LEFT JOIN inventory i ON i.product_id = p.id WHERE p.id = ?
      `).get(id);
      return mapProductRow(row);
    },

    createProduct(product, actor) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const code = product.product_code || nextGeneratedProductCode();
        const dup = db.prepare('SELECT id FROM products WHERE upper(product_code) = upper(?)').get(code);
        if (dup) {
          db.exec('ROLLBACK');
          return { status: 409, error: `SKU / Product Code "${code}" already exists.` };
        }
        const res = db.prepare(`
          INSERT INTO products (product_code, name, brand, model, category, mrp, store_price, online_price, offer_price, savings, warranty, free_offer, exchange_offer, key_features, active)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          code,
          String(product.name || '').trim(),
          String(product.brand || '').trim(),
          String(product.model || '').trim(),
          String(product.category || '').trim(),
          Number(product.mrp) || 0,
          Number(product.store_price) || 0,
          Number(product.online_price) || 0,
          Number(product.offer_price) || 0,
          Number(product.savings) || 0,
          String(product.warranty || '').trim(),
          String(product.free_offer || '').trim(),
          String(product.exchange_offer || '').trim(),
          String(product.key_features || '').trim(),
          product.active ?? 1
        );
        const newId = Number(res.lastInsertRowid);
        const sq = product.stock_qty ?? 0;
        const rq = product.reserved_qty ?? 0;
        const dq = product.damaged_qty ?? 0;
        const rl = product.reorder_level ?? 2;
        db.prepare(`
          INSERT INTO inventory (product_id, stock_qty, reserved_qty, damaged_qty, reorder_level)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(product_id) DO UPDATE SET
            stock_qty = excluded.stock_qty,
            reserved_qty = excluded.reserved_qty,
            damaged_qty = excluded.damaged_qty,
            reorder_level = excluded.reorder_level
        `).run(newId, sq, rq, dq, rl);

        if (sq > 0 || rq > 0 || dq > 0) {
          recordMovement({
            product_id: newId,
            movement_type: 'restock',
            qty_delta: sq,
            prevStock: 0,
            nextStock: sq,
            prevRes: 0,
            nextRes: rq,
            prevDam: 0,
            nextDam: dq,
            note: 'Initial product stock',
            actor
          });
        }

        addAudit(actor.username, actor.role, 'CREATE_PRODUCT', 'product', newId, { product_code: code, name: product.name, stock_qty: sq });
        db.exec('COMMIT');
        return { product: this.getProductById(newId) };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    updateProduct(id, product, actor) {
      const existing = this.getProductById(id);
      if (!existing) return { status: 404, error: 'Product not found.' };

      const code = product.product_code || existing.product_code || nextGeneratedProductCode();
      const dup = db.prepare('SELECT id FROM products WHERE upper(product_code) = upper(?) AND id <> ?').get(code, id);
      if (dup) return { status: 409, error: `SKU / Product Code "${code}" already exists.` };

      const nextStock = product.stock_qty !== undefined ? product.stock_qty : existing.stock_qty;
      const nextRes = product.reserved_qty !== undefined ? product.reserved_qty : existing.reserved_qty;
      const nextDam = product.damaged_qty !== undefined ? product.damaged_qty : existing.damaged_qty;
      const nextReorder = product.reorder_level !== undefined ? product.reorder_level : existing.reorder_level;
      if (nextRes + nextDam > nextStock) {
        return { status: 400, error: 'Reserved plus damaged stock cannot exceed on-hand stock.' };
      }

      db.exec('BEGIN IMMEDIATE');
      try {
        if (existing.mrp !== product.mrp || existing.store_price !== product.store_price || existing.online_price !== product.online_price || existing.offer_price !== product.offer_price) {
          db.prepare(`
            INSERT INTO price_history (product_id, old_mrp, new_mrp, old_store_price, new_store_price, old_online_price, new_online_price, old_offer_price, new_offer_price, changed_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(id, existing.mrp, product.mrp, existing.store_price, product.store_price, existing.online_price ?? 0, product.online_price ?? 0, existing.offer_price, product.offer_price, actor.username);
        }

        db.prepare(`
          UPDATE products
          SET product_code = ?, name = ?, brand = ?, model = ?, category = ?, mrp = ?, store_price = ?, online_price = ?, offer_price = ?,
              savings = ?, warranty = ?, free_offer = ?, exchange_offer = ?, key_features = ?, active = COALESCE(?, active),
              updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(
          code,
          String(product.name || existing.name).trim(),
          String(product.brand ?? existing.brand ?? '').trim(),
          String(product.model ?? existing.model ?? '').trim(),
          String(product.category ?? existing.category ?? '').trim(),
          Number(product.mrp ?? existing.mrp),
          Number(product.store_price ?? existing.store_price),
          Number(product.online_price ?? existing.online_price ?? 0),
          Number(product.offer_price ?? existing.offer_price),
          Number(product.savings ?? existing.savings),
          String(product.warranty ?? existing.warranty ?? '').trim(),
          String(product.free_offer ?? existing.free_offer ?? '').trim(),
          String(product.exchange_offer ?? existing.exchange_offer ?? '').trim(),
          String(product.key_features ?? existing.key_features ?? '').trim(),
          product.active === undefined ? null : product.active, id
        );

        // Safely create or update inventory row without creating duplicates
        db.prepare(`
          INSERT INTO inventory (product_id, stock_qty, reserved_qty, damaged_qty, reorder_level, updated_at)
          VALUES (?, ?, ?, ?, ?, datetime('now', 'localtime'))
          ON CONFLICT(product_id) DO UPDATE SET
            stock_qty = excluded.stock_qty,
            reserved_qty = excluded.reserved_qty,
            damaged_qty = excluded.damaged_qty,
            reorder_level = excluded.reorder_level,
            updated_at = excluded.updated_at
        `).run(id, nextStock, nextRes, nextDam, nextReorder);

        if (nextStock !== existing.stock_qty || nextRes !== existing.reserved_qty || nextDam !== existing.damaged_qty) {
          recordMovement({
            product_id: id,
            movement_type: 'adjustment',
            qty_delta: nextStock - existing.stock_qty,
            prevStock: existing.stock_qty,
            nextStock,
            prevRes: existing.reserved_qty,
            nextRes,
            prevDam: existing.damaged_qty,
            nextDam,
            note: 'Updated via product editor',
            actor
          });
        }

        addAudit(actor.username, actor.role, 'UPDATE_PRODUCT', 'product', id, { product_code: code, name: product.name, stock_qty: nextStock });
        db.exec('COMMIT');
        return { product: this.getProductById(id) };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    updateInventory(id, payload = {}, actor) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const existing = this.getProductById(id);
        if (!existing) {
          db.exec('ROLLBACK');
          return { status: 404, error: 'Product not found.' };
        }
        const mode = payload.mode === 'adjust' || (payload.delta !== undefined && payload.delta !== '') ? 'adjust' : 'set';
        const delta = mode === 'adjust' ? Number(payload.delta || 0) : 0;
        if (mode === 'adjust' && !Number.isInteger(delta)) {
          db.exec('ROLLBACK');
          return { status: 400, error: 'Adjustment quantity must be a whole number.' };
        }

        const sq = mode === 'adjust'
          ? existing.stock_qty + delta
          : (payload.stock_qty !== undefined ? Number(payload.stock_qty) : existing.stock_qty);
        const rq = payload.reserved_qty !== undefined ? Number(payload.reserved_qty) : existing.reserved_qty;
        const dq = payload.damaged_qty !== undefined ? Number(payload.damaged_qty) : existing.damaged_qty;
        const rl = payload.reorder_level !== undefined ? Number(payload.reorder_level) : existing.reorder_level;

        if (!Number.isInteger(sq) || sq < 0 || !Number.isInteger(rq) || rq < 0 || !Number.isInteger(dq) || dq < 0 || !Number.isInteger(rl) || rl < 0) {
          db.exec('ROLLBACK');
          return { status: 400, error: 'Stock, reserved, damaged, and reorder values must be non-negative whole numbers.' };
        }
        if (rq + dq > sq) {
          db.exec('ROLLBACK');
          return { status: 400, error: 'Reserved plus damaged stock cannot exceed on-hand stock.' };
        }

        db.prepare(`
          INSERT INTO inventory (product_id, stock_qty, reserved_qty, damaged_qty, reorder_level, updated_at)
          VALUES (?, ?, ?, ?, ?, datetime('now', 'localtime'))
          ON CONFLICT(product_id) DO UPDATE SET
            stock_qty = excluded.stock_qty,
            reserved_qty = excluded.reserved_qty,
            damaged_qty = excluded.damaged_qty,
            reorder_level = excluded.reorder_level,
            updated_at = excluded.updated_at
        `).run(id, sq, rq, dq, rl);

        if (sq !== existing.stock_qty || rq !== existing.reserved_qty || dq !== existing.damaged_qty || delta !== 0) {
          recordMovement({
            product_id: id,
            movement_type: payload.movement_type || (delta > 0 ? 'restock' : delta < 0 ? 'sale' : 'adjustment'),
            qty_delta: sq - existing.stock_qty,
            prevStock: existing.stock_qty,
            nextStock: sq,
            prevRes: existing.reserved_qty,
            nextRes: rq,
            prevDam: existing.damaged_qty,
            nextDam: dq,
            note: payload.note || '',
            actor
          });
        }

        addAudit(actor.username, actor.role, 'UPDATE_INVENTORY', 'inventory', id, {
          old_stock: existing.stock_qty,
          new_stock: sq,
          reserved_qty: rq,
          damaged_qty: dq,
          reorder_level: rl,
          note: payload.note || ''
        });
        db.exec('COMMIT');
        return { product: this.getProductById(id) };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    listInventoryMovements({ product_id = null, movement_type = '', q = '', limit = 100 } = {}) {
      let rows = db.prepare(`
        SELECT m.*, p.name AS product_name, p.product_code, p.brand
        FROM inventory_movements m
        JOIN products p ON p.id = m.product_id
        ORDER BY m.id DESC
        LIMIT ?
      `).all(Math.min(500, Math.max(1, Number(limit) || 100)));

      if (product_id) {
        rows = rows.filter(r => Number(r.product_id) === Number(product_id));
      }
      if (movement_type) {
        rows = rows.filter(r => String(r.movement_type).toLowerCase() === String(movement_type).toLowerCase());
      }
      const ql = String(q || '').trim().toLowerCase();
      if (ql) {
        rows = rows.filter(r =>
          String(r.product_name || '').toLowerCase().includes(ql) ||
          String(r.product_code || '').toLowerCase().includes(ql) ||
          String(r.note || '').toLowerCase().includes(ql) ||
          String(r.created_by || '').toLowerCase().includes(ql)
        );
      }
      return rows;
    },

    setProductStatus(id, active, actor) {
      const existing = this.getProductById(id);
      if (!existing) return { status: 404, error: 'Product not found.' };
      db.prepare("UPDATE products SET active = ?, updated_at = datetime('now', 'localtime') WHERE id = ?").run(active ? 1 : 0, id);
      addAudit(actor.username, actor.role, active ? 'REACTIVATE_PRODUCT' : 'DEACTIVATE_PRODUCT', 'product', id, { name: existing.name });
      return { product: this.getProductById(id) };
    },

    bulkProductAction(ids, action, actor) {
      const cleanIds = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
      if (!cleanIds.length) return { status: 400, error: 'No products selected.' };
      if (!['deactivate', 'reactivate'].includes(action)) return { status: 400, error: 'Unsupported bulk action.' };
      const val = action === 'reactivate' ? 1 : 0;
      db.exec('BEGIN IMMEDIATE');
      try {
        const stmt = db.prepare("UPDATE products SET active = ?, updated_at = datetime('now', 'localtime') WHERE id = ?");
        let count = 0;
        for (const id of cleanIds) {
          count += stmt.run(val, id).changes;
        }
        addAudit(actor.username, actor.role, `BULK_${action.toUpperCase()}`, 'product', cleanIds.join(','), { count });
        db.exec('COMMIT');
        return { updated: count };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    deleteProduct(id, actor, { hard = false } = {}) {
      const existing = this.getProductById(id);
      if (!existing) return { status: 404, error: 'Product not found.' };
      if (!hard) {
        return this.setProductStatus(id, false, actor);
      }
      const refCount = db.prepare('SELECT COUNT(*) AS c FROM print_batch_items WHERE product_id = ?').get(id).c;
      if (refCount > 0) {
        return { status: 409, error: 'Cannot permanently delete product with print history; deactivate it instead.' };
      }
      db.prepare('DELETE FROM products WHERE id = ?').run(id);
      addAudit(actor.username, actor.role, 'DELETE_PRODUCT', 'product', id, { name: existing.name });
      return { deleted: true };
    },

    getPriceHistory(productId) {
      return db.prepare('SELECT * FROM price_history WHERE product_id = ? ORDER BY id DESC').all(productId);
    },

    listTemplates() {
      return db.prepare('SELECT * FROM tag_templates ORDER BY is_default DESC, id ASC').all();
    },

    createTemplate(tpl, actor) {
      db.exec('BEGIN IMMEDIATE');
      try {
        if (tpl.is_default) {
          db.prepare('UPDATE tag_templates SET is_default = 0').run();
        }
        const r = db.prepare(
          'INSERT INTO tag_templates (name, base_style, config_json, is_default) VALUES (?, ?, ?, ?)'
        ).run(tpl.name, tpl.base_style, tpl.config_json, tpl.is_default ? 1 : 0);
        if (tpl.is_default) {
          db.prepare("INSERT INTO application_settings (key, value, updated_at) VALUES ('default_template', ?, datetime('now','localtime')) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").run(tpl.base_style);
        }
        const created = db.prepare('SELECT * FROM tag_templates WHERE id = ?').get(r.lastInsertRowid);
        addAudit(actor.username, actor.role, 'CREATE_TEMPLATE', 'template', created.id, { name: created.name, base_style: created.base_style });
        db.exec('COMMIT');
        return { template: created };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    updateTemplate(id, tpl, actor) {
      const existing = db.prepare('SELECT * FROM tag_templates WHERE id = ?').get(id);
      if (!existing) return { status: 404, error: 'Template not found.' };
      db.exec('BEGIN IMMEDIATE');
      try {
        if (tpl.is_default) {
          db.prepare('UPDATE tag_templates SET is_default = 0').run();
          db.prepare("INSERT INTO application_settings (key, value, updated_at) VALUES ('default_template', ?, datetime('now','localtime')) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").run(tpl.base_style);
        }
        db.prepare('UPDATE tag_templates SET name = ?, base_style = ?, config_json = ?, is_default = ? WHERE id = ?')
          .run(tpl.name, tpl.base_style, tpl.config_json, tpl.is_default ? 1 : existing.is_default, id);
        const updated = db.prepare('SELECT * FROM tag_templates WHERE id = ?').get(id);
        addAudit(actor.username, actor.role, 'UPDATE_TEMPLATE', 'template', id, { name: updated.name });
        db.exec('COMMIT');
        return { template: updated };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    deleteTemplate(id, actor) {
      const existing = db.prepare('SELECT * FROM tag_templates WHERE id = ?').get(id);
      if (!existing) return { status: 404, error: 'Template not found.' };
      if (existing.is_default) return { status: 400, error: 'Cannot delete the active default template.' };
      const count = db.prepare('SELECT COUNT(*) AS c FROM tag_templates').get().c;
      if (count <= 1) return { status: 400, error: 'At least one template must remain.' };
      db.prepare('DELETE FROM tag_templates WHERE id = ?').run(id);
      addAudit(actor.username, actor.role, 'DELETE_TEMPLATE', 'template', id, { name: existing.name });
      return { deleted: true };
    },

    listBatches({ q = '', action = '', layout = '' } = {}) {
      let batches = db.prepare(`
        SELECT pb.*,
               COALESCE(NULLIF(pb.template_name, ''), '') AS template_name,
               COALESCE(NULLIF(pb.status, ''), 'Completed') AS status,
               COALESCE((SELECT COUNT(*) FROM print_batch_items pbi WHERE pbi.batch_id = pb.id), 1) AS item_count
        FROM print_batches pb
        ORDER BY pb.id DESC
        LIMIT 250
      `).all();

      let legacy = db.prepare('SELECT * FROM print_history ORDER BY id DESC LIMIT 100').all().map(r => ({
        id: `legacy-${r.id}`,
        batch_name: r.product_name,
        action_type: r.action_type,
        total_tags: r.tag_count || 1,
        item_count: 1,
        sheet_layout: 'legacy',
        template_name: 'Legacy',
        status: 'Completed',
        created_by: 'legacy',
        created_at: r.printed_at,
        is_legacy: true
      }));

      const ql = String(q || '').trim().toLowerCase();
      const act = String(action || '').trim().toLowerCase();
      const lay = String(layout || '').trim().toLowerCase();

      const matchesLayout = (batchLayout, filterLay) => {
        if (!filterLay) return true;
        const raw = String(batchLayout || '').toLowerCase();
        if (filterLay === 'single') return raw === 'single' || raw === '75x116mm' || raw === '2.40x3.34';
        return raw === filterLay || raw === `a4-${filterLay}` || raw.endsWith(`-${filterLay}`);
      };

      const applyFilters = (arr) => arr.filter(b => {
        if (ql) {
          const code = `#pb-${String(b.id).padStart(4, '0')}`;
          const hay = `${code} ${b.batch_name || ''} ${b.sheet_layout || ''} ${b.template_name || ''} ${b.created_by || ''}`.toLowerCase();
          if (!hay.includes(ql)) return false;
        }
        if (act && !String(b.action_type || '').toLowerCase().includes(act)) return false;
        if (!matchesLayout(b.sheet_layout, lay)) return false;
        return true;
      });

      batches = applyFilters(batches);
      legacy = applyFilters(legacy);
      return { batches, legacy };
    },

    getBatchItems(batchId) {
      const batch = db.prepare('SELECT * FROM print_batches WHERE id = ?').get(batchId);
      const items = db.prepare('SELECT * FROM print_batch_items WHERE batch_id = ?').all(batchId);
      return { batch, items };
    },

    createBatch({ batch_name, action_type, sheet_layout, template_name, items }, actor) {
      const list = Array.isArray(items) ? items : [];
      const totalTags = list.reduce((s, it) => s + Math.max(1, Number(it.qty || 1)), 0) || 1;
      db.exec('BEGIN IMMEDIATE');
      try {
        // Printing strictly logs batch history and MUST NEVER alter inventory quantities
        const r = db.prepare(`
          INSERT INTO print_batches (batch_name, action_type, total_tags, sheet_layout, template_name, status, created_by)
          VALUES (?, ?, ?, ?, ?, 'Completed', ?)
        `).run(
          batch_name || 'Price Tag Batch',
          action_type || 'PDF Export',
          totalTags,
          sheet_layout || 'single',
          String(template_name || '').trim(),
          actor.username
        );

        const batchId = Number(r.lastInsertRowid);
        const insItem = db.prepare(`
          INSERT INTO print_batch_items (batch_id, product_id, product_name, brand, model, free_offer, exchange_offer, warranty, product_code, qty, mrp, store_price, online_price, offer_price, savings)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const it of list) {
          insItem.run(
            batchId,
            it.id || null,
            it.name || 'Custom Tag',
            String(it.brand || ''),
            String(it.model || ''),
            String(it.free_offer || ''),
            String(it.exchange_offer || ''),
            String(it.warranty || ''),
            String(it.product_code || it.sku || ''),
            Math.max(1, Number(it.qty || 1)),
            Number(it.mrp) || 0,
            Number(it.store_price) || 0,
            Number(it.online_price) || 0,
            Number(it.offer_price) || 0,
            Number(it.savings) || 0
          );
        }
        db.exec('COMMIT');
        return { id: batchId, total_tags: totalTags };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    peekNextInvoiceNumber() {
      const row = db.prepare("SELECT last_num FROM invoice_counters WHERE counter_key = 'default'").get();
      const maxRow = db.prepare('SELECT COALESCE(MAX(invoice_no_num), 0) AS m FROM invoices').get();
      const currentMax = Math.max(Number(row?.last_num || 0), Number(maxRow?.m || 0));
      let next = currentMax + 1;
      const check = db.prepare('SELECT 1 FROM invoices WHERE invoice_no = ?');
      while (check.get(String(next))) next++;
      return String(next);
    },

    listInvoices() {
      return db.prepare(`
        SELECT id, invoice_no, invoice_date, cust_name, cust_address, cust_phone,
               sgst_rate, cgst_rate, igst_rate, taxable_value, grand_total, created_by, created_at, updated_at
        FROM invoices ORDER BY id DESC LIMIT 150
      `).all();
    },

    getInvoiceById(id) {
      const row = db.prepare('SELECT * FROM invoices WHERE id = ?').get(id);
      if (!row) return null;
      return {
        ...row,
        items: JSON.parse(row.items_json || '[]'),
        shopMeta: JSON.parse(row.shop_meta_json || '{}'),
        bankMeta: JSON.parse(row.bank_meta_json || '{}')
      };
    },

    saveInvoice(inv, actor, { updateId = null } = {}) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const items = Array.isArray(inv.items) ? inv.items : [];
        const taxableValue = inv.taxableValue !== undefined
          ? Number(inv.taxableValue) || 0
          : Number(items.reduce((s, it) => s + (Number(it.qty || 0) * Number(it.rate || 0)), 0).toFixed(2));
        const sgstRate = Number(inv.sgstRate ?? 9);
        const cgstRate = Number(inv.cgstRate ?? 9);
        const igstRate = Number(inv.igstRate ?? 0);
        const grandTotal = inv.grandTotal !== undefined
          ? Number(inv.grandTotal) || 0
          : Number((taxableValue * (1 + (sgstRate + cgstRate + igstRate) / 100)).toFixed(2));
        const invoiceDate = String(inv.invoiceDate || '');
        const custName = String(inv.custName || '');
        const custAddress = String(inv.custAddress || '');
        const custPhone = String(inv.custPhone || '');
        const amountInWords = String(inv.amountInWords || '');
        const shopMeta = JSON.stringify(inv.shopMeta || {});
        const bankMeta = JSON.stringify(inv.bankMeta || {});
        const itemsJson = JSON.stringify(items);

        let invoiceNo = String(inv.invoiceNo || '').trim();
        let invoiceNoNum = /^\d+$/.test(invoiceNo) ? Number(invoiceNo) : null;

        if (updateId) {
          const existing = db.prepare('SELECT * FROM invoices WHERE id = ?').get(updateId);
          if (!existing) {
            db.exec('ROLLBACK');
            return { status: 404, error: 'Invoice not found.' };
          }
          if (!invoiceNo) invoiceNo = existing.invoice_no;
          invoiceNoNum = /^\d+$/.test(invoiceNo) ? Number(invoiceNo) : null;
          const dup = db.prepare('SELECT id FROM invoices WHERE invoice_no = ? AND id <> ?').get(invoiceNo, updateId);
          if (dup) {
            db.exec('ROLLBACK');
            return { status: 409, error: `Invoice No. ${invoiceNo} already exists.` };
          }
          db.prepare(`
            UPDATE invoices
            SET invoice_no = ?, invoice_no_num = ?, invoice_date = ?, cust_name = ?, cust_address = ?, cust_phone = ?,
                sgst_rate = ?, cgst_rate = ?, igst_rate = ?, taxable_value = ?, grand_total = ?,
                amount_in_words = ?, items_json = ?, shop_meta_json = ?, bank_meta_json = ?,
                updated_at = datetime('now', 'localtime')
            WHERE id = ?
          `).run(
            invoiceNo, invoiceNoNum, invoiceDate, custName, custAddress, custPhone,
            sgstRate, cgstRate, igstRate, taxableValue, grandTotal,
            amountInWords, itemsJson, shopMeta, bankMeta, updateId
          );
          if (invoiceNoNum !== null) {
            db.prepare("UPDATE invoice_counters SET last_num = MAX(last_num, ?) WHERE counter_key = 'default'").run(invoiceNoNum);
          }
          addAudit(actor.username, actor.role, 'UPDATE_INVOICE', 'invoice', updateId, { invoice_no: invoiceNo, grand_total: grandTotal });
          db.exec('COMMIT');
          return { invoice: this.getInvoiceById(updateId) };
        }

        if (!invoiceNo) {
          const cRow = db.prepare("SELECT last_num FROM invoice_counters WHERE counter_key = 'default'").get();
          const mRow = db.prepare('SELECT COALESCE(MAX(invoice_no_num), 0) AS m FROM invoices').get();
          let seq = Math.max(Number(cRow?.last_num || 0), Number(mRow?.m || 0)) + 1;
          const check = db.prepare('SELECT 1 FROM invoices WHERE invoice_no = ?');
          while (check.get(String(seq))) seq++;
          invoiceNo = String(seq);
          invoiceNoNum = seq;
        } else {
          const dup = db.prepare('SELECT id FROM invoices WHERE invoice_no = ?').get(invoiceNo);
          if (dup) {
            db.exec('ROLLBACK');
            return { status: 409, error: `Invoice No. ${invoiceNo} already exists. Please use a unique number.` };
          }
        }

        const r = db.prepare(`
          INSERT INTO invoices (
            invoice_no, invoice_no_num, invoice_date, cust_name, cust_address, cust_phone,
            sgst_rate, cgst_rate, igst_rate, taxable_value, grand_total,
            amount_in_words, items_json, shop_meta_json, bank_meta_json, created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          invoiceNo, invoiceNoNum, invoiceDate, custName, custAddress, custPhone,
          sgstRate, cgstRate, igstRate, taxableValue, grandTotal,
          amountInWords, itemsJson, shopMeta, bankMeta, actor.username
        );

        if (invoiceNoNum !== null) {
          db.prepare("UPDATE invoice_counters SET last_num = MAX(last_num, ?) WHERE counter_key = 'default'").run(invoiceNoNum);
        }
        const newId = Number(r.lastInsertRowid);
        addAudit(actor.username, actor.role, 'CREATE_INVOICE', 'invoice', newId, { invoice_no: invoiceNo, grand_total: grandTotal });
        db.exec('COMMIT');
        return { invoice: this.getInvoiceById(newId) };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    },

    listUsers() {
      return db.prepare('SELECT id, username, full_name, role, active, created_at FROM user_profiles ORDER BY id ASC').all();
    },

    createUser({ username, full_name, role, password }, actor) {
      const cleanUser = String(username || '').trim();
      const cleanName = String(full_name || '').trim();
      const cleanRole = role === 'ADMIN' ? 'ADMIN' : 'STAFF';
      if (!cleanUser || !cleanName || !password || String(password).length < 6) {
        return { status: 400, error: 'Username, full name, and a password of at least 6 characters are required.' };
      }
      const dup = db.prepare('SELECT id FROM user_profiles WHERE lower(username) = lower(?)').get(cleanUser);
      if (dup) return { status: 409, error: 'Username already exists.' };
      const r = db.prepare('INSERT INTO user_profiles (username, full_name, role, password_hash) VALUES (?, ?, ?, ?)')
        .run(cleanUser, cleanName, cleanRole, hashPassword(password));
      addAudit(actor.username, actor.role, 'CREATE_USER', 'user', r.lastInsertRowid, { username: cleanUser, role: cleanRole });
      return { id: Number(r.lastInsertRowid) };
    },

    updateUserStatus(id, active, actor) {
      const target = db.prepare('SELECT id, username, role FROM user_profiles WHERE id = ?').get(id);
      if (!target) return { status: 404, error: 'User not found.' };
      if (target.id === actor.id && !active) {
        return { status: 400, error: 'You cannot deactivate your own currently logged-in account.' };
      }
      db.prepare('UPDATE user_profiles SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
      addAudit(actor.username, actor.role, active ? 'ACTIVATE_USER' : 'DEACTIVATE_USER', 'user', id, { username: target.username });
      return { ok: true };
    },

    updateUserPassword(id, newPassword, actor) {
      if (!newPassword || String(newPassword).length < 8) {
        return { status: 400, error: 'New password must be at least 8 characters.' };
      }
      const target = db.prepare('SELECT id, username FROM user_profiles WHERE id = ?').get(id);
      if (!target) return { status: 404, error: 'User not found.' };
      db.prepare('UPDATE user_profiles SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), id);
      addAudit(actor.username, actor.role, 'RESET_USER_PASSWORD', 'user', id, { username: target.username });
      return { ok: true };
    },

    listAuditLogs(limit = 100) {
      return db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?').all(limit);
    },

    exportBackup(actor) {
      const snapshot = {
        exported_at: new Date().toISOString(),
        schema_version: 3,
        products: db.prepare('SELECT * FROM products ORDER BY id ASC').all(),
        inventory: db.prepare('SELECT * FROM inventory ORDER BY id ASC').all(),
        inventory_movements: db.prepare('SELECT * FROM inventory_movements ORDER BY id ASC').all(),
        price_history: db.prepare('SELECT * FROM price_history ORDER BY id ASC').all(),
        tag_templates: db.prepare('SELECT * FROM tag_templates ORDER BY id ASC').all(),
        print_batches: db.prepare('SELECT * FROM print_batches ORDER BY id ASC').all(),
        print_batch_items: db.prepare('SELECT * FROM print_batch_items ORDER BY id ASC').all(),
        print_history: db.prepare('SELECT * FROM print_history ORDER BY id ASC').all(),
        invoices: db.prepare('SELECT * FROM invoices ORDER BY id ASC').all(),
        application_settings: db.prepare('SELECT * FROM application_settings ORDER BY key ASC').all()
      };
      addAudit(actor.username, actor.role, 'EXPORT_BACKUP', 'backup', '', { products: snapshot.products.length, invoices: snapshot.invoices.length });
      return snapshot;
    },

    restoreBackup(snapshot, actor) {
      if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.products)) {
        return { status: 400, error: 'Invalid backup snapshot format.' };
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        let restoredProducts = 0;
        const insProd = db.prepare(`
          INSERT INTO products (product_code, name, brand, model, category, mrp, store_price, online_price, offer_price, savings, warranty, free_offer, exchange_offer, key_features, active)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(product_code) DO UPDATE SET
            name = excluded.name, brand = excluded.brand, model = excluded.model, category = excluded.category,
            mrp = excluded.mrp, store_price = excluded.store_price, online_price = excluded.online_price, offer_price = excluded.offer_price,
            savings = excluded.savings, warranty = excluded.warranty, free_offer = excluded.free_offer,
            exchange_offer = excluded.exchange_offer, key_features = excluded.key_features, active = excluded.active, updated_at = datetime('now','localtime')
        `);
        const getByCode = db.prepare('SELECT id FROM products WHERE product_code = ?');
        const upsertInv = db.prepare(`
          INSERT INTO inventory (product_id, stock_qty, reserved_qty, damaged_qty, reorder_level, updated_at)
          VALUES (?, ?, ?, ?, ?, datetime('now','localtime'))
          ON CONFLICT(product_id) DO UPDATE SET
            stock_qty = excluded.stock_qty,
            reserved_qty = excluded.reserved_qty,
            damaged_qty = excluded.damaged_qty,
            reorder_level = excluded.reorder_level
        `);
        const invMap = new Map();
        if (Array.isArray(snapshot.inventory)) {
          for (const iv of snapshot.inventory) invMap.set(iv.product_id, iv);
        }

        for (const p of snapshot.products) {
          if (!p.name) continue;
          const code = p.product_code || nextGeneratedProductCode();
          insProd.run(code, p.name, p.brand || '', p.model || '', p.category || '', Number(p.mrp) || 0, Number(p.store_price) || 0, Number(p.online_price) || 0, Number(p.offer_price) || 0, Number(p.savings) || 0, p.warranty || '', p.free_offer || '', p.exchange_offer || '', p.key_features || '', p.active ?? 1);
          const row = getByCode.get(code);
          const iv = invMap.get(p.id);
          if (row) {
            upsertInv.run(
              row.id,
              Number(iv?.stock_qty ?? p.stock_qty ?? 0),
              Number(iv?.reserved_qty ?? p.reserved_qty ?? 0),
              Number(iv?.damaged_qty ?? p.damaged_qty ?? 0),
              Number(iv?.reorder_level ?? p.reorder_level ?? 2)
            );
          }
          restoredProducts++;
        }

        let restoredInvoices = 0;
        if (Array.isArray(snapshot.invoices)) {
          const insInv = db.prepare(`
            INSERT OR IGNORE INTO invoices (invoice_no, invoice_no_num, invoice_date, cust_name, cust_address, cust_phone, sgst_rate, cgst_rate, igst_rate, taxable_value, grand_total, amount_in_words, items_json, shop_meta_json, bank_meta_json, created_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (const inv of snapshot.invoices) {
            if (!inv.invoice_no) continue;
            const num = /^\d+$/.test(String(inv.invoice_no)) ? Number(inv.invoice_no) : null;
            restoredInvoices += insInv.run(
              inv.invoice_no, num, inv.invoice_date || '', inv.cust_name || '', inv.cust_address || '', inv.cust_phone || '',
              Number(inv.sgst_rate ?? 9), Number(inv.cgst_rate ?? 9), Number(inv.igst_rate ?? 0),
              Number(inv.taxable_value ?? 0), Number(inv.grand_total ?? 0), inv.amount_in_words || '',
              inv.items_json || JSON.stringify(inv.items || []), inv.shop_meta_json || '{}', inv.bank_meta_json || '{}', inv.created_by || actor.username
            ).changes;
          }
          const maxNum = db.prepare('SELECT COALESCE(MAX(invoice_no_num), 0) AS m FROM invoices').get().m || 0;
          db.prepare("UPDATE invoice_counters SET last_num = MAX(last_num, ?) WHERE counter_key = 'default'").run(maxNum);
        }

        addAudit(actor.username, actor.role, 'RESTORE_BACKUP', 'backup', '', { restoredProducts, restoredInvoices });
        db.exec('COMMIT');
        return { restoredProducts, restoredInvoices };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        throw err;
      }
    }
  };
}
