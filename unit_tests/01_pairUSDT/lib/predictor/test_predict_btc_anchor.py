"""lib.predictor.predict_btc_anchor 단위 테스트 (#8)."""
import unittest

import pandas as pd

from lib.predictor.predict_btc_anchor import calc_btc_anchor


def _df(rows):
    base = {"symbol": "BTC", "coin_id": "bitcoin", "cycle_number": 4, "gain_pct": 0.0, "lo_change_pct": 0.0, "is_completed": 1}
    return pd.DataFrame([{**base, **r} for r in rows])


CSTAT = {("bitcoin", 4): {"total_days": 1000}}


class CalcBtcAnchorTest(unittest.TestCase):
    def test_no_btc_returns_none(self):
        df = _df([{"symbol": "ETH", "coin_id": "ethereum", "box_index": 0, "end_x": 10, "lo": 1}])
        self.assertIsNone(calc_btc_anchor(df, {}, {}))

    def test_uses_latest_cycle_and_active_box(self):
        df = _df([
            {"cycle_number": 3, "box_index": 0, "end_x": 5, "lo": 1},
            {"box_index": 0, "end_x": 100, "lo": 50},
            {"box_index": 1, "end_x": 300, "lo": 40, "is_completed": 0, "gain_pct": -20.0, "lo_change_pct": -1.0},
        ])
        a = calc_btc_anchor(df, CSTAT, {"bitcoin": {"avg_cycle_days": 1200}})
        self.assertEqual((a["coin_id"], a["cycle_number"]), ("bitcoin", 4))
        self.assertAlmostEqual(a["cycle_progress_ratio"], 300 / 1200)
        self.assertTrue(a["lower_low"])
        self.assertTrue(a["slope_down"])  # gain -20 < -10
        self.assertEqual((a["gain_pct"], a["lo_change_pct"]), (-20.0, -1.0))

    def test_falls_back_to_last_box_and_total_days(self):
        df = _df([{"box_index": 0, "end_x": 100, "lo": 30}, {"box_index": 1, "end_x": 500, "lo": 60, "lo_change_pct": -6.0}])
        a = calc_btc_anchor(df, CSTAT, {})
        self.assertAlmostEqual(a["cycle_progress_ratio"], 500 / 1000)
        self.assertFalse(a["lower_low"])
        self.assertTrue(a["slope_down"])  # lo_change -6 < -5

    def test_single_box_not_lower_low_and_flat(self):
        df = _df([{"box_index": 0, "end_x": 10, "lo": 30, "gain_pct": None, "lo_change_pct": None}])
        a = calc_btc_anchor(df, CSTAT, {"bitcoin": {"avg_cycle_days": 0}})
        self.assertEqual(a["cycle_progress_ratio"], 0.0)
        self.assertFalse(a["lower_low"])
        self.assertFalse(a["slope_down"])
        self.assertEqual(a["gain_pct"], 0.0)


if __name__ == "__main__":
    unittest.main()
