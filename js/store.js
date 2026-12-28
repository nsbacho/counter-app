// App state and all data changes. Keeps everything in memory for fast totals.
// Every change is saved first and shown only once it is saved, so what is on
// screen is what is on the phone. Changes run one at a time, in order.
//
// Data model (designed so sync and more users can be added later):
//   Activity: id, userId, name, quickSet, order, color, archived, createdAt, updatedAt
//   Entry:    id, userId, activityId, amount, timestamp, tz, createdAt, updatedAt
//   Settings: weekStart
//   Set aside (meta 'setAside'): damaged entries, kept as found but not counted;
//   included in backup files
//   Backup reminder (meta 'backup', this device only, not in backup files and
//   kept on restore): on, frequency, lastBackupAt, snoozedUntil
// userId is null for now (single user). ids are UUIDs so records from
// different devices never collide. Every record has updatedAt for merging.

import { startOfDay, addDays, entryTime, localTz } from './dates.js';
import { AppError } from './db.js';

export const SCHEMA_VERSION = 1;
export const QUICK_SETS = {
  '1-5': [1, 2, 3, 4, 5],
  '5-25': [5, 10, 15, 20, 25],
  '10-50': [10, 20, 30, 40, 50],
};
export const COLOR_SLOTS = 8;
export const MAX_AMOUNT = 100000;
const DEFAULT_SETTINGS = { weekStart: 1 };
export const BACKUP_FREQUENCIES = ['daily', 'weekly', 'monthly'];
const DEFAULT_BACKUP = { on: true, frequency: 'weekly', lastBackupAt: null, snoozedUntil: null };

/** Local midnight on the day the next backup is due after `last`. */
export function nextBackupDay(last, frequency) {
  const d = startOfDay(last);
  if (frequency === 'daily') return addDays(d, 1);
  if (frequency === 'monthly') {
    // Same day next month, or that month's last day (31 Jan -> 28/29 Feb).
    const day = d.getDate();
    const x = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    const last = new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate();
    x.setDate(Math.min(day, last));
    return x;
  }
  return addDays(d, 7);
}

export function uuid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const nowIso = () => new Date().toISOString();

export function validAmount(n) {
  return Number.isInteger(n) && n > 0 && n <= MAX_AMOUNT;
}

/** An activity in the current format, or null if it has no usable id. */
function cleanActivity(a, i, t) {
  if (!a || typeof a.id !== 'string' || !a.id) return null;
  return {
    id: a.id, userId: a.userId ?? null, name: String(a.name ?? '').trim() || 'Unnamed activity',
    quickSet: Object.hasOwn(QUICK_SETS, a.quickSet) ? a.quickSet : '5-25',
    order: Number.isFinite(a.order) ? a.order : i,
    color: Number.isInteger(a.color) && a.color >= 0 ? a.color % COLOR_SLOTS : i % COLOR_SLOTS,
    archived: !!a.archived, createdAt: a.createdAt || t, updatedAt: a.updatedAt || t,
  };
}

/** An entry in the current format, or null if it is damaged. */
function cleanEntry(e, activityIds, t) {
  const amount = Number(e?.amount);
  if (!e || typeof e.id !== 'string' || !e.id || !activityIds.has(e.activityId) || !validAmount(amount)) return null;
  const when = typeof e.timestamp === 'string' ? new Date(e.timestamp) : new Date(NaN);
  if (isNaN(when)) return null;
  return {
    id: e.id, userId: e.userId ?? null, activityId: e.activityId, amount,
    timestamp: when.toISOString(), tz: typeof e.tz === 'string' ? e.tz : null,
    createdAt: e.createdAt || t, updatedAt: e.updatedAt || t,
  };
}

/** Sort raw records into usable ones and damaged ones. */
function sift(rawActivities, rawEntries) {
  const t = nowIso();
  const activities = [];
  const entries = [];
  const damaged = [];
  const ids = new Set();
  rawActivities.forEach((a, i) => {
    const c = cleanActivity(a, i, t);
    if (c && !ids.has(c.id)) { ids.add(c.id); activities.push(c); }
  });
  const seen = new Set();
  for (const e of rawEntries) {
    const c = cleanEntry(e, ids, t);
    if (!c) damaged.push(e);
    else if (!seen.has(c.id)) { seen.add(c.id); entries.push(c); }
  }
  return { activities, entries, damaged };
}

/** Join lists of set-aside records without repeats. */
function joinSetAside(...lists) {
  const m = new Map();
  for (const x of lists.flat()) m.set(JSON.stringify(x), x);
  return [...m.values()];
}

