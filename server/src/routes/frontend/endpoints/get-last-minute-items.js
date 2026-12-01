// get-last-minute-items-api.php — random "last minute item" products for the checkout page:
// POST /get-last-minute-items/ { last_minute_items, numberposts? }
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const wc = require('../lib/wc');
const catalog = require('../lib/catalog');
const { flaggedProductIds } = require('../lib/offers');

// WP_Query posts_per_page: (int), < -1 → abs, 0 → 1
function postsPerPage(v) {
  let n = parseInt(String(v).trim(), 10);
  if (Number.isNaN(n)) n = 0;
  if (n < -1) n = Math.abs(n);
  else if (n === 0) n = 1;
  return n;
}

async function getLastMinuteItems(req, data) {
  if (data.last_minute_items === undefined || data.last_minute_items === null) error({ message: 'Missing Parameter' });
  if (catalog.emptyStr(catalog.ptrim(data.last_minute_items))) error({ message: 'Missing Parameter' });

  let numberposts = 2;
  if (data.numberposts !== undefined && data.numberposts !== null) {
    const t = catalog.ptrim(data.numberposts);
    if (!catalog.emptyStr(t)) numberposts = t;
  }

  // WP_Query: _thumbnail_id EXISTS, _price > 0, last_minute_item = 1, orderby rand, posts_per_page
  const candidates = await flaggedProductIds('last_minute_item');
  let ids = [];
  if (candidates.length) {
    const w = await catalog.buildWhere({ imageAndPrice: true, metaTrue: 'last_minute_item' });
    const pp = postsPerPage(numberposts);
    const rows = await prisma.$queryRawUnsafe(
      `SELECT p.id FROM Product p WHERE ${w.sql} AND p.id IN (${candidates.map(() => '?').join(',')}) ORDER BY RAND()${pp > 0 ? ` LIMIT ${pp}` : ''}`,
      ...w.params, ...candidates,
    );
    ids = rows.map((r) => Number(r.id));
  }
  const offers = await wc.productOfferForSales();
  const rows = await catalog.loadListing(ids);
  const products = [];
  for (const p of rows) products.push(await catalog.listItem(p, offers));
  success({ products });
}

module.exports = [
  { path: '/get-last-minute-items/', methods: ['POST'], handler: getLastMinuteItems },
];
