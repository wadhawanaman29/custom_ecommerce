// category-exist-api.php — category page: POST /category-exist/
// { category_slug: [slug, child, …], brands, dietary_info, numberposts, paged, orderby }
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const wc = require('../lib/wc');
const acf = require('../lib/acf');
const media = require('../lib/media');
const cat = require('../lib/catalog');
const content = require('../lib/content');
const { htmlDecode } = require('../lib/wp');

const FILTER_PARENT_CAT = [0, 10044, 10045]; // no parent, Products, Department

// choose_category_blog → [{ title, slug, post_excerpt, nicename, author_img, post_image? }]
async function relatedBlog(obj) {
  let v = await acf.getField('choose_category_blog', obj, false);
  if (Array.isArray(v)) v = v[0];
  if (v && typeof v === 'object') v = v.ID ?? v.id;
  const id = parseInt(v, 10);
  if (!id) return [];
  const post = await prisma.post.findFirst({ where: { id, status: { not: 'trash' } }, include: { author: true } });
  if (!post) return [];
  const out = { title: post.title, slug: post.slug };
  const ex = content.excerpt(post);
  out.post_excerpt = ex ? htmlDecode(ex) : '';
  out.nicename = post.author ? post.author.displayName : '';
  out.author_img = content.avatar(post.author || {}, { def: content.AVTAR_URL });
  if (post.featuredMediaId) {
    const m = await media.getMedia(post.featuredMediaId);
    if (m) out.post_image = media.imageSrc(m, 'single-post-thumbnail')[0];
  }
  return [out];
}

async function trending(obj) {
  const v = await acf.getField('trending', obj, false);
  const ids = (Array.isArray(v) ? v : v ? [v] : []).map((x) => parseInt(x && typeof x === 'object' ? x.ID : x, 10)).filter(Boolean);
  if (!ids.length) return [];
  const rows = await prisma.product.findMany({ where: { id: { in: ids }, status: { notIn: ['trash', 'auto-draft'] } }, include: wc.productInclude });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out = [];
  for (const id of ids) {
    const p = byId.get(id);
    if (!p) continue;
    const data = await wc.productData(p);
    out.push({ image: await media.imagesData(data.image_id, data.gallery_image_ids), title: htmlDecode(data.name), pid: id, slug: data.slug });
  }
  return out;
}

async function checkCategoryExist(req, data) {
  if (data.category_slug === undefined || data.category_slug === null) error({ message: 'Missing Parameter' });
  let slugs = data.category_slug;
  if (slugs && typeof slugs === 'object' && !Array.isArray(slugs)) slugs = Object.values(slugs);
  if (!Array.isArray(slugs) || !slugs.length) error({ message: 'Missing Parameter' });

  const brands = cat.ptrim(data.brands);
  const dietaryInfo = cat.ptrim(data.dietary_info);
  const offersForSale = await wc.productOfferForSales();

  let parentId = 0;
  let found = null;
  let issue = false;
  for (let i = 0; i < slugs.length; i++) {
    const s = slugs[i];
    found = typeof s === 'string' || typeof s === 'number' ? await cat.productCatTerm({ slug: String(s) }) : null;
    if (!found) { issue = true; break; }
    if (slugs.length > 1) {
      if (i !== 0 && parentId !== found.term.parent) { issue = true; break; }
      parentId = found.term.term_id;
    }
  }
  if (!found) issue = true;
  if (issue) error({ message: 'Category not found' });

  const row = found.row;
  const category = { ...found.term };
  const obj = acf.productCat(row);
  const backgroundColor = await acf.getField('colour', obj);
  const bannerTitle = await acf.getField('banner_title', obj);
  const seoMeta = await cat.seoMetaForTerm(row, 'product_cat', `${cat.FRONTEND_APP_URL}c/${row.slug}`);
  category.backgroundColor = backgroundColor;
  category.bannerTitle = bannerTitle;
  if (bannerTitle) category.name = bannerTitle;

  let parentInfo = [];
  if (category.parent && !FILTER_PARENT_CAT.includes(category.parent)) {
    const pc = await prisma.productCategory.findUnique({ where: { id: category.parent } });
    if (pc) parentInfo = { id: pc.id, name: pc.name, slug: pc.slug };
  }
  category.parent_info = parentInfo;

  const { paged, numberposts } = cat.pageArgs(data, 50);
  const sort = data.orderby !== undefined ? cat.sortArgs(data.orderby) : cat.sortArgs('');

  // getTaxQuery($dietaryInfo, $brands, $termId)
  const attrs = [];
  if (!cat.emptyStr(dietaryInfo)) attrs.push({ taxonomy: 'pa_dietary_info', slugs: dietaryInfo.split(',') });
  if (!cat.emptyStr(brands)) attrs.push({ taxonomy: 'pa_manufacturer', slugs: brands.split(',') });
  const catIds = await cat.catWithChildren(row.id);

  const page = await cat.queryProducts({ catIds, attrs, perPage: numberposts, paged, ...sort, countTotal: true });
  const totalProducts = page.total;
  const fo = await cat.filterOptions(page.where);
  const filterOptions = { brands: fo.pa_manufacturer, dietary_info: fo.pa_dietary_info };

  const products = [];
  const pagination = { totalProducts, totalPages: 0, currentPage: paged, productCount: 0 };
  if (page.ids.length) {
    const rows = await cat.loadListing(page.ids);
    const names = await cat.categoryNamesFor(page.ids);
    for (const p of rows) products.push(await cat.listItem(p, offersForSale, { salePhoto: true, stock: true, categories: names }));
    pagination.totalPages = cat.totalPages(totalProducts, numberposts);
    pagination.productCount = products.length;
  }

  // Offers for this category (or all categories / the parent category)
  const or = [{ key: 'select_category', like: row.id }, { key: 'show_on_all_categories', like: 'show_all_cat' }];
  if (!Array.isArray(parentInfo)) or.push({ key: 'select_category', like: parentInfo.id });
  const offers = [];
  for (const o of await cat.currentOffers({ or, limit: 5 })) offers.push(await cat.offerCard(o));

  const faqSection = await acf.getField('faq_section', obj);
  // global $post after the loops: last product of this page, else last of the count loop
  const globalPost = page.ids.length ? page.ids[page.ids.length - 1] : await cat.lastOfDefaultOrder(page.where);
  const naturopath = await cat.naturopathTopPicks(obj, offersForSale, globalPost);
  const trendingProductArray = await trending(obj);

  success({
    relatedBlog: await relatedBlog(obj),
    category,
    seoMeta,
    products,
    pagination,
    filter_options: filterOptions,
    offers,
    faq_section: faqSection,
    naturopath_top_picks: naturopath,
    trendingProductArray,
  });
}

module.exports = [
  { path: '/category-exist/', methods: ['POST'], handler: checkCategoryExist },
];
