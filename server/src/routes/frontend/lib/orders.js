// Order helpers shared by the checkout / order endpoints (create-order-latest, update-order,
// complete-order, handle-order-payment-paypal / -afterpay, get-success-order-info, order-history,
// order-detail): WC_Order::get_data(), WC_Order methods the plugin calls (update_status,
// payment_complete, add_order_note, set_address, add_item(shipping)…) on top of services/order.js
// (so order numbers, stock, analytics lookups and WooCommerce e-mails stay consistent with the admin),
// and the plugin helpers getAndValidateAddressFields / check_product_stock_on_order_creation /
// validateAndMarkOrderFailed / setKlaiyoData / sendActivationMail.
const crypto = require('crypto');
const prisma = require('../../../db');
const { store } = require('../../../lib/options');
const { mediaUrl } = require('../../../lib/format');
const orderSvc = require('../../../services/order');
const media = require('./media');
const { metaGet, metaSetMany } = require('./meta');
const { wcDateTime, wpDateTime } = require('./dates');
const { setUserMeta } = require('./users');
const { shippingKey, SHIPPING_ZONE_ID } = require('./free-shipping');
const { phpTrimVal, empty } = require('./account');
const { JsonExit } = require('./respond');

const TAX_RATE = 9.09; // index.php
const VALID_SHIPPING_METHODS = ['standard', 'express', 'australia_post_standard', 'cold_packed_express_discounted', 'cold_packed_express'];
const BILLING_KEYS = ['first_name', 'last_name', 'company', 'address_1', 'address_2', 'city', 'state', 'postcode', 'country', 'email', 'phone'];
const SHIPPING_KEYS = ['first_name', 'last_name', 'company', 'address_1', 'address_2', 'city', 'state', 'postcode', 'country', 'phone'];
const CURRENCY_SYMBOL = '&#36;'; // get_woocommerce_currency_symbol() for AUD

// ───────── PHP value helpers ─────────

// trim($v) as a string (arrays → '' so they behave as "empty")
const trimStr = (v) => {
  const t = phpTrimVal(v);
  return typeof t === 'string' ? t : '';
};
// (string) of a PHP float with precision=14 (echo / string concatenation)
function phpFloatStr(n) {
  const v = Number(n) || 0;
  if (Number.isInteger(v)) return String(v);
  return String(Number(v.toPrecision(14)));
}
// wc_format_decimal($v) of a stored amount: "9.95", "0", "-5.6"
function decStr(v) {
  const n = Math.round((Number(v) || 0) * 10000) / 10000;
  return String(n === 0 ? 0 : n);
}
// round() half away from zero + number_format($v, 2, '.', '')
function numberFormat(v, dp = 2) {
  const n = Number(v) || 0;
  const f = 10 ** dp;
  const r = (Math.sign(n) * Math.round(Number((Math.abs(n) * f).toPrecision(15)))) / f;
  return (r === 0 ? 0 : r).toFixed(dp);
}
// strip_tags() (no trimming, unlike wp_strip_all_tags)
const stripTagsRaw = (s) => String(s ?? '').replace(/<[^>]*>/g, '');

// uniqid('wavy-paypal-', true)
function uniqid(prefix = '') {
  const ms = Date.now();
  const sec = Math.floor(ms / 1000);
  const usec = (ms % 1000) * 1000 + Math.floor(Math.random() * 1000);
  return `${prefix}${sec.toString(16).padStart(8, '0')}${usec.toString(16).padStart(5, '0')}${(Math.random() * 10).toFixed(8)}`;
}

// A PHP fatal error inside a REST callback: WordPress answers 500 with its critical-error JSON
function fatal() {
  throw new JsonExit({
    code: 'internal_server_error',
    message: '<p>There has been a critical error on this website.</p><p><a href="https://wordpress.org/documentation/article/faq-troubleshooting/">Learn more about troubleshooting WordPress.</a></p>',
    data: { status: 500 },
    additional_errors: [],
  }, 500);
}

