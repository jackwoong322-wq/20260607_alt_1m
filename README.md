# alt_1m — 암호화폐 사이클·박스권 분석 파이프라인

Binance 일봉(USDT 페어)을 수집해 BTC 사이클 템플릿 기준으로 알트코인 사이클·박스권을 분석하고,
다음 박스권을 예측해 Supabase에 저장한다. 결과는 React 대시보드(03_frontend)에서 본다.

> 코딩 규칙·기술 스택: [AGENTS.md](AGENTS.md) · 작업 절차: [CLAUDE.md](claude.md), [workflow_rules.md](workflow_rules.md) · 테스트 규칙: [test_rules.md](test_rules.md) · 디자인: [DESIGN.md](DESIGN.md)

---

## 구조

| 경로 | 내용 |
|---|---|
| `01_pairUSDT/` | 데이터 파이프라인 (Python 스크립트 + `lib/`) |
| `01_pairUSDT/lib/common/` | 설정, Binance/CoinGecko 수집, 공통 유틸 |
| `01_pairUSDT/lib/analyzer/` | 박스권 감지(`box_detector`), 확정(`finalizer`), DB 입출력 |
| `01_pairUSDT/lib/predictor/` | 특징량·학습(XGBoost)·예측·BTC 투자 신호 |
| `01_pairUSDT/lib/subbox/` | 박스 내부 서브박스 감지·예측·payload |
| `01_pairUSDT/lib/visualizer/` | HTML 차트 렌더링 |
| `01_pairUSDT/tests/` | 라이브러리 단위 테스트 (unittest) |
| `03_frontend/` | React 18 + Vite 5 (TypeScript) 대시보드 — Vercel 배포 |
| `unit_tests/` | 스크립트·회귀 테스트 (기존 파일 수정 금지, 새 파일 추가) |
| `supabase/` | 테이블 스키마 SQL |
| `.github/workflows/` | 일일 파이프라인 자동 실행 |
| `reports/` | 이슈별 작업 보고서 |
| `state/`, `문서/` | 예측 시스템 사양서, 화면 사양서 |

백엔드(FastAPI, Render 배포 `https://two0260317-alt.onrender.com`)와 `04_frontend_0222fb`는 **별도 저장소**에서 관리한다.
`03_frontend`는 Supabase에서 데이터를 직접 읽으며 백엔드를 호출하지 않는다. `vercel.json`의 `/api/*` rewrite와 Vite 프록시는 백엔드를 다시 연결할 때를 위해 남겨 두었다.

---

## 파이프라인

| 순서 | 스크립트 | 역할 | 주요 테이블 |
|---|---|---|---|
| 011 | `011_cryptoCollectorUsdt.py` | 코인 목록·전체 OHLCV 초기 수집 (`011_01`: 단일 코인 수동 수집 — 대상은 `TARGET_COIN`, 현재 ONDO) | `coins`, `ohlcv` |
| 012 | `012_cryptoCollectorUsdt_Update.py` | 일일 증분 수집 (마지막 저장일 전날부터 재수집, 오늘 미완성 캔들 upsert) | `ohlcv` |
| 021 | `021_altCycleAnalysisUsdt.py` | BTC 사이클 템플릿 기준 피크/저점·사이클 분석 | `alt_cycle_data`, `alt_cycle_summary` |
| 031 | `031_box_analyzer_to_supabase.py` | 박스권 감지 및 학습용 분석 결과 생성 | `coin_analysis_results` |
| 032 | `032_train_and_predict_box.py` | XGBoost 다음 박스 예측 | `coin_prediction_paths`, `coin_prediction_peaks` |
| 033 | `033_visualizer_html.py` | DB 데이터 기반 HTML 차트 | — |
| 034 | `034_generate_subboxes.py` | 메인 박스 기반 서브박스 계산 | `coin_sub_boxes` |
| 035 | `035_analyze_bear_subboxes.py` | 하락장 서브박스 통계 분석 | `coin_sub_boxes` (조회) |
| 042 | `042_backtest_subbox_strategy.py` | 서브박스 하단 돌파 숏 전략 백테스트 | `coin_sub_boxes` (조회) |

### 일부 기간에만 일봉이 있는 알트코인

021은 BTC 고점일부터 다음 고점일 전날까지의 첫 유효 일봉 종가를 100으로 삼는다. BTC 고점일이 0일이고 첫 일봉이 800일째라면 차트는 800일째부터 가격을 표시한다. 유효한 일봉이 하나도 없는 사이클은 건너뛴다. 기존 일봉으로 다시 계산하려면 변경 코드가 반영된 브랜치에서 `pipeline-analyze.yml`의 `run_mode=analyze`로 021과 031을 실행한다.

### Supabase 저장 방식
021·031·032·034 는 공용 헬퍼 `lib/common/supabase_sync` 로 테이블을 교체한다 (`replace_rows_by_key`, 032 는 `replace_rows`).

먼저 Supabase SQL Editor에서 `supabase/012_replace_rows_function.sql`을 한 번 실행한다. 헬퍼는 이 DB 함수로 삭제와 삽입을 한 트랜잭션에서 처리한다. 실패하면 이전 행이 그대로 남고, 같은 테이블을 동시에 교체해도 차례로 실행된다.

DB에 함수가 없으면 경고를 남기고 아래 순서로 나눠 교체한다.

1. 범위(scope) 안의 기존 행을 `id + 키 컬럼`만 조회 (`order=id.asc`)
2. 키가 같은 기존 행은 그 `id` 로 upsert(갱신), 없으면 insert
3. 이번에 쓰이지 않은 기존 행만 `id=in.(...)` 로 삭제 (사라진 행 + 기존 중복)
4. 저장된 키 목록을 새 행과 비교 → 다르면 `SupabaseSyncError`

