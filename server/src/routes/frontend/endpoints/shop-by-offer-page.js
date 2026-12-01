// shop-by-offer-page-api.php — the "Shop by offer" page: current offers plus the category / brand
// filters they target: POST /shop-by-offer-page/ { shop_by_offer_page }
const { success, error } = require('../lib/respond');
const acf = require('../lib/acf');
const catalog = require('../lib/catalog');
const { phpEmpty, termsById, termFor, nonEmptyTerms, getFilterData } = require('../lib/offers');

const asList = (v) => (Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.values(v) : (phpEmpty(v) ? [] : [v])));

async function getShopByOfferPage(req, data) {
  if (data.shop_by_offer_page === undefined || data.shop_by_offer_page === null || phpEmpty(data.shop_by_offer_page)) {
    error({ message: 'Missing Parameter' });
  }

  const offers = await catalog.currentOffers();

  // ACF reads first, then one batched term lookup per taxonomy
  const rows = [];
  for (const o of offers) {
    const obj = acf.post(o);
    const allCats = await acf.getField('show_on_all_categories', obj);
    const allBrands = await acf.getField('show_on_all_brands', obj);
    const cats = phpEmpty(allCats) ? await acf.getField('select_category', obj) : null;
    const brands = phpEmpty(allBrands) ? await acf.getField('select_brand', obj) : null;
    rows.push({ o, allCats, allBrands, cats, brands });
  }
  const catMap = await termsById(rows.flatMap((r) => asList(r.cats)), 'product_cat');
  const brandMap = await termsById(rows.flatMap((r) => asList(r.brands)), 'pa_manufacturer');
  let allCatTerms = null;
  let allBrandTerms = null;

  const offersData = [];
  let filtersCategory = [];
  let filtersBrand = [];
  for (const r of rows) {
    if (!phpEmpty(r.allCats)) {
      if (!allCatTerms) allCatTerms = await nonEmptyTerms('product_cat');
      if (allCatTerms.length) filtersCategory = getFilterData(allCatTerms, filtersCategory);
    } else if (!phpEmpty(r.cats)) {
      filtersCategory = getFilterData(asList(r.cats).map((id) => termFor(catMap, id)), filtersCategory);
    }

    if (!phpEmpty(r.allBrands)) {
      if (!allBrandTerms) allBrandTerms = await nonEmptyTerms('pa_manufacturer');
      if (allBrandTerms.length) filtersBrand = getFilterData(allBrandTerms, filtersBrand);
    } else if (!phpEmpty(r.brands)) {
      filtersBrand = getFilterData(asList(r.brands).map((id) => termFor(brandMap, id)), filtersBrand);
    }

    offersData.push(await catalog.offerCard(r.o, { signup: false }));
  }

  if (filtersCategory.length) filtersCategory = catalog.sortByName(filtersCategory);
  if (filtersBrand.length) filtersBrand = catalog.sortByName(filtersBrand);

  success({ offersData, filtersCategory, filtersBrand });
}

module.exports = [
  { path: '/shop-by-offer-page/', methods: ['POST'], handler: getShopByOfferPage },
];
