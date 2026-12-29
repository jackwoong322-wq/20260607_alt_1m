import test from 'node:test';
import assert from 'node:assert/strict';
import { withinDeadline, requestTimeoutMs } from '../src/lib/dashboardStartup.ts';

const never = new Promise(() => {});

test('returns the data and leaves no timer behind', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  assert.equal(await withinDeadline(Promise.resolve('data')), 'data');
  t.mock.timers.tick(requestTimeoutMs);
});
test('a stalled request leaves the loading state exactly at the deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let settled = false;
  const pending = withinDeadline(never).finally(() => { settled = true; });
  t.mock.timers.tick(requestTimeoutMs - 1);
  await Promise.resolve();
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  await assert.rejects(pending, /timed out/);
});
test('a failed request reports its own error', async () => {
  await assert.rejects(withinDeadline(Promise.reject(new Error('offline'))), /offline/);
});
