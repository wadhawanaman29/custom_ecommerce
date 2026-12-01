// user-cart-detail-api.php — the logged-in user's persistent cart: POST /user-cart-detail/ { _auht_token }
const { success, error } = require('../lib/respond');
const { validateSessionToken, decodeToken, getUserBy } = require('../lib/users');
const cart = require('../lib/cart');

async function getUserCartItems(req, data) {
  const err = { message: 'Missing Parameter' };
  if (data._auht_token !== undefined && data._auht_token !== null) {
    const token = String(data._auht_token).trim();
    if (token) {
      if (!(await validateSessionToken(token))) error({ message: 'Invalid User Token.' });
      const userId = (decodeToken(token) || {}).id;
      if (cart.ctypeDigit(userId)) {
        const user = await getUserBy('id', userId);
        if (user) {
          const { items } = await cart.getCartData(userId);
          success(await cart.cartSummary(items, { variant: 'detail', userRow: user }));
        } else err.message = 'Invalid UserID';
      } else err.message = 'Invalid DataType';
    }
  }
  error(err);
}

module.exports = [
  { path: '/user-cart-detail/', methods: ['POST'], handler: getUserCartItems },
];
