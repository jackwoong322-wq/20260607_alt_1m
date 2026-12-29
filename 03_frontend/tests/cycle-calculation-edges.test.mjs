import assert from 'node:assert/strict';
import test from 'node:test';
import { chartState, draw, load, useData } from './helpers/chart-page.mjs';

const logic = await load('chart-logic');
const { addBollingerBandsSeries } = await load('chart-series-bb');
const bars = rows => rows.map(([high, low, close], x) => ({ x, high, low, close, date: `day-${x}` }));
const times = (count, row) => Array.from({ length: count }, () => row);
const zone = (startX, endX, extra = {}) => ({ boxIndex: 0, phase: 'BEAR', startX, endX, hi: 110, lo: 90, result: 'DOWN', is_prediction: 0, ...extra });
const forecast = (startX, endX) => zone(startX, endX, { is_prediction: 1, result: 'PRED' });
useData(() => ({ bitcoin: { symbol: 'BTC', name: 'Bitcoin', cycles: [
  { cycle_number: 5, cycle_name: 'Current', peak_price: 200, data: bars(times(30, [102, 98, 100])), box_zones: [zone(2, 10)] }] } }));

// --- Boxes ---
const start = [[130, 120, 125], [115, 110, 112], [106, 100, 104], [107, 101, 106]];
test('the last bear box includes its rebound day, size and range', () => {
  const [box] = logic.detectBoxZones(bars([...start, ...times(3, [106, 102, 105]), [95, 90, 98]]));
  assert.deepEqual([box.hi, box.lo, box.hiDay, box.loDay, box.duration, box.rangePct, box.result], [107, 90, 3, 2, 6, '18.9', 'BOTTOM']);
});
test('a last bear box of exactly five days counts', () => {
  const zones = logic.detectBoxZones(bars([...start, ...times(2, [106, 102, 105]), [95, 90, 98]]));
  assert.deepEqual(zones.map(box => [box.startX, box.endX, box.duration]), [[2, 6, 5]]);
});
test('a bull box takes its low from any day and its high from before that low', () => {
  const box = (...rows) => {
    const [found] = logic.detectBoxZones(bars([[90, 80, 88], [100, 92, 98], ...rows]));
    return [found.startX, found.endX, found.hi, found.hiDay, found.lo, found.loDay];
  };
  const quiet = [95, 90, 92];
  assert.deepEqual(box(...times(5, quiet), [95, 85, 90]), [1, 7, 100, 1, 85, 7]);
  assert.deepEqual(box(...times(15, quiet), [105, 85, 90]), [1, 17, 100, 1, 85, 17]);
  assert.deepEqual(box(...times(15, quiet), [100, 90, 92], [95, 85, 90]), [1, 18, 100, 1, 85, 18]);
});
test('the first of equal closes ends the bear phase', () => {
  const closes = [100, 90, 80, 70, 60, 50, 40, 40, 50, 60, 70, 80, 90];
  assert.deepEqual(logic.detectBearBull(closes.map((close, x) => ({ x, close }))).map(({ startX, endX }) => [startX, endX]), [[0, 6], [6, 12]]);
});
test('a box contains its first and last day', t => {
  draw(t, ['bitcoin'], [5], 'showBoxZone');
  assert.deepEqual([1, 2, 10, 11].map(day => logic.findBoxAtDay(day, 'bitcoin', 5)?.index), [undefined, 0, 0, undefined]);
});

