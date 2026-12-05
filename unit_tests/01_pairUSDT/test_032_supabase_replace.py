"""032 예측 테이블 교체 테스트 (#16). 메모리 PostgREST fake 사용."""
import math
import sys
import types
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake_postgrest import FakePostgrest  # noqa: E402
from script_loader import load_script_module  # noqa: E402

from lib.common import supabase_sync  # noqa: E402

# xgboost 미설치 환경에서만 로드 동안 stub 주입 후 xgboost 키만 제거 (다른 테스트로 누수 방지).
# patch.dict 는 블록 안에서 import 된 lib 모듈까지 지워 재import 문제를 만들므로 쓰지 않는다.
try:
    import xgboost  # noqa: F401
    M = load_script_module("032_train_and_predict_box.py")
except ImportError:
    sys.modules["xgboost"] = types.SimpleNamespace(XGBRegressor=object, XGBClassifier=object)
    try:
        M = load_script_module("032_train_and_predict_box.py")
    finally:
        sys.modules.pop("xgboost", None)


def _box(idx, phase="BEAR", hi=50.0, pred=1):
    return {"coin_id": "btc", "cycle_number": 5, "box_index": idx, "phase": phase, "hi": hi, "is_prediction": pred}


def _path(day, value=1.0, scenario="bear", start_x=10, end_x=20):
    return {"coin_id": "btc", "cycle_number": 5, "scenario": scenario, "start_x": start_x, "end_x": end_x, "day_x": day, "value": value}


