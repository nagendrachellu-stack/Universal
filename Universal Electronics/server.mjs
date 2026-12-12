import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.VERCEL
  ? '/tmp/universal_electronics.db'
  : path.join(__dirname, 'universal_electronics.db');
const PUBLIC_DIR = path.join(__dirname, 'public');

const db = new DatabaseSync(DB_PATH);

// 1. Initialize 7-table SQLite Schema
db.exec(`
  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    brand TEXT DEFAULT '',
    model TEXT DEFAULT '',
    mrp REAL NOT NULL,
    store_price REAL NOT NULL,
    offer_price REAL NOT NULL,
    savings REAL NOT NULL,
    warranty TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime'))
  );

  CREATE TABLE IF NOT EXISTS price_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    old_mrp REAL,
    new_mrp REAL,
    old_store_price REAL,
    new_store_price REAL,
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
    offer_price REAL,
    savings REAL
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
`);

function hashPassword(pw) {
  return crypto.createHash('sha256').update(String(pw)).digest('hex');
}

// Seed default users if empty
const userCount = db.prepare('SELECT COUNT(*) AS c FROM user_profiles').get().c;
if (userCount === 0) {
  const insertUser = db.prepare(`
    INSERT INTO user_profiles (username, full_name, role, password_hash)
    VALUES (?, ?, ?, ?)
  `);
  insertUser.run('admin', 'Store Administrator', 'ADMIN', hashPassword('admin123'));
  insertUser.run('staff', 'Store Staff', 'STAFF', hashPassword('staff123'));
}

// Seed default templates if empty
const tplCount = db.prepare('SELECT COUNT(*) AS c FROM tag_templates').get().c;
if (tplCount === 0) {
  const insertTpl = db.prepare(`
    INSERT INTO tag_templates (name, base_style, config_json, is_default)
    VALUES (?, ?, ?, ?)
  `);
  insertTpl.run('Classic Red & White', 'classic', JSON.stringify({
    nameSize: 10.5, align: 'center', borderColor: '#171717', bgColor: '#FFFFFF', accentColor: '#E30613'
  }), 1);
  insertTpl.run('Premium Black & Red', 'black-red', JSON.stringify({
    nameSize: 10.5, align: 'center', borderColor: '#E30613', bgColor: '#FFFFFF', accentColor: '#171717'
  }), 0);
  insertTpl.run('Minimal Retail', 'minimal', JSON.stringify({
    nameSize: 10, align: 'left', borderColor: '#E30613', bgColor: '#FFFFFF', accentColor: '#E30613'
  }), 0);
  insertTpl.run('Bold Offer', 'bold-offer', JSON.stringify({
    nameSize: 11, align: 'center', borderColor: '#171717', bgColor: '#FFFFFF', accentColor: '#E30613'
  }), 0);
}

// Seed default settings
const defaultSettings = {
  shop_name: 'UNIVERSAL ELECTRONICS AND FURNITURES',
  currency_symbol: '₹',
  default_warranty: '1 Year Warranty',
  require_store_gte_offer: 'true',
  default_template: 'classic',
  print_margin_in: '0.25'
};
for (const [k, v] of Object.entries(defaultSettings)) {
  db.prepare('INSERT OR IGNORE INTO application_settings (key, value) VALUES (?, ?)').run(k, v);
}

// In-memory session store
const sessions = new Map();

