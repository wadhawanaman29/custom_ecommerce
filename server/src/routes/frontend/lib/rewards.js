// GR8 Rewards plugin port (wp-content/plugins/reward: gr8-rewards.php + includes/functions.php) and
// gr8_get_redeem_points() from ebrand-api-new.php/apis/user-points-api.php.
//
// Data lives in user meta exactly like WordPress:
//   gr8_user_points (string total), gr8_user_tier (gold|sapphire|platinum), gr8_points_history
//   ([{action, points, date, note}]), referral_code, referred_by, referral_history,
//   referral_first_order_pending, gr8_user_redeemed_status, gr8_user_last_redeemed_order,
//   gr8_last_birthday_reward_date, gr8_followed_<platform>.
// Order meta: _gr8_points_awarded, _gr8_redeemed_points, _gr8_redeem_value.
// Settings: options gr8_points_<action>, gr8_points_<tier>, gr8_tier_{name,rate,bonus,...}_<tier>.
//
// Klaviyo calls (tier change event, "Got points to redeem" event, profile balance) run only when
// KLAVIYO_PUBLIC_KEY / KLAVIYO_REWARDS_PRIVATE_KEY are set, in the background, and never throw.
const crypto = require('crypto');
const prisma = require('../../../db');
const options = require('../../../lib/options');
const { metaGet, metaHas, metaSetMany } = require('./meta');
const acf = require('./acf');
const { wpDateTime } = require('./dates');

const REWARD_TIERS = Object.freeze({ gold: 'Bronze', sapphire: 'Silver', platinum: 'Gold' });

const getOption = (name, fallback) => options.getOption(name, fallback);
const intval = (v) => {
  if (v === true) return 1;
  const n = parseInt(String(v ?? '').trim(), 10);
  return Number.isNaN(n) ? 0 : n;
};
const floatval = (v) => {
  if (v === true) return 1;
  const n = parseFloat(String(v ?? '').trim());
  return Number.isNaN(n) ? 0 : n;
};
const ucfirst = (s) => { const t = String(s ?? ''); return t.charAt(0).toUpperCase() + t.slice(1); };
const isEmpty = (v) => v === null || v === undefined || v === '' || v === '0' || v === 0 || v === false || (Array.isArray(v) && v.length === 0);
// PHP date('Y-m-d H:i:s') / date('Y') etc.: WordPress runs PHP in UTC
const utcDateTime = (d = new Date()) => d.toISOString().slice(0, 19).replace('T', ' ');

async function loadUser(userId) {
  const id = parseInt(userId, 10);
  if (!id) return null;
  return prisma.user.findUnique({ where: { id } });
}
async function userMeta(userId, key, fallback = '') {
  const u = await prisma.user.findUnique({ where: { id: parseInt(userId, 10) || 0 }, select: { meta: true } });
  return u ? metaGet(u.meta, key, fallback) : fallback;
}
// update_user_meta for one or more keys (null deletes = delete_user_meta)
async function setMeta(userId, pairs) {
  const id = parseInt(userId, 10) || 0;
  const u = await prisma.user.findUnique({ where: { id }, select: { meta: true } });
  if (!u) return false;
  await prisma.user.update({ where: { id }, data: { meta: metaSetMany(u.meta, pairs) } });
  return true;
}

// ───────── Klaviyo (no-op unless configured) ─────────
function klaviyoRequest(method, url, headers, body) {
  return new Promise((resolve) => {
    try {
      const u = new URL(url);
      const payload = body === undefined ? null : JSON.stringify(body);
      const req = require('https').request(u, {
        method,
        headers: { ...headers, ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}) },
        timeout: 5000,
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { resolve(null); }
        });
      });
      req.on('error', () => resolve(null));
      req.on('timeout', () => { req.destroy(); resolve(null); });
      if (payload) req.write(payload);
      req.end();
    } catch {
      resolve(null);
    }
  });
}
const background = (p) => { Promise.resolve(p).catch(() => {}); };

