import assert from 'node:assert/strict';
import test from 'node:test';
import { draw, load, page, timeScale, useData } from './helpers/chart-page.mjs';

// Labels at the edges of the chart (1000 x 500 here, one day is 10px, a price sits at 400 - price).
const Element = page.chart.constructor;
page.cycleToggles = new Element();
const ui = await load('chart-ui');
const { chartState } = await load('chart-logic');
const days = (changes = {}, count = 30) => Array.from({ length: count }, (_, x) => ({ x, high: 102, low: 98, close: 100, date: `day-${x}`, ...changes[x] }));
const cycle = (extra = {}) => ({ cycle_number: 5, cycle_name: 'Current', peak_date: '2025-10-06', peak_price: 200, data: days(), box_zones: [], ...extra });
const zone = (startX, endX, extra = {}) => ({ boxIndex: 0, phase: 'BEAR', startX, endX, hi: 110, lo: 90, hiDay: startX, loDay: endX,
  duration: endX - startX + 1, rangePct: '22.2', result: 'DOWN', is_prediction: 0, ...extra });
useData(() => {
  window.__DASHBOARD_MANIFEST__ = null;
  return { bitcoin: { symbol: 'BTC', name: 'Bitcoin', cycles: [cycle()] } };
});
const show = (t, extra, ...options) => {
  ALL_DATA.bitcoin.cycles = [cycle(extra)];
  draw(t, ['bitcoin'], [5], ...options);
  return page.boxMarksOverlay.children;
};
const boxNumbers = marks => marks.map(item => /^[HL](\d+) /.exec(item.textContent)?.[1]).filter(Boolean);
const find = (marks, pattern) => marks.find(item => pattern.test(item.textContent));
const shift = (t, pixels) => {
  const original = timeScale.timeToCoordinate;
  timeScale.timeToCoordinate = day => day * 10 + pixels;
  t.after(() => { timeScale.timeToCoordinate = original; });
};

test('boxes that left the view on either side have no labels or dots', t => {
  const box_zones = [zone(1, 5), zone(8, 12, { boxIndex: 1 }), zone(20, 25, { boxIndex: 2 })];
  assert.deepEqual(boxNumbers(show(t, { box_zones }, 'showBoxZone')), ['1', '1', '2', '2', '3', '3']);
  shift(t, -100); // Days 0-9 are now left of the chart: box 1 is gone, box 2 still reaches in.
  let marks = show(t, { box_zones }, 'showBoxZone');
  assert.deepEqual(boxNumbers(marks), ['2', '2', '3', '3']);
  assert.equal(marks.filter(item => /^bz-mark/.test(item.className)).length, 4);
  timeScale.timeToCoordinate = day => day * 10 + 850; // The chart ends at day 15.
  marks = show(t, { box_zones }, 'showBoxZone');
  assert.deepEqual(boxNumbers(marks), ['1', '1', '2', '2']);
});
test('a box that touches the edge of the view keeps its labels', t => {
  shift(t, -50);
  assert.deepEqual(boxNumbers(show(t, { box_zones: [zone(1, 5)] }, 'showBoxZone')), ['1', '1']);
  timeScale.timeToCoordinate = day => day * 10 + 950;
  assert.deepEqual(boxNumbers(show(t, { box_zones: [zone(5, 9)] }, 'showBoxZone')), ['1', '1']);
});
test('a forecast box after the last price is measured from that price', t => {
  const forecast = zone(35, 45, { is_prediction: 1, result: 'PRED_BEAR' });
  const known = timeScale.timeToCoordinate;
  t.after(() => { timeScale.timeToCoordinate = known; });
  for (const [offset, expected] of [[0, ['1', '1']], [600, ['1', '1']], [700, []]]) {
    timeScale.timeToCoordinate = day => day > 29 ? null : day * 10 + offset; // Day 35 is at 350 + offset.
    assert.deepEqual(boxNumbers(show(t, { box_zones: [forecast] }, 'showBoxZone', 'showPrediction')), expected, String(offset));
  }
});
test('the cycle low label turns to the left at the right edge and leaves with its day', t => {
  const data = days({ 10: { low: 50 } });
  const label = () => find(show(t, { data }), /LOW/);
  assert.equal(label().style.left, '112px');
  shift(t, 818); // The low is at 918 and its text (70px) ends exactly at the edge.
  assert.equal(label().style.left, '930px');
  timeScale.timeToCoordinate = day => day * 10 + 830; // Now there is no room on the right.
  assert.equal(label().style.left, '848px'); // 930 - 12 - 70
  for (const [offset, visible] of [[900, true], [901, false], [-100, true]]) {
    timeScale.timeToCoordinate = day => day * 10 + offset;
    assert.equal(Boolean(label()), visible, String(offset));
  }
  timeScale.timeToCoordinate = day => day * 10 - 101;
  assert.equal(label(), undefined);
});
test('peak and bottom labels turn to the left at the right edge', t => {
  const peak_predictions = [{ type: 'PEAK', value: 150, day_x: 95 }, { type: 'BOTTOM', value: 60, day_x: 40 }];
  const marks = show(t, { peak_predictions }, 'showPrediction');
  assert.equal(find(marks, /^Peak/).style.left, '870px'); // 950 - 10 - 70
  assert.equal(find(marks, /^Bottom/).style.left, '410px');
});
test('NOW stays readable when the forecast starts next to it', t => {
  const at = start => {
    const marks = show(t, { box_zones: [zone(start, start + 10, { is_prediction: 1, result: 'PRED_BEAR' })] }, 'showPrediction');
    return ['NOW', 'FORECAST'].map(text => marks.find(item => item.textContent === text).style.top);
  };
  assert.deepEqual(at(30), ['8px', '28px']); // 10px apart
  assert.deepEqual(at(37), ['8px', '28px']); // 80px apart: just touching
  assert.deepEqual(at(38), ['8px', '8px']);
});
test('days count from the real high when its day is not stored', t => {
  const data = days({ 4: { high: 109 } });
  const box_zones = [zone(2, 8, { hiDay: null }), zone(10, 20, { boxIndex: 1, loDay: 16 })];
  assert.match(find(show(t, { data, box_zones }, 'showBoxZone'), /^L2/).textContent, /\(12d\)$/); // Day 4 to day 16
});
test('the low tooltip stays inside a short chart', t => {
  t.mock.method(page.chart, 'getBoundingClientRect', () => ({ left: 0, top: 0, width: 1000, height: 200 }));
  page.crosshairTooltip.offsetHeight = 90;
  t.after(() => { delete page.crosshairTooltip.offsetHeight; });
  const diamond = show(t, { data: days({ 10: { low: 50 } }) }).find(item => item.className === 'cycle-low-mark');
  for (const type of ['mouseenter', 'mousemove']) {
    for (const [y, top] of [[5, '4px'], [60, '40px'], [190, '106px']]) { // 200 - 90 - 4 = 106
      diamond.listeners[type]({ clientX: 100, clientY: y });
      assert.equal(page.crosshairTooltip.style.top, top, `${type} at ${y}`);
    }
  }
});
test('cycle buttons are in number order from cycle 10', () => {
  ALL_DATA.bitcoin.cycles = [9, 10, 2].map(cycle_number => cycle({ cycle_number, cycle_name: `Cycle ${cycle_number}` }));
  chartState.selectedCoins = ['bitcoin'];
  ui.buildCycleToggles();
  assert.deepEqual(page.cycleToggles.children.map(button => button.textContent.replace(/ (EMPTY|LOADING|ERROR)$/, '')), ['CYCLE 2', 'CYCLE 9', 'CYCLE 10']);
});
