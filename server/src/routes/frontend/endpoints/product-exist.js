// product-exist-api.php — product page data by slug: POST /product-exist/ { product_slug }
const prisma = require('../../../db');
const { success, error } = require('../lib/respond');
const wc = require('../lib/wc');
const acf = require('../lib/acf');
const media = require('../lib/media');
const { getTerm, theExcerpt, avatarUrl } = require('../lib/wp');

// nl2br, then strip <br>s inside <ul>…</ul> (the plugin does this for list markup)
function descriptionHtml(desc) {
  const withBr = String(desc).replace(/(\r\n|\n\r|\n|\r)/g, '<br />$1');
  return withBr.replace(/<ul>[\s\S]*?<\/ul>/g, (m) => m.replace(/<br.*?>/g, ''));
}

// getRelatedBlog($productId): first post of the select_blog relationship
async function relatedBlog(p) {
  const out = {};
  const ids = await acf.getField('select_blog', acf.product(p));
  if (!ids || !ids.length) return [];
  const post = await prisma.post.findUnique({ where: { id: Number(ids[0]) }, include: { author: true } });
  if (!post) return out;
  out.slug = post.slug;
  out.title = post.title;
  out.post_excerpt = theExcerpt(post);
  if (post.featuredMediaId) {
    const src = media.imageSrc(await media.getMedia(post.featuredMediaId), 'single-post-thumbnail');
    if (src) out.post_image = src[0];
  }
  out.nicename = post.author ? post.author.displayName : '';
  out.author_img = avatarUrl(post.author || {});
  return out;
}


// getProductCategoryNames__($ids)
async function categoryNames(ids) {
  if (!ids.length) return [];
  const rows = await prisma.productCategory.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
  const byId = new Map(rows.map((r) => [r.id, r.name]));
  return ids.map((id) => byId.get(id)).filter((x) => x !== undefined);
}

async function checkProductExist(req, data) {
  if (data.product_slug === undefined) error({ message: 'Missing Parameter' });
  const slug = String(data.product_slug).trim();
  if (!slug) error({ message: 'Missing Parameter' });

  // get_posts: publish|redirect, must have a featured image and _price > 0
  const p = await prisma.product.findFirst({
    where: { slug, type: { not: 'variation' }, status: { in: ['publish', 'redirect'] }, price: { gt: 0 }, images: { some: {} } },
    include: wc.productInclude,
    orderBy: { createdAt: 'desc' },
  });
  if (!p) error({ message: 'Product not found' });

  const obj = acf.product(p);
  const product = await wc.productData(p);
  const relatedIds = product.upsell_ids;
  const isTaxable = p.taxStatus !== 'none';
  const accessLevel = await wc.accessLevel(p);
  const extraTags = await wc.productExtraTags(p, product);
  const offers = extraTags.includes('outofstock') ? [] : await wc.productOfferForSales();
  const customFields = await wc.productCustomFields(p);
  const manufacturer = await wc.getAttribute(p, 'pa_manufacturer');
  product.images = await media.imagesData(product.image_id, product.gallery_image_ids, true);
  const ingredients = await wc.getAttribute(p, 'ingredients');
  const featureDetail = await wc.getAttribute(p, 'details');
  const uses = await wc.getAttribute(p, 'uses');

  let brandSlug = '';
  let brandName = '';
  const [manufacturerTerm] = await wc.attributeTerms(p, 'pa_manufacturer');
  if (manufacturerTerm) {
    brandSlug = manufacturerTerm.slug;
    brandName = manufacturerTerm.name;
  } else {
    let brand = await acf.getField('brand', obj);
    if (!brand) brand = await acf.getField('Brand', obj);
    if (brand && typeof brand === 'object') {
      brandSlug = brand.slug;
      brandName = brand.name;
    } else if (brand) {
      const t = await getTerm(brand, undefined, { withCount: false });
      if (t) { brandSlug = t.slug; brandName = t.name; }
    }
  }

  const linked = [];
  for (const row of (await acf.getField('linked_product', obj)) || []) {
    linked.push({ slug: row.product_name ? row.product_name.post_name : null, display_name: row.display_name });
  }

  if (product.description !== '') product.description = descriptionHtml(product.description);

  const salePhoto = (await acf.getField('sale_photo', obj)) || '';
  const redirectEnable = await acf.getField('redirect_enable', obj);
  const gallary = (await acf.getField('gallary', obj)) ?? [];

  product.linkedProduct = linked;
  product.redirect_enable = redirectEnable;
  product.productExtraTags = extraTags;
  product.productOfferForSales = offers;
  product.productCustomFields = customFields;
  product.ingredients = ingredients;
  product.brand_slug = brandSlug;
  product.brand_name = brandName;
  product.uses = uses;
  product.featureDetail = featureDetail;
  product.manufacturer = manufacturer;
  product.seoMeta = wc.seoMetaForProduct(p);
  product.relatedBlog = await relatedBlog(p);
  product.is_taxable = isTaxable;
  product.access_level = accessLevel;
  product.category_names = await categoryNames(product.category_ids);
  product.sale_photo = salePhoto;
  product.categories = (p.categories || []).map((c) => c.name).sort((a, b) => a.localeCompare(b));
  product.gallary = gallary;

  const relatedProductsInfo = await wc.relatedProductInfo(relatedIds);
  success({ product, relatedProductsInfo });
}

module.exports = [
  { path: '/product-exist/', methods: ['POST'], handler: checkProductExist },
];

