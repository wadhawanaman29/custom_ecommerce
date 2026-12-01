// add-social-follow-points.php — POST /social-follow/ { token, platform }: one-off points for a follow
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const { validateSessionToken, decodeToken, setUserMeta } = require('../lib/users');
const { metaGet } = require('../lib/meta');
const { getOption } = require('../lib/wp');
const rewards = require('../lib/rewards');
const { empty, sanitizeTextField, phpTrimVal } = require('../lib/account');

// ucwords()
const ucwords = (s) => String(s).replace(/(^|[ \t\r\n\f\v])([a-z])/g, (m, a, b) => a + b.toUpperCase());

async function AddSocialFollowPoints(req, data) {
  if (empty(data.token) || empty(data.platform)) error({ message: 'Missing or invalid parameters.' });
  const token = String(phpTrimVal(data.token));
  const platform = sanitizeTextField(String(data.platform).toLowerCase());

  if ((await validateSessionToken(token)) === false) error({ message: 'Invalid User Token.' });
  const info = decodeToken(token) || {};
  const user = await prisma.user.findUnique({ where: { id: parseInt(info.id, 10) || 0 }, select: { id: true, meta: true } });
  if (!user) error({ message: 'User not found.' });

  const points = parseInt(String(await getOption(`gr8_points_follow_${platform}`, 0)), 10) || 0;
  if (points === 0) error({ message: 'Invalid or zero point value for this platform.' });

  const metaKey = `gr8_followed_${platform}`;
  if (!empty(metaGet(user.meta, metaKey, ''))) error({ message: 'You have already earned points for this action.' });
  await setUserMeta(user.id, { [metaKey]: '1' });

  await rewards.addPointsHistory(user.id, `Follow ${data.platform}`, points, `Follow ${data.platform}`);

  const label = ucwords(platform.replace(/[_-]/g, ' ').toLowerCase());
  success({ message: `You've earned ${points} points for following on ${label.charAt(0).toUpperCase()}${label.slice(1)}!` });
}

module.exports = [
  { path: '/social-follow/', methods: ['POST'], handler: AddSocialFollowPoints },
];
