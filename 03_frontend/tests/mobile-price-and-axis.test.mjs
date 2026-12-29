import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { cycleTimeScaleOptions } from '../public/legacy/dist/chart-time-axis.js';
import { normalizePriceCandles, priceFormat, setupMobilePriceChart } from '../public/legacy/mobile-price-chart.mjs';

const cycle = { peak_date: '2024-02-28', data: [{ x: 4, date: '2024-03-04' }] };

test('a phone shows the recorded date for a single cycle', () => {
  assert.equal(cycleTimeScaleOptions(true, cycle).tickMarkFormatter(4), '03/04');
});

test('a missing point date is derived from the peak in UTC across leap day', () => {
  assert.equal(cycleTimeScaleOptions(true, cycle).tickMarkFormatter(1), '02/29');
});

test('a projected point rolls into the next month', () => {
  assert.equal(cycleTimeScaleOptions(true, cycle).tickMarkFormatter(2), '03/01');
});

test('pre-peak ticks can be rendered as dates', () => {
  assert.equal(cycleTimeScaleOptions(true, cycle).tickMarkFormatter(-1), '02/27');
});

test('an invalid peak does not generate a fake date', () => {
  assert.equal(cycleTimeScaleOptions(true, { peak_date: '2024-02-30' }).tickMarkFormatter(1), 'D1');
});

test('a malformed point date falls back to the peak date', () => {
  const invalid = { ...cycle, data: [{ x: 1, date: '2024-02-30' }] };
  assert.equal(cycleTimeScaleOptions(true, invalid).tickMarkFormatter(1), '02/29');
});

test('comparison on a phone uses short elapsed-day labels', () => {
  assert.equal(cycleTimeScaleOptions(true).tickMarkFormatter(425), 'D425');
});

test('desktop retains the original elapsed-day label', () => {
  assert.equal(cycleTimeScaleOptions(false, cycle).tickMarkFormatter(425), 'Day 425');
});

test('the renderer applies edge alignment only on phones', () => {
  for (const mobile of [true, false]) {
    const options = cycleTimeScaleOptions(mobile, cycle);
    assert.equal(options.fixLeftEdge, mobile);
    assert.equal(options.fixRightEdge, mobile);
  }
});

const valid = { date: '2026-12-05', open: 50, high: 55, low: 45, close: 52 };

test('valid OHLC prices are preserved', () => {
  assert.deepEqual(normalizePriceCandles([valid]), [{ time: valid.date, open: 50, high: 55, low: 45, close: 52 }]);
});

test('candles in descending database order are sorted chronologically', () => {
  const lower = { ...valid, date: '2026-12-04' };
  assert.deepEqual(normalizePriceCandles([valid, lower]).map(({ time }) => time), [lower.date, valid.date]);
});

test('a duplicate date is represented by its last valid row', () => {
  assert.equal(normalizePriceCandles([valid, { ...valid, close: 51 }]).at(0).close, 51);
});

test('a calendar date that does not exist is rejected', () => {
  assert.deepEqual(normalizePriceCandles([{ ...valid, date: '2026-02-29' }]), []);
});

test('timestamps are rejected by the daily candle parser', () => {
  assert.deepEqual(normalizePriceCandles([{ ...valid, date: '2026-12-05T00:00:00Z' }]), []);
});

test('missing or non-finite prices are rejected', () => {
  assert.deepEqual(normalizePriceCandles([null, { ...valid, open: undefined }, { ...valid, low: Infinity }]), []);
});

test('open and close must be within the high-low range', () => {
  assert.deepEqual(normalizePriceCandles([{ ...valid, high: 49 }, { ...valid, close: 40 }]), []);
});

test('zero prices are rejected', () => {
  assert.deepEqual(normalizePriceCandles([{ ...valid, low: 0 }]), []);
});

test('the price view keeps at most the latest 90 candles', () => {
  const rows = Array.from({ length: 91 }, (_, index) => ({
    ...valid,
    date: new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10),
  }));
  const result = normalizePriceCandles(rows);
  assert.equal(result.length, 90);
  assert.equal(result[0].time, '2026-01-02');
});

test('the price scale uses appropriate precision for fractional coins', () => {
  assert.equal(priceFormat(52).precision, 2);
  assert.equal(priceFormat(0.25).minMove, 0.0001);
  assert.equal(priceFormat(0.00004).precision, 8);
});

test('both mobile chart tabs have linked panels and keyboard focus state', () => {
  const shell = readFileSync(new URL('../public/legacy/chart-shell-v2.html', import.meta.url), 'utf8');
  assert.match(shell, /role="tablist"/);
  assert.match(shell, /id="priceViewTab"[^>]+aria-controls="priceChartPanel"[^>]+tabindex="-1" disabled/);
  assert.match(shell, /id="priceChartPanel"[^>]+aria-labelledby="priceViewTab"[^>]+hidden/);
});

