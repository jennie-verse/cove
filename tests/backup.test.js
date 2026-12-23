import test from 'node:test';
import assert from 'node:assert/strict';
import { validateBackup, mergeLink } from '../src/backup.js';

test('backup from a different app is rejected', () => {
  assert.throws(() => validateBackup({ app: 'tide', schema: 2, items: [], folders: [] }));
});

test('backup with an unsupported schema is rejected', () => {
  assert.throws(() => validateBackup({ app: 'cove', schema: 99, items: [], folders: [] }));
});

test('malformed backup (missing arrays) is rejected', () => {
  assert.throws(() => validateBackup({ app: 'cove', schema: 2 }));
  assert.throws(() => validateBackup(null));
});

test('a pre-fix schema-2 cove backup still validates', () => {
  const data = validateBackup({
    app: 'cove',
    schema: 2,
    exportedAt: '2026-08-27T21:00:00-05:00',
    folders: [{ id: 'f_1', name: 'Study', order: 0, createdAt: 1 }],
    items: [
      {
        id: 'c_1',
        url: 'https://example.com/a',
        urlKey: 'https://example.com/a',
        title: 'A',
        host: 'example.com',
        state: 'inbox',
        folderId: 'f_1',
        tags: [],
        note: '',
        pinned: false,
        addedAt: 1,
        openedAt: null,
        doneAt: null,
        source: 'manual',
      },
    ],
    annotations: [],
    settings: { fontStep: 4, sort: 'added-desc', retention: 'off' },
  });
  assert.equal(data.items.length, 1);
});

// A schema-1 (stage 1, before articles/annotations existed) backup must
// still be accepted — schema is only ever widened, never required.
test('a schema-1 (stage 1) backup still validates', () => {
  const data = validateBackup({ app: 'cove', schema: 1, items: [], folders: [] });
  assert.equal(data.schema, 1);
});

test('malformed records are rejected before restore can replace local data', () => {
  const base = { app: 'cove', schema: 3, folders: [], items: [], annotations: [] };
  for (const item of [null, {}, { id: 'c1', url: 'javascript:alert(1)' },
    { id: 'c1', url: 'https://example.com', tags: 'broken' },
    { id: 'c1', url: 'https://example.com', state: 'missing' }]) {
    assert.throws(() => validateBackup({ ...base, items: [item] }));
  }
  assert.throws(() => validateBackup({ ...base, folders: [{ id: 'f1' }] }));
  const item = { id: 'c1', url: 'https://example.com', tags: [] };
  assert.throws(() => validateBackup({ ...base, items: [item, item] }));
});

test('a highlight without its link does not block the whole restore', () => {
  const data = { app: 'cove', schema: 3, folders: [], items: [], annotations: [{ id: 'a1', itemId: 'missing' }] };
  assert.equal(validateBackup(data).annotations.length, 1);
});

test('merge restore keeps the newer link and loses nothing from the other one', () => {
  const link = (o) => ({ id: 'c1', url: 'https://example.com/a', urlKey: 'https://example.com/a', host: 'example.com',
    title: 'A', state: 'inbox', folderId: null, tags: [], note: '', pinned: false, addedAt: 1, updatedAt: 100, hasArticle: true, ...o });
  const local = link({ state: 'done', doneAt: 500, title: 'Edited', tags: ['new'], note: 'mine', updatedAt: 500 });
  const old = mergeLink(local, link({ id: 'x', tags: ['old'], note: 'backup' }), 'f1');
  assert.equal(old.id, 'c1');
  assert.equal(old.state, 'done');
  assert.equal(old.title, 'Edited');
  assert.deepEqual(old.tags, ['new', 'old']);
  assert.equal(old.note, 'mine\n\nbackup');
  assert.equal(old.folderId, 'f1');
  assert.ok(old.updatedAt > 500);
  // Restoring the same backup twice changes nothing more.
  assert.deepEqual(mergeLink(old, link({ id: 'x', tags: ['old'], note: 'backup' }), 'f1'), old);
  const newer = mergeLink(local, link({ state: 'reading', title: 'Later', updatedAt: 900 }), null);
  assert.equal(newer.state, 'reading');
  assert.equal(newer.title, 'Later');
  assert.equal(newer.note, 'mine');
  assert.equal(newer.hasArticle, true);
});
