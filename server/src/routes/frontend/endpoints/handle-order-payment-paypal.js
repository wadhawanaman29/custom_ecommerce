// handle-order-payment-paypal-api.php — return from PayPal: POST /handle-order-payment-paypal/
// { paypal_payment_token, paypal_token_type: approved|declined }. Captures the PayPal order and marks
// the WooCommerce order paid (or failed). Registered without a permission_callback (open).
const { success, error } = require('../lib/respond');
const { isset } = require('../lib/account');
const { metaGet } = require('../lib/meta');
const { gateway } = require('../lib/payments');
const rewards = require('../lib/rewards');
const O = require('../lib/orders');

const { trimStr, empty } = O;

async function handleOrderPaymentForPaypal(req, data) {
  const returnError = { message: 'Missing Parameter' };
  if (isset(data, 'paypal_payment_token') && isset(data, 'paypal_token_type')) {
    const paypalPaymentToken = trimStr(data.paypal_payment_token);
    const paypalTokenType = trimStr(data.paypal_token_type);
    let orderId = 0;
    if (!empty(paypalPaymentToken) && !empty(paypalTokenType)) {
      try {
        const details = await gateway('paypal').getOrder(paypalPaymentToken);
        if (!empty(details)) orderId = details.purchase_units && details.purchase_units[0] ? details.purchase_units[0].reference_id : null;
      } catch (e) {
        // wp_remote_request() WP_Error → get_order_paypal_details() returns null
        orderId = 0;
      }

      if (!empty(orderId)) {
        const orderToUpdate = await O.loadOrder(orderId);
        if (orderToUpdate) {
          if (paypalTokenType === 'approved') {
            let response;
            try {
              const requestId = metaGet(orderToUpdate.meta, 'wps_paypal_request_id', '');
              response = await gateway('paypal').captureOrder(paypalPaymentToken, String(requestId ?? ''));
            } catch (e) {
              error(await O.validateAndMarkOrderFailed(orderToUpdate, orderId, paypalTokenType, 'Paypal', e.message));
            }
            if (response.result === 'error') {
              returnError.message = 'Payment Failed! Please try again later567.';
              error(returnError);
            } else if (response.result === 'success' && response.response && response.response.status === 'COMPLETED') {
              const pu = response.response.purchase_units && response.response.purchase_units[0];
              const capture = pu && pu.payments && pu.payments.captures && pu.payments.captures[0];
              const transactionIdPaypal = capture ? capture.id ?? '' : '';
              const isPayIn4 = metaGet(orderToUpdate.meta, '_gr8_paypal_funding', '') === 'paylater';
              await O.setOrderProps(orderToUpdate.id, { paymentMethod: 'paypal', paymentMethodTitle: isPayIn4 ? 'PayPal Pay in 4' : 'paypal', transactionId: transactionIdPaypal });
              await O.addOrderNote(orderToUpdate.id, isPayIn4 ? 'PayPal Pay in 4 payment successful.' : 'Paypal payment successfully.');
              await O.paymentComplete(orderToUpdate.id);
              const current = await O.loadOrder(orderToUpdate.id);
              const orderInfo = O.orderData(current);
              orderInfo.transaction_id = transactionIdPaypal;
              orderInfo.product_ids = O.productIds(current);
              if (current.customerId) await O.clearPersistentCart(current.customerId);
              await O.checkProductStockOnOrderCreation(current.id);
              await rewards.awardPointsForOrder(current.id);
              success(orderInfo);
            }
            // captured but not COMPLETED: falls through to the final "Missing Parameter" error
          } else {
            error(await O.validateAndMarkOrderFailed(orderToUpdate, orderId, paypalTokenType, 'Paypal'));
          }
        } else {
          returnError.message = 'Payment Failed! Please try again later.2';
          error(returnError);
        }
      } else {
        returnError.message = 'Payment Failed! Please try again later.1';
        error(returnError);
      }
    }
  }
  error(returnError);
}

module.exports = [
  { path: '/handle-order-payment-paypal/', methods: ['POST'], handler: handleOrderPaymentForPaypal, auth: false },
];
