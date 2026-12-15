// Universal Electronics & Furnitures – Retail ERP & Price Tag Studio
const state = {
  token: localStorage.getItem('ue_token') || null,
  user: null,
  products: [],
  catalogCache: [],
  inventoryItems: [],
  inventoryMovements: [],
  selectedIds: new Set(),
  bulkQueue: [],
  templates: [],
  batches: [],
  settings: {},
  currentPage: 1,
  pageSize: 10,
  invPage: 1,
  invPageSize: 15,
  historyPage: 1,
  historyPageSize: 15,
  csvPendingItems: []
};

const PAGE_TITLES = {
  dashboard: 'Dashboard',
  products: 'Product Management',
  inventory: 'Inventory Control',
  generator: 'Price Tag Studio',
  templates: 'Template Management',
  bulk: 'Bulk Printing Studio',
  history: 'Print History',
  'import-export': 'Import / Export',
  users: 'User Management',
  settings: 'Application Settings'
};

const PAGE_SECTIONS = {
  dashboard: 'Overview',
  products: 'Catalog & Stock',
  inventory: 'Catalog & Stock',
  generator: 'Print & Tags',
  templates: 'Print & Tags',
  bulk: 'Print & Tags',
  history: 'Print & Tags',
  'import-export': 'Administration',
  users: 'Administration',
  settings: 'Administration'
};

// API Helper
async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (options.body && typeof options.body === 'string') headers['Content-Type'] = 'application/json';
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.includes('/api/auth/login')) {
    logout();
    throw new Error('Session expired. Please log in again.');
  }
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function formatINR(value) {
  return '₹' + (Number(value) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
}

function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function showToast(msg, tone = 'info') {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = `toast${tone === 'error' ? ' toast-error' : tone === 'success' ? ' toast-success' : ''}`;
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add('hidden'), 3200);
}

// =========================================================
// MODAL & HELPERS
// =========================================================
function openDetailModal(title, bodyHtml) {
  document.getElementById('detailModalTitle').textContent = title;
  document.getElementById('detailModalBody').innerHTML = bodyHtml;
  document.getElementById('detailModal').classList.remove('hidden');
}

function closeDetailModal() {
  document.getElementById('detailModal').classList.add('hidden');
}

document.getElementById('closeDetailModalBtn').addEventListener('click', closeDetailModal);
document.getElementById('detailModal').addEventListener('click', (e) => {
  if (e.target.id === 'detailModal') closeDetailModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeDetailModal();
});

// =========================================================
// AUTHENTICATION & NAVIGATION
// =========================================================
let selectedLoginRole = 'ADMIN';

document.querySelectorAll('.role-card').forEach(card => {
  card.addEventListener('click', () => {
    selectedLoginRole = card.dataset.role;
    document.getElementById('selectedRoleLabel').textContent = `${selectedLoginRole} LOGIN`;
    document.getElementById('loginUsername').value = selectedLoginRole === 'ADMIN' ? 'admin' : 'staff';
    document.getElementById('loginPassword').value = '';
    document.getElementById('roleSelectStep').classList.add('hidden');
    document.getElementById('loginForm').classList.remove('hidden');
    document.getElementById('loginError').classList.add('hidden');
    document.getElementById('loginPassword').focus();
  });
});

document.getElementById('backToRolesBtn').addEventListener('click', () => {
  document.getElementById('loginForm').classList.add('hidden');
  document.getElementById('roleSelectStep').classList.remove('hidden');
});

document.getElementById('forgotPasswordBtn').addEventListener('click', () => {
  openDetailModal('Admin Password Recovery', `
    <p class="muted" style="margin-bottom:0.9rem;">Use the recovery key configured by the site owner in the deployment environment. This does not send an email.</p>
    <form id="adminRecoveryForm" class="form-stack">
      <div class="form-group"><label for="adminRecoveryKey">Admin recovery key</label><input id="adminRecoveryKey" type="password" required autocomplete="off" minlength="24" placeholder="Enter recovery key"></div>
      <div class="form-group"><label for="adminRecoveryPassword">New password</label><input id="adminRecoveryPassword" type="password" required minlength="12" autocomplete="new-password" placeholder="At least 12 characters"></div>
      <div class="form-group"><label for="adminRecoveryConfirm">Confirm new password</label><input id="adminRecoveryConfirm" type="password" required minlength="12" autocomplete="new-password" placeholder="Re-enter new password"></div>
      <div id="adminRecoveryError" class="form-error hidden"></div>
      <button class="btn btn-primary btn-block" type="submit" id="adminRecoverySubmit">Update Admin Password</button>
    </form>`);
  document.getElementById('adminRecoveryForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const error = document.getElementById('adminRecoveryError');
    const submit = document.getElementById('adminRecoverySubmit');
    const newPassword = document.getElementById('adminRecoveryPassword').value;
    if (newPassword !== document.getElementById('adminRecoveryConfirm').value) {
      error.textContent = 'The passwords do not match.';
      error.classList.remove('hidden');
      return;
    }
    submit.disabled = true;
    submit.textContent = 'Updating...';
    error.classList.add('hidden');
    try {
      const response = await fetch('/api/auth/admin-recovery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recoveryKey: document.getElementById('adminRecoveryKey').value,
          newPassword
        })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Password recovery failed.');
      closeDetailModal();
      showToast('Admin password updated. Please sign in.', 'success');
      document.getElementById('loginPassword').value = '';
    } catch (err) {
      error.textContent = err.message;
      error.classList.remove('hidden');
    } finally {
      submit.disabled = false;
      submit.textContent = 'Update Admin Password';
    }
  });
});

document.getElementById('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('loginError');
  const submitBtn = document.getElementById('loginSubmitBtn');
  errEl.classList.add('hidden');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Signing in...';
  try {
    const data = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        username: document.getElementById('loginUsername').value,
        password: document.getElementById('loginPassword').value,
        selectedRole: selectedLoginRole
      })
    });
    state.token = data.token;
    state.user = data.user;
    localStorage.setItem('ue_token', data.token);
    await enterApp();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Sign In';
  }
});

