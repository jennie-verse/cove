/* cove — retention.js
   Stage 2 — releases saved article bodies only (never links, notes or highlights); pinned items and items with highlights are excluded.
*/

import * as store from './store.js';
/** Links whose saved article may be released. */
async function releasable(isOld) {
  const [items, articles, annotations] = await Promise.all(
    ['items', 'articles', 'annotations'].map((name) => store.all(name)),
  );
  const saved = new Map(articles.map((a) => [a.itemId, a]));
  const annotated = new Set(annotations.filter((a) => !a.deletedAt).map((a) => a.itemId));
  return items
    .filter((i) => !i.pinned && saved.has(i.id) && !annotated.has(i.id) && isOld(i, saved.get(i.id)))
    .map((i) => i.id);
}
/** Articles that were not opened for `days` days. */
export async function findOldArticles(days = 30) {
  const cutoff = Date.now() - days * 86400000;
  return releasable((item, article) => (article.lastOpenedAt || article.capturedAt) <= cutoff);
}
/** Articles of links that were finished more than `months` months ago. */
export async function autoTidy(months = 6) {
  const cutoff = Date.now() - months * 30 * 86400000;
  const ids = await releasable((item) => item.state === 'done' && item.doneAt && item.doneAt <= cutoff);
  if (ids.length) await store.releaseArticles(ids);
  return ids.length;
}
