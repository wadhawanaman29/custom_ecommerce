// get-author-bloglist-api.php — POST /get-author-bloglist/ { aslug, paged, limit } (no permission_callback → public)
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const blog = require('../lib/blog');

async function getAuthorBlog(req, data) {
  const returnError = { message: 'Blog Not Found' };
  // $paramData["aslug"] == "" (PHP 8 loose compare: null / false / "" are equal to "")
  const aslug = data.aslug;
  if (aslug === undefined || aslug === null || aslug === false || aslug === '') error(returnError);
  const author = await prisma.user.findFirst({ where: { nicename: String(aslug) } });
  if (!author) error(returnError);

  const args = blog.pageArgs(data, 12);
  const { total, posts } = await blog.queryPosts({ authorId: author.id }, args);
  if (!posts.length) error(returnError);

  const ctx = await blog.cardContext(posts, { categories: false });
  const blogList = posts.map((p) => {
    const u = p.author || {};
    return {
      title: blog.theTitle(p.title),
      short_description: blog.shortDescription(p),
      imageUrl: ctx.thumb(p),
      slug: p.slug,
      nicename: u.displayName ?? '',
      display_name: u.displayName ?? '',
      author_slug: u.nicename ?? '',
      author_img: blog.authorImg(p.author),
    };
  });
  success({
    blogList,
    pagination: {
      totalResults: total,
      totalPages: blog.totalPages(total, args.limit),
      currentPage: args.paged,
      currentPageCount: posts.length,
    },
    author_img: blog.authorImg(author, 300),
    userDesc: author.description || '',
    nicename: author.displayName,
  });
}

module.exports = [
  { path: '/get-author-bloglist/', methods: ['POST'], handler: getAuthorBlog, auth: false },
];
