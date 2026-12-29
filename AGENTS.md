# Project Agent Guide

This file is the **primary source of truth** for all coding agents in this repository.
Tool-specific files (`.cursorrules`, `CLAUDE.md`, etc.) should stay thin and defer to this file.

---

## Tech Stack

- **Frontend**: React 18, Vite 5, Node 24
  - `03_frontend/`: TypeScript + TSX
  - `04_frontend_0222fb/`: JavaScript + JSX (별도 저장소)
- **Pipeline**: Python 3.11 (GitHub Actions), XGBoost, pandas
- **Backend**: Python 3.13, FastAPI, Uvicorn (별도 저장소)
- **Database/Auth**: Supabase Postgres, Supabase Auth, Edge Functions with Deno
- **Infra**: Vercel (frontend), Render (backend), GitHub Actions (automation)

---

## Project Structure

이 저장소:
- `01_pairUSDT/`: Python scripts — Binance OHLCV 수집, 사이클 분석, 예측 (`lib/`, `tests/`)
- `03_frontend/`: React 18 + Vite 5 (TypeScript) — Vercel 배포
- `unit_tests/`: 스크립트·회귀 테스트
- `supabase/`: 테이블 스키마 SQL
- `.github/workflows/`: 일일 파이프라인 (analyze 012→021→031, predict 032)

별도 저장소 (이 저장소에 없음 — 아래 규칙은 해당 저장소 작업 시 적용):
- `02_backend/`: FastAPI + Uvicorn — Render 배포 (`https://two0260317-alt.onrender.com`)
- `04_frontend_0222fb/`: React 18 + Vite 5 (JavaScript) — Vercel 배포

전체 파이프라인·실행·테스트 방법은 [README.md](README.md) 참조.
- `reports/`: 작업 보고서. 가장 오래된 문서가 001번이다. 새 보고서는 폴더 전체의 마지막 번호에 1을 더하고 기존 번호는 유지한다. 파일명은 `NNN_YYYYMMDD_한글_제목.md`로 작성한다. 날짜는 KST 작성일이며, 파일명과 첫 제목에 무엇을 수정하거나 검토했는지 한글로 적는다.
- `temp/`: 임시 작업 파일 (이슈번호별 폴더)

---

## Frontend Rules

Applies to `03_frontend/` and `04_frontend_0222fb/`.

- Use functional components and hooks only.
- Edit `public/legacy/dist/chart-lazy-load.js` and `chart-ui.js` directly. They hold web-only menu code (Binance coins, favorites) that the shared TypeScript in `01_pairUSDT/templates/` must not import, because the `033` HTML chart uses it too. Never overwrite them with compiled output. Apply changes to shared behavior in both places. The other `dist/*.js` files are compiled from that TypeScript.
- Use `fetch` for API calls.
- `03_frontend/` reads dashboard data directly from Supabase and does not call the backend. The `/api` rewrite (`vercel.json`) and dev proxy (`vite.config.ts`) are kept for a future backend.
- `04_frontend_0222fb/` reads the backend base URL from the `VITE_API_URL` environment variable.
- Use `lightweight-charts` for chart rendering.
- Use ESM imports only. Do not use CommonJS `require()`.
- Frontend environment variables must use the `VITE_` prefix.
- Legacy analyzer assets live under `public/legacy/` and should be treated as production assets.
- `03_frontend/` specific: keep aligned with legacy analyzer UI (`01_pairUSDT/033_visualizer_html.py`).
- Mobile chart changes must preserve date and price axis legibility and keep cycle comparisons aligned by days since peak.
- Append unique Binance Spot USDT symbols to the same selectable coin list, preserving existing coins and their order. Load added symbols from Binance on demand, keeping their UTC day offsets aligned with BTC peaks. Never send their synthetic IDs to the dashboard or DB.
- Assign Binance menu numbers from `#B001` after deduplication and before search. Keep the original market ranks unchanged.
- Load the dashboard manifest and initial data as a single snapshot with a shared deadline. Use sample data only when Supabase is not configured, and label it.

---

## Backend Rules

