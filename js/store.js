// App state and all data changes. Keeps everything in memory for fast
// totals and writes through to storage.
//
// Data model (designed so sync and more users can be added later):
//   Activity: id, userId, name, quickSet, order, color, archived, createdAt, updatedAt
//   Entry:    id, userId, activityId, amount, timestamp, tz, createdAt, updatedAt
//   Settings: weekStart
//   Backup reminder (meta 'backup', this device only, not in backup files and
//   kept on restore): on, frequency, lastBackupAt, snoozedUntil
// userId is null for now (single user). ids are UUIDs so records from
// different devices never collide. Every record has updatedAt for merging.

import { startOfDay, addDays } from './dates.js';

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
const localTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return null; } };

export function validAmount(n) {
  return Number.isInteger(n) && n > 0 && n <= MAX_AMOUNT;
}

export class Store {
  constructor(storage) {
    this.db = storage;
    this.activities = [];
    this.entries = [];
    this.settings = { ...DEFAULT_SETTINGS };
    this.backup = { ...DEFAULT_BACKUP };
    this.listeners = new Set();
  }

  async load() {
    const [acts, entries, meta] = await Promise.all([
      this.db.getAll('activities'), this.db.getAll('entries'), this.db.getAll('meta'),
    ]);
    this.activities = acts;
    this.entries = entries;
    const m = Object.fromEntries(meta.map((r) => [r.key, r.value]));
    this.settings = { ...DEFAULT_SETTINGS, ...(m.settings || {}) };
    this.backup = { ...DEFAULT_BACKUP, ...(m.backup || {}) };
    if (!m.seeded) {
      await this.addActivity('Push-ups', '5-25');
      await this.addActivity('Squats', '5-25');
      await this.db.put('meta', { key: 'seeded', value: true }, { key: 'schemaVersion', value: SCHEMA_VERSION });
    }
    this.sortActivities();
    this.emit();
  }

  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { for (const fn of this.listeners) fn(); }

  sortActivities() { this.activities.sort((a, b) => a.order - b.order); }
  activeActivities() { return this.activities.filter((a) => !a.archived); }
  archivedActivities() { return this.activities.filter((a) => a.archived); }
  activity(id) { return this.activities.find((a) => a.id === id); }
  entriesFor(activityId) { return this.entries.filter((e) => e.activityId === activityId); }

  // ---- Activities ----
  async addActivity(name, quickSet = '5-25') {
    name = String(name).trim();
    if (!name) throw new Error('Name is required');
    const used = new Set(this.activities.map((a) => a.color));
    let color = 0;
    while (used.has(color) && color < COLOR_SLOTS - 1) color++;
    if (used.has(color)) color = this.activities.length % COLOR_SLOTS;
    const t = nowIso();
    const a = {
      id: uuid(), userId: null, name, quickSet: QUICK_SETS[quickSet] ? quickSet : '5-25',
      order: this.activities.reduce((m, x) => Math.max(m, x.order), -1) + 1,
      color, archived: false, createdAt: t, updatedAt: t,
    };
    this.activities.push(a);
    await this.db.put('activities', a);
    this.emit();
    return a;
  }

  async updateActivity(id, patch) {
    const a = this.activity(id);
    if (!a) return;
    if ('name' in patch) {
      patch.name = String(patch.name).trim();
      if (!patch.name) throw new Error('Name is required');
    }
    if ('quickSet' in patch && !QUICK_SETS[patch.quickSet]) throw new Error('Unknown quick set');
    Object.assign(a, patch, { updatedAt: nowIso() });
    await this.db.put('activities', a);
    this.sortActivities();
    this.emit();
  }