const cleanWeekStart = (v) => (Number.isInteger(v) && v >= 0 && v <= 6 ? v : DEFAULT_SETTINGS.weekStart);

export class Store {
  constructor(storage) {
    this.db = storage;
    this.activities = [];
    this.entries = [];
    this.setAside = [];
    this.settings = { ...DEFAULT_SETTINGS };
    this.backup = { ...DEFAULT_BACKUP };
    this.listeners = new Set();
    this.onSaved = null; // called after each change, to tell other open tabs
    this.recovered = 0; // entries merged back in by load()
    this.queue = Promise.resolve();
  }

  /** Run changes one after another, so none works from out-of-date data. */
  inOrder(fn) {
    const p = this.queue.then(fn);
    this.queue = p.catch(() => {});
    return p;
  }

  /** Make a change: `fn` saves first, then updates memory. */
  async change(fn) {
    let result;
    try {
      result = await this.inOrder(fn);
    } catch (err) {
      if (err?.code === 'GONE') await this.refresh().catch(() => {});
      throw err;
    }
    this.emit();
    this.onSaved?.();
    return result;
  }

  async read() {
    const raw = await this.db.readAll();
    const { activities, entries, damaged } = sift(raw.activities, raw.entries);
    const m = Object.fromEntries(raw.meta.map((r) => [r.key, r.value]));
    let setAside = Array.isArray(m.setAside) ? m.setAside : [];
    if (damaged.length) {
      // Move damaged entries out of the way without losing them.
      setAside = joinSetAside(setAside, damaged);
      // If that can't be saved now, they stay where they are and are sorted again next time.
      await this.db.batch({
        put: { meta: [{ key: 'setAside', value: setAside }] },
        remove: { entries: damaged.map((e) => e.id) },
      }).catch((err) => console.warn('Could not move damaged entries', err));
    }
    this.activities = activities;
    this.entries = entries;
    this.setAside = setAside;
    this.settings = { ...DEFAULT_SETTINGS, weekStart: cleanWeekStart(m.settings?.weekStart) };
    this.backup = { ...DEFAULT_BACKUP, ...(m.backup || {}) };
    this.sortActivities();
    return m;
  }

  async load() {
    await this.inOrder(async () => {
      const m = await this.read();
      if (!m.seeded) {
        const first = [this.newActivity('Push-ups', '5-25')];
        first.push(this.newActivity('Squats', '5-25', first));
        await this.db.batch({
          put: { activities: first, meta: [{ key: 'seeded', value: true }, { key: 'schemaVersion', value: SCHEMA_VERSION }] },
        });
        this.activities.push(...first);
      }
      if (this.db.stray) await this.mergeStray(this.db.stray);
      this.sortActivities();
    });
    this.emit();
  }

  /** Merge entries an older version saved elsewhere, matching activities by name. */
  async mergeStray(raw) {
    const { activities, entries, damaged } = sift(raw.activities, raw.entries);
    const added = [];
    const idFor = new Map();
    for (const a of activities) {
      if (!entries.some((e) => e.activityId === a.id)) continue;
      const same = this.activity(a.id) || this.activities.find((x) => x.name.toLowerCase() === a.name.toLowerCase());
      if (!same) added.push({ ...this.newActivity(a.name, a.quickSet, [...this.activities, ...added]), id: a.id, archived: a.archived });
      idFor.set(a.id, same ? same.id : a.id);
    }
    const have = new Set(this.entries.map((e) => e.id));
    const more = entries.filter((e) => !have.has(e.id)).map((e) => ({ ...e, activityId: idFor.get(e.activityId) }));
    const setAside = joinSetAside(this.setAside, damaged);
    await this.db.batch({ put: { activities: added, entries: more, meta: [{ key: 'setAside', value: setAside }] } });
    this.db.clearStray();
    this.activities.push(...added);
    this.entries.push(...more);
    this.setAside = setAside;
    this.recovered = more.length;
  }

  /** Read again, for changes made in another tab. Redraws only if something changed. */
  async refresh() {
    const state = () => JSON.stringify([this.activities, this.entries, this.settings, this.backup, this.setAside]);
    const changed = await this.inOrder(async () => {
      const before = state();
      await this.read();
      return state() !== before;
    });
    if (changed) this.emit();
  }

  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() {
    // The change is already saved, so a drawing problem must not look like a failed save.
    for (const fn of this.listeners) try { fn(); } catch (err) { console.error(err); }
  }

