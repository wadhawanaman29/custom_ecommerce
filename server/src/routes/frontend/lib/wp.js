// WordPress object shapes as PHP json_encode() prints them (WP_Post, WP_Term, WP_User) and
// small WordPress function ports used across endpoints.
const prisma = require('../../../db');
const config = require('../../../config');
const options = require('../../../lib/options');
const { wpDateTime, wpDateTimeGmt } = require('./dates');

const FRONTEND_APP_URL = (process.env.FRONTEND_APP_URL || 'https://gr8health.com.au/').replace(/\/?$/, '/');
const SITE_APP_URL = (process.env.SITE_APP_URL || config.siteUrl).replace(/\/$/, '');

// get_permalink() for posts/pages/products, in the WordPress (backend) URL space
function permalink(row, type = row.type) {
  if (type === 'page') return `${SITE_APP_URL}/${row.slug}/`;
  if (type === 'product') return `${SITE_APP_URL}/product/${row.slug}/`;
  if (type === 'post') return `${SITE_APP_URL}/${row.slug}/`;
  return `${SITE_APP_URL}/${type}/${row.slug}/`;
}

// WP_Post (json_encode of the object)
function wpPost(p, type = p.type) {
  if (!p) return null;
  return {
    ID: p.id,
    post_author: String(p.authorId || 0),
    post_date: wpDateTime(p.createdAt),
    post_date_gmt: wpDateTimeGmt(p.createdAt),
    post_content: p.content ?? p.description ?? '',
    post_title: p.title ?? p.name ?? '',
    post_excerpt: p.excerpt ?? p.shortDescription ?? '',
    post_status: p.status,
    comment_status: p.commentStatus || 'open',
    ping_status: p.pingStatus || 'closed',
    post_password: p.password || '',
    post_name: p.slug,
    to_ping: '',
    pinged: '',
    post_modified: wpDateTime(p.updatedAt),
    post_modified_gmt: wpDateTimeGmt(p.updatedAt),
    post_content_filtered: '',
    post_parent: p.parentId || 0,
    guid: `${SITE_APP_URL}/?p=${p.id}`,
    menu_order: p.menuOrder || 0,
    post_type: type,
    post_mime_type: '',
    comment_count: '0',
    filter: 'raw',
  };
}

// WP_Term (json_encode of the object)
function wpTerm(t, taxonomy, count = 0) {
  if (!t) return null;
  return {
    term_id: t.id,
    name: t.name,
    slug: t.slug,
    term_group: 0,
    term_taxonomy_id: t.id,
    taxonomy,
    description: t.description || '',
    parent: t.parentId || 0,
    count,
    filter: 'raw',
  };
}

// Term counts like WordPress (_update_post_term_count): published objects only.
// WP stores these as a column; here they are computed, so memoise them briefly (menus format
// hundreds of terms per request).
const COUNT_TTL = 5 * 60 * 1000;
const countCache = new Map();
async function memoCount(key, fn) {
  const hit = countCache.get(key);
  if (hit && hit.at > Date.now() - COUNT_TTL) return hit.value;
  const value = fn();
  countCache.set(key, { at: Date.now(), value });
  value.catch(() => countCache.delete(key));
  return value;
}
async function productCatCount(id) {
  return memoCount(`cat:${id}`, () => prisma.product.count({ where: { status: 'publish', parentId: null, categories: { some: { id } } } }));
}
async function attributeTermCount(term) {
  // Products whose taxonomy attribute contains this term name
  return memoCount(`attr:${term.attributeId}:${term.name}`, async () => {
    const rows = await prisma.$queryRawUnsafe(
      'SELECT COUNT(DISTINCT pa.productId) AS n FROM ProductAttribute pa JOIN Product p ON p.id = pa.productId WHERE pa.attributeId = ? AND p.status = \'publish\' AND JSON_CONTAINS(pa.options, JSON_QUOTE(?))',
      term.attributeId, term.name,
    );
    return Number(rows[0]?.n || 0);
  });
}

