/* cove — sync.js
   Cross-device sync via shared/v2/sync.js against the shared private
   webapp-data repository (same repo Tide and other apps use, cove/ folder
   only). Off by default. Mirrors Tide's Settings sync section: token
   save/clear, device/app context name, a Sync toggle, a manual "Sync now"
   (pullAndMerge → pushNow), and an automatic pullAndMerge on app load.

   Safari and the Home Screen app are separate storage contexts even on the
   same iPhone — each gets its own contextId and its own remote file, merged
   together on read. Article bodies are never uploaded, only metadata.
*/
import * as store from './store.js';
import { normalizeTags } from './url.js';

const SYNC = {
  namespace: 'cove',
  repo: 'webapp-data',
  branch: 'main',
  dirPath: 'cove',
  basePath: 'cove/data.json',
  enabledKey: 'cove.syncEnabled',
  tokenKey: 'cove.syncToken.v1',
  lastSyncKey: 'cove.lastSyncAt',
  tombstonesKey: 'cove.deletedItems.v1',
  folderTombstonesKey: 'cove.deletedFolders.v1',
};

// Kept apart so that a push that works never hides a pull that failed.
let pullError = null,
  pushError = null;
const markSynced = () => {
  if (!pullError && !pushError) write(SYNC.lastSyncKey, String(Date.now()));
};

function read(key) {
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
}
function write(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch { /* ignore */ }
}

export const isEnabled = () => read(SYNC.enabledKey) === '1';
export const getToken = () => read(SYNC.tokenKey);
export const tokenHint = () => (getToken() ? `Saved · ends in ${getToken().slice(-4)}` : 'No token saved');
export const getLastSync = () => Number(read(SYNC.lastSyncKey) || 0);
export const getLastError = () => pullError || pushError;
export const getContext = () => read(`${SYNC.namespace}.syncContextId`);
export const getContextLabel = () => read(`${SYNC.namespace}.syncContextLabel`);

async function shared() {
  return import('../../shared/v2/sync.js');
}

