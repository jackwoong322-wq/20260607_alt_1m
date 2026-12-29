import assert from 'node:assert/strict';
import test from 'node:test';
import { setupMobilePriceChart } from '../public/legacy/mobile-price-chart.mjs';
import { chartState, draw, labels, load, moveCrosshair, page, pan, timeScale, useData } from './helpers/chart-page.mjs';

// The coin menu needs a little more DOM than the chart does.
const Element = page.chart.constructor;
Object.assign(Element.prototype, {
  querySelector(selector) { this.parts ??= {}; return this.parts[selector] ??= new Element(); },
  setAttribute(name, value) { this[name] = value; },
});
for (const id of ['cycleToggles', 'coinList', 'searchInput', 'allCoinsView', 'favoriteCoinsView']) page[id] = new Element();
const ui = await load('chart-ui');
const loader = await load('chart-lazy-load');
const { addSubBoxSeries } = await load('chart-series-subbox');
const { renderBearBullLabels } = await load('chart-render-overlays');
const { setupTooltip } = await load('chart-render-tooltip');

// 30 flat days: high 102, low 98, close 100, where 100 is $200.
const days = (changes = {}, count = 30) => Array.from({ length: count }, (_, x) => ({ x, high: 102, low: 98, close: 100, date: `day-${x}`, ...changes[x] }));
const cycle = (extra = {}) => ({ cycle_number: 5, cycle_name: 'Current', peak_date: '2025-10-06', peak_price: 200, data: days(), box_zones: [], ...extra });
const zone = (startX, endX, extra = {}) => ({ boxIndex: 0, phase: 'BEAR', startX, endX, hi: 110, lo: 90, hiDay: startX, loDay: endX,
  duration: endX - startX + 1, rangePct: '22.2', result: 'DOWN', is_prediction: 0, ...extra });
const forecast = (startX, endX, extra = {}) => zone(startX, endX, { is_prediction: 1, result: 'PRED_BEAR', ...extra });
useData(() => {
  window.__DASHBOARD_MANIFEST__ = null;
  return { bitcoin: { symbol: 'BTC', name: 'Bitcoin', cycles: [cycle()] } };
});
const show = (t, extra, ...options) => {
  ALL_DATA.bitcoin.cycles = [cycle(extra)];
  return draw(t, ['bitcoin'], [5], ...options);
};
const marks = () => page.boxMarksOverlay.children;
const mark = pattern => marks().find(item => pattern.test(item.textContent));
const dots = () => marks().filter(item => /^bz-mark/.test(item.className));
const left = item => item.style.left;
const at = item => [item.style.left, item.style.top];
const plain = html => html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const points = series => series?.data.map(point => [point.time, point.value]);
const hover = (dot, y = 100, type = 'mouseenter') => { dot.listeners[type]({ clientX: 100, clientY: y }); return plain(page.crosshairTooltip.innerHTML); };

