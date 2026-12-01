// get-contact-us-form-api.php — POST /contact-submit/ { firstname, phone, email, message }
// The PHP posted to the live Gravity Forms REST API (form 1 "Contact Form"); here the entry is stored
// locally and the form's admin notification is sent (lib/forms.js).
const { success } = require('../lib/respond');
const { submitForm } = require('../lib/forms');

async function contactSubmit(req, data) {
  const returnError = { message: 'Missing Parameter' };
  let body;
  try {
    body = await submitForm(1, { input_2: data.firstname, input_3: data.phone, input_4: data.email, input_5: data.message }, { ip: req.ip });
  } catch (e) {
    console.error('[contact-submit]', e.message);
    returnError.message = 'Error! Please try again.';
    success(returnError);
  }
  returnError.message = body.is_valid ? 'Thanks! Your message has been sent' : 'Error! Please try again.';
  success(returnError);
}

module.exports = [
  { path: '/contact-submit/', methods: ['POST'], handler: contactSubmit },
];
