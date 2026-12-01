// Payment gateway clients used by the checkout endpoints (create-order-latest, update-order,
// handle-order-payment-paypal / -afterpay). Ports of the HTTP calls the plugin makes:
//   - Westpac PayWay REST  (create-order-latest, paymentMethod "braintree": card via PayWay single-use token)
//   - PayPal REST v2       (paypal-module-new/class.paypal.php: oauth2 token, create / get / capture order)
//   - Afterpay v2          (afterpay-module, Guzzle: POST /v2/checkouts, GET /v2/checkouts/{token}, POST /v2/payments/capture)
//   - Braintree GraphQL    (update-order: transaction()->sale with a payment method nonce)
//
// Credentials come from the environment only (see server/.env.example). A gateway that is not
// configured fails like an unreachable gateway would (the endpoint then takes its "payment failed"
// branch) — orders are never marked paid without a real gateway answer.
//
// Tests (and alternative integrations) can swap a gateway: setGatewayClient('paypal', { ... }).
const https = require('https');
const { URL } = require('url');

const env = (k, d = '') => (process.env[k] === undefined ? d : String(process.env[k]));

class GatewayError extends Error {
  constructor(message, { status = 0, body = null } = {}) {
    super(message);
    this.status = status; // HTTP status (0 = no response)
    this.body = body; // decoded JSON body (or raw text)
  }
}