// gr8_send_klaviyo_tier_update_event / gr8_send_klaviyo_points_sent_event (legacy /api/track)
function klaviyoTrack(event, email, properties) {
  const token = process.env.KLAVIYO_PUBLIC_KEY;
  if (!token || !email) return;
  background(klaviyoRequest('POST', 'https://a.klaviyo.com/api/track', { 'Content-Type': 'application/json' }, {
    token, event, properties, customer_properties: { $email: email }, time: Math.floor(Date.now() / 1000),
  }));
}
const klaviyoHeaders = () => ({
  Authorization: `Klaviyo-API-Key ${process.env.KLAVIYO_REWARDS_PRIVATE_KEY}`,
  revision: process.env.KLAVIYO_REVISION || '2026-01-15',
});
// gr8_get_profile_id_by_email + gr8_update_klaviyo_profile_balance
async function klaviyoUpdateBalance(email, balance) {
  if (!process.env.KLAVIYO_REWARDS_PRIVATE_KEY || !email) return;
  const url = `https://a.klaviyo.com/api/profiles/?filter=${encodeURIComponent(`equals(email,"${email}")`)}`;
  const found = await klaviyoRequest('GET', url, klaviyoHeaders());
  const profileId = found && found.data && found.data[0] && found.data[0].id;
  if (!profileId) return;
  await klaviyoRequest('PATCH', `https://a.klaviyo.com/api/profiles/${profileId}`, { ...klaviyoHeaders(), 'Content-Type': 'application/vnd.api+json' }, {
    data: { type: 'profile', id: profileId, attributes: { properties: { rewards_points_balance: intval(balance) } } },
  });
}

// ───────── Core ─────────

// gr8_add_points_history($user_id, $action, $points, $note, $once, $skip_reward, $time)
async function addPointsHistory(userId, action, points, note = '', once = false, skipReward = false, time = null) {
  const u = await loadUser(userId);
  if (!u) return;
  let history = metaGet(u.meta, 'gr8_points_history', '');
  if (!Array.isArray(history)) history = history && typeof history === 'object' ? Object.values(history) : [];

  if (once) {
    for (const entry of history) {
      if (entry && entry.action !== undefined && entry.note !== undefined && entry.action === action && entry.note === note) return;
    }
  }
  const date = time || wpDateTime(new Date());
  history = [...history, { action, points, date, note }];
  const pairs = { gr8_points_history: history };
  if (!skipReward) {
    const total = intval(metaGet(u.meta, 'gr8_user_points', ''));
    pairs.gr8_user_points = String(total + Number(points || 0));
  }
  await setMeta(u.id, pairs);
  await updateUserTier(u.id, date);
}

// (int) get_user_meta($user_id, 'gr8_user_points', true)
async function getUserTotalPoints(userId) {
  return intval(await userMeta(userId, 'gr8_user_points', ''));
}

// gr8_update_user_tier($user_id, $base_time)
async function updateUserTier(userId, baseTime = null) {
  const u = await loadUser(userId);
  if (!u) return;
  const totalPoints = intval(metaGet(u.meta, 'gr8_user_points', ''));
  const previousTier = metaGet(u.meta, 'gr8_user_tier', '');
  let newTier = 'gold';
  for (const slug of Object.keys(REWARD_TIERS)) {
    const required = intval(await getOption(`gr8_points_${slug}`, 0));
    if (totalPoints >= required) newTier = slug;
  }

  if (newTier !== previousTier) {
    klaviyoTrack('Tier Changed', u.email, {
      previous_tier: REWARD_TIERS[previousTier] ?? ucfirst(previousTier),
      new_tier: REWARD_TIERS[newTier] ?? ucfirst(newTier),
      change_type: 'Upgrade',
    });
    await setMeta(u.id, { gr8_user_tier: newTier });

    const bonusPoints = intval(await getOption(`gr8_tier_bonus_${newTier}`, 0));
    if (bonusPoints > 0) {
      let bonusTime;
      if (baseTime) {
        // date("Y-m-d H:i:s", strtotime($base_time) + 1) — PHP runs in UTC, so this just adds a second
        const m = String(baseTime).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
        const t = m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : Date.parse(baseTime);
        bonusTime = Number.isNaN(t) ? wpDateTime(new Date()) : utcDateTime(new Date(t + 1000));
      } else {
        bonusTime = wpDateTime(new Date());
      }
      await addPointsHistory(u.id, `${newTier} tier bonus`, bonusPoints, `${bonusPoints} bonus points for reaching ${ucfirst(newTier)}`, true, false, bonusTime);
    }
  }
  background(klaviyoUpdateBalance(u.email, totalPoints));
}

// gr8_get_user_tier_name($user_id)
async function getUserTierName(userId) {
  const tier = await userMeta(userId, 'gr8_user_tier', '');
  if (tier) {
    const name = await getOption(`gr8_tier_name_${tier}`, false);
    return name || 'Unknown';
  }
  return 'Unknown';
}