// Loads a term by id from whichever table holds it, as WP_Term. taxonomy hint optional.
async function getTerm(id, taxonomy, { withCount = true } = {}) {
  const n = parseInt(id, 10);
  if (!n) return null;
  if (!taxonomy || taxonomy === 'product_cat') {
    const c = await prisma.productCategory.findUnique({ where: { id: n } });
    if (c) return wpTerm(c, 'product_cat', withCount ? await productCatCount(c.id) : 0);
  }
  if (!taxonomy || taxonomy.startsWith('pa_')) {
    const t = await prisma.attributeTerm.findUnique({ where: { id: n }, include: { attribute: true } });
    if (t) return wpTerm(t, `pa_${t.attribute.slug}`, withCount ? await attributeTermCount(t) : 0);
  }
  if (!taxonomy || taxonomy === 'product_tag') {
    const t = await prisma.productTag.findUnique({ where: { id: n } });
    if (t) return wpTerm(t, 'product_tag', withCount ? await prisma.product.count({ where: { status: 'publish', tags: { some: { id: n } } } }) : 0);
  }
  if (!taxonomy || taxonomy === 'product_brand') {
    const t = await prisma.productBrand.findUnique({ where: { id: n } });
    if (t) return wpTerm(t, 'product_brand', withCount ? await prisma.product.count({ where: { status: 'publish', brands: { some: { id: n } } } }) : 0);
  }
  const t = await prisma.term.findFirst({ where: { id: n, ...(taxonomy ? { taxonomy } : {}) } });
  if (t) return wpTerm(t, t.taxonomy, withCount ? await prisma.post.count({ where: { status: 'publish', terms: { some: { id: n } } } }) : 0);
  return null;
}

// WP_User->data (json_encode of $user->data)
function wpUserData(u) {
  return {
    ID: String(u.id),
    user_login: u.login,
    user_pass: u.passwordHash,
    user_nicename: u.nicename || '',
    user_email: u.email,
    user_url: u.url || '',
    user_registered: wpDateTimeGmt(u.createdAt),
    user_activation_key: '',
    user_status: '0',
    display_name: u.displayName || '',
  };
}

const getOption = (name, fallback) => options.getOption(name, fallback);

// html_entity_decode for the common entities WordPress stores in titles
function htmlDecode(s) {
  if (s === null || s === undefined) return s;
  return String(s)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&ndash;/g, '–').replace(/&mdash;/g, '—').replace(/&rsquo;/g, '’').replace(/&lsquo;/g, '‘')
    .replace(/&rdquo;/g, '”').replace(/&ldquo;/g, '“').replace(/&hellip;/g, '…')
    .replace(/&amp;/g, '&');
}

// wp_strip_all_tags
const stripTags = (s) => String(s ?? '').replace(/<(script|style)[^>]*?>[\s\S]*?<\/\1>/gi, '').replace(/<[^>]*>/g, '').replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, ''); // PHP trim(): keeps U+00A0

module.exports = { FRONTEND_APP_URL, SITE_APP_URL, permalink, wpPost, wpTerm, getTerm, productCatCount, attributeTermCount, wpUserData, getOption, htmlDecode, stripTags };

// ── text helpers ──
// wptexturize (the common substitutions; enough for titles/excerpts)
function wptexturize(text) {
  return String(text ?? '')
    .replace(/(\w)'(\w)/g, '$1&#8217;$2')
    .replace(/(\s|^)'/g, '$1&#8216;').replace(/'/g, '&#8217;')
    .replace(/(\s|^)"/g, '$1&#8220;').replace(/"/g, '&#8221;')
    .replace(/ -- /g, ' &#8212; ').replace(/ - /g, ' &#8211; ')
    .replace(/\.\.\./g, '&#8230;');
}
// Only texturize text outside of HTML tags
const texturizeHtml = (html) => String(html ?? '').split(/(<[^>]*>)/).map((part) => (part.startsWith('<') ? part : wptexturize(part))).join('');

// get_the_excerpt($post): manual excerpt, else wp_trim_excerpt (55 words + ' [&hellip;]')
function theExcerpt(post, words = 55, more = ' [&hellip;]') {
  if (post.excerpt && String(post.excerpt).trim()) return wptexturize(post.excerpt);
  let text = String(post.content || '').replace(/\[[^\]]+\]/g, ''); // strip_shortcodes
  text = texturizeHtml(text);
  text = stripTags(text.replace(/]]>/g, ']]&gt;'));
  const all = text.split(/[\n\r\t ]+/).filter(Boolean);
  if (all.length > words) return all.slice(0, words).join(' ') + more;
  return all.join(' ');
}

// get_avatar_url($user_id) with the wp-user-avatars plugin (meta "wp_user_avatars" = { full, 96, … })
function avatarUrl(user, size = 96) {
  const crypto = require('crypto');
  const meta = Array.isArray(user && user.meta) ? user.meta : [];
  const av = (meta.find((m) => m.key === 'wp_user_avatars') || {}).value;
  if (av && typeof av === 'object' && av.full) {
    if (av[size]) return av[size];
    return String(av.full).replace(/(\.[a-z]+)$/i, `-${size}x${size}$1`);
  }
  const hash = crypto.createHash('md5').update(String((user && user.email) || '').trim().toLowerCase()).digest('hex');
  return `https://secure.gravatar.com/avatar/${hash}?s=${size}&d=mm&r=g`;
}

Object.assign(module.exports, { wptexturize, texturizeHtml, theExcerpt, avatarUrl });
