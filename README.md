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
프론트의 `/api/*` 요청은 `vercel.json` rewrite로 Render 백엔드에 프록시된다.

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

### 자동 실행 (GitHub Actions)
| 워크플로 | 시각 (UTC / KST) | 실행 |
|---|---|---|
| `pipeline-analyze.yml` | 20:00 / 05:00 | 012 → 021 → 031 (수동 실행 시 `run_mode`: collect / analyze / all) |
| `pipeline-predict.yml` | 20:30 / 05:30 | 032 |

- Binance 일봉은 **UTC 00:00(KST 09:00)** 에 날짜가 바뀐다. KST 09:00 이전 실행에는 KST 기준 오늘 캔들이 없다.
- 필요한 Secrets: `SUPABASE_URL`, `SUPABASE_ANON_KEY` (Binance 키는 공개 API라 선택)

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

---

## 테스트

```bash
pip install -r requirements_test.txt

# Python 전체 (unit_tests + 01_pairUSDT/tests, 설정: pytest.ini)
python -m pytest
python -m pytest --cov=01_pairUSDT --cov-report=term-missing   # 커버리지 (기준 80%)

# 프론트엔드
cd 03_frontend && node --test tests/*.mjs
```

- 외부 API(Binance, Supabase)는 반드시 mock 한다.
- 새 테스트는 `unit_tests/` 아래 소스 경로와 같은 구조로, `unittest` 로 작성한다.
- `pytest.ini` 는 `--import-mode=importlib` 를 사용한다 (폴더가 달라도 같은 이름의 테스트 파일 허용).
