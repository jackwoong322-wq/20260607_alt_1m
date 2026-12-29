import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// --- Minimal DOM: only what the coin menu touches ---
let focused;
class Element {
  constructor() {
    this.children = [];
    this.dataset = {};
    this.style = {};
    this.listeners = {};
    this.parts = {};
    this.markup = '';
    this.hidden = false;
    this.className = '';
    const names = () => this.className.split(' ').filter(Boolean);
    this.classList = {
      add: (...added) => { this.className = [...new Set([...names(), ...added])].join(' '); },
      remove: (...removed) => { this.className = names().filter(name => !removed.includes(name)).join(' '); },
      contains: name => names().includes(name),
    };
  }
  set innerHTML(value) { this.markup = value; this.children = []; this.parts = {}; }
  get innerHTML() { return this.markup; }
  appendChild(child) { this.children.push(child); }
  querySelector(selector) {
    const name = selector.slice(1);
    return this.markup.includes(`class="${name}"`) ? (this.parts[name] ??= new Element()) : null;
  }
  addEventListener(type, listener) { this.listeners[type] = listener; }
  setAttribute(name, value) { this[name] = value; }
  focus() { focused = this; }
}

const elements = { coinList: new Element(), cycleToggles: new Element(), searchInput: new Element(),
  allCoinsView: new Element(), favoriteCoinsView: new Element() };
const stored = new Map();
globalThis.localStorage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) };
globalThis.window = { addEventListener() {} };
globalThis.document = { getElementById: id => elements[id] ?? null, createElement: () => new Element() };
globalThis.ALL_DATA = {};

const draws = [];
globalThis.recordDraw = selected => draws.push(selected);
const dist = fileURLToPath(new URL('../public/legacy/dist/', import.meta.url));
// The real menu, state and loader. Only canvas drawing is replaced.
const { outputFiles } = await build({
  stdin: {
    contents: `export * from './chart-ui.js'; export { chartState } from './chart-logic.js';
      export * as loader from './chart-lazy-load.js';`,
    resolveDir: dist,
  },
  bundle: true, write: false, format: 'esm', logLevel: 'silent',
  // binance-menu resolves its catalog against import.meta.url, which a data: module cannot provide.
  define: { 'import.meta.url': JSON.stringify('https://app.invalid/legacy/binance-menu.mjs') },
  plugins: [{ name: 'draw', setup(b) {
    b.onResolve({ filter: /chart-draw\.js$/ }, () => ({ path: 'draw', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: `import { chartState } from './chart-logic.js';
        export const drawChart = () => recordDraw([...chartState.selectedCoins]);`,
      resolveDir: dist,
    }));
  } }],
});
const menu = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'));
const { chartState, loader } = menu;

const json = data => ({ ok: true, status: 200, json: async () => data });
const cycles = [{ cycle_number: 5, cycle_name: 'Current Cycle (2025)', peak_date: '2025-10-06' }];
const symbols = ['BTC', '0G', 'AAVE', ...Array.from({ length: 9 }, (_, i) => `COIN${i}`)];

beforeEach(async t => {
  draws.length = 0;
  for (const element of Object.values(elements)) element.innerHTML = '';
  elements.searchInput.value = '';
  for (const key of Object.keys(ALL_DATA)) delete ALL_DATA[key];
  ALL_DATA.btc = { cycles: [{ cycle_number: 5, data: [{ x: 0, close: 100 }] }] };
  Object.assign(window, {
    __DASHBOARD_LOAD_STATE__: null,
    __DASHBOARD_META__: { data_version: 'v1' },
    __DASHBOARD_MANIFEST__: { default_coin_id: 'btc', default_cycle_number: 5, coins: [
      { coin_id: 'btc', symbol: 'BTC', name: 'Bitcoin', rank: 1, cycles },
      { coin_id: 'odd', symbol: '<b>ODD</b>', name: '<img src=x>', cycles },
    ] },
  });
  t.mock.method(globalThis, 'fetch', async url => json(String(url).includes('klines')
    ? [[Date.UTC(2025, 9, 6), '2', '4', '1', '2']]
    : { apiOrigin: 'https://example.invalid', symbols }));
  await loader.initializeCatalog();
  loader.initLoadStateFromInitial();
  menu.initDefaults();
  menu.buildCoinList();
});

