import { Suspense, useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../auth';
import { useContentTypes } from '../contentTypes';
import { Loading } from './ui';

// Line icons (24×24, stroke) for the sidebar
const ICONS = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  pen: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  image: 'M4 4h16v16H4zM4 16l5-5 4 4 3-3 4 4M15.5 8.5h.01',
  file: 'M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8zM14 3v5h5M9 13h6M9 17h6',
  chat: 'M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z',
  cart: 'M3 4h2l2.4 11.2a1 1 0 0 0 1 .8h9.2a1 1 0 0 0 1-.8L20 8H6M9 20h.01M17 20h.01',
  box: 'M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  plug: 'M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0zM12 17v5',
  users: 'M16 20v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 20v-1a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
  wrench: 'M14.7 6.3a4 4 0 0 0 5 5L22 14l-8 8-2.3-2.3a4 4 0 0 0-5-5L2 10l4-4 2.3 2.3a4 4 0 0 0 5-5z',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 15.1H3a2 2 0 0 1 0-4h.1A1.7 1.7 0 0 0 4.6 9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 9 4.6V4.5a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0 1.2 2.9h.1a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  layers: 'M12 2 2 7l10 5 10-5zM2 17l10 5 10-5M2 12l10 5 10-5',
  sparkle: 'M12 3l1.9 5.8L20 10l-6.1 1.2L12 17l-1.9-5.8L4 10l6.1-1.2zM19 17l.8 2.2L22 20l-2.2.8L19 23l-.8-2.2L16 20l2.2-.8z',
  tag: 'M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8zM7.5 7.5h.01',
  gift: 'M20 12v9H4v-9M2 7h20v5H2zM12 22V7M12 7H7.5a2.5 2.5 0 1 1 0-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 1 0 0-5C13 2 12 7 12 7z',
  star: 'M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5L2.5 9.4l6.6-.9z',
  award: 'M12 15a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM8.2 13.9 7 22l5-3 5 3-1.2-8.1',
  menu: 'M3 6h18M3 12h18M3 18h18',
  mail: 'M3 5h18v14H3zM3 6l9 7 9-7',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  external: 'M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6',
  chevron: 'm9 6 6 6-6 6',
};
export function Icon({ name, size = 18 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[name] || ICONS.layers} />
    </svg>
  );
}
// Icons for known custom post types; anything else gets the generic one
const TYPE_ICONS = { frontend_menus: 'list', gr8_stories: 'sparkle', offers: 'tag', product_review: 'star', 'free-gift-offer': 'gift', gh_reward: 'award' };

const MENU = [
  { to: '/', label: 'Dashboard', icon: 'home', end: true },
  { label: 'Posts', icon: 'pen', base: '/posts', perm: 'content', children: [
    { to: '/posts', label: 'All Posts', end: true }, { to: '/posts/new', label: 'Add New' },
    { to: '/posts/categories', label: 'Categories' }, { to: '/posts/tags', label: 'Tags' },
  ] },
  { to: '/media', label: 'Media', icon: 'image', perm: 'content' },
  { label: 'Pages', icon: 'file', base: '/pages', perm: 'content', children: [{ to: '/pages', label: 'All Pages', end: true }, { to: '/pages/new', label: 'Add New' }] },
  { to: '/comments', label: 'Comments', icon: 'chat', perm: 'content' },
  { label: 'Store', icon: 'cart', base: '/woo', perm: 'shop', children: [
    { to: '/orders', label: 'Orders' }, { to: '/customers', label: 'Customers' }, { to: '/coupons', label: 'Coupons' },
    { to: '/reports', label: 'Reports (legacy)' }, { to: '/woo/settings', label: 'Settings' },
  ] },
  { label: 'Products', icon: 'box', base: '/products', perm: 'shop', children: [
    { to: '/products', label: 'All Products', end: true }, { to: '/products/new', label: 'Add New' }, { to: '/products/import', label: 'Import' },
    { to: '/products/categories', label: 'Categories' }, { to: '/products/tags', label: 'Tags' }, { to: '/products/brands', label: 'Brands' },
    { to: '/products/attributes', label: 'Attributes' }, { to: '/products/shipping-classes', label: 'Shipping classes' },
    { to: '/products/reviews', label: 'Reviews' },
  ] },
  { label: 'Analytics', icon: 'chart', base: '/analytics', perm: 'shop', children: [
    { to: '/analytics/overview', label: 'Overview' }, { to: '/analytics/products', label: 'Products' }, { to: '/analytics/revenue', label: 'Revenue' },
    { to: '/analytics/orders', label: 'Orders' }, { to: '/analytics/variations', label: 'Variations' }, { to: '/analytics/categories', label: 'Categories' },
    { to: '/analytics/coupons', label: 'Coupons' }, { to: '/analytics/taxes', label: 'Taxes' }, { to: '/analytics/stock', label: 'Stock' },
    { to: '/analytics/settings', label: 'Settings' },
  ] },
  { to: '/menus', label: 'Menus', icon: 'list', perm: 'settings' },
  { label: 'Forms', icon: 'mail', base: '/forms', perm: 'shop', children: [
    { to: '/forms', label: 'Entries', end: true }, { to: '/forms/notifications', label: 'Notifications' },
  ] },
  { label: 'Plugins', icon: 'plug', base: '/plugins', perm: 'shop', children: [
    { to: '/plugins', label: 'Overview', end: true }, { to: '/plugins/order-numbers', label: 'Order Numbers' }, { to: '/plugins/storewide-sale', label: 'Storewide Sale' }, { to: '/plugins/rewards', label: 'Reward Settings' },
    { to: '/plugins/auto-sku', label: 'Auto SKU' }, { to: '/plugins/smtp', label: 'Email (SMTP)' }, { to: '/plugins/email-log', label: 'Email Log' },
    { to: '/plugins/order-export', label: 'Order Export' }, { to: '/plugins/stock-notify', label: 'Stock Notify' },
  ] },
  { label: 'Users', icon: 'users', base: '/users', perm: 'users', children: [{ to: '/users', label: 'All Users', end: true }, { to: '/users/new', label: 'Add New' }] },
  { label: 'Tools', icon: 'wrench', base: '/tools', perm: 'settings', children: [{ to: '/tools/import', label: 'Import from old site' }, { to: '/tools/content-types', label: 'Content Types' }, { to: '/tools/api-keys', label: 'REST API keys' }] },
  { label: 'Settings', icon: 'gear', base: '/settings', perm: 'settings', children: [{ to: '/settings', label: 'General', end: true }, { to: '/settings/reading', label: 'Reading' }] },
];

