// Universal Electronics & Furniture – GST Invoice Generator
const DRAFT_KEY = 'ue_invoice_draft_v1';
const LOCAL_HISTORY_KEY = 'ue_saved_invoices';

const itemsBody = document.getElementById('itemsBody');
const sgstRateEl = document.getElementById('sgstRate');
const cgstRateEl = document.getElementById('cgstRate');
const igstRateEl = document.getElementById('igstRate');
const amountInWordsEl = document.getElementById('amountInWords');
const invoiceNoEl = document.getElementById('invoiceNoInput');
const invoiceDateEl = document.getElementById('invoiceDateInput');
const wizItemsList = document.getElementById('wizItemsList');
const villageSelectEl = document.getElementById('wizVillageSelect');
const villageDatalistEl = document.getElementById('villageDatalist');

let manualWordsEdited = false;
let editingInvoiceId = null;
let currentUser = null;
let catalogProducts = [];
let lastEditedSource = 'editor';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showInvToast(msg) {
  const el = document.getElementById('invToast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add('hidden'), 3200);
}

async function apiInv(url, options = {}) {
  const token = localStorage.getItem('ue_token');
  const headers = { ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.body && typeof options.body === 'string') headers['Content-Type'] = 'application/json';
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw Object.assign(new Error('Unauthorized'), { status: 401 });
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function getLocalSavedInvoices() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_HISTORY_KEY) || '[]');
  } catch {
    return [];
  }
}

function getNextLocalInvoiceNumber(saved) {
  let maxNum = 0;
  for (const inv of saved) {
    const n = parseInt(inv.invoiceNo || inv.invoice_no, 10);
    if (!Number.isNaN(n) && n > maxNum) maxNum = n;
  }
  return String(maxNum + 1);
}

function numberToIndianWords(num) {
  const val = Number(num) || 0;
  const n = Math.round(val);
  if (n <= 0) return '';

  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  function twoDigits(v) {
    if (v < 20) return ones[v];
    return tens[Math.floor(v / 10)] + (v % 10 ? ' ' + ones[v % 10] : '');
  }

  function threeDigits(v) {
    const h = Math.floor(v / 100);
    const rem = v % 100;
    return (h ? ones[h] + ' Hundred' + (rem ? ' ' : '') : '') + (rem ? twoDigits(rem) : '');
  }

  let res = '';
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const rest = n % 1000;

  if (crore) res += twoDigits(crore) + ' Crore ';
  if (lakh) res += twoDigits(lakh) + ' Lakh ';
  if (thousand) res += twoDigits(thousand) + ' Thousand ';
  if (rest) res += threeDigits(rest);

  return res.trim() + ' Rupees Only';
}

