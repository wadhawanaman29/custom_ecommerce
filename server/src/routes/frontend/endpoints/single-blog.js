// single-blog-api.php — POST /single-blog/ { slug } (no permission_callback → public)
// Also counts a view (setGrhealthPostViews → post meta gr_post_views_count).
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const { metaGet, updateMeta } = require('../lib/meta');
const content = require('../lib/content');
const media = require('../lib/media');
const wc = require('../lib/wc');
const { htmlDecode } = require('../lib/wp');
const { phpDate } = require('../lib/dates');

// setGrhealthPostViews($postID): '' → '0' (no increment), else +1
async function setPostViews(post) {
  const cur = metaGet(post.meta, 'gr_post_views_count', '');
  const next = cur === '' ? '0' : (parseInt(cur, 10) || 0) + 1;
  await updateMeta('post', post.id, { gr_post_views_count: next });
}

// Products whose ACF select_blog (relationship) contains this post: WP_Query meta LIKE '"<id>"', orderby rand, 4
async function relatedProducts(postId) {
  const rows = await prisma.$queryRawUnsafe(
    "SELECT id FROM Product WHERE type <> 'variation' AND status = 'publish' AND CAST(meta AS CHAR) LIKE ?",
    `%${postId}%`, // prefilter only; imported ACF ids are JSON numbers, so no quotes
  );
  const candidates = await wc.loadProducts(rows.map((r) => r.id));
  const hit = candidates.filter((p) => {
    const raw = (Array.isArray(p.meta) ? p.meta : []).find((m) => m.key === 'acf:select_blog' || m.key === 'select_blog');
    if (!raw) return false;
    const v = raw.value;
    return (Array.isArray(v) ? v : [v]).some((x) => (typeof x === 'string' || typeof x === 'number') && String(x) === String(postId))
      || (typeof v === 'string' && v.includes(`"${postId}"`));
  });
  for (let i = hit.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [hit[i], hit[j]] = [hit[j], hit[i]]; }
  const out = [];
  for (const p of hit.slice(0, 4)) {
    const { imageId, gallery } = wc.imageIds(p);
    out.push({
      title: htmlDecode(p.name),
      short_description: htmlDecode(content.excerpt({ excerpt: p.shortDescription, content: p.description })),
      images: await media.imagesData(imageId, gallery),
      slug: p.slug,
    });
  }
  return out;
}

async function getSingleBlog(req, data) {
  if (data.slug === undefined || data.slug === null) error({ message: 'Missing Parameter' });
  const slug = String(data.slug).trim();
  const post = await prisma.post.findFirst({
    where: { type: 'post', status: 'publish', ...(slug !== '' ? { slug } : {}) },
    orderBy: { createdAt: 'desc' },
    include: { author: true },
  });
  if (!post) error({ message: 'Post do not Exist' });
  const author = post.author || {};
  const postDetail = {
    title: post.title,
    description: await content.theContentAsync(post.content),
    short_description: content.excerpt(post),
    permalink: await content.postLink(post),
    publish_dt: phpDate('Y-m-d', post.createdAt),
    nicename: author.displayName || '',
    author_slug: author.nicename || '',
    bslug: post.slug,
    imageUrl: await content.thumbnailUrl(post),
  };
  postDetail.relativeProduct = await relatedProducts(post.id);
  postDetail.seoMeta = await content.seoMetaForPost(post);
  await setPostViews(post);
  success({ postDetail });
}

module.exports = [
  { path: '/single-blog/', methods: ['POST'], handler: getSingleBlog, auth: false },
];
