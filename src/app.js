/* cove — app.js
   Entry point and view routing — owns app State and switches between library/detail/reader/settings views.
*/

import * as store from './store.js';
import { el, icon, toast, copyText, openModal, closeModal, modalLayout } from './ui.js';
import { libraryData, renderCard, counts } from './library.js';
import { addLink, handleUrlIntake } from './intake.js';
import { keepNote, dropNote, restoreNote } from './item.js';
import { folderPicker, manageFolders } from './folders.js';
import { normalizeTags } from './url.js';
import { renderReader, stopReaderSession } from './reader.js';
import { renderSettings, applyFontStep } from './settings.js';
import { exportItemMarkdown, exportItemsMarkdown } from './annotation.js';
import { autoTidy } from './retention.js';
import * as journal from './journal.js';
import * as sync from './sync.js';
import * as extRead from './external-read.js';
const State = {
  view: 'library',
  tab: localStorage.getItem('cove.lastTab') || 'inbox',
  folderId: localStorage.getItem('cove.lastFolder') || 'all',
  query: '',
  sort: localStorage.getItem('cove.sort') || 'added-desc',
  itemId: null,
  flashId: null,
};
const main = document.querySelector('#main'),
  actions = document.querySelector('#headerActions'),
  appShell = document.querySelector('#app');
const iconButton = (name, label, fn) =>
  el('button', { class: 'icon-btn', type: 'button', 'aria-label': label, onclick: fn }, [
    icon(name),
  ]);
