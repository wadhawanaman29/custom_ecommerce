// Shared helpers for the BRAND endpoints (searchbybrand, get-product-by-brand, get-brandfilter-options,
// get-condition-specific-categories, cart-page-you-may-like-products-api).
const prisma = require('../../../db');
const options = require('../../../lib/options');
const acf = require('./acf');
const media = require('./media');
const { JsonExit } = require('./respond');

// A PHP fatal error inside a REST callback (live prints this exact critical-error JSON with HTTP 500)
function fatal() {
  throw new JsonExit({
    code: 'internal_server_error',
    message: '<p>There has been a critical error on this website.</p><p><a href="https://wordpress.org/support/article/faq-troubleshooting/">Learn more about troubleshooting WordPress.</a></p>',
    data: { status: 500 },
    additional_errors: [],
  }, 500);
}

// sanitize_title() as get_term_by('slug') / tax_query 'field' => 'slug' apply it (common cases)
function sanitizeSlug(v) {
  return String(v ?? '').replace(/<[^>]*>/g, '').trim().toLowerCase()
    .replace(/&.+?;/g, '').replace(/[^%a-z0-9 _-]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
}

// The a..z => false map the plugin fills from the first byte of each name (strtolower(substr($n,0,1)))
function alphabetFilter(names) {
  const out = {};
  for (let c = 97; c <= 122; c++) out[String.fromCharCode(c)] = false;
  for (const n of names) {
    const ch = String(n ?? '').charAt(0);
    if (/^[A-Za-z]$/.test(ch)) out[ch.toLowerCase()] = true;
  }
  return out;
}

// Pre-warm the media cache for an image ACF field over many term rows (avoids one query per term)
async function warmFieldMedia(objs, field) {
  const ids = [];
  for (const o of objs) {
    const v = await acf.getField(field, o, false);
    const n = parseInt(v, 10);
    if (n) ids.push(n);
  }
  if (ids.length) await media.getMediaMany(ids);
}

// get_terms('product_cat', …) with WooCommerce's default term order (the "order" term meta; terms
// without it first, then name)
async function productCatsOrdered(where) {
  const noOrder = new Set(((await options.getOption('frontend_product_cats_without_order', [])) || []).map(Number).filter(Boolean));
  const rows = await prisma.productCategory.findMany({ where });
  const key = (r) => r.name.toLowerCase(); // MySQL's case-insensitive collation
  return rows.sort((a, b) => (noOrder.has(b.id) - noOrder.has(a.id)) || (a.menuOrder - b.menuOrder) || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

// get_terms('pa_<x>', { hide_empty: true, orderby: name, order: ASC }) rows with published counts.
// Same result as catalog.nonEmptyAttrTerms but counts through the covering (type, status) index and
// joins the TEXT/JSON columns after grouping (the plain GROUP BY reads every Product row: ~1s).
async function nonEmptyAttrTerms(taxonomy) {
  const cat = require('./catalog');
  const aid = await cat.attributeId(taxonomy);
  const rows = await prisma.$queryRawUnsafe(
    `SELECT t.id, t.name, t.slug, t.description, t.meta, c.n FROM AttributeTerm t JOIN (
       SELECT x.A AS tid, COUNT(*) AS n FROM _ProductToAttributeTerm x
       JOIN Product p FORCE INDEX (Product_type_status_idx) ON p.id = x.B AND p.status = 'publish'
       WHERE x.A IN (SELECT id FROM AttributeTerm WHERE attributeId = ?) GROUP BY x.A) c ON c.tid = t.id
     ORDER BY t.name ASC`, aid,
  );
  return rows.map((r) => ({ ...r, id: Number(r.id), attributeId: aid, meta: typeof r.meta === 'string' ? JSON.parse(r.meta) : r.meta, count: Number(r.n) }));
}

// ───────── post_date ordering ─────────
// WP_Query's default order is post_date (site-local time) DESC. Product.createdAt holds post_date_gmt,
// which for ~1300 bulk-imported products equals post_date (wrong GMT), so ordering by createdAt
// misplaces them by 10 hours. Option "frontend_products_post_date_is_gmt" lists those product IDs;
// every other product's post_date is post_date_gmt + 10h (Australia/Brisbane, no DST).
const BRISBANE_OFFSET_MS = 10 * 3600 * 1000;
async function postDateMs() {
  const ids = (await options.getOption('frontend_products_post_date_is_gmt', [])) || [];
  const same = new Set(Array.isArray(ids) ? ids.map(Number) : []);
  return (id, createdAt) => new Date(createdAt).getTime() + (same.has(Number(id)) ? 0 : BRISBANE_OFFSET_MS);
}

// IDs of products matching a catalog where (catalog.buildWhere) ordered by post_date.
// Ties keep ID order (MySQL returns ties of the filesort in an unspecified order).
async function idsByPostDate(where, dir = 'DESC') {
  const rows = await prisma.$queryRawUnsafe(`SELECT p.id, p.createdAt FROM Product p WHERE ${where.sql} ORDER BY p.id ASC`, ...where.params);
  const pd = await postDateMs();
  const list = rows.map((r) => ({ id: Number(r.id), t: pd(r.id, r.createdAt) }));
  list.sort((a, b) => (dir === 'ASC' ? a.t - b.t : b.t - a.t) || a.id - b.id);
  return list.map((r) => r.id);
}

// catalog.queryProducts, but the default (date) order uses post_date (see above)
async function queryProducts(opts) {
  const cat = require('./catalog');
  if (opts.orderby && opts.orderby !== 'date') return cat.queryProducts(opts);
  const where = await cat.buildWhere(opts);
  const all = await idsByPostDate(where, String(opts.order || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC');
  const perPage = parseInt(opts.perPage, 10);
  const paged = Math.max(1, Math.abs(parseInt(opts.paged, 10) || 1));
  const ids = perPage > 0 ? all.slice((paged - 1) * perPage, paged * perPage) : all;
  return { ids, total: opts.countTotal && perPage > 0 ? all.length : ids.length, where };
}

// Latest published post whose ACF "select_brand" contains the brand (meta LIKE '"<id>"')
async function latestPostWithBrand(termId) {
  const rows = await prisma.$queryRawUnsafe(
    `SELECT id FROM Post WHERE type = 'post' AND status = 'publish' AND (
       JSON_CONTAINS(meta, JSON_OBJECT('key', 'acf:select_brand', 'value', JSON_ARRAY(?))) OR
       JSON_CONTAINS(meta, JSON_OBJECT('key', 'acf:select_brand', 'value', JSON_ARRAY(CAST(? AS CHAR)))))
     ORDER BY createdAt DESC, id DESC LIMIT 1`, termId, termId,
  );
  return rows.length ? Number(rows[0].id) : null;
}

module.exports = {
  fatal, sanitizeSlug, alphabetFilter, warmFieldMedia, productCatsOrdered, nonEmptyAttrTerms, postDateMs, idsByPostDate, queryProducts, latestPostWithBrand,
};
