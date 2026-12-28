import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { Store, parseBackup } from '../js/store.js';
import { KVAdapter, IDBAdapter, memoryStorage } from '../js/db.js';

async function fresh(db = memoryStorage()) {
  const s = new Store(db);
  await s.load();
  return s;
}
const broken = (db) => { db.batch = db.replaceAll = async () => { throw new Error('disk'); }; };

test('nothing changes in memory when saving fails', async () => {
  const s = await fresh();
  const [a, b] = s.activities;
  const e = await s.addEntry(a.id, 5);
  const before = JSON.stringify([s.activities, s.entries, s.settings, s.backup]);
  const file = JSON.stringify(s.toBackup());
  broken(s.db);
  let drawn = 0;
  s.subscribe(() => drawn++);
  for (const change of [
    () => s.addEntry(a.id, 10), () => s.updateEntry(e.id, { amount: 9 }), () => s.deleteEntry(e.id),
    () => s.addActivity('X'), () => s.updateActivity(a.id, { name: 'Y' }), () => s.moveActivity(b.id, -1),
    () => s.deleteActivity(a.id), () => s.setSetting('weekStart', 0), () => s.setBackup({ on: false }), () => s.restoreBackup(file),
  ]) await assert.rejects(change(), /disk/);
  assert.equal(JSON.stringify([s.activities, s.entries, s.settings, s.backup]), before);
  assert.equal(drawn, 0);
});

test('a change that fails does not block the next one', async () => {
  const s = await fresh();
  const real = s.db.batch;
  s.db.batch = async () => { throw new Error('disk'); };
  await assert.rejects(s.addEntry(s.activities[0].id, 1));
  s.db.batch = real;
  await s.addEntry(s.activities[0].id, 2);
  assert.deepEqual(s.entries.map((e) => e.amount), [2]);
});

test('storage reconnects once, but not when out of space', async () => {
  const quiet = console.warn; console.warn = () => {};
  const make = (errors) => {
    const db = new IDBAdapter({ close() {} });
    let calls = 0;
    db.attempt = async () => { calls++; const e = errors.shift(); if (e) throw e; return 'saved'; };
    return { run: () => db.run('readwrite', () => {}), calls: () => calls };
  };
  const lost = make([new Error('Connection lost')]);
  assert.equal(await lost.run(), 'saved');
  const dead = make([new Error('a'), new Error('b')]);
  await assert.rejects(dead.run(), /b/);
  const full = make([new DOMException('full', 'QuotaExceededError')]);
  await assert.rejects(full.run(), /full/);
  assert.equal(full.calls(), 1);
  console.warn = quiet;
});

test('localStorage: a failed write leaves the old data in place', async () => {
  const m = new Map();
  let full = false;
  const ls = { getItem: (k) => m.get(k) ?? null, removeItem: (k) => m.delete(k), setItem: (k, v) => { if (full && k.endsWith('meta')) throw new Error('full'); m.set(k, v); } };
  const s = await fresh(new KVAdapter(ls));
  await s.addEntry(s.activities[0].id, 5);
  const before = JSON.stringify([...m]);
  const file = JSON.stringify({ ...s.toBackup(), activities: [{ id: 'z', name: 'Z' }], entries: [] });
  full = true;
  await assert.rejects(s.restoreBackup(file), /full/);
  assert.equal(JSON.stringify([...m]), before);
});

test('two tabs: adding to an activity deleted elsewhere is refused', async () => {
  const db = memoryStorage();
  const one = await fresh(db);
  const two = await fresh(db);
  const id = one.activities[0].id;
  await two.addEntry(id, 5); // tab one has not seen this entry
  await one.deleteActivity(id);
  await assert.rejects(two.addEntry(id, 10), { code: 'GONE' });
  assert.equal(two.activity(id), undefined, 'the second tab catches up');
  assert.equal((await db.readAll()).entries.length, 0);
});

