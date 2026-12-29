import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';

// The shipped scripts run directly; only the DOM is replaced.
const classes = () => {
  const names = new Set();
  return { add: n => names.add(n), remove: n => names.delete(n), contains: n => names.has(n),
    toggle: n => (names.has(n) ? names.delete(n) : names.add(n)) };
};
const element = () => ({
  style: {}, dataset: {}, children: [], classList: classes(), checked: false, disabled: false, innerHTML: '',
  appendChild(child) { this.children.push(child); }, addEventListener() {}, contains: () => false,
});
let page = {};
const windowClicks = [];
globalThis.window = { addEventListener: (type, run) => { if (type === 'click') windowClicks.push(run); } };
globalThis.document = { getElementById: id => page[id] ?? null, createElement: element, querySelectorAll: () => [] };
globalThis.ALL_DATA = {};
const { chartState } = await import('../public/legacy/dist/chart-logic.js');
const loader = await import('../public/legacy/dist/chart-lazy-load.js');
const ui = await import('../public/legacy/dist/chart-ui.js');

const options = {
  chkRange: ['showHighLow', 'toggleHighLow'], chkBox: ['showBoxZone', 'toggleBoxZone'],
  chkBearBull: ['showPrediction', 'toggleBearBull'], chkSubBox: ['showSubBox', 'toggleSubBox'], chkBB: ['showBB', 'toggleBB'],
};
beforeEach(t => {
  t.mock.method(console, 'log', () => {});
  page = Object.fromEntries([...Object.keys(options), 'chkExtendedForecast', 'cycleToggles', 'showDropdownMenu', 'showDropdownContainer']
    .map(id => [id, element()]));
  for (const key of Object.keys(ALL_DATA)) delete ALL_DATA[key];
  Object.assign(window, { __DASHBOARD_LOAD_STATE__: null, __DASHBOARD_MANIFEST__: null });
  for (const [state] of Object.values(options)) chartState[state] = false;
  chartState.showExtendedForecast = false;
  chartState.selectedCoins = [];
});

for (const [id, [state, toggle]] of Object.entries(options)) {
  test(`the ${id} checkbox controls only its own option and redraws`, () => {
    page[id].checked = true;
    window[toggle]();
    const on = Object.values(options).map(([name]) => name).filter(name => chartState[name]);
    assert.deepEqual(on, [state]);
    for (const other of Object.keys(options)) assert.equal(page[other].checked, other === id);
    assert.equal(console.log.mock.calls.filter(call => /drawChart/.test(call.arguments[0])).length, 1);
    page[id].checked = false;
    window[toggle]();
    assert.equal(chartState[state], false);
  });
}
test('the extended forecast needs the prediction and is cleared with it', () => {
  page.chkExtendedForecast.checked = true;
  window.toggleExtendedForecast();
  assert.equal(chartState.showExtendedForecast, false);
  page.chkBearBull.checked = true;
  window.toggleBearBull();
  assert.equal(page.chkExtendedForecast.disabled, false);
  page.chkExtendedForecast.checked = true;
  window.toggleExtendedForecast();
  assert.equal(chartState.showExtendedForecast, true);
  page.chkBearBull.checked = false;
  window.toggleBearBull();
  assert.equal(chartState.showExtendedForecast, false);
  assert.equal(page.chkExtendedForecast.checked, false);
  assert.equal(page.chkExtendedForecast.disabled, true);
});
test('the options menu closes on a click outside, not inside', () => {
  const menu = page.showDropdownMenu.classList;
  const click = () => windowClicks.forEach(run => run({ target: {} }));
  window.toggleShowDropdown();
  page.showDropdownContainer.contains = () => true;
  click();
  assert.equal(menu.contains('show'), true);
  page.showDropdownContainer.contains = () => false;
  click();
  assert.equal(menu.contains('show'), false);
});

