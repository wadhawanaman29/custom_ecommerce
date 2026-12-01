// Helpers shared by the account / auth endpoints (user-login, user-singup, verify-user, password
// reset, user-info, profile/address updates).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { serialize } = require('php-serialize');
const prisma = require('../../../db');
const { hashPassword } = require('../../../lib/password');
const acf = require('./acf');
const { metaGet, metaHas, metaSetMany } = require('./meta');
const { isNumeric } = require('./cart');

// renderEmailTemplate($filename, 'html')
function emailTemplate(name) {
  return fs.readFileSync(path.join(__dirname, '..', 'email-templates', `${name}.html`), 'utf8');
}

// PHP trim() of a request value (null/undefined → '', true → '1', false → '')
function phpTrimVal(v) {
  if (v === null || v === undefined || v === false) return '';
  if (v === true) return '1';
  if (typeof v === 'object') return v; // arrays: PHP would raise a TypeError; keep as-is
  return String(v).replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
}
// isset($data['x'])
const isset = (data, k) => data && data[k] !== undefined && data[k] !== null;
// PHP empty()
const empty = (v) => v === undefined || v === null || v === '' || v === '0' || v === 0 || v === false || (Array.isArray(v) && v.length === 0)
  || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);
// PHP truthiness of a string / scalar
const truthy = (v) => !empty(v);
// PHP 8: $value == 0
function looseEqZero(v) {
  if (v === null || v === undefined || v === false) return true;
  if (typeof v === 'number') return v === 0;
  if (typeof v === 'string') return isNumeric(v) ? Number(v) === 0 : false;
  return false;
}

// sanitize_text_field()
function sanitizeTextField(s) {
  let t = String(s ?? '');
  t = t.replace(/<[^>]*>/g, '');
  t = t.replace(/[\r\n\t ]+/g, ' ');
  t = t.replace(/%[a-f0-9]{2}/gi, '');
  return t.trim();
}

// sanitize_user($username, true)
function sanitizeUser(login) {
  let u = String(login ?? '').replace(/<[^>]*>/g, '');
  u = u.normalize('NFD').replace(/[̀-ͯ]/g, ''); // remove_accents
  u = u.replace(/%([a-fA-F0-9][a-fA-F0-9])/g, '').replace(/&.+?;/g, '');
  u = u.replace(/[^a-z0-9 _.\-@]/gi, '');
  return u.trim().replace(/\s+/g, ' ');
}
// sanitize_title() for nicenames
function sanitizeTitle(s) {
  return String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/<[^>]*>/g, '').replace(/&.+?;/g, '').replace(/\./g, '-')
    .replace(/[^%a-z0-9 _-]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}
async function uniqueNicename(base) {
  const nice = base.slice(0, 50) || 'user';
  let candidate = nice;
  for (let i = 2; await prisma.user.findFirst({ where: { nicename: candidate }, select: { id: true } }); i++) candidate = `${nice.slice(0, 49 - String(i).length)}-${i}`;
  return candidate;
}

// wp_set_password(): new hash, clears the password reset key
async function setPassword(userId, password) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { meta: true } });
  await prisma.user.update({
    where: { id: userId },
    data: { passwordHash: await hashPassword(String(password)), meta: metaSetMany(u ? u.meta : [], { _password_reset_key: null }) },
  });
}

