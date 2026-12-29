import assert from 'node:assert/strict';
import test from 'node:test';
import { chartState, draw, labels, load, moveCrosshair, page, problems, timeScale, useData } from './helpers/chart-page.mjs';

const { detectBoxZones } = await load('chart-logic');
const bars = rows => rows.map(([high, low, close, x], index) => ({ x: x ?? index, high, low, close, date: `day-${index}` }));
const times = (count, row) => Array.from({ length: count }, () => row);
const cycle = (extra = {}) => ({ cycle_number: 5, cycle_name: 'Current', peak_date: '2025-10-06', peak_price: 200,
  data: bars(times(30, [102, 98, 100])), box_zones: [], ...extra });
useData(() => ({ bitcoin: { symbol: 'BTC', name: 'Bitcoin', cycles: [cycle()] } }));
const setCycle = extra => { ALL_DATA.bitcoin.cycles = [cycle(extra)]; };
const zone = (startX, endX, extra = {}) => ({ boxIndex: 0, phase: 'BEAR', startX, endX, hi: 110, lo: 90, hiDay: startX, loDay: endX,
  duration: endX - startX + 1, rangePct: '22.2', result: 'DOWN', is_prediction: 0, ...extra });
const points = series => series?.data.map(point => [point.time, point.value]);

// Prices sitting exactly on a rule. test_box_detector_values.py checks the same cases in the pipeline.
const falling = last => [[130, 120, 125], [115, 110, 112], [106, 100, 104], [107, 101, 106], ...times(3, [106, 102, 105]), last];
const shallow = [[130, 120, 125], [115, 110, 112], [103, 100, 102]];
const edges = {
  'a bear box survives a close at exactly 98 percent of its low': [falling([95, 90, 98]), [['BEAR', 2, 7]]],
  'a bear box ends just below 98 percent': [falling([95, 90, 97.9]), [['BEAR', 2, 6]]],
  'a rebound of exactly 5 percent starts a bear box': [[...shallow, ...times(5, [105, 102, 104]), [95, 90, 91]], [['BEAR', 2, 7]]],
  'a rebound just under 5 percent does not': [[...shallow, ...times(5, [104.9, 102, 104]), [94, 90, 91]], []],
  'the first of two equal lows starts the box': [[[130, 120, 125], [115, 110, 112], ...times(6, [106, 100, 104]), [95, 90, 91]], [['BEAR', 2, 7]]],
  'a box can start on the first day': [[[100, 90, 95], ...times(5, [96, 91, 93]), [80, 70, 75]], [['BEAR', 0, 5]]],
  'a lower low on the third day moves the start': [[[130, 120, 125], [115, 110, 112], [106, 100, 104], [106, 101, 104], [106, 101, 104], [106, 99, 104], ...times(4, [106, 102, 104]), [90, 80, 85]], [['BEAR', 5, 9]]],
  'the first of two equal cycle lows splits the phases': [[[100, 90, 95], ...times(5, [94, 90, 92])], [['BULL', 0, 5]]],
  'a bull box survives a close at exactly 110 percent of its high': [[[10, 5, 9], ...times(15, [9, 6, 8]), [12, 9, 11], ...times(2, [9, 8, 8.5])], [['BULL', 0, 18]]],
  'the last of two equal highs is the peak': [[[10, 5, 9], [10, 8, 9], ...times(6, [9, 6, 8])], [['BULL', 1, 7]]],
  'a higher high on the fifteenth day moves the peak': [[[10, 5, 9], ...times(14, [9, 6, 8]), [10.5, 6, 9], ...times(5, [9, 6, 8])], [['BULL', 15, 20]]],
  'a pullback of exactly 5 percent starts a bull box': [[[100, 90, 98], ...times(6, [99, 95, 97])], [['BULL', 0, 6]]],
  'a smaller pullback does not': [[[100, 90, 98], ...times(6, [99, 95.1, 97])], []],
  'a breakout before the pullback does not end the box': [[[100, 90, 98], ...times(15, [99, 96, 98]), [120, 112, 118], ...times(5, [100, 94, 95])], [['BULL', 0, 21]]],
  'two days with a gap are enough': [[[100, 90, 95, 0], [94, 91, 92, 6]], [['BULL', 0, 6]]],
};
for (const [name, [rows, expected]] of Object.entries(edges)) {
  test(name, () => assert.deepEqual(detectBoxZones(bars(rows)).map(({ phase, startX, endX }) => [phase, startX, endX]), expected));
}
test('the first of equal lows is reported as the low day', () => {
  assert.equal(detectBoxZones(bars(edges['the first of two equal cycle lows splits the phases'][0]))[0].loDay, 0);
});

