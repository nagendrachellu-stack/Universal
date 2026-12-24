export const ALLOWED_THEMES = [
  'shop-slip',
  'shop-slip-emerald',
  'shop-slip-wine',
  'shop-slip-mono'
];

/**
 * Validate product & optional inventory input against business rules.
 */
export function validateProduct(data, settings = {}, { isUpdate = false } = {}) {
  const name = String(data.name || '').trim();
  const brand = String(data.brand || '').trim();
  const model = String(data.model || '').trim();
  const category = String(data.category || '').trim();
  const warranty = String(data.warranty || '').trim();
  const free_offer = String(data.free_offer || '').trim();
  const exchange_offer = String(data.exchange_offer || '').trim().slice(0, 120);
  const key_features = String(data.key_features || '').trim();
  const rawCode = String(data.product_code || data.sku || '').trim().toUpperCase();

  if (!name) return { error: 'Product Name is required.' };
  if (name.length > 180) return { error: 'Product Name must be 180 characters or fewer.' };
  if (rawCode && !/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(rawCode)) {
    return { error: 'SKU / Product Code must be 2–32 letters, numbers, hyphens, or underscores.' };
  }

  const mrp = Number(data.mrp);
  const store_price = Number(data.store_price);
  const online_price = (data.online_price === undefined || data.online_price === '' || data.online_price === null) ? 0 : Number(data.online_price);
  const offer_price = Number(data.offer_price);

  if (!Number.isFinite(mrp) || mrp < 0) return { error: 'MRP must be a valid non-negative number.' };
  if (!Number.isFinite(store_price) || store_price < 0) return { error: 'Store Price must be a valid non-negative number.' };
  if (!Number.isFinite(online_price) || online_price < 0) return { error: 'Online Price must be a valid non-negative number.' };
  if (!Number.isFinite(offer_price) || offer_price < 0) return { error: 'Offer Price must be a valid non-negative number.' };
  if (offer_price > mrp) return { error: 'Offer Price cannot exceed MRP.' };
  if (store_price > mrp) return { error: 'Store Price cannot exceed MRP.' };

  if (settings.require_store_gte_offer === 'true' && store_price < offer_price) {
    return { error: 'Store Price must be greater than or equal to Offer Price.' };
  }

  let stock_qty;
  if (data.stock_qty !== undefined && data.stock_qty !== '' && data.stock_qty !== null) {
    const sq = Number(data.stock_qty);
    if (!Number.isInteger(sq) || sq < 0) {
      return { error: 'Stock quantity must be a whole non-negative number.' };
    }
    stock_qty = sq;
  } else if (!isUpdate) {
    stock_qty = 0;
  }

  let reorder_level;
  if (data.reorder_level !== undefined && data.reorder_level !== '' && data.reorder_level !== null) {
    const rl = Number(data.reorder_level);
    if (!Number.isInteger(rl) || rl < 0) {
      return { error: 'Reorder level must be a whole non-negative number.' };
    }
    reorder_level = rl;
  } else if (!isUpdate) {
    reorder_level = 2;
  }

  if (category.length > 60) {
    return { error: 'Category must be 60 characters or fewer.' };
  }
  const hasReserved = data.reserved_qty !== undefined && data.reserved_qty !== null && data.reserved_qty !== '';
  const hasDamaged = data.damaged_qty !== undefined && data.damaged_qty !== null && data.damaged_qty !== '';
  const reserved_qty = hasReserved ? Number(data.reserved_qty) : (isUpdate ? undefined : 0);
  const damaged_qty = hasDamaged ? Number(data.damaged_qty) : (isUpdate ? undefined : 0);
  if (reserved_qty !== undefined && (!Number.isFinite(reserved_qty) || reserved_qty < 0 || !Number.isInteger(reserved_qty))) {
    return { error: 'Reserved stock must be a non-negative whole number.' };
  }
  if (damaged_qty !== undefined && (!Number.isFinite(damaged_qty) || damaged_qty < 0 || !Number.isInteger(damaged_qty))) {
    return { error: 'Damaged stock must be a non-negative whole number.' };
  }
  if ((reserved_qty || 0) + (damaged_qty || 0) > stock_qty) {
    return { error: 'Reserved plus damaged stock cannot exceed on-hand stock.' };
  }

  const active = data.active === undefined ? (isUpdate ? undefined : 1) : (data.active ? 1 : 0);
  const savings = Math.max(0, Number((mrp - offer_price).toFixed(2)));

  return {
    product: {
      product_code: rawCode || '',
      name,
      brand,
      model,
      category,
      mrp,
      store_price,
      online_price,
      offer_price,
      savings,
      warranty,
      free_offer,
      exchange_offer,
      key_features,
      stock_qty,
      reserved_qty,
      damaged_qty,
      reorder_level,
      active
    }
  };
}

