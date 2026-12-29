#!/usr/bin/env node
// Shared by both Stop hooks. Only step 5 is recorded by executing project commands.
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { existsSync, readFileSync, renameSync, writeFileSync } = require('node:fs');
const { areas, changedFiles, verify } = require('./require-tests.cjs');

const guide = [
  '1 "소스 변경 범위"',
  '2 "테스트 이름과 기대 결과"',
  '3 "요구사항" "기대값 근거" "경계·예외" "Mock 범위" "놓칠 결함"',
  '4 "보강 내용 또는 보강 불필요 근거"',
  '5',
  '6 "일반 검출/전체 또는 -" "핵심 검출/전체 또는 -" "주입한 결함과 검출 테스트"',
  '7 "최종 소스 리뷰 결과"',
];
const command = 'node .codex/hooks/qa-gate.cjs';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

function fingerprint(files) {
  const hash = createHash('sha256');
  for (const file of files.sort()) {
    const data = existsSync(file) ? readFileSync(file) : null;
    hash.update(JSON.stringify([file, data?.length ?? null]));
    if (data) hash.update(data);
  }
  return hash.digest('hex');
}

function snapshot() {
  const files = changedFiles();
  const active = areas.filter(area => files.some(file => area.source(file) || area.test(file)));
  const tests = files.filter(file => active.some(area => area.test(file)));
  const sources = files.filter(file => active.some(area => area.source(file) && !area.test(file)));
  const missing = active.filter(area => !tests.some(file => area.test(file) && existsSync(file)));
  return {
    active: active.map(area => area.name),
    missing: missing.map(area => area.name),
    sources: fingerprint(sources),
    tests: fingerprint(tests),
  };
}

function checkNote(note) {
  if (!note?.trim() || /^(?:-|ok|pass|todo|완료|통과|확인)$/i.test(note.trim())) {
    throw Error('판단 근거를 구체적으로 기록하세요.');
  }
}

function checkScore(score, minimum) {
  if (score === '-') return;
  const match = /^(\d+)\/(\d+)$/.exec(score);
  const hits = Number(match?.[1]);
  const total = Number(match?.[2]);
  if (!Number.isSafeInteger(total) || !total || hits > total || hits / total < minimum) {
    throw Error(`변이 검출률 ${minimum * 100}% 이상 필요 (검출/전체): ${score}`);
  }
}

function validate(step, notes) {
  const count = step === 3 ? 5 : step === 5 ? 0 : step === 6 ? 3 : 1;
  if (notes.length !== count) throw Error(`사용법: ${command} ${guide[step - 1]}`);
  if (step === 6) {
    if (notes[0] === '-' && notes[1] === '-') throw Error('최소 한 그룹의 변이 검증 결과가 필요합니다.');
    checkScore(notes[0], 0.85);
    checkScore(notes[1], 1);
    checkNote(notes[2]);
  } else {
    notes.forEach(checkNote);
  }
}

function runChecks(before) {
  const problems = verify();
  if (problems.length) throw Error(problems.join('\n\n'));
  const after = snapshot();
  if (before.sources !== after.sources || before.tests !== after.tests) {
    throw Error('검사 중 소스 또는 테스트가 바뀌었습니다. status에서 재검증 단계를 확인하세요.');
  }
}

function gate(action, notes = []) {
  process.chdir(git('rev-parse', '--show-toplevel'));
  const current = snapshot();
  if (!current.active.length) return '검증 대상 변경 없음';
  const file = git('rev-parse', '--git-path', 'qa-review.json');
  let steps = [];
  if (existsSync(file) && action !== '1') {
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    if (saved.sources === current.sources) {
      steps = saved.tests === current.tests ? saved.steps : saved.steps.slice(0, 1);
      if (!Array.isArray(steps) || steps.length > guide.length) throw Error('검증 기록 오류. 1단계부터 다시 진행하세요.');
      for (const [index, record] of steps.entries()) {
        if (record.step !== index + 1) throw Error('검증 순서가 올바르지 않습니다.');
        validate(record.step, record.notes);
      }
    }
  }
  const next = steps.length < guide.length ? `${command} ${guide[steps.length]}` : '7단계 완료';
  if (action === 'status') return `${current.active.join(', ')} · ${steps.length}/7\n${next}`;
  if (action === 'stop') {
    if (steps.length !== guide.length) throw Error(`검증 누락 또는 변경 감지. 다음 단계: ${next}`);
    runChecks(current);
    return;
  }
  const step = Number(action);
  if (!Number.isInteger(step) || step < 1 || step > Math.min(7, steps.length + 1)) {
    throw Error(`순서대로 진행하세요. 다음 단계: ${next}`);
  }
  if (step >= 2 && current.missing.length) {
    throw Error(`대응하는 테스트 보강 필요: ${current.missing.join(', ')}`);
  }
  validate(step, notes);
  if (step === 5) runChecks(current);
  steps = steps.slice(0, step - 1);
  steps.push({ step, notes, time: new Date().toISOString() });
  const temp = file + '.' + process.pid + '.tmp';
  writeFileSync(temp, JSON.stringify({ ...current, steps }, null, 2), { flag: 'wx' });
  renameSync(temp, file);
  return step === 7 ? '7단계 완료' : `${step}/7 완료. 다음 단계: ${command} ${guide[step]}`;
}

function stop() {
  try {
    gate('stop');
  } catch (error) {
    process.stdout.write(JSON.stringify({ decision: 'block', reason: error.message }));
  }
}
module.exports = { stop };

if (require.main === module) {
  try {
    console.log(gate(process.argv[2] || 'status', process.argv.slice(3)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