class Replace032Test(unittest.TestCase):
    def setUp(self):
        mock.patch.object(M, "SUPABASE_URL", "https://sb.test").start()
        mock.patch.object(M, "SUPABASE_ANON_KEY", "key").start()
        self.fake = FakePostgrest({
            "coin_analysis_results": [
                {"id": 1, **_box(0, pred=0)},             # 031 소유 실측 행
                {"id": 2, **_box(3)}, {"id": 3, **_box(4)},  # 이전 예측
            ],
            "coin_prediction_paths": [{"id": 10, **_path(11)}, {"id": 11, **_path(12)}],
            "coin_prediction_peaks": [{"id": 20, "coin_id": "btc", "cycle_number": 5, "peak_type": "PEAK", "predicted_value": 1.0}],
        })
        for p in self.fake.patch_requests(supabase_sync.requests):
            p.start()

    def tearDown(self):
        mock.patch.stopall()

    def test_prediction_boxes_upsert_and_keep_observed_rows(self):
        M.replace_prediction_table("coin_analysis_results", [_box(3, hi=70.0), _box(5)], M.PRED_BOX_KEY_COLS, {"is_prediction": "eq.1"})
        rows = sorted((r["id"], r["box_index"], r["is_prediction"], r["hi"]) for r in self.fake.tables["coin_analysis_results"])
        self.assertEqual(rows[:2], [(1, 0, 0, 50.0), (2, 3, 1, 70.0)])   # 실측 보존, 예측 box3 같은 id 갱신
        self.assertEqual([r[1] for r in rows[2:]], [5])                    # box4 삭제, box5 추가

    def test_nan_values_are_sent_as_null(self):
        M.replace_prediction_table("coin_prediction_paths", [_path(11, value=float("nan")), _path(12, value=math.inf)], M.PRED_PATH_KEY_COLS)
        values = sorted((r["day_x"], r["value"]) for r in self.fake.tables["coin_prediction_paths"])
        self.assertEqual(values, [(11, None), (12, None)])

    def test_paths_with_duplicate_keys_fall_back_to_append(self):
        with self.assertLogs(supabase_sync.log, level="WARNING"):
            M.replace_prediction_table("coin_prediction_paths", [_path(11), _path(11), _path(13)], M.PRED_PATH_KEY_COLS)
        self.assertEqual(sorted(r["day_x"] for r in self.fake.tables["coin_prediction_paths"]), [11, 11, 13])
        self.assertNotIn(10, [r["id"] for r in self.fake.tables["coin_prediction_paths"]])

    def test_sync_failure_midway_keeps_existing_predictions(self):
        self.fake.fail_post_after = 0
        with self.assertRaises(supabase_sync.requests.HTTPError):
            M.replace_prediction_table("coin_prediction_peaks", [{"coin_id": "btc", "cycle_number": 5, "peak_type": "BOTTOM"}], M.PRED_PEAK_KEY_COLS)
        self.assertEqual([r["id"] for r in self.fake.tables["coin_prediction_peaks"]], [20])

    def test_path_key_ignores_shifting_start_end(self):
        # #16 리뷰: start_x/end_x 는 매일 변함 → 키에서 제외해 같은 day_x 는 같은 id 로 갱신
        M.replace_prediction_table("coin_prediction_paths", [_path(11, value=5.0, start_x=12, end_x=30)], M.PRED_PATH_KEY_COLS)
        rows = self.fake.tables["coin_prediction_paths"]
        self.assertEqual([(r["id"], r["day_x"], r["start_x"], r["value"]) for r in rows], [(10, 11, 12, 5.0)])

    def test_sync_rejects_non_prediction_rows_before_writing(self):
        rows = [{**M._prediction_rows_to_dicts([tuple([None] * 30)])[0], "is_prediction": 0}]
        with mock.patch.object(M, "_validate_prediction_dicts"), mock.patch.object(M, "log_prediction_scenario_summary"):
            with self.assertRaises(M.PredictionValidationError):
                with mock.patch.object(M, "_prediction_rows_to_dicts", return_value=rows):
                    M.sync_predictions_to_supabase([("x",)], [], [])
        self.assertFalse(any(c[0] in ("POST", "DELETE") for c in self.fake.calls))

    def test_fetch_all_supabase_delegates_to_helper_with_order(self):
        rows = M.fetch_all_supabase("coin_analysis_results", "id,box_index", {"is_prediction": "eq.0"})
        self.assertEqual([r["id"] for r in rows], [1])
        get = [c for c in self.fake.calls if c[0] == "GET"][0]
        self.assertEqual(get[2]["order"], "id.asc")

    def test_hydrate_loads_all_observed_rows_even_with_small_server_pages(self):
        # 032 학습 입력 적재: 서버 max-rows(100) < 1000 이어도 실측 행 전부 적재, 예측 행·모르는 컬럼 제외
        import sqlite3
        from lib.analyzer.db import setup_db

        observed = [{"id": 100 + i, **_box(i, pred=0), "symbol": "BTC", "cycle_name": "C5", "result": "DOWN",
                     "start_x": i, "end_x": i + 1, "lo": 1.0, "duration": 2, "range_pct": 1.0, "unknown_col": "x"}
                    for i in range(250)]
        self.fake.tables["coin_analysis_results"] = observed + [{"id": 999, **_box(7, pred=1)}]
        self.fake.page_size = 100
        conn = sqlite3.connect(":memory:")
        setup_db(conn)
        M.hydrate_stage_db_from_supabase(conn)
        n, preds = conn.execute("SELECT COUNT(*), SUM(is_prediction) FROM coin_analysis_results").fetchone()
        self.assertEqual((n, preds), (250, 0))
        conn.close()

    def test_insert_dict_rows_skips_empty_and_unknown_columns(self):
        import sqlite3
        conn = sqlite3.connect(":memory:")
        conn.execute("CREATE TABLE t (a INTEGER, b TEXT)")
        M._insert_dict_rows(conn, "t", [])
        M._insert_dict_rows(conn, "t", [{"zzz": 1}])
        M._insert_dict_rows(conn, "t", [{"a": 1, "zzz": 2}, {"a": 2, "b": "x"}])
        self.assertEqual(conn.execute("SELECT a, b FROM t ORDER BY a").fetchall(), [(1, None), (2, "x")])
        conn.close()

    def test_no_unfiltered_or_bulk_delete(self):
        M.replace_prediction_table("coin_prediction_paths", [_path(11)], M.PRED_PATH_KEY_COLS)
        deletes = [c for c in self.fake.calls if c[0] == "DELETE"]
        self.assertTrue(all(c[2]["id"].startswith("in.(") for c in deletes))


if __name__ == "__main__":
    unittest.main()
