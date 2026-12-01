// get-blog-categories.php — POST /get-post-categories/ : top-level blog categories with all descendants
const { success } = require('../lib/respond');
const { blogCategoryTree } = require('../lib/menus');

async function getPostCategory() {
  success(await blogCategoryTree());
}

module.exports = [
  { path: '/get-post-categories/', methods: ['POST'], handler: getPostCategory },
];
