import { beforeEach } from 'node:test';

// The shipped chart scripts with a stand-in DOM and chart library. One day is 10px wide; a price sits at 400 - price.
class Element {
  style = {};
  dataset = {};
  children = [];
  listeners = {};
  clientWidth = 1000;
  clientHeight = 500;
  markup = '';
  textContent = '';
  className = '';
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  set innerHTML(value) { this.markup = value; this.children = []; }
  get innerHTML() { return this.markup; }
  appendChild(child) { child.parent = this; this.children.push(child); }
  remove() { this.parent?.children.splice(this.parent.children.indexOf(this), 1); }
  addEventListener(type, run) { this.listeners[type] = run; }
  getBoundingClientRect() {
    const left = parseFloat(this.style.left || 0);
    const top = parseFloat(this.style.top || 0);
    return { left, top, right: left + 60, bottom: top + 12, width: 1000, height: 500 };
  }
}
const ids = ['chart', 'crosshairTooltip', 'boxMarksOverlay', 'bearBullOverlay', 'legend', 'statsBar', 'openMobileChartControls'];
export const page = Object.fromEntries(ids.map(id => [id, new Element()]));
globalThis.window = { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
globalThis.document = { getElementById: id => page[id] ?? null, createElement: () => new Element() };
// Redraws run on the next animation frame, as in a browser.
let frame = null;
globalThis.requestAnimationFrame = run => { frame = run; return 1; };
globalThis.cancelAnimationFrame = () => { frame = null; };
export const nextFrame = () => { const run = frame; frame = null; run?.(); };
globalThis.ResizeObserver = class { observe() {} };
globalThis.ALL_DATA = { bitcoin: { symbol: 'BTC' } }; // The page also has its data before the scripts load.

let crosshair;
export const moveCrosshair = param => crosshair(param);
let rangeListener;
export const pan = () => { rangeListener(); nextFrame(); };
export const removed = [];
// Like the real library, coordinateToTime only works when called on its time scale.
export const timeScale = {
  hiddenDays: new Set(),
  timeToCoordinate(day) { return this.hiddenDays.has(day) ? null : day * 10; },
  coordinateToTime(x) { return this.day(x); },
  day: x => x / 10,
  fitContent() {},
  subscribeVisibleTimeRangeChange(run) { rangeListener = run; },
  subscribeVisibleLogicalRangeChange() {},
};
const addSeries = type => options => ({
  type, options, data: [],
  setData(points) { this.data = points; },
  applyOptions(more) { Object.assign(this.options, more); },
  priceToCoordinate: price => 400 - price,
});
globalThis.LightweightCharts = {
  LineStyle: { Solid: 0, Dotted: 1, Dashed: 2 }, CrosshairMode: { Normal: 0 },
  createChart: () => ({
    addLineSeries: addSeries('line'), addAreaSeries: addSeries('area'), removeSeries: series => removed.push(series),
    applyOptions() {}, subscribeCrosshairMove: run => { crosshair = run; },
    timeScale: () => timeScale,
  }),
};
export const load = name => import(`../../public/legacy/dist/${name}.js`);
export const { chartState } = await load('chart-logic');
const { drawChart } = await load('chart-draw');
const { initLoadStateFromInitial } = await load('chart-lazy-load');
(await load('chart-render-init')).initChart();
(await load('chart-render-tooltip')).setupTooltip();

export const problems = [];
export const flags = ['showHighLow', 'showBoxZone', 'showBearBull', 'showPrediction', 'showExtendedForecast', 'showSubBox', 'showBB'];
export function draw(t, coins, cycles, ...options) {
  for (const flag of flags) chartState[flag] = options.includes(flag);
  chartState.selectedCoins = coins;
  chartState.activeCycles = new Set(cycles);
  drawChart();
  t.mock.timers.tick(200); // Labels are placed shortly after the lines.
  nextFrame();
  const drawn = Object.entries(chartState.seriesMap);
  return { count: pattern => drawn.filter(([key]) => pattern.test(key)).length, series: key => chartState.seriesMap[key] };
}
export const useData = getData => beforeEach(t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  problems.length = 0;
  timeScale.hiddenDays.clear();
  frame = null;
  t.mock.method(console, 'log', () => {});
  for (const level of ['warn', 'error']) t.mock.method(console, level, (...message) => problems.push(message));
  for (const key of Object.keys(ALL_DATA)) delete ALL_DATA[key];
  Object.assign(ALL_DATA, structuredClone(getData()));
  window.__DASHBOARD_LOAD_STATE__ = null;
  initLoadStateFromInitial();
});
export const labels = overlay => page[overlay].children.map(item => item.textContent || item.innerHTML);