async function logout() {
  if (state.token) {
    fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${state.token}` } }).catch(() => {});
  }
  state.token = null;
  state.user = null;
  localStorage.removeItem('ue_token');
  document.getElementById('appShell').classList.add('hidden');
  document.getElementById('loginView').classList.remove('hidden');
  document.getElementById('loginForm').classList.add('hidden');
  document.getElementById('roleSelectStep').classList.remove('hidden');
}

document.getElementById('logoutBtn').addEventListener('click', logout);

async function enterApp() {
  document.getElementById('loginView').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
  document.getElementById('currentUserName').textContent = state.user.full_name;
  document.getElementById('currentUserRole').textContent = state.user.role;
  const avatarEl = document.getElementById('currentUserAvatar');
  if (avatarEl) {
    avatarEl.textContent = String(state.user.full_name || state.user.username || 'U').trim().charAt(0).toUpperCase();
  }

  document.querySelectorAll('.admin-only').forEach(el => {
    el.classList.toggle('hidden', state.user.role !== 'ADMIN');
  });

  state.settings = await api('/api/runtime-config');
  const dbBadge = document.getElementById('dbStatusBadge');
  if (dbBadge) {
    dbBadge.innerHTML = `<span class="${state.settings.durable ? 'dot-online' : 'dot-warn'}"></span> ${escapeHtml(state.settings.persistence_mode || 'Connected')}`;
  }
  if (state.settings.default_template && SHOP_THEMES[state.settings.default_template]) {
    document.getElementById('templateSelect').value = state.settings.default_template;
    updateLivePreview();
  }

  if (state.user.role === 'ADMIN') {
    await Promise.allSettled([
      loadDashboard(),
      loadProducts(true),
      loadInventory(true),
      loadCatalogOptions(),
      loadTemplates(),
      loadBatches(),
      loadUsers(),
      loadSettings(),
      loadAuditLogs()
    ]);
    switchPage('dashboard');
  } else {
    await Promise.allSettled([loadTemplates(), loadBatches()]);
    switchPage('generator');
  }
}

const STAFF_ALLOWED_PAGES = new Set(['generator', 'templates', 'bulk', 'history']);

function switchPage(page) {
  if (state.user && state.user.role !== 'ADMIN' && !STAFF_ALLOWED_PAGES.has(page)) {
    showToast('Access denied: Admin permission required.', 'error');
    page = 'generator';
  }
  document.querySelectorAll('.side-btn[data-page]').forEach(b => b.classList.toggle('active', b.dataset.page === page));
  document.querySelectorAll('.page-panel').forEach(p => p.classList.toggle('active', p.id === `page-${page}`));
  const title = PAGE_TITLES[page] || 'Price Tag Studio';
  const section = PAGE_SECTIONS[page] || 'Workspace';
  document.getElementById('pageTitle').textContent = title;
  const bc = document.getElementById('breadcrumbTrail');
  if (bc) {
    bc.innerHTML = `<span>Universal ERP</span> <span>/</span> <span>${escapeHtml(section)}</span> <span>/</span> <span class="crumb-current">${escapeHtml(title)}</span>`;
  }
  document.getElementById('sidebar').classList.remove('mobile-open');
  const sbBackdrop = document.getElementById('sidebarBackdrop');
  if (sbBackdrop) sbBackdrop.classList.remove('open');
}

document.querySelectorAll('.side-btn[data-page]').forEach(b => b.addEventListener('click', () => switchPage(b.dataset.page)));
document.querySelectorAll('[data-goto]').forEach(b => b.addEventListener('click', () => switchPage(b.dataset.goto)));
document.getElementById('sidebarToggle').addEventListener('click', () => document.getElementById('sidebar').classList.toggle('collapsed'));
document.getElementById('mobileMenuBtn').addEventListener('click', () => {
  document.getElementById('sidebar').classList.toggle('mobile-open');
  document.getElementById('sidebarBackdrop')?.classList.toggle('open');
});
document.getElementById('sidebarBackdrop')?.addEventListener('click', () => {
  document.getElementById('sidebar').classList.remove('mobile-open');
  document.getElementById('sidebarBackdrop').classList.remove('open');
});
document.getElementById('headerAlertsBtn')?.addEventListener('click', () => {
  const statusEl = document.getElementById('invStatusFilter');
  if (statusEl) statusEl.value = 'low-stock';
  switchPage('inventory');
  loadInventory(true);
});

// Global Product Search (Admin)
let globalSearchTimer = null;
const globalSearchInput = document.getElementById('globalProductSearch');
const globalSearchResults = document.getElementById('globalSearchResults');
if (globalSearchInput && globalSearchResults) {
  globalSearchInput.addEventListener('input', () => {
    clearTimeout(globalSearchTimer);
    const q = globalSearchInput.value.trim();
    if (!q) {
      globalSearchResults.classList.add('hidden');
      globalSearchResults.innerHTML = '';
      return;
    }
    globalSearchTimer = setTimeout(async () => {
      if (!state.user || state.user.role !== 'ADMIN') return;
      try {
        const res = await api(`/api/products?q=${encodeURIComponent(q)}&status=all`);
        const matches = Array.isArray(res) ? res.slice(0, 8) : [];
        globalSearchResults.innerHTML = matches.length
          ? matches.map(p => `
            <button type="button" class="search-result-row" data-gid="${p.id}">
              <div>
                <div style="font-weight:700;font-size:0.82rem;color:var(--text-primary);">${escapeHtml(p.name)}</div>
                <div style="font-size:0.72rem;color:var(--text-secondary);">${escapeHtml(p.product_code)} &bull; ${escapeHtml(p.brand || 'Unbranded')}</div>
              </div>
              <div style="text-align:right;">
                <div style="font-weight:800;font-size:0.8rem;color:var(--blue);">${formatINR(p.offer_price)}</div>
                <div style="font-size:0.7rem;color:var(--text-muted);">Avail: ${p.available_qty ?? p.stock_qty ?? 0}</div>
              </div>
            </button>
          `).join('')
          : '<div style="padding:0.75rem;font-size:0.8rem;color:var(--text-secondary);text-align:center;">No matching products</div>';
        globalSearchResults.classList.remove('hidden');
        globalSearchResults.querySelectorAll('[data-gid]').forEach(btn => {
          btn.addEventListener('click', () => {
            const id = Number(btn.dataset.gid);
            globalSearchResults.classList.add('hidden');
            viewProductDetails(id);
          });
        });
      } catch {}
    }, 180);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#globalSearchWrap')) globalSearchResults.classList.add('hidden');
  });
}

// =========================================================
// DASHBOARD (REAL DATABASE TELEMETRY)
// =========================================================
async function loadDashboard() {
  const s = await api('/api/stats');
  document.getElementById('statTotalProducts').textContent = s.totalProducts ?? 0;
  document.getElementById('statInactiveSummary').textContent = `${s.inactiveProducts || 0} deactivated items`;
  document.getElementById('statTotalStock').textContent = s.totalStockUnits ?? 0;
  document.getElementById('statInventorySummary').textContent = `${s.totalAvailableUnits ?? s.totalStockUnits ?? 0} available • ${s.totalReservedUnits || 0} reserved`;
  document.getElementById('statLowStockCount').textContent = s.lowStockCount ?? 0;
  document.getElementById('statOutOfStockCount').textContent = s.outOfStockCount ?? 0;
  document.getElementById('statTotalInvoices').textContent = s.totalInvoices ?? 0;
  document.getElementById('statTotalGenerated').textContent = s.totalGenerated ?? 0;

  const sales = s.salesSummary || {};
  document.getElementById('statTotalRevenue').textContent = formatINR(sales.totalRevenue || 0);
  document.getElementById('statTaxSummary').textContent = `GST ${formatINR(sales.totalTax || 0)} across ${sales.invoiceCount || 0} bills`;

  const alertBtn = document.getElementById('headerAlertsBtn');
  const alertCnt = document.getElementById('headerAlertsCount');
  if (alertBtn && alertCnt) {
    const cnt = Number(s.lowStockCount || 0);
    alertCnt.textContent = cnt;
    alertBtn.classList.toggle('hidden', cnt <= 0 || state.user?.role !== 'ADMIN');
  }

  const lowEl = document.getElementById('lowStockAlertsList');
  const lowRows = s.lowStockProducts || [];
  lowEl.innerHTML = lowRows.length
    ? lowRows.map(p => `
      <div class="recent-item">
        <div>
          <div class="recent-item-title">${escapeHtml(p.name)}</div>
          <div class="recent-item-sub">${escapeHtml(p.product_code)} &bull; Reorder Lvl: ${p.reorder_level ?? 2}</div>
        </div>
        <div style="display:flex;align-items:center;gap:0.45rem;">
          ${p.available_qty === 0 ? '<span class="badge-pill badge-bad">Out (0)</span>' : `<span class="badge-pill badge-warn">Low (${p.available_qty})</span>`}
          <button type="button" class="btn btn-outline btn-sm" onclick="adjustStock(${p.id})">Update</button>
        </div>
      </div>`).join('')
    : '<div class="empty-state">All active products are above reorder levels.</div>';

  const recentEl = document.getElementById('recentProductsList');
  recentEl.innerHTML = (s.recentProducts || []).length
    ? s.recentProducts.map(p => `
      <div class="recent-item">
        <div>
          <div class="recent-item-title">${escapeHtml(p.name)}</div>
          <div class="recent-item-sub">${escapeHtml(p.product_code)} &bull; ${escapeHtml(p.brand || 'Unbranded')} &bull; Avail: ${p.available_qty ?? p.stock_qty ?? 0}</div>
        </div>
        <div class="recent-item-price">${formatINR(p.offer_price)}</div>
      </div>`).join('')
    : '<div class="empty-state">No active products added yet.</div>';

  const invEl = document.getElementById('recentInvoicesList');
  const recInvs = s.recentInvoices || [];
  invEl.innerHTML = recInvs.length
    ? recInvs.map(inv => `
      <div class="recent-item">
        <div>
          <div class="recent-item-title">Invoice #${escapeHtml(inv.invoice_no)} &mdash; ${escapeHtml(inv.cust_name || 'Walk-in Customer')}</div>
          <div class="recent-item-sub">${escapeHtml(inv.invoice_date || inv.created_at)} &bull; ${escapeHtml(inv.created_by || '')}</div>
        </div>
        <div class="recent-item-price">${formatINR(inv.grand_total)}</div>
      </div>`).join('')
    : '<div class="empty-state">No saved GST invoices yet.</div>';

  const batchesEl = document.getElementById('recentBatchesList');
  batchesEl.innerHTML = (s.recentBatches || []).length
    ? s.recentBatches.map(b => `
      <div class="recent-item">
        <div>
          <div class="recent-item-title">${escapeHtml(b.batch_name)}</div>
          <div class="recent-item-sub">${escapeHtml(b.action_type)} &bull; ${escapeHtml(b.created_at)}</div>
        </div>
        <div class="recent-item-price">${b.total_tags} tag(s)</div>
      </div>`).join('')
    : '<div class="empty-state">No print batches recorded yet.</div>';

  const brandEl = document.getElementById('brandBreakdownList');
  const brands = s.brandBreakdown || [];
  if (brandEl) {
    const maxCount = Math.max(...brands.map(b => b.count), 1);
    brandEl.innerHTML = brands.length
      ? brands.map(b => `
        <div class="brand-bar-row">
          <div class="brand-bar-meta">
            <span>${escapeHtml(b.label)}</span>
            <span class="tabular-nums">${b.count} SKU${b.count === 1 ? '' : 's'}</span>
          </div>
          <div class="brand-bar-track">
            <div class="brand-bar-fill" style="width:${Math.max(8, Math.round((b.count / maxCount) * 100))}%"></div>
          </div>
        </div>`).join('')
      : '<div class="empty-state">Add catalog products to view brand distribution.</div>';
  }
}

document.getElementById('qaAddProductBtn')?.addEventListener('click', () => openProductModal(null));

// =========================================================
// PRODUCT MANAGEMENT (CATALOG CRUD & BULK ACTIONS)
// =========================================================
async function loadCatalogOptions() {
  if (!state.user || state.user.role !== 'ADMIN') return;
  try {
    state.catalogCache = await api('/api/products?status=active');
  } catch {
    state.catalogCache = [];
  }
  const sel = document.getElementById('studioProductSelect');
  if (sel) {
    const cur = sel.value;
    sel.innerHTML = '<option value="">-- Enter Custom Tag or Choose Product --</option>' +
      state.catalogCache.map(p => `<option value="${p.id}">${escapeHtml(p.name)} (${escapeHtml(p.product_code)}) &mdash; ${formatINR(p.offer_price)}</option>`).join('');
    if (cur) sel.value = cur;
  }
  if (typeof renderBulkCatalogPicker === 'function') renderBulkCatalogPicker();
}

async function loadProducts(resetPage = true) {
  if (resetPage) state.currentPage = 1;
  const q = document.getElementById('productSearchInput').value.trim();
  const brand = document.getElementById('brandFilterSelect').value;
  const category = document.getElementById('categoryFilterSelect')?.value || '';
  const filter = document.getElementById('productSortSelect').value;
  const status = document.getElementById('productStatusFilter').value || 'active';

  const params = new URLSearchParams({ paginate: '1', page: String(state.currentPage), pageSize: String(state.pageSize), status });
  if (q) params.set('q', q);
  if (brand) params.set('brand', brand);
  if (category) params.set('category', category);
  if (filter) params.set('filter', filter);

  const data = await api(`/api/products?${params.toString()}`);
  state.products = data.items || [];
  state.totalProductsCount = Number(data.total) || 0;

  const brands = data.brands || [];
  const categories = data.categories || [];
  const brandSel = document.getElementById('brandFilterSelect');
  const currentBrand = brandSel.value;
  brandSel.innerHTML = '<option value="">All Brands</option>' + brands.map(b => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('');
  brandSel.value = currentBrand;

  ['categoryFilterSelect', 'invCategoryFilter'].forEach(selId => {
    const catSel = document.getElementById(selId);
    if (!catSel) return;
    const curCat = catSel.value;
    catSel.innerHTML = '<option value="">All Categories</option>' + categories.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    catSel.value = curCat;
  });

  const invBrandSel = document.getElementById('invBrandFilter');
  if (invBrandSel) {
    const curIB = invBrandSel.value;
    invBrandSel.innerHTML = '<option value="">All Brands</option>' + brands.map(b => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('');
    invBrandSel.value = curIB;
  }

  renderProductsTable();
}

function formatStockBadge(p) {
  const avail = Number(p.available_qty ?? p.stock_qty ?? 0);
  const onHand = Number(p.stock_qty ?? 0);
  const min = Number(p.reorder_level ?? 2);
  let badge = `<span class="badge-pill badge-ok">${avail} avail</span>`;
  if (avail <= 0) badge = `<span class="badge-pill badge-bad">Out (0)</span>`;
  else if (avail <= min) badge = `<span class="badge-pill badge-warn">Low (${avail})</span>`;
  return `${badge}<div class="text-muted-xs">On-hand: ${onHand}</div>`;
}

function renderProductsTable() {
  const tbody = document.getElementById('productsTableBody');
  const pageItems = state.products;

  if (!pageItems.length) {
    tbody.innerHTML = '<tr><td colspan="10"><div class="empty-state">No matching products found.</div></td></tr>';
  } else {
    tbody.innerHTML = pageItems.map(p => `
      <tr style="${p.active === 0 ? 'opacity:0.65;' : ''}">
        <td><input type="checkbox" class="row-check" data-id="${p.id}" ${state.selectedIds.has(p.id) ? 'checked' : ''} /></td>
        <td>
          <strong>${escapeHtml(p.name)}</strong>
          ${p.model ? `<div class="text-muted-xs">Model: ${escapeHtml(p.model)}</div>` : ''}
        </td>
        <td><code>${escapeHtml(p.product_code)}</code></td>
        <td>${escapeHtml(p.brand || '—')}</td>
        <td>${escapeHtml(p.category || '—')}</td>
        <td class="tabular-nums">${p.mrp > 0 ? formatINR(p.mrp) : '—'}</td>
        <td class="tabular-nums"><strong>${formatINR(p.offer_price)}</strong></td>
        <td>${formatStockBadge(p)}</td>
        <td>${p.active === 0 ? '<span class="badge-pill badge-muted">Inactive</span>' : '<span class="badge-pill badge-ok">Active</span>'}</td>
        <td>
          <div class="table-actions">
            <button class="btn btn-secondary btn-sm" onclick="viewProductDetails(${p.id})">View</button>
            <button class="btn btn-outline btn-sm" onclick="openProductModal(${p.id})">Edit</button>
            <button class="btn btn-secondary btn-sm" onclick="adjustStock(${p.id})">Stock</button>
            <button class="btn btn-primary btn-sm" onclick="sendProductToStudio(${p.id})">Tag</button>
            ${p.active === 0
              ? `<button class="btn btn-outline btn-sm" onclick="toggleProductStatus(${p.id}, true)">Restore</button>`
              : `<button class="btn btn-danger btn-sm" onclick="toggleProductStatus(${p.id}, false)">Deact</button>`}
          </div>
        </td>
      </tr>
    `).join('');
  }

  document.querySelectorAll('.row-check').forEach(cb => {
    cb.addEventListener('change', (e) => {
      const id = Number(e.target.dataset.id);
      if (e.target.checked) state.selectedIds.add(id);
      else state.selectedIds.delete(id);
      updateSelectionUI();
    });
  });

  const total = state.totalProductsCount || state.products.length;
  const totalPages = Math.max(1, Math.ceil(total / state.pageSize));
  document.getElementById('paginationInfo').textContent = `Page ${state.currentPage} of ${totalPages} (${total} products)`;
  document.getElementById('prevPageBtn').disabled = state.currentPage <= 1;
  document.getElementById('nextPageBtn').disabled = state.currentPage >= totalPages;
  updateSelectionUI();
}

function updateSelectionUI() {
  const count = state.selectedIds.size;
  document.getElementById('selectedProductCount').textContent = count;
  document.getElementById('sendSelectedToBulkBtn').disabled = count === 0;
  const deactBtn = document.getElementById('bulkDeactivateBtn');
  const reactBtn = document.getElementById('bulkReactivateBtn');
  if (deactBtn) deactBtn.disabled = count === 0;
  if (reactBtn) reactBtn.disabled = count === 0;
}

document.getElementById('prevPageBtn').addEventListener('click', () => { if (state.currentPage > 1) { state.currentPage--; loadProducts(false); } });
document.getElementById('nextPageBtn').addEventListener('click', () => { state.currentPage++; loadProducts(false); });
document.getElementById('productSearchInput').addEventListener('input', () => loadProducts(true));
document.getElementById('categoryFilterSelect')?.addEventListener('change', () => loadProducts(true));
document.getElementById('brandFilterSelect').addEventListener('change', () => loadProducts(true));
document.getElementById('productStatusFilter').addEventListener('change', () => loadProducts(true));
document.getElementById('productSortSelect').addEventListener('change', () => loadProducts(true));

document.getElementById('selectAllProducts').addEventListener('change', (e) => {
  if (e.target.checked) state.products.forEach(p => state.selectedIds.add(p.id));
  else state.selectedIds.clear();
  renderProductsTable();
});

document.getElementById('bulkDeactivateBtn').addEventListener('click', async () => {
  if (!state.selectedIds.size) return;
  if (!confirm(`Deactivate ${state.selectedIds.size} selected product(s)? Print history and inventory records will be preserved.`)) return;
  const res = await api('/api/products/bulk-action', {
    method: 'POST',
    body: JSON.stringify({ ids: [...state.selectedIds], action: 'deactivate' })
  });
  state.selectedIds.clear();
  showToast(`Deactivated ${res.updated} product(s).`, 'success');
  await Promise.all([loadProducts(true), loadInventory(true), loadCatalogOptions(), loadDashboard()]);
});

document.getElementById('bulkReactivateBtn').addEventListener('click', async () => {
  if (!state.selectedIds.size) return;
  const res = await api('/api/products/bulk-action', {
    method: 'POST',
    body: JSON.stringify({ ids: [...state.selectedIds], action: 'reactivate' })
  });
  state.selectedIds.clear();
  showToast(`Restored ${res.updated} product(s).`, 'success');
  await Promise.all([loadProducts(true), loadInventory(true), loadCatalogOptions(), loadDashboard()]);
});

document.getElementById('addProductShortcutBtn').addEventListener('click', () => openProductModal(null));

document.getElementById('sendSelectedToBulkBtn').addEventListener('click', () => {
  const selected = state.products.filter(p => state.selectedIds.has(p.id));
  let added = 0;
  selected.forEach(p => {
    if (addCatalogItemToBulkQueue(p, 1)) added++;
  });
  switchPage('bulk');
  showToast(`Added ${added} product(s) to Bulk Printing Studio.`, 'success');
});

window.viewProductDetails = async function (id) {
  let p = state.products.find(x => x.id === id) || state.catalogCache.find(x => x.id === id);
  try { p = await api(`/api/products/${id}`); } catch {}
  if (!p) return showToast('Product not found.', 'error');
  let history = [];
  try { history = await api(`/api/products/${id}/history`); } catch {}

  openDetailModal(`Product Details – ${p.name}`, `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.75rem;margin-bottom:1rem;">
      <div><span class="text-muted-xs">SKU Code</span><div><code>${escapeHtml(p.product_code)}</code></div></div>
      <div><span class="text-muted-xs">Status</span><div>${p.active ? '<span class="badge-pill badge-ok">Active</span>' : '<span class="badge-pill badge-muted">Inactive</span>'}</div></div>
      <div><span class="text-muted-xs">Brand</span><div><strong>${escapeHtml(p.brand || '—')}</strong></div></div>
      <div><span class="text-muted-xs">Category</span><div><strong>${escapeHtml(p.category || '—')}</strong></div></div>
      <div><span class="text-muted-xs">Model</span><div>${escapeHtml(p.model || '—')}</div></div>
      <div><span class="text-muted-xs">Free Offer</span><div>${escapeHtml(p.free_offer || '—')}</div></div>
      <div><span class="text-muted-xs">MRP</span><div><strong>${formatINR(p.mrp)}</strong></div></div>
      <div><span class="text-muted-xs">Our Price / Selling</span><div><strong>${formatINR(p.store_price)}</strong> / <strong style="color:var(--blue);">${formatINR(p.offer_price)}</strong></div></div>
      <div><span class="text-muted-xs">Inventory Breakdown</span><div>On-Hand: <strong>${p.stock_qty}</strong> &bull; Reserved: <strong>${p.reserved_qty || 0}</strong> &bull; Damaged: <strong>${p.damaged_qty || 0}</strong> &bull; Avail: <strong>${p.available_qty ?? p.stock_qty}</strong></div></div>
      <div><span class="text-muted-xs">Reorder Level</span><div>${p.reorder_level ?? 2}</div></div>
    </div>
    ${p.warranty ? `<div style="margin-bottom:1rem;"><span class="text-muted-xs">Warranty &amp; Features</span><pre style="margin-top:0.25rem;white-space:pre-wrap;font-family:inherit;font-size:0.84rem;background:var(--bg-main);padding:0.65rem;border-radius:8px;border:1px solid var(--border);">${escapeHtml(p.warranty)}</pre></div>` : ''}
    <div>
      <h4 style="font-size:0.88rem;margin-bottom:0.4rem;">Price History</h4>
      ${history.length ? `<table class="product-table"><thead><tr><th>Date</th><th>MRP</th><th>Our Price</th><th>Selling</th><th>By</th></tr></thead><tbody>${history.map(r => `<tr><td>${escapeHtml(r.changed_at)}</td><td>${formatINR(r.new_mrp)}</td><td>${formatINR(r.new_store_price)}</td><td><strong>${formatINR(r.new_offer_price)}</strong></td><td>${escapeHtml(r.changed_by)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No price changes recorded.</p>'}
    </div>
    <div class="modal-footer">
      <button type="button" class="btn btn-outline btn-sm" onclick="closeDetailModal();openProductModal(${p.id});">Edit Product</button>
      <button type="button" class="btn btn-primary btn-sm" onclick="closeDetailModal();sendProductToStudio(${p.id});">Open in Price Tag Studio</button>
    </div>
  `);
};

window.openProductModal = async function (id = null) {
  let p = null;
  if (id) {
    try { p = await api(`/api/products/${id}`); } catch { p = state.products.find(x => x.id === id) || null; }
  }
  openDetailModal(p ? `Edit Product – ${p.name}` : 'Add New Product', `
    <form id="productCrudModalForm" class="form-grid" novalidate>
      <div class="form-group">
        <label for="mpName">Product Name <span class="req">*</span></label>
        <input type="text" id="mpName" value="${escapeHtml(p?.name || '')}" placeholder="e.g., 43&quot; Crystal 4K TV" required />
      </div>
      <div class="form-group">
        <label for="mpCode">SKU / Product Code <span class="opt">(auto if blank)</span></label>
        <input type="text" id="mpCode" value="${escapeHtml(p?.product_code || '')}" placeholder="e.g., UEF-0001" />
      </div>
      <div class="form-group">
        <label for="mpBrand">Brand <span class="opt">(optional)</span></label>
        <input type="text" id="mpBrand" list="brandSuggestions" value="${escapeHtml(p?.brand || '')}" placeholder="e.g., Samsung" />
      </div>
      <div class="form-group">
        <label for="mpCategory">Category <span class="opt">(optional)</span></label>
        <input type="text" id="mpCategory" list="categorySuggestions" value="${escapeHtml(p?.category || '')}" placeholder="e.g., Television, Mattress, AC" />
        <datalist id="categorySuggestions">
          <option value="Television"></option>
          <option value="Refrigerator"></option>
          <option value="Air Conditioner"></option>
          <option value="Washing Machine"></option>
          <option value="Furniture"></option>
          <option value="Mattress"></option>
          <option value="Mobile"></option>
          <option value="Home Appliance"></option>
        </datalist>
      </div>
      <div class="form-group">
        <label for="mpModel">Model Number <span class="opt">(optional)</span></label>
        <input type="text" id="mpModel" value="${escapeHtml(p?.model || '')}" placeholder="e.g., UA43DU7000" />
      </div>
      <div class="form-group">
        <label for="mpFreeOffer">Free Offer <span class="opt">(optional)</span></label>
        <input type="text" id="mpFreeOffer" value="${escapeHtml(p?.free_offer || '')}" placeholder="e.g., Free Wall Mount" />
      </div>
      <div class="form-group">
        <label for="mpMrp">M.R.P (&#8377;)</label>
        <input type="number" id="mpMrp" min="0" step="0.01" value="${p ? Number(p.mrp) : 0}" />
      </div>
      <div class="form-group">
        <label for="mpStore">Store / Our Price (&#8377;)</label>
        <input type="number" id="mpStore" min="0" step="0.01" value="${p ? Number(p.store_price) : 0}" />
      </div>
      <div class="form-group">
        <label for="mpOffer">Selling / Offer Price (&#8377;) <span class="req">*</span></label>
        <input type="number" id="mpOffer" min="0" step="0.01" value="${p ? Number(p.offer_price) : ''}" placeholder="0.00" required />
      </div>
      <div class="form-group">
        <label for="mpStock">On-Hand Stock</label>
        <input type="number" id="mpStock" min="0" step="1" value="${p ? Number(p.stock_qty || 0) : 0}" />
      </div>
      <div class="form-group">
        <label for="mpReorder">Low-Stock Reorder Level</label>
        <input type="number" id="mpReorder" min="0" step="1" value="${p ? Number(p.reorder_level ?? 2) : 2}" />
      </div>
      <div class="form-group full-width">
        <label for="mpWarranty">Warranty &amp; Key Features</label>
        <textarea id="mpWarranty" rows="3" placeholder="One feature per line">${escapeHtml(p?.warranty || '')}</textarea>
      </div>
      <div id="mpFormError" class="form-error hidden full-width"></div>
      <div class="modal-footer full-width">
        <button type="button" class="btn btn-secondary" onclick="closeDetailModal()">Cancel</button>
        <button type="submit" class="btn btn-primary" id="mpSubmitBtn">${p ? 'Save Changes' : 'Create Product'}</button>
      </div>
    </form>
  `);

  document.getElementById('productCrudModalForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('mpFormError');
    const btn = document.getElementById('mpSubmitBtn');
    errEl.classList.add('hidden');
    const payload = {
      name: document.getElementById('mpName').value.trim(),
      product_code: document.getElementById('mpCode').value.trim().toUpperCase(),
      brand: document.getElementById('mpBrand').value.trim(),
      category: document.getElementById('mpCategory').value.trim(),
      model: document.getElementById('mpModel').value.trim(),
      free_offer: document.getElementById('mpFreeOffer').value.trim(),
      mrp: Number(document.getElementById('mpMrp').value || 0),
      store_price: Number(document.getElementById('mpStore').value || 0),
      offer_price: Number(document.getElementById('mpOffer').value || 0),
      stock_qty: Number(document.getElementById('mpStock').value || 0),
      reorder_level: Number(document.getElementById('mpReorder').value || 2),
      warranty: document.getElementById('mpWarranty').value.trim()
    };
    if (!payload.name) {
      errEl.textContent = 'Product Name is required.';
      errEl.classList.remove('hidden');
      return;
    }
    btn.disabled = true;
    try {
      const saved = await api(p ? `/api/products/${p.id}` : '/api/products', {
        method: p ? 'PUT' : 'POST',
        body: JSON.stringify(payload)
      });
      closeDetailModal();
      showToast(p ? 'Product updated.' : `Created product ${saved.product_code}.`, 'success');
      await Promise.all([loadProducts(false), loadInventory(false), loadCatalogOptions(), loadDashboard()]);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  });
};

window.sendProductToStudio = async function (id) {
  let p = state.products.find(x => x.id === id) || state.catalogCache.find(x => x.id === id);
  if (!p) {
    try { p = await api(`/api/products/${id}`); } catch {}
  }
  if (!p) return;
  loadStudioWithProduct(p);
  switchPage('generator');
};

window.editProduct = window.sendProductToStudio;

window.duplicateProduct = async function (id) {
  const p = state.products.find(x => x.id === id);
  if (!p) return;
  try {
    await api('/api/products', {
      method: 'POST',
      body: JSON.stringify({ ...p, product_code: '', name: `${p.name} (Copy)` })
    });
    showToast('Product duplicated with new SKU.', 'success');
    await Promise.all([loadProducts(true), loadInventory(true), loadCatalogOptions(), loadDashboard()]);
  } catch (err) {
    showToast(err.message, 'error');
  }
};

window.toggleProductStatus = async function (id, makeActive) {
  const label = makeActive ? 'Restore this product to active catalog?' : 'Deactivate this product? Existing inventory and print history remain preserved.';
  if (!confirm(label)) return;
  try {
    await api(`/api/products/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ active: makeActive })
    });
    state.selectedIds.delete(id);
    showToast(makeActive ? 'Product restored.' : 'Product deactivated.', 'success');
    await Promise.all([loadProducts(false), loadInventory(false), loadCatalogOptions(), loadDashboard()]);
  } catch (err) {
    showToast(err.message, 'error');
  }
};

// =========================================================
// INVENTORY MANAGEMENT & STOCK MOVEMENTS
// =========================================================
async function loadInventory(resetPage = true) {
  if (resetPage) state.invPage = 1;
  const q = document.getElementById('invSearchInput')?.value.trim() || '';
  const brand = document.getElementById('invBrandFilter')?.value || '';
  const category = document.getElementById('invCategoryFilter')?.value || '';
  const filter = document.getElementById('invStatusFilter')?.value || 'recent';

  const params = new URLSearchParams({ page: String(state.invPage), pageSize: String(state.invPageSize) });
  if (q) params.set('q', q);
  if (brand) params.set('brand', brand);
  if (category) params.set('category', category);
  if (filter) params.set('filter', filter);

  const data = await api(`/api/inventory?${params.toString()}`);
  state.inventoryItems = data.items || [];
  const summary = data.summary || {};

  document.getElementById('invOnHandTotal').textContent = summary.onHandUnits ?? 0;
  document.getElementById('invReservedTotal').textContent = summary.reservedUnits ?? 0;
  document.getElementById('invDamagedTotal').textContent = summary.damagedUnits ?? 0;
  document.getElementById('invAvailableTotal').textContent = summary.availableUnits ?? 0;
  document.getElementById('invLowCount').textContent = summary.lowStockCount ?? 0;
  document.getElementById('invOutCount').textContent = summary.outOfStockCount ?? 0;

  const tbody = document.getElementById('inventoryTableBody');
  if (!state.inventoryItems.length) {
    tbody.innerHTML = '<tr><td colspan="10"><div class="empty-state">No inventory records match the selected filters.</div></td></tr>';
  } else {
    tbody.innerHTML = state.inventoryItems.map(p => {
      const avail = Number(p.available_qty ?? 0);
      const min = Number(p.reorder_level ?? 2);
      const statusBadge = avail === 0
        ? '<span class="badge-pill badge-bad">Out of Stock</span>'
        : avail <= min
          ? '<span class="badge-pill badge-warn">Low Stock</span>'
          : '<span class="badge-pill badge-ok">Healthy</span>';
      return `
        <tr>
          <td><code>${escapeHtml(p.product_code)}</code></td>
          <td><strong>${escapeHtml(p.name)}</strong>${p.brand ? `<div class="text-muted-xs">${escapeHtml(p.brand)}</div>` : ''}</td>
          <td>${escapeHtml(p.category || '—')}</td>
          <td class="tabular-nums">${p.stock_qty}</td>
          <td class="tabular-nums">${p.reserved_qty || 0}</td>
          <td class="tabular-nums">${p.damaged_qty || 0}</td>
          <td class="tabular-nums"><strong style="color:${avail === 0 ? 'var(--danger)' : avail <= min ? '#B45309' : 'var(--teal)'};">${avail}</strong></td>
          <td class="tabular-nums">${min}</td>
          <td>${statusBadge}</td>
          <td><button class="btn btn-primary btn-sm" onclick="adjustStock(${p.id})">Adjust Stock</button></td>
        </tr>
      `;
    }).join('');
  }

  const total = Number(data.total) || 0;
  const totalPages = Math.max(1, Math.ceil(total / state.invPageSize));
  document.getElementById('invPaginationInfo').textContent = `Page ${state.invPage} of ${totalPages} (${total} SKUs)`;
  document.getElementById('invPrevBtn').disabled = state.invPage <= 1;
  document.getElementById('invNextBtn').disabled = state.invPage >= totalPages;
}

async function loadInventoryMovements() {
  const q = document.getElementById('invMovSearchInput')?.value.trim() || '';
  const type = document.getElementById('invMovTypeFilter')?.value || '';
  const params = new URLSearchParams({ limit: '100' });
  if (q) params.set('q', q);
  if (type) params.set('type', type);
  const rows = await api(`/api/inventory/movements?${params.toString()}`);
  state.inventoryMovements = rows || [];
  const tbody = document.getElementById('movementsTableBody');
  tbody.innerHTML = state.inventoryMovements.length
    ? state.inventoryMovements.map(m => {
      const delta = Number(m.qty_delta || 0);
      const deltaBadge = delta > 0
        ? `<span class="badge-pill badge-ok">+${delta}</span>`
        : delta < 0
          ? `<span class="badge-pill badge-bad">${delta}</span>`
          : '<span class="badge-pill badge-muted">0</span>';
      return `
        <tr>
          <td>${escapeHtml(m.created_at)}</td>
          <td><strong>${escapeHtml(m.product_name)}</strong><div class="text-muted-xs">${escapeHtml(m.product_code)}</div></td>
          <td><span class="badge-pill badge-info" style="text-transform:capitalize;">${escapeHtml(m.movement_type)}</span></td>
          <td>${deltaBadge}</td>
          <td class="tabular-nums">${m.previous_stock} &rarr; <strong>${m.new_stock}</strong></td>
          <td class="tabular-nums">Res: ${m.new_reserved ?? 0} &bull; Dmg: ${m.new_damaged ?? 0}</td>
          <td>${escapeHtml(m.note || '—')}</td>
          <td>${escapeHtml(m.created_by || 'admin')}</td>
        </tr>
      `;
    }).join('')
    : '<tr><td colspan="8"><div class="empty-state">No stock movements recorded yet.</div></td></tr>';
}

document.getElementById('invTabLevels')?.addEventListener('click', () => {
  document.getElementById('invTabLevels').classList.add('active');
  document.getElementById('invTabMovements').classList.remove('active');
  document.getElementById('invLevelsPanel').classList.remove('hidden');
  document.getElementById('invMovementsPanel').classList.add('hidden');
});
document.getElementById('invTabMovements')?.addEventListener('click', () => {
  document.getElementById('invTabMovements').classList.add('active');
  document.getElementById('invTabLevels').classList.remove('active');
  document.getElementById('invMovementsPanel').classList.remove('hidden');
  document.getElementById('invLevelsPanel').classList.add('hidden');
  loadInventoryMovements();
});
['invSearchInput', 'invCategoryFilter', 'invBrandFilter', 'invStatusFilter'].forEach(id => {
  document.getElementById(id)?.addEventListener(id === 'invSearchInput' ? 'input' : 'change', () => loadInventory(true));
});
document.getElementById('invPrevBtn')?.addEventListener('click', () => { if (state.invPage > 1) { state.invPage--; loadInventory(false); } });
document.getElementById('invNextBtn')?.addEventListener('click', () => { state.invPage++; loadInventory(false); });
['invMovSearchInput', 'invMovTypeFilter'].forEach(id => {
  document.getElementById(id)?.addEventListener(id === 'invMovSearchInput' ? 'input' : 'change', loadInventoryMovements);
});
document.getElementById('refreshMovementsBtn')?.addEventListener('click', loadInventoryMovements);

window.adjustStock = async function (id) {
  let p = state.inventoryItems.find(x => x.id === id) || state.products.find(x => x.id === id);
  try { p = await api(`/api/products/${id}`); } catch {}
  if (!p) return showToast('Product not found.', 'error');

  openDetailModal(`Adjust Inventory – ${p.name}`, `
    <div style="margin-bottom:0.85rem;padding:0.7rem;background:var(--bg-main);border:1px solid var(--border);border-radius:8px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:0.5rem;">
      <span>SKU: <code>${escapeHtml(p.product_code)}</code></span>
      <span>Current: On-hand <strong>${p.stock_qty}</strong> &bull; Reserved <strong>${p.reserved_qty || 0}</strong> &bull; Damaged <strong>${p.damaged_qty || 0}</strong> &bull; Avail <strong>${p.available_qty ?? p.stock_qty}</strong></span>
    </div>
    <form id="stockModalForm" class="form-grid">
      <div class="form-group">
        <label for="modalInvMode">Adjustment Mode</label>
        <select id="modalInvMode" class="select-input">
          <option value="set">Set Exact Stock Values</option>
          <option value="adjust">Add / Subtract On-Hand (+/-)</option>
        </select>
      </div>
      <div class="form-group">
        <label for="modalMovType">Movement Reason</label>
        <select id="modalMovType" class="select-input">
          <option value="restock">Restock / Purchase In</option>
          <option value="sale">Sale / Dispatch Out</option>
          <option value="reserve">Customer Reservation</option>
          <option value="release">Release Reservation</option>
          <option value="damage">Mark Damaged</option>
          <option value="repair">Restored / Repaired</option>
          <option value="adjustment" selected>Manual Count Correction</option>
        </select>
      </div>
      <div class="form-group" id="modalExactStockGroup">
        <label for="modalStockQty">On-Hand Stock</label>
        <input type="number" id="modalStockQty" min="0" step="1" value="${p.stock_qty ?? 0}" />
      </div>
      <div class="form-group hidden" id="modalDeltaGroup">
        <label for="modalDeltaQty">Quantity Change (+/-)</label>
        <input type="number" id="modalDeltaQty" step="1" value="0" placeholder="e.g. +5 or -2" />
      </div>
      <div class="form-group">
        <label for="modalReservedQty">Reserved Stock</label>
        <input type="number" id="modalReservedQty" min="0" step="1" value="${p.reserved_qty ?? 0}" />
      </div>
      <div class="form-group">
        <label for="modalDamagedQty">Damaged Stock</label>
        <input type="number" id="modalDamagedQty" min="0" step="1" value="${p.damaged_qty ?? 0}" />
      </div>
      <div class="form-group">
        <label for="modalReorderLvl">Low-Stock Reorder Level</label>
        <input type="number" id="modalReorderLvl" min="0" step="1" value="${p.reorder_level ?? 2}" />
      </div>
      <div class="form-group full-width">
        <label for="modalInvNote">Movement Note <span class="opt">(optional)</span></label>
        <input type="text" id="modalInvNote" maxlength="200" placeholder="e.g., PO #1024 restock / Showroom floor audit" />
      </div>
      <div id="modalInvPreview" class="full-width" style="padding:0.55rem 0.75rem;background:var(--blue-light);border-radius:8px;font-size:0.84rem;font-weight:700;color:var(--navy);"></div>
      <div id="modalInvError" class="form-error hidden full-width"></div>
      <div class="modal-footer full-width">
        <button type="button" class="btn btn-secondary" onclick="closeDetailModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Save Inventory</button>
      </div>
    </form>
  `);

  const modeSel = document.getElementById('modalInvMode');
  const exactGrp = document.getElementById('modalExactStockGroup');
  const deltaGrp = document.getElementById('modalDeltaGroup');
  const stockIn = document.getElementById('modalStockQty');
  const deltaIn = document.getElementById('modalDeltaQty');
  const resIn = document.getElementById('modalReservedQty');
  const dmgIn = document.getElementById('modalDamagedQty');
  const prevBox = document.getElementById('modalInvPreview');

  const updatePreview = () => {
    const mode = modeSel.value;
    exactGrp.classList.toggle('hidden', mode === 'adjust');
    deltaGrp.classList.toggle('hidden', mode !== 'adjust');
    const nextOnHand = mode === 'adjust'
      ? Number(p.stock_qty || 0) + (parseInt(deltaIn.value, 10) || 0)
      : (parseInt(stockIn.value, 10) || 0);
    const nextRes = parseInt(resIn.value, 10) || 0;
    const nextDmg = parseInt(dmgIn.value, 10) || 0;
    const avail = nextOnHand - nextRes - nextDmg;
    prevBox.textContent = `Preview: On-Hand ${nextOnHand} − Reserved ${nextRes} − Damaged ${nextDmg} = Available ${avail}`;
    prevBox.style.color = avail < 0 ? 'var(--danger)' : 'var(--navy)';
  };
  [modeSel, stockIn, deltaIn, resIn, dmgIn].forEach(el => el.addEventListener('input', updatePreview));
  modeSel.addEventListener('change', updatePreview);
  updatePreview();

  document.getElementById('stockModalForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = document.getElementById('modalInvError');
    errBox.classList.add('hidden');
    const mode = modeSel.value;
    const body = {
      mode,
      movement_type: document.getElementById('modalMovType').value,
      reserved_qty: Number(resIn.value),
      damaged_qty: Number(dmgIn.value),
      reorder_level: Number(document.getElementById('modalReorderLvl').value),
      note: document.getElementById('modalInvNote').value.trim()
    };
    if (mode === 'adjust') body.delta = Number(deltaIn.value);
    else body.stock_qty = Number(stockIn.value);

    try {
      await api(`/api/products/${id}/inventory`, { method: 'PATCH', body: JSON.stringify(body) });
      closeDetailModal();
      showToast('Inventory updated safely.', 'success');
      await Promise.all([loadInventory(false), loadProducts(false), loadDashboard()]);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });
};

// =========================================================
// PRICE TAG STUDIO (VISUAL WORKSPACE)
// =========================================================
function loadStudioWithProduct(p) {
  document.getElementById('editingProductId').value = p.id || '';
  document.getElementById('productCode').value = p.product_code || '';
  document.getElementById('productName').value = p.name || '';
  document.getElementById('productBrand').value = p.brand || '';
  document.getElementById('productModel').value = p.model || '';
  document.getElementById('productMrp').value = p.mrp > 0 ? p.mrp : '';
  document.getElementById('productStorePrice').value = p.store_price > 0 ? p.store_price : '';
  document.getElementById('productOfferPrice').value = p.offer_price > 0 ? p.offer_price : '';
  document.getElementById('productFreeOffer').value = p.free_offer || '';
  document.getElementById('productWarranty').value = p.warranty || '';
  const picker = document.getElementById('studioProductSelect');
  if (picker && p.id) picker.value = String(p.id);
  updateLivePreview();
}

document.getElementById('studioProductSelect')?.addEventListener('change', async (e) => {
  const id = Number(e.target.value);
  if (!id) return clearForm();
  let p = state.catalogCache.find(x => x.id === id);
  if (!p) {
    try { p = await api(`/api/products/${id}`); } catch {}
  }
  if (p) loadStudioWithProduct(p);
});

document.getElementById('studioClearSelectionBtn')?.addEventListener('click', () => {
  const picker = document.getElementById('studioProductSelect');
  if (picker) picker.value = '';
  clearForm();
});

function getFormValues() {
  const codeEl = document.getElementById('productCode');
  const product_code = codeEl ? codeEl.value.trim().toUpperCase() : '';
  const name = document.getElementById('productName').value.trim();
  const brand = document.getElementById('productBrand').value.trim();
  const model = document.getElementById('productModel').value.trim();
  const mrp = Math.max(0, parseFloat(document.getElementById('productMrp').value) || 0);
  const store_price = Math.max(0, parseFloat(document.getElementById('productStorePrice').value) || 0);
  const offer_price = Math.max(0, parseFloat(document.getElementById('productOfferPrice').value) || 0);
  const savings = mrp > 0 && offer_price > 0 && mrp > offer_price ? Number((mrp - offer_price).toFixed(2)) : 0;
  const free_offer = document.getElementById('productFreeOffer').value.trim();
  const warranty = document.getElementById('productWarranty').value.trim();
  return { product_code, name, brand, model, mrp, store_price, offer_price, savings, free_offer, warranty };
}

function updateLivePreview() {
  const v = getFormValues();
  const pctOff = v.mrp > 0 && v.offer_price > 0 && v.mrp > v.offer_price ? Math.round(((v.mrp - v.offer_price) / v.mrp) * 100) : 0;
  document.getElementById('calculatedSavings').value = v.savings > 0 ? `${formatINR(v.savings)} (${pctOff}% OFF)` : '₹0';
  const stage = document.getElementById('previewStage');
  if (stage) {
    stage.innerHTML = buildTagHtml(v, 'livePriceTag');
    applyEditorStyles();
  }
}

['productCode', 'productName', 'productBrand', 'productModel', 'productMrp', 'productStorePrice', 'productOfferPrice', 'productFreeOffer', 'productWarranty']
  .forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', updateLivePreview);
  });