// --- Damaged records ---
test('boxes with a missing value or no length are not drawn', t => {
  const bad = [{ hi: null }, { lo: undefined }, { hi: 'x' }, { startX: NaN }, { endX: undefined }, { startX: 8, endX: 8 }].map(extra => zone(3, 8, extra));
  setCycle({ box_zones: [...bad.filter(item => item.hi !== null), zone(10, 20)] });
  const { count, series } = draw(t, ['bitcoin'], [5], 'showBoxZone');
  assert.equal(count(/_bfill\d+$/), 1);
  assert.deepEqual(points(series('bitcoin_5_bhi5')), [[10, 110], [20, 110]]);
});
test('sub-boxes need numbers and an upper price that is not below the lower', t => {
  const sub = extra => ({ parentBoxIndex: 0, subBoxLabel: 'A', startX: 3, endX: 9, upper: 104, lower: 96, ...extra });
  const drawn = (sub_boxes, sub_box_candidates = [], ...flags) => {
    setCycle({ sub_boxes, sub_box_candidates });
    return draw(t, ['bitcoin'], [5], ...(flags.length ? flags : ['showSubBox'])).count(/_sub_fill$/);
  };
  assert.equal(drawn([sub({ startX: 'x' }), sub({ endX: undefined }), sub({ upper: NaN }), sub({ lower: undefined }), sub({ startX: 10 }), sub({ upper: 95 })]), 0);
  assert.equal(drawn([sub()]), 1);
  assert.equal(drawn([], [sub()]), 1);
  assert.equal(drawn([sub({ endX: 3 }), sub({ upper: 96 })]), 2); // One day long, or flat, is still a box.
  assert.equal(drawn([sub()], [], 'showBoxZone'), 0);
});
test('a forecast path skips broken points and needs two of them', t => {
  const paths = bull => {
    setCycle({ prediction_paths: { bull, bear: bull } });
    const { series } = draw(t, ['bitcoin'], [5], 'showPrediction');
    return ['bull', 'bear'].map(side => points(series(`bitcoin_5_path_${side}`)));
  };
  const good = [[29, 100], [50, 160]];
  const wanted = [{ x: 29, value: 100 }, { x: 40, value: null }, { x: 45, value: 'x' }, { x: 50, value: 160 }];
  assert.deepEqual(paths(wanted), [good, good]);
  assert.deepEqual(paths([{ x: 29, value: 100 }]), [undefined, undefined]);
  assert.ok(!labels('boxMarksOverlay').some(text => /예측/.test(text)));
});
test('an unknown price or day is left out of the forecast markers', t => {
  setCycle({ peak_predictions: [{ type: 'PEAK', value: null, day_x: 40 }, { type: 'PEAK', value: Infinity, day_x: 40 }, { type: 'BOTTOM', value: 50, day_x: 41 }] });
  draw(t, ['bitcoin'], [5], 'showPrediction');
  assert.deepEqual(labels('boxMarksOverlay').filter(text => /Peak|Bottom|▲/.test(text)), ['Bottom 50.0%']);
});
test('dollars are hidden when the peak price is unknown', t => {
  for (const peak_price of [null, 0, -5, 'x']) {
    setCycle({ peak_price, box_zones: [zone(3, 8)] });
    draw(t, ['bitcoin'], [5], 'showBoxZone');
    assert.ok(!labels('boxMarksOverlay').some(text => /\$|NaN|null/.test(text)), String(peak_price));
  }
});