// is_profile_complete($user_id): first_name, last_name, billing_phone, ACF dob
async function isProfileComplete(userId) {
  const u = await loadUser(userId);
  if (!u) return false;
  const billing = u.billing && typeof u.billing === 'object' ? u.billing : {};
  for (const v of [u.firstName, u.lastName, billing.phone]) if (isEmpty(v)) return false;
  const dob = await acf.getField('dob', acf.user(u));
  if (isEmpty(dob)) return false;
  return true;
}

// wp_generate_password(8, false, false)
function randomCode(len = 8) {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  return Array.from(crypto.randomBytes(len), (b) => chars[b % chars.length]).join('');
}

// Finds the user id whose user meta <key> equals <value> (SELECT user_id FROM usermeta WHERE ...)
async function userIdByMeta(key, value) {
  const rows = await prisma.$queryRawUnsafe(
    'SELECT id FROM `User` WHERE JSON_CONTAINS(meta, JSON_OBJECT(\'key\', ?, \'value\', ?)) ORDER BY id LIMIT 1',
    key, String(value),
  );
  return rows.length ? Number(rows[0].id) : null;
}

// gr8_ensure_referral_code($user_id) — hooked on user_register / profile_update
async function ensureReferralCode(userId) {
  const existing = await userMeta(userId, 'referral_code', '');
  if (existing) return existing;
  let code;
  do code = randomCode(8).toUpperCase();
  while (await userIdByMeta('referral_code', code));
  await setMeta(userId, { referral_code: code });
  return code;
}

// award_points_for_order($orderId) — called by the payment handlers after a successful payment
async function awardPointsForOrder(orderId) {
  const { addNote } = require('../../../services/order');
  const order = await prisma.order.findUnique({ where: { id: parseInt(orderId, 10) || 0 } });
  if (!order) return;
  if (!isEmpty(metaGet(order.meta, '_gr8_points_awarded', ''))) {
    await addNote(order.id, 'Points NOT awarded — this order already received points earlier.');
    return;
  }
  const placedBy = order.customerId;
  if (!placedBy) return;

  const userTier = (await userMeta(placedBy, 'gr8_user_tier', '')) || 'gold';
  const tierRate = await getOption(`gr8_tier_rate_${userTier}`, 1);

  let orderTotal = Number(order.total || 0);
  const redeemValue = floatval(metaGet(order.meta, '_gr8_redeem_value', ''));
  if (redeemValue > 0) orderTotal -= redeemValue;
  const pointsEarned = Math.floor(orderTotal * floatval(tierRate));

  const currentPoints = await getUserTotalPoints(placedBy);
  const newTotalPoints = currentPoints + pointsEarned;

  await addPointsHistory(placedBy, 'order', pointsEarned, `Points for Order #${orderId} (Tier: ${tierRate})`);

  const user = await loadUser(placedBy);
  await addNote(order.id, `Awarded ${pointsEarned} points (Total Points: ${newTotalPoints})`);

  // $order->update_meta_data('_gr8_points_awarded', 1); $order->save()
  const fresh = await prisma.order.findUnique({ where: { id: order.id }, select: { meta: true } });
  await prisma.order.update({ where: { id: order.id }, data: { meta: metaSetMany(fresh.meta, { _gr8_points_awarded: '1' }) } });

  if (user) klaviyoTrack('Got points to redeem', user.email, { points_earn: pointsEarned, order_id: orderId });
}

// reedemPointAfterPayment($user_id, $order_id) — the active (non commented-out) definition
async function redeemPointAfterPayment(userId, orderId) {
  if (!userId || !orderId) return;
  const order = await prisma.order.findUnique({ where: { id: parseInt(orderId, 10) || 0 }, select: { meta: true } });
  const redeemedPoints = intval(order ? metaGet(order.meta, '_gr8_redeemed_points', '') : '');
  if (redeemedPoints <= 0) return;
  const currentPoints = await getUserTotalPoints(userId);
  const newPoints = Math.max(0, currentPoints - redeemedPoints);
  await setMeta(userId, { gr8_user_points: String(newPoints) });
  await addPointsHistory(userId, 'redeem', redeemedPoints, `Points redeemed for Order #${orderId}`, true, true);
}

// finalize_user_redemption($order_id) — woocommerce_order_status_completed
async function finalizeUserRedemption(orderId) {
  const order = await prisma.order.findUnique({ where: { id: parseInt(orderId, 10) || 0 }, select: { customerId: true } });
  if (!order || !order.customerId) return;
  await setMeta(order.customerId, { gr8_user_redeemed_status: 'completed', gr8_user_last_redeemed_order: String(orderId) });
}

