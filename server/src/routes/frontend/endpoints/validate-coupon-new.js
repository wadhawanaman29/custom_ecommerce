// validate-coupon-new.php — coupon check on the checkout page:
// POST /validate-coupon-new/ { cartInfo: { products: [{ productId, qty }] }, couponCode, uemail, authToken }
//
// Live registration: apis/validate-coupon-new.php (required from frontend-apis/index.php). The plugin
// also ships apis/backup-coupon.php registering the same route, but index.php never requires it.
//
// This is the plugin's own coupon logic (not WC_Discounts): 16 hand-written include/exclude/category
// combinations per discount type, ported case by case with PHP array_intersect/array_diff semantics,
// including its quirks (fixed_product takes quantities by position, "1 use left" counts as used up,
// e-mail restrictions are ignored, free-shipping coupons with amount 0 skip the other checks, …).
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const { price: fmtPrice } = require('../../../lib/format');
const { decodeToken, getUserBy } = require('../lib/users');
const { metaGet } = require('../lib/meta');
const { phpDate } = require('../lib/dates');
const { permalink } = require('../lib/wp');
const acf = require('../lib/acf');
const wc = require('../lib/wc');
const media = require('../lib/media');
const {
  num, phpGt, looseEq, numberFormat, arrIntersect: inter, arrDiff: diff, arrUnique: uniq,
} = require('../lib/cart');

const truthy = (v) => !(v === undefined || v === null || v === '' || v === '0' || v === 0 || v === false || (Array.isArray(v) && !v.length));
const ids = (v) => (Array.isArray(v) ? v.map((x) => parseInt(x, 10)).filter(Boolean) : []);
const merge = (...a) => [].concat(...a);

// ── free-gift coupons (free-gift-offer posts with offer_type = coupon) ──

