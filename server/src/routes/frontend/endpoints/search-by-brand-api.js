// search-by-brand-api.php — brand list: POST /searchbybrand/ { limit }
// paged is ignored (the plugin's offset code is commented out).
const acf = require('../lib/acf');
const { fatal, alphabetFilter, warmFieldMedia, nonEmptyAttrTerms } = require('../lib/brands');

// PHP loose `$v != ""`
const looseNotEmptyStr = (v) => !(v === '' || v === false);
// is the value usable as a divisor in `$totalResults / $limit` (null / $limit) without a fatal?
function divisible(v) {
  if (v === true) return true;
  if (typeof v === 'number') return v !== 0;
  if (typeof v !== 'string') return false;
  const m = v.match(/^[ \t\n\r\v\f]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?/); // numeric / leading-numeric
  return !!m && Number(m[0]) !== 0;
}

async function searchByBrand(req, data) {
  let limit;
  if (data.limit !== undefined && data.limit !== null && looseNotEmptyStr(data.limit)) limit = data.limit;

  let terms = await nonEmptyAttrTerms('pa_manufacturer'); // hide_empty, orderby name ASC
  const number = limit === undefined || typeof limit === 'object' ? 0 : Math.abs(parseInt(limit === true ? 1 : limit, 10) || 0);
  if (number > 0) terms = terms.slice(0, number);
  if (!terms.length) return undefined; // nothing sent: the callback returns null

  const objs = terms.map((t) => acf.attrTerm(t, 'pa_manufacturer'));
  await warmFieldMedia(objs, 'brand_image');
  const brandlist = [];
  for (let i = 0; i < terms.length; i++) {
    brandlist.push({ name: terms[i].name, slug: terms[i].slug, image: await acf.getField('brand_image', objs[i]) });
  }
  if (!divisible(limit)) fatal(); // ceil($totalResults / $limit) with no/zero/non-numeric limit
  return { success: true, data: { brandlist, filter_options: alphabetFilter(terms.map((t) => t.name)) } };
}

module.exports = [
  { path: '/searchbybrand/', methods: ['POST'], handler: searchByBrand },
];
