import fs from 'node:fs';
import crypto from 'node:crypto';

const DB_FILE = '/tmp/ue_db.json';

function hashPassword(pw) {
  return crypto.createHash('sha256').update(String(pw)).digest('hex');
}

function loadDb() {
  if (fs.existsSync(DB_FILE)) {
    try {
      return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    } catch {}
  }
  const initial = {
    products: [],
    price_history: [],
    tag_templates: [
      { id: 1, name: 'Classic Red & White', base_style: 'classic', config_json: '{}', is_default: 1 },
      { id: 2, name: 'Premium Black & Red', base_style: 'black-red', config_json: '{}', is_default: 0 },
      { id: 3, name: 'Minimal Retail', base_style: 'minimal', config_json: '{}', is_default: 0 },
      { id: 4, name: 'Bold Offer', base_style: 'bold-offer', config_json: '{}', is_default: 0 }
    ],
    print_batches: [],
    print_batch_items: [],
    user_profiles: [
      { id: 1, username: 'admin', full_name: 'Store Administrator', role: 'ADMIN', password_hash: hashPassword('admin123'), active: 1 },
      { id: 2, username: 'staff', full_name: 'Store Staff', role: 'STAFF', password_hash: hashPassword('staff123'), active: 1 }
    ],
    application_settings: {
      shop_name: 'UNIVERSAL ELECTRONICS AND FURNITURES',
      currency_symbol: '₹',
      default_warranty: '1 Year Warranty',
      require_store_gte_offer: 'true',
      default_template: 'classic',
      print_margin_in: '0.25'
    },
    sessions: {}
  };
  fs.writeFileSync(DB_FILE, JSON.stringify(initial));
  return initial;
}

function saveDb(db) {
  fs.writeFileSync(DB_FILE, JSON.stringify(db));
}

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    return typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  }
  return new Promise((resolve) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch { resolve({}); }
    });
  });
}

function nowStr() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

