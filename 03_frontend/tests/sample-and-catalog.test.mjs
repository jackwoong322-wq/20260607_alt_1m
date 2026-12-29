import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { fetchCatalog } from '../scripts/binance-catalog.mjs';
import { loadBinanceCycle, mergeCatalog } from '../public/legacy/binance-menu.mjs';
import * as shippedSeries from '../public/legacy/dist/chart-series-helpers.js';
import * as shippedAxis from '../public/legacy/dist/chart-time-axis.js';
import * as templateSeries from '../../01_pairUSDT/templates/chart-series-helpers.ts';
import * as templateAxis from '../../01_pairUSDT/templates/chart-time-axis.ts';

const json = data => ({ ok: true, status: 200, json: async () => data });
const catalogFile = new URL('../public/legacy/binance-usdt.json', import.meta.url);

// --- The real dataFetcher without Supabase settings ---
async function dataFetcher() {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../src/lib/dataFetcher.ts', import.meta.url))],
    bundle: true, write: false, format: 'esm', define: { 'import.meta.env': '{}' }, logLevel: 'silent',
    plugins: [{ name: 'supabase', setup(b) {
      b.onResolve({ filter: /supabaseClient$/ }, () => ({ path: 'supabase', namespace: 'stub' }));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
        contents: 'export const isSupabaseConfigured = false; export const supabase = null;',
      }));
    } }],
  });
  // The suffix gives every test its own module state.
  return import('data:text/javascript;base64,' + Buffer.from(`${outputFiles[0].text}\n//${Math.random()}`).toString('base64'));
}
const sample = {
  ethereum: { symbol: 'eth', name: 'Ethereum', cycles: [{ cycle_number: 4, data: [] }] },
  bitcoin: { symbol: 'btc', name: 'Bitcoin', rank: 1, cycles: [
    { cycle_number: 4, cycle_name: 'Cycle 2021', data: [] }, { cycle_number: 6, cycle_name: 'Newest', data: [] },
  ] },
};
function server(t, { sampleOnline = () => true } = {}) {
  const calls = [];
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(String(url));
    if (String(url).endsWith('sample-dashboard-data.json') && sampleOnline()) return json(sample);
    throw new Error('offline');
  });
  return calls;
}

test('sample data opens on the newest Bitcoin cycle and is labeled as a sample', async t => {
  server(t);
  const { manifest, initial } = await (await dataFetcher()).fetchDashboardSnapshot();
  assert.equal(manifest.default_coin_id, 'bitcoin');
  assert.equal(manifest.default_cycle_number, 6);
  assert.deepEqual([manifest.cache_status, initial.cache_status], ['sample', 'sample']);
  assert.equal(manifest.data_version, initial.data_version);
  const bitcoin = manifest.coins.find(coin => coin.coin_id === 'bitcoin');
  assert.deepEqual(bitcoin.cycles.map(cycle => cycle.is_current), [false, true]);
});
test('manifest and initial data readers share one snapshot request', async t => {
  const calls = server(t);
  const data = await dataFetcher();
  const [manifest, initial] = await Promise.all([data.fetchDashboardManifest(), data.fetchDashboardInitialData()]);
  assert.deepEqual([manifest.data_version, initial.data_version], ['sample-v1', 'sample-v1']);
  assert.deepEqual(calls, ['/legacy/sample-dashboard-data.json']);
});
test('a failed startup is not cached, so the next attempt can succeed', async t => {
  let online = false;
  server(t, { sampleOnline: () => online });
  const data = await dataFetcher();
  await assert.rejects(data.fetchDashboardSnapshot(), /offline/);
  online = true;
  assert.equal((await data.fetchDashboardSnapshot()).manifest.cache_status, 'sample');
});
test('the bundled sample file itself opens', async t => {
  const bundled = JSON.parse(readFileSync(new URL('../public/legacy/sample-dashboard-data.json', import.meta.url), 'utf8'));
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).endsWith('sample-dashboard-data.json')) return json(bundled);
    throw new Error('offline');
  });
  const { manifest, initial } = await (await dataFetcher()).fetchDashboardSnapshot();
  const cycle = initial.data[manifest.default_coin_id].cycles.find(c => c.cycle_number === manifest.default_cycle_number);
  assert.ok(cycle.data.length > 0);
});

