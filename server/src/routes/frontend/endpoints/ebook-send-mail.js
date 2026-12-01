// ebook-send-mail.php — POST /send-download-notification/ { fullName, email, uniqueKey }
// "rules-for-healthy-life": e-mails the download link (plugin template download_pdf_eight_rules);
// any other key: Gravity Forms form 4 "Book Download" entry (+ admin notification, Klaviyo feed).
const fs = require('fs');
const path = require('path');
const { success, error } = require('../lib/respond');
const { submitForm } = require('../lib/forms');
const { getOption, htmlDecode, FRONTEND_APP_URL } = require('../lib/wp');
const { sendRaw } = require('../../../services/email/mailer');

const isset = (v) => v !== undefined && v !== null;
const phpEmpty = (s) => s === '' || s === '0';
const template = (name) => fs.readFileSync(path.join(__dirname, '..', 'email-templates', `${name}.html`), 'utf8');

async function ebookSendMail(req, data) {
  const returnError = { message: 'Missing Parameter' };
  if (isset(data.fullName) && isset(data.email) && isset(data.uniqueKey)) {
    const fullName = String(data.fullName).trim();
    const email = String(data.email).trim();
    const uniqueKey = String(data.uniqueKey).trim();
    if (!phpEmpty(fullName) && !phpEmpty(email) && !phpEmpty(uniqueKey)) {
      if (uniqueKey === 'rules-for-healthy-life') {
        const downloadLink = `${FRONTEND_APP_URL}e-books-pdfs/8-Rules-for-Health.pdf`;
        const message = template('download_pdf_eight_rules').split('[download_link]').join(downloadLink);
        const siteName = htmlDecode(String((await getOption('blogname', '')) || ''));
        const title = `${siteName} Download eBook`;
        let sent = false;
        try { sent = !!(await sendRaw(email, title, message)); } catch { sent = false; }
        if (sent) success({ message: 'Mail send' });
        returnError.message = 'Something went wrong';
        error(returnError);
      } else {
        let body;
        try {
          body = await submitForm(4, { input_1: email, input_2_3: fullName }, { ip: req.ip });
        } catch (e) {
          console.error('[send-download-notification]', e.message);
          returnError.message = 'There was an error attempting to access the API.';
          error(returnError);
        }
        returnError.message = body.is_valid ? 'Mail send' : 'Error! Please try again.';
        success(returnError);
      }
    }
  }
  error(returnError);
}

module.exports = [
  { path: '/send-download-notification/', methods: ['POST'], handler: ebookSendMail },
];
