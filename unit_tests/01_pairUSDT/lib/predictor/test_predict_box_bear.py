"""lib.predictor.predict_box_bear 단위 테스트 (#8)."""
import math
import unittest
from unittest import mock

import numpy as np
import pandas as pd

from lib.common.config import (
    BEAR_CHAIN_HI_DECAY_MIN, BEAR_CHAIN_MAX_RANGE_INIT, BOX_FEATURE_WEIGHTS,
    FEATURE_COLS_BEAR, FEATURE_COLS_BTC_REG, MAX_PRED_HI, MAX_PRED_LO, MIN_BEAR_DURATION,
    TARGET_DUR, TARGET_HI, TARGET_LO,
)
from lib.predictor import predict_box_bear as pb

R_BOX, R_START, R_END, R_HI, R_LO, R_RANGE = 5, 8, 9, 10, 11, 15


class _Model:
    def __init__(self, v):
        self.v = v

    def predict(self, X):
        return np.array([self.v])


def _last(**kw):
    base = {"symbol": "ADA", "coin_rank": 9, "cycle_name": "C4", "phase": "BEAR",
            "hi": 80.0, "lo": 40.0, "hi_day": 100, "lo_day": 90, "end_x": 120}
    base.update(kw)
    return pd.Series(base)


class ScenarioAndPredictTest(unittest.TestCase):
    def test_scenario_too_short_returns_none(self):
        self.assertEqual(pb.build_bear_scenario("ada", _last(), 4, 1, 100, 80.0, 30.0, 100 + MIN_BEAR_DURATION - 2), (None, None, None, None))

    def test_scenario_missing_bottom_returns_none(self):
        self.assertEqual(pb.build_bear_scenario("ada", _last(), 4, 1, 100, 80.0, None, None), (None, None, None, None))

    def test_predict_bear_box_inverts_targets_and_min_duration(self):
        models = {TARGET_HI: _Model(math.log1p(5)), TARGET_LO: _Model(-math.log1p(20)), TARGET_DUR: _Model(0)}
        _, _, hi, lo, dur = pb.predict_bear_box(models, {"a": 1}, 1000, ["a"])
        self.assertAlmostEqual(hi, 5)
        self.assertAlmostEqual(lo, -20)
        self.assertEqual(dur, MIN_BEAR_DURATION)


class ClampBearBoxTest(unittest.TestCase):
    def test_swaps_inverted_and_applies_hi_decay(self):
        hi, lo = pb.clamp_bear_box(30, 50, 200, 300, None, 100.0, 40.0, chain_i=1)
        self.assertLessEqual(hi, 100.0 * BEAR_CHAIN_HI_DECAY_MIN)
        self.assertLessEqual(lo, hi)

    def test_first_box_range_at_least_25pct(self):
        hi, lo = pb.clamp_bear_box(90, 85, 200, 300, None, 100.0, 80.0, chain_i=0)
        self.assertLessEqual(lo, hi / 1.25 + 1e-9)

    def test_range_capped_by_max_range(self):
        hi, lo = pb.clamp_bear_box(90, 10, 200, 300, None, 100.0, 5.0, chain_i=2)
        max_range = BEAR_CHAIN_MAX_RANGE_INIT * 0.96 ** 2
        self.assertLessEqual((hi - lo) / lo * 100, max_range + 1e-6)

    def test_target_lo_max_overrides_low(self):
        hi, lo = pb.clamp_bear_box(90, 60, 200, 300, 30.0, 100.0, 50.0, chain_i=0, target_lo_max=70.0)
        self.assertEqual(lo, 70.0)
        self.assertGreaterEqual(hi, 70.0)
        self.assertLessEqual((hi - lo) / lo * 100, BEAR_CHAIN_MAX_RANGE_INIT + 1e-6)

    def test_target_lo_above_hi_rebuilds_hi(self):
        hi, lo = pb.clamp_bear_box(60, 50, 200, 300, 30.0, 70.0, 50.0, chain_i=1, target_lo_max=120.0)
        self.assertEqual(lo, 120.0)
        self.assertGreater(hi, lo)

    def test_box_ending_at_bottom_uses_bottom_low(self):
        hi, lo = pb.clamp_bear_box(90, 60, 300, 300, 20.0, 100.0, 50.0, chain_i=1)
        self.assertEqual(lo, 20.0)
        self.assertLessEqual((hi - lo) / lo * 100, BEAR_CHAIN_MAX_RANGE_INIT * 0.96 + 1e-6)

    def test_bottom_low_above_hi_raises_hi(self):
        hi, lo = pb.clamp_bear_box(50, 40, 300, 300, 140.0, 60.0, 40.0, chain_i=3)
        self.assertEqual((hi, lo), (140.0, 140.0))


