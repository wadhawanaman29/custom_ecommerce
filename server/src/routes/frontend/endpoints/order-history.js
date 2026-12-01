// order-history.php — the customer's orders: POST /order-history/ { token, paged?, limit? (default 20) }
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const { validateSessionToken, decodeToken, getUserBy } = require('../lib/users');
const { isset } = require('../lib/account');
const { htmlDecode } = require('../lib/wp');
const media = require('../lib/media');
const wc = require('../lib/wc');
const O = require('../lib/orders');

const { trimStr, empty } = O;
// wc_get_orders() default statuses: every registered order status (incl. the custom "delivered")
const HIDDEN = ['trash', 'checkout-draft', 'auto-draft'];

async function orderHistory(req, paramData) {
  const returnError = { message: 'Missing Parameter' };
  let limit = 20;
  if (!isset(paramData, 'token')) error(returnError);

  const token = trimStr(paramData.token);
  if (!(await validateSessionToken(token))) {
    returnError.message = 'Invalid User Token.';
    error(returnError);
  }
  const tokenData = decodeToken(token);
  const user = await getUserBy('id', tokenData && tokenData.id);
  if (!user) O.fatal();

  let paged = 1;
  if (isset(paramData, 'paged')) {
    const pagedTemp = trimStr(paramData.paged);
    if (!empty(pagedTemp)) paged = pagedTemp;
  }
  if (isset(paramData, 'limit') && paramData.limit !== '') limit = paramData.limit;

  const where = { customerId: user.id, status: { notIn: HIDDEN } };
  const totalOrders = await prisma.order.count({ where });
  const lim = parseInt(limit, 10) || 0;
  const page = Math.max(1, parseInt(paged, 10) || 1);
  const orders = await prisma.order.findMany({
    where,
    include: { items: { where: { type: 'line_item' }, orderBy: { id: 'asc' } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    ...(lim > 0 ? { skip: (page - 1) * lim, take: lim } : {}),
  });

  const productIds = [...new Set(orders.flatMap((o) => o.items.map((i) => i.productId)).filter(Boolean))];
  const products = new Map((await wc.loadProducts(productIds)).map((p) => [p.id, p]));

  const orderData = [];
  for (const order of orders) {
    const row = {
      id: order.id,
      status: order.status,
      total: Number(order.total || 0).toFixed(2),
      date_created: O.wpDateTime(order.createdAt),
    };
    if (order.items.length) row.products = [];
    for (const item of order.items) {
      const p = products.get(item.productId) || null;
      const { imageId, gallery } = p ? wc.imageIds(p) : { imageId: '', gallery: [] };
      row.products.push({
        product: item.productId || 0,
        product_quantity: item.quantity,
        id: p ? p.id : null,
        name: p ? htmlDecode(p.name) : '',
        slug: p ? p.slug : null,
        description: p ? O.stripTagsRaw(p.shortDescription) : '',
        images: p ? await media.imagesData(imageId, gallery) : [],
      });
    }
    orderData.push(row);
  }

  const totalPages = lim ? Math.ceil(totalOrders / lim) : 0;
  success({
    arg: null,
    orderlist: orderData,
    pagination: { totalOrders, totalPages, currentPage: paged, orderCount: orders.length },
  });
}

module.exports = [
  { path: '/order-history/', methods: ['POST'], handler: orderHistory },
];
