// WooCommerce object ports: $product->get_data(), stock/checkout validation and the plugin's
// product helpers (getProductExtraTags, getProductOfferForSales__, getProductCustomFields,
// getRealtedProductInfo, getMetaDataForProduct, …).
const prisma = require('../../../db');
const { price: fmtPrice } = require('../../../lib/format');
const acf = require('./acf');
const media = require('./media');
const { list, metaGet } = require('./meta');
const { wcDateTime, phpDate, fromLocal } = require('./dates');
const { FRONTEND_APP_URL } = require('./wp');

// Everything get_data() needs
const productInclude = {
  categories: { select: { id: true, name: true, slug: true, parentId: true } },
  tags: { select: { id: true } },
  brands: { select: { id: true } },
  images: { select: { mediaId: true, position: true }, orderBy: { position: 'asc' } },
  attributes: { orderBy: { position: 'asc' } },
};

const ids = (v) => (Array.isArray(v) ? v.map(Number).filter(Boolean) : []);
const sanitizeTitle = (s) => String(s || '').toLowerCase().trim().replace(/[^a-z0-9_\s-]/g, '').replace(/[\s-]+/g, '-');

let attrSlugs = null;
async function attributeSlugs() {
  if (!attrSlugs) attrSlugs = new Map((await prisma.attribute.findMany({ select: { id: true, slug: true } })).map((a) => [a.id, a.slug]));
  return attrSlugs;
}

async function loadProduct(idOrSlug, extraWhere = {}) {
  if (idOrSlug === null || idOrSlug === undefined || idOrSlug === '') return null;
  const where = /^\d+$/.test(String(idOrSlug)) ? { id: Number(idOrSlug), ...extraWhere } : { slug: String(idOrSlug), ...extraWhere };
  return prisma.product.findFirst({ where, include: productInclude });
}
// wc_get_product($id): null for missing/trashed
const wcGetProduct = (id) => loadProduct(id, { status: { not: 'trash' } });

async function loadProducts(idList, extraWhere = {}) {
  const want = ids(idList);
  if (!want.length) return [];
  const rows = await prisma.product.findMany({ where: { id: { in: want }, ...extraWhere }, include: productInclude });
  const byId = new Map(rows.map((r) => [r.id, r]));
  return want.map((id) => byId.get(id)).filter(Boolean);
}

function imageIds(p) {
  const imgs = (p.images || []).map((i) => i.mediaId);
  return { imageId: imgs[0] ? String(imgs[0]) : '', gallery: imgs.slice(1) };
}

// meta_data as WC_Meta_Data objects (ACF fields under their own name, raw values)
function metaData(p) {
  return list(p.meta).map((m, i) => ({ id: m.id ?? i + 1, key: m.key && m.key.startsWith('acf:') ? m.key.slice(4) : m.key, value: m.value }));
}

const isOnSale = (p, now = new Date()) => {
  if (p.salePrice === null || p.salePrice === undefined) return false;
  if (p.regularPrice !== null && Number(p.salePrice) >= Number(p.regularPrice)) return false;
  if (p.dateOnSaleFrom && p.dateOnSaleFrom > now) return false;
  if (p.dateOnSaleTo && p.dateOnSaleTo < now) return false;
  return true;
};

