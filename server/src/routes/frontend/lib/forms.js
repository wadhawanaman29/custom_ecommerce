// Gravity Forms + Klaviyo add-on, as used by the storefront endpoints (contact, subscribe, e-book
// download, practitioner). The PHP endpoints POSTed to the live site's own Gravity Forms REST API
// (/wp-json/gf/v2/forms/<id>/submissions); here the submission is handled locally:
//   validate like Gravity Forms → store a FormEntry → send the form's notifications (wp_mail) →
//   run the form's Klaviyo feed (no-op unless KLAVIYO_PRIVATE_API_KEY is set).
// Form definitions / notifications / feeds below are copied from the production dump
// (wp_gf_form_meta.display_meta / .notifications, wp_gf_addon_feed).
const https = require('https');
const prisma = require('../../../db');
const { sendRaw } = require('../../../services/email/mailer');
const { getOption, SITE_APP_URL } = require('./wp');

const FORMS = {
  1: {
    title: 'Contact Form',
    fields: [
      { id: 2, type: 'text', label: 'Name', isRequired: true },
      { id: 4, type: 'email', label: 'Email', isRequired: true },
      { id: 3, type: 'phone', label: 'Phone', isRequired: false, phoneFormat: 'standard' },
      { id: 5, type: 'textarea', label: 'Comment', isRequired: true },
    ],
    notifications: [{ isActive: true, to: 'teamsupport@gr8health.com.au', subject: 'New submission from {form_title}', message: '{all_fields}' }],
    klaviyo: null,
  },
  2: {
    title: 'Subscribe Form',
    fields: [{ id: 1, type: 'email', label: 'Email', isRequired: false }],
    notifications: [{ isActive: false, to: '{admin_email}', subject: 'New submission from {form_title}', message: '{all_fields}' }],
    klaviyo: { listId: 'V5fJKS', email: '1', firstName: '' },
  },
  4: {
    title: 'Book Download',
    fields: [
      { id: 1, type: 'email', label: 'Email', isRequired: false },
      { id: 2, type: 'name', label: 'Name', isRequired: false, inputs: [{ id: '2.3', label: 'First' }] },
    ],
    notifications: [{ isActive: true, to: '{admin_email}', subject: 'New submission from {form_title}', message: '{all_fields}' }],
    klaviyo: { listId: 'V5fJKS', email: '1', firstName: '2.3' },
  },
  5: {
    title: 'Practitioner',
    fields: [{ id: 1, type: 'email', label: 'Email', isRequired: false }],
    notifications: [{ isActive: true, to: '{admin_email}', subject: 'New submission from {form_title}', message: '{all_fields}' }],
    klaviyo: { listId: 'SREqr8', email: '1', firstName: '' },
  },
};

const PHONE_RE = /^\D?(\d{3})\D?\D?(\d{3})\D?(\d{4})$/;
// GFCommon::is_valid_email (FILTER_VALIDATE_EMAIL, close enough)
const isValidEmail = (s) => /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/.test(s) && !/\.\./.test(s);
const str = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? '' : String(v).trim());
const inputKey = (id) => `input_${String(id).replace('.', '_')}`;

