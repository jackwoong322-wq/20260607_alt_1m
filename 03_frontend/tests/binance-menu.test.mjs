import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { buildCatalog, fetchCatalog, updateCatalog } from '../scripts/binance-catalog.mjs';
import { mergeCatalog, loadBinanceCycle, loadBinancePrices, loadCatalog } from '../public/legacy/binance-menu.mjs';

const market = (baseAsset, overrides = {}) => ({
  baseAsset, quoteAsset: 'USDT', status: 'TRADING', isSpotTradingAllowed: true, ...overrides,
});
const info = (...symbols) => ({ serverTime: Date.UTC(2026, 11, 29), symbols });
const snapshot = { apiOrigin: 'https://example.invalid', asOf: '2026-12-29', symbols: ['AAVE', 'BTC', 'JUP', 'SOL', '币安人生'] };
const response = (data, ok = true) => async () => ({ ok, json: async () => data });
const offline = async () => { throw new Error('offline'); };
const existing = Object.freeze([Object.freeze({ symbol: ' btc ' }), Object.freeze({ symbol: 'SOL' })]);

function catalogFile(t) {
  const root = new URL('../../temp/binance-coin-menu/', import.meta.url);
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(new URL('test-', root));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = pathToFileURL(directory + '/binance-usdt.json');
  writeFileSync(file, JSON.stringify(snapshot));
  return file;
}

test('catalog includes trading USDT spot assets and uses the UTC exchange date', () => {
  assert.deepEqual(buildCatalog(info(market('ETH'))), { asOf: snapshot.asOf, symbols: ['ETH'] });
});
for (const [label, invalid] of [
  ['other quote assets', market('ETH', { quoteAsset: 'BTC' })],
  ['suspended pairs', market('ETH', { status: 'BREAK' })],
  ['non-spot markets', market('ETH', { isSpotTradingAllowed: false })],
  ['incomplete records', null],
  ['invalid symbols', market('<script>')],
]) {
  test('catalog ignores ' + label, () => {
    assert.deepEqual(buildCatalog(info(invalid, market('BTC'))).symbols, ['BTC']);
  });
}
test('sorts and removes duplicate base assets', () => {
  assert.deepEqual(buildCatalog(info(market('SOL'), market('BTC'), market('SOL'))).symbols, ['BTC', 'SOL']);
});
test('retains numbers, Unicode and genuine tickers ending in UP', () => {
  const symbols = ['1INCH', 'JUP', 'SYRUP', '币安人生'];
  assert.deepEqual(buildCatalog(info(...symbols.map(symbol => market(symbol)))).symbols, symbols);
});
test('empty updates cannot replace the last valid catalog', () => {
  assert.throws(() => buildCatalog(info()), /empty/i);
});
test('rejects missing exchange timestamps', () => {
  assert.throws(() => buildCatalog({ symbols: [market('BTC')] }));
});
test('refresh accepts a valid exchange response', async () => {
  const data = info(market('ETH'));
  assert.deepEqual(await fetchCatalog('https://example.invalid', response(data)), { ...buildCatalog(data), apiOrigin: snapshot.apiOrigin });
});
test('refresh rejects HTTP errors before parsing', async () => {
  await assert.rejects(fetchCatalog('https://example.invalid', response(info(market('ETH')), false)));
});
test('a valid update replaces the snapshot with the new catalog', async t => {
  const target = catalogFile(t);
  const data = info(...['ETH', 'BTC', 'SOL', 'XRP'].map(symbol => market(symbol)));
  await updateCatalog('https://example.invalid', target, { fetcher: response(data) });
  assert.deepEqual(JSON.parse(readFileSync(target)), { ...buildCatalog(data), apiOrigin: snapshot.apiOrigin });
});
test('a truncated response keeps the previous snapshot', async t => {
  const target = catalogFile(t);
  const fetcher = response(info(...['AAVE', 'BTC', 'JUP'].map(symbol => market(symbol))));
  t.mock.method(console, 'warn', () => {});
  await updateCatalog('https://example.invalid', target, { optional: true, fetcher });
  await assert.rejects(updateCatalog('https://example.invalid', target, { fetcher }), /3 symbols, down from 5/);
  assert.deepEqual(JSON.parse(readFileSync(target)), snapshot);
});
test('a missing or damaged snapshot can be rebuilt', async t => {
  const target = catalogFile(t);
  for (const reset of [() => rmSync(target), () => writeFileSync(target, '{broken')]) {
    reset();
    await updateCatalog('https://example.invalid', target, { fetcher: response(info(market('ETH'))) });
    assert.deepEqual(JSON.parse(readFileSync(target)).symbols, ['ETH']);
  }
});
test('builds keep the previous snapshot on network failure or missing configuration', async t => {
  const target = catalogFile(t);
  await updateCatalog('https://example.invalid', target, { optional: true, fetcher: offline });
  await updateCatalog('', target, { optional: true, fetcher: offline });
  assert.deepEqual(JSON.parse(readFileSync(target)), snapshot);
});
test('a manual refresh reports missing configuration and empty results', async t => {
  const target = catalogFile(t);
  await assert.rejects(updateCatalog('', target), /VITE_BINANCE_API_BASE/);
  await assert.rejects(updateCatalog('https://example.invalid', target, { fetcher: response(info()) }), /empty/i);
  assert.deepEqual(JSON.parse(readFileSync(target)), snapshot);
});
const day = 86400000;
const start = Date.UTC(2021, 10, 10);
const templates = [
  { cycle_number: 4, cycle_name: 'Cycle 2021', peak_date: '2021-11-10', peak_price: 64000 },
  { cycle_number: 5, cycle_name: 'Current Cycle (2025)', peak_date: '2025-10-06' },
];
const manifest = { coins: [{...existing[0], coin_id: 'bitcoin', cycles: templates}, existing[1]] };
const extra = mergeCatalog(manifest, snapshot).coins[2];
const candle = (x, price = 2) => [start + x * day, '2', '4', '1', String(price)];
const pages = (...results) => {
  const requests = [];
  const fetcher = async (url, options) => {
    requests.push({ params: url.searchParams, signal: options.signal });
    return response(results.shift())();
  };
  return { requests, fetcher };
};

