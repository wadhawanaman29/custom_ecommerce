// home-banners-info.php — home hero banners + naturopath picks: POST /home-banners-info/
const acf = require('../lib/acf');
const { success } = require('../lib/respond');
const { frontPage, mainBanners, naturopathsPick } = require('../lib/home');

async function homeBannersInfo() {
  const page = await frontPage();
  const obj = page ? acf.post(page) : null;
  const banners = await mainBanners(obj);
  const ourNaturopathsPick = await naturopathsPick(obj, { sized: true });
  success({ banners, ourNaturopathsPick });
}

module.exports = [
  { path: '/home-banners-info/', methods: ['POST'], handler: homeBannersInfo },
];