function clearForm() {
  document.getElementById('editingProductId').value = '';
  document.getElementById('productForm').reset();
  if (document.getElementById('studioProductSelect')) document.getElementById('studioProductSelect').value = '';
  if (document.getElementById('productCode')) document.getElementById('productCode').value = '';
  document.getElementById('productFreeOffer').value = '';
  document.getElementById('productWarranty').value = '';
  document.getElementById('formError').classList.add('hidden');
  updateLivePreview();
}

document.getElementById('resetFormBtn').addEventListener('click', clearForm);
document.getElementById('productForm').addEventListener('submit', (e) => e.preventDefault());

// Live Editor Controls
function applyEditorStyles() {
  const tag = document.getElementById('livePriceTag');
  const size = parseFloat(document.getElementById('editorFontSize').value) || 10.5;
  const sizeLbl = document.getElementById('editorFontSizeVal');
  if (sizeLbl) sizeLbl.textContent = String(size);
  if (!tag) return;
  const align = document.getElementById('editorAlign').value || 'center';
  const hero = tag.querySelector('.slip-hero');
  const title = tag.querySelector('.slip-title');
  if (hero) hero.classList.toggle('align-left', align === 'left');
  if (title) title.style.fontSize = `${size}pt`;
}

['templateSelect', 'editorShowLogo', 'editorShowSku', 'editorShowMrp', 'editorShowOurPrice', 'editorShowFreeOffer', 'editorShowFeatures', 'editorBadgeText']
  .forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener(el.type === 'text' ? 'input' : 'change', updateLivePreview);
  });
