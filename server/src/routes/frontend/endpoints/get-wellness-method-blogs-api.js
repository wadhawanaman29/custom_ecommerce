// get-wellness-method-blogs-api.php — POST /get-wellness-method-blogs-api/ { wellness_method_cat }:
// three hand-picked blog posts per wellness category
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const blog = require('../lib/blog');

const BLOG_SLUGS = {
  'digestive-health': ['gut-health-supplements-best-supplements-for-gut-health', 'denmar-colon-cleanse-powder-review', 'pre-and-probiotics-what-are-they-what-do-they-do'],
  'skin-issues': ['nutra-organics-glow-mist-review', '4-reasons-why-your-face-is-breaking-out', 'hyaluronic-acid-and-collagen-the-secret-to-younger-skin'],
  'childhood-health': ['best-vitamins-for-kids-boost-your-kids-immune-system', 'back-to-school-immune-support', 'fun-activities-for-kids-while-in-isolation'],
  'fertility-pregnancy-post-partum': ['best-prenatal-vitamin-benefits-how-to-choose', 'best-male-fertility-supplements', 'naturobest-product-review'],
  'mental-health': ['meditation-practice-what-is-it-and-what-are-the-benefits', '10-best-sleep-supplements-for-a-better-nights-sleep', 'supplements-for-anxiety-and-stress'],
  'hormonal-health': ['9-best-supplements-to-support-your-weight-loss', 'natural-treatments-for-erectile-dysfunction', 'is-pre-menstrual-syndrome-pms-normal'],
  'cardiovascular-metabolic-health': ['top-10-high-potassium-foods', 'the-importance-of-coq10-supplementation-with-statin-medication', 'cardiovascular-disease-reduce-your-risk-today'],
  'immune-inflammation': ['can-vitamin-d-protect-you-from-covid-19', 'why-you-need-more-vitamin-d-in-winter', '7-immune-boosting-tips-for-winter'],
};

async function getWellnessMethodBlogs(req, data) {
  const returnError = { message: 'Blog Not Found' };
  if (data.wellness_method_cat === undefined || data.wellness_method_cat === null) error(returnError);
  const cat = blog.ptrim(data.wellness_method_cat);
  if (blog.emptyStr(cat) || !Object.prototype.hasOwnProperty.call(BLOG_SLUGS, cat)) error(returnError);

  const slugs = BLOG_SLUGS[cat];
  // get_posts(name, post, publish, 1) per slug — newest first when a slug repeats
  const rows = await prisma.post.findMany({
    where: { type: 'post', status: 'publish', slug: { in: slugs } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    include: { author: true },
  });
  const posts = slugs.map((s) => rows.find((p) => p.slug === s)).filter(Boolean);
  const ctx = await blog.cardContext(posts);
  const blogList = posts.map((p) => {
    const c = ctx.firstCat(p);
    return {
      title: p.title,
      short_description: blog.shortDescription(p),
      imageUrl: ctx.thumb(p),
      slug: p.slug,
      cat_name: c ? c.name : null,
      cat_slug: c ? c.slug : null,
      color: ctx.color(c),
      nicename: p.author ? p.author.displayName : '',
      author_img: blog.authorImg(p.author),
    };
  });
  // $returnSucc is only set when posts were found; wp_send_json_success(null) prints {"success":true}
  success(blogList.length ? { blogList } : null);
}

module.exports = [
  { path: '/get-wellness-method-blogs-api/', methods: ['POST'], handler: getWellnessMethodBlogs },
];
