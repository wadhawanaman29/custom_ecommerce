// home-page-info-api.php — home page sections: POST /home-page-info/ { get_home_page_info }
const prisma = require('../../../db');
const acf = require('../lib/acf');
const media = require('../lib/media');
const content = require('../lib/content');
const { success, error } = require('../lib/respond');
const { htmlDecode, avatarUrl } = require('../lib/wp');
const { phpTrueString } = require('../lib/menus');
const { frontPage, mainBanners, naturopathsPick } = require('../lib/home');

// htmlspecialchars_decode (PHP 8.1 default flags: ENT_QUOTES)
const specialDecode = (s) => (s === null || s === undefined ? s : String(s)
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#0*39;/g, "'").replace(/&amp;/g, '&'));

const empty = (v) => v === null || v === undefined || v === false || v === '' || v === '0' || (Array.isArray(v) && !v.length);

async function departments(rows) {
  const out = [];
  if (!Array.isArray(rows)) return out;
  const ids = rows.map((r) => r && r.department && r.department.term_id).filter(Boolean);
  const cats = new Map((await prisma.productCategory.findMany({ where: { id: { in: ids } }, select: { id: true, imageId: true } }))
    .map((c) => [c.id, c]));
  for (const r of rows) {
    const t = (r && r.department) || {};
    const c = cats.get(Number(t.term_id));
    const src = c && c.imageId ? media.imageSrc(await media.getMedia(c.imageId), 'medium_large') : null;
    out.push({ name: specialDecode(t.name ?? ''), slug: t.slug ?? null, thumbnail: src ? src[0] : '' });
  }
  return out;
}

async function blogs(rows) {
  const out = [];
  if (!Array.isArray(rows)) return out;
  for (const r of rows) {
    const ref = r && r.blog_post;
    const id = ref && typeof ref === 'object' ? ref.ID : ref;
    const post = id ? await prisma.post.findUnique({ where: { id: Number(id) }, include: { author: true } }) : null;
    if (!post) continue;
    const [cat] = await content.postCategories(post.id);
    out.push({
      title: post.title,
      short_description: htmlDecode(content.excerpt(post)),
      imageUrl: await content.thumbnailUrl(post),
      slug: post.slug,
      cat_name: cat ? cat.name : null,
      color: cat ? await content.categoryColor(cat) : null,
      nicename: post.author ? post.author.displayName : '',
      author_img: avatarUrl(post.author || {}),
    });
  }
  return out;
}

// WP_Query gr8_stories (6, newest first)
async function stories() {
  const posts = await prisma.post.findMany({
    where: { type: 'gr8_stories', status: 'publish' },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 6,
  });
  let totalSlides = 0;
  if (!posts.length) return { gr8Stories: [], totalSlides };
  const out = { story_banner: '', stories: [] };
  for (const post of posts) {
    const obj = acf.post(post);
    const storyType = await acf.getField('story_type', obj);
    const s = {
      title: content.texturize(post.title),
      short_description: htmlDecode(content.excerpt(post)),
      story_type: storyType,
      banner_image: storyType,
    };
    if (storyType === 'image_story') {
      const f = await acf.getField('image_story', obj);
      if (f && !empty(f.story)) {
        s.image_story_fields = f.story;
        totalSlides += Array.isArray(f.story) ? f.story.length : Object.keys(f.story).length;
        if (empty(out.story_banner)) out.story_banner = f.story[0] ? f.story[0].story_image : null;
      }
    } else {
      const f = await acf.getField('video_story_fields', obj);
      if (f && !empty(f.video_url)) {
        totalSlides += 1;
        s.video_url = f.video_url;
        const full = await content.thumbnailUrl(post, 'full');
        if (full) s.banner_image = full;
      }
    }
    out.stories.push(s);
  }
  return { gr8Stories: out, totalSlides };
}

// top_brand_home: up to 12 pa_manufacturer terms that have a brand_image
async function brandList(ids) {
  const out = [];
  for (const raw of Array.isArray(ids) ? ids : []) {
    if (out.length >= 12) break;
    const id = raw && typeof raw === 'object' ? raw.term_id : raw;
    const term = id ? await prisma.attributeTerm.findFirst({ where: { id: Number(id), attribute: { slug: 'manufacturer' } } }) : null;
    if (!term) continue;
    const image = await acf.getField('brand_image', acf.attrTerm(term));
    if (image) out.push({ name: term.name, slug: term.slug, image });
  }
  return out;
}

function categoryTabs(rows) {
  const out = [];
  (Array.isArray(rows) ? rows : []).forEach((row, i) => {
    const tab = { tab_name: row.tab_name, tab_id: `tab_${i}` };
    const subs = Array.isArray(row.category_categories) ? row.category_categories : [];
    if (subs.length) tab.sub_cat = subs.map((t) => ({ sub_name: t ? t.name : null, sub_slug: t ? t.slug : null }));
    out.push(tab);
  });
  return out;
}

async function homePageInfo(req, data) {
  if (data.get_home_page_info === undefined || !phpTrueString(data.get_home_page_info)) {
    error({ message: 'Missing Parameter' });
  }
  const page = await frontPage();
  const obj = page ? acf.post(page) : null;
  const field = async (name) => (obj ? acf.getField(name, obj) : null);

  const products = await naturopathsPick(obj);
  const showGr8Stories = await field('show_gr8_stories');
  let topBannerTitle = await field('top_banner_title');
  if (empty(topBannerTitle)) topBannerTitle = "Australia's Trusted Health Food and Supplements Shop";
  let topBannerDescription = await field('top_banner_description');
  if (empty(topBannerDescription)) topBannerDescription = '';
  const bannerImage = page ? (await content.thumbnailUrl(page, 'full')) || false : false;
  const brands = await brandList(await field('top_brand_home'));
  const { gr8Stories, totalSlides } = showGr8Stories ? await stories() : { gr8Stories: [], totalSlides: 0 };

  success({
    topBannerTitle,
    top_banner_description: topBannerDescription,
    shopByDepartment: await departments(await field('shop_by_department')),
    blogSection: await blogs(await field('blog_section')),
    showGr8Stories,
    gr8Stories,
    bannerImage,
    totalSlides,
    seoMeta: page ? await content.seoMetaForPost(page) : null,
    BrandBannerSlider: await field('brand_banner_slider'),
    categoryTab: categoryTabs(await field('category_tab')),
    brandList: brands,
    brandListMobile: brands,
    banners: await mainBanners(obj),
    ourNaturopathsPick: products,
  });
}

module.exports = [
  { path: '/home-page-info/', methods: ['POST'], handler: homePageInfo },
];
