// get-brand-filters-options-api.php — dietary filter options of a brand: POST /get-brandfilter-options/ { bslug }
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const cat = require('../lib/catalog');
const { sanitizeSlug, idsByPostDate } = require('../lib/brands');

// getBrandFilterForDietary($slug). Quirk kept: $filter is NOT reset per product — each product's
// pa_dietary_info terms overwrite $filter[0..n-1], so the result is the oldest product's terms plus
// leftovers at higher indexes from earlier (newer) products; then made unique by id.
async function brandFilterForDietary(bslug) {
  const slugs = (Array.isArray(bslug) ? bslug : [bslug]).filter((s) => typeof s === 'string' || typeof s === 'number').map(sanitizeSlug).filter(Boolean);
  const brandAid = await cat.attributeId('pa_manufacturer');
  const dietAid = await cat.attributeId('pa_dietary_info');
  if (!slugs.length || !brandAid || !dietAid) return [];
  // WP_Query: published products of the brand (no image/price meta_query), post_date DESC
  const where = await cat.buildWhere({ attrs: [{ taxonomy: 'pa_manufacturer', slugs }], imageAndPrice: false });
  const ids = await idsByPostDate(where);
  if (!ids.length) return [];
  // get_the_terms(…, 'pa_dietary_info') for all of them (term cache order: name)
  const rows = await prisma.$queryRawUnsafe(
    `SELECT x.B AS pid, t.id, t.name, t.slug FROM _ProductToAttributeTerm x JOIN AttributeTerm t ON t.id = x.A
     WHERE t.attributeId = ? AND x.B IN (${ids.map(() => '?').join(',')}) ORDER BY t.name ASC, t.id ASC`, dietAid, ...ids,
  );
  const byProduct = new Map();
  for (const r of rows) {
    const pid = Number(r.pid);
    if (!byProduct.has(pid)) byProduct.set(pid, []);
    byProduct.get(pid).push(r);
  }
  const counts = await cat.attrTermCounts([...new Set(rows.map((r) => Number(r.id)))]);
  const filter = [];
  for (const pid of ids) {
    (byProduct.get(pid) || []).forEach((t, j) => {
      filter[j] = { slug: t.slug, id: Number(t.id), name: t.name, count: counts.get(Number(t.id)) || 0 };
    });
  }
  // returnUniqueProperty($filter, 'id'): first occurrence of each id, reindexed
  const seen = new Set();
  return filter.filter((f) => (seen.has(f.id) ? false : (seen.add(f.id), true)));
}

async function getBrandFilterOptions(req, data) {
  if (data.bslug !== undefined && data.bslug !== null) {
    success({ dietary: await brandFilterForDietary(data.bslug) });
  }
  error({ message: 'Missing Parameter' });
}

module.exports = [
  { path: '/get-brandfilter-options/', methods: ['POST'], handler: getBrandFilterOptions, auth: false },
];
