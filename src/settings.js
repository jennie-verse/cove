/* cove — settings.js
   Settings screen — text size, sort default, auto-tidy, folders, backup/restore, shortcut info, danger zone, about.
*/

import * as store from './store.js';
import { el, toast, copyText, openModal, closeModal, modalLayout } from './ui.js';
import { exportBackup, restoreBackup } from './backup.js';
import { manageFolders } from './folders.js';
import { importHtmlFiles } from './import.js';
import { findOldArticles } from './retention.js';
import * as sync from './sync.js';
import * as journal from './journal.js';
import { APP_BUILD } from './version.js';
const sizes = [6, 8, 10, 12, 14, 17];
export function applyFontStep() {
  const step = Math.max(1, Math.min(6, Number(localStorage.getItem('cove.fontStep') || 4)));
  document.documentElement.style.setProperty('--font', `${sizes[step - 1]}px`);
}
const row = (label, value, action, extra = null) =>
  el('button', { class: 'row', type: 'button', onclick: action }, [
    el('span', { class: 'row-label', text: label }),
    el('span', { class: 'row-value', text: value }),
    extra || el('span', { text: '›', 'aria-hidden': 'true' }),
  ]);
export async function renderSettings(main, { onBack, onChange, isCurrent = () => true }) {
  const articles = await store.all('articles');
  if (!isCurrent()) return;
  main.className = 'settings-view';
  main.replaceChildren(
    el('h1', { class: 'view-title', text: 'Settings' }),
    el('p', { class: 'lede', text: 'Cove stays local unless you turn on Sync.' }),
  );
  const display = el('section', { class: 'section' });
  display.append(
    row('Text size', `${sizes[Number(localStorage.getItem('cove.fontStep') || 4) - 1]}px`, () =>
      fontDialog(onChange),
    ),
    row('Sort default', sortLabel(localStorage.getItem('cove.sort') || 'added-desc'), () =>
      sortDialog(onChange),
    ),
  );
  const reading = el('section', { class: 'section' });
  reading.append(
    row(
      'Storage',
      `${articles.length} saved article${articles.length === 1 ? '' : 's'}`,
      () => storageDialog(onChange),
    ),
    row(
      'Auto-tidy',
      localStorage.getItem('cove.autoTidy') === 'on' ? 'On · article bodies only, 6 months after Done' : 'Off',
      () => {
        const on = localStorage.getItem('cove.autoTidy') !== 'on';
        localStorage.setItem('cove.autoTidy', on ? 'on' : 'off');
        toast(`Auto-tidy ${on ? 'on' : 'off'}.`);
        onChange();
      },
    ),
  );
  const organize = el('section', { class: 'section' });
  organize.append(
    row('Folders', 'Manage folders', () => manageFolders(onChange)),
    row('Import HTML', 'Saved article files', () =>
      pickFiles('.html,.htm', true, async (files) => {
        const result = await importHtmlFiles(files),
          failed = result.filter((r) => !r.ok),
          count = result.length - failed.length;
        toast(
          `${count} article${count === 1 ? '' : 's'} imported.` +
            (failed.length ? ` ${failed.length} failed — ${failed[0].file}: ${failed[0].reason}` : ''),
          { timeout: failed.length ? 9000 : 5000 },
        );
        onChange();
      }),
    ),
    row('Export backup', 'JSON · article bodies excluded', exportBackup),
    row('Restore backup', 'Merge or replace', () =>
      pickFiles('.json', false, async (files) => restoreDialog(files[0], onChange)),
    ),
  );
  const connect = el('section', { class: 'section' });
  connect.append(
    row('Sync', sync.isEnabled() ? `On · ${sync.tokenHint()}` : 'Off', () => syncDialog(onChange)),
    row(
      'Sync now',
      sync.getLastSync() ? `Last ${new Date(sync.getLastSync()).toLocaleString()}` : 'Not synced',
      async () => {
        if (!sync.isEnabled()) {
          toast('Turn on Sync first.');
          return;
        }
        try {
          const count = await sync.syncNow();
          toast(`${count} items synced.`);
          onChange();
        } catch (e) {
          toast(e.message);
        }
      },
    ),
    row('Journal', journal.isEnabled() ? 'On · Daybook' : 'Off', () => journalDialog(onChange)),
    row('Shortcut', 'Copy Save to cove URL', () =>
      copyText(
        'https://jennie-verse.github.io/cove/?add=[URL-ENCODED URL]&title=[URL-ENCODED TITLE]',
        'Copied. Put the URL Encode results in the two brackets.',
      ),
    ),
  );
  const about = el('section', { class: 'section' });
  about.append(
    el('p', { class: 'row-value', text: `App version ${APP_BUILD}` }),
  );
  const danger = el('section', { class: 'section' });
  danger.append(
    row('Delete all items', 'Two confirmations', async () => {
      if (
        confirm('Delete every Cove item?') &&
        confirm('This cannot be undone. Delete all items now?')
      ) {
        // Marked first: a sync that runs in between must not bring them back.
        sync.markDeletedMany(await store.all('items'));
        sync.markFoldersDeleted(await store.all('folders'));
        await store.clearAll();
        toast('All Cove data deleted.');
        onChange();
        onBack();
      }
    }),
  );
  main.append(
    sectionTitle('Display'),
    display,
    sectionTitle('Connections'),
    connect,
    sectionTitle('Reading'),
    reading,
    sectionTitle('Library & data'),
    organize,
    sectionTitle('About'),
    about,
    sectionTitle('Danger'),
    danger,
  );
}
const sectionTitle = (text) => el('h2', { class: 'settings-group-title', text });
const sortLabel = (v) =>
  ({ 'added-desc': 'Newest first', 'added-asc': 'Oldest first', title: 'Title', domain: 'Domain' })[
    v
  ] || v;
