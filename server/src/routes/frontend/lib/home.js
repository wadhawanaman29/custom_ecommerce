// Shared helpers for the front-page endpoints (home-page-info, home-banners-info, announcement).
const prisma = require('../../../db');
const acf = require('./acf');
const wc = require('./wc');
const media = require('./media');
const options = require('../../../lib/options');
const { htmlDecode } = require('./wp');

// get_option('page_on_front') → the Post row (or null)
async function frontPage() {
  const id = Number(await options.getOption('page_on_front', 0));
  return id ? prisma.post.findUnique({ where: { id } }) : null;
}

// Image alt text, falling back to the attachment title (live adds *_alt keys that the PHP copy in
// ebrand-api-new.php lacks; for images without alt text live returns the title)
async function imageAlt(id) {
  const m = id ? await media.getMedia(Number(id)) : null;
  if (!m) return '';
  return m.altText ? m.altText : (m.title || '');
}

// main_banner repeater → [{ desktop, mobile, link, desktop_alt, mobile_alt }]
async function mainBanners(obj) {
  const out = [];
  if (!obj) return out;
  const rows = (await acf.getField('main_banner', obj)) || [];
  const raw = (await acf.getField('main_banner', obj, false)) || [];
  for (let i = 0; i < rows.length; i++) {
    const b = rows[i];
    const r = raw[i] || {};
    out.push({
      main_banner_desktop_image: b.main_banner_desktop_image,
      main_banner_mobile_image: b.main_banner_mobile_image,
      main_banner_link: b.main_banner_link,
      main_banner_desktop_alt: await imageAlt(r.main_banner_desktop_image),
      main_banner_mobile_alt: await imageAlt(r.main_banner_mobile_image),
    });
  }
  return out;
}

// our_naturopaths_pick repeater → product cards. sized: getImgs_Data_SizeBased instead of getImgs_Data
async function naturopathsPick(obj, { sized = false } = {}) {
  const picks = (obj && (await acf.getField('our_naturopaths_pick', obj))) || [];
  if (!Array.isArray(picks) || !picks.length) return [];
  const offers = await wc.productOfferForSales();
  const products = [];
  for (const row of picks) {
    const ref = row && row.product;
    const pid = ref && typeof ref === 'object' ? ref.ID : ref;
    const p = pid ? await wc.wcGetProduct(pid) : null;
    if (!p) continue; // PHP fatals on a missing product
    const d = await wc.productData(p);
    const tags = await wc.productExtraTags(p, d);
    const salePhoto = await acf.getField('sale_photo', acf.product(p));
    products.push({
      id: d.id,
      name: htmlDecode(d.name),
      slug: d.slug,
      description: d.description,
      sku: d.sku,
      price: d.price,
      regular_price: d.regular_price,
      sale_price: d.sale_price,
      images: await media.imagesData(d.image_id, d.gallery_image_ids, false, sized),
      is_taxable: d.tax_status !== 'none',
      productExtraTags: tags,
      productOfferForSales: tags.includes('outofstock') ? [] : offers,
      access_level: await wc.accessLevel(p),
      sale_photo: salePhoto || '',
      stock_quantity: d.stock_quantity,
      backorders: d.backorders,
      stock_status: d.stock_status,
      manage_stock: d.manage_stock,
    });
  }
  return products;
}

module.exports = { frontPage, mainBanners, naturopathsPick };
