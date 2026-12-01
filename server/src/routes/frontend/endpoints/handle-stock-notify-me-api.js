// handle-stock-notify-me-api.php — POST /handle-stock-notify-me/ { user_email, product_id }
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');

const isset = (v) => v !== undefined && v !== null;
const phpEmpty = (s) => s === '' || s === '0';
// MySQL compares/stores product_id = '<string>' numerically (leading digits)
const toId = (s) => { const m = String(s).match(/^\s*[+-]?\d+/); return m ? parseInt(m[0], 10) : 0; };

async function handleStockNotifyMe(req, data) {
  const returnError = { message: 'Missing Parameter' };
  if (isset(data.user_email) && isset(data.product_id)) {
    const userEmail = String(data.user_email).trim();
    const productId = String(data.product_id).trim();
    if (!phpEmpty(userEmail) && !phpEmpty(productId)) {
      const existing = await prisma.stockNotify.findFirst({
        where: { email: userEmail, productId: toId(productId), OR: [{ notifiedFirstTime: false }, { notifyForever: true }] },
        select: { id: true },
      });
      if (existing) success({ successfully_added: false, already_added: true });
      await prisma.stockNotify.create({ data: { email: userEmail.slice(0, 191), productId: toId(productId), notifiedFirstTime: false, notifyForever: false } });
      success({ successfully_added: true, already_added: false });
    }
  }
  error(returnError);
}

module.exports = [
  { path: '/handle-stock-notify-me/', methods: ['POST'], handler: handleStockNotifyMe },
];