// Every render reads the database first, so a slower one can finish after a
// newer one. Only the newest may touch the screen.
let renderId = 0;
let flushNote = async () => {};
let refreshLibrary = null;
async function render({ background = false } = {}) {
  const run = ++renderId,
    isCurrent = () => run === renderId;
  await flushNote();
  if (!isCurrent()) return;
  if (State.view !== 'reader') stopReaderSession();
  window.onscroll = null;
  refreshLibrary = null;
  appShell.classList.toggle('library-shell', State.view === 'library');
  if (State.view === 'library') await renderLibrary(isCurrent);
  else if (State.view === 'detail') await renderDetail(isCurrent);
  else if (State.view === 'reader') await renderReaderView(isCurrent);
  else if (State.view === 'settings') await renderSettingsView(isCurrent);
  if (isCurrent() && !background) main.focus({ preventScroll: true });
}
/** After a sync: show new data without taking the focus or the search text. */
function syncRender() {
  if (State.view === 'library' && refreshLibrary && document.activeElement?.matches('.search')) refreshLibrary();
  else if (State.view === 'library' || State.view === 'settings') render({ background: true });
}
const tabLabel = (tab, c) => tab[0].toUpperCase() + tab.slice(1) + (tab === 'done' ? '' : ` ${c[tab]}`);
async function renderLibrary(isCurrent) {
  let data = await libraryData(State);
  if (!isCurrent()) return;
  if (!['all', 'unsorted'].includes(State.folderId) && !data.folders.some((f) => f.id === State.folderId)) {
    // The chosen folder was deleted here or on another device.
    State.folderId = 'all';
    localStorage.setItem('cove.lastFolder', 'all');
    data = await libraryData(State);
    if (!isCurrent()) return;
  }
  main.className = 'library-view';
  const c = counts(data.items);
  const folderName =
    State.folderId === 'all'
      ? 'All folders'
      : State.folderId === 'unsorted'
        ? 'Unsorted'
        : data.folders.find((f) => f.id === State.folderId)?.name || 'All folders';
  actions.replaceChildren(
    el(
      'button',
      {
        class: 'folder-btn',
        type: 'button',
        onclick: () =>
          folderPicker(
            data.folders,
            State.folderId,
            (id) => {
              State.folderId = id;
              localStorage.setItem('cove.lastFolder', id);
              render();
            },
            { manage: () => manageFolders(() => render()) },
          ),
      },
      [el('span', { text: folderName }), el('span', { text: '⌄' })],
    ),
    iconButton('settings', 'Settings', () => navigate('settings')),
  );
  const tabs = el('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Reading status' });
  for (const tab of ['inbox', 'reading', 'done']) {
    const label = tabLabel(tab, c);
    tabs.append(
      el('button', {
        class: `tab${tab === 'reading' ? ' reading' : ''}`,
        type: 'button',
        role: 'tab',
        'aria-selected': State.tab === tab,
        'aria-label': label,
        text: label,
        onclick: () => {
          State.tab = tab;
          localStorage.setItem('cove.lastTab', tab);
          render();
        },
      }),
    );
  }
  const search = el('input', {
    class: 'search',
    type: 'search',
    placeholder: 'Search',
    'aria-label': 'Search library',
    value: State.query,
  });
  let timer,
    composing = false;
  const refresh = async () => {
    const query = State.query;
    const next = await libraryData({ ...State, query });
    if (composing || !search.isConnected || State.view !== 'library' || State.query !== query) return;
    data = next;
    shown.textContent = `${data.rows.length} shown`;
    const c = counts(data.items);
    ['inbox', 'reading', 'done'].forEach((tab, i) => {
      tabs.children[i].textContent = tabLabel(tab, c);
      tabs.children[i].setAttribute('aria-label', tabLabel(tab, c));
    });
    paintRows();
  };
  refreshLibrary = refresh;
  const updateSearch = () => {
    clearTimeout(timer);
    State.query = search.value;
    timer = setTimeout(refresh, 150);
  };
  search.addEventListener('input', (event) => {
    if (!event.isComposing) updateSearch();
  });
  search.addEventListener('compositionstart', () => { composing = true; clearTimeout(timer); });
  search.addEventListener('compositionend', () => { composing = false; updateSearch(); });
  const searchWrap = el('div', { class: 'search-wrap' }, [icon('search'), search]);
  const toolbar = el('div', { class: 'toolbar' }, [
    searchWrap,
    iconButton('sort', 'Change sort', sortMenu),
    iconButton('external', 'Export shown items as Markdown', () => {
      if (!data.rows.length) {
        toast('Nothing to export in this view.');
        return;
      }
      exportItemsMarkdown(
        data.rows,
        (item) => data.folders.find((f) => f.id === item.folderId)?.name || 'Unsorted',
      );
    }),
  ]);
  const shown = el('span', { text: `${data.rows.length} shown`, 'aria-live': 'polite' });
  const sortline = el('div', { class: 'sortline' }, [
    el('span', {
      text: `Sort: ${{ 'added-desc': 'Newest', 'added-asc': 'Oldest', title: 'Title', domain: 'Domain' }[State.sort]}`,
    }),
    shown,
  ]);
  const list = el('div', { class: 'list' });
  function paintRows() {
    list.replaceChildren();
    if (!data.rows.length) list.append(State.query.trim()
      ? el('div', { class: 'empty' }, [
          el('h2', { text: 'No matching links' }),
          el('p', { class: 'lede', text: 'Try a different search, status, or folder.' }),
        ])
      : emptyState(data.items.length));
    else
      data.rows.forEach((item) => {
        const hasArticle = data.articleMap.has(item.id);
        const card = renderCard(item, data.articleMap.get(item.id), {
          onOpen: () => (hasArticle ? openItem(item, 'reader') : openOriginal(item)),
          onMenu: itemMenu,
        });
        if (item.id === State.flashId) {
          card.animate([{ background: '#fbe4ea' }, { background: '#fff' }], { duration: 1300 });
          State.flashId = null;
        }
        list.append(card);
      });
  }
  paintRows();
  main.replaceChildren(
    tabs,
    toolbar,
    sortline,
    list,
    el('div', { class: 'fab-wrap' }, [
      el('button', { class: 'primary-btn', type: 'button', onclick: addDialog }, [
        icon('plus'),
        'Add link',
      ]),
    ]),
  );
}
function emptyState(hasAny) {
  return el('div', { class: 'empty' }, [
    el('div', { class: 'empty-mark', text: '⌒' }),
    el('h2', { text: hasAny ? 'Nothing left. Nice.' : 'A quiet place for links.' }),
    el('p', {
      class: 'lede',
      text: hasAny
        ? 'Try another status or folder.'
        : 'Add a link here, or use the Save to cove shortcut from Safari.',
    }),
    !hasAny
      ? el('button', {
          class: 'soft-btn',
          type: 'button',
          text: 'How to make the shortcut',
          onclick: () => (location.href = './docs/SHORTCUT-KO.md'),
        })
      : null,
  ]);
}
async function renderDetail(isCurrent) {
  const item = await store.get('items', State.itemId);
  if (!isCurrent()) return;
  if (!item) {
    navigate('library');
    return;
  }
  const [article, folders, notes] = await Promise.all([
    store.get('articles', item.id),
    store.all('folders'),
    store.annotationsFor(item.id),
  ]);
  if (!isCurrent()) return;
  actions.replaceChildren(iconButton('more', 'Item menu', () => itemMenu(item, 'menu')));
  const title = el('h1', { class: 'view-title', text: item.title || item.host }),
    meta = el('div', {
      class: 'meta',
      text: `${item.host}${article ? ` · ${Math.max(1, Math.ceil(article.wordCount / 220))} min read` : ''}`,
    }),
    url = el('div', { class: 'url-text', text: item.url });
  const btns = el('div', { class: 'detail-actions' });
  if (article)
    btns.append(
      el('button', {
        class: 'primary-btn',
        type: 'button',
        onclick: () => openItem(item, 'reader'),
        text: 'Read',
      }),
    );
  btns.append(
    el(
      'button',
      {
        class: article ? 'outline-btn' : 'primary-btn',
        type: 'button',
        onclick: () => openOriginal(item),
      },
      ['Open in Safari', icon('external')],
    ),
  );
  const status = el(
    'div',
    { class: 'segmented' },
    ['inbox', 'reading', 'done'].map((value) =>
      el('button', {
        type: 'button',
        class: `${value}${item.state === value ? ' active' : ''}`,
        text: value[0].toUpperCase() + value.slice(1),
        onclick: async () => {
          await store.patchItem(item.id, { state: value, doneAt: value === 'done' ? Date.now() : null });
          await journal.record('link-activity', item, {
            actions: [value === 'done' ? 'completed' : 'moved'],
          });
          render();
        },
      }),
    ),
  );
  const folder = folders.find((f) => f.id === item.folderId);
  const tags = el(
    'div',
    { class: 'tags' },
    item.tags.map((t) =>
      el('button', {
        class: 'tag',
        type: 'button',
        text: `#${t}`,
        onclick: () => {
          State.query = `#${t}`;
          navigate('library');
        },
      }),
    ),
  );
  const note = el('textarea', {
    class: 'note-area',
    'aria-label': 'Item note',
    maxlength: '2000',
    placeholder: 'Add a note…',
  });
  note.value = item.note || '';
  let saveTimer;
  note.addEventListener('input', () => {
    clearTimeout(saveTimer);
    // Also called before the next render and when the app goes to the background.
    const save = async () => {
      clearTimeout(saveTimer);
      if (flushNote === save) flushNote = async () => {};
      try {
        const text = note.value.slice(0, 2000);
        if (await store.patchItem(item.id, { note: text })) toast('Note saved.', { timeout: 1300 });
        dropNote(text);
      } catch {
        toast('The note could not be saved. Copy it before you leave this page.');
      }
    };
    flushNote = save;
    keepNote(item.id, note.value.slice(0, 2000));
    saveTimer = setTimeout(save, 500);
  });
  const info = el('section', { class: 'section' }, [
    detailRow('Status', status),
    detailRow(
      'Folder',
      el('button', {
        class: 'soft-btn',
        type: 'button',
        text: folder?.name || 'Unsorted',
        onclick: () =>
          folderPicker(folders, item.folderId || 'unsorted', async (id) => {
            await moveToFolder(item, id);
            render();
          }),
      }),
    ),
    detailRow(
      'Tags',
      el('div', {}, [
        tags,
        el('button', {
          class: 'mini-btn',
          type: 'button',
          text: '+ Add',
          onclick: () => editTags(item),
        }),
      ]),
    ),
    detailRow('Note', note),
  ]);
  const anno = el('section', { class: 'section' }, [
    el('div', { class: 'row' }, [
      el('span', { class: 'row-label', text: `Highlights (${notes.length})` }),
      el('span', {
        class: 'row-value',
        text: notes.length ? 'Stored with this article' : 'No annotations yet',
      }),
      el('button', {
        class: 'mini-btn',
        type: 'button',
        text: 'Export',
        onclick: () => exportItemMarkdown(item, folder?.name || 'Unsorted'),
      }),
    ]),
  ]);
  const back = el(
    'button',
    { class: 'soft-btn', type: 'button', onclick: () => navigate('library') },
    [icon('back'), 'Back'],
  );
  main.className = 'detail-view';
  main.replaceChildren(
    back,
    el('div', { class: 'detail-grid' }, [
      el('div', {}, [title, meta, url, btns, info]),
      el('div', {}, [
        anno,
        el('section', { class: 'section' }, [
          detailRow('Added', el('span', { text: new Date(item.addedAt).toLocaleString() })),
          detailRow('Source', el('span', { text: item.source })),
        ]),
      ]),
    ]),
  );
}
const moveToFolder = (item, id) =>
  store.patchItem(item.id, { folderId: ['all', 'unsorted'].includes(id) ? null : id });
