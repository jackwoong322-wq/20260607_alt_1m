"""035_analyze_bear_subboxes 단위 테스트 (#8)."""
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from script_loader import fake_response, load_script_module  # noqa: E402

M = load_script_module("035_analyze_bear_subboxes.py")


def _sb(coin, parent, idx, lower, duration=10, range_pct=5.0):
    return {"coin_id": coin, "cycle_number": 1, "parent_box_index": parent, "sub_box_index": idx,
            "duration": duration, "range_pct": range_pct, "lower": lower}


class Analyze035Test(unittest.TestCase):
    def setUp(self):
        mock.patch.object(M, "SUPABASE_URL", "https://sb.test").start()
        mock.patch.object(M, "SUPABASE_ANON_KEY", "key").start()
        self.fetch = mock.patch.object(M, "fetch_all_supabase").start()

    def tearDown(self):
        mock.patch.stopall()

    def _logs(self):
        with self.assertLogs(M.log, level="INFO") as cm:
            M.analyze_bear_patterns()
        return "\n".join(cm.output)

    def test_no_data_warns(self):
        self.fetch.return_value = []
        with self.assertLogs(M.log, level="WARNING") as cm:
            M.analyze_bear_patterns()
        self.assertIn("데이터가 없습니다", cm.output[-1])

    def test_computes_counts_durations_and_breakdown_drops(self):
        self.fetch.return_value = [
            _sb("btc", 0, 0, 100.0, duration=10), _sb("btc", 0, 1, 80.0, duration=20), _sb("btc", 0, 2, 60.0, duration=30),
            _sb("eth", 0, 0, 0.0, duration=40),  # lower 0 → 하락폭 계산 제외
            _sb("eth", 0, 1, 10.0, duration=50),
        ]
        out = self._logs()
        self.assertIn("총 하락장 구간(Macro Box) 수: 2개", out)
        self.assertIn("총 서브박스 수: 5개", out)
        self.assertIn("평균 개수: 2.50개", out)
        self.assertIn("평균: 30.0일", out)
        self.assertIn("평균 하락폭: 22.50%", out)  # (20% + 25%) / 2
        self.assertEqual(self.fetch.call_args.args[2]["parent_phase"], "eq.BEAR")

    def test_single_subbox_sections_cannot_compute_drop(self):
        self.fetch.return_value = [_sb("btc", 0, 0, 100.0), _sb("btc", 1, 0, 90.0)]
        self.assertIn("계산할 수 없습니다", self._logs())

    def test_fetch_pages_and_headers(self):
        self.fetch.stop() if hasattr(self.fetch, "stop") else None
        mock.patch.stopall()
        mock.patch.object(M, "SUPABASE_URL", "https://sb.test").start()
        mock.patch.object(M, "SUPABASE_ANON_KEY", "key").start()
        with mock.patch.object(M.requests, "get", side_effect=[fake_response(200, [{}] * 1000), fake_response(200, [])]) as get:
            self.assertEqual(len(M.fetch_all_supabase("t", "a")), 1000)
        self.assertEqual(get.call_args.kwargs["headers"]["Range"], "1000-1999")
        with mock.patch.object(M, "SUPABASE_ANON_KEY", ""):
            with self.assertRaises(ValueError):
                M.get_supabase_headers()


if __name__ == "__main__":
    unittest.main()
