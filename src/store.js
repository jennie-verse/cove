/* cove — store.js
   IndexedDB open/read/write helpers for the `cove` database (items, folders, articles, annotations stores).
*/

const DB_NAME = 'cove',
  DB_VERSION = 3;
let dbPromise;
export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onerror = () => reject(req.error);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('items')) {
        const s = db.createObjectStore('items', { keyPath: 'id' });
        s.createIndex('state', 'state');
        s.createIndex('addedAt', 'addedAt');
        s.createIndex('urlKey', 'urlKey', { unique: true });
        s.createIndex('folderId', 'folderId');
        s.createIndex('tags', 'tags', { multiEntry: true });
      }
      if (!db.objectStoreNames.contains('folders'))
        db.createObjectStore('folders', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('articles'))
        db.createObjectStore('articles', { keyPath: 'itemId' });
      if (!db.objectStoreNames.contains('annotations')) {
        const s = db.createObjectStore('annotations', { keyPath: 'id' });
        s.createIndex('itemId', 'itemId');
        s.createIndex('createdAt', 'createdAt');
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = undefined; };
      db.onclose = () => { dbPromise = undefined; };
      resolve(db);
    };
  }).catch(error => { dbPromise = undefined; throw error; });
  return dbPromise;
}
function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function tx(storeNames, mode, work) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(storeNames, mode);
    let value;
    t.oncomplete = () => Promise.resolve(value).then(resolve, reject);
    t.onerror = () => reject(t.error || new Error('Database transaction failed'));
    t.onabort = () => reject(t.error || new Error('Database transaction aborted'));
    try {
      value = work(t);
      // Observe request rejection immediately, before the abort event, so a
      // handled duplicate/quota failure cannot become an unhandled rejection.
      // The rest of the transaction is rolled back with it.
      Promise.resolve(value).catch((e) => {
        reject(e);
        try { t.abort(); } catch {}
      });
    } catch (e) {
      try { t.abort(); } catch {}
      reject(e);
    }
  });
}
export const all = (store) =>
  tx([store], 'readonly', (t) => request(t.objectStore(store).getAll()));
export const get = (store, key) =>
  tx([store], 'readonly', (t) => request(t.objectStore(store).get(key)));
export const put = (store, value) =>
  tx([store], 'readwrite', (t) => request(t.objectStore(store).put(value)));
export const remove = (store, key) =>
  tx([store], 'readwrite', (t) => request(t.objectStore(store).delete(key)));
/** Change some fields of one link. The current row is read and written in one
    transaction, so a screen that still holds an older copy of the link cannot
    undo a newer change, and a link that was deleted meanwhile stays deleted.
    `changes` is an object or a function of the current row. `touch: false`
    keeps updatedAt: use it for values that must not win over a real edit made
    on another device (reading position, article storage). */
export async function patchItem(id, changes, { touch = true } = {}) {
  return tx(['items'], 'readwrite', async (t) => {
    const store = t.objectStore('items');
    const row = await request(store.get(id));
    if (!row) return null;
    const next = { ...row, ...(typeof changes === 'function' ? changes(row) : changes), id: row.id };
    if (touch) next.updatedAt = Math.max(Date.now(), (row.updatedAt || 0) + 1);
    await request(store.put(next));
    return next;
  });
}
/** Remove saved article bodies only. The links themselves are never touched
    beyond `hasArticle`, which is a per-device value and not a synced edit. */
export async function releaseArticles(ids) {
  return tx(['items', 'articles'], 'readwrite', async (t) => {
    for (const id of ids) {
      t.objectStore('articles').delete(id);
      const row = await request(t.objectStore('items').get(id));
      if (row) t.objectStore('items').put({ ...row, hasArticle: false });
    }
  });
}
/** Run a sync merge in one transaction: `merge` gets the current rows and
    returns what to delete and write. Nothing the user does meanwhile can fall
    between the read and the write, and a failure rolls everything back. */
export async function applyMerge(merge) {
  return tx(['items', 'folders', 'articles', 'annotations'], 'readwrite', async (t) => {
    const read = (name) => request(t.objectStore(name).getAll());
    const [items, folders, annotations] = await Promise.all([read('items'), read('folders'), read('annotations')]);
    const result = merge({ items, folders, annotations });
    for (const id of result.deleteItems) {
      t.objectStore('items').delete(id);
      t.objectStore('articles').delete(id);
      annotations.filter((a) => a.itemId === id).forEach((a) => t.objectStore('annotations').delete(a.id));
    }
    result.deleteFolders.forEach((id) => t.objectStore('folders').delete(id));
    for (const name of ['folders', 'items', 'annotations'])
      result[name].forEach((row) => t.objectStore(name).put(row));
    return result;
  });
}
export async function getByUrlKey(urlKey) {
  return tx(['items'], 'readonly', (t) =>
    request(t.objectStore('items').index('urlKey').get(urlKey)),
  );
}
export async function annotationsFor(itemId) {
  return (await all('annotations'))
    .filter((a) => a.itemId === itemId && !a.deletedAt)
    .sort((a, b) => a.createdAt - b.createdAt);
}
export async function deleteItemCascade(id) {
  return tx(['items', 'articles', 'annotations'], 'readwrite', (t) => {
    t.objectStore('items').delete(id);
    t.objectStore('articles').delete(id);
    const idx = t.objectStore('annotations').index('itemId');
    const req = idx.openCursor(IDBKeyRange.only(id));
    req.onsuccess = () => {
      const c = req.result;
      if (c) {
        c.delete();
        c.continue();
      }
    };
  });
}
export async function clearAll() {
  const names = ['items', 'folders', 'articles', 'annotations'];
  return tx(names, 'readwrite', t => names.forEach(name => t.objectStore(name).clear()));
}
/** Commit a fully prepared restore together. If any write fails, IndexedDB
    rolls back both the new records and the replace-mode clears. */
export async function commitBackup({ folders, items, annotations }, replace = false) {
  const db = await openDB();
  const names = ['items', 'folders', 'articles', 'annotations'];
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(names, 'readwrite');
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('Restore cancelled. Local data was kept.'));
    try {
      if (replace) names.forEach((name) => transaction.objectStore(name).clear());
      for (const [name, rows] of Object.entries({ folders, items, annotations })) {
        rows.forEach((row) => transaction.objectStore(name).put(row));
      }
    } catch (error) {
      transaction.abort();
      reject(error);
    }
  });
}
export function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.getRandomValues(new Uint32Array(1))[0].toString(36)}`;
}
