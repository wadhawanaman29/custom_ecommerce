// Background tasks (WordPress cron equivalent). Started by src/index.js only — tests and scripts
// that just load the app don't run timers. With several server processes, run tasks in one of them
// (set SCHEDULER=off on the others).
const tasks = [
  { name: 'scheduled sales', everyMs: 5 * 60 * 1000, run: () => require('../services/scheduled-sales').runScheduledSales() },
  { name: 'email queue', everyMs: 30 * 1000, run: () => require('../services/email/mailer').processQueue() },
  // gr8_daily_birthday_cron (GR8 rewards plugin): checked hourly, runs once per day
  { name: 'rewards birthday points', everyMs: 60 * 60 * 1000, run: () => require('../routes/frontend/lib/rewards').dailyBirthdayCron() },
  // publish_future_post: scheduled posts / products go live at their date
  { name: 'publish scheduled posts', everyMs: 60 * 1000, run: () => require('../services/cron').publishFuturePosts() },
  // woocommerce_cancel_unpaid_orders: only orders created_via "checkout" (none on gr8health — the
  // storefront checkout leaves created_via empty, so live never auto-cancels)
  { name: 'cancel unpaid orders', everyMs: 10 * 60 * 1000, run: () => require('../services/cron').cancelUnpaidOrders() },
];

function start() {
  if (String(process.env.SCHEDULER || 'on').toLowerCase() === 'off') return;
  for (const t of tasks) {
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try { await t.run(); } catch (e) { console.error(`[scheduler] ${t.name} failed:`, e.message); } finally { busy = false; }
    };
    setTimeout(tick, 5000);
    setInterval(tick, t.everyMs).unref();
  }
}

module.exports = { start };
