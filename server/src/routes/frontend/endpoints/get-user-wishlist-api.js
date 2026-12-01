// get-user-wishlist-api.php — POST /get-user-wishlist-api/ { token } (no API key)
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const { validateSessionToken, decodeToken, getUserBy } = require('../lib/users');
const { htmlDecode } = require('../lib/wp');
const { price: fmtPrice } = require('../../../lib/format');
const media = require('../lib/media');
const wl = require('../lib/wishlist');

async function getUserWishlist(req, data) {
  const returnError = { message: 'Missing Parameter' };
  if (data.token !== undefined && data.token !== null) {
    const token = String(data.token).trim();
    if ((await validateSessionToken(token)) === false) {
      returnError.message = 'Invalid User Token.';
      error(returnError);
    }
    const userId = decodeToken(token).id;
    if (userId && userId !== '0') {
      const user = await getUserBy('id', userId);
      if (user) {
        const wishList = await wl.wishListByUserId(userId);
        const returnProducts = [];
        if (wishList) {
          const items = await wl.itemsFromWishList(userId, wishList.id);
          const ids = [...new Set(items.map((i) => i.productId))];
          const rows = ids.length ? await prisma.product.findMany({
            where: { id: { in: ids } },
            include: { images: { select: { mediaId: true, position: true }, orderBy: { position: 'asc' } } },
          }) : [];
          const byId = new Map(rows.map((r) => [r.id, r]));
          await media.getMediaMany(rows.map((r) => (r.images[0] ? r.images[0].mediaId : 0)).filter(Boolean));
          for (const item of items) {
            const p = byId.get(item.productId);
            if (!p) continue;
            const imageId = p.images[0] ? p.images[0].mediaId : '';
            returnProducts.push({
              productId: p.id,
              name: htmlDecode(p.name),
              slug: p.slug,
              description: p.description,
              sku: p.sku || '',
              price: fmtPrice(p.price, p.priceText),
              regular_price: fmtPrice(p.regularPrice, p.regularPriceText),
              sale_price: fmtPrice(p.salePrice, p.salePriceText),
              image: await media.productImgSrc(imageId),
            });
          }
        }
        success(returnProducts);
      }
    }
  }
  error(returnError);
}

module.exports = [
  { path: '/get-user-wishlist-api/', methods: ['POST'], handler: getUserWishlist, auth: false },
];