document.getElementById('editorAlign').addEventListener('change', applyEditorStyles);
document.getElementById('editorFontSize').addEventListener('input', applyEditorStyles);

document.querySelectorAll('.zoom-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.zoom-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const stage = document.getElementById('previewStage');
    if (stage) stage.dataset.zoom = btn.dataset.zoom || '1.25';
  });
});

document.getElementById('resetBrandTemplateBtn').addEventListener('click', () => {
  document.getElementById('templateSelect').value = 'shop-slip';
  document.getElementById('editorAlign').value = 'center';
  document.getElementById('editorFontSize').value = '10.5';
  document.getElementById('editorBadgeText').value = '';
  document.getElementById('editorShowLogo').checked = true;
  document.getElementById('editorShowSku').checked = false;
  document.getElementById('editorShowMrp').checked = true;
  document.getElementById('editorShowOurPrice').checked = true;
  document.getElementById('editorShowFreeOffer').checked = true;
  document.getElementById('editorShowFeatures').checked = true;
  updateLivePreview();
  showToast('Reset Studio to Royal Navy & Gold defaults.', 'success');
});

// =========================================================
// TEMPLATE MANAGEMENT (VISUAL GALLERY)
// =========================================================
const THEME_DISPLAY_NAMES = {
  'shop-slip': 'Royal Navy & Gold',
  'shop-slip-emerald': 'Emerald',
  'shop-slip-wine': 'Wine',
  'shop-slip-mono': 'Minimal Monochrome'
};

const TEMPLATE_SAMPLE_PRODUCT = {
  product_code: 'SAM-43U8',
  name: '43" Crystal 4K UHD Smart LED TV',
  brand: 'Samsung',
  model: 'UA43DU7000',
  mrp: 45900,
  store_price: 36900,
  offer_price: 32990,
  savings: 12910,
  free_offer: 'Free Wall Mount',
  warranty: '2 Years Comprehensive Warranty\nPurColor & Dolby Audio'
};

async function loadTemplates() {
  state.templates = await api('/api/templates');
  const grid = document.getElementById('templatesGrid');
  const isAdmin = state.user && state.user.role === 'ADMIN';
  grid.innerHTML = state.templates.length ? state.templates.map(t => {
    let cfg = {};
    try { cfg = JSON.parse(t.config_json || '{}'); } catch {}
    const themeLabel = THEME_DISPLAY_NAMES[t.base_style] || t.base_style;
    const previewHtml = buildTagHtml(TEMPLATE_SAMPLE_PRODUCT, '', {
      themeKey: t.base_style,
      showLogo: cfg.showLogo !== false,
      showSku: Boolean(cfg.showSku),
      showMrp: cfg.showMrp !== false,
      showOurPrice: cfg.showOurPrice !== false,
      showFreeOffer: cfg.showFreeOffer !== false,
      showFeatures: cfg.showFeatures !== false,
      align: cfg.align || 'center',
      titlePt: Number(cfg.nameSize) || 10.5,
      badgeText: cfg.badgeText || ''
    });
    return `
      <div class="tpl-gallery-card${t.is_default ? ' is-default' : ''}">
        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:0.4rem;margin-bottom:0.55rem;">
            <strong style="font-size:0.95rem;color:var(--text-primary);">${escapeHtml(t.name)}</strong>
            ${t.is_default ? '<span class="badge-pill badge-default">Default</span>' : ''}
          </div>
          <div class="tpl-mini-stage">${previewHtml}</div>
          <div style="margin-top:0.65rem;display:flex;flex-wrap:wrap;gap:0.35rem;align-items:center;">
            <span class="badge-pill badge-info">${escapeHtml(themeLabel)}</span>
            <span class="badge-pill badge-muted">${cfg.nameSize || 10.5}pt &bull; ${escapeHtml(cfg.align || 'center')}</span>
            <span class="badge-pill badge-muted">${cfg.showLogo === false ? 'No Logo' : 'Logo'}${cfg.showSku ? ' + SKU' : ''}</span>
          </div>
        </div>
        <div class="table-actions">
          <button class="btn btn-primary btn-sm" onclick="useTemplate(${t.id})">Use</button>
          ${isAdmin ? `<button class="btn btn-outline btn-sm" onclick="openTemplateModal(${t.id})">Edit</button>` : ''}
          ${isAdmin ? `<button class="btn btn-secondary btn-sm" onclick="duplicateTemplate(${t.id})">Duplicate</button>` : ''}
          ${isAdmin && !t.is_default ? `<button class="btn btn-secondary btn-sm" onclick="setDefaultTemplate(${t.id})">Set Default</button>` : ''}
          ${isAdmin && !t.is_default ? `<button class="btn btn-danger btn-sm" onclick="deleteTemplate(${t.id})">Delete</button>` : ''}
        </div>
      </div>
    `;
  }).join('') : '<div class="empty-state">No showroom templates saved yet.</div>';
}

window.useTemplate = function (idOrStyle) {
  const found = state.templates.find(t => t.id === idOrStyle || t.base_style === idOrStyle);
  const style = found ? found.base_style : idOrStyle;
  document.getElementById('templateSelect').value = SHOP_THEMES[style] ? style : 'shop-slip';
  if (found) {
    try {
      const cfg = JSON.parse(found.config_json || '{}');
      if (cfg.nameSize) document.getElementById('editorFontSize').value = String(cfg.nameSize);
      if (cfg.align) document.getElementById('editorAlign').value = cfg.align;
      document.getElementById('editorShowLogo').checked = cfg.showLogo !== false;
      if (document.getElementById('editorShowSku')) document.getElementById('editorShowSku').checked = Boolean(cfg.showSku);
      if (document.getElementById('editorShowMrp')) document.getElementById('editorShowMrp').checked = cfg.showMrp !== false;
      if (document.getElementById('editorShowOurPrice')) document.getElementById('editorShowOurPrice').checked = cfg.showOurPrice !== false;
      if (document.getElementById('editorShowFreeOffer')) document.getElementById('editorShowFreeOffer').checked = cfg.showFreeOffer !== false;
      if (document.getElementById('editorShowFeatures')) document.getElementById('editorShowFeatures').checked = cfg.showFeatures !== false;
      if (document.getElementById('editorBadgeText')) document.getElementById('editorBadgeText').value = cfg.badgeText || '';
    } catch {}
  }
  updateLivePreview();
  switchPage('generator');
  showToast(`Loaded "${found?.name || style}" template in Price Tag Studio.`, 'success');
};

window.duplicateTemplate = async function (id) {
  const t = state.templates.find(x => x.id === id);
  if (!t) return;
  let cfg = {};
  try { cfg = JSON.parse(t.config_json || '{}'); } catch {}
  try {
    await api('/api/templates', {
      method: 'POST',
      body: JSON.stringify({
        name: `${t.name} (Copy)`.slice(0, 80),
        base_style: t.base_style,
        config_json: cfg,
        is_default: 0
      })
    });
    showToast(`Duplicated "${t.name}".`, 'success');
    await loadTemplates();
  } catch (err) {
    showToast(err.message, 'error');
  }
};

