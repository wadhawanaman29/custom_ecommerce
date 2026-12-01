// Cart / coupon helpers shared by the cart endpoints (user-cart-detail, update-user-cart,
// delete-cart-item) and validate-coupon-new: ports of getCartData / getUpdatedCartData / removeItem
// (src/functions.php), the cart summary loop the three cart endpoints repeat, the product access
// check, and small PHP built-ins whose quirks the plugin relies on.
const crypto = require('crypto');
const prisma = require('../../../db');
const { price: fmtPrice } = require('../../../lib/format');
const { metaGet } = require('./meta');
const { setUserMeta } = require('./users');
const media = require('./media');
const acf = require('./acf');
const wc = require('./wc');
const { htmlDecode } = require('./wp');

const TAX_RATE = 9.09; // index.php define('TAX_RATE', 9.09)
const CART_META = '_woocommerce_persistent_cart_1';

// ── PHP built-ins ──

// round($v, $dp) — half away from zero, with PHP's pre-rounding of the scaled value
function phpRound(value, dp = 2) {
  const n = Number(value) || 0;
  const f = 10 ** dp;
  const scaled = Number((Math.abs(n) * f).toPrecision(15));
  return (Math.sign(n) * Math.round(scaled)) / f || 0;
}
// number_format($v, $dp, '.', '')
const numberFormat = (value, dp = 2) => phpRound(value, dp).toFixed(dp);

// ctype_digit($v): strings must be all digits; ints -128..255 are treated as an ASCII code,
// larger ints as their decimal string (so user IDs 1..255 other than 48..57 fail, like on live)
function ctypeDigit(v) {
  if (typeof v === 'number') {
    if (!Number.isInteger(v)) return false;
    if (v >= -128 && v <= 255) return v >= 48 && v <= 57;
    return v > 0;
  }
  return typeof v === 'string' && /^\d+$/.test(v);
}

// PHP loose-ish numeric conversion for arithmetic on meta strings ('' / null → 0)
const num = (v) => {
  if (v === true) return 1;
  const n = parseFloat(v);
  return Number.isNaN(n) ? 0 : n;
};
const isNumeric = (v) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(v));
// PHP 8 comparison $a > $b for scalars (numeric strings compare as numbers, others as strings)
function phpGt(a, b) {
  if (isNumeric(a) && isNumeric(b)) return Number(a) > Number(b);
  if (typeof a === 'number' || typeof b === 'number') {
    // number vs non-numeric string: compare the number as a string
    return String(a ?? '') > String(b ?? '');
  }
  return String(a ?? '') > String(b ?? '');
}

// PHP 8 loose == for scalars (numeric strings compare as numbers)
const looseEq = (a, b) => (isNumeric(a) && isNumeric(b) ? Number(a) === Number(b) : String(a ?? '') === String(b ?? ''));

// array_intersect / array_diff / array_unique (values compared as strings, first array's order kept)
const sameStr = (x, y) => String(x) === String(y);
const arrIntersect = (a, ...others) => (a || []).filter((v) => others.every((o) => (o || []).some((x) => sameStr(x, v))));
const arrDiff = (a, ...others) => (a || []).filter((v) => !others.some((o) => (o || []).some((x) => sameStr(x, v))));
function arrUnique(a) {
  const seen = new Set();
  return (a || []).filter((v) => (seen.has(String(v)) ? false : (seen.add(String(v)), true)));
}

