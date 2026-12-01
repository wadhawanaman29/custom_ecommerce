// cart-page-you-may-like-products-api.php — "You may also like" on the cart page:
// POST /cart-page-you-may-like-products-api/ { cart_like_products, numberposts }
const { success, error } = require('../lib/respond');
const wc = require('../lib/wc');
const cat = require('../lib/catalog');

async function getCartYouMayLikeProducts(req, data) {
  if (data.cart_like_products !== undefined && data.cart_like_products !== null) {
    const cartLikeProducts = cat.ptrim(data.cart_like_products);
    if (!cat.emptyStr(cartLikeProducts)) {
      const { numberposts } = cat.pageArgs({ numberposts: data.numberposts }, 4);
      // published, with image and price, show_in_related_products_on_cart_page = 1; post_date DESC
      const page = await cat.queryProducts({ metaTrue: 'show_in_related_products_on_cart_page', perPage: numberposts, paged: 1, orderby: 'date', order: 'DESC' });
      const offers = await wc.productOfferForSales();
      const products = [];
      for (const p of await cat.loadListing(page.ids)) products.push(await cat.listItem(p, offers, { stock: true }));
      success({ products });
    }
  }
  error({ message: 'Missing Parameter' });
}

module.exports = [
  { path: '/cart-page-you-may-like-products-api/', methods: ['POST'], handler: getCartYouMayLikeProducts },
];
