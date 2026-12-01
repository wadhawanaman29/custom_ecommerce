// update-user-profile-api.php — POST /update-user-profile/ { token, first_name, last_name }
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const { validateSessionToken, decodeToken } = require('../lib/users');
const rewards = require('../lib/rewards');
const { phpTrimVal, isset } = require('../lib/account');

async function updateUserProfile(req, data) {
  const returnError = { message: 'Missing Parameter' };
  if (isset(data, 'token') && isset(data, 'first_name') && isset(data, 'last_name')) {
    const fname = String(phpTrimVal(data.first_name));
    const lname = String(phpTrimVal(data.last_name));
    const token = String(phpTrimVal(data.token));
    if ((await validateSessionToken(token)) === false) error({ message: 'Invalid User Token.' });
    if (token !== '') {
      const info = decodeToken(token) || {};
      const user = await prisma.user.findUnique({ where: { id: parseInt(info.id, 10) || 0 } });
      if (!user) error({ message: 'Invalid User' });
      // wp_update_user (+ profile_update hook: gr8_ensure_referral_code)
      await prisma.user.update({ where: { id: user.id }, data: { firstName: fname, lastName: lname } });
      await rewards.ensureReferralCode(user.id);
      success({ message: 'Your profile has been update successfully' });
    }
    error({ message: 'Your token Is invalid. Please try again after login again.' });
  }
  error(returnError);
}

module.exports = [
  { path: '/update-user-profile/', methods: ['POST'], handler: updateUserProfile },
];