async function dashboard(t, ...results) {
  globalThis.window = { __DASHBOARD_MANIFEST__: manifest };
  globalThis.ALL_DATA = {};
  t.after(() => {
    delete globalThis.window;
    delete globalThis.ALL_DATA;
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.pathname?.endsWith('binance-usdt.json')) return response(snapshot)();
    requests.push(String(url));
    const data = results.shift();
    if (data instanceof Error) throw data;
    return response(data)();
  });
  const loader = await import('../public/legacy/dist/chart-lazy-load.js');
  await loader.initializeCatalog();
  return { loader, requests };
}

test('one menu preserves the original references, ranks and order and appends unique tickers', () => {
  const result = mergeCatalog(manifest, snapshot);
  assert.equal(result.coins[0], manifest.coins[0]);
  assert.equal(result.coins[1], manifest.coins[1]);
  assert.deepEqual(result.coins.slice(2).map(c => c.symbol), ['AAVE', 'JUP', '币安人生']);
  assert.equal(manifest.coins.length, 2);
  assert.equal(extra.coin_id, 'binance:AAVE');
  assert.equal(extra.name, 'AAVE/USDT');
});
test('Binance numbers start after deduplication and never replace market ranks', () => {
  const db = { coins: [{ symbol: 'BTC', rank: 1 }, { symbol: 'ZEC', rank: 999 }] };
  const { coins } = mergeCatalog(db, { ...snapshot, symbols: ['BTC', '0G', '0g', null, 'ZEC', '1INCH', '牛来'] });
  assert.deepEqual(coins.map(c => c.binanceNumber), [undefined, undefined, '#B001', '#B002', '#B003']);
  assert.deepEqual(coins.map(c => c.rank), [1, 999, undefined, undefined, undefined]);
});
test('searching or extending a merged menu preserves its assigned numbers', () => {
  const merged = mergeCatalog(manifest, snapshot);
  const expanded = mergeCatalog(merged, { ...snapshot, symbols: ['JUP', 'NEW'] });
  assert.equal(expanded.coins.find(c => c.symbol === 'JUP').binanceNumber, '#B002');
  assert.equal(expanded.coins.at(-1).binanceNumber, '#B004');
});
test('Binance numbers pad to three digits without truncating longer lists', () => {
  const symbols = Array.from({ length: 1000 }, (_, i) => 'TOKEN' + i);
  const added = mergeCatalog(manifest, { ...snapshot, symbols }).coins.slice(manifest.coins.length);
  assert.deepEqual([8, 9, 98, 99, 528, 998, 999].map(i => added[i].binanceNumber),
    ['#B009', '#B010', '#B099', '#B100', '#B529', '#B999', '#B1000']);
});
test('merging again never adds duplicates or markup from catalog symbols', () => {
  const original = mergeCatalog(manifest, snapshot);
  const updated = mergeCatalog(original, { ...snapshot, symbols: [...snapshot.symbols, '<img>', 'invalid!', null] });
  assert.deepEqual(updated.coins, original.coins);
});
test('uses BTC peak dates without copying the BTC price', () => {
  assert.equal(extra.cycles[0].peak_date, templates[0].peak_date);
  assert.equal(extra.cycles[0].peak_price, undefined);
  assert.equal(extra.cycles[0].next_peak_date, templates[1].peak_date);
});
test('missing or invalid catalogs leave the dashboard intact', async () => {
  assert.equal(mergeCatalog(manifest, null), manifest);
  assert.equal(mergeCatalog(manifest, {}), manifest);
  assert.equal(mergeCatalog(null, snapshot), null);
  await assert.rejects(loadCatalog(offline));
  await assert.rejects(loadCatalog(response(snapshot, false)));
  assert.deepEqual(await loadCatalog(response(snapshot)), snapshot);
});
test('one original list and no secondary Binance section', () => {
  const shell = readFileSync(new URL('../public/legacy/chart-shell-v2.html', import.meta.url), 'utf8');
  assert.match(shell, /class="coin-list" id="coinList"/);
  assert.doesNotMatch(shell, /binanceMenu|binanceSymbols|Listings only/);
});
test('converts Binance daily OHLC to the existing percentage scale with actual UTC day gaps', async () => {
  const cycle = await loadBinanceCycle(extra, 4, response([candle(0), candle(2, 3)]));
  assert.equal(cycle.peak_price, 2);
  assert.deepEqual(cycle.data, [
    { x: 0, date: '2021-11-10', close: 100, high: 200, low: 50 },
    { x: 2, date: '2021-11-12', close: 150, high: 200, low: 50 },
  ]);
  assert.deepEqual(cycle.box_zones, []);
});
test('requests USDT daily candles up to but excluding the next peak', async () => {
  const { fetcher, requests } = pages([candle(0)]);
  await loadBinanceCycle(extra, 4, fetcher);
  const params = requests[0].params;
  assert.equal(params.get('symbol'), 'AAVEUSDT');
  assert.equal(params.get('interval'), '1d');
  assert.equal(Number(params.get('startTime')), start);
  assert.equal(Number(params.get('endTime')), Date.parse('2025-10-06') - 1);
});
test('more than 1,000 candles are loaded without duplicating the boundary', async () => {
  const { fetcher, requests } = pages(Array.from({ length: 1000 }, (_, x) => candle(x)), [candle(1000)]);
  const cycle = await loadBinanceCycle(extra, 4, fetcher);
  assert.equal(cycle.data.length, 1001);
  assert.equal(Number(requests[1].params.get('startTime')), start + 1000 * day);
});
test('new listings keep the true day offset and disclose their own baseline', async () => {
  const cycle = await loadBinanceCycle(extra, 4, response([candle(321)]));
  assert.equal(cycle.data[0].x, 321);
  assert.match(cycle.cycle_name, /first close/i);
  assert.equal(cycle.peak_date, '2021-11-10');
});
test('a cycle without a name is shown by its number', async () => {
  const unnamed = { ...extra, cycles: [{ cycle_number: 4, peak_date: '2021-11-10' }] };
  assert.equal((await loadBinanceCycle(unnamed, 4, response([candle(0)]))).cycle_name, 'Cycle 4');
});
test('empty periods never invent a series or price', async () => {
  const cycle = await loadBinanceCycle(extra, 4, response([]));
  assert.deepEqual(cycle.data, []);
  assert.equal(cycle.peak_price, null);
});
test('rejects failed requests and malformed payloads', async () => {
  await assert.rejects(loadBinanceCycle(extra, 4, response([], false)));
  await assert.rejects(loadBinanceCycle(extra, 4, response({ error: 1 })));
  await assert.rejects(loadBinanceCycle(extra, 9, offline));
});
test('skips invalid prices, duplicates and candles outside the cycle', async () => {
  const cycle = await loadBinanceCycle(extra, 4, response([null, candle(-1), candle(0), candle(0), candle(1, 0), candle(3000)]));
  assert.equal(cycle.data.length, 1);
});
test('each kind of malformed candle is dropped on its own', async () => {
  const time = start + day;
  const bad = {
    'half a day': [time + day / 2, '2', '4', '1', '2'], 'time zero': [0, '2', '4', '1', '2'], 'not a time': ['x', '2', '4', '1', '2'],
    'time out of range': [8.64e15 + day, '2', '4', '1', '2'],
    'high below close': [time, '2', '2.5', '1', '3'], 'low above open': [time, '2', '4', '2.5', '3'],
    'zero low': [time, '2', '4', '0', '2'], 'infinite high': [time, '2', 'Infinity', '1', '2'], 'an object': { time },
  };
  for (const [name, row] of Object.entries(bad)) assert.deepEqual(await loadBinancePrices(extra, undefined, response([row])), [], name);
  assert.deepEqual(await loadBinancePrices(extra, undefined, response([[time, '2', '2', '2', '2']])), [{ date: '2021-11-11', open: 2, high: 2, low: 2, close: 2 }]);
});
test('a candle that opens at this very moment is included', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: start + 2 * day });
  const today = { ...extra, cycles: [{ ...templates[0], peak_date: '2021-11-12', next_peak_date: undefined }] };
  const number = templates[0].cycle_number;
  assert.deepEqual((await loadBinanceCycle(today, number, response([candle(2)]))).data.map(point => point.x), [0]);
});
test('the last day a date can hold is still a day', async () => {
  assert.equal((await loadBinancePrices(extra, undefined, response([[8.64e15, '2', '4', '1', '2']]))).length, 1);
});
test('cycles are ordered by peak date, and the last hour before the next peak stays in the old one', async () => {
  const mixed = { coins: [{ symbol: 'BTC', coin_id: 'btc', cycles: [templates[1], { cycle_number: 9, peak_date: 'unknown' }, templates[0]] }] };
  const coin = mergeCatalog(mixed, snapshot).coins[1];
  assert.deepEqual(coin.cycles.map(cycle => [cycle.cycle_number, cycle.next_peak_date]), [[4, '2025-10-06'], [5, undefined]]);
  const last = (Date.UTC(2025, 9, 6) - start) / day;
  const cycle = await loadBinanceCycle(coin, 4, response([candle(last - 1), candle(last)]));
  assert.deepEqual(cycle.data.map(point => point.x), [last - 1]);
});
test('the mobile price view uses raw daily prices with the same market and abort support', async () => {
  const { fetcher, requests } = pages([candle(0)]);
  const controller = new AbortController();
  const rows = await loadBinancePrices(extra, controller.signal, fetcher);
  assert.deepEqual(rows, [{ date: '2021-11-10', open: 2, high: 4, low: 1, close: 2 }]);
  assert.equal(requests[0].params.get('limit'), '90');
  assert.equal(requests[0].params.has('startTime'), false);
  controller.abort();
  assert.ok(requests[0].signal.aborted);
});

