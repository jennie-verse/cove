/* cove — backup.js
   JSON backup export/import (schema-checked), merge vs replace restore.
*/

import * as store from './store.js';
import { normalizeUrlKey, normalizeTags, hostFromUrl } from './url.js';
import { download, localDay } from './ui.js';
import { annotationTime, deletionMarks, itemTime, unmarkDeleted, unmarkFoldersDeleted } from './sync.js';
import { exportSessionLedger, replaceSessionLedger, validateSessionLedger } from './journal.js';
export async function buildBackup() {
  const [folders, items, annotations] = await Promise.all([
    store.all('folders'),
    store.all('items'),
    store.all('annotations'),
  ]);
  const itemIds = new Set(items.map((i) => i.id));
  return {
    app: 'cove',
    schema: 3,
    exportedAt: new Date().toISOString(),
    folders,
    items,
    // Older versions refuse a backup with a highlight that has no link.
    annotations: annotations.filter((a) => itemIds.has(a.itemId)),
    journalSessions: exportSessionLedger(),
    settings: {
      fontStep: Number(localStorage.getItem('cove.fontStep') || 4),
      sort: localStorage.getItem('cove.sort') || 'added-desc',
      retention: localStorage.getItem('cove.retention') || 'off',
    },
  };
}
export async function exportBackup() {
  download(
    `cove-backup-${localDay()}.json`,
    JSON.stringify(await buildBackup(), null, 2),
    'application/json',
  );
}
export function validateBackup(data) {
  if (
    !data ||
    data.app !== 'cove' ||
    ![1, 2, 3].includes(Number(data.schema)) ||
    !Array.isArray(data.items) ||
    !Array.isArray(data.folders)
  )
    throw new Error('This is not a supported Cove backup.');
  for (const name of ['folders', 'items', 'annotations']) {
    const rows = data[name] ?? (name === 'annotations' ? [] : null);
    if (!Array.isArray(rows)) throw new Error(`Invalid ${name} in this backup.`);
    const seen = new Set();
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)
          || typeof row.id !== 'string' || !row.id || seen.has(row.id))
        throw new Error(`Missing or duplicate id in ${name}.`);
      seen.add(row.id);
      if (name === 'folders' && (typeof row.name !== 'string' || !row.name.trim()))
        throw new Error('A folder has no name.');
      if (name === 'items') {
        if (!normalizeUrlKey(row.url)) throw new Error('A link has an invalid URL.');
        if (row.tags !== undefined && !Array.isArray(row.tags)) throw new Error('A link has invalid tags.');
        if (row.state !== undefined && !['inbox', 'reading', 'done'].includes(row.state))
          throw new Error('A link has an invalid reading status.');
        for (const key of ['title', 'note']) {
          if (row[key] !== undefined && typeof row[key] !== 'string') throw new Error(`A link has invalid ${key}.`);
        }
      }
    }
  }
  if (data.journalSessions !== undefined) validateSessionLedger(data.journalSessions);
  return data;
}
const mergeNotes = (a = '', b = '') => (a.includes(b) ? a : b.includes(a) ? b : `${a}\n\n${b}`);
/** One link of the backup and the same link on this device: the version that
    was changed last wins, and nothing that only the other one has is lost. */
