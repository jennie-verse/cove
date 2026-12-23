import test from 'node:test';
import assert from 'node:assert/strict';

// Just enough IndexedDB for store.all() and store.commitBackup().
const data = { items: new Map(), folders: new Map(), articles: new Map(), annotations: new Map() };
globalThis.indexedDB = {
  open() {
    const req = {};
    req.result = {
      transaction() {
        const t = { abort() {} };
        t.objectStore = (name) => ({
          getAll() { const r = { result: [...data[name].values()] }; queueMicrotask(() => r.onsuccess()); return r; },
          clear() { data[name].clear(); },
          put(row) { data[name].set(row.id, row); },
        });
        setTimeout(() => t.oncomplete());
        return t;
      },
    };
    queueMicrotask(() => req.onsuccess());
    return req;
  },
};
const saved = new Map();
globalThis.localStorage = {
  getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: (k) => saved.delete(k),
};
const { restoreBackup } = await import('../src/backup.js');
const sync = await import('../src/sync.js');

const rows = () => Object.fromEntries(['items', 'folders', 'annotations'].map((n) => [n, [...data[n].values()]]));
const link = { id: 'c1', url: 'https://e.com/a', urlKey: 'https://e.com/a', title: 'A', state: 'inbox', tags: [], addedAt: 1, updatedAt: 1 };
const file = (o) => new File([JSON.stringify({ app: 'cove', schema: 3, folders: [], items: [link], annotations: [], ...o })], 'b.json');

test('a replace restore survives the next sync, also for rows deleted with a time ahead of this clock', async () => {
  const ahead = Date.now() + 3600000;
  const folder = { id: 'f1', name: 'F', order: 0, createdAt: 1 };
  sync.markDeletedMany([{ ...link, updatedAt: ahead }]);
  sync.markFoldersDeleted([{ ...folder, updatedAt: ahead }]);
  // This device's earlier upload still carries the deletion marks.
  const uploaded = sync.buildSnapshot({ items: [], folders: [], annotations: [] },
    JSON.parse(saved.get('cove.deletedItems.v1')), JSON.parse(saved.get('cove.deletedFolders.v1')));
  await restoreBackup(file({ folders: [folder] }), 'replace');
  const merged = sync.mergeSnapshots(rows(), [{ own: true, data: uploaded }]);
  assert.deepEqual([merged.deleteItems, merged.deleteFolders], [[], []]);
});

test('a replace restore brings back a highlight that was deleted after the backup', async () => {
  const note = { id: 'a1', itemId: 'c1', quote: 'q', createdAt: 5, updatedAt: 5, deletedAt: null };
  const gone = { ...note, id: 'a2', updatedAt: 6, deletedAt: 6 };
  const time = Date.now() - 1000;
  const uploaded = sync.buildSnapshot({ items: [link], folders: [], annotations: [{ ...note, updatedAt: time, deletedAt: time }] });
  await restoreBackup(file({ annotations: [note, gone] }), 'replace');
  const merged = sync.mergeSnapshots(rows(), [{ own: true, data: uploaded }]);
  assert.deepEqual(merged.annotations, []);
  assert.equal(data.annotations.get('a1').deletedAt, null);
  assert.equal(data.annotations.get('a2').deletedAt, 6);
});