// --- Active boxes ---
test('an active box uses each remaining day once', t => {
  const line = extra => {
    setCycle({ box_zones: [zone(20, 40, { hiDay: 35, loDay: 38, ...extra })] });
    return points(draw(t, ['bitcoin'], [5]).series('bitcoin_5_active_0'));
  };
  const last = [29, 100];
  assert.deepEqual(line({ result: 'BEAR_ACTIVE', hiDay: 35, loDay: 35 }), [last, [35, 110]]);
  assert.deepEqual(line({ result: 'BULL_ACTIVE', hiDay: 35, loDay: 35 }), [last, [35, 90]]);
  assert.deepEqual(line({ result: 'BEAR_ACTIVE', hiDay: 38, loDay: 35 }), [last, [38, 110]]);
  assert.deepEqual(line({ result: 'BULL_ACTIVE', hiDay: 35, loDay: 38 }), [last, [38, 90]]);
  assert.deepEqual(line({ result: 'BEAR_ACTIVE', hiDay: 29, loDay: 35 }), [last, [35, 90]]);
  assert.deepEqual(line({ result: 'BULL_ACTIVE', hiDay: 35, loDay: 29 }), [last, [35, 110]]);
  assert.equal(line({ result: 'BEAR_ACTIVE', hiDay: 25, loDay: 29 }), undefined);
  assert.equal(line({ result: 'BEAR_ACTIVE', startX: 40, hiDay: 41, loDay: 42 }), undefined);
});

