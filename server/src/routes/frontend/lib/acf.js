// get_field() / get_fields() port.
//
// Imported ACF values live in the owning row's meta as "acf:<name>" with RAW stored values
// (image IDs, post IDs, "Ymd" dates, nested arrays for repeaters/groups). ACF formats them on read
// according to the field definition (return_format etc.); this module does the same using the field
// groups imported into the "field_groups" option.
//
// Usage:
//   const acf = require('./acf');
//   await acf.getField('banner', acf.post(postRow))          // posts/pages/CPTs
//   await acf.getField('brand_image', acf.attrTerm(termRow))  // pa_manufacturer terms
//   await acf.getField('color', acf.productCat(catRow))       // product_cat terms
//   await acf.getField('user_access_level', acf.user(userRow))
//   await acf.getField('barcode', acf.product(productRow))
//   getField(name, obj, false) → raw (unformatted) value, like get_field($n, $id, false)
const prisma = require('../../../db');
const options = require('../../../lib/options');
const { wpautop } = require('../../../lib/wpautop');
const { list } = require('./meta');
const media = require('./media');
const { wpPost, getTerm } = require('./wp');
const { fromLocal, phpDate } = require('./dates');

// ── object handles ──
const post = (row) => ({ kind: 'post', postType: row.type, id: row.id, meta: row.meta, row });
const product = (row) => ({ kind: 'post', postType: row.type === 'variation' ? 'product_variation' : 'product', id: row.id, meta: row.meta, row });
const productCat = (row) => ({ kind: 'term', taxonomy: 'product_cat', id: row.id, meta: row.meta, row });
const attrTerm = (row, taxonomy) => ({ kind: 'term', taxonomy: taxonomy || (row.attribute ? `pa_${row.attribute.slug}` : 'pa_manufacturer'), id: row.id, meta: row.meta, row });
const term = (row) => ({ kind: 'term', taxonomy: row.taxonomy, id: row.id, meta: row.meta, row });
const user = (row) => ({ kind: 'user', id: row.id, meta: row.meta, row });

// ── field definitions ──
let defsCache = null;
let defsAt = 0;
async function groups() {
  if (defsCache && Date.now() - defsAt < 60000) return defsCache;
  const g = await options.getOption('field_groups', []);
  defsCache = Array.isArray(g) ? g.filter((x) => x.active !== false) : [];
  defsAt = Date.now();
  return defsCache;
}

function ruleMatches(rule, obj) {
  const eq = rule.operator !== '!=';
  let hit = false;
  switch (rule.param) {
    case 'post_type': hit = obj.kind === 'post' && obj.postType === rule.value; break;
    case 'page': case 'post': hit = obj.kind === 'post' && String(obj.id) === String(rule.value); break;
    case 'page_type': hit = obj.kind === 'post' && obj.postType === 'page'; break;
    case 'taxonomy': hit = obj.kind === 'term' && (obj.taxonomy === rule.value || rule.value === 'all'); break;
    case 'user_form': case 'user_role': hit = obj.kind === 'user'; break;
    case 'post_taxonomy': hit = obj.kind === 'post'; break; // e.g. frontend_menus in a menu category
    case 'options_page': hit = obj.kind === 'option'; break;
    default: hit = false;
  }
  return eq ? hit : !hit;
}
const groupMatches = (g, obj) => (g.location || []).some((and) => (Array.isArray(and) ? and : [and]).every((r) => ruleMatches(r, obj)));

async function fieldDef(name, obj) {
  const all = await groups();
  const find = (gs) => {
    for (const g of gs) for (const f of g.fields || []) if (f.name === name) return f;
    return null;
  };
  return find(all.filter((g) => groupMatches(g, obj))) || find(all);
}

// Raw stored value: "acf:<name>" first, then plain "<name>" (fields deleted/renamed in ACF keep raw meta)
function rawValue(name, obj) {
  const meta = list(obj.meta);
  let m = meta.find((x) => x.key === `acf:${name}`);
  if (!m) m = meta.find((x) => x.key === name);
  return m ? m.value : undefined;
}

const empty = (v) => v === null || v === undefined || v === '' || v === false || (Array.isArray(v) && v.length === 0);
const toArr = (v) => (Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.values(v) : (empty(v) ? [] : [v])));

