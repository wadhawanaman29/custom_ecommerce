// get-all-products-for-sitemap-api.php — POST /get-all-products-for-sitemap/ { paged, numberposts }:
// slug + modified date (ISO 8601, site time) of published products, ordered by ID
const prisma = require('../../../db');
const { success } = require('../lib/respond');
const { phpDate, offsetMs } = require('../lib/dates');
const blog = require('../lib/blog');

// get_the_modified_date('c'): Y-m-d\TH:i:sP in the site timezone
function isoLocal(d) {
  const off = Math.round(offsetMs(d) / 60000);
  const a = Math.abs(off);
  const tz = `${off < 0 ? '-' : '+'}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
  return `${phpDate('Y-m-d\TH:i:s', d)}${tz}`;
}

async function getAllProductsForSitemap(req, data) {
  const { perPage, page } = blog.pageArgs(data, 500, { limitKey: 'numberposts', trimEmpty: true });
  const rows = await prisma.product.findMany({
    where: { type: { not: 'variation' }, status: 'publish' },
    orderBy: { id: 'asc' },
    select: { slug: true, updatedAt: true },
    ...(perPage === -1 ? {} : { skip: (page - 1) * perPage, take: perPage }),
  });
  success({ products: rows.map((p) => ({ slug: p.slug, modified: isoLocal(p.updatedAt) })) });
}

module.exports = [
  { path: '/get-all-products-for-sitemap/', methods: ['POST'], handler: getAllProductsForSitemap },
];
