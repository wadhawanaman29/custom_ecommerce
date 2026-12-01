// change-user-password-api.php — POST /change-user-password/ { token, old_password, new_password }
const { verifyPassword } = require('../../../lib/password');
const { success, error } = require('../lib/respond');
const { validateSessionToken, decodeToken, getUserBy } = require('../lib/users');
const { phpTrimVal, isset, setPassword } = require('../lib/account');

async function changeUserPassword(req, data) {
  const returnError = { message: 'Missing Parameter' };
  if (isset(data, 'token') && isset(data, 'old_password') && isset(data, 'new_password')) {
    const token = String(phpTrimVal(data.token));
    const oldPassword = String(phpTrimVal(data.old_password));
    const newPassword = String(phpTrimVal(data.new_password));
    if (token !== '') {
      if ((await validateSessionToken(token)) === false) error({ message: 'Invalid User Token.' });
      const tokenData = decodeToken(token) || {};
      const user = await getUserBy('id', tokenData.id);
      if (user) {
        if (await verifyPassword(oldPassword, user.passwordHash)) {
          await setPassword(user.id, newPassword);
          success({ message: 'Password has been changed successfully.' });
        }
        returnError.message = 'Incorrect Old Password';
      } else {
        returnError.message = 'Invalid UserID';
      }
    } else {
      returnError.message = 'Invalid DataType of UserID';
    }
  }
  error(returnError);
}

module.exports = [
  { path: '/change-user-password/', methods: ['POST'], handler: changeUserPassword },
];
