import crypto from 'node:crypto';
import { hashPassword, isUsingEnvSecret, signToken, verifyToken } from './auth.mjs';
import { toSafeError, validateInventoryUpdate, validateInvoice, validateProduct, validateTemplate } from './validation.mjs';

export function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

export async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      return req.body ? JSON.parse(req.body) : {};
    }
    return req.body;
  }
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 5e6) {
        req.destroy();
        reject(Object.assign(new Error('Payload too large.'), { status: 413 }));
      }
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON request body.'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function getBearerSession(req) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : null;
  if (!token) return null;
  return verifyToken(token);
}

function requireAdmin(session, res) {
  if (!session || session.role !== 'ADMIN') {
    sendJson(res, 403, { error: 'Admin access required.' });
    return false;
  }
  return true;
}

/**
 * Shared HTTP API router used by both local SQLite server and Vercel serverless handler.
 */
export async function handleApiRequest(req, res, store) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  try {
    if (pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        mode: store.mode,
        durable: store.durable,
        envSecretConfigured: isUsingEnvSecret()
      });
    }

    if (pathname === '/api/auth/bootstrap-status' && req.method === 'GET') {
      return sendJson(res, 200, { needsSetup: await store.needsBootstrap() });
    }

    if (pathname === '/api/auth/bootstrap' && req.method === 'POST') {
      const body = await readBody(req);
      const result = await store.bootstrapAdmin(body);
      if (result.error) return sendJson(res, result.status || 400, { error: result.error });
      const token = signToken(result.user);
      return sendJson(res, 201, { token, user: result.user });
    }

    if (pathname === '/api/auth/admin-recovery' && req.method === 'POST') {
      const body = await readBody(req);
      const configuredKey = String(process.env.ADMIN_RECOVERY_KEY || '');
      const suppliedKey = String(body.recoveryKey || '');
      if (configuredKey.length < 24) {
        return sendJson(res, 503, { error: 'Admin recovery is not configured. Set ADMIN_RECOVERY_KEY in your deployment environment.' });
      }
      const expected = Buffer.from(configuredKey);
      const supplied = Buffer.from(suppliedKey);
      if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
        return sendJson(res, 403, { error: 'Invalid recovery key.' });
      }
      const password = String(body.newPassword || '');
      if (password.length < 12) {
        return sendJson(res, 400, { error: 'New password must be at least 12 characters.' });
      }
      const result = await store.resetAdminPassword(hashPassword(password));
      if (result.error) return sendJson(res, result.status || 400, { error: result.error });
      return sendJson(res, 200, { ok: true, message: 'Admin password updated. Sign in with your new password.' });
    }

    if (pathname === '/api/auth/login' && req.method === 'POST') {
      const body = await readBody(req);
      const result = await store.authenticate(body.username, body.password, body.selectedRole);
      if (result.error) return sendJson(res, result.status || 401, { error: result.error });
      const token = signToken(result.user);
      return sendJson(res, 200, { token, user: result.user });
    }

    if (pathname === '/api/auth/logout' && req.method === 'POST') {
      return sendJson(res, 200, { ok: true });
    }

    const session = getBearerSession(req);

    if (pathname === '/api/auth/me' && req.method === 'GET') {
      if (!session) return sendJson(res, 401, { error: 'Unauthorized' });
      return sendJson(res, 200, { user: session });
    }

    if (!session) {
      return sendJson(res, 401, { error: 'Please log in to continue.' });
    }

    // Safe runtime config accessible to both STAFF and ADMIN
    if (pathname === '/api/runtime-config' && req.method === 'GET') {
      const settings = await store.getSettings();
      return sendJson(res, 200, {
        shop_name: settings.shop_name,
        currency_symbol: settings.currency_symbol,
        default_warranty: settings.default_warranty,
        require_store_gte_offer: settings.require_store_gte_offer,
        default_template: settings.default_template,
        print_margin_in: settings.print_margin_in,
        persistence_mode: store.mode,
        durable: store.durable,
        env_secret_configured: isUsingEnvSecret()
      });
    }

    // DASHBOARD STATS (ADMIN ONLY)
    if (pathname === '/api/stats' && req.method === 'GET') {
      if (!requireAdmin(session, res)) return;
      return sendJson(res, 200, await store.getStats());
    }

    // PRODUCTS & INVENTORY (ADMIN ONLY)
    if (pathname === '/api/products' && req.method === 'GET') {
      if (!requireAdmin(session, res)) return;
      const q = url.searchParams.get('q') || '';
      const brand = url.searchParams.get('brand') || '';
      const category = url.searchParams.get('category') || '';
      const filter = url.searchParams.get('filter') || 'recent';
      const status = url.searchParams.get('status') || 'active';
      const rows = await store.listProducts({ q, brand, category, filter, status });

      if (url.searchParams.get('paginate') === '1') {
        const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
        const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize')) || 10));
        const allForFacets = await store.listProducts({ status: 'all' });
        const brands = [...new Set(allForFacets.map(r => r.brand).filter(Boolean))].sort();
        const categories = [...new Set(allForFacets.map(r => r.category).filter(Boolean))].sort();
        const start = (page - 1) * pageSize;
        return sendJson(res, 200, {
          items: rows.slice(start, start + pageSize),
          total: rows.length,
          page,
          pageSize,
          brands,
          categories
        });
      }
      return sendJson(res, 200, rows);
    }

    if (pathname === '/api/inventory' && req.method === 'GET') {
      if (!requireAdmin(session, res)) return;
      const q = url.searchParams.get('q') || '';
      const brand = url.searchParams.get('brand') || '';
      const category = url.searchParams.get('category') || '';
      const filter = url.searchParams.get('filter') || 'recent';
      const rows = await store.listProducts({ q, brand, category, filter, status: 'active' });
      const summary = {
        totalSkus: rows.length,
        onHandUnits: rows.reduce((s, r) => s + Number(r.stock_qty || 0), 0),
        reservedUnits: rows.reduce((s, r) => s + Number(r.reserved_qty || 0), 0),
        damagedUnits: rows.reduce((s, r) => s + Number(r.damaged_qty || 0), 0),
        availableUnits: rows.reduce((s, r) => s + Number(r.available_qty || 0), 0),
        lowStockCount: rows.filter(r => r.available_qty > 0 && r.available_qty <= r.reorder_level).length,
        outOfStockCount: rows.filter(r => r.available_qty === 0).length
      };
      const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
      const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize')) || 15));
      const start = (page - 1) * pageSize;
      return sendJson(res, 200, {
        items: rows.slice(start, start + pageSize),
        total: rows.length,
        page,
        pageSize,
        summary
      });
    }

    if (pathname === '/api/inventory/movements' && req.method === 'GET') {
      if (!requireAdmin(session, res)) return;
      const product_id = url.searchParams.get('product_id') ? Number(url.searchParams.get('product_id')) : null;
      const movement_type = url.searchParams.get('type') || '';
      const q = url.searchParams.get('q') || '';
      const limit = Math.min(250, Math.max(1, Number(url.searchParams.get('limit')) || 100));
      return sendJson(res, 200, await store.listInventoryMovements({ product_id, movement_type, q, limit }));
    }

    if (pathname === '/api/products' && req.method === 'POST') {
      if (!requireAdmin(session, res)) return;
      const body = await readBody(req);
      const settings = await store.getSettings();
      const { error, product } = validateProduct(body, settings);
      if (error) return sendJson(res, 400, { error });

      const result = await store.createProduct(product, session);
      if (result.error) return sendJson(res, result.status || 400, { error: result.error });
      return sendJson(res, 201, result.product);
    }

    if (pathname === '/api/products/bulk-import' && req.method === 'POST') {
      if (!requireAdmin(session, res)) return;
      const body = await readBody(req);
      if (!Array.isArray(body.items)) return sendJson(res, 400, { error: 'Invalid import payload.' });
      const settings = await store.getSettings();
      let imported = 0;
      const errors = [];
      for (let i = 0; i < body.items.length; i++) {
        const { error, product } = validateProduct(body.items[i], settings);
        if (error) {
          errors.push({ row: i + 1, error });
          continue;
        }
        const resCreate = await store.createProduct(product, session);
        if (resCreate.error) {
          errors.push({ row: i + 1, error: resCreate.error });
          continue;
        }
        imported++;
      }
      return sendJson(res, 201, { imported, skipped: errors.length, errors: errors.slice(0, 10) });
    }

    if (pathname === '/api/products/bulk-action' && req.method === 'POST') {
      if (!requireAdmin(session, res)) return;
      const body = await readBody(req);
      const result = await store.bulkProductAction(body.ids, body.action, session);
      if (result.error) return sendJson(res, result.status || 400, { error: result.error });
      return sendJson(res, 200, result);
    }

    if (/^\/api\/products\/\d+\/history$/.test(pathname) && req.method === 'GET') {
      if (!requireAdmin(session, res)) return;
      const id = Number(pathname.split('/')[3]);
      return sendJson(res, 200, await store.getPriceHistory(id));
    }

    if (/^\/api\/products\/\d+\/status$/.test(pathname) && req.method === 'PATCH') {
      if (!requireAdmin(session, res)) return;
      const id = Number(pathname.split('/')[3]);
      const body = await readBody(req);
      const result = await store.setProductStatus(id, Boolean(body.active), session);
      if (result.error) return sendJson(res, result.status || 400, { error: result.error });
      return sendJson(res, 200, result.product);
    }

    if (/^\/api\/products\/\d+\/inventory$/.test(pathname) && req.method === 'PATCH') {
      if (!requireAdmin(session, res)) return;
      const id = Number(pathname.split('/')[3]);
      const body = await readBody(req);
      const { error, adjustment } = validateInventoryUpdate(body);
      if (error) return sendJson(res, 400, { error });
      const result = await store.updateInventory(id, adjustment, session);
      if (result.error) return sendJson(res, result.status || 400, { error: result.error });
      return sendJson(res, 200, result.product);
    }

    if (/^\/api\/products\/\d+$/.test(pathname) && req.method === 'PUT') {
      if (!requireAdmin(session, res)) return;
      const id = Number(pathname.split('/').pop());
      const body = await readBody(req);
      const settings = await store.getSettings();
      const { error, product } = validateProduct(body, settings, { isUpdate: true });
      if (error) return sendJson(res, 400, { error });

      const result = await store.updateProduct(id, product, session);
      if (result.error) return sendJson(res, result.status || 400, { error: result.error });
      return sendJson(res, 200, result.product);
    }

    if (/^\/api\/products\/\d+$/.test(pathname) && req.method === 'DELETE') {
      if (!requireAdmin(session, res)) return;
      const id = Number(pathname.split('/').pop());
      const hard = url.searchParams.get('hard') === 'true';
      const result = await store.deleteProduct(id, session, { hard });
      if (result.error) return sendJson(res, result.status || 400, { error: result.error });
      return sendJson(res, 200, result);
    }

    // TEMPLATES (READ: STAFF & ADMIN, WRITE: ADMIN ONLY)
    if (pathname === '/api/templates' && req.method === 'GET') {
      return sendJson(res, 200, await store.listTemplates());
    }

    if (pathname === '/api/templates' && req.method === 'POST') {
      if (!requireAdmin(session, res)) return;
      const body = await readBody(req);
      const { error, template } = validateTemplate(body);
      if (error) return sendJson(res, 400, { error });
      const result = await store.createTemplate(template, session);
      return sendJson(res, 201, result.template);
    }

    if (/^\/api\/templates\/\d+$/.test(pathname) && req.method === 'PUT') {
      if (!requireAdmin(session, res)) return;
      const id = Number(pathname.split('/').pop());
      const body = await readBody(req);
      const { error, template } = validateTemplate(body);
      if (error) return sendJson(res, 400, { error });
      const result = await store.updateTemplate(id, template, session);
      if (result.error) return sendJson(res, result.status || 400, { error: result.error });
      return sendJson(res, 200, result.template);
    }

    if (/^\/api\/templates\/\d+$/.test(pathname) && req.method === 'DELETE') {
      if (!requireAdmin(session, res)) return;
      const id = Number(pathname.split('/').pop());
      const result = await store.deleteTemplate(id, session);
      if (result.error) return sendJson(res, result.status || 400, { error: result.error });
      return sendJson(res, 200, result);
    }

    // PRINT BATCHES / HISTORY (STAFF & ADMIN — NEVER MODIFIES INVENTORY)
    if (pathname === '/api/batches' && req.method === 'GET') {
      const q = url.searchParams.get('q') || '';
      const action = url.searchParams.get('action') || '';
      const layout = url.searchParams.get('layout') || '';
      const resData = await store.listBatches({ q, action, layout });
      if (url.searchParams.get('paginate') === '1') {
        const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
        const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize')) || 15));
        const start = (page - 1) * pageSize;
        return sendJson(res, 200, {
          items: resData.batches.slice(start, start + pageSize),
          total: resData.batches.length,
          page,
          pageSize,
          legacy: resData.legacy
        });
      }
      if (url.searchParams.get('include_legacy') === '1') {
        return sendJson(res, 200, resData);
      }
      return sendJson(res, 200, resData.batches);
    }

    if (pathname === '/api/batches' && req.method === 'POST') {
      const body = await readBody(req);
      return sendJson(res, 201, await store.createBatch(body, session));
    }

    if (/^\/api\/batches\/\d+$/.test(pathname) && req.method === 'GET') {
      const id = Number(pathname.split('/').pop());
      const resData = await store.getBatchItems(id);
      if (url.searchParams.get('detail') === '1') {
        if (!resData.batch) return sendJson(res, 404, { error: 'Print batch not found.' });
        return sendJson(res, 200, resData);
      }
      return sendJson(res, 200, resData.items);
    }

    // GST INVOICES (STAFF & ADMIN)
    if (pathname === '/api/invoices/next-number' && req.method === 'GET') {
      return sendJson(res, 200, { nextInvoiceNo: await store.peekNextInvoiceNumber() });
    }

    if (pathname === '/api/invoices' && req.method === 'GET') {
      return sendJson(res, 200, await store.listInvoices());
    }

    if (pathname === '/api/invoices' && req.method === 'POST') {
      const body = await readBody(req);
      const { error, invoice } = validateInvoice(body);
      if (error) return sendJson(res, 400, { error });
      const result = await store.saveInvoice(invoice, session);
      if (result.error) return sendJson(res, result.status || 400, { error: result.error });
      return sendJson(res, 201, result.invoice);
    }

    if (/^\/api\/invoices\/\d+$/.test(pathname) && req.method === 'GET') {
      const id = Number(pathname.split('/').pop());
      const inv = await store.getInvoiceById(id);
      if (!inv) return sendJson(res, 404, { error: 'Invoice not found.' });
      return sendJson(res, 200, inv);
    }

    if (/^\/api\/invoices\/\d+$/.test(pathname) && req.method === 'PUT') {
      const id = Number(pathname.split('/').pop());
      const body = await readBody(req);
      const { error, invoice } = validateInvoice(body);
      if (error) return sendJson(res, 400, { error });
      const result = await store.saveInvoice(invoice, session, { updateId: id });
      if (result.error) return sendJson(res, result.status || 400, { error: result.error });
      return sendJson(res, 200, result.invoice);
    }

    // USERS (ADMIN ONLY)
    if (pathname === '/api/users' && req.method === 'GET') {
      if (!requireAdmin(session, res)) return;
      return sendJson(res, 200, await store.listUsers());
    }

    if (pathname === '/api/users' && req.method === 'POST') {
      if (!requireAdmin(session, res)) return;
      const body = await readBody(req);
      const result = await store.createUser(body, session);
      if (result.error) return sendJson(res, result.status || 400, { error: result.error });
      return sendJson(res, 201, result);
    }

    if (/^\/api\/users\/\d+$/.test(pathname) && req.method === 'PUT') {
      if (!requireAdmin(session, res)) return;
      const id = Number(pathname.split('/').pop());
      const body = await readBody(req);
      const result = await store.updateUserStatus(id, Boolean(body.active), session);
      if (result.error) return sendJson(res, result.status || 400, { error: result.error });
      return sendJson(res, 200, result);
    }

    if (/^\/api\/users\/\d+\/password$/.test(pathname) && req.method === 'PUT') {
      if (!requireAdmin(session, res)) return;
      const id = Number(pathname.split('/')[3]);
      const body = await readBody(req);
      const result = await store.updateUserPassword(id, body.password, session);
      if (result.error) return sendJson(res, result.status || 400, { error: result.error });
      return sendJson(res, 200, result);
    }

    // APPLICATION SETTINGS (ADMIN ONLY)
    if (pathname === '/api/settings' && req.method === 'GET') {
      if (!requireAdmin(session, res)) return;
      return sendJson(res, 200, await store.getSettings());
    }

    if (pathname === '/api/settings' && req.method === 'PUT') {
      if (!requireAdmin(session, res)) return;
      const body = await readBody(req);
      return sendJson(res, 200, await store.updateSettings(body, session));
    }

    // AUDIT LOGS & BACKUP / RECOVERY (ADMIN ONLY)
    if (pathname === '/api/audit-logs' && req.method === 'GET') {
      if (!requireAdmin(session, res)) return;
      const limit = Math.min(250, Math.max(10, Number(url.searchParams.get('limit')) || 100));
      return sendJson(res, 200, await store.listAuditLogs(limit));
    }

    if (pathname === '/api/backup' && req.method === 'GET') {
      if (!requireAdmin(session, res)) return;
      return sendJson(res, 200, await store.exportBackup(session));
    }

    if (pathname === '/api/backup/restore' && req.method === 'POST') {
      if (!requireAdmin(session, res)) return;
      const body = await readBody(req);
      const result = await store.restoreBackup(body, session);
      if (result.error) return sendJson(res, result.status || 400, { error: result.error });
      return sendJson(res, 200, result);
    }

    return sendJson(res, 404, { error: 'API endpoint not found.' });
  } catch (err) {
    const safe = toSafeError(err);
    return sendJson(res, safe.status, { error: safe.error });
  }
}
