import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

function fixture(testContext) {
  const base = path.resolve(tmpdir());
  const prefix = path.join(base, 'codex-hook-test-');
  const cwd = mkdtempSync(prefix);
  testContext.after(() => {
    assert.ok(cwd.startsWith(prefix) && path.dirname(cwd) === base);
    rmSync(cwd, { recursive: true, force: true });
  });
  execFileSync('git', ['init', '--quiet'], { cwd });
  return {
    cwd,
    write(relativePath, content = '') {
      const file = path.join(cwd, relativePath);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
    },
  };
}

function invoke(hook, cwd, payload, env = process.env) {
  const script = fileURLToPath(new URL(`../${hook}.cjs`, import.meta.url));
  return execFileSync(process.execPath, [script], {
    cwd,
    input: JSON.stringify({ cwd, ...payload }),
    encoding: 'utf8',
    env,
  });
}

function frontendFixture(context, { tests = true, testPasses = true, buildPasses = true } = {}) {
  const repo = fixture(context);
  repo.write('03_frontend/package.json', JSON.stringify({ scripts: { build: `node -e "process.exit(${buildPasses ? 0 : 1})" --` } }));
  if (tests) {
    repo.write('03_frontend/tests/layout.test.mjs', `if (!${testPasses}) throw Error('frontend test failed');`);
  }
  return repo;
}

function verify(repo, payload, env) {
  const result = invoke('require-tests', repo.cwd, payload, env);
  return result ? JSON.parse(result) : null;
}

for (const filename of ['layout.css', 'shell.html', 'controls.mjs']) {
  test(`the Stop hook requests a test for a changed ${filename}`, (context) => {
    const repo = fixture(context);
    repo.write(`03_frontend/${filename}`);
    const decision = JSON.parse(invoke('require-tests', repo.cwd));
    assert.equal(decision.decision, 'block');
    assert.ok(decision.reason.includes(filename));
  });
}

for (const file of ['templates/chart-ui.ts', 'tsconfig.frontend.json']) {
  test(`a change to the shared chart file ${file} runs the frontend checks`, (context) => {
    const missing = fixture(context);
    missing.write(`01_pairUSDT/${file}`);
    assert.match(verify(missing).reason, /chart-ui|tsconfig/);
    const failing = frontendFixture(context, { testPasses: false });
    failing.write(`01_pairUSDT/${file}`);
    assert.match(verify(failing).reason, /프론트엔드 유닛 테스트/);
  });
}

test('a colocated ES module test satisfies the Stop hook', (context) => {
  const repo = frontendFixture(context, { tests: false });
  repo.write('03_frontend/controls.mjs');
  repo.write('03_frontend/controls.test.mjs');
  assert.equal(invoke('require-tests', repo.cwd), '');
});

test('generated frontend files alone do not require tests', (context) => {
  const repo = fixture(context);
  repo.write('03_frontend/dist/layout.css');
  assert.equal(invoke('require-tests', repo.cwd), '');
});

test('the Stop hook still requires passing checks after an earlier block', (context) => {
  const repo = fixture(context);
  repo.write('03_frontend/layout.css');
  assert.equal(verify(repo, { stop_hook_active: true }).decision, 'block');
});

test('a frontend test cannot satisfy the harness area', (context) => {
  const repo = frontendFixture(context);
  repo.write('.codex/hooks/validator.cjs');
  const result = verify(repo);
  assert.match(result.reason, /\[Codex 하네스\].*대응하는 테스트/s);
  assert.doesNotMatch(result.reason, /\[03_frontend\]/);
});

test('a harness test cannot satisfy the frontend area', (context) => {
  const repo = frontendFixture(context, { tests: false });
  repo.write('.codex/hooks/validator.cjs');
  repo.write('.codex/hooks/tests/validator.test.mjs');
  const result = verify(repo);
  assert.match(result.reason, /\[03_frontend\].*대응하는 테스트/s);
  assert.doesNotMatch(result.reason, /\[Codex 하네스\]/);
});

test('both areas can pass when their own tests pass', (context) => {
  const repo = frontendFixture(context);
  repo.write('.codex/hooks.json', '{}');
  repo.write('.codex/hooks/tests/validator.test.mjs');
  assert.equal(verify(repo), null);
});

test('a failed frontend test blocks with the test output', (context) => {
  const result = verify(frontendFixture(context, { testPasses: false }));
  assert.equal(result.decision, 'block');
  assert.match(result.reason, /프론트엔드 유닛 테스트 실패.*frontend test failed/s);
});

