// get-greviews.php — Google rating summary: POST /get-greviews/ (no permission_callback → public)
// The plugin reads row 1 of wp_grp_google_place; the importer stores that row in option grp_google_place.
const { success } = require('../lib/respond');
const { getOption } = require('../lib/wp');

async function getGoogleReviews() {
  const place = (await getOption('grp_google_place', null)) || {};
  const str = (v) => (v === null || v === undefined ? null : String(v)); // $wpdb returns strings
  success({ rating: str(place.rating), review_count: str(place.review_count) });
}

module.exports = [
  { path: '/get-greviews/', methods: ['POST'], handler: getGoogleReviews, auth: false },
];
