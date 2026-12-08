const prisma = require('../../../db');
const { store } = require('../../../lib/options');
const orderSvc = require('../../../services/order');
const { ApiError } = require('../../../lib/http');
const { success, error } = require('../lib/respond');
const { validateSessionToken, decodeToken, getUserBy } = require('../lib/users');
const { metaGet, metaSetMany } = require('../lib/meta');
const { getOption, FRONTEND_APP_URL } = require('../lib/wp');
const wc = require('../lib/wc');
const acf = require('../lib/acf');
const rewards = require('../lib/rewards');
const { isset } = require('../lib/account');
const { gateway } = require('../lib/payments');
const { getFreeShippingSubtotal, isFreeShipping } = require('../lib/free-shipping');
const O = require('../lib/orders');

const { trimStr, empty } = O;
const values = (v) => (Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.values(v) : []));

// validate_product_in_gift_cart_tierbased() (Custom-Cart-Promotions): the gift must be the free_gift of
// one of the 10 latest published gh_reward posts, and in stock
async function validateGiftCartTierBased(productId, offerType) {
  if (offerType !== 'carttier_offer') return false;
  const posts = await prisma.post.findMany({ where: { type: 'gh_reward', status: 'publish' }, orderBy: { createdAt: 'desc' }, take: 10 });
  for (const p of posts) {
    const gift = await acf.getField('free_gift', acf.post(p));
    const giftId = gift && typeof gift === 'object' ? 1 : parseInt(gift, 10) || 0; // (int) of an object is 1 in PHP
    if (giftId === (parseInt(productId, 10) || 0)) {
      const product = await wc.wcGetProduct(productId);
      return !!product && wc.isInStock(product);
    }
  }
  return false;
}

// validate_product_in_gift() (src/functions.php): the product is in a current free-gift-offer of that type
async function validateProductInGift(productId, offerType) {
  const posts = await prisma.post.findMany({ where: { type: 'free-gift-offer', status: 'publish' } });
  const now = Date.now();
  for (const p of posts) {
    const obj = acf.post(p);
    const type = metaGet(p.meta, 'acf:offer_type', metaGet(p.meta, 'offer_type', ''));
    if (String(type) !== String(offerType)) continue;
    let list = await acf.getField('product_list', obj, false);
    if (!Array.isArray(list)) list = [list];
    const start = Date.parse(String((await acf.getField('start_date', obj)) || '').replace(' ', 'T'));
    const end = Date.parse(String((await acf.getField('end_date', obj)) || '').replace(' ', 'T'));
    if (list.map(String).includes(String(productId)) && now >= start && now <= end) return true;
  }
  return false;
}

function stockMessages(entries) {
  const sequential = entries.every(([k], n) => k === n);
  return sequential ? entries.map(([, v]) => v) : Object.fromEntries(entries);
}

