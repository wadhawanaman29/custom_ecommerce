# Porting the storefront API (`/wp-json/frontend-api/v1`) to Node

The gr8health Next.js storefront (`New folder/`, its own repo — do NOT modify it) calls ~70 endpoints of the
custom WordPress plugin "frontend-apis". This server must answer them **API-compatibly**: same paths, same
methods, same request params, same JSON response shape (keys, key order, value types), same messages.

## Sources (read-only references)
- Endpoint PHP (latest): `E:\xampp\htdocs\CustomEcommerce\ebrand-api-new.php\apis\*.php`
  (ignore `*-bk*`, `*backup*`, `*-test*`, `*newtest*`, `.php-*` copies)
- Shared plugin helpers: `E:\xampp\htdocs\content-gr8\wp-content\plugins\frontend-apis\src\functions.php`
  and `...\frontend-apis\index.php` (getMetaData, encrypt_decrypt, getUserFromToken, constants)
- Plugin e-mail templates: `...\frontend-apis\email-templates\*.html`; PayPal/Afterpay: `...\frontend-apis\paypal-module-new`, `afterpay-module`, `paypal-module`
- Rewards plugin: `E:\xampp\htdocs\content-gr8\wp-content\plugins\reward\includes\functions.php` (+ `gr8-rewards.php`)
- Cart rewards (`cart-rewards`): `E:\xampp\htdocs\content-gr8\wp-content\plugins\Custom-Cart-Promotions\index.php`
- Other active custom plugins: `content-gr8\wp-content\plugins\{stock-notifyme,practitioner-ack-log,storewide-sale}`, theme `content-gr8\wp-content\themes\headless-theme\functions.php`
- How the storefront calls each endpoint and what it reads from the response: grep `New folder\pages`, `New folder\src`, `New folder\utils` for the endpoint name (calls go through `process.env.API_PATH + '/<endpoint>'` or `api.post('<endpoint>/')`; `pages/api/*.js` are Next proxies).
- Production WordPress DB dump (MySQL db `gr8health_wp`, prefix `wp_`) — use it to see real data/meta. Local MariaDB: `E:/xampp/mysql/bin/mysql.exe -uroot gr8health_wp`. The new DB is `custom_ecommerce` (Prisma schema: `server/prisma/schema.prisma`).

## Where the code goes
- `server/src/routes/frontend/index.js` — router (already done): auto-loads every file in `endpoints/`.
- `server/src/routes/frontend/endpoints/<name>.js` — one file per PHP file, exporting an array:
  `module.exports = [{ path: '/user-login/', methods: ['POST'], handler: fn, auth: true }]`
  - `methods`: exactly as in `register_rest_route` (`'GET'`, `'POST'`, `WP_REST_Server::READABLE` = GET, `CREATABLE` = POST, `'GET,POST'` → both).
  - `auth: false` when `permission_callback` is `__return_true`; default is the fixed-key check (`validateApiAuthorization__`).
  - `handler(req, data)`: `data` = merged request params (query + body), like PHP's `$data['x']` / `$request->get_param('x')`.
  - Reference implementation: `endpoints/product-exist.js` — read it first.
- Shared helpers in `server/src/routes/frontend/lib/` (read them all before starting):
  - `respond.js` — `success(data)` / `error(data)` / `json(data)` throw to end the request exactly like `wp_send_json_success/error` + die (HTTP 200). Returning a value from the handler sends it as plain JSON (like returning an array from a REST callback).
  - `crypto.js` — `tokenEncrypt/tokenDecrypt` (= `cryptoJsAesEncryptDecryptPhp__`), `encryptDecrypt` (= `encrypt_decrypt`), `phpJsonEncode`.
  - `users.js` — `validateSessionToken`, `userFromToken`, `decodeToken`, `getUserBy`, `setUserMeta`, `userAccessLevel`, `persistentCart`, `savePersistentCart`, `generateCartId`.
  - `meta.js` — read/write meta lists (`[{id,key,value}]` JSON on User/Product/Post/Order rows).
  - `acf.js` — `getField(name, acf.post(row)|acf.product(row)|acf.productCat(row)|acf.attrTerm(row)|acf.user(row), format=true)` = ACF `get_field()` incl. return formats, repeaters, groups, images, post objects, terms; `getFields`.
  - `media.js` — `imagesData` (= `getImgs_Data`), `attachmentData`, `productImgSrc`, `imageSrc` (= `wp_get_attachment_image_src`), `acfAttachment`.
  - `wc.js` — `productData(p)` (= `$product->get_data()`), `loadProduct/loadProducts/wcGetProduct`, `productExtraTags`, `productOfferForSales`, `productCustomFields`, `accessLevel`, `relatedProductInfo`, `seoMetaForProduct`, `validateProductForCheckout`, `getAttribute`, `attributeTerms`, `totalPrice`.
  - `wp.js` — `wpPost` (WP_Post shape), `wpTerm`/`getTerm` (WP_Term shape), `wpUserData`, `theExcerpt`, `avatarUrl`, `wptexturize`, `htmlDecode`, `stripTags`, `getOption`, `FRONTEND_APP_URL`, `SITE_APP_URL`, `permalink`.
  - `dates.js` — site timezone (Australia/Brisbane) helpers: `wpDateTime` (= post_date / current_time('mysql')), `phpDate(format, date)` (= PHP `date()`), `fromLocal`, `wcDateTime` (WC_DateTime JSON).
