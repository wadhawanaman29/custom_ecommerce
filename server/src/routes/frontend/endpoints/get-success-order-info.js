// get-success-order-info-api.php — order data for the order-status page: POST /get-success-order-info/ { order_id }
// Paid (processing/completed) and failed orders are returned; others → "Unpaid Order".
const { success, error } = require('../lib/respond');
const { isset } = require('../lib/account');
const O = require('../lib/orders');

const { trimStr, empty } = O;

async function getSuccessOrderInfo(req, data) {
  const returnError = { message: 'Missing Parameter' };
  if (isset(data, 'order_id')) {
    const orderId = trimStr(data.order_id);
    if (!empty(orderId)) {
      const order = await O.loadOrder(orderId);
      if (order) {
        const orderInfo = O.orderData(order);
        const products = await O.itemProducts(order);
        orderInfo.order_items = O.lineItems(order).map((item) => {
          const product = products.get(item.variationId || item.productId) || null;
          return {
            product_id: product ? product.id : 0,
            product_name: item.name,
            quantity: item.quantity,
            // wc_get_price_excluding_tax($product): prices include tax, rates are 0% → the price (float)
            price: product ? Number(product.price || 0) : 0,
            subtotal: O.decStr(item.subtotal),
            total: O.decStr(item.total),
            sku: product ? product.sku || '' : '',
          };
        });
        orderInfo.product_ids = O.productIds(order);
        if (['processing', 'completed'].includes(order.status)) success(orderInfo);
        else if (order.status === 'failed') success(orderInfo);
        returnError.message = 'Unpaid Order';
        error(returnError);
      } else {
        returnError.message = 'Invalid OrderID';
        error(returnError);
      }
    }
  }
  error(returnError);
}

module.exports = [
  { path: '/get-success-order-info/', methods: ['POST'], handler: getSuccessOrderInfo },
];
