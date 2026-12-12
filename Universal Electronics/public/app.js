// Universal Electronics & Furnitures – Retail Management & Price Tag Studio
const state = {
  token: localStorage.getItem('ue_token') || null,
  user: null,
  products: [],
  filteredProducts: [],
  selectedIds: new Set(),
  bulkQueue: [],
  templates: [],
  batches: [],
  settings: {},
  currentPage: 1,
  pageSize: 10,
  csvPendingItems: []
};

const PAGE_TITLES = {
  dashboard: 'Dashboard',
  products: 'Product Management',
  generator: 'Price Tag Studio & Live Editor',
  templates: 'Template Management',
  bulk: 'Bulk Printing Studio',
  history: 'Print History',
  'import-export': 'Import / Export',
  users: 'User Management',
  settings: 'Application Settings'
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

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add('hidden'), 3000);
}

// =========================================================
// AUTHENTICATION & NAVIGATION
// =========================================================
let selectedLoginRole = 'ADMIN';

document.querySelectorAll('.role-card').forEach(card => {
  card.addEventListener('click', () => {
    selectedLoginRole = card.dataset.role;
    document.getElementById('selectedRoleLabel').textContent = `${selectedLoginRole} LOGIN`;
    document.getElementById('loginUsername').value = selectedLoginRole === 'ADMIN' ? 'admin' : 'staff';
    document.getElementById('loginPassword').value = selectedLoginRole === 'ADMIN' ? 'admin123' : 'staff123';
    document.getElementById('roleSelectStep').classList.add('hidden');
    document.getElementById('loginForm').classList.remove('hidden');
    document.getElementById('loginError').classList.add('hidden');
  });
});

document.getElementById('backToRolesBtn').addEventListener('click', () => {
  document.getElementById('loginForm').classList.add('hidden');
  document.getElementById('roleSelectStep').classList.remove('hidden');
});

document.getElementById('forgotPasswordBtn').addEventListener('click', () => {
  alert('Please contact your Store Administrator to reset your password.');
});

document.getElementById('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('loginError');
  errEl.classList.add('hidden');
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
    enterApp();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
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
}

document.getElementById('logoutBtn').addEventListener('click', logout);

async function enterApp() {
  document.getElementById('loginView').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
  document.getElementById('currentUserName').textContent = state.user.full_name;
  document.getElementById('currentUserRole').textContent = state.user.role;

  document.querySelectorAll('.admin-only').forEach(el => {
    el.classList.toggle('hidden', state.user.role !== 'ADMIN');
  });

  await loadSettings();
  if (state.user.role === 'ADMIN') {
    await Promise.all([loadDashboard(), loadProducts(), loadTemplates(), loadBatches(), loadUsers()]);
    switchPage('dashboard');
  } else {
    await Promise.all([loadTemplates(), loadBatches()]);
    switchPage('generator');
  }
}

const STAFF_ALLOWED_PAGES = new Set(['generator', 'templates', 'bulk', 'history']);

function switchPage(page) {
  if (state.user && state.user.role !== 'ADMIN' && !STAFF_ALLOWED_PAGES.has(page)) {
    showToast('Access denied: Admin permission required.');
    page = 'generator';
  }
  document.querySelectorAll('.side-btn').forEach(b => b.classList.toggle('active', b.dataset.page === page));
  document.querySelectorAll('.page-panel').forEach(p => p.classList.toggle('active', p.id === `page-${page}`));
  document.getElementById('pageTitle').textContent = PAGE_TITLES[page] || 'Price Tag Generator';
  document.getElementById('sidebar').classList.remove('mobile-open');
}

document.querySelectorAll('.side-btn').forEach(b => b.addEventListener('click', () => switchPage(b.dataset.page)));
document.querySelectorAll('[data-goto]').forEach(b => b.addEventListener('click', () => switchPage(b.dataset.goto)));
document.getElementById('sidebarToggle').addEventListener('click', () => document.getElementById('sidebar').classList.toggle('collapsed'));
document.getElementById('mobileMenuBtn').addEventListener('click', () => document.getElementById('sidebar').classList.toggle('mobile-open'));