export default async function handler(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  const db = loadDb();

  try {
    if (pathname === '/api/auth/login' && req.method === 'POST') {
      const { username, password, selectedRole } = await readBody(req);
      const user = db.user_profiles.find(u => u.username.toLowerCase() === String(username || '').trim().toLowerCase() && u.active === 1);
      if (!user || user.password_hash !== hashPassword(password || '')) {
        return sendJson(res, 401, { error: 'Invalid username or password.' });
      }
      if (selectedRole && user.role !== selectedRole) {
        return sendJson(res, 403, { error: `Access denied: this account is registered as ${user.role}, not ${selectedRole}.` });
      }
      const token = crypto.randomBytes(24).toString('hex');
      const sessionUser = { id: user.id, username: user.username, full_name: user.full_name, role: user.role };
      db.sessions[token] = sessionUser;
      saveDb(db);
      return sendJson(res, 200, { token, user: sessionUser });
    }

    if (pathname === '/api/auth/logout' && req.method === 'POST') {
      const token = (req.headers.authorization || '').replace('Bearer ', '');
      if (token && db.sessions[token]) {
        delete db.sessions[token];
        saveDb(db);
      }
      return sendJson(res, 200, { ok: true });
    }

    const token = (req.headers.authorization || '').replace('Bearer ', '');
    const session = db.sessions[token] || null;

    if (pathname === '/api/auth/me' && req.method === 'GET') {
      if (!session) return sendJson(res, 401, { error: 'Unauthorized' });
      return sendJson(res, 200, { user: session });
    }

    if (!session) return sendJson(res, 401, { error: 'Please log in to continue.' });

    if (pathname === '/api/stats' && req.method === 'GET') {
      if (session.role !== 'ADMIN') return sendJson(res, 403, { error: 'Admin access required.' });
      const totalGenerated = db.print_batches.reduce((s, b) => s + (b.total_tags || 0), 0);
      const totalPrinted = db.print_batches.filter(b => String(b.action_type).includes('Print')).reduce((s, b) => s + (b.total_tags || 0), 0);
      const updatedProducts = new Set(db.price_history.map(h => h.product_id)).size;
      const brandMap = {};
      for (const p of db.products) {
        const lbl = p.brand || 'Unbranded';
        brandMap[lbl] = (brandMap[lbl] || 0) + 1;
      }
      const brandBreakdown = Object.entries(brandMap).map(([label, count]) => ({ label, count })).slice(0, 6);
      return sendJson(res, 200, {
        totalProducts: db.products.length,
        totalGenerated,
        totalPrinted,
        updatedProducts,
        recentProducts: [...db.products].reverse().slice(0, 5),
        recentBatches: [...db.print_batches].reverse().slice(0, 5),
        brandBreakdown
      });
    }

    if (pathname === '/api/products' && req.method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      const brand = (url.searchParams.get('brand') || '').trim().toLowerCase();
      let rows = [...db.products];
      if (q) rows = rows.filter(r => r.name.toLowerCase().includes(q) || r.brand.toLowerCase().includes(q) || r.model.toLowerCase().includes(q) || r.product_code.toLowerCase().includes(q));
      if (brand) rows = rows.filter(r => r.brand.toLowerCase() === brand);
      return sendJson(res, 200, rows.reverse());
    }

    if (pathname === '/api/products' && req.method === 'POST') {
      if (session.role !== 'ADMIN') return sendJson(res, 403, { error: 'Admin access required.' });
      const b = await readBody(req);
      const mrp = Number(b.mrp), store_price = Number(b.store_price), offer_price = Number(b.offer_price);
      if (!b.name || mrp < 0 || store_price < 0 || offer_price < 0 || offer_price > mrp || store_price > mrp) {
        return sendJson(res, 400, { error: 'Invalid product details or prices.' });
      }
      const id = (db.products.reduce((m, p) => Math.max(m, p.id), 0)) + 1;
      const item = {
        id, product_code: `UEF-${String(id).padStart(4, '0')}`,
        name: String(b.name).trim(), brand: String(b.brand || '').trim(), model: String(b.model || '').trim(),
        mrp, store_price, offer_price, savings: Math.max(0, Number((mrp - offer_price).toFixed(2))),
        warranty: String(b.warranty || '').trim(), created_at: nowStr(), updated_at: nowStr()
      };
      db.products.push(item);
      saveDb(db);
      return sendJson(res, 201, item);
    }

    if (pathname.startsWith('/api/products/') && req.method === 'DELETE') {
      if (session.role !== 'ADMIN') return sendJson(res, 403, { error: 'Admin access required.' });
      const id = Number(pathname.split('/').pop());
      db.products = db.products.filter(p => p.id !== id);
      saveDb(db);
      return sendJson(res, 200, { deleted: true });
    }

    if (pathname === '/api/templates' && req.method === 'GET') {
      return sendJson(res, 200, db.tag_templates);
    }

    if (pathname === '/api/batches' && req.method === 'GET') {
      return sendJson(res, 200, [...db.print_batches].reverse().slice(0, 100));
    }

    if (pathname === '/api/batches' && req.method === 'POST') {
      const b = await readBody(req);
      const id = (db.print_batches.reduce((m, x) => Math.max(m, x.id), 0)) + 1;
      const items = Array.isArray(b.items) ? b.items : [];
      db.print_batches.push({
        id, batch_name: b.batch_name || 'Price Tag Batch', action_type: b.action_type || 'PDF Export',
        total_tags: items.length || 1, sheet_layout: b.sheet_layout || 'single',
        created_by: session.username, created_at: nowStr()
      });
      for (const it of items) {
        db.print_batch_items.push({
          batch_id: id, product_id: it.id || null, product_name: it.name || 'Custom Tag',
          mrp: it.mrp || 0, store_price: it.store_price || 0, offer_price: it.offer_price || 0, savings: it.savings || 0
        });
      }
      saveDb(db);
      return sendJson(res, 201, { id });
    }

    if (pathname.startsWith('/api/batches/') && req.method === 'GET') {
      const id = Number(pathname.split('/').pop());
      return sendJson(res, 200, db.print_batch_items.filter(i => i.batch_id === id));
    }

    if (pathname === '/api/users' && req.method === 'GET') {
      if (session.role !== 'ADMIN') return sendJson(res, 403, { error: 'Admin access required.' });
      return sendJson(res, 200, db.user_profiles.map(({ id, username, full_name, role, active }) => ({ id, username, full_name, role, active })));
    }

    if (pathname === '/api/users' && req.method === 'POST') {
      if (session.role !== 'ADMIN') return sendJson(res, 403, { error: 'Admin access required.' });
      const b = await readBody(req);
      const id = (db.user_profiles.reduce((m, u) => Math.max(m, u.id), 0)) + 1;
      db.user_profiles.push({ id, username: b.username, full_name: b.full_name, role: b.role === 'ADMIN' ? 'ADMIN' : 'STAFF', password_hash: hashPassword(b.password), active: 1 });
      saveDb(db);
      return sendJson(res, 201, { id });
    }

    if (pathname === '/api/settings' && req.method === 'GET') {
      return sendJson(res, 200, db.application_settings);
    }

    if (pathname === '/api/settings' && req.method === 'PUT') {
      if (session.role !== 'ADMIN') return sendJson(res, 403, { error: 'Admin access required.' });
      const b = await readBody(req);
      Object.assign(db.application_settings, b);
      saveDb(db);
      return sendJson(res, 200, { ok: true });
    }

    return sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    return sendJson(res, 500, { error: err.message || 'Server error' });
  }
}
