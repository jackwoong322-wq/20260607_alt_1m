import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { build } from 'esbuild';

// --- The real dataFetcher on Supabase rows. Filters, order and pages are recorded or applied. ---
async function dataFetcher(tables, configured = true) {
  const requests = [];
  const orders = [];
  const signals = [];
  globalThis.supabaseTable = name => {
    const filters = {};
    let sort, limit;
    const matching = () => (tables[name] ?? []).filter(row => Object.entries(filters).every(([key, value]) => row[key] === value));
    const query = {
      select: () => query, order: (column, options) => { orders.push([name, column, options?.ascending]); sort = { column, sign: options?.ascending === false ? -1 : 1 }; return query; },
      limit: count => { limit = count; return query; },
      abortSignal: async signal => {
        signals.push(signal);
        if (tables.fail) return { data: null, error: { message: 'no access' } };
        const rows = matching().sort((a, b) => sort.sign * (a[sort.column] < b[sort.column] ? -1 : 1));
        return { data: tables[name] ? rows.slice(0, limit) : null, error: null };
      },
      eq: (column, value) => { filters[column] = value; return query; },
      range: async (from, to) => {
        requests.push([name, from, to]);
        if (name in tables && !tables[name]) return { data: null, error: null };
        return { data: matching().slice(from, to + 1), error: null };
      },
    };
    return query;
  };
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../src/lib/dataFetcher.ts', import.meta.url))],
    bundle: true, write: false, format: 'esm', define: { 'import.meta.env': '{}' }, logLevel: 'silent',
    plugins: [{ name: 'supabase', setup(b) {
      b.onResolve({ filter: /supabaseClient$/ }, () => ({ path: 'supabase', namespace: 'stub' }));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
        contents: `export const isSupabaseConfigured = ${configured}; export const supabase = { from: name => supabaseTable(name) };`,
      }));
    } }],
  });
  const module = await import('data:text/javascript;base64,' + Buffer.from(`${outputFiles[0].text}\n//${Math.random()}`).toString('base64'));
  return { ...module, requests, orders, signals };
}
const key = { coin_id: 'bitcoin', cycle_number: 5 };
const day = (x, close = 100) => ({ ...key, days_since_peak: x, close_rate: close, high_rate: close + 1, low_rate: close - 1,
  timestamp: '2025-10-06T00:00:00', cycle_name: 'Current Cycle (2025)', peak_date: '2025-10-06', peak_price: 125000 });
const box = (index, start, end, extra = {}) => ({ ...key, box_index: index, start_x: start, end_x: end, hi: 101, lo: 99,
  hi_day: start, lo_day: end, range_pct: 2.04, phase: 'BULL', result: 'UP', is_prediction: 0, is_completed: 1, ...extra });
const load = async tables => (await (await dataFetcher(tables)).fetchCycleData('bitcoin', 5)).cycle;

