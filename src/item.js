/* cove — item.js
   Helpers of the detail screen (the detail view itself lives in app.js renderDetail()).
*/

import { get, patchItem } from './store.js';
// Item detail rendering is composed in app.js; this module remains the stable
// extension point for future item-specific helpers without changing routes.

// A reload ends the page before IndexedDB can finish a write. localStorage
// writes at once, so it holds the text until the real save is done.
const NOTE_KEY = 'cove.unsavedNote';
export function keepNote(id, note) {
  try { localStorage.setItem(NOTE_KEY, JSON.stringify({ id, note, at: Date.now() })); } catch { /* the normal save still runs */ }
}
/** Forget the kept text once `note` is stored, unless typing went on meanwhile. */
export function dropNote(note) {
  try {
    if (JSON.parse(localStorage.getItem(NOTE_KEY))?.note === note) localStorage.removeItem(NOTE_KEY);
  } catch { /* ignore */ }
}
/** At start: store a note that a reload cut off, unless the link changed after it. */
export async function restoreNote() {
  let kept = null;
  try { kept = JSON.parse(localStorage.getItem(NOTE_KEY)); } catch { /* unreadable */ }
  if (!kept?.id || typeof kept.note !== 'string') return;
  const item = await get('items', kept.id);
  if (item && item.note !== kept.note && (item.updatedAt || 0) <= kept.at) await patchItem(kept.id, { note: kept.note });
  dropNote(kept.note);
}
export const ITEM_STATES = Object.freeze(['inbox', 'reading', 'done']);
