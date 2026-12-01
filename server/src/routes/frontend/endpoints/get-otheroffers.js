// get-otheroffers-api.php — the "Premium Shipping Protection" add-on product (id 383810, status
// protection) shown in the cart: POST /get-otheroffers/  (open)
const prisma = require('../../../db');
const { success } = require('../lib/respond');
const wc = require('../lib/wc');
const media = require('../lib/media');
const { htmlDecode } = require('../lib/wp');

const PROTECTION_PRODUCT_ID = 383810;

async function checkOtherOffer() {
  const p = await prisma.product.findFirst({
    where: { id: PROTECTION_PRODUCT_ID, status: 'protection', type: { not: 'variation' } },
    include: wc.productInclude,
  });
  let returnProtectionProduct = [];
  if (p) {
    const d = await wc.productData(p);
    returnProtectionProduct = {
      id: p.id,
      name: htmlDecode(d.name),
      sku: d.sku,
      price: d.price,
      regular_price: d.regular_price,
      sale_price: d.sale_price,
      images: await media.imagesData(d.image_id, d.gallery_image_ids),
    };
  }
  success({ returnProtectionProduct });
}

module.exports = [
  { path: '/get-otheroffers/', methods: ['POST'], handler: checkOtherOffer, auth: false },
];
