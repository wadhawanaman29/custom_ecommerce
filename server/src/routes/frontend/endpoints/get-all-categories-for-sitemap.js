// get-all-categories-for-sitemap-api.php — POST /get-all-categories-for-sitemap/ { paged, numberposts }:
// slugs of non-empty product categories ordered by term_id (minus container categories)
const { success } = require('../lib/respond');
const { allProductCats, hideEmptyHierarchical } = require('../lib/catalog');
const blog = require('../lib/blog');

const FILTER_PARENT_SLUGS = ['products', 'department', 'uncategorized'];
const absint = (v) => Math.abs(parseInt(v, 10) || 0);

async function getAllCategoriesForSitemap(req, data) {
  let paged = 1;
  let numberposts = 500;
  if (data.paged !== undefined && data.paged !== null) { const t = blog.ptrim(data.paged); if (!blog.emptyStr(t)) paged = t; }
  if (data.numberposts !== undefined && data.numberposts !== null) { const t = blog.ptrim(data.numberposts); if (!blog.emptyStr(t)) numberposts = t; }
  const number = absint(numberposts);
  const offset = absint((parseFloat(paged) - 1) * parseFloat(numberposts));

  // get_terms(product_cat, hide_empty, number, offset, orderby term_id) on a hierarchical taxonomy:
  // empty terms stay when a descendant is non-empty; then the number/offset page
  const cats = (await allProductCats()).sort((a, b) => a.id - b.id);
  let terms = hideEmptyHierarchical(cats);
  if (number) terms = terms.slice(offset, offset + number);

  const categories = terms
    .filter((t) => !FILTER_PARENT_SLUGS.includes(String(t.slug).toLowerCase()))
    .map((t) => ({ slug: t.slug, modified: '' }));
  success({ categories });
}

module.exports = [
  { path: '/get-all-categories-for-sitemap/', methods: ['POST'], handler: getAllCategoriesForSitemap },
];
