// forget-password-initiate-api.php — POST /forget-password-initiate/ { email }
// E-mails a reset link: FRONTEND_APP_URL/account/resetpassword?token=<encrypt_decrypt(email)>&key=<reset key>
// (WordPress' get_password_reset_key is replaced by a hashed key + time in user meta, see lib/account.js)
const { sendRaw } = require('../../../services/email/mailer');
const { success, error } = require('../lib/respond');
const { encryptDecrypt } = require('../lib/crypto');
const { getUserBy, setUserMeta } = require('../lib/users');
const { FRONTEND_APP_URL, SITE_APP_URL } = require('../lib/wp');
const { phpTrimVal, isset, emailTemplate, createPasswordResetKey } = require('../lib/account');

async function forgetPasswordRequestInitiate(req, data) {
  const returnError = { message: 'Missing Parameter' };
  if (isset(data, 'email')) {
    const email = String(phpTrimVal(data.email));
    const user = await getUserBy('email', email);
    if (user) {
      const key = await createPasswordResetKey(user);
      let message = emailTemplate('forgot_pass');
      const uid = encryptDecrypt(user.email, 'encrypt');
      const url = `${FRONTEND_APP_URL}account/resetpassword?token=${uid}&key=${key}`;
      message = message.split('[forgotpass_link]').join(url).split('[site_link]').join(FRONTEND_APP_URL).split('[site_wp_link]').join(SITE_APP_URL);
      try {
        await sendRaw(user.email, 'Gr8Health Password Reset', message, { userId: user.id });
      } catch (e) {
        error({ message: 'Something went wrong' });
      }
      await setUserMeta(user.id, { request_time: String(Math.floor(Date.now() / 1000)) });
      success({ message: 'We have sent you an e-mail containing your password reset link. Follow the link to reset your password' });
    }
    returnError.message = 'This Email-id doesn&#39;t exists.';
  }
  error(returnError);
}

module.exports = [
  { path: '/forget-password-initiate/', methods: ['POST'], handler: forgetPasswordRequestInitiate },
];
