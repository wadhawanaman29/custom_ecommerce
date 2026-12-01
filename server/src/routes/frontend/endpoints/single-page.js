// single-page-api.php — POST /single-page/ { slug }
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const content = require('../lib/content');

async function getSinglePage(req, data) {
  if (data.slug === undefined || data.slug === null) error({ message: 'Missing Parameter' });
  const slug = String(data.slug).trim();
  // get_posts(name, post_type=page): published only, newest first
  const page = await prisma.post.findFirst({ where: { type: 'page', status: 'publish', ...(slug !== '' ? { slug } : {}) }, orderBy: { createdAt: 'desc' } });
  if (!page) error({ message: 'Page do not Exist' });
  const pageDetail = {
    title: page.title,
    description: await content.theContentAsync(page.content),
    permalink: await content.postLink(page),
    imageUrl: await content.thumbnailUrl(page),
    seoMeta: await content.seoMetaForPost(page),
  };
  success({ pageDetail });
}

module.exports = [
  { path: '/single-page/', methods: ['POST'], handler: getSinglePage },
];