// Minimal HTTPS request → { status, body (JSON-decoded when possible), text }
function request(method, url, { headers = {}, body = null, timeout = 45000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const payload = body === null || body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = https.request({
      method,
      hostname: u.hostname,
      port: u.port || 443,
      path: `${u.pathname}${u.search}`,
      headers: { ...headers, ...(payload ? { 'Content-Length': payload.length } : {}) },
      timeout,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = null; }
        resolve({ status: res.statusCode, body: json, text });
      });
    });
    req.on('timeout', () => req.destroy(new Error('Request timed out')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// ───────────────────────── Westpac PayWay ─────────────────────────
// POST https://api.payway.com.au/rest/v1/transactions (x-www-form-urlencoded), Basic <secret key>:
// Resolves { response: decoded JSON | null } or rejects (cURL error).
const payway = {
  configured: () => !!env('PAYWAY_SECRET_API_KEY') && !!env('PAYWAY_MERCHANT_ID'),
  async createTransaction({ singleUseTokenId, principalAmount, customerNumber, customerIpAddress }) {
    if (!payway.configured()) throw new GatewayError('PayWay is not configured');
    // Built by string concatenation in the PHP (values are not URL-encoded there either)
    const form = `threeDS2=true&singleUseTokenId=${singleUseTokenId}&merchantId=${env('PAYWAY_MERCHANT_ID')}&principalAmount=${principalAmount}`
      + `&transactionType=payment&currency=aud&customerNumber=${customerNumber}&customerIpAddress=${customerIpAddress}`;
    const r = await request('POST', `${env('PAYWAY_API_URL', 'https://api.payway.com.au').replace(/\/$/, '')}/rest/v1/transactions`, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${Buffer.from(`${env('PAYWAY_SECRET_API_KEY')}:`).toString('base64')}` },
      body: form,
      timeout: 120000,
    });
    return { httpCode: r.status, response: r.body };
  },
};

// ───────────────────────── PayPal REST v2 ─────────────────────────
const paypalBase = () => env('PAYPAL_API_URL', 'https://api-m.paypal.com').replace(/\/$/, '');
const paypal = {
  configured: () => !!env('PAYPAL_CLIENT_ID') && !!env('PAYPAL_CLIENT_SECRET'),
  // get_access_token(): { result: 'success', access_token, app_id } | { result: 'error', response }
  async getAccessToken() {
    if (!paypal.configured()) return { result: 'error', response: 'PayPal is not configured' };
    try {
      const r = await request('POST', `${paypalBase()}/v1/oauth2/token`, {
        headers: {
          Accept: 'application/json',
          'Accept-Language': 'en_US',
          Authorization: `Basic ${Buffer.from(`${env('PAYPAL_CLIENT_ID')}:${env('PAYPAL_CLIENT_SECRET')}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'grant_type=client_credentials',
      });
      if (r.status === 200) return { result: 'success', access_token: (r.body && r.body.access_token) || '', app_id: (r.body && r.body.app_id) || '' };
      return { result: 'error', response: r.body && r.body.error_description };
    } catch (e) {
      return { result: 'error', response: e.message };
    }
  },
  // POST /v2/checkout/orders → decoded body (or null)
  async createOrder(body, requestId) {
    const token = await paypal.getAccessToken();
    if (token.result !== 'success') return { result: 'error', redirect: '', response: token.response };
    const r = await request('POST', `${paypalBase()}/v2/checkout/orders`, {
      headers: {
        Authorization: `Bearer ${token.access_token}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
        'PayPal-Request-Id': requestId,
        'PayPal-Partner-Attribution-Id': 'Woo-wavy_paypal',
      },
      body,
    });
    return { result: 'ok', response: r.body };
  },
  // get_order_paypal_details($token): decoded order, or null when the call fails
  async getOrder(paypalOrderId) {
    const token = await paypal.getAccessToken();
    const r = await request('GET', `${paypalBase()}/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}`, {
      headers: { Authorization: `Bearer ${token.access_token || ''}` },
    });
    return [200, 201].includes(r.status) ? r.body : null;
  },
  // get_order_capture_request(): { result: 'success', response } | { result: 'error', response }
  async captureOrder(paypalOrderId, requestId) {
    const token = await paypal.getAccessToken();
    if (token.result !== 'success') return { result: 'error', response: '' };
    try {
      const r = await request('POST', `${paypalBase()}/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`, {
        headers: {
          Authorization: `Bearer ${token.access_token}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
          'PayPal-Request-Id': requestId,
          'PayPal-Partner-Attribution-Id': 'Woo-wavy_paypal',
        },
      });
      if ([200, 201].includes(r.status)) return { result: 'success', response: r.body };
      throw new Error('Unable to capture the payment : response');
    } catch (e) {
      return { result: 'error', response: e.message };
    }
  },
};

// ───────────────────────── Afterpay v2 ─────────────────────────
// Guzzle semantics: 4xx → ClientException, 5xx → ServerException (a RequestException); both carry the
// response. Here: rejects with GatewayError { status, body }.
const afterpayBase = () => env('AFTERPAY_API_URL', 'https://api.afterpay.com').replace(/\/$/, '');
function afterpayHeaders() {
  const id = env('AFTERPAY_MERCHANT_ID');
  return {
    Accept: 'application/json',
    Authorization: `Basic ${Buffer.from(`${id}:${env('AFTERPAY_SECRET_KEY')}`).toString('base64')}`,
    'Content-Type': 'application/json',
    'User-Agent': `gr8HealthModule/1.0.0 (E-Commerce Platform gr8Health/1.0.0; PHP/7.3.31; Merchant/${id})`,
  };
}
async function afterpayCall(method, path, body) {
  if (!afterpay.configured()) throw new GatewayError('Afterpay is not configured', { status: 0, body: { message: 'Afterpay is not configured' } });
  const url = `${afterpayBase()}${path}`;
  const r = await request(method, url, { headers: afterpayHeaders(), body });
  if (r.status >= 400) {
    // Guzzle's BadResponseException message (body summary truncated at 120 chars)
    const kind = r.status < 500 ? 'Client' : 'Server';
    const summary = r.text.length > 120 ? `${r.text.slice(0, 120)} (truncated...)` : r.text;
    const msg = `${kind} error: \`${method} ${url}\` resulted in a \`${r.status} ${require('http').STATUS_CODES[r.status] || ''}\` response:\n${summary}\n`;
    throw new GatewayError(msg, { status: r.status, body: r.body ?? r.text });
  }
  return r.body;
}
const afterpay = {
  configured: () => !!env('AFTERPAY_MERCHANT_ID') && !!env('AFTERPAY_SECRET_KEY'),
  createCheckout: (body) => afterpayCall('POST', '/v2/checkouts', body),
  getCheckout: (token) => afterpayCall('GET', `/v2/checkouts/${encodeURIComponent(token)}`),
  capturePayment: (body) => afterpayCall('POST', '/v2/payments/capture', body),
};

// ───────────────────────── Braintree (GraphQL) ─────────────────────────
// transaction()->sale([... 'paymentMethodNonce', 'options' => ['submitForSettlement' => true]]) →
// { success: true, transaction: { id } } | { success: false, transaction: { processorResponseCode, processorResponseText } }
// | { success: false, errors: [{ code, message }] }
const braintree = {
  configured: () => !!env('BRAINTREE_PUBLIC_KEY') && !!env('BRAINTREE_PRIVATE_KEY'),
  async sale({ amount, orderId, nonce, billing = {}, shipping = {} }) {
    if (!braintree.configured()) return { success: false, errors: [{ code: '', message: 'Braintree is not configured' }] };
    const url = env('BRAINTREE_ENVIRONMENT', 'production') === 'production' ? 'https://payments.braintree-api.com/graphql' : 'https://payments.sandbox.braintree-api.com/graphql';
    const addr = (a) => ({
      firstName: a.first_name || '', lastName: a.last_name || '', company: a.company || '', streetAddress: a.address_1 || '', extendedAddress: a.address_2 || '',
      locality: a.city || '', region: a.state || '', postalCode: a.postcode || '', countryCode: a.country || '',
    });
    const query = 'mutation Sale($input: ChargePaymentMethodInput!) { chargePaymentMethod(input: $input) { transaction { id status statusHistory { ... on FailedEvent { processorResponse { legacyCode message } } ... on ProcessorDeclinedEvent { processorResponse { legacyCode message } } } } } }';
    const input = {
      paymentMethodId: nonce,
      transaction: { amount: String(amount), orderId: String(orderId), billingAddress: addr(billing), shipping: { shippingAddress: addr(shipping) } },
    };
    const r = await request('POST', url, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${env('BRAINTREE_PUBLIC_KEY')}:${env('BRAINTREE_PRIVATE_KEY')}`).toString('base64')}`,
        'Braintree-Version': '2019-01-01',
        'Content-Type': 'application/json',
      },
      body: { query, variables: { input } },
    });
    const b = r.body || {};
    const tx = b.data && b.data.chargePaymentMethod && b.data.chargePaymentMethod.transaction;
    if (tx && ['SUBMITTED_FOR_SETTLEMENT', 'SETTLING', 'SETTLED', 'AUTHORIZED'].includes(tx.status)) return { success: true, transaction: { id: tx.id } };
    if (tx) {
      const ev = (tx.statusHistory || []).find((h) => h && h.processorResponse) || {};
      const pr = ev.processorResponse || {};
      return { success: false, transaction: { processorResponseCode: pr.legacyCode || '', processorResponseText: pr.message || tx.status } };
    }
    return { success: false, errors: (b.errors || [{ message: `HTTP ${r.status}` }]).map((e) => ({ code: (e.extensions && e.extensions.legacyCode) || '', message: e.message })) };
  },
};

const defaults = { payway, paypal, afterpay, braintree };
const overrides = {};

// gateway('paypal') → the active client
const gateway = (name) => overrides[name] || defaults[name];
function setGatewayClient(name, client) {
  if (client) overrides[name] = client;
  else delete overrides[name];
}
const resetGatewayClients = () => { for (const k of Object.keys(overrides)) delete overrides[k]; };

module.exports = { gateway, setGatewayClient, resetGatewayClients, GatewayError, request };