// ───────── getAndValidateAddressFields($address, $email) ─────────
// Returns false (no email / unknown key), { status: { isValid: false }, key } (empty required field)
// or { data: { email, first_name, ... } }.
function getAndValidateAddressFields(address, email) {
  const required = ['firstName', 'lastName', 'address', 'city', 'state', 'country', 'postalCode', 'phone'];
  const optional = ['company', 'address2'];
  const map = {
    firstName: 'first_name', lastName: 'last_name', company: 'company', address: 'address_1', address2: 'address_2', city: 'city', state: 'state', country: 'country', postalCode: 'postcode', phone: 'phone',
  };
  if (empty(email)) return false;
  const out = { data: { email } };
  const a = address && typeof address === 'object' ? { ...address } : {};
  delete a.errors;
  for (const [key, field] of Object.entries(a)) {
    const val = trimStr(field);
    if (!required.includes(key)) {
      if (!optional.includes(key)) return false;
    } else if (empty(val)) {
      return { status: { isValid: false }, key };
    }
    if (map[key]) out.data[map[key]] = val;
  }
  return out;
}
// $info['status']['isValid'] !== false
const addressIsValid = (info) => !(info && info.status && info.status.isValid === false);
// $info['data'] (null when the helper returned false)
const addressData = (info) => (info && info.data && typeof info.data === 'object' ? info.data : null);

// $order->set_address($data, $type): only the given keys change (set_{type}_{key} setters exist for
// all address keys; "email" only on billing)
function mergeAddress(current, data, type) {
  const keys = type === 'billing' ? BILLING_KEYS : SHIPPING_KEYS;
  const out = {};
  for (const k of keys) out[k] = (current && current[k] !== undefined && current[k] !== null) ? String(current[k]) : '';
  if (data) for (const k of keys) if (data[k] !== undefined) out[k] = String(data[k] ?? '');
  return out;
}

// ───────── loading / WC_Order::get_data() ─────────

const orderInclude = { items: { orderBy: { id: 'asc' } } };
async function loadOrder(id) {
  const n = parseInt(String(id ?? '').trim(), 10);
  if (!n || !/^\s*\d+/.test(String(id ?? ''))) return null;
  const o = await prisma.order.findUnique({ where: { id: n }, include: orderInclude });
  if (!o || o.status === 'trash') return null;
  return o;
}

// Keys WooCommerce keeps as order props / operational data (not in get_meta_data())
const INTERNAL_META = new Set([
  '_order_stock_reduced', '_recorded_sales', '_recorded_coupon_usage_counts', '_new_order_email_sent', '_download_permissions_granted',
  '_customer_ip_address', '_customer_user_agent', '_customer_user', '_order_key', '_order_currency', '_order_total', '_order_tax',
  '_order_shipping', '_order_shipping_tax', '_cart_discount', '_cart_discount_tax', '_payment_method', '_payment_method_title',
  '_transaction_id', '_created_via', '_order_version', '_prices_include_tax', '_date_completed', '_date_paid', '_paid_date',
  '_completed_date', '_cart_hash', '_order_number', '_edit_lock', '_edit_last', '_billing_address_index', '_shipping_address_index',
]);
const isInternalMeta = (k) => INTERNAL_META.has(k) || /^_(billing|shipping)_/.test(k);

const metaValue = (v) => (v === null || v === undefined ? '' : (typeof v === 'object' ? v : String(v)));

// $order->get_items($type) json_encode()d: WC_Order_Item objects have no public properties → {}
function itemsJson(items) {
  if (!items.length) return [];
  const out = {};
  for (const it of items) out[it.id] = {};
  return out;
}

function addressOut(a, keys) {
  const out = {};
  for (const k of keys) out[k] = a && a[k] !== undefined && a[k] !== null ? String(a[k]) : '';
  return out;
}

// $order->get_data()
function orderData(o) {
  const meta = Array.isArray(o.meta) ? o.meta : [];
  const has = (k) => ['yes', '1', 'true', true].includes(metaGet(meta, k, ''));
  const items = o.items || [];
  const of = (t) => items.filter((i) => i.type === t);
  return {
    id: o.id,
    parent_id: o.parentId || 0,
    status: o.status,
    currency: o.currency,
    version: o.version,
    prices_include_tax: !!o.pricesIncludeTax,
    date_created: wcDateTime(o.createdAt),
    date_modified: wcDateTime(o.updatedAt),
    discount_total: decStr(o.discountTotal),
    discount_tax: decStr(o.discountTax),
    shipping_total: decStr(o.shippingTotal),
    shipping_tax: decStr(o.shippingTax),
    cart_tax: decStr(o.cartTax),
    total: Number(o.total || 0).toFixed(2),
    total_tax: decStr(o.totalTax),
    customer_id: o.customerId || 0,
    order_key: o.orderKey,
    billing: addressOut(o.billing, BILLING_KEYS),
    shipping: addressOut(o.shipping, SHIPPING_KEYS),
    payment_method: o.paymentMethod || '',
    payment_method_title: o.paymentMethodTitle || '',
    transaction_id: o.transactionId || '',
    customer_ip_address: o.customerIpAddress || '',
    customer_user_agent: o.customerUserAgent || '',
    created_via: o.createdVia || '',
    customer_note: o.customerNote || '',
    date_completed: wcDateTime(o.dateCompleted),
    date_paid: wcDateTime(o.datePaid),
    cart_hash: o.cartHash || '',
    order_stock_reduced: has('_order_stock_reduced'),
    download_permissions_granted: has('_download_permissions_granted'),
    new_order_email_sent: has('_new_order_email_sent'),
    recorded_sales: has('_recorded_sales'),
    recorded_coupon_usage_counts: has('_recorded_coupon_usage_counts'),
    number: o.number || String(o.id),
    meta_data: meta.filter((m) => m && !isInternalMeta(m.key)).map((m) => ({ id: m.id, key: m.key, value: metaValue(m.value) })),
    line_items: itemsJson(of('line_item')),
    tax_lines: itemsJson(of('tax')),
    shipping_lines: itemsJson(of('shipping')),
    fee_lines: itemsJson(of('fee')),
    coupon_lines: itemsJson(of('coupon')),
  };
}
const orderDataById = async (id) => { const o = await loadOrder(id); return o ? orderData(o) : null; };

