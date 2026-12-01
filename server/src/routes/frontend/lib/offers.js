// Shared helpers for the OFFER endpoints (shop-by-offer-page, free-gift-offer-api, get-otheroffers,
// get-special-product, get-last-minute-items): PHP empty(), strtotime() date windows of the
// free-gift-offer posts, and the plugin's getFilterData() term accumulator.
const prisma = require('../../../db');
const { wpTerm } = require('./wp');
const { looseEq } = require('./cart');
const catalog = require('./catalog');

// PHP empty()
const phpEmpty = (v) => v === undefined || v === null || v === false || v === '' || v === '0' || v === 0
  || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);

// strtotime() of an ACF date_time_picker value ("Y-m-d H:i:s"; WordPress runs PHP in UTC). false → 0.
function strtotime(s) {
  const m = String(s ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!m) return 0;
  return Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) / 1000);
}
// strtotime(date('Y-m-d H:i:s')) >= strtotime($start) && <= strtotime($end)
function nowInRange(start, end) {
  const t = Math.floor(Date.now() / 1000);
  return t >= strtotime(start) && t <= strtotime(end);
}

// get_term_by('id', $id, $taxonomy) for many ids → Map(id → WP_Term array); missing ids are absent
// (get_term_by returns false). taxonomy: 'product_cat' or 'pa_<x>'.
async function termsById(ids, taxonomy) {
  const want = [...new Set(ids.map((v) => (/^\d+$/.test(String(v ?? '').trim()) ? Number(v) : 0)).filter(Boolean))];
  const out = new Map();
  if (!want.length) return out;
  let rows;
  if (taxonomy === 'product_cat') rows = await prisma.productCategory.findMany({ where: { id: { in: want } } });
  else {
    const aid = await catalog.attributeId(taxonomy);
    rows = aid ? await prisma.attributeTerm.findMany({ where: { id: { in: want }, attributeId: aid } }) : [];
  }
  for (const r of rows) out.set(r.id, wpTerm(r, taxonomy, 0));
  return out;
}
const termFor = (map, v) => (/^\d+$/.test(String(v ?? '').trim()) ? map.get(Number(v)) || null : null);

// get_terms($taxonomy, { hide_empty: true, orderby: name, order: ASC }) as WP_Term arrays
async function nonEmptyTerms(taxonomy) {
  if (taxonomy === 'product_cat') {
    const cats = catalog.hideEmptyHierarchical(await catalog.allProductCats());
    cats.sort((a, b) => String(a.name).localeCompare(String(b.name), 'en', { sensitivity: 'base' }) || a.id - b.id);
    return cats.map((c) => wpTerm(c, 'product_cat', c.count));
  }
  return (await catalog.nonEmptyAttrTerms(taxonomy)).map((t) => wpTerm(t, taxonomy, t.count));
}

// getFilterData($terms, $filters): appends each term (count 1) or bumps the count of the entry with
// the same slug (PHP loose ==). A false term (get_term_by miss) yields an all-null entry.
const FILTER_KEYS = ['term_id', 'name', 'slug', 'term_group', 'term_taxonomy_id', 'taxonomy', 'description', 'parent', 'count', 'filter'];
function getFilterData(terms, filters) {
  for (const t of terms || []) {
    const slug = t ? t.slug : null;
    // array_search($slug, array_column($filters, 'slug')) — loose: null == '' == null
    const key = filters.findIndex((f) => looseEq(f.slug, slug));
    if (key !== -1) filters[key].count += 1;
    else {
      const e = {};
      for (const k of FILTER_KEYS) e[k] = t ? t[k] : null;
      e.count = 1;
      filters.push(e);
    }
  }
  return filters;
}

// Products flagged with an ACF true_false meta (e.g. last_minute_item). Finding them scans every
// product's meta JSON (~1 s), so the candidate ids are cached briefly; the caller re-checks the full
// WHERE (incl. the flag) on those few rows, so only newly flagged products can lag by the TTL.
const FLAG_TTL = 60 * 1000;
const flagCache = new Map();
async function flaggedProductIds(flag) {
  const hit = flagCache.get(flag);
  if (hit && hit.at > Date.now() - FLAG_TTL) return hit.ids;
  const w = await catalog.buildWhere({ imageAndPrice: false, metaTrue: flag });
  const rows = await prisma.$queryRawUnsafe(`SELECT p.id FROM Product p WHERE ${w.sql}`, ...w.params);
  const ids = rows.map((r) => Number(r.id));
  flagCache.set(flag, { at: Date.now(), ids });
  return ids;
}

module.exports = { phpEmpty, strtotime, nowInRange, termsById, termFor, nonEmptyTerms, getFilterData, flaggedProductIds };
