// complete-order.php — data of a pending order for the "complete your order" page:
// POST /complete-order/ { orderid }. Open route (permission_callback __return_true).
const { success, error } = require('../lib/respond');
const O = require('../lib/orders');

async function getOrderDetail(req, data) {
  const orderIdParam = data.orderid;
  const order = await O.loadOrder(orderIdParam);
  if (!order) O.fatal(); // $order->get_user() on false
  const returnData = {};
  if (order.status === 'pending') {
    let totalTax = 0;
    const items = O.lineItems(order);
    const products = await O.itemProducts(order);
    if (items.length) returnData.products = [];
    for (const item of items) {
      const productPrice = O.numberFormat(item.total);
      const singleProductTax = O.numberFormat((Number(productPrice) * O.TAX_RATE) / 100);
      totalTax += Number(singleProductTax);
      const product = products.get(item.variationId || item.productId) || null;
      const parent = products.get(item.productId) || null;
      returnData.products.push({
        product_id: item.productId || 0,
        productId: item.productId || 0,
        name: item.name,
        quantity: item.quantity,
        qty: item.quantity,
        subtotal: O.decStr(item.subtotal),
        tota: O.decStr(item.total),
        price: productPrice,
        tax: O.decStr(item.subtotalTax),
        taxclass: item.taxClass || '',
        taxstat: product ? product.taxStatus : 'taxable',
        image: await O.thumbnailUrl(parent),
      });
    }
    const b = order.billing || {};
    const s = order.shipping || {};
    returnData.billing = {
      firstName: b.first_name || '', lastName: b.last_name || '', company: b.company || '', address: b.address_1 || '', address2: b.address_2 || '',
      city: b.city || '', state: b.state || '', postalCode: b.postcode || '', country: b.country || '', email: b.email || '', phone: b.phone || '',
    };
    returnData.shipping = {
      firstName: s.first_name || '', lastName: s.last_name || '', company: s.company || '', address: s.address_1 || '', address2: s.address_2 || '',
      city: s.city || '', state: s.state || '', postalCode: s.postcode || '', country: s.country || '',
    };
    returnData.otherFields = { email: b.email || '' };
    returnData.order_id = orderIdParam;
    returnData.order_status = order.status;
    const taxStr = O.numberFormat(totalTax);
    const subtotalWithTax = O.orderSubtotal(order) - Number(taxStr);
    returnData.totalProductsPrice = O.numberFormat(subtotalWithTax);
    returnData.subtotal = O.numberFormat(subtotalWithTax);
    returnData.tax = taxStr;
    returnData.coupons_used = O.couponCodes(order);
    returnData.total_discount = O.decStr(order.discountTotal);
    success(returnData);
  }
  error({ message: 'Something Went Wrong.' });
}

module.exports = [
  { path: '/complete-order/', methods: ['POST'], handler: getOrderDetail, auth: false },
];