const ALLOWED_MOVEMENT_TYPES = new Set([
  'restock',
  'sale',
  'reserve',
  'release',
  'damage',
  'repair',
  'adjustment'
]);

export function validateInventoryUpdate(data = {}) {
  const mode = data.mode === 'adjust' || (data.delta !== undefined && data.delta !== '') ? 'adjust' : 'set';
  const movement_type = String(data.movement_type || (mode === 'adjust' ? 'adjustment' : 'adjustment')).trim().toLowerCase();
  if (!ALLOWED_MOVEMENT_TYPES.has(movement_type)) {
    return { error: 'Invalid inventory movement type.' };
  }
  const note = String(data.note || '').trim().slice(0, 300);

  let delta;
  if (data.delta !== undefined && data.delta !== null && data.delta !== '') {
    delta = Number(data.delta);
    if (!Number.isFinite(delta) || !Number.isInteger(delta)) {
      return { error: 'Adjustment quantity must be a whole number.' };
    }
  }

  const parseNonNegInt = (raw, label) => {
    if (raw === undefined || raw === null || raw === '') return { value: undefined };
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
      return { error: `${label} must be a non-negative whole number.` };
    }
    return { value: n };
  };

  const stockRes = parseNonNegInt(data.stock_qty, 'On-hand stock');
  if (stockRes.error) return stockRes;
  const reservedRes = parseNonNegInt(data.reserved_qty, 'Reserved stock');
  if (reservedRes.error) return reservedRes;
  const damagedRes = parseNonNegInt(data.damaged_qty, 'Damaged stock');
  if (damagedRes.error) return damagedRes;
  const reorderRes = parseNonNegInt(data.reorder_level, 'Reorder level');
  if (reorderRes.error) return reorderRes;

  if (
    stockRes.value !== undefined &&
    reservedRes.value !== undefined &&
    damagedRes.value !== undefined &&
    reservedRes.value + damagedRes.value > stockRes.value
  ) {
    return { error: 'Reserved plus damaged stock cannot exceed on-hand stock.' };
  }

  if (
    mode === 'adjust' &&
    (delta === undefined || delta === 0) &&
    reservedRes.value === undefined &&
    damagedRes.value === undefined &&
    reorderRes.value === undefined
  ) {
    return { error: 'Enter an adjustment quantity or updated stock values.' };
  }

  return {
    adjustment: {
      mode,
      delta,
      movement_type,
      note,
      stock_qty: stockRes.value,
      reserved_qty: reservedRes.value,
      damaged_qty: damagedRes.value,
      reorder_level: reorderRes.value
    }
  };
}

/**
 * Validate showroom template payload.
 */
export function validateTemplate(data) {
  const name = String(data.name || '').trim();
  const base_style = String(data.base_style || 'shop-slip').trim();
  if (!name) return { error: 'Template name is required.' };
  if (name.length > 80) return { error: 'Template name must be 80 characters or fewer.' };
  if (!ALLOWED_THEMES.includes(base_style)) {
    return { error: `Invalid theme style. Allowed: ${ALLOWED_THEMES.join(', ')}` };
  }

  let rawCfg = data.config_json;
  if (typeof rawCfg === 'string') {
    try {
      rawCfg = JSON.parse(rawCfg);
    } catch {
      rawCfg = {};
    }
  }
  const cfgObj = rawCfg && typeof rawCfg === 'object' ? rawCfg : {};
  const nameSize = Math.min(13, Math.max(8.5, Number(cfgObj.nameSize) || 10.5));
  const align = cfgObj.align === 'left' ? 'left' : 'center';
  const showLogo = cfgObj.showLogo === undefined ? true : Boolean(cfgObj.showLogo);
  const showSku = cfgObj.showSku === undefined ? false : Boolean(cfgObj.showSku);
  const showMrp = cfgObj.showMrp === undefined ? true : Boolean(cfgObj.showMrp);
  const showOurPrice = cfgObj.showOurPrice === undefined ? true : Boolean(cfgObj.showOurPrice);
  const showFreeOffer = cfgObj.showFreeOffer === undefined ? true : Boolean(cfgObj.showFreeOffer);
  const showFeatures = cfgObj.showFeatures === undefined ? true : Boolean(cfgObj.showFeatures);
  const badgeText = String(cfgObj.badgeText || '').trim().slice(0, 24);

  return {
    template: {
      name,
      base_style,
      config_json: JSON.stringify({
        nameSize,
        align,
        showLogo,
        showSku,
        showMrp,
        showOurPrice,
        showFreeOffer,
        showFeatures,
        badgeText
      }),
      is_default: data.is_default ? 1 : 0
    }
  };
}