const cycle = (number, extra = {}) => ({ cycle_number: number, data: [{ x: 0, close: 100 }], ...extra });
test('without a manifest the menu is built from the loaded data', () => {
  ALL_DATA.btc = { symbol: 'BTC', name: 'Bitcoin', rank: 1, cycles: [cycle(4)] };
  assert.deepEqual(loader.getManifestCoins(), [
    { coin_id: 'btc', symbol: 'BTC', name: 'Bitcoin', rank: 1, cycles: ALL_DATA.btc.cycles }]);
  assert.equal(loader.isCycleAvailable('btc', 4), true);
  assert.equal(loader.isCycleAvailable('btc', 5), false);
});
test('cycle names prefer the manifest, then loaded data, then a number', () => {
  window.__DASHBOARD_MANIFEST__ = { coins: [{ coin_id: 'btc', cycles: [{ cycle_number: 5, cycle_name: 'Current' }, { cycle_number: 4 }] }] };
  ALL_DATA.btc = { cycles: [cycle(5, { cycle_name: 'Old name' }), cycle(4, { cycle_name: 'Loaded' })] };
  assert.deepEqual([5, 4, 3].map(n => loader.getCycleDisplayName('btc', n)), ['Current', 'Loaded', 'Cycle 3']);
});
test('the newest cycle opens by default and unknown default coins are ignored', () => {
  chartState.selectedCoins = ['btc'];
  window.__DASHBOARD_MANIFEST__ = { default_coin_id: 'gone', coins: [{ coin_id: 'btc', cycles: [{ cycle_number: 3 }, { cycle_number: 5 }, { cycle_number: 4 }] }] };
  ui.initDefaults();
  assert.deepEqual(chartState.selectedCoins, ['btc']);
  assert.deepEqual([...chartState.activeCycles], [5]);
});
test('a missing default cycle opens the newest one instead of cycle zero', () => {
  window.__DASHBOARD_MANIFEST__ = { default_coin_id: 'btc', default_cycle_number: null,
    coins: [{ coin_id: 'btc', cycles: [] }, { coin_id: 'eth', cycles: [{ cycle_number: 5 }] }] };
  ui.initDefaults();
  assert.deepEqual([...chartState.activeCycles], [5]);
  window.__DASHBOARD_MANIFEST__.default_cycle_number = 4;
  ui.initDefaults();
  assert.deepEqual([...chartState.activeCycles], [4]);
});
test('cycle buttons report loading, empty and failed cycles', async () => {
  let finish;
  window.__fetchCycleData_frontend = (_, number) => number === 5
    ? new Promise(resolve => { finish = resolve; }) : Promise.reject(new Error('offline'));
  window.__DASHBOARD_MANIFEST__ = { coins: [{ coin_id: 'btc', cycles: [3, 4, 5].map(n => ({ cycle_number: n })) }] };
  ALL_DATA.btc = { cycles: [cycle(3, { data: [] })] };
  loader.initLoadStateFromInitial();
  chartState.selectedCoins = ['btc'];
  chartState.activeCycles = new Set([5]);
  const pending = loader.ensureCycleLoaded('btc', 5, false);
  await assert.rejects(loader.ensureCycleLoaded('btc', 4, false), /offline/);
  const labels = () => { ui.buildCycleToggles(); return page.cycleToggles.children.splice(0).map(button => button.textContent); };
  assert.deepEqual(labels(), ['CYCLE 3 EMPTY', 'CYCLE 4 ERROR', 'CYCLE 5 LOADING']);
  finish({ cycle: cycle(5) });
  await pending;
  assert.equal(labels()[2], 'CYCLE 5');
});
test('a reloaded cycle replaces the old copy instead of duplicating it', async () => {
  window.__DASHBOARD_MANIFEST__ = { coins: [{ coin_id: 'eth', symbol: 'ETH', name: 'Ethereum', rank: 2, cycles: [{ cycle_number: 5 }] }] };
  ALL_DATA.eth = { cycles: [cycle(5, { data: [] }), cycle(4)] };
  window.__fetchCycleData_frontend = async () => ({ cycle: cycle(5) });
  await loader.ensureCycleLoaded('eth', 5, false);
  assert.deepEqual(ALL_DATA.eth.cycles.map(c => [c.cycle_number, c.data.length]), [[5, 1], [4, 1]]);
  ALL_DATA.eth = { cycles: null };
  window.__DASHBOARD_LOAD_STATE__ = null;
  await loader.ensureCycleLoaded('eth', 5, false);
  assert.equal(ALL_DATA.eth.cycles.length, 1);
  delete ALL_DATA.eth;
  window.__DASHBOARD_LOAD_STATE__ = null;
  await loader.ensureCycleLoaded('eth', 5, false);
  assert.deepEqual(ALL_DATA.eth, { symbol: 'ETH', name: 'Ethereum', rank: 2, cycles: [cycle(5)] });
});
