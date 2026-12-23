/* cove — intake.js
   Handles the `?add=` Shortcuts intake: dedup by urlKey, unknown-folder fallback to Unsorted, history.replaceState cleanup.
*/

import * as store from './store.js';
import { deletedAt, unmarkDeleted } from './sync.js';
import { parseHttpUrl, normalizeUrlKey, hostFromUrl, normalizeTags } from './url.js';
export async function addLink({
  url,
  title = '',
  tags = [],
  folderId = null,
  source = 'manual',
} = {}) {
  const valid = parseHttpUrl(url);
  if (!valid) return { ok: false, reason: 'Only http and https links can be saved.' };
  const urlKey = normalizeUrlKey(url);
  const existing = await store.getByUrlKey(urlKey);
  if (existing) return { ok: true, duplicate: true, item: existing };
  // Newer than this device's own deletion mark, so other devices bring it back.
  const now = Math.max(Date.now(), deletedAt(urlKey) + 1);
  const item = {
    id: store.makeId('c'),
    url: valid.toString(),
    urlKey,
    title: String(title || '')
      .trim()
      .slice(0, 500),
    host: hostFromUrl(url),
    state: 'inbox',
    folderId: folderId || null,
    tags: normalizeTags(tags),
    note: '',
    pinned: false,
    addedAt: now,
    openedAt: null,
    doneAt: null,
    source,
    hasArticle: false,
    readProgress: 0,
    updatedAt: now,
  };
  try {
    await store.put('items', item);
  } catch (error) {
    // The same address was saved a moment ago (double tap, another tab, sync).
    const saved = error?.name === 'ConstraintError' && (await store.getByUrlKey(urlKey));
    if (!saved) throw error;
    return { ok: true, duplicate: true, item: saved };
  }
  unmarkDeleted(urlKey);
  return { ok: true, item };
}
// A bare "+" means plus: Shortcuts' URL Encode writes a space as %20.
// %00 is a filler some Shortcuts insert to keep iOS from cutting long text.
const decode = (raw) =>
  new URLSearchParams('v=' + raw.replace(/%00/g, '').replace(/\+/g, '%2B').replace(/&/g, '%26')).get('v');
/**
 * Read ?add=&title=&tag=&folder= from the raw address. A Shortcut without the
 * URL Encode step sends the link as it is, so its own "&" and "#" would look
 * like the end of the value; everything up to the next known name belongs to it.
 * @returns {{url, title, tags, folder}|null} null when there is no ?add=
 */
export function readAddIntake(search, hash = '') {
  const match = /[?&]add(?:=|(?=&|#|$))/.exec(search);
  if (!match) return null;
  const options = /&(?=(?:title|tag|folder)=)/;
  const before = search.slice(1, match.index + 1);
  const [value, ...after] = (search.slice(match.index + match[0].length) + hash).split(options);
  const raw = value.replace(/%00/g, '');
  let url;
  if (/^\s*https?:\/\//i.test(raw) && /[?&#]/.test(raw)) url = raw; // not encoded: keep its own %26 and the like
  else url = decode(raw.split('&')[0]);
  const values = { title: [], tag: [], folder: [] };
  for (const part of [...before.split('&'), ...after]) {
    const at = part.indexOf('='), name = part.slice(0, at);
    if (at > 0 && Object.hasOwn(values, name)) values[name].push(decode(part.slice(at + 1)));
  }
  return { url, title: values.title[0] || '', tags: values.tag, folder: (values.folder[0] || '').trim() };
}
export async function handleUrlIntake(folders = []) {
  const intake = readAddIntake(location.search, location.hash);
  if (!intake) return null;
  let folderId = null,
    unknownFolder = false;
  if (intake.folder) {
    const match = folders.find(
      (f) => f.name.toLocaleLowerCase() === intake.folder.toLocaleLowerCase(),
    );
    folderId = match?.id || null;
    unknownFolder = !match;
  }
  const result = await addLink({ ...intake, folderId, source: 'shortcut' });
  // Not before this point: if saving fails, a reload can still save the link.
  history.replaceState({}, '', location.pathname);
  return { ...result, unknownFolder };
}
