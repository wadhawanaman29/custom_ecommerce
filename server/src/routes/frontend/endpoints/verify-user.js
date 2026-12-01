// verify-user.php — POST /verify-user/ { ac, key } (public): activates the account from the e-mail link
const { success, error } = require('../lib/respond');
const { encryptDecrypt } = require('../lib/crypto');
const { getUserBy, setUserMeta } = require('../lib/users');
const { metaGet } = require('../lib/meta');
const { phpTrimVal, isset } = require('../lib/account');
const { looseEq } = require('../lib/cart');

async function verifyUser(req, data) {
  if (!(isset(data, 'ac') && isset(data, 'key'))) {
    error({ message: 'This link has already been used or expired.' });
  }
  const actcode = String(phpTrimVal(data.ac));
  const key = String(phpTrimVal(data.key));
  if (actcode !== '' && key !== '') {
    const getEmail = encryptDecrypt(key, 'decrypt');
    const user = getEmail ? await getUserBy('email', getEmail) : null;
    if (!user) error({ message: 'Your verify link is wrong. Please check email and verify user again.' });

    const activationCode = metaGet(user.meta, 'activation_code', '');
    const status = metaGet(user.meta, 'account_activated', '');
    if (looseEq(status, 1)) {
      error({ alreadyActive: true, message: 'Your Account is already Verified.' });
    }
    if (looseEq(activationCode, actcode)) {
      await setUserMeta(user.id, { account_activated: '1' });
      success({ ID: user.id, message: 'Your Account has been successfully Verified.' });
    }
    error({ message: 'Your activation code is wrong. Please check email and verify user again. ' });
  }
  error(); // $returnError is undefined at this point in the PHP → {"success":false}
}

module.exports = [
  { path: '/verify-user/', methods: ['POST'], handler: verifyUser, auth: false },
];