// gr8_handle_first_order_referral_bonus($order_id) — woocommerce_order_status_completed
async function handleFirstOrderReferralBonus(orderId) {
  const order = await prisma.order.findUnique({ where: { id: parseInt(orderId, 10) || 0 }, select: { customerId: true } });
  if (!order || !order.customerId) return;
  const userId = order.customerId;
  const referrerId = await userMeta(userId, 'referral_first_order_pending', '');
  if (isEmpty(referrerId)) return;
  const completed = await prisma.order.count({ where: { customerId: userId, status: 'completed' } });
  if (completed > 1) return;
  const points = intval(await getOption('gr8_points_referral_after_first_order', 0));
  if (points > 0) await addPointsHistory(referrerId, 'referral_first_order', points, `Referred user first order#${userId}`, false);
  await setMeta(userId, { referral_first_order_pending: null });
}

// Both woocommerce_order_status_completed callbacks, in registration order. Never throws.
async function onOrderCompleted(orderId) {
  try { await finalizeUserRedemption(orderId); } catch (e) { console.error('[rewards] finalize_user_redemption failed:', e.message); }
  try { await handleFirstOrderReferralBonus(orderId); } catch (e) { console.error('[rewards] first order referral bonus failed:', e.message); }
}

// award_points_on_review_publish (transition_post_status → publish on a product_review post)
async function awardPointsOnReviewPublish(post, oldStatus, newStatus) {
  if (!(oldStatus !== 'publish' && newStatus === 'publish' && post && post.type === 'product_review')) return;
  const row = await prisma.post.findUnique({ where: { id: post.id } });
  if (!row) return;
  const meta = Array.isArray(row.meta) ? row.meta : [];
  if (!isEmpty(metaGet(meta, '_gr8_points_awarded', ''))) return;
  const user = await acf.getField('rating_user', acf.post(row)); // ACF user field (array)
  const uid = user && typeof user === 'object' ? (user.ID ?? user.id) : user;
  await addPointsHistory(uid, 'product review published', 30, `Earned points for published product review (Post ID: ${row.id})`);
  await prisma.post.update({ where: { id: row.id }, data: { meta: metaSetMany(meta, { _gr8_points_awarded: '1' }) } });
}

// gr8_get_redeem_points($userId, $products)
async function getRedeemPoints(userId, products = []) {
  let cartTotal = 0;
  if (products && typeof products === 'object') {
    const listP = Array.isArray(products) ? products : Object.values(products);
    for (const pd of listP) {
      if (!pd || typeof pd !== 'object') continue;
      const productId = intval(pd.productId ?? pd.id ?? 0);
      const qty = pd.qty !== undefined && pd.qty !== null ? intval(pd.qty) : 1;
      const p = productId ? await prisma.product.findFirst({ where: { id: productId, status: { not: 'trash' } }, select: { regularPrice: true } }) : null;
      if (p) cartTotal += floatval(p.regularPrice) * qty;
    }
  }

  const points = await getUserTotalPoints(userId);
  if (points > 0) {
    const tier = await userMeta(userId, 'gr8_user_tier', '');
    const pointsToDollar = floatval(await getOption(`gr8_tier_redeem_percent_${tier}`, 0));
    const tierMax = floatval(await getOption(`gr8_tier_max_redeem_amount_${tier}`, 0));
    let maxRedeemValue = tierMax > 0 ? tierMax : 25;
    if (cartTotal < maxRedeemValue) maxRedeemValue = cartTotal;
    if (pointsToDollar === 0) throw new Error('Division by zero'); // PHP 8 DivisionByZeroError (fatal)
    let redeemablePoints = Math.floor(maxRedeemValue / pointsToDollar);
    if (points < redeemablePoints) {
      redeemablePoints = points;
      maxRedeemValue = Math.round(redeemablePoints * pointsToDollar * 100) / 100;
    }
    return {
      success: true,
      redeemed_points: redeemablePoints,
      remaining_points: points - redeemablePoints,
      redeemable_amount: maxRedeemValue,
      current_points: points,
    };
  }
  return {
    success: false,
    redeemed_points: 0,
    remaining_points: 0,
    redeemable_amount: 0,
    current_points: points,
    message: 'You dont have sufficient points for redeem',
  };
}

