import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
function worker({ missing = [], network } = {}) {
  const stores = new Map([['cove-v1-old', new Map()], ['clip-v1-x', new Map()], ['slate-shell', new Map()]]);
  const base = 'https://x.test/cove/';
  const key = (r) => new URL(typeof r === 'string' ? r : r.url, base).href;
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name);
    return { put: async (r, v) => { m.set(key(r), v); }, match: async (r) => m.get(key(r)) };
  };
  const on = {};
  const context = vm.createContext({
    URL, Error, Promise, Response: { error: () => ({ type: 'error' }) },
    Request: class { constructor(u, o) { this.url = new URL(u, base).href; Object.assign(this, o); } },
    location: { href: `${base}sw.js`, origin: 'https://x.test' },
    caches: { open, keys: async () => [...stores.keys()], delete: async (k) => stores.delete(k) },
    fetch: async (r) => {
      if (network) return network(r);
      const ok = !missing.some((m) => key(r).endsWith(m));
      return { ok, status: ok ? 200 : 404, url: key(r), clone() { return this; } };
    },
    self: { addEventListener: (n, f) => { on[n] = f; }, skipWaiting: async () => { context.skipped = true; }, clients: { claim: async () => {} } },
  });
  vm.runInContext(source, context);
  const life = (name) => { let p; on[name]({ waitUntil: (x) => { p = x; } }); return p; };
  const get = (path, mode = 'no-cors') => { let p; on.fetch({ request: { method: 'GET', mode, url: new URL(path, base).href }, respondWith: (x) => { p = x; }, waitUntil() {} }); return p; };
  return { stores, life, get, context };
}
const own = (w) => [...w.stores].find(([k]) => k.startsWith('cove-v1-2'))?.[1];

test('install fails without a required file and survives a missing shared file', async () => {
  const broken = worker({ missing: ['/cove/src/store.js'] });
  await assert.rejects(broken.life('install'), /store\.js/);
  assert.ok(!broken.context.skipped);
  const fine = worker({ missing: ['/shared/v2/sync.js'] });
  await fine.life('install');
  assert.ok(fine.context.skipped);
  assert.ok(!own(fine).has('https://x.test/shared/v2/sync.js'));
});

test("activation removes only Cove's older caches", async () => {
  const w = worker();
  await w.life('install'); await w.life('activate');
  assert.ok(!w.stores.has('cove-v1-old'));
  assert.ok(w.stores.has('clip-v1-x') && w.stores.has('slate-shell'));
});

test('error pages and addresses with a query are not stored; offline only pages get the shell', async () => {
  let offline = false;
  const w = worker({ network: async (r) => {
    const url = typeof r === 'string' ? r : r.url;
    if (offline) throw new Error('offline');
    return { ok: !url.includes('gone'), status: 200, url, clone() { return this; } };
  } });
  await w.life('install');
  await w.get('gone.js'); await w.get('a.js?x=1'); await w.get('b.js');
  const kept = [...own(w).keys()];
  assert.ok(!kept.some((k) => /gone|x=1/.test(k)));
  assert.ok(kept.includes('https://x.test/cove/b.js'));
  offline = true;
  assert.equal((await w.get('./?add=https%3A%2F%2Fe.com', 'navigate')).url, 'https://x.test/cove/index.html');
  assert.equal((await w.get('missing.js')).type, 'error');
});

test('every module is precached', () => {
  for (const file of readdirSync(new URL('../src/', import.meta.url))) assert.ok(source.includes(`./src/${file}`), file);
});
