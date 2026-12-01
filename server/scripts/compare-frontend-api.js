// Compares a storefront endpoint between the live WordPress API and this server.
//   node scripts/compare-frontend-api.js <endpoint> [key=value ...] [--json '{"a":1}'] [--get] [--show] [--local-only]
//   node scripts/compare-frontend-api.js product-exist product_slug=designs-for-health-whole-body-collagen-375g-58043
// Only use it on READ-ONLY endpoints (never login/orders/cart/wishlist writes against live).
// Env: LIVE_API (default https://content.gr8health.com.au/wp-json/frontend-api/v1),
//      LOCAL_API (default http://localhost:4000/wp-json/frontend-api/v1)
// Output: list of differing paths (value types and values), arrays compared index by index.
const path = require('path');

const LIVE = process.env.LIVE_API || 'https://content.gr8health.com.au/wp-json/frontend-api/v1';
const LOCAL = process.env.LOCAL_API || 'http://localhost:4000/wp-json/frontend-api/v1';

function authHeader() {
  // Same fixed key the storefront sends (from its next.config.js)
  let id = process.env.FRONTEND_API_KEY_ID;
  let secret = process.env.FRONTEND_API_KEY_SECRET;
  if (!id) {
    try {
      const env = require(path.resolve(__dirname, '..', '..', 'New folder', 'next.config.js')).env;
      id = env.API_AUTH_USER_ID_KEY; secret = env.API_AUTH_USER_SECRET_KEY;
    } catch { /* fall through */ }
  }
  return `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;
}

// Node 16 has no fetch
function request(url, { method, headers, body }) {
  const lib = url.protocol === 'https:' ? require('https') : require('http');
  return new Promise((resolve, reject) => {
    const req = lib.request(url, { method, headers: { ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) }, timeout: 120000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    if (body) req.write(body);
    req.end();
  });
}

async function call(base, endpoint, { form, json, get }) {
  const url = new URL(`${base}/${endpoint.replace(/^\/+/, '')}${endpoint.endsWith('/') ? '' : '/'}`);
  const headers = { Authorization: authHeader() };
  let body;
  if (get) for (const [k, v] of Object.entries(form)) url.searchParams.set(k, v);
  else if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); } else { headers['Content-Type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
  const t = Date.now();
  const res = await request(url, { method: get ? 'GET' : 'POST', headers, body });
  const { text } = res;
  let data;
  try { data = JSON.parse(text.replace(/^﻿/, '')); } catch { data = { __non_json__: text.slice(0, 500) }; }
  return { status: res.status, ms: Date.now() - t, data };
}

const type = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
function diff(a, b, p = '$', out = [], limit = 400) {
  if (out.length >= limit) return out;
  const ta = type(a); const tb = type(b);
  if (ta !== tb) { out.push(`${p}: live ${ta} ${short(a)} | local ${tb} ${short(b)}`); return out; }
  if (ta === 'array') {
    if (a.length !== b.length) out.push(`${p}: length live ${a.length} | local ${b.length}`);
    for (let i = 0; i < Math.min(a.length, b.length); i++) diff(a[i], b[i], `${p}[${i}]`, out, limit);
    return out;
  }
  if (ta === 'object') {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in b)) out.push(`${p}.${k}: missing locally (live ${short(a[k])})`);
      else if (!(k in a)) out.push(`${p}.${k}: extra locally (${short(b[k])})`);
      else diff(a[k], b[k], `${p}.${k}`, out, limit);
    }
    const ka = Object.keys(a).filter((k) => k in b); const kb = Object.keys(b).filter((k) => k in a);
    if (ka.join() !== kb.join()) out.push(`${p}: key order differs`);
    return out;
  }
  if (a !== b) out.push(`${p}: live ${short(a)} | local ${short(b)}`);
  return out;
}
const short = (v) => { const s = JSON.stringify(v); return s === undefined ? 'undefined' : (s.length > 140 ? `${s.slice(0, 140)}…` : s); };

(async () => {
  const args = process.argv.slice(2);
  const endpoint = args.shift();
  if (!endpoint) { console.error('usage: compare-frontend-api.js <endpoint> [k=v ...] [--json {...}] [--get] [--show] [--local-only]'); process.exit(1); }
  const form = {}; let json = null; let get = false; let show = false; let localOnly = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') json = JSON.parse(args[++i]);
    else if (a === '--get') get = true;
    else if (a === '--show') show = true;
    else if (a === '--local-only') localOnly = true;
    else { const j = a.indexOf('='); form[a.slice(0, j)] = a.slice(j + 1); }
  }
  const local = await call(LOCAL, endpoint, { form, json, get });
  if (localOnly) { console.log(`local ${local.status} ${local.ms}ms`); console.log(JSON.stringify(local.data, null, 1).slice(0, 20000)); return; }
  const live = await call(LIVE, endpoint, { form, json, get });
  console.log(`live ${live.status} ${live.ms}ms | local ${local.status} ${local.ms}ms`);
  if (show) {
    console.log('── live ──'); console.log(JSON.stringify(live.data, null, 1).slice(0, 8000));
    console.log('── local ──'); console.log(JSON.stringify(local.data, null, 1).slice(0, 8000));
  }
  const ignore = (process.env.IGNORE || '').split(',').filter(Boolean);
  const d = diff(live.data, local.data, '$', [], 4000).filter((l) => !ignore.some((x) => l.includes(x))).slice(0, 400);
  console.log(d.length ? `${d.length}${d.length >= 400 ? '+' : ''} differences:\n${d.join('\n')}` : 'IDENTICAL');
})().catch((e) => { console.error(e); process.exit(1); });
