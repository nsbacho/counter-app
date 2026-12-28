// Storage adapter. IndexedDB on the phone. localStorage (then memory only) is
// used only in browsers that have no IndexedDB at all: if IndexedDB exists but
// will not open, the app says so instead of starting empty somewhere else.
// Every adapter has the same async interface so it can later be
// swapped for, or wrapped by, a sync layer:
//   readAll()          -> { activities, entries, meta }
//   batch(changes)     -> one all-or-nothing write, see below
//   replaceAll(data)   -> replace everything (used by restore)
//
// batch({ require, put, remove, removeEntriesOf })
//   require: [[store, key]]   records that must still exist, or nothing is written
//   put:     { store: [record] }
//   remove:  { store: [key] }
//   removeEntriesOf: activity id whose entries are all removed

const DB_NAME = 'rep-counter';
const DB_VERSION = 1;
const OPEN_TIMEOUT = 8000;
export const STORES = ['activities', 'entries', 'meta'];
const KEY = { activities: 'id', entries: 'id', meta: 'key' };

/** An error whose message is written for the user. */
export class AppError extends Error {
  constructor(message, code) { super(message); this.name = 'AppError'; this.code = code; }
}
const gone = () => new AppError('That was changed or removed in another tab.', 'GONE');

function openDB() {
  return new Promise((res, rej) => {
    let late = false;
    const timer = setTimeout(() => { late = true; rej(new Error('Opening storage timed out')); }, OPEN_TIMEOUT);
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('activities')) db.createObjectStore('activities', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('entries')) {
        const s = db.createObjectStore('entries', { keyPath: 'id' });
        s.createIndex('activityId', 'activityId');
        s.createIndex('timestamp', 'timestamp');
      }
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    r.onsuccess = () => { clearTimeout(timer); if (late) r.result.close(); else res(r.result); };
    r.onerror = () => { clearTimeout(timer); rej(r.error); };
  });
}

export class IDBAdapter {
  constructor(db) { this.kind = 'indexeddb'; this.use(db); }
  static async open() { return new IDBAdapter(await openDB()); }

  use(db) {
    this.db = db;
    db.onclose = () => { if (this.db === db) this.db = null; };
  }

  /**
   * Run `work(tx)` and wait until it is really saved. iOS can drop the
   * connection while the app is in the background, so a failure reconnects and
   * tries once more. That is safe: records are written by id, so doing it twice
   * gives the same result.
   */
  async run(mode, work) {
    try {
      return await this.attempt(mode, work);
    } catch (err) {
      if (err instanceof AppError || err?.name === 'QuotaExceededError') throw err;
      console.warn('Storage failed, reconnecting', err);
      try { this.db?.close(); } catch { /* already closed */ }
      this.db = null;
      return this.attempt(mode, work);
    }
  }

  async attempt(mode, work) {
    if (!this.db) this.use(await openDB());
    const tx = this.db.transaction(STORES, mode);
    return new Promise((res, rej) => {
      let result;
      let failure = null;
      const fail = (err) => { failure = err; try { tx.abort(); } catch { rej(err); } };
      tx.oncomplete = () => res(result);
      tx.onabort = () => rej(failure || tx.error || new Error('Transaction aborted'));
      // An exception must abort, or the steps before it would still be saved.
      try { result = work(tx, fail); } catch (err) { fail(err); }
    });
  }

  readAll() {
    return this.run('readonly', (tx) => {
      const out = {};
      for (const name of STORES) {
        const r = tx.objectStore(name).getAll();
        r.onsuccess = () => { out[name] = r.result; };
      }
      return out;
    });
  }

  batch({ require = [], put = {}, remove = {}, removeEntriesOf }) {
    return this.run('readwrite', (tx, fail) => {
      const write = () => {
        for (const [name, rows] of Object.entries(put)) for (const v of rows) tx.objectStore(name).put(v);
        for (const [name, keys] of Object.entries(remove)) for (const k of keys) tx.objectStore(name).delete(k);
        if (removeEntriesOf !== undefined) {
          const r = tx.objectStore('entries').index('activityId').openCursor(IDBKeyRange.only(removeEntriesOf));
          r.onsuccess = () => { if (r.result) { r.result.delete(); r.result.continue(); } };
        }
      };
      let waiting = require.length;
      if (!waiting) { write(); return; }
      for (const [name, key] of require) {
        const r = tx.objectStore(name).count(key);
        r.onsuccess = () => {
          if (!r.result) { fail(gone()); return; }
          if (--waiting) return;
          try { write(); } catch (err) { fail(err); }
        };
      }
    });
  }

