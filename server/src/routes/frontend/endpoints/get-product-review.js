// get-product-review-api.php — POST /get-product-reviewlist/ { pslug, paged, limit }: product_review posts of a product
// Quirks kept from the PHP:
//  - unknown slug → $productId is null → WP_Query ignores meta_value → reviews of ALL products
//  - avgProductRating of every row is the average_rating of the LAST review of the count loop (the oldest)
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const { list } = require('../lib/meta');
const { phpDate } = require('../lib/dates');
const blog = require('../lib/blog');

// get_field() raw value of a review ("acf:<name>" first, then "<name>") — WP meta values are strings
function field(meta, name) {
  const m = list(meta);
  const hit = m.find((x) => x.key === `acf:${name}`) || m.find((x) => x.key === name);
  if (!hit || hit.value === null || hit.value === undefined) return null;
  return typeof hit.value === 'object' ? hit.value : String(hit.value);
}
const hasKey = (meta, name) => list(meta).some((x) => x.key === `acf:${name}` || x.key === name);

// PHP round($v, $precision) (half away from zero, with pre-rounding)
function phpRound(v, precision = 0) {
  const f = 10 ** precision;
  const x = Number((Math.abs(v) * f).toPrecision(15));
  return (Math.sign(v) * Math.round(x)) / f;
}

// PHP float + numeric-ish string
const num = (v) => { const n = parseFloat(v); return Number.isNaN(n) ? 0 : n; };

async function productReviewList(req, data) {
  const productSlug = data.pslug;
  if (!productSlug || productSlug === '0') error({ message: 'No Review Found234.' });

  // get_page_by_path($slug, OBJECT, 'product')
  const product = await prisma.product.findFirst({ where: { slug: String(productSlug), type: { not: 'variation' } }, select: { id: true }, orderBy: { id: 'asc' } });
  const productId = product ? product.id : null;

  const args = blog.pageArgs(data, 10);

  // WP_Query(product_review, publish, meta_key rating_product_id [, meta_value $productId]) ordered post_date DESC.
  // Prefilter in SQL on the meta text, then match exactly like meta_value = '<id>'.
  const where = ["type = 'product_review'", "status = 'publish'", 'CAST(meta AS CHAR) LIKE ?'];
  const params = ['%rating_product_id%'];
  if (productId !== null) { where.push('CAST(meta AS CHAR) LIKE ?'); params.push(`%${productId}%`); }
  const rows = await prisma.$queryRawUnsafe(
    `SELECT id, title, content, createdAt, meta FROM Post WHERE ${where.join(' AND ')} ORDER BY createdAt DESC, id DESC`, ...params,
  );
  const all = rows.map((r) => ({ ...r, meta: typeof r.meta === 'string' ? JSON.parse(r.meta) : r.meta }))
    .filter((r) => (productId === null ? hasKey(r.meta, 'rating_product_id') : field(r.meta, 'rating_product_id') === String(productId)));

  const totalReviewPosts = all.length;
  let totalProductRating = 0;
  let avgRating = null;
  for (const r of all) {
    avgRating = field(r.meta, 'average_rating');
    totalProductRating += num(avgRating);
  }
  const reviewCountAll = all.length;
  const pagination = { totalResults: totalReviewPosts, totalPages: 0, currentPage: args.paged, reviewCount: 0 };

  const page = args.perPage === -1 ? all : all.slice((args.page - 1) * args.perPage, args.page * args.perPage);
  if (!page.length) error({ message: 'No Review Found11.' });

  const userIds = [...new Set(page.map((r) => parseInt(field(r.meta, 'rating_user'), 10)).filter(Boolean))];
  const users = new Map((await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, firstName: true } })).map((u) => [u.id, u]));

  const reviews = page.map((r) => {
    const u = users.get(parseInt(field(r.meta, 'rating_user'), 10));
    return {
      title: blog.theTitle(r.title),
      id: Number(r.id),
      review_text: r.content,
      posted_date: phpDate('d-m-Y', r.createdAt),
      author: u ? u.firstName : null,
      valueRating: field(r.meta, 'value'),
      qualityRating: field(r.meta, 'quality'),
      priceRating: field(r.meta, 'price'),
      avgProductRating: avgRating,
    };
  });

  pagination.totalPages = blog.totalPages(totalReviewPosts, args.limit);
  pagination.reviewCount = reviews.length;
  pagination.currentReviewCount = reviews.length;
  const overall = totalProductRating / reviewCountAll;
  success({
    reviews,
    pagination,
    overallRatingStar: phpRound(overall),
    overallRatingShow: phpRound(overall, 1).toFixed(1),
  });
}

module.exports = [
  { path: '/get-product-reviewlist/', methods: ['POST'], handler: productReviewList },
];
