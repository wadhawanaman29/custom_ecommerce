// update-user-cart-api.php — add / increment / decrement / set quantity of a product in the user's
// persistent cart: POST /update-user-cart/ { _auht_token, product_id, action, newQty }
const { success, error } = require('../lib/respond');
const { validateSessionToken, decodeToken, getUserBy } = require('../lib/users');
const { price: fmtPrice } = require('../../../lib/format');
const wc = require('../lib/wc');
const cart = require('../lib/cart');

const isset = (v) => v !== undefined && v !== null;
const phpEmpty = (v) => v === undefined || v === null || v === '' || v === '0' || v === 0 || v === false;
const trim = (v) => String(v).replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

// getUpdatedCartData($action, $quantity, $key, $cart_data, $product, $newQty) on an item list
function updatedItems(action, quantity, key, items, product, newQty) {
  let qty = quantity;
  if (!phpEmpty(newQty)) {
    qty = newQty;
  } else if (action === 'remove') {
    if (cart.looseEq(qty, 1)) return items.length === 1 ? [] : items.filter(([k]) => k !== key);
    qty = cart.num(qty) - 1;
  } else {
    qty = cart.num(qty) + 1;
  }
  const total = cart.phpRound(cart.num(qty) * cart.num(fmtPrice(product.price, product.priceText)), 2);
  return items.map(([k, v]) => (k === key ? [k, { ...v, quantity: qty, line_subtotal: total, line_total: total }] : [k, v]));
}

async function updateUserCartItems(req, data) {
  const err = { message: 'Missing Parameter' };
  if (isset(data._auht_token) && isset(data.product_id) && isset(data.action)) {
    const token = trim(data._auht_token);
    const productId = trim(data.product_id);
    const action = trim(data.action);
    const newQty = isset(data.newQty) ? trim(data.newQty) : 0;
    if (!phpEmpty(token) && !phpEmpty(productId) && !phpEmpty(action)) {
      if (!(await validateSessionToken(token))) error({ message: 'Invalid User Token.' });
      const userId = (decodeToken(token) || {}).id;
      if (cart.ctypeDigit(userId)) {
        const user = await getUserBy('id', userId);
        if (user) {
          const product = /^\d+$/.test(productId) ? await wc.wcGetProduct(productId) : null;
          if (product) {
            if (!(await cart.hasProductAccess(product, user))) error({ message: "You don't have access to this product" });
            const { data: cartData, items } = await cart.getCartData(userId);
            const found = items.find(([, v]) => v && cart.looseEq(v.product_id, productId));
            if (found) {
              const next = updatedItems(action, found[1].quantity, found[0], items, product, newQty);
              await cart.saveCart(userId, cart.withItems(cartData, next));
            } else if (action === 'add' && cart.looseEq(newQty, 0)) {
              const cartItems = cartData && cartData.cart && typeof cartData.cart === 'object' ? cartData.cart : null;
              const key = cart.generateCartId(productId, cartItems);
              const price = fmtPrice(product.price, product.priceText);
              const item = {
                key,
                product_id: productId,
                variation_id: 0,
                variation: [],
                quantity: 1,
                line_tax_data: { subtotal: [], total: [] },
                line_subtotal: price,
                line_subtotal_tax: 0,
                line_total: price,
                line_tax: 0,
              };
              const next = items.some(([k]) => k === key) ? items.map(([k, v]) => [k, k === key ? item : v]) : [...items, [key, item]];
              await cart.saveCart(userId, cart.withItems(cartData, next));
            }
            const { items: updated } = await cart.getCartData(userId);
            success(await cart.cartSummary(updated, { variant: 'update' }));
          } else err.message = 'Invalid ProductID';
        } else err.message = 'Invalid UserID';
      } else err.message = 'Invalid DataType of UserID';
    } else err.message = 'Invalid Data';
  }
  error(err);
}

module.exports = [
  { path: '/update-user-cart/', methods: ['POST'], handler: updateUserCartItems },
];