window.setDefaultTemplate = async function (id) {
  const t = state.templates.find(x => x.id === id);
  if (!t) return;
  await api(`/api/templates/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ name: t.name, base_style: t.base_style, config_json: t.config_json, is_default: 1 })
  });
  showToast(`"${t.name}" set as default template.`, 'success');
  await loadTemplates();
};

window.deleteTemplate = async function (id) {
  const t = state.templates.find(x => x.id === id);
  if (!t || !confirm(`Delete template "${t.name}"? Existing print history records remain preserved.`)) return;
  try {
    await api(`/api/templates/${id}`, { method: 'DELETE' });
    showToast('Template deleted.', 'success');
    await loadTemplates();
  } catch (err) {
    showToast(err.message, 'error');
  }
};

window.openTemplateModal = function (id = null) {
  const existing = id ? state.templates.find(x => x.id === id) : null;
  let cfg = {
    nameSize: Number(document.getElementById('editorFontSize').value) || 10.5,
    align: document.getElementById('editorAlign').value || 'center',
    showLogo: document.getElementById('editorShowLogo').checked,
    showSku: Boolean(document.getElementById('editorShowSku')?.checked),
    showMrp: document.getElementById('editorShowMrp')?.checked ?? true,
    showOurPrice: document.getElementById('editorShowOurPrice')?.checked ?? true,
    showFreeOffer: document.getElementById('editorShowFreeOffer')?.checked ?? true,
    showFeatures: document.getElementById('editorShowFeatures')?.checked ?? true,
    badgeText: document.getElementById('editorBadgeText')?.value.trim() || ''
  };
  if (existing) {
    try { cfg = { ...cfg, ...JSON.parse(existing.config_json || '{}') }; } catch {}
  }
  const curStyle = existing ? existing.base_style : document.getElementById('templateSelect').value;

  openDetailModal(existing ? `Edit Template: ${existing.name}` : 'Create Showroom Template', `
    <form id="templateModalForm" class="form-grid">
      <div class="form-group full-width">
        <label for="tplNameInput">Template Name</label>
        <input type="text" id="tplNameInput" value="${escapeHtml(existing ? existing.name : '')}" placeholder="e.g., Festival TV Offer Card" required />
      </div>
      <div class="form-group">
        <label for="tplStyleSelect">Showroom Theme</label>
        <select id="tplStyleSelect" class="select-input">
          <option value="shop-slip" ${curStyle === 'shop-slip' ? 'selected' : ''}>Royal Navy &amp; Gold</option>
          <option value="shop-slip-emerald" ${curStyle === 'shop-slip-emerald' ? 'selected' : ''}>Emerald</option>
          <option value="shop-slip-wine" ${curStyle === 'shop-slip-wine' ? 'selected' : ''}>Wine</option>
          <option value="shop-slip-mono" ${curStyle === 'shop-slip-mono' ? 'selected' : ''}>Minimal Monochrome</option>
        </select>
      </div>
      <div class="form-group">
        <label for="tplAlignSelect">Title Alignment</label>
        <select id="tplAlignSelect" class="select-input">
          <option value="center" ${cfg.align === 'center' ? 'selected' : ''}>Center</option>
          <option value="left" ${cfg.align === 'left' ? 'selected' : ''}>Left</option>
        </select>
      </div>
      <div class="form-group">
        <label for="tplSizeInput">Title Size (pt)</label>
        <input type="number" id="tplSizeInput" min="8.5" max="13" step="0.5" value="${cfg.nameSize || 10.5}" />
      </div>
      <div class="form-group">
        <label for="tplBadgeInput">Ribbon Label <span class="opt">(optional)</span></label>
        <input type="text" id="tplBadgeInput" maxlength="24" value="${escapeHtml(cfg.badgeText || '')}" placeholder="Auto % OFF" />
      </div>
      <div class="form-group full-width">
        <div class="display-toggles-grid">
          <label class="check-label"><input type="checkbox" id="tplShowLogoCheck" ${cfg.showLogo !== false ? 'checked' : ''} /> Show Logo</label>
          <label class="check-label"><input type="checkbox" id="tplShowSkuCheck" ${cfg.showSku ? 'checked' : ''} /> Show SKU / Barcode</label>
          <label class="check-label"><input type="checkbox" id="tplShowMrpCheck" ${cfg.showMrp !== false ? 'checked' : ''} /> Show MRP</label>
          <label class="check-label"><input type="checkbox" id="tplShowOurCheck" ${cfg.showOurPrice !== false ? 'checked' : ''} /> Show Our Price</label>
          <label class="check-label"><input type="checkbox" id="tplShowFreeCheck" ${cfg.showFreeOffer !== false ? 'checked' : ''} /> Show Free Offer</label>
          <label class="check-label"><input type="checkbox" id="tplShowFeatCheck" ${cfg.showFeatures !== false ? 'checked' : ''} /> Show Features</label>
        </div>
      </div>
      <div class="form-group full-width">
        <label class="check-label"><input type="checkbox" id="tplDefaultCheck" ${existing?.is_default ? 'checked' : ''} /> Set as Default Template</label>
      </div>
      <div class="modal-footer full-width">
        <button type="button" class="btn btn-secondary" onclick="closeDetailModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">${existing ? 'Update Template' : 'Save Template'}</button>
      </div>
    </form>
  `);

  document.getElementById('templateModalForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      name: document.getElementById('tplNameInput').value.trim(),
      base_style: document.getElementById('tplStyleSelect').value,
      is_default: document.getElementById('tplDefaultCheck').checked,
      config_json: {
        nameSize: Number(document.getElementById('tplSizeInput').value) || 10.5,
        align: document.getElementById('tplAlignSelect').value,
        showLogo: document.getElementById('tplShowLogoCheck').checked,
        showSku: document.getElementById('tplShowSkuCheck').checked,
        showMrp: document.getElementById('tplShowMrpCheck').checked,
        showOurPrice: document.getElementById('tplShowOurCheck').checked,
        showFreeOffer: document.getElementById('tplShowFreeCheck').checked,
        showFeatures: document.getElementById('tplShowFeatCheck').checked,
        badgeText: document.getElementById('tplBadgeInput').value.trim()
      }
    };
    try {
      if (existing) {
        await api(`/api/templates/${existing.id}`, { method: 'PUT', body: JSON.stringify(payload) });
        showToast('Template updated.', 'success');
      } else {
        await api('/api/templates', { method: 'POST', body: JSON.stringify(payload) });
        showToast('Template saved.', 'success');
      }
      closeDetailModal();
      await loadTemplates();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
};

document.getElementById('saveCustomTemplateBtn').addEventListener('click', () => openTemplateModal(null));
document.getElementById('newTemplateModalBtn').addEventListener('click', () => openTemplateModal(null));

// =========================================================
// BULK PRINTING STUDIO
// =========================================================
function getReadyBulkItems() {
  return state.bulkQueue.filter(p => p && String(p.name || '').trim() !== '');
}

function getExpandedBulkTags() {
  const ready = getReadyBulkItems();
  const out = [];
  for (const item of ready) {
    const qty = Math.max(1, parseInt(item.qty, 10) || 1);
    for (let k = 0; k < qty; k++) out.push(item);
  }
  return out;
}

function getBulkOverrideOptions() {
  const bulkTheme = document.getElementById('bulkThemeSelect')?.value || '';
  return bulkTheme ? { themeKey: bulkTheme } : {};
}

function getActiveBatchTemplateName(overrideThemeKey) {
  const key = overrideThemeKey || document.getElementById('templateSelect')?.value || 'shop-slip';
  return THEME_DISPLAY_NAMES[key] || key;
}

function updateSheetBadge() {
  const readyItems = getReadyBulkItems();
  const totalTags = readyItems.reduce((s, it) => s + Math.max(1, parseInt(it.qty, 10) || 1), 0);
  const badge = document.getElementById('sheetQueueBadge');
  if (badge) badge.textContent = readyItems.length;
  const selEl = document.getElementById('bulkSelectedProductsCount');
  if (selEl) selEl.textContent = readyItems.length;
  const totEl = document.getElementById('bulkTotalTagsCount');
  if (totEl) totEl.textContent = totalTags;
  document.getElementById('bulkPdfBtn').disabled = totalTags === 0;
  document.getElementById('bulkPrintBtn').disabled = totalTags === 0;
  renderBulkSheetPreview();
}

function renderBulkCatalogPicker() {
  const tbody = document.getElementById('bulkCatalogBody');
  if (!tbody) return;
  const q = document.getElementById('bulkCatalogSearch')?.value.trim().toLowerCase() || '';
  const items = state.catalogCache.filter(p => !q ||
    String(p.name || '').toLowerCase().includes(q) ||
    String(p.product_code || '').toLowerCase().includes(q) ||
    String(p.brand || '').toLowerCase().includes(q)
  ).slice(0, 40);

  tbody.innerHTML = items.length ? items.map(p => `
    <tr>
      <td><strong>${escapeHtml(p.name)}</strong>${p.brand ? `<span class="text-muted-xs"> &bull; ${escapeHtml(p.brand)}</span>` : ''}</td>
      <td><code>${escapeHtml(p.product_code)}</code></td>
      <td class="tabular-nums">${formatINR(p.offer_price)}</td>
      <td style="width:92px;"><input type="number" min="1" max="50" value="1" class="form-control bulk-pick-qty" data-id="${p.id}" style="width:74px;padding:0.25rem 0.4rem;" /></td>
      <td><button type="button" class="btn btn-primary btn-sm" onclick="addCatalogFromPicker(${p.id}, this)">+ Queue</button></td>
    </tr>
  `).join('') : '<tr><td colspan="5" style="text-align:center;color:var(--text-secondary);">No catalog products found.</td></tr>';
}

document.getElementById('bulkCatalogSearch')?.addEventListener('input', renderBulkCatalogPicker);

function addCatalogItemToBulkQueue(p, qty = 1) {
  while (state.bulkQueue.length < 4) {
    state.bulkQueue.push({ name: '', brand: '', model: '', mrp: '', store_price: '', offer_price: '', savings: 0, free_offer: '', warranty: '', qty: 1 });
  }
  const cleanQty = Math.max(1, parseInt(qty, 10) || 1);
  const existingIdx = state.bulkQueue.findIndex(q => q && q.id && q.id === p.id);
  if (existingIdx !== -1) {
    state.bulkQueue[existingIdx].qty = (parseInt(state.bulkQueue[existingIdx].qty, 10) || 1) + cleanQty;
  } else {
    state.bulkQueue.push({ ...p, qty: cleanQty });
  }
  renderBulkQueue();
  return true;
}

window.addCatalogFromPicker = function (id, btnEl) {
  const p = state.catalogCache.find(x => x.id === id);
  if (!p) return;
  const row = btnEl?.closest('tr');
  const qtyInput = row?.querySelector('.bulk-pick-qty');
  const qty = Math.max(1, parseInt(qtyInput?.value, 10) || 1);
  addCatalogItemToBulkQueue(p, qty);
  showToast(`Queued ${qty} × "${p.name}".`, 'success');
};

function renderBulkSheetPreview() {
  const wrap = document.getElementById('bulkSheetPreviewWrap');
  const grid = document.getElementById('bulkSheetPreviewGrid');
  const meta = document.getElementById('bulkPreviewMeta');
  if (!wrap || !grid || wrap.classList.contains('hidden')) return;

  const orient = document.getElementById('bulkOrientation')?.value || 'portrait-4-lg';
  const tags = getExpandedBulkTags();
  const isLandscape = orient.startsWith('landscape');
  const cols = isLandscape ? 4 : (orient.startsWith('portrait-4') ? 2 : 3);
  const rowsPerPage = orient.startsWith('portrait-4') ? 2 : (orient === 'landscape-4' ? 1 : (isLandscape ? 2 : 3));
  const perPage = cols * rowsPerPage;
  const pageCount = Math.max(1, Math.ceil(tags.length / perPage));
  if (meta) meta.textContent = `${tags.length} tag(s) across ${pageCount} A4 page(s) • ${cols}×${rowsPerPage} per page`;

  grid.style.gridTemplateColumns = `repeat(${cols}, minmax(135px, 165px))`;
  const opts = getBulkOverrideOptions();
  const slice = tags.slice(0, perPage);
  grid.innerHTML = slice.length
    ? slice.map(t => `<div class="bulk-preview-cell">${buildTagHtml(t, '', opts)}</div>`).join('')
    : '<div class="empty-state" style="grid-column:1/-1;">Add products or fill quick-entry slots to preview the A4 sheet.</div>';
}

document.getElementById('toggleBulkPreviewBtn')?.addEventListener('click', () => {
  const wrap = document.getElementById('bulkSheetPreviewWrap');
  if (!wrap) return;
  wrap.classList.toggle('hidden');
  renderBulkSheetPreview();
});
['bulkOrientation', 'bulkThemeSelect', 'bulkCutLines'].forEach(id => {
  document.getElementById(id)?.addEventListener('change', renderBulkSheetPreview);
});

function renderBulkQueue() {
  while (state.bulkQueue.length < 4) {
    state.bulkQueue.push({ name: '', brand: '', model: '', mrp: '', store_price: '', offer_price: '', savings: 0, free_offer: '', warranty: '', qty: 1 });
  }

  const slotsGrid = document.getElementById('fourTagSlotsGrid');
  slotsGrid.innerHTML = [0, 1, 2, 3].map(idx => {
    const p = state.bulkQueue[idx] || {};
    const mNum = Number(p.mrp) || 0;
    const oNum = Number(p.offer_price) || 0;
    const sav = mNum > 0 && oNum > 0 && mNum > oNum ? Number((mNum - oNum).toFixed(2)) : 0;
    const qty = Math.max(1, parseInt(p.qty, 10) || 1);
    return `
      <div class="tag-slot-card" data-slot="${idx}">
        <div class="tag-slot-header">
          <span>Custom Slot #${idx + 1}</span>
          <div style="display:flex;align-items:center;gap:0.45rem;">
            <span class="slot-savings" id="slotSavings-${idx}">Save: ${formatINR(sav)}</span>
            <label style="font-size:0.74rem;display:flex;align-items:center;gap:0.25rem;">
              Qty <input type="number" class="slot-qty" min="1" max="50" value="${qty}" style="width:52px;padding:0.2rem 0.35rem;" />
            </label>
          </div>
        </div>
        <div class="slot-grid-2">
          <input type="text" class="slot-brand" list="brandSuggestions" placeholder="Brand Name (e.g. Samsung, LG)" value="${escapeHtml(p.brand || '')}" />
          <input type="text" class="slot-name" placeholder="Model / Product Name *" value="${escapeHtml(p.name || '')}" />
        </div>
        <div class="slot-grid-2">
          <input type="text" class="slot-model" placeholder="Model Code (optional)" value="${escapeHtml(p.model || '')}" />
          <input type="text" class="slot-free" placeholder="Free Offer (e.g. 2 Pillows)" value="${escapeHtml(p.free_offer || '')}" />
        </div>
        <div class="slot-grid-3">
          <input type="number" class="slot-mrp" min="0" step="0.01" placeholder="M.R.P (₹)" value="${p.mrp !== '' && p.mrp !== undefined ? p.mrp : ''}" />
          <input type="number" class="slot-store" min="0" step="0.01" placeholder="Our Price (₹)" value="${p.store_price !== '' && p.store_price !== undefined ? p.store_price : ''}" />
          <input type="number" class="slot-offer" min="0" step="0.01" placeholder="Special Price (₹)" value="${p.offer_price !== '' && p.offer_price !== undefined ? p.offer_price : ''}" />
        </div>
        <input type="text" class="slot-warranty" placeholder="Key Features / Warranty (optional)" value="${escapeHtml(p.warranty || '')}" />
      </div>
    `;
  }).join('');

  slotsGrid.querySelectorAll('.tag-slot-card').forEach(card => {
    const idx = Number(card.dataset.slot);
    const syncSlot = () => {
      const mrp = Math.max(0, parseFloat(card.querySelector('.slot-mrp').value) || 0);
      const store = Math.max(0, parseFloat(card.querySelector('.slot-store').value) || 0);
      const offer = Math.max(0, parseFloat(card.querySelector('.slot-offer').value) || 0);
      const qty = Math.max(1, parseInt(card.querySelector('.slot-qty').value, 10) || 1);
      const savings = mrp > 0 && offer > 0 && mrp > offer ? Number((mrp - offer).toFixed(2)) : 0;
      state.bulkQueue[idx] = {
        ...state.bulkQueue[idx],
        name: card.querySelector('.slot-name').value.trim(),
        brand: card.querySelector('.slot-brand').value.trim(),
        model: card.querySelector('.slot-model').value.trim(),
        mrp: card.querySelector('.slot-mrp').value === '' ? '' : mrp,
        store_price: card.querySelector('.slot-store').value === '' ? '' : store,
        offer_price: card.querySelector('.slot-offer').value === '' ? '' : offer,
        savings,
        qty,
        free_offer: card.querySelector('.slot-free').value.trim(),
        warranty: card.querySelector('.slot-warranty').value.trim()
      };
      document.getElementById(`slotSavings-${idx}`).textContent = `Save: ${formatINR(savings)}`;
      updateSheetBadge();
    };
    card.querySelectorAll('input').forEach(inp => inp.addEventListener('input', syncSlot));
  });

  const extra = state.bulkQueue.slice(4).filter(p => p && p.name);
  const queueSec = document.getElementById('bulkQueueSection');
  const list = document.getElementById('bulkQueueList');
  if (extra.length) {
    queueSec?.classList.remove('hidden');
    document.getElementById('bulkQueueCount').textContent = extra.length;
    list.innerHTML = state.bulkQueue.map((p, realIdx) => {
      if (realIdx < 4 || !p || !p.name) return '';
      const qty = Math.max(1, parseInt(p.qty, 10) || 1);
      return `
        <tr>
          <td><strong>${escapeHtml(p.name)}</strong>${p.product_code ? `<div class="text-muted-xs">${escapeHtml(p.product_code)}</div>` : ''}</td>
          <td>${escapeHtml(p.brand || '—')}${p.model ? ` / ${escapeHtml(p.model)}` : ''}</td>
          <td class="tabular-nums">${p.mrp > 0 ? formatINR(p.mrp) : '—'} / <strong>${formatINR(p.offer_price)}</strong></td>
          <td style="width:90px;"><input type="number" min="1" max="100" value="${qty}" class="form-control" style="width:74px;padding:0.25rem 0.4rem;" onchange="updateBulkItemQty(${realIdx}, this.value)" /></td>
          <td><button type="button" class="btn btn-danger btn-sm" onclick="removeBulk(${realIdx})">Remove</button></td>
        </tr>
      `;
    }).join('');
  } else {
    queueSec?.classList.add('hidden');
    if (list) list.innerHTML = '';
  }
  updateSheetBadge();
}

window.updateBulkItemQty = function (idx, val) {
  if (!state.bulkQueue[idx]) return;
  const qty = parseInt(val, 10);
  if (!Number.isFinite(qty) || qty < 1) {
    showToast('Print quantity must be at least 1.', 'error');
    renderBulkQueue();
    return;
  }
  state.bulkQueue[idx].qty = qty;
  updateSheetBadge();
};

window.removeBulk = function (idx) {
  state.bulkQueue.splice(idx, 1);
  renderBulkQueue();
};

document.getElementById('clearBulkQueueBtn').addEventListener('click', () => {
  state.bulkQueue = [];
  renderBulkQueue();
});

document.getElementById('addCurrentToSheetBtn').addEventListener('click', () => {
  const v = getFormValues();
  if (!v.name) return showToast('Enter a Product Name first.', 'error');
  const emptyIdx = state.bulkQueue.findIndex((item, i) => i < 4 && (!item || !String(item.name || '').trim()));
  if (emptyIdx !== -1) state.bulkQueue[emptyIdx] = { ...v, qty: 1 };
  else state.bulkQueue.push({ ...v, qty: 1 });
  renderBulkQueue();
  showToast(`Added "${v.name}" to Bulk Sheet (${getReadyBulkItems().length} ready).`, 'success');
});

// =========================================================
// PRINTING & 300 DPI PDF ENGINE
// =========================================================
const SHOP_THEMES = {
  'shop-slip': {
    cssClass: '',
    primary: '#0F2942',
    accent: '#D97706',
    softBg: '#FFFBEB',
    softBorder: '#FDE68A',
    softText: '#92400E',
    footerBg: '#0F2942',
    footerLabel: '#FCD34D',
    footerPrice: '#FFFFFF',
    saveBg: '#FBBF24',
    saveText: '#0F2942'
  },
  'shop-slip-emerald': {
    cssClass: 'theme-emerald',
    primary: '#064E3B',
    accent: '#10B981',
    softBg: '#ECFDF5',
    softBorder: '#A7F3D0',
    softText: '#065F46',
    footerBg: '#064E3B',
    footerLabel: '#6EE7B7',
    footerPrice: '#FFFFFF',
    saveBg: '#34D399',
    saveText: '#064E3B'
  },
  'shop-slip-wine': {
    cssClass: 'theme-wine',
    primary: '#6D1B30',
    accent: '#D97706',
    softBg: '#FFF1F2',
    softBorder: '#FECDD3',
    softText: '#881337',
    footerBg: '#6D1B30',
    footerLabel: '#FDE68A',
    footerPrice: '#FFFFFF',
    saveBg: '#FDE68A',
    saveText: '#6D1B30'
  },
  'shop-slip-mono': {
    cssClass: 'theme-mono',
    primary: '#18181B',
    accent: '#3F3F46',
    softBg: '#F4F4F5',
    softBorder: '#D4D4D8',
    softText: '#18181B',
    footerBg: '#FFFFFF',
    footerLabel: '#52525B',
    footerPrice: '#18181B',
    saveBg: '#18181B',
    saveText: '#FFFFFF'
  }
};

function getBarcodePatternHtml(code) {
  const clean = String(code || '').trim();
  if (!clean) return '';
  const bars = [];
  for (let i = 0; i < Math.min(clean.length * 2, 16); i++) {
    const ch = clean.charCodeAt(i % clean.length);
    const w = (ch % 2 === 0 ? 1 : 2);
    bars.push(`<i style="width:${w}px;"></i>`);
  }
  return `<div class="slip-sku-row"><span class="slip-barcode-bars">${bars.join('')}</span><span class="slip-sku-text">${escapeHtml(clean)}</span></div>`;
}

function getTagRenderData(p, override = {}) {
  const tplKey = override.themeKey || (document.getElementById('templateSelect') && document.getElementById('templateSelect').value) || 'shop-slip';
  const theme = SHOP_THEMES[tplKey] || SHOP_THEMES['shop-slip'];
  const showLogo = override.showLogo !== undefined ? Boolean(override.showLogo) : (document.getElementById('editorShowLogo')?.checked ?? true);
  const showSku = override.showSku !== undefined ? Boolean(override.showSku) : Boolean(document.getElementById('editorShowSku')?.checked);
  const showMrp = override.showMrp !== undefined ? Boolean(override.showMrp) : (document.getElementById('editorShowMrp')?.checked ?? true);
  const showOurPrice = override.showOurPrice !== undefined ? Boolean(override.showOurPrice) : (document.getElementById('editorShowOurPrice')?.checked ?? true);
  const showFreeOffer = override.showFreeOffer !== undefined ? Boolean(override.showFreeOffer) : (document.getElementById('editorShowFreeOffer')?.checked ?? true);
  const showFeatures = override.showFeatures !== undefined ? Boolean(override.showFeatures) : (document.getElementById('editorShowFeatures')?.checked ?? true);
  const align = override.align || document.getElementById('editorAlign')?.value || 'center';
  const titlePt = override.titlePt || parseFloat(document.getElementById('editorFontSize')?.value) || 10.5;
  const customBadge = override.badgeText !== undefined ? String(override.badgeText).trim() : String(document.getElementById('editorBadgeText')?.value || '').trim();

  const brand = String(p.brand || '').trim();
  const rawName = String(p.name || '').trim();
  const rawModel = String(p.model || '').trim();
  const isPlaceholder = !rawName && !rawModel;
  const title = rawName || rawModel || 'Product / Model Name';
  const modelCode = rawName && rawModel ? rawModel : '';
  const skuCode = String(p.product_code || p.sku || '').trim();

  const mrp = Math.max(0, Number(p.mrp) || 0);
  const store = Math.max(0, Number(p.store_price) || 0);
  const offer = Math.max(0, Number(p.offer_price) || 0);
  const savings = (mrp > 0 && offer > 0 && mrp > offer)
    ? Number((mrp - offer).toFixed(2))
    : 0;
  const pctOff = (mrp > 0 && offer > 0 && mrp > offer) ? Math.round(((mrp - offer) / mrp) * 100) : 0;

  return {
    theme,
    themeKey: tplKey,
    showLogo,
    showSku,
    showMrp,
    showOurPrice,
    showFreeOffer,
    showFeatures,
    align,
    titlePt,
    brand,
    title,
    isPlaceholder,
    modelCode,
    skuCode,
    mrp,
    store,
    offer,
    savings,
    topBadge: customBadge || (pctOff > 0 ? `${pctOff}% OFF` : 'SPECIAL OFFER'),
    mrpText: mrp > 0 ? formatINR(mrp) : '—',
    ourText: store > 0 ? formatINR(store) : '—',
    specialText: offer > 0 ? `${formatINR(offer)}/-` : '—',
    freeOffer: showFreeOffer ? String(p.free_offer || '').trim() : '',
    features: showFeatures ? String(p.warranty || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean) : []
  };
}

function buildTagHtml(p, idAttr = '', override = {}) {
  const d = getTagRenderData(p, override);
  const idPart = idAttr ? `id="${idAttr}"` : '';
  const cls = ['price-tag', 'tpl-shop-card', d.theme.cssClass].filter(Boolean).join(' ');
  const isCompactSpecial = d.specialText.length >= 9;

  const hasMrp = d.showMrp && d.mrp > 0;
  const hasOur = d.showOurPrice && d.store > 0;
  const priceGridHtml = (hasMrp || hasOur) ? `
      <div class="slip-price-grid${hasMrp && hasOur ? '' : ' single-col'}">
        ${hasMrp ? `
          <div class="slip-price-cell">
            <span class="slip-micro-lbl">M.R.P.</span>
            <span class="slip-mrp-val has-strike">${escapeHtml(d.mrpText)}</span>
          </div>
        ` : ''}
        ${hasOur ? `
          <div class="slip-price-cell our">
            <span class="slip-micro-lbl">Our Price</span>
            <span class="slip-our-val">${escapeHtml(d.ourText)}</span>
          </div>
        ` : ''}
      </div>
  ` : '';

  return `
    <div ${idPart} class="${cls}">
      <div class="slip-top-bar"></div>
      <div class="slip-head">
        ${d.showLogo ? '<img src="/logo.png" alt="Store Logo" />' : '<span class="slip-head-label">SHOWROOM OFFER</span>'}
        <span class="slip-off-badge">${escapeHtml(d.topBadge)}</span>
      </div>

      <div class="slip-hero${d.align === 'left' ? ' align-left' : ''}">
        ${d.brand ? `<span class="slip-brand-badge">${escapeHtml(d.brand)}</span>` : ''}
        <div class="slip-title${d.isPlaceholder ? ' is-placeholder' : ''}" style="font-size:${d.titlePt}pt;">${escapeHtml(d.title)}</div>
        ${d.modelCode ? `<div class="slip-model-code">Model: ${escapeHtml(d.modelCode)}</div>` : ''}
        ${d.showSku && d.skuCode ? getBarcodePatternHtml(d.skuCode) : ''}
      </div>

      ${priceGridHtml}

      <div class="slip-body">
        ${d.freeOffer ? `<div class="slip-free-banner">&#9733; FREE OFFER: ${escapeHtml(d.freeOffer)}</div>` : ''}
        ${d.features.length ? `
          <div class="slip-feat-wrap">
            <span class="slip-feat-head">Key Features</span>
            <div class="slip-feat-list">
              ${d.features.slice(0, 4).map(line => `<div class="slip-feat-item">&bull; ${escapeHtml(line)}</div>`).join('')}
            </div>
          </div>
        ` : ''}
      </div>

      <div class="slip-footer">
        <div class="slip-special-left">
          <span class="slip-special-eyebrow">Special Price</span>
          <span class="slip-special-price${isCompactSpecial ? ' compact' : ''}">${d.offer > 0 ? escapeHtml(d.specialText) : '—'}</span>
        </div>
        ${d.savings > 0 ? `
          <div class="slip-save-badge">
            <small>SAVE</small>
            <span>${escapeHtml(formatINR(d.savings))}</span>
          </div>
        ` : ''}
      </div>
    </div>
  `;
}

async function printTags(products, mode = 'single', override = {}, batchItemsPayload = null) {
  const printArea = document.getElementById('printArea');
  const orient = document.getElementById('bulkOrientation').value || 'portrait-4-lg';
  const cut = document.getElementById('bulkCutLines').value || 'none';

  document.body.className = '';
  let styleEl = document.getElementById('dynamicPrintPageStyle');
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = 'dynamicPrintPageStyle';
    document.head.appendChild(styleEl);
  }

  if (mode === 'single') {
    document.body.classList.add('print-single');
    styleEl.textContent = '@page { size: 2.40in 3.34in; margin: 0; }';
    printArea.innerHTML = buildTagHtml(products[0], '', override);
  } else {
    const pageOrient = orient.startsWith('landscape') ? 'landscape' : 'portrait';
    const isFour = orient.startsWith('portrait-4') || orient === 'landscape-4';
    document.body.classList.add('print-a4', `orient-${orient}`, `cut-${cut}`);
    styleEl.textContent = `@page { size: A4 ${pageOrient}; margin: ${isFour ? '0' : '0.2in'}; }`;
    printArea.innerHTML = `<div class="print-a4-grid">${products.map(p => buildTagHtml(p, '', override)).join('')}</div>`;
  }

  const recordItems = batchItemsPayload || products.map(p => ({ ...p, qty: Math.max(1, Number(p.qty) || 1) }));
  await api('/api/batches', {
    method: 'POST',
    body: JSON.stringify({
      batch_name: recordItems.length === 1 && products.length === 1 ? products[0].name : `Bulk A4 (${products.length} tags)`,
      action_type: mode === 'single' ? 'Print Single Tag' : 'Bulk A4 Print',
      sheet_layout: mode === 'single' ? '2.40x3.34' : `A4-${orient}`,
      template_name: getActiveBatchTemplateName(override.themeKey),
      items: recordItems
    })
  });
  await (state.user && state.user.role === 'ADMIN' ? Promise.all([loadDashboard(), loadBatches()]) : loadBatches());
  window.print();
}

document.getElementById('printSingleBtn').addEventListener('click', () => {
  const v = getFormValues();
  if (!v.name) return showToast('Enter a Product Name first.', 'error');
  printTags([v], 'single');
});

document.getElementById('bulkPrintBtn').addEventListener('click', () => {
  const ready = getReadyBulkItems();
  const expanded = getExpandedBulkTags();
  if (!expanded.length) return showToast('Add at least one valid product and quantity.', 'error');
  printTags(expanded, 'a4', getBulkOverrideOptions(), ready);
});

async function renderTagToCanvas(p, resScale = 1, override = {}) {
  const d = getTagRenderData(p, override);
  const t = d.theme;
  const W = 720, H = 1002;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(W * resScale);
  canvas.height = Math.round(H * resScale);
  const ctx = canvas.getContext('2d');
  if (resScale !== 1) ctx.scale(resScale, resScale);

  // Card Surface + Rounded Clip + Top Accent Bar
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(4, 4, W - 8, H - 8, 28);
  ctx.clip();
  ctx.fillStyle = t.accent;
  ctx.fillRect(0, 0, W, 20);
  ctx.restore();

  ctx.strokeStyle = t.primary;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.roundRect(4, 4, W - 8, H - 8, 28);
  ctx.stroke();

  // Header Strip: Logo (optional) + % OFF Badge
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(6, 108);
  ctx.lineTo(W - 6, 108);
  ctx.stroke();

  if (d.showLogo) {
    await new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        const sc = Math.min(280 / img.width, 58 / img.height);
        const dw = img.width * sc, dh = img.height * sc;
        ctx.drawImage(img, 30, 22 + (82 - dh) / 2, dw, dh);
        resolve();
      };
      img.onerror = resolve;
      img.src = '/logo.png';
    });
  } else {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#64748B';
    ctx.font = '800 18px sans-serif';
    ctx.fillText('SHOWROOM OFFER', 32, 72);
  }

  ctx.font = '800 18px sans-serif';
  const badgeW = Math.min(230, ctx.measureText(d.topBadge).width + 36);
  const badgeX = W - 30 - badgeW;
  ctx.fillStyle = t.primary;
  ctx.beginPath();
  ctx.roundRect(badgeX, 43, badgeW, 42, 21);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.fillText(d.topBadge, badgeX + badgeW / 2, 70);

  // Brand & Model Hero
  const isLeft = d.align === 'left';
  const heroX = isLeft ? 32 : W / 2;
  let cy = 128;

  if (d.brand) {
    const brandText = d.brand.toUpperCase();
    ctx.font = '800 20px sans-serif';
    const bw = Math.min(W - 64, ctx.measureText(brandText).width + 36);
    const bx = isLeft ? 32 : (W - bw) / 2;
    ctx.fillStyle = t.softBg;
    ctx.strokeStyle = t.softBorder;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(bx, cy, bw, 38, 10);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = t.primary;
    ctx.textAlign = 'center';
    ctx.fillText(brandText, bx + bw / 2, cy + 26, bw - 16);
    cy += 64;
  } else {
    cy += 22;
  }

  const drawWrapped = (text, x, startY, maxW, lineH, maxLines) => {
    const words = String(text).split(/\s+/);
    const out = [];
    let line = '';
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width <= maxW) {
        line = test;
      } else {
        if (line) out.push(line);
        line = w;
      }
    }
    if (line) out.push(line);
    const clipped = out.slice(0, maxLines);
    if (out.length > maxLines && clipped.length) {
      let last = clipped[clipped.length - 1];
      while (last.length > 3 && ctx.measureText(`${last}...`).width > maxW) last = last.slice(0, -1);
      clipped[clipped.length - 1] = `${last}...`;
    }
    let y = startY;
    for (const ln of clipped) {
      ctx.fillText(ln, x, y);
      y += lineH;
    }
    return y;
  };

  const titlePx = Math.round(d.titlePt * 3.1);
  ctx.textAlign = isLeft ? 'left' : 'center';
  ctx.fillStyle = d.isPlaceholder ? '#94A3B8' : '#0F172A';
  ctx.font = `${d.isPlaceholder ? '600' : '800'} ${titlePx}px sans-serif`;
  cy = drawWrapped(d.title, heroX, cy + Math.round(titlePx * 0.45), W - 64, Math.round(titlePx * 1.24), 2);

  if (d.modelCode) {
    ctx.fillStyle = '#475569';
    ctx.font = '700 21px sans-serif';
    ctx.fillText(`Model: ${d.modelCode}`, heroX, cy + 4, W - 64);
    cy += 24;
  }

  if (d.showSku && d.skuCode) {
    const codeText = d.skuCode;
    const barCount = Math.min(codeText.length * 2, 16);
    const barsW = barCount * 6;
    ctx.font = '700 17px monospace';
    const txtW = ctx.measureText(codeText).width;
    const totalW = barsW + 14 + txtW;
    let bx = isLeft ? 32 : (W - totalW) / 2;
    ctx.fillStyle = '#1E293B';
    for (let i = 0; i < barCount; i++) {
      const ch = codeText.charCodeAt(i % codeText.length);
      const bw = ch % 2 === 0 ? 3 : 5;
      ctx.fillRect(bx, cy - 2, bw, 20);
      bx += bw + 3;
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = '#334155';
    ctx.fillText(codeText, bx + 6, cy + 14);
  }

  // M.R.P. & Our Price Split Card (respect display toggles and hide empty ₹0 fields)
  let bodyY = 354;
  const showMrpBox = d.showMrp && d.mrp > 0;
  const showOurBox = d.showOurPrice && d.store > 0;
  if (showMrpBox || showOurBox) {
    const boxTop = 354, boxH = 122;
    ctx.fillStyle = '#F8FAFC';
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(28, boxTop, W - 56, boxH, 18);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = 'center';
    if (showMrpBox && showOurBox) {
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(W / 2, boxTop + 18);
      ctx.lineTo(W / 2, boxTop + boxH - 18);
      ctx.stroke();

      const cx1 = 28 + (W - 56) * 0.25;
      const cx2 = 28 + (W - 56) * 0.75;
      ctx.fillStyle = '#64748B';
      ctx.font = '800 18px sans-serif';
      ctx.fillText('M.R.P.', cx1, boxTop + 42);
      ctx.font = '700 28px sans-serif';
      ctx.fillText(d.mrpText, cx1, boxTop + 90);
      const mw = ctx.measureText(d.mrpText).width;
      ctx.strokeStyle = t.accent;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(cx1 - mw / 2 - 6, boxTop + 80);
      ctx.lineTo(cx1 + mw / 2 + 6, boxTop + 80);
      ctx.stroke();

      ctx.fillStyle = t.primary;
      ctx.font = '800 18px sans-serif';
      ctx.fillText('OUR PRICE', cx2, boxTop + 42);
      ctx.fillStyle = '#0F172A';
      ctx.font = '900 31px sans-serif';
      ctx.fillText(d.ourText, cx2, boxTop + 92);
    } else if (showMrpBox) {
      ctx.fillStyle = '#64748B';
      ctx.font = '800 18px sans-serif';
      ctx.fillText('M.R.P.', W / 2, boxTop + 42);
      ctx.font = '700 28px sans-serif';
      ctx.fillText(d.mrpText, W / 2, boxTop + 90);
      const mw = ctx.measureText(d.mrpText).width;
      ctx.strokeStyle = t.accent;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(W / 2 - mw / 2 - 6, boxTop + 80);
      ctx.lineTo(W / 2 + mw / 2 + 6, boxTop + 80);
      ctx.stroke();
    } else {
      ctx.fillStyle = t.primary;
      ctx.font = '800 18px sans-serif';
      ctx.fillText('OUR PRICE', W / 2, boxTop + 42);
      ctx.fillStyle = '#0F172A';
      ctx.font = '900 31px sans-serif';
      ctx.fillText(d.ourText, W / 2, boxTop + 92);
    }
    bodyY = 496;
  }

  // Free Offer Banner + Key Features Card
  if (d.freeOffer) {
    ctx.fillStyle = t.softBg;
    ctx.strokeStyle = t.softBorder;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(28, bodyY, W - 56, 56, 14);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = t.softText;
    ctx.font = '800 21px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`★ FREE OFFER: ${d.freeOffer}`, W / 2, bodyY + 36, W - 88);
    bodyY += 74;
  }

  if (d.features.length) {
    const feats = d.features.slice(0, 4);
    const featH = Math.min(784 - bodyY, 54 + feats.length * 36);
    if (featH >= 72) {
      ctx.fillStyle = '#F8FAFC';
      ctx.beginPath();
      ctx.roundRect(28, bodyY, W - 56, featH, 12);
      ctx.fill();
      ctx.fillStyle = t.accent;
      ctx.beginPath();
      ctx.roundRect(28, bodyY, 8, featH, [12, 0, 0, 12]);
      ctx.fill();

      ctx.textAlign = 'left';
      ctx.fillStyle = '#64748B';
      ctx.font = '800 17px sans-serif';
      ctx.fillText('KEY FEATURES', 50, bodyY + 30);

      ctx.fillStyle = '#1E293B';
      ctx.font = '600 21px sans-serif';
      let fy = bodyY + 62;
      for (const item of feats) {
        if (fy > bodyY + featH - 10) break;
        ctx.fillText(`• ${item}`, 50, fy, W - 100);
        fy += 34;
      }
    }
  }

  // Bottom Special Price Showcase Banner
  const footTop = 804, footH = 166;
  ctx.fillStyle = t.footerBg;
  ctx.strokeStyle = t.primary;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(26, footTop, W - 52, footH, 22);
  ctx.fill();
  ctx.stroke();

  let saveBoxW = 0;
  if (d.savings > 0) {
    const saveAmt = formatINR(d.savings);
    ctx.font = '900 25px sans-serif';
    saveBoxW = Math.max(138, Math.min(220, ctx.measureText(saveAmt).width + 38));
    const sbx = W - 50 - saveBoxW;
    ctx.fillStyle = t.saveBg;
    ctx.beginPath();
    ctx.roundRect(sbx, footTop + 31, saveBoxW, 104, 16);
    ctx.fill();
    ctx.textAlign = 'center';
    ctx.fillStyle = t.saveText;
    ctx.font = '800 16px sans-serif';
    ctx.fillText('SAVE', sbx + saveBoxW / 2, footTop + 66);
    ctx.font = '900 24px sans-serif';
    ctx.fillText(saveAmt, sbx + saveBoxW / 2, footTop + 106, saveBoxW - 18);
  }

  ctx.textAlign = 'left';
  ctx.fillStyle = t.footerLabel;
  ctx.font = '800 18px sans-serif';
  ctx.fillText('SPECIAL PRICE', 54, footTop + 48);

  const maxPriceW = (d.savings > 0 ? (W - 50 - saveBoxW - 24) : (W - 54)) - 54;
  let spPx = 50;
  ctx.font = `900 ${spPx}px sans-serif`;
  while (ctx.measureText(d.specialText).width > maxPriceW && spPx > 28) {
    spPx -= 2;
    ctx.font = `900 ${spPx}px sans-serif`;
  }
  ctx.fillStyle = t.footerPrice;
  ctx.fillText(d.specialText, 54, footTop + 122);

  return canvas;
}

function buildPdfFromJpegs(pages) {
  const objects = [];
  const addObj = (c) => { objects.push(c); return objects.length; };
  const catalogId = addObj('');
  const pagesId = addObj('');
  const pageIds = [];

  for (const page of pages) {
    const xObjs = [];
    let stream = '';
    page.images.forEach((img, idx) => {
      const name = `/Im${idx + 1}`;
      const imgId = addObj({
        header: `<< /Type /XObject /Subtype /Image /Width ${img.wPx} /Height ${img.hPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.dataBytes.length} >>\nstream\n`,
        bytes: img.dataBytes,
        footer: '\nendstream'
      });
      xObjs.push(`${name} ${imgId} 0 R`);
      stream += `q\n${img.wPt.toFixed(2)} 0 0 ${img.hPt.toFixed(2)} ${img.xPt.toFixed(2)} ${img.yPt.toFixed(2)} cm\n${name} Do\nQ\n`;
    });
    const contentId = addObj(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
    const pageId = addObj(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${page.widthPt.toFixed(2)} ${page.heightPt.toFixed(2)}] /Resources << /XObject << ${xObjs.join(' ')} >> >> /Contents ${contentId} 0 R >>`);
    pageIds.push(`${pageId} 0 R`);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.join(' ')}] /Count ${pageIds.length} >>`;

  const enc = new TextEncoder();
  const chunks = [enc.encode('%PDF-1.4\n')];
  const offsets = [0];
  let off = chunks[0].length;

  objects.forEach((obj, i) => {
    offsets.push(off);
    const p = enc.encode(`${i + 1} 0 obj\n`), s = enc.encode('\nendobj\n');
    chunks.push(p); off += p.length;
    if (typeof obj === 'string') {
      const b = enc.encode(obj); chunks.push(b); off += b.length;
    } else {
      const h = enc.encode(obj.header), f = enc.encode(obj.footer);
      chunks.push(h, obj.bytes, f); off += h.length + obj.bytes.length + f.length;
    }
    chunks.push(s); off += s.length;
  });

  const xrefOff = off;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOff}\n%%EOF`;
  chunks.push(enc.encode(xref));
  return new Blob(chunks, { type: 'application/pdf' });
}

