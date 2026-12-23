import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeSnapshots, buildSnapshot } from '../src/sync.js';

const link = (n, o = {}) => ({ id: `c${n}`, url: `https://e.com/${n}`, urlKey: `https://e.com/${n}`, title: `T${n}`, host: 'e.com',
  state: 'inbox', folderId: null, tags: [], note: '', pinned: false, addedAt: 100, updatedAt: 100, openedAt: null, readProgress: 0, hasArticle: false, ...o });
const file = (o, own = false) => ({ own, data: { app: 'cove', schema: 1, updatedAt: '2026-12-01T00:00:00Z', folders: [], items: [], annotations: [], deletions: [], ...o } });
const local = (o = {}) => ({ items: [], folders: [], annotations: [], ...o });
/** Local rows after the merge result is written. */
function after(before, files, marks) {
  const r = mergeSnapshots(before, files, marks);
  const apply = (rows, changed, gone) => [...new Map([...rows.filter((x) => !gone.includes(x.id)), ...changed].map((x) => [x.id, x])).values()];
  return { r, items: apply(before.items, r.items, r.deleteItems), folders: apply(before.folders, r.folders, r.deleteFolders), annotations: apply(before.annotations, r.annotations, []) };
}

test('a deletion wins over older versions only, whatever the file order', () => {
  const gone = file({ deletions: [{ urlKey: 'https://e.com/1', deletedAt: 200 }] });
  const stale = file({ items: [link(1)] });
  for (const files of [[gone, stale], [stale, gone]]) {
    assert.equal(after(local({ items: [link(1)] }), files).items.length, 0);
    assert.equal(after(local(), files).items.length, 0);
    assert.equal(after(local({ items: [link(1, { addedAt: 300, updatedAt: 300 })] }), files).items.length, 1);
  }
  const again = file({ items: [link(1, { id: 'c9', addedAt: 300, updatedAt: 300 })] });
  const own = { deletions: [{ urlKey: 'https://e.com/1', deletedAt: 200 }] };
  const merged = after(local(), [again], own);
  assert.equal(merged.items.length, 1);
  assert.deepEqual(merged.r.revivedItems, ['https://e.com/1'], 'an old device would obey the stale mark');
});

test('a deletion mark without a time never removes a link', () => {
  const files = [file({ deletions: [{ urlKey: 'https://e.com/1' }] })];
  assert.equal(after(local({ items: [link(1)] }), files).items.length, 1);
});

test('tags follow the newer side and are joined only for equal times', () => {
  const run = (a, b) => after(local({ items: [link(1, a)] }), [file({ items: [link(1, b)] })]).items[0].tags;
  assert.deepEqual(run({ tags: ['a'], updatedAt: 300 }, { tags: ['a', 'removed'] }), ['a']);
  assert.deepEqual(run({ tags: ['a', 'removed'] }, { tags: ['a'], updatedAt: 300 }), ['a']);
  assert.deepEqual(run({ tags: ['a'] }, { tags: ['b'] }), ['a', 'b']);
});

test('reading further on one device does not undo an edit made on another', () => {
  const [item] = after(local({ items: [link(1, { openedAt: 900, readProgress: 0.8 })] }),
    [file({ items: [link(1, { state: 'done', updatedAt: 500 })] })]).items;
  assert.equal(item.state, 'done');
  assert.equal(item.readProgress, 0.8);
});

test('folders: the last change wins, a deletion stays, rows without updatedAt still sync', () => {
  const old = { id: 'f1', name: 'Old', order: 0, createdAt: 10 };
  const renamed = { ...old, name: 'New', updatedAt: 50 };
  assert.equal(after(local({ folders: [renamed] }), [file({ folders: [old] })]).folders[0].name, 'New');
  assert.equal(after(local({ folders: [old] }), [file({ folders: [renamed] })]).folders[0].name, 'New');
  // A rename by an older version carries no time.
  const byOld = { ...old, name: 'By old version' };
  assert.equal(after(local({ folders: [old] }), [file({ folders: [byOld] })]).folders[0].name, 'By old version');
  assert.equal(after(local({ folders: [byOld] }), [file({ folders: [old] }, true)]).folders[0].name, 'By old version', 'own earlier upload');
  // An older device keeps uploading a folder that was deleted elsewhere.
  const marks = { folderDeletions: [{ id: 'f1', deletedAt: 60 }] };
  const merged = after(local({ items: [link(1, { folderId: 'f1' })] }), [file({ folders: [renamed] })], marks);
  assert.equal(merged.folders.length, 0);
  assert.equal(merged.items[0].folderId, null);
  assert.equal(after(local({ folders: [renamed] }), [file({ folderDeletions: marks.folderDeletions })]).folders.length, 0);
});

test('highlights follow the address of their link, not the id of the other device', () => {
  const note = { id: 'a1', itemId: 'remote', quote: 'q', createdAt: 1, updatedAt: 1, deletedAt: null };
  const files = [file({ items: [link(1, { id: 'remote' })], annotations: [note, { ...note, id: 'a2', itemId: 'unknown' }] })];
  const merged = after(local({ items: [link(1)] }), files);
  assert.deepEqual(merged.annotations.map((a) => [a.id, a.itemId]), [['a1', 'c1']]);
  // Highlights that an earlier version stored under the remote id are repaired.
  assert.equal(after(local({ items: [link(1)], annotations: [note] }), files).annotations[0].itemId, 'c1');
  // An older version on the first device still finds its own id in our upload.
  const upload = buildSnapshot({ items: merged.items, folders: [], annotations: merged.annotations });
  assert.equal(upload.annotations[0].itemId, 'remote');
  assert.equal(upload.annotations[0].urlKey, 'https://e.com/1');
  // Merging that upload changes nothing.
  assert.equal(mergeSnapshots(merged, [file(upload, true)]).annotations.length, 0);
});

test('a merge that brings nothing new writes nothing', () => {
  const rows = local({ items: [link(1, { tags: ['a'] })], folders: [{ id: 'f1', name: 'F', order: 0, createdAt: 1 }] });
  const r = mergeSnapshots(rows, [file(buildSnapshot(rows), true)]);
  assert.deepEqual([r.items, r.folders, r.annotations, r.deleteItems, r.deleteFolders], [[], [], [], [], []]);
});