const rows = () => elements.coinList.children.filter(item => item.dataset.id);
const hint = () => elements.coinList.children.find(item => !item.dataset.id)?.textContent;
const text = (row, part) => row.querySelector('.coin-' + part).textContent;
const listed = () => rows().map(row => text(row, 'symbol'));
const row = symbol => rows().find(item => text(item, 'symbol') === symbol);
const settle = () => new Promise(resolve => setTimeout(resolve, 5));
const search = value => {
  elements.searchInput.value = value;
  elements.searchInput.listeners.input({ target: elements.searchInput });
};

test('the menu shows ranked coins first, then numbered Binance coins', () => {
  assert.deepEqual(listed().slice(0, 4), ['BTC', '<b>ODD</b>', '0G', 'AAVE']);
  assert.deepEqual(rows().slice(0, 4).map(item => text(item, 'rank')), ['#1', '#?', '#B001', '#B002']);
  assert.deepEqual(rows().slice(0, 4).map(item => text(item, 'name')), ['Bitcoin', '<img src=x>', 'USDT', 'USDT']);
});
test('coin names are never inserted as markup', () => {
  assert.ok(rows().every(item => !/<b>|<img|ODD/.test(item.innerHTML)));
});
test('a coin without a symbol or name shows empty text', () => {
  window.__DASHBOARD_MANIFEST__ = { coins: [{ coin_id: 'blank', cycles }] };
  menu.buildCoinList();
  assert.deepEqual([listed()[0], text(rows()[0], 'name'), text(rows()[0], 'rank')], ['', '', '#?']);
});
test('only the default coin starts checked', () => {
  assert.deepEqual(rows().filter(item => item.classList.contains('checked')).map(item => item.dataset.id), ['btc']);
});
for (const [query, expected] of [
  ['aave', ['AAVE']],
  ['  AAVE ', ['AAVE']],
  ['bitcoin', ['BTC']],
  ['b002', ['AAVE']],
  ['#B002', ['AAVE']],
  ['#b01', ['COIN7', 'COIN8']],
  ['#B999', []],
]) {
  test(`searching "${query}" lists ${expected.join(', ') || 'nothing'}`, () => {
    search(query);
    assert.deepEqual(listed(), expected);
    assert.equal(hint(), expected.length ? undefined : 'No coins found.');
  });
}
test('a search keeps the assigned number and returns to the top of the list', () => {
  elements.coinList.scrollTop = 500;
  search('AAVE');
  assert.equal(text(row('AAVE'), 'rank'), '#B002');
  assert.equal(elements.coinList.scrollTop, 0);
});
test('clearing the search restores every coin', () => {
  const all = listed();
  search('AAVE');
  search('');
  assert.deepEqual(listed(), all);
});
test('selecting a Binance coin adds it to the comparison after its prices load', async () => {
  row('AAVE').onclick();
  assert.deepEqual(draws, []);
  await settle();
  assert.deepEqual(draws, [['btc', 'binance:AAVE']]);
  assert.equal(ALL_DATA['binance:AAVE'].cycles[0].data[0].close, 100);
  assert.ok(row('AAVE').classList.contains('checked'));
});
test('a coin selected in a filtered list stays checked and can be removed later', async () => {
  search('AAVE');
  row('AAVE').onclick();
  await settle();
  search('');
  assert.ok(row('AAVE').classList.contains('checked'));
  row('AAVE').onclick();
  await settle();
  assert.deepEqual(chartState.selectedCoins, ['btc']);
  assert.ok(!row('AAVE').classList.contains('checked'));
});
test('picked coins move to the top in the order they were picked and return when removed', async () => {
  const original = listed();
  row('COIN3').onclick();
  row('AAVE').onclick();
  await settle();
  assert.deepEqual(listed().slice(0, 4), ['BTC', 'COIN3', 'AAVE', '<b>ODD</b>']);
  assert.equal(text(row('COIN3'), 'rank'), '#B006');
  assert.equal(listed().length, original.length);
  row('COIN3').onclick();
  row('AAVE').onclick();
  await settle();
  assert.deepEqual(listed(), original);
});
test('picking a coin keeps the scroll position and the search', async () => {
  search('coin');
  elements.coinList.scrollTop = 120;
  row('COIN5').onclick();
  await settle();
  assert.equal(elements.coinList.scrollTop, 120);
  assert.deepEqual(listed().slice(0, 3), ['BTC', 'COIN5', 'COIN0']);
  assert.ok(!listed().includes('AAVE'));
});
const star = symbol => row(symbol).querySelector('.coin-star').onclick({ stopPropagation() {} });
const view = name => elements[name].listeners.click();
test('starred coins form their own list without being selected', async t => {
  t.after(() => { search(''); view('allCoinsView'); star('AAVE'); star('COIN3'); });
  star('AAVE');
  star('COIN3');
  assert.deepEqual(chartState.selectedCoins, ['btc']);
  assert.equal(row('AAVE').querySelector('.coin-star')['aria-pressed'], 'true');
  assert.deepEqual(JSON.parse(stored.get('altcycle.favoriteCoins')), ['AAVE', 'COIN3']);
  view('favoriteCoinsView');
  assert.deepEqual(listed(), ['BTC', 'AAVE', 'COIN3']);
  assert.ok(row('BTC').classList.contains('checked'));
  assert.equal(elements.favoriteCoinsView['aria-pressed'], 'true');
  search('coin3');
  assert.deepEqual(listed(), ['COIN3']);
});
test('removing the last star leaves a hint, and ALL brings every coin back', () => {
  const all = listed();
  star('AAVE');
  assert.equal(focused, row('AAVE').querySelector('.coin-star'));
  view('favoriteCoinsView');
  star('AAVE');
  assert.equal(focused, elements.favoriteCoinsView);
  assert.equal(row('AAVE'), undefined);
  assert.deepEqual(listed(), ['BTC']);
  assert.match(hint(), /ALL/);
  view('allCoinsView');
  assert.deepEqual(listed(), all);
});
test('removing Bitcoin loads the newest cycle of the coin that is left', async t => {
  const requests = [];
  const { coins } = window.__DASHBOARD_MANIFEST__;
  window.__DASHBOARD_MANIFEST__ = { ...window.__DASHBOARD_MANIFEST__, coins: [coins[0],
    { coin_id: 'eth', symbol: 'ETH', name: 'Ethereum', cycles: [3, 4].map(n => ({ cycle_number: n, cycle_name: `Cycle ${n}`, peak_date: '2025-08-01' })) }] };
  window.__fetchCycleData_frontend = async (id, number) => {
    requests.push([id, number]);
    return { cycle: { cycle_number: number, data: [{ x: 0, close: 100 }] } };
  };
  t.after(() => { delete window.__fetchCycleData_frontend; });
  menu.buildCoinList();
  row('ETH').onclick();
  await settle();
  row('BTC').onclick();
  await settle();
  assert.deepEqual(chartState.selectedCoins, ['eth']);
  assert.deepEqual([...chartState.activeCycles], [4]);
  assert.deepEqual(requests, [['eth', 4]]);
  assert.equal(loader.getCycleStatus('eth', 4), 'loaded');
});
test('the last selected coin cannot be removed', async () => {
  row('BTC').onclick();
  await settle();
  assert.deepEqual(chartState.selectedCoins, ['btc']);
  assert.deepEqual(draws, []);
});
test('the cycle button reports a failed Binance request and the chart still draws', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  row('AAVE').onclick();
  assert.match(elements.cycleToggles.children[0].textContent, /LOADING$/);
  await settle();
  assert.match(elements.cycleToggles.children[0].textContent, /ERROR$/);
  assert.equal(draws.length, 1);
});