async function downloadTagsPdf(products, mode = 'single', override = {}, batchItemsPayload = null, { logBatch = true } = {}) {
  const TW = 2.40 * 72, TH = 3.34 * 72;
  const pages = [];

  if (mode === 'single') {
    const c = await renderTagToCanvas(products[0], 1, override);
    const b = new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/jpeg', 0.95))).arrayBuffer());
    pages.push({ widthPt: TW, heightPt: TH, images: [{ dataBytes: b, wPx: c.width, hPx: c.height, xPt: 0, yPt: 0, wPt: TW, hPt: TH }] });
  } else {
    const orient = document.getElementById('bulkOrientation').value || 'portrait-4-lg';
    const isLandscape = orient.startsWith('landscape');
    const A4W = isLandscape ? 841.89 : 595.28;
    const A4H = isLandscape ? 595.28 : 841.89;
    const isFour = orient.startsWith('portrait-4') || orient === 'landscape-4';
    const cols = isLandscape ? 4 : (orient.startsWith('portrait-4') ? 2 : 3);
    const rowsPerPage = orient.startsWith('portrait-4') ? 2 : (orient === 'landscape-4' ? 1 : (isLandscape ? 2 : 3));
    const perPage = cols * rowsPerPage;
    const tagScale = orient === 'portrait-4-lg' ? 1.56 : (orient === 'landscape-4' ? 1.14 : 1);
    const drawW = TW * tagScale;
    const drawH = TH * tagScale;

    for (let i = 0; i < products.length; i += perPage) {
      const slice = products.slice(i, i + perPage);
      const images = [];
      for (let j = 0; j < slice.length; j++) {
        const col = j % cols, row = Math.floor(j / cols);
        const c = await renderTagToCanvas(slice[j], tagScale, override);
        const b = new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/jpeg', 0.95))).arrayBuffer());
        let xPt, yPt;
        if (isFour) {
          const cellW = A4W / cols;
          const cellH = A4H / rowsPerPage;
          xPt = col * cellW + (cellW - drawW) / 2;
          yPt = A4H - ((row + 1) * cellH) + (cellH - drawH) / 2;
        } else {
          const gap = 12;
          const mx = (A4W - (cols * drawW + (cols - 1) * gap)) / 2;
          xPt = mx + col * (drawW + gap);
          yPt = A4H - 28 - (row + 1) * drawH - row * gap;
        }
        images.push({
          dataBytes: b, wPx: c.width, hPx: c.height,
          xPt, yPt, wPt: drawW, hPt: drawH
        });
      }
      pages.push({ widthPt: A4W, heightPt: A4H, images });
    }
  }

  const blob = buildPdfFromJpegs(pages);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = mode === 'single' ? `${(products[0].name || 'price-tag').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.pdf` : 'universal-electronics-bulk-a4.pdf';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  if (logBatch) {
    const orientVal = mode === 'single' ? '2.40x3.34' : `A4-${document.getElementById('bulkOrientation').value || 'portrait-4-lg'}`;
    const recordItems = batchItemsPayload || products.map(p => ({ ...p, qty: Math.max(1, Number(p.qty) || 1) }));
    await api('/api/batches', {
      method: 'POST',
      body: JSON.stringify({
        batch_name: recordItems.length === 1 && products.length === 1 ? products[0].name : `Bulk PDF (${products.length} tags)`,
        action_type: mode === 'single' ? 'PDF Download' : 'Bulk A4 PDF',
        sheet_layout: orientVal,
        template_name: getActiveBatchTemplateName(override.themeKey),
        items: recordItems
      })
    });
    await (state.user && state.user.role === 'ADMIN' ? Promise.all([loadDashboard(), loadBatches()]) : loadBatches());
  }
  showToast('PDF downloaded!', 'success');
}

