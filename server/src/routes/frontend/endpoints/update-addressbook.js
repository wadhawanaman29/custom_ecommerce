// update-addressbook.php — POST /update-addressbook/ { token, billing_*, shipping_*, dob, gender, questionnaire fields }
// Saves the WooCommerce addresses + ACF profile fields, then awards the profile-completion points.
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const { validateSessionToken, decodeToken } = require('../lib/users');
const { metaSetMany } = require('../lib/meta');
const rewards = require('../lib/rewards');
const { getOption } = require('../lib/wp');
const { phpTrimVal, isset, empty } = require('../lib/account');

const BILLING = ['first_name', 'last_name', 'company', 'address_1', 'address_2', 'city', 'postcode', 'state', 'country', 'phone'];
const SHIPPING = ['first_name', 'last_name', 'address_1', 'address_2', 'city', 'postcode', 'state', 'country', 'phone'];

const str = (v) => String(phpTrimVal(v));
// is_array($v) ? $v : explode(',', trim($v))
const listParam = (v) => (Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.values(v) : str(v).split(',')));

// DateTime::createFromFormat('Y-m-d', $dob)->format('Ymd') (out-of-range parts overflow like PHP)
function acfDob(dob) {
  const m = String(dob).match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

async function updateAddressBook(req, data) {
  const returnError = { message: 'Missing Parameter' };
  if (!(isset(data, 'token') && isset(data, 'billing_first_name') && isset(data, 'billing_last_name'))) error(returnError);

  const token = str(data.token);
  if ((await validateSessionToken(token)) === false) error({ message: 'Invalid User Token.' });

  const dob = str(data.dob);
  const gender = str(data.gender);
  const dietary = listParam(data.dietary_preferences);
  const goals = listParam(data.primary_health_goals);
  const personalisation = listParam(data.personalisation_preference);
  const singles = {
    current_lifestyle_focus: str(data.current_lifestyle_focus),
    weight_and_body_goals: str(data.weight_and_body_goals),
    naturopathic_support: str(data.naturopathic_support),
    consult_with_naturopath: str(data.consult_with_naturopath),
  };

  if (token === '') error({ message: 'Your token Is invalid. Please try again after login again.' });
  const info = decodeToken(token) || {};
  const user = await prisma.user.findUnique({ where: { id: parseInt(info.id, 10) || 0 } });
  if (!user) error({ message: 'Invalid User' });

  const billing = { ...(user.billing && typeof user.billing === 'object' ? user.billing : {}) };
  for (const f of BILLING) billing[f] = str(data[`billing_${f}`]);
  const shipping = { ...(user.shipping && typeof user.shipping === 'object' ? user.shipping : {}) };
  for (const f of SHIPPING) shipping[f] = str(data[`shipping_${f}`]);

  // ACF update_field(..., 'user_<id>') values
  const acfPairs = {};
  if (!empty(dob)) {
    const v = acfDob(dob);
    if (v) acfPairs['acf:dob'] = v;
  }
  if (!empty(gender)) acfPairs['acf:gender'] = gender;
  if (!empty(dietary)) acfPairs['acf:dietary_preferences'] = Object.values(dietary);
  if (!empty(goals)) acfPairs['acf:primary_health_goals'] = Object.values(goals);
  for (const [k, v] of Object.entries(singles)) if (!empty(v)) acfPairs[`acf:${k}`] = v;
  if (!empty(personalisation)) acfPairs['acf:personalisation_preference'] = Object.values(personalisation);

  await prisma.user.update({ where: { id: user.id }, data: { billing, shipping, meta: metaSetMany(user.meta, acfPairs) } });

  if (await rewards.isProfileComplete(user.id)) {
    const points = parseInt(await getOption('gr8_points_profile_complete', 0), 10) || 0;
    if (points > 0) await rewards.addPointsHistory(user.id, 'profile complete', points, 'Profile Completion Bonus', true);
  }
  success({ message: 'Address Book has been update successfully' });
}

module.exports = [
  { path: '/update-addressbook/', methods: ['POST'], handler: updateAddressBook },
];
