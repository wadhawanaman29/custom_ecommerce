// User/session helpers: validate_user_session_token, getUserFromToken, access levels, cart meta.
const prisma = require('../../../db');
const { tokenDecrypt } = require('./crypto');
const { metaGet, metaSetMany } = require('./meta');
const acf = require('./acf');

// getUserFromToken / cryptoJsAesEncryptDecryptPhp__($token, 'decrypt') → { id, email, ... } | null
const decodeToken = (token) => tokenDecrypt(String(token ?? '').trim());

// validate_user_session_token($token): token must decrypt and match the token saved at login
async function validateSessionToken(token) {
  const t = String(token ?? '').trim();
  if (!t) return false;
  const data = decodeToken(t);
  if (!data || data.id === undefined || data.email === undefined) return false;
  const u = await prisma.user.findUnique({ where: { id: parseInt(data.id, 10) || 0 }, select: { meta: true } });
  if (!u) return false;
  const saved = metaGet(u.meta, '__user_session_token');
  if (!saved) return false;
  const fromMeta = decodeToken(saved);
  if (!fromMeta || fromMeta.id === undefined || fromMeta.email === undefined) return false;
  return fromMeta.id === data.id && fromMeta.email === data.email;
}

// Validates and loads the user for a token; null when invalid
async function userFromToken(token, { validate = true } = {}) {
  if (validate && !(await validateSessionToken(token))) return null;
  const data = decodeToken(token);
  if (!data || !data.id) return null;
  return prisma.user.findUnique({ where: { id: parseInt(data.id, 10) } });
}

// get_user_by('email' | 'id' | 'login')
async function getUserBy(field, value) {
  if (value === undefined || value === null || value === '') return null;
  if (field === 'id' || field === 'ID') return prisma.user.findUnique({ where: { id: parseInt(value, 10) || 0 } });
  if (field === 'email') return prisma.user.findFirst({ where: { email: String(value).trim().toLowerCase() } });
  if (field === 'login') return prisma.user.findFirst({ where: { login: String(value).trim() } });
  return null;
}

async function setUserMeta(userId, pairs) {
  const u = await prisma.user.findUnique({ where: { id: Number(userId) }, select: { meta: true } });
  if (!u) return null;
  const meta = metaSetMany(u.meta, pairs);
  await prisma.user.update({ where: { id: Number(userId) }, data: { meta } });
  return meta;
}

// get_field('user_access_level', 'user_<id>') — array of level slugs (or null)
async function userAccessLevel(user) {
  return acf.getField('user_access_level', acf.user(user));
}
async function setUserAccessLevel(userId, levels) {
  return setUserMeta(userId, { 'acf:user_access_level': levels });
}

// Persistent cart: '_woocommerce_persistent_cart_1' = { cart: { <key>: item } }
function persistentCart(user) {
  const v = metaGet(user.meta, '_woocommerce_persistent_cart_1', null);
  return v && typeof v === 'object' ? v : null;
}
const savePersistentCart = (userId, cart) => setUserMeta(userId, { _woocommerce_persistent_cart_1: cart });

// WC()->cart->generate_cart_id($product_id, $variation_id, $variation, $cart_item_data)
function generateCartId(productId, variationId = 0, variation = {}, cartItemData = {}) {
  const crypto = require('crypto');
  const parts = [productId];
  if (variationId && Number(variationId) !== 0) parts.push(variationId);
  if (variation && typeof variation === 'object' && Object.keys(variation).length) {
    let s = '';
    for (const [k, v] of Object.entries(variation)) s += `${String(k).trim()}${String(v).trim()}`;
    parts.push(s);
  }
  if (cartItemData && typeof cartItemData === 'object' && Object.keys(cartItemData).length) {
    let s = '';
    for (const [k, v] of Object.entries(cartItemData)) s += `${String(k).trim()}${typeof v === 'object' ? require('querystring').stringify(v) : String(v).trim()}`;
    parts.push(s);
  }
  return crypto.createHash('md5').update(parts.join('_')).digest('hex');
}

module.exports = { decodeToken, validateSessionToken, userFromToken, getUserBy, setUserMeta, userAccessLevel, setUserAccessLevel, persistentCart, savePersistentCart, generateCartId };
