// free-shipping-settings-api.php helpers: the site-wide free shipping threshold is the "Minimum order
// amount" of the Free Shipping method (titled "Free Shipping") in shipping zone SHIPPING_ZONE_ID.
const prisma = require('../../../db');

const SHIPPING_ZONE_ID = Number(process.env.FRONTEND_SHIPPING_ZONE_ID || 1);

// strtolower(str_replace(' ', '_', $title)) — the key the create-order APIs use for shipping methods
const shippingKey = (title) => String(title ?? '').replace(/ /g, '_').toLowerCase();

// wc_format_decimal($v): '' stays '', numbers trimmed of trailing zeros
function wcFormatDecimal(v) {
  if (v === null || v === undefined) return '';
  const s = String(v).trim().replace(',', '.');
  if (s === '') return '';
  return s;
}

// gr8_get_free_shipping_threshold(): float | null
async function getFreeShippingThreshold() {
  const zone = await prisma.shippingZone.findUnique({ where: { id: SHIPPING_ZONE_ID } });
  if (!zone) return null;
  // get_shipping_methods(true): enabled methods only, in method order
  const methods = await prisma.shippingZoneMethod.findMany({ where: { zoneId: SHIPPING_ZONE_ID, enabled: true }, orderBy: [{ order: 'asc' }, { instanceId: 'asc' }] });
  for (const m of methods) {
    const settings = m.settings || {};
    if (m.methodId === 'free_shipping' && shippingKey(settings.title) === 'free_shipping') {
      const min = wcFormatDecimal(settings.min_amount);
      if (min === '' || !Number.isFinite(Number(min))) return null;
      return Number(min);
    }
  }
  return null;
}

// gr8_get_free_shipping_subtotal($order): sum of line item subtotals (before discounts), excluding
// shipping protection products (product status "protection").
// Accepts a Prisma order ({ items: [{ type, productId, subtotal }] }) or a list of such items.
async function getFreeShippingSubtotal(order) {
  const items = (Array.isArray(order) ? order : (order && order.items) || []).filter((i) => !i.type || i.type === 'line_item');
  const ids = [...new Set(items.map((i) => Number(i.productId || i.product_id) || 0).filter(Boolean))];
  const protectedIds = new Set(ids.length
    ? (await prisma.product.findMany({ where: { id: { in: ids }, status: 'protection' }, select: { id: true } })).map((p) => p.id)
    : []);
  let subtotal = 0;
  for (const i of items) {
    const pid = Number(i.productId || i.product_id) || 0;
    if (pid && protectedIds.has(pid)) continue;
    subtotal += Number(i.subtotal) || 0;
  }
  return subtotal;
}

// gr8_is_free_shipping($amount): compared in cents; no minimum set = no free shipping
async function isFreeShipping(amount) {
  const threshold = await getFreeShippingThreshold();
  if (threshold === null) return false;
  return Math.round((Number(amount) || 0) * 100) >= Math.round(threshold * 100);
}

module.exports = { SHIPPING_ZONE_ID, shippingKey, getFreeShippingThreshold, getFreeShippingSubtotal, isFreeShipping };
