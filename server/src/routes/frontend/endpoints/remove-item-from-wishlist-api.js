// remove-item-from-wishlist-api.php — POST /remove-item-from-wishlist-api/ { _auht_token, product_id }
const { success, error } = require('../lib/respond');
const { validateSessionToken, decodeToken, getUserBy } = require('../lib/users');
const wl = require('../lib/wishlist');

const isset = (v) => v !== undefined && v !== null;
const phpEmpty = (s) => s === '' || s === '0';

async function removeItemFromWishlist(req, data) {
  let returnError = { message: 'Missing Parameter' };
  if (isset(data._auht_token) && isset(data.product_id)) {
    const authToken = String(data._auht_token).trim();
    const productId = String(data.product_id).trim();
    if (!phpEmpty(authToken) && !phpEmpty(productId)) {
      if ((await validateSessionToken(authToken)) === false) {
        returnError.message = 'Invalid User Token.';
        error(returnError);
      }
      const userId = decodeToken(authToken).id;
      const user = await getUserBy('id', userId);
      const product = await wl.wcProduct(productId);
      if (user && product) {
        const wishList = await wl.wishListByUserId(userId);
        if (wishList) {
          const item = await wl.itemExistInWishList(userId, productId);
          if (item) {
            await wl.removeItemFromWishList(item.id);
            success({ productId });
          }
        }
      } else {
        // (sic) the plugin swaps the two messages
        returnError = user ? { message: 'User not found' } : { message: 'Product not found' };
        error(returnError);
      }
    }
  }
  error(returnError);
}

module.exports = [
  { path: '/remove-item-from-wishlist-api/', methods: ['POST'], handler: removeItemFromWishlist },
];
