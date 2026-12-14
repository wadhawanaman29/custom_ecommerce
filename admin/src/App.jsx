import { lazy, useEffect } from 'react';
import { Navigate, Route, Routes, useParams } from 'react-router-dom';
import { api, custom } from './api';
import { useAuth } from './auth';
import { setCurrency } from './format';
import Layout from './components/Layout';
import { Loading } from './components/ui';
import Login from './pages/Login';
const Dashboard = lazy(() => import('./pages/Dashboard'));
const ProductsList = lazy(() => import('./pages/products/ProductsList'));
const ProductEdit = lazy(() => import('./pages/products/ProductEdit'));
const Attributes = lazy(() => import('./pages/products/Attributes'));
const AttributeTerms = lazy(() => import('./pages/products/AttributeTerms'));
const Reviews = lazy(() => import('./pages/products/Reviews'));
const ProductImport = lazy(() => import('./pages/products/ProductImport'));
const TermsPage = lazy(() => import('./pages/TermsPage'));
const OrdersList = lazy(() => import('./pages/orders/OrdersList'));
const OrderEdit = lazy(() => import('./pages/orders/OrderEdit'));
const CustomersList = lazy(() => import('./pages/customers/CustomersList'));
const UserEdit = lazy(() => import('./pages/customers/UserEdit'));
const CouponsList = lazy(() => import('./pages/coupons/CouponsList'));
const CouponEdit = lazy(() => import('./pages/coupons/CouponEdit'));
const PostsList = lazy(() => import('./pages/content/PostsList'));
const PostEdit = lazy(() => import('./pages/content/PostEdit'));
const MediaLibrary = lazy(() => import('./pages/content/MediaLibrary'));
const Comments = lazy(() => import('./pages/content/Comments'));
const Menus = lazy(() => import('./pages/content/Menus'));
const WooSettings = lazy(() => import('./pages/settings/WooSettings'));
const SiteSettings = lazy(() => import('./pages/settings/SiteSettings'));
const Reports = lazy(() => import('./pages/settings/Reports'));
const Import = lazy(() => import('./pages/tools/Import'));
const CategoriesReport = lazy(() => import('./pages/analytics/Reports').then((m) => ({ default: m.CategoriesReport })));
const CouponsReport = lazy(() => import('./pages/analytics/Reports').then((m) => ({ default: m.CouponsReport })));
const OrdersReport = lazy(() => import('./pages/analytics/Reports').then((m) => ({ default: m.OrdersReport })));
const Overview = lazy(() => import('./pages/analytics/Reports').then((m) => ({ default: m.Overview })));
const ProductsReport = lazy(() => import('./pages/analytics/Reports').then((m) => ({ default: m.ProductsReport })));
const RevenueReport = lazy(() => import('./pages/analytics/Reports').then((m) => ({ default: m.RevenueReport })));
const TaxesReport = lazy(() => import('./pages/analytics/Reports').then((m) => ({ default: m.TaxesReport })));
const Stock = lazy(() => import('./pages/analytics/Stock'));
const AnalyticsSettings = lazy(() => import('./pages/analytics/AnalyticsSettings'));
const ContentList = lazy(() => import('./pages/content/ContentList'));
const ContentEdit = lazy(() => import('./pages/content/ContentEdit'));
const ContentTypes = lazy(() => import('./pages/tools/ContentTypes'));
const AutoSku = lazy(() => import('./pages/plugins/PluginPages').then((m) => ({ default: m.AutoSku })));
const EmailLog = lazy(() => import('./pages/plugins/PluginPages').then((m) => ({ default: m.EmailLog })));
const OrderExport = lazy(() => import('./pages/plugins/PluginPages').then((m) => ({ default: m.OrderExport })));
const OrderNumbers = lazy(() => import('./pages/plugins/PluginPages').then((m) => ({ default: m.OrderNumbers })));
const PluginsOverview = lazy(() => import('./pages/plugins/PluginPages').then((m) => ({ default: m.PluginsOverview })));
const Smtp = lazy(() => import('./pages/plugins/PluginPages').then((m) => ({ default: m.Smtp })));
const StockNotify = lazy(() => import('./pages/plugins/PluginPages').then((m) => ({ default: m.StockNotify })));
const FormEntries = lazy(() => import('./pages/forms/Forms').then((m) => ({ default: m.FormEntries })));
const FormNotifications = lazy(() => import('./pages/forms/Forms').then((m) => ({ default: m.FormNotifications })));
const StorewideSale = lazy(() => import('./pages/plugins/PluginPages').then((m) => ({ default: m.StorewideSale })));
const RewardSettings = lazy(() => import('./pages/plugins/PluginPages').then((m) => ({ default: m.RewardSettings })));
import { ContentTypesProvider, useContentTypes } from './contentTypes';
import { wp } from './api';

// Custom taxonomy screen (e.g. Frontend Menu Categories)
function CustomTaxonomyPage() {
  const { tax } = useParams();
  const { registry } = useContentTypes();
  if (!registry) return <Loading />;
  const t = registry.taxonomies.find((x) => x.name === tax);
  if (!t) return <div className="notice notice-error"><span>Unknown taxonomy.</span></div>;
  return <TermsPage key={t.name} cfg={{ taxonomy: t.name, title: t.label, singular: (t.singular_label || t.label).toLowerCase(), path: wp(t.rest_base || t.name), hierarchical: !!t.hierarchical, wp: true }} />;
}
const ApiKeys = lazy(() => import('./pages/tools/ApiKeys'));

