// IndexedDB の最小ラッパ。Web版の Row 型をそのままローカルスキーマに使う。
const DB_NAME = "novellm-webui";
const DB_VERSION = 2;
export const STORES = [
  "works", "units", "docs", "revisions", "layouts", "meta",
  "characters", "terms", "timeline", "expressions", "expressionUsage",
  "settingsDocs", "rubyPresets", "chatHistory", "dialogueSessions",
] as const;
export type StoreName = (typeof STORES)[number];

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of STORES) {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function tx<T>(store: StoreName, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = run(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        t.onerror = () => reject(t.error);
      }),
  );
}

export const dbGet = <T>(store: StoreName, id: string): Promise<T | undefined> =>
  tx<T | undefined>(store, "readonly", (s) => s.get(id) as IDBRequest<T | undefined>);
export const dbAll = <T>(store: StoreName): Promise<T[]> =>
  tx<T[]>(store, "readonly", (s) => s.getAll() as IDBRequest<T[]>);
export const dbPut = <T extends { id: string }>(store: StoreName, value: T): Promise<void> =>
  tx(store, "readwrite", (s) => s.put(value)).then(() => undefined);
export const dbDelete = (store: StoreName, id: string): Promise<void> =>
  tx(store, "readwrite", (s) => s.delete(id)).then(() => undefined);

export async function dbDeleteWhere<T extends { id: string }>(
  store: StoreName,
  pred: (row: T) => boolean,
): Promise<void> {
  const rows = await dbAll<T>(store);
  for (const row of rows) if (pred(row)) await dbDelete(store, row.id);
}
