// Date helpers in the WordPress site timezone (gr8health: Australia/Brisbane, UTC+10, no DST).
// The DB stores UTC; WordPress code works with "local" Y-m-d H:i:s strings.
const TZ = process.env.SITE_TIMEZONE || 'Australia/Brisbane';

const pad = (n, w = 2) => String(n).padStart(w, '0');

// Parts of a Date in the site timezone
function parts(d) {
  const date = d instanceof Date ? d : new Date(d);
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', weekday: 'short',
  });
  const o = {};
  for (const p of f.formatToParts(date)) o[p.type] = p.value;
  return { Y: o.year, m: o.month, d: o.day, H: o.hour, i: o.minute, s: o.second, D: o.weekday, date };
}

// Offset (ms) of the site timezone at a given instant
function offsetMs(d = new Date()) {
  const p = parts(d);
  const asUtc = Date.UTC(+p.Y, +p.m - 1, +p.d, +p.H, +p.i, +p.s);
  return asUtc - Math.floor(d.getTime() / 1000) * 1000;
}

// "Y-m-d H:i:s" in site time (current_time('mysql'), post_date, …)
function wpDateTime(d) {
  if (!d) return null;
  const date = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(date.getTime())) return null;
  const p = parts(date);
  return `${p.Y}-${p.m}-${p.d} ${p.H}:${p.i}:${p.s}`;
}
// "Y-m-d H:i:s" in UTC (post_date_gmt)
function wpDateTimeGmt(d) {
  if (!d) return null;
  const date = d instanceof Date ? d : new Date(d);
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

// Local "Y-m-d H:i:s" / "Ymd" / "Y-m-d" (site time) → Date (UTC instant)
function fromLocal(str) {
  if (!str) return null;
  const s = String(str).trim();
  let m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  let Y; let M; let D; let h = 0; let i = 0; let sec = 0;
  if (m) [, Y, M, D] = m;
  else {
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (!m) { const d = new Date(s); return Number.isNaN(d.getTime()) ? null : d; }
    [, Y, M, D, h = 0, i = 0, sec = 0] = m;
  }
  const guess = new Date(Date.UTC(+Y, +M - 1, +D, +h, +i, +sec));
  return new Date(guess.getTime() - offsetMs(guess));
}

// PHP date() subset in site time: Y y m n d j H G i s D l M F A a g h U N w t
function phpDate(format, d = new Date()) {
  const date = d instanceof Date ? d : new Date(d);
  const p = parts(date);
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const local = new Date(Date.UTC(+p.Y, +p.m - 1, +p.d, +p.H, +p.i, +p.s));
  const H = +p.H;
  const map = {
    Y: p.Y, y: p.Y.slice(2), m: p.m, n: String(+p.m), d: p.d, j: String(+p.d), H: p.H, G: String(H), i: p.i, s: p.s,
    D: days[local.getUTCDay()].slice(0, 3), l: days[local.getUTCDay()], M: months[+p.m - 1].slice(0, 3), F: months[+p.m - 1],
    A: H < 12 ? 'AM' : 'PM', a: H < 12 ? 'am' : 'pm', g: String(H % 12 || 12), h: pad(H % 12 || 12),
    U: String(Math.floor(date.getTime() / 1000)), N: String(local.getUTCDay() || 7), w: String(local.getUTCDay()),
    t: String(new Date(Date.UTC(+p.Y, +p.m, 0)).getUTCDate()), S: (() => { const n = +p.d; if (n % 10 === 1 && n !== 11) return 'st'; if (n % 10 === 2 && n !== 12) return 'nd'; if (n % 10 === 3 && n !== 13) return 'rd'; return 'th'; })(),
  };
  let out = '';
  for (let k = 0; k < format.length; k++) {
    const c = format[k];
    if (c === '\\') { out += format[++k] || ''; continue; }
    out += Object.prototype.hasOwnProperty.call(map, c) ? map[c] : c;
  }
  return out;
}

// WC_DateTime as json_encode()d inside $product->get_data()
function wcDateTime(d) {
  if (!d) return null;
  return { date: `${wpDateTime(d)}.000000`, timezone_type: 3, timezone: TZ };
}

module.exports = { TZ, wpDateTime, wpDateTimeGmt, fromLocal, phpDate, wcDateTime, offsetMs };
