// Shared helpers for the CATALOG listing endpoints (category-exist, get-product-by-brand, search-result,
// shop-by-offer-page, …): the plugin's WP_Query product listings (tax_query / meta_query / orderby /
// paged), getFilterData + multiDimensionalSorter, the offers-for-a-term meta query, product_cat /
// pa_* terms as WP_Term arrays and Yoast's head data for terms.
//
// Term relationships of pa_* attribute taxonomies (brands = pa_manufacturer, pa_dietary_info) live in
// the _ProductToAttributeTerm join table (A = AttributeTerm.id, B = Product.id).
const prisma = require('../../../db');
const options = require('../../../lib/options');
const wc = require('./wc');
const acf = require('./acf');
const media = require('./media');
const { metaGet, list } = require('./meta');
const { wpTerm, htmlDecode, stripTags, FRONTEND_APP_URL } = require('./wp');

// ───────────────────────── small PHP ports ─────────────────────────
// PHP trim() of a request param (null/undefined → '', true → '1', false → '')
function ptrim(v) {
  if (v === undefined || v === null || v === false) return '';
  if (v === true) return '1';
  if (typeof v === 'object') return '';
  return String(v).replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
}
// PHP empty() for a string
const emptyStr = (s) => s === '' || s === '0';

// strnatcmp($a, $b) — natural order, case sensitive (PHP's strnatcmp_ex)
function strnatcmp(a, b) {
  const x = String(a ?? ''); const y = String(b ?? '');
  let i = 0; let j = 0;
  const isD = (c) => c >= '0' && c <= '9';
  const isS = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\v' || c === '\f';
  for (;;) {
    while (i < x.length && isS(x[i])) i++;
    while (j < y.length && isS(y[j])) j++;
    const ca = x[i]; const cb = y[j];
    if (ca === undefined || cb === undefined) {
      if (ca === undefined && cb === undefined) return 0;
      return ca === undefined ? -1 : 1;
    }
    if (isD(ca) && isD(cb)) {
      let ei = i; while (ei < x.length && isD(x[ei])) ei++;
      let ej = j; while (ej < y.length && isD(y[ej])) ej++;
      const ra = x.slice(i, ei); const rb = y.slice(j, ej);
      if (ca === '0' || cb === '0') {
        // fractional: compare left-aligned
        for (let k = 0; ; k++) {
          const da = ra[k]; const db = rb[k];
          if (da === undefined && db === undefined) break;
          if (da === undefined) return -1;
          if (db === undefined) return 1;
          if (da !== db) return da < db ? -1 : 1;
        }
      } else {
        const sa = ra.replace(/^0+/, ''); const sb = rb.replace(/^0+/, '');
        if (sa.length !== sb.length) return sa.length < sb.length ? -1 : 1;
        if (sa !== sb) return sa < sb ? -1 : 1;
      }
      i = ei; j = ej;
      continue;
    }
    if (ca !== cb) return ca < cb ? -1 : 1;
    i++; j++;
  }
}
// usort($arr, multiDimensionalSorter($key)) — PHP 8 sort is stable
const sortByName = (arr, key = 'name') => arr.slice().sort((p, q) => strnatcmp(p[key], q[key]));

// wp_trim_words($text, $num, $more)
function wpTrimWords(text, num = 55, more = '&hellip;') {
  const t = stripTags(String(text ?? ''));
  const words = t.split(/[\n\r\t ]+/).filter(Boolean);
  if (words.length > num) return words.slice(0, num).join(' ') + more;
  return words.join(' ');
}

// nl2br()
const nl2br = (s) => String(s ?? '').replace(/(\r\n|\n\r|\n|\r)/g, '<br />$1');

// WP 'Ymd' of date('Ymd') — WordPress runs PHP in UTC
const utcYmd = (d = new Date()) => d.toISOString().slice(0, 10).replace(/-/g, '');

// ───────────────────────── terms ─────────────────────────
// get_term_by('slug'|'id', $v, 'product_cat') as a WP_Term array (count = published products)
async function productCatTerm(where) {
  const c = await prisma.productCategory.findFirst({ where });
  if (!c) return null;
  return { row: c, term: wpTerm(c, 'product_cat', await countProductCat(c.id)) };
}
async function countProductCat(id) {
  const r = await prisma.$queryRawUnsafe(
    "SELECT COUNT(*) AS n FROM _ProductToCategory pc JOIN Product p ON p.id = pc.A WHERE pc.B = ? AND p.status = 'publish' AND p.parentId IS NULL",
    id,
  );
  return Number(r[0].n);
}

