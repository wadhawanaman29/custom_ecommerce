// validate-offer-oncheckout-api.php — automatic free-gift offers for the cart (brand / minimum spend /
// buy-X-get-free "free-gift-offer" posts) plus the cart reward tiers (gh_reward):
// POST /check-offer-checkout/ { totalProductsPrice, product_ids: [{ productId, qty }] }  (open)
const prisma = require('../../../db');
const { success } = require('../lib/respond');
const { price: fmtPrice } = require('../../../lib/format');
const acf = require('../lib/acf');
const wc = require('../lib/wc');
const media = require('../lib/media');
const { htmlDecode } = require('../lib/wp');
const { texturize } = require('../lib/content');
const { metaGet } = require('../lib/meta');
const { num, isNumeric, arrIntersect } = require('../lib/cart');

// strtotime() of an ACF "Y-m-d H:i:s" value (PHP's default timezone is UTC under WordPress); false → 0
function strtotime(s) {
  const m = String(s ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!m) return 0;
  return Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) / 1000);
}
const inRange = (start, end) => {
  const t = Math.floor(Date.now() / 1000);
  return t >= strtotime(start) && t <= strtotime(end);
};
// PHP 8 $a >= $b (numeric strings as numbers, otherwise string comparison)
const gte = (a, b) => (isNumeric(a) && isNumeric(b) ? Number(a) >= Number(b) : String(a ?? '') >= String(b ?? ''));

// PHP array with int keys → list when the keys are 0..n-1, else an object
const phpArr = (map) => {
  const entries = [...map.entries()];
  return entries.every(([k], i) => k === i) ? entries.map(([, v]) => v) : Object.fromEntries(entries);
};

async function giftProduct(p, offerType) {
  const d = wc.imageIds(p);
  return {
    id: p.id,
    name: htmlDecode(p.name),
    slug: p.slug,
    price: fmtPrice(p.price, p.priceText),
    regular_price: fmtPrice(p.regularPrice, p.regularPriceText),
    sale_price: fmtPrice(p.salePrice, p.salePriceText),
    images: await media.imagesData(d.imageId, d.gallery),
    offer_type: offerType,
  };
}

const brandMatches = (brand, brandId) => !!(brand && typeof brand === 'object' && brandId !== null && brandId !== undefined && brandId !== false && Number(brand.term_id) === Number(brandId));
const giftIdOf = (v) => (v && typeof v === 'object' ? v.ID : v);

