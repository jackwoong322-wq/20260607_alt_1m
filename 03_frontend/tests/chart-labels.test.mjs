import assert from 'node:assert/strict';
import test from 'node:test';
import { chartState, draw, labels, moveCrosshair, page, pan, problems, timeScale, useData } from './helpers/chart-page.mjs';

// A cycle small enough to check by hand. High and low are 2 above and below the close; 100% is $200.
const closes = { 5: 60, 8: 80, 14: 110, 17: 90 };
const data = Array.from({ length: 30 }, (_, x) => {
  const close = closes[x] ?? (x > 0 && x < 11 ? 70 : 100);
  return { x, close, high: close + 2, low: close - 2, date: `day-${x}` };
});
const zone = (boxIndex, phase, startX, endX, hi, lo, hiDay, loDay, extra = {}) => ({
  boxIndex, phase, startX, endX, hi, lo, hiDay, loDay, duration: endX - startX + 1, rangePct: '10.0', result: 'DOWN', is_prediction: 0, ...extra,
});
const cycle = () => ({
  cycle_number: 5, cycle_name: 'Current Cycle', peak_date: '2025-10-06', peak_price: 200, data,
  box_zones: [
    zone(0, 'BEAR', 2, 10, 82, 58, 8, 5),
    zone(1, 'BULL', 11, 20, 112, 88, 14, 17, { result: 'UP' }),
    zone(2, 'BEAR', 30, 40, 95, 45, 32, 38, { is_prediction: 1, result: 'PRED_BEAR_CHAIN_MINUS' }),
  ],
  prediction_paths: { bull: [{ x: 29, value: 100 }, { x: 50, value: 160 }], bear: [{ x: 29, value: 100 }, { x: 45, value: 40 }] },
  peak_predictions: [{ type: 'PEAK', value: 320, day_x: 50 }, { type: 'BOTTOM', value: 40, day_x: 45 }],
});
useData(() => ({
  bitcoin: { symbol: 'BTC', name: 'Bitcoin', cycles: [cycle()] },
  alt: { symbol: 'ALT', name: 'Alt', cycles: [{ ...cycle(), box_zones: [], peak_price: 4, prediction_paths: { bull: [], bear: [] }, peak_predictions: [] }] },
}));
const all = overlay => page[overlay].children;
const mark = text => all('boxMarksOverlay').find(item => item.textContent === text);
const at = item => [parseFloat(item.style.left), parseFloat(item.style.top)];
const boxLabels = () => labels('boxMarksOverlay').filter(text => /^[HL]\d/.test(text));

