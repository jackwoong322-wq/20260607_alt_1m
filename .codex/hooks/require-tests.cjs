#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const { existsSync, globSync, mkdirSync, mkdtempSync, rmSync } = require('node:fs');
const path = require('node:path');

const isJsTest = (file) => /\.(?:test|spec)\.(?:js|mjs|cjs)$/.test(file);
const frontendTestDir = '03_frontend/tests/';
const isPythonTest = (file) => /(?:^|\/)test_[^/]+\.py$/.test(file);
// The chart TypeScript here is compiled into the scripts that 03_frontend ships.
const isSharedChart = (file) => /^01_pairUSDT\/(?:templates\/.+\.ts|tsconfig\.frontend\.json)$/.test(file) && !file.endsWith('.test.ts');
const nodeTests = [process.execPath, '--test', '--'];
const jsTestPattern = '**/*.{test,spec}.{js,mjs,cjs}';
const npm = process.platform === 'win32' ? ['cmd.exe', '/d', '/c', 'npm'] : ['npm'];
function resolvePython() {
  if (process.env.CODEX_TEST_PYTHON) return process.env.CODEX_TEST_PYTHON;
  if (process.platform === 'win32' && process.env.USERPROFILE) {
    const first = spawnSync('where.exe', ['python'], { encoding: 'utf8' }).stdout?.split(/\r?\n/)[0];
    const conda = path.join(process.env.USERPROFILE, 'anaconda3', 'python.exe');
    if ((!first || /\\WindowsApps\\python.exe$/i.test(first)) && existsSync(conda)) return conda;
  }
  return 'python';
}
const python = resolvePython();

const areas = [
  {
    name: '03_frontend',
    source: (file) => /^03_frontend\/(?!dist\/).+\.(?:[jt]sx?|[cm][jt]s|css|html|json)$/.test(file) || isSharedChart(file),
    test: (file) => file.startsWith('03_frontend/') && !file.startsWith('03_frontend/dist/') && isJsTest(file),
    checks: [
      {
        label: '프론트엔드 유닛 테스트',
        command: nodeTests,
        testPattern: `tests/${jsTestPattern}`,
        cwd: '03_frontend',
        includeTests: (file) => !file.startsWith(frontendTestDir),
      },
      { label: '프론트엔드 빌드', command: [...npm, 'run', 'build'], cwd: '03_frontend', build: true },
    ],
  },
  {
    name: 'Codex 하네스',
    source: (file) => file === '.codex/hooks.json' || file === '.claude/settings.json' || /^\.codex\/hooks\/.+\.[cm]?js$/.test(file),
    test: (file) => file.startsWith('.codex/hooks/tests/') && isJsTest(file),
    checks: [
      { label: '하네스 회귀 테스트', command: nodeTests, testPattern: `.codex/hooks/tests/${jsTestPattern}` },
    ],
  },
  {
    name: '01_pairUSDT',
    source: (file) => file.startsWith('01_pairUSDT/') && file.endsWith('.py'),
    test: (file) => /^(?:01_pairUSDT\/tests|unit_tests\/01_pairUSDT)\//.test(file) && isPythonTest(file),
    checks: [
      { label: '파이프라인 유닛 테스트', command: [python, '-m', 'pytest', 'unit_tests/01_pairUSDT', '01_pairUSDT/tests'] },
    ],
  },
  {
    name: 'GitHub Actions',
    source: (file) => /^\.github\/workflows\/.+\.ya?ml$/.test(file),
    test: (file) => file.startsWith('unit_tests/ci/') && isPythonTest(file),
    checks: [
      { label: '워크플로 회귀 테스트', command: [python, '-m', 'pytest', 'unit_tests/ci'] },
    ],
  },
];

function git(...args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

function changedFiles() {
  const base = git('merge-base', 'HEAD', 'origin/master');
  const head = base.status === 0 ? base : git('rev-parse', '--verify', 'HEAD');
  const tracked = git('diff', '--no-renames', '--name-only', '-z', ...(head.status === 0 ? [head.stdout.trim()] : ['--cached']));
  const untracked = git('ls-files', '--others', '--exclude-standard', '-z');
  if (tracked.status !== 0 || untracked.status !== 0) {
    throw new Error(tracked.stderr || untracked.stderr || 'git 경로 조회에 실패했습니다.');
  }
  return [...new Set([...tracked.stdout.split('\0'), ...untracked.stdout.split('\0')].filter(Boolean))];
}

function runCheck(root, check, tests) {
  const cwd = path.resolve(root, check.cwd || '.');
  if (!existsSync(cwd)) return `${check.label} 실행 실패: 작업 디렉터리가 없습니다 (${check.cwd}).`;
  const [executable, ...args] = check.command;
  if (check.testPattern) {
    const suite = globSync(check.testPattern, { cwd });
    const additional = check.includeTests ? tests.filter(check.includeTests) : [];
    const testFiles = [...suite, ...additional.map((file) => path.relative(cwd, path.join(root, file)))];
    if (!testFiles.length) return `${check.label} 실행 실패: 테스트 파일을 찾을 수 없습니다.`;
    args.push(...testFiles);
  }
  const cache = path.join(cwd, 'node_modules', '.cache');
  let output;
  try {
    if (check.build) {
      const prefix = path.join(cache, 'codex-qa-');
      mkdirSync(cache, { recursive: true });
      output = mkdtempSync(prefix);
      args.push('--', '--outDir', path.relative(cwd, output));
    }
    const env = { ...process.env };
    // A fresh Node test run must not inherit the parent test runner's worker marker.
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(executable, args, { cwd, env, encoding: 'utf8', timeout: 120_000, maxBuffer: 4 * 1024 * 1024 });
    if (result.status === 0) return null;
    const detail = [result.error?.message, result.stderr, result.stdout].filter(Boolean).join('\n').trim();
    return `${check.label} 실패 (${result.status ?? result.signal ?? '실행 오류'})\n${detail.slice(-2400)}`;
  } finally {
    if (output && path.dirname(output) === cache && path.basename(output).startsWith('codex-qa-')) {
      rmSync(output, { recursive: true, force: true });
    }
  }
}

function verify() {
  const repository = git('rev-parse', '--show-toplevel');
  if (repository.status !== 0) return [];
  const root = repository.stdout.trim();
  process.chdir(root);
  const files = changedFiles();
  const problems = [];
  for (const area of areas) {
    const tests = files.filter(area.test);
    const presentTests = tests.filter((file) => existsSync(path.join(root, file)));
    const sources = files.filter((file) => area.source(file) && !area.test(file));
    if (!sources.length && !tests.length) continue;
    const issues = [];
    if (sources.length && !presentTests.length) {
      issues.push(`변경 소스에 대응하는 테스트 추가 또는 보강이 없습니다.\n${sources.map((file) => `  - ${file}`).join('\n')}`);
    }
    for (const check of area.checks) {
      try {
        const failure = runCheck(root, check, presentTests);
        if (failure) issues.push(failure);
      } catch (error) {
        issues.push(`${check.label} 실행 실패\n${error.message}`);
      }
    }
    if (issues.length) problems.push(`[${area.name}]\n${issues.join('\n')}`);
  }
  return problems;
}

module.exports = { areas, changedFiles, verify };

if (require.main === module || module.parent?.id === '[eval]') try {
  const problems = verify();
  if (problems.length) {
    process.stdout.write(JSON.stringify({ decision: 'block', reason: problems.join('\n\n') }));
  }
} catch (error) {
  process.stdout.write(JSON.stringify({ decision: 'block', reason: `[영역별 QA] ${error.message}` }));
}
