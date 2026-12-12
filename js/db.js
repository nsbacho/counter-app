// Storage adapter. IndexedDB on the phone; falls back to localStorage,
// then to memory only, if IndexedDB is not available.
// Every adapter has the same async interface so it can later be
// swapped for, or wrapped by, a sync layer.

const DB_NAME = 'rep-counter';
const DB_VERSION = 1;
export const STORES = ['activities', 'entries', 'meta'];
const KEY = { activities: 'id', entries: 'id', meta: 'key' };

function req(r) {
  return new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

function txDone(tx) {
  return new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error || new Error('Transaction aborted'));
  });
}

class IDBAdapter {
  constructor(db) { this.db = db; this.kind = 'indexeddb'; }
  static async open() {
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
    return new IDBAdapter(await req(r));
  }
  getAll(store) {
    return req(this.db.transaction(store).objectStore(store).getAll());
  }
  async put(store, ...values) {
    const tx = this.db.transaction(store, 'readwrite');
    const s = tx.objectStore(store);
    for (const v of values) s.put(v);
    return txDone(tx);
  }
  async delete(store, ...keys) {
    const tx = this.db.transaction(store, 'readwrite');
    const s = tx.objectStore(store);
    for (const k of keys) s.delete(k);
    return txDone(tx);
  }
  /** Replace the contents of every store in one transaction (used by restore). */
  async replaceAll(data) {
    const tx = this.db.transaction(STORES, 'readwrite');
    for (const name of STORES) {
      const s = tx.objectStore(name);
      s.clear();
      for (const v of data[name] || []) s.put(v);
    }
    return txDone(tx);
  }
}

class KVAdapter {
  constructor(storage) {
    this.storage = storage;
    this.kind = storage ? 'localstorage' : 'memory';
    this.data = {};
    for (const name of STORES) {
      let rows = [];
      try { rows = JSON.parse(storage?.getItem(`${DB_NAME}:${name}`) || '[]'); } catch { rows = []; }
      this.data[name] = new Map(rows.map((r) => [r[KEY[name]], r]));
    }
  }
  save(name) {
    if (this.storage) this.storage.setItem(`${DB_NAME}:${name}`, JSON.stringify([...this.data[name].values()]));
  }
  async getAll(store) { return [...this.data[store].values()].map((v) => structuredClone(v)); }
  async put(store, ...values) {
    for (const v of values) this.data[store].set(v[KEY[store]], structuredClone(v));
    this.save(store);
  }
  async delete(store, ...keys) {
    for (const k of keys) this.data[store].delete(k);
    this.save(store);
  }
  async replaceAll(data) {
    for (const name of STORES) {
      this.data[name] = new Map((data[name] || []).map((r) => [r[KEY[name]], structuredClone(r)]));
      this.save(name);
    }
  }
}

export async function openStorage() {
  try {
    if (globalThis.indexedDB) return await IDBAdapter.open();
  } catch (err) {
    console.warn('IndexedDB unavailable, falling back', err);
  }
  try {
    const ls = globalThis.localStorage;
    ls.setItem(`${DB_NAME}:probe`, '1');
    ls.removeItem(`${DB_NAME}:probe`);
    return new KVAdapter(ls);
  } catch {
    return new KVAdapter(null);
  }
}

export function memoryStorage() {
  return new KVAdapter(null);
}
