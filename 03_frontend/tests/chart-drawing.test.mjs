import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { chartState, draw, flags, labels, load, moveCrosshair, page, problems, removed, useData } from './helpers/chart-page.mjs';

// Runs the shipped drawing scripts on the bundled sample data.
const sample = JSON.parse(readFileSync(new URL('../public/legacy/sample-dashboard-data.json', import.meta.url), 'utf8'));
const { calculateBollingerBands } = await load('chart-series-bb');
useData(() => sample);

test('a plain chart draws one price line with a value for every recorded day', t => {
  page.chart.clientWidth = 1e5; // Every day is on screen.
  t.after(() => { page.chart.clientWidth = 1000; });
  const chart = draw(t, ['bitcoin'], [5]);
  const cycle = ALL_DATA.bitcoin.cycles.at(-1);
  assert.deepEqual(Object.keys(chartState.seriesMap), ['bitcoin_5_close']);
  const points = chart.series('bitcoin_5_close').data.filter(point => 'value' in point);
  assert.deepEqual(points.map(point => point.time), cycle.data.map(day => day.x));
  // The line follows the lows down to the bottom and the highs after it.
  const bottom = cycle.data.reduce((lowest, day) => day.low < lowest.low ? day : lowest);
  assert.deepEqual(points.map(point => point.value), cycle.data.map(day => day.x <= bottom.x ? day.low : day.high));
  assert.ok(labels('boxMarksOverlay').includes(`▼ LOW ${bottom.low.toFixed(1)}%`));
  assert.deepEqual(problems, []);
});
test('each option adds its own series and turning it off removes them', t => {
  const cases = { showHighLow: /_(hi|lo)$/, showBB: /_bb_(upper|middle|lower)$/, showPrediction: /_path_(bull|bear)$/, showBoxZone: /_(bhi|blo|bfill)\d+$/ };
  for (const [option, pattern] of Object.entries(cases)) {
    assert.ok(draw(t, ['bitcoin'], [5], option).count(pattern) > 1, option);
    const before = removed.length;
    assert.equal(draw(t, ['bitcoin'], [5]).count(pattern), 0, option);
    assert.ok(removed.length > before);
  }
  assert.deepEqual(problems, []);
});
test('forecast boxes appear only with the prediction, and all of them only when extended', t => {
  const cycle = ALL_DATA.bitcoin.cycles.at(-1);
  const recorded = cycle.box_zones.filter(zone => zone.is_prediction !== 1).length;
  const count = (...options) => draw(t, ['bitcoin'], [5], 'showBoxZone', ...options).count(/_bfill\d+$/);
  const [plain, predicted, extended] = [count(), count('showPrediction'), count('showPrediction', 'showExtendedForecast')];
  assert.equal(plain, recorded);
  assert.ok(predicted > plain && predicted <= plain + 2);
  assert.equal(extended, cycle.box_zones.length);
});
test('sub-boxes and their candidates are drawn as separate bands', t => {
  const cycle = ALL_DATA.bitcoin.cycles.at(-1);
  cycle.sub_boxes = [{ startX: 10, endX: 20, upper: 90, lower: 80 }, { startX: 30, endX: 20, upper: 90, lower: 80 }];
  cycle.sub_box_candidates = [{ startX: 21, endX: 25, upper: 85, lower: 82 }];
  const chart = draw(t, ['bitcoin'], [5], 'showSubBox');
  assert.equal(chart.count(/_sub_0_sub_/), 3);
  assert.equal(chart.count(/_subcand_0_sub_/), 3);
  assert.equal(chart.count(/_sub_1_/), 0);
  assert.deepEqual(chart.series('bitcoin_5_sub_0_sub_hi').data, [{ time: 10, value: 90 }, { time: 20, value: 90 }]);
  assert.deepEqual(problems, []);
});
test('bear and bull phases get a background and a label', t => {
  const chart = draw(t, ['bitcoin'], [4], 'showBearBull');
  assert.equal(chart.count(/_bb\d+$/), 2);
  assert.deepEqual(labels('bearBullOverlay').map(text => text.slice(0, 4)), ['BEAR', 'BULL']);
  draw(t, ['bitcoin'], [4]);
  assert.deepEqual(labels('bearBullOverlay'), []);
});
test('every sample cycle draws with all options without a warning', t => {
  for (const [id, coin] of Object.entries(ALL_DATA)) {
    for (const cycle of coin.cycles) {
      const chart = draw(t, [id], [cycle.cycle_number], ...flags);
      assert.ok(chart.series(`${id}_${cycle.cycle_number}_close`).data.length, `${id} ${cycle.cycle_number}`);
      assert.doesNotMatch(labels('boxMarksOverlay').join() + page.statsBar.innerHTML, /NaN|undefined/, `${id} ${cycle.cycle_number}`);
    }
  }
  assert.deepEqual(problems, []);
});
test('a comparison names each coin in the legend and hides the single-coin stats', t => {
  draw(t, ['bitcoin', 'ethereum'], [4]);
  assert.match(page.legend.innerHTML, /2 COINS/);
  assert.match(page.legend.innerHTML, /BTC · Cycle 2021[\s\S]*ETH · Current Cycle/);
  assert.equal(page.statsBar.innerHTML, '');
  const colors = Object.values(chartState.seriesMap).map(series => series.options.color);
  assert.equal(new Set(colors).size, 2);
});
test('the stats bar reports the lowest close, its day and the latest value', t => {
  ALL_DATA.bitcoin.cycles = [{ cycle_number: 5, cycle_name: 'Current Cycle', peak_date: '2025-10-06', data: [[0, 100], [3, 40], [9, 120.5]]
    .map(([x, close]) => ({ x, close, high: close, low: close })) }];
  draw(t, ['bitcoin'], [5]);
  const stats = page.statsBar.innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(stats, /BOTTOM 40\.0% day 3 DURATION 9d CURRENT 120\.5%/);
  assert.match(page.statsBar.innerHTML, /stat-value up/);
});
test('clearing the selection empties the chart, legend and stats', t => {
  draw(t, ['bitcoin'], [5]);
  draw(t, [], [5]);
  assert.deepEqual(chartState.seriesMap, {});
  assert.equal(page.legend.style.display, 'none');
  assert.equal(page.statsBar.innerHTML, '');
});
test('the tooltip shows the price, date and box under the pointer', t => {
  const chart = draw(t, ['bitcoin'], [5], 'showBoxZone');
  const series = chart.series('bitcoin_5_close');
  const move = time => moveCrosshair({ time, point: { x: 950, y: 5 }, seriesData: new Map([[series, { value: 96.5 }]]) });
  const zone = ALL_DATA.bitcoin.cycles.at(-1).box_zones[0];
  move(zone.startX);
  const tooltip = page.crosshairTooltip;
  assert.equal(tooltip.style.display, 'block');
  assert.match(tooltip.innerHTML, new RegExp(`Day ${zone.startX}<[\\s\\S]*96\\.50%[\\s\\S]*2025-10-10[\\s\\S]*${zone.phase} Box #1`));
  assert.deepEqual([tooltip.style.left, tooltip.style.top], ['670px', '4px']);
  move(null);
  assert.equal(tooltip.style.display, 'none');
});
test('Bollinger bands use the last 20 closes', () => {
  const days = Array.from({ length: 21 }, (_, x) => ({ x, close: x < 20 ? (x % 2 ? 110 : 90) : 100 }));
  assert.deepEqual(calculateBollingerBands(days.slice(0, 19)), []);
  const [first, second] = calculateBollingerBands(days);
  assert.deepEqual(first, { x: 19, middle: 100, upper: 120, lower: 80 });
  assert.equal(second.x, 20);
  assert.equal(second.middle, 100.5);
});
