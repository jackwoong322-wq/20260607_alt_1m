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

# xgboost 미설치 환경에서만 로드 동안 stub 주입 — patch.dict 로 종료 후 sys.modules 원복 (다른 테스트로 누수 방지)
try:
    import xgboost  # noqa: F401
    _stub = {}
except ImportError:
    _stub = {"xgboost": types.SimpleNamespace(XGBRegressor=object, XGBClassifier=object)}
with mock.patch.dict(sys.modules, _stub):
    M = load_script_module("032_train_and_predict_box.py")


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

    def test_no_unfiltered_or_bulk_delete(self):
        M.replace_prediction_table("coin_prediction_paths", [_path(11)], M.PRED_PATH_KEY_COLS)
        deletes = [c for c in self.fake.calls if c[0] == "DELETE"]
        self.assertTrue(all(c[2]["id"].startswith("in.(") for c in deletes))


if __name__ == "__main__":
    unittest.main()
