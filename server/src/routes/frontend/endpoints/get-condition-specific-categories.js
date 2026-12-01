// get-condition-specific-categories.php — children of the "Condition Specific" product category:
// POST /get-condition-specific-categories/ (limit/paged are ignored: the plugin hard-codes 300)
const prisma = require('../../../db');
const media = require('../lib/media');
const cat = require('../lib/catalog');
const { alphabetFilter, productCatsOrdered } = require('../lib/brands');

const LIMIT = 300;
const NEEDLE = 'condition specific';

async function hasPublishedProducts(catIds) {
  const r = await prisma.$queryRawUnsafe(
    `SELECT 1 AS x FROM _ProductToCategory pc JOIN Product p ON p.id = pc.A
     WHERE pc.B IN (${catIds.map(() => '?').join(',')}) AND p.status = 'publish' AND p.parentId IS NULL LIMIT 1`, ...catIds,
  );
  return r.length > 0;
}

async function getConditionSpecificCategories() {
  // get_terms('product_cat', ['search' => 'Condition Specific']) — hide_empty (a term stays when it or a
  // descendant has published products), WC term order; the first match
  const candidates = (await productCatsOrdered({})).filter((c) => c.name.toLowerCase().includes(NEEDLE) || c.slug.toLowerCase().includes(NEEDLE));
  let id = null;
  for (const c of candidates) {
    if (await hasPublishedProducts(await cat.catWithChildren(c.id))) { id = c.id; break; }
  }

  // get_terms(['hide_empty' => 0, 'number' => 300, 'parent' => $id]); a null parent is ignored
  const terms = (await productCatsOrdered(id === null ? {} : { parentId: id })).slice(0, LIMIT);
  if (!terms.length) return undefined;

  await media.getMediaMany(terms.map((t) => t.imageId).filter(Boolean));
  const shoplist = [];
  for (const t of terms) {
    // wp_get_attachment_url(thumbnail_id) → false when there is none
    const m = t.imageId ? await media.getMedia(t.imageId) : null;
    shoplist.push({ name: t.name, slug: t.slug, image: m ? media.guid(m) : false });
  }
  return { success: true, data: { shoplist, filter_options: alphabetFilter(terms.map((t) => t.name)) } };
}

module.exports = [
  { path: '/get-condition-specific-categories/', methods: ['POST'], handler: getConditionSpecificCategories },
];
