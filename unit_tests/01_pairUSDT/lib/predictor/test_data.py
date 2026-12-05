"""lib.predictor.data 단위 테스트 (#8). DB 는 sqlite in-memory 사용."""
import math
import sqlite3
import unittest

import pandas as pd

from lib.common.config import TARGET_DUR, TARGET_HI, TARGET_LO, TARGET_PHASE
from lib.predictor import data as d


def _box(coin, sym, cyc, idx, phase, sx, ex, hi, lo, completed=1, name="C", hi_day=None, lo_day=None, rank=1):
    return {"coin_id": coin, "symbol": sym, "cycle_number": cyc, "cycle_name": name, "box_index": idx,
            "phase": phase, "start_x": sx, "end_x": ex, "hi": hi, "lo": lo, "hi_day": hi_day, "lo_day": lo_day,
            "is_completed": completed, "coin_rank": rank, "is_bull": int(phase == "BULL"),
            "norm_range_pct": 0.1 * (idx + 1), "norm_hi_change_pct": 0.2 * (idx + 1), "norm_lo_change_pct": -0.3 * (idx + 1),
            "norm_gain_pct": 0.4, "norm_duration": 0.5 * (idx + 1)}


def _df():
    rows = [
        # BTC cycle 1 (완료): BEAR, BEAR(저점 10), BULL(peak 200)
        _box("bitcoin", "BTC", 1, 0, "BEAR", 0, 99, 100, 50, lo_day=40),
        _box("bitcoin", "BTC", 1, 1, "BEAR", 100, 199, 60, 10, lo_day=150),
        _box("bitcoin", "BTC", 1, 2, "BULL", 200, 399, 200, 30, hi_day=300),
        # BTC cycle 2 (진행 중)
        _box("bitcoin", "BTC", 2, 0, "BEAR", 0, 49, 400, 100, name="Current"),
        _box("bitcoin", "BTC", 2, 1, "BEAR", 50, 99, 150, 80, completed=0, name="Current"),
        # ETH cycle 1: BEAR 만, lo_day 없음
        _box("ethereum", "ETH", 1, 0, "BEAR", 0, 59, 90, 40, rank=2),
        _box("ethereum", "ETH", 1, 1, "BEAR", 60, 119, 50, 20, rank=2),
    ]
    return pd.DataFrame(rows)


class HelpersTest(unittest.TestCase):
    def test_is_current_cycle_name(self):
        self.assertTrue(d.is_current_cycle_name("Cycle 5 (Current)"))
        self.assertFalse(d.is_current_cycle_name(None))

    def test_previous_available_cycle_number(self):
        self.assertEqual(d.previous_available_cycle_number([1, 3, 4], 4), 3)
        self.assertIsNone(d.previous_available_cycle_number([4, 5], 4))


class LoadBoxDfTest(unittest.TestCase):
    def test_filters_predictions_and_derives_columns(self):
        conn = sqlite3.connect(":memory:")
        pd.DataFrame([
            {"coin_id": "b", "cycle_number": 1, "box_index": 1, "phase": "BULL", "coin_rank": None, "is_prediction": 0},
            {"coin_id": "b", "cycle_number": 1, "box_index": 0, "phase": "BEAR", "coin_rank": 3, "is_prediction": 0},
            {"coin_id": "b", "cycle_number": 1, "box_index": 2, "phase": "BULL", "coin_rank": 3, "is_prediction": 1},
        ]).to_sql("coin_analysis_results", conn, index=False)
        df = d.load_box_df(conn)
        self.assertEqual(list(df["box_index"]), [0, 1])
        self.assertEqual(list(df["is_bull"]), [0, 1])
        self.assertEqual(list(df["coin_rank"]), [3, 999])
        conn.close()


class StatsTest(unittest.TestCase):
    def test_cycle_coin_phase_and_btc_stats(self):
        cycle, coin, phase, btc = d.build_cycle_and_coin_stats(_df())
        c = cycle[("bitcoin", 1)]
        self.assertEqual((c["start_x"], c["end_x"], c["total_days"], c["low_x"]), (0, 399, 400, 150))
        self.assertEqual((c["num_bull"], c["num_bear"], c["min_lo"]), (1, 2, 10.0))
        self.assertEqual(cycle[("ethereum", 1)]["low_x"], 119)  # lo_day 없으면 end_x
        self.assertAlmostEqual(coin["bitcoin"]["avg_cycle_days"], (400 + 100) / 2)
        self.assertEqual(coin["bitcoin"]["min_lo"], 10.0)
        self.assertAlmostEqual(phase[("bitcoin", "BEAR")], 2.0)
        self.assertEqual(btc, {1: 200.0, 2: 400.0})