class FeatureAndDaysTest(unittest.TestCase):
    def test_update_bear_feat_after_box(self):
        feat = {"_cycle_min_lo": 10.0, "norm_hi_change_pct": 0.0}
        pb.update_bear_feat_after_box(feat, 100, 40.0, 20.0, 30, 10.0, -5.0, 100.0, -50.0)
        self.assertAlmostEqual(feat["hi_rel_to_cycle_lo"], math.log(4.0))
        self.assertAlmostEqual(feat["lo_rel_to_cycle_lo"], math.log(2.0))
        self.assertAlmostEqual(feat["norm_duration"], math.log1p(30))
        self.assertAlmostEqual(feat["norm_hi_change_pct"], math.log1p(10.0) * BOX_FEATURE_WEIGHTS["norm_hi_change_pct"])

    def test_update_bear_feat_handles_missing_cycle_low(self):
        feat = {}
        pb.update_bear_feat_after_box(feat, 100, 0.0, 0.0, -1, 0, 0, 0, 0)
        self.assertEqual((feat["hi_rel_to_cycle_lo"], feat["lo_rel_to_cycle_lo"], feat["norm_duration"]), (0.0, 0.0, 0.0))

    def test_lo_hi_days(self):
        self.assertEqual(pb._compute_bear_chain_lo_hi_days(100, 139, 40, 99), (100, 110))
        self.assertEqual(pb._compute_bear_chain_lo_hi_days(100, 101, 2, 99), (100, 101))

    def test_db_row_layout(self):
        row = pb._make_bear_box_db_row("ada", _last(), 4, 2, 10, 20, 50.0, 40.0, 15, 10, 11, 25.0, -5.0, -20.0, -60.0)
        self.assertEqual(row[:8], ("ada", "ADA", 9, 4, "C4", 2, "BEAR", "PRED_BEAR_CHAIN"))
        self.assertEqual(len(row), 30)


class HeuristicChainTest(unittest.TestCase):
    def _run(self, **kw):
        args = dict(coin_id="ada", last=_last(), max_cyc=4, next_box_idx=3, bottom_day=200, bottom_lo=20.0,
                    cur_day=120, cur_val=40.0, box_start_x=121, active_box_hi=None, active_box_lo=None)
        args.update(kw)
        return pb._build_bear_chain_heuristic(**args)

    def test_no_span_returns_empty(self):
        self.assertEqual(self._run(box_start_x=200), ([], []))

    def test_boxes_tile_to_bottom_and_end_at_bottom_low(self):
        rows, path = self._run()
        self.assertEqual(rows[0][R_START], 121)
        self.assertEqual(rows[-1][R_END], 200)
        for a, b in zip(rows, rows[1:]):
            self.assertEqual(b[R_START], a[R_END] + 1)
        self.assertEqual([r[R_BOX] for r in rows], list(range(3, 3 + len(rows))))
        self.assertAlmostEqual(rows[0][R_LO], 40.0)
        self.assertAlmostEqual(rows[-1][R_LO], 20.0)
        self.assertTrue(path)
        self.assertTrue(all(r[R_HI] >= r[R_LO] * 1.05 - 1e-9 for r in rows))

    def test_reference_ranges_and_declines(self):
        rows, _ = self._run(max_bear_chain=3, ref_bear_ranges=[10.0, 10.0, 10.0], ref_bear_declines=[-50.0])
        self.assertEqual(len(rows), 3)
        self.assertAlmostEqual(rows[0][R_HI], 40.0 * 1.10)
        self.assertAlmostEqual(rows[1][R_LO], 40.0 * 1.10 * 0.5)

    def test_today_limits_box_count_and_extends_first_box(self):
        rows, _ = self._run(today_day=190)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0][R_END], 200)

    def test_active_box_low_used_as_start(self):
        rows, _ = self._run(active_box_lo=30.0, active_box_hi=60.0, last=_last(symbol="BTC"))
        self.assertAlmostEqual(rows[0][R_LO], 30.0)


class BuildBearChainTest(unittest.TestCase):
    def test_falls_back_to_heuristic_without_models(self):
        with mock.patch.object(pb, "_build_bear_chain_heuristic", return_value=(["r"], ["p"])) as h:
            out = pb.build_bear_chain("ada", _last(), 4, 3, 200, None, 120, 40.0, {}, 1000, {}, "ALT")
        self.assertEqual(out, (["r"], ["p"]))
        self.assertEqual(h.call_args.args[5], 20.0)  # bottom_lo 기본값
        self.assertEqual(h.call_args.kwargs["box_start_x"], 121)

    def test_uses_group_models_and_btc_feature_cols(self):
        models = {"BTC_BEAR": {TARGET_HI: object()}}
        rows = [tuple([0] * 15 + [30.0]), tuple([0] * 15 + [20.0])]
        with mock.patch("lib.predictor.predict_box_bear_chain.run_bear_chain", return_value=(rows, [])) as run:
            out = pb.build_bear_chain("btc", _last(), 4, 3, 200, 25.0, 120, 40.0, {"f": 1}, 1000, models, "BTC",
                                      box_start_x=130, active_box_lo=35.0)
        self.assertEqual(out, (rows, []))
        kw = run.call_args.kwargs
        self.assertEqual(kw["reg_feat_cols"], FEATURE_COLS_BTC_REG)
        self.assertEqual((kw["override_start_x"], kw["override_start_x_value"], kw["start_lo"]), (130, 40.0, 35.0))

    def test_alt_models_fallback_key_and_bear_cols(self):
        models = {"ALT_BEAR": {TARGET_HI: object()}}
        with mock.patch("lib.predictor.predict_box_bear_chain.run_bear_chain", return_value=([], [])) as run:
            pb.build_bear_chain("ada", _last(lo=None, hi=None), 4, 3, 200, None, 120, 40.0, {}, 1000, models, "MID")
        kw = run.call_args.kwargs
        self.assertEqual(kw["reg_feat_cols"], FEATURE_COLS_BEAR)
        self.assertIsNone(kw["override_start_x"])
        self.assertEqual(run.call_args.args[7:9], (100.0, 50.0))  # prev_box hi/lo 기본값


if __name__ == "__main__":
    unittest.main()
