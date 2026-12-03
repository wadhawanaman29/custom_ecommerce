/* eslint-disable no-await-in-loop */
// Imports a WordPress + WooCommerce DATABASE into the new schema, preserving all IDs.
// Used by the dashboard (Tools → Import) and the CLI (scripts/migrate-woocommerce.js).
// Re-runnable: existing rows (same ID) are skipped. reset=true wipes the new DB tables first.
const mysql = require('mysql2/promise');
const { unserialize } = require('php-serialize');
const prisma = require('../../db');
const options = require('../../lib/options');
const registry = require('../../lib/settings-registry');

// Per-run configuration (only one import runs at a time — enforced by the job runner)
let P = 'wp_';
// Price meta exactly as stored ("4.50"), kept beside the numeric columns for output fidelity
const rawPrice = (v) => { const t = String(v ?? '').trim(); return t !== '' && t.length <= 32 && !Number.isNaN(Number(t)) ? t : null; };
const T = (name) => `\`${P}${name}\``;
let ONLY = null;
const should = (phase) => !ONLY || ONLY.includes(phase);
let REMOTE_MEDIA = false;
let UPDATE = false; // also refresh rows that already exist (products)
let UPLOADS_URL = '';
const CHUNK = 500;

let db;
let logger = console.log;

// ───────── helpers ─────────
const log = (...a) => logger(a.join(' '));

function php(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string' || !/^[aOsibdN][:;]/.test(v)) return v;
  try { return unserialize(v, {}, { strict: false }); } catch { return null; }
}
const toArr = (v) => {
  const x = php(v);
  if (!x) return [];
  if (Array.isArray(x)) return x;
  if (typeof x === 'object') return Object.values(x);
  return [x];
};
const csvIds = (v) => String(v || '').split(',').map((x) => parseInt(x, 10)).filter(Boolean);
const gmt = (s) => {
  if (!s || String(s).startsWith('0000')) return null;
  const d = new Date(`${String(s).replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};
const ts = (v) => {
  if (v === null || v === undefined || v === '') return null;
  if (/^\d+$/.test(String(v))) return new Date(parseInt(v, 10) * 1000);
  return gmt(v);
};
const num = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const yes = (v) => v === 'yes' || v === '1' || v === 1 || v === true;
const chunks = (arr, n = CHUNK) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };

async function q(sql, params = []) {
  const [rows] = await db.query(sql, params);
  return rows;
}
async function tableExists(name) {
  const rows = await q('SHOW TABLES LIKE ?', [`${P}${name}`]);
  return rows.length > 0;
}

// Map<objectId, Map<meta_key, value>> (last value wins; use metaAll for multi-value keys)
async function metaFor(table, idCol, ids, { all = false } = {}) {
  const out = new Map();
  for (const part of chunks(ids, 1000)) {
    if (!part.length) continue;
    const rows = await q(`SELECT ${idCol} AS id, meta_key AS k, meta_value AS v FROM ${T(table)} WHERE ${idCol} IN (?)`, [part]);
    for (const r of rows) {
      if (!out.has(r.id)) out.set(r.id, new Map());
      const m = out.get(r.id);
      if (all) { if (!m.has(r.k)) m.set(r.k, []); m.get(r.k).push(r.v); } else m.set(r.k, r.v);
    }
  }
  return out;
}

// Keyset pagination: yields rows in ID order, BATCH at a time, so memory stays flat on any DB size.
// sql must end with a WHERE clause (use "WHERE 1=1" if none); idCol may be aliased (e.g. "c.comment_ID").
const BATCH = 1000;
async function* batchesOf(sql, params, idCol, size = BATCH) {
  const key = idCol.split('.').pop();
  let last = 0;
  for (;;) {
    const rows = await q(`${sql} AND ${idCol} > ? ORDER BY ${idCol} LIMIT ${size}`, [...params, last]);
    if (!rows.length) return;
    yield rows;
    last = rows[rows.length - 1][key];
  }
}
// Which of these IDs already exist in the new DB (chunked IN queries)
async function existingIds(model, ids) {
  const out = new Set();
  const uniq = [...new Set(ids.filter((x) => x !== null && x !== undefined && x !== 0))];
  for (const part of chunks(uniq, 1000)) {
    for (const r of await prisma[model].findMany({ where: { id: { in: part } }, select: { id: true } })) out.add(r.id);
  }
  return out;
}
// Term relationships for a set of objects (posts/products) — per batch, not the whole table
async function relationshipsOf(objIds) {
  if (!objIds.length) return [];
  return q(`SELECT object_id AS obj, term_taxonomy_id AS ttid FROM ${T('term_relationships')} WHERE object_id IN (?)`, [objIds]);
}
let progressAt = 0;
function progress(label, n) {
  if (n - progressAt >= 10000) { progressAt = n; log(`  … ${label}: ${n}`); }
}

async function insertMany(model, rows) {
  let n = 0;
  for (const part of chunks(rows)) {
    const r = await prisma[model].createMany({ data: part, skipDuplicates: true });
    n += r.count;
  }
  return n;
}

// Implicit many-to-many tables: figure out which column (A/B) points at which model
async function m2m(table, leftModel) {
  // Case-insensitive: MySQL/MariaDB on Windows lowercases table names (lower_case_table_names=1)
  const rows = await prisma.$queryRawUnsafe(
    'SELECT TABLE_NAME AS tbl, COLUMN_NAME AS col, REFERENCED_TABLE_NAME AS ref FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND LOWER(TABLE_NAME) = LOWER(?) AND REFERENCED_TABLE_NAME IS NOT NULL', table,
  );
  const left = rows.find((r) => r.ref.toLowerCase() === leftModel.toLowerCase());
  if (!left) throw new Error(`Relation table ${table} not found — run "npx prisma db push" first`);
  const right = rows.find((r) => r.col !== left.col);
  return { tbl: left.tbl, leftCol: left.col, rightCol: right.col };
}
async function linkMany(table, leftModel, pairs) {
  if (!pairs.length) return 0;
  const { tbl, leftCol, rightCol } = await m2m(table, leftModel);
  table = tbl; // eslint-disable-line no-param-reassign
  let n = 0;
  for (const part of chunks(pairs, 1000)) {
    const values = part.map(() => '(?, ?)').join(',');
    n += await prisma.$executeRawUnsafe(`INSERT IGNORE INTO \`${table}\` (\`${leftCol}\`, \`${rightCol}\`) VALUES ${values}`, ...part.flat());
  }
  return n;
}

// Visible meta: keys not starting with "_" (ACF values exposed as "acf:<name>" when their "_<name>" points to a field key)
function publicMeta(meta, knownKeys = []) {
  const out = [];
  if (!meta) return out;
  let id = 1;
  for (const [k, raw] of meta) {
    if (k.startsWith('_') || knownKeys.includes(k)) continue;
    const v = php(raw);
    const ref = meta.get(`_${k}`);
    const key = ref && String(ref).startsWith('field_') ? `acf:${k}` : k;
    out.push({ id: id++, key, value: v === null ? raw : v });
  }
  return out;
}

const STATUS_MAP = (s) => String(s || '').replace(/^wc-/, '');

// ───────── phases ─────────
async function migrateOptions() {
  log('Options…');
  const names = [...registry.settings.map((s) => s.id), 'woocommerce_gateway_order', 'stylesheet', 'sticky_posts'];
  const rows = await q(`SELECT option_name AS n, option_value AS v FROM ${T('options')} WHERE option_name IN (?)`, [names]);
  for (const r of rows) {
    if (!registry.byId.has(r.n)) continue;
    let v = php(r.v);
    if (v && typeof v === 'object' && !Array.isArray(v)) v = Object.values(v);
    await options.setOption(r.n, v ?? r.v);
  }
  log(`  ${rows.length} options`);

  // WooCommerce email settings (enabled, recipient, subject, heading, additional content)
  const emailIds = Object.keys(require('../email/templates').EMAILS);
  const emailRows = await q(`SELECT option_name AS n, option_value AS v FROM ${T('options')} WHERE option_name IN (?)`, [emailIds.map((id) => `woocommerce_${id}_settings`)]);
  for (const r of emailRows) {
    const v = php(r.v);
    if (v && typeof v === 'object') await options.setOption(r.n, { ...v });
  }
  log(`  ${emailRows.length} email settings`);

  // Payment gateways (woocommerce_<id>_settings)
  const order = php((rows.find((r) => r.n === 'woocommerce_gateway_order') || {}).v) || {};
  const gw = await q(`SELECT option_name AS n, option_value AS v FROM ${T('options')} WHERE option_name LIKE 'woocommerce\\_%\\_settings'`);
  const skip = /^woocommerce_(flat_rate|free_shipping|local_pickup|.*_\d+)_settings$/;
  let g = 0;
  for (const r of gw) {
    if (skip.test(r.n)) continue;
    const id = r.n.replace(/^woocommerce_/, '').replace(/_settings$/, '');
    const s = php(r.v);
    if (!s || typeof s !== 'object' || !('enabled' in s) || !('title' in s)) continue;
    const { enabled, title, description, ...rest } = s;
    await prisma.paymentGateway.upsert({
      where: { id },
      create: { id, title: String(title || id), description: String(description || ''), enabled: yes(enabled), order: parseInt(order[id], 10) || 0, methodTitle: String(title || id), settings: rest },
      update: { title: String(title || id), description: String(description || ''), enabled: yes(enabled), order: parseInt(order[id], 10) || 0, settings: rest },
    });
    g++;
  }
  log(`  ${g} payment gateways`);
}