function fontDialog(onChange) {
  const input = el('input', {
    type: 'range',
    min: '1',
    max: '6',
    value: localStorage.getItem('cove.fontStep') || 4,
  });
  openModal(
    modalLayout(
      'Text size',
      el('label', { class: 'field' }, [
        el('span', { text: '6 steps · controls stay touch-friendly' }),
        input,
      ]),
      [
        el('button', {
          class: 'soft-btn',
          type: 'button',
          text: 'Reset',
          onclick: () => {
            input.value = 4;
          },
        }),
        el('button', {
          class: 'primary-btn',
          type: 'button',
          text: 'Save',
          onclick: () => {
            localStorage.setItem('cove.fontStep', input.value);
            applyFontStep();
            closeModal();
            onChange();
          },
        }),
      ],
    ),
  );
}
async function storageDialog(onChange) {
  const ids = await findOldArticles(30);
  if (!ids.length) {
    toast('Nothing to release. Every saved article was opened in the last 30 days, is pinned, or has highlights.', { timeout: 8000 });
    return;
  }
  const count = `${ids.length} saved article${ids.length === 1 ? '' : 's'}`;
  openModal(
    modalLayout(
      'Release old articles',
      el('p', {
        text: `${count} not opened for 30 days will be removed from this device. The links and notes stay, but the article text cannot be recovered. To read it here again, import its HTML file again.`,
      }),
      [
        el('button', { class: 'soft-btn', type: 'button', text: 'Cancel', onclick: closeModal }),
        el('button', {
          class: 'outline-btn danger',
          type: 'button',
          text: 'Release',
          onclick: async () => {
            try {
              await store.releaseArticles(ids);
              closeModal();
              toast(`Released ${count}.`);
              onChange();
            } catch {
              toast('The articles could not be released.');
            }
          },
        }),
      ],
    ),
  );
}
function sortDialog(onChange) {
  const select = el(
    'select',
    {},
    ['added-desc', 'added-asc', 'title', 'domain'].map((v) =>
      el('option', {
        value: v,
        text: sortLabel(v),
        selected: (localStorage.getItem('cove.sort') || 'added-desc') === v,
      }),
    ),
  );
  openModal(
    modalLayout(
      'Sort default',
      el('label', { class: 'field' }, [el('span', { text: 'Default order' }), select]),
      [
        el('button', {
          class: 'primary-btn',
          type: 'button',
          text: 'Save',
          onclick: () => {
            localStorage.setItem('cove.sort', select.value);
            closeModal();
            onChange();
          },
        }),
      ],
    ),
  );
}
function pickFiles(accept, multiple, handler) {
  const p = document.querySelector('#filePicker');
  p.accept = accept;
  p.multiple = multiple;
  p.value = '';
  p.onchange = () => handler([...p.files]);
  p.click();
}
function restoreDialog(file, onChange) {
  if (!file) return;
  const body = el('p', { text: 'Merge keeps local items; for a link in both, the newer version wins. Replace replaces local data after the backup is checked.' });
  let restoring = false;
  const restore = async (mode) => {
    if (restoring) return;
    restoring = true;
    try {
      const { count, skipped } = await restoreBackup(file, mode);
      closeModal();
      toast(
        `${count} items restored.` +
          (skipped ? ` ${skipped} highlight${skipped === 1 ? '' : 's'} without a link skipped.` : ''),
      );
      onChange();
    } catch (error) {
      toast(error.message || 'Backup could not be restored.');
    } finally {
      restoring = false;
    }
  };
  openModal(
    modalLayout('Restore backup', body, [
      el('button', {
        class: 'soft-btn',
        type: 'button',
        text: 'Merge',
        onclick: () => restore('merge'),
      }),
      el('button', {
        class: 'outline-btn danger',
        type: 'button',
        text: 'Replace',
        onclick: async () => {
          if (confirm('Replace all local Cove data?')) {
            await restore('replace');
          }
        },
      }),
    ]),
  );
}
function syncDialog(onChange) {
  let shown = null; // the current content, to notice that the user closed the dialog
  const typed = { token: '', device: null };
  const paint = () => {
    if (shown && !(shown.isConnected && document.querySelector('#modal').open)) return;
    const token = el('input', {
        type: 'password',
        placeholder: 'Paste token',
        autocomplete: 'off',
      }),
      device = el('input', {
        type: 'text',
        placeholder: 'iphone-home',
        value: typed.device ?? sync.getContextLabel(),
        maxlength: 40,
        autocomplete: 'off',
      });
    token.value = typed.token;
    token.addEventListener('input', () => { typed.token = token.value; });
    device.addEventListener('input', () => { typed.device = device.value; });

    const toggleBtn = el('button', {
      type: 'button',
      class: `toggle${sync.isEnabled() ? ' on' : ''}`,
      'aria-pressed': String(sync.isEnabled()),
      'aria-label': 'Turn on Sync',
      onclick: async () => {
        if (sync.isEnabled()) {
          sync.disable();
          toast('Sync turned off.');
          paint();
          onChange();
          return;
        }
        if (!sync.getToken()) {
          toast('Save a token first.');
          return;
        }
        try {
          await sync.enable(device.value.trim());
          typed.device = null;
          toast('Sync turned on.');
          paint();
          onChange();
          sync.pullAndMerge().then(() => {
            paint();
            onChange();
          });
        } catch (e) {
          toast(e.message);
        }
      },
    });

    const body = shown = el('div', {}, [
      el('p', {
        class: 'help',
        text: 'Merges Cove links, folders, and annotations between separate storage contexts — Safari, the Home Screen app, another device like a Mac — through a private GitHub repository. Article bodies are never uploaded.',
      }),
      el('label', { class: 'field toggle-field' }, [
        el('span', { text: sync.isEnabled() ? 'Sync is on' : 'Sync is off' }),
        toggleBtn,
      ]),
      el('label', { class: 'field' }, [
        el('span', { text: 'Token (GitHub Personal Access Token)' }),
        token,
      ]),
      el('div', { class: 'card-actions' }, [
        el('button', {
          class: 'soft-btn',
          type: 'button',
          text: 'Save token',
          onclick: () => {
            if (!token.value.trim()) {
              toast('Enter a token.');
              return;
            }
            sync.setToken(token.value);
            typed.token = '';
            toast('Token saved.');
            paint();
          },
        }),
        el('button', {
          class: 'soft-btn',
          type: 'button',
          text: 'Clear token',
          onclick: () => {
            if (!confirm('Clear the saved token? Sync turns off too.')) return;
            sync.clearToken();
            toast('Token cleared.');
            paint();
            onChange();
          },
        }),
      ]),
      el('p', { class: 'help', text: sync.tokenHint() }),
      el('label', { class: 'field' }, [
        el('span', { text: "This device/app's name" }),
        device,
      ]),
      el('div', { class: 'card-actions' }, [
        el('button', {
          class: 'soft-btn',
          type: 'button',
          text: 'Save name',
          onclick: async () => {
            const label = device.value.trim();
            if (!label) {
              toast('Enter a name.');
              return;
            }
            await sync.ensureContext(label);
            typed.device = null;
            toast('Name saved.');
            paint();
          },
        }),
      ]),
      el('p', {
        class: 'help',
        text: 'The same iPhone can have two different names — Safari and the Home Screen app register separately, and that’s normal. A Mac browser registers as its own context too.',
      }),
      el('p', {
        class: 'help',
        text: 'Last synced: ' + (sync.getLastSync() ? new Date(sync.getLastSync()).toLocaleString() : 'never'),
      }),
      sync.getLastError()
        ? el('p', { class: 'help danger', text: 'Last error: ' + sync.getLastError() })
        : null,
    ]);

    openModal(
      modalLayout('Sync', body, [
        el('button', { class: 'soft-btn', type: 'button', text: 'Close', onclick: closeModal }),
        el('button', {
          class: 'primary-btn',
          type: 'button',
          text: 'Sync now',
          onclick: async () => {
            if (!sync.isEnabled()) {
              toast('Turn on Sync first.');
              return;
            }
            try {
              const count = await sync.syncNow();
              toast(`${count} items synced.`);
            } catch (e) {
              toast(e.message);
            }
            paint();
            onChange();
          },
        }),
      ]),
    );
  };
  paint();
}
function journalDialog(onChange) {
  const include = el('input', { type: 'checkbox' });
  const body = el('div', {}, [
    el('p', {
      class: 'help',
      text: 'Daybook receives daily activity counts. Quote and note bodies stay in Cove unless you opt in.',
    }),
    el('label', { class: 'field' }, [
      el('span', { text: 'Include quote and note bodies' }),
      include,
    ]),
  ]);
  openModal(
    modalLayout('Journal', body, [
      journal.isEnabled()
        ? el('button', {
            class: 'soft-btn',
            type: 'button',
            text: 'Turn off',
            onclick: () => {
              journal.configure(false);
              closeModal();
              onChange();
            },
          })
        : null,
      el('button', {
        class: 'primary-btn',
        type: 'button',
        text: 'Turn on',
        onclick: async () => {
          if (!sync.isEnabled()) {
            toast('Turn on Sync first.');
            return;
          }
          journal.configure(true, include.checked);
          const items = await store.all('items');
          await journal.backfill(items);
          closeModal();
          toast('Journal on. Earlier activity was backfilled once.');
          onChange();
        },
      }),
    ]),
  );
}