test('damaged entries are set aside, kept, and included in backups', async () => {
  const db = memoryStorage();
  const s = await fresh(db);
  const activityId = s.activities[0].id;
  await s.addEntry(activityId, 5);
  const now = new Date().toISOString();
  await db.batch({ put: { entries: [
    { id: 'no-date', activityId, amount: 5 }, { id: 'bad-date', activityId, amount: 5, timestamp: 'junk' },
    { id: 'no-amount', activityId, timestamp: now }, { id: 'orphan', activityId: 'gone', amount: 5, timestamp: now },
    { id: 'text', activityId, amount: '7', timestamp: now },
  ] } });
  const s2 = await fresh(db);
  assert.deepEqual(s2.entries.map((e) => e.amount).sort(), [5, 7], 'a number saved as text is repaired');
  assert.equal(s2.setAside.length, 4);
  const s3 = await fresh(db);
  assert.equal(s3.setAside.length, 4, 'still there next time, not repeated');
  const other = await fresh();
  await other.restoreBackup(JSON.stringify(s3.toBackup()));
  assert.equal(other.setAside.length, 4);
  assert.equal(other.entries.length, 2);
});

test('one damaged entry does not block a backup file', async () => {
  const s = await fresh();
  await s.addEntry(s.activities[0].id, 5);
  const b = s.toBackup();
  const r = parseBackup(JSON.stringify({ ...b, entries: [...b.entries, { id: 'x' }, null, b.entries[0]] }));
  assert.equal(r.entries.length, 1, 'repeated ids count once');
  assert.equal(r.damaged, 2);
});

test('entries an older version saved separately are merged by activity name', async () => {
  const db = memoryStorage();
  const s = await fresh(db);
  await s.addEntry(s.activities[0].id, 5);
  const timestamp = new Date().toISOString();
  let cleared = 0;
  db.stray = {
    activities: [{ id: 'p', name: 'push-ups' }, { id: 'q', name: 'Squats' }, { id: 'r', name: 'Lunges' }],
    entries: [{ id: '1', activityId: 'p', amount: 10, timestamp }, { id: '2', activityId: 'r', amount: 3, timestamp }], meta: [],
  };
  db.clearStray = () => { cleared++; db.stray = null; };
  const s2 = await fresh(db);
  assert.equal(s2.recovered, 2);
  assert.equal(cleared, 1);
  assert.deepEqual(s2.activities.map((a) => a.name), ['Push-ups', 'Squats', 'Lunges']);
  assert.equal(s2.entriesFor(s2.activities[0].id).length, 2);
  assert.equal((await fresh(db)).entries.length, 3);
});

test('service worker: saved copy when offline or slow, network otherwise', async () => {
  const code = readFileSync(new URL('../sw.js', import.meta.url), 'utf8').replace('WAIT = 2500', 'WAIT = 20');
  let network;
  let calls = 0;
  let clock = 1000;
  const listeners = {};
  vm.runInNewContext(code, {
    self: { addEventListener: (k, f) => { listeners[k] = f; } }, location: { origin: 'https://x' }, URL, setTimeout, clearTimeout,
    Date: { now: () => clock }, Request, Promise,
    caches: { open: async () => ({ match: async (k) => (String(k.url || k).includes('unknown') ? undefined : 'saved') }) },
    fetch: () => { calls++; return network(); },
  });
  const get = (url = 'https://x/a.js') => { let p; listeners.fetch({ request: { method: 'GET', mode: 'cors', url }, respondWith: (r) => { p = r; } }); return p; };
  network = async () => 'fresh';
  assert.equal(await get(), 'fresh');
  network = async () => { throw new Error('offline'); };
  assert.equal(await get(), 'saved');
  await assert.rejects(get('https://x/unknown'), /offline/);
  network = () => new Promise(() => {});
  assert.equal(await get(), 'saved');
  const n = calls;
  assert.equal(await get(), 'saved');
  assert.equal(calls, n, 'after a slow answer the next file does not wait');
  clock += 11_000;
  network = async () => 'fresh';
  assert.equal(await get(), 'fresh');
});
