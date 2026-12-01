// Custom-Cart-Promotions plugin (index.php, ghr_get_cart_rewards_data) — spend-and-get tiers for the
// cart progress bar: POST /cart-rewards (permission_callback __return_true → public)
const prisma = require('../../../db');
const acf = require('../lib/acf');
const wc = require('../lib/wc');
const media = require('../lib/media');
const { success } = require('../lib/respond');
const { metaGet } = require('../lib/meta');
const { htmlDecode } = require('../lib/wp');

// esc_html(): escape &, <, >, ", ' without double-encoding existing entities
const escHtml = (s) => String(s ?? '')
  .replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;')
  .replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');

const idOf = (v) => (v && typeof v === 'object' ? v.ID ?? v.id : v);

async function cartRewards() {
  // WP_Query gh_reward, meta_key threshold_amount (posts without it are excluded), meta_value_num ASC
  const posts = await prisma.post.findMany({ where: { type: 'gh_reward', status: 'publish' }, orderBy: { id: 'asc' } });
  const threshold = (p) => metaGet(p.meta, 'acf:threshold_amount', metaGet(p.meta, 'threshold_amount', null));
  const tiersPosts = posts
    .filter((p) => threshold(p) !== null && threshold(p) !== undefined)
    .sort((a, b) => (parseFloat(threshold(a)) || 0) - (parseFloat(threshold(b)) || 0));

  const tiers = [{ target: 100, label: 'Free Shipping', isActionable: false }];
  let protection = {}; // PHP reuses $returnProtectionProduct across iterations
  for (const post of tiersPosts) {
    const obj = acf.post(post);
    const amount = await acf.getField('threshold_amount', obj);
    const giftId = idOf(await acf.getField('free_gift', obj));
    const reached = await acf.getField('message_goal_reached', obj);
    const p = giftId ? await wc.wcGetProduct(giftId) : null;
    if (!p || !wc.isInStock(p)) continue;
    const d = await wc.productData(p);
    protection = {
      ...protection,
      id: giftId,
      name: htmlDecode(d.name),
      slug: d.slug,
      sku: d.sku,
      price: d.price,
      regular_price: d.regular_price,
      sale_price: d.sale_price,
      images: await media.imagesData(d.image_id, d.gallery_image_ids),
    };
    tiers.push({
      target: parseInt(amount, 10) || 0,
      label: escHtml(htmlDecode(d.name)),
      message_goal_reached: reached,
      giftProductId: parseInt(giftId, 10) || 0,
      returnProtectionProduct: protection,
      isActionable: true,
    });
  }
  success(tiers);
}

module.exports = [
  { path: '/cart-rewards', methods: ['POST'], auth: false, handler: cartRewards },
];