async function giftCouponPosts(code) {
  const posts = await prisma.post.findMany({ where: { type: 'free-gift-offer', status: 'publish' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
  const val = (p, k) => metaGet(p.meta, `acf:${k}`, metaGet(p.meta, k, null));
  // meta_query '=' on MySQL: case-insensitive, trailing spaces ignored
  const norm = (s) => String(s ?? '').toLowerCase().replace(/ +$/, '');
  return posts.filter((p) => String(val(p, 'offer_type')) === 'coupon' && val(p, 'coupon_code') !== null && norm(val(p, 'coupon_code')) === norm(code));
}

// is_valid_gift_coupon($code)
const isValidGiftCoupon = async (code) => (await giftCouponPosts(code)).length > 0;

// get_product_data_by_coupon($code) → product array or ''
async function productDataByCoupon(code) {
  const [post] = await giftCouponPosts(code);
  if (!post) return '';
  const obj = acf.post(post);
  const start = await acf.getField('start_date', obj);
  const end = await acf.getField('end_date', obj);
  let productId = await acf.getField('product_list', obj);
  const now = phpDate('Y-m-d H:i:s'); // current_time()
  if (!(String(start ?? '') <= now && String(end ?? '') >= now)) return '';
  if (productId && typeof productId === 'object') productId = productId.ID;
  const p = /^\d+$/.test(String(productId ?? '')) ? await wc.wcGetProduct(productId) : null;
  if (!p || p.stockStatus !== 'instock') return '';
  const d = wc.imageIds(p);
  return {
    id: p.id,
    name: p.name,
    price: fmtPrice(p.price, p.priceText),
    url: permalink(p, 'product'),
    slug: p.slug,
    images: await media.imagesData(d.imageId, d.gallery),
    offer_type: 'coupon',
  };
}

// ── check_couponNew ──

// ischeckAllValidationNew(...)
function isValidationFail(v) {
  let fail = 0;
  if (v.limitPerUser && v.userUsageLeft <= 0) fail = 1;
  // `$products_excluded_categories > 0` is always true for an array: fails when every cart category is excluded
  if (!diff(uniq(v.categoryIds), uniq(v.excludedCategories)).length) fail = 1;
  if (v.limitItems > 0 && v.totalItems > v.limitItems) fail = 1;
  if (v.expiryDate && v.expiryDate <= v.today) fail = 1;
  if (v.usageLeft > 0 && v.usageLeft <= 1) fail = 1;
  if (v.minimum > 0 && v.totalPrice < v.minimum) fail = 1;
  if (v.maximum > 0 && v.totalPrice > v.maximum) fail = 1;
  return fail;
}

// The discounted product list for percent / fixed_product coupons (fixed_product differs only in
// the category-only case, where array_intersect keeps the category list's order/duplicates)
function discountedProducts(type, f, cart, I, E, catArr, excArr) {
  switch (f) {
    case '1000': return inter(I, cart);
    case '0100': return diff(cart, E);
    case '0010': return type === 'fixed_product' ? inter(catArr, cart) : inter(cart, catArr);
    case '0001': return diff(cart, excArr);
    case '1100': return inter(cart, diff(I, E));
    case '1010': return inter(cart, uniq(merge(I, catArr)));
    case '1001': return inter(cart, diff(I, excArr));
    case '0110': return inter(cart, diff(catArr, E));
    case '0101': return diff(cart, uniq(merge(excArr, E)));
    case '0011': return inter(cart, diff(catArr, excArr));
    case '1110': return inter(cart, diff(uniq(merge(I, catArr)), E));
    case '1101': return inter(cart, diff(I, uniq(merge(excArr, E))));
    case '1011': return inter(cart, diff(uniq(merge(catArr, I)), excArr));
    case '0111': return inter(cart, diff(catArr, uniq(merge(E, excArr))));
    case '1111': return inter(uniq(merge(diff(I, E, excArr), diff(catArr, E, excArr))), cart);
    default: return cart; // '0000'
  }
}

// fixed_cart: [discounted, no_discount] — the coupon applies only when the first is non-empty and the second empty
function fixedCartSets(f, cart, I, E, catArr, excArr) {
  switch (f) {
    case '1000': return [inter(I, cart), []];
    case '0100': return [diff(cart, E), inter(cart, E)];
    case '0010': return [inter(cart, catArr), []];
    case '0001': return [diff(cart, excArr), diff(cart, excArr)];
    case '1100': return [inter(cart, diff(I, E)), inter(cart, E)];
    case '1010': return [inter(cart, uniq(merge(I, catArr))), []];
    case '1001': return [inter(cart, diff(I, excArr)), inter(cart, excArr)];
    case '0110': return [inter(cart, diff(catArr, E)), inter(cart, E)];
    case '0101': { const pid = uniq(merge(excArr, E)); return [diff(cart, pid), inter(cart, pid)]; }
    case '0011': return [inter(cart, diff(catArr, excArr)), inter(cart, excArr)];
    case '1110': return [inter(cart, diff(uniq(merge(I, catArr)), E)), inter(cart, E)];
    case '1101': { const pd = uniq(merge(excArr, E)); return [inter(cart, diff(I, pd)), inter(cart, pd)]; }
    case '1011': return [inter(cart, diff(uniq(merge(I, catArr)), excArr)), inter(cart, excArr)];
    case '0111': { const pd = uniq(merge(E, excArr)); return [inter(cart, diff(catArr, pd)), inter(cart, pd)]; }
    case '1111': {
      const notDiscount = merge(diff(E, excArr), diff(excArr, E));
      return [inter(uniq(merge(diff(I, E, excArr), diff(catArr, E, excArr))), cart), inter(cart, notDiscount)];
    }
    default: return [cart, []]; // '0000'
  }
}

async function checkCouponNew(code, productIds, userId, isLogin, uemail) {
  let key;
  if (isLogin) {
    const user = await getUserBy('id', userId);
    key = user ? user.id : null;
  } else key = uemail;

  // new WC_Coupon($code): published coupon by code (post_title, case-insensitive)
  const lookup = String(code ?? '');
  const coupon = lookup.trim() ? await prisma.coupon.findFirst({ where: { code: lookup.toLowerCase(), status: 'publish' } }) : null;

  // Products referenced by the cart (wc_get_product); unknown IDs are dropped (live fatals on them)
  const rows = await prisma.product.findMany({
    where: { id: { in: [...new Set(productIds.map(([id]) => parseInt(id, 10)).filter(Boolean))] }, status: { not: 'trash' } },
    select: { id: true, price: true, regularPrice: true, categories: { select: { id: true, name: true } } },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const prod = (id) => (/^\d+$/.test(String(id ?? '').trim()) ? byId.get(parseInt(id, 10)) : undefined);
  const lines = productIds.filter(([id]) => prod(id));

  const couponType = coupon ? coupon.discountType : 'fixed_cart';
  const excludeSale = coupon ? coupon.excludeSaleItems : false;
  const I = coupon ? ids(coupon.productIds) : [];
  const E = coupon ? ids(coupon.excludedProductIds) : [];
  const C = coupon ? ids(coupon.productCategories) : [];
  const X = coupon ? ids(coupon.excludedProductCategories) : [];

  // cart products the coupon can see (percent + exclude-sale skips products on sale)
  const cart = [];
  let totalItems = 0;
  for (const [id, qty] of lines) {
    const p = prod(id);
    if (couponType === 'percent' && excludeSale && phpGt(fmtPrice(p.regularPrice, p.regularPriceText), fmtPrice(p.price, p.priceText))) continue;
    cart.push(id);
    totalItems += num(qty);
  }

  // category matches
  const categoryIds = [];
  let catArr = [];
  let excArr = [];
  for (const pid of cart) {
    const terms = [...(prod(pid).categories || [])].sort((a, b) => a.name.localeCompare(b.name));
    for (const t of terms) {
      categoryIds.push(t.id);
      if (C.includes(t.id)) catArr.push(pid);
      if (X.includes(t.id)) excArr.push(pid);
    }
  }
  if (!catArr.length) catArr = [0];
  if (!excArr.length) excArr = [0];

  // cart total the coupon applies to
  let totalPrice = 0;
  for (const [id, qty] of lines) {
    const p = prod(id);
    const price = fmtPrice(p.price, p.priceText);
    if (couponType === 'percent' && excludeSale && (parseFloat(fmtPrice(p.regularPrice, p.regularPriceText)) || 0) > (parseFloat(price) || 0)) continue;
    totalPrice += num(price) * num(qty);
  }

  if (!coupon || coupon.code !== lookup.toLowerCase()) {
    return { coupon_applied: 'no', Message: 'Coupon does not exist.' };
  }

  const amountStr = fmtPrice(coupon.amount) || '0'; // get_amount() (wc_format_decimal of the stored meta)
  const amount = num(amountStr);
  const usageLimit = coupon.usageLimit || 0;
  const usageCount = coupon.usageCount || 0;
  const limitPerUser = coupon.usageLimitPerUser || 0;
  const usedByKey = key === null || key === undefined ? '' : String(key).toLowerCase();
  const userUses = usedByKey ? await prisma.couponUsage.count({ where: { couponId: coupon.id, usedBy: usedByKey } }) : 0;
  const isShippingFree = !!coupon.freeShipping;

  const fail = isValidationFail({
    today: new Date().toISOString().slice(0, 10), // date('Y-m-d') — WordPress runs PHP in UTC
    expiryDate: coupon.dateExpires ? phpDate('Y-m-d', coupon.dateExpires) : '',
    usageLeft: usageLimit - usageCount,
    minimum: num(coupon.minimumAmount),
    maximum: num(coupon.maximumAmount),
    totalPrice,
    totalItems,
    limitItems: coupon.limitUsageToXItems || 0,
    limitPerUser,
    userUsageLeft: limitPerUser - userUses,
    categoryIds,
    excludedCategories: X,
  });

  const f = [I, E, C, X].map((a) => (a.length ? '1' : '0')).join('');
  const qtyByPosition = (n) => (lines[n] ? num(lines[n][1]) : 0);
  const qtyOf = (pid) => {
    const i = lines.findIndex(([id]) => looseEq(id, pid));
    return num(lines[i < 0 ? 0 : i][1]);
  };
  const priceOf = (pid) => num(fmtPrice((prod(pid) || {}).price));

  switch (couponType) {
    case 'percent': {
      if (!(amount > 0)) {
        if (isShippingFree) return { coupon_applied: 'yes', Message: ' Coupon Avaiable.', total_discount_amount: 0, isShippingFree };
        return { coupon_applied: 'no', Message: 'Coupon is blank' };
      }
      const list = discountedProducts('percent', f, cart, I, E, catArr, excArr);
      let discount = 0;
      for (const pid of list) discount += (priceOf(pid) * amount * qtyOf(pid)) / 100;
      if (f === '1111' && !list.length) discount = null;
      if (fail === 0 && discount !== null && discount !== 0 && totalPrice >= discount) {
        return { coupon_applied: 'yes', Message: ' Coupon Avaiable.', total_discount_amount: numberFormat(discount, 2), isShippingFree };
      }
      return { coupon_applied: 'no', Message: 'Invalid Coupon.' };
    }
    case 'fixed_cart': {
      if (!(amount > 0)) return { coupon_applied: 'no', Message: 'Coupon is blank.' };
      const [discounted, noDiscount] = fixedCartSets(f, cart, I, E, catArr, excArr);
      const discount = discounted.length && !noDiscount.length ? amountStr : 0;
      if (fail === 0 && num(discount) > 0 && totalPrice > num(discount)) {
        return { total_discount_amount: discount, coupon_applied: 'yes', isShippingFree };
      }
      return { coupon_applied: 'no', Message: 'Invalid Coupon.' };
    }
    case 'fixed_product': {
      if (!(amount > 0)) return { coupon_applied: 'no', Message: 'Coupon is blank.' };
      const list = discountedProducts('fixed_product', f, cart, I, E, catArr, excArr);
      let discount = 0;
      list.forEach((pid, n) => { discount += amount * qtyByPosition(n); });
      if (f === '1111' && !list.length) discount = null;
      if (fail === 0 && discount !== null && discount !== 0 && totalPrice > discount) {
        return { coupon_applied: 'yes', Message: ' Coupon Avaiable.', total_discount_amount: numberFormat(discount, 2), isShippingFree };
      }
      return { coupon_applied: 'no', Message: 'Invalid Coupon.' };
    }
    default:
      return null; // unknown discount type: the PHP function falls through and returns nothing
  }
}

async function validateCouponNew(req, data) {
  const couponCode = data.couponCode;
  if (!truthy(couponCode)) error({ message: 'Please Enter Coupon Code.' });

  if (await isValidGiftCoupon(couponCode)) success({ gift_coupon: await productDataByCoupon(couponCode) });

  const cartInfo = data.cartInfo && typeof data.cartInfo === 'object' ? data.cartInfo : {};
  const products = cartInfo.products && typeof cartInfo.products === 'object' ? Object.values(cartInfo.products) : [];
  const validateProduct = products.map((p) => [p && typeof p === 'object' ? p.productId : undefined, p && typeof p === 'object' ? p.qty : undefined]);

  let isLogin = false;
  let userId = '';
  if (truthy(data.authToken)) {
    isLogin = true;
    userId = (decodeToken(data.authToken) || {}).id;
  }

  const response = await checkCouponNew(couponCode, validateProduct, userId, isLogin, data.uemail);
  if (response && response.coupon_applied === 'no') error(response);
  success(response);
}

module.exports = [
  { path: '/validate-coupon-new/', methods: ['POST'], handler: validateCouponNew },
];
