"""031_box_analyzer_to_supabase 파이프라인 단위 테스트 (#8). 기존 test_031 을 보완 (Supabase 는 mock)."""
import sys
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from script_loader import fake_response, load_script_module  # noqa: E402

M = load_script_module("031_box_analyzer_to_supabase.py")


def _zone(phase="BEAR", result="DOWN", sx=0, ex=9, hi=100.0, lo=80.0, hi_day=5, lo_day=2, **kw):
    z = {"phase": phase, "result": result, "start_x": sx, "end_x": ex, "hi": hi, "lo": lo, "hi_day": hi_day,
         "lo_day": lo_day, "duration": ex - sx + 1, "range_pct": (hi - lo) / lo * 100}
    z.update(kw)
    return z


class Base(unittest.TestCase):
    def setUp(self):
        mock.patch.object(M, "SUPABASE_URL", "https://sb.test").start()
        mock.patch.object(M, "SUPABASE_ANON_KEY", "key").start()

    def tearDown(self):
        mock.patch.stopall()


class SupabaseIOTest(Base):
    def test_headers(self):
        self.assertEqual(M.get_supabase_headers(include_json=True)["Content-Type"], "application/json")
        with mock.patch.object(M, "SUPABASE_ANON_KEY", ""):
            with self.assertRaises(ValueError):
                M.get_supabase_headers()

    def test_fetch_all_pages(self):
        with mock.patch.object(M.requests, "get", side_effect=[fake_response(200, [{}] * M.SUPABASE_PAGE_SIZE), fake_response(200, [{}])]) as get:
            self.assertEqual(len(M.fetch_all_supabase("t", "a", {"o": 1})), M.SUPABASE_PAGE_SIZE + 1)
        self.assertEqual(get.call_args.kwargs["headers"]["Range"], f"{M.SUPABASE_PAGE_SIZE}-{2 * M.SUPABASE_PAGE_SIZE - 1}")

    def test_load_all_coins_and_cycles(self):
        coins = [{"id": "btc", "symbol": "BTC", "name": "Bitcoin", "rank": 1}, {"id": "eth", "symbol": "ETH", "name": "E", "rank": 2}]
        cycles = [
            {"coin_id": "btc", "cycle_number": 1, "cycle_name": "C1", "days_since_peak": 1, "close_rate": 90.123456,
             "high_rate": 95, "low_rate": 85, "peak_date": "2021-11-10", "peak_price": 69000, "timestamp": "2021-11-11T00:00:00"},
            {"coin_id": "btc", "cycle_number": 0},     # cycle 0 은 제외
            {"coin_id": None, "cycle_number": 1},
        ]
        with mock.patch.object(M, "fetch_all_supabase", side_effect=[coins, cycles]):
            filtered, by_coin = M.load_all_coins_and_cycles()
        self.assertEqual(filtered, [("btc", "BTC", "Bitcoin", 1)])
        p = by_coin["btc"][1]["data"][0]
        self.assertEqual((p["x"], p["close"], p["date"]), (1, 90.1235, "2021-11-11"))

    def test_sync_upserts_observed_rows_by_box_key(self):
        # #12: 삭제→삽입 대신 공용 헬퍼로 upsert → 사라진 박스 삭제 (예측 행 scope 제외)
        rows = [{"coin_id": "btc", "cycle_number": 1, "box_index": 0}]
        with mock.patch.object(M, "replace_rows_by_key", return_value={"updated": 1, "inserted": 0, "deleted": 0}) as rep:
            M.sync_results_to_supabase(rows)
        args, kwargs = rep.call_args
        self.assertEqual(args[:5], ("https://sb.test", "key", "coin_analysis_results", rows, ("coin_id", "cycle_number", "box_index")))
        self.assertEqual(kwargs["scope"], {"is_prediction": "eq.0"})

    def test_sync_end_to_end_keeps_predictions_and_removes_stale(self):
        from fake_postgrest import FakePostgrest
        from lib.common import supabase_sync

        fake = FakePostgrest({"coin_analysis_results": [
            {"id": 1, "coin_id": "btc", "cycle_number": 1, "box_index": 0, "is_prediction": 0, "hi": 1.0},
            {"id": 2, "coin_id": "btc", "cycle_number": 1, "box_index": 1, "is_prediction": 0, "hi": 1.0},
            {"id": 3, "coin_id": "btc", "cycle_number": 1, "box_index": 2, "is_prediction": 1, "hi": 1.0},
        ]})
        for p in fake.patch_requests(supabase_sync.requests):
            p.start()
        M.sync_results_to_supabase([{"coin_id": "btc", "cycle_number": 1, "box_index": 0, "is_prediction": 0, "hi": np.float64(9.0)}])
        left = sorted((r["id"], r["is_prediction"], r["hi"]) for r in fake.tables["coin_analysis_results"])
        self.assertEqual(left, [(1, 0, 9.0), (3, 1, 1.0)])


