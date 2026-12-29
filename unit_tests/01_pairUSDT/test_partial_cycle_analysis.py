"""부분 사이클(BTC 고점일 이후 시작)이 021 가격, 031 박스 지표, 032 학습 입력을 왜곡하지 않는지 확인."""
import sqlite3
import sys
import unittest
from pathlib import Path
from unittest import mock

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from script_loader import load_script_module  # noqa: E402

from lib.common.config import PARTIAL_CYCLE_LABEL  # noqa: E402
from lib.predictor import data as d  # noqa: E402

cycles = load_script_module("021_altCycleAnalysisUsdt.py")
boxes = load_script_module("031_box_analyzer_to_supabase.py")
predict = load_script_module("032_train_and_predict_box.py")
PARTIAL = f"Cycle 2021 · {PARTIAL_CYCLE_LABEL}"
CURRENT_PARTIAL = f"Current Cycle (2025) · {PARTIAL_CYCLE_LABEL}"


def box(cycle=5, idx=0, start=1248, end=1299, lo_day=1300, name=CURRENT_PARTIAL, coin="ondo", **kw):
    row = dict(coin_id=coin, symbol=coin.upper(), coin_rank=9, cycle_number=cycle, cycle_name=name, box_index=idx,
               phase="BEAR", result="DOWN", start_x=start, end_x=end, hi=100.0, lo=50.0, hi_day=end, lo_day=lo_day,
               duration=end - start + 1, range_pct=100.0, is_completed=1, is_prediction=0, is_bull=0,
               norm_range_pct=.1, norm_hi_change_pct=.1, norm_lo_change_pct=.1, norm_gain_pct=.1, norm_duration=.1)
    return {**row, **kw}


class PartialLabelTest(unittest.TestCase):
    def test_label_detection(self):
        self.assertTrue(d.is_partial_cycle_name(PARTIAL))
        self.assertFalse(d.is_partial_cycle_name("Cycle 2021"))
        self.assertFalse(d.is_partial_cycle_name(None))


class BadWickTest(unittest.TestCase):
    """원본 고가·저가 오류는 새로 표시하는 부분 사이클에서만 종가로 바꾼다."""

    def window(self, first_day):
        day = 86_400_000
        df = pd.DataFrame([
            dict(timestamp=first_day * day, close=10.0, high=12.0, low=9.0),
            dict(timestamp=(first_day + 1) * day, close=10.0, high=8.7e10, low=1e-7),
            dict(timestamp=(first_day + 2) * day, close=10.0, high=50.0, low=2.0),
        ])
        template = dict(cycle_number=2, cycle_name="Cycle 2013", peak_ts=0, next_peak_ts=None)
        return cycles._cycle_window(df, template, allow_partial=True)[0]

    def test_impossible_wicks_become_the_close(self):
        window = self.window(5)
        self.assertEqual(window["high"].tolist(), [12.0, 10.0, 50.0])
        self.assertEqual(window["low"].tolist(), [9.0, 10.0, 2.0])

    def test_complete_cycles_keep_the_stored_prices(self):
        window = self.window(0)
        self.assertEqual(window["high"].tolist(), [12.0, 8.7e10, 50.0])
        self.assertEqual(window["low"].tolist(), [9.0, 1e-7, 2.0])


class HydrateTest(unittest.TestCase):
    def load(self, *rows):
        conn = sqlite3.connect(":memory:")
        self.addCleanup(conn.close)
        predict.setup_stage_db_for_supabase(conn)
        with mock.patch.object(predict, "fetch_all_supabase", return_value=list(rows)):
            predict.hydrate_stage_db_from_supabase(conn)
        return conn.execute("SELECT cycle_name FROM coin_analysis_results ORDER BY cycle_number").fetchall()

    def test_past_partial_cycles_are_not_used(self):
        self.assertEqual(self.load(box(cycle=4, name=PARTIAL), box(cycle=5, name="Current Cycle (2025)")),
                         [("Current Cycle (2025)",)])

    def test_current_partial_cycle_is_not_predicted(self):
        self.assertEqual(self.load(box(), box(coin="btc", name="Current Cycle (2025)")), [("Current Cycle (2025)",)])

    def test_complete_cycles_are_kept(self):
        self.assertEqual(self.load(box(cycle=3, name="Cycle 2017"), box(cycle=4, name="Cycle 2021")),
                         [("Cycle 2017",), ("Cycle 2021",)])

    def test_only_past_partial_cycles_leaves_an_empty_table(self):
        self.assertEqual(self.load(box(cycle=4, name=PARTIAL)), [])


class BoxAnalyzerTest(unittest.TestCase):
    def analyze(self, first_day, next_day):
        def cycle(name, peak, start):
            return dict(cycle_name=name, peak_price=peak,
                        data=[dict(x=start + i, close=100, high=100, low=100) for i in range(30)])

        def zone(phase, start, lo_day, hi_day):
            return dict(phase=phase, result="UP", start_x=start, end_x=start + 9, hi=150.0, lo=50.0,
                        lo_day=lo_day, hi_day=hi_day, duration=10, range_pct=200.0, cycle_min_idx=10)

        cycles = {4: cycle("Cycle 2021", 100.0, first_day), 5: cycle("Current Cycle (2025)", 40.0, next_day)}
        past = [zone("BEAR", first_day + 5, first_day + 5, first_day + 9),
                zone("BULL", first_day + 15, first_day + 20, first_day + 16)]
        with mock.patch.object(boxes, "load_all_coins_and_cycles", return_value=([("alt", "ALT", "Alt", 2)], {"alt": cycles})), \
             mock.patch.object(boxes, "detect_box_zones", side_effect=[past, []]), \
             mock.patch.object(boxes, "finalize_hi_lo_days", side_effect=lambda z, _: z), \
             mock.patch.object(boxes, "sync_results_to_supabase") as sync:
            boxes.main()
        return sync.call_args.args[0]

    def test_partial_next_cycle_does_not_overwrite_the_last_high(self):
        self.assertEqual(self.analyze(0, 60)[1]["hi"], 150.0)

    def test_complete_next_cycle_still_corrects_the_last_high(self):
        self.assertAlmostEqual(self.analyze(0, 0)[1]["hi"], 40.0)

    def test_first_decline_starts_on_the_first_trading_day(self):
        first, second = self.analyze(800, 0)
        self.assertEqual(first["decline_days"], 5)
        self.assertAlmostEqual(first["decline_intensity"], 5 / 4)
        self.assertEqual(second["decline_days"], 820 - 809)

    def test_complete_cycle_decline_is_unchanged(self):
        self.assertEqual(self.analyze(0, 0)[0]["decline_days"], 5)


if __name__ == "__main__":
    unittest.main()