const detailRow = (label, value) =>
  el('div', { class: 'row' }, [el('span', { class: 'row-label', text: label }), value]);
async function renderReaderView(isCurrent) {
  const item = await store.get('items', State.itemId);
  if (!isCurrent()) return;
  if (!item) {
    navigate('library');
    return;
  }
  actions.replaceChildren();
  await renderReader(
    main,
    item,
    () => navigate('library'),
    async () => {
      const folders = await store.all('folders');
      exportItemMarkdown(item, folders.find((f) => f.id === item.folderId)?.name || 'Unsorted');
    },
    isCurrent,
  );
}
async function renderSettingsView(isCurrent) {
  actions.replaceChildren(iconButton('back', 'Back to library', () => navigate('library')));
  await renderSettings(main, { onBack: () => navigate('library'), onChange: () => render(), isCurrent });
}
function navigate(view, itemId = null) {
  State.view = view;
  State.itemId = itemId;
  history.replaceState({}, '', location.pathname);
  scrollTo(0, 0);
  render();
}
/** Opening alone is not an edit, so it must not win over a real one elsewhere. */
const markOpened = (item) =>
  store.patchItem(
    item.id,
    (row) => ({ openedAt: Date.now(), state: row.state === 'inbox' ? 'reading' : row.state }),
    { touch: item.state === 'inbox' },
  );
