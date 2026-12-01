// footer-menu-info-api.php — footer columns: POST /footer-menu-info/ { get_footer_menu }
const acf = require('../lib/acf');
const { success, error } = require('../lib/respond');
const { FOOTER_TERM, phpTrueString, menuPosts } = require('../lib/menus');

const TERM_FIELDS = ['shop_by_department', 'shop_by_brand', 'shop_by_condition'];

async function footerMenuInfo(req, data) {
  if (data.get_footer_menu !== undefined && phpTrueString(data.get_footer_menu)) {
    const [menu] = await menuPosts(FOOTER_TERM, { orderBy: 'date', take: 1 });
    if (menu) {
      const menuItems = (await acf.getField('menu_items', acf.post(menu))) || {};
      const out = [];
      for (const [key, col] of Object.entries(menuItems)) {
        const entry = { heading: col ? col.heading ?? null : null, frontend_slug: col ? col.frontend_slug ?? null : null };
        if (key === 'language_&_currency') {
          entry.items = col ? col.menu_items ?? null : null;
        } else {
          for (const item of (col && Array.isArray(col.menu_items) ? col.menu_items : [])) {
            const it = item && item.item && typeof item.item === 'object' ? item.item : {};
            entry.items = entry.items || [];
            if (TERM_FIELDS.includes(key)) {
              entry.items.push({ id: it.term_id ?? null, name: it.name ?? null, slug: it.slug ?? null });
            } else if (key === 'customer_care') {
              entry.items.push({ id: it.ID ?? null, name: it.post_title ?? null, slug: it.post_name ?? null, frontendslug: 'p' });
            } else {
              entry.items.push(item);
            }
          }
        }
        out.push(entry);
      }
      success(out);
    }
  }
  error({ message: 'Missing Parameter' });
}

module.exports = [
  { path: '/footer-menu-info/', methods: ['POST'], handler: footerMenuInfo },
];
