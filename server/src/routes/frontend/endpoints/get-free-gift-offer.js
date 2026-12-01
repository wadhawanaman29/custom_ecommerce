// get-free-gift-offer-api.php — gift products of the current "cart_offer" free-gift-offer posts:
// POST /free-gift-offer-api/
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const acf = require('../lib/acf');
const wc = require('../lib/wc');
const media = require('../lib/media');
const { htmlDecode } = require('../lib/wp');
const { metaGet } = require('../lib/meta');
const { nowInRange } = require('../lib/offers');

async function getFreeGift() {
  // WP_Query: free-gift-offer, publish, meta offer_type = 'cart_offer', post_date DESC, 10 per page
  const posts = await prisma.post.findMany({ where: { type: 'free-gift-offer', status: 'publish' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
  const typeOf = (x) => String(metaGet(x.meta, 'acf:offer_type', metaGet(x.meta, 'offer_type', '')) ?? '');
  const wanted = posts.filter((x) => typeOf(x) === 'cart_offer').slice(0, 10);
  if (!wanted.length) error({ message: 'Missing Parameter' }); // have_posts() false

  const products = [];
  for (const post of wanted) {
    const obj = acf.post(post);
    let pid = await acf.getField('product_list', obj);
    if (pid && typeof pid === 'object') pid = pid.ID;
    const start = await acf.getField('start_date', obj);
    const end = await acf.getField('end_date', obj);
    if (!nowInRange(start, end)) continue;
    const p = await wc.wcGetProduct(pid);
    if (!p) continue; // PHP fatals on a missing gift product
    const d = await wc.productData(p);
    products.push({
      id: d.id,
      name: htmlDecode(d.name),
      slug: d.slug,
      price: d.price,
      regular_price: d.regular_price,
      sale_price: d.sale_price,
      images: await media.imagesData(d.image_id, d.gallery_image_ids),
    });
  }
  success({ products });
}

module.exports = [
  { path: '/free-gift-offer-api/', methods: ['POST'], handler: getFreeGift },
];