- Existing services to reuse: `server/src/services/order.js` (saveOrder / onStatusChange / addNote — keeps order numbers, stock, stats, admin e-mails consistent), `services/coupon.js`, `services/shipping.js`, `services/tax.js`, `services/email/mailer.js` (`sendRaw(to, subject, html)` for the plugin's own HTML e-mails; `queue()` for WooCommerce templates), `lib/options.js` (wp_options; `getOption`).
- If you add a helper used by several of your endpoints, put it in a NEW file `lib/<your-group>.js`. Do not rewrite shared lib files; a small, clearly-needed bug fix in a shared lib is OK (use Edit, keep it minimal, mention it in your report).

## Data mapping notes
- IDs are preserved from WordPress (products, posts, users, orders, terms, media).
- Products: `Product` (+ `ProductCategory` = product_cat, `ProductTag`, `ProductBrand`, `Attribute`/`AttributeTerm` = pa_* taxonomies incl. `pa_manufacturer` brands; `ProductAttribute.options` holds term NAMES). Product "redirect"/"protection" statuses exist. Price filters: `price` column.
- Posts/pages/CPTs: `Post` (`type`: post, page, offers, gh_reward, gr8_stories, frontend_menus, product_review…), `Term` (category, post_tag, frontend_menu_categories), `Comment`.
- ACF values: in `meta` as `acf:<name>` (raw stored values; nested arrays for repeaters/groups). Field definitions: option `field_groups`.
- User meta: `User.meta` (account_activated, gr8_user_points, gr8_user_tier, gr8_points_history, referral_code, __user_session_token, _woocommerce_persistent_cart_1, acf:user_access_level, …). billing/shipping are JSON columns on User.
- Order meta: `Order.meta` (incl. `_gr8_redeemed_points`, `_gr8_redeem_value`, `_gr8_paypal_funding`).
- Wishlists: `Wishlist` / `WishlistItem` (= wp_tinvwl_lists / items). Stock notify-me: `StockNotify`. Gravity Forms entries: `FormEntry` (formId 1 Contact, 2 Subscribe, 4 Book Download, 5 Practitioner). Practitioner log: `PractitionerLog`. Google rating: option `grp_google_place`. Rewards settings: options `gr8_*`.
- If an endpoint needs WordPress data that was not imported, add it to the importer (`server/src/services/import/wp-db.js`, `migrateFrontendData()` — e.g. extend `FRONTEND_OPTIONS`/`FRONTEND_OPTION_PATTERNS`/`FRONTEND_USER_META`/`FRONTEND_ORDER_META`) and re-run `cd server && WP_DB_NAME=gr8health_wp node scripts/migrate-woocommerce.js --only=frontend` (fast; skips unchanged rows). Schema changes: edit `prisma/schema.prisma`, then `npx prisma db push`.

## Running / testing
- Dev server with auto-reload is already running on **port 4001** (`http://localhost:4001/wp-json/frontend-api/v1/...`). Do not start/stop servers on 4000/4001. If you need your own instance use another port, e.g. `PORT=4011 node src/index.js` in the background, and stop it when done.
- MariaDB must be running (it is). DB: `custom_ecommerce`.
- Compare with production (READ-ONLY endpoints only!):
  `cd server && LOCAL_API=http://localhost:4001/wp-json/frontend-api/v1 node scripts/compare-frontend-api.js <endpoint> key=value ... [--json '{...}'] [--get] [--show]`
  (`IGNORE=meta_data,date_modified` env filters noisy paths). Differences caused by data changed on live after the 27 Nov dump (prices, sales counts, current offers) are expected.
- NEVER call the live API for anything that writes (login, signup, cart, wishlist, orders, payments, reviews, newsletter, contact, notify-me, password reset, points). Test those only against the local server with local data (pick a real customer from the DB; generate their token with `tokenEncrypt({id, email, name, fname, user_access_level})` and store it as their `__user_session_token`, or log in through the local `user-login` after setting a known password hash with `server/src/lib/password.js`).
- No real e-mails: the mailer is in "log" mode (rows land in `EmailLog`). Do not change mail settings. Do not call Klaviyo/PayPal/Afterpay/Instagram/Google with real side effects; port those calls behind env config (`process.env.X`, read credentials from the PHP source into `server/.env.example` placeholders, never hard-code secrets) and make them no-op when not configured.
- Do not commit. Do not modify the storefront (`New folder/`).

## Fidelity rules
- Match the PHP output exactly where the storefront could depend on it: key names and order, string-vs-number types (WP returns most meta as strings, IDs often as ints, `wp_send_json` of PHP floats/ints), `success:false` messages verbatim, HTML entity encoding of titles (`&amp;` etc. as stored).
- Reproduce validation/branching logic faithfully, including quirks the storefront relies on. Skip dead code, debug prints, commented-out blocks.
- Performance: avoid N+1 query storms on list endpoints (batch with `findMany({ where: { id: { in } } })`), but correctness first.
