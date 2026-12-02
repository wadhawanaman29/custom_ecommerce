// Product CSV import — reads the file WooCommerce makes under Products → Export (any WooCommerce
// site), and the file this dashboard exports from the Products list. Follows the rules of
// WooCommerce's own importer (WC_Product_CSV_Importer):
//   Published 1 / 0 / -1 → publish / private / draft · "In stock?" 1 / 0 / backorder
//   lists are comma separated, "\," is a literal comma · Categories "Parent > Child"
//   Parent / Upsells / Cross-sells / Grouped products: "id:123" or a SKU
//   "Attribute N name|value(s)|visible|global|default", "Download N ID|name|URL", "Meta: key"
// Matching: by ID then SKU (files from this site) or by SKU only (files from another site, whose
// IDs mean nothing here). Existing products are skipped unless "update existing" is on.
const prisma = require('../../db');
const { store } = require('../../lib/options');
const { slugify, uniqueSlug } = require('../../lib/slug');
const svc = require('../product');

// ───────── CSV ─────────
function parseCsv(text) {
  const s = String(text).replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// ───────── column mapping ─────────
// WooCommerce export labels (units in brackets are stripped) + this dashboard's export labels
const COLUMNS = {
  'id': 'id', 'type': 'type', 'sku': 'sku', 'gtin, upc, ean, or isbn': 'global_unique_id', 'name': 'name',
  'published': 'published', 'status': 'status', 'is featured?': 'featured', 'visibility in catalog': 'catalog_visibility',
  'short description': 'short_description', 'description': 'description',
  'date sale price starts': 'date_on_sale_from', 'date sale price ends': 'date_on_sale_to',
  'tax status': 'tax_status', 'tax class': 'tax_class', 'in stock?': 'stock_status', 'stock': 'stock_quantity',
  'low stock amount': 'low_stock_amount', 'backorders allowed?': 'backorders', 'sold individually?': 'sold_individually',
  'weight': 'weight', 'length': 'length', 'width': 'width', 'height': 'height',
  'allow customer reviews?': 'reviews_allowed', 'purchase note': 'purchase_note',
  'sale price': 'sale_price', 'regular price': 'regular_price', 'categories': 'categories', 'tags': 'tags',
  'tags (space separated)': 'tags_spaces', 'shipping class': 'shipping_class', 'images': 'images',
  'download limit': 'download_limit', 'download expiry days': 'download_expiry', 'parent': 'parent',
  'grouped products': 'grouped_products', 'upsells': 'upsells', 'cross-sells': 'cross_sells',
  'external url': 'external_url', 'button text': 'button_text', 'position': 'menu_order', 'brands': 'brands',
  // this dashboard's extra export columns
  'access level': 'x_access_level', 'synced to meta catalog': 'x_fb_sync', 'seo title': 'x_seo_title', 'meta description': 'x_seo_desc',
};
function mapHeader(h) {
  const raw = String(h).replace(/^﻿/, '').trim();
  let m = raw.match(/^Attribute (\d+) (name|value\(s\)|visible|global|default)$/i);
  if (m) return { attr: Number(m[1]), part: m[2].toLowerCase().replace('value(s)', 'value') };
  m = raw.match(/^Download (\d+) (ID|name|URL)$/i);
  if (m) return { download: Number(m[1]), part: m[2].toLowerCase() };
  m = raw.match(/^Meta: (.+)$/i);
  if (m) return { meta: m[1] };
  const key = COLUMNS[raw.toLowerCase().replace(/\s*\([^)]*\)\s*$/, '')];
  return key ? { key } : null;
}

// ───────── value parsing (WooCommerce rules) ─────────
const unescape = (v) => (["'=", "'+", "'-", "'@"].includes(String(v).slice(0, 2)) ? String(v).slice(1) : String(v));
const explode = (v, sep = ',') => String(v).replace(/\\,/g, '::separator::').split(sep)
  .map((x) => x.replace(/::separator::/g, ',').trim()).filter((x) => x !== '');
