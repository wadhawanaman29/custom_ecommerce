// breadcrumb-api.php — category breadcrumb (parent mega-menu column): POST /breadcrumbs/ { cslug }
// No permission_callback in the PHP → public.
const prisma = require('../../../db');
const { success, EMPTY } = require('../lib/respond');
const { list } = require('../lib/meta');

// Raw (unformatted) ACF group value stored on the menu post
function categoryMenuRaw(post) {
  const m = list(post.meta).find((x) => x.key === 'acf:category_menu');
  return m && m.value && typeof m.value === 'object' ? m.value : null;
}

async function breadcrumbs(req, data) {
  const slug = data.cslug;
  const cat = slug === undefined || slug === null || slug === ''
    ? null
    : await prisma.productCategory.findFirst({ where: { slug: String(slug) } });
  if (!cat) return EMPTY; // the PHP callback returns nothing; live sends an empty body

  // SELECT post_id FROM wp_postmeta WHERE meta_value = <term_id> AND meta_key LIKE
  // 'category_menu_category_%_item' (any post status; first row in meta_key index order)
  const posts = await prisma.post.findMany({ where: { type: 'frontend_menus' }, orderBy: { id: 'asc' } });
  const hits = [];
  for (const p of posts) {
    const g = categoryMenuRaw(p);
    (Array.isArray(g && g.category) ? g.category : []).forEach((row, i) => {
      if (row && String(row.item) === String(cat.id)) hits.push({ key: `category_menu_category_${i}_item`, post: p, group: g });
    });
  }
  hits.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.post.id - b.post.id));
  const hit = hits[0];

  const out = { name: cat.name, id: cat.id, slug };
  if (hit) {
    const parentId = hit.group.category_info;
    const parent = parentId ? await prisma.productCategory.findUnique({ where: { id: Number(parentId) } }) : null;
    out.post_id = String(hit.post.id); // $wpdb->get_row values are strings
    out.parent_slug = parent ? parent.slug : null;
    out.parent_menu_name = parent ? parent.name : null;
  } else {
    out.post_id = '';
    out.parent_slug = '';
    out.parent_menu_name = '';
  }
  success(out);
}

module.exports = [
  { path: '/breadcrumbs/', methods: ['POST'], auth: false, handler: breadcrumbs },
];