| 스크립트 | 테이블 | 키 | 범위 |
|---|---|---|---|
| 021 | `alt_cycle_data` | coin_id, cycle_number, days_since_peak | 코인 1개 |
| 021 | `alt_cycle_summary` | coin_id, cycle_number | 코인 1개 |
| 031 | `coin_analysis_results` | coin_id, cycle_number, box_index | 실측 행(`is_prediction=0`) — 032 예측 행은 보존 |
| 034 | `coin_sub_boxes` | coin_id, cycle_number, parent_box_index, sub_box_index | 전체 |
| 032 | `coin_analysis_results` | coin_id, cycle_number, box_index, phase | 예측 행(`is_prediction=1`) — 031 실측 행은 보존 |
| 032 | `coin_prediction_paths` | coin_id, cycle_number, scenario, day_x | 전체 |
| 032 | `coin_prediction_peaks` | coin_id, cycle_number, peak_type | 전체 |

- 쓰는 도중 실패해도 테이블이 비지 않는다 (최악의 경우 예전 행 일부가 남음). 실행 중에도 대시보드가 빈 데이터를 보지 않는다.
- DB 함수가 없을 때는 청크별 요청이라 완전한 트랜잭션이 아니다. 같은 스크립트를 동시에 실행하지 않는다.
- 저장에는 비밀 키(`sb_secret_...`)가 필요하다. 공개 키(`sb_publishable_...`, `anon`)는 읽기만 할 수 있다. Python은 루트 `.env`의 `SUPABASE_ANON_KEY`에서 비밀 키를 읽는다(이름은 기존 코드에 맞춰 유지).
- 032 는 `replace_rows` 를 쓴다: 키가 비었거나 중복되면 경고 후 "새 행 삽입 → 이전 행 삭제"(append)로 자동 전환한다 (이 경우에도 테이블이 비지 않음).
- NaN/inf 값은 기본적으로 쓰기 전에 오류로 막는다 (032 예측값만 `nan_to_null=True` 로 `null` 저장). 실패 시 오류 메시지에 PostgREST 응답 본문이 포함된다.
- 012 는 `ohlcv` 의 고유 키 `(coin_id, date)` 로 upsert 한다.

### 자동 실행 (GitHub Actions)
| 워크플로 | 시각 (UTC / KST) | 실행 |
|---|---|---|
| `pipeline-analyze.yml` | 20:00 / 05:00 | 012 → 021 → 031 (수동 실행 시 `run_mode`: collect / analyze / all) |
| `pipeline-predict.yml` | 20:30 / 05:30 | 032 |

- Binance 일봉은 **UTC 00:00(KST 09:00)** 에 날짜가 바뀐다. KST 09:00 이전 실행에는 KST 기준 오늘 캔들이 없다.
- 필요한 Secrets: `SUPABASE_URL`, `SUPABASE_ANON_KEY`(값은 비밀 키 `sb_secret_...`) (Binance 키는 공개 API라 선택)

---

## 로컬 실행

```bash
# 파이프라인 (01_pairUSDT 에서 실행)
cd 01_pairUSDT
pip install -r ../requirements_action_analyze.txt   # 032 는 requirements_action_predict.txt
python 012_cryptoCollectorUsdt_Update.py

# 프론트엔드 (Node 24 — .nvmrc)
cd 03_frontend
npm install
npm run dev
```

프론트엔드는 다음 두 변수로 Supabase에 연결한다. 둘 중 하나라도 없으면 샘플 데이터를 표시한다.

- `VITE_SUPABASE_URL`: `https://<프로젝트 ID>.supabase.co`
- `VITE_SUPABASE_ANON_KEY`: 공개용 키(`sb_publishable_...` 또는 `anon`). 브라우저에 공개되므로 비밀 키(`sb_secret_...`, `service_role`)는 넣지 않는다.

배포 환경은 Vercel의 Environment Variables에 등록한다. 로컬은 `03_frontend/.env.development.local`에 저장한다. `.env.local`에 넣으면 `npm run build`가 커밋 대상인 `dist/`에 키를 포함하므로 쓰지 않는다.

---

## 테스트

```bash
pip install -r requirements_test.txt

# Python 전체 (unit_tests + 01_pairUSDT/tests, 설정: pytest.ini)
python -m pytest
python -m pytest --cov=01_pairUSDT --cov-report=term-missing   # 커버리지 (기준 80%)

# 프론트엔드
cd 03_frontend && node --test tests/*.mjs
npm run test:screen          # 실제 화면 (Chrome과 .env.development.local 필요)
npm run test:screen:faults   # 화면 테스트가 결함을 찾는지 확인
```

차트 스크립트(`03_frontend/public/legacy/`의 `.mjs`와 `dist/*.js`)는 TypeScript에서 자동 생성한다. JS를 직접 고치지 말고 `01_pairUSDT/templates/`(공용)나 `03_frontend/legacy-src/`(웹 전용)를 고친 뒤 `03_frontend`에서 `npm run build:legacy`를 실행한다.

- 외부 API(Binance, Supabase)는 반드시 mock 한다.
- 새 테스트는 `unit_tests/` 아래 소스 경로와 같은 구조로, `unittest` 로 작성한다.
- `pytest.ini` 는 `--import-mode=importlib` 를 사용한다 (폴더가 달라도 같은 이름의 테스트 파일 허용).