function pagesOwner() {
  const match = /^([a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?)\.github\.io$/i.exec(location.hostname);
  if (match) return match[1];
  const e = new Error('Cannot determine the GitHub account from this deployment. Sync is disabled on custom domains.');
  e.type = 'configuration';
  throw e;
}
function cfg() {
  return { owner: pagesOwner(), repo: SYNC.repo, branch: SYNC.branch, token: getToken() };
}

export function setToken(value) {
  write(SYNC.tokenKey, String(value || '').trim());
}
export function clearToken() {
  write(SYNC.tokenKey, '');
  write(SYNC.enabledKey, '0');
}

/** Sync is on and has everything it needs to run. */
export const isReady = () => Boolean(isEnabled() && getToken() && getContext());

export async function ensureContext(label) {
  const mod = await shared();
  const id = await mod.ensureContextId(SYNC.namespace, () => label || '');
  if (label) mod.setContextLabel(SYNC.namespace, label);
  return id;
}

export async function enable(label) {
  if (!getToken()) throw new Error('Save a token first.');
  const id = await ensureContext(label);
  if (!id) throw new Error('Could not identify this device/app.');
  write(SYNC.enabledKey, '1');
}
export function disable() {
  write(SYNC.enabledKey, '0');
}

function describeError(e) {
  if (!e) return 'Unknown error';
  if (e.type === 'auth') return 'The token is invalid or expired.';
  if (e.type === 'network') return 'A network error stopped the request.';
  if (e.type === 'notfound') return 'The repository was not found. Check the name.';
  if (e.type === 'conflict') return 'A conflict happened and retrying failed.';
  if (e.type === 'configuration') return e.message;
  return e.message || 'Unknown error';
}

function stripArticle(item) {
  const { hasArticle, ...rest } = item;
  return { ...rest, hasArticle: false };
}

/* ── Deletion tombstones ────────────────────────────────────────────────
   Deletion is marked only when the user explicitly deletes here — never
   inferred from an item being absent locally. Tombstones ride along in the
   pushed snapshot so other devices/contexts drop the same item instead of
   resurrecting it on the next merge, and are applied here on pull so a
   deletion recorded elsewhere removes the item locally too. */
function readList(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(value) ? value.filter(Boolean) : [];
  } catch { return []; }
}
function writeList(key, list) {
  try { localStorage.setItem(key, JSON.stringify(list.slice(-2000))); } catch { /* ignore */ }
}
const tombstones = () => readList(SYNC.tombstonesKey);
const folderTombstones = () => readList(SYNC.folderTombstonesKey);
/** When this device deleted the link (0 when it did not). */
export const deletedAt = (urlKey) => Number(tombstones().find((t) => t.urlKey === urlKey)?.deletedAt) || 0;
export function markDeleted(item) {
  markDeletedMany([item]);
}
// Pass whole rows: a deletion must be later than the row's last change even
// when that change came from a device whose clock runs ahead.
export function markDeletedMany(items) {
  const gone = new Map(items.filter((i) => i?.urlKey).map((i) => [i.urlKey, Math.max(Date.now(), itemTime(i) + 1)]));
  if (!gone.size) return;
  const list = tombstones().filter((t) => !gone.has(t.urlKey));
  gone.forEach((time, urlKey) => list.push({ urlKey, deletedAt: time }));
  writeList(SYNC.tombstonesKey, list);
}
export function unmarkDeleted(...urlKeys) {
  const set = new Set(urlKeys);
  const list = tombstones(), kept = list.filter((t) => !set.has(t.urlKey));
  if (kept.length !== list.length) writeList(SYNC.tombstonesKey, kept);
}
export function markFoldersDeleted(folders) {
  const gone = new Map(folders.filter((f) => f?.id).map((f) => [f.id, Math.max(Date.now(), folderTime(f) + 1)]));
  if (!gone.size) return;
  const list = folderTombstones().filter((t) => !gone.has(t.id));
  gone.forEach((time, id) => list.push({ id, deletedAt: time }));
  writeList(SYNC.folderTombstonesKey, list);
}
export function unmarkFoldersDeleted(...ids) {
  const set = new Set(ids);
  const list = folderTombstones(), kept = list.filter((t) => !set.has(t.id));
  if (kept.length !== list.length) writeList(SYNC.folderTombstonesKey, kept);
}

/** The pushed file. Versions up to 2026.11 read the same file: they ignore the
    added fields (folderDeletions, folder.updatedAt, annotation.urlKey). */
export function buildSnapshot({ folders, items, annotations }, deletions = [], folderDeletions = []) {
  const urlKeys = new Map(items.map((i) => [i.id, i.urlKey]));
  return {
    app: 'cove',
    schema: 1,
    updatedAt: new Date().toISOString(),
    folders,
    items: items.map(stripArticle),
    // An older version stores a highlight under the item id it reads here, so a
    // highlight that came from another device goes out with that device's id.
    // urlKey tells newer versions which link it belongs to whatever the id is.
    annotations: annotations
      .filter((a) => urlKeys.has(a.itemId))
      .map(({ syncItemId, ...a }) => ({ ...a, itemId: syncItemId || a.itemId, urlKey: urlKeys.get(a.itemId) })),
    deletions,
    folderDeletions,
  };
}
async function snapshot() {
  const [folders, items, annotations] = await Promise.all(['folders', 'items', 'annotations'].map((n) => store.all(n)));
  return buildSnapshot({ folders, items, annotations }, tombstones(), folderTombstones());
}

/* ── Merge ──────────────────────────────────────────────────────────────
   All device files are merged in one step, so the result does not depend on
   the order of the file names. The newest change wins; a deletion wins only
   over versions that are older than the deletion. */
