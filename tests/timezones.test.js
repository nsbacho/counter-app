import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entryTime, dayKey, startOf, step, fromLocalInput } from '../js/dates.js';
import { totals, sumByDay, buckets, heatmapDays, periodsSinceStart } from '../js/stats.js';

// localTz() is looked up at most once a second; move past that.
async function inZone(tz, fn) {
  const old = process.env.TZ;
  const real = performance.now;
  process.env.TZ = tz;
  inZone.t = (inZone.t || 1e9) + 5000;
  performance.now = () => inZone.t;
  try { await fn(); } finally { performance.now = real; if (old === undefined) delete process.env.TZ; else process.env.TZ = old; }
}

test('reps stay on the day they were logged after travelling', async () => {
  const e = { amount: 60, tz: 'America/New_York', timestamp: '2026-12-28T02:00:00.000Z' }; // 27 Dec, 21:00
  for (const tz of ['America/New_York', 'Europe/London', 'Asia/Tokyo']) {
    await inZone(tz, () => {
      assert.equal(dayKey(entryTime(e)), '2026-12-27', tz);
      assert.equal(entryTime(e).getHours(), 21, tz);
      assert.deepEqual([...sumByDay([e])], [['2026-12-27', 60]], tz);
      assert.equal(totals([e], new Date(2026, 11, 28, 12)).today, 0, tz);
    });
  }
  await inZone('Europe/London', () => {
    assert.equal(+entryTime({ ...e, tz: null }), Date.parse(e.timestamp));
    assert.equal(+entryTime({ ...e, tz: 'Not/AZone' }), Date.parse(e.timestamp));
  });
});

test('every day starts at midnight where clocks change at midnight', async () => {
  for (const tz of ['Africa/Cairo', 'America/Santiago', 'America/Havana', 'America/New_York']) {
    await inZone(tz, () => {
      const now = new Date(2026, 11, 28, 12);
      const es = [];
      for (let i = 0; i < 365; i++) es.push({ amount: 1, tz: null, timestamp: new Date(2026, 11, 28 - i, 12).toISOString() });
      assert.ok(buckets(es, 'day', 365, now).every((b) => b.value === 1), tz);
      assert.equal(buckets(es, 'month', 12, now).reduce((s, b) => s + b.value, 0), 362, tz); // Jan to 28 Dec
      assert.equal(heatmapDays(es, 53, now).at(-1).value, 1, tz);
      for (let i = 0; i < 365; i++) for (const g of ['day', 'week', 'month', 'year']) {
        const d = startOf(g, new Date(2026, 0, 1 + i, 12));
        assert.equal(+step(g, d, 1), +startOf(g, step(g, d, 1)), `${tz} ${g} ${d}`);
      }
    });
  }
});

test('averages count from the first entry, up to the range shown', () => {
  const now = new Date(2026, 11, 28, 10);
  const es = [];
  for (let d = 12; d <= 28; d++) es.push({ amount: 60, timestamp: new Date(2026, 11, d, 9).toISOString() });
  assert.equal(periodsSinceStart(es, 'day', 90, now), 17);
  assert.equal(periodsSinceStart(es, 'week', 26, now), 4);
  assert.equal(periodsSinceStart(es, 'month', 12, now), 1);
  assert.equal(periodsSinceStart(es, 'day', 10, now), 10);
  assert.equal(periodsSinceStart([], 'day', 90, now), 1);
});

test('years below 100 are not read as 19xx', () => {
  assert.equal(fromLocalInput('0026-12-28T10:00').getFullYear(), 26);
  assert.equal(+fromLocalInput('2028-02-29T10:05'), +new Date(2028, 1, 29, 10, 5));
});