export default function App() {
  const { user, ready } = useAuth();
  useEffect(() => {
    if (user) api.get(custom('store')).then((s) => setCurrency({ symbol: s.currency_symbol, code: s.currency })).catch(() => {});
  }, [user]);

  if (!ready) return <Loading />;
  if (!user) return <Login />;

  return (
    <ContentTypesProvider>
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />

        <Route path="products" element={<ProductsList />} />
        <Route path="products/new" element={<ProductEdit />} />
        <Route path="products/import" element={<ProductImport />} />
        <Route path="products/:id" element={<ProductEdit />} />
        <Route path="products/categories" element={<TermsPage kind="product_cat" />} />
        <Route path="products/tags" element={<TermsPage kind="product_tag" />} />
        <Route path="products/brands" element={<TermsPage kind="product_brand" />} />
        <Route path="products/shipping-classes" element={<TermsPage kind="shipping_class" />} />
        <Route path="products/attributes" element={<Attributes />} />
        <Route path="products/attributes/:id" element={<AttributeTerms />} />
        <Route path="products/reviews" element={<Reviews />} />

        <Route path="orders" element={<OrdersList />} />
        <Route path="orders/new" element={<OrderEdit />} />
        <Route path="orders/:id" element={<OrderEdit />} />
        <Route path="customers" element={<CustomersList role="customer" />} />
        <Route path="customers/:id" element={<UserEdit kind="customer" />} />
        <Route path="coupons" element={<CouponsList />} />
        <Route path="coupons/new" element={<CouponEdit />} />
        <Route path="coupons/:id" element={<CouponEdit />} />
        <Route path="reports" element={<Reports />} />
        <Route path="analytics" element={<Navigate to="/analytics/overview" replace />} />
        <Route path="analytics/overview" element={<Overview />} />
        <Route path="analytics/revenue" element={<RevenueReport />} />
        <Route path="analytics/orders" element={<OrdersReport />} />
        <Route path="analytics/products" element={<ProductsReport />} />
        <Route path="analytics/variations" element={<ProductsReport variations key="variations" />} />
        <Route path="analytics/categories" element={<CategoriesReport />} />
        <Route path="analytics/coupons" element={<CouponsReport />} />
        <Route path="analytics/taxes" element={<TaxesReport />} />
        <Route path="analytics/stock" element={<Stock />} />
        <Route path="analytics/settings" element={<AnalyticsSettings />} />
        <Route path="woo/settings" element={<WooSettings />} />
        <Route path="woo/settings/:tab" element={<WooSettings />} />

        <Route path="posts" element={<PostsList type="post" />} />
        <Route path="posts/new" element={<PostEdit type="post" />} />
        <Route path="posts/categories" element={<TermsPage kind="category" />} />
        <Route path="posts/tags" element={<TermsPage kind="post_tag" />} />
        <Route path="posts/:id" element={<PostEdit type="post" />} />
        <Route path="pages" element={<PostsList type="page" />} />
        <Route path="pages/new" element={<PostEdit type="page" />} />
        <Route path="pages/:id" element={<PostEdit type="page" />} />
        <Route path="media" element={<MediaLibrary />} />
        <Route path="comments" element={<Comments />} />
        <Route path="menus" element={<Menus />} />

        <Route path="users" element={<CustomersList role="all" />} />
        <Route path="users/new" element={<UserEdit kind="user" />} />
        <Route path="users/:id" element={<UserEdit kind="user" />} />

        <Route path="tools/import" element={<Import />} />
        <Route path="tools/api-keys" element={<ApiKeys />} />
        <Route path="tools/content-types" element={<ContentTypes />} />
        <Route path="forms" element={<FormEntries />} />
        <Route path="forms/notifications" element={<FormNotifications />} />
        <Route path="plugins" element={<PluginsOverview />} />
        <Route path="plugins/order-numbers" element={<OrderNumbers />} />
        <Route path="plugins/storewide-sale" element={<StorewideSale />} />
        <Route path="plugins/rewards" element={<RewardSettings />} />
        <Route path="plugins/auto-sku" element={<AutoSku />} />
        <Route path="plugins/smtp" element={<Smtp />} />
        <Route path="plugins/email-log" element={<EmailLog />} />
        <Route path="plugins/order-export" element={<OrderExport />} />
        <Route path="plugins/stock-notify" element={<StockNotify />} />
        <Route path="content/:type" element={<ContentList />} />
        <Route path="content/:type/new" element={<ContentEdit />} />
        <Route path="content/:type/tax/:tax" element={<CustomTaxonomyPage />} />
        <Route path="content/:type/:id" element={<ContentEdit key="edit" />} />
        <Route path="settings" element={<SiteSettings section="general" />} />
        <Route path="settings/reading" element={<SiteSettings section="reading" />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
    </ContentTypesProvider>
  );
}
