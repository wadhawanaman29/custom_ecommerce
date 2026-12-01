// add-product-review.php — POST /add-product-review/
// { token, reviewTitle, reviewText, pslug, ratingValue, ratingQuality, ratingPrice }
// Creates a pending "product_review" post with the ACF rating fields (value, quality, price,
// rating_user, rating_product_id, average_rating). Reward points are awarded by the rewards plugin
// when a review is published (admin), not here.
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const { validateSessionToken, decodeToken } = require('../lib/users');

const str = (v) => (v === undefined || v === null ? '' : typeof v === 'object' ? 'Array' : String(v));
// PHP numeric coercion for "+" (leading-numeric strings, '' / null → 0)
const num = (v) => { const m = String(v ?? '').trim().match(/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/); return m ? Number(m[0]) : 0; };
// Stored like the importer stores ACF values: number fields → Number (null when empty), ID fields → Number when numeric
const acfNumber = (v) => { const s = str(v); if (s === '') return null; const n = Number(s); return Number.isFinite(n) ? n : null; };
const acfId = (v) => { const s = str(v); if (s === '') return null; return /^\d+$/.test(s) ? Number(s) : s; };

async function addProductReview(req, data) {
  const reviewTitle = str(data.reviewTitle).trim();
  const reviewContent = str(data.reviewText);
  const pslug = str(data.pslug);
  const token = str(data.token).trim();
  if (reviewTitle !== '' && reviewContent !== '' && pslug !== '') {
    if (token !== '') {
      if ((await validateSessionToken(token)) === false) error({ message: 'Invalid User Token.' });

      // get_page_by_path($pslug, OBJECT, 'product') — any status
      const product = await prisma.product.findFirst({ where: { slug: pslug, type: { not: 'variation' } }, select: { id: true }, orderBy: { id: 'asc' } });
      const productId = product ? product.id : null;
      const userId = decodeToken(token).id;

      const ratingValue = data.ratingValue;
      const ratingQuality = data.ratingQuality;
      const ratingPrice = data.ratingPrice;
      const avgRat = ((num(ratingValue) + num(ratingQuality) + num(ratingPrice)) / 3).toFixed(1);

      const meta = [
        { id: 1, key: 'acf:value', value: acfNumber(ratingValue) },
        { id: 2, key: 'acf:quality', value: acfNumber(ratingQuality) },
        { id: 3, key: 'acf:price', value: acfNumber(ratingPrice) },
        { id: 4, key: 'acf:rating_user', value: acfId(userId) },
        { id: 5, key: 'acf:rating_product_id', value: acfId(productId) },
        { id: 6, key: 'acf:average_rating', value: avgRat },
      ];
      const post = await prisma.post.create({
        data: { type: 'product_review', title: reviewTitle, content: reviewContent, status: 'pending', commentStatus: 'closed', pingStatus: 'closed', meta },
      });
      // pending posts have no post_name; the importer stores the ID as slug for those
      await prisma.post.update({ where: { id: post.id }, data: { slug: String(post.id) } });
      success({ message: 'Thank you for your review. It has been submitted for approval. ' });
    } else {
      error({ message: 'Opps! Something went wrong please try again ' });
    }
  } else {
    error({ message: 'Please fill the review form.' });
  }
}

module.exports = [
  { path: '/add-product-review/', methods: ['POST'], handler: addProductReview },
];