// --- Shell: runs the real inline module with its imports injected ---
const shell = readFileSync(new URL('../public/legacy/chart-shell-v2.html', import.meta.url), 'utf8');
const AsyncFunction = (async () => {}).constructor;
async function boot({ status, catalogCoin, parent = {} } = {}) {
  const source = shell.match(/<script type="module">([\s\S]*?)<\/script>/)[1].replaceAll('import(', 'load(');
  const order = [];
  const notice = new Element();
  const retry = new Element();
  notice.hidden = true;
  let reloads = 0;
  let price;
  const modules = {
    'mobile-chart-controls.mjs': { setupMobileChartControls() {} },
    'coin-menu-toggle.mjs': { setupCoinMenuToggle() {} },
    'chart-lazy-load.js': {
      initializeCatalog: async () => { await settle(); order.push('catalog'); },
      findManifestCoin: () => catalogCoin,
      getManifestCoins: () => ['merged'],
    },
    'chart.js': {},
    'mobile-price-chart.mjs': { setupMobilePriceChart: (_, options) => { price = options; } },
    'chart-logic.js': { chartState: { selectedCoins: ['btc', 'binance:AAVE'] } },
    'binance-menu.mjs': { loadBinancePrices: (...args) => ['binance', ...args] },
  };
  const load = async path => {
    const name = path.split('/').at(-1).split('?')[0];
    if (name === 'chart.js') order.push('chart');
    assert.ok(modules[name], `unexpected import ${path}`);
    return modules[name];
  };
  const win = {
    __DASHBOARD_META__: { cache_status: status },
    __loadLegacyChartData: async () => { order.push('data'); },
    parent: { location: { reload() { reloads++; } }, ...parent },
  };
  const doc = { getElementById: id => ({ sampleNotice: notice, retryDashboard: retry })[id] };
  await new AsyncFunction('load', 'window', 'document', 'location', 'LightweightCharts', source)(
    load, win, doc, { protocol: 'https:' }, {});
  return { order, notice, retry, price, reloads: () => reloads };
}

