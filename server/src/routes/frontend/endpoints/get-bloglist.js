// get-bloglist-api.php — POST /get-bloglist/ { paged, limit, cat_slug }: paginated blog cards
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const content = require('../lib/content');
const blog = require('../lib/blog');

// category_name query var: the category and all its descendants
async function categoryWithChildren(term) {
  const all = await prisma.term.findMany({ where: { taxonomy: 'category' }, select: { id: true, parentId: true } });
  const out = [term.id];
  for (let i = 0; i < out.length; i++) for (const t of all) if (t.parentId === out[i] && !out.includes(t.id)) out.push(t.id);
  return out;
}

async function getBlogDetails(req, data) {
  const returnError = { message: 'Blog Not Found' };
  const args = blog.pageArgs(data, 12);
  const returnSucc = {};
  let seoMeta = '';
  const where = {};

  if (data.cat_slug !== undefined && data.cat_slug !== null) {
    const catSlug = data.cat_slug;
    if (catSlug && catSlug !== '0') {
      const term = await prisma.term.findFirst({ where: { taxonomy: 'category', slug: String(catSlug) } });
      returnSucc.cat_fullname = term ? term.name : null;
      if (!term) error(returnError); // no such category → WP_Query finds nothing
      where.terms = { some: { id: { in: await categoryWithChildren(term) } } };
      seoMeta = await content.seoMetaForCategory(term);
    }
  } else {
    const page = await prisma.post.findFirst({ where: { type: 'page', slug: 'blog', parentId: 0 }, orderBy: { id: 'asc' } });
    if (page) seoMeta = await content.seoMetaForPost(page);
  }

  const { total, posts } = await blog.queryPosts(where, args);
  if (!posts.length) error(returnError);

  const ctx = await blog.cardContext(posts);
  returnSucc.blogList = posts.map((p) => {
    const cat = ctx.firstCat(p);
    const author = p.author || {};
    return {
      title: blog.theTitle(p.title),
      short_description: blog.shortDescription(p),
      imageUrl: ctx.thumb(p),
      slug: p.slug,
      cat_name: cat ? cat.name : null,
      cat_slug: cat ? cat.slug : null,
      color: ctx.color(cat),
      nicename: author.displayName ?? '',
      author_slug: author.nicename ?? '',
      author_img: blog.authorImg(p.author),
    };
  });
  returnSucc.pagination = {
    totalResults: total,
    totalPages: blog.totalPages(total, args.limit),
    currentPage: args.paged,
    currentPageCount: posts.length,
  };
  returnSucc.seoMeta = seoMeta;
  success(returnSucc);
}

module.exports = [
  { path: '/get-bloglist/', methods: ['POST'], handler: getBlogDetails },
];