// --- Drawing ---
test('the LOW marker takes the first of two equal lows', t => {
  show(t, { data: days({ 6: { low: 70 }, 9: { low: 70 } }) });
  assert.equal(left(mark(/LOW 70/)), '72px');
});
test('a bear forecast moves LOW to its nearest recorded day, the earlier one when tied', t => {
  const data = days({ 12: { low: 70 } });
  show(t, { data, box_zones: [forecast(0, 9)] }, 'showPrediction');
  assert.equal(left(mark(/LOW 98/)), '12px');
  show(t, { data: data.toSpliced(15, 1), box_zones: [forecast(15, 40)] }, 'showPrediction');
  assert.equal(left(mark(/LOW 98/)), '152px');
});
test('a selected coin without data or cycles does not stop the others', t => {
  ALL_DATA.empty = { symbol: 'E', cycles: null };
  assert.equal(draw(t, ['gone', 'empty', 'bitcoin'], [5]).count(/_close$/), 1);
});
test('the console lists the forecasts of exactly the cycles that have one', t => {
  const report = prediction_paths => {
    show(t, { prediction_paths });
    return console.log.mock.calls.map(call => call.arguments).findLast(([text]) => /prediction_paths/.test(text))[1];
  };
  const bull = { bull: [{ x: 29, value: 100 }], bear: [] };
  assert.deepEqual(report(bull), { BTC_cycle5: bull });
  assert.equal(report({ bull: [], bear: [] }), undefined);
  assert.equal(report(undefined), undefined);
});
test('an active box continues from the last close and skips unknown prices', t => {
  const line = (extra, data = days({ 29: { close: 120 } })) => points(show(t, { data, box_zones: [zone(20, 40, { result: 'BEAR_ACTIVE', hiDay: 35, loDay: 28, ...extra })] }).series('bitcoin_5_active_0'));
  assert.deepEqual(line({}), [[29, 120], [35, 110]]);
  assert.deepEqual(line({}, days({ 29: { close: undefined } })), [[29, 100], [35, 110]]);
  assert.deepEqual(line({ result: 'PRED_BULL_ACTIVE', loDay: 33 }), [[29, 120], [33, 90], [35, 110]]);
  assert.deepEqual(line({ result: 'PRED_BEAR_ACTIVE' }), [[29, 120], [35, 110]]);
  assert.equal(line({ hi: null }), undefined);
  assert.equal(line({ endX: 29 }), undefined); // The box ended on the last recorded day.
});
test('a box without a start day gets no lines', t => {
  const { series } = show(t, { box_zones: [zone(null, 8)] }, 'showBoxZone');
  assert.deepEqual(['bhi0', 'blo0', 'bfill0'].map(key => points(series('bitcoin_5_' + key))), [[], [], []]);
});
test('phase backgrounds are red then green and reach 5 percent above the highest close', t => {
  const data = days(Object.fromEntries(Array.from({ length: 21 }, (_, x) => [x, { close: x < 10 ? 120 - x * 6 : x * 6 }])), 21);
  const { series } = show(t, { data }, 'showBearBull');
  assert.deepEqual(points(series('bitcoin_5_bb0')), [[0, 126], [10, 126]]);
  assert.deepEqual(points(series('bitcoin_5_bb1')), [[10, 126], [20, 126]]);
  assert.deepEqual([0, 1].map(i => series('bitcoin_5_bb' + i).options.topColor), ['rgba(255,68,102,0.07)', 'rgba(0,255,136,0.07)']);
  assert.deepEqual(page.bearBullOverlay.children.map(item => item.className), ['bb-label bb-bear', 'bb-label bb-bull']);
  data[0].x = NaN;
  assert.deepEqual(points(show(t, { data }, 'showBearBull').series('bitcoin_5_bb0')), []);
});