// http_build_query (PHP_QUERY_RFC1738) — used by WC()->cart->generate_cart_id
function httpBuildQuery(data, prefix) {
  const enc = (s) => encodeURIComponent(s).replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`).replace(/%20/g, '+');
  const parts = [];
  for (const [k, v] of Object.entries(data || {})) {
    if (v === null || v === undefined) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') {
      const s = httpBuildQuery(v, key);
      if (s) parts.push(s);
    } else {
      const val = v === true ? '1' : v === false ? '0' : String(v);
      parts.push(`${enc(key)}=${enc(val)}`);
    }
  }
  return parts.join('&');
}
const phpTrim = (s) => String(s).replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

// WC()->cart->generate_cart_id($productId, 0, array(), $cartItemData)
function generateCartId(productId, cartItemData) {
  const parts = [productId];
  if (cartItemData && typeof cartItemData === 'object' && Object.keys(cartItemData).length) {
    let key = '';
    for (const [k, v] of Object.entries(cartItemData)) key += phpTrim(k) + phpTrim(v && typeof v === 'object' ? httpBuildQuery(v) : v === true ? '1' : v === false || v === null || v === undefined ? '' : String(v));
    parts.push(key);
  }
  return crypto.createHash('md5').update(parts.join('_')).digest('hex');
}

// ── cart storage ──

// getCartData($userId): unserialized '_woocommerce_persistent_cart_1' (false when the user has none).
// Returns { data, items } — data is the stored value, items a [key, item][] list of $data['cart'].
async function getCartData(userId) {
  const u = await prisma.user.findUnique({ where: { id: Number(userId) || 0 }, select: { meta: true } });
  const data = u ? metaGet(u.meta, CART_META, false) : false;
  const cart = data && typeof data === 'object' ? data.cart : null;
  const items = cart && typeof cart === 'object' ? Object.entries(cart) : [];
  return { data: data && typeof data === 'object' && !Array.isArray(data) ? data : false, items };
}

// Rebuilds { ...data, cart: {...} } from an item list (PHP keeps an empty cart as array())
function withItems(data, items) {
  const base = data && typeof data === 'object' ? { ...data } : {};
  base.cart = items.length ? Object.fromEntries(items) : [];
  return base;
}

const saveCart = (userId, value) => setUserMeta(userId, { [CART_META]: value });

// ── product access ──

// The plugin's inline access check: product_access_level vs the user's user_access_level
async function hasProductAccess(product, userRow) {
  const level = await wc.accessLevel(product);
  if (level === 'none') return true;
  let userLevels = userRow ? await acf.getField('user_access_level', acf.user(userRow)) : null;
  if (userLevels === null || userLevels === undefined || userLevels === '' || userLevels === false || (Array.isArray(userLevels) && !userLevels.length)) userLevels = ['default'];
  const list = Array.isArray(userLevels) ? userLevels : (typeof userLevels === 'object' ? Object.values(userLevels) : [userLevels]);
  return list.some((l) => sameStr(l, level)) || list.some((l) => sameStr(l, 'all_access'));
}

// ── cart summary (the loop repeated by the three cart endpoints) ──

// variant: 'detail' (user-cart-detail: access filter, missing products skipped, price rounded only
// when non-zero), 'update' (update-user-cart), 'delete' (delete-cart-item: no slug/categories)
async function cartSummary(items, { variant, userRow }) {
  const out = {};
  let totalCount = 0;
  let totalPrice = 0;
  let totalTax = 0;
  const ids = [...new Set(items.map(([, v]) => parseInt(v && v.product_id, 10)).filter(Boolean))];
  const rows = ids.length ? await prisma.product.findMany({ where: { id: { in: ids }, status: { not: 'trash' } }, include: { categories: { select: { id: true, name: true } }, images: { select: { mediaId: true, position: true }, orderBy: { position: 'asc' } } } }) : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const [, val] of items) {
    const pid = val ? val.product_id : undefined;
    const p = byId.get(parseInt(pid, 10));
    if (!p) continue; // wc_get_product() false (live fatals for update/delete; skipped here)
    if (variant === 'detail' && !(await hasProductAccess(p, userRow))) continue;
    const info = {};
    const price = fmtPrice(p.price, p.priceText);
    const imageId = p.images && p.images[0] ? p.images[0].mediaId : '';
    const qty = val.quantity;
    const lineTotal = phpRound(num(qty) * num(price), 2);
    const isTaxable = p.taxStatus !== 'none';
    const cats = [...(p.categories || [])].sort((a, b) => a.name.localeCompare(b.name)).map((c) => c.name);
    if (variant === 'detail') {
      info.productId = pid;
      info.image = await media.productImgSrc(imageId);
      info.name = htmlDecode(p.name);
      info.price = price;
      info.slug = p.slug;
      info.qty = qty;
      info.totalPrice = lineTotal;
      info.categories = cats;
    } else {
      info.productId = pid;
      info.image = await media.productImgSrc(imageId);
      info.name = htmlDecode(p.name);
      info.price = price;
      info.qty = qty;
      if (variant === 'update') info.slug = p.slug;
      info.totalPrice = lineTotal;
      if (variant === 'update') info.categories = cats;
    }
    if (isTaxable) {
      info.tax = phpRound((TAX_RATE * info.totalPrice) / 100, 2);
      info.is_taxable = true;
    } else {
      info.tax = 0;
      info.is_taxable = false;
    }
    (out.products = out.products || []).push(info);
    totalCount += num(qty);
    totalPrice += info.totalPrice;
    totalTax += info.tax;
  }
  if (!out.products) out.products = [];
  out.totalProductsCount = totalCount;
  out.totalProductsPrice = variant === 'update' || totalPrice ? phpRound(totalPrice, 2) : totalPrice;
  out.tax = phpRound(totalTax, 2);
  return out;
}

module.exports = {
  TAX_RATE, CART_META, looseEq, phpRound, numberFormat, ctypeDigit, num, isNumeric, phpGt, arrIntersect, arrDiff, arrUnique, httpBuildQuery, generateCartId,
  getCartData, withItems, saveCart, hasProductAccess, cartSummary,
};
