// top-nav-bar-menu-info-api.php — desktop mega menu: POST /top-nav-bar-menu-info/ { get_top_nav_bar_menu }
const acf = require('../lib/acf');
const { success, error } = require('../lib/respond');
const { htmlDecode } = require('../lib/wp');
const { TOP_NAV_TERM, phpTrueString, menuPosts, pick, categoryMenuTitles } = require('../lib/menus');

const TERM_FIELDS = ['category', 'brands', 'promotions'];
const RENAME = { 'Vitamins & Supplements': 'Supplements', 'Bath & Body': 'Skin' };

async function topNavBarMenuInfo(req, data) {
  if (data.get_top_nav_bar_menu === undefined || !phpTrueString(data.get_top_nav_bar_menu)) {
    error({ message: 'Missing Parameter' });
  }

  const posts = await menuPosts(TOP_NAV_TERM);
  const out = [];
  for (const post of posts) {
    const obj = acf.post(post);
    const menuType = await acf.getField('item_type', obj);

    if (menuType === 'product_cat') {
      const categoryMenu = (await acf.getField('category_menu', obj)) || {};
      const titleIds = (categoryMenu.category || [])
        .map((m) => (m && m.item && typeof m.item === 'object' ? m.item.term_id : null));
      const titles = await categoryMenuTitles(titleIds);
      const entry = {};
      for (const [key, items] of Object.entries(categoryMenu)) {
        if (TERM_FIELDS.includes(key)) {
          if (Array.isArray(items) && items.length) {
            entry.submenu = entry.submenu || {};
            entry.submenu[key] = entry.submenu[key] || [];
            for (const m of items) {
              let info = []; // PHP empty array → []
              if (key === 'promotions') {
                info = { image: m.image, promotion_text: m.promotion_text, promotion_link: m.promotion_link };
              } else if (key === 'category') {
                if (m.item && typeof m.item === 'object') {
                  info = { id: pick(m.item, 'term_id', 'ID'), name: pick(m.item, 'name', 'post_title'), slug: pick(m.item, 'slug', 'post_name') };
                  const title = titles.get(Number(m.item.term_id));
                  if (title) info.name = title;
                }
              } else {
                info = { id: pick(m.item, 'term_id', 'ID'), name: pick(m.item, 'name', 'post_title'), slug: pick(m.item, 'slug', 'post_name') };
              }
              entry.submenu[key].push(info);
            }
          }
        } else if (key === 'category_info') {
          const t = items && typeof items === 'object' ? items : {};
          let name = htmlDecode(t.name ?? '');
          if (RENAME[name] !== undefined) name = RENAME[name];
          entry[key] = { id: t.term_id ?? null, name, type: 'c', slug: t.slug ?? null };
        } else {
          entry[key] = items;
        }
        entry.type = 'category';
      }
      out.push(entry);
    } else if (menuType === 'page') {
      const page = await acf.getField('page_menu', obj);
      out.push({ type: 'page', id: page ? page.ID : null, name: page ? page.post_title : null, slug: page ? page.post_name : null });
    }
  }
  success(out);
}

module.exports = [
  { path: '/top-nav-bar-menu-info/', methods: ['POST'], handler: topNavBarMenuInfo },
];
