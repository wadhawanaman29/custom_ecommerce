// free-shipping-settings-api.php — POST /free-shipping-settings/ → { threshold } (minimum order amount of
// the "Free Shipping" method in the site's shipping zone). Helpers live in lib/free-shipping.js.
const { success, error } = require('../lib/respond');
const { getFreeShippingThreshold } = require('../lib/free-shipping');

async function getFreeShippingSettings() {
  const threshold = await getFreeShippingThreshold();
  if (threshold === null) error({ message: 'Free shipping minimum order amount is not set.' });
  success({ threshold });
}

module.exports = [
  { path: '/free-shipping-settings/', methods: ['POST'], handler: getFreeShippingSettings },
];