Applies to `02_backend/`.

- Use FastAPI with type hints on all endpoints.
- Use Pydantic models for all request and response schemas.
- Use the Supabase Python client for database operations. Do not write raw SQL unless explicitly asked.
- Load environment variables with `python-dotenv`.
- Keep CORS aligned with the deployed Vercel frontend origin.
- Organize routers by domain (e.g. `routers/ohlcv.py`).
- Return structured JSON responses consistently.

---

## Supabase Rules

- Use Supabase client libraries instead of direct PostgreSQL connections.
- Enable RLS on every table.
- Use Supabase Auth for authentication.
- In Edge Functions, use the Deno runtime and import from `supabase-js`.

### 파이프라인 스크립트의 테이블 쓰기 (`01_pairUSDT/`)

- 테이블 내용을 다시 계산해 교체할 때는 **`lib/common/supabase_sync.replace_rows_by_key`** 를 사용한다.
  - 인자: `(SUPABASE_URL, SUPABASE_ANON_KEY, table, rows, key_cols, scope)`
  - `key_cols`: 행 하나를 구분하는 컬럼 조합 (테이블에 UNIQUE 제약이 있으면 그것과 동일하게)
  - `scope`: 교체할 범위를 PostgREST 필터로 지정 (예: `{"coin_id": f"eq.{coin_id}"}`, `{"is_prediction": "eq.0"}`). 다른 스크립트가 소유한 행은 범위에서 제외한다.
- **금지**: "전체(또는 범위) DELETE → INSERT" 패턴. 삽입 중 실패 시 테이블이 비고, 실행 중 빈 구간이 생기며, 고유 제약이 없는 테이블은 삭제가 무시되면 중복이 쌓인다.
- **금지**: 필터 없는 `DELETE /rest/v1/<table>` (PostgREST 가 거부한다). 삭제는 `id=in.(...)` 처럼 대상을 지정한다.
- 키가 비거나 중복될 수 있는 테이블(예: 032 예측 경로)은 `replace_rows` 를 쓴다 — 키가 깨끗하면 upsert, 아니면 선삽입 후 삭제로 자동 전환.
- 고유 제약이 있는 테이블에 단순 추가·갱신만 할 때는 `on_conflict` upsert 도 허용 (예: 012 `ohlcv` 의 `coin_id,date`).
- `replace_rows_by_key` 는 새 행의 키가 비었거나(None/NaN) 중복되면 쓰기 전에 `ValueError` 로 막는다. `replace_rows` 는 이 경우 경고 후 append 로 전환한다 (상류 데이터 확인 필요).
- 값에 NaN/inf 가 있으면 기본적으로 쓰기 전에 `ValueError` — 의도적으로 null 저장이 필요할 때만 `nan_to_null=True` (예: 032 예측값).
- 테스트는 `unit_tests/01_pairUSDT/fake_postgrest.py`(메모리 PostgREST)로 실제 교체 결과와 "쓰기 실패 시 기존 행 유지"를 검증한다.

---

## OHLCV Script Rules

Applies to `01_pairUSDT/`.

- Use pandas for data processing.
- Fetch market data through the Binance REST API.
- Store and process timestamps in UTC only.
- In 021, keep BTC peaks as day zero. For altcoins, normalize to the first valid close in each BTC cycle. Keep real UTC day offsets in both analysis and charts and leave missing prices empty.
- Keep scripts runnable both standalone and through GitHub Actions.

---

## GitHub Actions Rules

- Workflows live in `.github/workflows/`.
- `pipeline-analyze.yml`: 012, 021, 031 실행 (매일 00:00 UTC)
- `pipeline-predict.yml`: 032 실행 (매일 01:00 UTC — analyze 1시간 후)
- Never hardcode secrets. Use repository or environment secrets.

---

## Source Modification & QA Routine (필수 수정 루틴)

