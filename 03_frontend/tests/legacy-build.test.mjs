import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import ts from 'typescript';
import { compileLegacy } from '../scripts/build-legacy.mjs';

const frontend = fileURLToPath(new URL('../', import.meta.url));
const legacy = path.join(frontend, 'public/legacy');
const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const compiled = compileLegacy();

test('every shipped legacy script matches its TypeScript source', () => {
  for (const [name, code] of compiled) {
    assert.ok(read(path.join(legacy, name)) === code, `${name} is out of date. Run npm run build:legacy.`);
  }
});

test('no legacy script is maintained as JavaScript only', () => {
  const shipped = readdirSync(legacy, { recursive: true })
    .map(name => name.replaceAll('\\', '/'))
    .filter(name => /\.m?js$/.test(name) && !name.endsWith('.test.js'));
  assert.deepEqual(shipped.sort(), [...compiled.keys()].sort());
});

test('the web menu and loader provide every export the shared chart imports', async () => {
  const { warnings } = await build({
    entryPoints: [path.join(legacy, 'dist/chart.js')],
    bundle: true, write: false, format: 'esm', logLevel: 'silent',
  });
  assert.deepEqual(warnings, []);
});

for (const config of ['tsconfig.json', 'tsconfig.legacy.json', '../01_pairUSDT/tsconfig.frontend.json']) {
  test(`${config} passes strict type checking`, () => {
    const file = path.join(frontend, config);
    const { options, fileNames } = ts.parseJsonConfigFileContent(
      ts.readConfigFile(file, ts.sys.readFile).config, ts.sys, path.dirname(file), {}, file);
    assert.equal(options.strict, true);
    assert.ok(fileNames.length > 4);
    const errors = ts.getPreEmitDiagnostics(ts.createProgram(fileNames, { ...options, noEmit: true }));
    assert.equal(ts.formatDiagnostics(errors, {
      getCanonicalFileName: name => name, getCurrentDirectory: () => frontend, getNewLine: () => '\n',
    }), '');
  });
}

// The build in a scratch project, so nothing in the repository is overwritten.
function scratchBuild(t, sources) {
  const root = mkdtempSync(path.join(tmpdir(), 'legacy-build-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = {
    'app/public/legacy/dist/chart.js': 'committed',
    'app/scripts/build-legacy.mjs': read(path.join(frontend, 'scripts/build-legacy.mjs')),
    'app/tsconfig.legacy.json': read(path.join(frontend, 'tsconfig.legacy.json')),
    ...sources,
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  symlinkSync(path.join(frontend, 'node_modules'), path.join(root, 'app/node_modules'), 'junction');
  const run = spawnSync(process.execPath, [path.join(root, 'app/scripts/build-legacy.mjs')], { encoding: 'utf8' });
  const output = name => read(path.join(root, 'app/public/legacy', name));
  return { run, output };
}
const shared = '01_pairUSDT/templates/';

test('a deployment without the shared sources keeps the committed output', t => {
  const { run, output } = scratchBuild(t, {});
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Keeping the committed legacy files/);
  assert.equal(output('dist/chart.js'), 'committed');
});
test('the build writes shared scripts, web versions and modules, but no tests or declarations', t => {
  const { run, output } = scratchBuild(t, {
    [shared + 'chart.ts']: "import { name } from './menu.js';\r\nexport const chart: string = name;\r\n",
    [shared + 'menu.ts']: "export const name: string = 'shared';\n",
    [shared + 'menu.test.ts']: 'not compiled',
    [shared + 'globals.d.ts']: 'declare const ALL_DATA: unknown;\n',
    'app/legacy-src/module.test.mts': 'export {};\n',
    'app/legacy-src/extra.d.mts': 'export const extra: string;\n',
    'app/legacy-src/chart/menu.ts': "import { web } from '../module.mjs';\nexport const name: string = web;\n",
    'app/legacy-src/module.mts': "export const web: string = 'web';\n",
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /Generated 3 legacy files/);
  assert.equal(output('dist/chart.js'), "import { name } from './menu.js';\nexport const chart = name;\n");
  assert.match(output('dist/menu.js'), /from '\.\.\/module\.mjs'/);
  assert.equal(output('module.mjs'), "export const web = 'web';\n");
});
test('a type error stops the build before any script is replaced', t => {
  const { run, output } = scratchBuild(t, {
    [shared + 'chart.ts']: 'export const day: number = null;\n',
    'app/legacy-src/module.mts': 'export {};\n',
  });
  assert.notEqual(run.status, 0);
  assert.match(run.stdout, /TS2322/);
  assert.equal(output('dist/chart.js'), 'committed');
});

test('a web version that the shared chart cannot call fails the type check', t => {
  const copy = file => read(path.join(frontend, file));
  const sources = {};
  for (const folder of ['legacy-src', 'legacy-src/chart', '../' + shared]) {
    for (const name of readdirSync(path.join(frontend, folder)).filter(name => /\.m?ts$/.test(name))) {
      sources[path.join('app', folder, name)] = copy(path.join(folder, name));
    }
  }
  const ui = path.join('app/legacy-src/chart/chart-ui.ts');
  assert.match(sources[ui], /initDefaults\(\)/);
  sources[ui] = sources[ui].replace('initDefaults()', 'initDefaults(required: string)');
  const { run, output } = scratchBuild(t, sources);
  assert.notEqual(run.status, 0);
  assert.match(run.stdout, /shared-contract\.ts/);
  assert.equal(output('dist/chart.js'), 'committed');
});

// chart-ui and chart-lazy-load exist twice because the 033 chart must not load web-only code.
// Everything outside the listed web features must stay the same in both.
for (const [name, webOnly] of Object.entries({
  'chart-ui': [/^export function buildCoinList\(/, /^const searchInput = /, /^if \(searchInput\)/, /^for \(const \[id, favoritesOnly\]/],
  'chart-lazy-load': [/^let (?:catalog|sourceManifest|menuManifest)\b/, /^export async function initializeCatalog\(/, /^export function getDashboardManifest\(/],
})) {
  test(`${name}: code shared with the 033 chart stays identical`, () => {
    const statements = file => {
      const code = ts.transpileModule(read(file), { compilerOptions: { target: ts.ScriptTarget.ES2020, removeComments: true } }).outputText;
      const source = ts.createSourceFile('a.js', code, ts.ScriptTarget.ES2020, true);
      return source.statements.filter(item => !ts.isImportDeclaration(item))
        .map(item => item.getText().replace(/\s+/g, ' '))
        .filter(text => !webOnly.some(pattern => pattern.test(text)));
    };
    const binance = / const coin = findManifestCoin\(coinId\); if \(coin\?\.binanceOrigin\) \{.*?return; \}/;
    const web = statements(path.join(frontend, `legacy-src/chart/${name}.ts`)).map(text => text.replace(binance, ''));
    assert.ok(web.length > 12);
    assert.deepEqual(web, statements(path.join(frontend, `../01_pairUSDT/templates/${name}.ts`)));
  });
}
