// Shared helpers for the blog-list endpoints (get-bloglist, get-author-bloglist,
// get-wellness-method-blogs-api): WP_Query paging args, batched blog cards.
const prisma = require('../../../db');
const acf = require('./acf');
const media = require('./media');
const content = require('./content');
const { htmlDecode } = require('./wp');

// PHP trim() on a request value (always a string)
const ptrim = (v) => String(v === true ? '1' : v === false ? '' : v).replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
// PHP empty() on a trimmed string
const emptyStr = (s) => s === '' || s === '0';
// PHP (int) cast of a string/number
const toInt = (v) => { const n = parseInt(String(v).trim(), 10); return Number.isNaN(n) ? 0 : n; };

// The plugin's paging block:
//   isset(paged) && !empty(trim(paged)) → $paged = trim(paged)  (a string), default int 1
//   isset(limit) && limit != ""         → $limit = limit (raw),  default int defLimit
// plus how WP_Query interprets them (absint paged, (int) posts_per_page; 0 → 1, -1 → all)
//   trimEmpty: the limit uses the paged rule instead (isset && !empty(trim(x)) → trim(x))
function pageArgs(data, defLimit, { limitKey = 'limit', trimEmpty = false } = {}) {
  let paged = 1;
  if (data.paged !== undefined && data.paged !== null) {
    const t = ptrim(data.paged);
    if (!emptyStr(t)) paged = t;
  }
  let limit = defLimit;
  const l = data[limitKey];
  if (trimEmpty) { if (l !== undefined && l !== null && !emptyStr(ptrim(l))) limit = ptrim(l); } else if (l !== undefined && l !== null && l !== '' && l !== false) limit = l;
  let perPage = toInt(limit);
  if (perPage < -1) perPage = Math.abs(perPage);
  else if (perPage === 0) perPage = 1;
  const page = Math.abs(toInt(paged)) || 1;
  return { paged, limit, perPage, page };
}

// ceil($total / $limit) with PHP's numeric-string semantics
const totalPages = (total, limit) => Math.ceil(total / (parseFloat(limit) || 0));

// WP_Query(post_type post, publish, orderby post_date DESC) page
async function queryPosts(where, { perPage, page }) {
  const w = { type: 'post', status: 'publish', ...where };
  const [total, posts] = await Promise.all([
    prisma.post.count({ where: w }),
    prisma.post.findMany({
      where: w,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(perPage === -1 ? {} : { skip: (page - 1) * perPage, take: perPage }),
      include: { author: true },
    }),
  ]);
  return { total, posts };
}

// get_the_title(): the_title filters (wptexturize, convert_chars, trim)
const theTitle = (title) => ptrim(content.texturizeHtml(title ?? ''));

// get_the_category() for many posts → Map(postId → terms ordered by name)
async function categoriesFor(postIds) {
  const out = new Map(postIds.map((id) => [id, []]));
  if (!postIds.length) return out;
  const terms = await prisma.term.findMany({
    where: { taxonomy: 'category', posts: { some: { id: { in: postIds } } } },
    include: { posts: { where: { id: { in: postIds } }, select: { id: true } } },
  });
  terms.sort((a, b) => content.cmpName(a.name, b.name));
  for (const t of terms) for (const p of t.posts) out.get(p.id).push(t);
  return out;
}

// Everything a blog card needs, loaded in batches: categories, category colours, thumbnails
async function cardContext(posts, { categories = true } = {}) {
  const cats = categories ? await categoriesFor(posts.map((p) => p.id)) : new Map();
  const colors = new Map();
  for (const terms of cats.values()) {
    const t = terms[0];
    if (t && !colors.has(t.id)) colors.set(t.id, await acf.getField('color', acf.term(t)));
  }
  const mediaById = await media.getMediaMany(posts.map((p) => p.featuredMediaId).filter(Boolean));
  const thumb = (p) => {
    if (!p.featuredMediaId) return '';
    const src = media.imageSrc(mediaById.get(p.featuredMediaId), 'single-post-thumbnail');
    return src ? src[0] : '';
  };
  const firstCat = (p) => (cats.get(p.id) || [])[0] || null;
  const color = (t) => (t ? colors.get(t.id) ?? null : null);
  return { thumb, firstCat, color };
}

// html_entity_decode(get_the_excerpt($post))
const shortDescription = (p) => htmlDecode(content.excerpt(p));

// get_avatar_url($authorId, ['default' => AVTAR_URL(, 'size' => N)])
const authorImg = (user, size = 96) => content.avatar(user || {}, { size, def: content.AVTAR_URL });

module.exports = { ptrim, emptyStr, pageArgs, totalPages, queryPosts, theTitle, categoriesFor, cardContext, shortDescription, authorImg };