test('a failed frontend build blocks after passing tests', (context) => {
  const result = verify(frontendFixture(context, { buildPasses: false }));
  assert.match(result.reason, /프론트엔드 빌드 실패/);
  assert.doesNotMatch(result.reason, /유닛 테스트 실패/);
});

test('a changed colocated test is actually executed', (context) => {
  const repo = frontendFixture(context);
  repo.write('03_frontend/colocated.spec.mjs', "throw Error('colocated failure')");
  assert.match(verify(repo).reason, /colocated failure/);
});

test('harness test-only changes run the harness suite', (context) => {
  const repo = fixture(context);
  repo.write('.codex/hooks/tests/validator.test.mjs', "throw Error('harness failure')");
  const result = verify(repo);
  assert.match(result.reason, /하네스 회귀 테스트 실패.*harness failure/s);
  assert.doesNotMatch(result.reason, /대응하는 테스트/);
});

test('an empty harness suite is reported as a verification failure', (context) => {
  const repo = fixture(context);
  repo.write('.codex/hooks.json', '{}');
  assert.match(verify(repo).reason, /하네스 회귀 테스트 실행 실패: 테스트 파일을 찾을 수 없습니다/);
});

test('frontend and harness failures are both reported', (context) => {
  const repo = frontendFixture(context, { buildPasses: false });
  repo.write('.codex/hooks/tests/validator.test.cjs', "throw Error('harness failure')");
  const result = verify(repo);
  assert.match(result.reason, /프론트엔드 빌드 실패/);
  assert.match(result.reason, /하네스 회귀 테스트 실패/);
});

test('pipeline and workflow files are assigned to different areas', (context) => {
  const repo = fixture(context);
  repo.write('01_pairUSDT/compiler.py');
  repo.write('.github/workflows/pipeline.yml');
  repo.write('unit_tests/ci/test_pipeline.py');
  const result = verify(repo, {}, { ...process.env, CODEX_TEST_PYTHON: process.execPath });
  assert.match(result.reason, /\[01_pairUSDT\]\n변경 소스.*compiler\.py/s);
  assert.doesNotMatch(result.reason, /pipeline\.yml/);
});

test('a change limited to shared documentation does not start a suite', (context) => {
  const repo = fixture(context);
  repo.write('README.md');
  assert.equal(verify(repo), null);
});

test('staged source changes are checked in a new repository', (context) => {
  const repo = fixture(context);
  repo.write('.codex/hooks/validator.cjs');
  execFileSync('git', ['add', '.codex/hooks/validator.cjs'], { cwd: repo.cwd });
  assert.match(verify(repo).reason, /validator\.cjs/);
});

test('an undated new report is denied even in a patch with a valid file', (context) => {
  const { cwd } = fixture(context);
  const command = '*** Add File: reports/20261205_first.md\n*** Add File: reports/undated.md';
  const result = JSON.parse(invoke('require-dated-doc', cwd, { tool_input: { command } }));
  assert.equal(result.hookSpecificOutput.permissionDecision, 'deny');
  assert.ok(result.hookSpecificOutput.permissionDecisionReason.includes('_undated.md'));
});

test('a dated document can be created in the Korean documentation directory', (context) => {
  const { cwd } = fixture(context);
  const tool_input = { file_path: '문서\\20261205_모바일.md' };
  assert.equal(invoke('require-dated-doc', cwd, { tool_input }), '');
});

for (const hook of ['.codex/hooks/require-dated-doc.cjs', '.claude/hooks/require-dated-doc.js']) {
  test(`${hook} accepts numbered reports and still checks dates`, context => {
    const { cwd } = fixture(context);
    const script = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)), hook);
    if (hook.startsWith('.claude/') && !existsSync(script)) return context.skip('Local Claude hook absent');
    const check = file_path => execFileSync(process.execPath, [script], {
      cwd, input: JSON.stringify({ cwd, tool_input: { file_path } }), encoding: 'utf8',
    });
    assert.equal(check('reports/001_20261229_작업내용.md'), '');
    assert.equal(check('reports\\034_20260621_63.md'), '');
    assert.equal(check('문서/20261229_사양.md'), '');
    for (const name of ['reports/01_20261229_내용.md', 'reports/001_내용.md', '문서/001_20261229_내용.md']) {
      assert.equal(JSON.parse(check(name)).hookSpecificOutput.permissionDecision, 'deny');
    }
  });
}

test('an existing undated report can still be edited', (context) => {
  const repo = fixture(context);
  repo.write('reports/legacy.md');
  const tool_input = { file_path: 'reports/legacy.md' };
  assert.equal(invoke('require-dated-doc', repo.cwd, { tool_input }), '');
});
