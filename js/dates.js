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

export function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n); // setDate keeps local midnight across DST changes
  return x;
}

export function addMonths(d, n) {
  const x = new Date(d);
  x.setDate(1);
  x.setMonth(x.getMonth() + n);
  return x;
}

/** weekStart: 0 = Sunday, 1 = Monday, ... 6 = Saturday */
export function startOfWeek(d, weekStart = 1) {
  const x = startOfDay(d);
  const diff = (x.getDay() - weekStart + 7) % 7;
  return addDays(x, -diff);
}

export function startOfMonth(d) {
  const x = startOfDay(d);
  x.setDate(1);
  return x;
}

export function startOfYear(d) {
  const x = startOfMonth(d);
  x.setMonth(0);
  return x;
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
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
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
