// user-info-api.php — POST /user-info/ { token }: account data for the dashboard
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const { validateSessionToken, decodeToken } = require('../lib/users');
const { wpUserData } = require('../lib/wp');
const acf = require('../lib/acf');
const { REWARD_TIERS } = require('../lib/rewards');
const { phpTrimVal, isset, rawUserMeta, userMetaMap } = require('../lib/account');

const PRIVATE = ['user_login', 'user_pass', 'user_url', 'user_status', 'user_activation_key'];

async function getUserInfo(req, data) {
  const returnError = { message: 'Missing Parameter' };
  if (!isset(data, 'token')) error(returnError);
  const token = String(phpTrimVal(data.token));
  if ((await validateSessionToken(token)) === false) error({ message: 'Invalid User Token.' });

  const info = decodeToken(token) || {};
  const user = await prisma.user.findUnique({ where: { id: parseInt(info.id, 10) || 0 } });
  if (!user) error({ message: 'User do not Exist' });

  const out = {};
  for (const [k, v] of Object.entries(wpUserData(user))) if (!PRIVATE.includes(k)) out[k] = v;
  const obj = acf.user(user);
  out.user_access_level = await acf.getField('user_access_level', obj);
  const meta = await userMetaMap(user);
  out.user_meta = meta;
  const tierSlug = meta.gr8_user_tier ?? '';
  out.dobc = await acf.getField('dob', obj);
  out.gender = rawUserMeta(user, 'gender', '');
  out.tier_name = REWARD_TIERS[tierSlug] ?? '';
  out.gr8_points_history_unser = rawUserMeta(user, 'gr8_points_history', '');
  out.custom_fields = await acf.getFields(obj);
  success(out);
}

module.exports = [
  { path: '/user-info/', methods: ['POST'], handler: getUserInfo },
];