export function mergeLink(existing, raw, folderId) {
  const backup = { ...raw, folderId, tags: normalizeTags(raw.tags || []) };
  const newer = itemTime(raw) > itemTime(existing);
  const [winner, other] = newer ? [backup, existing] : [existing, backup];
  const next = {
    ...other,
    ...winner,
    id: existing.id,
    urlKey: existing.urlKey,
    host: hostFromUrl(winner.url || existing.url),
    title: winner.title || other.title || '',
    state: winner.state || other.state || 'inbox',
    addedAt: Number(existing.addedAt) || Number(raw.addedAt) || Date.now(),
    folderId: winner.folderId || other.folderId || null,
    tags: normalizeTags([...(winner.tags || []), ...(other.tags || [])]),
    note: mergeNotes(existing.note, raw.note),
    hasArticle: Boolean(existing.hasArticle),
    updatedAt: existing.updatedAt,
  };
  const content = (row) => JSON.stringify(Object.entries(row).sort(([a], [b]) => (a < b ? -1 : 1)));
  if (content(next) !== content(existing)) next.updatedAt = Math.max(Date.now(), itemTime(existing) + 1);
  return next;
}
/** @returns {{count: number, skipped: number}} skipped = highlights without a link */
export async function restoreBackup(file, mode = 'merge') {
  if (!['merge', 'replace'].includes(mode)) throw new Error('Unsupported restore mode.');
  const data = validateBackup(JSON.parse(await file.text()));
  const replace = mode === 'replace';
  const [existingFolders, existingItems, existingAnnotations] = replace ? [[], [], []]
    : await Promise.all(['folders', 'items', 'annotations'].map((name) => store.all(name)));
  const folders = [...existingFolders], items = [...existingItems], annotations = [...existingAnnotations];
  const folderMap = new Map();
  // Restored rows must be later than any deletion, also one that was stamped
  // ahead of this clock, so that sync does not remove them again.
  const marks = deletionMarks(), now = Date.now();
  const after = (time = 0) => Math.max(now, time + 1);
  for (const f of data.folders) {
    const match = folders.find(
      (e) => e.name.toLocaleLowerCase() === String(f.name).toLocaleLowerCase(),
    );
    const next = match || { ...f, id: folders.some((e) => e.id === f.id) ? store.makeId('f') : f.id, updatedAt: after(marks.folders.get(f.id)) };
    if (!match) folders.push(next);
    folderMap.set(f.id, next.id);
  }
  const itemMap = new Map();
  for (const raw of data.items) {
    const key = normalizeUrlKey(raw.url),
      existing = items.find((item) => item.urlKey === key),
      folderId = folderMap.get(raw.folderId) || null;
    const next = existing ? mergeLink(existing, raw, folderId) : {
      ...raw,
      id: items.some((item) => item.id === raw.id) ? store.makeId('c') : raw.id,
      urlKey: key,
      host: hostFromUrl(raw.url),
      title: raw.title || '',
      state: raw.state || 'inbox',
      addedAt: Number(raw.addedAt) || Date.now(),
      folderId,
      tags: normalizeTags(raw.tags || []),
      note: raw.note || '',
      hasArticle: false,
      updatedAt: after(marks.items.get(key)),
    };
    if (existing) items[items.indexOf(existing)] = next;
    else items.push(next);
    itemMap.set(raw.id, next.id);
  }
  const liveIds = new Set(items.map((item) => item.id));
  let skipped = 0;
  for (const saved of data.annotations || []) {
    const itemId = itemMap.get(saved.itemId);
    if (!itemId) { skipped += 1; continue; }
    // Replace also brings back a highlight that was deleted after the backup.
    const a = replace && !saved.deletedAt ? { ...saved, updatedAt: now } : saved;
    const index = annotations.findIndex((row) => row.id === a.id), previous = annotations[index];
    if (!previous) annotations.push({ ...a, itemId });
    else if (previous.itemId === itemId || !liveIds.has(previous.itemId))
      annotations[index] = annotationTime(a) > annotationTime(previous) ? { ...a, itemId } : { ...previous, itemId };
    else annotations.push({ ...a, id: store.makeId('a'), itemId });
  }
  await store.commitBackup({ folders, items, annotations }, replace);
  unmarkDeleted(...items.map((item) => item.urlKey));
  unmarkFoldersDeleted(...folders.map((folder) => folder.id));
  if (data.journalSessions !== undefined) replaceSessionLedger(data.journalSessions, { merge: mode !== 'replace' });
  return { count: data.items.length, skipped };
}
