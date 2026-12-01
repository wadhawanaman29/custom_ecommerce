// get-special-product-promotion-api.php — the product picked in General Settings
// (option special_product_to_promote) for the checkout promo: POST /get-special-product/  (open)
const { success, error } = require('../lib/respond');
const options = require('../../../lib/options');
const wc = require('../lib/wc');
const media = require('../lib/media');
const { htmlDecode } = require('../lib/wp');
const { phpEmpty } = require('../lib/offers');

async function getSpecialProduct() {
  const id = await options.getOption('special_product_to_promote', false);
  if (phpEmpty(id)) error({ message: 'No special product selected in General Settings.' });

  const p = await wc.wcGetProduct(id);
  if (!p) error({ message: 'Selected product not found.' });

  const d = await wc.productData(p);
  const response = {
    id: d.id,
    name: htmlDecode(d.name),
    slug: d.slug,
    sku: d.sku,
    price: d.price,
    regular_price: d.regular_price,
    sale_price: d.sale_price,
    stock_status: d.stock_status,
    stock_quantity: d.stock_quantity,
    images: await media.imagesData(d.image_id, d.gallery_image_ids),
  };
  success({ products: [response] });
}

module.exports = [
  { path: '/get-special-product/', methods: ['POST'], handler: getSpecialProduct, auth: false },
];