export const itemTime = (i) => Math.max(Number(i.updatedAt) || 0, Number(i.addedAt) || 0);
// Folders saved by older versions have no updatedAt.
const folderTime = (f) => Math.max(Number(f.updatedAt) || 0, Number(f.createdAt) || 0);
export const annotationTime = (a) => Math.max(Number(a.updatedAt) || 0, Number(a.deletedAt) || 0, Number(a.createdAt) || 0);
const rows = (value) => (Array.isArray(value) ? value.filter((row) => row && typeof row === 'object') : []);
function newestDeletions(lists, key) {
  const map = new Map();
  for (const t of lists.flat()) {
    // A deletion without a time cannot be compared; keeping the data is the safe side.
    if (t[key]) map.set(t[key], Math.max(map.get(t[key]) || 0, Number(t.deletedAt) || 0));
  }
  return map;
}
/** This device's own deletion marks as {items: urlKey -> time, folders: id -> time}. */
export const deletionMarks = () => ({
  items: newestDeletions([tombstones()], 'urlKey'),
  folders: newestDeletions([folderTombstones()], 'id'),
});
function mergeItem(current, incoming) {
  const remoteNewer = itemTime(incoming) > itemTime(current);
  // `id` stays the local key always: the articles store is keyed by it.
  // `hasArticle` stays local too, since a pushed file always says false.
  const merged = remoteNewer ? { ...current, ...incoming } : { ...incoming, ...current };
  merged.id = current.id;
  merged.hasArticle = current.hasArticle;
  merged.addedAt = Number(merged.addedAt) || Number(current.addedAt) || Date.now();
  const own = tagsOf(current), other = tagsOf(incoming);
  if (itemTime(incoming) !== itemTime(current)) merged.tags = remoteNewer ? other : own;
  else merged.tags = other.every((tag) => own.includes(tag)) ? own : normalizeTags([...own, ...other]);
  // The reading position is not an edit, so it follows the later opening.
  if ((Number(incoming.openedAt) || 0) > (Number(current.openedAt) || 0)) {
    merged.openedAt = incoming.openedAt;
    merged.readProgress = incoming.readProgress || 0;
  } else {
    merged.openedAt = current.openedAt ?? null;
    merged.readProgress = current.readProgress || 0;
  }
  return merged;
}
const tagsOf = (item) => (Array.isArray(item.tags) ? item.tags : []);

/**
 * Pure merge of the local rows with every readable device file.
 * @param local {items, folders, annotations}
 * @param files [{own: boolean, data}] — `own` is this device's earlier upload
 * @returns rows to write and ids to delete, plus the deletion marks this device
 *   can forget because the link or folder was added again later
 */
