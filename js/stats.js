// Totals and chart series, all computed from entries so edits and
// backdated entries update every view.
import { startOf, step, dayKey, startOfDay, entryTime } from './dates.js';

const ts = (e) => entryTime(e).getTime();

export function totals(entries, now = new Date(), weekStart = 1) {
  const out = { today: 0, week: 0, month: 0, year: 0, all: 0 };
  const bounds = {};
  for (const [k, g] of [['today', 'day'], ['week', 'week'], ['month', 'month'], ['year', 'year']]) {
    const s = startOf(g, now, weekStart);
    bounds[k] = [s.getTime(), step(g, s, 1).getTime()];
  }
  for (const e of entries) {
    const t = ts(e);
    out.all += e.amount;
    for (const k in bounds) if (t >= bounds[k][0] && t < bounds[k][1]) out[k] += e.amount;
  }
  return out;
}

/** Map of local day key -> total reps */
export function sumByDay(entries) {
  const m = new Map();
  for (const e of entries) {
    const k = dayKey(entryTime(e));
    m.set(k, (m.get(k) || 0) + e.amount);
  }
  return m;
}

/**
 * The last `count` buckets of size `gran`, ending with the bucket that holds `now`.
 * Returns [{ start: Date, value }] oldest first.
 */
export function buckets(entries, gran, count, now = new Date(), weekStart = 1) {
  const last = startOf(gran, now, weekStart);
  const first = step(gran, last, -(count - 1));
  const list = [];
  const index = new Map();
  for (let i = 0, d = first; i < count; i++, d = step(gran, d, 1)) {
    index.set(d.getTime(), list.length);
    list.push({ start: d, value: 0 });
  }
  const lo = first.getTime();
  const hi = step(gran, last, 1).getTime();
  for (const e of entries) {
    const t = ts(e);
    if (t < lo || t >= hi) continue;
    const i = index.get(startOf(gran, new Date(t), weekStart).getTime());
    if (i !== undefined) list[i].value += e.amount;
  }
  return list;
}

/** Trailing moving average. The first window-1 values average what is available. */
export function movingAverage(values, window) {
  const out = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= window) sum -= values[i - window];
    out.push(sum / Math.min(i + 1, window));
  }
  return out;
}

/**
 * Buckets plus a trailing moving average that also counts the periods
 * just before the visible range, so the first points are real averages.
 */
export function trend(entries, gran, count, window, now = new Date(), weekStart = 1) {
  const all = buckets(entries, gran, count + window - 1, now, weekStart);
  const avg = movingAverage(all.map((b) => b.value), window);
  return all.slice(window - 1).map((b, i) => ({ ...b, avg: avg[i + window - 1] }));
}

/**
 * How many of the last `count` periods to average over: from the period of the
 * first entry to now, so the time before you started does not count as zero.
 */
export function periodsSinceStart(entries, gran, count, now = new Date(), weekStart = 1) {
  const first = entries.reduce((m, e) => Math.min(m, ts(e)), Infinity);
  const from = startOf(gran, now, weekStart);
  let n = 1;
  for (let d = from; n < count && first < +d; n++) d = step(gran, d, -1);
  return n;
}

/** Days for a calendar heatmap: whole weeks covering the last `weeks` weeks up to today. */
export function heatmapDays(entries, weeks, now = new Date(), weekStart = 1) {
  const byDay = sumByDay(entries);
  const today = startOfDay(now);
  const first = step('week', startOf('week', today, weekStart), -(weeks - 1));
  const days = [];
  for (let d = first; d <= today; d = step('day', d, 1)) {
    days.push({ date: d, value: byDay.get(dayKey(d)) || 0 });
  }
  return days;
}

/** 0 for no reps, otherwise 1-4 relative to the busiest day shown */
export function heatLevel(value, max) {
  if (!value || !max) return 0;
  return Math.min(4, Math.max(1, Math.ceil((value / max) * 4)));
}

export function niceMax(v) {
  if (v <= 0) return 10;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