  /** Move an active activity up (-1) or down (+1) among active activities. */
  async moveActivity(id, dir) {
    const list = this.activeActivities();
    const i = list.findIndex((a) => a.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    const a = list[i], b = list[j];
    [a.order, b.order] = [b.order, a.order];
    a.updatedAt = b.updatedAt = nowIso();
    await this.db.put('activities', a, b);
    this.sortActivities();
    this.emit();
  }

  archiveActivity(id) { return this.updateActivity(id, { archived: true }); }
  restoreActivity(id) { return this.updateActivity(id, { archived: false }); }

  /** Permanently delete an activity and all of its entries. */
  async deleteActivity(id) {
    const ids = this.entriesFor(id).map((e) => e.id);
    this.entries = this.entries.filter((e) => e.activityId !== id);
    this.activities = this.activities.filter((a) => a.id !== id);
    if (ids.length) await this.db.delete('entries', ...ids);
    await this.db.delete('activities', id);
    this.emit();
    return ids.length;
  }

  // ---- Entries ----
  async addEntry(activityId, amount, when = new Date()) {
    if (!validAmount(amount)) throw new Error('Enter a whole number above 0');
    if (!this.activity(activityId)) throw new Error('Unknown activity');
    const t = nowIso();
    const e = {
      id: uuid(), userId: null, activityId, amount,
      timestamp: new Date(when).toISOString(), tz: localTz(), createdAt: t, updatedAt: t,
    };
    this.entries.push(e);
    await this.db.put('entries', e);
    this.emit();
    return e;
  }

  async updateEntry(id, patch) {
    const e = this.entries.find((x) => x.id === id);
    if (!e) return;
    if ('amount' in patch && !validAmount(patch.amount)) throw new Error('Enter a whole number above 0');
    if ('timestamp' in patch) patch.timestamp = new Date(patch.timestamp).toISOString();
    Object.assign(e, patch, { updatedAt: nowIso() });
    await this.db.put('entries', e);
    this.emit();
  }

  async deleteEntry(id) {
    const e = this.entries.find((x) => x.id === id);
    if (!e) return null;
    this.entries = this.entries.filter((x) => x.id !== id);
    await this.db.delete('entries', id);
    this.emit();
    return e;
  }

  /** Put back an entry exactly as it was (undo of a delete). */
  async restoreEntry(entry) {
    if (!this.activity(entry.activityId)) return;
    this.entries.push(entry);
    await this.db.put('entries', entry);
    this.emit();
  }

  // ---- Settings ----
  async setSetting(key, value) {
    this.settings = { ...this.settings, [key]: value };
    await this.db.put('meta', { key: 'settings', value: this.settings });
    this.emit();
  }

  // ---- Backup reminder ----
  async setBackup(patch) {
    this.backup = { ...this.backup, ...patch };
    await this.db.put('meta', { key: 'backup', value: this.backup });
    this.emit();
  }

  /** Record a backup export the user did not cancel. */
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
    };
  }

  async restoreBackup(data) {
    const b = parseBackup(data);
    await this.db.replaceAll({
      activities: b.activities,
      entries: b.entries,
      meta: [
        { key: 'settings', value: b.settings },
        { key: 'seeded', value: true },
        { key: 'schemaVersion', value: SCHEMA_VERSION },
        // Reminder settings and "Last backed up" belong to this device.
        { key: 'backup', value: this.backup },
      ],
    });
    this.activities = b.activities;
    this.entries = b.entries;
    this.settings = b.settings;
    this.sortActivities();
    this.emit();
  }
}

/** Validate and normalise a backup file. Throws with a readable message. */
export function parseBackup(data) {
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { throw new Error('That file is not valid JSON.'); }
  }
  if (!data || data.app !== 'rep-counter' || !Array.isArray(data.activities) || !Array.isArray(data.entries)) {
    throw new Error('That file is not a Rep Counter backup.');
  }
  if ((data.schemaVersion || 1) > SCHEMA_VERSION) {
    throw new Error('This backup is from a newer version of the app.');
  }
  const t = nowIso();
  const activities = data.activities.map((a, i) => {
    if (!a || typeof a.id !== 'string' || !String(a.name || '').trim()) throw new Error(`Activity ${i + 1} is invalid.`);
    return {
      id: a.id, userId: a.userId ?? null, name: String(a.name).trim(),
      quickSet: QUICK_SETS[a.quickSet] ? a.quickSet : '5-25',
      order: Number.isFinite(a.order) ? a.order : i,
      color: Number.isInteger(a.color) ? a.color % COLOR_SLOTS : i % COLOR_SLOTS,
      archived: !!a.archived, createdAt: a.createdAt || t, updatedAt: a.updatedAt || t,
    };
  });
  const ids = new Set(activities.map((a) => a.id));
  const entries = data.entries.map((e, i) => {
    const amount = Number(e?.amount);
    if (!e || typeof e.id !== 'string' || !ids.has(e.activityId) || !validAmount(amount) || isNaN(Date.parse(e.timestamp))) {
      throw new Error(`Entry ${i + 1} is invalid.`);
    }
    return {
      id: e.id, userId: e.userId ?? null, activityId: e.activityId, amount,
      timestamp: new Date(e.timestamp).toISOString(), tz: e.tz ?? null,
      createdAt: e.createdAt || t, updatedAt: e.updatedAt || t,
    };
  });
  const ws = Number(data.settings?.weekStart);
  const settings = { ...DEFAULT_SETTINGS, weekStart: Number.isInteger(ws) && ws >= 0 && ws <= 6 ? ws : 1 };
  return { activities, entries, settings };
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
    const d = new Date(e.timestamp);
    rows.push([
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
      `${pad(d.getHours())}:${pad(d.getMinutes())}`,
      a?.name, e.amount, e.timestamp, a?.archived ? 'yes' : 'no', e.id, e.activityId,
    ]);
  }
  return rows.map((r) => r.map(q).join(',')).join('\r\n') + '\r\n';
}
