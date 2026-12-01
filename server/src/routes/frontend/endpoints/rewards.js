// GR8 rewards plugin routes (reward/includes/functions.php):
//   POST /get-rewards-info   — gr8_get_rewards_settings (public)
//   GET  /run-birthday-cron/ — gr8_reward_birthday_users (public; the callback returns nothing → null)
const { success } = require('../lib/respond');
const rewards = require('../lib/rewards');

async function getRewardsInfo() {
  success(await rewards.getRewardsSettings());
}

async function runBirthdayCron() {
  await rewards.rewardBirthdayUsers();
  return null;
}

module.exports = [
  { path: '/get-rewards-info', methods: ['POST'], handler: getRewardsInfo, auth: false },
  { path: '/run-birthday-cron/', methods: ['GET'], handler: runBirthdayCron, auth: false },
];