async function freeGiftOffers(amount, productIds) {
  const posts = await prisma.post.findMany({ where: { type: 'free-gift-offer', status: 'publish' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
  const typeOf = (x) => String(metaGet(x.meta, 'acf:offer_type', metaGet(x.meta, 'offer_type', '')));
  const wanted = posts.filter((x) => ['brand_offer', 'minimum_offer', 'buy_get_free'].includes(typeOf(x))).slice(0, 10);
  const out = new Map(); // offer type → Map(loopCount → product)
  const put = (type, i, v) => {
    if (!out.has(type)) out.set(type, new Map());
    out.get(type).set(i, v);
  };
  const cartItems = Array.isArray(productIds) ? productIds : (productIds && typeof productIds === 'object' ? Object.values(productIds) : []);
  const brandCache = new Map();
  const brandOfItem = async (it) => {
    const id = it && typeof it === 'object' ? it.productId : undefined;
    if (!brandCache.has(String(id))) {
      const p = await wc.wcGetProduct(id);
      brandCache.set(String(id), p ? { p, brand: await acf.getField('brand', acf.product(p)) } : null);
    }
    return brandCache.get(String(id));
  };

  let loop = 0;
  for (const post of wanted) {
    const obj = acf.post(post);
    const offerType = await acf.getField('offer_type', obj);
    const start = await acf.getField('start_date', obj);
    const end = await acf.getField('end_date', obj);

    if (offerType === 'brand_offer') {
      const minimum = await acf.getField('minimum_cart_amount', obj);
      const brandId = await acf.getField('select_brand', obj);
      const giftId = await acf.getField('product_list', obj);
      let brandTotal = 0;
      for (const it of cartItems) {
        const b = await brandOfItem(it);
        if (b && brandMatches(b.brand, brandId)) brandTotal += num(fmtPrice(b.p.price, b.p.priceText)) * num(it.qty);
      }
      if (gte(brandTotal, minimum) && inRange(start, end)) {
        const gift = await wc.wcGetProduct(giftIdOf(giftId));
        if (gift) {
          for (const it of cartItems) {
            const b = await brandOfItem(it);
            if (b && brandMatches(b.brand, brandId)) put('brand_offer', loop, await giftProduct(gift, 'brand_offer'));
          }
        }
      }
    }

    if (offerType === 'minimum_offer') {
      const minimum = await acf.getField('minimum_cart_amount', obj);
      const giftId = await acf.getField('product_list', obj);
      if (gte(amount, minimum) && inRange(start, end)) {
        const gift = await wc.wcGetProduct(giftIdOf(giftId));
        if (gift) put('minimum_offer', loop, await giftProduct(gift, 'minimum_offer'));
      }
    }

    if (offerType === 'buy_get_free') {
      const giftId = await acf.getField('product_list', obj);
      let buyList = await acf.getField('buy_product_lisit', obj);
      if (!Array.isArray(buyList)) buyList = [];
      const apiIds = cartItems.map((it) => (it && typeof it === 'object' ? it.productId : null));
      const matching = arrIntersect(buyList, apiIds);
      if (matching.length === buyList.length && buyList.length > 0 && inRange(start, end)) {
        const gift = await wc.wcGetProduct(giftIdOf(giftId));
        if (gift) put('buy_get_free', loop, await giftProduct(gift, 'buy_get_free'));
      }
    }
    loop++;
  }
  if (!out.size) return [];
  // brand_offer is always a list: the cart reads it with .length/.forEach, so the old site's index-keyed
  // object (when the brand offer wasn't the first offer in the loop) silently dropped the gift
  return Object.fromEntries([...out.entries()].map(([k, m]) => [k, k === 'brand_offer' ? [...m.values()] : phpArr(m)]));
}

// gh_reward tiers ordered by threshold_amount (meta_value_num ASC); posts without the meta are skipped
async function rewardTiers() {
  const posts = await prisma.post.findMany({ where: { type: 'gh_reward', status: 'publish' }, orderBy: { id: 'asc' } });
  const threshold = (x) => metaGet(x.meta, 'acf:threshold_amount', metaGet(x.meta, 'threshold_amount', null));
  const withThreshold = posts.filter((x) => threshold(x) !== null).sort((a, b) => num(threshold(a)) - num(threshold(b)));
  const tiers = [];
  for (const post of withThreshold) {
    const obj = acf.post(post);
    const amount = await acf.getField('threshold_amount', obj);
    const giftId = giftIdOf(await acf.getField('free_gift', obj));
    const before = await acf.getField('message_before_goal', obj);
    const reached = await acf.getField('message_goal_reached', obj);
    let inStock = false;
    let stockQty = null;
    let giftName = '';
    if (giftId) {
      const g = await wc.wcGetProduct(giftId);
      if (g) {
        inStock = wc.isInStock(g);
        stockQty = g.manageStock ? g.stockQuantity : null;
        giftName = g.name;
      }
    }
    tiers.push({
      id: post.id,
      title: texturize(post.title || '').trim(), // get_the_title()
      threshold_amount: num(amount),
      gift_product_id: parseInt(giftId, 10) || 0,
      gift_name: giftName,
      gift_in_stock: inStock,
      gift_stock_qty: stockQty,
      message_before_goal: before,
      message_goal_reached: reached,
    });
  }
  return tiers;
}

async function checkOfferProduct(req, data) {
  const amount = data.totalProductsPrice;
  const productIds = data.product_ids !== undefined && data.product_ids !== null ? data.product_ids : [];
  const products = await freeGiftOffers(amount, productIds);
  success({ products, tiers: await rewardTiers() });
}

module.exports = [
  { path: '/check-offer-checkout/', methods: ['POST'], handler: checkOfferProduct, auth: false },
];
