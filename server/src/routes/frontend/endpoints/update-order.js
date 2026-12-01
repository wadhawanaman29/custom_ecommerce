// update-order-api.php — pay an existing (pending/failed) order again from the order-complete page:
// POST /update-order/ { orderId, _auht_token, otherFields{email}, billing, shipping, shippingSameAsBilling,
//   paymentMethod (braintree|paypal|afterpay), shippingMethod, nonceFromTheClientBT, showClickToCollect, collectFromWarehouse }
// Note: like the PHP, a new shipping line is added on every call.
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const { validateSessionToken, decodeToken, getUserBy } = require('../lib/users');
const { FRONTEND_APP_URL } = require('../lib/wp');
const { isset } = require('../lib/account');
const { gateway } = require('../lib/payments');
const { getFreeShippingSubtotal, isFreeShipping } = require('../lib/free-shipping');
const O = require('../lib/orders');

const { trimStr, empty } = O;

async function updateOrder(req, data) {
  const returnError = { message: 'Please fill all required fields.', productIssue: false };
  const { otherFields, billing, shipping, shippingSameAsBilling } = data;
  const paymentMethod = trimStr(data.paymentMethod);
  const shippingMethod = trimStr(data.shippingMethod);
  let nonceFromTheClientBT = '';
  const orderIdParam = trimStr(data.orderId);
  const paymentMethodTitle = paymentMethod === 'braintree' ? 'Credit Card' : paymentMethod;

  if (empty(orderIdParam)) {
    returnError.message = 'Something Went Wrong.';
    error(returnError);
  }
  if (empty(paymentMethod)) {
    returnError.message = 'Missing Required field Payment Method';
    error(returnError);
  } else if (paymentMethod === 'braintree' && isset(data, 'nonceFromTheClientBT')) {
    nonceFromTheClientBT = trimStr(data.nonceFromTheClientBT);
    if (empty(nonceFromTheClientBT)) {
      returnError.message = 'Missing Required parameter nonceFromTheClient';
      error(returnError);
    }
  }
  if (empty(shippingMethod)) {
    returnError.message = 'Missing Required field Shipping Method';
    error(returnError);
  } else if (!O.VALID_SHIPPING_METHODS.includes(shippingMethod)) {
    returnError.message = 'Invalid Shipping Method';
    error(returnError);
  }

  if (!empty(data._auht_token)) {
    const authToken = trimStr(data._auht_token);
    if (!(await validateSessionToken(authToken))) {
      returnError.message = 'Invalid User Token.';
      error(returnError);
    }
    const info = decodeToken(authToken);
    if (!(await getUserBy('id', info && info.id))) {
      returnError.message = 'Something went wrong. Please try again';
      error(returnError);
    }
  } else {
    returnError.message = 'Something went wrong. Please try again';
    error(returnError);
  }

  let order = await O.loadOrder(orderIdParam);
  if (!order) return null; // the callback returns nothing → null
  const orderId = order.id;
  const email = trimStr(otherFields && otherFields.email);

  const billingInfo = O.getAndValidateAddressFields(billing, email);
  const shippingInfo = shippingSameAsBilling === true ? billingInfo : O.getAndValidateAddressFields(shipping, email);
  const billingData = O.addressData(billingInfo) || {};
  const shippingData = O.addressData(shippingInfo) || {};

  // calculate_totals(); update_status('pending', 'Imported order'); set_address() x2
  await O.updateStatus(orderId, 'pending', 'Imported order');

  // Shipping line (+ the new addresses), then calculate_totals()
  order = await O.loadOrder(orderId);
  let cuShippingKey;
  if (!empty(trimStr(data.collectFromWarehouse)) && !empty(trimStr(data.showClickToCollect))) cuShippingKey = 'local_pickup';
  else if ((await isFreeShipping(await getFreeShippingSubtotal(order))) && shippingMethod === 'standard') cuShippingKey = 'free_shipping';
  else cuShippingKey = shippingMethod;
  const methods = await O.zoneShippingMethods();
  await O.addShippingLine(await prisma.order.findUnique({ where: { id: orderId }, include: { items: true, refunds: true } }), methods[cuShippingKey], {
    billing: O.mergeAddress(order.billing, O.addressData(billingInfo), 'billing'),
    shipping: O.mergeAddress(order.shipping, O.addressData(shippingInfo), 'shipping'),
  });

  let orderInfo = await O.orderDataById(orderId);

  if (paymentMethod === 'braintree') {
    const result = await gateway('braintree').sale({ amount: orderInfo.total, orderId, nonce: nonceFromTheClientBT, billing: billingData, shipping: shippingData });
    const markFailed = async (extraInfo) => {
      await O.addOrderNote(orderId, `Braintree payment failed.${extraInfo}`);
      await O.setOrderProps(orderId, { paymentMethod, paymentMethodTitle });
      await O.updateStatus(orderId, 'failed');
      orderInfo = await O.orderDataById(orderId);
      orderInfo.err_message = 'Payment Failed! Please try again later.';
      error(orderInfo);
    };
    if (result.success) {
      const txn = result.transaction.id;
      await O.setOrderProps(orderId, { paymentMethod, paymentMethodTitle, transactionId: txn });
      await O.addOrderNote(orderId, 'Braintree payment successfully.');
      await O.paymentComplete(orderId);
      orderInfo = await O.orderDataById(orderId);
      orderInfo.transaction_id = txn;
    } else if (result.transaction) {
      await markFailed(`${result.transaction.processorResponseCode}  : ${result.transaction.processorResponseText}`);
    } else {
      await markFailed((result.errors || []).map((e) => ` ${e.code} : ${e.message}`).join(''));
    }
  } else if (paymentMethod === 'paypal') {
    // Old PayPal Checkout SDK: OrdersCreateRequest (no PayPal-Request-Id meta)
    const ppBody = {
      intent: 'CAPTURE',
      purchase_units: [{ reference_id: orderInfo.id, amount: { value: orderInfo.total, currency_code: 'AUD' } }],
      application_context: {
        cancel_url: `${FRONTEND_APP_URL}/order-status/?pstatus=payment-declined&source=paypal`,
        return_url: `${FRONTEND_APP_URL}/order-status/?pstatus=payment-processing&source=paypal`,
      },
    };
    let r = null;
    try {
      r = await gateway('paypal').createOrder(ppBody, O.uniqid('wavy-paypal-'));
    } catch (e) {
      r = { result: 'error', response: e.message };
    }
    if (r.result === 'error' || !r.response || !r.response.id) {
      // PayPalHttp\HttpException
      await O.addOrderNote(orderId, `Paypal payment failed.${(r.response && r.response.message) || r.response || ''}`);
      await O.updateStatus(orderId, 'failed');
      orderInfo = await O.orderDataById(orderId);
      orderInfo.err_message = 'Something went wrong!';
      error(orderInfo);
    }
    orderInfo.payPalApproveToken = r.response.id;
  } else if (paymentMethod === 'afterpay') {
    const requestBody = {
      merchantReference: orderInfo.id,
      amount: { amount: orderInfo.total, currency: 'AUD' },
      consumer: { givenNames: billingData.first_name ?? null, surname: billingData.last_name ?? null, email },
      billing: { name: `${billingData.first_name ?? ''}${billingData.last_name ?? ''}`, line1: billingData.address_1 ?? null, postcode: billingData.postcode ?? null },
      shipping: { name: `${shippingData.first_name ?? ''}${shippingData.last_name ?? ''}`, line1: shippingData.address_1 ?? null, postcode: shippingData.postcode ?? null },
      merchant: {
        redirectConfirmUrl: `${FRONTEND_APP_URL}/order-status/?pstatus=payment-processing&source=afterpay`,
        redirectCancelUrl: `${FRONTEND_APP_URL}/order-status/?pstatus=payment-declined&source=afterpay`,
      },
      taxAmount: { amount: '0.00', currency: 'AUD' },
      shippingAmount: { amount: '0.00', currency: 'AUD' },
    };
    try {
      const res = await gateway('afterpay').createCheckout(requestBody);
      orderInfo.afterPayApproveToken = res && res.token !== undefined ? res.token : null;
    } catch (e) {
      const decoded = e && e.body !== undefined ? e.body : null;
      const msg = decoded && typeof decoded === 'object' && decoded.message !== undefined ? decoded.message : '';
      await O.addOrderNote(orderId, `Afterpay payment failed.${msg}`);
      await O.updateStatus(orderId, 'failed');
      orderInfo = await O.orderDataById(orderId);
      orderInfo.err_message = 'Something went wrong!';
      error(orderInfo);
    }
  }

  success(orderInfo);
}

module.exports = [
  { path: '/update-order/', methods: ['POST'], handler: updateOrder },
];