export function mergeSnapshots(local, files, { deletions = [], folderDeletions = [] } = {}) {
  // Later uploads last, so that equal times are settled the same way everywhere.
  const ordered = [...files].sort((a, b) => (Date.parse(a.data.updatedAt) || 0) - (Date.parse(b.data.updatedAt) || 0));
  const deleted = newestDeletions([deletions, ...ordered.map((f) => rows(f.data.deletions))], 'urlKey');
  const deletedFolders = newestDeletions([folderDeletions, ...ordered.map((f) => rows(f.data.folderDeletions))], 'id');
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  /* folders */
  const folders = new Map(local.folders.map((f) => [f.id, f]));
  const remoteFolders = new Map();
  for (const { own, data } of ordered) {
    for (const f of rows(data.folders)) {
      if (typeof f.id !== 'string' || typeof f.name !== 'string') continue;
      const best = remoteFolders.get(f.id);
      if (!best || folderTime(f) >= folderTime(best.row)) remoteFolders.set(f.id, { own, row: f });
    }
  }
  for (const [id, { own, row }] of remoteFolders) {
    const current = folders.get(id);
    // Equal times mean an edit by an older version, which does not record one.
    // This device's own earlier upload never wins that: it is only a stale copy.
    if (!current || folderTime(row) > folderTime(current) || (folderTime(row) === folderTime(current) && !own))
      folders.set(id, row);
  }
  for (const [id, time] of deletedFolders) {
    if (folders.has(id) && time > folderTime(folders.get(id))) folders.delete(id);
  }

  /* links */
  const items = new Map(local.items.map((i) => [i.urlKey, i]));
  const usedIds = new Set(local.items.map((i) => i.id));
  const incoming = ordered.flatMap((f) => rows(f.data.items))
    .filter((i) => typeof i.id === 'string' && i.id && typeof i.urlKey === 'string' && i.urlKey);
  const newest = new Map();
  for (const i of [...local.items, ...incoming]) newest.set(i.urlKey, Math.max(newest.get(i.urlKey) || 0, itemTime(i)));
  const isDeleted = (urlKey, time) => (deleted.get(urlKey) || 0) > time;
  for (const i of incoming) {
    if (isDeleted(i.urlKey, itemTime(i))) continue;
    const current = items.get(i.urlKey);
    if (current) { items.set(i.urlKey, mergeItem(current, i)); continue; }
    const id = usedIds.has(i.id) ? store.makeId('c') : i.id;
    usedIds.add(id);
    items.set(i.urlKey, {
      title: '', host: '', state: 'inbox', note: '', pinned: false, folderId: null,
      ...i, id, tags: tagsOf(i), hasArticle: false,
    });
  }
  for (const urlKey of [...items.keys()]) {
    if (isDeleted(urlKey, newest.get(urlKey) || 0)) items.delete(urlKey);
  }
  for (const [urlKey, i] of items) {
    if (i.folderId && !folders.has(i.folderId) && deletedFolders.has(i.folderId)) items.set(urlKey, { ...i, folderId: null });
  }

  /* highlights and notes: item ids differ between devices, the address does not */
  const liveIds = new Set([...items.values()].map((i) => i.id));
  const keyOfId = new Map();
  for (const i of [...incoming, ...local.items]) keyOfId.set(i.id, i.urlKey);
  const localItemId = (a, fileKeys) => {
    const urlKey = a.urlKey || fileKeys?.get(a.itemId) || (liveIds.has(a.itemId) ? null : keyOfId.get(a.itemId));
    if (urlKey) return items.get(urlKey)?.id || null;
    return liveIds.has(a.itemId) ? a.itemId : null;
  };
  const attach = ({ urlKey, ...a }, itemId) => (a.itemId === itemId ? a : { ...a, itemId, syncItemId: a.syncItemId || a.itemId });
  const annotations = new Map(local.annotations.map((a) => {
    // Repairs highlights that earlier versions stored under another device's id.
    const itemId = liveIds.has(a.itemId) ? a.itemId : localItemId(a);
    return [a.id, itemId ? attach(a, itemId) : a];
  }));
  for (const { data } of ordered) {
    const fileKeys = new Map(rows(data.items).map((i) => [i.id, i.urlKey]));
    for (const a of rows(data.annotations)) {
      if (typeof a.id !== 'string' || !a.id) continue;
      const itemId = localItemId(a, fileKeys);
      if (!itemId) continue; // its link was deleted or never arrived
      const current = annotations.get(a.id);
      if (!current || annotationTime(a) > annotationTime(current)) annotations.set(a.id, attach(a, itemId));
    }
  }

  const changed = (map, before, key) => {
    const old = new Map(before.map((row) => [row[key], row]));
    return [...map].filter(([k, row]) => !same(row, old.get(k))).map(([, row]) => row);
  };
  return {
    folders: changed(folders, local.folders, 'id'),
    items: changed(items, local.items, 'urlKey'),
    annotations: changed(annotations, local.annotations, 'id'),
    deleteItems: local.items.filter((i) => !items.has(i.urlKey)).map((i) => i.id),
    deleteFolders: local.folders.filter((f) => !folders.has(f.id)).map((f) => f.id),
    // Older versions delete whatever a mark names, whatever its time, so a mark
    // that no longer applies must leave this device's file.
    revivedItems: deletions.filter((t) => items.has(t.urlKey)).map((t) => t.urlKey),
    revivedFolders: folderDeletions.filter((t) => folders.has(t.id)).map((t) => t.id),
  };
}

async function mergeIn(files) {
  const result = await store.applyMerge((local) =>
    mergeSnapshots(local, files, { deletions: tombstones(), folderDeletions: folderTombstones() }));
  if (result.revivedItems.length) unmarkDeleted(...result.revivedItems);
  if (result.revivedFolders.length) unmarkFoldersDeleted(...result.revivedFolders);
}

let pullInFlight = null;