// $order->get_subtotal(): rounded sum of line item subtotals (float)
const orderSubtotal = (o) => Math.round((o.items || []).filter((i) => i.type === 'line_item').reduce((n, i) => n + Number(i.subtotal || 0), 0) * 100) / 100;
const lineItems = (o) => (o.items || []).filter((i) => i.type === 'line_item');
const couponCodes = (o) => (o.items || []).filter((i) => i.type === 'coupon').map((i) => i.code || i.name);
// $item->get_product_id() as (string), for each line item
const productIds = (o) => lineItems(o).map((i) => String(i.productId || 0));

// Products of the order's line items (incl. trashed, like wc_get_product), with the featured image
async function itemProducts(o) {
  const ids = [...new Set(lineItems(o).flatMap((i) => [i.productId, i.variationId]).filter(Boolean))];
  if (!ids.length) return new Map();
  const rows = await prisma.product.findMany({ where: { id: { in: ids } }, include: { images: { select: { mediaId: true, position: true }, orderBy: { position: 'asc' } } } });
  return new Map(rows.map((r) => [r.id, r]));
}
// wp_get_attachment_url(get_post_thumbnail_id($pId)) → url | false
async function thumbnailUrl(p) {
  const mid = p && p.images && p.images[0] ? p.images[0].mediaId : 0;
  if (!mid) return false;
  const m = await media.getMedia(mid);
  return m ? mediaUrl(m.path) : false;
}

// ───────── WC_Order methods ─────────

// $order->add_order_note($note)
const addOrderNote = (orderId, note) => orderSvc.addNote(Number(orderId), String(note), { author: 'WooCommerce' });

// $order->update_status($to, $note): status change + side effects (stock, e-mails, analytics) and the
// "<note> Order status changed from X to Y." note
async function updateStatus(orderId, to, note = '') {
  const o = await prisma.order.findUnique({ where: { id: Number(orderId) }, select: { status: true } });
  if (!o || o.status === to) return;
  await prisma.order.update({ where: { id: Number(orderId) }, data: { status: to } });
  await orderSvc.onStatusChange(Number(orderId), o.status, to, { note });
}

// $order->needs_processing()
async function needsProcessing(o) {
  const products = await itemProducts(o);
  return lineItems(o).some((i) => {
    const p = products.get(i.variationId || i.productId) || products.get(i.productId);
    if (!p) return false;
    return !(p.downloadable && p.virtual);
  });
}

// $order->payment_complete(): for pending/on-hold/failed/cancelled orders → processing (or completed
// for virtual+downloadable orders), date paid, "Payment via …" note, stock reduction, e-mails.
async function paymentComplete(orderId) {
  const o = await loadOrder(orderId);
  if (!o || !['on-hold', 'pending', 'failed', 'cancelled'].includes(o.status)) return false;
  const next = (await needsProcessing(o)) ? 'processing' : 'completed';
  const note = o.paymentMethodTitle && o.transactionId ? `Payment via ${o.paymentMethodTitle} (${o.transactionId}).` : 'Payment complete.';
  await prisma.order.update({ where: { id: o.id }, data: { status: next, ...(o.datePaid ? {} : { datePaid: new Date() }) } });
  await addOrderNote(o.id, note);
  // payment_complete() changes status without a transition note; the status hooks still run
  await orderSvc.onStatusChange(o.id, o.status, next, { silent: true });
  try { await require('../../../services/email/triggers').orderStatusChanged(o.id, o.status, next); } catch (e) { console.error('[orders] e-mail trigger failed:', e.message); }
  if (next === 'completed') await require('./rewards').onOrderCompleted(o.id);
  return true;
}