test('box labels show the price, dollars, change and days', t => {
  draw(t, ['bitcoin'], [5], 'showBoxZone');
  const texts = boxLabels();
  assert.equal(texts[0], 'H1 82.0%($164) +41.4%(3d)'); // 58 -> 82 between days 5 and 8
  assert.equal(texts[1], 'L1 58.0%($116) -42.0%(5d)'); // 100 -> 58 since the peak
  assert.match(texts[2], /^H2 112\.0%\(\$224\) \+27\.3%/); // 88 -> 112
  assert.equal(texts[3], 'L2 88.0%($176) +7.3%(9d)'); // 82 on day 8 -> 88 on day 17
  assert.equal(texts.length, 4);
  assert.deepEqual(problems, []);
});
test('forecast labels carry their scenario and need the prediction option', t => {
  draw(t, ['bitcoin'], [5], 'showBoxZone', 'showPrediction');
  const texts = boxLabels();
  assert.match(texts[4], /^H3 95\.0%\(\$190\) \+111\.1%.* \(-1σ\)$/);
  assert.equal(texts[5], 'L3 45.0%($90) -59.8%(24d) (-1σ)');
  for (const [result, tag] of [['PRED_BEAR_CHAIN_PLUS', '(+1σ)'], ['PRED_BEAR', '(ES)']]) {
    ALL_DATA.bitcoin.cycles[0].box_zones[2].result = result;
    draw(t, ['bitcoin'], [5], 'showBoxZone', 'showPrediction');
    assert.ok(boxLabels()[5].endsWith(tag), tag);
  }
});
test('dots sit on the day and price they describe', t => {
  draw(t, ['bitcoin'], [5], 'showBoxZone');
  const dots = all('boxMarksOverlay').filter(item => /^bz-mark/.test(item.className)).map(at);
  assert.deepEqual(dots, [[80, 318], [50, 342], [140, 288], [170, 312]]);
  assert.deepEqual(at(mark('▼ LOW 58.0%')), [62, 334]);
});
test('peak and bottom forecasts are named, coloured and placed correctly', t => {
  draw(t, ['bitcoin'], [5], 'showPrediction');
  const peak = mark('Peak 299.9%'); // The label is capped; the position is not.
  const bottom = mark('Bottom 40.0%');
  assert.deepEqual([at(peak), at(bottom)], [[510, 80], [460, 360]]);
  assert.match(peak.style.color, /^rgba\(255,217,102/);
  assert.match(bottom.style.color, /^rgba\(102,217,255/);
  assert.deepEqual([at(mark('▲')), at(mark('▼'))], [[500, 80], [450, 360]]);
  assert.deepEqual([at(mark('BULL 예측')), at(mark('BEAR 예측'))], [[504, 240], [454, 360]]);
});
test('guides separate the recorded prices from the forecast', t => {
  draw(t, ['bitcoin'], [5], 'showPrediction');
  assert.deepEqual([at(mark('NOW'))[0], at(mark('FORECAST'))[0]], [290, 300]);
  draw(t, ['bitcoin'], [5]);
  assert.equal(mark('NOW'), undefined);
  assert.equal(mark('Peak 299.9%'), undefined);
});
test('hovering a dot explains the box in percent and dollars', t => {
  draw(t, ['bitcoin'], [5], 'showBoxZone', 'showPrediction');
  const dots = all('boxMarksOverlay').filter(item => /^bz-mark/.test(item.className));
  const hover = dot => {
    dot.listeners.mouseenter({ clientX: 100, clientY: 100 });
    return page.crosshairTooltip.innerHTML.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|\s+/g, ' ').replace(/ +/g, ' ');
  };
  const recorded = hover(dots[0]);
  assert.match(recorded, /BEAR Box #1 고점 82\.00% \/ \$164\.00 \+41\.4% .*저점 58\.00% \/ \$116\.00 -42\.0%/);
  assert.match(recorded, /기간 day 2~10 \(9일\).*고점일 Day 8 \(day-8\) 저점일 Day 5 \(day-5\)/);
  assert.doesNotMatch(recorded, /PREDICTION|Target/);
  const forecast = hover(dots[4]);
  assert.match(forecast, /TREND CHANGING \[!\] #3 \[PREDICTION\].*Target Target: Cycle Bottom.*BTC Cycle Pos: 8% \(Normal\).*Avg Box Count: 1\.0/);
  dots[0].listeners.mouseleave();
  assert.equal(page.crosshairTooltip.style.display, 'none');
});

test('every line, box edge and band is drawn at its own price', t => {
  const { series } = draw(t, ['bitcoin'], [5], 'showBoxZone', 'showPrediction', 'showHighLow');
  const points = key => series('bitcoin_5_' + key).data.map(point => [point.time, point.value]);
  assert.deepEqual([points('bhi0'), points('blo0'), points('bfill0')], [[[2, 82], [10, 82]], [[2, 58], [10, 58]], [[2, 82], [10, 82]]]);
  assert.deepEqual(series('bitcoin_5_bfill0').options.baseValue, { type: 'price', price: 58 });
  assert.deepEqual([points('path_bull'), points('path_bear')], [[[29, 100], [50, 160]], [[29, 100], [45, 40]]]);
  assert.deepEqual([points('hi')[5], points('lo')[5]], [[5, 62], [5, 58]]);
  // Forecast boxes are fainter than recorded ones; bear is red, bull is yellow.
  assert.deepEqual(['bhi0', 'bhi1', 'bhi2'].map(key => series('bitcoin_5_' + key).options.color),
    ['rgba(255,68,102,0.85)', 'rgba(255,184,0,0.85)', 'rgba(255,107,107,0.38)']);
});
test('an active box continues from the last price to its remaining high and low', t => {
  const active = (result, hiDay, loDay) => {
    ALL_DATA.bitcoin.cycles[0].box_zones = [zone(0, 'BEAR', 25, 60, 120, 50, hiDay, loDay, { result, is_completed: 0 })];
    return draw(t, ['bitcoin'], [5]).series('bitcoin_5_active_0')?.data.map(point => [point.time, point.value]);
  };
  assert.deepEqual(active('BEAR_ACTIVE', 40, 55), [[29, 100], [40, 120], [55, 50]]);
  assert.deepEqual(active('BULL_ACTIVE', 55, 40), [[29, 100], [40, 50], [55, 120]]);
  assert.deepEqual(active('BEAR_ACTIVE', 28, 55), [[29, 100], [55, 50]]); // The high has already passed.
  assert.deepEqual(active('BEAR_ACTIVE', null, null), [[29, 100], [33, 120], [51, 50]]); // Quarter and three quarters.
  assert.equal(active('DOWN', 40, 55), undefined);
  ALL_DATA.bitcoin.cycles[0].box_zones = [zone(0, 'BEAR', 5, 29, 120, 50, 10, 20, { result: 'BEAR_ACTIVE' })];
  assert.equal(draw(t, ['bitcoin'], [5]).series('bitcoin_5_active_0'), undefined);
});
test('a bear forecast moves the LOW marker to its first day', t => {
  ALL_DATA.bitcoin.cycles[0].box_zones[2].startX = 25;
  draw(t, ['bitcoin'], [5], 'showPrediction');
  assert.deepEqual(at(mark('▼ LOW 98.0%')), [262, 294]);
});
test('the tooltip compares each coin at its own price, date and colour', t => {
  const { series } = draw(t, ['bitcoin', 'alt'], [5], 'showBoxZone');
  const move = time => {
    moveCrosshair({ time, point: { x: 10, y: 100 }, seriesData: new Map([[series('bitcoin_5_close'), { value: 58 }], [series('alt_5_close'), { value: 91.234 }]]) });
    return page.crosshairTooltip.innerHTML;
  };
  const html = move(12);
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(text, /Day 12 BTC · Current Cycle 58\.00% day-12 .*ALT · Current Cycle 91\.23% day-12/);
  assert.match(html, /#00D4FF[\s\S]*#FF6B35/);
  // The bull box is measured from the cycle low, the bear box from the previous high.
  assert.match(text, /BULL Box #2 고점 112\.00% \/ \$224\.00 \+93\.1% \(사이클저점 대비\) 저점 88\.00% \/ \$176\.00 -21\.4% \(현재박스 고점 대비\) 기간 day 11~20 \(10일\) 현위치 2\/10일/);
  assert.match(move(5).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), /BEAR Box #1 고점 82\.00% \/ \$164\.00 \+41\.4% \(현재박스 저점 대비\)/);
  assert.deepEqual([page.crosshairTooltip.style.left, page.crosshairTooltip.style.top], ['26px', '80px']);
});

// --- Overlays while the chart moves ---
test('each label is drawn once', t => {
  draw(t, ['bitcoin'], [5], 'showBoxZone', 'showPrediction');
  const texts = labels('boxMarksOverlay').filter(Boolean).filter(text => !text.startsWith('<'));
  assert.equal(new Set(texts).size, texts.length);
  drawTwiceQuickly(t);
  assert.equal(labels('boxMarksOverlay').filter(text => /LOW/.test(text)).length, 1);
});
function drawTwiceQuickly(t) {
  const { timers } = t.mock;
  const tick = timers.tick;
  timers.tick = () => {};
  draw(t, ['bitcoin'], [5], 'showBoxZone');
  timers.tick = tick;
  draw(t, ['bitcoin'], [5]);
}
test('an option switched off right away leaves nothing behind', t => {
  drawTwiceQuickly(t);
  assert.deepEqual(boxLabels(), []);
});
test('sub-box labels survive panning and zooming', t => {
  Object.assign(ALL_DATA.bitcoin.cycles[0], {
    sub_boxes: [{ parentBoxIndex: 0, subBoxLabel: 'A', startX: 3, endX: 9, upper: 82, lower: 58 }],
    sub_box_candidates: [{ parentBoxIndex: 0, subBoxLabel: 'B', startX: 30, endX: 36, upper: 80, lower: 60, scenarioRole: 'upper_test' }],
  });
  const subLabels = () => labels('boxMarksOverlay').filter(text => /^S/.test(text));
  const { series } = draw(t, ['bitcoin'], [5], 'showSubBox');
  const expected = ['S#1-A 58.0~82.0%', 'S#1-B WATCH · upper test'];
  assert.deepEqual(subLabels(), expected);
  assert.deepEqual(series('bitcoin_5_sub_0_sub_lo').data.map(point => point.value), [58, 58]);
  pan();
  assert.deepEqual(subLabels(), expected);
  draw(t, ['bitcoin'], [5]);
  pan();
  assert.deepEqual(subLabels(), []);
});
test('labels follow the chart when it moves', t => {
  draw(t, ['bitcoin'], [5]);
  const count = labels('boxMarksOverlay').length;
  t.mock.method(timeScale, 'timeToCoordinate', day => day * 10 + 300);
  pan();
  assert.equal(labels('boxMarksOverlay').length, count);
  assert.equal(at(mark('▼ LOW 58.0%'))[0], 362);
});
test('a forecast outside the visible days keeps its guide at the edge', t => {
  timeScale.hiddenDays.add(30);
  t.mock.method(timeScale, 'day', x => x / 40); // Only days 0 to 25 are visible.
  draw(t, ['bitcoin'], [5], 'showPrediction');
  assert.equal(at(mark('FORECAST'))[0], 956);
  assert.ok(mark('▼ LOW 98.0%') ?? mark('▼ LOW 58.0%'));
});
test('a cycle without a name is still drawn', t => {
  ALL_DATA.bitcoin.cycles[0].cycle_name = null;
  const { series } = draw(t, ['bitcoin'], [5]);
  assert.equal(series('bitcoin_5_close').data.length, 30);
  assert.doesNotMatch(page.legend.innerHTML + page.statsBar.innerHTML, /null|undefined/);
});
test('the line is thinner in a comparison and uses the cycle colour alone', t => {
  const one = draw(t, ['bitcoin'], [5]).series('bitcoin_5_close').options;
  const two = draw(t, ['bitcoin', 'alt'], [5]).series('bitcoin_5_close').options;
  assert.deepEqual([one.color, one.lineWidth, two.color, two.lineWidth], ['#FF69B4', 3, '#00D4FF', 2.5]);
  assert.ok(chartState.chart);
});
