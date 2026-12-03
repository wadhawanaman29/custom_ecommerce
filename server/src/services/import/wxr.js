// Imports entries of one post type from the old site's XML export (Tools → Export → choose the
// post type). Keeps original IDs when free, rebuilds ACF values from postmeta using the field
// groups in Tools → Content Types, links/creates taxonomy terms and the featured image.
//   existing entries (same ID, or same slug in that type): skipped, or updated with `update: true`
const prisma = require('../../db');
const acf = require('./acf');
const ct = require('../../lib/content-types');
const { keepOnImport } = require('../../lib/product-extras');

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return ENTITIES[e.toLowerCase()] ?? m;
});
// Text of an element: CDATA sections are taken as-is, anything else is entity-decoded
const text = (inner) => {
  if (inner === undefined || inner === null) return '';
  let out = '';
  let rest = String(inner);
  for (;;) {
    const i = rest.indexOf('<![CDATA[');
    if (i < 0) { out += decode(rest); break; }
    out += decode(rest.slice(0, i));
    const j = rest.indexOf(']]>', i + 9);
    if (j < 0) { out += rest.slice(i + 9); break; }
    out += rest.slice(i + 9, j);
    rest = rest.slice(j + 3);
  }
  return out.trim() === '' ? '' : out;
};
const esc = (tag) => tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const one = (xml, tag) => { const m = xml.match(new RegExp(`<${esc(tag)}(?:\\s[^>]*)?>([\\s\\S]*?)</${esc(tag)}>`)); return m ? text(m[1]) : ''; };
const all = (xml, tag) => [...xml.matchAll(new RegExp(`<${esc(tag)}((?:\\s[^>]*)?)>([\\s\\S]*?)</${esc(tag)}>`, 'g'))].map((m) => ({ attrs: m[1], inner: m[2] }));
const attr = (attrs, name) => { const m = String(attrs).match(new RegExp(`\\s${name}="([^"]*)"`)); return m ? decode(m[1]) : ''; };

// <item> elements of an export file → plain objects
function parse(xml) {
  if (!/<rss[\s>]/.test(xml) || !/<channel[\s>]/.test(xml)) throw new Error('This is not an export file from the old site (expected an XML export).');
  return all(xml, 'item').map(({ inner }) => ({
    id: parseInt(one(inner, 'wp:post_id'), 10) || 0,
    title: one(inner, 'title'),
    slug: one(inner, 'wp:post_name'),
    content: one(inner, 'content:encoded'),
    excerpt: one(inner, 'excerpt:encoded'),
    status: one(inner, 'wp:status') || 'publish',
    type: one(inner, 'wp:post_type'),
    parentId: parseInt(one(inner, 'wp:post_parent'), 10) || 0,
    menuOrder: parseInt(one(inner, 'wp:menu_order'), 10) || 0,
    commentStatus: one(inner, 'wp:comment_status') || 'closed',
    pingStatus: one(inner, 'wp:ping_status') || 'closed',
    password: one(inner, 'wp:post_password'),
    dateGmt: one(inner, 'wp:post_date_gmt'),
    date: one(inner, 'wp:post_date'),
    author: one(inner, 'dc:creator'),
    terms: all(inner, 'category').map((c) => ({ taxonomy: attr(c.attrs, 'domain'), slug: attr(c.attrs, 'nicename'), name: text(c.inner) })),
    meta: new Map(all(inner, 'wp:postmeta').map((m) => [one(m.inner, 'wp:meta_key'), one(m.inner, 'wp:meta_value')])),
  }));
}

const gmtDate = (s) => (s && !s.startsWith('0000') ? new Date(`${s.replace(' ', 'T')}Z`) : null);

// Same shape as the database import: visible meta, ACF values as "acf:<name>", kept plugin keys
function metaRows(m, fields) {
  const out = [];
  let id = 0;
  const managed = new Set();
  if (fields.length) {
    const { values, managedKeys } = acf.acfValues(m, fields);
    for (const k of managedKeys) managed.add(k);
    for (const [key, value] of Object.entries(values)) out.push({ id: ++id, key: `acf:${key}`, value });
  }
  for (const [k, raw] of m) {
    if (managed.has(k)) continue;
    if (k.startsWith('_') && !keepOnImport(k)) continue;
    const v = acf.php(raw);
    const ref = m.get(`_${k}`);
    out.push({ id: ++id, key: ref && String(ref).startsWith('field_') ? `acf:${k}` : k, value: v === null ? raw : v });
  }
  return out;
}

