// get-user-points-api.php — POST /get-user-points/ { token }: points balance, tier and redeem limits
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const { validateSessionToken, decodeToken } = require('../lib/users');
const { metaGet } = require('../lib/meta');
const { getOption } = require('../lib/wp');
const { phpTrimVal, isset } = require('../lib/account');

const intval = (v) => parseInt(String(v ?? ''), 10) || 0;

async function GetUserRewardPoint(req, data) {
  const returnError = { message: 'Missing Parameter' };
  if (!isset(data, 'token')) error(returnError);
  const token = String(phpTrimVal(data.token));
  if ((await validateSessionToken(token)) === false) error({ message: 'Invalid User Token.' });
  const info = decodeToken(token) || {};
  const user = await prisma.user.findUnique({ where: { id: parseInt(info.id, 10) || 0 }, select: { id: true, meta: true } });
  if (!user) error({ message: 'User do not Exist' });

  const redeemed = intval(metaGet(user.meta, 'gr8_user_redeemed_points', ''));
  const points = intval(metaGet(user.meta, 'gr8_user_points', ''));
  const tier = metaGet(user.meta, 'gr8_user_tier', '');
  const out = {
    current_points: points,
    redeemed_points: redeemed,
    remaining_points: points,
    tier,
    has_redeemed: redeemed > 0,
    gr8_points_min_redeem_points: intval(await getOption('gr8_points_min_redeem_points', 0)),
    tier_min_cart_amount: parseFloat(await getOption(`gr8_tier_min_cart_amount_${tier}`, 0)) || 0,
  };
  success(out);
}

module.exports = [
  { path: '/get-user-points/', methods: ['POST'], handler: GetUserRewardPoint },
];