// $order->set_payment_method() / set_payment_method_title() / set_transaction_id() + save
async function setOrderProps(orderId, { paymentMethod, paymentMethodTitle, transactionId } = {}) {
  const data = {};
  if (paymentMethod !== undefined) data.paymentMethod = String(paymentMethod ?? '');
  if (paymentMethodTitle !== undefined) data.paymentMethodTitle = String(paymentMethodTitle ?? '');
  if (transactionId !== undefined) data.transactionId = String(transactionId ?? '');
  if (Object.keys(data).length) await prisma.order.update({ where: { id: Number(orderId) }, data });
}

// $order->update_meta_data() + save, for several keys (null deletes)
async function updateOrderMeta(orderId, pairs) {
  const o = await prisma.order.findUnique({ where: { id: Number(orderId) }, select: { meta: true } });
  if (!o) return;
  await prisma.order.update({ where: { id: Number(orderId) }, data: { meta: metaSetMany(o.meta, pairs) } });
}

// update_user_meta($id, '_woocommerce_persistent_cart_1', array('cart' => array()))
const clearPersistentCart = (userId) => setUserMeta(userId, { _woocommerce_persistent_cart_1: { cart: [] } });

// Shipping methods of zone SHIPPING_ZONE_ID keyed like the plugin: strtolower(str_replace(' ', '_', title))
// → { cost, id, label }. get_shipping_methods() without enabled_only: disabled methods included.
async function zoneShippingMethods() {
  const rows = await prisma.shippingZoneMethod.findMany({ where: { zoneId: SHIPPING_ZONE_ID }, orderBy: [{ order: 'asc' }, { instanceId: 'asc' }] });
  const out = {};
  for (const m of rows) {
    const s = m.settings || {};
    const hasCost = ['flat_rate', 'local_pickup'].includes(m.methodId); // property_exists($method, 'cost')
    out[shippingKey(s.title)] = { cost: hasCost ? (s.cost ?? '') : 0, id: m.methodId, label: s.title ?? '' };
  }
  return out;
}

// Adds a WC_Order_Item_Shipping (method title/id/cost from the zone map) and recalculates totals
async function addShippingLine(order, method, extra = {}) {
  const s = await store();
  const m = method || {};
  const body = { ...extra, shipping_lines: [{ method_id: m.id ?? '', method_title: m.label ?? '', total: m.cost ?? 0 }] };
  await orderSvc.saveOrder(body, s, order);
}

// check_product_stock_on_order_creation($order_id): remember when managed stock hit 0
async function checkProductStockOnOrderCreation(orderId) {
  const o = await loadOrder(orderId);
  if (!o) return;
  const today = new Date().toISOString().slice(0, 10); // PHP date('Y-m-d'), UTC
  for (const it of lineItems(o)) {
    if (!it.productId) continue;
    const p = await prisma.product.findUnique({ where: { id: it.productId }, select: { id: true, manageStock: true, stockQuantity: true, meta: true } });
    if (p && p.manageStock && Number(p.stockQuantity) === 0) {
      await prisma.product.update({ where: { id: p.id }, data: { meta: metaSetMany(p.meta, { _out_of_stock_date_custom: today }) } });
    }
  }
}

// validateAndMarkOrderFailed($order, $orderId, $tokenType, $paymentMethod, $ex)
async function validateAndMarkOrderFailed(o, orderId, tokenType, paymentMethod, exMessage = null) {
  const returnError = { message: 'Payment Failed! Please try again later.3' };
  if (o && !empty(orderId) && !empty(tokenType)) {
    if (o.status === 'pending') {
      const note = tokenType === 'approved' ? `${paymentMethod} payment failed.` : `${paymentMethod} payment declined by user.`;
      await addOrderNote(o.id, note);
      await updateStatus(o.id, 'failed');
      const info = await orderDataById(o.id);
      info.err_message = exMessage !== null && exMessage !== undefined ? exMessage : note;
      return info;
    }
    return returnError;
  }
  returnError.message = 'Missing Required Parameter to call function';
  return returnError;
}