  sortActivities() { this.activities.sort((a, b) => a.order - b.order); }
  activeActivities() { return this.activities.filter((a) => !a.archived); }
  archivedActivities() { return this.activities.filter((a) => a.archived); }
  activity(id) { return this.activities.find((a) => a.id === id); }
  entriesFor(activityId) { return this.entries.filter((e) => e.activityId === activityId); }

  // ---- Activities ----
  newActivity(name, quickSet, existing = this.activities) {
    const used = new Set(existing.map((a) => a.color));
    let color = 0;
    while (used.has(color) && color < COLOR_SLOTS - 1) color++;
    if (used.has(color)) color = existing.length % COLOR_SLOTS;
    const t = nowIso();
    return {
      id: uuid(), userId: null, name, quickSet: QUICK_SETS[quickSet] ? quickSet : '5-25',
      order: existing.reduce((m, x) => Math.max(m, x.order), -1) + 1,
      color, archived: false, createdAt: t, updatedAt: t,
    };
  }

  addActivity(name, quickSet = '5-25') {
    return this.change(async () => {
      const n = String(name).trim();
      if (!n) throw new AppError('Name is required');
      const a = this.newActivity(n, quickSet);
      await this.db.batch({ put: { activities: [a] } });
      this.activities.push(a);
      return a;
    });
  }

  updateActivity(id, patch) {
    return this.change(async () => {
      const a = this.activity(id);
      if (!a) return;
      const next = { ...a, ...patch, updatedAt: nowIso() };
      next.name = String(next.name).trim();
      if (!next.name) throw new AppError('Name is required');
      if (!QUICK_SETS[next.quickSet]) throw new AppError('Unknown quick set');
      await this.db.batch({ require: [['activities', id]], put: { activities: [next] } });
      Object.assign(a, next);
      this.sortActivities();
    });
  }

  /** Move an active activity up (-1) or down (+1) among active activities. */
  moveActivity(id, dir) {
    return this.change(async () => {
      const list = this.activeActivities();
      const i = list.findIndex((a) => a.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= list.length) return;
      const a = list[i], b = list[j];
      const updatedAt = nowIso();
      const nextA = { ...a, order: b.order, updatedAt };
      const nextB = { ...b, order: a.order, updatedAt };
      await this.db.batch({ require: [['activities', a.id], ['activities', b.id]], put: { activities: [nextA, nextB] } });
      Object.assign(a, nextA);
      Object.assign(b, nextB);
      this.sortActivities();
    });
  }

  archiveActivity(id) { return this.updateActivity(id, { archived: true }); }
  restoreActivity(id) { return this.updateActivity(id, { archived: false }); }

  /** Permanently delete an activity and all of its entries, in one step. */
  deleteActivity(id) {
    return this.change(async () => {
      const n = this.entriesFor(id).length;
      await this.db.batch({ remove: { activities: [id] }, removeEntriesOf: id });
      this.entries = this.entries.filter((e) => e.activityId !== id);
      this.activities = this.activities.filter((a) => a.id !== id);
      return n;
    });
  }

  // ---- Entries ----
  addEntry(activityId, amount, when = new Date()) {
    return this.change(async () => {
      if (!validAmount(amount)) throw new AppError('Enter a whole number above 0');
      if (!this.activity(activityId)) throw new AppError('Unknown activity');
      const t = nowIso();
      const e = {
        id: uuid(), userId: null, activityId, amount,
        timestamp: new Date(when).toISOString(), tz: localTz(), createdAt: t, updatedAt: t,
      };
      await this.db.batch({ require: [['activities', activityId]], put: { entries: [e] } });
      this.entries.push(e);
      return e;
    });
  }

  updateEntry(id, patch) {
    return this.change(async () => {
      const e = this.entries.find((x) => x.id === id);
      if (!e) return;
      if ('amount' in patch && !validAmount(patch.amount)) throw new AppError('Enter a whole number above 0');
      const next = { ...e, ...patch, updatedAt: nowIso() };
      if ('timestamp' in patch) next.timestamp = new Date(patch.timestamp).toISOString();
      await this.db.batch({ require: [['entries', id]], put: { entries: [next] } });
      Object.assign(e, next);
    });
  }

  deleteEntry(id) {
    return this.change(async () => {
      const e = this.entries.find((x) => x.id === id);
      if (!e) return null;
      await this.db.batch({ remove: { entries: [id] } });
      this.entries = this.entries.filter((x) => x.id !== id);
      return e;
    });
  }

