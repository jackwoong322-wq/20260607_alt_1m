import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { requestTimeoutMs } from '../src/lib/dashboardStartup.ts';

const json = data => ({ ok: true, status: 200, json: async () => data });

// --- The real dataFetcher with a stubbed Supabase client ---
const tables = {
  coins: [{ id: 'btc', symbol: 'btc', name: 'Bitcoin', rank: 1 }, { id: 'eth', symbol: 'eth', name: 'Ethereum', rank: 2 }],
  alt_cycle_summary: ['btc', 'eth'].map(coin_id => ({ coin_id, cycle_number: 5, cycle_name: 'Current Cycle (2025)', peak_date: '2025-10-06' })),
  alt_cycle_data: [{ days_since_peak: 0, close_rate: 100, high_rate: 101, low_rate: 99, timestamp: '2025-10-06', cycle_name: 'Current Cycle (2025)' }],
};
async function dataFetcher(range = async table => ({ data: tables[table] ?? [], error: null })) {
  globalThis.supabaseRange = range;
  const stub = `export const isSupabaseConfigured = true;
    const query = table => new Proxy({}, { get: (_, key) => key === 'then' ? undefined
      : key === 'range' ? () => supabaseRange(table) : (...args) => { if (key === 'eq') globalThis.supabaseFilters?.push([table, ...args]); return query(table); } });
    export const supabase = { from: query };`;
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../src/lib/dataFetcher.ts', import.meta.url))],
    bundle: true, write: false, format: 'esm', define: { 'import.meta.env': '{}' }, logLevel: 'silent',
    plugins: [{ name: 'supabase', setup(b) {
      b.onResolve({ filter: /supabaseClient$/ }, () => ({ path: 'supabase', namespace: 'stub' }));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: stub }));
    } }],
  });
  return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text + `\n//${Math.random()}`).toString('base64'));
}
const noFetch = t => t.mock.method(globalThis, 'fetch', async url => { throw new Error('unexpected request ' + url); });
const flush = () => new Promise(resolve => setImmediate(resolve));

test('the dashboard opens from Supabase without any backend request', async t => {
  const fetcher = noFetch(t);
  const { manifest, initial } = await (await dataFetcher()).fetchDashboardSnapshot();
  assert.equal(manifest.default_coin_id, 'btc');
  assert.deepEqual(manifest.coins.map(coin => coin.symbol), ['BTC', 'ETH']);
  assert.equal(initial.data.btc.cycles[0].data[0].close, 100);
  assert.equal(manifest.data_version, initial.data_version);
  assert.notEqual(initial.cache_status, 'sample');
  assert.equal(fetcher.mock.callCount(), 0);
});
test('the first cycle is read with the database ID, not the symbol', async t => {
  noFetch(t);
  globalThis.supabaseFilters = [];
  t.after(() => { delete globalThis.supabaseFilters; });
  const row = { coin_id: 'bitcoin', cycle_number: 5, cycle_name: 'Current Cycle (2025)', peak_date: '2025-10-06' };
  const rows = { ...tables, coins: [{ id: 'bitcoin', symbol: 'btc', name: 'Bitcoin', rank: 1 }], alt_cycle_summary: [row] };
  await (await dataFetcher(async table => ({ data: rows[table] ?? [], error: null }))).fetchDashboardSnapshot();
  const ids = supabaseFilters.filter(([table, column]) => table === 'alt_cycle_data' && column === 'coin_id').map(item => item[2]);
  assert.deepEqual([...new Set(ids)], ['bitcoin']);
});
test('a cycle opens from Supabase without any backend request', async t => {
  const fetcher = noFetch(t);
  const { cycle } = await (await dataFetcher()).fetchCycleData('eth', 5);
  assert.equal(cycle.cycle_name, 'Current Cycle (2025)');
  assert.equal(fetcher.mock.callCount(), 0);
});
test('a Supabase error reaches the retry screen instead of showing sample data', async t => {
  noFetch(t);
  const data = await dataFetcher(async () => ({ data: null, error: new Error('database offline') }));
  await assert.rejects(data.fetchDashboardSnapshot(), /database offline/);
});
test('stalled Supabase reads time out for both startup and cycles', async t => {
  const data = await dataFetcher(() => new Promise(() => {}));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = [data.fetchDashboardSnapshot(), data.fetchCycleData('eth', 5)].map(p => assert.rejects(p, /timed out/));
  await flush();
  t.mock.timers.tick(requestTimeoutMs);
  await Promise.all(pending);
});
test('no page source refers to the dashboard backend', () => {
  const sources = ['../src/', '../public/legacy/', '../../01_pairUSDT/templates/'].flatMap(folder => {
    const root = new URL(folder, import.meta.url);
    return readdirSync(root, { recursive: true })
      .map(name => name.replaceAll('\\', '/'))
      .filter(name => /\.(?:[jt]sx?|mjs|html)$/.test(name) && !(folder.includes('templates') && name.startsWith('dist/')))
      .map(name => [folder + name, readFileSync(new URL(name, root), 'utf8')]);
  });
  assert.ok(sources.length > 20);
  for (const [name, text] of sources) assert.doesNotMatch(text, /\/api\/dashboard|VITE_API_URL|__API_BASE_URL__/, name);
});