class TrainingPairsTest(unittest.TestCase):
    def test_pairs_only_consecutive_completed_boxes(self):
        pairs = d.build_training_pairs(_df())
        keys = list(zip(pairs["meta_coin_id"], pairs["meta_cycle"], pairs["meta_box_index"]))
        self.assertEqual(sorted(keys), [("bitcoin", 1, 0), ("bitcoin", 1, 1), ("ethereum", 1, 0)])

    def test_targets_come_from_next_box(self):
        pairs = d.build_training_pairs(_df()).set_index(["meta_coin_id", "meta_box_index"])
        row = pairs.loc[("bitcoin", 1)]
        self.assertAlmostEqual(row[TARGET_HI], 0.6)
        self.assertAlmostEqual(row[TARGET_LO], -0.9)
        self.assertAlmostEqual(row[TARGET_DUR], 1.5)
        self.assertEqual(row[TARGET_PHASE], 1)

    def test_relative_features(self):
        row = d.build_training_pairs(_df()).set_index(["meta_coin_id", "meta_box_index"]).loc[("bitcoin", 0)]
        self.assertAlmostEqual(row["hi_rel_to_cycle_lo"], math.log(100 / 10))
        self.assertAlmostEqual(row["lo_rel_to_cycle_lo"], math.log(50 / 10))
        self.assertAlmostEqual(row["cycle_progress_ratio"], 99 / 250)
        self.assertAlmostEqual(row["cycle_low_pos_ratio"], 150 / 400)
        self.assertAlmostEqual(row["log_cycle_number"], math.log(2))
        self.assertEqual(row["btc_prev_peak_ratio"], 0.0)  # 이전 사이클 없음


class BottomPeakDatasetTest(unittest.TestCase):
    def test_bottom_dataset_skips_current_cycle(self):
        out = d.build_bottom_dataset(_df()).set_index("coin_id")
        self.assertEqual(sorted(out.index), ["bitcoin", "ethereum"])
        self.assertEqual(out.loc["bitcoin", "bottom_day"], 150)
        self.assertAlmostEqual(out.loc["bitcoin", "bottom_norm_lo"], math.log1p(10))
        self.assertEqual(out.loc["ethereum", "bottom_day"], 119)
        self.assertEqual(out.loc["bitcoin", "trend_label"], 1)  # 마지막 완료 박스 = BULL

    def test_peak_dataset_requires_bull_box(self):
        out = d.build_peak_dataset(_df())
        self.assertEqual(list(out["coin_id"]), ["bitcoin"])
        self.assertEqual(out.iloc[0]["peak_day"], 300)
        self.assertAlmostEqual(out.iloc[0]["peak_norm_hi"], math.log1p(200))

    def test_btc_prev_peak_ratio_uses_previous_cycle(self):
        df = _df()
        df.loc[df["cycle_number"] == 2, "cycle_name"] = "C"
        df.loc[df["cycle_number"] == 2, "is_completed"] = 1
        df = pd.concat([df, pd.DataFrame([_box("bitcoin", "BTC", 2, 2, "BULL", 100, 199, 300, 90, hi_day=150)])], ignore_index=True)
        bottom = d.build_bottom_dataset(df)
        peak = d.build_peak_dataset(df)
        pairs = d.build_training_pairs(df)
        b2 = bottom[(bottom["coin_id"] == "bitcoin")].iloc[-1]
        self.assertAlmostEqual(b2["btc_prev_peak_ratio"], 300 / 200)
        self.assertAlmostEqual(peak.iloc[-1]["btc_prev_peak_ratio"], 300 / 200)
        p = pairs[(pairs["meta_cycle"] == 2) & (pairs["meta_box_index"] == 0)].iloc[0]
        self.assertAlmostEqual(p["btc_prev_peak_ratio"], 400 / 200)

    def test_cycles_without_completed_boxes_are_skipped(self):
        df = _df()
        df.loc[df["coin_id"] == "ethereum", "is_completed"] = 0
        self.assertNotIn("ethereum", set(d.build_bottom_dataset(df)["coin_id"]))
        self.assertNotIn("ethereum", set(d.build_peak_dataset(df).get("coin_id", [])))


if __name__ == "__main__":
    unittest.main()