let attrIdCache = null;
async function attributeId(slug) {
  if (!attrIdCache || attrIdCache.at < Date.now() - 60000) {
    attrIdCache = { at: Date.now(), map: new Map((await prisma.attribute.findMany({ select: { id: true, slug: true } })).map((a) => [a.slug, a.id])) };
  }
  return attrIdCache.map.get(String(slug).replace(/^pa_/, '')) || 0;
}

// Published-product counts of attribute terms (term_taxonomy.count)
async function attrTermCounts(termIds) {
  if (!termIds.length) return new Map();
  const rows = await prisma.$queryRawUnsafe(
    `SELECT x.A AS tid, COUNT(*) AS n FROM _ProductToAttributeTerm x JOIN Product p ON p.id = x.B
     WHERE x.A IN (${termIds.map(() => '?').join(',')}) AND p.status = 'publish' GROUP BY x.A`, ...termIds,
  );
  return new Map(rows.map((r) => [Number(r.tid), Number(r.n)]));
}

// get_term_by('slug'|'id', $v, 'pa_<x>') as WP_Term array
async function attrTerm(taxonomy, where) {
  const attributeIdV = await attributeId(taxonomy);
  if (!attributeIdV) return null;
  const t = await prisma.attributeTerm.findFirst({ where: { attributeId: attributeIdV, ...where } });
  if (!t) return null;
  const counts = await attrTermCounts([t.id]);
  return { row: t, term: wpTerm(t, taxonomy, counts.get(t.id) || 0) };
}

// get_terms('pa_<x>', { hide_empty: true, orderby: name }) rows
async function nonEmptyAttrTerms(taxonomy) {
  const aid = await attributeId(taxonomy);
  const rows = await prisma.$queryRawUnsafe(
    `SELECT t.id, t.name, t.slug, t.description, t.meta, COUNT(*) AS n FROM AttributeTerm t
     JOIN _ProductToAttributeTerm x ON x.A = t.id JOIN Product p ON p.id = x.B AND p.status = 'publish'
     WHERE t.attributeId = ? GROUP BY t.id ORDER BY t.name ASC`, aid,
  );
  return rows.map((r) => ({ ...r, id: Number(r.id), attributeId: aid, meta: typeof r.meta === 'string' ? JSON.parse(r.meta) : r.meta, count: Number(r.n) }));
}

// All product_cat rows with published-product counts
async function allProductCats() {
  const rows = await prisma.productCategory.findMany();
  const cnt = await prisma.$queryRawUnsafe(
    "SELECT pc.B AS id, COUNT(*) AS n FROM _ProductToCategory pc JOIN Product p ON p.id = pc.A WHERE p.status = 'publish' AND p.parentId IS NULL GROUP BY pc.B",
  );
  const byId = new Map(cnt.map((r) => [Number(r.id), Number(r.n)]));
  return rows.map((r) => ({ ...r, count: byId.get(r.id) || 0 }));
}

// get_terms(hide_empty => true) on a hierarchical taxonomy: empty terms stay when a descendant is non-empty
function hideEmptyHierarchical(cats) {
  const kids = new Map();
  for (const c of cats) { if (!kids.has(c.parentId || 0)) kids.set(c.parentId || 0, []); kids.get(c.parentId || 0).push(c); }
  const hasNonEmptyDesc = (id, seen = new Set()) => {
    for (const k of kids.get(id) || []) {
      if (seen.has(k.id)) continue;
      seen.add(k.id);
      if (k.count || hasNonEmptyDesc(k.id, seen)) return true;
    }
    return false;
  };
  return cats.filter((c) => c.count || hasNonEmptyDesc(c.id));
}

// Category + all descendants (tax_query include_children)
async function catWithChildren(id) {
  const all = await prisma.productCategory.findMany({ select: { id: true, parentId: true } });
  const out = [id];
  const seen = new Set(out);
  for (let i = 0; i < out.length; i++) {
    for (const c of all) if (c.parentId === out[i] && !seen.has(c.id)) { seen.add(c.id); out.push(c.id); }
  }
  return out;
}

