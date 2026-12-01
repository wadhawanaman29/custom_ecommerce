// subscribe.php — POST /subsciber-newsletter/ { emailAddress } (no API key)
// Gravity Forms form 2 "Subscribe Form" entry (+ its Klaviyo feed), handled locally (lib/forms.js).
const { success, error } = require('../lib/respond');
const { submitForm } = require('../lib/forms');

async function subsciberNewsLetter(req, data) {
  const returnError = { message: 'Missing Parameter' };
  let body;
  try {
    body = await submitForm(2, { input_1: data.emailAddress }, { ip: req.ip });
  } catch (e) {
    console.error('[subsciber-newsletter]', e.message);
    returnError.message = 'There was an error attempting to access the API.';
    error(returnError);
  }
  returnError.message = body.is_valid ? 'Thanks for subscribing! Check your emails for your special discount code!' : 'Error! Please try again.';
  success(returnError);
}

module.exports = [
  { path: '/subsciber-newsletter/', methods: ['POST'], handler: subsciberNewsLetter, auth: false },
];