// =========================================================
// DASHBOARD & CHART
// =========================================================
async function loadDashboard() {
  const s = await api('/api/stats');
  document.getElementById('statTotalProducts').textContent = s.totalProducts;
  document.getElementById('statTotalGenerated').textContent = s.totalGenerated;
  document.getElementById('statTotalPrinted').textContent = s.totalPrinted;
  document.getElementById('statUpdatedProducts').textContent = s.updatedProducts;

  const recentEl = document.getElementById('recentProductsList');
  recentEl.innerHTML = s.recentProducts.length
    ? s.recentProducts.map(p => `
      <div class="recent-item">
        <div>
          <div class="recent-item-title">${escapeHtml(p.name)}</div>
          <div class="recent-item-sub">${escapeHtml(p.product_code)} &bull; ${escapeHtml(p.brand || 'No Brand')}</div>
        </div>
        <div class="recent-item-price">${formatINR(p.offer_price)}</div>
      </div>`).join('')
    : '<p class="muted">No products added yet.</p>';

  const batchesEl = document.getElementById('recentBatchesList');
  batchesEl.innerHTML = s.recentBatches.length
    ? s.recentBatches.map(b => `
      <div class="recent-item">
        <div>
          <div class="recent-item-title">${escapeHtml(b.batch_name)}</div>
          <div class="recent-item-sub">${escapeHtml(b.action_type)} &bull; ${escapeHtml(b.created_at)}</div>
        </div>
        <div class="recent-item-price">${b.total_tags} tag(s)</div>
      </div>`).join('')
    : '<p class="muted">No print batches yet.</p>';

  drawBrandChart(s.brandBreakdown || []);
}

function drawBrandChart(items) {
  const canvas = document.getElementById('brandChartCanvas');
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (!items.length) {
    ctx.fillStyle = '#6B7280';
    ctx.font = '14px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Add products to see brand analytics', canvas.width / 2, canvas.height / 2);
    return;
  }

  const maxVal = Math.max(...items.map(i => i.count), 1);
  const barW = Math.min(54, (canvas.width - 60) / items.length - 16);
  const baseLine = canvas.height - 36;
  const maxH = canvas.height - 64;

  items.forEach((item, idx) => {
    const x = 36 + idx * (barW + 20);
    const h = (item.count / maxVal) * maxH;
    const y = baseLine - h;

    ctx.fillStyle = idx % 2 === 0 ? '#E30613' : '#171717';
    ctx.beginPath();
    ctx.roundRect(x, y, barW, h, [6, 6, 0, 0]);
    ctx.fill();

    ctx.fillStyle = '#171717';
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(item.count, x + barW / 2, y - 6);

    ctx.fillStyle = '#374151';
    ctx.font = '11px sans-serif';
    ctx.fillText(item.label.slice(0, 10), x + barW / 2, baseLine + 16);
  });
}