// ───────── countries (order-detail) ─────────
const COUNTRIES = { AU: 'Australia', NZ: 'New Zealand', US: 'United States (US)', GB: 'United Kingdom (UK)', CA: 'Canada', SG: 'Singapore' };
const STATES = {
  AU: { ACT: 'Australian Capital Territory', NSW: 'New South Wales', NT: 'Northern Territory', QLD: 'Queensland', SA: 'South Australia', TAS: 'Tasmania', VIC: 'Victoria', WA: 'Western Australia' },
};

// ───────── account creation at checkout (checkoutMethod = register) ─────────

// sendActivationMail($userId, $code)
async function sendActivationMail(user, code) {
  const { emailTemplate } = require('./account');
  const { encryptDecrypt } = require('./crypto');
  const { FRONTEND_APP_URL } = require('./wp');
  const { sendRaw } = require('../../../services/email/mailer');
  let message = emailTemplate('email_verify');
  const key = encryptDecrypt(user.email, 'encrypt');
  message = message.split('[verify_link]').join(`${FRONTEND_APP_URL}account/verify?ac=${code}&key=${key}`);
  await sendRaw(user.email, '[Gr8health] Verify Your Account', message, { userId: user.id });
}

// wp_insert_user(['user_login' => $email, 'user_email' => $email, 'user_pass' => $password, 'role' => 'customer'])
// → { user } | { error: message }
async function insertCustomer(email, password) {
  const { sanitizeUser, sanitizeTitle, uniqueNicename } = require('./account');
  const { hashPassword } = require('../../../lib/password');
  const login = sanitizeUser(email);
  if (!login) return { error: 'Cannot create a user with an empty login name.' };
  if ([...login].length > 60) return { error: 'Username may not be longer than 60 characters.' };
  if (await prisma.user.findFirst({ where: { login }, select: { id: true } })) return { error: 'Sorry, that username already exists!' };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: 'Sorry, the email address is not correct.' };
  const addr = (withEmail) => Object.fromEntries(BILLING_KEYS.filter((f) => withEmail || f !== 'email').map((f) => [f, '']));
  const user = await prisma.user.create({
    data: {
      login,
      email: String(email).toLowerCase(),
      passwordHash: await hashPassword(String(password)),
      displayName: login,
      nicename: await uniqueNicename(sanitizeTitle(login)),
      role: 'customer',
      billing: addr(true),
      shipping: addr(false),
      meta: [],
    },
  });
  await require('./rewards').ensureReferralCode(user.id); // user_register hook
  return { user };
}

// ───────── setKlaiyoData($email) ─────────
// Klaviyo v2 list subscribe (pk_ key + list id). Background, only when configured, never throws.
function setKlaiyoData(email) {
  const apiKey = process.env.KLAVIYO_PUBLIC_KEY;
  const listId = process.env.KLAVIYO_CHECKOUT_LIST_ID;
  if (!apiKey || !listId) return;
  (async () => {
    const isUser = !!(await prisma.user.findFirst({ where: { email: String(email) }, select: { id: true } }));
    const isSub = !!(await prisma.formEntry.findFirst({ where: { formId: 2, email: String(email) }, select: { id: true } }));
    const { request } = require('./payments');
    await request('POST', `https://a.klaviyo.com/api/v2/list/${listId}/members?api_key=${encodeURIComponent(apiKey)}`, {
      headers: { 'cache-control': 'no-cache', 'content-type': 'application/json' },
      body: { api_key: apiKey, profiles: { 0: { email, is_subscriber: isSub ? 'yes' : 'no', is_userRegister: isUser ? 'yes' : 'no' } } },
    });
  })().catch((e) => console.error('[orders] Klaviyo list subscribe failed:', e.message));
}

// md5(time())
const md5Time = () => crypto.createHash('md5').update(String(Math.floor(Date.now() / 1000))).digest('hex');

module.exports = {
  TAX_RATE, VALID_SHIPPING_METHODS, CURRENCY_SYMBOL, BILLING_KEYS, SHIPPING_KEYS, COUNTRIES, STATES,
  trimStr, empty, phpFloatStr, decStr, numberFormat, stripTagsRaw, uniqid, fatal, md5Time,
  getAndValidateAddressFields, addressIsValid, addressData, mergeAddress,
  orderInclude, loadOrder, orderData, orderDataById, orderSubtotal, lineItems, couponCodes, productIds, itemProducts, thumbnailUrl,
  addOrderNote, updateStatus, paymentComplete, setOrderProps, updateOrderMeta, clearPersistentCart, zoneShippingMethods, addShippingLine,
  checkProductStockOnOrderCreation, validateAndMarkOrderFailed, sendActivationMail, insertCustomer, setKlaiyoData, wpDateTime,
};