// --- Catalog ---
test('the bundled catalog is complete enough to merge', () => {
  const catalog = JSON.parse(readFileSync(catalogFile, 'utf8'));
  assert.match(catalog.asOf, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(new URL(catalog.apiOrigin).origin, catalog.apiOrigin);
  assert.equal(new Set(catalog.symbols).size, catalog.symbols.length);
  const { coins } = mergeCatalog({ coins: [{ symbol: 'BTC' }] }, catalog);
  assert.equal(coins.length, catalog.symbols.length);
});
test('insecure market origins are refused for both refresh and menu', async () => {
  await assert.rejects(fetchCatalog('http://example.invalid', () => assert.fail('requested')), /HTTPS/);
  const manifest = { coins: [{ symbol: 'BTC' }] };
  assert.equal(mergeCatalog(manifest, { apiOrigin: 'http://example.invalid', symbols: ['AAVE'] }), manifest);
});
test('a full page without progress stops instead of requesting forever', async () => {
  const coin = { symbol: 'AAVE', binanceOrigin: 'https://example.invalid',
    cycles: [{ cycle_number: 4, cycle_name: 'Cycle 2021', peak_date: '2021-11-10', next_peak_date: '2025-10-06' }] };
  let requests = 0;
  const stuck = async () => { requests++; return json(Array(1000).fill([0, '1', '1', '1', '1'])); };
  await assert.rejects(loadBinanceCycle(coin, 4, stuck), /repeated or invalid page/);
  assert.equal(requests, 1);
});
test('an unconfigured build keeps the catalog, and a manual refresh explains the setting', () => {
  const before = readFileSync(catalogFile);
  const run = (...args) => spawnSync(process.execPath, ['scripts/binance-catalog.mjs', ...args], {
    cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8',
    env: { ...process.env, VITE_BINANCE_API_BASE: '' },
  });
  assert.equal(run('--optional').status, 0);
  const manual = run();
  assert.notEqual(manual.status, 0);
  assert.match(manual.stderr, /VITE_BINANCE_API_BASE/);
  assert.deepEqual(readFileSync(catalogFile), before);
});

// --- The TypeScript templates must behave like the shipped scripts ---
test('templates and shipped scripts plot the same points', () => {
  const draw = (helpers, points, kind) => {
    let drawn;
    helpers.setSeriesDataSafe({ setData(value) { drawn = value; } }, points, { kind });
    return drawn;
  };
  for (const [points, kind] of [
    [[{ time: 3, value: 100 }, { time: 5, value: 110 }], 'main'],
    [[{ time: 3, value: 100 }], 'bb'],
    [[{ time: 0, value: 100 }, { time: 1, value: 101 }], 'main'],
    [[], 'main'],
  ]) {
    assert.deepEqual(draw(templateSeries, points, kind), draw(shippedSeries, points, kind));
  }
  assert.equal(draw(templateSeries, [{ time: 3, value: 100 }], 'main').length, 4);
});
test('templates and shipped scripts use the same time axis', () => {
  const cycle = { peak_date: '2021-11-10', data: [{ x: 800, date: '2024-01-19' }] };
  for (const mobile of [true, false]) {
    const [template, shipped] = [templateAxis, shippedAxis].map(axis => {
      const { tickMarkFormatter, ...options } = axis.cycleTimeScaleOptions(mobile, cycle);
      return { options, labels: [0, 799, 800].map(day => tickMarkFormatter(day)) };
    });
    assert.deepEqual(template, shipped);
    assert.equal(template.options.minBarSpacing, 0.1);
  }
});
