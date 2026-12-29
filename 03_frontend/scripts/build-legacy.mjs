// Generates the browser files in public/legacy from TypeScript. Edit the sources, never the output.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const frontend = new URL('../', import.meta.url);
const shared = new URL('../01_pairUSDT/templates/', frontend);
const web = new URL('legacy-src/', frontend);

const compile = source => ts.transpileModule(readFileSync(source, 'utf8').replaceAll('\r\n', '\n'), {
  compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, newLine: ts.NewLineKind.LineFeed,
  },
  fileName: fileURLToPath(source),
}).outputText;

/** Maps each output path below public/legacy to its generated JavaScript. */
export function compileLegacy() {
  const sources = new Map();
  const add = (folder, extension, output) => {
    for (const name of readdirSync(folder)) {
      if (!name.endsWith(extension) || /\.(?:d|test)\.m?ts$/.test(name)) continue;
      sources.set(output + name.replace(/ts$/, 'js'), new URL(name, folder));
    }
  };
  add(shared, '.ts', 'dist/');
  add(new URL('chart/', web), '.ts', 'dist/'); // Web versions replace the shared ones.
  add(web, '.mts', '');
  return new Map([...sources].map(([output, source]) => [output, compile(source)]));
}

if (import.meta.main) {
  if (!existsSync(shared)) {
    // Some deployments only contain 03_frontend. The committed output is already up to date there.
    console.log('Shared chart sources not found. Keeping the committed legacy files.');
    process.exit(0);
  }
  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
  const check = spawnSync(process.execPath, [tsc, '-p', fileURLToPath(new URL('tsconfig.legacy.json', frontend))], { stdio: 'inherit' });
  if (check.status !== 0) process.exit(check.status ?? 1);
  const files = compileLegacy();
  for (const [output, code] of files) writeFileSync(new URL('public/legacy/' + output, frontend), code);
  console.log(`Generated ${files.size} legacy files.`);
}