async function createOrderLatest(req, data) {
  const returnError = { message: 'Please fill all required fields.', productIssue: false };
  if (!(isset(data, 'isUserLogin') && isset(data, 'otherFields') && !empty(data.billing) && !empty(data.shipping) && isset(data, 'shippingSameAsBilling')
    && isset(data, 'cartProductInfo') && isset(data, 'paymentMethod') && isset(data, 'shippingMethod'))) error(returnError);

  const { otherFields, billing, shipping, isUserLogin, shippingSameAsBilling, cartProductInfo } = data;
  const paymentMethod = trimStr(data.paymentMethod);
  const shippingMethod = trimStr(data.shippingMethod);
  let currentUserId = 0;
  let checkoutMethod = '';
  const redeemRequested = trimStr(data.redeemRequested);
  const userIPAddress = trimStr(data.userPublicIp);
  let nonceFromTheClientBT = '';
  const coupon = trimStr(data.coupon);
  const paymentMethodTitle = paymentMethod === 'braintree' ? 'Credit Card' : paymentMethod;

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

  if (isUserLogin === true) {
    if (!empty(data._auht_token)) {
      const authToken = trimStr(data._auht_token);
      if (!(await validateSessionToken(authToken))) {
        returnError.message = 'Invalid User Token.';
        error(returnError);
      }
      const info = decodeToken(authToken);
      const currentUser = await getUserBy('id', info && info.id);
      if (!currentUser) {
        returnError.message = 'Something went wrong. Please try again';
        error(returnError);
      }
      currentUserId = currentUser.id;
    } else {
      returnError.message = 'Something went wrong. Please try again';
      error(returnError);
    }
  } else if (isUserLogin === false) {
    if (isset(data, 'checkoutMethod')) checkoutMethod = trimStr(data.checkoutMethod);
    else {
      returnError.message = 'Something went wrong. Please try again';
      error(returnError);
    }
  } else {
    returnError.message = 'Something went wrong. Please try again';
    error(returnError);
  }

  if (empty(otherFields) || empty(billing) || empty(shipping) || empty(cartProductInfo)) error(returnError);

  // Stock / product validation (isValidProducts ends up reflecting the last cart row)
  let isValidProducts = false;
  const showStockMessage = [];
  const cartRows = values(cartProductInfo);
  for (let ia = 0; ia < cartRows.length; ia++) {
    const productIn = cartRows[ia];
    if (!empty(productIn)) {
      const availability = await wc.validateProductForCheckout(productIn.id, productIn.qty);
      isValidProducts = availability.success === true;
      showStockMessage.push([ia, !isValidProducts]);
    } else {
      isValidProducts = false;
    }
  }
  if (showStockMessage.some(([, v]) => v === true)) {
    returnError.message = 'Please fill the email.';
    returnError.productIssue = true;
    returnError.showStockMessage = stockMessages(showStockMessage);
    returnError.stockIssue = true;
    error(returnError);
  }
  if (isValidProducts !== true) {
    returnError.message = 'Please fill the email.';
    returnError.productIssue = true;
    error(returnError);
  }

  const email = trimStr(otherFields && otherFields.email);
  if (empty(email)) {
    returnError.message = 'Please fill the email.';
    error(returnError);
  }

  const billingInfo = O.getAndValidateAddressFields(billing, email);
  const shippingInfo = shippingSameAsBilling === true ? billingInfo : O.getAndValidateAddressFields(shipping, email);
  if (!(O.addressIsValid(billingInfo) && O.addressIsValid(shippingInfo))) {
    returnError.message = 'Please fill all required fields.';
    error(returnError);
  }
  const billingData = O.addressData(billingInfo);
  const shippingData = O.addressData(shippingInfo);

  if (isUserLogin === false) {
    if (checkoutMethod === 'register') {
      let password = '';
      if (isset(otherFields, 'password')) {
        password = trimStr(otherFields.password);
        if (empty(password)) {
          returnError.message = 'Please enter a vaild password';
          error(returnError);
        }
      } else {
        returnError.message = 'Please fill the password.';
        error(returnError);
      }
      if (await getUserBy('email', email)) {
        returnError.message = 'This email address is already exists';
        error(returnError);
      }
      const created = await O.insertCustomer(email, password);
      if (created.error) {
        returnError.message = created.error;
        error(returnError);
      }
      currentUserId = created.user.id;
      // wp_update_user(first_name, last_name) + activation meta
      const fresh = await prisma.user.findUnique({ where: { id: currentUserId } });
      const code = O.md5Time();
      await prisma.user.update({
        where: { id: currentUserId },
        data: {
          firstName: (billingData && billingData.first_name) || '',
          lastName: (billingData && billingData.last_name) || '',
          meta: metaSetMany(fresh.meta, { account_activated: '0', activation_code: code }),
        },
      });
      try { await O.sendActivationMail(created.user, code); } catch (e) { console.error('[create-order-latest] activation mail failed:', e.message); }
      const signupPoints = parseInt(await getOption('gr8_points_signup', 0), 10) || 0;
      if (signupPoints > 0) await rewards.addPointsHistory(currentUserId, 'signup', signupPoints, 'Signup Bonus', true);
    } else if (checkoutMethod === 'guest') {
      currentUserId = 0;
    } else {
      returnError.message = 'Something went wrong. Please try again';
      error(returnError);
    }
  }

  // ── Free gifts (validated before the order is written; the PHP stops with the same response) ──
  const giftLines = [];
  for (const productIn of values(data.gift)) {
    if (!productIn || typeof productIn !== 'object') continue;
    let valid;
    if (productIn.offer_type === 'carttier_offer') {
      valid = await validateGiftCartTierBased(productIn.productId, productIn.offer_type);
      if (!valid) {
        returnError.message = 'Sorry, one of your free gifts just went out of stock.';
        returnError.stockIssue = true;
        error(returnError);
      }
    } else {
      valid = await validateProductInGift(productIn.productId, productIn.offer_type);
    }
    if (valid && await wc.wcGetProduct(productIn.productId)) {
      giftLines.push({
        product_id: parseInt(productIn.productId, 10), quantity: 1, subtotal: 0, total: 0,
        meta_data: [{ key: 'is_free_gift', value: '1' }, { key: 'offer_type', value: String(productIn.offer_type ?? '') }],
      });
    }
  }

  // ── Build the order (wc_create_order + add_product + fees + set_address + apply_coupon + calculate_totals) ──
  const s = await store();
  const lineItemsIn = cartRows.map((p) => ({ product_id: parseInt(p.id, 10) || 0, quantity: parseInt(p.qty, 10) || 1 }));

  const feeLines = [];
  const orderMeta = [];
  if (!empty(redeemRequested)) {
    const redeem = await rewards.getRedeemPoints(currentUserId, cartProductInfo);
    if (redeem.success && redeem.redeemable_amount > 0) {
      feeLines.push({ name: 'Redeemed Points Discount', total: -1 * redeem.redeemable_amount, tax_status: 'none' });
      orderMeta.push({ key: '_gr8_redeemed_points', value: String(redeem.redeemed_points) }, { key: '_gr8_redeem_value', value: O.phpFloatStr(redeem.redeemable_amount) });
    }
  }

  const protectionLines = [];
  if (!empty(data.protection)) {
    const tierUser = currentUserId ? await prisma.user.findUnique({ where: { id: currentUserId }, select: { meta: true } }) : null;
    const tier = String((tierUser && metaGet(tierUser.meta, 'gr8_user_tier', '')) || '');
    const freeTier = isUserLogin === true && ['sapphire', 'platinum'].includes(tier.toLowerCase());
    const protectionProductId = freeTier ? 412308 : data.protection.productId;
    const protectionProduct = await wc.wcGetProduct(protectionProductId);
    if (protectionProduct) {
      const price = freeTier ? 0 : Number(protectionProduct.price || 0);
      protectionLines.push({ product_id: protectionProduct.id, quantity: 1, subtotal: price, total: price });
    }
  }

  if (userIPAddress) orderMeta.push({ key: 'customer_ip_address', value: userIPAddress });
  const body = {
    customer_id: currentUserId,
    created_via: '', // wc_create_order() in the PHP never sets created_via, so live orders have none (and are never auto-cancelled)
    billing: O.mergeAddress({}, billingData, 'billing'),
    shipping: O.mergeAddress({}, shippingData, 'shipping'),
    line_items: [...lineItemsIn, ...giftLines, ...protectionLines],
    fee_lines: feeLines,
    coupon_lines: coupon ? [{ code: coupon }] : [],
    customer_ip_address: userIPAddress || req.ip || '',
    customer_user_agent: req.get('user-agent') || '',
    meta_data: [...orderMeta, { key: '_customer_ip_address', value: userIPAddress || req.ip || '' }],
  };

  let orderId;
  try {
    orderId = await orderSvc.saveOrder(body, s, null, req);
  } catch (e) {
    // $order->apply_coupon() returns a WP_Error for an invalid coupon and the order goes on without it
    if (!(e instanceof ApiError) || !body.coupon_lines.length || !/coupon/i.test(`${e.code} ${e.message}`)) throw e;
    orderId = await orderSvc.saveOrder({ ...body, coupon_lines: [] }, s, null, req);
  }
  await prisma.order.update({ where: { id: orderId }, data: { version: '10.6.0' } });

  try {
    // Shipping line
    let order = await O.loadOrder(orderId);
    let cuShippingKey;
    const showClickToCollect = trimStr(data.showClickToCollect);
    const collectFromWarehouse = trimStr(data.collectFromWarehouse);
    const freeShippingViaCoupon = trimStr(data.freeShippingViaCoupon);
    if (!empty(collectFromWarehouse) && !empty(showClickToCollect)) cuShippingKey = 'click_&amp;_collect';
    else if (!empty(freeShippingViaCoupon)) cuShippingKey = 'free_shipping_with_coupon';
    else if ((await isFreeShipping(await getFreeShippingSubtotal(order))) && shippingMethod === 'standard') cuShippingKey = 'free_shipping';
    else cuShippingKey = shippingMethod;
    const methods = await O.zoneShippingMethods();
    order = await prisma.order.findUnique({ where: { id: orderId }, include: { items: true, refunds: true } });
    await O.addShippingLine(order, methods[cuShippingKey]);
  } catch (e) {
    await O.addOrderNote(orderId, `Error payment failed.${e.message}`);
  }

  // klaviyoOptIn: subscribe_newoffer_to_klaviyo_list() is commented out in the plugin

  let orderInfo = await O.orderDataById(orderId);

  if (paymentMethod === 'braintree') {
    // Card payment through Westpac PayWay (single-use token from the PayWay frame)
    let transactionSuccess = false;
    let err = '';
    let responseData = null;
    let transactionIdPayway = '';
    try {
      const r = await gateway('payway').createTransaction({
        singleUseTokenId: nonceFromTheClientBT, principalAmount: orderInfo.total, customerNumber: orderId, customerIpAddress: userIPAddress,
      });
      responseData = r.response;
    } catch (e) {
      err = `cURL Error: ${e.message}`;
    }
    if (!err) {
      if (responseData && responseData.transactionId !== undefined && responseData.transactionId !== null) {
        transactionIdPayway = responseData.transactionId;
        if (responseData.status !== undefined && responseData.status !== null) {
          if (responseData.status === 'approved') {
            transactionSuccess = true;
            err = '';
            if (currentUserId > 0) {
              const o = await prisma.order.findUnique({ where: { id: orderId }, select: { meta: true } });
              if ((parseInt(metaGet(o.meta, '_gr8_redeemed_points', ''), 10) || 0) > 0) await rewards.redeemPointAfterPayment(currentUserId, orderId);
              else await rewards.awardPointsForOrder(orderId);
            }
          } else {
            transactionSuccess = false;
            err = responseData.responseText ?? '';
          }
        }
      } else if (responseData && responseData.data !== undefined && responseData.data !== null) {
        err = responseData.data && responseData.data[0] ? responseData.data[0].message : '';
      } else {
        err = 'Unknown error occurred.';
      }
    }

    if (!empty(err)) {
      await O.addOrderNote(orderId, `Payway payment failed.${err}`);
      await O.setOrderProps(orderId, { paymentMethod: 'Westpac payway', paymentMethodTitle });
      await O.updateStatus(orderId, 'failed');
      orderInfo = await O.orderDataById(orderId);
      orderInfo.err_message = 'Payment Failed! Please try again later.';
      orderInfo.transaction_status = responseData && responseData.status !== undefined ? responseData.status : null;
      error(orderInfo);
    } else if (transactionSuccess) {
      await O.setOrderProps(orderId, { paymentMethod: 'Westpac payway', paymentMethodTitle, transactionId: transactionIdPayway });
      await O.addOrderNote(orderId, `Payway payment successfully. Txn Id:${transactionIdPayway}`);
      await O.paymentComplete(orderId);
      if (currentUserId) await O.clearPersistentCart(currentUserId);
      orderInfo = await O.orderDataById(orderId);
      orderInfo.transaction_id = transactionIdPayway;
    }
  } else if (paymentMethod === 'paypal') {
    const order = await O.loadOrder(orderId);
    const b = order.billing || {};
    const requestId = O.uniqid('wavy-paypal-');
    const isPayLater = data.isPayLater === true;

    // Base body (works for both the JS SDK popup / Pay in 4 and the redirect flow)
    const ppBody = {
      intent: 'CAPTURE',
      purchase_units: [{
        reference_id: String(order.id),
        custom_id: String(order.id),
        amount: { value: String(orderInfo.total), currency_code: 'AUD' },
      }],
    };

    // Redirect flow only. The SDK popup flow must NOT send payment_source / return urls.
    if (!isPayLater) {
      ppBody.payment_source = {
        paypal: {
          email_address: b.email || '',
          name: { given_name: b.first_name || '', surname: b.last_name || '' },
          experience_context: {
            return_url: `${FRONTEND_APP_URL}order-status/?pstatus=payment-processing&source=paypal`,
            cancel_url: `${FRONTEND_APP_URL}order-status/?pstatus=payment-declined&source=paypal`,
            user_action: 'PAY_NOW',
            shipping_preference: 'NO_SHIPPING',
            landing_page: 'LOGIN',
          },
        },
      };
    }

    let token = null;
    let ppError = '';
    try {
      const r = await gateway('paypal').createOrder(ppBody, requestId);
      console.log('[paypal] createOrder result:', JSON.stringify(r, null, 2));
      if (r.result !== 'error') {
        token = r.response && r.response.id !== undefined ? r.response.id : null;
        if (!token) ppError = JSON.stringify(r.response || null);
      } else {
        ppError = typeof r.response === 'string' ? r.response : JSON.stringify(r.response || null);
      }
    } catch (e) {
      ppError = e.message;
      console.error('[paypal] createOrder failed:', e.message, e.status, JSON.stringify(e.body || e.response || null));
    }

    await O.updateOrderMeta(orderId, { wps_paypal_request_id: requestId });
    await O.setOrderProps(orderId, { paymentMethod: 'paypal', paymentMethodTitle: isPayLater ? 'PayPal Pay in 4' : 'PayPal' });

    if (!token) {
      await O.addOrderNote(orderId, `PayPal payment failed.${ppError}`);
      await O.updateStatus(orderId, 'failed');
      orderInfo = await O.orderDataById(orderId);
      orderInfo.err_message = 'Something went wrong with PayPal. Please try again.';
      error(orderInfo);
    }

    orderInfo = await O.orderDataById(orderId);
    orderInfo.payPalApproveToken = token;
    orderInfo.orderID = token; // alias: PayPal order id for the SDK createOrder callback
  } else if (paymentMethod === 'afterpay') {
    const bd = billingData || {};
    const sd = shippingData || {};
    const requestBody = {
      merchantReference: orderInfo.id,
      amount: { amount: orderInfo.total, currency: 'AUD' },
      consumer: { givenNames: bd.first_name ?? null, surname: bd.last_name ?? null, email },
      billing: { name: `${bd.first_name ?? ''}${bd.last_name ?? ''}`, line1: bd.address_1 ?? null, postcode: bd.postcode ?? null },
      shipping: { name: `${sd.first_name ?? ''}${sd.last_name ?? ''}`, line1: sd.address_1 ?? null, postcode: sd.postcode ?? null },
      merchant: {
        redirectConfirmUrl: `${FRONTEND_APP_URL}order-status/?pstatus=payment-processing&source=afterpay`,
        redirectCancelUrl: `${FRONTEND_APP_URL}order-status/?pstatus=payment-declined&source=afterpay`,
      },
      taxAmount: { amount: '0.00', currency: 'AUD' },
      shippingAmount: { amount: '0.00', currency: 'AUD' },
    };
    try {
      const res = await gateway('afterpay').createCheckout(requestBody);
      orderInfo.afterPayApproveToken = res && res.token !== undefined ? res.token : null;
      O.setKlaiyoData(email);
    } catch (e) {
      const decoded = e && e.body !== undefined ? e.body : null;
      const msg = decoded && typeof decoded === 'object' && decoded.message !== undefined ? decoded.message : '';
      await O.addOrderNote(orderId, `Afterpay payment failed.${msg}`);
      await O.updateStatus(orderId, 'failed');
      orderInfo = await O.orderDataById(orderId);
      orderInfo.err_message = 'Something went wrong!';
      if (e && e.status >= 400 && e.status < 500) orderInfo.err_message_r = decoded; // ClientException only
      error(orderInfo);
    }
  }

  success(orderInfo);
}

async function createOrderPaypalCustom(req, data) {
  return createOrderLatest(req, { ...data, paymentMethod: 'paypal', isPayLater: true });
}

module.exports = [
  { path: '/create-order-latest/', methods: ['POST'], handler: createOrderLatest },
  { path: '/create-order-paypal-custom/', methods: ['POST'], handler: createOrderPaypalCustom },
];