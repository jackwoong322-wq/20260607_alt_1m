import assert from 'node:assert/strict';
import test from 'node:test';
import { filterValidPoints, setSeriesDataSafe } from '../public/legacy/dist/chart-series-helpers.js';
import { cycleTimeScaleOptions } from '../public/legacy/dist/chart-time-axis.js';

function render(data, kind = 'main') {
  let drawn;
  setSeriesDataSafe({ setData(points) { drawn = points; } }, data, { kind });
  return drawn;
}

test('a late listing reserves elapsed days without inventing a price', () => {
  const points = [{ time: 800, value: 100 }, { time: 801, value: 120 }];
  const drawn = render(points);
  assert.equal(drawn.length, 802);
  assert.deepEqual(drawn[0], { time: 0 });
  assert.deepEqual(drawn[799], { time: 799 });
  assert.deepEqual(drawn.filter(point => 'value' in point), points);
  assert.equal(points.length, 2);
});
test('day zero, empty series and indicators retain their original size', () => {
  assert.deepEqual(render([]), []);
  assert.deepEqual(render([{ time: 0, value: 100 }]), [{ time: 0, value: 100 }]);
  assert.deepEqual(render([{ time: 700, value: 50 }], 'bb'), [{ time: 700, value: 50 }]);
});
test('a time expressed in seconds is never expanded into billions of days', () => {
  assert.equal(render([{ time: 1705622400, value: 100 }]).length, 1);
});
test('gaps between quotes reserve the same elapsed days as a BTC comparison', () => {
  const a = { time: 1, value: 100 };
  const b = { time: 3, value: 105 };
  assert.deepEqual(render([a, b]), [{ time: 0 }, a, { time: 2 }, b]);
});
test('single cycle phone labels reflect actual dates in the empty range', () => {
  const axis = cycleTimeScaleOptions(true, { peak_date: '2021-11-10', data: [{ x: 800, date: '2024-01-19' }] });
  assert.equal(axis.tickMarkFormatter(0), '11/10');
  assert.equal(axis.tickMarkFormatter(799), '01/18');
  assert.equal(axis.tickMarkFormatter(800), '01/19');
});
test('resizing to a narrow screen keeps a four-year cycle in view', () => {
  for (const mobile of [true, false]) {
    const options = cycleTimeScaleOptions(mobile);
    assert.equal(options.lockVisibleTimeRangeOnResize, true);
    assert.ok(options.minBarSpacing * 1461 <= 250);
  }
});
test('invalid leading prices do not set the first plotted day', t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const valid = { time: 2, value: 100 };
  const points = [null, { time: null, value: 50 }, { time: 0, value: null },
    { time: 0, value: NaN }, { time: 1, value: Infinity }, valid];
  assert.deepEqual(filterValidPoints(points), [valid]);
  assert.deepEqual(render(points), [{ time: 0 }, { time: 1 }, valid]);
  assert.equal(warn.mock.callCount(), 1);
});
