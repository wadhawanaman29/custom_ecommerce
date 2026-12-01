// klaviyo-practitioner.php — POST /klaviyo-practitioner/ { email, productId, recommendedByPractitioner, … } (no API key)
// Logs the practitioner acknowledgement and submits Gravity Forms form 5 "Practitioner" (+ Klaviyo feed).
const { success } = require('../lib/respond');
const { submitForm } = require('../lib/forms');
const { practitionerLogInsert } = require('../lib/practitioner');

async function klaviyoPractitioner(req, data) {
  if (data.email !== undefined && data.email !== null) {
    await practitionerLogInsert(data);
    try {
      await submitForm(5, { input_1: data.email }, { ip: req.ip });
    } catch (e) {
      console.error('[klaviyo-practitioner]', e.message); // the PHP ignores the submission result
    }
    success({ message: 'Thanks! Your message has been sent' });
  }
  return null; // the callback returns nothing → REST response "null"
}

module.exports = [
  { path: '/klaviyo-practitioner/', methods: ['POST'], handler: klaviyoPractitioner, auth: false },
];