// ───────────────────────── product queries ─────────────────────────
// Builds a WP_Query-equivalent over published products.
//   catIds: product_cat ids (already expanded with children)
//   attrs: [{ taxonomy: 'pa_manufacturer', slugs: [...] }] — each must match (relation AND)
//   imageAndPrice: the plugin's meta_query (_thumbnail_id EXISTS AND _price > 0)
//   titleLike: posts_where title filter (post_title LIKE %q%)
//   metaTrue: ACF flag that must equal 1 (e.g. last_minute_item)
async function buildWhere({ catIds, attrs = [], imageAndPrice = true, titleLike, metaTrue, status = 'publish' }) {
  const where = ['p.parentId IS NULL', "p.type <> 'variation'", 'p.status = ?'];
  const params = [status];
  // meta_query _price > 0 with type NUMERIC is CAST(meta_value AS SIGNED) > 0, i.e. a price of at least 1
  if (imageAndPrice) {
    where.push('p.price >= 1', 'EXISTS (SELECT 1 FROM ProductImage i WHERE i.productId = p.id)');
    // products imported with gallery images but no _thumbnail_id
    const noThumb = (await options.getOption('frontend_products_without_thumbnail', [])) || [];
    if (Array.isArray(noThumb) && noThumb.length) { where.push(`p.id NOT IN (${noThumb.map(() => '?').join(',')})`); params.push(...noThumb.map(Number)); }
  }
  if (catIds) {
    if (!catIds.length) where.push('0 = 1');
    else { where.push(`EXISTS (SELECT 1 FROM _ProductToCategory pc WHERE pc.A = p.id AND pc.B IN (${catIds.map(() => '?').join(',')}))`); params.push(...catIds); }
  }
  for (const a of attrs) {
    const slugs = a.slugs.map(String).filter((s) => s !== '');
    const aid = await attributeId(a.taxonomy);
    if (!slugs.length || !aid) { where.push('0 = 1'); continue; }
    where.push(`EXISTS (SELECT 1 FROM _ProductToAttributeTerm x JOIN AttributeTerm t ON t.id = x.A WHERE x.B = p.id AND t.attributeId = ? AND t.slug IN (${slugs.map(() => '?').join(',')}))`);
    params.push(aid, ...slugs);
  }
  if (titleLike !== undefined) { where.push("p.name LIKE CONCAT('%', ?, '%')"); params.push(likeEscape(titleLike)); }
  if (metaTrue) {
    // ACF true_false stored as "1" (imported as true / "1" / 1)
    where.push(`JSON_SEARCH(p.meta, 'one', ?, NULL, '$[*].key') IS NOT NULL AND (
      JSON_CONTAINS(p.meta, JSON_OBJECT('key', ?, 'value', TRUE)) OR JSON_CONTAINS(p.meta, JSON_OBJECT('key', ?, 'value', '1')) OR JSON_CONTAINS(p.meta, JSON_OBJECT('key', ?, 'value', 1)))`);
    const k = `acf:${metaTrue}`;
    params.push(k, k, k, k);
  }
  return { sql: where.join(' AND '), params };
}
// esc_sql(like_escape($s)) inside '%...%': % and _ are escaped, backslashes kept literal
const likeEscape = (s) => String(s).replace(/\\/g, '\\\\').replace(/([%_])/g, '\\$1');

