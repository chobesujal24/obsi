/* IndexedDB key-value store for the app's heavier state (chats, binary office
   files, uploaded images). Keeps localStorage small and quota-safe. */

const DB = "obsidian_db";
const STORE = "kv";

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); res(req.result); };
    t.onerror = () => { db.close(); rej(t.error || req.error); };
    t.onabort = () => { db.close(); rej(t.error || new Error("IndexedDB transaction aborted")); };
  });
}

export async function idbGet<T>(key: string): Promise<T | null> {
  try {
    const v = await tx<T | undefined>("readonly", (s) => s.get(key));
    return v === undefined ? null : v;
  } catch { return null; }
}
const pending = new Map<string, Promise<void>>();
export function idbPut(key: string, value: unknown): Promise<void> {
  // Serialize writes to the same key: a slow previous transaction must not
  // overwrite a newer chat state that completed first.
  const previous = pending.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(() => tx("readwrite", (s) => s.put(value, key)).then(() => {}));
  pending.set(key, next);
  void next.finally(() => { if (pending.get(key) === next) pending.delete(key); }).catch(() => {});
  return next;
}
export async function idbDelete(key: string): Promise<void> {
  try { await tx("readwrite", (s) => s.delete(key)); } catch { /* */ }
}
