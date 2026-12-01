// validate_stock.php — stock check of the cart before checkout: POST /validate-stock/ { products: [{ productId, qty }] }
// Registered without a permission_callback (open).
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const { isNumeric } = require('../lib/cart');

const gte = (a, b) => (isNumeric(a) && isNumeric(b) ? Number(a) >= Number(b) : String(a ?? '') >= String(b ?? ''));

async function checkValidateStockOfCartItem(req, data) {
  if (data.products !== undefined && data.products !== null) {
    const products = data.products && typeof data.products === 'object' ? Object.values(data.products) : [];
    const ids = products.map((p) => (p && typeof p === 'object' ? parseInt(p.productId, 10) : 0)).filter(Boolean);
    const rows = ids.length ? await prisma.product.findMany({ where: { id: { in: ids }, status: { not: 'trash' } }, select: { id: true, name: true, manageStock: true, stockQuantity: true, backorders: true } }) : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const errors = []; // [index, row] — PHP keeps the loop index as the array key
    products.forEach((product, i) => {
      const productId = product ? product.productId : undefined;
      const desiredQty = product ? product.qty : undefined;
      const p = /^\d+$/.test(String(productId ?? '')) ? byId.get(Number(productId)) : null;
      if (!p || !p.manageStock || p.backorders !== 'no') return;
      const stockQty = p.stockQuantity ?? null;
      if (gte(stockQty ?? 0, desiredQty)) return;
      errors.push([i, {
        product_id: productId,
        stock_qty: stockQty,
        qty: desiredQty,
        message: `${p.name} : Only ${stockQty ?? ''} left in stock`,
        quantityErrorExists: true,
      }]);
    });
    const sequential = errors.every(([k], n) => k === n);
    const returnArray = sequential ? errors.map(([, v]) => v) : Object.fromEntries(errors);
    success({ quantityError: errors.length > 0, returnArray });
  }
  error({ message: 'Missing Parameter' });
}

module.exports = [
  { path: '/validate-stock/', methods: ['POST'], handler: checkValidateStockOfCartItem, auth: false },
];
