// top-nav-bar-momenu-info-api.php — mobile menu + blog categories: POST /top-nav-bar-momenu-info/ { get_top_nav_bar_menu }
const acf = require('../lib/acf');
const { success, error } = require('../lib/respond');
const { TOP_NAV_TERM, phpTrueString, menuPosts, pick, categoryMenuTitles, blogCategoryTree } = require('../lib/menus');

const TERM_FIELDS = ['category', 'brands', 'promotions'];

// PHP array with int keys: a list when keys are 0..n-1, otherwise an object; empty → []
function phpArray(entries) {
  if (!entries.length) return [];
  if (entries.every(([k], i) => k === i)) return entries.map(([, v]) => v);
  return Object.fromEntries(entries);
}

const termInfo = (t) => ({ id: t ? t.term_id ?? null : null, name: t ? t.name ?? null : null, slug: t ? t.slug ?? null : null });

async function topNavBarMoMenuInfo(req, data) {
  if (data.get_top_nav_bar_menu === undefined || !phpTrueString(data.get_top_nav_bar_menu)) {
    error({ message: 'Missing Parameter' });
  }

  const menu = [];
  for (const post of await menuPosts(TOP_NAV_TERM)) {
    const obj = acf.post(post);
    const menuType = await acf.getField('item_type', obj);

    if (menuType === 'product_cat') {
      const categoryMenu = (await acf.getField('category_menu', obj)) || {};
      const titles = await categoryMenuTitles((categoryMenu.category || []).map((m) => m && m.item && m.item.term_id));
      const entry = {};
      for (const [key, items] of Object.entries(categoryMenu)) {
        if (TERM_FIELDS.includes(key)) {
          for (const m of Array.isArray(items) ? items : []) {
            let info;
            if (key === 'promotions') {
              info = { image: m.image, promotion_text: m.promotion_text, promotion_link: m.promotion_link };
            } else {
              const it = m && m.item;
              info = { id: pick(it, 'term_id', 'ID'), name: pick(it, 'name', 'post_title'), slug: pick(it, 'slug', 'post_name') };
              if (key === 'category') {
                const title = it && it.term_id ? titles.get(Number(it.term_id)) : null;
                if (title) info.name = title;
              }
            }
            entry.submenu = entry.submenu || {};
            (entry.submenu[key] = entry.submenu[key] || []).push(info);
          }
        } else if (key === 'category_info') {
          entry[key] = termInfo(items && typeof items === 'object' ? items : null);
        } else if (key === 'category_section') {
          const rows = [];
          (Array.isArray(items) ? items : []).forEach((sec, i) => {
            if (!sec || !sec.main_category) return;
            const info = termInfo(sec.main_category);
            const kids = Array.isArray(sec.child_categories) ? sec.child_categories : [];
            if (kids.length) info.child_categories = kids.map((c) => termInfo(c && c.child_category));
            rows.push([i, info]);
          });
          entry.submenu = entry.submenu || {};
          entry.submenu[key] = phpArray(rows);
        } else {
          entry[key] = items;
        }
        entry.type = 'category';
      }
      menu.push(entry);
    } else if (menuType === 'page') {
      const page = await acf.getField('page_menu', obj);
      menu.push({ type: 'page', id: page ? page.ID : null, name: page ? page.post_title : null, slug: page ? page.post_name : null });
    }
  }

  success({ menu, blogCat: await blogCategoryTree() });
}

module.exports = [
  { path: '/top-nav-bar-momenu-info/', methods: ['POST'], handler: topNavBarMoMenuInfo },
];
