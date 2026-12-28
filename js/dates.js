// Date helpers. Every period is computed in the phone's local time zone.
// Pure functions, no DOM, so they can be unit tested in Node.

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const pad = (n) => String(n).padStart(2, '0');

export function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

// Where clocks change at midnight, that day starts at 01:00. Stepping on from
// it must go back to 00:00, or every later day would be an hour off.
const isStartOfDay = (d) => +startOfDay(d) === +new Date(d);

export function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return isStartOfDay(d) ? startOfDay(x) : x;
}

export function addMonths(d, n) {
  const x = new Date(d);
  x.setDate(1);
  x.setMonth(x.getMonth() + n);
  return isStartOfDay(d) ? startOfDay(x) : x;
}

/** weekStart: 0 = Sunday, 1 = Monday, ... 6 = Saturday */
export function startOfWeek(d, weekStart = 1) {
  const x = startOfDay(d);
  const diff = (x.getDay() - weekStart + 7) % 7;
  return addDays(x, -diff);
}

export function startOfMonth(d) {
  const x = new Date(d);
  x.setDate(1);
  return startOfDay(x);
}

export function startOfYear(d) {
  const x = new Date(d);
  x.setMonth(0, 1);
  return startOfDay(x);
}

export function startOf(gran, d, weekStart = 1) {
  switch (gran) {
    case 'day': return startOfDay(d);
    case 'week': return startOfWeek(d, weekStart);
    case 'month': return startOfMonth(d);
    case 'year': return startOfYear(d);
    default: throw new Error('Unknown granularity ' + gran);
  }
}

export function step(gran, d, n = 1) {
  switch (gran) {
    case 'day': return addDays(d, n);
    case 'week': return addDays(d, 7 * n);
    case 'month': return addMonths(d, n);
    case 'year': return addMonths(d, 12 * n);
    default: throw new Error('Unknown granularity ' + gran);
  }
}

/** Local calendar day key, e.g. 2026-12-12 */
export function dayKey(d) {
  const x = new Date(d);
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}

export function parseDayKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** Value for <input type="datetime-local"> */
export function toLocalInput(d) {
  const x = new Date(d);
  return `${dayKey(x)}T${pad(x.getHours())}:${pad(x.getMinutes())}`;
}

export function fromLocalInput(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(s || '');
  if (!m) return null;
  const d = new Date(2000, +m[2] - 1, 1, +m[4], +m[5]);
  d.setFullYear(+m[1], +m[2] - 1, +m[3]); // new Date(26, ...) would mean 1926
  return d;
}

let tzCache = { at: -Infinity, tz: null };
/** The phone's current time zone, or null. Looked up at most once a second. */
export function localTz() {
  const now = performance.now();
  if (now - tzCache.at > 1000) {
    let tz = null;
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* unknown */ }
    tzCache = { at: now, tz };
  }
  return tzCache.tz;
}

const formatters = new Map();
function formatter(tz) {
  if (!formatters.has(tz)) {
    let f = null;
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
      });
    } catch { /* not a time zone this phone knows */ }
    formatters.set(tz, f);
  }
  return formatters.get(tz);
}

const wallCache = new Map();
/**
 * The date and time the clock showed where the entry was logged, as a local
 * Date. Reps logged at 21:00 in New York stay on that day when viewed in London.
 */
export function entryTime(e) {
  const here = localTz();
  if (!e.tz || e.tz === here) return new Date(e.timestamp);
  const key = `${here}|${e.tz}|${e.timestamp}`;
  let ms = wallCache.get(key);
  if (ms === undefined) {
    const d = new Date(e.timestamp);
    const f = formatter(e.tz);
    ms = +d;
    if (f) {
      const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, Number(x.value)]));
      ms = +new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    }
    wallCache.set(key, ms);
  }
  return new Date(ms);
}

export function formatTime(d) {
  const x = new Date(d);
  return `${pad(x.getHours())}:${pad(x.getMinutes())}`;
}

export function formatDay(d, now = new Date()) {
  const x = startOfDay(d);
  const today = startOfDay(now);
  if (+x === +today) return 'Today';
  if (+x === +addDays(today, -1)) return 'Yesterday';
  const base = `${DAY_NAMES[x.getDay()].slice(0, 3)} ${x.getDate()} ${MONTH_SHORT[x.getMonth()]}`;
  return x.getFullYear() === today.getFullYear() ? base : `${base} ${x.getFullYear()}`;
}

export function formatShortDate(d) {
  const x = new Date(d);
  return `${x.getDate()} ${MONTH_SHORT[x.getMonth()]}`;
}

export function formatBucket(gran, start, weekStart = 1) {
  const s = new Date(start);
  if (gran === 'day') return `${DAY_NAMES[s.getDay()].slice(0, 3)} ${formatShortDate(s)} ${s.getFullYear()}`;
  if (gran === 'week') {
    const end = addDays(s, 6);
    return `Week of ${formatShortDate(s)} – ${formatShortDate(end)} ${end.getFullYear()}`;
  }
  if (gran === 'month') return `${MONTH_SHORT[s.getMonth()]} ${s.getFullYear()}`;
  return String(s.getFullYear());
}