class RowTransformTest(Base):
    def test_build_zone_rows(self):
        rows = M.build_zone_rows("btc", "BTC", 1, 4, "C4", [_zone(hi_change_pct=25.0), _zone(result="ACTIVE")])
        self.assertEqual([r["box_index"] for r in rows], [0, 1])
        self.assertEqual((rows[0]["is_completed"], rows[1]["is_completed"]), (1, 0))
        self.assertAlmostEqual(rows[0]["norm_hi_change_pct"], np.log1p(25.0))
        self.assertIsNone(rows[0]["norm_lo_change_pct"])
        self.assertEqual(rows[0]["is_prediction"], 0)

    def test_current_cycle_helpers(self):
        self.assertTrue(M.is_current_cycle({"cycle_name": "Cycle 5 (Current)"}))
        self.assertFalse(M.is_current_cycle({}))
        cycles = {1: "c1", 3: "c3", 4: "c4"}
        self.assertEqual(M.find_next_available_cycle(cycles, 1), "c3")
        self.assertIsNone(M.find_next_available_cycle(cycles, 4))

    def test_active_retag_marks_only_last_current_box(self):
        rows = [
            {"coin_id": "btc", "cycle_number": 5, "cycle_name": "Current", "is_prediction": 0, "box_index": 0, "is_completed": 0, "result": "BOTTOM"},
            {"coin_id": "btc", "cycle_number": 5, "cycle_name": "Current", "is_prediction": 0, "box_index": 1, "is_completed": 1, "result": "DOWN"},
            {"coin_id": "btc", "cycle_number": 4, "cycle_name": "C4", "is_prediction": 0, "box_index": 0, "is_completed": 0, "result": "UP"},
        ]
        M.apply_current_cycle_active_retag(rows)
        self.assertEqual([(r["is_completed"], r["result"]) for r in rows], [(1, "BOTTOM"), (0, "ACTIVE"), (0, "UP")])

    def test_day_metrics(self):
        rows = [
            {"coin_id": "b", "cycle_number": 1, "is_prediction": 0, "box_index": 1, "hi_day": 18, "lo_day": 12, "duration": 10},
            {"coin_id": "b", "cycle_number": 1, "is_prediction": 0, "box_index": 0, "hi_day": 6, "lo_day": 2, "duration": 10},
            {"coin_id": "b", "cycle_number": 1, "is_prediction": 0, "box_index": 2, "hi_day": None, "lo_day": 25, "duration": 10},
        ]
        M.apply_day_metrics(rows)
        by_idx = {r["box_index"]: r for r in rows}
        self.assertEqual((by_idx[0]["rise_days"], by_idx[0]["decline_days"]), (4, 2))
        self.assertAlmostEqual(by_idx[0]["rise_rate"], 0.4)
        self.assertAlmostEqual(by_idx[0]["decline_intensity"], 0.5)
        self.assertEqual((by_idx[1]["rise_days"], by_idx[1]["decline_days"]), (6, 6))
        self.assertEqual(by_idx[2]["decline_days"], 7)
        self.assertNotIn("rise_days", by_idx[2])


class MainTest(Base):
    def _cycle(self, name, peak, n=30):
        data = [{"x": i, "close": 100 - i, "high": 101 - i, "low": 99 - i} for i in range(n)]
        return {"cycle_name": name, "peak_price": peak, "data": data}

    def test_no_coins_logs_error(self):
        with mock.patch.object(M, "load_all_coins_and_cycles", return_value=([], {})), \
             mock.patch.object(M, "sync_results_to_supabase") as sync, self.assertLogs(M.log, level="ERROR"):
            M.main()
        sync.assert_not_called()

    def test_corrects_last_bull_high_with_next_cycle_peak(self):
        cycles = {1: self._cycle("C1", 100.0), 2: self._cycle("C2 (Current)", 300.0), 3: {"cycle_name": "C3", "peak_price": 1, "data": [{"x": 0}]}}
        zones_c1 = [_zone(), _zone(phase="BULL", result="UP", sx=10, ex=29, hi=150.0, lo=50.0)]
        zones_c2 = [_zone(result="BOTTOM")]
        with mock.patch.object(M, "load_all_coins_and_cycles", return_value=([("btc", "BTC", "Bitcoin", 1)], {"btc": cycles})), \
             mock.patch.object(M, "detect_box_zones", side_effect=[zones_c1, zones_c2]) as detect, \
             mock.patch.object(M, "finalize_hi_lo_days", side_effect=lambda z, d: z), \
             mock.patch.object(M, "compute_change_pcts", side_effect=lambda z, d: z), \
             mock.patch.object(M, "sync_results_to_supabase") as sync, \
             self.assertLogs(M.log, level="INFO") as cm:
            M.main()
        self.assertEqual([c.kwargs["is_last_cycle"] for c in detect.call_args_list], [False, True])
        rows = sync.call_args.args[0]
        bull = [r for r in rows if r["phase"] == "BULL"][0]
        self.assertAlmostEqual(bull["hi"], 300.0)        # next_peak / this_peak * 100
        self.assertEqual(bull["hi_day"], 29)
        self.assertAlmostEqual(bull["range_pct"], (300.0 - 50.0) / 50.0 * 100)
        current = [r for r in rows if r["cycle_number"] == 2][0]
        self.assertEqual((current["result"], current["is_completed"]), ("ACTIVE", 0))
        self.assertIn("[BTC] 저장 완료: 3개 박스", "\n".join(cm.output))

    def test_skips_cycles_without_zones(self):
        with mock.patch.object(M, "load_all_coins_and_cycles", return_value=([("eth", "ETH", "E", 2)], {"eth": {1: self._cycle("C1", 1.0)}})), \
             mock.patch.object(M, "detect_box_zones", return_value=[]), \
             mock.patch.object(M, "sync_results_to_supabase") as sync:
            M.main()
        self.assertEqual(sync.call_args.args[0], [])


if __name__ == "__main__":
    unittest.main()