// $product->get_data()
async function productData(p) {
  if (!p) return null;
  const slugs = await attributeSlugs();
  const { imageId, gallery } = imageIds(p);
  const attributes = {};
  for (const a of p.attributes || []) attributes[a.attributeId ? `pa_${slugs.get(a.attributeId) || a.attributeId}` : sanitizeTitle(a.name)] = {};
  return {
    id: p.id,
    name: p.name,
    slug: p.slug,
    date_created: wcDateTime(p.createdAt),
    date_modified: wcDateTime(p.updatedAt),
    status: p.status,
    featured: !!p.featured,
    catalog_visibility: p.catalogVisibility,
    description: p.description,
    short_description: p.shortDescription,
    sku: p.sku || '',
    global_unique_id: p.globalUniqueId || '',
    price: fmtPrice(p.price, p.priceText),
    regular_price: fmtPrice(p.regularPrice, p.regularPriceText),
    sale_price: fmtPrice(p.salePrice, p.salePriceText),
    date_on_sale_from: wcDateTime(p.dateOnSaleFrom),
    date_on_sale_to: wcDateTime(p.dateOnSaleTo),
    total_sales: p.totalSales || 0,
    tax_status: p.taxStatus,
    tax_class: p.taxClass || '',
    manage_stock: !!p.manageStock,
    stock_quantity: p.manageStock ? p.stockQuantity : null,
    stock_status: p.stockStatus,
    backorders: p.backorders,
    low_stock_amount: p.lowStockAmount ?? '',
    sold_individually: !!p.soldIndividually,
    weight: p.weight || '',
    length: p.length || '',
    width: p.width || '',
    height: p.height || '',
    upsell_ids: ids(p.upsellIds),
    cross_sell_ids: ids(p.crossSellIds),
    parent_id: p.parentId || 0,
    reviews_allowed: !!p.reviewsAllowed,
    purchase_note: p.purchaseNote || '',
    attributes: Object.keys(attributes).length ? attributes : [],
    default_attributes: Array.isArray(p.defaultAttributes) && p.defaultAttributes.length ? p.defaultAttributes : [],
    menu_order: p.menuOrder || 0,
    post_password: '',
    virtual: !!p.virtual,
    downloadable: !!p.downloadable,
    category_ids: [...(p.categories || [])].sort((a, b) => a.name.localeCompare(b.name)).map((c) => c.id), // WC orders terms by name
    tag_ids: (p.tags || []).map((t) => t.id),
    brand_ids: (p.brands || []).map((b) => b.id),
    shipping_class_id: p.shippingClassId || 0,
    downloads: Array.isArray(p.downloads) ? p.downloads : [],
    image_id: imageId,
    gallery_image_ids: gallery,
    download_limit: p.downloadLimit ?? -1,
    download_expiry: p.downloadExpiry ?? -1,
    rating_counts: [],
    average_rating: String(Number(p.averageRating || 0)),
    review_count: p.ratingCount || 0,
    cogs_value: null,
    meta_data: metaData(p),
  };
}

// $product->get_attribute('pa_manufacturer') → "Name, Name"
async function getAttribute(p, taxonomy) {
  const slugs = await attributeSlugs();
  const slug = String(taxonomy).replace(/^pa_/, '');
  const a = (p.attributes || []).find((x) => (x.attributeId ? slugs.get(x.attributeId) === slug : sanitizeTitle(x.name) === slug));
  return a ? (Array.isArray(a.options) ? a.options : []).join(', ') : '';
}

// Terms of a taxonomy attribute on a product ($product->get_attributes()['pa_x']['options'] are term
// IDs in WooCommerce; here options hold names, resolved to AttributeTerm rows in option order)
async function attributeTerms(p, taxonomy) {
  const slug = String(taxonomy).replace(/^pa_/, '');
  const attr = await prisma.attribute.findUnique({ where: { slug } });
  if (!attr) return [];
  const pa = (p.attributes || []).find((x) => x.attributeId === attr.id);
  const names = pa && Array.isArray(pa.options) ? pa.options.map(String) : [];
  if (!names.length) return [];
  const terms = await prisma.attributeTerm.findMany({ where: { attributeId: attr.id, name: { in: names } } });
  return names.map((n) => terms.find((t) => t.name === n)).filter(Boolean);
}

// getProductExtraTags($product->get_data())
async function productExtraTags(p, data) {
  const tags = [];
  const top = await acf.getField('show_gr8_health_nutritionlist_top_pick', acf.product(p));
  if (top && !(Array.isArray(top) && !top.length)) tags.push('nutritionlist_top_pick');
  const d = data || { regular_price: fmtPrice(p.regularPrice, p.regularPriceText), sale_price: fmtPrice(p.salePrice, p.salePriceText), stock_status: p.stockStatus };
  const regular = parseFloat(d.regular_price) || 0;
  const sale = parseFloat(d.sale_price) || 0;
  if (regular > sale && sale) tags.push('sale');
  if (d.stock_status === 'outofstock') tags.push('outofstock');
  if (p.createdAt && (Date.now() - new Date(p.createdAt).getTime()) / 86400000 < 7) tags.push('new');
  return tags;
}

// getProductOfferForSales__(): the current "offers" post flagged for product badges (cached briefly)
let offerCache = null;
async function productOfferForSales() {
  if (offerCache && offerCache.at > Date.now() - 30000) return offerCache.value;
  const today = phpDate('Ymd');
  const posts = await prisma.post.findMany({ where: { type: 'offers', status: 'publish' }, orderBy: { createdAt: 'desc' } });
  const out = [];
  for (const o of posts) {
    const obj = acf.post(o);
    const start = String(await acf.getField('offer_start_date', obj, false) || '');
    const end = String(await acf.getField('offer_end_date', obj, false) || '');
    const flags = await acf.getField('offer_for__prodcuts', obj, false);
    const productImgRaw = await acf.getField('product_offer_image', obj, false);
    if (!(start && start <= today && end && end >= today)) continue;
    if (!JSON.stringify(flags || '').includes('show_on_products_except_sold')) continue;
    if (productImgRaw === null || productImgRaw === undefined || String(productImgRaw).trim() === '') continue;
    const img = await acf.getField('image', obj);
    const link = await acf.getField('link', obj);
    const pimg = await media.acfAttachment(productImgRaw);
    out.push({
      ID: o.id,
      title: o.title,
      offerImg: img ? (typeof img === 'object' ? img.url : img) : '',
      offerLink: link,
      productOfferImg: pimg && pimg.sizes && pimg.sizes.medium ? pimg.sizes.medium : '',
    });
    break; // posts_per_page = 1
  }
  offerCache = { at: Date.now(), value: out };
  return out;
}