  replaceAll(data) {
    return this.run('readwrite', (tx) => {
      for (const name of STORES) {
        const s = tx.objectStore(name);
        s.clear();
        for (const v of data[name] || []) s.put(v);
      }
    });
  }
}

export class KVAdapter {
  constructor(storage) {
    this.storage = storage;
    this.kind = storage ? 'localstorage' : 'memory';
    this.data = {};
    const rows = readKV(storage);
    for (const name of STORES) this.data[name] = new Map(rows[name].map((r) => [r[KEY[name]], r]));
  }

  async readAll() {
    return Object.fromEntries(STORES.map((n) => [n, [...this.data[n].values()].map((v) => structuredClone(v))]));
  }

  /** Save `next` first, and only then use it. Puts the old text back if saving fails. */
  commit(next) {
    if (this.storage) {
      const names = STORES.filter((n) => next[n] !== this.data[n]);
      const old = names.map((n) => this.storage.getItem(`${DB_NAME}:${n}`));
      try {
        for (const n of names) this.storage.setItem(`${DB_NAME}:${n}`, JSON.stringify([...next[n].values()]));
      } catch (err) {
        names.forEach((n, i) => {
          if (old[i] === null) this.storage.removeItem(`${DB_NAME}:${n}`);
          else this.storage.setItem(`${DB_NAME}:${n}`, old[i]);
        });
        throw err;
      }
    }
    this.data = next;
  }

  async batch({ require = [], put = {}, remove = {}, removeEntriesOf }) {
    for (const [name, key] of require) if (!this.data[name].has(key)) throw gone();
    const next = { ...this.data };
    const edit = (name) => { if (next[name] === this.data[name]) next[name] = new Map(this.data[name]); return next[name]; };
    for (const [name, rows] of Object.entries(put)) for (const v of rows) edit(name).set(v[KEY[name]], structuredClone(v));
    for (const [name, keys] of Object.entries(remove)) for (const k of keys) edit(name).delete(k);
    if (removeEntriesOf !== undefined) {
      for (const [k, e] of this.data.entries) if (e.activityId === removeEntriesOf) edit('entries').delete(k);
    }
    this.commit(next);
  }

  async replaceAll(data) {
    this.commit(Object.fromEntries(STORES.map((n) => [n, new Map((data[n] || []).map((r) => [r[KEY[n]], structuredClone(r)]))])));
  }
}

function readKV(storage) {
  const out = {};
  for (const name of STORES) {
    let rows = [];
    try { rows = JSON.parse(storage?.getItem(`${DB_NAME}:${name}`) || '[]'); } catch { /* unreadable */ }
    out[name] = Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object') : [];
  }
  return out;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export async function openStorage() {
  let ls = null;
  try {
    ls = globalThis.localStorage;
    ls.setItem(`${DB_NAME}:probe`, '1');
    ls.removeItem(`${DB_NAME}:probe`);
  } catch { ls = null; }

  if (!globalThis.indexedDB) return new KVAdapter(ls);

  let db;
  try {
    db = await IDBAdapter.open();
  } catch (err) {
    console.warn('Storage did not open, trying again', err);
    await wait(500);
    try { db = await IDBAdapter.open(); } catch (e) {
      console.error(e);
      throw new AppError('Couldn’t open your data.', 'OPEN');
    }
  }
  // Versions before 0.4.0 saved to localStorage when IndexedDB did not open.
  // Hand those records to the store so it can merge them back in.
  if (ls) {
    const stray = readKV(ls);
    if (stray.entries.length) {
      db.stray = stray;
      db.clearStray = () => { for (const n of STORES) ls.removeItem(`${DB_NAME}:${n}`); db.stray = null; };
    }
  }
  return db;
}

export function memoryStorage() {
  return new KVAdapter(null);
}
