"""lib.analyzer.finalizer 단위 테스트 (#8)."""
import unittest

from lib.analyzer.finalizer import compute_change_pcts, finalize_hi_lo_days


def _pt(x, high, low, close=None):
    return {"x": x, "high": high, "low": low, "close": close if close is not None else (high + low) / 2}


class FinalizeHiLoDaysTest(unittest.TestCase):
    def setUp(self):
        self.data = [_pt(0, 10, 5), _pt(1, 12, 4), _pt(2, 15, 6), _pt(3, 11, 3), _pt(4, 9, 7)]

    def test_bear_hi_day_is_highest_after_lo_day(self):
        zones = [{"phase": "BEAR", "lo_day": 1, "start_x": 0, "end_x": 4}]
        self.assertEqual(finalize_hi_lo_days(zones, self.data)[0]["hi_day"], 2)

    def test_bear_hi_day_excludes_lo_day_itself(self):
        # lo_day 당일(high=12)은 제외, 이후 구간에서만 탐색
        zones = [{"phase": "BEAR", "lo_day": 2, "start_x": 0, "end_x": 4}]
        self.assertEqual(finalize_hi_lo_days(zones, self.data)[0]["hi_day"], 3)

    def test_bear_without_points_after_lo_defaults_to_end_x(self):
        zones = [{"phase": "BEAR", "lo_day": 4, "start_x": 0, "end_x": 4}]
        self.assertEqual(finalize_hi_lo_days(zones, self.data)[0]["hi_day"], 4)

    def test_bull_lo_day_is_lowest_in_box(self):
        zones = [{"phase": "BULL", "hi_day": 2, "start_x": 1, "end_x": 4}]
        self.assertEqual(finalize_hi_lo_days(zones, self.data)[0]["lo_day"], 3)

    def test_bull_without_points_keeps_existing_lo_day(self):
        zones = [{"phase": "BULL", "hi_day": 2, "lo_day": 7, "start_x": 10, "end_x": 12}]
        self.assertEqual(finalize_hi_lo_days(zones, self.data)[0]["lo_day"], 7)

    def test_zones_missing_anchor_day_are_untouched(self):
        zones = [{"phase": "BEAR", "start_x": 0, "end_x": 4}, {"phase": "BULL", "start_x": 0, "end_x": 4}]
        out = finalize_hi_lo_days(zones, self.data)
        self.assertNotIn("hi_day", out[0])
        self.assertNotIn("lo_day", out[1])


class ComputeChangePctsTest(unittest.TestCase):
    def setUp(self):
        # data[0].close=100, cycle_min_idx=1 → cycle_low=50
        self.data = [_pt(0, 110, 90, 100), _pt(1, 60, 50, 55), _pt(2, 80, 60, 70)]

    def test_empty_zones_returns_empty(self):
        self.assertEqual(compute_change_pcts([], self.data), [])

    def test_first_bear_uses_100_as_ref_high(self):
        z = compute_change_pcts([{"phase": "BEAR", "hi": 120, "lo": 80, "cycle_min_idx": 1}], self.data)[0]
        self.assertAlmostEqual(z["hi_change_pct"], (120 - 80) / 80 * 100)
        self.assertAlmostEqual(z["lo_change_pct"], (80 - 100) / 100 * 100)
        self.assertAlmostEqual(z["gain_pct"], (80 - 100) / 100 * 100)

    def test_first_bull_uses_cycle_low(self):
        zones = [
            {"phase": "BEAR", "hi": 120, "lo": 80, "cycle_min_idx": 1},
            {"phase": "BULL", "hi": 150, "lo": 90, "cycle_min_idx": 1},
        ]
        z = compute_change_pcts(zones, self.data)[1]
        self.assertAlmostEqual(z["hi_change_pct"], (150 - 50) / 50 * 100)
        self.assertAlmostEqual(z["lo_change_pct"], (90 - 150) / 150 * 100)
        self.assertAlmostEqual(z["gain_pct"], (150 - 50) / 50 * 100)

    def test_later_bull_uses_previous_box_low(self):
        zones = [
            {"phase": "BULL", "hi": 100, "lo": 60, "cycle_min_idx": 1},
            {"phase": "BULL", "hi": 140, "lo": 90, "cycle_min_idx": 1},
        ]
        z = compute_change_pcts(zones, self.data)[1]
        self.assertAlmostEqual(z["hi_change_pct"], (140 - 60) / 60 * 100)

    def test_later_bear_uses_previous_box_high(self):
        zones = [
            {"phase": "BULL", "hi": 200, "lo": 60, "cycle_min_idx": 1},
            {"phase": "BEAR", "hi": 150, "lo": 100, "cycle_min_idx": 1},
        ]
        z = compute_change_pcts(zones, self.data)[1]
        self.assertAlmostEqual(z["lo_change_pct"], (100 - 200) / 200 * 100)

    def test_zero_references_yield_zero(self):
        data = [_pt(0, 1, 0, 0), _pt(1, 1, 0, 0)]
        z = compute_change_pcts([{"phase": "BULL", "hi": 0, "lo": 0, "cycle_min_idx": 1}], data)[0]
        self.assertEqual((z["hi_change_pct"], z["lo_change_pct"], z["gain_pct"]), (0.0, 0.0, 0.0))


if __name__ == "__main__":
    unittest.main()