document.getElementById('downloadPdfBtn').addEventListener('click', () => {
  const v = getFormValues();
  if (!v.name) return showToast('Enter a Product Name first.', 'error');
  downloadTagsPdf([v], 'single');
});

document.getElementById('bulkPdfBtn').addEventListener('click', () => {
  const ready = getReadyBulkItems();
  const expanded = getExpandedBulkTags();
  if (!expanded.length) return showToast('Add at least one valid product and quantity.', 'error');
  downloadTagsPdf(expanded, 'a4', getBulkOverrideOptions(), ready);
});

// =========================================================
// PRINT HISTORY, CSV IMPORT/EXPORT, USERS, SETTINGS, BACKUP & AUDIT
// =========================================================
function parseCsvRow(line) {
  const cells = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

async function loadBatches(resetPage = true) {
  if (resetPage) state.historyPage = 1;
  const q = document.getElementById('historySearchInput')?.value.trim() || '';
  const action = document.getElementById('historyActionFilter')?.value || '';
  const layout = document.getElementById('historyLayoutFilter')?.value || '';
  const params = new URLSearchParams({
    paginate: '1',
    include_legacy: '1',
    page: String(state.historyPage),
    pageSize: String(state.historyPageSize)
  });
  if (q) params.set('q', q);
  if (action) params.set('action', action);
  if (layout) params.set('layout', layout);

  const data = await api(`/api/batches?${params.toString()}`);
  const batches = Array.isArray(data.items) ? data.items : (Array.isArray(data) ? data : (data.batches || []));
  const legacy = (state.historyPage === 1 && Array.isArray(data.legacy)) ? data.legacy : [];
  state.batches = [...batches, ...legacy];
  const totalBatches = Number(data.total ?? batches.length);

  const tbody = document.getElementById('historyTableBody');
  tbody.innerHTML = state.batches.length
    ? state.batches.map(b => {
      const batchCode = b.is_legacy ? 'LEGACY' : `#PB-${String(b.id).padStart(4, '0')}`;
      return `
      <tr>
        <td><code>${escapeHtml(batchCode)}</code></td>
        <td>${escapeHtml(b.created_at)}</td>
        <td><strong>${escapeHtml(b.batch_name)}</strong><div class="text-muted-xs">${escapeHtml(b.action_type)} &bull; ${escapeHtml(b.sheet_layout)}</div></td>
        <td class="tabular-nums">${b.item_count ?? 1}</td>
        <td class="tabular-nums"><strong>${b.total_tags}</strong></td>
        <td>${escapeHtml(b.template_name || 'Standard')}</td>
        <td>${escapeHtml(b.created_by)}</td>
        <td><span class="badge-pill badge-ok">${escapeHtml(b.status || 'Completed')}</span></td>
        <td>
          ${b.is_legacy
            ? '<span class="badge-pill badge-muted">Legacy Record</span>'
            : `<div class="table-actions">
                <button class="btn btn-secondary btn-sm" onclick="viewBatchDetails(${b.id})">View</button>
                <button class="btn btn-outline btn-sm" onclick="reprintBatch(${b.id})">Reprint</button>
                <button class="btn btn-primary btn-sm" onclick="downloadBatchPdf(${b.id})">PDF</button>
              </div>`}
        </td>
      </tr>`;
    }).join('')
    : '<tr><td colspan="9"><div class="empty-state">No print batches match your filters.</div></td></tr>';

  const totalPages = Math.max(1, Math.ceil(totalBatches / state.historyPageSize));
  const infoEl = document.getElementById('historyPaginationInfo');
  if (infoEl) infoEl.textContent = `Page ${state.historyPage} of ${totalPages} (${totalBatches} batch records)`;
  const prevEl = document.getElementById('historyPrevBtn');
  const nextEl = document.getElementById('historyNextBtn');
  if (prevEl) prevEl.disabled = state.historyPage <= 1;
  if (nextEl) nextEl.disabled = state.historyPage >= totalPages;
}

['historySearchInput', 'historyActionFilter', 'historyLayoutFilter'].forEach(id => {
  document.getElementById(id)?.addEventListener(id === 'historySearchInput' ? 'input' : 'change', () => loadBatches(true));
});
document.getElementById('historyRefreshBtn')?.addEventListener('click', () => loadBatches(false));
document.getElementById('historyPrevBtn')?.addEventListener('click', () => { if (state.historyPage > 1) { state.historyPage--; loadBatches(false); } });
document.getElementById('historyNextBtn')?.addEventListener('click', () => { state.historyPage++; loadBatches(false); });

window.viewBatchDetails = async function (batchId) {
  const data = await api(`/api/batches/${batchId}?detail=1`);
  const b = data.batch || {};
  const items = data.items || [];
  openDetailModal(`Print Batch #PB-${String(batchId).padStart(4, '0')} – ${b.batch_name || 'Details'}`, `
    <p class="muted" style="margin-bottom:0.85rem;">
      Action: <strong>${escapeHtml(b.action_type || '')}</strong> &bull;
      Layout: <strong>${escapeHtml(b.sheet_layout || '')}</strong> &bull;
      Template: <strong>${escapeHtml(b.template_name || 'Standard')}</strong> &bull;
      By: <strong>${escapeHtml(b.created_by || '')}</strong> &bull;
      ${escapeHtml(b.created_at || '')}
    </p>
    <div class="table-responsive">
      <table class="product-table">
        <thead><tr><th>Product</th><th>Brand / Model</th><th>Qty</th><th>MRP</th><th>Our Price</th><th>Selling Price</th><th>Savings</th></tr></thead>
        <tbody>
          ${items.map(i => `<tr>
            <td><strong>${escapeHtml(i.product_name)}</strong>${i.product_code ? `<div class="text-muted-xs">${escapeHtml(i.product_code)}</div>` : ''}</td>
            <td>${escapeHtml(i.brand || '—')}${i.model ? ` / ${escapeHtml(i.model)}` : ''}</td>
            <td class="tabular-nums">${i.qty || 1}</td>
            <td class="tabular-nums">${formatINR(i.mrp)}</td>
            <td class="tabular-nums">${formatINR(i.store_price)}</td>
            <td class="tabular-nums"><strong>${formatINR(i.offer_price)}</strong></td>
            <td class="tabular-nums">${formatINR(i.savings)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <div class="modal-footer">
      <button type="button" class="btn btn-outline btn-sm" onclick="closeDetailModal();reprintBatch(${batchId});">Reprint Batch</button>
      <button type="button" class="btn btn-primary btn-sm" onclick="closeDetailModal();downloadBatchPdf(${batchId});">Download PDF</button>
    </div>
  `);
};

function expandBatchItems(items) {
  const expanded = [];
  for (const i of items) {
    const qty = Math.max(1, Number(i.qty || 1));
    const item = {
      id: i.product_id,
      product_code: i.product_code || '',
      name: i.product_name,
      brand: i.brand || '',
      model: i.model || '',
      free_offer: i.free_offer || '',
      warranty: i.warranty || '',
      mrp: i.mrp,
      store_price: i.store_price,
      offer_price: i.offer_price,
      savings: i.savings,
      qty: 1
    };
    for (let k = 0; k < qty; k++) expanded.push(item);
  }
  return expanded;
}

window.reprintBatch = async function (batchId) {
  const items = await api(`/api/batches/${batchId}`);
  const expanded = expandBatchItems(items);
  if (!expanded.length) return showToast('No tags found in batch.', 'error');
  printTags(expanded, expanded.length === 1 ? 'single' : 'a4');
};

window.downloadBatchPdf = async function (batchId) {
  const items = await api(`/api/batches/${batchId}`);
  const expanded = expandBatchItems(items);
  if (!expanded.length) return showToast('No tags found in batch.', 'error');
  await downloadTagsPdf(expanded, expanded.length === 1 ? 'single' : 'a4', {}, null, { logBatch: false });
};

document.getElementById('csvImportInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const lines = reader.result.split(/\r?\n/).filter(Boolean);
    if (!lines.length) return;
    const headers = parseCsvRow(lines[0]).map(h => h.toLowerCase());
    const colIdx = (aliases) => {
      for (const a of aliases) {
        const idx = headers.indexOf(a);
        if (idx !== -1) return idx;
      }
      return -1;
    };
    const iCode = colIdx(['product_code', 'sku']);
    const iName = colIdx(['name', 'product_name']);
    const iBrand = colIdx(['brand']);
    const iModel = colIdx(['model']);
    const iCat = colIdx(['category']);
    const iMrp = colIdx(['mrp']);
    const iStore = colIdx(['store_price']);
    const iOffer = colIdx(['offer_price', 'special_price']);
    const iStock = colIdx(['stock_qty', 'stock']);
    const iReorder = colIdx(['reorder_level']);
    const iFree = colIdx(['free_offer']);
    const iWar = colIdx(['warranty', 'key_features']);

    const items = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvRow(lines[i]);
      const name = iName !== -1 ? (cols[iName] || '') : (cols[0] || '');
      if (!name) continue;
      items.push({
        product_code: iCode !== -1 ? (cols[iCode] || '') : '',
        name,
        brand: iBrand !== -1 ? (cols[iBrand] || '') : (cols[1] || ''),
        model: iModel !== -1 ? (cols[iModel] || '') : (cols[2] || ''),
        category: iCat !== -1 ? (cols[iCat] || '') : '',
        mrp: Number(iMrp !== -1 ? cols[iMrp] : cols[3]) || 0,
        store_price: Number(iStore !== -1 ? cols[iStore] : cols[4]) || 0,
        offer_price: Number(iOffer !== -1 ? cols[iOffer] : cols[5]) || 0,
        stock_qty: iStock !== -1 ? (Number(cols[iStock]) || 0) : 0,
        reorder_level: iReorder !== -1 ? (Number(cols[iReorder]) || 2) : 2,
        free_offer: iFree !== -1 ? (cols[iFree] || '') : '',
        warranty: iWar !== -1 ? (cols[iWar] || '') : (cols[6] || '')
      });
    }
    state.csvPendingItems = items;
    document.getElementById('csvPreviewSummary').textContent = `Ready to import ${items.length} product(s).`;
    document.getElementById('csvPreviewBox').classList.remove('hidden');
  };
  reader.readAsText(file);
});

document.getElementById('confirmCsvImportBtn').addEventListener('click', async () => {
  if (!state.csvPendingItems.length) return;
  const res = await api('/api/products/bulk-import', {
    method: 'POST',
    body: JSON.stringify({ items: state.csvPendingItems })
  });
  showToast(`Imported ${res.imported} product(s)${res.skipped ? ` (${res.skipped} skipped)` : ''}.`, 'success');
  document.getElementById('csvPreviewBox').classList.add('hidden');
  document.getElementById('csvImportInput').value = '';
  await Promise.all([loadProducts(true), loadInventory(true), loadCatalogOptions(), loadDashboard()]);
});

document.getElementById('exportCsvBtn').addEventListener('click', async () => {
  const allProducts = await api('/api/products?status=all');
  const header = 'product_code,name,brand,model,category,mrp,store_price,offer_price,stock_qty,free_offer,warranty,active\n';
  const rows = allProducts.map(p =>
    [p.product_code, p.name, p.brand, p.model, p.category || '', p.mrp, p.store_price, p.offer_price, p.stock_qty ?? 0, p.free_offer || '', p.warranty || '', p.active ?? 1]
      .map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')
  ).join('\n');
  const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = 'universal-electronics-products.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

document.getElementById('exportJsonBtn').addEventListener('click', async () => {
  const allProducts = await api('/api/products?status=all');
  const blob = new Blob([JSON.stringify(allProducts, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = 'universal-electronics-products.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

async function loadUsers() {
  const users = await api('/api/users');
  document.getElementById('usersTableBody').innerHTML = users.map(u => `
    <tr>
      <td>${escapeHtml(u.username)}</td>
      <td>${escapeHtml(u.full_name)}</td>
      <td><strong>${escapeHtml(u.role)}</strong></td>
      <td>${u.active ? '<span class="badge-pill badge-ok">Active</span>' : '<span class="badge-pill badge-muted">Inactive</span>'}</td>
      <td>
        <div class="table-actions">
          <button class="btn btn-outline btn-sm" onclick="toggleUserActive(${u.id}, ${u.active ? 'false' : 'true'})">${u.active ? 'Deactivate' : 'Activate'}</button>
          <button class="btn btn-secondary btn-sm" onclick="resetUserPassword(${u.id}, '${escapeHtml(u.username)}')">Reset PW</button>
        </div>
      </td>
    </tr>
  `).join('');
}

window.toggleUserActive = async function (id, makeActive) {
  if (!confirm(`${makeActive ? 'Activate' : 'Deactivate'} this user account?`)) return;
  try {
    await api(`/api/users/${id}`, { method: 'PUT', body: JSON.stringify({ active: makeActive }) });
    showToast(makeActive ? 'User activated.' : 'User deactivated.');
    loadUsers();
    loadAuditLogs();
  } catch (err) {
    showToast(err.message);
  }
};

window.resetUserPassword = function (id, username) {
  openDetailModal(`Reset Password – ${username}`, `
    <form id="resetPwForm" class="form-grid">
      <div class="form-group full-width">
        <label for="resetPwInput">New Password (min 8 characters)</label>
        <input type="password" id="resetPwInput" minlength="8" required />
      </div>
      <div class="form-group full-width">
        <button type="submit" class="btn btn-primary">Update Password</button>
      </div>
    </form>
  `);
  document.getElementById('resetPwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/api/users/${id}/password`, {
        method: 'PUT',
        body: JSON.stringify({ password: document.getElementById('resetPwInput').value })
      });
      closeDetailModal();
      showToast(`Password updated for ${username}.`);
      loadAuditLogs();
    } catch (err) {
      showToast(err.message);
    }
  });
};