function getSession(req) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!token) return null;
  return sessions.get(token) || null;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    return Promise.resolve(typeof req.body === 'string' ? JSON.parse(req.body) : req.body);
  }
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 5e6) {
        req.destroy();
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function validateProduct(data) {
  const name = String(data.name || '').trim();
  const brand = String(data.brand || '').trim();
  const model = String(data.model || '').trim();
  const warranty = String(data.warranty || '').trim();

  const mrp = Number(data.mrp);
  const store_price = Number(data.store_price);
  const offer_price = Number(data.offer_price);

  if (!name) return { error: 'Product Name is required.' };
  if (!Number.isFinite(mrp) || mrp < 0) return { error: 'MRP must be a valid non-negative number.' };
  if (!Number.isFinite(store_price) || store_price < 0) return { error: 'Store Price must be a valid non-negative number.' };
  if (!Number.isFinite(offer_price) || offer_price < 0) return { error: 'Offer Price must be a valid non-negative number.' };
  if (offer_price > mrp) return { error: 'Offer Price cannot exceed MRP.' };
  if (store_price > mrp) return { error: 'Store Price cannot exceed MRP.' };

  const reqGte = db.prepare("SELECT value FROM application_settings WHERE key = 'require_store_gte_offer'").get();
  if (reqGte && reqGte.value === 'true' && store_price < offer_price) {
    return { error: 'Store Price must be greater than or equal to Offer Price.' };
  }

  const savings = Math.max(0, Number((mrp - offer_price).toFixed(2)));
  return { product: { name, brand, model, mrp, store_price, offer_price, savings, warranty } };
}

function nextProductCode() {
  const row = db.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS nextId FROM products').get();
  return `UEF-${String(row.nextId).padStart(4, '0')}`;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname;

  try {
    // AUTH ROUTES
    if (pathname === '/api/auth/login' && req.method === 'POST') {
      const { username, password, selectedRole } = await readBody(req);
      const user = db.prepare('SELECT * FROM user_profiles WHERE lower(username) = lower(?) AND active = 1').get(String(username || '').trim());
      if (!user || user.password_hash !== hashPassword(password || '')) {
        return sendJson(res, 401, { error: 'Invalid username or password.' });
      }
      if (selectedRole && user.role !== selectedRole) {
        return sendJson(res, 403, { error: `Access denied: this account is registered as ${user.role}, not ${selectedRole}.` });
      }
      const token = crypto.randomBytes(24).toString('hex');
      const sessionUser = { id: user.id, username: user.username, full_name: user.full_name, role: user.role };
      sessions.set(token, sessionUser);
      return sendJson(res, 200, { token, user: sessionUser });
    }

    if (pathname === '/api/auth/logout' && req.method === 'POST') {
      const auth = req.headers.authorization || '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
      if (token) sessions.delete(token);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/auth/me' && req.method === 'GET') {
      const session = getSession(req);
      if (!session) return sendJson(res, 401, { error: 'Unauthorized' });
      return sendJson(res, 200, { user: session });
    }

    // Protected API check
    if (pathname.startsWith('/api/')) {
      const session = getSession(req);
      if (!session) return sendJson(res, 401, { error: 'Please log in to continue.' });

      // DASHBOARD STATS (ADMIN ONLY)
      if (pathname === '/api/stats' && req.method === 'GET') {
        if (session.role !== 'ADMIN') return sendJson(res, 403, { error: 'Admin access required.' });
        const totalProducts = db.prepare('SELECT COUNT(*) AS c FROM products').get().c;
        const totalGenerated = db.prepare('SELECT COALESCE(SUM(total_tags), 0) AS c FROM print_batches').get().c;
        const totalPrinted = db.prepare("SELECT COALESCE(SUM(total_tags), 0) AS c FROM print_batches WHERE action_type LIKE '%Print%'").get().c;
        const updatedProducts = db.prepare('SELECT COUNT(DISTINCT product_id) AS c FROM price_history').get().c;
        const recentProducts = db.prepare('SELECT * FROM products ORDER BY id DESC LIMIT 5').all();
        const recentBatches = db.prepare('SELECT * FROM print_batches ORDER BY id DESC LIMIT 5').all();
        const brandBreakdown = db.prepare(`
          SELECT CASE WHEN brand = '' THEN 'Unbranded' ELSE brand END AS label, COUNT(*) AS count
          FROM products GROUP BY label ORDER BY count DESC LIMIT 6
        `).all();
        return sendJson(res, 200, {
          totalProducts,
          totalGenerated,
          totalPrinted,
          updatedProducts,
          recentProducts,
          recentBatches,
          brandBreakdown
        });
      }

      // PRODUCTS
      if (pathname === '/api/products' && req.method === 'GET') {
        const q = (url.searchParams.get('q') || '').trim().toLowerCase();
        const brand = (url.searchParams.get('brand') || '').trim().toLowerCase();
        const filter = url.searchParams.get('filter') || 'recent';

        let rows = db.prepare('SELECT * FROM products').all();
        if (q) {
          rows = rows.filter(r =>
            r.name.toLowerCase().includes(q) ||
            r.brand.toLowerCase().includes(q) ||
            r.model.toLowerCase().includes(q) ||
            r.product_code.toLowerCase().includes(q)
          );
        }
        if (brand) {
          rows = rows.filter(r => r.brand.toLowerCase() === brand);
        }
        if (filter === 'with-warranty') rows = rows.filter(r => Boolean(r.warranty));
        if (filter === 'no-warranty') rows = rows.filter(r => !r.warranty);

        if (filter === 'lowest-price') rows.sort((a, b) => a.offer_price - b.offer_price);
        else if (filter === 'highest-price') rows.sort((a, b) => b.offer_price - a.offer_price);
        else if (filter === 'name-asc') rows.sort((a, b) => a.name.localeCompare(b.name));
        else if (filter === 'modified') rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
        else rows.sort((a, b) => b.id - a.id);

        return sendJson(res, 200, rows);
      }

      if (pathname === '/api/products' && req.method === 'POST') {
        if (session.role !== 'ADMIN') return sendJson(res, 403, { error: 'Admin access required.' });
        const body = await readBody(req);
        const { error, product } = validateProduct(body);
        if (error) return sendJson(res, 400, { error });

        const code = nextProductCode();
        const result = db.prepare(`
          INSERT INTO products (product_code, name, brand, model, mrp, store_price, offer_price, savings, warranty)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(code, product.name, product.brand, product.model, product.mrp, product.store_price, product.offer_price, product.savings, product.warranty);

        const created = db.prepare('SELECT * FROM products WHERE id = ?').get(result.lastInsertRowid);
        return sendJson(res, 201, created);
      }

      if (pathname === '/api/products/bulk-import' && req.method === 'POST') {
        if (session.role !== 'ADMIN') return sendJson(res, 403, { error: 'Admin access required.' });
        const { items } = await readBody(req);
        if (!Array.isArray(items)) return sendJson(res, 400, { error: 'Invalid import payload.' });

        let imported = 0;
        for (const item of items) {
          const { error, product } = validateProduct(item);
          if (error) continue;
          const code = nextProductCode();
          db.prepare(`
            INSERT INTO products (product_code, name, brand, model, mrp, store_price, offer_price, savings, warranty)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(code, product.name, product.brand, product.model, product.mrp, product.store_price, product.offer_price, product.savings, product.warranty);
          imported++;
        }
        return sendJson(res, 201, { imported });
      }

      if (pathname.startsWith('/api/products/') && pathname.endsWith('/history') && req.method === 'GET') {
        const id = Number(pathname.split('/')[3]);
        const rows = db.prepare('SELECT * FROM price_history WHERE product_id = ? ORDER BY id DESC').all(id);
        return sendJson(res, 200, rows);
      }

      if (pathname.startsWith('/api/products/') && req.method === 'PUT') {
        if (session.role !== 'ADMIN') return sendJson(res, 403, { error: 'Admin access required.' });
        const id = Number(pathname.split('/').pop());
        const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
        if (!existing) return sendJson(res, 404, { error: 'Product not found.' });

        const body = await readBody(req);
        const { error, product } = validateProduct(body);
        if (error) return sendJson(res, 400, { error });

        if (existing.mrp !== product.mrp || existing.store_price !== product.store_price || existing.offer_price !== product.offer_price) {
          db.prepare(`
            INSERT INTO price_history (product_id, old_mrp, new_mrp, old_store_price, new_store_price, old_offer_price, new_offer_price, changed_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `).run(id, existing.mrp, product.mrp, existing.store_price, product.store_price, existing.offer_price, product.offer_price, session.username);
        }

        db.prepare(`
          UPDATE products
          SET name = ?, brand = ?, model = ?, mrp = ?, store_price = ?, offer_price = ?,
              savings = ?, warranty = ?, updated_at = datetime('now', 'localtime')
          WHERE id = ?
        `).run(product.name, product.brand, product.model, product.mrp, product.store_price, product.offer_price, product.savings, product.warranty, id);

        const updated = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
        return sendJson(res, 200, updated);
      }

      if (pathname.startsWith('/api/products/') && req.method === 'DELETE') {
        if (session.role !== 'ADMIN') return sendJson(res, 403, { error: 'Admin access required.' });
        const id = Number(pathname.split('/').pop());
        const result = db.prepare('DELETE FROM products WHERE id = ?').run(id);
        if (result.changes === 0) return sendJson(res, 404, { error: 'Product not found.' });
        return sendJson(res, 200, { deleted: true });
      }

      // TEMPLATES
      if (pathname === '/api/templates' && req.method === 'GET') {
        return sendJson(res, 200, db.prepare('SELECT * FROM tag_templates ORDER BY id ASC').all());
      }

      if (pathname === '/api/templates' && req.method === 'POST') {
        if (session.role !== 'ADMIN') return sendJson(res, 403, { error: 'Admin access required.' });
        const { name, base_style, config_json } = await readBody(req);
        if (!name) return sendJson(res, 400, { error: 'Template name required.' });
        const r = db.prepare('INSERT INTO tag_templates (name, base_style, config_json) VALUES (?, ?, ?)').run(name, base_style || 'classic', JSON.stringify(config_json || {}));
        return sendJson(res, 201, db.prepare('SELECT * FROM tag_templates WHERE id = ?').get(r.lastInsertRowid));
      }

      // PRINT BATCHES / HISTORY
      if (pathname === '/api/batches' && req.method === 'GET') {
        const batches = db.prepare('SELECT * FROM print_batches ORDER BY id DESC LIMIT 100').all();
        return sendJson(res, 200, batches);
      }

      if (pathname === '/api/batches' && req.method === 'POST') {
        const { batch_name, action_type, sheet_layout, items } = await readBody(req);
        const list = Array.isArray(items) ? items : [];
        const r = db.prepare(`
          INSERT INTO print_batches (batch_name, action_type, total_tags, sheet_layout, created_by)
          VALUES (?, ?, ?, ?, ?)
        `).run(batch_name || 'Price Tag Batch', action_type || 'PDF Export', list.length || 1, sheet_layout || 'single', session.username);

        const batchId = r.lastInsertRowid;
        const insertItem = db.prepare(`
          INSERT INTO print_batch_items (batch_id, product_id, product_name, mrp, store_price, offer_price, savings)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        for (const it of list) {
          insertItem.run(batchId, it.id || null, it.name || 'Custom Tag', it.mrp || 0, it.store_price || 0, it.offer_price || 0, it.savings || 0);
        }
        return sendJson(res, 201, { id: batchId });
      }

      if (pathname.startsWith('/api/batches/') && req.method === 'GET') {
        const id = Number(pathname.split('/').pop());
        const items = db.prepare('SELECT * FROM print_batch_items WHERE batch_id = ?').all(id);
        return sendJson(res, 200, items);
      }

      // USERS (ADMIN ONLY)
      if (pathname === '/api/users' && req.method === 'GET') {
        if (session.role !== 'ADMIN') return sendJson(res, 403, { error: 'Admin access required.' });
        return sendJson(res, 200, db.prepare('SELECT id, username, full_name, role, active, created_at FROM user_profiles ORDER BY id ASC').all());
      }

      if (pathname === '/api/users' && req.method === 'POST') {
        if (session.role !== 'ADMIN') return sendJson(res, 403, { error: 'Admin access required.' });
        const { username, full_name, role, password } = await readBody(req);
        if (!username || !full_name || !password) return sendJson(res, 400, { error: 'All fields are required.' });
        try {
          const r = db.prepare('INSERT INTO user_profiles (username, full_name, role, password_hash) VALUES (?, ?, ?, ?)').run(username.trim(), full_name.trim(), role === 'ADMIN' ? 'ADMIN' : 'STAFF', hashPassword(password));
          return sendJson(res, 201, { id: r.lastInsertRowid });
        } catch {
          return sendJson(res, 409, { error: 'Username already exists.' });
        }
      }

      if (pathname.startsWith('/api/users/') && req.method === 'PUT') {
        if (session.role !== 'ADMIN') return sendJson(res, 403, { error: 'Admin access required.' });
        const id = Number(pathname.split('/').pop());
        const { active } = await readBody(req);
        db.prepare('UPDATE user_profiles SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
        return sendJson(res, 200, { ok: true });
      }

      // SETTINGS
      if (pathname === '/api/settings' && req.method === 'GET') {
        const rows = db.prepare('SELECT key, value FROM application_settings').all();
        const obj = {};
        for (const r of rows) obj[r.key] = r.value;
        return sendJson(res, 200, obj);
      }

      if (pathname === '/api/settings' && req.method === 'PUT') {
        if (session.role !== 'ADMIN') return sendJson(res, 403, { error: 'Admin access required.' });
        const body = await readBody(req);
        const stmt = db.prepare("INSERT INTO application_settings (key, value, updated_at) VALUES (?, ?, datetime('now', 'localtime')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at");
        for (const [k, v] of Object.entries(body)) {
          stmt.run(k, String(v));
        }
        return sendJson(res, 200, { ok: true });
      }

      return sendJson(res, 404, { error: 'API endpoint not found.' });
    }

    // Static file serving
    let filePath = pathname === '/' ? '/index.html' : pathname;
    const safePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.join(PUBLIC_DIR, safePath);

    if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not Found');
    }

    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(fullPath).pipe(res);
  } catch (err) {
    console.error(err);
    sendJson(res, 500, { error: err.message || 'Internal Server Error' });
  }
});

export default server;

if (!process.env.VERCEL) {
  server.listen(PORT, () => {
    console.log(`Universal Electronics & Furnitures Retail Platform running at http://localhost:${PORT}`);
  });
}
