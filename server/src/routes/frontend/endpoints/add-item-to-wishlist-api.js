// add-item-to-wishlist-api.php — POST /add-item-to-wishlist-api/ { _auht_token, product_id }
const { success, error } = require('../lib/respond');
const { validateSessionToken, decodeToken, getUserBy } = require('../lib/users');
const { price: fmtPrice } = require('../../../lib/format');
const wl = require('../lib/wishlist');

const isset = (v) => v !== undefined && v !== null;
const phpEmpty = (s) => s === '' || s === '0';

async function addItemToWishlist(req, data) {
  const returnError = { message: 'Missing Parameter' };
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
        let wishListId = null;
        if (wishList) {
          wishListId = wishList.id;
        } else {
          const shareKey = await wl.uniqueShareKey();
          wishListId = await wl.createNewWishList(userId, shareKey);
          if (!wishListId) {
            returnError.message = 'Something went wrong';
            error(returnError);
          }
        }
        const itemId = await wl.addItemToWishList(wishListId, { id: product.id, price: fmtPrice(product.price, product.priceText) }, userId);
        if (!itemId) {
          returnError.message = 'Something went wrong';
          error(returnError);
        } else {
          success({ productId });
        }
      } else if (!user) {
        returnError.message = 'User do not Exist';
      } else {
        returnError.message = 'Product do not Exist';
      }
      error(returnError);
    }
  }
  error(returnError);
}

module.exports = [
  { path: '/add-item-to-wishlist-api/', methods: ['POST'], handler: addItemToWishlist },
];
