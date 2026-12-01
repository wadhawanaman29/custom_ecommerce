// delete-cart-item-api.php — remove a product from the user's persistent cart:
// POST /delete-cart-item/ { _auht_token, product_id }
const { success, error } = require('../lib/respond');
const { validateSessionToken, decodeToken, getUserBy } = require('../lib/users');
const wc = require('../lib/wc');
const cart = require('../lib/cart');

const isset = (v) => v !== undefined && v !== null;

async function deleteItemFromCart(req, data) {
  const err = { message: 'Missing Parameter' };
  if (isset(data._auht_token) && isset(data.product_id)) {
    const token = String(data._auht_token).trim();
    const productId = String(data.product_id).trim();
    if (token && productId && productId !== '0') {
      if (!(await validateSessionToken(token))) error({ message: 'Invalid User Token.' });
      const userId = (decodeToken(token) || {}).id;
      const user = await getUserBy('id', userId);
      if (user) {
        const product = /^\d+$/.test(productId) ? await wc.wcGetProduct(productId) : null;
        if (product) {
          const { data: cartData, items } = await cart.getCartData(userId);
          const idx = items.findIndex(([, v]) => v && cart.looseEq(v.product_id, productId));
          if (idx >= 0) {
            // removeItem(): a one-item cart becomes array(), otherwise unset the key
            const rest = items.length === 1 ? [] : items.filter((_, i) => i !== idx);
            await cart.saveCart(userId, cart.withItems(cartData, rest));
          }
          const { items: updated } = await cart.getCartData(userId);
          success(await cart.cartSummary(updated, { variant: 'delete' }));
        } else err.message = 'Invalid ProductID';
      } else err.message = 'Invalid UserID';
    }
  }
  error(err);
}

module.exports = [
  { path: '/delete-cart-item/', methods: ['POST'], handler: deleteItemFromCart },
];