// get_password_reset_key() / check_password_reset_key() replacement: a 20-char key, stored as
// "<unix time>:<sha256(key)>" in user meta _password_reset_key; valid for 1 day (WP default).
const RESET_EXPIRATION = 24 * 3600;
async function createPasswordResetKey(user) {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const key = Array.from(crypto.randomBytes(20), (b) => chars[b % chars.length]).join('');
  const hash = crypto.createHash('sha256').update(key).digest('hex');
  const u = await prisma.user.findUnique({ where: { id: user.id }, select: { meta: true } });
  await prisma.user.update({ where: { id: user.id }, data: { meta: metaSetMany(u.meta, { _password_reset_key: `${Math.floor(Date.now() / 1000)}:${hash}` }) } });
  return key;
}
// → 'ok' | 'invalid_key' | 'expired_key'
function checkPasswordResetKey(user, key) {
  const k = String(key ?? '').replace(/[^a-z0-9]/gi, '');
  if (!k) return 'invalid_key';
  const stored = String(metaGet(user.meta, '_password_reset_key', '') || '');
  const m = stored.match(/^(\d+):([a-f0-9]{64})$/);
  if (!m) return 'invalid_key';
  const hash = crypto.createHash('sha256').update(k).digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(m[2]))) return 'invalid_key';
  if (Math.floor(Date.now() / 1000) > Number(m[1]) + RESET_EXPIRATION) return 'expired_key';
  return 'ok';
}

// get_user_meta($id, $key, true) where ACF fields are stored as "acf:<key>"
function rawUserMeta(user, key, fallback = '') {
  if (metaHas(user.meta, key)) return metaGet(user.meta, key);
  return metaGet(user.meta, `acf:${key}`, fallback);
}

// A meta value as get_user_meta($id) (no key) returns it: the raw DB string (arrays serialized)
function rawMetaString(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? '1' : '';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'object') {
    try { return serialize(v); } catch { return ''; }
  }
  return String(v);
}

const ADDRESS_FIELDS = ['first_name', 'last_name', 'company', 'address_1', 'address_2', 'city', 'postcode', 'country', 'state', 'email', 'phone'];

// array_map(fn($a) => $a[0], get_user_meta($id)) — rebuilt from the User row: core WP keys first
// (in WordPress' insertion order), WooCommerce addresses, then the stored meta list. ACF values
// appear under their field name plus the "_<name>" field-key reference, like in wp_usermeta.
async function userMetaMap(u) {
  const out = {};
  const capsRole = u.role || 'customer';
  out.nickname = u.login;
  out.first_name = u.firstName || '';
  out.last_name = u.lastName || '';
  out.description = u.description || '';
  out.rich_editing = 'true';
  out.syntax_highlighting = 'true';
  out.comment_shortcuts = 'false';
  out.admin_color = 'fresh';
  out.use_ssl = '0';
  out.show_admin_bar_front = 'true';
  out.locale = '';
  out.wp_capabilities = serialize({ [capsRole]: true });
  out.wp_user_level = capsRole === 'administrator' ? '10' : '0';
  const billing = u.billing && typeof u.billing === 'object' ? u.billing : {};
  const shipping = u.shipping && typeof u.shipping === 'object' ? u.shipping : {};
  for (const f of ADDRESS_FIELDS) if (billing[f] !== undefined) out[`billing_${f}`] = String(billing[f] ?? '');
  for (const f of ADDRESS_FIELDS) if (f !== 'email' && shipping[f] !== undefined) out[`shipping_${f}`] = String(shipping[f] ?? '');
  if (u.isPayingCustomer) out.paying_customer = '1';
  for (const m of Array.isArray(u.meta) ? u.meta : []) {
    if (!m || !m.key) continue;
    if (m.key.startsWith('acf:')) {
      const name = m.key.slice(4);
      out[name] = rawMetaString(m.value);
      const def = await acf.fieldDef(name, acf.user(u));
      if (def && def.key) out[`_${name}`] = def.key;
    } else if (m.key !== '_password_reset_key') {
      out[m.key] = rawMetaString(m.value);
    }
  }
  return out;
}

module.exports = {
  emailTemplate, phpTrimVal, isset, empty, truthy, looseEqZero, sanitizeTextField, sanitizeUser, sanitizeTitle, uniqueNicename,
  setPassword, createPasswordResetKey, checkPasswordResetKey, rawUserMeta, rawMetaString, userMetaMap, ADDRESS_FIELDS,
};
