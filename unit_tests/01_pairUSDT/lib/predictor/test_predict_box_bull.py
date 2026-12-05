"""lib.predictor.predict_box_bull 단위 테스트 (#8)."""
import io
import math
import unittest
from contextlib import redirect_stdout

import numpy as np
import pandas as pd

from lib.common.config import MAX_PRED_HI, MAX_PRED_LO, MIN_BULL_DURATION, TARGET_DUR, TARGET_HI, TARGET_LO
from lib.predictor import predict_box_bull as pb

# row 튜플 인덱스
R_BOX, R_PHASE, R_START, R_END, R_HI, R_LO, R_HI_DAY, R_LO_DAY, R_DUR = 5, 6, 8, 9, 10, 11, 12, 13, 14


class _Model:
    def __init__(self, value):
        self.value = value
        self.seen = None

    def predict(self, X):
        self.seen = X
        return np.array([self.value])


def _last(**kw):
    base = {"symbol": "ADA", "coin_rank": 9, "cycle_name": "C4", "phase": "BEAR",
            "hi": 80.0, "lo": 40.0, "hi_day": 100, "lo_day": 90, "end_x": 120}
    base.update(kw)
    return pd.Series(base)


class PredictBullBoxTest(unittest.TestCase):
    def test_inverts_log_targets_and_enforces_min_duration(self):
        models = {TARGET_HI: _Model(math.log1p(30)), TARGET_LO: _Model(-math.log1p(10)), TARGET_DUR: _Model(math.log1p(3))}
        hi_raw, lo_raw, hi_pct, lo_pct, dur = pb.predict_bull_box(models, {"a": 1, "b": 2}, 1000, ["a"])
        self.assertAlmostEqual(hi_pct, 30)
        self.assertAlmostEqual(lo_pct, -10)
        self.assertEqual(dur, MIN_BULL_DURATION)
        self.assertEqual(list(models[TARGET_HI].seen.columns), ["a"])

    def test_long_duration_kept(self):
        models = {TARGET_HI: _Model(0), TARGET_LO: _Model(0), TARGET_DUR: _Model(math.log1p(60))}
        self.assertEqual(pb.predict_bull_box(models, {"a": 1}, 1000, ["a"])[4], 60)