function formatMoney(val) {
  return (Number(val) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function recalculate() {
  let taxable = 0;
  const rows = itemsBody.querySelectorAll('tr');
  let slCounter = 0;
  rows.forEach((tr) => {
    const desc = tr.querySelector('.item-desc').value.trim();
    const qty = parseFloat(tr.querySelector('.item-qty').value) || 0;
    const rate = parseFloat(tr.querySelector('.item-rate').value) || 0;
    const hasContent = Boolean(desc || qty > 0 || rate > 0);
    tr.querySelector('.sl-num').textContent = hasContent ? ++slCounter : '';
    const amt = qty * rate;
    tr.querySelector('.item-amt').textContent = amt > 0 ? formatMoney(amt) : '';
    taxable += amt;
  });

  const sgstPct = parseFloat(sgstRateEl.value) || 0;
  const cgstPct = parseFloat(cgstRateEl.value) || 0;
  const igstPct = parseFloat(igstRateEl.value) || 0;
  const sgst = taxable * (sgstPct / 100);
  const cgst = taxable * (cgstPct / 100);
  const igst = taxable * (igstPct / 100);
  const grandTotal = taxable + sgst + cgst + igst;

  document.getElementById('taxableValue').textContent = taxable > 0 ? formatMoney(taxable) : '';
  document.getElementById('sgstAmount').textContent = sgst > 0 ? formatMoney(sgst) : '';
  document.getElementById('cgstAmount').textContent = cgst > 0 ? formatMoney(cgst) : '';
  document.getElementById('igstAmount').textContent = igst > 0 ? formatMoney(igst) : '';
  document.getElementById('grandTotal').textContent = grandTotal > 0 ? formatMoney(grandTotal) : '';
  const edTotal = document.getElementById('editorGrandTotal');
  if (edTotal) edTotal.textContent = '₹' + formatMoney(grandTotal);

  if (!manualWordsEdited) {
    amountInWordsEl.value = numberToIndianWords(grandTotal);
  }
}

function getActiveItems() {
  if (lastEditedSource === 'sheet') {
    const sheetItems = [];
    itemsBody.querySelectorAll('tr').forEach(tr => {
      const desc = tr.querySelector('.item-desc').value.trim();
      const qty = tr.querySelector('.item-qty').value;
      const rate = tr.querySelector('.item-rate').value;
      if (desc || qty || rate) sheetItems.push({ desc, model: '', serial: '', qty: qty || 1, rate });
    });
    if (sheetItems.length) return sheetItems;
  }
  const cards = [];
  wizItemsList.querySelectorAll('.wiz-item-card').forEach(c => {
    const desc = c.querySelector('.wiz-desc').value.trim();
    const model = c.querySelector('.wiz-model').value.trim();
    const serial = c.querySelector('.wiz-serial').value.trim();
    const qty = c.querySelector('.wiz-qty').value;
    const rate = c.querySelector('.wiz-rate').value;
    if (desc || model || serial || rate) cards.push({ desc, model, serial, qty, rate });
  });
  if (cards.length) return cards;
  const fallback = [];
  itemsBody.querySelectorAll('tr').forEach(tr => {
    const desc = tr.querySelector('.item-desc').value.trim();
    const qty = tr.querySelector('.item-qty').value;
    const rate = tr.querySelector('.item-rate').value;
    if (desc || qty || rate) fallback.push({ desc, model: '', serial: '', qty: qty || 1, rate });
  });
  return fallback;
}

function saveDraft() {
  try {
    const draft = {
      editingInvoiceId,
      invoiceNo: invoiceNoEl.value,
      invoiceDate: invoiceDateEl.value,
      custName: document.getElementById('custName').value,
      custAddress: document.getElementById('custAddress').value,
      custPhone: document.getElementById('custPhone').value,
      villageVal: villageSelectEl.value,
      sgstRate: sgstRateEl.value,
      cgstRate: cgstRateEl.value,
      igstRate: igstRateEl.value,
      manualWordsEdited,
      amountInWords: amountInWordsEl.value,
      items: getActiveItems(),
      savedAt: Date.now()
    };
    localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {}
}

function clearDraft() {
  localStorage.removeItem(DRAFT_KEY);
}

function addRow(desc = '', qty = '', rate = '') {
  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td class="col-sl sl-num"></td>
    <td class="col-desc"><textarea class="item-desc" rows="1"></textarea></td>
    <td class="col-qty"><input type="number" class="item-input item-qty" min="0" step="1" /></td>
    <td class="col-rate"><input type="number" class="item-input item-rate" min="0" step="0.01" /></td>
    <td class="col-amt item-amt"></td>
  `;

  const ta = tr.querySelector('.item-desc');
  const qtyEl = tr.querySelector('.item-qty');
  const rateEl = tr.querySelector('.item-rate');
  ta.value = desc;
  qtyEl.value = qty === '' || qty === undefined || qty === null ? '' : String(qty);
  rateEl.value = rate === '' || rate === undefined || rate === null ? '' : String(rate);

  const autoResize = () => {
    ta.style.height = 'auto';
    ta.style.height = ta.scrollHeight + 'px';
  };
  ta.addEventListener('input', () => { lastEditedSource = 'sheet'; autoResize(); recalculate(); saveDraft(); });
  qtyEl.addEventListener('input', () => { lastEditedSource = 'sheet'; recalculate(); saveDraft(); });
  rateEl.addEventListener('input', () => { lastEditedSource = 'sheet'; recalculate(); saveDraft(); });

  itemsBody.appendChild(tr);
  if (desc && String(desc).includes('\n')) autoResize();
  recalculate();
}

amountInWordsEl.addEventListener('input', () => {
  manualWordsEdited = true;
  saveDraft();
});

[sgstRateEl, cgstRateEl, igstRateEl, invoiceNoEl, invoiceDateEl,
  document.getElementById('custName'), document.getElementById('custAddress'), document.getElementById('custPhone')]
  .forEach(el => {
    el.addEventListener('input', () => {
      recalculate();
      saveDraft();
    });
  });

document.getElementById('addRowBtn').addEventListener('click', () => {
  addWizItemRow();
  addRow();
});
document.getElementById('printInvoiceBtn').addEventListener('click', () => window.print());

function collectInvoicePayload() {
  const items = getActiveItems();

  return {
    invoiceNo: invoiceNoEl.value.trim(),
    invoiceDate: invoiceDateEl.value || new Date().toISOString().slice(0, 10),
    custName: document.getElementById('custName').value.trim(),
    custAddress: document.getElementById('custAddress').value.trim(),
    custPhone: document.getElementById('custPhone').value.trim(),
    sgstRate: sgstRateEl.value === '' ? 0 : Number(sgstRateEl.value),
    cgstRate: cgstRateEl.value === '' ? 0 : Number(cgstRateEl.value),
    igstRate: igstRateEl.value === '' ? 0 : Number(igstRateEl.value),
    amountInWords: amountInWordsEl.value.trim(),
    items,
    shopMeta: {
      phone: document.getElementById('shopPhone').value,
      email: document.getElementById('shopEmail').value,
      address: document.getElementById('shopAddress').value,
      address2: document.getElementById('shopAddress2').value,
      prop: document.getElementById('shopProp').value,
      gstin: document.getElementById('gstinInput').value
    },
    bankMeta: {
      bankName: document.getElementById('bankName').value,
      bankAcc: document.getElementById('bankAcc').value,
      bankIfsc: document.getElementById('bankIfsc').value
    }
  };
}

document.getElementById('saveInvoiceBtn').addEventListener('click', async () => {
  const saveBtn = document.getElementById('saveInvoiceBtn');
  const sideSaveBtn = document.getElementById('sideSaveBtn');
  const payload = collectInvoicePayload();
  if (!payload.items.length) {
    showInvToast('Add at least one item before saving the invoice.');
    return;
  }

  saveBtn.disabled = true;
  if (sideSaveBtn) sideSaveBtn.disabled = true;
  try {
    const saved = editingInvoiceId
      ? await apiInv(`/api/invoices/${editingInvoiceId}`, { method: 'PUT', body: JSON.stringify(payload) })
      : await apiInv('/api/invoices', { method: 'POST', body: JSON.stringify(payload) });

    editingInvoiceId = saved.id;
    invoiceNoEl.value = saved.invoice_no;
    document.getElementById('wizInvNo').value = saved.invoice_no;
    invoiceDateEl.value = saved.invoice_date;
    document.getElementById('wizInvDate').value = saved.invoice_date;
    clearDraft();
    showInvToast(`Invoice #${saved.invoice_no} saved to database.`);
  } catch (err) {
    showInvToast(err.message || 'Could not save invoice.');
  } finally {
    saveBtn.disabled = false;
    if (sideSaveBtn) sideSaveBtn.disabled = false;
  }
});

document.getElementById('historyBtn').addEventListener('click', async () => {
  const modal = document.getElementById('historyModal');
  const list = document.getElementById('historyList');
  list.innerHTML = '<div style="color:#666;font-size:0.82rem;">Loading saved invoices...</div>';
  modal.classList.remove('hidden');

  try {
    const serverInvoices = await apiInv('/api/invoices');
    const localInvoices = getLocalSavedInvoices();
    const combined = [
      ...serverInvoices.map(i => ({ ...i, source: 'server' })),
      ...localInvoices.map((i, idx) => ({
        id: `local-${idx}`,
        localIdx: idx,
        invoice_no: i.invoiceNo,
        invoice_date: i.invoiceDate,
        cust_name: i.custName,
        grand_total: i.grandTotal,
        source: 'local'
      }))
    ];

    list.innerHTML = combined.length
      ? combined.map(inv => `
        <div class="history-item">
          <span>
            <strong>#${escapeHtml(inv.invoice_no)}</strong> &bull;
            ${escapeHtml(inv.invoice_date || '')} &bull;
            ${escapeHtml(inv.cust_name || 'Walk-in')} &bull;
            ₹${typeof inv.grand_total === 'number' ? formatMoney(inv.grand_total) : escapeHtml(inv.grand_total)}
            ${inv.source === 'local' ? ' <em>(Local Browser)</em>' : ''}
          </span>
          <button type="button" class="btn btn-secondary btn-sm" onclick="loadSavedInvoice('${escapeHtml(String(inv.id))}')">Load</button>
        </div>`).join('')
      : '<div style="color:#666;font-size:0.82rem;">No saved invoices yet.</div>';
  } catch (err) {
    list.innerHTML = `<div style="color:#C62828;font-size:0.82rem;">${escapeHtml(err.message)}</div>`;
  }
});

document.getElementById('closeHistoryBtn').addEventListener('click', () => {
  document.getElementById('historyModal').classList.add('hidden');
});

function populateInvoiceForm(inv) {
  editingInvoiceId = inv.id && !String(inv.id).startsWith('local-') ? inv.id : null;
  const invNo = inv.invoice_no ?? inv.invoiceNo ?? '';
  const invDate = inv.invoice_date ?? inv.invoiceDate ?? '';
  const custName = inv.cust_name ?? inv.custName ?? '';
  const custAddress = inv.cust_address ?? inv.custAddress ?? '';
  const custPhone = inv.cust_phone ?? inv.custPhone ?? '';
  const sgst = inv.sgst_rate ?? inv.sgstRate ?? 9;
  const cgst = inv.cgst_rate ?? inv.cgstRate ?? 9;
  const igst = inv.igst_rate ?? inv.igstRate ?? 0;

  invoiceNoEl.value = invNo;
  invoiceDateEl.value = invDate;
  document.getElementById('custName').value = custName;
  document.getElementById('custAddress').value = custAddress;
  document.getElementById('custPhone').value = custPhone;
  sgstRateEl.value = sgst;
  cgstRateEl.value = cgst;
  igstRateEl.value = igst;

  document.getElementById('wizInvNo').value = invNo;
  document.getElementById('wizInvDate').value = invDate;
  document.getElementById('wizCustName').value = custName;
  document.getElementById('wizCustAddress').value = custAddress;
  document.getElementById('wizCustPhone').value = custPhone;
  document.getElementById('wizSgst').value = sgst;
  document.getElementById('wizCgst').value = cgst;
  document.getElementById('wizIgst').value = igst;

  wizItemsList.innerHTML = '';
  manualWordsEdited = Boolean(inv.amount_in_words && inv.manualWordsEdited);
  itemsBody.innerHTML = '';
  const rows = Array.isArray(inv.items) ? inv.items : [];
  if (rows.length) {
    rows.forEach(it => {
      const parts = [it.desc || ''];
      if (it.model && !String(it.desc || '').includes(it.model)) parts.push(`Model No: ${it.model}`);
      if (it.serial && !String(it.desc || '').includes(it.serial)) parts.push(`Serial No: ${it.serial}`);
      addRow(parts.filter(Boolean).join('\n'), it.qty, it.rate);
      addWizItemRow(it.desc || '', it.model || '', it.serial || '', it.qty ?? 1, it.rate ?? '');
    });
  } else {
    addWizItemRow();
  }
  while (itemsBody.children.length < 6) addRow();
  if (inv.amount_in_words) amountInWordsEl.value = inv.amount_in_words;
  recalculate();
}

window.loadSavedInvoice = async function (idOrLocal) {
  try {
    if (String(idOrLocal).startsWith('local-')) {
      const idx = Number(String(idOrLocal).replace('local-', ''));
      const inv = getLocalSavedInvoices()[idx];
      if (inv) populateInvoiceForm(inv);
    } else {
      const inv = await apiInv(`/api/invoices/${idOrLocal}`);
      populateInvoiceForm(inv);
    }
    document.getElementById('historyModal').classList.add('hidden');
  } catch (err) {
    showInvToast(err.message);
  }
};

async function startNewInvoice() {
  editingInvoiceId = null;
  clearDraft();
  let nextNo = '';
  try {
    const res = await apiInv('/api/invoices/next-number');
    nextNo = res.nextInvoiceNo || '';
  } catch {
    nextNo = getNextLocalInvoiceNumber(getLocalSavedInvoices());
  }
  const today = new Date().toISOString().slice(0, 10);
  invoiceNoEl.value = nextNo;
  invoiceDateEl.value = today;
  document.getElementById('custName').value = '';
  document.getElementById('custAddress').value = '';
  document.getElementById('custPhone').value = '';
  sgstRateEl.value = 9;
  cgstRateEl.value = 9;
  igstRateEl.value = 0;
  manualWordsEdited = false;
  itemsBody.innerHTML = '';
  for (let i = 0; i < 6; i++) addRow();
  initEditorPanel();
}

document.getElementById('resetBillBtn').addEventListener('click', () => {
  if (itemsBody.querySelectorAll('.sl-num').length && document.getElementById('grandTotal').textContent) {
    if (!confirm('Start a new blank invoice? Unsaved edits in the current draft will be cleared.')) return;
  }
  startNewInvoice();
});

// =========================================================
// SPLIT-VIEW LIVE BILL EDITOR PANEL
// =========================================================
function syncEditorToPreview() {
  lastEditedSource = 'editor';
  invoiceNoEl.value = document.getElementById('wizInvNo').value.trim();
  invoiceDateEl.value = document.getElementById('wizInvDate').value;
  document.getElementById('custName').value = document.getElementById('wizCustName').value;

  const addrText = document.getElementById('wizCustAddress').value.trim();
  const villageVal = villageSelectEl.value;
  const combinedAddr = villageVal && !addrText.includes(villageVal)
    ? [addrText, villageVal].filter(Boolean).join(', ')
    : (addrText || villageVal);
  document.getElementById('custAddress').value = combinedAddr;

  document.getElementById('custPhone').value = document.getElementById('wizCustPhone').value;
  sgstRateEl.value = document.getElementById('wizSgst').value === '' ? 0 : document.getElementById('wizSgst').value;
  cgstRateEl.value = document.getElementById('wizCgst').value === '' ? 0 : document.getElementById('wizCgst').value;
  igstRateEl.value = document.getElementById('wizIgst').value === '' ? 0 : document.getElementById('wizIgst').value;

  itemsBody.innerHTML = '';
  wizItemsList.querySelectorAll('.wiz-item-card').forEach(row => {
    const d = row.querySelector('.wiz-desc').value.trim();
    const m = row.querySelector('.wiz-model').value.trim();
    const s = row.querySelector('.wiz-serial').value.trim();
    const q = row.querySelector('.wiz-qty').value;
    const r = row.querySelector('.wiz-rate').value;
    if (d || m || s || r) {
      const fullDesc = [
        d,
        m ? `Model No: ${m}` : '',
        s ? `Serial No: ${s}` : ''
      ].filter(Boolean).join('\n');
      addRow(fullDesc, q, r);
    }
  });
  while (itemsBody.children.length < 6) addRow();
  recalculate();
  saveDraft();
}

function renumberWizCards() {
  wizItemsList.querySelectorAll('.wiz-item-card').forEach((card, i) => {
    card.querySelector('.wiz-item-title').textContent = `Item #${i + 1}`;
  });
}

const BRAND_GROUPS = [
  {
    label: 'Mobiles & Smartphones',
    brands: ['Samsung', 'Apple', 'OnePlus', 'Vivo', 'Oppo', 'Realme', 'Xiaomi / Redmi', 'Poco', 'Motorola', 'iQOO', 'Nothing', 'Google Pixel', 'Nokia', 'Tecno', 'Infinix']
  },
  {
    label: 'TVs, Refrigerators, ACs & Electronics',
    brands: ['LG', 'Sony', 'Whirlpool', 'Godrej', 'Haier', 'Voltas', 'Daikin', 'Blue Star', 'Lloyd', 'Carrier', 'O General', 'Bosch', 'IFB', 'Panasonic', 'Philips', 'TCL', 'Hisense', 'Mi TV', 'Havells', 'Bajaj', 'Crompton', 'Orient', 'V-Guard', 'Usha', 'Prestige', 'Butterfly', 'Preethi', 'Kent', 'Aquaguard', 'Luminous', 'Microtek', 'Exide', 'Amaron', 'Boat', 'JBL', 'Zebronics', 'Dell', 'HP', 'Lenovo', 'Acer', 'Asus']
  },
  {
    label: 'Furnitures & Others',
    brands: ['Sofa Set', 'Dining Table', 'Wardrobe / Almirah', 'Cot / Bed', 'Mattress', 'Office Chair', 'TV Unit', 'Dressing Table', 'Other']
  }
];

function buildBrandSelectHtml() {
  const groups = BRAND_GROUPS.map(g =>
    `<optgroup label="${escapeHtml(g.label)}">${g.brands.map(b => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('')}</optgroup>`
  ).join('');
  return `<option value="">-- Select Electronics / Mobile Brand --</option>${groups}`;
}

function buildCatalogSelectHtml() {
  if (!catalogProducts.length) return '';
  return `<option value="">-- Optional: Select from Store Catalog --</option>` +
    catalogProducts.map(p =>
      `<option value="${p.id}">${escapeHtml(p.name)} (${escapeHtml(p.product_code)}) — ₹${Number(p.offer_price || 0).toLocaleString('en-IN')}</option>`
    ).join('');
}

function addWizItemRow(desc = '', model = '', serial = '', qty = 1, rate = '') {
  const div = document.createElement('div');
  div.className = 'wiz-item-card';
  const catalogBlock = catalogProducts.length ? `
    <div class="wiz-field">
      <label>Catalog Product Quick-Fill <span style="font-weight:500;color:#64748B;">(Admin)</span></label>
      <select class="wiz-catalog-pick">${buildCatalogSelectHtml()}</select>
    </div>
  ` : '';
  div.innerHTML = `
    <div class="wiz-item-top">
      <span class="wiz-item-title">Item #${wizItemsList.children.length + 1}</span>
      <button type="button" class="del-row-btn" title="Remove Item" aria-label="Remove item">&times;</button>
    </div>
    ${catalogBlock}
    <div class="wiz-field">
      <label>Item Description</label>
      <input type="text" class="wiz-desc" placeholder="e.g., Samsung Mobile / LED TV" />
    </div>
    <div class="wiz-field">
      <label>Brand / Category (Electronics &amp; Mobiles)</label>
      <select class="wiz-brand">${buildBrandSelectHtml()}</select>
    </div>
    <div class="wiz-item-subgrid">
      <div class="wiz-field">
        <label>Model No.</label>
        <input type="text" class="wiz-model" placeholder="Model No." />
      </div>
      <div class="wiz-field">
        <label>Serial No.</label>
        <input type="text" class="wiz-serial" placeholder="Serial No." />
      </div>
      <div class="wiz-field">
        <label>Qty</label>
        <input type="number" class="wiz-qty" placeholder="Qty" min="1" />
      </div>
      <div class="wiz-field">
        <label>Rate (₹)</label>
        <input type="number" class="wiz-rate" placeholder="0.00" min="0" step="0.01" />
      </div>
    </div>
  `;

  // Assign input values via DOM properties so quotes (43", 8") never break attributes
  const descInput = div.querySelector('.wiz-desc');
  descInput.value = desc;
  const modelInput = div.querySelector('.wiz-model');
  modelInput.value = model;
  div.querySelector('.wiz-serial').value = serial;
  div.querySelector('.wiz-qty').value = qty === '' || qty === undefined ? 1 : qty;
  const rateInput = div.querySelector('.wiz-rate');
  rateInput.value = rate === '' || rate === undefined ? '' : rate;

  const catalogPick = div.querySelector('.wiz-catalog-pick');
  if (catalogPick) {
    catalogPick.addEventListener('change', () => {
      const p = catalogProducts.find(x => x.id === Number(catalogPick.value));
      if (!p) return;
      descInput.value = p.brand && !String(p.name).toLowerCase().startsWith(String(p.brand).toLowerCase())
        ? `${p.brand} ${p.name}`
        : p.name;
      if (p.model) modelInput.value = p.model;
      if (Number(p.offer_price) > 0) rateInput.value = Number(p.offer_price);
      syncEditorToPreview();
    });
  }

  const brandSelect = div.querySelector('.wiz-brand');
  let prevBrand = '';

  brandSelect.addEventListener('change', () => {
    const chosen = brandSelect.value;
    let current = descInput.value.trim();
    if (prevBrand && current.toLowerCase().startsWith(prevBrand.toLowerCase())) {
      current = current.slice(prevBrand.length).trim();
    }
    if (chosen) {
      descInput.value = current ? `${chosen} ${current}` : `${chosen} `;
      descInput.focus();
    } else {
      descInput.value = current;
    }
    prevBrand = chosen;
    syncEditorToPreview();
  });

  div.querySelectorAll('input').forEach(inp => inp.addEventListener('input', syncEditorToPreview));
  div.querySelector('.del-row-btn').addEventListener('click', () => {
    if (wizItemsList.children.length > 1) {
      div.remove();
      renumberWizCards();
      syncEditorToPreview();
    }
  });
  wizItemsList.appendChild(div);
}

document.getElementById('sideSaveBtn').addEventListener('click', () => document.getElementById('saveInvoiceBtn').click());
document.getElementById('sidePrintBtn').addEventListener('click', () => document.getElementById('printInvoiceBtn').click());

const togglePreviewBtn = document.getElementById('togglePreviewBtn');
const workspaceSplit = document.querySelector('.workspace-split');
togglePreviewBtn.addEventListener('click', () => {
  const expanded = workspaceSplit.classList.toggle('preview-expanded');
  togglePreviewBtn.textContent = expanded ? 'Show Editor' : 'Full Preview';
});

const VILLAGE_GROUPS = [
  {
    label: '523247 – Darsi & Villages',
    places: [
      'Darsi', 'Abbayapalem', 'Akkamammapuram', 'Annavaram', 'Balapuram', 'Bandellapaya',
      'Bandiveligandla', 'Bukkapuram', 'Chalivendram', 'Chandaluru', 'Cheruvukommapalem',
      'China Uyyalawada', 'Devavaram', 'East Choutapalem (Thurupuchavatapalem)',
      'East Veerayapalem', 'East Venkatapuram', 'Ganeswarapuram', 'Jammigumpala @ K.S. Palem',
      'Jamukuladinne', 'Korlamadugu', 'Kothapalli', 'Krishnapuram', 'Lakshmi Narayanapuram',
      'Lankojanapalle', 'Mohiddinpuram', 'Nimmareddipalem', 'Peda Uyyalawada',
      'Pothakamuru', 'Pothavaram', 'Pulipadu', 'Rajampalli', 'Ramachandrapuram',
      'Samanthapudi', 'Seethasagaram', 'Tanamchintala', 'Thimmayapalem',
      'Thummedalapadu', 'Tripurasundaripuram', 'Venkatachalampalli', 'Yerrobanapalle'
    ]
  },
  {
    label: '523304 – Kurichedu & Villages',
    places: ['Kurichedu', 'Alavalapadu', 'ATS Palem', 'Bandiveli Gandla', 'Bodanampadu', 'Darsichandalur', 'Gangadonakonda', 'Kalluru', 'Namasivayapuram', 'Nayudupalem', 'Peddavaram', 'Potlapadu', 'West Gangavaram', 'West Veerayapalem', 'Yerraobanapalem']
  },
  {
    label: '523226 – Chimakurthy & Villages',
    places: ['Chimakurthy', 'Bandlamudi', 'Bhusarapalli', 'Chilamkur', 'Chinaravipadu', 'G. L. Puram', 'Gonugunta', 'Kunamnenivaripalem', 'Manchikalapadu', 'Pulikonda', 'R. L. Puram', 'Ramachandrapuram (Chimakurthy)']
  },
  {
    label: '523240 – Podili & Villages',
    places: ['Podili', 'Akkacheruvu', 'Ankepalli', 'Buchannapalem', 'Gollapalli', 'Gundlasamudram', 'Kambalapadu', 'Kellampalli', 'Kuchipudi', 'Kunchepalli', 'Madalavaripalem', 'Marripudi', 'Ramulaveedu', 'Sudanagunta', 'Vallayapalem', 'Viswanadhapuram', 'Zuvvaleru']
  }
];

villageSelectEl.innerHTML = '<option value="">-- Select Village / Town --</option>' + VILLAGE_GROUPS.map(g => {
  const pin = g.label.split(' ')[0];
  return `<optgroup label="${escapeHtml(g.label)}">${g.places.map(p => `<option value="${escapeHtml(p)} - ${pin}">${escapeHtml(p)} (${pin})</option>`).join('')}</optgroup>`;
}).join('');

if (villageDatalistEl) {
  villageDatalistEl.innerHTML = VILLAGE_GROUPS.flatMap(g => {
    const pin = g.label.split(' ')[0];
    return g.places.map(p => `<option value="${escapeHtml(p)} - ${pin}"></option>`);
  }).join('');
}

villageSelectEl.addEventListener('change', () => syncEditorToPreview());

function initEditorPanel() {
  document.getElementById('wizInvNo').value = invoiceNoEl.value;
  document.getElementById('wizInvDate').value = invoiceDateEl.value;
  document.getElementById('wizCustName').value = document.getElementById('custName').value;
  document.getElementById('wizCustAddress').value = document.getElementById('custAddress').value;
  villageSelectEl.value = '';
  document.getElementById('wizCustPhone').value = document.getElementById('custPhone').value;
  document.getElementById('wizSgst').value = sgstRateEl.value;
  document.getElementById('wizCgst').value = cgstRateEl.value;
  document.getElementById('wizIgst').value = igstRateEl.value;

  wizItemsList.innerHTML = '';
  addWizItemRow();
}

['wizInvNo', 'wizInvDate', 'wizCustName', 'wizCustAddress', 'wizCustPhone', 'wizSgst', 'wizCgst', 'wizIgst']
  .forEach(id => document.getElementById(id).addEventListener('input', syncEditorToPreview));

document.getElementById('wizAddItemBtn').addEventListener('click', () => addWizItemRow());

// Initialize invoice page with server auth check & automatic draft recovery
(async function initInvoicePage() {
  try {
    const me = await apiInv('/api/auth/me');
    currentUser = me.user;
    const badge = document.getElementById('invUserBadge');
    if (badge) badge.textContent = `${currentUser.full_name} (${currentUser.role})`;
    if (currentUser.role === 'ADMIN') {
      try {
        catalogProducts = await apiInv('/api/products?status=active');
      } catch {
        catalogProducts = [];
      }
    }
  } catch {
    workspaceSplit.classList.add('hidden');
    document.getElementById('invAuthGate').classList.remove('hidden');
    return;
  }

  let restored = false;
  try {
    const rawDraft = localStorage.getItem(DRAFT_KEY);
    if (rawDraft) {
      const draft = JSON.parse(rawDraft);
      const hasData = draft && (
        draft.custName || draft.custAddress || draft.custPhone ||
        (Array.isArray(draft.items) && draft.items.some(it => it.desc || it.model || it.serial || it.rate))
      );
      if (hasData) {
        populateInvoiceForm(draft);
        if (draft.villageVal) villageSelectEl.value = draft.villageVal;
        restored = true;
        showInvToast('Restored unsaved invoice draft.');
      }
    }
  } catch {}

  if (!restored) {
    await startNewInvoice();
  }
})();
