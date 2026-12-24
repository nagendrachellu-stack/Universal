import fs from 'node:fs';
import { hashPassword, verifyPassword } from './auth.mjs';
import { DEFAULT_SHOWROOM_THEMES } from './sqlite-store.mjs';

const DB_FILE = '/tmp/ue_db_v3.json';
const LEGACY_DB_FILE = '/tmp/ue_db_v2.json';

function nowStr() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function buildInitialState() {
  const users = [];
  if (process.env.INITIAL_ADMIN_PASSWORD) {
    users.push({
      id: 1,
      username: 'admin',
      full_name: 'Store Administrator',
      role: 'ADMIN',
      password_hash: hashPassword(process.env.INITIAL_ADMIN_PASSWORD),
      active: 1,
      created_at: nowStr()
    });
    if (process.env.INITIAL_STAFF_PASSWORD) {
      users.push({
        id: 2,
        username: 'staff',
        full_name: 'Store Staff',
        role: 'STAFF',
        password_hash: hashPassword(process.env.INITIAL_STAFF_PASSWORD),
        active: 1,
        created_at: nowStr()
      });
    }
  }
  return {
    products: [],
    inventory: [],
    inventory_movements: [],
    price_history: [],
    tag_templates: DEFAULT_SHOWROOM_THEMES.map((t, idx) => ({
      id: idx + 1,
      name: t.name,
      base_style: t.base_style,
      config_json: JSON.stringify(t.config),
      is_default: t.is_default,
      created_at: nowStr()
    })),
    print_batches: [],
    print_batch_items: [],
    invoices: [],
    invoice_counter: 0,
    audit_logs: [],
    user_profiles: users,
    application_settings: {
      shop_name: 'UNIVERSAL ELECTRONICS AND FURNITURES',
      currency_symbol: '₹',
      default_warranty: '',
      require_store_gte_offer: 'true',
      default_template: 'shop-slip',
      print_margin_in: '0.25'
    }
  };
}

function normalizeState(raw) {
  const db = raw && typeof raw === 'object' ? raw : buildInitialState();
  db.products = Array.isArray(db.products) ? db.products : [];
  db.inventory = Array.isArray(db.inventory) ? db.inventory : [];
  db.inventory_movements = Array.isArray(db.inventory_movements) ? db.inventory_movements : [];
  db.price_history = Array.isArray(db.price_history) ? db.price_history : [];
  db.print_batches = Array.isArray(db.print_batches) ? db.print_batches : [];
  db.print_batch_items = Array.isArray(db.print_batch_items) ? db.print_batch_items : [];
  db.invoices = Array.isArray(db.invoices) ? db.invoices : [];
  db.audit_logs = Array.isArray(db.audit_logs) ? db.audit_logs : [];
  db.user_profiles = Array.isArray(db.user_profiles) ? db.user_profiles : [];
  if (db.user_profiles.length === 0 && process.env.INITIAL_ADMIN_PASSWORD) {
    db.user_profiles.push({
      id: 1,
      username: 'admin',
      full_name: 'Store Administrator',
      role: 'ADMIN',
      password_hash: hashPassword(process.env.INITIAL_ADMIN_PASSWORD),
      active: 1,
      created_at: nowStr()
    });
    if (process.env.INITIAL_STAFF_PASSWORD) {
      db.user_profiles.push({
        id: 2,
        username: 'staff',
        full_name: 'Store Staff',
        role: 'STAFF',
        password_hash: hashPassword(process.env.INITIAL_STAFF_PASSWORD),
        active: 1,
        created_at: nowStr()
      });
    }
  }
  db.application_settings = { ...buildInitialState().application_settings, ...(db.application_settings || {}) };
  if (!['shop-slip', 'shop-slip-emerald', 'shop-slip-wine', 'shop-slip-mono'].includes(db.application_settings.default_template)) {
    db.application_settings.default_template = 'shop-slip';
  }

  // Backward-compatible product & inventory initialization
  for (const p of db.products) {
    if (!p.product_code) p.product_code = `UEF-${String(p.id).padStart(4, '0')}`;
    if (p.category === undefined) p.category = '';
    if (p.online_price === undefined) p.online_price = 0;
    if (p.exchange_offer === undefined) p.exchange_offer = '';
    if (p.active === undefined) p.active = 1;
    if (!db.inventory.some(i => i.product_id === p.id)) {
      db.inventory.push({ id: db.inventory.length + 1, product_id: p.id, stock_qty: 0, reserved_qty: 0, damaged_qty: 0, reorder_level: 2, updated_at: nowStr() });
    }
  }
  for (const iv of db.inventory) {
    if (iv.reserved_qty === undefined) iv.reserved_qty = 0;
    if (iv.damaged_qty === undefined) iv.damaged_qty = 0;
  }

  // Deduplicate inventory rows safely if any
  const seenInv = new Set();
  db.inventory = db.inventory.filter(i => {
    if (seenInv.has(i.product_id)) return false;
    seenInv.add(i.product_id);
    return true;
  });

  // Preserve custom templates while keeping showroom defaults present
  db.tag_templates = (Array.isArray(db.tag_templates) ? db.tag_templates : [])
    .filter(t => !['classic', 'black-red', 'minimal', 'bold-offer'].includes(t.base_style));
  for (const def of DEFAULT_SHOWROOM_THEMES) {
    if (!db.tag_templates.some(t => t.base_style === def.base_style)) {
      const id = db.tag_templates.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1;
      db.tag_templates.push({
        id,
        name: def.name,
        base_style: def.base_style,
        config_json: JSON.stringify(def.config),
        is_default: db.tag_templates.some(t => t.is_default === 1) ? 0 : def.is_default,
        created_at: nowStr()
      });
    }
  }

  const maxInvNum = db.invoices.reduce((m, inv) => {
    const n = /^\d+$/.test(String(inv.invoice_no || '')) ? Number(inv.invoice_no) : 0;
    return Math.max(m, n);
  }, 0);
  db.invoice_counter = Math.max(Number(db.invoice_counter) || 0, maxInvNum);

  return db;
}

