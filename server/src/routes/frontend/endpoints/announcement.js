// announcement.php — countdown announcement bar from the front page: POST /announcement/
const prisma = require('../../../db');
const acf = require('../lib/acf');
const options = require('../../../lib/options');
const { success } = require('../lib/respond');
const { TZ, fromLocal } = require('../lib/dates');

const isoZ = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z'); // Y-m-d\TH:i:s\Z

async function announcement() {
  const pageId = Number(await options.getOption('page_on_front', 0));
  const page = pageId ? await prisma.post.findUnique({ where: { id: pageId } }) : null;
  const group = (page && (await acf.getField('count_down_section', acf.post(page)))) || {};

  const enabled = group.countdown_status ?? false;
  const startTime = group.countdown_start_time ?? null;
  const endTime = group.countdown_end_time ?? null;
  if (!enabled || !startTime || !endTime) success({ enabled: false });

  const start = fromLocal(startTime);
  const end = fromLocal(endTime);
  if (!start || !end || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) success({ enabled: false });

  const now = new Date();
  if (now < start || now > end) success({ enabled: false });

  success({
    enabled: true,
    title: group.title ?? '',
    subtitle: group.subtitle ?? '',
    start_time: isoZ(start),
    end_time: isoZ(end),
    timezone: TZ,
  });
}

module.exports = [
  { path: '/announcement/', methods: ['POST'], handler: announcement },
];