function priceView(loadCandles, coinIds = ['bitcoin', 'ethereum']) {
  class Element extends EventTarget {
    attributes = new Map();
    value = '';
    hidden = false;
    append(option) { this.value ||= option.value; }
    setAttribute(name, value) { this.attributes.set(name, value); }
    focus() { this.focused = true; }
  }

  const ids = ['cycleViewTab', 'priceViewTab', 'cycleChartPanel', 'priceChartPanel', 'priceCoin', 'priceChart', 'priceChartMessage', 'priceChartStatus', 'retryPriceChart'];
  const elements = Object.fromEntries(ids.map((id) => [id, new Element()]));
  elements.priceViewTab.disabled = true;
  elements.priceChartPanel.hidden = true;
  elements.cycleViewTab.parentElement = new Element();
  const phone = new EventTarget();
  phone.matches = true;
  const requests = [];
  const drawn = [];
  const formats = [];
  let chartCount = 0;
  const styles = [];
  const errors = [];
  let cycleCoin = 'ethereum';
  const document = {
    defaultView: {
      matchMedia: () => phone,
      getComputedStyle: () => ({ getPropertyValue: (name) => ` ${name} ` }),
      console: { warn: (...message) => errors.push(message) },
    },
    body: { classList: { toggle() {} } },
    getElementById: (id) => elements[id],
    createElement: () => new Element(),
  };
  setupMobilePriceChart(document, {
    coins: coinIds.map((id) => ({ coin_id: id, symbol: id.toUpperCase() })),
    selectedCoin: () => cycleCoin,
    loadCandles(coin, signal) {
      requests.push({ coin, signal });
      return loadCandles(coin, signal);
    },
    charts: {
      createChart() {
        chartCount++;
        return {
          addCandlestickSeries: (options) => (styles.push(options), { setData: (points) => drawn.push(points), applyOptions: (options) => formats.push(options.priceFormat) }),
          timeScale: () => ({ fitContent() {} }),
        };
      },
    },
  });
  return { elements, phone, requests, drawn, formats, styles, errors, chartCount: () => chartCount, setCycleCoin: (coin) => { cycleCoin = coin; } };
}

const nextTask = () => new Promise(setImmediate);
const click = (element) => element.dispatchEvent(new Event('click'));

test('the price tab is enabled when its event handlers are installed', () => {
  const state = priceView(async () => [valid]);
  assert.equal(state.elements.priceViewTab.disabled, false);
});

test('market data is fetched only after opening Price and uses the selected cycle coin', async () => {
  const state = priceView(async () => [valid]);
  assert.equal(state.requests.length, 0);
  click(state.elements.priceViewTab);
  assert.equal(state.elements.priceChartStatus.textContent, 'Loading prices…');
  assert.equal(state.requests[0].coin, 'ethereum');
  await nextTask();
  assert.equal(state.elements.priceChartMessage.hidden, true);
  assert.equal(state.drawn.at(-1)[0].close, 52);
});

test('a stale request cannot overwrite the newly selected coin', async () => {
  const resolvePrice = new Map();
  const state = priceView((coin) => new Promise((resolve) => resolvePrice.set(coin, resolve)));
  click(state.elements.priceViewTab);
  state.elements.priceCoin.value = 'bitcoin';
  state.elements.priceCoin.dispatchEvent(new Event('change'));
  assert.equal(state.requests[0].signal.aborted, true);
  resolvePrice.get('bitcoin')([{ ...valid, close: 53 }]);
  await nextTask();
  resolvePrice.get('ethereum')([valid]);
  await nextTask();
  assert.equal(state.drawn.at(-1)[0].close, 53);
});

test('visiting Cycle and returning keeps the chosen Price coin', () => {
  const state = priceView(async () => [valid]);
  click(state.elements.priceViewTab);
  state.elements.priceCoin.value = 'bitcoin';
  state.elements.priceCoin.dispatchEvent(new Event('change'));
  click(state.elements.cycleViewTab);
  click(state.elements.priceViewTab);
  assert.equal(state.requests.at(-1).coin, 'bitcoin');
});

test('a different Cycle coin is carried into Price', () => {
  const state = priceView(async () => [valid]);
  click(state.elements.priceViewTab);
  click(state.elements.cycleViewTab);
  state.setCycleCoin('bitcoin');
  click(state.elements.priceViewTab);
  assert.equal(state.requests.at(-1).coin, 'bitcoin');
});

test('reselecting the active Price tab does not start another request', () => {
  const state = priceView(async () => [valid]);
  click(state.elements.priceViewTab);
  click(state.elements.priceViewTab);
  assert.equal(state.requests.length, 1);
});