test('a cycle longer than one database page is loaded completely', async () => {
  const data = await dataFetcher({ alt_cycle_data: Array.from({ length: 1426 }, (_, x) => day(x)) });
  const { cycle } = await data.fetchCycleData('bitcoin', 5);
  assert.equal(cycle.data.length, 1426);
  assert.equal(cycle.data.at(-1).x, 1425);
  assert.deepEqual(data.requests.filter(([table]) => table === 'alt_cycle_data').map(([, from]) => from), [0, 1000]);
});
test('every table is read to its end around the page limit', async () => {
  const rows = {
    alt_cycle_data: day, coin_analysis_results: x => box(x, x, x),
    coin_prediction_paths: x => ({ ...key, scenario: 'bull', day_x: x, value: 1 }),
    coin_prediction_peaks: x => ({ ...key, peak_type: 'PEAK', predicted_day: x, predicted_value: 1 }),
  };
  // The value that tells the rows apart, so a repeated or missing row is noticed.
  const ids = cycle => [cycle?.data.map(row => row.x), cycle?.box_zones.map(row => row.boxIndex), cycle?.prediction_paths.bull.map(row => row.x), cycle?.peak_predictions.map(row => row.day_x)];
  for (const count of [0, 1, 999, 1000, 1001]) {
    const tables = Object.fromEntries(Object.entries(rows).map(([name, row]) => [name, Array.from({ length: count }, (_, x) => row(x))]));
    const cycle = await load(tables);
    assert.deepEqual(ids(cycle).map(list => list ?? []), Array(4).fill(Array.from({ length: count }, (_, x) => x)), String(count));
  }
  assert.deepEqual((await load({ alt_cycle_data: [day(0)], coin_analysis_results: null })).box_zones, []);
});
test('without a database the sample file supplies coins and cycles', async t => {
  const sample = { bitcoin: { symbol: 'btc', name: 'Bitcoin', rank: 7, cycles: [{ cycle_number: 4 }, { cycle_number: 5 }] }, other: {} };
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => sample }));
  const data = await dataFetcher({}, false);
  const { coins } = await data.fetchDashboardManifest();
  assert.deepEqual(coins.map(({ coin_id, symbol, name, rank }) => [coin_id, symbol, name, rank]), [['bitcoin', 'BTC', 'Bitcoin', 7], ['other', 'OTHER', 'other', 2]]);
  const cycle = async (id, number) => (await data.fetchCycleData(id, number)).cycle;
  assert.deepEqual([await cycle('bitcoin', 4), await cycle('BTC', 5), await cycle('bitcoin', 9), await cycle('none', 5)], [{ cycle_number: 4 }, { cycle_number: 5 }, null, null]);
});
test('prices, dates and the peak are taken from the requested cycle only', async () => {
  const cycle = await load({ alt_cycle_data: [day(0, 100.123456), { ...day(0), cycle_number: 4 }, { ...day(0), coin_id: 'ethereum' }] });
  assert.deepEqual(cycle.data, [{ x: 0, close: 100.1235, high: 101.1235, low: 99.1235, date: '2025-10-06' }]);
  assert.deepEqual([cycle.cycle_name, cycle.peak_date, cycle.peak_price], ['Current Cycle (2025)', '2025-10-06', 125000]);
});
test('boxes and forecasts of other coins and cycles stay out', async () => {
  const mixed = row => [row(1), { ...row(2), coin_id: 'ethereum' }, { ...row(3), cycle_number: 4 }];
  const cycle = await load({
    alt_cycle_data: [day(0)], coin_analysis_results: mixed(n => box(n, 0, 5)),
    coin_prediction_paths: mixed(n => ({ ...key, scenario: 'bull', day_x: n, value: n })),
    coin_prediction_peaks: mixed(n => ({ ...key, peak_type: 'PEAK', predicted_value: n, predicted_day: n })),
  });
  assert.deepEqual([cycle.box_zones.map(zone => zone.boxIndex), cycle.prediction_paths.bull, cycle.peak_predictions],
    [[1], [{ x: 1, value: 1 }], [{ type: 'PEAK', value: 1, day_x: 1 }]]);
});
test('prediction paths are split by scenario and peaks keep their day', async () => {
  const cycle = await load({
    coin_prediction_paths: [{ ...key, scenario: 'Bull', day_x: 10, value: 120 }, { ...key, scenario: 'bear', day_x: 11, value: 30 }],
    coin_prediction_peaks: [{ ...key, peak_type: 'PEAK', predicted_value: 147, predicted_day: 1397 }],
  });
  assert.deepEqual(cycle.prediction_paths, { bull: [{ x: 10, value: 120 }], bear: [{ x: 11, value: 30 }] });
  assert.deepEqual(cycle.peak_predictions, [{ type: 'PEAK', value: 147, day_x: 1397 }]);
});
test('only the unfinished recorded box takes the phase of the first forecast box', async () => {
  const cycle = await load({ alt_cycle_data: [day(0)], coin_analysis_results: [
    box(0, 0, 10), box(1, 11, 20, { is_completed: 0, result: 'BULL_ACTIVE' }), box(2, 21, 30, { is_prediction: 1, phase: 'BEAR', result: 'PRED_BEAR', is_completed: 0 }),
  ] });
  assert.deepEqual(cycle.box_zones.map(zone => [zone.phase, zone.result]), [['BULL', 'UP'], ['BEAR', 'BEAR_ACTIVE'], ['BEAR', 'PRED_BEAR']]);
  assert.equal(cycle.box_zones[0].rangePct, '2.0');
});
test('sub-boxes carry the number of their parent box, including the first', async () => {
  const cycle = await load({
    alt_cycle_data: Array.from({ length: 20 }, (_, x) => day(x, x < 10 ? 100 : 120)),
    coin_analysis_results: [box(0, 0, 19, { is_completed: 0, result: 'BULL_ACTIVE' })],
  });
  assert.deepEqual(cycle.sub_boxes.map(item => [item.parentBoxIndex, item.subBoxLabel, item.startX, item.endX, item.is_completed]),
    [[0, 'A', 0, 9, 1], [0, 'B', 10, 19, 0]]);
  assert.deepEqual([cycle.sub_boxes[0].upper, cycle.sub_boxes[0].lower], [101, 99]);
  const [candidate] = cycle.sub_box_candidates;
  assert.deepEqual([candidate.parentBoxIndex, candidate.subBoxLabel, candidate.startX, candidate.endX], [0, 'C', 20, 26]);
});
test('finished boxes get no forecast candidate', async () => {
  const cycle = await load({ alt_cycle_data: Array.from({ length: 20 }, (_, x) => day(x)), coin_analysis_results: [box(3, 0, 19)] });
  assert.deepEqual(cycle.sub_boxes.map(item => item.parentBoxIndex), [3]);
  assert.deepEqual(cycle.sub_box_candidates, []);
});
test('the default coin is Bitcoin on its current cycle, and nothing is requested when it has none', async () => {
  const coins = [{ id: 'ethereum', symbol: 'eth', name: 'Ethereum', rank: 1 }, { id: 'bitcoin', symbol: 'btc', name: 'Bitcoin', rank: 2 }];
  const summary = [4, 6].map(cycle_number => ({ coin_id: 'bitcoin', cycle_number, cycle_name: cycle_number === 4 ? 'Current Cycle' : 'Cycle' }));
  const { manifest } = await (await dataFetcher({ coins, alt_cycle_summary: summary })).fetchDashboardSnapshot();
  assert.deepEqual([manifest.default_coin_id, manifest.default_cycle_number], ['bitcoin', 4]);
  const empty = await dataFetcher({ coins });
  const snapshot = await empty.fetchDashboardSnapshot();
  assert.equal(snapshot.manifest.default_cycle_number, null);
  assert.deepEqual(snapshot.initial.data.bitcoin.cycles, []);
  assert.ok(empty.requests.every(([table]) => table !== 'alt_cycle_data'));
});