/**
 * Validate and normalize an invoice record and calculate authoritative totals.
 */
export function validateInvoice(data) {
  const invoiceNo = data.invoiceNo !== undefined ? String(data.invoiceNo).trim() : '';
  if (invoiceNo && invoiceNo.length > 24) {
    return { error: 'Invoice number must be 24 characters or fewer.' };
  }

  const invoiceDate = String(data.invoiceDate || '').trim();
  const custName = String(data.custName || '').trim();
  const custAddress = String(data.custAddress || '').trim();
  const custPhone = String(data.custPhone || '').trim();

  const sgstRate = Number(data.sgstRate ?? 9);
  const cgstRate = Number(data.cgstRate ?? 9);
  const igstRate = Number(data.igstRate ?? 0);
  for (const [label, r] of [['SGST', sgstRate], ['CGST', cgstRate], ['IGST', igstRate]]) {
    if (!Number.isFinite(r) || r < 0 || r > 100) {
      return { error: `${label} percentage must be between 0 and 100.` };
    }
  }

  const rawItems = Array.isArray(data.items) ? data.items : [];
  const items = [];
  let taxableValue = 0;

  for (const it of rawItems) {
    const desc = String(it.desc || '').trim();
    const model = String(it.model || '').trim();
    const serial = String(it.serial || '').trim();
    const qty = Number(it.qty || 0);
    const rate = Number(it.rate || 0);
    if (!Number.isFinite(qty) || qty < 0) return { error: 'Item quantity must be non-negative.' };
    if (!Number.isFinite(rate) || rate < 0) return { error: 'Item rate must be non-negative.' };
    if (desc || model || serial || qty > 0 || rate > 0) {
      const amt = Number((qty * rate).toFixed(2));
      taxableValue += amt;
      items.push({ desc, model, serial, qty, rate });
    }
  }

  taxableValue = Number(taxableValue.toFixed(2));
  const sgstAmt = taxableValue * (sgstRate / 100);
  const cgstAmt = taxableValue * (cgstRate / 100);
  const igstAmt = taxableValue * (igstRate / 100);
  const grandTotal = Number((taxableValue + sgstAmt + cgstAmt + igstAmt).toFixed(2));

  return {
    invoice: {
      invoiceNo,
      invoiceDate,
      custName,
      custAddress,
      custPhone,
      sgstRate,
      cgstRate,
      igstRate,
      taxableValue,
      grandTotal,
      amountInWords: String(data.amountInWords || '').trim(),
      items,
      shopMeta: data.shopMeta && typeof data.shopMeta === 'object' ? data.shopMeta : {},
      bankMeta: data.bankMeta && typeof data.bankMeta === 'object' ? data.bankMeta : {}
    }
  };
}

/**
 * Translate raw database or constraint errors into safe client messages.
 */
export function toSafeError(err) {
  const msg = String(err && err.message ? err.message : err || 'Request failed');
  if (msg.includes('UNIQUE constraint failed')) {
    if (msg.includes('product_code')) return { status: 409, error: 'A product with that SKU / Product Code already exists.' };
    if (msg.includes('username')) return { status: 409, error: 'Username already exists.' };
    if (msg.includes('invoice_no')) return { status: 409, error: 'Invoice number already exists. Please use a unique invoice number.' };
    if (msg.includes('inventory.product_id')) return { status: 409, error: 'Inventory record already exists for this product.' };
    return { status: 409, error: 'Duplicate record conflict.' };
  }
  if (msg.includes('SQLITE_')) {
    return { status: 500, error: 'Database operation could not be completed. Please try again.' };
  }
  return { status: err && err.status ? err.status : 500, error: msg };
}
