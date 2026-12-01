// user-points-api.php — POST /user-points/ { token, products: [{ productId|id, qty }] } (public route)
// How many points the user can redeem on this cart (gr8_get_redeem_points); nothing is written.
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const { validateSessionToken, decodeToken } = require('../lib/users');
const rewards = require('../lib/rewards');
const { phpTrimVal, isset } = require('../lib/account');

async function updateUserRewardPoint(req, data) {
  const returnError = { message: 'Missing Parameter' };
  if (!isset(data, 'token')) error(returnError);
  const token = String(phpTrimVal(data.token));
  if ((await validateSessionToken(token)) === false) error({ message: 'Invalid User Token.' });
  const info = decodeToken(token) || {};
  const user = await prisma.user.findUnique({ where: { id: parseInt(info.id, 10) || 0 }, select: { id: true } });
  if (user) {
    const result = await rewards.getRedeemPoints(user.id, data.products);
    if (result.success) success(result);
    error(result);
  }
  error({ message: 'User do not Exist' });
}

module.exports = [
  { path: '/user-points/', methods: ['POST'], handler: updateUserRewardPoint, auth: false },
];
