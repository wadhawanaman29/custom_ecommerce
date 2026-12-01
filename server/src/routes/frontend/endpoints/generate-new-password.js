// generate-new-password-api.php — POST /generate-new-password/ { token, new_password }
// token = encrypt_decrypt(email) from the reset link. Like the PHP endpoint, the reset key itself is
// not re-checked here (the storefront validates it first with /validate-secert-key/).
const { success, error } = require('../lib/respond');
const { encryptDecrypt } = require('../lib/crypto');
const { getUserBy, setUserMeta } = require('../lib/users');
const { phpTrimVal, isset, setPassword } = require('../lib/account');

async function changeForgetUserPassword(req, data) {
  const returnError = { message: 'Missing Parameter' };
  if (isset(data, 'token') && isset(data, 'new_password')) {
    const token = String(phpTrimVal(data.token));
    const newPassword = String(phpTrimVal(data.new_password));
    const email = encryptDecrypt(token, 'decrypt');
    const user = email ? await getUserBy('email', email) : null;
    if (user) {
      await setPassword(user.id, newPassword);
      await setUserMeta(user.id, { account_activated: '1' });
      success({ message: 'Password has been changes successfully.' });
    }
    returnError.message = 'Invalid User';
  }
  error(returnError);
}

module.exports = [
  { path: '/generate-new-password/', methods: ['POST'], handler: changeForgetUserPassword },
];
