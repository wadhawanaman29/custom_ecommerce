// Shared helpers for the "frontend_menus" endpoints (top-nav-bar-menu-info, top-nav-bar-momenu-info,
// footer-menu-info, breadcrumbs).
const prisma = require('../../../db');
const acf = require('./acf');

const TOP_NAV_TERM = 1195; // frontend_menu_categories: top nav
const FOOTER_TERM = 1193; // frontend_menu_categories: footer
// The PHP plugin hard-codes the term IDs of the gr8health site. A database where the categories were
// created (not imported) has other IDs, so the terms are also matched by their slug.
const TERM_SLUGS = { [TOP_NAV_TERM]: 'top-nav-menu', [FOOTER_TERM]: 'footer-menu' };

// PHP `trim($x) == true`: any string except "" and "0"
function phpTrueString(v) {
  if (v === undefined || v === null || v === false) return false;
  if (v === true) return true;
  const s = String(v).trim();
  return s !== '' && s !== '0';
}

// get_posts(post_type frontend_menus, publish, tax term) ordered like the PHP query
async function menuPosts(termId, { orderBy = 'menu_order', take } = {}) {
  return prisma.post.findMany({
    where: {
      type: 'frontend_menus', status: 'publish',
      terms: { some: TERM_SLUGS[termId] ? { OR: [{ id: termId }, { taxonomy: 'frontend_menu_categories', slug: TERM_SLUGS[termId] }] } : { id: termId } },
    },
    orderBy: orderBy === 'menu_order' ? [{ menuOrder: 'asc' }, { id: 'asc' }] : [{ createdAt: 'desc' }, { id: 'desc' }],
    ...(take ? { take } : {}),
  });
}

// `$a ? $a : $b` on an object that may be a WP_Term or a WP_Post (or null)
function pick(obj, a, b) {
  if (!obj || typeof obj !== 'object') return null;
  return obj[a] ? obj[a] : (obj[b] ?? null);
}

// getCategoryMenuTitle($id): get_field('menu_title', 'product_cat_<id>') for many ids
async function categoryMenuTitles(ids) {
  const uniq = [...new Set(ids.filter(Boolean).map(Number))];
  if (!uniq.length) return new Map();
  const rows = await prisma.productCategory.findMany({ where: { id: { in: uniq } } });
  const out = new Map();
  for (const r of rows) out.set(r.id, await acf.getField('menu_title', acf.productCat(r)));
  return out;
}

// get_categories(parent 0) + get_categories(child_of) per parent: hide_empty (own published-post
// count), ordered by name → [{ name, slug, subcat: [{ name, slug }] }]
async function blogCategoryTree() {
  const { cmpName } = require('./content');
  const all = await prisma.term.findMany({ where: { taxonomy: 'category' }, include: { _count: { select: { posts: { where: { status: 'publish', type: 'post' } } } } } });
  all.sort((a, b) => cmpName(a.name, b.name));
  const nonEmpty = (t) => t._count.posts > 0;
  const descendants = (id) => {
    const out = new Set();
    const walk = (pid) => { for (const t of all) if (t.parentId === pid) { out.add(t.id); walk(t.id); } };
    walk(id);
    return out;
  };
  return all.filter((t) => t.parentId === 0 && nonEmpty(t)).map((cat) => {
    const kids = descendants(cat.id);
    return {
      name: cat.name,
      slug: cat.slug,
      subcat: all.filter((t) => kids.has(t.id) && nonEmpty(t)).map((t) => ({ name: t.name, slug: t.slug })),
    };
  });
}

module.exports = { TOP_NAV_TERM, FOOTER_TERM, phpTrueString, menuPosts, pick, categoryMenuTitles, blogCategoryTree };
