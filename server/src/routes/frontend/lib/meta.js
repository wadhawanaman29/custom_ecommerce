// Meta helpers. Imported WordPress meta is stored as [{ id, key, value }] JSON lists on each row
// (User.meta, Product.meta, Post.meta, Order.meta, term meta). ACF fields are stored as "acf:<name>".
const prisma = require('../../../db');

const list = (meta) => (Array.isArray(meta) ? meta : []);

// get_*_meta($id, $key, true): first value, or '' when missing (WordPress returns '' for single=true)
function metaGet(meta, key, fallback = '') {
  const m = list(meta).find((x) => x.key === key);
  return m === undefined ? fallback : m.value;
}
const metaHas = (meta, key) => list(meta).some((x) => x.key === key);

// Returns a NEW list with key set (null/undefined removes it)
function metaSet(meta, key, value) {
  const out = list(meta).map((m) => ({ ...m }));
  const i = out.findIndex((m) => m.key === key);
  if (value === null || value === undefined) {
    if (i >= 0) out.splice(i, 1);
    return out;
  }
  if (i >= 0) out[i].value = value;
  else out.push({ id: out.reduce((n, m) => Math.max(n, Number(m.id) || 0), 0) + 1, key, value });
  return out;
}
function metaSetMany(meta, pairs) {
  let out = list(meta);
  for (const [k, v] of Object.entries(pairs)) out = metaSet(out, k, v);
  return out;
}

// { key: value } for every meta entry (get_user_meta($id) mapped to the first value)
const metaObject = (meta) => Object.fromEntries(list(meta).map((m) => [m.key, m.value]));

// ── row-level helpers (read-modify-write on one row's meta) ──
const MODELS = { user: 'user', product: 'product', post: 'post', order: 'order' };

async function getMeta(model, id, key, fallback = '') {
  const row = await prisma[MODELS[model]].findUnique({ where: { id: Number(id) }, select: { meta: true } });
  if (!row) return fallback;
  return metaGet(row.meta, key, fallback);
}

// update_*_meta. Accepts { key: value, ... }; null deletes.
async function updateMeta(model, id, pairs) {
  const row = await prisma[MODELS[model]].findUnique({ where: { id: Number(id) }, select: { meta: true } });
  if (!row) return false;
  const meta = metaSetMany(row.meta, pairs);
  await prisma[MODELS[model]].update({ where: { id: Number(id) }, data: { meta } });
  return meta;
}

const getUserMeta = (id, key, fallback = '') => getMeta('user', id, key, fallback);
const updateUserMeta = (id, key, value) => updateMeta('user', id, { [key]: value });
const getPostMeta = (id, key, fallback = '') => getMeta('post', id, key, fallback);
const getProductMeta = (id, key, fallback = '') => getMeta('product', id, key, fallback);
const getOrderMeta = (id, key, fallback = '') => getMeta('order', id, key, fallback);
const updateOrderMeta = (id, key, value) => updateMeta('order', id, { [key]: value });
const updateProductMeta = (id, key, value) => updateMeta('product', id, { [key]: value });

module.exports = {
  list, metaGet, metaHas, metaSet, metaSetMany, metaObject,
  getMeta, updateMeta, getUserMeta, updateUserMeta, getPostMeta, getProductMeta, getOrderMeta, updateOrderMeta, updateProductMeta,
};
