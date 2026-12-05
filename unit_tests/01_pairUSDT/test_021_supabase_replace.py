"""021 코인 단위 교체(upsert → 사라진 행 삭제) 테스트 (#12). 메모리 PostgREST fake 사용."""
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake_postgrest import FakePostgrest  # noqa: E402
from script_loader import load_script_module  # noqa: E402

from lib.common import supabase_sync  # noqa: E402

M = load_script_module("021_altCycleAnalysisUsdt.py")


def _rec(cycle, day, close=100.0):
    return {"cycle_number": cycle, "cycle_name": f"C{cycle}", "days_since_peak": day, "timestamp": "2021/11/10",
            "close_price": close, "low_price": close, "high_price": close, "close_rate": close, "low_rate": close,
            "high_rate": close, "peak_date": "2021/11/10", "peak_price": 69000.0}


def _summary(cycle):
    return {"cycle_number": cycle, "cycle_name": f"C{cycle}", "peak_date": "2021/11/10", "peak_price": 1.0,
            "peak_pct_from_low": 1.0, "low_date": "2022/11/21", "low_price": 1.0, "low_pct_from_peak": -1.0,
            "prev_peak_date": "2017/12/17", "prev_peak_price": 1.0, "prev_low_date": "2018/12/15", "prev_low_price": 1.0}


class Replace021Test(unittest.TestCase):
    def setUp(self):
        mock.patch.object(M, "SUPABASE_URL", "https://sb.test").start()
        mock.patch.object(M, "SUPABASE_ANON_KEY", "key").start()
        self.fake = FakePostgrest({
            "alt_cycle_data": [
                {"id": 1, "coin_id": "btc", "cycle_number": 1, "days_since_peak": 0, "close_rate": 1.0},
                {"id": 2, "coin_id": "btc", "cycle_number": 1, "days_since_peak": 1, "close_rate": 1.0},
                {"id": 3, "coin_id": "btc", "cycle_number": 9, "days_since_peak": 0, "close_rate": 1.0},  # 사라진 사이클
                {"id": 4, "coin_id": "eth", "cycle_number": 1, "days_since_peak": 0, "close_rate": 1.0},
            ],
            "alt_cycle_summary": [
                {"id": 10, "coin_id": "btc", "cycle_number": 1},
                {"id": 11, "coin_id": "btc", "cycle_number": 1},  # 기존 중복
                {"id": 12, "coin_id": "eth", "cycle_number": 1},
            ],
        })
        for p in self.fake.patch_requests(supabase_sync.requests):
            p.start()

    def tearDown(self):
        mock.patch.stopall()

    def test_cycle_data_upserts_adds_and_removes_stale_for_coin_only(self):
        n = M.save_cycle_data_supabase("btc", [_rec(1, 0, close=5.0), _rec(1, 1, close=6.0), _rec(1, 2, close=7.0)])
        self.assertEqual(n, 3)
        btc = sorted((r["cycle_number"], r["days_since_peak"], r.get("close_rate"), r["id"])
                     for r in self.fake.tables["alt_cycle_data"] if r["coin_id"] == "btc")
        self.assertEqual([b[:3] for b in btc], [(1, 0, 5.0), (1, 1, 6.0), (1, 2, 7.0)])
        self.assertEqual([b[3] for b in btc][:2], [1, 2])  # 기존 행은 같은 id 로 갱신
        self.assertTrue(any(r["coin_id"] == "eth" for r in self.fake.tables["alt_cycle_data"]))
        self.assertEqual(self.fake.tables["alt_cycle_data"][-1]["timestamp"], "2021-11-10T00:00:00+00:00")

    def test_summary_collapses_duplicates(self):
        M.save_summary_supabase("btc", [_summary(1), _summary(2)])
        btc = sorted((r["cycle_number"], r["id"]) for r in self.fake.tables["alt_cycle_summary"] if r["coin_id"] == "btc")
        self.assertEqual(btc[0], (1, 10))
        self.assertEqual([c for c, _ in btc], [1, 2])
        self.assertIn(12, [r["id"] for r in self.fake.tables["alt_cycle_summary"]])

    def test_no_delete_before_writes(self):
        M.save_cycle_data_supabase("btc", [_rec(1, 0)])
        methods = [c[0] for c in self.fake.calls if c[0] in ("POST", "DELETE")]
        self.assertEqual(methods[0], "POST")
        self.assertEqual(methods[-1], "DELETE")

    def test_write_failure_keeps_existing_coin_rows(self):
        self.fake.fail_post_after = 0
        with self.assertRaises(supabase_sync.requests.HTTPError):
            M.save_cycle_data_supabase("btc", [_rec(1, 0), _rec(1, 5)])
        self.assertEqual(sum(1 for r in self.fake.tables["alt_cycle_data"] if r["coin_id"] == "btc"), 3)


if __name__ == "__main__":
    unittest.main()