class DayPointsTest(unittest.TestCase):
    def _days(self, rows):
        return [r[6] for r in rows]

    def test_first_box_starts_at_bottom_and_covers_each_day(self):
        rows = pb.build_bull_box_day_points("ada", _last(), 4, 11, 30, 60.0, 50.0, 15, 25, 10, 40.0, 0, next_box_hi=70.0)
        self.assertEqual(rows[0][6:], (10, 40.0))
        self.assertEqual(rows[0][4], 10)  # start_x = min(chain_day, b_start)
        self.assertEqual(self._days(rows), list(range(10, 31)))
        self.assertAlmostEqual(dict((r[6], r[7]) for r in rows)[15], 60.0)
        self.assertTrue(all(r[3] == "bull" and r[1] == "ADA" for r in rows))
        self.assertTrue(all(40.0 <= r[7] <= 70.0 for r in rows))

    def test_first_box_when_bottom_after_high_day(self):
        rows = pb.build_bull_box_day_points("ada", _last(), 4, 11, 20, 60.0, 50.0, 12, 16, 15, 40.0, 0)
        self.assertEqual(rows[1][6:], (12, 60.0))

    def test_later_box_starts_at_high_and_stays_in_range(self):
        rows = pb.build_bull_box_day_points("ada", _last(), 4, 31, 50, 80.0, 60.0, 35, 45, 30, 60.0, 1)
        self.assertEqual(rows[0][6:], (35, 80.0))
        self.assertEqual(self._days(rows), list(range(35, 51)))
        self.assertTrue(all(60.0 <= r[7] <= 80.0 for r in rows))

    def test_build_bull_path_rows_uses_quarter_points(self):
        rows = pb.build_bull_path_rows("ada", _last(), 4, 10, 40.0, 11, 30, 60.0, 50.0, 25)
        self.assertEqual(rows[0][6:], (10, 40.0))
        self.assertAlmostEqual(dict((r[6], r[7]) for r in rows)[11 + 20 // 4], 60.0)


class MakeRowTest(unittest.TestCase):
    def test_row_layout(self):
        row = pb._make_bull_row("ada", _last(), 4, 7, 11, 30, 60.0, 50.0, 15, 25, 20, 20.0, 50.0, -16.7, 100.0)
        self.assertEqual(len(row), 30)
        self.assertEqual(row[:7], ("ada", "ADA", 9, 4, "C4", 7, "BULL"))
        self.assertEqual(row[7], "PRED_BULL_CHAIN")
        self.assertAlmostEqual(row[19], math.log1p(60.0))
        self.assertEqual(row[26:], (0, 1, None, None))


class BuildBullScenarioTest(unittest.TestCase):
    def test_starts_from_bottom_when_current_before_bottom(self):
        row, path, meta = pb.build_bull_scenario("ada", _last(), 4, 5, 200, 40.0, 20.0, 60.0, 50.0, 40, bottom_day=150, bottom_lo=35.0)
        self.assertEqual((meta["cur_day"], meta["cur_val"]), (150, 35.0))
        self.assertEqual((meta["bull_start"], meta["bull_end"]), (200, 239))
        self.assertAlmostEqual(meta["range_bull"], 20.0)
        self.assertEqual((row[R_HI_DAY], row[R_LO_DAY]), (210, 230))
        self.assertEqual(path[0][6:], (150, 35.0))

    def test_current_after_bottom_starts_from_last_low(self):
        last = _last(phase="BULL", lo_day=180)
        _, _, meta = pb.build_bull_scenario("ada", last, 4, 5, 200, 40.0, 20.0, 60.0, 50.0, 40, bottom_day=150, bottom_lo=35.0)
        self.assertEqual((meta["cur_day"], meta["cur_val"]), (180, 40.0))

    def test_without_bottom_uses_predicted_low_day(self):
        _, _, meta = pb.build_bull_scenario("ada", _last(), 4, 5, 200, 40.0, 0.0, 60.0, 50.0, 40)
        self.assertEqual((meta["cur_day"], meta["cur_val"]), (230, 50.0))

    def test_without_bottom_current_after_low_day(self):
        last = _last(phase="BULL", lo_day=None, end_x=300)
        _, _, meta = pb.build_bull_scenario("ada", last, 4, 5, 200, 40.0, 0.0, 60.0, 50.0, 40)
        self.assertEqual((meta["cur_day"], meta["cur_val"]), (300, 40.0))

    def test_zero_cycle_low_and_zero_predicted_low(self):
        row, _, meta = pb.build_bull_scenario("ada", _last(), 4, 5, 200, 40.0, 0.0, 60.0, 0.0, 40)
        self.assertEqual((row[18], meta["range_bull"]), (0.0, 0.0))


class BuildBullChainTest(unittest.TestCase):
    def _chain(self, **kw):
        args = dict(coin_id="ada", last=_last(), max_cyc=4, next_box_idx_after_bear=3, bottom_day=100, bottom_lo=40.0,
                    peak_day_pred=200, peak_hi=150.0, pred_hi_bull=0, pred_lo_bull=0, pred_dur_bull=30, ref_lo=40.0, cycle_lo=40.0)
        args.update(kw)
        return pb.build_bull_chain(**args)

    def test_peak_before_start_returns_empty(self):
        self.assertEqual(self._chain(peak_day_pred=101), ([], []))

    def test_boxes_tile_bottom_to_peak_and_last_hi_is_peak(self):
        rows, path = self._chain()
        self.assertEqual(len(rows), 4)  # ceil(100/30)=4 ≤ MAX
        self.assertEqual(rows[0][R_START], 101)
        self.assertEqual(rows[-1][R_END], 200)
        for a, b in zip(rows, rows[1:]):
            self.assertEqual(b[R_START], a[R_END] + 1)
        self.assertEqual([r[R_BOX] for r in rows], [3, 4, 5, 6])
        self.assertAlmostEqual(rows[-1][R_HI], 150.0)
        self.assertAlmostEqual(rows[0][R_LO], 40.0)
        self.assertEqual(path[0][6:], (100, 40.0))

    def test_default_range_and_pullback(self):
        rows, _ = self._chain()
        self.assertAlmostEqual(rows[0][R_HI], 40.0 * 1.42)
        self.assertAlmostEqual(rows[1][R_LO], 40.0 * 1.42 * 0.85)

    def test_reference_ranges_and_pullbacks_and_caps(self):
        rows, _ = self._chain(ref_bull_ranges=[1.0, 100.0], ref_bull_pullbacks=[-50.0], max_bull_chain=2, peak_hi=10_000.0)
        self.assertEqual(len(rows), 2)
        self.assertAlmostEqual(rows[0][R_HI], 40.0 * 1.05)  # 최소 5% 상승 보장
        self.assertAlmostEqual(rows[1][R_LO], 40.0 * 1.05 * 0.5)
        self.assertAlmostEqual(rows[1][R_HI], MAX_PRED_HI)

    def test_bottom_lo_clamped_and_verbose_print_for_majors(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            rows, _ = self._chain(last=_last(symbol="BTC"), bottom_lo=1_000.0, max_bull_chain=2)
        self.assertAlmostEqual(rows[0][R_LO], MAX_PRED_LO)
        self.assertIn("PRED_BULL_CHAIN", buf.getvalue())


if __name__ == "__main__":
    unittest.main()