  /** Put back an entry exactly as it was (undo of a delete). */
  restoreEntry(entry) {
    return this.change(async () => {
      if (!this.activity(entry.activityId) || this.entries.some((e) => e.id === entry.id)) return;
      await this.db.batch({ require: [['activities', entry.activityId]], put: { entries: [entry] } });
      this.entries.push(entry);
    });
  }

  // ---- Settings ----
  setSetting(key, value) {
    return this.change(async () => {
      const next = { ...this.settings, [key]: value };
      await this.db.batch({ put: { meta: [{ key: 'settings', value: next }] } });
      this.settings = next;
    });
  }

  // ---- Backup reminder ----
  setBackup(patch) {
    return this.change(async () => {
      const next = { ...this.backup, ...patch };
      await this.db.batch({ put: { meta: [{ key: 'backup', value: next }] } });
      this.backup = next;
    });
  }

  /** Record a backup the user says was saved. */
  markBackedUp(when = new Date()) {
    return this.setBackup({ lastBackupAt: new Date(when).toISOString(), snoozedUntil: null });
  }

  /** "Later": hide the reminder until the next day. */
  snoozeBackupReminder(now = new Date()) {
    return this.setBackup({ snoozedUntil: addDays(startOfDay(now), 1).toISOString() });
  }

  /** Whether to show the backup reminder now. */
  backupDue(now = new Date()) {
    const { on, frequency, lastBackupAt, snoozedUntil } = this.backup;
    if (!on || !this.entries.length) return false;
    if (snoozedUntil && Date.parse(snoozedUntil) > +now) return false;
    if (!lastBackupAt) return true;
    return +now >= +nextBackupDay(lastBackupAt, frequency);
  }

  // ---- Backup ----
  toBackup() {
    return {
      app: 'rep-counter',
      schemaVersion: SCHEMA_VERSION,
      exportedAt: nowIso(),
      settings: this.settings,
      activities: this.activities,
      entries: [...this.entries].sort((a, b) => a.timestamp.localeCompare(b.timestamp)),
      setAside: this.setAside,
    };
  }

  async restoreBackup(data) {
    const b = parseBackup(data);
    return this.change(async () => {
      // Keep what was set aside on this device as well.
      const setAside = joinSetAside(this.setAside, b.setAside);
      await this.db.replaceAll({
        activities: b.activities,
        entries: b.entries,
        meta: [
          { key: 'settings', value: b.settings },
          { key: 'seeded', value: true },
          { key: 'schemaVersion', value: SCHEMA_VERSION },
          { key: 'setAside', value: setAside },
          // Reminder settings and "Last backed up" belong to this device.
          { key: 'backup', value: this.backup },
        ],
      });
      this.activities = b.activities;
      this.entries = b.entries;
      this.settings = b.settings;
      this.setAside = setAside;
      this.sortActivities();
    });
  }
}

/**
 * Check a backup file and bring it to the current format. Damaged entries are
 * reported in `damaged` and `setAside` instead of blocking the whole file.
 * Throws with a readable message if the file as a whole cannot be used.
 */
export function parseBackup(data) {
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { throw new AppError('That file is not valid JSON.'); }
  }
  if (!data || data.app !== 'rep-counter' || !Array.isArray(data.activities) || !Array.isArray(data.entries)) {
    throw new AppError('That file is not a Rep Counter backup.');
  }
  if ((data.schemaVersion || 1) > SCHEMA_VERSION) {
    throw new AppError('This backup is from a newer version of the app.');
  }
  const { activities, entries, damaged } = sift(data.activities, data.entries);
  if (data.entries.length && !entries.length) throw new AppError('None of the entries in that backup can be read.');
  const setAside = joinSetAside(Array.isArray(data.setAside) ? data.setAside : [], damaged);
  const settings = { ...DEFAULT_SETTINGS, weekStart: cleanWeekStart(data.settings?.weekStart) };
  return { activities, entries, settings, setAside, damaged: damaged.length };
}

export function toCSV(store) {
  const q = (v) => {
    const s = String(v ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const pad = (n) => String(n).padStart(2, '0');
  const rows = [['date', 'time', 'activity', 'amount', 'timestamp_utc', 'activity_archived', 'entry_id', 'activity_id']];
  const sorted = [...store.entries].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  for (const e of sorted) {
    const a = store.activity(e.activityId);
    const d = entryTime(e); // the date and time where it was logged
    rows.push([
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
      `${pad(d.getHours())}:${pad(d.getMinutes())}`,
      a?.name, e.amount, e.timestamp, a?.archived ? 'yes' : 'no', e.id, e.activityId,
    ]);
  }
  return rows.map((r) => r.map(q).join(',')).join('\r\n') + '\r\n';
}