// getProductCustomFields($productId)
async function productCustomFields(p) {
  const fields = ['barcode', 'supplier', 'product_type', 'brand', 'wholesale_price', 'weighted_average_price', 'serving_size', 'uses', 'ingredients', 'details'];
  const out = {};
  for (const f of fields) out[f] = await acf.getField(f, acf.product(p));
  return out;
}

// get_field('product_access_level', $id) with the plugin's 'none' default
async function accessLevel(p) {
  const v = await acf.getField('product_access_level', acf.product(p));
  return v === null || v === undefined || v === '' || v === false || (Array.isArray(v) && !v.length) ? 'none' : v;
}

// getRealtedProductInfo($ids): up to 4 published products with images
async function relatedProductInfo(relatedIds) {
  const out = [];
  if (!ids(relatedIds).length) return out;
  const offers = await productOfferForSales();
  for (const p of await loadProducts(relatedIds)) {
    if (out.length >= 4) break;
    if (p.status !== 'publish') continue;
    const data = await productData(p);
    const tags = await productExtraTags(p, data);
    data.images = await media.imagesData(data.image_id, data.gallery_image_ids, true);
    data.productExtraTags = tags;
    data.productOfferForSales = tags.includes('outofstock') ? [] : offers;
    data.manufacturer = await getAttribute(p, 'pa_manufacturer');
    data.access_level = await accessLevel(p);
    if (data.images.length) out.push(data);
  }
  return out;
}

// getMetaDataForProduct($pid, $product)
function seoMetaForProduct(p) {
  const title = metaGet(p.meta, '_yoast_wpseo_title') || p.name;
  const desc = metaGet(p.meta, '_yoast_wpseo_metadesc') || p.shortDescription;
  return {
    content_score: metaGet(p.meta, '_yoast_wpseo_content_score'),
    metadesc: desc,
    focuskw: metaGet(p.meta, '_yoast_wpseo_focuskw'),
    title,
    og_title: title,
    og_url: `${FRONTEND_APP_URL}/${p.slug}`,
  };
}

// validateProductForCheckout($productId, $qty)
async function validateProductForCheckout(productId, qty) {
  const r = { success: false, message: 'Empty value', invalidId: false, invalidQty: false, outofstock: false };
  if (productId && qty && Number(qty) !== 0) {
    const p = await prisma.product.findFirst({ where: { id: Number(productId) || 0, status: { not: 'trash' } } });
    if (!p) { r.message = 'Invalid Product id'; r.invalidId = true; return r; }
    if (!isInStock(p)) { r.message = 'Product is out of stock.'; r.outofstock = true; return r; }
    if (p.manageStock) {
      if ((p.stockQuantity ?? 0) >= Number(qty)) r.success = true;
      else { r.message = 'Insufficient stock.'; r.outofstock = true; }
    } else r.success = true;
    return r;
  }
  if (productId) { r.message = 'Product id is required'; r.invalidId = true; } else { r.message = 'Product quantity is required'; r.invalidQty = true; }
  return r;
}

// $product->is_in_stock()
const isInStock = (p) => p.stockStatus !== 'outofstock';

// getTotalPrice($qty, $price)
const totalPrice = (qty, perItem) => Math.round(Number(qty) * Number(perItem) * 100) / 100;

// Category names of a product (wp_get_post_terms(... 'product_cat', fields=names))
const categoryNames = (p) => (p.categories || []).map((c) => c.name);

const clearCaches = () => { offerCache = null; attrSlugs = null; };

module.exports = {
  productInclude, loadProduct, wcGetProduct, loadProducts, productData, getAttribute, attributeTerms, productExtraTags, productOfferForSales,
  productCustomFields, accessLevel, relatedProductInfo, seoMetaForProduct, validateProductForCheckout, isInStock, isOnSale,
  totalPrice, categoryNames, imageIds, clearCaches, fromLocal,
};
