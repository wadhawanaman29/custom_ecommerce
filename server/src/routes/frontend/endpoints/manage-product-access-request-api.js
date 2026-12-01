// manage-product-access-request-api.php — POST /manage-product-access-request/
// { recommendedByPractitioner, usedUnderGuidance, useResponsibly, acknowledgePolicy, _auht_token, email, productId, ipAddress }
// Logs the acknowledgement, grants "access_level_1" for 60 days and returns a fresh session token.
const { success, error } = require('../lib/respond');
const { validateSessionToken, decodeToken, getUserBy, userAccessLevel, setUserMeta } = require('../lib/users');
const { tokenEncrypt } = require('../lib/crypto');
const { practitionerLogInsert } = require('../lib/practitioner');

const isset = (v) => v !== undefined && v !== null;
// filter_var($v, FILTER_VALIDATE_BOOLEAN)
const boolVal = (v) => v === true || (typeof v !== 'object' && ['1', 'true', 'on', 'yes'].includes(String(v ?? '').trim().toLowerCase()));
const ymdUtc = (d) => d.toISOString().slice(0, 10); // PHP date() runs in UTC under WordPress

async function manageProductAccessRequest(req, data) {
  const returnError = { message: 'Please fill all required fields.', accessGranted: false };
  if (isset(data.recommendedByPractitioner) && isset(data.usedUnderGuidance) && isset(data.useResponsibly) && isset(data.acknowledgePolicy) && isset(data._auht_token)) {
    const authToken = String(data._auht_token).trim();
    await practitionerLogInsert(data);
    if (boolVal(data.recommendedByPractitioner) && boolVal(data.usedUnderGuidance) && boolVal(data.useResponsibly) && boolVal(data.acknowledgePolicy) && authToken !== '' && authToken !== '0') {
      if ((await validateSessionToken(authToken)) === false) {
        returnError.message = 'Invalid User Token.';
        error(returnError);
      }
      const info = decodeToken(authToken);
      const currentUser = await getUserBy('id', info.id);
      if (!currentUser) {
        returnError.message = 'Something went wrong. Please try again';
        error(returnError);
      }
      const current = await userAccessLevel(currentUser);
      let levels;
      if (!current || (Array.isArray(current) && !current.length)) {
        levels = ['access_level_1'];
      } else {
        levels = Array.isArray(current) ? [...current] : [current];
        const i = levels.indexOf('default');
        if (i !== -1) levels.splice(i, 1);
        if (!levels.includes('access_level_1')) levels.push('access_level_1');
      }
      const pairs = { 'acf:user_access_level': levels };
      if (levels.includes('access_level_1')) {
        const now = new Date();
        pairs.access_level_1_start = ymdUtc(now);
        pairs.access_level_1_exp = ymdUtc(new Date(now.getTime() + 60 * 86400000));
      }
      await setUserMeta(currentUser.id, pairs);

      const fresh = await getUserBy('id', currentUser.id);
      let level = await userAccessLevel(fresh);
      if (!level || (Array.isArray(level) && !level.length)) level = ['default'];
      const returnUser = { id: currentUser.id, email: currentUser.email, name: currentUser.login, user_access_level: level };
      const token = JSON.parse(tokenEncrypt(returnUser)); // json_decode(cryptoJsAesEncryptDecryptPhp__(…))
      await setUserMeta(currentUser.id, { __user_session_token: token });
      success({ message: 'updated', accessGranted: true, token });
    }
  }
  error(returnError);
}

module.exports = [
  { path: '/manage-product-access-request/', methods: ['POST'], handler: manageProductAccessRequest },
];
