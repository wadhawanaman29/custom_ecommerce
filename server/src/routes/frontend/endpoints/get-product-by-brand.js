// get-product-by-brand.php — brand page: POST /get-product-by-brand/
// { bslug, brandsfilters, dietaryfilters, numberposts, paged, sort }
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const wc = require('../lib/wc');
const acf = require('../lib/acf');
const media = require('../lib/media');
const cat = require('../lib/catalog');
const content = require('../lib/content');
const { htmlDecode, SITE_APP_URL } = require('../lib/wp');
const brands = require('../lib/brands');

// PHP truthiness of a request value (if($filterBrand))
const truthy = (v) => !(v === undefined || v === null || v === false || v === '' || v === '0' || v === 0 || (Array.isArray(v) && !v.length));

// rw_c_trim_excerpt($text): the_content, then wp_trim_words($text, 25, ' ')
function trimExcerpt(text) {
  let t = content.theContent(text);
  t = t.replace(/\]\]>/g, ']]&gt;');
  return cat.wpTrimWords(t, 25, ' ');
}

// One related post as the brand page builds it (slug, title, post_excerpt, post_image?, nicename, author_img)
async function blogCard(post) {
  const out = { slug: post.slug, title: content.texturizeHtml(post.title || '').trim() };
  out.post_excerpt = htmlDecode(content.excerpt(post));
  if (post.featuredMediaId) {
    const m = await media.getMedia(post.featuredMediaId);
    if (m) out.post_image = media.imageSrc(m, 'single-post-thumbnail')[0];
  }
  out.nicename = post.author ? post.author.displayName : '';
  out.author_img = content.avatar(post.author || {}, { def: content.AVTAR_URL });
  return out;
}

// Latest post linked to the brand (ACF select_brand), else the latest post
async function relatedBlog(termId) {
  let id = await brands.latestPostWithBrand(termId);
  if (!id) {
    const latest = await prisma.post.findFirst({ where: { type: 'post', status: 'publish' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
    id = latest ? latest.id : null;
  }
  if (!id) return [];
  const post = await prisma.post.findUnique({ where: { id }, include: { author: true } });
  return post ? blogCard(post) : [];
}

async function searchProductByBrand(req, data) {
  if (data.bslug === undefined || data.bslug === null) error({ message: 'Missing Parameter' });

  const filterBrand = data.brandsfilters;
  const filterDietary = data.dietaryfilters;
  const bslug = typeof data.bslug === 'string' || typeof data.bslug === 'number' ? brands.sanitizeSlug(data.bslug) : '';
  const found = bslug ? await cat.attrTerm('pa_manufacturer', { slug: bslug }) : null;
  if (!found) error({ message: 'Brand Not Found.' });

  const row = found.row;
  const obj = acf.attrTerm(row, 'pa_manufacturer');
  const offersForSale = await wc.productOfferForSales();

  const description = htmlDecode(cat.nl2br(row.description || ''));
  const brand = {
    name: row.name,
    description,
    shot_description: description !== '' ? trimExcerpt(description) : '',
    image: await acf.getField('brand_image', obj),
    banner_image: await acf.getField('brand_banner', obj),
  };
  // getMetaData($term_id, true): Yoast head of the term archive (get_category_link → /manufacturer/<slug>/)
  const seoMeta = await cat.seoMetaForTerm(row, 'pa_manufacturer', `${SITE_APP_URL}/manufacturer/${row.slug}/`);
  const faqSection = await acf.getField('faq_section', obj);
  const naturopath = await cat.naturopathTopPicks(obj, offersForSale, null);

  const { paged, numberposts } = cat.pageArgs(data, 12);
  const attrs = [{ taxonomy: 'pa_manufacturer', slugs: [bslug] }];
  if (truthy(filterBrand)) attrs.push({ taxonomy: 'pa_manufacturer', slugs: String(filterBrand).split(',').map(brands.sanitizeSlug) });
  if (truthy(filterDietary)) attrs.push({ taxonomy: 'pa_dietary_info', slugs: String(filterDietary).split(',').map(brands.sanitizeSlug) });
  const sort = data.sort !== undefined ? cat.sortArgs(data.sort) : cat.sortArgs('');

  const page = await brands.queryProducts({ attrs, perPage: numberposts, paged, ...sort, countTotal: true });
  const totalProducts = page.total;
  const pagination = { totalResults: totalProducts, totalPages: 0, currentPage: paged, currentPageCount: 0 };
  const products = [];
  if (page.ids.length) {
    for (const p of await cat.loadListing(page.ids)) products.push(await cat.listItem(p, offersForSale, { salePhoto: true, stock: true }));
    pagination.totalPages = cat.totalPages(totalProducts, numberposts);
    pagination.currentPageCount = products.length;
  }

  // Offers for this brand or all brands (2 newest current)
  const offers = [];
  const or = [{ key: 'select_brand', like: row.id }, { key: 'show_on_all_brands', like: 'show_all_brands' }];
  for (const o of await cat.currentOffers({ or, limit: 2 })) offers.push(await cat.offerCard(o));

  success({
    products,
    faq_section: faqSection,
    seoMeta,
    pagination,
    brand,
    offers,
    relatedBlog: await relatedBlog(row.id),
    naturopath_top_picks: naturopath,
  });
}

module.exports = [
  { path: '/get-product-by-brand/', methods: ['POST'], handler: searchProductByBrand },
];