const isOpen = (item, path) => item.base && (path.startsWith(item.base) || item.children.some((c) => path === c.to || path.startsWith(`${c.to}/`)));
const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');

export default function Layout() {
  const { user, logout, can } = useAuth();
  const { pathname } = useLocation();
  const { registry } = useContentTypes();
  const [navOpen, setNavOpen] = useState(false); // phone: sidebar drawer
  useEffect(() => { setNavOpen(false); window.scrollTo(0, 0); }, [pathname]);

  // Custom post types appear after Comments
  const custom = (registry ? registry.types : []).map((t) => ({
    label: t.label, icon: TYPE_ICONS[t.name] || 'layers', base: `/content/${t.name}`, perm: 'content',
    children: [
      { to: `/content/${t.name}`, label: `All ${t.label}`, end: true }, { to: `/content/${t.name}/new`, label: `Add new ${t.singular_label || t.label}` },
      ...registry.taxonomies.filter((x) => (t.taxonomies || []).includes(x.name) || (x.object_types || []).includes(t.name)).map((x) => ({ to: `/content/${t.name}/tax/${x.name}`, label: x.label })),
    ],
  }));
  const commentsAt = MENU.findIndex((m) => m.to === '/comments') + 1;
  const menu = [...MENU.slice(0, commentsAt), ...custom, ...MENU.slice(commentsAt)].filter((m) => !m.perm || can(m.perm));
  const section = menu.find((m) => (m.children ? isOpen(m, pathname) : (m.end ? pathname === m.to : pathname.startsWith(m.to))));

  return (
    <div className={`wp-shell${navOpen ? ' nav-open' : ''}`}>
      <nav className="wp-sidebar" aria-label="Main menu">
        <div className="brand"><span className="brand-mark" aria-hidden="true">S</span><span className="label">Store Admin</span></div>
        <ul className="wp-menu">
          {menu.map((m) => {
            if (!m.children) {
              const active = m.end ? pathname === m.to : pathname.startsWith(m.to);
              return (
                <li key={m.to} className={active ? 'active' : ''}>
                  <NavLink to={m.to} end={m.end}><span className="icon"><Icon name={m.icon} /></span><span className="label">{m.label}</span></NavLink>
                </li>
              );
            }
            const open = isOpen(m, pathname);
            return (
              <li key={m.label} className={open ? 'active open' : ''}>
                <NavLink to={m.children[0].to}>
                  <span className="icon"><Icon name={m.icon} /></span><span className="label">{m.label}</span>
                  <span className="caret" aria-hidden="true"><Icon name="chevron" size={14} /></span>
                </NavLink>
                <div className="wp-submenu-wrap" aria-hidden={!open}>
                  <ul className="wp-submenu">
                    {m.children.map((c) => <li key={c.to}><NavLink to={c.to} end={c.end} tabIndex={open ? undefined : -1} className={({ isActive }) => (isActive ? 'current' : '')}>{c.label}</NavLink></li>)}
                  </ul>
                </div>
              </li>
            );
          })}
        </ul>
      </nav>
      <button type="button" className="nav-scrim" aria-label="Close menu" onClick={() => setNavOpen(false)} />
      <div className="wp-main">
        <header className="wp-topbar">
          <span className="flex">
            <button type="button" className="topbar-icon nav-toggle" aria-label="Open menu" onClick={() => setNavOpen(true)}><Icon name="menu" /></button>
            <span className="topbar-section">{section ? section.label : 'Dashboard'}</span>
          </span>
          <span className="flex">
            <a className="topbar-link" href="/wp-json/" target="_blank" rel="noreferrer"><Icon name="external" size={15} /> API</a>
            <span className="user-chip" title={user?.email || ''}><span className="avatar">{initials(user?.name)}</span><span className="label">{user?.name}</span></span>
            <button type="button" className="topbar-icon" onClick={logout} aria-label="Log out" title="Log out"><Icon name="logout" /></button>
          </span>
        </header>
        <main className="wp-content">
          <Suspense fallback={<Loading />}>
            {/* animate between screens; "new" → "123" after a first save is the same screen, so it is not remounted */}
            <div key={pathname.replace(/\/(new|\d+)(?=\/|$)/g, '/:id')} className="page-enter"><Outlet /></div>
          </Suspense>
        </main>
      </div>
    </div>
  );
}