function hasSupabaseConfig() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

async function loadState() {
  if (hasSupabaseConfig()) {
    const base = process.env.SUPABASE_URL.replace(/\/$/, '');
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const res = await fetch(`${base}/rest/v1/uef_app_state?id=eq.main&select=state_json`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` }
    });
    if (!res.ok) {
      throw new Error(`Supabase read failed (${res.status}). Ensure public.uef_app_state table and RLS policy exist.`);
    }
    const rows = await res.json();
    if (Array.isArray(rows) && rows.length && rows[0].state_json) {
      return normalizeState(rows[0].state_json);
    }
    const init = buildInitialState();
    await saveState(init);
    return init;
  }

  for (const file of [DB_FILE, LEGACY_DB_FILE]) {
    if (fs.existsSync(file)) {
      try {
        return normalizeState(JSON.parse(fs.readFileSync(file, 'utf8')));
      } catch {
        // Fallback cleanly to fresh initial state
      }
    }
  }
  const init = buildInitialState();
  fs.writeFileSync(DB_FILE, JSON.stringify(init));
  return init;
}

async function saveState(db) {
  if (hasSupabaseConfig()) {
    const base = process.env.SUPABASE_URL.replace(/\/$/, '');
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const res = await fetch(`${base}/rest/v1/uef_app_state`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates'
      },
      body: JSON.stringify({ id: 'main', state_json: db, updated_at: new Date().toISOString() })
    });
    if (!res.ok) {
      throw new Error(`Supabase persistence failed (${res.status}). Check uef_app_state table.`);
    }
    return;
  }
  fs.writeFileSync(DB_FILE, JSON.stringify(db));
}

export function createServerlessStore() {
  const durable = hasSupabaseConfig();

  function addAudit(db, actor, role, action, entityType, entityId = '', details = {}) {
    const id = db.audit_logs.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1;
    db.audit_logs.push({
      id,
      actor: actor || 'system',
      role: role || 'ADMIN',
      action,
      entity_type: entityType,
      entity_id: String(entityId || ''),
      details_json: JSON.stringify(details || {}),
      created_at: nowStr()
    });
    if (db.audit_logs.length > 500) db.audit_logs = db.audit_logs.slice(-500);
  }

  function joinProduct(db, p) {
    const inv = db.inventory.find(i => i.product_id === p.id);
    const stock_qty = Number(inv?.stock_qty ?? 0);
    const reserved_qty = Number(inv?.reserved_qty ?? 0);
    const damaged_qty = Number(inv?.damaged_qty ?? 0);
    const reorder_level = Number(inv?.reorder_level ?? 2);
    const available_qty = Math.max(0, stock_qty - reserved_qty - damaged_qty);
    return {
      ...p,
      category: String(p.category || ''),
      exchange_offer: String(p.exchange_offer || ''),
      online_price: Number(p.online_price ?? 0),
      stock_qty,
      reserved_qty,
      damaged_qty,
      available_qty,
      reorder_level,
      active: Number(p.active ?? 1),
      missing_inventory: !inv
    };
  }

  function addMovement(db, { product_id, movement_type, qty_delta, prevStock, nextStock, prevRes, nextRes, prevDam, nextDam, note, actor }) {
    const id = db.inventory_movements.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1;
    db.inventory_movements.push({
      id,
      product_id,
      movement_type: movement_type || 'adjustment',
      qty_delta: Number(qty_delta) || 0,
      previous_stock: Number(prevStock) || 0,
      new_stock: Number(nextStock) || 0,
      previous_reserved: Number(prevRes) || 0,
      new_reserved: Number(nextRes) || 0,
      previous_damaged: Number(prevDam) || 0,
      new_damaged: Number(nextDam) || 0,
      note: String(note || '').slice(0, 300),
      created_by: actor?.username || 'system',
      created_at: nowStr()
    });
    if (db.inventory_movements.length > 1000) db.inventory_movements = db.inventory_movements.slice(-1000);
  }

  function nextCode(db) {
    let seq = db.products.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0) + 1;
    let code = `UEF-${String(seq).padStart(4, '0')}`;
    while (db.products.some(p => String(p.product_code).toUpperCase() === code)) {
      seq++;
      code = `UEF-${String(seq).padStart(4, '0')}`;
    }
    return code;
  }

  return {
    mode: durable ? 'Supabase Durable' : 'Serverless /tmp (Configure SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY)',
    durable,
    migrations: [],

    async needsBootstrap() {
      const db = await loadState();
      return db.user_profiles.length === 0;
    },

    async bootstrapAdmin({ username, full_name, password }) {
      const db = await loadState();
      if (db.user_profiles.length > 0) {
        return { status: 403, error: 'Setup is already complete.' };
      }
      const cleanUser = String(username || '').trim();
      const cleanName = String(full_name || '').trim();
      if (!cleanUser || !cleanName || !password || String(password).length < 8) {
        return { status: 400, error: 'Username, full name, and a password of at least 8 characters are required.' };
      }
      const userRecord = {
        id: 1,
        username: cleanUser,
        full_name: cleanName,
        role: 'ADMIN',
        password_hash: hashPassword(password),
        active: 1,
        created_at: nowStr()
      };
      db.user_profiles.push(userRecord);
      addAudit(db, cleanUser, 'ADMIN', 'BOOTSTRAP_ADMIN', 'user', 1, {});
      await saveState(db);
      return { user: { id: 1, username: cleanUser, full_name: cleanName, role: 'ADMIN' } };
    },

    async authenticate(username, password, selectedRole) {
      const db = await loadState();
      const user = db.user_profiles.find(
        u => u.username.toLowerCase() === String(username || '').trim().toLowerCase() && u.active === 1
      );
      if (!user) return { status: 401, error: 'Invalid username or password.' };
      const check = verifyPassword(password || '', user.password_hash);
      if (!check.valid) return { status: 401, error: 'Invalid username or password.' };
      if (selectedRole && user.role !== selectedRole) {
        return { status: 403, error: `Access denied: this account is registered as ${user.role}, not ${selectedRole}.` };
      }
      if (check.needsRehash) {
        user.password_hash = hashPassword(password);
      }
      addAudit(db, user.username, user.role, 'LOGIN', 'auth', user.id, { role: user.role });
      await saveState(db);
      return { user: { id: user.id, username: user.username, full_name: user.full_name, role: user.role } };
    },

    async getSettings() {
      const db = await loadState();
      return db.application_settings;
    },

    async updateSettings(updates, actor) {
      const db = await loadState();
      for (const [k, v] of Object.entries(updates)) {
        if (['shop_name', 'currency_symbol', 'default_warranty', 'require_store_gte_offer', 'default_template', 'print_margin_in'].includes(k)) {
          db.application_settings[k] = String(v ?? '');
        }
      }
      addAudit(db, actor.username, actor.role, 'UPDATE_SETTINGS', 'settings', '', updates);
      await saveState(db);
      return db.application_settings;
    },

    async getStats() {
      const db = await loadState();
      const activeProds = db.products.filter(p => (p.active ?? 1) === 1).map(p => joinProduct(db, p));
      const totalGenerated = db.print_batches.reduce((s, b) => s + (b.total_tags || 0), 0);
      const totalPrinted = db.print_batches.filter(b => String(b.action_type).includes('Print')).reduce((s, b) => s + (b.total_tags || 0), 0);
      const updatedProducts = new Set(db.price_history.map(h => h.product_id)).size;
      const brandMap = {};
      for (const p of activeProds) {
        const lbl = p.brand || 'Unbranded';
        brandMap[lbl] = (brandMap[lbl] || 0) + 1;
      }
      const totalRevenue = Number(db.invoices.reduce((s, inv) => s + (Number(inv.grand_total) || 0), 0).toFixed(2));
      const totalTaxable = Number(db.invoices.reduce((s, inv) => s + (Number(inv.taxable_value) || 0), 0).toFixed(2));
      const salesSummary = {
        invoiceCount: db.invoices.length,
        totalRevenue,
        totalTaxable,
        totalTax: Number(Math.max(0, totalRevenue - totalTaxable).toFixed(2))
      };
      const lowStockProducts = activeProds
        .filter(p => p.available_qty <= p.reorder_level)
        .sort((a, b) => a.available_qty - b.available_qty || b.id - a.id)
        .slice(0, 8);
      const recentInvoices = [...db.invoices]
        .reverse()
        .slice(0, 5)
        .map(({ id, invoice_no, invoice_date, cust_name, cust_phone, taxable_value, grand_total, created_by, created_at }) => ({
          id, invoice_no, invoice_date, cust_name, cust_phone, taxable_value, grand_total, created_by, created_at
        }));

      return {
        totalProducts: activeProds.length,
        inactiveProducts: db.products.length - activeProds.length,
        totalStockUnits: activeProds.reduce((s, p) => s + p.stock_qty, 0),
        totalAvailableUnits: activeProds.reduce((s, p) => s + p.available_qty, 0),
        totalReservedUnits: activeProds.reduce((s, p) => s + p.reserved_qty, 0),
        totalDamagedUnits: activeProds.reduce((s, p) => s + p.damaged_qty, 0),
        lowStockCount: activeProds.filter(p => p.available_qty <= p.reorder_level).length,
        lowStockOnlyCount: activeProds.filter(p => p.available_qty > 0 && p.available_qty <= p.reorder_level).length,
        outOfStockCount: activeProds.filter(p => p.available_qty === 0).length,
        totalGenerated,
        totalPrinted,
        updatedProducts,
        totalInvoices: db.invoices.length,
        salesSummary,
        recentProducts: [...activeProds].reverse().slice(0, 5),
        lowStockProducts,
        recentInvoices,
        recentBatches: [...db.print_batches].reverse().slice(0, 5),
        brandBreakdown: Object.entries(brandMap).map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count).slice(0, 6)
      };
    },

    async listProducts({ q = '', brand = '', category = '', filter = 'recent', status = 'active' } = {}) {
      const db = await loadState();
      let rows = db.products.map(p => joinProduct(db, p));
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

    async getProductById(id) {
      const db = await loadState();
      const p = db.products.find(x => x.id === id);
      return p ? joinProduct(db, p) : null;
    },

    async createProduct(product, actor) {
      const db = await loadState();
      const code = product.product_code || nextCode(db);
      if (db.products.some(p => String(p.product_code).toUpperCase() === code.toUpperCase())) {
        return { status: 409, error: `SKU / Product Code "${code}" already exists.` };
      }
      const id = db.products.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0) + 1;
      const item = {
        id,
        product_code: code,
        name: product.name,
        brand: product.brand,
        model: product.model,
        category: product.category || '',
        mrp: product.mrp,
        store_price: product.store_price,
        online_price: product.online_price ?? 0,
        offer_price: product.offer_price,
        savings: product.savings,
        warranty: product.warranty,
        free_offer: product.free_offer,
        exchange_offer: product.exchange_offer || '',
        key_features: product.key_features,
        active: product.active ?? 1,
        created_at: nowStr(),
        updated_at: nowStr()
      };
      db.products.push(item);
      const invId = db.inventory.reduce((m, i) => Math.max(m, Number(i.id) || 0), 0) + 1;
      const sq = product.stock_qty ?? 0;
      const rq = product.reserved_qty ?? 0;
      const dq = product.damaged_qty ?? 0;
      db.inventory.push({
        id: invId,
        product_id: id,
        stock_qty: sq,
        reserved_qty: rq,
        damaged_qty: dq,
        reorder_level: product.reorder_level ?? 2,
        updated_at: nowStr()
      });
      if (sq > 0 || rq > 0 || dq > 0) {
        addMovement(db, {
          product_id: id,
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
      addAudit(db, actor.username, actor.role, 'CREATE_PRODUCT', 'product', id, { product_code: code, name: product.name });
      await saveState(db);
      return { product: joinProduct(db, item) };
    },

    async updateProduct(id, product, actor) {
      const db = await loadState();
      const existing = db.products.find(p => p.id === id);
      if (!existing) return { status: 404, error: 'Product not found.' };
      const code = product.product_code || existing.product_code || nextCode(db);
      if (db.products.some(p => p.id !== id && String(p.product_code).toUpperCase() === code.toUpperCase())) {
        return { status: 409, error: `SKU / Product Code "${code}" already exists.` };
      }

      let inv = db.inventory.find(i => i.product_id === id);
      const prevStock = Number(inv?.stock_qty ?? 0);
      const prevRes = Number(inv?.reserved_qty ?? 0);
      const prevDam = Number(inv?.damaged_qty ?? 0);
      const nextStock = product.stock_qty !== undefined ? product.stock_qty : prevStock;
      const nextRes = product.reserved_qty !== undefined ? product.reserved_qty : prevRes;
      const nextDam = product.damaged_qty !== undefined ? product.damaged_qty : prevDam;
      if (nextRes + nextDam > nextStock) {
        return { status: 400, error: 'Reserved plus damaged stock cannot exceed on-hand stock.' };
      }

      if (existing.mrp !== product.mrp || existing.store_price !== product.store_price || Number(existing.online_price ?? 0) !== Number(product.online_price ?? 0) || existing.offer_price !== product.offer_price) {
        db.price_history.push({
          id: db.price_history.length + 1,
          product_id: id,
          old_mrp: existing.mrp,
          new_mrp: product.mrp,
          old_store_price: existing.store_price,
          new_store_price: product.store_price,
          old_online_price: existing.online_price ?? 0,
          new_online_price: product.online_price ?? 0,
          old_offer_price: existing.offer_price,
          new_offer_price: product.offer_price,
          changed_by: actor.username,
          changed_at: nowStr()
        });
      }

      Object.assign(existing, {
        product_code: code,
        name: product.name,
        brand: product.brand,
        model: product.model,
        category: product.category !== undefined ? product.category : (existing.category || ''),
        mrp: product.mrp,
        store_price: product.store_price,
        online_price: product.online_price ?? 0,
        offer_price: product.offer_price,
        savings: product.savings,
        warranty: product.warranty,
        free_offer: product.free_offer,
        exchange_offer: product.exchange_offer ?? existing.exchange_offer ?? '',
        key_features: product.key_features,
        active: product.active !== undefined ? product.active : existing.active,
        updated_at: nowStr()
      });

      if (!inv) {
        inv = { id: db.inventory.length + 1, product_id: id, stock_qty: 0, reserved_qty: 0, damaged_qty: 0, reorder_level: 2, updated_at: nowStr() };
        db.inventory.push(inv);
      }
      inv.stock_qty = nextStock;
      inv.reserved_qty = nextRes;
      inv.damaged_qty = nextDam;
      if (product.reorder_level !== undefined) inv.reorder_level = product.reorder_level;
      inv.updated_at = nowStr();

      if (nextStock !== prevStock || nextRes !== prevRes || nextDam !== prevDam) {
        addMovement(db, {
          product_id: id,
          movement_type: 'adjustment',
          qty_delta: nextStock - prevStock,
          prevStock,
          nextStock,
          prevRes,
          nextRes,
          prevDam,
          nextDam,
          note: 'Updated via product editor',
          actor
        });
      }

      addAudit(db, actor.username, actor.role, 'UPDATE_PRODUCT', 'product', id, { product_code: code, name: product.name, stock_qty: inv.stock_qty });
      await saveState(db);
      return { product: joinProduct(db, existing) };
    },

    async updateInventory(id, payload = {}, actor) {
      const db = await loadState();
      const existing = db.products.find(p => p.id === id);
      if (!existing) return { status: 404, error: 'Product not found.' };
      let inv = db.inventory.find(i => i.product_id === id);
      const oldStock = Number(inv?.stock_qty ?? 0);
      const oldRes = Number(inv?.reserved_qty ?? 0);
      const oldDam = Number(inv?.damaged_qty ?? 0);
      const mode = payload.mode === 'adjust' || (payload.delta !== undefined && payload.delta !== '') ? 'adjust' : 'set';
      const delta = mode === 'adjust' ? Number(payload.delta || 0) : 0;
      if (mode === 'adjust' && !Number.isInteger(delta)) {
        return { status: 400, error: 'Adjustment quantity must be a whole number.' };
      }

      const sq = mode === 'adjust' ? oldStock + delta : (payload.stock_qty !== undefined ? Number(payload.stock_qty) : oldStock);
      const rq = payload.reserved_qty !== undefined ? Number(payload.reserved_qty) : oldRes;
      const dq = payload.damaged_qty !== undefined ? Number(payload.damaged_qty) : oldDam;
      const rl = payload.reorder_level !== undefined ? Number(payload.reorder_level) : (inv?.reorder_level ?? 2);
      if (!Number.isInteger(sq) || sq < 0 || !Number.isInteger(rq) || rq < 0 || !Number.isInteger(dq) || dq < 0 || !Number.isInteger(rl) || rl < 0) {
        return { status: 400, error: 'Stock, reserved, damaged, and reorder values must be non-negative whole numbers.' };
      }
      if (rq + dq > sq) {
        return { status: 400, error: 'Reserved plus damaged stock cannot exceed on-hand stock.' };
      }
      if (!inv) {
        inv = { id: db.inventory.length + 1, product_id: id, stock_qty: sq, reserved_qty: rq, damaged_qty: dq, reorder_level: rl, updated_at: nowStr() };
        db.inventory.push(inv);
      } else {
        inv.stock_qty = sq;
        inv.reserved_qty = rq;
        inv.damaged_qty = dq;
        inv.reorder_level = rl;
        inv.updated_at = nowStr();
      }
      if (sq !== oldStock || rq !== oldRes || dq !== oldDam || delta !== 0) {
        addMovement(db, {
          product_id: id,
          movement_type: payload.movement_type || (delta > 0 ? 'restock' : delta < 0 ? 'sale' : 'adjustment'),
          qty_delta: sq - oldStock,
          prevStock: oldStock,
          nextStock: sq,
          prevRes: oldRes,
          nextRes: rq,
          prevDam: oldDam,
          nextDam: dq,
          note: payload.note || '',
          actor
        });
      }
      addAudit(db, actor.username, actor.role, 'UPDATE_INVENTORY', 'inventory', id, { old_stock: oldStock, new_stock: sq, reserved_qty: rq, damaged_qty: dq, note: payload.note || '' });
      await saveState(db);
      return { product: joinProduct(db, existing) };
    },

    async listInventoryMovements({ product_id = null, movement_type = '', q = '', limit = 100 } = {}) {
      const db = await loadState();
      const prodMap = new Map(db.products.map(p => [p.id, p]));
      let rows = [...db.inventory_movements].reverse().map(m => {
        const p = prodMap.get(m.product_id);
        return {
          ...m,
          product_name: p?.name || 'Deleted Product',
          product_code: p?.product_code || '',
          brand: p?.brand || ''
        };
      });
      if (product_id) rows = rows.filter(r => Number(r.product_id) === Number(product_id));
      if (movement_type) rows = rows.filter(r => String(r.movement_type).toLowerCase() === String(movement_type).toLowerCase());
      const ql = String(q || '').trim().toLowerCase();
      if (ql) {
        rows = rows.filter(r =>
          String(r.product_name || '').toLowerCase().includes(ql) ||
          String(r.product_code || '').toLowerCase().includes(ql) ||
          String(r.note || '').toLowerCase().includes(ql) ||
          String(r.created_by || '').toLowerCase().includes(ql)
        );
      }
      return rows.slice(0, Math.min(500, Math.max(1, Number(limit) || 100)));
    },

    async setProductStatus(id, active, actor) {
      const db = await loadState();
      const existing = db.products.find(p => p.id === id);
      if (!existing) return { status: 404, error: 'Product not found.' };
      existing.active = active ? 1 : 0;
      existing.updated_at = nowStr();
      addAudit(db, actor.username, actor.role, active ? 'REACTIVATE_PRODUCT' : 'DEACTIVATE_PRODUCT', 'product', id, { name: existing.name });
      await saveState(db);
      return { product: joinProduct(db, existing) };
    },

    async bulkProductAction(ids, action, actor) {
      const cleanIds = new Set((Array.isArray(ids) ? ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0));
      if (!cleanIds.size) return { status: 400, error: 'No products selected.' };
      if (!['deactivate', 'reactivate'].includes(action)) return { status: 400, error: 'Unsupported bulk action.' };
      const db = await loadState();
      let updated = 0;
      const val = action === 'reactivate' ? 1 : 0;
      for (const p of db.products) {
        if (cleanIds.has(p.id)) {
          p.active = val;
          p.updated_at = nowStr();
          updated++;
        }
      }
      addAudit(db, actor.username, actor.role, `BULK_${action.toUpperCase()}`, 'product', [...cleanIds].join(','), { count: updated });
      await saveState(db);
      return { updated };
    },

    async deleteProduct(id, actor, { hard = false } = {}) {
      if (!hard) return this.setProductStatus(id, false, actor);
      const db = await loadState();
      const existing = db.products.find(p => p.id === id);
      if (!existing) return { status: 404, error: 'Product not found.' };
      if (db.print_batch_items.some(i => i.product_id === id)) {
        return { status: 409, error: 'Cannot permanently delete product with print history; deactivate it instead.' };
      }
      db.products = db.products.filter(p => p.id !== id);
      db.inventory = db.inventory.filter(i => i.product_id !== id);
      addAudit(db, actor.username, actor.role, 'DELETE_PRODUCT', 'product', id, { name: existing.name });
      await saveState(db);
      return { deleted: true };
    },

    async getPriceHistory(productId) {
      const db = await loadState();
      return db.price_history.filter(h => h.product_id === productId).reverse();
    },

    async listTemplates() {
      const db = await loadState();
      return [...db.tag_templates].sort((a, b) => (b.is_default - a.is_default) || (a.id - b.id));
    },

    async createTemplate(tpl, actor) {
      const db = await loadState();
      if (tpl.is_default) {
        db.tag_templates.forEach(t => { t.is_default = 0; });
        db.application_settings.default_template = tpl.base_style;
      }
      const id = db.tag_templates.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1;
      const created = { id, ...tpl, created_at: nowStr() };
      db.tag_templates.push(created);
      addAudit(db, actor.username, actor.role, 'CREATE_TEMPLATE', 'template', id, { name: tpl.name });
      await saveState(db);
      return { template: created };
    },

    async updateTemplate(id, tpl, actor) {
      const db = await loadState();
      const existing = db.tag_templates.find(t => t.id === id);
      if (!existing) return { status: 404, error: 'Template not found.' };
      if (tpl.is_default) {
        db.tag_templates.forEach(t => { t.is_default = 0; });
        db.application_settings.default_template = tpl.base_style;
      }
      Object.assign(existing, {
        name: tpl.name,
        base_style: tpl.base_style,
        config_json: tpl.config_json,
        is_default: tpl.is_default ? 1 : existing.is_default
      });
      addAudit(db, actor.username, actor.role, 'UPDATE_TEMPLATE', 'template', id, { name: tpl.name });
      await saveState(db);
      return { template: existing };
    },

    async deleteTemplate(id, actor) {
      const db = await loadState();
      const existing = db.tag_templates.find(t => t.id === id);
      if (!existing) return { status: 404, error: 'Template not found.' };
      if (existing.is_default) return { status: 400, error: 'Cannot delete the active default template.' };
      if (db.tag_templates.length <= 1) return { status: 400, error: 'At least one template must remain.' };
      db.tag_templates = db.tag_templates.filter(t => t.id !== id);
      addAudit(db, actor.username, actor.role, 'DELETE_TEMPLATE', 'template', id, { name: existing.name });
      await saveState(db);
      return { deleted: true };
    },

    async listBatches({ q = '', action = '', layout = '' } = {}) {
      const db = await loadState();
      const countMap = new Map();
      for (const it of db.print_batch_items) {
        countMap.set(it.batch_id, (countMap.get(it.batch_id) || 0) + 1);
      }
      let batches = [...db.print_batches].reverse().map(b => ({
        ...b,
        template_name: b.template_name || '',
        status: b.status || 'Completed',
        item_count: countMap.get(b.id) || 1
      }));
      const ql = String(q || '').trim().toLowerCase();
      const act = String(action || '').trim().toLowerCase();
      const lay = String(layout || '').trim().toLowerCase();
      batches = batches.filter(b => {
        if (ql) {
          const code = `#pb-${String(b.id).padStart(4, '0')}`;
          const hay = `${code} ${b.batch_name || ''} ${b.sheet_layout || ''} ${b.template_name || ''} ${b.created_by || ''}`.toLowerCase();
          if (!hay.includes(ql)) return false;
        }
        if (act && !String(b.action_type || '').toLowerCase().includes(act)) return false;
        if (lay) {
          const rawLay = String(b.sheet_layout || '').toLowerCase();
          const ok = lay === 'single'
            ? (rawLay === 'single' || rawLay === '75x116mm' || rawLay === '2.40x3.34')
            : (rawLay === lay || rawLay === `a4-${lay}` || rawLay.endsWith(`-${lay}`));
          if (!ok) return false;
        }
        return true;
      });
      return { batches: batches.slice(0, 250), legacy: [] };
    },

    async getBatchItems(batchId) {
      const db = await loadState();
      const batch = db.print_batches.find(b => b.id === batchId) || null;
      const items = db.print_batch_items.filter(i => i.batch_id === batchId);
      return { batch, items };
    },

    async createBatch({ batch_name, action_type, sheet_layout, template_name, items }, actor) {
      const db = await loadState();
      const id = db.print_batches.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1;
      const list = Array.isArray(items) ? items : [];
      const totalTags = list.reduce((s, it) => s + Math.max(1, Number(it.qty || 1)), 0) || 1;
      db.print_batches.push({
        id,
        batch_name: batch_name || 'Price Tag Batch',
        action_type: action_type || 'PDF Export',
        total_tags: totalTags,
        sheet_layout: sheet_layout || 'single',
        template_name: String(template_name || '').trim(),
        status: 'Completed',
        created_by: actor.username,
        created_at: nowStr()
      });
      for (const it of list) {
        db.print_batch_items.push({
          id: db.print_batch_items.length + 1,
          batch_id: id,
          product_id: it.id || null,
          product_name: it.name || 'Custom Tag',
          brand: String(it.brand || ''),
          model: String(it.model || ''),
          free_offer: String(it.free_offer || ''),
          exchange_offer: String(it.exchange_offer || ''),
          warranty: String(it.warranty || ''),
          product_code: String(it.product_code || it.sku || ''),
          qty: Math.max(1, Number(it.qty || 1)),
          mrp: Number(it.mrp) || 0,
          store_price: Number(it.store_price) || 0,
          online_price: Number(it.online_price) || 0,
          offer_price: Number(it.offer_price) || 0,
          savings: Number(it.savings) || 0
        });
      }
      await saveState(db);
      return { id, total_tags: totalTags };
    },

    async peekNextInvoiceNumber() {
      const db = await loadState();
      let seq = db.invoice_counter + 1;
      while (db.invoices.some(i => i.invoice_no === String(seq))) seq++;
      return String(seq);
    },

    async listInvoices() {
      const db = await loadState();
      return [...db.invoices].reverse().slice(0, 150).map(i => ({
        id: i.id,
        invoice_no: i.invoice_no,
        invoice_date: i.invoice_date,
        cust_name: i.cust_name,
        cust_address: i.cust_address,
        cust_phone: i.cust_phone,
        sgst_rate: i.sgst_rate,
        cgst_rate: i.cgst_rate,
        igst_rate: i.igst_rate,
        taxable_value: i.taxable_value,
        grand_total: i.grand_total,
        created_by: i.created_by,
        created_at: i.created_at
      }));
    },

    async getInvoiceById(id) {
      const db = await loadState();
      return db.invoices.find(i => i.id === id) || null;
    },

    async saveInvoice(inv, actor, { updateId = null } = {}) {
      const db = await loadState();
      if (updateId) {
        const existing = db.invoices.find(i => i.id === updateId);
        if (!existing) return { status: 404, error: 'Invoice not found.' };
        const invoiceNo = inv.invoiceNo || existing.invoice_no;
        if (db.invoices.some(i => i.id !== updateId && i.invoice_no === invoiceNo)) {
          return { status: 409, error: `Invoice No. ${invoiceNo} already exists.` };
        }
        Object.assign(existing, {
          invoice_no: invoiceNo,
          invoice_date: inv.invoiceDate,
          cust_name: inv.custName,
          cust_address: inv.custAddress,
          cust_phone: inv.custPhone,
          sgst_rate: inv.sgstRate,
          cgst_rate: inv.cgstRate,
          igst_rate: inv.igstRate,
          taxable_value: inv.taxableValue,
          grand_total: inv.grandTotal,
          amount_in_words: inv.amountInWords,
          items: inv.items,
          shopMeta: inv.shopMeta,
          bankMeta: inv.bankMeta,
          updated_at: nowStr()
        });
        if (/^\d+$/.test(invoiceNo)) db.invoice_counter = Math.max(db.invoice_counter, Number(invoiceNo));
        addAudit(db, actor.username, actor.role, 'UPDATE_INVOICE', 'invoice', updateId, { invoice_no: invoiceNo, grand_total: inv.grandTotal });
        await saveState(db);
        return { invoice: existing };
      }

      let invoiceNo = inv.invoiceNo;
      if (!invoiceNo) {
        let seq = db.invoice_counter + 1;
        while (db.invoices.some(i => i.invoice_no === String(seq))) seq++;
        invoiceNo = String(seq);
        db.invoice_counter = seq;
      } else {
        if (db.invoices.some(i => i.invoice_no === invoiceNo)) {
          return { status: 409, error: `Invoice No. ${invoiceNo} already exists. Please use a unique number.` };
        }
        if (/^\d+$/.test(invoiceNo)) db.invoice_counter = Math.max(db.invoice_counter, Number(invoiceNo));
      }

      const id = db.invoices.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1;
      const record = {
        id,
        invoice_no: invoiceNo,
        invoice_date: inv.invoiceDate,
        cust_name: inv.custName,
        cust_address: inv.custAddress,
        cust_phone: inv.custPhone,
        sgst_rate: inv.sgstRate,
        cgst_rate: inv.cgstRate,
        igst_rate: inv.igstRate,
        taxable_value: inv.taxableValue,
        grand_total: inv.grandTotal,
        amount_in_words: inv.amountInWords,
        items: inv.items,
        shopMeta: inv.shopMeta,
        bankMeta: inv.bankMeta,
        created_by: actor.username,
        created_at: nowStr(),
        updated_at: nowStr()
      };
      db.invoices.push(record);
      addAudit(db, actor.username, actor.role, 'CREATE_INVOICE', 'invoice', id, { invoice_no: invoiceNo, grand_total: inv.grandTotal });
      await saveState(db);
      return { invoice: record };
    },

    async listUsers() {
      const db = await loadState();
      return db.user_profiles.map(({ id, username, full_name, role, active, created_at }) => ({ id, username, full_name, role, active, created_at }));
    },

    async createUser({ username, full_name, role, password }, actor) {
      const cleanUser = String(username || '').trim();
      const cleanName = String(full_name || '').trim();
      const cleanRole = role === 'ADMIN' ? 'ADMIN' : 'STAFF';
      if (!cleanUser || !cleanName || !password || String(password).length < 6) {
        return { status: 400, error: 'Username, full name, and a password of at least 6 characters are required.' };
      }
      const db = await loadState();
      if (db.user_profiles.some(u => u.username.toLowerCase() === cleanUser.toLowerCase())) {
        return { status: 409, error: 'Username already exists.' };
      }
      const id = db.user_profiles.reduce((m, u) => Math.max(m, Number(u.id) || 0), 0) + 1;
      db.user_profiles.push({
        id,
        username: cleanUser,
        full_name: cleanName,
        role: cleanRole,
        password_hash: hashPassword(password),
        active: 1,
        created_at: nowStr()
      });
      addAudit(db, actor.username, actor.role, 'CREATE_USER', 'user', id, { username: cleanUser, role: cleanRole });
      await saveState(db);
      return { id };
    },

    async updateUserStatus(id, active, actor) {
      const db = await loadState();
      const u = db.user_profiles.find(x => x.id === id);
      if (!u) return { status: 404, error: 'User not found.' };
      if (u.id === actor.id && !active) {
        return { status: 400, error: 'You cannot deactivate your own currently logged-in account.' };
      }
      u.active = active ? 1 : 0;
      addAudit(db, actor.username, actor.role, active ? 'ACTIVATE_USER' : 'DEACTIVATE_USER', 'user', id, { username: u.username });
      await saveState(db);
      return { ok: true };
    },

    async updateUserPassword(id, newPassword, actor) {
      if (!newPassword || String(newPassword).length < 8) {
        return { status: 400, error: 'New password must be at least 8 characters.' };
      }
      const db = await loadState();
      const u = db.user_profiles.find(x => x.id === id);
      if (!u) return { status: 404, error: 'User not found.' };
      u.password_hash = hashPassword(newPassword);
      addAudit(db, actor.username, actor.role, 'RESET_USER_PASSWORD', 'user', id, { username: u.username });
      await saveState(db);
      return { ok: true };
    },

    async listAuditLogs(limit = 100) {
      const db = await loadState();
      return [...db.audit_logs].reverse().slice(0, limit);
    },

    async exportBackup(actor) {
      const db = await loadState();
      addAudit(db, actor.username, actor.role, 'EXPORT_BACKUP', 'backup', '', { products: db.products.length, invoices: db.invoices.length });
      await saveState(db);
      return {
        exported_at: new Date().toISOString(),
        schema_version: 3,
        products: db.products,
        inventory: db.inventory,
        inventory_movements: db.inventory_movements,
        price_history: db.price_history,
        tag_templates: db.tag_templates,
        print_batches: db.print_batches,
        print_batch_items: db.print_batch_items,
        invoices: db.invoices,
        application_settings: Object.entries(db.application_settings).map(([key, value]) => ({ key, value }))
      };
    },

    async restoreBackup(snapshot, actor) {
      if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.products)) {
        return { status: 400, error: 'Invalid backup snapshot format.' };
      }
      const db = await loadState();
      let restoredProducts = 0;
      for (const p of snapshot.products) {
        if (!p.name) continue;
        const code = p.product_code || nextCode(db);
        const existing = db.products.find(x => x.product_code === code);
        if (existing) {
          Object.assign(existing, { ...p, product_code: code, id: existing.id, updated_at: nowStr() });
        } else {
          const newId = db.products.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1;
          db.products.push({ ...p, id: newId, product_code: code, created_at: nowStr(), updated_at: nowStr() });
          db.inventory.push({ id: db.inventory.length + 1, product_id: newId, stock_qty: Number(p.stock_qty || 0), reorder_level: Number(p.reorder_level ?? 2), updated_at: nowStr() });
        }
        restoredProducts++;
      }
      let restoredInvoices = 0;
      if (Array.isArray(snapshot.invoices)) {
        for (const inv of snapshot.invoices) {
          if (!inv.invoice_no || db.invoices.some(i => i.invoice_no === inv.invoice_no)) continue;
          const id = db.invoices.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1;
          db.invoices.push({ ...inv, id });
          restoredInvoices++;
        }
      }
      addAudit(db, actor.username, actor.role, 'RESTORE_BACKUP', 'backup', '', { restoredProducts, restoredInvoices });
      await saveState(normalizeState(db));
      return { restoredProducts, restoredInvoices };
    }
  };
}
