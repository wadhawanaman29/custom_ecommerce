// Response helpers that reproduce the WordPress plugin's output conventions.
//
// The PHP endpoints call wp_send_json_success($data) / wp_send_json_error($data), which print
// { "success": true|false, "data": ... } with HTTP 200 and then die(). Handlers here do the same by
// throwing a JsonExit (so deep helper functions can "die" exactly like the PHP code), or by
// returning a value (sent as-is, like returning an array/WP_REST_Response from a REST callback).

class JsonExit {
  constructor(body, status = 200) {
    this.body = body;
    this.status = status;
  }
}

// wp_send_json_success($data) — stops the handler
function success(data = null, status = 200) {
  throw new JsonExit(data === undefined || data === null ? { success: true } : { success: true, data }, status);
}

// wp_send_json_error($data) — stops the handler
function error(data = null, status = 200) {
  // isset($data): null data prints no "data" key, like wp_send_json_error()
  throw new JsonExit(data === undefined || data === null ? { success: false } : { success: false, data }, status);
}

// wp_send_json($data) — raw JSON, stops the handler
function json(data, status = 200) {
  throw new JsonExit(data, status);
}

// PHP json_encode turns an empty associative array into [] and objects into {}; JS does the same
// for [] / {} so no conversion is needed. PHP floats like 12.0 encode as 12.0 → JS 12; fine.

// Return this from a handler whose PHP callback returns nothing and live answers with an empty body
const EMPTY = Symbol('empty-body');

// Wraps a handler (req, params, ctx) => value. A returned value !== undefined is sent as JSON.
function handler(fn) {
  return async (req, res, next) => {
    try {
      const out = await fn(req, req.params_, req);
      if (out === EMPTY) return res.status(200).type('application/json').end(); // live WP prints an empty body
      if (out instanceof JsonExit) return res.status(out.status).json(out.body);
      if (out === undefined) return res.status(200).json(null);
      return res.status(200).json(out);
    } catch (e) {
      if (e instanceof JsonExit) return res.status(e.status).json(e.body);
      return next(e);
    }
  };
}

module.exports = { JsonExit, success, error, json, handler, EMPTY };
