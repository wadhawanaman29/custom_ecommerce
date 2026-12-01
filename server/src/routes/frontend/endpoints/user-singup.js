// user-singup-api.php — POST /user-singup/ { first_name, last_name, email, password, referral_code? }
// Creates a customer (not activated), e-mails the activation link, awards signup/referral points.
const crypto = require('crypto');
const prisma = require('../../../db');
const { hashPassword } = require('../../../lib/password');
const { sendRaw } = require('../../../services/email/mailer');
const { success, error } = require('../lib/respond');
const { encryptDecrypt } = require('../lib/crypto');
const { getUserBy } = require('../lib/users');
const { metaGet, metaSetMany } = require('../lib/meta');
const { FRONTEND_APP_URL, getOption } = require('../lib/wp');
const rewards = require('../lib/rewards');
const {
  phpTrimVal, isset, empty, sanitizeTextField, sanitizeUser, sanitizeTitle, uniqueNicename, emailTemplate, ADDRESS_FIELDS,
} = require('../lib/account');

// sendActivationMail($userId, $code)
async function sendActivationMail(user, code) {
  let message = emailTemplate('email_verify');
  const key = encryptDecrypt(user.email, 'encrypt');
  const activationUrl = `${FRONTEND_APP_URL}account/verify?ac=${code}&key=${key}`;
  message = message.split('[verify_link]').join(activationUrl);
  await sendRaw(user.email, '[Gr8health] Verify Your Account', message, { userId: user.id });
}

// wp_insert_user() validation of the login (sanitize_user strict) — returns [login, errorMessage]
async function checkLogin(raw) {
  const login = sanitizeUser(raw);
  if (!login) return [login, 'Cannot create a user with an empty login name.'];
  if ([...login].length > 60) return [login, 'Username may not be longer than 60 characters.'];
  if (await prisma.user.findFirst({ where: { login }, select: { id: true } })) return [login, 'Sorry, that username already exists!'];
  return [login, null];
}

// Referrer by referral_code (meta_value match is case-insensitive in MySQL)
async function referrerByCode(code) {
  const c = String(code).toLowerCase();
  if (!c) return null;
  const rows = await prisma.$queryRawUnsafe(
    'SELECT id, meta FROM `User` WHERE LOWER(meta) LIKE ? ORDER BY id',
    `%"referral_code","value":"${c.replace(/[\\%_"]/g, (x) => `\\${x}`)}"%`,
  );
  for (const r of rows) {
    const meta = typeof r.meta === 'string' ? JSON.parse(r.meta) : r.meta;
    const v = metaGet(meta, 'referral_code', '');
    if (String(v).toLowerCase() === c) return Number(r.id);
  }
  return null;
}

async function userSingup(req, data) {
  const res = req.res;
  if (res && !res.headersSent) {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Expose-Headers', 'Content-Length, X-JSON');
    res.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
    res.set('Access-Control-Allow-Headers', '*');
  }
  const returnError = { message: 'Missing Parameter' };
  if (!(isset(data, 'first_name') && isset(data, 'password') && isset(data, 'email'))) success(returnError);

  const email = String(phpTrimVal(data.email));
  const firstName = String(phpTrimVal(data.first_name));
  const lastName = String(phpTrimVal(data.last_name));

  if (await getUserBy('email', email)) {
    returnError.message = 'This email address is already';
    error(returnError);
  }

  const [login, loginError] = await checkLogin(email);
  if (loginError) {
    returnError.message = loginError;
    error(returnError);
  }

  const code = crypto.createHash('md5').update(String(Math.floor(Date.now() / 1000))).digest('hex');
  const emptyAddr = (withEmail) => Object.fromEntries(ADDRESS_FIELDS.filter((f) => withEmail || f !== 'email').map((f) => [f, '']));
  const created = await prisma.user.create({
    data: {
      login,
      email: email.toLowerCase(),
      passwordHash: await hashPassword(String(data.password)),
      displayName: login,
      nicename: await uniqueNicename(sanitizeTitle(login)),
      firstName,
      lastName,
      role: 'customer',
      billing: emptyAddr(true),
      shipping: emptyAddr(false),
      meta: [],
    },
  });
  const userId = created.id;
  await rewards.ensureReferralCode(userId); // user_register / profile_update hooks

  const u = await prisma.user.findUnique({ where: { id: userId }, select: { meta: true } });
  await prisma.user.update({
    where: { id: userId },
    data: { meta: metaSetMany(u.meta, { account_activated: '0', user_account_status: '0', activation_code: code }) },
  });

  const returnUser = {
    ID: userId,
    message: 'Your Account has been created successfully. please verify it by clicking the activation link that has been send to your email.',
  };
  try {
    await sendActivationMail(created, code);
  } catch (e) {
    console.error('[user-singup] activation mail failed:', e.message);
  }

  const signupPoints = parseInt(await getOption('gr8_points_signup', 0), 10) || 0;
  if (signupPoints > 0) await rewards.addPointsHistory(userId, 'signup', signupPoints, 'Signup Bonus', true);

  if (!empty(data.referral_code)) {
    const refCode = sanitizeTextField(data.referral_code);
    const referrerId = await referrerByCode(refCode);
    if (referrerId && referrerId !== userId) {
      const ru = await prisma.user.findUnique({ where: { id: userId }, select: { meta: true } });
      await prisma.user.update({ where: { id: userId }, data: { meta: metaSetMany(ru.meta, { referred_by: String(referrerId) }) } });

      const ref = await prisma.user.findUnique({ where: { id: referrerId }, select: { meta: true } });
      let history = metaGet(ref.meta, 'referral_history', '');
      if (!Array.isArray(history)) history = [];
      history = [...history, userId].filter((v, i, a) => a.findIndex((x) => String(x) === String(v)) === i);
      await prisma.user.update({ where: { id: referrerId }, data: { meta: metaSetMany(ref.meta, { referral_history: history }) } });

      const referralPoints = parseInt(await getOption('gr8_points_referral', 0), 10) || 0;
      if (referralPoints > 0) {
        await rewards.addPointsHistory(referrerId, 'referral', referralPoints, `Referred user #${userId}`, false);
        const pu = await prisma.user.findUnique({ where: { id: userId }, select: { meta: true } });
        await prisma.user.update({ where: { id: userId }, data: { meta: metaSetMany(pu.meta, { referral_first_order_pending: String(referrerId) }) } });
      }
    }
  }

  success(returnUser);
}

module.exports = [
  { path: '/user-singup/', methods: ['POST'], handler: userSingup },
];
