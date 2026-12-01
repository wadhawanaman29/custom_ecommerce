// get-author-api.php — POST /authors (no permission_callback → public)
// Production differs from the PHP in the repo: no exclusion of user 3989, and userFacebook /
// userInstagram (user meta "facebook" / "instagram") are returned after userLinkedin.
const prisma = require('../../../db');
const { success } = require('../lib/respond');
const { metaGet } = require('../lib/meta');
const acf = require('../lib/acf');
const { avatar, AVTAR_URL } = require('../lib/content');

// customShift($array, $id): move the entry with ID $id to the front; null when not found
function customShift(arr, id) {
  const i = arr.findIndex((x) => x.ID == id); // eslint-disable-line eqeqeq
  if (i < 0) return null;
  const [v] = arr.splice(i, 1);
  return [v, ...arr];
}

async function getAuthors() {
  // get_users(role__in administrator|author) — default order: user_login ASC
  const users = await prisma.user.findMany({ where: { role: { in: ['administrator', 'author'] } } });
  users.sort((a, b) => { const x = a.login.toLowerCase(); const y = b.login.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; });
  const authorData = [];
  for (const u of users) {
    const display = await acf.getField('display_on_front', acf.user(u));
    if (!display) continue;
    authorData.push({
      display_name: u.displayName,
      user_nicename: u.nicename,
      ID: u.id,
      userDesc: u.description || '',
      userLinkedin: String(metaGet(u.meta, 'linkedin', '')),
      userFacebook: String(metaGet(u.meta, 'facebook', '')),
      userInstagram: String(metaGet(u.meta, 'instagram', '')),
      author_img: avatar(u, { size: 300, def: AVTAR_URL }),
    });
  }
  success({ authorData: customShift(authorData, 3981) });
}

module.exports = [
  { path: '/authors', methods: ['POST'], handler: getAuthors, auth: false },
];
