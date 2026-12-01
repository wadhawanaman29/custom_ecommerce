// /wp-json/frontend-api/v1 — the gr8health storefront API (port of the "frontend-apis" WordPress
// plugin, ebrand-api-new.php, plus the rewards and cart-promotions plugins).
//
// Every endpoint module in ./endpoints exports an array of routes:
//   { path: '/user-login/', methods: ['POST'], auth: true, handler: async (req, params) => ... }
// - path: as registered in register_rest_route (trailing slash optional, both match)
// - auth: true → permission_callback validateApiAuthorization__ (fixed Basic key the storefront sends);
//         false → __return_true
// - handler(req, params): params = WP_REST_Request params (URL query + body, body wins). Use
//   respond.success()/error() (they stop the handler like wp_send_json_* + die) or return a value.
const express = require('express');
const fs = require('fs');
const path = require('path');
const { handler, JsonExit } = require('./lib/respond');

const API_ID = process.env.FRONTEND_API_KEY_ID || 'ZHFnczk3N3F0YlRxa090cnZPc0xtamg';
const API_SECRET = process.env.FRONTEND_API_KEY_SECRET || 'MjJmNWMzZlRxazY5ZDU3Z82ZTJlMmNxZzdkM2JkNWEzMjc2';
const EXPECTED = `Basic ${Buffer.from(`${API_ID}:${API_SECRET}`).toString('base64')}`;

// validateApiAuthorization__ (prints the error with HTTP 200, like wp_send_json_error)
function requireApiKey(req, res, next) {
  if (req.get('Authorization') === EXPECTED) return next();
  return res.status(200).json({ success: false, data: { message: 'Invalid authorization keys' } });
}

// WP_REST_Request param merge: query < body (JSON or form). Array-ish values keep their shape.
function params(req, res, next) {
  const body = req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : {};
  req.params_ = { ...req.query, ...body };
  next();
}

const router = express.Router();
router.use(express.json({ limit: '10mb' }));
router.use(express.urlencoded({ extended: true, limit: '10mb' }));
router.use(params);

const loaded = [];
const dir = path.join(__dirname, 'endpoints');
for (const file of fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort() : []) {
  const routes = require(path.join(dir, file));
  for (const r of routes) {
    const p = `/${String(r.path).replace(/^\/+|\/+$/g, '')}`;
    const methods = (r.methods || ['GET']).map((m) => m.toLowerCase());
    const chain = [...(r.auth === false ? [] : [requireApiKey]), handler(r.handler)];
    for (const m of methods) {
      // WP "GET" routes also accept HEAD; "POST" etc. as registered. Match with or without trailing slash.
      router[m === 'get' ? 'get' : m]([p, `${p}/`], ...chain);
    }
    loaded.push({ file, path: p, methods });
  }
}

// WordPress answers unknown routes / wrong methods with rest_no_route (404)
router.use((req, res) => res.status(404).json({ code: 'rest_no_route', message: 'No route was found matching the URL and request method.', data: { status: 404 } }));

router.routesLoaded = loaded;
module.exports = router;
module.exports.JsonExit = JsonExit;