const toBool = (v) => (v === '1' || /^(yes|true)$/i.test(v) ? true : v === '0' || /^(no|false)$/i.test(v) ? false : null);
const num = (v) => { const t = unescape(v).trim(); return t === '' ? '' : (Number.isNaN(Number(t)) ? null : t); };
const dateOnly = (v) => { const t = String(v).trim(); if (!t) return null; const d = new Date(t.replace(' ', 'T')); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };
const maybeJson = (v) => { const t = String(v).trim(); if (!/^[[{]/.test(t)) return v; try { return JSON.parse(t); } catch { return v; } };

// ───────── lookups / term creation (cached per import) ─────────
function makeResolver({ dryRun }) {
  const cache = new Map();
  const memo = async (key, fn) => { if (!cache.has(key)) cache.set(key, await fn()); return cache.get(key); };
  const stats = { created: { categories: 0, tags: 0, brands: 0, attributes: 0, shippingClasses: 0 } };

  async function termByName(model, name, parentId, statKey) {
    return memo(`${model}:${parentId ?? ''}:${name.toLowerCase()}`, async () => {
      const where = { name };
      if (parentId !== undefined) where.parentId = parentId || null;
      let row = await prisma[model].findFirst({ where });
      if (!row) {
        // stored names are HTML-escaped like WordPress ("&amp;")
        row = await prisma[model].findFirst({ where: { ...where, name: name.replace(/&(?!amp;)/g, '&amp;') } });
      }
      if (row) return row.id;
      stats.created[statKey]++;
      if (dryRun) return -1;
      const slug = await uniqueSlug(name, async (s) => !!(await prisma[model].findFirst({ where: { slug: s }, select: { id: true } })));
      const data = { name: name.replace(/&(?!amp;)/g, '&amp;'), slug, description: '' };
      if (parentId !== undefined) data.parentId = parentId || null;
      return (await prisma[model].create({ data })).id;
    });
  }
  // Categories → one candidate list per path. Normally one id; several when the store has sibling
  // categories with the same name (resolved against the product's current categories later).
  async function categories(value) {
    const groups = [];
    for (const path of explode(unescape(value))) {
      const names = path.split('>').map((x) => x.trim()).filter(Boolean);
      let parent = 0;
      for (const name of names.slice(0, -1)) parent = await termByName('productCategory', name, parent, 'categories');
      const last = names[names.length - 1];
      if (!last) continue;
      const twins = parent < 0 ? [] : await memo(`cat-twins:${parent}:${last.toLowerCase()}`, async () => (await prisma.productCategory.findMany({
        where: { parentId: parent || null, name: { in: [last, last.replace(/&(?!amp;)/g, '&amp;')] } }, select: { id: true }, orderBy: { id: 'asc' },
      })).map((c) => c.id));
      groups.push(twins.length ? twins : [await termByName('productCategory', last, parent, 'categories')]);
    }
    return groups;
  }
  const names = async (model, value, statKey, sep) => {
    const ids = [];
    for (const n of explode(unescape(value), sep)) ids.push(await termByName(model, n, undefined, statKey));
    return ids;
  };
  async function shippingClass(value) {
    const v = unescape(value).trim();
    if (!v) return '';
    return memo(`sc:${v.toLowerCase()}`, async () => {
      const row = await prisma.shippingClass.findFirst({ where: { OR: [{ slug: v }, { name: v }] } });
      if (row) return row.slug;
      stats.created.shippingClasses++;
      if (dryRun) return slugify(v);
      return (await prisma.shippingClass.create({ data: { name: v, slug: slugify(v), description: '' } })).slug;
    });
  }
  // Images: an existing media row with the same file (URL under /uploads/, or file name), else the
  // URL is registered as a remote image (like a REST "src")
  async function images(value) {
    const out = [];
    for (const ref of explode(value)) {
      const hit = await memo(`img:${ref}`, async () => {
        const rel = ref.includes('/wp-content/uploads/') ? ref.split('/wp-content/uploads/')[1].split('?')[0] : null;
        const m = await prisma.media.findFirst({
          where: rel ? { OR: [{ path: rel }, { path: ref }] } : (ref.includes('://') ? { path: ref } : { fileName: ref }),
          select: { id: true },
        });
        return m ? m.id : null;
      });
      if (hit) out.push({ id: hit });
      else if (ref.includes('://')) out.push({ src: ref });
    }
    return out;
  }
  // "id:123" or a SKU → product id (null if not found). "id:" uses the file's IDs: a product created
  // earlier in this import under a new ID is found through idMap. Misses are not cached (the product
  // may be created by a later row).
  const idMap = new Map();
  const hits = new Map();
  async function relative(ref, { skuOnly }) {
    const v = String(ref).trim();
    if (!v) return null;
    const m = v.match(/^id:(\d+)$/);
    if (m && idMap.has(Number(m[1]))) return idMap.get(Number(m[1]));
    const key = m ? `pid:${m[1]}` : `sku:${v}`;
    if (hits.has(key)) return hits.get(key);
    let id = null;
    if (m) id = skuOnly ? null : ((await prisma.product.findUnique({ where: { id: Number(m[1]) }, select: { id: true } })) || {}).id || null;
    else id = ((await prisma.product.findFirst({ where: { sku: v }, select: { id: true } })) || {}).id || null;
    if (id) hits.set(key, id);
    return id;
  }
  async function globalAttribute(name) {
    return memo(`attr:${name.toLowerCase()}`, async () => {
      const slug = slugify(name.replace(/^pa_/, ''));
      let a = await prisma.attribute.findFirst({ where: { OR: [{ name }, { slug }] } });
      if (!a) {
        stats.created.attributes++;
        if (dryRun) return { id: -1, name };
        a = await prisma.attribute.create({ data: { name, slug } });
      }
      return { id: a.id, name: a.name };
    });
  }
  async function ensureAttributeTerms(attributeId, values) {
    if (dryRun || attributeId < 1) return;
    for (const v of values) {
      await memo(`aterm:${attributeId}:${v.toLowerCase()}`, async () => {
        const t = await prisma.attributeTerm.findFirst({ where: { attributeId, name: v }, select: { id: true } });
        if (t) return t.id;
        const slug = await uniqueSlug(v, async (s) => !!(await prisma.attributeTerm.findFirst({ where: { attributeId, slug: s }, select: { id: true } })));
        return (await prisma.attributeTerm.create({ data: { attributeId, name: v, slug, description: '' } })).id;
      });
    }
  }
  // A product made by this import (in a test run: a placeholder id < 0) is found by later rows
  const remember = (fileId, sku, id) => { if (fileId) idMap.set(fileId, id); if (sku) hits.set(`sku:${sku}`, id); };
  return { categories, names, shippingClass, images, relative, globalAttribute, ensureAttributeTerms, stats, remember };
}

// One CSV row → { match, body, isVariation, parentRef, priceText }
async function rowToBody(rec, R, opts) {
  const f = rec.fields;
  const body = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(f, k);
  const priceText = {};

  if (has('type')) {
    const parts = explode(f.type).map((x) => x.toLowerCase());
    body.downloadable = parts.includes('downloadable');
    body.virtual = parts.includes('virtual');
    body.type = parts.find((x) => !['downloadable', 'virtual'].includes(x)) || 'simple';
  }
  for (const k of ['name', 'short_description', 'description', 'purchase_note', 'catalog_visibility', 'external_url', 'button_text']) {
    if (has(k)) body[k] = k.endsWith('description') ? String(f[k]).replace(/\\n/g, '\n') : String(f[k]);
  }
  if (has('sku')) body.sku = unescape(f.sku).trim();
  if (has('global_unique_id')) body.global_unique_id = unescape(f.global_unique_id).trim();
  if (has('published') && String(f.published).trim() !== '') {
    let p = unescape(f.published).trim().toLowerCase();
    p = p === 'true' ? 1 : p === 'false' ? -1 : parseInt(p, 10);
    body.status = { '-1': 'draft', 0: 'private', 1: 'publish' }[p] || 'draft';
    if (body.type === 'variation' && p === -1) body.status = 'publish';
  }
  if (has('status') && String(f.status).trim()) body.status = String(f.status).trim();
  for (const k of ['featured', 'sold_individually', 'reviews_allowed']) if (has(k) && toBool(f[k]) !== null) body[k] = toBool(f[k]);
  if (has('tax_status') && f.tax_status !== '') {
    const t = unescape(f.tax_status).trim().toLowerCase();
    body.tax_status = t === 'true' ? 'taxable' : t === 'false' ? 'none' : t;
  }
  if (has('tax_class')) body.tax_class = String(f.tax_class).trim();
  if (has('stock_quantity')) {
    const q = unescape(f.stock_quantity).trim();
    if (q === '') body.manage_stock = false;
    else { body.manage_stock = true; body.stock_quantity = parseInt(q, 10) || 0; }
  }
  if (has('stock_status') && String(f.stock_status).trim() !== '') {
    const v = String(f.stock_status).trim().toLowerCase();
    body.stock_status = v === 'backorder' ? 'onbackorder' : (toBool(v) === false ? 'outofstock' : 'instock');
  }
  if (has('low_stock_amount')) body.low_stock_amount = String(f.low_stock_amount).trim() === '' ? '' : parseInt(f.low_stock_amount, 10);
  if (has('backorders')) {
    const v = String(f.backorders).trim().toLowerCase();
    body.backorders = v === 'notify' ? 'notify' : toBool(v) ? 'yes' : 'no';
  }
  for (const k of ['regular_price', 'sale_price']) {
    if (!has(k)) continue;
    const v = num(f[k]);
    if (v === null) throw new Error(`${k === 'sale_price' ? 'Sale' : 'Regular'} price "${f[k]}" is not a number.`);
    body[k] = v;
    if (v !== '') priceText[k] = v;
  }
  if (has('weight')) body.weight = String(f.weight).trim();
  if (['length', 'width', 'height'].some(has)) {
    body.dimensions = {};
    for (const k of ['length', 'width', 'height']) if (has(k)) body.dimensions[k] = String(f[k]).trim();
  }
  if (has('date_on_sale_from')) body.date_on_sale_from = dateOnly(f.date_on_sale_from);
  if (has('date_on_sale_to')) body.date_on_sale_to = dateOnly(f.date_on_sale_to);
  if (has('menu_order') && String(f.menu_order).trim() !== '') body.menu_order = parseInt(f.menu_order, 10) || 0;
  if (has('download_limit') && String(f.download_limit).trim() !== '') body.download_limit = parseInt(f.download_limit, 10);
  if (has('download_expiry') && String(f.download_expiry).trim() !== '') body.download_expiry = parseInt(f.download_expiry, 10);

  if (has('categories')) body.categoryGroups = await R.categories(f.categories);
  if (has('tags')) body.tags = (await R.names('productTag', f.tags, 'tags')).map((id) => ({ id }));
  if (has('tags_spaces')) body.tags = (await R.names('productTag', f.tags_spaces, 'tags', ' ')).map((id) => ({ id }));
  if (has('brands')) body.brands = (await R.names('productBrand', f.brands, 'brands')).map((id) => ({ id }));
  if (has('shipping_class')) body.shipping_class = await R.shippingClass(f.shipping_class);
  if (has('images')) body.images = await R.images(f.images);
  for (const [col, key] of [['upsells', 'upsell_ids'], ['cross_sells', 'cross_sell_ids'], ['grouped_products', 'grouped_products']]) {
    if (!has(col)) continue;
    const ids = [];
    for (const ref of explode(unescape(f[col]))) { const id = await R.relative(ref, opts); if (id) ids.push(id); }
    body[key] = ids;
  }

  // Attributes
  const attrs = Object.keys(rec.attrs).sort((a, b) => a - b).map((n) => rec.attrs[n]).filter((a) => a.name);
  if (attrs.length) {
    const isVar = body.type === 'variation';
    const list = [];
    const defaults = [];
    for (let i = 0; i < attrs.length; i++) {
      const a = attrs[i];
      const values = a.value === undefined ? [] : explode(unescape(a.value));
      const isGlobal = toBool(String(a.global ?? '')) === true;
      const g = isGlobal ? await R.globalAttribute(a.name) : null;
      if (g) await R.ensureAttributeTerms(g.id, values);
      if (isVar) list.push({ id: g && g.id > 0 ? g.id : 0, name: g ? g.name : a.name, option: values[0] || '' });
      else list.push({ id: g && g.id > 0 ? g.id : 0, name: g ? g.name : a.name, options: values, position: i, visible: toBool(String(a.visible ?? '1')) !== false, variation: body.type === 'variable' });
      if (a.default) defaults.push({ id: g && g.id > 0 ? g.id : 0, name: g ? g.name : a.name, option: a.default });
    }
    body.attributes = list;
    if (defaults.length) body.default_attributes = defaults;
  }
  // Downloads
  const downloads = Object.keys(rec.downloads).sort((a, b) => a - b).map((n) => rec.downloads[n]).filter((d) => d.url);
  if (downloads.length) body.downloads = downloads.map((d) => ({ id: d.id || undefined, name: d.name || '', file: d.url }));

  // Meta (+ this dashboard's extra columns, which are meta too)
  const meta = Object.entries(rec.meta).map(([key, value]) => ({ key, value: maybeJson(value) }));
  // soft: the export writes these for every product; a blank/default value only matters when the
  // product already has the field (otherwise importing would add empty fields)
  if (has('x_access_level')) meta.push({ key: 'acf:product_access_level', value: String(f.x_access_level).trim(), soft: '' });
  if (has('x_seo_title')) meta.push({ key: '_yoast_wpseo_title', value: String(f.x_seo_title), soft: '' });
  if (has('x_seo_desc')) meta.push({ key: '_yoast_wpseo_metadesc', value: String(f.x_seo_desc), soft: '' });
  if (has('x_fb_sync')) meta.push({ key: '_wc_facebook_sync_enabled', value: String(f.x_fb_sync).trim() === 'no' ? 'no' : 'yes', soft: 'yes' });
  if (meta.length) body.meta_data = meta;

  const fileId = has('id') ? parseInt(f.id, 10) || null : null;
  const id = opts.skuOnly ? null : fileId;
  return { fileId, id, sku: body.sku || null, body, isVariation: body.type === 'variation', parentRef: has('parent') ? String(f.parent).trim() : '', priceText };
}

// Split rows into records: { line, fields: {key: value}, attrs: {n: {name,value,...}}, downloads, meta }
function toRecords(rows) {
  const [header, ...data] = rows;
  if (!header) throw new Error('The file is empty.');
  const map = header.map(mapHeader);
  if (!map.some((m) => m && (m.key === 'name' || m.key === 'sku' || m.key === 'id'))) {
    throw new Error('This does not look like a product CSV: it needs at least a Name, SKU or ID column.');
  }
  const unknown = header.filter((h, i) => !map[i] && String(h).trim());
  const records = data.map((cells, idx) => {
    const rec = { line: idx + 2, fields: {}, attrs: {}, downloads: {}, meta: {} };
    map.forEach((m, i) => {
      if (!m) return;
      const v = cells[i] === undefined ? '' : cells[i];
      if (m.key) rec.fields[m.key] = v;
      else if (m.attr) (rec.attrs[m.attr] = rec.attrs[m.attr] || {})[m.part] = v;
      else if (m.download) (rec.downloads[m.download] = rec.downloads[m.download] || {})[m.part] = v;
      else if (m.meta && v !== '') rec.meta[m.meta] = v;
    });
    return rec;
  });
  return { records, unknown };
}

// Runs the import. opts: { updateExisting, skuOnly, dryRun }. ctx: jobs ctx (log, progress)
async function importProductsCsv(text, opts, ctx) {
  const { records, unknown } = toRecords(parseCsv(text));
  if (unknown.length) ctx.log(`Ignored columns: ${unknown.join(', ')}`);
  ctx.log(`${records.length} rows · ${opts.updateExisting ? 'update existing products' : 'skip existing products'} · match by ${opts.skuOnly ? 'SKU only' : 'ID, then SKU'}${opts.dryRun ? ' · TEST RUN (nothing is saved)' : ''}`);
  const s = await store();
  const R = makeResolver(opts);
  const result = { created: 0, updated: 0, skipped: 0, failed: 0, rows: [] };
  const report = (rec, action, product, message = '') => {
    result[action]++;
    if (result.rows.length < 1000) result.rows.push({ line: rec.line, action, id: product ? product.id : null, name: product ? product.name : (rec.fields.name || rec.fields.sku || ''), message });
    if (action === 'failed' || (action === 'skipped' && message)) ctx.log(`Row ${rec.line}: ${action} — ${message}`);
  };

  const process = async (rec, deferred) => {
    let parsed;
    try { parsed = await rowToBody(rec, R, opts); } catch (e) { report(rec, 'failed', null, e.message); return; }
    const { fileId, id, sku, body, isVariation, parentRef, priceText } = parsed;
    let existing = null;
    if (id) existing = await prisma.product.findUnique({ where: { id } });
    if (!existing && sku) existing = await prisma.product.findFirst({ where: { sku } });
    if (existing && !opts.updateExisting) { report(rec, 'skipped', existing, `A product with this ${id && existing.id === id ? 'ID' : 'SKU'} already exists.`); return; }
    if (!existing && id && opts.updateExisting && !sku) { report(rec, 'skipped', null, `No product with ID ${id} to update.`); return; }
    if (!existing && !body.name && !isVariation) { report(rec, 'failed', null, 'A new product needs a name.'); return; }

    let parent = null;
    if (isVariation || (existing && existing.type === 'variation')) {
      const pid = parentRef ? await R.relative(parentRef, opts) : existing && existing.parentId;
      if (pid && pid < 0) parent = { id: pid, name: '' }; // created earlier in this test run
      else parent = pid ? await prisma.product.findUnique({ where: { id: pid } }) : null;
      if (!parent) {
        if (deferred) { deferred.push(rec); return; } // parent may come later in the file
        report(rec, 'failed', null, `Parent product "${parentRef}" not found.`); return;
      }
    }
    if (opts.dryRun) {
      if (!existing) R.remember(fileId, sku, -(rec.line)); // lets later rows find this parent in a test run
      report(rec, existing ? 'updated' : 'created', existing || { id: null, name: body.name || sku });
      return;
    }
    if (body.categoryGroups) {
      // same-named sibling categories: keep the ones the product already has, each used once
      const current = existing ? (await prisma.product.findUnique({ where: { id: existing.id }, select: { categories: { select: { id: true } } } })).categories.map((c) => c.id) : [];
      const chosen = [];
      for (const g of body.categoryGroups) {
        const pick = g.find((id) => current.includes(id) && !chosen.includes(id)) || g.find((id) => !chosen.includes(id)) || g[0];
        if (!chosen.includes(pick)) chosen.push(pick);
      }
      body.categories = chosen.map((id) => ({ id }));
      delete body.categoryGroups;
    }
    if (body.meta_data) {
      const keys = new Set((Array.isArray(existing && existing.meta) ? existing.meta : []).map((m) => m.key));
      body.meta_data = body.meta_data
        .filter((m) => m.soft === undefined || keys.has(m.key) || m.value !== m.soft)
        .map(({ soft, ...m }) => m); // eslint-disable-line no-unused-vars
      if (!body.meta_data.length) delete body.meta_data;
    }
    // A file from this store keeps its product IDs when they are free (WooCommerce does the same)
    const forceId = !existing && id ? id : null;
    try {
      let saved;
      if (parent) {
        const { type, categories, tags, brands, images, ...vbody } = body; // eslint-disable-line no-unused-vars
        if (images && images.length) vbody.image = images[0];
        saved = await svc.createOrUpdateVariation(parent, vbody, s, existing, { forceId });
      } else {
        saved = await svc.createOrUpdateProduct(body, s, existing, { forceId });
      }
      R.remember(fileId, saved.sku || sku, saved.id);
      const text = {};
      if (priceText.regular_price) text.regularPriceText = priceText.regular_price;
      if (priceText.sale_price) text.salePriceText = priceText.sale_price;
      if (Object.keys(text).length) await prisma.product.update({ where: { id: saved.id }, data: text });
      report(rec, existing ? 'updated' : 'created', saved);
    } catch (e) {
      report(rec, 'failed', existing, e.message);
    }
  };

  const deferred = [];
  for (let i = 0; i < records.length; i++) {
    await process(records[i], deferred);
    ctx.progress(i + 1, records.length);
  }
  for (const rec of deferred) await process(rec, null);
  result.termsCreated = R.stats.created;
  ctx.log(`${opts.dryRun ? 'Test run: would create' : 'Created'} ${result.created}, ${opts.dryRun ? 'would update' : 'updated'} ${result.updated}, skipped ${result.skipped}, failed ${result.failed}`);
  const t = R.stats.created;
  const newTerms = Object.entries(t).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`);
  if (newTerms.length) ctx.log(`${opts.dryRun ? 'Would create' : 'Created'} ${newTerms.join(', ')}`);
  return result;
}

module.exports = { importProductsCsv, parseCsv, mapHeader };