// gr8_get_rewards_settings() data (the /get-rewards-info endpoint sends it with wp_send_json_success)
const REWARD_ACTIONS = {
  signup: 'Signup Bonus',
  profile_complete: 'Profile Completion',
  follow_facebook: 'Follow on Facebook',
  follow_instagram: 'Follow on Instagram',
  follow_tiktok: 'Follow on Tik Tok',
  review: 'Write a Product Review',
  birthday: 'Add Birthday',
  referral: 'Refer a Friend',
  referral_after_first_order: 'Referral Bonus (after First Order)',
  follow_google_review: 'Google Review',
};
async function getRewardsSettings() {
  const actions = {};
  for (const [key, label] of Object.entries(REWARD_ACTIONS)) {
    actions[key] = { label, points: intval(await getOption(`gr8_points_${key}`, 0)) };
  }
  const tiers = {};
  for (const [slug, name] of Object.entries(REWARD_TIERS)) {
    tiers[slug] = {
      name: await getOption(`gr8_tier_name_${slug}`, name),
      points: intval(await getOption(`gr8_points_${slug}`, 0)),
      rate: floatval(await getOption(`gr8_tier_rate_${slug}`, 1)),
      benefits: await getOption(`gr8_tier_benefits_${slug}`, ''),
      eligibility: await getOption(`gr8_tier_eligibility_${slug}`, ''),
      bonus: intval(await getOption(`gr8_tier_bonus_${slug}`, 0)),
      redeem_percent: intval(await getOption(`gr8_tier_redeem_percent_${slug}`, 0)),
    };
  }
  return { reward_actions: actions, reward_tiers: tiers };
}

// gr8_has_received_reward($user_id, $action_type) — checks entry['action_type'] (which
// gr8_add_points_history never writes, so this is effectively always false — kept as in PHP)
async function hasReceivedReward(userId, actionType) {
  const history = await userMeta(userId, 'gr8_points_history', '');
  if (isEmpty(history) || !Array.isArray(history)) return false;
  return history.some((e) => e && e.action_type !== undefined && e.action_type === actionType);
}

// gr8_reward_birthday_users() — /run-birthday-cron and the daily gr8_daily_birthday_cron event
async function rewardBirthdayUsers() {
  const now = new Date();
  const todayMd = now.toISOString().slice(5, 10); // date('m-d') (UTC)
  const thisYear = now.toISOString().slice(0, 4);
  const birthdayPoints = await getOption('gr8_points_birthday', 0);
  // get_users(meta dob EXISTS, number 5000), default orderby login
  const users = await prisma.$queryRawUnsafe(
    'SELECT id, meta FROM `User` WHERE JSON_SEARCH(meta, \'one\', \'acf:dob\', NULL, \'$[*].key\') IS NOT NULL OR JSON_SEARCH(meta, \'one\', \'dob\', NULL, \'$[*].key\') IS NOT NULL ORDER BY login LIMIT 5000',
  );
  let rewarded = 0;
  for (const row of users) {
    const meta = typeof row.meta === 'string' ? JSON.parse(row.meta) : row.meta;
    const dob = metaHas(meta, 'dob') ? metaGet(meta, 'dob') : metaGet(meta, 'acf:dob', '');
    if (!dob) continue;
    const m = String(dob).trim().match(/^(\d{4})-?(\d{2})-?(\d{2})/);
    let dobMd;
    if (m) dobMd = `${m[2]}-${m[3]}`;
    else {
      const t = Date.parse(dob);
      if (Number.isNaN(t)) continue;
      dobMd = new Date(t).toISOString().slice(5, 10);
    }
    if (dobMd !== todayMd) continue;
    const last = metaGet(meta, 'gr8_last_birthday_reward_date', '');
    if (last && String(last).slice(0, 4) === thisYear) continue;
    await addPointsHistory(row.id, 'happy_birthday', birthdayPoints, 'Happy Birthday Bonus', true);
    await setMeta(row.id, { gr8_last_birthday_reward_date: wpDateTime(new Date()).slice(0, 10) });
    rewarded++;
  }
  return rewarded;
}

// Scheduler task: run the daily birthday job once per (UTC) day
async function dailyBirthdayCron() {
  const today = new Date().toISOString().slice(0, 10);
  if ((await getOption('gr8_birthday_cron_last_run', '')) === today) return;
  await options.setOption('gr8_birthday_cron_last_run', today);
  await rewardBirthdayUsers();
}

module.exports = {
  REWARD_TIERS,
  addPointsHistory,
  getUserTotalPoints,
  isProfileComplete,
  ensureReferralCode,
  updateUserTier,
  getUserTierName,
  awardPointsForOrder,
  redeemPointAfterPayment,
  finalizeUserRedemption,
  handleFirstOrderReferralBonus,
  getRedeemPoints,
  getRewardsSettings,
  hasReceivedReward,
  // extras
  onOrderCompleted,
  awardPointsOnReviewPublish,
  rewardBirthdayUsers,
  dailyBirthdayCron,
  userIdByMeta,
};