async function migrateUsers() {
  log('Users…');
  const capKey = `${P}capabilities`;
  const ROLE_ORDER = ['administrator', 'shop_manager', 'editor', 'author', 'contributor', 'customer', 'subscriber'];
  const B = ['first_name', 'last_name', 'company', 'address_1', 'address_2', 'city', 'postcode', 'country', 'state', 'email', 'phone'];
  const known = ['first_name', 'last_name', 'description', 'nickname', capKey, `${P}user_level`, 'paying_customer', 'rich_editing', 'syntax_highlighting', 'comment_shortcuts', 'admin_color', 'use_ssl', 'show_admin_bar_front', 'locale', 'dismissed_wp_pointers', 'session_tokens', 'last_update', 'wc_last_active']
    .concat(B.map((f) => `billing_${f}`), B.map((f) => `shipping_${f}`));
  let total = 0;
  let inserted = 0;
  progressAt = 0;
  for await (const users of batchesOf(`SELECT ID, user_login, user_pass, user_nicename, user_email, user_url, user_registered, display_name FROM ${T('users')} WHERE 1=1`, [], 'ID')) {
    const meta = await metaFor('usermeta', 'user_id', users.map((u) => u.ID));
    const rows = users.map((u) => {
      const m = meta.get(u.ID) || new Map();
      const caps = php(m.get(capKey)) || {};
      const roles = Object.keys(caps).filter((k) => caps[k]);
      const role = ROLE_ORDER.find((r) => roles.includes(r)) || roles[0] || 'subscriber';
      const addr = (type) => Object.fromEntries(B.filter((f) => type === 'billing' || f !== 'email').map((f) => [f, m.get(`${type}_${f}`) || '']));
      return {
        id: u.ID, login: u.user_login, email: (u.user_email || `user${u.ID}@invalid.local`).toLowerCase(), passwordHash: u.user_pass,
        displayName: u.display_name || u.user_login, firstName: m.get('first_name') || '', lastName: m.get('last_name') || '',
        nicename: u.user_nicename || '', url: u.user_url || '', description: m.get('description') || '', role,
        billing: addr('billing'), shipping: addr('shipping'), isPayingCustomer: m.get('paying_customer') === '1',
        meta: publicMeta(m, known).filter((x) => !x.key.startsWith(P)),
        createdAt: gmt(u.user_registered) || new Date(), updatedAt: gmt(u.user_registered) || new Date(),
      };
    });
    // Duplicate emails would violate the unique index — suffix them (checked against the DB, not memory)
    const taken = new Map((await prisma.user.findMany({ where: { email: { in: rows.map((r) => r.email) } }, select: { id: true, email: true } })).map((e) => [e.email, e.id]));
    const seen = new Set();
    for (const r of rows) {
      if ((taken.has(r.email) && taken.get(r.email) !== r.id) || seen.has(r.email)) r.email = r.email.replace('@', `+dup${r.id}@`);
      seen.add(r.email);
    }
    // Same for logins: WordPress has a few double-submitted registrations (same login, consecutive IDs)
    const takenLogin = new Map((await prisma.user.findMany({ where: { login: { in: rows.map((r) => r.login) } }, select: { id: true, login: true } })).map((e) => [e.login.toLowerCase(), e.id]));
    const seenLogin = new Set();
    for (const r of rows) {
      const k = r.login.toLowerCase();
      if ((takenLogin.has(k) && takenLogin.get(k) !== r.id) || seenLogin.has(k)) r.login = `${r.login.slice(0, 50)}-dup${r.id}`;
      seenLogin.add(r.login.toLowerCase());
    }
    inserted += await insertMany('user', rows);
    total += rows.length;
    progress('users', total);
  }
  log(`  ${inserted} new users (${total} in WordPress)`);

  if (await tableExists('woocommerce_api_keys')) {
    const keys = await q(`SELECT * FROM ${T('woocommerce_api_keys')}`);
    const users = await existingIds('user', keys.map((k) => k.user_id));
    const n = await insertMany('apiKey', keys.filter((k) => users.has(k.user_id)).map((k) => ({
      id: k.key_id, userId: k.user_id, description: k.description || '', permissions: k.permissions,
      consumerKey: k.consumer_key, consumerSecret: k.consumer_secret, truncatedKey: k.truncated_key || '', lastAccess: gmt(k.last_access),
    })));
    log(`  ${n} REST API keys (existing ck_/cs_ keys keep working)`);
  }
}

