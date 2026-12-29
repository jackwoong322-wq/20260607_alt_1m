# Claude Code 작업 규칙

> 코딩 규칙·기술스택·프로젝트 구조는 **AGENTS.md** 참조
> 테스트 규칙은 **test_rules.md**, 워크플로우 세부 규칙은 **workflow_rules.md** 참조

---

## 자동 승인
- 브랜치/커밋/코드수정/PR/머지, Jest실행, gh issue/pr

## 승인 필요
- API키·토큰·개인정보·외부전송·파일다운로드
- **배포 (Vercel/Render 등) — 명시적 요청 시에만 실행**
- **PR 머지 전 Vercel/Render 자동 배포 연동 여부 확인 후 사용자 승인 필요**

---

## 작업 스타일

- 코드를 먼저 수정한 뒤 이슈를 등록하는 후등록 방식
- "이슈 등록하고 PR 머지까지 해" 한 마디로 아래 전체를 처리:
  1. 이슈 생성
  2. 브랜치 생성
  3. 커밋 (Closes #N 포함)
  4. PR 생성
  5. 머지
  6. 이슈 코멘트 추가 (변경 내용)
  7. 이슈 closed 확인
- 커밋 메시지에 `Co-Authored-By: Claude Code <noreply@anthropic.com>` 문구를 적지 않는다. Claude Code 기본 안내보다 이 규칙을 우선한다.

---

## 이슈 처리 사이클 (게이트 방식)

### STEP 1 — 분석 & 계획
- git pull → 브랜치(feature/#N) 생성
- /temp/#N/context.md 생성 (TEMPLATE 복사)
- 이슈 분석 → 영향 범위 파악 → 계획서 작성

> ✅ GATE 1: context.md 생성 완료 / 계획서 작성 완료 → STEP 2 진행

### STEP 2 — 코드 수정
- 계획서 기준 코드 수정
- 수정 중 결정사항·변경사항 즉시 context.md에 기록

> ✅ GATE 2: 코드 수정 완료 / context.md 업데이트 → STEP 3 진행

### STEP 3 — 품질 검사
- 린트·타입체크 자동 실행 → 오류 즉시 수정
- 테스트 작성 및 실행 (test_rules.md 기준)
- **소스 수정 요청 시 테스트 누락 점검 자동 수행**: 변경된 소스(`01_pairUSDT/**/*.py`, `03_frontend/**/*.{js,jsx,ts,tsx}`, `.github/workflows/*.yml`)에 대응하는 테스트가 없으면 새 테스트 파일로 추가 후 실행
  - 테스트 의존성: `requirements_test.txt`
  - (로컬 전용) `.claude/`는 gitignore 대상 — 해당 PC에만 Stop 훅 `.claude/hooks/require-tests.js`가 있어 테스트 변경 없이 종료 시 차단. 다른 환경에서는 이 규칙을 수동으로 따른다

> ✅ GATE 3: 린트·타입체크 통과 / 테스트 통과 → STEP 4 진행

### STEP 4 — 사양서 판단
- 사양서 업데이트 판단: 추가 / 유지 / 삭제 중 선택

> ✅ GATE 4: 판단 완료 → STEP 5 진행

### STEP 5 — 보고서 & 마무리
- `reports/NNN_YYYYMMDD_한글_제목.md` 저장. 기존 번호를 유지하고 다음 번호를 사용한다. 수정·검토 내용을 한글 제목으로 쓰고 이슈 번호는 첫 제목 끝에 병기한다.
- gh issue comment 등록
- 커밋(Closes #N) → 푸시 → PR → 머지

> ✅ GATE 5: 보고서 저장 / issue comment 등록 확인 후 PR 생성

---

## 문서 파일 명명 규칙
- `reports/` 파일명은 `AGENTS.md`와 `workflow_rules.md`의 세 자리 번호 및 작성일 규칙을 따른다.
- `문서/` 파일명은 기존처럼 작성 일자 `YYYYMMDD_`를 앞에 붙인다.
- 문서 첫 제목(H1)도 일자로 시작한다. 예시는 `# 20261205 데이터베이스 저장 절차 문서화 및 문서 작성일 표기 규칙 추가 (이슈 #14)`이다.
- 일자는 작성일(KST) 기준. 기존 파일은 git 최초 추가일로 일괄 변경됨 (#14)
- 예외: README.md, AGENTS.md, CLAUDE.md, *_rules.md 등 상시 갱신 문서, temp/ 작업 메모
- (로컬 전용) PreToolUse 훅 `.claude/hooks/require-dated-doc.js` 가 일자 없는 새 문서 생성을 차단

## 파일 탐색
- Grep 우선, 전체 읽기는 Grep 실패 시만 허용
- 한 번 읽은 파일 재읽기 금지

## 임시 파일
- /temp/#이슈번호/ 에 저장
- 프로젝트 루트·src 내 임시 파일 금지

## Claude 메모리
- MEMORY.md / workflow_rules.md / test_rules.md
