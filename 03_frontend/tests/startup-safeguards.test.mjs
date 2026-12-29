import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('a missing Binance catalog keeps the original coin menu and does not stop the chart', async t => {
  globalThis.window = { __DASHBOARD_MANIFEST__: { coins: [{ coin_id: 'btc', symbol: 'BTC' }] } };
  globalThis.ALL_DATA = {};
  t.after(() => { delete globalThis.window; delete globalThis.ALL_DATA; });
  const warn = t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  const loader = await import('../public/legacy/dist/chart-lazy-load.js');
  await loader.initializeCatalog();
  assert.deepEqual(loader.getManifestCoins().map(coin => coin.coin_id), ['btc']);
  assert.equal(warn.mock.callCount(), 1);
});
test('styles never reveal the sample notice while it is hidden', () => {
  const css = read('../public/legacy/chart-v2.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selector, body]) => /\.sample-notice\S*\s*$/.test(selector) && /display\s*:/.test(body));
  assert.ok(rules.length > 0);
  for (const [, selector] of rules) assert.match(selector, /\.sample-notice:not\(\[hidden\]\)\s*$/);
});
test('every build tries a catalog refresh without making it mandatory', () => {
  assert.match(JSON.parse(read('../package.json')).scripts.prebuild, /binance-catalog\.mjs --optional$/);
});
