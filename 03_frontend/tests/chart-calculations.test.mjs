import assert from 'node:assert/strict';
import test from 'node:test';
import { chartState, draw, load, moveCrosshair, page, useData } from './helpers/chart-page.mjs';

const logic = await load('chart-logic');
const { calculateBollingerBands } = await load('chart-series-bb');
const bars = rows => rows.map(([high, low, close], x) => ({ x, high, low, close, date: `day-${x}` }));
const single = (data, extra = {}) => ({ bitcoin: { symbol: 'BTC', name: 'Bitcoin', cycles: [
  { cycle_number: 5, cycle_name: 'Current', peak_date: '2025-10-06', peak_price: 1000, data, box_zones: [], ...extra }] } });
useData(() => single(bars(Array.from({ length: 25 }, () => [102, 98, 100]))));
const plain = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

// --- Boxes calculated in the browser for coins without stored boxes, such as Binance coins ---
const flat = [95, 90, 92];
const fall = [[101, 99, 100], [92, 88, 90], [82, 78, 80], [84, 79, 83], [86, 80, 85], [85, 79, 80], [84, 80, 82], [70, 66, 68]];
const rise = [[90, 80, 88], [100, 92, 98], flat, [96, 85, 90], [97, 88, 95], ...Array(12).fill(flat), [120, 110, 115],
  [118, 112, 113], [110, 100, 105], ...Array(4).fill([108, 102, 105])];
const shape = zone => [zone.phase, zone.result, zone.startX, zone.endX, zone.hi, zone.lo, zone.hiDay, zone.loDay, zone.duration, zone.rangePct];
test('falling prices form a bear box and recoveries form bull boxes', () => {
  const zones = logic.detectBoxZones(bars([...fall, ...rise]));
  assert.deepEqual(zones.map(shape), [
    ['BEAR', 'DOWN', 2, 6, 86, 78, 3, 2, 5, '10.3'],
    ['BULL', 'UP', 9, 24, 100, 85, 9, 11, 16, '17.6'],
    ['BULL', 'ACTIVE', 25, 31, 120, 100, 25, 27, 7, '20.0'],
  ]);
  assert.ok(zones.every(zone => zone.is_prediction === 0));
});
test('a box shorter than five days is ignored', () => {
  const short = fall.toSpliced(5, 1);
  assert.deepEqual(logic.detectBoxZones(bars(short)), []);
  assert.deepEqual(logic.detectBoxZones(bars([[100, 90, 95], ...Array(3).fill([94, 91, 92])])), []);
  assert.equal(logic.detectBoxZones(bars([[100, 90, 95], ...Array(4).fill([94, 91, 92])])).length, 1);
});
test('a bear box ends only below 98 percent of its low, and needs a 5 percent rebound', () => {
  const ending = close => logic.detectBoxZones(bars([...fall.slice(0, 7), [84, 60, close]]))[0];
  assert.equal(ending(76).endX, 6);
  assert.deepEqual(shape(ending(77)).slice(1, 6), ['BOTTOM', 2, 7, 86, 60]);
  const weak = fall.map(([high, low, close], x) => x > 2 && x < 7 ? [81, low, 80] : [high, low, close]);
  assert.deepEqual(logic.detectBoxZones(bars(weak)), []);
});
test('no box is invented without enough data or a pullback', () => {
  assert.deepEqual([null, [], bars([[1, 1, 1]])].map(logic.detectBoxZones), [[], [], []]);
  assert.deepEqual(logic.detectBoxZones(bars(Array.from({ length: 20 }, (_, x) => [101 + x, 99 + x, 100 + x]))), []);
});
test('detected boxes are drawn when a coin has none stored', t => {
  ALL_DATA.bitcoin.cycles[0].data = bars([...fall, ...rise]);
  assert.equal(draw(t, ['bitcoin'], [5], 'showBoxZone').count(/_bfill\d+$/), 3);
});

