// user-login-api.php — POST /user-login/ { email, password, update_cart?, cartProductInfo? }
// Returns the session token (wp_send_json_success($token)) and stores it as __user_session_token.
const prisma = require('../../../db');
const { verifyPassword, hashPassword, needsRehash } = require('../../../lib/password');
const { price: fmtPrice } = require('../../../lib/format');
const { success, error } = require('../lib/respond');
const { tokenEncrypt } = require('../lib/crypto');
const { getUserBy, setUserMeta, userAccessLevel } = require('../lib/users');
const { metaGet } = require('../lib/meta');
const wc = require('../lib/wc');
const { generateCartId } = require('../lib/cart');
const { phpTrimVal, isset, truthy, looseEqZero } = require('../lib/account');

const CART_META = '_woocommerce_persistent_cart_1';
const utcDate = () => new Date().toISOString().slice(0, 10); // PHP date('Y-m-d') — WordPress runs PHP in UTC
const utcDateTime = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

// strtotime($s) → date('Y-m-d') (false → 1970-01-01)
function ymd(s) {
  const str = String(s).trim();
  const m = str.match(/^(\d{4})-?(\d{2})-?(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const t = Date.parse(str);
  return Number.isNaN(t) ? '1970-01-01' : new Date(t).toISOString().slice(0, 10);
}

async function mergeCart(user, data) {
  if (!isset(data, 'update_cart')) return;
  if (!truthy(phpTrimVal(data.update_cart))) return; // trim($update_cart) == true
  if (!isset(data, 'cartProductInfo')) return;
  let info = data.cartProductInfo;
  if (!truthy(info)) return;

  let cart = { cart: [] };
  await setUserMeta(user.id, { [CART_META]: cart });
  if (typeof info === 'string') {
    try { info = JSON.parse(info); } catch { info = null; }
  }
  const items = {};
  for (const productIn of Array.isArray(info) ? info : (info && typeof info === 'object' ? Object.values(info) : [])) {
    if (!productIn || typeof productIn !== 'object' || !Object.keys(productIn).length) continue;
    const avail = await wc.validateProductForCheckout(productIn.id, productIn.qty);
    if (avail.success !== true) continue;
    const p = await prisma.product.findUnique({ where: { id: Number(productIn.id) }, select: { price: true } });
    const price = fmtPrice(p ? p.price : '', p ? p.priceText : null);
    // generate_cart_id($id, 0, array(), $cart_data['cart']) — the plugin passes the cart built so far as item data
    const key = generateCartId(productIn.id, items);
    items[key] = {
      key,
      product_id: productIn.id,
      variation_id: 0,
      variation: [],
      quantity: productIn.qty,
      line_tax_data: { subtotal: [], total: [] },
      line_subtotal: price,
      line_subtotal_tax: 0,
      line_total: wc.totalPrice(productIn.qty, price || 0),
      line_tax: 0,
    };
  }
  cart = { cart: Object.keys(items).length ? items : [] };
  await setUserMeta(user.id, { [CART_META]: cart });
}

async function getUserAuthenticate(req, data) {
  const returnError = { message: 'Missing Parameter' };
  if (isset(data, 'email') && isset(data, 'password')) {
    const email = phpTrimVal(data.email);
    const user = await getUserBy('email', email);
    if (!user) {
      returnError.message = "This email doesn't Exists. Please try login with a Valid email!";
      error(returnError);
    }
    const password = String(data.password);
    if (password === '' || !(await verifyPassword(password, user.passwordHash))) {
      returnError.message = 'The password you entered is incorrect.';
      error(returnError);
    }
    // WordPress re-hashes legacy hashes after a successful login
    if (needsRehash(user.passwordHash)) {
      await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(password) } });
    }

    if (looseEqZero(metaGet(user.meta, 'account_activated', ''))) {
      returnError.message = 'Your Account is not verified.';
      error(returnError);
    }

    await mergeCart(user, data);

    const fresh = await prisma.user.findUnique({ where: { id: user.id } });
    let levels = await userAccessLevel(fresh);
    if (levels === null || levels === undefined || levels === '' || levels === false || (Array.isArray(levels) && !levels.length)) levels = ['default'];
    else if (!Array.isArray(levels)) levels = typeof levels === 'object' ? Object.values(levels) : [levels];

    // 60 day access of Level 1: drop it once access_level_1_exp has passed
    const pos = levels.indexOf('access_level_1');
    if (pos !== -1) {
      const exp = metaGet(fresh.meta, 'access_level_1_exp', '');
      if (exp !== '' && exp !== null && exp !== undefined) {
        if (utcDate() > ymd(exp)) {
          levels = levels.filter((_, i) => i !== pos);
          await setUserMeta(user.id, { 'acf:user_access_level': levels, access_level_1_start: '', access_level_1_exp: '' });
        }
      }
    }

    // Level 2: granted automatically once per customer, at their first login. No expiry.
    const granted = metaGet((await prisma.user.findUnique({ where: { id: user.id }, select: { meta: true } })).meta, 'access_level_2_auto_granted', '');
    if (granted === '' || granted === null || granted === undefined) {
      const pairs = {};
      if (!levels.includes('access_level_2') && !levels.includes('all_access')) {
        levels = levels.filter((l) => l !== 'default');
        levels.push('access_level_2');
        pairs['acf:user_access_level'] = levels;
      }
      Object.assign(pairs, { access_level_2_start: '', access_level_2_exp: '', access_level_2_auto_granted: utcDateTime() });
      await setUserMeta(user.id, pairs);
    }

    const fname = fresh.firstName !== '' && fresh.firstName !== null && fresh.firstName !== undefined ? fresh.firstName : ' User';
    const returnUser = { id: user.id, email: user.email, name: user.login, fname, user_access_level: levels };
    const token = JSON.parse(tokenEncrypt(returnUser));
    await setUserMeta(user.id, { __user_session_token: token });
    success(token);
  }
  error(returnError);
}

module.exports = [
  { path: '/user-login/', methods: ['POST'], handler: getUserAuthenticate },
];