// ── formatting per field type (acf_format_value) ──
async function formatValue(value, f) {
  if (!f) return value;
  switch (f.type) {
    case 'true_false': return !!(value && value !== '0');
    case 'number': return empty(value) ? value : value; // ACF keeps the stored string
    case 'textarea': {
      if (empty(value)) return value ?? '';
      if (f.new_lines === 'wpautop') return wpautop(String(value));
      if (f.new_lines === 'br') return String(value).replace(/\r?\n/g, '<br />\n');
      return value;
    }
    case 'wysiwyg': return empty(value) ? value ?? '' : wpautop(String(value));
    case 'image': case 'file': {
      if (empty(value)) return false;
      const id = typeof value === 'object' ? value.ID || value.id : value;
      if (f.return_format === 'url') { const m = await media.getMedia(id); return m ? media.guid(m) : false; }
      if (f.return_format === 'id') return parseInt(id, 10);
      return media.acfAttachment(id);
    }
    case 'gallery': {
      const ids = toArr(value);
      if (!ids.length) return false;
      if (f.return_format === 'id') return ids.map((x) => parseInt(x, 10));
      if (f.return_format === 'url') return Promise.all(ids.map(async (id) => media.guid(await media.getMedia(id))));
      return (await Promise.all(ids.map((id) => media.acfAttachment(id)))).filter(Boolean);
    }
    case 'post_object': case 'relationship': case 'page_link': {
      const ids = toArr(value).map((x) => parseInt(x, 10)).filter(Boolean);
      if (!ids.length) return f.type === 'relationship' ? false : (f.multiple ? false : false);
      const single = f.type === 'post_object' && !f.multiple && !Array.isArray(value);
      if (f.return_format === 'id' || f.type === 'page_link') return single ? ids[0] : ids;
      const objs = (await Promise.all(ids.map(loadPostObject))).filter(Boolean);
      return single ? objs[0] || false : objs;
    }
    case 'taxonomy': {
      const ids = toArr(value).map((x) => parseInt(x, 10)).filter(Boolean);
      const multi = ['checkbox', 'multi_select'].includes(f.field_type);
      if (!ids.length) return false;
      if (f.return_format === 'id') return multi ? ids : ids[0];
      const terms = (await Promise.all(ids.map((id) => getTerm(id, f.taxonomy)))).filter(Boolean);
      return multi ? terms : terms[0] || false;
    }
    case 'user': {
      const ids = toArr(value).map((x) => parseInt(x, 10)).filter(Boolean);
      if (!ids.length) return false;
      const users = await prisma.user.findMany({ where: { id: { in: ids } } });
      const out = users.map((u) => (f.return_format === 'id' ? u.id : f.return_format === 'object' ? u : {
        ID: u.id, user_firstname: u.firstName, user_lastname: u.lastName, nickname: u.login, user_nicename: u.nicename,
        display_name: u.displayName, user_email: u.email, user_url: u.url, user_registered: u.createdAt, user_description: u.description, user_avatar: '',
      }));
      return f.multiple ? out : out[0] || false;
    }
    case 'select': case 'radio': case 'checkbox': case 'button_group': {
      if (f.return_format === 'label' || f.return_format === 'array') {
        const ch = f.choices || {};
        const one = (v) => (f.return_format === 'label' ? ch[v] ?? v : { value: v, label: ch[v] ?? v });
        return Array.isArray(value) ? value.map(one) : (empty(value) ? value : one(value));
      }
      if (f.type === 'checkbox' && empty(value)) return value === undefined ? null : (Array.isArray(value) ? value : '');
      return value;
    }
    case 'date_picker': {
      if (empty(value)) return value ?? '';
      const fmt = f.return_format || 'd/m/Y';
      const d = fromLocal(value);
      return d ? phpDate(fmt, d) : value;
    }
    case 'date_time_picker': {
      if (empty(value)) return value ?? '';
      const fmt = f.return_format || 'd/m/Y g:i a';
      const d = fromLocal(value);
      return d ? phpDate(fmt, d) : value;
    }
    case 'repeater': {
      const rows = toArr(value);
      if (!rows.length) return false;
      return Promise.all(rows.map((row) => formatGroup(row, f.sub_fields || [])));
    }
    case 'group': {
      if (!value || typeof value !== 'object') return formatGroup({}, f.sub_fields || []);
      return formatGroup(value, f.sub_fields || []);
    }
    case 'flexible_content': {
      const rows = toArr(value);
      if (!rows.length) return false;
      return Promise.all(rows.map(async (row) => {
        const layout = (f.layouts || []).find((l) => l.name === row.acf_fc_layout);
        return { acf_fc_layout: row.acf_fc_layout, ...(layout ? await formatGroup(row, layout.sub_fields || []) : row) };
      }));
    }
    default: return value;
  }
}

async function formatGroup(row, subFields) {
  const out = {};
  for (const sf of subFields) {
    if (!sf.name || ['tab', 'message', 'accordion'].includes(sf.type)) continue;
    const v = row && typeof row === 'object' ? row[sf.name] : undefined;
    out[sf.name] = await formatValue(v === undefined ? null : v, sf);
  }
  return out;
}

async function loadPostObject(id) {
  const p = await prisma.post.findUnique({ where: { id } });
  if (p) return wpPost(p);
  const pr = await prisma.product.findUnique({ where: { id } });
  if (pr) return wpPost({ ...pr, title: pr.name, content: pr.description, excerpt: pr.shortDescription }, pr.type === 'variation' ? 'product_variation' : 'product');
  return null;
}

// get_field($name, $obj, $format = true)
async function getField(name, obj, format = true) {
  if (!obj) return null;
  const raw = rawValue(name, obj);
  const f = await fieldDef(name, obj);
  if (raw === undefined) {
    // Groups always return an object of their sub fields; everything else null
    if (format && f && f.type === 'group') return formatGroup({}, f.sub_fields || []);
    return null;
  }
  if (!format) return raw;
  return formatValue(raw, f);
}

// get_fields($obj) — every ACF value of the object, formatted; false when none
async function getFields(obj) {
  const names = list(obj.meta).filter((m) => m.key && m.key.startsWith('acf:')).map((m) => m.key.slice(4));
  if (!names.length) return false;
  const out = {};
  for (const n of names) out[n] = await getField(n, obj);
  return out;
}

const clearCache = () => { defsCache = null; };

module.exports = { post, product, productCat, attrTerm, term, user, getField, getFields, fieldDef, formatValue, clearCache };
