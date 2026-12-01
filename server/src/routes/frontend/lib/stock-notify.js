// stock-notifyme plugin senders (e-mail template: ../email-templates/stock-notify.html).
//
// sendInStockNotifications() = cron/cron-send-in-stock-notification.php (GET notify-me/v1/cron-send-in-stock-notification).
//   NOTE: like the PHP, it mails EVERY row with notified_first_time = 0 and does not check stock. On
//   production it is not scheduled (2,969 un-notified rows in the 27 Nov dump; sends happen through the
//   admin "Send Mail" button), so it is intentionally NOT wired into lib/scheduler.js.
// sendStockNotification(id) = stock_notify_subscriber() (admin "Send Mail" for one row).
const fs = require('fs');
const path = require('path');
const prisma = require('../../../db');
const { sendRaw } = require('../../../services/email/mailer');
const { price: fmtPrice } = require('../../../lib/format');
const media = require('./media');
const { getOption, htmlDecode, FRONTEND_APP_URL } = require('./wp');

const template = () => fs.readFileSync(path.join(__dirname, '..', 'email-templates', 'stock-notify.html'), 'utf8');
const rep = (s, k, v) => s.split(k).join(v ?? '');

async function productWithImage(id) {
  return prisma.product.findUnique({ where: { id: Number(id) }, include: { images: { select: { mediaId: true, position: true }, orderBy: { position: 'asc' } } } });
}
async function thumbSrc(p, size) {
  const mediaId = p && p.images[0] ? p.images[0].mediaId : 0;
  const src = mediaId ? media.imageSrc(await media.getMedia(mediaId), size) : null;
  return src ? src[0] : '';
}

async function sendInStockNotifications() {
  const rows = await prisma.stockNotify.findMany({ where: { notifiedFirstTime: false }, select: { id: true, email: true, productId: true } });
  const siteName = htmlDecode(String((await getOption('blogname', '')) || ''));
  let sent = 0;
  for (const row of rows) {
    const p = await productWithImage(row.productId);
    if (!p) continue; // the PHP would fatal on a missing product
    let message = template();
    message = rep(message, '[product_image]', await thumbSrc(p, 'single-post-thumbnail'));
    message = rep(message, '[product_title]', p.name);
    message = rep(message, '[product_link]', `${FRONTEND_APP_URL}${p.slug}`);
    if (await sendRaw(row.email, `${siteName} Back in Stock`, message)) {
      await prisma.stockNotify.update({ where: { id: row.id }, data: { notifiedFirstTime: true, updatedAt: new Date() } });
      sent++;
    }
  }
  return sent;
}

async function sendStockNotification(id) {
  const row = await prisma.stockNotify.findUnique({ where: { id: Number(id) } });
  if (!row) return false;
  const p = await productWithImage(row.productId);
  if (!p) return false;
  let message = template();
  message = rep(message, '[site_link]', FRONTEND_APP_URL);
  message = rep(message, '[product_image]', await thumbSrc(p, 'full'));
  message = rep(message, '[product_title]', p.name);
  message = rep(message, '[product_price]', fmtPrice(p.regularPrice, p.regularPriceText));
  message = rep(message, '[product_link]', `${FRONTEND_APP_URL}${p.slug}`);
  if (!(await sendRaw(row.email, 'Gr8Health Back in Stock', message))) return false;
  await prisma.stockNotify.update({ where: { id: row.id }, data: { notifiedFirstTime: true, updatedAt: new Date() } });
  return true;
}

module.exports = { sendInStockNotifications, sendStockNotification };