test('the sub-box forecast describes where the latest close sits', async () => {
  const role = async (closes, before = []) => {
    const rows = [...before, ...closes].map(([close, high = 101, low = 99], x) => ({ ...day(x), close_rate: close, high_rate: high, low_rate: low }));
    const cycle = await load({ alt_cycle_data: rows, coin_analysis_results: [box(1, 0, 100, { is_completed: 0, result: 'BULL_ACTIVE' })] });
    return cycle.sub_box_candidates[0].scenarioRole;
  };
  const five = last => [[100], [100], [100], [100], [last]];
  assert.equal(await role(five(100)), 'range_continuation');
  assert.equal(await role(five(100.6)), 'upper_test');
  assert.equal(await role(five(100.5)), 'range_continuation');
  assert.equal(await role(five(99.4)), 'lower_test');
  assert.equal(await role(five(99.5)), 'range_continuation');
  // Much narrower than the box before it.
  const wide = Array.from({ length: 5 }, () => [80, 88, 72]);
  assert.equal(await role(five(100), wide), 'compression');
  assert.equal(await role(five(100), wide.map(() => [50, 50.6, 49.6])), 'range_continuation');
});
test('sub-box forecasts at the exact edge of a rule', async () => {
  const role = async rows => (await load({
    alt_cycle_data: rows.map(([high, low, close], x) => ({ ...day(x), close_rate: close, high_rate: high, low_rate: low })),
    coin_analysis_results: [box(1, 0, 100, { is_completed: 0, result: 'BULL_ACTIVE' })],
  })).sub_box_candidates[0].scenarioRole;
  const five = row => Array.from({ length: 5 }, () => row);
  assert.equal(await role(five([101, 99, 99])), 'lower_test'); // On the low, not yet a breakdown.
  assert.equal(await role(five([101, 99, 101])), 'upper_test');
  assert.equal(await role(five([100, 100, 100])), 'range_continuation');
  assert.equal(await role([...five([220, 200, 210]), ...five([107.5, 100, 103])]), 'compression'); // 7.5 is 75% of 10.
  assert.equal(await role([...five([220, 200, 210]), ...five([107.6, 100, 103])]), 'range_continuation');
  assert.equal(await role([...five([50, 50, 50]), ...five([100, 100, 100])]), 'range_continuation');
});
test('a sub-box ends only beyond its breakout level', async () => {
  const boxes = async (closes, extra = {}) => (await load({
    alt_cycle_data: closes.map((close, x) => ({ ...day(x), close_rate: close, high_rate: close, low_rate: close })),
    coin_analysis_results: [box(3, 0, 100, extra)],
  }));
  const ten = (first, last) => [...Array(5).fill(first), ...Array(5).fill(last)];
  // 0.75 percent around 400 is 397 to 403.
  for (const [last, count] of [[403, 1], [403.1, 2], [397, 1], [396.9, 2]]) assert.equal((await boxes(ten(400, last))).sub_boxes.length, count, String(last));
  assert.equal((await boxes([...Array(6).fill(100), 110, 110, 110])).sub_boxes.length, 1); // Three days are too few.
  assert.deepEqual((await boxes(ten(0, 0))).sub_boxes.map(item => item.rangePct), ['0.0']);
  assert.deepEqual((await boxes(ten(50, 50), { is_completed: 0 })).sub_box_candidates, []); // Open but not active.
  const active = { is_completed: 0, result: 'BULL_ACTIVE' };
  assert.equal((await boxes(ten(50, 50), active)).sub_box_candidates[0].parentBoxIndex, 3);
  const after = async close => (await boxes([...Array(6).fill(400), close], { ...active, end_x: 5 })).sub_box_candidates[0].scenarioRole;
  assert.deepEqual([await after(403), await after(397), await after(402.9)], ['breakout_watch', 'breakdown_watch', 'range_continuation']);
});
test('sub-box names continue after Z', async () => {
  const rows = Array.from({ length: 135 }, (_, x) => day(x, Math.floor(x / 5) % 2 ? 110 : 100));
  const { sub_boxes } = await load({ alt_cycle_data: rows, coin_analysis_results: [box(1, 0, 134)] });
  assert.deepEqual([0, 1, 25, 26].map(index => sub_boxes[index].subBoxLabel), ['A', 'B', 'Z', 'AA']);
});
test('sub-boxes count their days and accept unordered prices', async () => {
  const rows = Array.from({ length: 12 }, (_, x) => day(x)).reverse();
  const [item] = (await load({ alt_cycle_data: rows, coin_analysis_results: [box(1, 3, 9)] })).sub_boxes;
  assert.deepEqual([item.startX, item.endX, item.duration], [3, 9, 7]);
});
test('coins list their cycles from old to new, and the first coin opens without Bitcoin', async () => {
  const summary = [3, 1, 2].map(cycle_number => ({ coin_id: 'x', cycle_number, cycle_name: `Cycle ${cycle_number}` }));
  const { manifest } = await (await dataFetcher({ coins: [{ id: 'x', symbol: 'x' }], alt_cycle_summary: summary })).fetchDashboardSnapshot();
  assert.deepEqual([manifest.default_coin_id, manifest.coins[0].cycles.map(cycle => cycle.cycle_number)], ['x', [1, 2, 3]]);
  assert.equal((await (await dataFetcher({})).fetchDashboardManifest()).default_coin_id, null);
});
test('sub-boxes stay inside their box even when prices continue', async () => {
  const cycle = await load({ alt_cycle_data: Array.from({ length: 12 }, (_, x) => day(x)), coin_analysis_results: [box(1, 0, 5)] });
  assert.deepEqual(cycle.sub_boxes.map(item => [item.startX, item.endX]), [[0, 5]]);
});
test('sub-boxes report their size and the levels that end them', async () => {
  const cycle = await load({ alt_cycle_data: Array.from({ length: 6 }, (_, x) => day(x)), coin_analysis_results: [box(1, 0, 5)] });
  const [item] = cycle.sub_boxes;
  assert.deepEqual([item.duration, item.rangePct, item.pivotHighDay, item.pivotLowDay], [6, '2.0', 0, 0]);
  assert.ok(Math.abs(item.breakoutUpLevel - 101.7575) < 1e-9 && Math.abs(item.breakdownLevel - 98.2575) < 1e-9);
  const split = async close => (await load({ alt_cycle_data: Array.from({ length: 12 }, (_, x) => day(x, x < 6 ? 100 : close)), coin_analysis_results: [box(1, 0, 11)] })).sub_boxes.length;
  assert.deepEqual([await split(98.3), await split(98.2), await split(101.7), await split(101.8)], [1, 2, 1, 2]);
});
test('an open box without an end day reaches the latest price', async () => {
  const cycle = await load({ alt_cycle_data: Array.from({ length: 8 }, (_, x) => day(x)), coin_analysis_results: [box(1, 2, null)] });
  assert.deepEqual([cycle.sub_boxes[0].startX, cycle.sub_boxes[0].endX], [2, 7]);
});
test('a forecast without a direction leaves the recorded boxes alone', async () => {
  const zones = async phase => (await load({ coin_analysis_results: [box(0, 0, 5, { is_completed: 0, result: 'X' }), box(1, 6, 9, { is_prediction: 1, phase })] })).box_zones[0];
  assert.deepEqual([(await zones('SIDE')).result, (await zones('bull')).result, (await zones('BEAR')).result], ['X', 'BULL_ACTIVE', 'BEAR_ACTIVE']);
});
test('only the current cycle of a coin is marked as current', async () => {
  const summary = [4, 5].map(cycle_number => ({ coin_id: 'x', cycle_number, cycle_name: `Cycle ${cycle_number}` }));
  const { manifest } = await (await dataFetcher({ coins: [{ id: 'x', symbol: 'x' }], alt_cycle_summary: summary })).fetchDashboardSnapshot();
  assert.deepEqual(manifest.coins[0].cycles.map(cycle => [cycle.is_current, cycle.is_initially_loaded]), [[false, false], [true, true]]);
});
test('the Price tab reads the newest 90 days and reports database errors', async () => {
  const candle = (coin_id, x) => ({ coin_id, date: new Date(Date.UTC(2026, 0, 1 + x)).toISOString().slice(0, 10), close: x });
  const data = await dataFetcher({ ohlcv: Array.from({ length: 95 }, (_, x) => [candle('bitcoin', x), candle('ethereum', x + 50)]).flat() });
  const { signal } = new AbortController();
  assert.deepEqual(await data.fetchPriceCandles('bitcoin', signal), Array.from({ length: 90 }, (_, i) => candle('bitcoin', 94 - i)));
  assert.equal(data.signals[0], signal);
  assert.deepEqual(await (await dataFetcher({})).fetchPriceCandles('bitcoin'), []);
  await assert.rejects((await dataFetcher({ fail: true })).fetchPriceCandles('bitcoin'), /no access/);
});

