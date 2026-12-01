// get-instagram-feed.php — GET /get-feeds/ : latest 20 Instagram posts of the shop account, in rows of 4.
// Credentials come from env (INSTAGRAM_USER_ID, INSTAGRAM_ACCESS_TOKEN). Not configured → { feedArr: [] }
// (no external call). Like the plugin, a successful feed is cached for 6 hours (transient
// homepage_instagram_feed) and a failed Graph API call returns a bare [] (REST callback return value).
const https = require('https');
const { success } = require('../lib/respond');

const CACHE_MS = 6 * 60 * 60 * 1000;
let cached = null; // { at, value }

const FIELDS = 'media_url,thumbnail_url,caption,id,media_type,timestamp,username,permalink,children{media_url,id,media_type,timestamp,permalink,thumbnail_url}';

// wp_remote_get (5s default timeout) → { code, body } or null on a transport error
function httpGet(url, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const req = https.get(url, { timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ code: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve(null));
  });
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function getInstaFeed() {
  const userId = process.env.INSTAGRAM_USER_ID;
  const token = process.env.INSTAGRAM_ACCESS_TOKEN;
  if (!userId || !token) success({ feedArr: [] });

  if (cached && Date.now() - cached.at < CACHE_MS) success(cached.value);

  const url = `https://graph.instagram.com/${encodeURIComponent(userId)}/media?fields=${encodeURIComponent(FIELDS)}&limit=20&access_token=${encodeURIComponent(token)}`;
  const res = await httpGet(url);
  if (!res) return [];
  let json;
  try { json = JSON.parse(res.body); } catch { json = null; }
  if (res.code !== 200 || !json || typeof json !== 'object' || json.error !== undefined) return [];

  const feedArr = (Array.isArray(json.data) ? json.data : []).map((feed) => {
    const row = { media_type: feed.media_type, permalink: feed.permalink, ID: feed.id };
    if (feed.media_type === 'VIDEO') row.img_url = feed.thumbnail_url ?? '';
    else if (feed.media_type === 'IMAGE') row.img_url = feed.media_url ?? '';
    else if (feed.media_type === 'CAROUSEL_ALBUM') row.img_url = (feed.children && feed.children.data && feed.children.data[0] && feed.children.data[0].media_url) ?? '';
    else row.img_url = '';
    return row;
  });
  const value = { feedArr: chunk(feedArr, 4) };
  cached = { at: Date.now(), value };
  success(value);
}

module.exports = [
  { path: '/get-feeds/', methods: ['GET'], handler: getInstaFeed },
];
