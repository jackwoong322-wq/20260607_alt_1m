import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// Runs the real component with a minimal React: state survives between renders and the effect runs once.
const react = `export const useState = first => { const s = page.state, i = page.next++; if (!(i in s)) s[i] = first; return [s[i], value => { s[i] = value; }]; };
export const useEffect = run => { page.cleanup ??= run(); };`;
const jsx = `export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx;`;
const data = ['fetchDashboardManifest', 'fetchDashboardInitialData', 'fetchCycleData', 'fetchPriceCandles'].map(name => `export const ${name} = () => {};`).join('') + 'export const fetchDashboardSnapshot = () => page.snapshot();';
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/LegacyAnalyzerApp.tsx', import.meta.url))], bundle: true, write: false, format: 'esm', jsx: 'automatic', logLevel: 'silent',
  plugins: [{ name: 'stubs', setup(b) {
    b.onResolve({ filter: /^react(\/jsx-runtime)?$|dataFetcher$/ }, ({ path }) => ({ path, namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({ contents: path === 'react' ? react : path.includes('jsx') ? jsx : data }));
  } }],
});
const { default: App } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'));

const shell = 'window.a = "__LEGACY_CHART_DATA__"; window.b = "__DASHBOARD_META__"; window.c = "__DASHBOARD_MANIFEST__";';
const flat = node => node?.props ? [node, ...[node.props.children].flat().flatMap(flat)] : [];
async function open(t, snapshot, ok = true) {
  const reload = t.mock.fn();
  globalThis.window = { location: { reload } };
  globalThis.page = { state: [], snapshot };
  t.after(() => { delete globalThis.window; delete globalThis.page; });
  t.mock.method(globalThis, 'fetch', async () => ({ ok, text: async () => shell }));
  const render = () => { page.next = 0; const nodes = flat(App()); return { nodes, text: nodes.map(node => node.props.children).filter(child => typeof child === 'string').join('\n') }; };
  const first = render();
  await new Promise(setImmediate);
  return { first, now: render(), reload };
}
const ready = async () => ({ manifest: { coins: [{ name: 'Loaded coin' }] }, initial: { data: {} } });

test('a failed load leaves the loading screen, shows the reason and offers a retry', async t => {
  const { first, now, reload } = await open(t, async () => { throw new Error('database offline'); });
  assert.match(first.text, /Preparing the chart workspace/);
  assert.match(now.text, /Unable to load the analyzer\ndatabase offline\nRetry/);
  assert.ok(!now.nodes.some(node => node.type === 'iframe')); // Neither a chart nor sample data.
  assert.equal(reload.mock.callCount(), 0);
  now.nodes.find(node => node.type === 'button').props.onClick();
  assert.equal(reload.mock.callCount(), 1);
});
test('a missing chart page is reported as well', async t => {
  assert.match((await open(t, ready, false)).now.text, /Failed to load legacy chart shell\nRetry/);
});
test('a finished load shows the chart with its data', async t => {
  const { now } = await open(t, ready);
  assert.match(now.nodes.find(node => node.type === 'iframe').props.srcDoc, /Loaded coin/);
});
test('leaving the page ignores a late answer', async t => {
  let answer;
  const screen = open(t, () => new Promise((_, reject) => { answer = reject; }));
  page.cleanup();
  answer(new Error('late'));
  assert.match((await screen).now.text, /Preparing the chart workspace/);
});