test('the committed build contains no Supabase settings', () => {
  const assets = new URL('../dist/assets/', import.meta.url);
  for (const name of readdirSync(assets).filter(file => file.endsWith('.js'))) {
    assert.doesNotMatch(readFileSync(new URL(name, assets), 'utf8'), /sb_(?:publishable|secret)_\w{10}|\/\/[a-z0-9]{15,}\.supabase\.co|eyJ[\w-]{20,}\.eyJ/,
      `${name}: keep local settings in .env.development.local, then rebuild`);
  }
});

// --- Lazy loader ---
const loader = await (async () => {
  globalThis.window = {};
  globalThis.ALL_DATA = {};
  return import('../public/legacy/dist/chart-lazy-load.js');
})();
const binance = 'binance:AAVE';
async function selection(t, provider = async () => ({ cycle: { cycle_number: 5, data: [{ x: 0 }] } })) {
  const cycles = [{ cycle_number: 5, peak_date: '2025-10-06' }];
  const calls = [];
  for (const key of Object.keys(ALL_DATA)) delete ALL_DATA[key];
  ALL_DATA.btc = { cycles: [{ cycle_number: 5, data: [{ x: 0 }] }] };
  Object.assign(window, {
    __DASHBOARD_LOAD_STATE__: null,
    __DASHBOARD_MANIFEST__: { coins: ['btc', 'eth', 'xrp'].map(id => ({ coin_id: id, symbol: id.toUpperCase(), cycles })) },
    __fetchCycleData_frontend: provider && (async (...args) => { calls.push(args); return provider(...args); }),
  });
  loader.initLoadStateFromInitial();
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).endsWith('binance-usdt.json')) return json({ apiOrigin: 'https://example.invalid', symbols: ['AAVE'] });
    assert.match(String(url), /klines/);
    calls.push('klines');
    return json([[Date.UTC(2025, 9, 6), '2', '4', '1', '2']]);
  });
  await loader.initializeCatalog();
  return calls;
}
const statuses = (...ids) => ids.map(id => loader.getCycleStatus(id, 5));

test('dashboard and Binance coins load side by side and stay loaded', async t => {
  const calls = await selection(t);
  await loader.ensureSelectionLoaded(['btc', binance], [5]);
  await loader.ensureSelectionLoaded(['btc', binance, 'eth'], [5]);
  assert.deepEqual(statuses('btc', binance, 'eth'), ['loaded', 'loaded', 'loaded']);
  assert.deepEqual(calls, ['klines', ['eth', 5]]);
});
test('a failed coin does not block the others and can be retried', async t => {
  let online = false;
  await selection(t, async id => {
    if (id === 'eth' && !online) throw new Error('offline');
    return { cycle: { cycle_number: 5, data: [{ x: 0 }] } };
  });
  await loader.ensureSelectionLoaded(['eth', 'xrp'], [5]);
  assert.deepEqual(statuses('eth', 'xrp'), ['error', 'loaded']);
  online = true;
  await loader.ensureSelectionLoaded(['eth', 'xrp'], [5]);
  assert.deepEqual(statuses('eth'), ['loaded']);
});
test('the provider is found on the parent page of the chart frame', async t => {
  await selection(t, null);
  window.parent = { __fetchCycleData_frontend: async () => ({ cycle: { cycle_number: 5, data: [{ x: 0 }] } }) };
  t.after(() => { delete window.parent; });
  await loader.ensureCycleLoaded('eth', 5);
  assert.deepEqual(statuses('eth'), ['loaded']);
});
test('a chart frame that may not read its parent uses its own provider', async t => {
  await selection(t);
  Object.defineProperty(window, 'parent', { configurable: true, get() { throw new Error('cross-origin'); } });
  t.after(() => { delete window.parent; });
  await loader.ensureCycleLoaded('eth', 5);
  assert.deepEqual(statuses('eth'), ['loaded']);
});
test('a missing provider or cycle is an error, not an empty chart', async t => {
  await selection(t, null);
  await assert.rejects(loader.ensureCycleLoaded('eth', 5), /Failed to load cycle data/);
  await selection(t, async () => ({ cycle: null }));
  await assert.rejects(loader.ensureCycleLoaded('eth', 5), /Failed to load cycle data/);
});
test('unavailable cycles are skipped without a request', async t => {
  const calls = await selection(t);
  await loader.ensureSelectionLoaded(['eth'], [1]);
  assert.deepEqual(calls, []);
});