async function migrateMedia() {
  log('Media…');
  let total = 0;
  let inserted = 0;
  progressAt = 0;
  for await (const posts of batchesOf(`SELECT ID, post_title, post_name, post_excerpt, post_content, post_mime_type, post_author, post_date_gmt, post_modified_gmt, guid FROM ${T('posts')} WHERE post_type = 'attachment'`, [], 'ID')) {
    const meta = await metaFor('postmeta', 'post_id', posts.map((x) => x.ID));
    const authors = await existingIds('user', posts.map((x) => x.post_author));
    const rows = posts.map((x) => {
      const m = meta.get(x.ID) || new Map();
      const file = m.get('_wp_attached_file') || String(x.guid).replace(/^.*\/wp-content\/uploads\//, '');
      const md = php(m.get('_wp_attachment_metadata')) || {};
      const isRemote = /^https?:/i.test(file);
      let path = file;
      if (!isRemote && REMOTE_MEDIA && UPLOADS_URL) path = `${UPLOADS_URL}/${file}`;
      return {
        id: x.ID, title: x.post_title || '', slug: x.post_name || '', fileName: String(file).split('/').pop(), path,
        mimeType: x.post_mime_type || 'application/octet-stream', fileSize: parseInt(md.filesize, 10) || 0,
        width: parseInt(md.width, 10) || null, height: parseInt(md.height, 10) || null, altText: m.get('_wp_attachment_image_alt') || '',
        caption: x.post_excerpt || '', description: x.post_content || '', sizes: md.sizes && typeof md.sizes === 'object' ? md.sizes : null,
        authorId: authors.has(x.post_author) ? x.post_author : null,
        createdAt: gmt(x.post_date_gmt) || new Date(), updatedAt: gmt(x.post_modified_gmt) || new Date(),
      };
    });
    inserted += await insertMany('media', rows);
    total += rows.length;
    progress('media', total);
  }
  log(`  ${inserted} new media items (${total} in WordPress)${REMOTE_MEDIA ? ' (remote URLs)' : ' — copy wp-content/uploads/* into server/uploads/'}`);
}

async function termsOf(taxonomy) {
  return q(`SELECT t.term_id AS id, t.name, t.slug, tt.description, tt.parent, tt.term_taxonomy_id AS ttid FROM ${T('terms')} t JOIN ${T('term_taxonomy')} tt ON tt.term_id = t.term_id WHERE tt.taxonomy = ?`, [taxonomy]);
}
async function relationships(ttids) {
  if (!ttids.length) return [];
  return q(`SELECT object_id AS obj, term_taxonomy_id AS ttid FROM ${T('term_relationships')} WHERE term_taxonomy_id IN (?)`, [ttids]);
}

// ── ACF / CPT UI definitions (loaded once per run, merged into the content-type registry) ──
let acfDefs = null;
async function loadAcfDefinitions() {
  if (acfDefs) return acfDefs;
  const acf = require('./acf');
  const ct = require('../../lib/content-types');
  const [defs, groups] = await Promise.all([acf.postTypesFromDb(q, T), acf.fieldGroupsFromDb(q, T)]);
  // Types/fields the WordPress site registers in PHP code (not in its DB) — only when that post type has data
  const codeTypes = [];
  for (const t of ct.CODE_REGISTERED.types) if ((await q(`SELECT 1 FROM ${T('posts')} WHERE post_type = ? LIMIT 1`, [t.name])).length) codeTypes.push(t);
  defs.types.push(...codeTypes.filter((t) => !defs.types.some((d) => d.name === t.name)));
  if (groups.length) {
    const codeGroups = ct.CODE_REGISTERED.field_groups.filter((g) => g.location.flat().every((l) => l.value === 'product' || codeTypes.some((t) => t.name === l.value)));
    groups.push(...codeGroups.filter((g) => !groups.some((x) => x.key === g.key)));
  }
  const reg = await ct.getRegistry();
  if (defs.types.length || defs.taxonomies.length || groups.length) {
    const defaultKeys = new Set(ct.DEFAULTS.field_groups.map((g) => g.key));
    const merge = (list, add, id) => { const m = new Map(list.map((x) => [x[id], x])); for (const a of add) m.set(a[id], { ...(m.get(a[id]) || {}), ...a }); return [...m.values()]; };
    // Real ACF groups from WordPress replace the built-in defaults
    const baseGroups = groups.length ? reg.field_groups.filter((g) => !defaultKeys.has(g.key)) : reg.field_groups;
    try {
      await ct.saveRegistry({
        types: merge(reg.types, defs.types.filter((t) => !ct.BUILTIN_TYPES.includes(t.name)), 'name'),
        taxonomies: merge(reg.taxonomies, defs.taxonomies, 'name'),
        field_groups: merge(baseGroups, groups, 'key'),
      });
      log(`  content types: ${defs.types.length} post types, ${defs.taxonomies.length} taxonomies, ${groups.length} ACF field groups`);
    } catch (e) {
      log(`  ! could not save content types: ${e.message}`);
    }
  }
  const saved = await ct.getRegistry();
  acfDefs = { registry: saved, fields: acf.topLevelFields(saved.field_groups), acf };
  return acfDefs;
}

// Visible meta + nested ACF values ("acf:<name>") for posts and terms
async function contentMeta(m) {
  const { fields, acf } = await loadAcfDefinitions();
  if (!m || !m.size) return [];
  const { keepOnImport } = require('../../lib/product-extras');
  const kept = [...m].filter(([k]) => keepOnImport(k)).map(([key, raw]) => { const v = php(raw); return { key, value: v === null ? raw : v }; });
  let base;
  let acfRows = [];
  if (!fields.length) base = publicMeta(m);
  else {
    const { values, managedKeys } = acf.acfValues(m, fields);
    base = publicMeta(m).filter((x) => !managedKeys.has(x.key.replace(/^acf:/, '')));
    acfRows = Object.entries(values).map(([key, value]) => ({ key: `acf:${key}`, value }));
  }
  let id = base.reduce((n, x) => Math.max(n, x.id || 0), 0);
  // fb_* keys are already public (in base) — don't add them twice
  const have = new Set(base.map((x) => x.key));
  return [...base, ...acfRows.map((x) => ({ id: ++id, ...x })), ...kept.filter((x) => !have.has(x.key)).map((x) => ({ id: ++id, ...x }))];
}

async function migrateCatalogTerms() {
  log('Product categories, tags, shipping classes, attributes…');
  const cats = await termsOf('product_cat');
  const tmeta = await metaFor('termmeta', 'term_id', cats.map((c) => c.id));
  const mediaIds = await existingIds('media', cats.map((c) => parseInt((tmeta.get(c.id) || new Map()).get('thumbnail_id'), 10)).filter(Boolean));
  const catRows = [];
  for (const c of cats) {
    const m = tmeta.get(c.id) || new Map();
    const img = parseInt(m.get('thumbnail_id'), 10);
    const known = new Set(['thumbnail_id', 'display_type', 'order', 'product_count_product_cat']);
    catRows.push({
      id: c.id, name: c.name, slug: c.slug, description: c.description || '', display: m.get('display_type') || 'default',
      imageId: mediaIds.has(img) ? img : null, menuOrder: parseInt(m.get('order'), 10) || 0,
      meta: (await contentMeta(new Map([...m].filter(([k]) => !known.has(k))))),
    });
  }
  await insertMany('productCategory', catRows);
  for (const c of cats.filter((x) => x.parent)) {
    await prisma.productCategory.updateMany({ where: { id: c.id }, data: { parentId: c.parent } });
  }
  log(`  ${cats.length} categories`);

  const brands = await termsOf('product_brand');
  if (brands.length) {
    const bmeta = await metaFor('termmeta', 'term_id', brands.map((b) => b.id));
    const bMedia = await existingIds('media', brands.map((b) => parseInt((bmeta.get(b.id) || new Map()).get('thumbnail_id'), 10)).filter(Boolean));
    const rows = [];
    for (const b of brands) {
      const m = bmeta.get(b.id) || new Map();
      const img = parseInt(m.get('thumbnail_id'), 10);
      rows.push({ id: b.id, name: b.name, slug: b.slug, description: b.description || '', imageId: bMedia.has(img) ? img : null, menuOrder: parseInt(m.get('order'), 10) || 0, meta: await contentMeta(new Map([...m].filter(([k]) => !['thumbnail_id', 'order'].includes(k)))) });
    }
    await insertMany('productBrand', rows);
    for (const b of brands.filter((x) => x.parent)) await prisma.productBrand.updateMany({ where: { id: b.id }, data: { parentId: b.parent } });
  }
  log(`  ${brands.length} brands`);

  const tags = await termsOf('product_tag');
  await insertMany('productTag', tags.map((t) => ({ id: t.id, name: t.name, slug: t.slug, description: t.description || '' })));
  log(`  ${tags.length} tags`);

  const classes = await termsOf('product_shipping_class');
  await insertMany('shippingClass', classes.map((t) => ({ id: t.id, name: t.name, slug: t.slug, description: t.description || '' })));
  log(`  ${classes.length} shipping classes`);

  await migrateAttributeTerms();
}

// Global attributes + their terms (with term meta / ACF, e.g. pa_manufacturer brand_image)
async function migrateAttributeTerms() {
  const attrs = await q(`SELECT * FROM ${T('woocommerce_attribute_taxonomies')}`);
  await insertMany('attribute', attrs.map((a) => ({
    id: a.attribute_id, name: a.attribute_label || a.attribute_name, slug: a.attribute_name, type: a.attribute_type || 'select',
    orderBy: a.attribute_orderby || 'menu_order', hasArchives: a.attribute_public === 1,
  })));
  for (const a of attrs) {
    const terms = await termsOf(`pa_${a.attribute_name}`);
    const tm = await metaFor('termmeta', 'term_id', terms.map((t) => t.id));
    const termRows = [];
    for (const t of terms) {
      const m = tm.get(t.id) || new Map();
      const orderKeys = ['order', `order_pa_${a.attribute_name}`];
      termRows.push({
        id: t.id, attributeId: a.attribute_id, name: t.name, slug: t.slug, description: t.description || '',
        menuOrder: parseInt(m.get('order') ?? m.get(`order_pa_${a.attribute_name}`), 10) || 0,
        meta: await contentMeta(new Map([...m].filter(([k]) => !orderKeys.includes(k)))),
      });
    }
    await insertMany('attributeTerm', termRows);
    if (UPDATE || ONLY) {
      for (const r of termRows) if (r.meta.length) await prisma.attributeTerm.updateMany({ where: { id: r.id }, data: { meta: r.meta } });
    }
  }
  log(`  ${attrs.length} global attributes`);
}

async function migrateProducts() {
  log('Products…');
  // Small lookup sets (terms/attributes) are loaded once; products, meta and relationships per batch
  const typeTerms = await termsOf('product_type');
  const visTerms = await termsOf('product_visibility');
  const cats = await termsOf('product_cat');
  const tags = await termsOf('product_tag');
  const classes = await termsOf('product_shipping_class');
  const brandTerms = await termsOf('product_brand');
  const brandTtids = new Set(brandTerms.map((b) => b.ttid));
  const attrs = await q(`SELECT attribute_id, attribute_name, attribute_label FROM ${T('woocommerce_attribute_taxonomies')}`);
  const attrTerms = new Map(); // taxonomy -> terms
  for (const a of attrs) attrTerms.set(`pa_${a.attribute_name}`, await termsOf(`pa_${a.attribute_name}`));
  const allTerms = [...typeTerms, ...visTerms, ...cats, ...tags, ...classes, ...brandTerms, ...[...attrTerms.values()].flat()];
  const ttidToTerm = new Map(allTerms.map((t) => [t.ttid, t]));
  const typeSet = new Set(typeTerms.map((t) => t.ttid));
  const visTtids = new Set(visTerms.map((t) => t.ttid));
  const catTtids = new Set(cats.map((c) => c.ttid));
  const tagTtids = new Set(tags.map((t) => t.ttid));
  const classTtids = new Set(classes.map((c) => c.ttid));
  const termSlugToName = new Map(); // `${taxonomy}|${slug}` -> name
  for (const [tax, list] of attrTerms) for (const t of list) termSlugToName.set(`${tax}|${t.slug}`, t.name);
  const attrByTax = new Map(attrs.map((a) => [`pa_${a.attribute_name}`, a]));
  const attrTtids = new Map([...attrTerms].map(([tax, list]) => [tax, new Set(list.map((t) => t.ttid))]));
  const KNOWN = ['total_sales'];
  const { syncVariableParent } = require('../product');
  const counts = { products: 0, variations: 0, images: 0, attributes: 0, catLinks: 0, tagLinks: 0, brandLinks: 0, seen: 0, updated: 0 };
  progressAt = 0;

  for (const postType of ['product', 'product_variation']) {
    const isVar = postType === 'product_variation';
    for await (const posts of batchesOf(`SELECT ID, post_title, post_name, post_content, post_excerpt, post_status, post_parent, menu_order, comment_status, post_type, post_date_gmt, post_modified_gmt FROM ${T('posts')} WHERE post_type = ? AND post_status NOT IN ('auto-draft','inherit')`, [postType], 'ID')) {
      const ids = posts.map((x) => x.ID);
      const meta = await metaFor('postmeta', 'post_id', ids);
      const termsByObj = new Map();
      for (const r of await relationshipsOf(ids)) {
        const t = ttidToTerm.get(r.ttid);
        if (!t) continue;
        if (!termsByObj.has(r.obj)) termsByObj.set(r.obj, []);
        termsByObj.get(r.obj).push(t);
      }
      const parentsOk = isVar ? await existingIds('product', posts.map((x) => x.post_parent)) : null;
      const imageCandidates = [];
      for (const x of posts) { const m = meta.get(x.ID) || new Map(); imageCandidates.push(parseInt(m.get('_thumbnail_id'), 10), ...csvIds(m.get('_product_image_gallery'))); }
      const mediaOk = await existingIds('media', imageCandidates.filter(Boolean));
      const products = [];
      const images = [];
      const productAttrs = [];
      const catPairs = [];
      const tagPairs = [];
      const brandPairs = [];

      for (const x of posts) {
        const m = meta.get(x.ID) || new Map();
        const objTerms = termsByObj.get(x.ID) || [];
        if (isVar && !parentsOk.has(x.post_parent)) continue; // orphan variation
        const typeTerm = objTerms.find((t) => typeSet.has(t.ttid));
        const vis = new Set(objTerms.filter((t) => visTtids.has(t.ttid)).map((t) => t.slug));
        let catalogVisibility = 'visible';
        if (vis.has('exclude-from-catalog') && vis.has('exclude-from-search')) catalogVisibility = 'hidden';
        else if (vis.has('exclude-from-catalog')) catalogVisibility = 'search';
        else if (vis.has('exclude-from-search')) catalogVisibility = 'catalog';
        const cls = objTerms.find((t) => classTtids.has(t.ttid));
        const files = php(m.get('_downloadable_files')) || {};
        let variationAttributes = null;
        if (isVar) {
          variationAttributes = [];
          for (const [k, v] of m) {
            if (!k.startsWith('attribute_')) continue;
            const tax = k.slice(10);
            const a = attrByTax.get(tax);
            if (a) variationAttributes.push({ id: a.attribute_id, name: a.attribute_label || a.attribute_name, option: v ? termSlugToName.get(`${tax}|${v}`) || v : '' });
            else variationAttributes.push({ id: 0, name: tax.replace(/-/g, ' ').replace(/^\w/, (c) => c.toUpperCase()), option: v || '' });
          }
        }
        const defaults = php(m.get('_default_attributes'));
        const defaultAttributes = defaults && typeof defaults === 'object'
          ? Object.entries(defaults).map(([tax, slug]) => {
            const a = attrByTax.get(tax);
            return { id: a ? a.attribute_id : 0, name: a ? a.attribute_label || a.attribute_name : tax, option: a ? termSlugToName.get(`${tax}|${slug}`) || slug : slug };
          })
          : null;
        let status = x.post_status;
        if (isVar) status = x.post_status === 'private' ? 'private' : 'publish';
        products.push({
          id: x.ID, type: isVar ? 'variation' : (typeTerm ? typeTerm.slug : 'simple'), parentId: isVar ? x.post_parent : null,
          name: x.post_title || '', slug: x.post_name || String(x.ID), status, featured: vis.has('featured'), catalogVisibility,
          description: isVar ? m.get('_variation_description') || '' : x.post_content || '', shortDescription: isVar ? '' : x.post_excerpt || '',
          sku: (m.get('_sku') || '').trim() || null,
          globalUniqueId: (m.get('_global_unique_id') || '').trim() || null,
          price: num(m.get('_price')), regularPrice: num(m.get('_regular_price')), salePrice: num(m.get('_sale_price')),
          priceText: rawPrice(m.get('_price')), regularPriceText: rawPrice(m.get('_regular_price')), salePriceText: rawPrice(m.get('_sale_price')),
          dateOnSaleFrom: ts(m.get('_sale_price_dates_from')), dateOnSaleTo: ts(m.get('_sale_price_dates_to')),
          virtual: yes(m.get('_virtual')), downloadable: yes(m.get('_downloadable')),
          downloads: Object.entries(files).map(([id, f]) => ({ id, name: f.name || '', file: f.file || '' })),
          downloadLimit: parseInt(m.get('_download_limit'), 10) || -1, downloadExpiry: parseInt(m.get('_download_expiry'), 10) || -1,
          externalUrl: m.get('_product_url') || '', buttonText: m.get('_button_text') || '',
          taxStatus: m.get('_tax_status') || 'taxable', taxClass: m.get('_tax_class') === 'parent' ? '' : m.get('_tax_class') || '',
          manageStock: yes(m.get('_manage_stock')),
          stockQuantity: m.get('_stock') !== undefined && m.get('_stock') !== null && m.get('_stock') !== '' ? Math.round(Number(m.get('_stock'))) : null,
          stockStatus: m.get('_stock_status') || 'instock', backorders: m.get('_backorders') || 'no',
          lowStockAmount: m.get('_low_stock_amount') ? parseInt(m.get('_low_stock_amount'), 10) : null, soldIndividually: yes(m.get('_sold_individually')),
          weight: m.get('_weight') || '', length: m.get('_length') || '', width: m.get('_width') || '', height: m.get('_height') || '',
          shippingClassId: cls ? cls.id : null, reviewsAllowed: x.comment_status === 'open',
          averageRating: num(m.get('_wc_average_rating')) || 0,
          ratingCount: (() => { const rc = php(m.get('_wc_rating_count')); return rc && typeof rc === 'object' ? Object.values(rc).reduce((a, b) => a + Number(b), 0) : parseInt(rc, 10) || 0; })(),
          totalSales: parseInt(m.get('total_sales'), 10) || 0, purchaseNote: m.get('_purchase_note') || '', menuOrder: x.menu_order || 0,
          upsellIds: toArr(m.get('_upsell_ids')).map(Number), crossSellIds: toArr(m.get('_crosssell_ids')).map(Number), groupedProducts: toArr(m.get('_children')).map(Number),
          variationAttributes, defaultAttributes,
          meta: (await contentMeta(m)).filter((y) => !y.key.startsWith('attribute_') && !KNOWN.includes(y.key)),
          createdAt: gmt(x.post_date_gmt) || new Date(), updatedAt: gmt(x.post_modified_gmt) || new Date(),
        });
        const imgIds = [parseInt(m.get('_thumbnail_id'), 10), ...csvIds(m.get('_product_image_gallery'))].filter((y) => y && mediaOk.has(y));
        [...new Set(imgIds)].forEach((mediaId, position) => images.push({ productId: x.ID, mediaId, position }));
        if (!isVar) {
          for (const t of objTerms) {
            if (catTtids.has(t.ttid)) catPairs.push([x.ID, t.id]);
            if (tagTtids.has(t.ttid)) tagPairs.push([x.ID, t.id]);
            if (brandTtids.has(t.ttid)) brandPairs.push([x.ID, t.id]);
          }
          const pa = php(m.get('_product_attributes')) || {};
          Object.values(pa).forEach((a, i) => {
            if (!a || typeof a !== 'object') return;
            const isTax = yes(String(a.is_taxonomy));
            let options;
            let attributeId = 0;
            let name = a.name;
            if (isTax) {
              const g = attrByTax.get(a.name);
              attributeId = g ? g.attribute_id : 0;
              name = g ? g.attribute_label || g.attribute_name : a.name;
              const tt = attrTtids.get(a.name) || new Set();
              options = objTerms.filter((t) => tt.has(t.ttid)).map((t) => t.name);
            } else {
              options = String(a.value || '').split('|').map((v) => v.trim()).filter(Boolean);
            }
            productAttrs.push({ productId: x.ID, attributeId, name: name || '', position: parseInt(a.position, 10) || i, visible: yes(String(a.is_visible)), variation: yes(String(a.is_variation)), options });
          });
        }
      }
      // Duplicate SKUs would break the unique index: checked against the DB + this batch
      const skuRows = await prisma.product.findMany({ where: { sku: { in: products.map((y) => y.sku).filter(Boolean) } }, select: { id: true, sku: true } });
      const skuOwner = new Map(skuRows.map((r) => [r.sku, r.id]));
      for (const y of products) {
        if (!y.sku) continue;
        if (skuOwner.has(y.sku) && skuOwner.get(y.sku) !== y.id) { log(`  ! duplicate SKU "${y.sku}" on #${y.id} — cleared`); y.sku = null; } else skuOwner.set(y.sku, y.id);
      }
      const already = UPDATE ? await existingIds('product', products.map((y) => y.id)) : new Set();
      const n = await insertMany('product', products);
      if (isVar) counts.variations += n; else counts.products += n;
      // --update: refresh fields + meta of products that were imported before (re-sync / cutover)
      for (const y of products.filter((p) => already.has(p.id))) {
        const { id, createdAt, ...data } = y;
        await prisma.product.update({ where: { id }, data });
        counts.updated++;
      }
      counts.images += await insertMany('productImage', images);
      // Attributes have no natural key: only add them for products that have none yet (re-runs stay clean)
      const withAttrs = new Set((await prisma.productAttribute.findMany({ where: { productId: { in: ids } }, select: { productId: true }, distinct: ['productId'] })).map((r) => r.productId));
      counts.attributes += await insertMany('productAttribute', productAttrs.filter((a) => !withAttrs.has(a.productId)));
      counts.catLinks += await linkMany('_ProductToCategory', 'Product', catPairs);
      counts.tagLinks += await linkMany('_ProductToTag', 'Product', tagPairs);
      if (brandPairs.length) counts.brandLinks += await linkMany('_ProductToBrand', 'Product', brandPairs);
      // Variable parents store several _price rows in WC — recompute from variations
      if (isVar) for (const pid of new Set(products.map((y) => y.parentId))) await syncVariableParent(pid);
      counts.seen += posts.length;
      progress('products & variations', counts.seen);
    }
  }
  log(`  ${counts.products} products, ${counts.variations} variations, ${counts.images} images, ${counts.attributes} attributes${UPDATE ? `, ${counts.updated} existing updated` : ''}`);
  log(`  ${counts.catLinks} category links, ${counts.tagLinks} tag links, ${counts.brandLinks} brand links`);

  // Reviews (comments on products), batched
  const statusOf = (a) => ({ 1: 'approved', 0: 'hold', spam: 'spam', trash: 'trash' }[a] || 'hold');
  let nReviews = 0;
  for await (const reviews of batchesOf(`SELECT c.comment_ID, c.comment_post_ID, c.comment_author, c.comment_author_email, c.comment_content, c.comment_approved, c.comment_date_gmt FROM ${T('comments')} c JOIN ${T('posts')} p ON p.ID = c.comment_post_ID AND p.post_type = 'product' WHERE c.comment_type IN ('review','','comment')`, [], 'c.comment_ID')) {
    const cm = await metaFor('commentmeta', 'comment_id', reviews.map((r) => r.comment_ID));
    const productsOk = await existingIds('product', reviews.map((r) => r.comment_post_ID));
    nReviews += await insertMany('productReview', reviews.filter((r) => productsOk.has(r.comment_post_ID)).map((r) => {
      const m = cm.get(r.comment_ID) || new Map();
      return {
        id: r.comment_ID, productId: r.comment_post_ID, status: statusOf(String(r.comment_approved)), reviewer: r.comment_author || '',
        reviewerEmail: r.comment_author_email || '', review: r.comment_content || '', rating: parseInt(m.get('rating'), 10) || 0,
        verified: m.get('verified') === '1', createdAt: gmt(r.comment_date_gmt) || new Date(),
      };
    }));
  }
  log(`  ${nReviews} reviews`);
}

async function migrateCoupons() {
  log('Coupons…');
  const one = (m, k) => (m.get(k) || [])[0];
  let inserted = 0;
  let usages = 0;
  // Duplicate codes: keep the one WooCommerce applies — published first, then the newest
  const winner = new Map();
  for (const c of await q(`SELECT ID, LOWER(TRIM(post_title)) AS code FROM ${T('posts')} WHERE post_type = 'shop_coupon' AND post_status NOT IN ('auto-draft','trash') ORDER BY (post_status = 'publish') DESC, post_date DESC, ID DESC`)) {
    if (c.code && !winner.has(c.code)) winner.set(c.code, c.ID);
  }
  for await (const posts of batchesOf(`SELECT ID, post_title, post_excerpt, post_status, post_date_gmt, post_modified_gmt FROM ${T('posts')} WHERE post_type = 'shop_coupon' AND post_status NOT IN ('auto-draft')`, [], 'ID')) {
    const meta = await metaFor('postmeta', 'post_id', posts.map((x) => x.ID), { all: true });
    const codes = posts.map((x) => String(x.post_title || '').trim().toLowerCase()).filter(Boolean);
    const existing = await prisma.coupon.findMany({ where: { code: { in: codes } }, select: { id: true, code: true } });
    // An earlier import may have taken the wrong duplicate — replace it with the winner
    const wrong = existing.filter((c) => winner.has(c.code) && winner.get(c.code) !== c.id && posts.some((x) => x.ID === winner.get(c.code)));
    if (wrong.length) {
      await prisma.couponUsage.deleteMany({ where: { couponId: { in: wrong.map((c) => c.id) } } });
      await prisma.coupon.deleteMany({ where: { id: { in: wrong.map((c) => c.id) } } });
      log(`  replaced ${wrong.length} duplicate-code coupons with the published/newest one (${wrong.map((c) => c.code).join(', ')})`);
    }
    const taken = new Set(existing.filter((c) => !wrong.includes(c)).map((c) => c.code));
    const rows = [];
    const usageRows = [];
    for (const x of posts) {
      const m = meta.get(x.ID) || new Map();
      const code = String(x.post_title || '').trim().toLowerCase();
      if (!code || taken.has(code) || (winner.has(code) && winner.get(code) !== x.ID)) continue;
      taken.add(code);
      const int = (k) => { const v = parseInt(one(m, k), 10); return v > 0 ? v : null; };
      rows.push({
        id: x.ID, code, status: x.post_status, description: x.post_excerpt || '',
        amount: num(one(m, 'coupon_amount')) || 0, discountType: one(m, 'discount_type') || 'fixed_cart',
        dateExpires: ts(one(m, 'date_expires')) || (one(m, 'expiry_date') ? gmt(`${one(m, 'expiry_date')} 23:59:59`) : null),
        usageCount: parseInt(one(m, 'usage_count'), 10) || 0, individualUse: yes(one(m, 'individual_use')),
        productIds: csvIds(one(m, 'product_ids')), excludedProductIds: csvIds(one(m, 'exclude_product_ids')),
        usageLimit: int('usage_limit'), usageLimitPerUser: int('usage_limit_per_user'), limitUsageToXItems: int('limit_usage_to_x_items'),
        freeShipping: yes(one(m, 'free_shipping')),
        productCategories: toArr(one(m, 'product_categories')).map(Number), excludedProductCategories: toArr(one(m, 'exclude_product_categories')).map(Number),
        excludeSaleItems: yes(one(m, 'exclude_sale_items')),
        minimumAmount: num(one(m, 'minimum_amount')), maximumAmount: num(one(m, 'maximum_amount')),
        emailRestrictions: toArr(one(m, 'customer_email')).map((e) => String(e).toLowerCase()),
        createdAt: gmt(x.post_date_gmt) || new Date(), updatedAt: gmt(x.post_modified_gmt) || new Date(),
      });
      // "_used_by" (one meta row per use) → CouponUsage rows
      for (const u of m.get('_used_by') || []) usageRows.push({ couponId: x.ID, usedBy: String(u).toLowerCase().slice(0, 191) });
    }
    inserted += await insertMany('coupon', rows);
    usages += await insertMany('couponUsage', usageRows);
  }
  log(`  ${inserted} coupons, ${usages} coupon usages`);
}

async function migrateTaxesAndShipping() {
  log('Tax rates & shipping zones…');
  if (await tableExists('wc_tax_rate_classes')) {
    const cls = await q(`SELECT name, slug FROM ${T('wc_tax_rate_classes')}`);
    await insertMany('taxClass', cls.map((c) => ({ slug: c.slug, name: c.name })));
  } else {
    const o = await q(`SELECT option_value AS v FROM ${T('options')} WHERE option_name = 'woocommerce_tax_classes'`);
    const names = String((o[0] || {}).v || '').split('\n').map((s) => s.trim()).filter(Boolean);
    await insertMany('taxClass', names.map((n) => ({ slug: n.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name: n })));
  }
  const rates = await q(`SELECT * FROM ${T('woocommerce_tax_rates')}`);
  const locs = await q(`SELECT * FROM ${T('woocommerce_tax_rate_locations')}`);
  await insertMany('taxRate', rates.map((r) => ({
    id: r.tax_rate_id, country: r.tax_rate_country || '', state: r.tax_rate_state || '', rate: Number(r.tax_rate) || 0,
    name: r.tax_rate_name || '', priority: r.tax_rate_priority || 1, compound: r.tax_rate_compound === 1, shipping: r.tax_rate_shipping === 1,
    order: r.tax_rate_order || 0, class: r.tax_rate_class || 'standard',
    postcodes: locs.filter((l) => l.tax_rate_id === r.tax_rate_id && l.location_type === 'postcode').map((l) => l.location_code),
    cities: locs.filter((l) => l.tax_rate_id === r.tax_rate_id && l.location_type === 'city').map((l) => l.location_code),
  })));
  log(`  ${rates.length} tax rates`);

  const zones = await q(`SELECT * FROM ${T('woocommerce_shipping_zones')}`);
  await insertMany('shippingZone', zones.map((z) => ({ id: z.zone_id, name: z.zone_name, order: z.zone_order || 0 })));
  const zl = await q(`SELECT * FROM ${T('woocommerce_shipping_zone_locations')}`);
  if (await prisma.shippingZoneLocation.count() === 0) {
    await insertMany('shippingZoneLocation', zl.filter((l) => zones.some((z) => z.zone_id === l.zone_id)).map((l) => ({ zoneId: l.zone_id, code: l.location_code, type: l.location_type })));
  }
  const zm = await q(`SELECT * FROM ${T('woocommerce_shipping_zone_methods')}`);
  const settingRows = zm.length ? await q(`SELECT option_name AS n, option_value AS v FROM ${T('options')} WHERE option_name IN (?)`, [zm.map((m) => `woocommerce_${m.method_id}_${m.instance_id}_settings`)]) : [];
  const settingMap = new Map(settingRows.map((r) => [r.n, php(r.v) || {}]));
  await insertMany('shippingZoneMethod', zm.filter((m) => m.zone_id === 0 || zones.some((z) => z.zone_id === m.zone_id)).map((m) => ({
    instanceId: m.instance_id, zoneId: m.zone_id || null, methodId: m.method_id, order: m.method_order || 0, enabled: m.is_enabled === 1,
    settings: settingMap.get(`woocommerce_${m.method_id}_${m.instance_id}_settings`) || {},
  })));
  log(`  ${zones.length} shipping zones, ${zm.length} methods`);
}

// ───────── Orders (legacy posts or HPOS) ─────────
const ADDR = ['first_name', 'last_name', 'company', 'address_1', 'address_2', 'city', 'state', 'postcode', 'country', 'email', 'phone'];

async function orderItemsFor(orderIds) {
  const items = [];
  for (const part of chunks(orderIds, 1000)) {
    const rows = await q(`SELECT order_item_id AS id, order_item_name AS name, order_item_type AS type, order_id FROM ${T('woocommerce_order_items')} WHERE order_id IN (?)`, [part]);
    const im = await metaFor('woocommerce_order_itemmeta', 'order_item_id', rows.map((r) => r.id));
    for (const r of rows) {
      const m = im.get(r.id) || new Map();
      const g = (k) => m.get(k);
      const taxData = (k) => { const v = php(g(k)) || {}; return v; };
      const vmeta = [];
      let mid = 1;
      for (const [k, v] of m) if (!k.startsWith('_') && !['method_id', 'instance_id', 'cost', 'total_tax', 'taxes', 'discount_amount', 'discount_amount_tax', 'rate_id', 'label', 'compound', 'tax_amount', 'shipping_tax_amount', 'rate_percent', 'coupon_data', 'coupon_info'].includes(k)) vmeta.push({ id: mid++, key: k, value: php(v) ?? v });
      const base = { id: r.id, orderId: r.order_id, name: r.name || '', meta: vmeta };
      if (r.type === 'line_item') {
        const td = taxData('_line_tax_data');
        const qty = parseInt(g('_qty'), 10) || 0;
        const subtotal = num(g('_line_subtotal')) || 0;
        items.push({
          ...base, type: 'line_item', productId: parseInt(g('_product_id'), 10) || null, variationId: parseInt(g('_variation_id'), 10) || null,
          quantity: qty, taxClass: g('_tax_class') || '', subtotal, subtotalTax: num(g('_line_subtotal_tax')) || 0,
          total: num(g('_line_total')) || 0, totalTax: num(g('_line_tax')) || 0, price: qty ? subtotal / qty : 0,
          taxes: Object.keys(td.total || {}).map((id) => ({ id: Number(id), total: String(td.total[id]), subtotal: String((td.subtotal || {})[id] ?? '') })),
        });
      } else if (r.type === 'shipping') {
        const tx = (php(g('taxes')) || {}).total || {};
        items.push({ ...base, type: 'shipping', methodId: g('method_id') || '', instanceId: String(g('instance_id') || ''), total: num(g('cost')) || 0, totalTax: num(g('total_tax')) || 0, taxes: Object.keys(tx).map((id) => ({ id: Number(id), total: String(tx[id]), subtotal: '' })) });
      } else if (r.type === 'fee') {
        const td = taxData('_line_tax_data');
        items.push({ ...base, type: 'fee', taxClass: g('_tax_class') || '', total: num(g('_line_total')) || 0, totalTax: num(g('_line_tax')) || 0, taxes: Object.keys(td.total || {}).map((id) => ({ id: Number(id), total: String(td.total[id]), subtotal: '' })), meta: [...vmeta, { id: mid++, key: '_tax_status', value: g('_tax_status') || 'taxable' }] });
      } else if (r.type === 'coupon') {
        items.push({ ...base, type: 'coupon', code: String(r.name || '').toLowerCase(), discount: num(g('discount_amount')) || 0, discountTax: num(g('discount_amount_tax')) || 0 });
      } else if (r.type === 'tax') {
        items.push({ ...base, type: 'tax', rateId: parseInt(g('rate_id'), 10) || null, rateCode: r.name || '', ratePercent: num(g('rate_percent')) || 0, compound: g('compound') === '1', total: num(g('tax_amount')) || 0, shippingTaxTotal: num(g('shipping_tax_amount')) || 0, meta: [{ id: 1, key: 'label', value: g('label') || '' }] });
      }
    }
  }
  return items;
}

// Shipping and tax inside a refund (WooCommerce stores them negative on the refund), for analytics returns
function refundSplit(m, op, row) {
  const abs = (v) => Math.abs(num(v) || 0);
  const shipping = op ? abs(op.shipping_total_amount) : abs(m.get('_order_shipping'));
  const tax = op ? abs(row && row.tax_amount) : abs(m.get('_order_tax')) + abs(m.get('_order_shipping_tax'));
  return { shippingTotal: shipping, taxTotal: tax };
}

async function migrateOrders() {
  log('Orders…');
  const hposOpt = await q(`SELECT option_value AS v FROM ${T('options')} WHERE option_name = 'woocommerce_custom_orders_table_enabled'`);
  const useHpos = (hposOpt[0] || {}).v === 'yes' && await tableExists('wc_orders');
  log(`  source: ${useHpos ? 'HPOS (wc_orders)' : 'legacy (wp_posts)'} — importing in batches of ${BATCH}`);
  const { billingCols, rebuildAll } = require('../order-stats');
  const internal = (reduced, sales, coupons) => [
    ...(reduced ? [{ id: 9001, key: '_order_stock_reduced', value: 'yes' }] : []),
    ...(sales ? [{ id: 9002, key: '_recorded_sales', value: 'yes' }] : []),
    ...(coupons ? [{ id: 9003, key: '_recorded_coupon_usage_counts', value: 'yes' }] : []),
  ];
  const counts = { orders: 0, refunds: 0, items: 0, notes: 0, seen: 0 };
  const firstNewId = { value: null };
  progressAt = 0;

  async function saveBatch(orders, refunds) {
    const customers = await existingIds('user', orders.map((o) => o.customerId));
    for (const o of orders) {
      if (o.customerId && !customers.has(o.customerId)) o.customerId = null;
      Object.assign(o, billingCols(o.billing));
    }
    counts.orders += await insertMany('order', orders);
    const ids = orders.map((o) => o.id);
    if (firstNewId.value === null && ids.length) firstNewId.value = ids[0];
    const present = await existingIds('order', [...ids, ...refunds.map((r) => r.orderId)]);
    const keep = refunds.filter((r) => present.has(r.orderId));
    counts.refunds += await insertMany('orderRefund', keep);
    // Refunds imported before the shipping/tax split existed: fill it in
    for (const r of keep) {
      if (r.shippingTotal || r.taxTotal) await prisma.orderRefund.updateMany({ where: { id: r.id, shippingTotal: 0, taxTotal: 0 }, data: { shippingTotal: r.shippingTotal, taxTotal: r.taxTotal } });
    }
    counts.items += await insertMany('orderItem', await orderItemsFor(ids));
    // Order notes for this batch only
    const notes = ids.length ? await q(`SELECT comment_ID, comment_post_ID, comment_author, comment_content, comment_date_gmt FROM ${T('comments')} WHERE comment_type = 'order_note' AND comment_post_ID IN (?)`, [ids]) : [];
    const nm = await metaFor('commentmeta', 'comment_id', notes.map((x) => x.comment_ID));
    counts.notes += await insertMany('orderNote', notes.map((x) => ({
      id: x.comment_ID, orderId: x.comment_post_ID, note: x.comment_content || '', author: x.comment_author || 'system',
      customerNote: (nm.get(x.comment_ID) || new Map()).get('is_customer_note') === '1', createdAt: gmt(x.comment_date_gmt) || new Date(),
    })));
    counts.seen += orders.length;
    progress('orders', counts.seen);
  }

  if (useHpos) {
    for await (const rows of batchesOf(`SELECT * FROM ${T('wc_orders')} WHERE type = 'shop_order' AND status NOT IN ('auto-draft','trash')`, [], 'id')) {
      const ids = rows.map((r) => r.id);
      const addrs = new Map();
      const ops = new Map();
      for (const a of await q(`SELECT * FROM ${T('wc_order_addresses')} WHERE order_id IN (?)`, [ids])) {
        if (!addrs.has(a.order_id)) addrs.set(a.order_id, {});
        addrs.get(a.order_id)[a.address_type] = Object.fromEntries(ADDR.filter((f) => a.address_type === 'billing' || f !== 'email').map((f) => [f, a[f] || '']));
      }
      for (const o of await q(`SELECT * FROM ${T('wc_order_operational_data')} WHERE order_id IN (?)`, [ids])) ops.set(o.order_id, o);
      const meta = await metaFor('wc_orders_meta', 'order_id', ids);
      const orders = rows.map((r) => {
        const m = meta.get(r.id) || new Map();
        const op = ops.get(r.id) || {};
        const a = addrs.get(r.id) || {};
        return {
          id: r.id, parentId: r.parent_order_id || 0, number: m.get('_order_number') || String(r.id), orderKey: op.order_key || '', createdVia: op.created_via || '',
          version: op.woocommerce_version || '', status: STATUS_MAP(r.status), currency: r.currency || 'USD', pricesIncludeTax: op.prices_include_tax === 1,
          discountTotal: num(op.discount_total_amount) || 0, discountTax: num(op.discount_tax_amount) || 0, shippingTotal: num(op.shipping_total_amount) || 0,
          shippingTax: num(op.shipping_tax_amount) || 0, cartTax: (num(r.tax_amount) || 0) - (num(op.shipping_tax_amount) || 0), total: num(r.total_amount) || 0, totalTax: num(r.tax_amount) || 0,
          customerId: r.customer_id || null, customerIpAddress: r.ip_address || '', customerUserAgent: r.user_agent || '', customerNote: r.customer_note || '',
          billing: a.billing || Object.fromEntries(ADDR.map((f) => [f, ''])), shipping: a.shipping || Object.fromEntries(ADDR.filter((f) => f !== 'email').map((f) => [f, ''])),
          paymentMethod: r.payment_method || '', paymentMethodTitle: r.payment_method_title || '', transactionId: r.transaction_id || '',
          datePaid: gmt(op.date_paid_gmt), dateCompleted: gmt(op.date_completed_gmt), cartHash: op.cart_hash || '',
          meta: [...publicMeta(m), ...internal(op.order_stock_reduced === 1, op.recorded_sales === 1, op.coupon_usages_are_counted === 1)],
          createdAt: gmt(r.date_created_gmt) || new Date(), updatedAt: gmt(r.date_updated_gmt) || new Date(),
        };
      });
      const refundRows = await q(`SELECT * FROM ${T('wc_orders')} WHERE type = 'shop_order_refund' AND parent_order_id IN (?)`, [ids]);
      const rm = await metaFor('wc_orders_meta', 'order_id', refundRows.map((r) => r.id));
      const refundOps = new Map();
      if (refundRows.length) for (const o of await q(`SELECT * FROM ${T('wc_order_operational_data')} WHERE order_id IN (?)`, [refundRows.map((r) => r.id)])) refundOps.set(o.order_id, o);
      const refunds = refundRows.map((r) => {
        const m = rm.get(r.id) || new Map();
        return { id: r.id, orderId: r.parent_order_id, amount: Math.abs(num(m.get('_refund_amount')) ?? num(r.total_amount) ?? 0), ...refundSplit(m, refundOps.get(r.id), r), reason: m.get('_refund_reason') || '', refundedBy: parseInt(m.get('_refunded_by'), 10) || 0, refundedPayment: yes(m.get('_refunded_payment')), createdAt: gmt(r.date_created_gmt) || new Date() };
      });
      await saveBatch(orders, refunds);
    }
  } else {
    for await (const rows of batchesOf(`SELECT ID, post_status, post_parent, post_excerpt, post_date_gmt, post_modified_gmt FROM ${T('posts')} WHERE post_type = 'shop_order' AND post_status NOT IN ('auto-draft','trash')`, [], 'ID')) {
      const ids = rows.map((r) => r.ID);
      const meta = await metaFor('postmeta', 'post_id', ids);
      const orders = rows.map((r) => {
        const m = meta.get(r.ID) || new Map();
        const g = (k) => m.get(k);
        const addr = (type) => Object.fromEntries(ADDR.filter((f) => type === 'billing' || f !== 'email').map((f) => [f, g(`_${type}_${f}`) || '']));
        const orderTax = num(g('_order_tax')) || 0;
        const shipTax = num(g('_order_shipping_tax')) || 0;
        return {
          id: r.ID, parentId: r.post_parent || 0, number: g('_order_number') || String(r.ID), orderKey: g('_order_key') || '', createdVia: g('_created_via') || '',
          version: g('_order_version') || '', status: STATUS_MAP(r.post_status), currency: g('_order_currency') || 'USD', pricesIncludeTax: yes(g('_prices_include_tax')),
          discountTotal: num(g('_cart_discount')) || 0, discountTax: num(g('_cart_discount_tax')) || 0, shippingTotal: num(g('_order_shipping')) || 0, shippingTax: shipTax,
          cartTax: orderTax, total: num(g('_order_total')) || 0, totalTax: orderTax + shipTax,
          customerId: parseInt(g('_customer_user'), 10) || null, customerIpAddress: g('_customer_ip_address') || '', customerUserAgent: g('_customer_user_agent') || '', customerNote: r.post_excerpt || '',
          billing: addr('billing'), shipping: addr('shipping'), paymentMethod: g('_payment_method') || '', paymentMethodTitle: g('_payment_method_title') || '', transactionId: g('_transaction_id') || '',
          datePaid: ts(g('_date_paid')) || ts(g('_paid_date')), dateCompleted: ts(g('_date_completed')) || ts(g('_completed_date')), cartHash: g('_cart_hash') || '',
          meta: [...publicMeta(m), ...internal(yes(g('_order_stock_reduced')), yes(g('_recorded_sales')), yes(g('_recorded_coupon_usage_counts')))],
          createdAt: gmt(r.post_date_gmt) || new Date(), updatedAt: gmt(r.post_modified_gmt) || new Date(),
        };
      });
      const refundPosts = await q(`SELECT ID, post_parent, post_excerpt, post_date_gmt FROM ${T('posts')} WHERE post_type = 'shop_order_refund' AND post_parent IN (?)`, [ids]);
      const rm = await metaFor('postmeta', 'post_id', refundPosts.map((r) => r.ID));
      const refunds = refundPosts.map((r) => {
        const m = rm.get(r.ID) || new Map();
        return { id: r.ID, orderId: r.post_parent, amount: Math.abs(num(m.get('_refund_amount')) || 0), ...refundSplit(m), reason: m.get('_refund_reason') || r.post_excerpt || '', refundedBy: parseInt(m.get('_refunded_by'), 10) || 0, refundedPayment: yes(m.get('_refunded_payment')), createdAt: gmt(r.post_date_gmt) || new Date() };
      });
      await saveBatch(orders, refunds);
    }
  }
  log(`  ${counts.orders} new orders, ${counts.items} items, ${counts.refunds} refunds, ${counts.notes} notes (${counts.seen} orders in WordPress)`);
  // Analytics lookup tables for everything (re)imported
  log('  building analytics tables…');
  await rebuildAll(log);
}

async function migrateContent() {
  log('Posts, pages, custom post types, categories, tags, comments, menus…');
  const { registry } = await loadAcfDefinitions();
  const customTypes = registry.types.map((t) => t.name).filter((n) => /^[a-z0-9_-]{1,20}$/.test(n));
  const customTaxes = registry.taxonomies.map((t) => t.name).filter((n) => !['category', 'post_tag', 'product_cat', 'product_tag', 'product_shipping_class'].includes(n) && !n.startsWith('pa_'));
  const cats = await termsOf('category');
  const tags = await termsOf('post_tag');
  const customTerms = [];
  for (const tx of customTaxes) customTerms.push(...(await termsOf(tx)).map((t) => ({ ...t, taxonomy: tx })));
  const customTermMeta = await metaFor('termmeta', 'term_id', customTerms.map((t) => t.id));
  // Blog category / tag term meta (ACF "color" etc., read by the storefront blog endpoints)
  const blogTermMeta = await metaFor('termmeta', 'term_id', [...cats, ...tags].map((t) => t.id));
  const termRows = [];
  for (const t of cats) termRows.push({ id: t.id, taxonomy: 'category', name: t.name, slug: t.slug, description: t.description || '', parentId: t.parent || 0, meta: await contentMeta(blogTermMeta.get(t.id)) });
  for (const t of tags) termRows.push({ id: t.id, taxonomy: 'post_tag', name: t.name, slug: t.slug, description: t.description || '', meta: await contentMeta(blogTermMeta.get(t.id)) });
  for (const t of customTerms) {
    termRows.push({ id: t.id, taxonomy: t.taxonomy, name: t.name, slug: t.slug, description: t.description || '', parentId: t.parent || 0, meta: await contentMeta(customTermMeta.get(t.id)) });
  }
  await insertMany('term', termRows);
  if (customTerms.length) log(`  ${customTerms.length} terms in custom taxonomies (${customTaxes.join(', ')})`);

  const stickyRow = await q(`SELECT option_value AS v FROM ${T('options')} WHERE option_name = 'sticky_posts'`);
  const sticky = new Set(toArr((stickyRow[0] || {}).v).map(Number));
  const postTypes = ['post', 'page', ...customTypes];
  const fmtTerms = await termsOf('post_format');
  const fmtByTtid = new Map(fmtTerms.map((t) => [t.ttid, t]));
  const termByTtid = new Map([...cats, ...tags, ...customTerms].map((t) => [t.ttid, t.id]));
  const byType = {};
  let inserted = 0;
  let links = 0;
  progressAt = 0;
  let seen = 0;
  for await (const posts of batchesOf(`SELECT ID, post_author, post_title, post_name, post_content, post_excerpt, post_status, post_parent, menu_order, comment_status, ping_status, post_password, post_type, post_date_gmt, post_date, post_modified_gmt FROM ${T('posts')} WHERE post_type IN (?) AND post_status NOT IN ('auto-draft','inherit')`, [postTypes], 'ID')) {
    const ids = posts.map((x) => x.ID);
    const meta = await metaFor('postmeta', 'post_id', ids);
    const rels = await relationshipsOf(ids);
    const authors = await existingIds('user', posts.map((x) => x.post_author));
    const rows = [];
    for (const x of posts) {
      const m = meta.get(x.ID) || new Map();
      const fmt = rels.find((r) => r.obj === x.ID && fmtByTtid.has(r.ttid));
      const fmtTerm = fmt ? fmtByTtid.get(fmt.ttid) : null;
      rows.push({
        id: x.ID, type: x.post_type, title: x.post_title || '', slug: x.post_name || String(x.ID), content: x.post_content || '', excerpt: x.post_excerpt || '',
        status: x.post_status, authorId: authors.has(x.post_author) ? x.post_author : null, parentId: x.post_parent || 0, menuOrder: x.menu_order || 0,
        featuredMediaId: parseInt(m.get('_thumbnail_id'), 10) || 0, template: m.get('_wp_page_template') === 'default' ? '' : m.get('_wp_page_template') || '',
        commentStatus: x.comment_status || 'closed', pingStatus: x.ping_status || 'closed', sticky: sticky.has(x.ID),
        format: fmtTerm ? fmtTerm.slug.replace('post-format-', '') : 'standard', password: x.post_password || '',
        meta: await contentMeta(m), createdAt: gmt(x.post_date_gmt) || gmt(x.post_date) || new Date(), updatedAt: gmt(x.post_modified_gmt) || new Date(),
      });
      byType[x.post_type] = (byType[x.post_type] || 0) + 1;
    }
    inserted += await insertMany('post', rows);
    links += await linkMany('_PostToTerm', 'Post', rels.filter((r) => termByTtid.has(r.ttid)).map((r) => [r.obj, termByTtid.get(r.ttid)]));
    seen += posts.length;
    progress('posts', seen);
  }
  log(`  ${inserted} new posts (${Object.entries(byType).map(([k, v]) => `${k}: ${v}`).join(', ') || 'none'}), ${links} term links`);

  let nComments = 0;
  for await (const comments of batchesOf(`SELECT c.* FROM ${T('comments')} c JOIN ${T('posts')} p ON p.ID = c.comment_post_ID AND p.post_type IN ('post','page') WHERE c.comment_type IN ('','comment')`, [], 'c.comment_ID')) {
    nComments += await insertMany('comment', comments.map((c) => ({
      id: c.comment_ID, postId: c.comment_post_ID, parentId: c.comment_parent || 0, authorId: c.user_id || 0, authorName: c.comment_author || '',
      authorEmail: c.comment_author_email || '', authorUrl: c.comment_author_url || '', content: c.comment_content || '',
      status: { 1: 'approved', 0: 'hold', spam: 'spam', trash: 'trash' }[String(c.comment_approved)] || 'hold', createdAt: gmt(c.comment_date_gmt) || new Date(),
    })));
  }
  log(`  ${nComments} comments`);

  // Menus
  const menus = await termsOf('nav_menu');
  const theme = await q(`SELECT option_value AS v FROM ${T('options')} WHERE option_name = 'stylesheet'`);
  const mods = theme[0] ? await q(`SELECT option_value AS v FROM ${T('options')} WHERE option_name = ?`, [`theme_mods_${theme[0].v}`]) : [];
  const locations = ((php((mods[0] || {}).v) || {}).nav_menu_locations) || {};
  await insertMany('menu', menus.map((mn) => ({ id: mn.id, name: mn.name, slug: mn.slug, locations: Object.keys(locations).filter((k) => Number(locations[k]) === mn.id) })));
  const menuRels = await relationships(menus.map((mn) => mn.ttid));
  const itemPosts = menuRels.length ? await q(`SELECT ID, post_title, menu_order FROM ${T('posts')} WHERE ID IN (?) AND post_type = 'nav_menu_item'`, [menuRels.map((r) => r.obj)]) : [];
  const im = await metaFor('postmeta', 'post_id', itemPosts.map((p) => p.ID));
  const menuOf = new Map(menuRels.map((r) => [r.obj, (menus.find((mn) => mn.ttid === r.ttid) || {}).id]));
  log(`  ${await insertMany('menuItem', itemPosts.map((p) => {
    const m = im.get(p.ID) || new Map();
    const classes = toArr(m.get('_menu_item_classes')).filter(Boolean).join(' ');
    return {
      id: p.ID, menuId: menuOf.get(p.ID), parentId: parseInt(m.get('_menu_item_menu_item_parent'), 10) || 0, title: p.post_title || '',
      url: m.get('_menu_item_url') || '', type: m.get('_menu_item_type') || 'custom', object: m.get('_menu_item_object') || 'custom',
      objectId: parseInt(m.get('_menu_item_object_id'), 10) || 0, target: m.get('_menu_item_target') || '', classes, menuOrder: p.menu_order || 0,
    };
  }).filter((x) => x.menuId))} menu items (${menus.length} menus)`);
}

// Wipes store/content data. Administrators (and their API keys) are kept, so whoever runs
// the import from the dashboard isn't logged out.
// ───────── storefront (frontend-api/v1) data ─────────
// Plugin data the Next.js storefront reads through /wp-json/frontend-api/v1 that the core phases skip:
// gr8 rewards settings, wishlists, stock notify-me, Gravity Forms entries, practitioner logs,
// Google rating, persistent carts and the order meta written by the rewards checkout.
const FRONTEND_OPTIONS = ['special_product_to_promote', 'min_amount', 'woocommerce_free_shipping_settings', 'wpseo_titles', 'wpseo_taxonomy_meta'];
const FRONTEND_OPTION_PATTERNS = ['gr8\\_%', 'woocommerce\\_free\\_shipping\\_%\\_settings', 'options\\_%'];
const FRONTEND_ORDER_META = ['_gr8_redeemed_points', '_gr8_redeem_value', '_gr8_paypal_funding', '_customer_ip_address', 'customer_ip_address'];
const FRONTEND_USER_META = ['_woocommerce_persistent_cart_1', '__user_session_token', 'wp_user_avatars']; // session tokens: logged-in shoppers stay logged in after the switch

async function migrateFrontendData() {
  log('Storefront data…');
  // Options
  const like = FRONTEND_OPTION_PATTERNS.map(() => 'option_name LIKE ?').join(' OR ');
  const optRows = await q(`SELECT option_name AS n, option_value AS v FROM ${T('options')} WHERE option_name IN (?) OR ${like}`, [FRONTEND_OPTIONS, ...FRONTEND_OPTION_PATTERNS]);
  for (const r of optRows) { const v = php(r.v); await options.setOption(r.n, v ?? r.v ?? ''); }
  if (await tableExists('grp_google_place')) {
    const [place] = await q(`SELECT * FROM ${T('grp_google_place')} ORDER BY id LIMIT 1`);
    if (place) { await options.setOption('grp_google_place', { ...place, updated: String(place.updated ?? '') }); }
  }
  log(`  ${optRows.length} options`);

  // Private user meta the storefront needs (merged into User.meta)
  const um = await q(`SELECT user_id AS id, meta_key AS k, meta_value AS v FROM ${T('usermeta')} WHERE meta_key IN (?)`, [FRONTEND_USER_META]);
  let nu = 0;
  for (const part of chunks(um, 500)) {
    const users = await prisma.user.findMany({ where: { id: { in: part.map((r) => r.id) } }, select: { id: true, meta: true } });
    const byId = new Map(users.map((u) => [u.id, u]));
    for (const r of part) {
      const u = byId.get(r.id);
      if (!u) continue;
      const value = php(r.v) ?? r.v;
      const cur = (Array.isArray(u.meta) ? u.meta : []).find((m) => m.key === r.k);
      if (cur && JSON.stringify(cur.value) === JSON.stringify(value)) continue; // unchanged (re-run)
      const list = (Array.isArray(u.meta) ? u.meta : []).filter((m) => m.key !== r.k);
      list.push({ id: list.reduce((n, m) => Math.max(n, Number(m.id) || 0), 0) + 1, key: r.k, value });
      u.meta = list;
      await prisma.user.update({ where: { id: u.id }, data: { meta: list } });
      nu++;
    }
  }
  log(`  ${nu} user meta values`);

  // Private order meta (reward redemption, PayPal funding, IP)
  const om = [];
  const metaTables = [['postmeta', 'post_id']];
  if (await tableExists('wc_orders_meta')) metaTables.push(['wc_orders_meta', 'order_id']);
  for (const [tbl, col] of metaTables) {
    om.push(...await q(`SELECT ${col} AS id, meta_key AS k, meta_value AS v FROM ${T(tbl)} WHERE meta_key IN (?)`, [FRONTEND_ORDER_META]));
  }
  const byOrder = new Map();
  for (const r of om) { if (!byOrder.has(r.id)) byOrder.set(r.id, new Map()); byOrder.get(r.id).set(r.k, r.v); }
  let no = 0;
  for (const part of chunks([...byOrder.keys()], 500)) {
    const orders = await prisma.order.findMany({ where: { id: { in: part } }, select: { id: true, meta: true } });
    for (const o of orders) {
      const add = byOrder.get(o.id);
      const curMeta = Array.isArray(o.meta) ? o.meta : [];
      if ([...add].every(([k, v]) => curMeta.some((m) => m.key === k && JSON.stringify(m.value) === JSON.stringify(php(v) ?? v)))) continue; // unchanged (re-run)
      const list = (Array.isArray(o.meta) ? o.meta : []).filter((m) => !add.has(m.key));
      let id = list.reduce((n, m) => Math.max(n, Number(m.id) || 0), 0);
      for (const [k, v] of add) list.push({ id: ++id, key: k, value: php(v) ?? v });
      await prisma.order.update({ where: { id: o.id }, data: { meta: list } });
      no++;
    }
  }
  log(`  ${no} orders with reward/payment meta`);

  // Blog category / tag term meta (ACF "color"), for databases imported before it was copied
  const blogTerms = await prisma.term.findMany({ where: { taxonomy: { in: ['category', 'post_tag'] } }, select: { id: true, meta: true } });
  const btm = await metaFor('termmeta', 'term_id', blogTerms.map((t) => t.id));
  let nt = 0;
  for (const t of blogTerms) {
    const meta = await contentMeta(btm.get(t.id));
    if (JSON.stringify(meta) === JSON.stringify(Array.isArray(t.meta) ? t.meta : [])) continue; // unchanged (re-run)
    await prisma.term.update({ where: { id: t.id }, data: { meta } });
    nt++;
  }
  log(`  ${nt} blog terms with meta`);

  // Wishlists (TI WooCommerce Wishlist)
  if (await tableExists('tinvwl_lists')) {
    const lists = await q(`SELECT * FROM ${T('tinvwl_lists')}`);
    const a = await insertMany('wishlist', lists.map((l) => ({
      id: l.ID, userId: l.author, title: l.title || '', status: l.status || 'share', type: l.type || 'default', shareKey: l.share_key || '', createdAt: gmt(l.date) || new Date(),
    })));
    const listIds = new Set(lists.map((l) => l.ID));
    const items = await q(`SELECT * FROM ${T('tinvwl_items')}`);
    const b = await insertMany('wishlistItem', items.filter((i) => listIds.has(i.wishlist_id)).map((i) => ({
      id: i.ID, wishlistId: i.wishlist_id, productId: i.product_id, variationId: i.variation_id || 0, userId: i.author, quantity: i.quantity || 1,
      price: String(i.price ?? '0'), inStock: !!i.in_stock, formData: i.formdata || '', createdAt: gmt(i.date) || new Date(),
    })));
    log(`  ${a} wishlists, ${b} wishlist items`);
  }

  // Stock notify-me
  if (await tableExists('stock_notifyme')) {
    const rows = await q(`SELECT id, email, product_id, CAST(notified_first_time AS UNSIGNED) AS nft, CAST(notify_forever AS UNSIGNED) AS nf, create_date, update_date FROM ${T('stock_notifyme')}`);
    const n = await insertMany('stockNotify', rows.map((r) => ({
      id: r.id, email: r.email, productId: r.product_id, notifiedFirstTime: !!Number(r.nft), notifyForever: !!Number(r.nf), createdAt: gmt(r.create_date) || new Date(), updatedAt: gmt(r.update_date),
    })));
    log(`  ${n} stock notify-me requests`);
  }

  // Practitioner acknowledgement log
  if (await tableExists('practitioner_checkbox_logs')) {
    const rows = await q(`SELECT * FROM ${T('practitioner_checkbox_logs')}`);
    const n = await insertMany('practitionerLog', rows.map((r) => ({
      id: r.id, email: r.email, productId: r.product_id, recommendedByPractitioner: !!r.recommended_by_practitioner, usedUnderGuidance: !!r.used_under_guidance,
      useResponsibly: !!r.use_responsibly, acknowledgePolicy: !!r.acknowledge_policy, ipAddress: r.ip_address || '', createdAt: gmt(r.created_at) || new Date(),
    })));
    log(`  ${n} practitioner log rows`);
  }

  // Gravity Forms entries
  if (await tableExists('gf_entry')) {
    let n = 0;
    for await (const entries of batchesOf(`SELECT id, form_id, date_created, ip, source_url, status FROM ${T('gf_entry')} WHERE 1=1`, [], 'id', 2000)) {
      const meta = await metaFor('gf_entry_meta', 'entry_id', entries.map((e) => e.id));
      n += await insertMany('formEntry', entries.map((e) => {
        const fields = Object.fromEntries(meta.get(e.id) || new Map());
        const email = Object.values(fields).find((v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(v || ''))) || '';
        return { id: e.id, formId: e.form_id, email: String(email).slice(0, 191), fields, sourceUrl: String(e.source_url || '').slice(0, 500), ip: e.ip || '', status: e.status || 'active', createdAt: gmt(e.date_created) || new Date() };
      }));
    }
    log(`  ${n} form entries`);
  }

  // Product ↔ pa_* term relationships (catalog tax_query filters, brand pages, filter options).
  // gr8health links brands (pa_manufacturer) by term relationship only, not via _product_attributes.
  const paRows = await q(`SELECT tr.object_id AS obj, tt.term_id AS term FROM ${T('term_relationships')} tr
    JOIN ${T('term_taxonomy')} tt ON tt.term_taxonomy_id = tr.term_taxonomy_id
    JOIN ${T('posts')} p ON p.ID = tr.object_id AND p.post_type = 'product'
    WHERE tt.taxonomy LIKE 'pa\\_%'`);
  const okProducts = await existingIds('product', paRows.map((r) => r.obj));
  const okTerms = await existingIds('attributeTerm', paRows.map((r) => r.term));
  const paPairs = paRows.filter((r) => okProducts.has(r.obj) && okTerms.has(r.term)).map((r) => [r.obj, r.term]);
  log(`  ${await linkMany('_ProductToAttributeTerm', 'Product', paPairs)} new product attribute-term links (${paPairs.length} in WordPress)`);

  // Products with gallery images but no featured image (_thumbnail_id): the storefront listings
  // (meta_query _thumbnail_id EXISTS) skip them, while Product.images[0] looks like a featured image.
  const noThumb = await q(`SELECT p.ID AS id FROM ${T('posts')} p WHERE p.post_type = 'product'
    AND NOT EXISTS (SELECT 1 FROM ${T('postmeta')} m WHERE m.post_id = p.ID AND m.meta_key = '_thumbnail_id')
    AND EXISTS (SELECT 1 FROM ${T('postmeta')} m WHERE m.post_id = p.ID AND m.meta_key = '_product_image_gallery' AND m.meta_value <> '')`);
  await options.setOption('frontend_products_without_thumbnail', noThumb.map((r) => r.id));
  log(`  ${noThumb.length} products without a featured image`);
  // product_cat terms without the WooCommerce "order" term meta sort first in wp_get_post_terms()
  const noOrder = await q(`SELECT tt.term_id AS id FROM ${T('term_taxonomy')} tt WHERE tt.taxonomy = 'product_cat'
    AND NOT EXISTS (SELECT 1 FROM ${T('termmeta')} m WHERE m.term_id = tt.term_id AND m.meta_key = 'order')`);
  await options.setOption('frontend_product_cats_without_order', noOrder.map((r) => r.id));
  // Bulk-imported WP products whose post_date was saved as GMT (post_date = post_date_gmt): WordPress
  // orders by post_date, so these sort 10 h away from where Product.createdAt puts them (lib/brands.js)
  const gmtDated = await q(`SELECT ID AS id FROM ${T('posts')} WHERE post_type = 'product' AND post_date = post_date_gmt`);
  await options.setOption('frontend_products_post_date_is_gmt', gmtDated.map((r) => r.id));
  log(`  ${gmtDated.length} products with post_date = post_date_gmt`);
}

async function reset() {
  log('Resetting target tables (administrators are kept)…');
  const order = ['orderItem', 'orderNote', 'orderRefund', 'order', 'productReview', 'productImage', 'productAttribute', 'product', 'attributeTerm', 'attribute',
    'productCategory', 'productTag', 'shippingClass', 'coupon', 'taxRate', 'taxClass', 'shippingZoneMethod', 'shippingZoneLocation', 'shippingZone',
    'comment', 'menuItem', 'menu', 'post', 'term', 'media', 'paymentGateway', 'option',
    'wishlistItem', 'wishlist', 'stockNotify', 'formEntry', 'practitionerLog'];
  await prisma.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 0');
  for (const m of order) await prisma[m].deleteMany({});
  await prisma.user.deleteMany({ where: { role: { not: 'administrator' } } });
  await prisma.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 1');
  options.invalidate();
}

// New records must never take an ID that a later (top-up) import from WordPress will need:
// move each table's AUTO_INCREMENT past WordPress's highest ID in the matching ID space.
// (MySQL ignores values below the current maximum, so this is always safe.)
async function reserveIds() {
  const max = async (sql) => {
    try { const [r] = await q(sql); return Number(Object.values(r)[0]) || 0; } catch { return 0; }
  };
  const posts = Math.max(await max(`SELECT MAX(ID) FROM ${T('posts')}`), (await tableExists('wc_orders')) ? await max(`SELECT MAX(id) FROM ${T('wc_orders')}`) : 0);
  const users = await max(`SELECT MAX(ID) FROM ${T('users')}`);
  const comments = await max(`SELECT MAX(comment_ID) FROM ${T('comments')}`);
  const terms = await max(`SELECT MAX(term_id) FROM ${T('terms')}`);
  const items = await max(`SELECT MAX(order_item_id) FROM ${T('woocommerce_order_items')}`);
  const plan = [
    ['Order', posts], ['Product', posts], ['Post', posts], ['Media', posts], ['Coupon', posts], ['OrderRefund', posts], ['MenuItem', posts],
    ['User', users], ['ProductReview', comments], ['Comment', comments], ['OrderNote', comments], ['OrderItem', items],
    ['ProductCategory', terms], ['ProductTag', terms], ['Term', terms], ['AttributeTerm', terms], ['ShippingClass', terms], ['Menu', terms],
  ];
  for (const [table, id] of plan) {
    if (id > 0) await prisma.$executeRawUnsafe('ALTER TABLE `' + table + '` AUTO_INCREMENT = ' + (id + 1));
  }
  log(`  reserved IDs: new orders/products/posts start after #${posts}, users after #${users}`);
}

async function run(opts = {}, logFn = console.log) {
  logger = logFn;
  acfDefs = null;
  P = opts.prefix || 'wp_';
  ONLY = opts.only && opts.only.length ? opts.only : null;
  REMOTE_MEDIA = !!opts.remoteMedia;
  UPDATE = !!opts.update;
  UPLOADS_URL = String(opts.uploadsUrl || '').replace(/\/$/, '');
  db = await mysql.createConnection({
    host: opts.host || 'localhost', port: parseInt(opts.port || '3306', 10),
    user: opts.user || 'root', password: opts.password || '', database: opts.database,
    dateStrings: true, supportBigNumbers: true, bigNumberStrings: false, charset: 'utf8mb4',
  });
  try {
    log(`Connected to WordPress DB "${opts.database}" (prefix ${P})`);
    if (opts.reset) await reset();
    const t0 = Date.now();
    if (should('options')) await migrateOptions();
    if (should('users')) await migrateUsers();
    if (should('media')) await migrateMedia();
    if (should('products')) { await migrateCatalogTerms(); await migrateProducts(); }
    if (should('coupons')) await migrateCoupons();
    if (should('taxes')) await migrateTaxesAndShipping();
    if (should('orders')) await migrateOrders();
    if (should('content')) await migrateContent();
    if (ONLY && ONLY.includes('attributes') && !ONLY.includes('products')) await migrateAttributeTerms();
    if (should('frontend')) await migrateFrontendData();
    await reserveIds();
    log(`Done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  } finally {
    await db.end();
    require('../../lib/cache').clear();
  }
}

// Connectivity check used by the dashboard before starting an import
async function testConnection(opts) {
  const pfx = opts.prefix || 'wp_';
  const conn = await mysql.createConnection({
    host: opts.host || 'localhost', port: parseInt(opts.port || '3306', 10), user: opts.user || 'root', password: opts.password || '', database: opts.database,
  });
  try {
    const [rows] = await conn.query(`SELECT
      (SELECT COUNT(*) FROM \`${pfx}posts\` WHERE post_type = 'product') AS products,
      (SELECT COUNT(*) FROM \`${pfx}posts\` WHERE post_type IN ('shop_order')) AS orders_legacy,
      (SELECT COUNT(*) FROM \`${pfx}posts\` WHERE post_type IN ('post','page')) AS posts,
      (SELECT COUNT(*) FROM \`${pfx}users\`) AS users,
      (SELECT option_value FROM \`${pfx}options\` WHERE option_name = 'woocommerce_version') AS woocommerce_version,
      (SELECT option_value FROM \`${pfx}options\` WHERE option_name = 'siteurl') AS site_url`);
    return { ok: true, ...rows[0] };
  } finally { await conn.end(); }
}

module.exports = { run, testConnection };