// --- Forecast selection ---
const visible = (zones, last) => [...logic.getVisiblePredictionZoneIndexes(zones, last === undefined ? null : [{ x: last }])].sort();
test('the running forecast and the next one are chosen by day', t => {
  draw(t, ['bitcoin'], [5], 'showPrediction');
  assert.deepEqual(visible([forecast(20, 30), forecast(22, 29)], 29), [0, 1]); // The next one ends today.
  assert.deepEqual(visible([forecast(0, 5), forecast(20, 30)], 25), [1]);
  assert.deepEqual(visible([forecast(0, 5), forecast(40, 50)], 25), [1]);
  assert.deepEqual(visible([forecast(20, 50), forecast(20, 40), forecast(20, 30)], 25), [1, 2]); // Same start: the shorter first.
  assert.deepEqual(logic.getVisiblePredictionDayRanges([forecast(20, 40), forecast(22, 30)], [{ x: 25 }]), [{ startX: 20, endX: 40 }, { startX: 22, endX: 30 }]);
  assert.deepEqual(visible([forecast(20, 30), forecast(40, 50)]), [0]); // Without prices, just the first.
  assert.deepEqual([...logic.getVisiblePredictionZoneIndexes([forecast(20, 30), forecast(40, 50)], [])], [0]);
  assert.deepEqual([visible(null, 5), visible([], 5)], [[], []]);
  assert.equal(logic.getVisiblePredictionEndDay([forecast(20, 40), forecast(22, 30)], [{ x: 25 }]), 40);
  assert.deepEqual(logic.getVisiblePredictionDayRanges([forecast(undefined, 40), forecast(41, undefined)], [{ x: 25 }]), []);
});
test('a coin without forecast boxes has no limit when everything is shown', t => {
  draw(t, ['bitcoin'], [5], 'showPrediction', 'showExtendedForecast');
  assert.equal(logic.getVisiblePredictionDayRanges([zone(1, 9)], []), null);
  assert.equal(logic.getVisiblePredictionEndDay([zone(1, 9)], []), null);
  assert.equal(logic.isDayInVisiblePredictionScope(99, [zone(1, 9)], []), true);
  chartState.showExtendedForecast = false;
  assert.deepEqual(logic.getVisiblePredictionDayRanges([zone(1, 9)], []), []);
});
test('a scenario is read from the result name', () => {
  assert.deepEqual(['PRED_BEAR_PLUS', 'chain_plus', 'PRED_BEAR_MINUS', 'CHAIN_MINUS', 'PRED', null].map(logic.getScenarioKey), ['plus', 'plus', 'minus', 'minus', 'es', 'es']);
});

// --- Bitcoin position ---
test('the Bitcoin position uses the requested cycle and its limits are inclusive', () => {
  const at = (x, number = 4) => {
    ALL_DATA.bitcoin.cycles = [{ cycle_number: 5, cycle_name: 'Current', data: [{ x: 1 }] }, { cycle_number: 4, cycle_name: 'Old', data: [{ x }] }];
    const { level, label } = logic.getBtcAnchorInfo(number);
    return [level, label];
  };
  assert.deepEqual([at(237), at(237.25), at(310), at(310.25)], [['LOW', 'Normal'], ['MID', 'Caution'], ['MID', 'Caution'], ['HIGH', 'High Risk']]);
  assert.deepEqual(at(365, 9), ['LOW', 'Normal']); // An unknown cycle uses the current one.
});
test('missing Bitcoin data gives no position and no box average', () => {
  for (const coin of [undefined, { symbol: 'BTC' }, { symbol: 'BTC', cycles: [] }, { symbol: 'BTC', cycles: [{ cycle_number: 5 }] }]) {
    ALL_DATA.bitcoin = coin;
    assert.equal(logic.getBtcAnchorInfo(5), null);
    assert.equal(logic.getPhaseBoxStatsForSymbol('BTC', 'BULL'), null);
  }
});

// --- Small helpers ---
test('every chart option starts switched off', async () => {
  const { chartState: fresh } = await import('../public/legacy/dist/chart-logic.js?fresh');
  const names = ['showHighLow', 'showBoxZone', 'showBearBull', 'showPrediction', 'showExtendedForecast', 'showSubBox', 'showBB'];
  assert.deepEqual(names.filter(name => fresh[name] !== false), []);
});
test('unknown times and empty paths are handled', () => {
  assert.deepEqual([3, { day: 4 }, {}, null, undefined].map(logic.timeToDay), [3, 4, null, null, null]);
  assert.deepEqual([null, []].map(logic.buildStepSeries), [[], []]);
});
test('Bollinger bands are skipped without prices or a chart', () => {
  const state = { chart: null, seriesMap: {} };
  const add = (data, chart) => addBollingerBandsSeries({ ...state, chart }, 'bitcoin', 'BTC', 'Current', 5, data, 'key');
  assert.doesNotThrow(() => add(null, {}));
  assert.doesNotThrow(() => add(bars(times(20, [102, 98, 100])), null));
  assert.deepEqual(state.seriesMap, {});
});
