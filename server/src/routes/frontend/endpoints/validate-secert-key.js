// validate-secert-key-api.php — POST /validate-secert-key/ { token, key }: checks a password-reset link
// (token = encrypt_decrypt(email), key = reset key from forget-password-initiate; link valid 30 minutes)
const { success, error } = require('../lib/respond');
const { encryptDecrypt } = require('../lib/crypto');
const { getUserBy } = require('../lib/users');
const { metaGet } = require('../lib/meta');
const { phpTrimVal, isset, checkPasswordResetKey } = require('../lib/account');
const { isNumeric } = require('../lib/cart');

const INVALID = 'Your password reset link appears to be invalid. Please try again.';

async function validteForgetPasswordSecertKey(req, data) {
  const returnError = { message: 'Missing Parameter' };
  const token = String(phpTrimVal(data.token));
  const key = String(phpTrimVal(data.key));
  if (isset(data, 'key') && isset(data, 'token')) {
    const email = encryptDecrypt(token, 'decrypt');
    const user = email ? await getUserBy('email', email) : null;
    if (!user) error({ message: INVALID });

    const check = checkPasswordResetKey(user, key);
    const requestTime = metaGet(user.meta, 'request_time', '');
    const minutes = isNumeric(String(requestTime)) ? (Date.now() / 1000 - Number(requestTime)) / 60 : Infinity;
    if (minutes < 30) {
      if (check !== 'ok') error({ message: INVALID });
      success([true]);
    }
    error({ message: 'Your password reset link Link is expired. Please try again.' });
  }
  error(returnError);
}

module.exports = [
  { path: '/validate-secert-key/', methods: ['POST'], handler: validteForgetPasswordSecertKey },
];
