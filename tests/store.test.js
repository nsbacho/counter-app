import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store, parseBackup, toCSV } from '../js/store.js';
import { memoryStorage } from '../js/db.js';

async function fresh() {
  const s = new Store(memoryStorage());
  await s.load();
  return s;
}

test('first run creates Push-ups and Squats', async () => {
  const s = await fresh();
  assert.deepEqual(s.activities.map((a) => a.name), ['Push-ups', 'Squats']);
  assert.deepEqual(s.activities.map((a) => a.color), [0, 1]);
  assert.equal(s.settings.weekStart, 1);
});

test('does not re-seed after activities are deleted', async () => {
  const db = memoryStorage();
  const s = new Store(db);
  await s.load();
  for (const a of [...s.activities]) await s.deleteActivity(a.id);
  const s2 = new Store(db);
  await s2.load();
  assert.equal(s2.activities.length, 0);
});

test('entries: add, edit, delete and undo', async () => {
  const s = await fresh();
  const a = s.activities[0];
  const e = await s.addEntry(a.id, 10);
  assert.equal(s.entriesFor(a.id).length, 1);
  await assert.rejects(s.addEntry(a.id, 0));
  await assert.rejects(s.addEntry(a.id, 2.5));
  await s.updateEntry(e.id, { amount: 12, timestamp: new Date(2026, 0, 1, 8) });
  assert.equal(s.entries[0].amount, 12);
  assert.equal(new Date(s.entries[0].timestamp).getMonth(), 0);
  const removed = await s.deleteEntry(e.id);
  assert.equal(s.entries.length, 0);
  await s.restoreEntry(removed);
  assert.equal(s.entries.length, 1);
});

test('archive keeps entries; delete removes them; reorder swaps', async () => {
  const s = await fresh();
  const [p, q] = s.activities;
  await s.addEntry(p.id, 5);
  await s.addEntry(q.id, 7);
  await s.archiveActivity(p.id);
  assert.deepEqual(s.activeActivities().map((a) => a.name), ['Squats']);
  assert.equal(s.entries.length, 2);
  await s.restoreActivity(p.id);
  await s.moveActivity(q.id, -1);
  assert.deepEqual(s.activeActivities().map((a) => a.name), ['Squats', 'Push-ups']);
  assert.equal(await s.deleteActivity(q.id), 1);
  assert.deepEqual(s.entries.map((e) => e.amount), [5]);
  const c = await s.addActivity('Lunges', '1-5');
  assert.equal(c.color, 1, 'reuses the free colour slot');
});

test('backup round trip and validation', async () => {
  const s = await fresh();
  await s.addEntry(s.activities[0].id, 20, new Date(2026, 5, 1, 7, 30));
  await s.setSetting('weekStart', 0);
  const json = JSON.stringify(s.toBackup());
  const s2 = await fresh();
  await s2.restoreBackup(json);
  assert.equal(s2.entries.length, 1);
  assert.equal(s2.settings.weekStart, 0);
  assert.deepEqual(s2.activities.map((a) => a.id), s.activities.map((a) => a.id));
  assert.throws(() => parseBackup('{"nope":1}'), /not a Rep Counter backup/);
  assert.throws(() => parseBackup('not json'), /not valid JSON/);
  const bad = JSON.parse(json); bad.entries[0].activityId = 'missing';
  assert.throws(() => parseBackup(bad), /None of the entries/);
});

test('CSV export quotes names and lists entries oldest first', async () => {
  const s = await fresh();
  const a = await s.addActivity('Push-ups, "wide"');
  await s.addEntry(a.id, 3, new Date(2026, 1, 2, 9, 5));
  await s.addEntry(a.id, 4, new Date(2026, 1, 1, 9, 5));
  const lines = toCSV(s).trim().split('\r\n');
  assert.equal(lines[0], 'date,time,activity,amount,timestamp_utc,activity_archived,entry_id,activity_id');
  assert.ok(lines[1].startsWith('2026-02-01,09:05,"Push-ups, ""wide""",4,'));
  assert.equal(lines.length, 3);
});

test('backup reminder: due rules', async () => {
  const s = await fresh();
  const now = new Date(2026, 11, 13, 9);
  assert.equal(s.backup.on, true);
  assert.equal(s.backup.frequency, 'weekly');
  assert.equal(s.backupDue(now), false, 'not due with no entries');
  await s.addEntry(s.activities[0].id, 5);
  assert.equal(s.backupDue(now), true, 'due when never backed up');
  await s.snoozeBackupReminder(now);
  assert.equal(s.backupDue(new Date(2026, 11, 13, 23)), false, 'Later hides it today');
  assert.equal(s.backupDue(new Date(2026, 11, 14, 0, 1)), true, 'back the next day');
  await s.markBackedUp(new Date(2026, 11, 13, 22));
  assert.equal(s.backupDue(new Date(2026, 11, 19, 23)), false);
  assert.equal(s.backupDue(new Date(2026, 11, 20, 0, 1)), true, 'weekly');
  await s.setBackup({ frequency: 'daily' });
  assert.equal(s.backupDue(new Date(2026, 11, 13, 23)), false);
  assert.equal(s.backupDue(new Date(2026, 11, 14, 0, 1)), true, 'daily');
  await s.setBackup({ on: false });
  assert.equal(s.backupDue(new Date(2027, 0, 1)), false, 'off');
});

test('backup reminder: monthly clamps to month end', async () => {
  const { nextBackupDay } = await import('../js/store.js');
  assert.deepEqual(nextBackupDay(new Date(2027, 0, 31, 15), 'monthly'), new Date(2027, 1, 28));
  assert.deepEqual(nextBackupDay(new Date(2026, 11, 13), 'monthly'), new Date(2027, 0, 13));
});

test('backup reminder: kept on device across reload and restore', async () => {
  const db = memoryStorage();
  const s = new Store(db);
  await s.load();
  await s.addEntry(s.activities[0].id, 5);
  const file = JSON.stringify(s.toBackup());
  await s.markBackedUp(new Date(2026, 11, 13));
  await s.setBackup({ frequency: 'monthly' });
  await s.restoreBackup(file);
  assert.equal(s.backup.lastBackupAt, new Date(2026, 11, 13).toISOString(), 'restore does not change Last backed up');
  const s2 = new Store(db);
  await s2.load();
  assert.equal(s2.backup.frequency, 'monthly');
  assert.equal(s2.backup.lastBackupAt, new Date(2026, 11, 13).toISOString());
  assert.equal(JSON.parse(file).backup, undefined, 'not written into backup files');
});