소스 코드 수정 시 반드시 다음 루틴을 순차적으로 수행한다:
1. **유닛 테스트 작성/보강**: 변경 사항 및 에지 케이스를 검증하는 단위 테스트를 반드시 추가/체크
2. **테스트 실행 및 검증**: 관련 단위 테스트 및 빌드를 실행하여 100% 통과 확인
3. **자체 코드 리뷰**: 예외 처리, 보안(Cross-origin 등), 쿼리 페이징(1,000건 제한 방지), 에지 케이스 자체 리뷰 및 선제 수정
4. **사용자 판단 필요 시 질문**: 정책적 결정이나 사용자 확인이 필요한 사항은 임의 판단하지 않고 즉시 질문
5. **하네스 문서 동기화**: 수정 내용과 규칙을 하네스(`AGENTS.md`, `workflow_rules.md`)에 상시 기록

---

## General Coding Rules

- Never hardcode API keys, URLs, or secrets.
- Prefer descriptive variable names: `is_loading`, `has_error`, `is_active`.
- Keep functions focused and small.
- Handle errors explicitly with `try/catch` or `try/except`.
- Add comments only for non-obvious logic.
- 단위 테스트(QA) 환경이 없다면 작업을 시작하기 전에 반드시 사용자에게 테스트 환경 구축 여부를 먼저 묻고 대기할 것. 명시적으로 "테스트 생략"이라는 지시가 없는 한 임의로 테스트 단계를 건너뛰는 것을 엄격히 금지함.
- GitHub 커밋 및 푸시(`git commit`, `git push`)는 반드시 사전에 사용자에게 명시적 허락을 구한 뒤 진행할 것.
- 소스·하네스 변경 커밋은 제목과 본문을 함께 작성한다. 본문에는 변경 계기나 재현 조건, 원인, 변경 범위, 검증 결과를 남긴다. 형식은 `workflow_rules.md`의 커밋 메시지 규칙을 따른다.
- 커밋 메시지에 `Co-Authored-By: Claude Code <noreply@anthropic.com>` 문구를 적지 않는다.

---

## Error Handling Rules

- Identify the root cause before fixing.
- After a fix, verify both the failure path and the happy path.
- If the same error repeats more than twice, stop patching symptoms and address the root cause.
- For import errors: check module paths before changing code broadly.
- For FastAPI `422` errors: inspect the Pydantic schema and request shape first.
- For CORS issues: verify backend config before changing frontend calls.

---

## Python Test Rules

Applies to `01_pairUSDT/` and `02_backend/`.

- Framework: `unittest` + `unittest.mock` (pytest는 보조 실행기로만 사용)
- 실행: `python -m pytest <파일>` 또는 `python -m unittest <파일>`
- 외부 API(`requests`, Supabase 클라이언트) 직접 호출 금지 → mock 처리 필수
- `01_pairUSDT/` 스크립트: `requests.get/post/delete` mock (`unittest.mock.patch`)
- `02_backend/` 스크립트: Supabase 클라이언트 mock (`FakeSupabase` 패턴)
- Mock 선언 위치: 파일 상단 또는 `setUp` (테스트 케이스 내부 선언 금지)
- `setUp`/`tearDown`에서 patch 시작/종료 관리
- 커버리지 80% 이상 달성 필수

---

## Working Agreement

- AGENTS.md is the single source of truth. Keep tool-specific files lightweight.
- Claude Code workflow rules are in `CLAUDE.md`.
- Codex uses the project hooks in `.codex/hooks.json`, ported from Claude Code. The Stop hook requires corresponding test changes and runs the configured checks for each changed area. Run `node --test .codex/hooks/tests/*.test.mjs` when changing the hooks.
- Test rules are in `test_rules.md`.
- Design rules & specs are in `design_rules.md` and `DESIGN.md`.
- Workflow rules are in `workflow_rules.md`.

---

## Response Format Rules

- 답변 첫 줄에 반드시 `[규정 검토 완료: O]` 형태의 확인 문구를 명시할 것. (작업 전 AGENTS.md 및 workflow_rules.md 필수 확인)
- 답변은 항상 300자 이하로 간결하게 작성할 것.
- 핵심 내용 및 메인 설명은 표, 그래프, 그림 등 시각적 요소를 적극 활용하여 전달할 것.
