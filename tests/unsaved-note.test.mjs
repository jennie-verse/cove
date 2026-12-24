import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Just enough IndexedDB for store.get() and store.patchItem().
const items = new Map();
globalThis.indexedDB = {
  open() {
    const answer = (result) => { const r = { result }; queueMicrotask(() => r.onsuccess()); return r; };
    const db = {
      transaction() {
        const t = { abort() {}, objectStore: () => ({
          get: (id) => answer(items.get(id)),
          put: (row) => { items.set(row.id, row); return answer(row.id); },
        }) };
        setTimeout(() => t.oncomplete());
        return t;
      },
    };
    return answer(db);
  },
};
const saved = new Map();
globalThis.localStorage = {
  getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: (k) => saved.delete(k),
};
const { keepNote, dropNote, restoreNote } = await import('../src/item.js');

test('a note cut off by a reload is stored at the next start', async () => {
  items.set('c1', { id: 'c1', note: 'old', tags: ['t'], updatedAt: 5 });
  keepNote('c1', 'typed just before the reload');
  await restoreNote();
  assert.equal(items.get('c1').note, 'typed just before the reload');
  assert.deepEqual(items.get('c1').tags, ['t']);
  assert.ok(items.get('c1').updatedAt > 5);
  assert.equal(saved.size, 0);
});

test('a kept note never undoes a later change or a deletion', async () => {
  keepNote('c1', 'older text');
  items.set('c1', { id: 'c1', note: 'newer', updatedAt: Date.now() + 1000 });
  await restoreNote();
  assert.equal(items.get('c1').note, 'newer');
  items.clear();
  keepNote('c1', 'text of a deleted link');
  await restoreNote();
  assert.equal(items.size, 0);
  assert.equal(saved.size, 0);
});

test('a finished save forgets its own text, not what was typed meanwhile', () => {
  keepNote('c1', 'ab');
  dropNote('a');
  assert.equal(saved.size, 1);
  dropNote('ab');
  assert.equal(saved.size, 0);
});

test('the note field keeps every change at once and start-up restores it', () => {
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.match(app, /note\.addEventListener\('input'[\s\S]*?keepNote\(item\.id, note\.value/);
  assert.ok(app.indexOf('await restoreNote()') > app.indexOf('await store.openDB()'));
  assert.ok(app.indexOf('await restoreNote()') < app.indexOf('await render();\n  if (send)'));
});