test('the chart starts only after dashboard data and the Binance catalog are ready', async () => {
  const { order } = await boot();
  assert.deepEqual(order, ['data', 'catalog', 'chart']);
});
test('live data hides the sample notice', async () => {
  for (const status of ['hit', 'miss', undefined]) assert.equal((await boot({ status })).notice.hidden, true);
});
test('sample data shows the notice and its button reloads the whole page', async () => {
  const { notice, retry, reloads } = await boot({ status: 'sample' });
  assert.equal(notice.hidden, false);
  retry.listeners.click();
  assert.equal(reloads(), 1);
});
test('the Price tab follows the last selected coin and lists the merged menu', async () => {
  const { price } = await boot();
  assert.equal(price.selectedCoin(), 'binance:AAVE');
  assert.deepEqual(price.coins, ['merged']);
});
test('Binance coins load their own prices and never reach the dashboard provider', async () => {
  const catalogCoin = { coin_id: 'binance:AAVE', binanceOrigin: 'https://example.invalid' };
  const { price } = await boot({ catalogCoin, parent: { __fetchPriceCandles_frontend: () => assert.fail('dashboard asked') } });
  assert.deepEqual(price.loadCandles('binance:AAVE', 'signal'), ['binance', catalogCoin, 'signal']);
});
test('original coins keep the dashboard price provider', async () => {
  const provider = (...args) => ['dashboard', ...args];
  const { price } = await boot({ catalogCoin: { coin_id: 'btc' }, parent: { __fetchPriceCandles_frontend: provider } });
  assert.deepEqual(price.loadCandles('btc', 'signal'), ['dashboard', 'btc', 'signal']);
});
test('a missing price provider reports an error', async () => {
  const { price } = await boot({ catalogCoin: { coin_id: 'btc' } });
  assert.throws(() => price.loadCandles('btc'), /unavailable/);
});
