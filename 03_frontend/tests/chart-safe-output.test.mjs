import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { buildShell } from '../src/lib/buildShell.ts';
import { chartState, draw, labels, load, moveCrosshair, page, pan, timeScale, useData } from './helpers/chart-page.mjs';

const { initLoadStateFromInitial } = await load('chart-lazy-load');
const cycle = extra => ({ cycle_number: 5, cycle_name: 'Current', peak_date: '2025-10-06', peak_price: 200, box_zones: [],
  data: Array.from({ length: 30 }, (_, x) => ({ x, high: 102, low: 98, close: 100, date: `day-${x}` })), ...extra });
useData(() => { window.__DASHBOARD_MANIFEST__ = null; return { bitcoin: { symbol: 'BTC', name: 'Bitcoin', cycles: [cycle()] } }; });

// --- Sub-box names while zoomed in ---
const subBox = (startX, endX, subBoxLabel) => ({ parentBoxIndex: 0, subBoxLabel, startX, endX, upper: 82, lower: 58 });
const names = () => labels('boxMarksOverlay').filter(text => text.startsWith('S#1-')).map(text => text[4]);
const show = (t, ...sub_boxes) => { ALL_DATA.bitcoin.cycles = [cycle({ sub_boxes })]; draw(t, ['bitcoin'], [5], 'showSubBox'); };
test('only sub-boxes that reach into the view keep their name', t => {
  show(t, subBox(1, 4, 'A'), subBox(5, 10, 'B'), subBox(8, 14, 'C'), subBox(15, 20, 'D'), subBox(105, 115, 'E'), subBox(111, 120, 'F'));
  t.mock.method(timeScale, 'timeToCoordinate', day => day * 10 - 100); // Days 10 to 110 are visible.
  pan();
  assert.deepEqual(names(), ['C', 'D', 'E']);
});
test('a sub-box around the whole view keeps its name, one without a position outside it does not', t => {
  timeScale.day = x => 10 + x / 100; // Days 10 to 20 are visible.
  t.after(() => { timeScale.day = x => x / 10; });
  [1, 4, 25, 29].forEach(day => timeScale.hiddenDays.add(day));
  show(t, subBox(1, 4, 'A'), subBox(4, 25, 'B'), subBox(25, 29, 'C'));
  assert.deepEqual(names(), ['B']);
});

// --- Names from outside are text ---
const odd = `<img src=x onerror="a('b')">&`;
const shown = '&#60;img src=x onerror=&#34;a(&#39;b&#39;)&#34;&#62;&#38;';
const everywhere = () => page.legend.innerHTML + page.statsBar.innerHTML + page.crosshairTooltip.innerHTML;
const hover = chart => moveCrosshair({ time: 5, point: { x: 10, y: 100 }, seriesData: new Map([[chart.series('bitcoin_5_close'), { value: 100 }]]) });
test('names and dates are shown as text in the legend, the statistics and the tooltip', t => {
  const data = cycle().data.map(day => ({ ...day, date: odd }));
  for (const [coins, count] of [[['bitcoin'], 7], [['bitcoin', 'alt'], 8]]) {
    ALL_DATA.bitcoin = { symbol: odd, name: 'x', cycles: [cycle({ cycle_name: odd, peak_date: odd, data })] };
    ALL_DATA.alt = { symbol: 'ALT', name: 'Alt', cycles: [] };
    hover(draw(t, coins, [5]));
    assert.doesNotMatch(everywhere(), /<img/i, coins.join());
    assert.ok(everywhere().includes(shown), coins.join());
  }
});
test('names are text for cycles that are empty or not loaded', t => {
  ALL_DATA.bitcoin.cycles = [cycle({ cycle_name: odd, peak_date: odd, data: [] })];
  window.__DASHBOARD_MANIFEST__ = { coins: [{ coin_id: 'bitcoin', cycles: [{ cycle_number: 5, cycle_name: odd }] }] };
  draw(t, ['bitcoin'], [5]);
  assert.doesNotMatch(everywhere(), /<img/i);
  ALL_DATA.bitcoin.cycles = [];
  initLoadStateFromInitial();
  draw(t, ['bitcoin'], [5]);
  assert.match(page.statsBar.innerHTML, /&#60;IMG[^<]*<\/div>/i);
  assert.doesNotMatch(everywhere(), /<img/i);
});
test('the tooltip of the cycle low shows its date as text', t => {
  ALL_DATA.bitcoin.cycles = [cycle({ data: cycle().data.map(day => ({ ...day, date: odd })), box_zones: [{ boxIndex: 0, phase: 'BEAR', startX: 4, endX: 8, hi: 110, lo: 90, hiDay: 4, loDay: 8, duration: 5, rangePct: '22', result: 'DOWN', is_prediction: 0 }] })];
  draw(t, ['bitcoin'], [5], 'showBoxZone');
  const marks = page.boxMarksOverlay.children.filter(item => item.listeners.mouseenter);
  assert.ok(marks.length >= 3);
  for (const mark of marks) {
    mark.listeners.mouseenter({ clientX: 100, clientY: 100 });
    assert.ok(page.crosshairTooltip.innerHTML.includes(shown));
    assert.doesNotMatch(page.crosshairTooltip.innerHTML, /<img/);
  }
});

// --- Page assembly ---
const shell = readFileSync(new URL('../public/legacy/chart-shell-v2.html', import.meta.url), 'utf8');
test('data that contains a marker is kept, and each value reaches its own place', () => {
  const coins = ['__LEGACY_CHART_DATA__', '__DASHBOARD_META__', '__DASHBOARD_MANIFEST__'];
  const html = buildShell(shell, { coins }, { data: { coins }, data_version: '__DASHBOARD_MANIFEST__' });
  const window = {};
  vm.runInNewContext(html.split('\n').filter(line => /^window\.__(?:LEGACY_CHART_DATA|DASHBOARD_\w+)__ =/.test(line)).join('\n'), { window });
  assert.deepEqual(JSON.parse(JSON.stringify(window)), {
    __LEGACY_CHART_DATA__: { coins }, __DASHBOARD_META__: { data_version: '__DASHBOARD_MANIFEST__' }, __DASHBOARD_MANIFEST__: { coins } });
});
test('a page with a missing or repeated marker is refused', () => {
  const marker = '"__DASHBOARD_META__"';
  for (const page of [shell.replace(marker, '0'), shell + marker]) assert.throws(() => buildShell(page, {}, { data: {} }), /__DASHBOARD_META__/);
});