async function importXml(type, xml, { update = false, user = null } = {}) {
  const reg = await ct.getRegistry();
  const info = reg.types.find((t) => t.name === type);
  if (!info) throw new Error(`Unknown content type "${type}".`);
  const items = parse(String(xml || ''));
  const mine = items.filter((x) => x.type === type);
  const other = items.length - mine.length;
  if (!mine.length) {
    const found = [...new Set(items.map((x) => x.type).filter(Boolean))];
    throw new Error(`No ${info.label || type} entries in this file${found.length ? ` (it contains: ${found.join(', ')})` : ''}. Export this post type from the old site and try again.`);
  }
  // All field groups, like the database import: ACF marks each saved field with "_<name>" = field key
  const fields = acf.topLevelFields(reg.field_groups);
  const taxNames = new Set([...(info.taxonomies || []), ...reg.taxonomies.filter((t) => (t.object_types || []).includes(type)).map((t) => t.name)]);

  // Authors by login (dc:creator) → users that exist here
  const logins = [...new Set(mine.map((x) => x.author).filter(Boolean))];
  const users = logins.length ? await prisma.user.findMany({ where: { login: { in: logins } }, select: { id: true, login: true } }).catch(() => []) : [];
  const userByLogin = new Map(users.map((u) => [u.login, u.id]));

  const result = { created: 0, updated: 0, skipped: 0, terms: 0, other_types: other, errors: [] };
  const termCache = new Map();
  const termId = async (t) => {
    const k = `${t.taxonomy}|${t.slug}`;
    if (termCache.has(k)) return termCache.get(k);
    let row = await prisma.term.findFirst({ where: { taxonomy: t.taxonomy, slug: t.slug }, select: { id: true } });
    if (!row) { row = await prisma.term.create({ data: { taxonomy: t.taxonomy, slug: t.slug, name: t.name || t.slug } }); result.terms++; }
    termCache.set(k, row.id);
    return row.id;
  };

  for (const x of mine) {
    try {
      const existing = (x.id && await prisma.post.findFirst({ where: { id: x.id, type }, select: { id: true } }))
        || (x.slug && await prisma.post.findFirst({ where: { type, slug: x.slug }, select: { id: true } }));
      if (existing && !update) { result.skipped++; continue; }
      const thumb = parseInt(x.meta.get('_thumbnail_id'), 10) || 0;
      const media = thumb ? await prisma.media.findUnique({ where: { id: thumb }, select: { id: true } }).catch(() => null) : null;
      const tpl = x.meta.get('_wp_page_template');
      const data = {
        title: x.title, slug: x.slug || String(x.id || ''), content: x.content, excerpt: x.excerpt,
        status: ['publish', 'future', 'draft', 'pending', 'private', 'trash'].includes(x.status) ? x.status : 'draft',
        parentId: x.parentId, menuOrder: x.menuOrder, commentStatus: x.commentStatus, pingStatus: x.pingStatus, password: x.password,
        featuredMediaId: media ? media.id : 0, template: tpl && tpl !== 'default' ? tpl : '',
        meta: metaRows(x.meta, fields),
      };
      const termIds = [];
      for (const t of x.terms) if (t.slug && taxNames.has(t.taxonomy)) termIds.push(await termId(t));
      const terms = { set: termIds.map((id) => ({ id })) };
      if (existing) {
        await prisma.post.update({ where: { id: existing.id }, data: { ...data, terms } });
        result.updated++;
      } else {
        const idFree = x.id && !(await prisma.post.findUnique({ where: { id: x.id }, select: { id: true } }));
        await prisma.post.create({
          data: {
            ...(idFree ? { id: x.id } : {}), type, ...data, authorId: userByLogin.get(x.author) || (user ? user.id : null),
            createdAt: gmtDate(x.dateGmt) || gmtDate(x.date) || new Date(), terms: { connect: termIds.map((id) => ({ id })) },
          },
        });
        result.created++;
      }
    } catch (e) {
      result.errors.push(`${x.title || x.slug || x.id}: ${e.message}`);
    }
  }
  return result;
}

module.exports = { importXml, parse };