// ORDER BY for the plugin's orderby options. WordPress' own SQL has no tie-breaker, so MySQL returns
// ties in an unspecified (not even stable) order; ID order is used here.
function orderSql(orderby, order) {
  const dir = String(order || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
  switch (orderby) {
    case 'title': return `p.name ${dir}`;
    case 'price': return `p.price ${dir}, p.id ASC`;
    case 'total_sales': return `p.totalSales ${dir}, p.id ASC`;
    case 'rand': return 'RAND()';
    case 'ID': return `p.id ${dir}`;
    default: return `p.createdAt ${dir}`;
  }
}

// Last product of the plugin's "count" loop (no orderby → post_date DESC): the oldest match
async function lastOfDefaultOrder(where) {
  const r = await prisma.$queryRawUnsafe(`SELECT p.id FROM Product p WHERE ${where.sql} ORDER BY p.createdAt ASC, p.id DESC LIMIT 1`, ...where.params);
  return r.length ? Number(r[0].id) : null;
}

// → { ids, total } ; perPage -1 = all
async function queryProducts(opts) {
  const { sql, params } = await buildWhere(opts);
  const perPage = parseInt(opts.perPage, 10);
  const paged = Math.max(1, Math.abs(parseInt(opts.paged, 10) || 1));
  let limit = '';
  if (perPage > 0) limit = ` LIMIT ${(paged - 1) * perPage}, ${perPage}`;
  const rows = await prisma.$queryRawUnsafe(`SELECT p.id FROM Product p WHERE ${sql} ORDER BY ${orderSql(opts.orderby, opts.order)}${limit}`, ...params);
  const ids = rows.map((r) => Number(r.id));
  let total = ids.length;
  if (opts.countTotal && perPage > 0) {
    const c = await prisma.$queryRawUnsafe(`SELECT COUNT(*) AS n FROM Product p WHERE ${sql}`, ...params);
    total = Number(c[0].n);
  }
  return { ids, total, where: { sql, params } };
}

// The storefront's sort param → WP_Query orderby/order (asc/desc/price_asc/price_desc/best_seller)
function sortArgs(v, { bestSeller = true } = {}) {
  const s = ptrim(v);
  if (s === 'asc') return { orderby: 'title', order: 'ASC' };
  if (s === 'desc') return { orderby: 'title', order: 'DESC' };
  if (s === 'price_asc') return { orderby: 'price', order: 'ASC' };
  if (s === 'price_desc') return { orderby: 'price', order: 'DESC' };
  if (s === 'best_seller' && bestSeller) return { orderby: 'total_sales', order: 'DESC' };
  return { orderby: 'date', order: 'DESC' };
}

// paged / numberposts params like the plugin reads them (trim + !empty)
function pageArgs(data, defPer) {
  let paged = 1;
  let numberposts = defPer;
  if (data.paged !== undefined) { const t = ptrim(data.paged); if (!emptyStr(t)) paged = t; }
  if (data.numberposts !== undefined) { const t = ptrim(data.numberposts); if (!emptyStr(t)) numberposts = t; }
  return { paged, numberposts };
}
// ceil($total / $numberposts)
const totalPages = (total, per) => Math.ceil(total / (parseFloat(per) || 1));

// getFilterData over the pa_manufacturer / pa_dietary_info terms of all products matching `where`
async function filterOptions(where, taxonomies = ['pa_manufacturer', 'pa_dietary_info']) {
  const out = {};
  for (const tax of taxonomies) {
    const aid = await attributeId(tax);
    const rows = aid ? await prisma.$queryRawUnsafe(
      `SELECT t.id, t.name, t.slug, t.description, COUNT(*) AS n FROM _ProductToAttributeTerm x JOIN AttributeTerm t ON t.id = x.A
       WHERE t.attributeId = ? AND x.B IN (SELECT p.id FROM Product p WHERE ${where.sql}) GROUP BY t.id ORDER BY t.name ASC`, aid, ...where.params,
    ) : [];
    const filters = rows.map((r) => ({ ...wpTerm({ id: Number(r.id), name: r.name, slug: r.slug, description: r.description }, tax, Number(r.n)) }));
    out[tax] = filters.length ? sortByName(filters) : [];
  }
  return out;
}

// ───────────────────────── listing items ─────────────────────────
// Category names of products (wp_get_post_terms(..., 'product_cat', names) — WooCommerce orders
// product_cat by the term "order" meta, then name)
async function categoryNamesFor(ids) {
  const out = new Map(ids.map((id) => [id, []]));
  if (!ids.length) return out;
  // terms without an "order" meta (NULL) come first
  const noOrder = ((await options.getOption('frontend_product_cats_without_order', [])) || []).map(Number).filter(Boolean);
  const first = noOrder.length ? `(c.id IN (${noOrder.join(',')})) DESC, ` : '';
  const rows = await prisma.$queryRawUnsafe(
    `SELECT pc.A AS pid, c.name FROM _ProductToCategory pc JOIN ProductCategory c ON c.id = pc.B
     WHERE pc.A IN (${ids.map(() => '?').join(',')}) ORDER BY ${first}c.menuOrder ASC, c.name ASC`, ...ids,
  );
  for (const r of rows) out.get(Number(r.pid)).push(r.name);
  return out;
}

// Loads products in the given order and pre-warms the media cache
async function loadListing(ids) {
  const rows = await wc.loadProducts(ids);
  await media.getMediaMany(rows.flatMap((p) => (p.images || []).map((i) => i.mediaId)));
  return rows;
}

const accessLevelOf = (p) => wc.accessLevel(p);

// One product of a listing loop. fields: which optional blocks to emit.
//   offersWhen: 'instock' (outofstock → []) | 'sale' (only when on sale)
async function listItem(p, offers, { offersWhen = 'instock', salePhoto = false, stock = false, categories = null } = {}) {
  const data = await wc.productData(p);
  const tags = await wc.productExtraTags(p, data);
  const isTaxable = data.tax_status !== 'none';
  const access = await accessLevelOf(p);
  let sp = '';
  if (salePhoto) { const v = await acf.getField('sale_photo', acf.product(p)); if (v && !(Array.isArray(v) && !v.length)) sp = v; }
  let offerVal;
  if (offersWhen === 'sale') offerVal = tags.includes('sale') ? offers : [];
  else offerVal = tags.includes('outofstock') ? [] : offers;
  const item = {
    id: data.id,
    name: htmlDecode(data.name),
    slug: data.slug,
    description: data.description,
    sku: data.sku,
    price: data.price,
    regular_price: data.regular_price,
    sale_price: data.sale_price,
    images: await media.imagesData(data.image_id, data.gallery_image_ids),
    productExtraTags: tags,
    productOfferForSales: offerVal,
    is_taxable: isTaxable,
    access_level: access,
  };
  if (salePhoto) item.sale_photo = sp;
  if (stock) {
    item.stock_quantity = data.stock_quantity;
    item.backorders = data.backorders;
    item.stock_status = data.stock_status;
    item.manage_stock = data.manage_stock;
  }
  if (categories) item.categories = categories.get(p.id) || [];
  return item;
}

// naturopath_top_picks repeater of a term → product cards (keys follow the repeater index; a
// missing product leaves a hole, which PHP's json_encode turns into an object)
// globalPostId: the product the last the_post() call left in global $post — wc_get_product(false)
// (an empty product_id row) returns that product.
async function naturopathTopPicks(obj, offers, globalPostId = null) {
  const rows = await acf.getField('naturopath_top_picks', obj);
  const out = {};
  let holes = false;
  if (rows && Array.isArray(rows)) {
    for (let k = 0; k < rows.length; k++) {
      let pid = rows[k] && rows[k].product_id;
      if (pid && typeof pid === 'object') pid = pid.ID ?? pid.id;
      if (pid === null || pid === undefined || pid === false || pid === '' || pid === 0 || pid === '0') pid = globalPostId;
      const p = pid ? await wc.wcGetProduct(pid) : null;
      if (!p) { holes = true; continue; }
      const data = await wc.productData(p);
      const tags = await wc.productExtraTags(p, data);
      out[k] = {
        id: data.id,
        name: htmlDecode(data.name),
        slug: data.slug,
        description: data.description,
        sku: data.sku,
        price: data.price,
        regular_price: data.regular_price,
        sale_price: data.sale_price,
        images: await media.imagesData(data.image_id, data.gallery_image_ids),
        is_taxable: data.tax_status !== 'none',
        access_level: await accessLevelOf(p),
        productExtraTags: tags,
        productOfferForSales: tags.includes('sale') ? offers : [],
      };
    }
  }
  const keys = Object.keys(out);
  if (!keys.length) return [];
  if (holes || keys.some((key, i) => Number(key) !== i)) return out;
  return keys.map((key) => out[key]);
}

// ───────────────────────── offers ─────────────────────────
// Current "offers" posts (offer_start_date <= today <= offer_end_date), newest first, optionally
// filtered by a meta OR group: [{ key, like }] (meta LIKE '%like%' on the stored value)
const metaLike = (meta, key, needle) => {
  const m = list(meta).find((x) => x.key === `acf:${key}`) || list(meta).find((x) => x.key === key);
  if (!m || m.value === null || m.value === undefined) return false;
  const v = m.value;
  const hay = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return hay.includes(String(needle));
};
const hasMeta = (meta, key) => list(meta).some((x) => x.key === `acf:${key}` || x.key === key);

async function currentOffers({ or = null, limit = -1 } = {}) {
  const today = utcYmd();
  const posts = await prisma.post.findMany({ where: { type: 'offers', status: 'publish' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
  const out = [];
  for (const o of posts) {
    if (!hasMeta(o.meta, 'offer_start_date') || !hasMeta(o.meta, 'offer_end_date')) continue;
    const start = String(metaGet(o.meta, 'acf:offer_start_date', '') ?? '');
    const end = String(metaGet(o.meta, 'acf:offer_end_date', '') ?? '');
    if (!(start !== '' && start <= today && end !== '' && end >= today)) continue;
    if (or && !or.some((c) => metaLike(o.meta, c.key, c.like))) continue;
    out.push(o);
    if (limit > 0 && out.length >= limit) break;
  }
  return out;
}

// { ID, title, offerImg, offerLink, show_signup_popup } as built by category-exist / get-product-by-brand
async function offerCard(o, { signup = true } = {}) {
  const obj = acf.post(o);
  const img = await acf.getField('image', obj);
  const link = await acf.getField('link', obj);
  const card = { ID: o.id, title: o.title, offerImg: img && !(Array.isArray(img) && !img.length) ? (typeof img === 'object' ? img.url : null) : '', offerLink: link };
  if (signup) card.show_signup_popup = await acf.getField('show_signup_popup', obj);
  return card;
}

// ───────────────────────── Yoast for terms ─────────────────────────
// getMetaData($termId, true) — Yoast head of the term archive; content_score / focuskw are read
// with get_post_meta($termId) i.e. from whatever post/product has the term's id.
async function seoMetaForTerm(row, taxonomy, ogUrl) {
  const content = require('./content');
  const titles = (await options.getOption('wpseo_titles', null)) || {};
  const tm = (await options.getOption('wpseo_taxonomy_meta', {})) || {};
  const own = ((tm && tm[taxonomy]) || {})[row.id] || {};
  const vars = { term_title: htmlDecode(row.name), title: htmlDecode(row.name), term_description: stripTags(row.description || ''), excerpt: '' };
  const seoTitle = await content.yoastReplace(own.wpseo_title || titles[`title-tax-${taxonomy}`] || '%%term_title%% %%sep%% %%sitename%%', vars);
  const ogTitle = own['wpseo_opengraph-title'] ? await content.yoastReplace(own['wpseo_opengraph-title'], vars) : seoTitle;
  const desc = await content.yoastReplace(own.wpseo_desc || titles[`metadesc-tax-${taxonomy}`] || '', vars);
  let pm = [];
  const post = await prisma.post.findUnique({ where: { id: row.id }, select: { meta: true } });
  if (post) pm = post.meta;
  else {
    const prod = await prisma.product.findUnique({ where: { id: row.id }, select: { meta: true } });
    if (prod) pm = prod.meta;
  }
  return {
    content_score: String(metaGet(pm, '_yoast_wpseo_content_score', '')),
    metadesc: desc === '' ? null : desc,
    focuskw: String(metaGet(pm, '_yoast_wpseo_focuskw', '')),
    title: ogTitle,
    og_title: ogTitle,
    og_url: own.wpseo_canonical || ogUrl,
  };
}

module.exports = {
  ptrim, emptyStr, strnatcmp, sortByName, wpTrimWords, nl2br, utcYmd,
  productCatTerm, countProductCat, attributeId, attrTerm, attrTermCounts, nonEmptyAttrTerms, allProductCats, hideEmptyHierarchical, catWithChildren,
  buildWhere, queryProducts, lastOfDefaultOrder, sortArgs, pageArgs, totalPages, filterOptions,
  categoryNamesFor, loadListing, listItem, naturopathTopPicks,
  currentOffers, offerCard, seoMetaForTerm, FRONTEND_APP_URL,
};