// --- Marks on the chart ---
test('a sub-box bracket and its label sit above the band', t => {
  show(t, { sub_boxes: [{ parentBoxIndex: 0, subBoxLabel: 'A', startX: 3, endX: 9, upper: 82, lower: 58 }] }, 'showSubBox');
  const bracket = marks().find(item => item.className === 'subbox-bracket');
  assert.deepEqual([...at(bracket), bracket.style.width], ['30px', '292px', '60px']);
  assert.deepEqual(at(mark(/^S#1-A/)), ['60px', '276px']);
});
test('sub-box marks stay inside the chart and need a position', t => {
  t.after(() => { page.chart.clientHeight = 500; });
  page.chart.clientHeight = 300;
  const { series } = show(t, { sub_boxes: [{ parentBoxIndex: 0, subBoxLabel: 'A', startX: 97, endX: 99, upper: 82, lower: 58 }] }, 'showSubBox');
  assert.deepEqual(at(mark(/^S#1-A/)), ['952px', '256px']); // The bracket stops 28px above the bottom.
  series('bitcoin_5_close').priceToCoordinate = () => null;
  pan();
  assert.equal(mark(/^S#1-A/), undefined);
});
test('sub-boxes need a price line to belong to', t => {
  show(t, {}, 'showSubBox');
  const before = Object.keys(chartState.seriesMap);
  addSubBoxSeries('bitcoin', ALL_DATA.bitcoin, cycle({ sub_boxes: [{ startX: 3, endX: 9, upper: 82, lower: 58 }] }), 5, null);
  assert.deepEqual(Object.keys(chartState.seriesMap), before);
});
test('a box is compared with the box numbered before it, else the one listed before it', t => {
  const before = zone(2, 6, { hi: 120, hiDay: 4 });
  show(t, { box_zones: [before, zone(14, 18, { boxIndex: 2, hi: 150 }), zone(8, 12, { boxIndex: 1, loDay: 10 })] }, 'showBoxZone');
  assert.equal(mark(/^L2/).textContent, 'L2 98.0%($196) -18.3%(6d)');
  show(t, { box_zones: [{ ...before, boxIndex: null }, zone(8, 12, { boxIndex: null, loDay: 10 })] }, 'showBoxZone');
  assert.equal(mark(/^L2/).textContent, 'L2 98.0%($196) -18.3%(6d)');
  assert.ok(mark(/^H2 102/));
  assert.match(hover(dots()[2]), /^BEAR Box #2 .* Range 22\.2% /);
});
test('days since the previous high use its highest recorded day', t => {
  const elapsed = highest => {
    const data = days({ 1: { high: 130 }, 4: { high: 104 }, 7: { high: 130 }, [highest]: { high: 110 } });
    show(t, { data, box_zones: [zone(2, 6, { hiDay: undefined }), zone(8, 12, { boxIndex: 1, loDay: 10 })] }, 'showBoxZone');
    return [mark(/^L2/).textContent.match(/\((\d+)d\)/)[1], hover(dots()[2]).match(/직전 박스 고점대비 \/ (\S+)/)[1]];
  };
  assert.deepEqual([2, 3, 6].map(elapsed), [['8', '8d'], ['7', '7d'], ['4', '4d']]);
  show(t, { data: days({ 3: { high: 110 }, 5: { high: 110 } }), box_zones: [zone(2, 6, { hiDay: undefined }), zone(8, 12, { boxIndex: 1, loDay: 10 })] }, 'showBoxZone');
  assert.match(mark(/^L2/).textContent, /\(7d\)$/); // The first of equal highs.
});
test('box dots use the first of equal highs and lows', t => {
  const lefts = (extra, data) => { show(t, { data: data ?? days(), box_zones: [zone(4, 20, extra)] }, 'showBoxZone'); return dots().map(left); };
  assert.deepEqual(lefts({ loDay: 10 }), ['110px', '100px']); // A bear box: the high after its low.
  assert.deepEqual(lefts({ phase: 'BULL', hiDay: 10 }), ['100px', '110px']);
  const twice = { 6: { high: 110 }, 7: { low: 90 }, 8: { high: 110 }, 9: { low: 90 } };
  assert.deepEqual(lefts({ hiDay: null, loDay: null }, days(twice)), ['60px', '70px']);
  assert.deepEqual(lefts({ phase: 'BULL', hiDay: null, loDay: null }, days(twice)), ['60px', '70px']);
  // Only days of the box count, including its first and last.
  assert.deepEqual(lefts({ hiDay: null, loDay: null }, days({ 3: { high: 120 }, 4: { high: 110 }, 20: { low: 90 }, 21: { low: 80 } })), ['40px', '200px']);
  assert.deepEqual(lefts({ hiDay: null, loDay: null }, days({ 3: { low: 80 }, 4: { low: 90 }, 20: { high: 110 }, 21: { high: 120 } })), ['200px', '40px']);
  assert.deepEqual(lefts({ loDay: 10 }, days({ 20: { high: 110 } })), ['200px', '100px']);
  assert.deepEqual(lefts({ phase: 'BULL', hiDay: 10 }, days({ 20: { low: 90 } })), ['100px', '200px']);
  assert.deepEqual(lefts({ phase: 'BULL', hiDay: 20, loDay: 15 }), ['200px', '150px']);
});
test('a day without a high or low falls back to the box prices', t => {
  show(t, { data: days({ 8: { high: undefined, low: undefined } }), box_zones: [zone(4, 8, { hiDay: 8 })] }, 'showBoxZone');
  assert.deepEqual(labels('boxMarksOverlay').filter(text => /^[HL]1/.test(text)), ['H1 110.0%($220) +22.2%(0d)', 'L1 90.0%($180) -10.0%(8d)']);
  assert.match(hover(dots()[0]), /현재박스 저점대비 \/ 0d .*100%대비 \/ 8d .*고점일 Day 8 \(day-8\)/);
});
test('box labels abbreviate dollars and omit a change that cannot be calculated', t => {
  const data = days().map(day => ({ ...day, high: 100 }));
  const texts = (peak_price, ...box_zones) => { show(t, { data, peak_price, box_zones }, 'showBoxZone'); return [mark(/^H1/).textContent, hover(dots()[0]).match(/고점 (.*?) 현재/)[1]]; };
  const even = zone(4, 8, { lo: 100 });
  assert.deepEqual(texts(1000, even), ['H1 100.0%($1K) +0.0%(0d)', '100.00% / $1,000 +0.0%']);
  assert.deepEqual(texts(10, even), ['H1 100.0%($10) +0.0%(0d)', '100.00% / $10.00 +0.0%']);
  assert.deepEqual(texts(200, zone(4, 8, { hi: 0, lo: 0 }), zone(9, 12, { boxIndex: 1 })), ['H1 100.0%($200)', '100.00% / $200.00 -']);
  assert.equal(mark(/^L2/).textContent, 'L2 98.0%($196)');
});
test('labels show up to the very edge of the chart', t => {
  t.after(() => { page.chart.clientHeight = 500; });
  const shown = (height, prices) => {
    page.chart.clientHeight = height;
    show(t, { data: days().map(day => ({ ...day, ...prices })), box_zones: [zone(4, 8)] }, 'showBoxZone');
    return [mark(/^H1/), mark(/^L1/)].map(item => item.style.display);
  };
  assert.deepEqual([280, 279].map(height => shown(height)[0]), ['block', 'none']);
  assert.deepEqual([308, 307].map(height => shown(height)[1]), ['block', 'none']);
  assert.deepEqual([382, 383].map(high => shown(500, { high })[0]), ['block', 'none']);
  assert.deepEqual([406, 407].map(low => shown(500, { low, high: 410 })[1]), ['block', 'none']);
});
test('a forecast path without a last price has no end label', t => {
  for (const value of [null, NaN]) {
    const path = [{ x: 29, value: 100 }, { x: 40, value: 120 }, { x: 50, value }];
    show(t, { prediction_paths: { bull: path, bear: path } }, 'showPrediction');
    assert.equal(mark(/예측/), undefined);
  }
});
test('marks without a position on the chart are left out', t => {
  timeScale.hiddenDays.add(12);
  show(t, { data: days({ 12: { low: 70 } }) });
  assert.equal(mark(/LOW/), undefined);
  const { series } = show(t, { data: days({ 10: { close: 60 } }) }, 'showBearBull');
  const phases = () => labels('bearBullOverlay').map(text => text.slice(0, 4));
  assert.deepEqual(phases(), ['BEAR', 'BULL']);
  timeScale.hiddenDays.add(5);
  show(t, { data: days({ 10: { close: 60 } }) }, 'showBearBull');
  assert.deepEqual(phases(), ['BULL']);
  chartState.showBearBull = false;
  renderBearBullLabels([{ type: 'BULL', startX: 10, endX: 29, startVal: 60, endVal: 100 }], timeScale, series('bitcoin_5_close'));
  assert.deepEqual(phases(), []);
});
test('a forecast box with a broken price gets no marks', t => {
  for (const bad of [{ hi: null }, { lo: null }, { hi: NaN }, { lo: Infinity }]) {
    show(t, { box_zones: [forecast(30, 50, bad)] }, 'showBoxZone', 'showPrediction');
    assert.equal(dots().length, 0);
    assert.ok(mark(/LOW/));
  }
  show(t, { data: days().map(day => ({ ...day, low: NaN })) });
  assert.equal(mark(/LOW/), undefined);
});
test('a price without a position borrows the position of the other', t => {
  const { series } = show(t, { box_zones: [zone(4, 20)] }, 'showBoxZone');
  const tops = hidden => {
    series('bitcoin_5_close').priceToCoordinate = price => price === hidden ? null : 400 - price;
    pan();
    return dots().map(dot => dot.style.top);
  };
  assert.deepEqual(tops(102), ['302px', '302px']);
  assert.deepEqual(tops(98), ['298px', '298px']);
});
test('box labels keep to the visible edge of the box and inside the chart', t => {
  const lefts = (box, ...hidden) => {
    timeScale.hiddenDays = new Set(hidden);
    show(t, { box_zones: [box] }, 'showBoxZone');
    return [left(mark(/^H1/)), left(mark(/^L1/))];
  };
  const box = zone(10, 20, { loDay: 15 });
  assert.deepEqual(lefts(box), ['150px', '150px']);
  assert.deepEqual(lefts(box, 20), ['100px', '100px']);
  assert.deepEqual(lefts(box, 10), ['200px', '200px']);
  assert.deepEqual(lefts(box, 10, 20), ['160px', '150px']); // Over their own dots.
  assert.deepEqual(lefts(zone(97, 99)), ['960px', '960px']);
});
test('a dot outside the view waits at the nearest edge', t => {
  t.mock.method(timeScale, 'day', x => 20 + x / 20); // Days 20 to 70 are visible.
  const low = day => {
    timeScale.hiddenDays.add(day);
    show(t, { box_zones: [zone(day, day + 1, { loDay: day })] }, 'showBoxZone');
    return left(dots()[1]);
  };
  assert.deepEqual([10, 80, 40].map(low), ['0px', '1000px', '500px']);
  show(t, { box_zones: [zone(80, 81, { phase: 'BULL' })] }, 'showBoxZone');
  assert.equal(left(dots()[0]), '1000px');
  timeScale.day = x => x ? null : 20; // No recorded day at the right edge.
  assert.equal(low(80), '500px');
});
test('a label moves only when it would touch another', t => {
  // The first label is at 500,272 and is 60 by 12, with a gap of 10.
  const second = (day, hi) => {
    show(t, { box_zones: [forecast(45, 55), forecast(day - 5, day + 5, { boxIndex: 1, hi })] }, 'showBoxZone', 'showPrediction', 'showExtendedForecast');
    return at(mark(/^H2/));
  };
  assert.deepEqual(second(58, 110), ['580px', '272px']);
  assert.deepEqual(second(42, 110), ['420px', '272px']);
  assert.deepEqual(second(50, 133), ['500px', '249px']);
  assert.deepEqual(second(50, 87), ['500px', '295px']);
  // Exactly 10 apart is still too close, wherever the overlay sits on the page.
  t.after(() => { page.boxMarksOverlay.style = {}; });
  for (const style of [{}, { left: '50px', top: '30px' }]) {
    page.boxMarksOverlay.style = style;
    assert.deepEqual(second(57, 110), ['626px', '248px']);
    assert.deepEqual(second(43, 110), ['486px', '248px']);
    assert.deepEqual(second(50, 132), ['556px', '226px']);
    assert.deepEqual(second(50, 88), ['612px', '246px']);
    assert.deepEqual(second(58, 110), ['580px', '272px']);
    assert.deepEqual(second(50, 87), ['500px', '295px']);
  }
});
test('FORECAST marks the earliest start even when a later forecast ends first', t => {
  show(t, { box_zones: [forecast(30, 60), forecast(35, 40)] }, 'showPrediction', 'showExtendedForecast');
  assert.equal(left(mark(/^FORECAST/)), '300px');
  show(t, { box_zones: [zone(4, 20)] }, 'showPrediction');
  assert.equal(mark(/^NOW/), undefined); // Nothing is forecast.
});
test('boxes disappear on the next redraw once their option is off', t => {
  show(t, { box_zones: [zone(4, 20)] }, 'showBoxZone');
  chartState.showBoxZone = false;
  pan();
  assert.equal(dots().length, 0);
});
test('active boxes are dashed and coloured by their direction', t => {
  const look = (phase, result) => {
    show(t, { box_zones: [zone(4, 20, { phase, result })] }, 'showBoxZone');
    return [dots()[0].className, mark(/^H1/).style.color];
  };
  assert.deepEqual(look('BEAR', 'DOWN'), ['bz-mark', '#ff6688']);
  assert.deepEqual(look('BULL', 'UP'), ['bz-mark', '#FFD700']);
  for (const prefix of ['', 'PRED_']) {
    assert.deepEqual(look('BEAR', prefix + 'BEAR_ACTIVE'), ['bz-mark prediction', '#ff6688']);
    assert.deepEqual(look('BULL', prefix + 'BULL_ACTIVE'), ['bz-mark prediction', '#FFD700']);
  }
});
test('a forecast tooltip gives whichever reasons are known', t => {
  const reason = box_zones => {
    ALL_DATA.alt = { symbol: 'ALT', name: 'Alt', cycles: [cycle({ box_zones })] };
    loader.initLoadStateFromInitial();
    draw(t, ['alt'], [5], 'showBoxZone', 'showPrediction');
    return hover(dots().at(-1)).match(/Reason (.*?) 고점일/)?.[1];
  };
  show(t, { box_zones: [forecast(30, 50)] }, 'showBoxZone', 'showPrediction');
  assert.match(hover(dots()[0]), /Reason BTC Cycle Pos: 8% \(Normal\) · Based on BTC Historical Data Only /);
  const recorded = zone(4, 20, { phase: 'BULL' });
  const next = forecast(30, 50, { boxIndex: 1 });
  assert.equal(reason([next]), 'BTC Cycle Pos: 8% (Normal)');
  delete ALL_DATA.bitcoin;
  assert.equal(reason([recorded, next]), 'Avg Box Count: 1.0 / now #2');
  assert.equal(reason([next]), undefined);
});
test('the box tooltip fits a short chart', t => {
  show(t, { box_zones: [zone(4, 8)] }, 'showBoxZone');
  t.mock.method(page.chart, 'getBoundingClientRect', () => ({ left: 0, top: 0, width: 1000, height: 300 }));
  for (const type of ['mouseenter', 'mousemove']) {
    const top = y => { hover(dots()[0], y, type); return page.crosshairTooltip.style.top; };
    assert.deepEqual([28, 29, 200].map(top), ['8px', '4px', '4px']); // 292px high, so 8px is the last place it fits.
  }
});

test('the cycle low tooltip follows the pointer inside the chart', t => {
  show(t, { box_zones: [zone(4, 8, { hiDay: 8, loDay: 4 })] }, 'showBoxZone');
  assert.match(hover(dots()[0]), /저점일 Day 4 \(day-4\)/);
  const low = marks().find(item => item.className === 'cycle-low-mark');
  const top = (y, type) => { hover(low, y, type); return page.crosshairTooltip.style.top; };
  assert.deepEqual([19, 20, 120, 121].map(y => top(y)), ['4px', '0px', '100px', '90px']);
  assert.deepEqual([19, 20].map(y => top(y, 'mousemove')), ['4px', '0px']);
});

// --- Crosshair tooltip ---
const pointAt = (chart, time, y = 100, number = 5) => {
  moveCrosshair({ time, point: { x: 10, y }, seriesData: new Map([[chart.series(`bitcoin_${number}_close`), { value: 100 }]]) });
  return plain(page.crosshairTooltip.innerHTML);
};
test('a bull box is measured from the cycle low first, then from the previous box', t => {
  const unnumbered = (...args) => ({ ...zone(...args), boxIndex: null });
  const chart = show(t, { data: days({ 5: { low: 40 } }), box_zones: [
    unnumbered(2, 8, { lo: 50 }), unnumbered(9, 14, { phase: 'BULL', hi: 120, lo: 60 }),
    unnumbered(15, 20, { phase: 'BULL', hi: 150, lo: 100 }), zone(21, 25, { boxIndex: 6, hi: 90, lo: 75 }) ] }, 'showBoxZone');
  assert.match(pointAt(chart, 10), /BULL Box #2 고점 120\.00% \/ \$240\.00 \+200\.0% \(사이클저점 대비\) 저점 60\.00% \/ \$120\.00 -50\.0% \(현재박스 고점 대비\)/);
  assert.match(pointAt(chart, 16), /BULL Box #3 .*\+150\.0% \(직전박스 저점 대비\) .*-33\.3% \(현재박스 고점 대비\)/);
  assert.match(pointAt(chart, 22), /BEAR Box #7 .*\+20\.0% \(현재박스 저점 대비\) .*-50\.0% \(직전박스 고점 대비\)/);
});
test('unchanged prices count as a rise', t => {
  const even = { hi: 100, lo: 100 };
  const chart = show(t, { data: days().map(day => ({ ...day, low: 100 })), box_zones: [zone(2, 8, even), zone(9, 14, { ...even, phase: 'BULL' }), zone(15, 20, even)] }, 'showBoxZone');
  for (const day of [10, 16]) {
    pointAt(chart, day);
    assert.equal(page.crosshairTooltip.innerHTML.match(/color:#00ff88;margin-left:6px">\+0\.0%/g)?.length, 2);
  }
});
test('one coin is named by its cycle and coloured by its cycle', t => {
  for (const [number, color] of [[5, '#FF69B4'], [9, '#FF4D4D']]) {
    ALL_DATA.bitcoin.cycles = [cycle({ cycle_number: number })];
    loader.initLoadStateFromInitial();
    assert.equal(pointAt(draw(t, ['bitcoin'], [number]), 5, 100, number), 'Day 5 Current 100.00% day-5');
    assert.match(page.crosshairTooltip.innerHTML, new RegExp(`tt-dot" style="background:${color}"`));
  }
});
test('an impossible dollar amount is left out', t => {
  const chart = show(t, { peak_price: 1e308, box_zones: [zone(4, 8)] }, 'showBoxZone');
  assert.match(pointAt(chart, 5), /고점 110\.00% \/ - /);
  assert.match(hover(dots()[0]), /고점 102\.00% \/ - /);
  assert.match(mark(/^H1/).textContent, /^H1 102\.0% \+/);
});
test('the tooltip may touch the top of the chart', t => {
  const chart = show(t);
  assert.deepEqual([20, 19].map(y => { pointAt(chart, 5, y); return page.crosshairTooltip.style.top; }), ['0px', '4px']);
});
test('a page without the tooltip or chart element is left alone', t => {
  const chart = show(t);
  for (const id of ['crosshairTooltip', 'chart']) {
    const element = page[id];
    delete page[id];
    try { setupTooltip(); } finally { page[id] = element; }
    assert.match(pointAt(chart, 5), /^Day 5 /);
  }
});

// --- Cycle buttons ---
const buttons = () => { ui.buildCycleToggles(); return page.cycleToggles.children; };
const names = () => buttons().map(button => button.textContent);
const select = (cycles, coins = ['bitcoin']) => { chartState.selectedCoins = coins; chartState.activeCycles = new Set(cycles); };
const manifest = coins => { window.__DASHBOARD_MANIFEST__ = { coins }; };
const numbered = (...numbers) => numbers.map(cycle_number => ({ cycle_number }));
test('a loaded cycle missing from the manifest is still available', () => {
  manifest([{ coin_id: 'bitcoin', cycles: numbered(4) }]);
  assert.deepEqual([3, 4, 5].map(number => loader.isCycleAvailable('bitcoin', number)), [false, true, true]);
});
test('a cycle that finishes loading updates its button and the chart', async t => {
  t.after(() => { delete window.__fetchCycleData_frontend; });
  manifest([{ coin_id: 'bitcoin', cycles: numbered(4) }]);
  ALL_DATA.bitcoin.cycles = [];
  select([4]);
  assert.deepEqual(names(), ['CYCLE 4']);
  window.__fetchCycleData_frontend = async () => ({ cycle: cycle({ cycle_number: 4, cycle_name: 'Fourth' }) });
  await loader.ensureCycleLoaded('bitcoin', 4);
  assert.deepEqual(page.cycleToggles.children.map(button => button.textContent), ['FOURTH']);
  assert.ok(chartState.seriesMap.bitcoin_4_close);
});
test('only positive cycle numbers get a button', () => {
  manifest([{ coin_id: 'bitcoin', cycles: numbered(-1, 0, 'x', 3) }]);
  ALL_DATA.bitcoin.cycles = [-2, 0, 'y', 4].map(cycle_number => cycle({ cycle_number }));
  select([3]);
  assert.deepEqual(names(), ['CYCLE 3', 'CURRENT']);
});
test('a selection without cycles keeps the active cycles', () => {
  ALL_DATA.bitcoin.cycles = [];
  select([5]);
  assert.deepEqual(names(), []);
  ui.initDefaults();
  assert.deepEqual([...chartState.activeCycles], [5]);
});
test('the active button has the colours of its cycle', () => {
  ALL_DATA.bitcoin.cycles = [5, 9].map(cycle_number => cycle({ cycle_number }));
  select([5, 9]);
  assert.deepEqual(buttons().map(button => button.style.cssText), [
    'border-color:#FF69B4;color:#FF69B4;background:rgba(255,105,180,0.08)', 'border-color:#FF4D4D;color:#FF4D4D;background:rgba(255,77,77,0.08)']);
});
test('a button shows the combined state of the selected coins', () => {
  const states = { 1: ['loaded', 'loaded'], 2: ['loaded', 'empty'], 3: ['loaded', 'unloaded'], 4: ['loaded', 'missing'], 5: ['empty', 'empty'],
    6: ['loaded', 'loading'], 7: ['loaded', 'error'], 8: ['loaded', 'loaded'], 9: ['empty', 'unloaded'] };
  const coins = ['bitcoin', 'alt'];
  const has = (coin, wanted) => Object.keys(states).filter(number => wanted.includes(states[number][coin])).map(Number);
  coins.forEach((id, coin) => {
    ALL_DATA[id] = { symbol: id, cycles: [...has(coin, ['loaded']).map(cycle_number => cycle({ cycle_number, cycle_name: '' })), ...has(coin, ['empty']).map(cycle_number => cycle({ cycle_number, cycle_name: '', data: [] }))] };
  });
  manifest(coins.map((coin_id, coin) => ({ coin_id, cycles: numbered(...Object.keys(states).filter(number => states[number][coin] !== 'missing')) })));
  loader.initLoadStateFromInitial();
  const { loadingCycles, loadError } = window.__DASHBOARD_LOAD_STATE__;
  loadingCycles.set('alt:6', Promise.resolve());
  loadError.set('alt:7', 'offline');
  select([8], coins);
  assert.deepEqual(buttons().map(({ textContent, style }) => [textContent, style.opacity, style.borderColor, style.color]), [
    ['CYCLE 1', undefined, '#2d4a68', undefined],
    ['CYCLE 2', undefined, '#2d4a68', undefined],
    ['CYCLE 3', undefined, undefined, undefined],
    ['CYCLE 4', '0.45', '#2d4a68', undefined],
    ['CYCLE 5 EMPTY', undefined, '#4a6080', '#6882a7'],
    ['CYCLE 6 LOADING', undefined, '#FFB800', '#FFB800'],
    ['CYCLE 7 ERROR', undefined, '#ff4466', '#ff92aa'],
    ['CYCLE 8', undefined, undefined, undefined], // Active, so it keeps the cycle colour.
    ['CYCLE 9', undefined, undefined, undefined],
  ]);
});
test('clicking a cycle button shows or hides that cycle', async () => {
  ALL_DATA.bitcoin.cycles = [4, 5].map(cycle_number => cycle({ cycle_number }));
  loader.initLoadStateFromInitial();
  select([5]);
  const click = async () => {
    buttons()[0].onclick();
    await new Promise(setImmediate);
    return Object.keys(chartState.seriesMap);
  };
  assert.deepEqual(await click(), ['bitcoin_4_close', 'bitcoin_5_close']);
  assert.deepEqual(await click(), ['bitcoin_5_close']);
});

// --- Coin list ---
test('switching between ALL and favourites keeps the search and explains an empty list', t => {
  manifest(['BTC', 'ETH', 'ADA'].map(symbol => ({ coin_id: symbol === 'BTC' ? 'bitcoin' : symbol, symbol, name: symbol, cycles: [] })));
  select([5]);
  const { coinList, searchInput } = page;
  const view = (id, query = '') => {
    searchInput.value = query;
    page[id].listeners.click();
    return coinList.children.map(row => row.dataset.id ?? row.textContent);
  };
  t.after(() => { view('allCoinsView'); });
  const hint = 'Tap ☆ next to a coin in ALL to add it here.';
  assert.deepEqual(view('allCoinsView'), ['bitcoin', 'ETH', 'ADA']);
  assert.deepEqual(view('allCoinsView', 'ada'), ['ADA']);
  assert.deepEqual(view('allCoinsView', 'none'), ['No coins found.']);
  assert.deepEqual(view('favoriteCoinsView'), ['bitcoin', hint]);
  assert.deepEqual(view('favoriteCoinsView', 'btc'), ['bitcoin']);
  assert.deepEqual(view('favoriteCoinsView', 'ada'), ['No coins found.']);
});

// --- Price tab ---
test('prices appear on retry after the price chart failed to start', async () => {
  const elements = {};
  const make = () => Object.assign(new EventTarget(), { append() {}, setAttribute() {}, value: 'btc', hidden: true });
  const drawn = [];
  let attempts = 0;
  setupMobilePriceChart({
    defaultView: { matchMedia: make, getComputedStyle: () => ({ getPropertyValue: name => name }), console: { warn() {} } },
    body: { classList: { toggle() {} } },
    getElementById: id => elements[id] ??= Object.assign(make(), { parentElement: make() }),
    createElement: make,
  }, {
    coins: [{ coin_id: 'btc', symbol: 'BTC' }], selectedCoin: () => 'btc',
    loadCandles: async () => [{ date: '2026-12-05', open: 50, high: 55, low: 45, close: 52 }],
    charts: { createChart: () => ({
      addCandlestickSeries() {
        if (++attempts === 1) throw new Error('not ready');
        return { applyOptions() {}, setData: rows => drawn.push(rows.map(row => row.close)) };
      },
      timeScale: () => ({ fitContent() {} }),
    }) },
  });
  const click = async id => { elements[id].dispatchEvent(new Event('click')); await new Promise(setImmediate); return elements.priceChartStatus.textContent; };
  assert.equal(await click('priceViewTab'), 'Unable to load prices.');
  assert.equal(await click('retryPriceChart'), '');
  assert.deepEqual(drawn, [[52]]);
});