test('selecting an additional coin uses the shared cycle cache and never queries a synthetic DB id', async t => {
  const { loader, requests } = await dashboard(t, [candle(0)]);
  assert.equal(loader.getManifestCoins().length, 5);
  assert.deepEqual(requests, []);
  const select = () => loader.ensureCycleLoaded(extra.coin_id, 4);
  await Promise.all([select(), select()]);
  await select();
  assert.equal(requests.length, 1);
  assert.match(requests[0], /\/api\/v3\/klines\?symbol=AAVEUSDT/);
  assert.equal(loader.getCycleStatus(extra.coin_id, 4), 'loaded');
  assert.equal(ALL_DATA[extra.coin_id].cycles[0].data[0].close, 100);
});
test('a failed Binance cycle can be retried without changing existing selections', async t => {
  const { loader } = await dashboard(t, new Error('offline'), [candle(0)]);
  await assert.rejects(loader.ensureCycleLoaded(extra.coin_id, 4), /offline/);
  assert.equal(loader.getCycleStatus(extra.coin_id, 4), 'error');
  await loader.ensureCycleLoaded(extra.coin_id, 4);
  assert.equal(loader.getCycleStatus(extra.coin_id, 4), 'loaded');
});
test('original symbols still use the dashboard provider after merging', async t => {
  const { loader, requests } = await dashboard(t);
  const asked = [];
  window.__fetchCycleData_frontend = async (...args) => {
    asked.push(args);
    return { cycle: { cycle_number: 4, data: [{ x: 0, close: 100 }] } };
  };
  await loader.ensureCycleLoaded('bitcoin', 4);
  assert.deepEqual(asked, [['bitcoin', 4]]);
  assert.deepEqual(requests, []);
  assert.equal(loader.getCycleStatus('bitcoin', 4), 'loaded');
});
test('a refreshed manifest uniquely prioritizes newly added DB symbols', async t => {
  const { loader } = await dashboard(t);
  const dbCoin = { coin_id: 'aave', symbol: 'AAVE' };
  window.__DASHBOARD_MANIFEST__ = { coins: [...manifest.coins, dbCoin] };
  assert.equal(loader.findManifestCoin(extra.coin_id), null);
  assert.equal(loader.getManifestCoins()[2], dbCoin);
});