// --- Labels and tooltips ---
const dots = () => page.boxMarksOverlay.children.filter(item => /^bz-mark/.test(item.className));
const label = pattern => page.boxMarksOverlay.children.find(item => pattern.test(item.textContent));
const text = html => html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
const hover = (dot, x = 100, y = 100, type = 'mouseenter') => { dot.listeners[type]({ clientX: x, clientY: y }); return text(page.crosshairTooltip.innerHTML); };
const place = () => [parseFloat(page.crosshairTooltip.style.left), parseFloat(page.crosshairTooltip.style.top)];
test('a box label is centred on its box and hidden outside the chart', t => {
  setCycle({ box_zones: [zone(4, 20)] });
  draw(t, ['bitcoin'], [5], 'showBoxZone');
  assert.deepEqual([label(/^H1/).style.left, label(/^H1/).style.top, label(/^L1/).style.left, label(/^L1/).style.top], ['120px', '280px', '120px', '308px']); // At that day's real high and low.
  timeScale.hiddenDays.add(20);
  draw(t, ['bitcoin'], [5], 'showBoxZone');
  assert.deepEqual([label(/^H1/).style.left, label(/^L1/).style.left], ['40px', '40px']);
  setCycle({ box_zones: [zone(4, 20)], data: bars(times(30, [102, 98, 100]).with(20, [390, -120, 100])) });
  draw(t, ['bitcoin'], [5], 'showBoxZone');
  assert.deepEqual([label(/^H1/).style.display, label(/^L1/).style.display], ['none', 'none']);
});
test('forecast dots without a day sit at a quarter and three quarters, also outside the view', t => {
  setCycle({ box_zones: [zone(30, 50, { is_prediction: 1, hiDay: null, loDay: null })] });
  draw(t, ['bitcoin'], [5], 'showBoxZone', 'showPrediction');
  assert.deepEqual(dots().map(dot => dot.style.left), ['350px', '450px']);
  [35, 45].forEach(day => timeScale.hiddenDays.add(day));
  draw(t, ['bitcoin'], [5], 'showBoxZone', 'showPrediction');
  assert.deepEqual(dots().map(dot => dot.style.left), ['350px', '450px']);
});
test('crowded labels move apart', t => {
  setCycle({ box_zones: [zone(4, 8), zone(9, 12, { boxIndex: 1 })] });
  draw(t, ['bitcoin'], [5], 'showBoxZone');
  const shown = page.boxMarksOverlay.children.filter(item => /^[HL]\d/.test(item.textContent));
  assert.deepEqual(shown.map(item => item.textContent.slice(0, 2)).sort(), ['H1', 'H2', 'L1', 'L2']);
  const spots = shown.map(item => item.getBoundingClientRect());
  spots.forEach((a, i) => spots.slice(i + 1).forEach(b => assert.ok(a.right < b.left || b.right < a.left || a.bottom < b.top || b.bottom < a.top)));
});
test('the first and last day of a box count as inside it', t => {
  setCycle({ box_zones: [zone(4, 8), zone(10, 14, { boxIndex: 1, hiDay: 9, loDay: 15 })] });
  draw(t, ['bitcoin'], [5], 'showBoxZone');
  assert.match(hover(dots()[0]), /고점일 Day 4 \(day-4\) 저점일 Day 8 \(day-8\)/);
  assert.match(hover(dots()[2]), /고점일 Day - 저점일 Day -/);
});
test('an unchanged price has no minus sign and no previous box means 100 percent', t => {
  setCycle({ box_zones: [zone(4, 8, { hi: 100, lo: 100 })], data: bars(times(30, [100, 100, 100])) });
  draw(t, ['bitcoin'], [5], 'showBoxZone');
  assert.match(hover(dots()[0]), /고점 100\.00% \/ \$200\.00 \+0\.0%.*저점 100\.00% \/ \$200\.00 \+0\.0% 100%대비/);
  assert.match(page.crosshairTooltip.innerHTML, /bt-up">\+0\.0%[\s\S]*bt-up">\+0\.0%/);
});
test('the box tooltip stays inside the chart', t => {
  setCycle({ box_zones: [zone(4, 8)] });
  page.chart.style = { left: '50px', top: '30px' };
  t.after(() => { page.chart.style = {}; });
  draw(t, ['bitcoin'], [5], 'showBoxZone');
  const low = page.boxMarksOverlay.children.find(item => item.className === 'cycle-low-mark');
  for (const type of ['mouseenter', 'mousemove']) {
    for (const mark of [dots()[0], low]) {
      const at = (x, y) => { hover(mark, x, y, type); return place(); };
      assert.deepEqual(at(150, 90), [116, 40]);
      assert.deepEqual(at(754, 90), [720, 40]); // Exactly 280px left.
      assert.deepEqual(at(755, 90), [415, 40]);
      assert.deepEqual(at(150, 40), [116, 4]);
    }
    hover(dots()[0], 150, 300, type);
    assert.deepEqual(place(), [116, 86]); // 500 high, 410 for the tooltip and a 4px margin.
  }
});
test('the cycle low explains itself', t => {
  setCycle({ data: bars(times(30, [102, 98, 100]).with(7, [80, 70, 75])) });
  draw(t, ['bitcoin'], [5]);
  const low = page.boxMarksOverlay.children.find(item => item.className === 'cycle-low-mark');
  assert.match(hover(low), /★ CYCLE LOW 저점 70\.00% 날짜 day-7 Day 7/);
  low.listeners.mouseleave();
  assert.equal(page.crosshairTooltip.style.display, 'none');
});
test('bear and bull labels sit in the middle of their phase', t => {
  const closes = Array.from({ length: 21 }, (_, x) => 60 + Math.abs(10 - x) * 4);
  setCycle({ data: bars(closes.map(close => [close + 1, close - 1, close])) });
  draw(t, ['bitcoin'], [5], 'showBearBull');
  assert.deepEqual(page.bearBullOverlay.children.map(item => [text(item.innerHTML).trim(), item.style.left, item.style.top]),
    [['BEAR 10d / -40.0%', '10px', '308px'], ['BULL 10d / 66.7%', '110px', '308px']]);
});
test('the crosshair tooltip flips at the right edge and signs unchanged prices', t => {
  setCycle({ box_zones: [zone(4, 8, { hi: 100, lo: 100 }), zone(9, 12, { boxIndex: 1, phase: 'BULL', hi: 100, lo: 100 }), zone(13, 16, { boxIndex: 2, hi: 100, lo: 100 })] });
  const series = draw(t, ['bitcoin'], [5], 'showBoxZone').series('bitcoin_5_close');
  const move = (time, x = 10) => { moveCrosshair({ time, point: { x, y: 100 }, seriesData: new Map([[series, { value: 100 }]]) }); return text(page.crosshairTooltip.innerHTML); };
  for (const time of [5, 10, 14]) assert.doesNotMatch(move(time), /-0\.0%/);
  assert.match(move(14), /\+0\.0%[\s\S]*\+0\.0%/);
  move(10, 724);
  const inside = place()[0];
  move(10, 725);
  assert.ok(place()[0] < inside);
  assert.deepEqual(problems, []);
  assert.ok(chartState.chart);
});