// --- Forecast visibility ---
const forecast = (startX, endX, result = 'PRED') => ({ startX, endX, result, is_prediction: 1 });
const visible = (zones, last) => { return [...logic.getVisiblePredictionZoneIndexes(zones, last == null ? [] : [{ x: last }])].sort(); };
test('only the running forecast and the one after it are visible', t => {
  draw(t, ['bitcoin'], [5], 'showPrediction');
  const zones = [forecast(40, 49), forecast(20, 29), { startX: 0, endX: 19, is_prediction: 0 }, forecast(30, 39), forecast(50, 60)];
  assert.deepEqual(visible(zones, 25), [1, 3]);
  assert.deepEqual(visible(zones, 20), [1, 3]);
  assert.deepEqual(visible(zones, 29), [1, 3]);
  assert.deepEqual(visible(zones, 10), [1]); // Not started yet: just the next one.
  assert.deepEqual(visible(zones, 70), [1]); // All past: the first stays as a reference.
  for (const result of ['BEAR_ACTIVE', 'BULL_ACTIVE', 'PRED_BEAR_ACTIVE', 'pred_bull_active']) {
    assert.deepEqual(visible([forecast(40, 49, result), forecast(50, 60), forecast(61, 70)], 10), [0, 1], result);
  }
  assert.deepEqual(logic.getVisiblePredictionDayRanges(zones, [{ x: 25 }]), [{ startX: 20, endX: 29 }, { startX: 30, endX: 39 }]);
  assert.equal(logic.getVisiblePredictionEndDay(zones, [{ x: 25 }]), 39);
  assert.deepEqual([19, 20, 39, 40, NaN].map(day => logic.isDayInVisiblePredictionScope(day, zones, [{ x: 25 }])), [false, true, true, false, false]);
  assert.deepEqual([0, 1, 2].map(index => logic.isZoneVisibleForPredictionScope(zones, [{ x: 25 }], index)), [false, true, true]);
  chartState.showExtendedForecast = true;
  assert.deepEqual(visible(zones, 25), [0, 1, 3, 4]);
  assert.equal(logic.getVisiblePredictionDayRanges([], []), null);
  chartState.showPrediction = false;
  assert.deepEqual(visible(zones, 25), []);
  assert.equal(logic.isDayInVisiblePredictionScope(25, zones, [{ x: 25 }]), false);
});
test('forecast paths are sorted and keep the last value of a repeated day', () => {
  assert.deepEqual(logic.sanitizePathPoints([{ x: 9, value: 1 }, { x: 2, value: 2 }, null, { x: '3', value: 3 }, { x: 9, value: 4 }]),
    [{ x: 2, value: 2 }, { x: 9, value: 4 }]);
  assert.deepEqual(logic.sanitizePathPoints(null), []);
});
test('the Bitcoin position turns to caution at 65 percent and high risk at 85 percent', () => {
  const at = day => { ALL_DATA.bitcoin.cycles[0].data = [{ x: day }]; return logic.getBtcAnchorInfo(5); };
  assert.deepEqual([237, 238, 310, 311].map(day => at(day).level), ['LOW', 'MID', 'MID', 'HIGH']);
  assert.deepEqual([at(73).progress, at(900).progress, at(900).label], [0.2, 1, 'High Risk']);
  assert.equal(logic.getBtcAnchorInfo(3).progress, 1); // An unknown cycle falls back to the current one.
  ALL_DATA.bitcoin.cycles[0].data = [];
  assert.equal(logic.getBtcAnchorInfo(5), null);
});
test('the average box count covers recorded boxes of cycles that have any', () => {
  const zones = (count, extra = {}) => Array.from({ length: count }, () => ({ phase: 'BULL', is_prediction: 0, ...extra }));
  ALL_DATA.bitcoin.cycles = [{ box_zones: [...zones(4), ...zones(9, { is_prediction: 1 }), ...zones(3, { phase: 'BEAR' })] }, { box_zones: zones(1) }, { box_zones: [] }, {}];
  assert.deepEqual(logic.getPhaseBoxStatsForSymbol('btc', 'BULL'), { avg: 2.5, max: 4 });
  assert.equal(logic.getPhaseBoxStatsForSymbol('NONE', 'BULL'), null);
  ALL_DATA.bitcoin.cycles = [{}];
  assert.equal(logic.getPhaseBoxStatsForSymbol('BTC', 'BULL'), null);
});
test('bear and bull phases split at the lowest close', () => {
  const day = (x, close) => ({ x, close });
  const falling = [100, 90, 80, 70, 60, 50, 40];
  const data = [...falling, 50, 60, 70, 80, 90].map((close, x) => day(x + 1, close));
  assert.deepEqual(logic.detectBearBull(data), [
    { type: 'BEAR', startX: 1, endX: 7, startVal: 100, endVal: 40, pct: '-60.0', days: 6 },
    { type: 'BULL', startX: 7, endX: 12, startVal: 40, endVal: 90, pct: '125.0', days: 5 },
  ]);
  // Too close to either end to count as a phase of its own.
  assert.deepEqual(logic.detectBearBull(data.slice(1, 12)).map(segment => segment.type), ['BULL']);
  assert.deepEqual(logic.detectBearBull(data.slice(0, 11)).map(segment => segment.type), ['BEAR']);
  assert.deepEqual(logic.detectBearBull([]), []);
});
test('Bollinger bands exist from the twentieth day and skip nothing', t => {
  const days = count => Array.from({ length: count }, (_, x) => ({ x, close: x % 2 ? 110 : 90, high: 111, low: 89 }));
  assert.equal(calculateBollingerBands(days(20)).length, 1);
  assert.deepEqual(calculateBollingerBands(null), []);
  ALL_DATA.bitcoin.cycles[0].data = days(20);
  const { series, count } = draw(t, ['bitcoin'], [5], 'showBB');
  assert.deepEqual(['upper', 'middle', 'lower'].map(band => series(`bitcoin_5_close_bb_${band}`).data), [[{ time: 19, value: 120 }], [{ time: 19, value: 100 }], [{ time: 19, value: 80 }]]);
  assert.equal(count(/_bb_/), 3);
  ALL_DATA.bitcoin.cycles[0].data = days(19);
  assert.equal(draw(t, ['bitcoin'], [5], 'showBB').count(/_bb_/), 0);
});

