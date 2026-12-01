// handle-order-payment-afterpay-api.php — return from Afterpay: POST /handle-order-payment-afterpay/
// { afterpay_payment_token, afterpay_token_type: approved|declined }. Captures the Afterpay payment and
// marks the order paid (or failed).
const { success, error } = require('../lib/respond');
const { isset } = require('../lib/account');
const { metaGet } = require('../lib/meta');
const { gateway } = require('../lib/payments');
const rewards = require('../lib/rewards');
const O = require('../lib/orders');

const { trimStr, empty } = O;

async function handleOrderPaymentForAfterpay(req, data) {
  const returnError = { message: 'Missing Parameter' };
  if (isset(data, 'afterpay_payment_token') && isset(data, 'afterpay_token_type')) {
    const token = trimStr(data.afterpay_payment_token);
    const tokenType = trimStr(data.afterpay_token_type);
    let orderId = 0;
    if (!empty(token) && !empty(tokenType)) {
      try {
        const checkout = await gateway('afterpay').getCheckout(token);
        orderId = checkout ? checkout.merchantReference : null;
      } catch (e) {
        error({ err_message: 'Something went wrong!' });
      }

      if (!empty(orderId)) {
        const orderToUpdate = await O.loadOrder(orderId);
        if (orderToUpdate) {
          if (tokenType === 'approved') {
            let capture;
            try {
              capture = await gateway('afterpay').capturePayment({ token, merchantReference: orderId });
            } catch (e) {
              error(await O.validateAndMarkOrderFailed(orderToUpdate, orderId, tokenType, 'Afterpay', e.message));
            }
            const transactionIdAfterpay = capture && capture.events && capture.events[0] ? capture.events[0].id ?? null : null;
            await O.setOrderProps(orderToUpdate.id, { paymentMethod: 'afterpay', paymentMethodTitle: 'afterpay', transactionId: transactionIdAfterpay ?? '' });
            await O.addOrderNote(orderToUpdate.id, 'Afterpay payment successfully.');
            await O.paymentComplete(orderToUpdate.id);
            const current = await O.loadOrder(orderToUpdate.id);
            const orderInfo = O.orderData(current);
            orderInfo.transaction_id = transactionIdAfterpay;
            const orderPlacedBy = current.customerId || 0;
            if (orderPlacedBy) await O.clearPersistentCart(orderPlacedBy);
            orderInfo.product_ids = O.productIds(current);
            const redeemedPoints = parseInt(metaGet(current.meta, '_gr8_redeemed_points', ''), 10) || 0;
            if (redeemedPoints > 0) await rewards.redeemPointAfterPayment(orderPlacedBy, current.id);
            else await rewards.awardPointsForOrder(current.id);
            await O.checkProductStockOnOrderCreation(current.id);
            success(orderInfo);
          } else {
            error(await O.validateAndMarkOrderFailed(orderToUpdate, orderId, tokenType, 'Afterpay'));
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
  { path: '/handle-order-payment-afterpay/', methods: ['POST'], handler: handleOrderPaymentForAfterpay },
];
