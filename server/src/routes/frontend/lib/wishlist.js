// TI WooCommerce Wishlist helpers from the frontend-apis plugin (src/functions.php):
// get_wish_list_by_userId, create_new_wishList, add_item_to_wishList, item_exist_in_wishList,
// remove_item_from_wishList, get_items_from_wishList, unique_share_key_api.
const crypto = require('crypto');
const prisma = require('../../../db');

// is_numeric($id) ? product id : false (wc_get_product with a non-numeric value returns false)
function productIdParam(v) {
  const s = String(v ?? '').trim();
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return 0;
  return Math.abs(Math.trunc(Number(s))) || 0;
}

// wc_get_product(): any product/variation row (WooCommerce does not check post_status)
async function wcProduct(id) {
  const n = productIdParam(id);
  if (!n) return null;
  return prisma.product.findUnique({ where: { id: n } });
}

// SELECT * FROM lists WHERE author = $userId ORDER BY date DESC LIMIT 1
const wishListByUserId = (userId) => prisma.wishlist.findFirst({ where: { userId: Number(userId) }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }] });

async function uniqueShareKey() {
  for (;;) {
    const key = crypto.createHash('md5').update(`${new Date().toUTCString()}${Math.floor(Math.random() * 3001)}`).digest('hex').slice(0, 6);
    if (!(await prisma.wishlist.findFirst({ where: { shareKey: key }, select: { id: true } }))) return key;
  }
}

async function createNewWishList(userId, shareKey) {
  const w = await prisma.wishlist.create({ data: { userId: Number(userId), status: 'share', shareKey, title: '', type: 'default' } });
  return w ? w.id : false;
}

// SELECT * FROM items WHERE author = $userId AND product_id = $productId ORDER BY date DESC LIMIT 1
const itemExistInWishList = (userId, productId) => prisma.wishlistItem.findFirst({
  where: { userId: Number(userId), productId: productIdParam(productId) }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
});

// Returns the new item id. Quirk kept from the plugin: when the product is already in the list it
// returns $item[0]['id'] (the column is "ID") → null, so the endpoint answers "Something went wrong".
async function addItemToWishList(wishListId, productInfo, userId) {
  const existing = await itemExistInWishList(userId, productInfo.id);
  if (existing) return null;
  const item = await prisma.wishlistItem.create({
    data: {
      wishlistId: Number(wishListId), productId: Number(productInfo.id), variationId: 0, formData: '', userId: Number(userId), quantity: 1,
      price: String(productInfo.price ?? ''), inStock: true,
    },
  });
  return item ? item.id : false;
}

async function removeItemFromWishList(itemId) {
  if (!itemId) return undefined;
  await prisma.wishlistItem.deleteMany({ where: { id: Number(itemId) } });
  return true;
}

const itemsFromWishList = (userId, wishlistId) => prisma.wishlistItem.findMany({
  where: { userId: Number(userId), wishlistId: Number(wishlistId) }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
});

module.exports = { productIdParam, wcProduct, wishListByUserId, uniqueShareKey, createNewWishList, itemExistInWishList, addItemToWishList, removeItemFromWishList, itemsFromWishList };
