// Ports of the plugin's encryption helpers (src/functions.php + index.php).
const crypto = require('crypto');

// ── cryptoJsAesEncryptDecryptPhp__ ──
// Session tokens: AES-256-CBC with a key derived OpenSSL/CryptoJS-style (EVP_BytesToKey, MD5) from a
// fixed passphrase + salt, and a fixed IV. Must stay byte-compatible with the PHP version and with the
// storefront (src/functions.js decrypts the same tokens with CryptoJS).
const PASSPHRASE = process.env.FRONTEND_TOKEN_PASSPHRASE || 'p6a8add43ss22743604076b5d046d';
const SALT_HEX = process.env.FRONTEND_TOKEN_SALT || 'dcd4a37e8fd4ab0e';
const IV_HEX = process.env.FRONTEND_TOKEN_IV || '532e51cd3b81d913157aedf785cdac34';

function deriveKey() {
  const salt = Buffer.from(SALT_HEX, 'hex');
  const concat = Buffer.concat([Buffer.from(PASSPHRASE, 'binary'), salt]);
  let prev = crypto.createHash('md5').update(concat).digest();
  let result = prev;
  for (let i = 1; i < 3; i++) {
    prev = crypto.createHash('md5').update(Buffer.concat([prev, concat])).digest();
    result = Buffer.concat([result, prev]);
  }
  return result.subarray(0, 32);
}
const KEY = deriveKey();
const IV = Buffer.from(IV_HEX, 'hex');

// PHP json_encode: escapes "/" as "\/" and non-ASCII as \uXXXX
function phpJsonEncode(value) {
  return JSON.stringify(value)
    .replace(/\//g, '\\/')
    .replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

// encrypt → json_encode(base64(ciphertext)), i.e. a quoted string like "\"abc\\/def==\""
function tokenEncrypt(value) {
  const cipher = crypto.createCipheriv('aes-256-cbc', KEY, IV);
  const ct = Buffer.concat([cipher.update(phpJsonEncode(value), 'utf8'), cipher.final()]);
  return phpJsonEncode(ct.toString('base64'));
}

// decrypt → json_decode(openssl_decrypt(base64_decode($value)), true); null when invalid.
// PHP's non-strict base64_decode silently drops characters outside the alphabet (quotes, "\"), so
// tokens are accepted with or without their JSON quoting.
function tokenDecrypt(value) {
  if (value === null || value === undefined) return null;
  try {
    const b64 = String(value).replace(/[^A-Za-z0-9+/=]/g, '');
    if (!b64) return null;
    const decipher = crypto.createDecipheriv('aes-256-cbc', KEY, IV);
    const plain = Buffer.concat([decipher.update(Buffer.from(b64, 'base64')), decipher.final()]).toString('utf8');
    return JSON.parse(plain);
  } catch {
    return null;
  }
}

// ── encrypt_decrypt (index.php) ── used for e-mail verification / password-reset links.
// PHP: key = hash('sha256', secret) as a 64-char hex string, of which openssl uses the first 32 bytes;
// iv = first 16 chars of sha256(secret_iv) hex. Output is base64(openssl_encrypt(... options=0)),
// and openssl_encrypt with options=0 already returns base64, so the result is double base64.
const ED_KEY = Buffer.from(crypto.createHash('sha256').update(process.env.FRONTEND_LINK_SECRET || 'AA74CDCC2BBRT9351').digest('hex').slice(0, 32), 'binary');
const ED_IV = Buffer.from(crypto.createHash('sha256').update(process.env.FRONTEND_LINK_IV || '5fgf5HJ5').digest('hex').slice(0, 16), 'binary');

function encryptDecrypt(string, action = 'encrypt') {
  try {
    if (action === 'encrypt') {
      const c = crypto.createCipheriv('aes-256-cbc', ED_KEY, ED_IV);
      const once = Buffer.concat([c.update(String(string), 'utf8'), c.final()]).toString('base64');
      return Buffer.from(once, 'utf8').toString('base64');
    }
    const once = Buffer.from(String(string), 'base64').toString('utf8');
    const d = crypto.createDecipheriv('aes-256-cbc', ED_KEY, ED_IV);
    return Buffer.concat([d.update(Buffer.from(once, 'base64')), d.final()]).toString('utf8');
  } catch {
    return false;
  }
}

module.exports = { tokenEncrypt, tokenDecrypt, encryptDecrypt, phpJsonEncode };