test('a failed price request can be retried', async () => {
  let fail = true;
  const state = priceView(async () => {
    if (fail) throw new Error('unavailable');
    return [valid];
  });
  click(state.elements.priceViewTab);
  await nextTask();
  assert.equal(state.elements.priceChartStatus.textContent, 'Unable to load prices.');
  assert.equal(state.elements.retryPriceChart.hidden, false);
  assert.equal(state.errors.length, 1);
  fail = false;
  click(state.elements.retryPriceChart);
  await nextTask();
  assert.equal(state.elements.retryPriceChart.hidden, true);
});

test('later prices reuse the same chart and take their precision from the latest candle', async () => {
  const cheap = { ...valid, date: '2026-01-01', open: 0.02, high: 0.02, low: 0.02, close: 0.02 };
  const state = priceView(async () => [{ ...valid, date: '2025-12-31' }, cheap]);
  click(state.elements.priceViewTab);
  await nextTask();
  click(state.elements.retryPriceChart);
  await nextTask();
  assert.equal(state.drawn.filter((points) => points.length).length, 2);
  assert.equal(state.chartCount(), 1);
  assert.equal(state.formats.at(-1).precision, 4);
});

test('rising days use the bull colour and falling days the bear colour', async () => {
  const state = priceView(async () => [valid]);
  click(state.elements.priceViewTab);
  await nextTask();
  assert.deepEqual(state.styles, [{ upColor: '--color-bull', downColor: '--color-bear', wickUpColor: '--color-bull', wickDownColor: '--color-bear', borderVisible: false }]);
});

test('old candles disappear while another coin loads', async () => {
  let answer = Promise.resolve([valid]);
  const state = priceView(() => answer);
  click(state.elements.priceViewTab);
  await nextTask();
  answer = new Promise(() => {});
  click(state.elements.retryPriceChart);
  assert.deepEqual(state.drawn.at(-1), []);
  assert.equal(state.elements.priceChartStatus.textContent, 'Loading prices…');
});

test('empty prices get a dedicated state instead of drawing a chart', async () => {
  const state = priceView(async () => []);
  click(state.elements.priceViewTab);
  await nextTask();
  assert.match(state.elements.priceChartStatus.textContent, /No daily prices/);
  assert.equal(state.drawn.length, 0);
});

test('a missing coin list prevents a network request', () => {
  const state = priceView(async () => [valid], []);
  click(state.elements.priceViewTab);
  assert.equal(state.requests.length, 0);
  assert.equal(state.elements.priceChartStatus.textContent, 'No coins available.');
});

test('arrow keys switch to the other tab and other keys do nothing', () => {
  const state = priceView(async () => [valid]);
  const { cycleViewTab, priceViewTab, priceChartPanel } = state.elements;
  const press = (key, target) => {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key });
    Object.defineProperty(event, 'target', { value: target });
    cycleViewTab.parentElement.dispatchEvent(event);
    return [event.defaultPrevented, !priceChartPanel.hidden];
  };
  assert.deepEqual(press('Tab', cycleViewTab), [false, false]);
  assert.deepEqual(press('ArrowRight', cycleViewTab), [true, true]);
  assert.deepEqual(press('ArrowLeft', priceViewTab), [true, false]);
});

test('resizing within the phone layout keeps the Price view open', () => {
  const state = priceView(async () => [valid]);
  click(state.elements.priceViewTab);
  state.phone.dispatchEvent(new Event('change'));
  assert.equal(state.elements.priceChartPanel.hidden, false);
});

test('a Cycle coin missing from the Price list keeps the previous Price coin', () => {
  const state = priceView(async () => [valid]);
  state.setCycleCoin('unlisted');
  click(state.elements.priceViewTab);
  assert.equal(state.requests[0].coin, 'bitcoin');
});

test('the price precision changes exactly at one dollar and one cent', () => {
  assert.deepEqual([1, 0.99, 0.01, 0.0099].map((price) => priceFormat(price).precision), [2, 4, 4, 8]);
});

test('desktop sizing aborts the price request and restores the cycle chart', () => {
  const state = priceView(() => new Promise(() => {}));
  click(state.elements.priceViewTab);
  state.phone.matches = false;
  state.phone.dispatchEvent(new Event('change'));
  assert.equal(state.requests[0].signal.aborted, true);
  assert.equal(state.elements.priceChartPanel.hidden, true);
  assert.equal(state.elements.cycleChartPanel.hidden, false);
});

test('keyboard navigation opens Price and returns focus to Cycle with Home', () => {
  const state = priceView(async () => [valid]);
  const { cycleViewTab, priceViewTab } = state.elements;
  for (const [key, tab] of [['End', priceViewTab], ['Home', cycleViewTab]]) {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key });
    cycleViewTab.parentElement.dispatchEvent(event);
    assert.equal(tab.focused, true);
    assert.equal(tab.attributes.get('aria-selected'), 'true');
  }
});
