/* cove — import.js
   Stage 2 — imports saved .html files from the cove-inbox folder and links them to existing items by URL.
*/

import * as store from './store.js';
import { addLink } from './intake.js';
import { canonicalUrl, extractArticle } from './extract.js';
import { normalizeUrlKey } from './url.js';
export async function importHtmlFiles(files) {
  const results = [];
  for (const file of [...files]) {
    if (!/\.html?$/i.test(file.name)) {
      results.push({ file: file.name, ok: false, reason: 'Not an HTML file.' });
      continue;
    }
    try {
      const raw = await file.text(),
        url = canonicalUrl(raw, file.name);
      if (!url) throw new Error('Original URL not found.');
      let item = await store.getByUrlKey(normalizeUrlKey(url));
      // Before the link is added: a file without an article must not leave one.
      const article = extractArticle(raw, { fallbackTitle: item?.title });
      if (!item) {
        const added = await addLink({ url, title: '', source: 'import' });
        if (!added.ok) throw new Error(added.reason);
        item = added.item;
      }
      await store.put('articles', {
        itemId: item.id,
        html: article.html,
        text: article.text,
        capturedAt: Date.now(),
        lastOpenedAt: Date.now(),
        bytes: new Blob([article.html]).size,
        wordCount: article.wordCount,
      });
      await store.patchItem(
        item.id,
        (row) => ({ hasArticle: true, title: row.title || article.title }),
        { touch: !item.title },
      );
      results.push({ file: file.name, ok: true, itemId: item.id });
    } catch (e) {
      results.push({ file: file.name, ok: false, reason: e.message });
    }
  }
  return results;
}
