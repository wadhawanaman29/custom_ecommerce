// WordPress / WooCommerce cron jobs that the live site relies on (found in the production dump's
// `cron` option and Action Scheduler queue). Run by lib/scheduler.js.
const prisma = require('../db');
const options = require('../lib/options');

// publish_future_post: posts/pages/CPTs and products scheduled for later go live once their
// date (post_date_gmt = createdAt) has passed
async function publishFuturePosts(now = new Date()) {
  const [posts, products] = await Promise.all([
    prisma.post.updateMany({ where: { status: 'future', createdAt: { lte: now } }, data: { status: 'publish' } }),
    prisma.product.updateMany({ where: { status: 'future', createdAt: { lte: now } }, data: { status: 'publish' } }),
  ]);
  const n = posts.count + products.count;
  if (n) {
    require('../lib/cache').clear();
    console.log(`[cron] published ${posts.count} scheduled posts, ${products.count} scheduled products`);
  }
  return n;
}

// woocommerce_cancel_unpaid_orders (wc_cancel_unpaid_orders): with stock management on and a hold
// time > 0, pending orders created at checkout and not modified for that long are cancelled
async function cancelUnpaidOrders(now = new Date()) {
  const held = parseInt(await options.getOption('woocommerce_hold_stock_minutes', '60'), 10) || 0;
  const manageStock = String(await options.getOption('woocommerce_manage_stock', 'yes')) === 'yes';
  if (held < 1 || !manageStock) return 0;
  const before = new Date(now.getTime() - held * 60 * 1000);
  const orders = await prisma.order.findMany({
    where: { status: 'pending', createdVia: 'checkout', updatedAt: { lt: before } },
    select: { id: true },
    orderBy: { id: 'asc' },
    take: 200, // the rest are picked up on the next run
  });
  const { onStatusChange } = require('./order');
  let n = 0;
  for (const { id } of orders) {
    // re-check inside the loop: the customer may have paid since the query
    const moved = await prisma.order.updateMany({ where: { id, status: 'pending' }, data: { status: 'cancelled' } });
    if (!moved.count) continue;
    await onStatusChange(id, 'pending', 'cancelled', { note: 'Unpaid order cancelled - time limit reached.' });
    n++;
  }
  if (n) console.log(`[cron] cancelled ${n} unpaid orders (hold stock ${held} min)`);
  return n;
}

module.exports = { publishFuturePosts, cancelUnpaidOrders };