// --- Gaps, status and dollars ---
test('closes are drawn when a cycle has no highs and lows', t => {
  ALL_DATA.bitcoin.cycles[0].data = [{ x: 0, close: 100 }, { x: 1, close: null }, { x: 2, close: '95' }, { x: null, close: 90 }];
  const points = draw(t, ['bitcoin'], [5]).series('bitcoin_5_close').data.filter(point => 'value' in point);
  assert.deepEqual(points.map(point => [point.time, Number(point.value)]), [[0, 100], [2, 95]]);
});
test('the stats bar explains cycles that cannot be shown', t => {
  const { loadingCycles, loadError } = window.__DASHBOARD_LOAD_STATE__ ??= { loadedCycles: new Set(['bitcoin:5']), loadingCycles: new Map(), loadError: new Map() };
  ALL_DATA.bitcoin.cycles.push(...[1, 2, 3, 4].map(n => ({ cycle_number: n, cycle_name: `Cycle ${n}`, data: [] })));
  loadingCycles.set('bitcoin:1', Promise.resolve());
  loadError.set('bitcoin:2', 'offline');
  window.__DASHBOARD_LOAD_STATE__.loadedCycles.delete('bitcoin:4');
  window.__DASHBOARD_LOAD_STATE__.loadedCycles.add('bitcoin:3');
  draw(t, ['bitcoin'], [1, 2, 3, 4]);
  assert.equal(plain(page.statsBar.innerHTML),
    'CYCLE 1 Loading cycle data CYCLE 2 Failed to load cycle data CYCLE 3 No data for selected cycle CYCLE 4 Cycle data not loaded');
});
test('the current value is green from 100 percent and the legend marks Bitcoin and live cycles', t => {
  draw(t, ['bitcoin'], [5]);
  assert.match(page.statsBar.innerHTML, /stat-value up">100\.0%/);
  assert.equal(plain(page.legend.innerHTML).split(' 🟡')[0], 'BTC/USDT Based on BTC Historical Data Only Current ●LIVE Peak: 2025-10-06');
  Object.assign(ALL_DATA.bitcoin, { symbol: 'ALT' });
  Object.assign(ALL_DATA.bitcoin.cycles[0], { cycle_name: 'Cycle 2021' });
  ALL_DATA.bitcoin.cycles[0].data.at(-1).close = 99.9;
  draw(t, ['bitcoin'], [5]);
  assert.match(page.statsBar.innerHTML, /stat-value down">99\.9%/);
  assert.doesNotMatch(page.legend.innerHTML, /LIVE|Historical/);
});
test('dollar amounts lose decimals as they grow', t => {
  const zone = { boxIndex: 0, phase: 'BULL', startX: 0, endX: 24, hi: 100, lo: 50, hiDay: 1, loDay: 2, rangePct: 'x', is_prediction: 0 };
  const amounts = peak_price => {
    Object.assign(ALL_DATA.bitcoin.cycles[0], { peak_price, box_zones: [zone] });
    const series = draw(t, ['bitcoin'], [5], 'showBoxZone').series('bitcoin_5_close');
    moveCrosshair({ time: 3, point: { x: 1, y: 30 }, seriesData: new Map([[series, { value: 1 }]]) });
    const text = plain(page.crosshairTooltip.innerHTML);
    const labels = page.boxMarksOverlay.children.map(item => item.textContent).filter(item => /^H1/.test(item));
    return [...text.matchAll(/% \/ (\S+)/g)].map(match => match[1]).concat(labels[0].match(/\(([^)]*)\)/)[1], /Range 0\.0%/.test(text));
  };
  assert.deepEqual(amounts(1000), ['$1,000', '$500.00', '$1K', true]);
  assert.deepEqual(amounts(10), ['$10.00', '$5.0000', '$10', true]);
  assert.deepEqual(amounts(9), ['$9.0000', '$4.5000', '$9.18', true]);
  assert.deepEqual(amounts(0).slice(0, 2), ['-', '-']);
});
test('the tooltip hides when the pointer leaves the prices', t => {
  const series = draw(t, ['bitcoin'], [5]).series('bitcoin_5_close');
  const { crosshairTooltip: tooltip } = page;
  const show = () => moveCrosshair({ time: { day: 3 }, point: { x: 1, y: 30 }, seriesData: new Map([[series, { value: 1 }]]) });
  for (const param of [null, { time: null, point: {} }, { time: 3 }, { time: 'x', point: {} }, { time: 3, point: {}, seriesData: new Map() }]) {
    show();
    assert.equal(tooltip.style.display, 'block');
    moveCrosshair(param);
    assert.equal(tooltip.style.display, 'none');
  }
  show();
  assert.doesNotMatch(tooltip.innerHTML, /Box #/); // Boxes are described only while they are shown.
});