function itemGone() {
  toast('This link was deleted.');
  navigate('library');
}
async function openItem(item, where) {
  const updated = await markOpened(item);
  if (!updated) return itemGone();
  await journal.record('link-activity', updated, { actions: ['opened'] });
  navigate(where, updated.id);
}
async function finalizeExternalReadTracking() {
  await extRead.finalizePendingExternalRead((record) => journal.recordSession(record)).catch(() => {});
}
async function openOriginal(item) {
  // Finalize any still-open pending external read first — opening a second
  // link is a reasonable "I came back to Cove" signal for the first one.
  await finalizeExternalReadTracking();
  window.open(item.url, '_blank', 'noopener,noreferrer');
  extRead.writePendingExternal({ itemId: item.id, title: item.title || 'Untitled', startedAt: Date.now(), contentIncluded: journal.contentIncluded() });
  const updated = await markOpened(item);
  if (!updated) return itemGone();
  journal.record('link-activity', updated, { actions: ['opened'] }).catch(() => {});
  State.itemId = updated.id;
  render();
}
function addDialog() {
  const url = el('input', {
      type: 'url',
      required: true,
      placeholder: 'https://example.com/article',
    }),
    title = el('input', { type: 'text', placeholder: 'Title (optional)' }),
    tags = el('input', { type: 'text', placeholder: 'finance, 공부' }),
    error = el('p', { class: 'help danger', role: 'alert' }),
    save = el('button', { class: 'primary-btn', type: 'submit', text: 'Save' });
  const body = el('div', {}, [
    el('label', { class: 'field' }, [el('span', { text: 'URL' }), url]),
    el('label', { class: 'field' }, [el('span', { text: 'Title' }), title]),
    el('label', { class: 'field' }, [el('span', { text: 'Tags' }), tags]),
    error,
  ]);
  const onSubmit = async () => {
    if (save.disabled) return;
    save.disabled = true;
    error.textContent = '';
    try {
      const result = await addLink({ url: url.value, title: title.value, tags: tags.value });
      if (!result.ok) {
        error.textContent = result.reason;
        url.focus();
        return;
      }
      closeModal();
      State.tab = 'inbox';
      State.flashId = result.item.id;
      toast(result.duplicate ? 'Already in cove.' : 'Saved to cove.');
      if (!result.duplicate) journal.record('link-saved', result.item).catch(() => {});
      render();
    } catch (e) {
      error.textContent = `The link could not be saved. ${e?.message || ''}`.trim();
    } finally {
      save.disabled = false;
    }
  };
  openModal(
    modalLayout('Add link', body, [
      el('button', { class: 'soft-btn', type: 'button', text: 'Cancel', onclick: closeModal }),
      save,
    ]),
    { onSubmit },
  );
  setTimeout(() => url.focus(), 50);
}
function sortMenu() {
  const body = el(
    'div',
    { class: 'folder-list' },
    [
      ['added-desc', 'Newest first'],
      ['added-asc', 'Oldest first'],
      ['title', 'Title'],
      ['domain', 'Domain'],
    ].map(([v, l]) =>
      el('button', {
        class: `folder-option${State.sort === v ? ' active' : ''}`,
        type: 'button',
        text: l,
        onclick: () => {
          State.sort = v;
          localStorage.setItem('cove.sort', v);
          closeModal();
          render();
        },
      }),
    ),
  );
  openModal(
    modalLayout('Sort', body, [
      el('button', { class: 'soft-btn', type: 'button', text: 'Close', onclick: closeModal }),
    ]),
  );
}
async function itemMenu(item, action) {
  if (action === 'pin') {
    if (!(await store.patchItem(item.id, { pinned: !item.pinned }))) return itemGone();
    toast(item.pinned ? 'Unpinned.' : 'Pinned.');
    render();
    return;
  }
  const folders = await store.all('folders');
  const body = el('div', { class: 'folder-list' }, [
    el('button', {
      class: 'folder-option',
      type: 'button',
      text: item.pinned ? 'Unpin' : 'Pin',
      onclick: async () => {
        closeModal();
        itemMenu(item, 'pin');
      },
    }),
    el('button', {
      class: 'folder-option',
      type: 'button',
      text: 'Move to folder…',
      onclick: () => {
        closeModal();
        folderPicker(folders, item.folderId || 'unsorted', async (id) => {
          await moveToFolder(item, id);
          render();
        });
      },
    }),
    el('button', {
      class: 'folder-option',
      type: 'button',
      text: 'Copy link',
      onclick: async () => {
        if (await copyText(item.url, 'Link copied.')) closeModal();
      },
    }),
    el('button', {
      class: 'folder-option',
      type: 'button',
      text: 'Details (tags, note, export)…',
      onclick: () => {
        closeModal();
        navigate('detail', item.id);
      },
    }),
    el('button', {
      class: 'folder-option danger',
      type: 'button',
      text: 'Delete',
      onclick: async () => {
        closeModal();
        await flushNote();
        const [current, article, annotations] = await Promise.all([
          store.get('items', item.id),
          store.get('articles', item.id),
          store.all('annotations'),
        ]);
        if (!current) return itemGone();
        const notes = annotations.filter((a) => a.itemId === item.id);
        // Marked first: a sync that runs in between must not bring it back.
        sync.markDeleted(current);
        await store.deleteItemCascade(item.id);
        toast('Item deleted.', {
          action: {
            label: 'Undo',
            run: async () => {
              // Later than the deletion, which another device may have read already.
              const updatedAt = Math.max(Date.now(), sync.deletedAt(current.urlKey) + 1);
              sync.unmarkDeleted(current.urlKey);
              await store.put('items', { ...current, updatedAt });
              if (article) await store.put('articles', article);
              for (const n of notes) await store.put('annotations', n);
              toast('Item restored.');
              render();
            },
          },
        });
        if (State.view !== 'library') navigate('library');
        else render();
      },
    }),
  ]);
  openModal(
    modalLayout(item.title || item.host, body, [
      el('button', { class: 'soft-btn', type: 'button', text: 'Close', onclick: closeModal }),
    ]),
  );
}
function editTags(item) {
  const input = el('input', {
    type: 'text',
    value: item.tags.join(', '),
    placeholder: 'Up to 8 tags',
  });
  openModal(
    modalLayout(
      'Edit tags',
      el('label', { class: 'field' }, [el('span', { text: 'Comma or space separated' }), input]),
      [
        el('button', { class: 'primary-btn', type: 'submit', text: 'Save' }),
      ],
    ),
    {
      onSubmit: async () => {
        await store.patchItem(item.id, { tags: normalizeTags(input.value) });
        closeModal();
        render();
      },
    },
  );
}
/** Send a link that a Shortcut just saved, without holding back the screen. */
async function syncIntake() {
  const pending = toast('Saved. Syncing…', { timeout: 30000 });
  try {
    await sync.pushIntakeNow();
    toast('Saved and synced.');
  } catch (e) {
    toast(`Saved on this device. ${e.message}`, { timeout: 8000 });
  } finally {
    pending.remove();
  }
}
function showStartError(error) {
  console.error(error);
  const waiting = new URLSearchParams(location.search).has('add');
  main.className = 'library-view';
  main.replaceChildren(
    el('div', { class: 'empty', role: 'alert' }, [
      el('h2', { text: 'Cove could not open.' }),
      el('p', { class: 'lede', text: error?.message || 'The saved data could not be read.' }),
      waiting ? el('p', { class: 'help', text: 'The new link is not saved yet. Reload to try again.' }) : null,
      el('button', { class: 'primary-btn', type: 'button', text: 'Reload', onclick: () => location.reload() }),
    ]),
  );
}
async function init() {
  applyFontStep();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  await store.openDB();
  await restoreNote().catch(() => {});
  // Not awaited: some browsers keep this waiting for a permission prompt.
  navigator.storage?.persist?.().catch(() => {});
  const folders = await store.all('folders'),
    intake = await handleUrlIntake(folders);
  let send = false;
  if (intake) {
    State.tab = 'inbox';
    if (intake.ok) {
      State.flashId = intake.item.id;
      send = !intake.duplicate && sync.isReady();
      if (!send) toast(intake.duplicate ? 'Already in cove.' : 'Saved to cove.');
      if (intake.unknownFolder) toast('Folder not found. Saved to Unsorted.');
    } else toast(intake.reason);
  }
  if (localStorage.getItem('cove.autoTidy') === 'on') {
    const n = await autoTidy(6).catch(() => 0);
    if (n) toast(`${n} old article bod${n === 1 ? 'y' : 'ies'} removed. The links were kept.`);
  }
  await render();
  if (send) syncIntake().then(syncRender);
  else sync.initAutoSync(syncRender);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { sync.resumeOnForeground(syncRender); void finalizeExternalReadTracking(); }
    else flushNote().then(() => sync.pushOnBackground());
  });
  window.addEventListener('pagehide', () => { flushNote().then(() => sync.pushOnBackground()); });
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) sync.resumeOnForeground(syncRender);
    void finalizeExternalReadTracking();
  });
  window.addEventListener('focus', () => { void finalizeExternalReadTracking(); });
  // A pending external read also has to survive the app being fully closed
  // and relaunched later — recover (or discard, past the 60-minute cap) here.
  void finalizeExternalReadTracking();
}
document.querySelector('#brandButton').addEventListener('click', () => navigate('library'));
init().catch(showStartError);
