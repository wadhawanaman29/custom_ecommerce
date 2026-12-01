// order-detail.php — one order for the account page: POST /order-detail/ { order_id }
// (no user check, like the PHP)
const { success, error } = require('../lib/respond');
const { isset } = require('../lib/account');
const O = require('../lib/orders');

const SYM = O.CURRENCY_SYMBOL;

async function orderDetails(req, data) {
  const returnError = { message: 'Missing Parameter' };
  if (isset(data, 'order_id')) {
    const orderIdParam = O.trimStr(data.order_id);
    if (!O.empty(orderIdParam)) {
      const order = await O.loadOrder(orderIdParam);
      if (!order) O.fatal(); // $order->get_data() on false
      const orderData = {};
      const billingAddress = O.orderData(order).billing;
      const shippingAddress = O.orderData(order).shipping;
      const shippingTotal = O.decStr(order.shippingTotal);

      orderData.id = order.id;
      orderData.status = order.status;
      orderData.total = `${SYM}${Number(order.total || 0).toFixed(2)}`;
      orderData.date_created = O.wpDateTime(order.createdAt);
      orderData.shipping_total = `${SYM}${shippingTotal}`;
      orderData.billing = { ...billingAddress };
      orderData.shipping = { ...shippingAddress };
      if (billingAddress.country) {
        orderData.billing.country_name = O.COUNTRIES[billingAddress.country] ?? null;
        if (billingAddress.state) orderData.billing.state_name = (O.STATES[billingAddress.country] || {})[billingAddress.state] ?? null;
      }
      // is_string($shippingCountry) branch: always taken
      orderData.shipping.country_name = O.COUNTRIES[shippingAddress.country] ?? '';
      if (shippingAddress.state) orderData.shipping.state_name = (O.STATES[shippingAddress.country] || {})[shippingAddress.state] ?? '';

      let totalTax = 0;
      const items = O.lineItems(order);
      const products = await O.itemProducts(order);
      if (items.length) orderData.products = [];
      for (const item of items) {
        const parent = products.get(item.productId) || null;
        if (!parent) O.fatal(); // wc_get_product($pId)->get_data() on false
        const url = await O.thumbnailUrl(parent);
        const productPrice = O.numberFormat(item.total);
        const singleProductTax = O.numberFormat((Number(productPrice) * O.TAX_RATE) / 100);
        totalTax += Number(singleProductTax);
        orderData.products.push({
          get_tax_status: parent.taxStatus,
          product_name: item.name,
          name: item.name,
          productId: item.productId || 0,
          product_id: item.productId || 0,
          quantity: item.quantity,
          qty: item.quantity,
          total: productPrice,
          description: O.stripTagsRaw(parent.shortDescription),
          images: [{ src: url }],
          price: parent.price === null || parent.price === undefined ? '' : O.decStr(parent.price),
        });
      }

      // number_format() returns a string; adding the shipping tax turns it into a float
      let totalTaxOut = O.numberFormat(totalTax);
      const subtotalWithTax = O.orderSubtotal(order) - Number(totalTaxOut);
      orderData.subtotal = `${SYM}${O.numberFormat(subtotalWithTax)}`;

      let shippingAmountWithOutTax = 0;
      if (!O.empty(shippingTotal)) {
        const shippingTotalTax = O.numberFormat((Number(shippingTotal) * O.TAX_RATE) / 100);
        shippingAmountWithOutTax = O.numberFormat(Number(shippingTotal) - Number(shippingTotalTax));
        totalTaxOut = O.phpFloatStr(Number(shippingTotalTax) + Number(totalTaxOut));
      }
      orderData.total_tax = `${SYM}${totalTaxOut}`;
      orderData.coupons_used = O.couponCodes(order);
      orderData.total_discount = O.decStr(order.discountTotal);
      orderData.shipping_method = (order.items || []).filter((i) => i.type === 'shipping').map((i) => i.name).join(', ');
      orderData.shipping_amount = shippingTotal;
      orderData.shipping_without_tax = shippingAmountWithOutTax;

      success({ order: orderData });
    }
  }
  error(returnError);
}

module.exports = [
  { path: '/order-detail/', methods: ['POST'], handler: orderDetails },
];