// Validates and normalises the posted { input_N: value } values. Returns { valid, values: { "<id>": value } }.
function validate(form, posted) {
  const values = {};
  let valid = true;
  for (const f of form.fields) {
    if (f.inputs) {
      for (const inp of f.inputs) values[inp.id] = str(posted[inputKey(inp.id)]);
      if (f.isRequired && f.inputs.every((inp) => values[inp.id] === '')) valid = false;
      continue;
    }
    let v = str(posted[inputKey(f.id)]);
    if (f.isRequired && v === '') valid = false;
    if (v !== '' && f.type === 'email' && !isValidEmail(v)) valid = false;
    if (v !== '' && f.type === 'phone' && f.phoneFormat === 'standard') {
      const m = v.match(PHONE_RE);
      if (!m) valid = false;
      else v = `(${m[1]}) ${m[2]}-${m[3]}`;
    }
    values[String(f.id)] = v;
  }
  // "At least one field must be filled out"
  if (Object.values(values).every((v) => v === '')) valid = false;
  return { valid, values };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');

// {all_fields} merge tag (HTML format, empty fields skipped)
function allFields(form, values) {
  let rows = '';
  for (const f of form.fields) {
    let v;
    if (f.inputs) v = f.inputs.map((inp) => values[inp.id]).filter(Boolean).join(' ');
    else v = values[String(f.id)] || '';
    if (v === '') continue;
    let html = esc(v);
    if (f.type === 'email') html = `<a href='mailto:${esc(v)}'>${esc(v)}</a>`;
    if (f.type === 'textarea') html = html.replace(/\r\n|\n|\r/g, '<br />');
    rows += `<tr bgcolor="#EAF2FA"><td colspan="2"><font style="font-family: sans-serif; font-size:12px;"><strong>${esc(f.label)}</strong></font></td></tr>`
      + `<tr bgcolor="#FFFFFF"><td width="20">&nbsp;</td><td><font style="font-family: sans-serif; font-size:12px;">${html}</font></td></tr>`;
  }
  return `<table width="99%" border="0" cellpadding="1" cellspacing="0" bgcolor="#EAEAEA"><tr><td><table width="100%" border="0" cellpadding="5" cellspacing="0" bgcolor="#FFFFFF">${rows}</table></td></tr></table>`;
}

// Notifications edited in the dashboard (Forms → Settings) are saved in the "form_notifications"
// option as { "<formId>": [{ isActive, to, subject }] }; without one the old site's settings above apply.
// The message is always {all_fields}.
async function formNotifications(formId) {
  const form = FORMS[formId];
  const saved = (await getOption('form_notifications', {})) || {};
  const list = Array.isArray(saved[formId]) ? saved[formId] : (form ? form.notifications : []);
  return list.map((n) => ({ isActive: !!n.isActive, to: String(n.to || ''), subject: String(n.subject || ''), message: '{all_fields}' }));
}

async function sendNotifications(formId, form, values) {
  const adminEmail = String((await getOption('admin_email', '')) || '');
  for (const n of await formNotifications(formId)) {
    if (!n.isActive) continue;
    const to = n.to.replace('{admin_email}', adminEmail);
    if (!to) continue;
    const subject = n.subject.replace('{form_title}', form.title);
    const message = n.message.replace('{all_fields}', allFields(form, values));
    await sendRaw(to, subject, message);
  }
}

// ── Klaviyo add-on (gf-klaviyo-add-on process_feed) ──
const KLAVIYO_KEY = () => process.env.KLAVIYO_PRIVATE_API_KEY || '';

function klaviyoRequest(url, method, body) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const data = body ? JSON.stringify(body) : null;
    const req = https.request(u, {
      method,
      headers: {
        Authorization: `Klaviyo-API-Key ${KLAVIYO_KEY()}`, accept: 'application/json', 'content-type': 'application/json', revision: '2024-07-15',
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
      },
      timeout: 30000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null')); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => req.destroy());
    if (data) req.write(data);
    req.end();
  });
}

async function klaviyoFeed(listId, email, firstName = '') {
  if (!KLAVIYO_KEY() || !email) return;
  const found = await klaviyoRequest(`https://a.klaviyo.com/api/profiles/?filter=${encodeURIComponent(`equals(email,'${email}')`)}`, 'GET');
  if (!found || (found.errors && found.errors.length)) return;
  let profileId;
  const attrs = { first_name: firstName, last_name: null };
  if (found.data && found.data.length) {
    profileId = found.data[0].id;
    await klaviyoRequest(`https://a.klaviyo.com/api/profiles/${profileId}`, 'PATCH', { data: { type: 'profile', id: profileId, attributes: attrs } });
  } else {
    const created = await klaviyoRequest('https://a.klaviyo.com/api/profiles/', 'POST', { data: { type: 'profile', attributes: { email, ...attrs } } });
    if (!created || (created.errors && created.errors.length) || !created.data) return;
    profileId = created.data.id;
  }
  if (!listId) return;
  await klaviyoRequest(`https://a.klaviyo.com/api/lists/${listId}/relationships/profiles/`, 'POST', { data: [{ type: 'profile', id: profileId }] });
  await klaviyoRequest('https://a.klaviyo.com/api/profile-subscription-bulk-create-jobs/', 'POST', {
    data: {
      type: 'profile-subscription-bulk-create-job',
      attributes: {
        custom_source: 'Marketing Event',
        profiles: { data: [{ type: 'profile', id: profileId, attributes: { email, subscriptions: { email: { marketing: { consent: 'SUBSCRIBED' } } } } }] },
      },
      relationships: { list: { data: { type: 'list', id: listId } } },
    },
  });
}

// POST /gf/v2/forms/<id>/submissions equivalent. posted = { input_1: ..., input_2_3: ... }.
// Returns { is_valid, entry_id }.
async function submitForm(formId, posted, { ip = '' } = {}) {
  const form = FORMS[formId];
  if (!form) throw new Error(`Unknown form ${formId}`);
  const { valid, values } = validate(form, posted || {});
  if (!valid) return { is_valid: false };
  const emailField = form.fields.find((f) => f.type === 'email');
  const email = emailField ? values[String(emailField.id)] : '';
  const entry = await prisma.formEntry.create({
    data: {
      formId, email: String(email || '').slice(0, 191), fields: values,
      sourceUrl: `${SITE_APP_URL}/wp-json/gf/v2/forms/${formId}/submissions`.slice(0, 500), ip: String(ip || '').slice(0, 100), status: 'active',
    },
  });
  try { await sendNotifications(formId, form, values); } catch (e) { console.error(`[forms] notification for form ${formId} failed:`, e.message); }
  if (form.klaviyo) {
    const k = form.klaviyo;
    klaviyoFeed(k.listId, values[k.email], k.firstName ? values[k.firstName] || '' : '').catch(() => {});
  }
  return { is_valid: true, entry_id: entry.id };
}

module.exports = { FORMS, submitForm, validate, allFields, klaviyoFeed, formNotifications };
