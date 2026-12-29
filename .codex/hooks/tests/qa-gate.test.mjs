import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const gate = '.codex/hooks/qa-gate.cjs';
const commands = ['.codex/hooks.json', '.claude/settings.json'].map(file =>
  JSON.parse(readFileSync(path.join(root, file), 'utf8')).hooks.Stop[0].hooks[0].command);
const steps = [
  ['hook changes'], ['probe tests the terminal state'],
  ['all requirements covered', 'verified against expected choices', 'missing and invalid inputs', 'no external mocks', 'early return'],
  ['added an error path'], [], ['17/20', '1/1', 'boundary reversal failed in probe'], ['no unresolved problems'],
];

function project(t, { docsOnly = false, testCode = '' } = {}) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'qa-gate-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet'], { cwd });
  const write = (file, text) => writeFileSync(path.join(cwd, file), text);
  const probe = '.codex/hooks/tests/probe.test.mjs';
  if (docsOnly) write('README.md', 'Documentation');
  else {
    mkdirSync(path.join(cwd, '.codex/hooks/tests'), { recursive: true });
    for (const file of [gate, '.codex/hooks/require-tests.cjs']) copyFileSync(path.join(root, file), path.join(cwd, file));
    if (testCode !== null) write(probe, testCode);
  }
  function cli(step, ...notes) {
    return spawnSync(process.execPath, [path.join(root, gate), String(step), ...notes], { cwd, encoding: 'utf8' });
  }
  function advance(last, first = 1) {
    for (let i = first; i <= last; i++) {
      const run = cli(i, ...steps[i - 1]);
      assert.equal(run.status, 0, run.stderr);
    }
  }
  function stop(index = 0) {
    const expression = /^node -e "(.+)"$/.exec(commands[index])[1];
    const result = execFileSync(process.execPath, ['-e', expression], {
      cwd, encoding: 'utf8', input: JSON.stringify({ stop_hook_active: true }),
    });
    return result ? JSON.parse(result) : null;
  }
  return { cwd, write, probe, cli, advance, stop };
}

test('documentation alone does not require a review record', t => {
  assert.match(project(t, { docsOnly: true }).cli('status').stdout, /변경 없음/);
});

for (const [index, tool] of ['Codex', 'Claude'].entries()) {
  test(`${tool} blocks missing evidence on a repeated Stop event`, t => {
    const result = project(t).stop(index);
    assert.equal(result?.decision, 'block', 'Stop must block when no review has been recorded');
    assert.match(result.reason, /qa-gate.cjs 1/);
  });
}

test('a change to Claude settings activates the harness checks', t => {
  const repo = project(t, { docsOnly: true });
  mkdirSync(path.join(repo.cwd, '.claude'));
  repo.write('.claude/settings.json', '{}');
  assert.match(repo.cli('status').stdout, /하네스/);
});

test('step 2 needs a test in every changed area', t => {
  const repo = project(t, { testCode: null });
  repo.advance(1);
  assert.match(repo.cli(2, 'missing tests').stderr, /대응하는 테스트/);
});

test('a skipped review never starts test execution', t => {
  const repo = project(t, { testCode: "import {writeFileSync} from 'node:fs'; writeFileSync('ran', 'yes');" });
  repo.advance(2);
  assert.match(repo.cli(5).stderr, /qa-gate.cjs 3/);
  assert.match(repo.stop().reason, /qa-gate.cjs 3/);
  assert.equal(existsSync(path.join(repo.cwd, 'ran')), false);
});

test('the independent review needs all five findings, not a confirmation', t => {
  const repo = project(t);
  repo.advance(2);
  assert.match(repo.cli(3, 'looks fine').stderr, /사용법/);
  for (let i = 0; i < 5; i++) {
    const notes = steps[2].with(i, '확인');
    assert.notEqual(repo.cli(3, ...notes).status, 0);
  }
});

test('test changes after the review require reviewing the new tests', t => {
  const repo = project(t);
  repo.advance(3);
  repo.write(repo.probe, '// added checks');
  assert.match(repo.stop().reason, /qa-gate.cjs 2/);
});

test('step 4 requires an explanation even if there were no missing cases', t => {
  const repo = project(t);
  repo.advance(3);
  assert.notEqual(repo.cli(4, ' ').status, 0);
  assert.match(repo.stop().reason, /qa-gate.cjs 4/);
});

test('a test failure prevents step 5 from being recorded', t => {
  const repo = project(t, { testCode: "throw Error('broken probe')" });
  repo.advance(4);
  assert.match(repo.cli(5).stderr, /broken probe/);
  assert.match(repo.stop().reason, /qa-gate.cjs 5/);
});

test('source changes during the checks invalidate the run', t => {
  const repo = project(t, { testCode: "import {writeFileSync} from 'node:fs'; writeFileSync('.codex/hooks/changed.cjs', '');" });
  repo.advance(4);
  assert.match(repo.cli(5).stderr, /검사 중/);
  assert.match(repo.stop().reason, /qa-gate.cjs 1/);
});

test('invalid mutation results cannot pass step 6', async t => {
  const repo = project(t);
  repo.advance(5);
  for (const [general, core] of [
    ['16/20', '-'], ['1/1', '9/10'], ['-', '-'], ['0/0', '-'], ['1/0', '-'],
    ['-1/1', '-'], ['2/1', '-'], ['NaN', '-'], ['-', '0/1'], ['1/2/3', '-'],
  ]) {
    await t.test(`general ${general} core ${core}`, () => {
      assert.match(repo.cli(6, general, core, 'mutation evidence').stderr, /변이/);
    });
  }
  assert.match(repo.stop().reason, /qa-gate.cjs 6/);
  assert.match(repo.cli(6, '9/10', '-', ' ').stderr, /근거/);
  assert.equal(repo.cli(6, '-', '2/2', 'core mutation details').status, 0);
  assert.equal(repo.cli(6, '17/20', '-', 'general mutation details').status, 0);
  assert.match(repo.stop().reason, /qa-gate.cjs 7/);
});

test('both tools accept complete evidence and rerun the checks at Stop', t => {
  const repo = project(t, { testCode: "import {existsSync} from 'node:fs'; if (existsSync('fail')) throw Error('rerun detected');" });
  repo.advance(7);
  assert.equal(repo.stop(0), null);
  assert.equal(repo.stop(1), null);
  repo.write('fail', '');
  assert.match(repo.stop(1).reason, /rerun detected/);
});

test('a source change invalidates the old approval even for the same filename', t => {
  const repo = project(t);
  repo.advance(7);
  repo.write('.codex/hooks/extra.cjs', 'original');
  repo.advance(7);
  repo.write('.codex/hooks/extra.cjs', 'modified');
  assert.match(repo.stop().reason, /qa-gate.cjs 1/);
});

test('repeating a review discards later steps', t => {
  const repo = project(t);
  repo.advance(7);
  repo.advance(3, 3);
  assert.match(repo.stop().reason, /qa-gate.cjs 4/);
});

test('a damaged record blocks completion and can be restarted', t => {
  const repo = project(t);
  repo.write('.git/qa-review.json', '{');
  assert.equal(repo.stop().decision, 'block');
  repo.advance(1);
  assert.match(repo.cli('status').stdout, /1\/7/);
});