/** Pull every context's remote file and merge into local storage. */
export function pullAndMerge() {
  if (pullInFlight) return pullInFlight;
  pullInFlight = doPull().finally(() => { pullInFlight = null; });
  return pullInFlight;
}

async function doPull() {
  if (!isEnabled()) return;
  if (!getToken()) { pullError = 'No token — could not sync.'; return; }
  const contextId = getContext();
  if (!contextId) return;
  try {
    const mod = await shared();
    const config = cfg();
    const dir = await mod.listDir(config, SYNC.dirPath);
    const files = dir.filter((f) => f.type === 'file' && /^data\..+\.json$/.test(f.name));
    const ownPath = await mod.contextFilePath(SYNC.basePath, contextId);
    const readable = [];
    let unreadable = 0;
    for (const f of files) {
      try {
        const res = await mod.readFile(config, f.path);
        if (!res?.exists) continue;
        const data = JSON.parse(res.content);
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Not a Cove file');
        readable.push({ own: f.path === ownPath, data });
      } catch (e) {
        if (e.type === 'network' || e.type === 'auth') throw e;
        unreadable += 1;
      }
    }
    await mergeIn(readable);
    pullError = unreadable
      ? `${unreadable} device file${unreadable === 1 ? '' : 's'} could not be read. The others were merged.`
      : null;
    markSynced();
  } catch (e) {
    pullError = describeError(e);
  }
}

let pushInFlight = null;

/** Push this context's current snapshot to its own remote file. */
export function pushNow() {
  if (pushInFlight) return pushInFlight;
  pushInFlight = doPush().finally(() => { pushInFlight = null; });
  return pushInFlight;
}

async function doPush() {
  if (!isEnabled()) return;
  if (!getToken()) { pushError = 'No token — could not send.'; return; }
  const contextId = getContext();
  if (!contextId) return;
  try {
    const mod = await shared();
    const config = cfg();
    const path = await mod.contextFilePath(SYNC.basePath, contextId);
    const payload = JSON.stringify(await snapshot(), null, 2);
    const remote = await mod.readFile(config, path);
    await mod.writeFile(config, path, payload, {
      sha: remote.sha || undefined,
      message: `sync: cove ${new Date().toISOString().slice(0, 16)}`,
    });
    pushError = null;
    markSynced();
  } catch (e) {
    pushError = describeError(e);
  }
}

/** Manual "Sync now" — pull first so a push never clobbers a fresher remote item, then push. */
export async function syncNow() {
  await pullAndMerge();
  await pushNow();
  if (getLastError()) throw new Error(getLastError());
  return (await store.all('items')).length;
}

/** Called once at app boot. Fire-and-forget: never blocks the first render. */
export async function initAutoSync(onMerged) {
  if (!isReady()) return;
  await pullAndMerge();
  if (onMerged) onMerged();
}

/* iOS Home Screen apps are usually suspended in place rather than reloaded when
   backgrounded, so initAutoSync's one-shot boot pull only ever ran once at
   install/first open — reopening the icon later showed stale data even though
   Safari (which reloads more readily) looked fine. resumeOnForeground() re-pulls
   every time the app is actually shown again, and pushOnBackground() pushes local
   changes out before it's hidden, so two contexts stay in sync without a manual
   "Sync now" tap in the common case. */

/** Called when the app becomes visible again (Home Screen resume, tab refocus, bfcache restore). */
export async function resumeOnForeground(onMerged) {
  if (!isReady()) return;
  await pullAndMerge();
  if (onMerged) onMerged();
}

/** Called when the app is about to background/close — push local changes so the next resume elsewhere sees them. */
export function pushOnBackground() {
  if (!isReady()) return;
  pushNow();
}

/** Called right after a Shortcuts `?add=` intake saves a new item. A tab opened only to hand off
    a link (e.g. a Mac Shortcut that never gets backgrounded, just closed) can't rely on
    pushOnBackground's hide/pagehide events to actually fire in time — so push immediately and
    await it before the caller treats intake as done. */
export async function pushIntakeNow() {
  if (!isReady()) return false;
  await pullAndMerge();
  await pushNow();
  if (pushError) throw new Error(pushError);
  return true;
}