// =========================================================
// PRODUCT MANAGEMENT
// =========================================================
async function loadProducts() {
  const q = document.getElementById('productSearchInput').value.trim();
  const brand = document.getElementById('brandFilterSelect').value;
  const filter = document.getElementById('productSortSelect').value;

  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (brand) params.set('brand', brand);
  if (filter) params.set('filter', filter);

  state.products = await api(`/api/products?${params.toString()}`);

  // Populate brand filter
  const brands = [...new Set(state.products.map(p => p.brand).filter(Boolean))].sort();
  const brandSel = document.getElementById('brandFilterSelect');
  const currentBrand = brandSel.value;
  brandSel.innerHTML = '<option value="">All Brands</option>' + brands.map(b => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('');
  brandSel.value = currentBrand;

  state.currentPage = 1;
  renderProductsTable();
}

function renderProductsTable() {
  const tbody = document.getElementById('productsTableBody');
  const start = (state.currentPage - 1) * state.pageSize;
  const pageItems = state.products.slice(start, start + state.pageSize);

  if (!pageItems.length) {
    tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;padding:1.5rem;color:#6B7280;">No products found.</td></tr>';
  } else {
    tbody.innerHTML = pageItems.map(p => `
      <tr>
        <td><input type="checkbox" class="row-check" data-id="${p.id}" ${state.selectedIds.has(p.id) ? 'checked' : ''} /></td>
        <td><code>${escapeHtml(p.product_code)}</code></td>
        <td><strong>${escapeHtml(p.name)}</strong>${p.model ? `<div class="muted" style="font-size:0.75rem">${escapeHtml(p.model)}</div>` : ''}</td>
        <td>${escapeHtml(p.brand || '—')}</td>
        <td>${formatINR(p.mrp)}</td>
        <td>${formatINR(p.store_price)}</td>
        <td><strong>${formatINR(p.offer_price)}</strong></td>
        <td style="color:#E30613;font-weight:700">${formatINR(p.savings)}</td>
        <td>${escapeHtml(p.warranty || '—')}</td>
        <td>
          <div class="table-actions">
            <button class="btn btn-outline btn-sm" onclick="editProduct(${p.id})">Edit</button>
            <button class="btn btn-secondary btn-sm" onclick="duplicateProduct(${p.id})">Duplicate</button>
            <button class="btn btn-primary btn-sm" onclick="printSingleFromTable(${p.id})">Tag</button>
            <button class="btn btn-danger btn-sm" onclick="deleteProduct(${p.id})">Del</button>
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

  const totalPages = Math.max(1, Math.ceil(state.products.length / state.pageSize));
  document.getElementById('paginationInfo').textContent = `Page ${state.currentPage} of ${totalPages} (${state.products.length} products)`;
  document.getElementById('prevPageBtn').disabled = state.currentPage <= 1;
  document.getElementById('nextPageBtn').disabled = state.currentPage >= totalPages;
  updateSelectionUI();
}

function updateSelectionUI() {
  document.getElementById('selectedProductCount').textContent = state.selectedIds.size;
  document.getElementById('sendSelectedToBulkBtn').disabled = state.selectedIds.size === 0;
}

document.getElementById('prevPageBtn').addEventListener('click', () => { state.currentPage--; renderProductsTable(); });
document.getElementById('nextPageBtn').addEventListener('click', () => { state.currentPage++; renderProductsTable(); });
document.getElementById('productSearchInput').addEventListener('input', loadProducts);
document.getElementById('brandFilterSelect').addEventListener('change', loadProducts);
document.getElementById('productSortSelect').addEventListener('change', loadProducts);

document.getElementById('selectAllProducts').addEventListener('change', (e) => {
  if (e.target.checked) state.products.forEach(p => state.selectedIds.add(p.id));
  else state.selectedIds.clear();
  renderProductsTable();
});

document.getElementById('addProductShortcutBtn').addEventListener('click', () => {
  clearForm();
  switchPage('generator');
});

document.getElementById('sendSelectedToBulkBtn').addEventListener('click', () => {
  const selected = state.products.filter(p => state.selectedIds.has(p.id));
  selected.forEach(p => {
    if (!state.bulkQueue.some(q => q.id === p.id)) state.bulkQueue.push(p);
  });
  renderBulkQueue();
  switchPage('bulk');
  showToast(`Added ${selected.length} product(s) to Bulk Printing Studio.`);
});

window.editProduct = function (id) {
  const p = state.products.find(x => x.id === id);
  if (!p) return;
  document.getElementById('editingProductId').value = p.id;
  document.getElementById('formHeading').textContent = `Edit: ${p.name}`;
  document.getElementById('productName').value = p.name;
  document.getElementById('productBrand').value = p.brand || '';
  document.getElementById('productModel').value = p.model || '';
  document.getElementById('productMrp').value = p.mrp;
  document.getElementById('productStorePrice').value = p.store_price;
  document.getElementById('productOfferPrice').value = p.offer_price;
  document.getElementById('productWarranty').value = p.warranty || '';
  updateLivePreview();
  switchPage('generator');
};

window.duplicateProduct = async function (id) {
  const p = state.products.find(x => x.id === id);
  if (!p) return;
  await api('/api/products', {
    method: 'POST',
    body: JSON.stringify({ ...p, name: `${p.name} (Copy)` })
  });
  showToast('Product duplicated.');
  await Promise.all([loadProducts(), loadDashboard()]);
};

window.deleteProduct = async function (id) {
  if (!confirm('Delete this product?')) return;
  await api(`/api/products/${id}`, { method: 'DELETE' });
  state.selectedIds.delete(id);
  showToast('Product deleted.');
  await Promise.all([loadProducts(), loadDashboard()]);
};

window.printSingleFromTable = function (id) {
  const p = state.products.find(x => x.id === id);
  if (!p) return;
  printTags([p], 'single');
};

// =========================================================
// PRICE TAG STUDIO & LIVE EDITOR
// =========================================================
function getFormValues() {
  const name = document.getElementById('productName').value.trim();
  const brand = document.getElementById('productBrand').value.trim();
  const model = document.getElementById('productModel').value.trim();
  const mrp = Math.max(0, parseFloat(document.getElementById('productMrp').value) || 0);
  const store_price = Math.max(0, parseFloat(document.getElementById('productStorePrice').value) || 0);
  const offer_price = Math.max(0, parseFloat(document.getElementById('productOfferPrice').value) || 0);
  const savings = Math.max(0, Number((mrp - offer_price).toFixed(2)));
  const warranty = document.getElementById('productWarranty').value.trim();
  return { name, brand, model, mrp, store_price, offer_price, savings, warranty };
}

function updateLivePreview() {
  const v = getFormValues();
  document.getElementById('calculatedSavings').value = formatINR(v.savings);
  document.getElementById('previewName').textContent = v.name || 'Product Name';
  document.getElementById('previewMeta').textContent = [v.brand, v.model].filter(Boolean).join(' • ');
  document.getElementById('previewMrp').textContent = formatINR(v.mrp);
  document.getElementById('previewStore').textContent = formatINR(v.store_price);
  document.getElementById('previewOffer').textContent = formatINR(v.offer_price);
  document.getElementById('previewSavings').textContent = formatINR(v.savings);

  const wBox = document.getElementById('previewWarrantyBox');
  if (v.warranty) {
    document.getElementById('previewWarranty').textContent = v.warranty;
    wBox.style.visibility = 'visible';
  } else {
    wBox.style.visibility = 'hidden';
  }
}

['productName', 'productBrand', 'productModel', 'productMrp', 'productStorePrice', 'productOfferPrice', 'productWarranty']
  .forEach(id => document.getElementById(id).addEventListener('input', updateLivePreview));

function clearForm() {
  document.getElementById('editingProductId').value = '';
  document.getElementById('formHeading').textContent = 'Product Details';
  document.getElementById('productForm').reset();
  document.getElementById('productWarranty').value = state.settings.default_warranty || '1 Year Warranty';
  document.getElementById('formError').classList.add('hidden');
  updateLivePreview();
}

document.getElementById('resetFormBtn').addEventListener('click', clearForm);
document.getElementById('clearFormBtn').addEventListener('click', clearForm);

document.getElementById('productForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('formError');
  errEl.classList.add('hidden');
  const v = getFormValues();
  const id = document.getElementById('editingProductId').value;

  try {
    const saved = await api(id ? `/api/products/${id}` : '/api/products', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify(v)
    });
    document.getElementById('editingProductId').value = saved.id;
    showToast(id ? 'Product updated!' : 'Product saved!');
    await Promise.all([loadProducts(), loadDashboard()]);
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

// Live Editor Controls
function applyEditorStyles() {
  const tag = document.getElementById('livePriceTag');
  const tpl = document.getElementById('templateSelect').value;
  const align = document.getElementById('editorAlign').value;
  const size = document.getElementById('editorFontSize').value;

  tag.className = `price-tag tpl-${tpl}`;
  tag.querySelector('.tag-product-section').style.textAlign = align;
  tag.querySelector('.tag-product-name').style.fontSize = `${size}pt`;
}

document.getElementById('templateSelect').addEventListener('change', applyEditorStyles);
document.getElementById('editorAlign').addEventListener('change', applyEditorStyles);
document.getElementById('editorFontSize').addEventListener('input', applyEditorStyles);
document.getElementById('resetBrandTemplateBtn').addEventListener('click', () => {
  document.getElementById('templateSelect').value = 'classic';
  document.getElementById('editorAlign').value = 'center';
  document.getElementById('editorFontSize').value = '10.5';
  applyEditorStyles();
  showToast('Reset to official Universal Electronics template.');
});

// =========================================================
// TEMPLATE MANAGEMENT
// =========================================================
async function loadTemplates() {
  state.templates = await api('/api/templates');
  const grid = document.getElementById('templatesGrid');
  grid.innerHTML = state.templates.map(t => `
    <div class="card">
      <h4>${escapeHtml(t.name)}</h4>
      <p class="muted" style="margin:0.35rem 0 0.85rem;">2.40" &times; 3.34" Portrait &bull; ${escapeHtml(t.base_style)}</p>
      <button class="btn btn-outline btn-sm" onclick="useTemplate('${escapeHtml(t.base_style)}')">Use in Studio</button>
    </div>
  `).join('');
}

window.useTemplate = function (style) {
  document.getElementById('templateSelect').value = style;
  applyEditorStyles();
  switchPage('generator');
};

// =========================================================
// BULK PRINTING STUDIO
// =========================================================
function renderBulkQueue() {
  const list = document.getElementById('bulkQueueList');
  const hasItems = state.bulkQueue.length > 0;
  document.getElementById('bulkPdfBtn').disabled = !hasItems;
  document.getElementById('bulkPrintBtn').disabled = !hasItems;

  if (!hasItems) {
    list.innerHTML = '<p class="muted">No products in bulk queue. Select products in Product Management and click "Add Selected to Bulk Queue".</p>';
    return;
  }

  list.innerHTML = state.bulkQueue.map((p, idx) => `
    <div class="recent-item">
      <div>
        <div class="recent-item-title">${idx + 1}. ${escapeHtml(p.name)}</div>
        <div class="recent-item-sub">Offer: ${formatINR(p.offer_price)} &bull; Save: ${formatINR(p.savings)}</div>
      </div>
      <div class="table-actions">
        <button class="btn btn-secondary btn-sm" onclick="moveBulk(${idx}, -1)" ${idx === 0 ? 'disabled' : ''}>&uarr;</button>
        <button class="btn btn-secondary btn-sm" onclick="moveBulk(${idx}, 1)" ${idx === state.bulkQueue.length - 1 ? 'disabled' : ''}>&darr;</button>
        <button class="btn btn-danger btn-sm" onclick="removeBulk(${idx})">Remove</button>
      </div>
    </div>
  `).join('');
}

window.moveBulk = function (idx, dir) {
  const target = idx + dir;
  if (target < 0 || target >= state.bulkQueue.length) return;
  [state.bulkQueue[idx], state.bulkQueue[target]] = [state.bulkQueue[target], state.bulkQueue[idx]];
  renderBulkQueue();
};

window.removeBulk = function (idx) {
  state.bulkQueue.splice(idx, 1);
  renderBulkQueue();
};

document.getElementById('clearBulkQueueBtn').addEventListener('click', () => {
  state.bulkQueue = [];
  renderBulkQueue();
});

// =========================================================
// PRINTING & 300 DPI PDF ENGINE
// =========================================================
function buildTagHtml(p) {
  const tpl = document.getElementById('templateSelect').value || 'classic';
  const meta = [p.brand, p.model].filter(Boolean).join(' • ');
  return `
    <div class="price-tag tpl-${tpl}">
      <div class="tag-top-swoosh"></div>
      <div class="tag-header"><img src="/logo.png" alt="Universal Electronics" class="tag-full-logo" /></div>
      <div class="tag-divider"></div>
      <div class="tag-product-section">
        <div class="tag-product-name">${escapeHtml(p.name || 'Product Name')}</div>
        <div class="tag-product-meta">${escapeHtml(meta)}</div>
      </div>
      <div class="tag-pricing-grid">
        <div class="tag-pricing-left">
          <div class="tag-mrp-block">
            <div class="price-label">MRP</div>
            <div class="mrp-val strike-red">${formatINR(p.mrp)}</div>
          </div>
          <div class="tag-store-box">
            <div class="price-label">Store Price</div>
            <div class="store-val">${formatINR(p.store_price)}</div>
          </div>
        </div>
        <div class="tag-pricing-right">
          <div class="starburst-badge">
            <div class="offer-label">Offer Price</div>
            <div class="offer-val">${formatINR(p.offer_price)}</div>
            <div class="save-divider"></div>
            <div class="save-word">SAVE</div>
            <div class="save-amount">${formatINR(p.savings)}</div>
          </div>
        </div>
      </div>
      <div class="tag-bottom-section" style="${p.warranty ? '' : 'visibility:hidden'}">
        <svg class="warranty-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>
        </svg>
        <span>${escapeHtml(p.warranty || '')}</span>
      </div>
      <div class="tag-bottom-swoosh"></div>
    </div>
  `;
}

async function printTags(products, mode = 'single') {
  const printArea = document.getElementById('printArea');
  const orient = document.getElementById('bulkOrientation').value || 'portrait';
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
    printArea.innerHTML = buildTagHtml(products[0]);
  } else {
    document.body.classList.add('print-a4', `orient-${orient}`, `cut-${cut}`);
    styleEl.textContent = `@page { size: A4 ${orient}; margin: 0.2in; }`;
    printArea.innerHTML = `<div class="print-a4-grid">${products.map(buildTagHtml).join('')}</div>`;
  }

  await api('/api/batches', {
    method: 'POST',
    body: JSON.stringify({
      batch_name: products.length === 1 ? products[0].name : `Bulk A4 (${products.length} tags)`,
      action_type: mode === 'single' ? 'Print Single Tag' : 'Bulk A4 Print',
      sheet_layout: mode === 'single' ? '2.40x3.34' : `A4-${orient}`,
      items: products
    })
  });
  await Promise.all([loadDashboard(), loadBatches()]);
  window.print();
}

document.getElementById('printSingleBtn').addEventListener('click', () => {
  const v = getFormValues();
  if (!v.name) return showToast('Enter a Product Name first.');
  printTags([v], 'single');
});

document.getElementById('bulkPrintBtn').addEventListener('click', () => {
  if (state.bulkQueue.length) printTags(state.bulkQueue, 'a4');
});

async function renderTagToCanvas(p) {
  const W = 720, H = 1002;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#171717';
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, W - 6, H - 6);

  ctx.fillStyle = '#E30613';
  ctx.beginPath();
  ctx.moveTo(0, 0); ctx.lineTo(W, 0); ctx.lineTo(W, 38);
  ctx.quadraticCurveTo(W * 0.5, 58, 0, 32);
  ctx.closePath(); ctx.fill();

  await new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min((W - 80) / img.width, 115 / img.height);
      const dw = img.width * scale, dh = img.height * scale;
      ctx.drawImage(img, (W - dw) / 2, 54 + (115 - dh) / 2, dw, dh);
      resolve();
    };
    img.onerror = resolve;
    img.src = '/logo.png';
  });

  ctx.fillStyle = '#E30613';
  ctx.fillRect(36, 182, W - 72, 5);

  ctx.fillStyle = '#171717';
  ctx.font = 'bold 42px sans-serif';
  ctx.textAlign = 'center';
  const words = (p.name || 'Product Name').split(/\s+/);
  let l1 = '', l2 = '';
  for (const w of words) {
    const t = l1 ? `${l1} ${w}` : w;
    if (ctx.measureText(t).width <= W - 80) l1 = t;
    else l2 = l2 ? `${l2} ${w}` : w;
  }
  ctx.fillText(l1, W / 2, 245);
  if (l2) ctx.fillText(l2.slice(0, 28), W / 2, 295);

  const meta = [p.brand, p.model].filter(Boolean).join(' • ');
  if (meta) {
    ctx.fillStyle = '#4B5563';
    ctx.font = '600 26px sans-serif';
    ctx.fillText(meta.slice(0, 38), W / 2, 342);
  }

  ctx.textAlign = 'left';
  ctx.fillStyle = '#171717';
  ctx.font = 'bold 26px sans-serif';
  ctx.fillText('MRP', 44, 430);
  const mrpText = formatINR(p.mrp);
  ctx.font = '900 44px sans-serif';
  ctx.fillText(mrpText, 44, 480);
  const mrpW = ctx.measureText(mrpText).width;
  ctx.strokeStyle = '#E30613'; ctx.lineWidth = 6;
  ctx.beginPath(); ctx.moveTo(40, 474); ctx.lineTo(48 + mrpW, 452); ctx.stroke();

  ctx.fillStyle = '#F8F9FA';
  ctx.beginPath(); ctx.roundRect(40, 525, 290, 125, 16); ctx.fill();
  ctx.strokeStyle = '#171717'; ctx.lineWidth = 4; ctx.stroke();
  ctx.fillStyle = '#171717';
  ctx.font = 'bold 24px sans-serif'; ctx.fillText('STORE PRICE', 58, 565);
  ctx.font = '900 44px sans-serif'; ctx.fillText(formatINR(p.store_price), 58, 622);

  const cx = 520, cy = 540, r = 160;
  ctx.fillStyle = '#E30613';
  ctx.beginPath(); ctx.arc(cx, cy, r + 10, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#171717'; ctx.lineWidth = 6;
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();

  ctx.textAlign = 'center'; ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 24px sans-serif'; ctx.fillText('OFFER PRICE', cx, cy - 82);
  ctx.font = '900 48px sans-serif'; ctx.fillText(formatINR(p.offer_price), cx, cy - 26);
  ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(cx - 95, cy + 4); ctx.lineTo(cx + 95, cy + 4); ctx.stroke();
  ctx.font = 'bold 24px sans-serif'; ctx.fillText('SAVE', cx, cy + 42);
  ctx.font = '900 38px sans-serif'; ctx.fillText(formatINR(p.savings), cx, cy + 92);

  if (p.warranty) {
    ctx.fillStyle = '#171717';
    ctx.font = 'bold 28px sans-serif';
    ctx.fillText(`✓ ${p.warranty}`, W / 2, 910);
  }

  ctx.fillStyle = '#E30613';
  ctx.fillRect(0, H - 24, W, 24);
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

async function downloadTagsPdf(products, mode = 'single') {
  const TW = 2.40 * 72, TH = 3.34 * 72;
  const pages = [];

  if (mode === 'single') {
    const c = await renderTagToCanvas(products[0]);
    const b = new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/jpeg', 0.95))).arrayBuffer());
    pages.push({ widthPt: TW, heightPt: TH, images: [{ dataBytes: b, wPx: c.width, hPx: c.height, xPt: 0, yPt: 0, wPt: TW, hPt: TH }] });
  } else {
    const orient = document.getElementById('bulkOrientation').value || 'portrait';
    const A4W = orient === 'landscape' ? 841.89 : 595.28;
    const A4H = orient === 'landscape' ? 595.28 : 841.89;
    const cols = orient === 'landscape' ? 4 : 3;
    const perPage = orient === 'landscape' ? 8 : 9;
    const gap = 12;
    const mx = (A4W - (cols * TW + (cols - 1) * gap)) / 2;

    for (let i = 0; i < products.length; i += perPage) {
      const slice = products.slice(i, i + perPage);
      const images = [];
      for (let j = 0; j < slice.length; j++) {
        const col = j % cols, row = Math.floor(j / cols);
        const c = await renderTagToCanvas(slice[j]);
        const b = new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/jpeg', 0.95))).arrayBuffer());
        images.push({
          dataBytes: b, wPx: c.width, hPx: c.height,
          xPt: mx + col * (TW + gap),
          yPt: A4H - 28 - (row + 1) * TH - row * gap,
          wPt: TW, hPt: TH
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
  URL.revokeObjectURL(url);

  await api('/api/batches', {
    method: 'POST',
    body: JSON.stringify({
      batch_name: products.length === 1 ? products[0].name : `Bulk PDF (${products.length} tags)`,
      action_type: mode === 'single' ? 'PDF Download' : 'Bulk A4 PDF',
      sheet_layout: mode === 'single' ? '2.40x3.34' : 'A4',
      items: products
    })
  });
  await Promise.all([loadDashboard(), loadBatches()]);
  showToast('PDF downloaded!');
}

document.getElementById('downloadPdfBtn').addEventListener('click', () => {
  const v = getFormValues();
  if (!v.name) return showToast('Enter a Product Name first.');
  downloadTagsPdf([v], 'single');
});

document.getElementById('bulkPdfBtn').addEventListener('click', () => {
  if (state.bulkQueue.length) downloadTagsPdf(state.bulkQueue, 'a4');
});

// =========================================================
// PRINT HISTORY, CSV IMPORT/EXPORT, USERS, SETTINGS
// =========================================================
async function loadBatches() {
  state.batches = await api('/api/batches');
  const tbody = document.getElementById('historyTableBody');
  tbody.innerHTML = state.batches.length
    ? state.batches.map(b => `
      <tr>
        <td>${escapeHtml(b.created_at)}</td>
        <td><strong>${escapeHtml(b.batch_name)}</strong></td>
        <td>${escapeHtml(b.action_type)}</td>
        <td>${b.total_tags}</td>
        <td>${escapeHtml(b.sheet_layout)}</td>
        <td>${escapeHtml(b.created_by)}</td>
        <td><button class="btn btn-outline btn-sm" onclick="reprintBatch(${b.id})">Reprint</button></td>
      </tr>`).join('')
    : '<tr><td colspan="7" style="text-align:center;padding:1.5rem;color:#6B7280;">No print history yet.</td></tr>';
}

window.reprintBatch = async function (batchId) {
  const items = await api(`/api/batches/${batchId}`);
  if (!items.length) return;
  const mapped = items.map(i => ({
    id: i.product_id, name: i.product_name, mrp: i.mrp, store_price: i.store_price, offer_price: i.offer_price, savings: i.savings
  }));
  printTags(mapped, mapped.length === 1 ? 'single' : 'a4');
};

document.getElementById('csvImportInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const lines = reader.result.split(/\r?\n/).filter(Boolean);
    const items = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(',').map(c => c.trim().replace(/^"|"$/g, ''));
      if (cols[0]) {
        items.push({
          name: cols[0], brand: cols[1] || '', model: cols[2] || '',
          mrp: Number(cols[3]) || 0, store_price: Number(cols[4]) || 0, offer_price: Number(cols[5]) || 0,
          warranty: cols[6] || ''
        });
      }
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
  showToast(`Imported ${res.imported} product(s).`);
  document.getElementById('csvPreviewBox').classList.add('hidden');
  await Promise.all([loadProducts(), loadDashboard()]);
});

document.getElementById('exportCsvBtn').addEventListener('click', () => {
  const header = 'product_code,name,brand,model,mrp,store_price,offer_price,savings,warranty\n';
  const rows = state.products.map(p =>
    [p.product_code, p.name, p.brand, p.model, p.mrp, p.store_price, p.offer_price, p.savings, p.warranty]
      .map(v => `"${String(v || '').replace(/"/g, '""')}"`).join(',')
  ).join('\n');
  const blob = new Blob([header + rows], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'universal-electronics-products.csv';
  a.click();
});

document.getElementById('exportJsonBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(state.products, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'universal-electronics-backup.json';
  a.click();
});

async function loadUsers() {
  const users = await api('/api/users');
  document.getElementById('usersTableBody').innerHTML = users.map(u => `
    <tr><td>${escapeHtml(u.username)}</td><td>${escapeHtml(u.full_name)}</td><td><strong>${escapeHtml(u.role)}</strong></td></tr>
  `).join('');
}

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
  } catch (err) {
    showToast(err.message);
  }
});

async function loadSettings() {
  state.settings = await api('/api/settings');
  document.getElementById('settingShopName').value = state.settings.shop_name || '';
  document.getElementById('settingDefaultWarranty').value = state.settings.default_warranty || '';
  document.getElementById('settingStoreGteOffer').value = state.settings.require_store_gte_offer || 'true';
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
});

// Boot
(async function init() {
  updateLivePreview();
  renderBulkQueue();
  if (state.token) {
    try {
      const res = await api('/api/auth/me');
      state.user = res.user;
      enterApp();
    } catch {
      logout();
    }
  }
})();