// --- Page assembly ---
const shell = readFileSync(new URL('../public/legacy/chart-shell-v2.html', import.meta.url), 'utf8');
const { buildShell } = existsSync(new URL('../src/lib/buildShell.ts', import.meta.url)) ? await import('../src/lib/buildShell.ts') : {};
test('the injected data survives names with script tags and replacement patterns', () => {
  const name = "A$'B $& $$ </script><script>alert(1)</script><!--";
  const html = buildShell(shell, { coins: [{ name }] }, { data: { odd: { name } }, data_version: 'v1' });
  assert.equal(html.match(/<\/script>/g).length, shell.match(/<\/script>/g).length);
  const window = {};
  vm.runInNewContext(html.split('\n').filter(line => /^window\.__(?:LEGACY_CHART_DATA|DASHBOARD_\w+)__ =/.test(line)).join('\n'), { window });
  assert.equal(window.__LEGACY_CHART_DATA__.odd.name, name);
  assert.equal(window.__DASHBOARD_MANIFEST__.coins[0].name, name);
  assert.equal(window.__DASHBOARD_META__.data_version, 'v1');
});
test('a shell without the data markers is refused', () => {
  assert.throws(() => buildShell('<html></html>', {}, { data: {} }), /__LEGACY_CHART_DATA__/);
});
