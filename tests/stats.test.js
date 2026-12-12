import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startOfWeek, dayKey, addDays, fromLocalInput, toLocalInput } from '../js/dates.js';
import { totals, buckets, movingAverage, trend, heatmapDays, heatLevel } from '../js/stats.js';

const at = (y, m, d, h = 12, mi = 0) => new Date(y, m - 1, d, h, mi);
const entry = (date, amount, activityId = 'a') => ({ id: Math.random().toString(36), activityId, amount, timestamp: date.toISOString() });

test('weeks start on Monday by default and can start on Sunday', () => {
  // Sat 12 Dec 2026
  assert.equal(dayKey(startOfWeek(at(2026, 12, 12))), '2026-12-07');
  assert.equal(dayKey(startOfWeek(at(2026, 12, 12), 0)), '2026-12-06');
  // Monday maps to itself
  assert.equal(dayKey(startOfWeek(at(2026, 12, 7, 0, 0))), '2026-12-07');
  // Sunday with Monday start goes back six days
  assert.equal(dayKey(startOfWeek(at(2026, 12, 13, 23, 59))), '2026-12-07');
});

test('totals split entries into today, week, month, year and all time', () => {
  const now = at(2026, 12, 12, 18);
  const es = [
    entry(at(2026, 12, 12, 7), 10),   // today
    entry(at(2026, 12, 12, 0, 0), 5), // today, midnight
    entry(at(2026, 12, 11, 23, 59), 20), // yesterday, this week
    entry(at(2026, 12, 6, 9), 15),     // Sunday: last week (Mon start), this month
    entry(at(2026, 11, 30, 9), 25),    // this week? Mon 30 Nov is the previous week; last month
    entry(at(2026, 1, 1, 0, 1), 1),    // this year
    entry(at(2025, 12, 31, 23, 59), 100), // last year
  ];
  assert.deepEqual(totals(es, now, 1), { today: 15, week: 35, month: 50, year: 76, all: 176 });
  // With Sunday weeks, the 6 Dec entry is in this week
  assert.equal(totals(es, now, 0).week, 50);
});

test('buckets fill empty periods with zero and end at the current period', () => {
  const now = at(2026, 12, 12);
  const es = [entry(at(2026, 12, 12, 8), 3), entry(at(2026, 12, 10), 4), entry(at(2026, 12, 1), 99)];
  const b = buckets(es, 'day', 3, now);
  assert.deepEqual(b.map((x) => [dayKey(x.start), x.value]), [['2026-12-10', 4], ['2026-12-11', 0], ['2026-12-12', 3]]);
  const m = buckets(es, 'month', 2, now);
  assert.deepEqual(m.map((x) => [dayKey(x.start), x.value]), [['2026-11-01', 0], ['2026-12-01', 106]]);
  const w = buckets(es, 'week', 2, now, 1);
  assert.deepEqual(w.map((x) => [dayKey(x.start), x.value]), [['2026-11-30', 99], ['2026-12-07', 7]]);
});

test('moving average is trailing and uses earlier periods outside the range', () => {
  assert.deepEqual(movingAverage([2, 4, 6, 8], 2), [2, 3, 5, 7]);
  const now = at(2026, 12, 12);
  const es = [entry(at(2026, 12, 10), 30)];
  const t = trend(es, 'day', 2, 3, now);
  // 3-day windows: 9-11 Dec for the 11th and 10-12 Dec for the 12th, both include the 30 on the 10th
  assert.deepEqual(t.map((p) => [dayKey(p.start), p.value, p.avg]), [['2026-12-11', 0, 10], ['2026-12-12', 0, 10]]);
});

test('heatmap covers whole weeks up to today', () => {
  const now = at(2026, 12, 12);
  const days = heatmapDays([entry(at(2026, 12, 12), 7)], 2, now, 1);
  assert.equal(dayKey(days[0].date), '2026-11-30');
  assert.equal(dayKey(days.at(-1).date), '2026-12-12');
  assert.equal(days.at(-1).value, 7);
  assert.equal(heatLevel(0, 10), 0);
  assert.equal(heatLevel(1, 10), 1);
  assert.equal(heatLevel(10, 10), 4);
});

test('datetime-local round trip', () => {
  const d = at(2026, 3, 5, 9, 7);
  assert.equal(toLocalInput(d), '2026-03-05T09:07');
  assert.equal(+fromLocalInput('2026-03-05T09:07'), +d);
  assert.equal(fromLocalInput(''), null);
  assert.equal(dayKey(addDays(at(2026, 3, 28), 2)), '2026-03-30');
});