document.getElementById('addUserForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/users', {
      method: 'POST',
      body: JSON.stringify({
        username: document.getElementById('newUsername').value,
        full_name: document.getElementById('newFullName').value,
        role: document.getElementById('newUserRole').value,
        password: document.getElementById('newUserPassword').value
      })
    });
    e.target.reset();
    showToast('User created.');
    loadUsers();
    loadAuditLogs();
  } catch (err) {
    showToast(err.message);
  }
});

async function loadSettings() {
  state.settings = await api('/api/settings');
  document.getElementById('settingShopName').value = state.settings.shop_name || '';
  document.getElementById('settingDefaultWarranty').value = state.settings.default_warranty || '';
  document.getElementById('settingStoreGteOffer').value = state.settings.require_store_gte_offer || 'true';
  const info = document.getElementById('securityPersistenceInfo');
  if (info) {
    const rt = await api('/api/runtime-config');
    info.textContent = `${rt.persistence_mode} • Env Secret: ${rt.env_secret_configured ? 'Configured' : 'Runtime File'}`;
  }
}

document.getElementById('settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  await api('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({
      shop_name: document.getElementById('settingShopName').value,
      default_warranty: document.getElementById('settingDefaultWarranty').value,
      require_store_gte_offer: document.getElementById('settingStoreGteOffer').value
    })
  });
  showToast('Settings saved.');
  loadSettings();
  loadAuditLogs();
});

async function loadAuditLogs() {
  const tbody = document.getElementById('auditLogsTableBody');
  if (!tbody) return;
  const rows = await api('/api/audit-logs?limit=50');
  tbody.innerHTML = rows.length
    ? rows.map(r => `<tr>
        <td>${escapeHtml(r.created_at)}</td>
        <td><strong>${escapeHtml(r.actor)}</strong></td>
        <td>${escapeHtml(r.role)}</td>
        <td><code>${escapeHtml(r.action)}</code></td>
        <td>${escapeHtml(r.entity_type)}${r.entity_id ? ` #${escapeHtml(r.entity_id)}` : ''}</td>
        <td style="font-size:0.75rem;color:#4B5563;">${escapeHtml(r.details_json)}</td>
      </tr>`).join('')
    : '<tr><td colspan="6" style="text-align:center;color:#6B7280;">No audit activity yet.</td></tr>';
}

document.getElementById('refreshAuditBtn').addEventListener('click', loadAuditLogs);

document.getElementById('downloadBackupBtn').addEventListener('click', async () => {
  const snap = await api('/api/backup');
  const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = `uef-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('Full database backup downloaded.');
  loadAuditLogs();
});

document.getElementById('restoreBackupInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const parsed = JSON.parse(reader.result);
      if (!confirm(`Restore backup containing ${parsed.products?.length || 0} products and ${parsed.invoices?.length || 0} invoices?`)) return;
      const res = await api('/api/backup/restore', { method: 'POST', body: JSON.stringify(parsed) });
      showToast(`Restored ${res.restoredProducts} product(s), ${res.restoredInvoices} invoice(s).`);
      await Promise.all([loadDashboard(), loadProducts(true), loadAuditLogs()]);
    } catch (err) {
      showToast(err.message);
    } finally {
      e.target.value = '';
    }
  };
  reader.readAsText(file);
});

// Boot
(async function init() {
  updateLivePreview();
  renderBulkQueue();
  if (state.token) {
    try {
      const res = await api('/api/auth/me');
      state.user = res.user;
      await enterApp();
    } catch {
      logout();
    }
  }
})();
