"""Boxes, daily points and model values of the forecast, worked out by hand.

Between two prices the curve follows t*t*(3-2t) plus a wave sin(2.5*pi*t): 1 at t=0.2, -sqrt(0.5) at t=0.5, 1 at t=1.
"""

import unittest
import math
import sqlite3

import numpy as np
import pandas as pd
import pytest

from lib.common.config import BOX_FEATURE_WEIGHTS, FEATURE_COLS, TARGET_DUR, TARGET_HI, TARGET_LO, TARGET_PHASE
from lib.predictor.predict_box_bear import _compute_bear_chain_lo_hi_days, build_bear_box_day_points, build_bear_chain, build_bear_scenario
from lib.predictor.predict_box_bear_chain import run_bear_chain
from lib.predictor.predict_box_bull import build_bull_box_day_points, build_bull_chain, build_bull_scenario
from lib.predictor.predict_cycle_box_count import predict_cycle_box_counts
from lib.predictor.predict_features import build_feature_vector
from lib.predictor.predict_model import find_most_similar_pattern, get_model_predictions

LAST = {"symbol": "X", "coin_rank": 1, "cycle_name": "Current", "phase": "BEAR", "hi": 60.0, "lo": 50.0,
        "hi_day": 90, "lo_day": 80, "end_x": 99}
HALF = -math.sqrt(0.5)


def boxes(rows):
    """(index, start, end, high, low)"""
    return [(r[5], r[8], r[9], pytest.approx(r[10]), pytest.approx(r[11])) for r in rows]


def points(rows):
    return {r[6]: r[7] for r in rows}


def bull_points(chain=(91, 40), index=0, next_hi=160):
    return build_bull_box_day_points(1, LAST, 5, 101, 141, 120, 80, 111, 131, *chain, index, next_box_hi=next_hi)


# --- Bear chain ---
def bear_chain(**extra):
    args = dict(coin_id=1, last=LAST, max_cyc=5, next_box_idx=4, bear_chain_day=99, bear_chain_val=50, bear_feat={}, prev_box_hi=60, prev_box_lo=50,
                bottom_day=143, bottom_lo=20, group_models={}, avg_cycle_days=365, override_start_x=100, override_start_x_value=50)
    return run_bear_chain(**{**args, **extra})


def heuristic(**extra):
    args = dict(coin_id=1, last=LAST, max_cyc=5, next_box_idx=4, bottom_day=157, bottom_lo=20, cur_day=99, cur_val=50, feat={}, avg_cycle_days=365,
                models={}, group_key="ALT", box_start_x=100)
    return build_bear_chain(**{**args, **extra})[0]


# --- Bull chain ---
def bull_chain(peak_day=220, **extra):
    return build_bull_chain(1, LAST, 5, 7, 100, 20, peak_day, 250, 0, 0, 40, 50, 10, **extra)


# --- Model values ---
class Model:
    def __init__(self, value, names=None):
        self.value = value
        if names:
            self.get_booster = lambda: type("Booster", (), {"feature_names": names})()

    def predict(self, x):
        self.columns = list(x.columns)
        return np.array([self.value])

    def predict_proba(self, x):
        return np.array([[0.3, 0.7]])


def predicted(hi, lo, dur=math.log1p(30), last=None, names=None):
    models = {TARGET_HI: Model(hi, names), TARGET_LO: Model(lo), TARGET_DUR: Model(dur), TARGET_PHASE: Model(0)}
    out = get_model_predictions(models, pd.DataFrame([{c: 0.0 for c in FEATURE_COLS}]), pd.Series({**LAST, **(last or {})}), "ALT_BULL")
    return [pytest.approx(v) for v in out[3:]], models[TARGET_HI].columns


def features(last=None, cstat=None, cinfo=None, counts=None, max_cyc=5, btc=None):
    base = {"phase": "BULL", "box_index": 2, "end_x": 73, "hi": 80.0, "lo": 60.0, "symbol": "BTC", "coin_rank": 1,
            **{f"norm_{n}": 1.0 for n in ("range_pct", "hi_change_pct", "lo_change_pct", "gain_pct", "duration")}, **(last or {})}
    out, days = build_feature_vector(pd.Series(base, dtype=object), 1, max_cyc, {(1, max_cyc): {"total_days": 200, "low_x": 50, "min_lo": 40.0, **(cstat or {})}},
                                     {1: {"avg_cycle_days": 365, "mean_lo": 50.0, "min_lo": 48.0} if cinfo is None else cinfo},
                                     {(1, "BULL"): 4, (1, "BEAR"): 6} if counts is None else counts, btc)
    return {k: pytest.approx(v / BOX_FEATURE_WEIGHTS.get(k, 1)) for k, v in out.items()}, days


# --- Number of boxes ---
def counts(target, coin_id=1, **cycles):
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE coin_analysis_results (coin_id, symbol, cycle_number, cycle_name, phase, is_completed)")
    for name, (bears, bulls) in cycles.items():
        number = int(name[1:])
        conn.executemany("INSERT INTO coin_analysis_results VALUES (1, 'BTC', ?, 'Cycle', ?, 1)", [(number, "BEAR")] * bears + [(number, "bull")] * bulls)
    conn.execute("INSERT INTO coin_analysis_results VALUES (1, 'BTC', 9, 'Current', 'BEAR', 1)")
    out = predict_cycle_box_counts(conn, target, coin_id)
    conn.close()
    return out and (out.bear_count, out.bull_count, out.total_count, out.guard_applied)


class ForecastBoxesTest(unittest.TestCase):
    # --- Daily points ---
    def test_a_bear_box_rises_from_its_low_and_falls_to_the_next_low(self):
        p = points(build_bear_box_day_points(1, LAST, 5, 10, 30, 80, 60, 10, 20, 9, 60, 0, next_box_lo=40))
        assert sorted(p) == list(range(9, 31))
        assert [p[d] for d in (9, 10, 20)] == [60, 60, 80]
        assert [p[d] for d in (12, 15)] == pytest.approx([60 + 2.08 + 20 * 0.07, 70 + 20 * 0.07 * HALF])
        assert [p[d] for d in (22, 25, 30)] == pytest.approx([80 - 4.16 + 0.06, 60 + 0.06 * HALF, 40.06])

    def test_the_last_bear_box_reaches_the_bottom_and_a_later_box_has_no_joint(self):
        p = points(build_bear_box_day_points(1, LAST, 5, 10, 25, 80, 60, 10, 20, 9, 60, 1, bottom_day=30, bottom_lo=40))
        assert (min(p), max(p), p[30]) == (10, 30, pytest.approx(40.06))
        alone = points(build_bear_box_day_points(1, LAST, 5, 10, 30, 80, 60, 10, 20, None, None, 0))
        assert (max(alone), alone[30]) == (30, pytest.approx(60.03))

    def test_a_bear_box_joins_a_nearly_equal_previous_price(self):
        for previous, low in [(60.05, 60.05), (59.95, 59.95), (60.07, 60), (30, 60)]:
            with self.subTest(previous=previous, low=low):
                p = points(build_bear_box_day_points(1, LAST, 5, 10, 30, 80, 60, 10, 20, 9, previous, 0, next_box_lo=40))
                assert (p[9], p[10]) == (previous, low)

    def test_a_bear_box_without_a_real_rebound_stays_flat(self):
        p = points(build_bear_box_day_points(1, LAST, 5, 10, 30, 80.004, 80, 10, 20, 9, 80, 0, next_box_lo=40))
        assert {p[d] for d in range(10, 21)} == {80}

    def test_the_bear_high_comes_after_a_quarter_of_the_box(self):
        for start, end, expected in [(10, 30, (10, 15)), (10, 13, (10, 12)), (10, 12, (10, 11)), (10, 11, (10, 11)), (10, 10, (10, 10))]:
            with self.subTest(start=start, end=end, expected=expected):
                assert _compute_bear_chain_lo_hi_days(start, end, end - start + 1, None) == expected

    def test_a_bull_box_rises_dips_and_rises_to_the_next_high(self):
        p = points(bull_points())
        assert sorted(p) == list(range(91, 142))
        assert [p[d] for d in (91, 111, 141)] == [40, 120, 160]
        assert [p[d] for d in (95, 101)] == pytest.approx([40 + 8.32 + 0.12, 80 + 0.12 * HALF])
        assert [p[d] for d in (115, 121, 131)] == pytest.approx([120 - 4.16 + 0.06, 100 + 0.06 * HALF, 80.06])
        assert [p[d] for d in (133, 136)] == pytest.approx([80 + 8.32 + 0.12, 120 + 0.12 * HALF])
        assert points(bull_points(next_hi=None))[141] == 120

    def test_a_bull_box_starts_at_its_high_unless_it_is_the_first(self):
        assert min(points(bull_points(index=1))) == 111
        late = bull_points(chain=(111, 40))
        assert [(r[6], r[7]) for r in late[:2]] == [(111, 40), (111, 120)]

    def test_bear_boxes_share_the_days_and_follow_the_previous_cycle(self):
        rows, path = bear_chain(ref_bear_ranges=[40, 20], ref_bear_declines=[-50])
        assert boxes(rows) == [(4, 100, 113, 70, 50), (5, 114, 128, 42, 35), (6, 129, 143, 20 * 1.294912, 20)]
        assert [r[14] for r in rows] == [14, 15, 15]
        assert [r[15] for r in rows] == pytest.approx([40, 20, 29.4912])
        assert [r[16] for r in rows] == pytest.approx([40, -16, -26.0050], abs=1e-3)  # Against the previous low.
        assert [r[17:19] for r in rows][:2] == [pytest.approx((-28.5714, -50), abs=1e-3), pytest.approx((-16.6667, -65), abs=1e-3)]
        p = points(path)
        assert sorted(p) == list(range(99, 144))
        # Each box ends near the low of the next one; the wave adds 0.15% of the distance.
        assert [p[d] for d in (113, 128, 143)] == pytest.approx([35 + 35 * 0.0015, 20 + 22 * 0.0015, 20 + 5.89824 * 0.0015])

    def test_without_references_each_rebound_is_a_little_smaller(self):
        rows, _ = bear_chain(bottom_day=157)
        assert boxes(rows) == [(4, 100, 113, 66, 50), (5, 114, 127, 65.36, 50), (6, 128, 142, 64.7456, 50), (7, 143, 157, 20 * 1.28311552, 20)]

    def test_bear_values_stay_inside_the_limits(self):
        rows, _ = bear_chain(override_start_x_value=400, ref_bear_ranges=[500, 1, 1], ref_bear_declines=[-10])
        assert boxes(rows)[:2] == [(4, 100, 113, 299.8, 150), (5, 114, 128, 157.5, 150)]
        assert bear_chain(bottom_lo=-5)[0][-1][11] == 0.01
        assert bear_chain(override_start_x_value=-5, ref_bear_declines=[-100])[0][1][11] == 0.01

    def test_the_bear_chain_start_and_minimum_length(self):
        start = lambda **extra: [(r[8], r[11]) for r in bear_chain(override_start_x=None, override_start_x_value=None, **extra)[0]][0]
        assert (start(), start(start_lo=45)) == ((100, 50), (100, 45.0))
        assert bear_chain(bottom_day=100) == ([], [])
        assert [r[8:10] for r in bear_chain(bottom_day=101)[0]] == [(100, 101)]
        assert len(bear_chain(bottom_day=400, max_bear_chain=2)[0]) == 2

    def test_the_first_bear_box_covers_the_days_already_seen(self):
        for today, expected in [
            (None, [(100, 113), (114, 128), (129, 143)]), (100, [(100, 113), (114, 128), (129, 143)]),
            (120, [(100, 121), (122, 143)]), (129, [(100, 129), (130, 143)]), (130, [(100, 143)]), (143, [(100, 143)]),
        ]:
            with self.subTest(today=today, expected=expected):
                rows, _ = bear_chain(today_day=today)
                assert [r[8:10] for r in rows] == expected

    def test_the_chain_without_a_model_uses_fourteen_day_boxes(self):
        assert boxes(heuristic()) == [(4, 100, 113, 66, 50), (5, 114, 127, 65.36, 50), (6, 128, 141, 64.7456, 50), (7, 142, 155, 64.155776, 50),
                                      (8, 156, 157, 20 * (1 + 0.32 * 0.96**4), 20)]
        rows = heuristic(ref_bear_ranges=[40, 20], ref_bear_declines=[-50])
        assert boxes(rows)[:3] == [(4, 100, 113, 70, 50), (5, 114, 127, 42, 35), (6, 128, 141, 42 / 1.3072 * 1.294912, 42 / 1.3072)]
        assert [r[16] for r in rows[:2]] == pytest.approx([40, -16])
        assert heuristic(bottom_day=100) == []

    def test_the_chain_without_a_model_covers_the_days_already_seen(self):
        for today, expected in [(120, [(100, 120), (121, 138), (139, 157)]), (118, [(100, 118), (119, 137), (138, 157)]), (144, [(100, 157)])]:
            with self.subTest(today=today, expected=expected):
                assert [r[8:10] for r in heuristic(today_day=today)] == expected

    def test_the_chain_without_a_model_starts_at_the_lower_of_the_last_and_active_low(self):
        low = lambda **extra: heuristic(**extra)[0][11]
        assert [low(), low(active_box_lo=45), low(active_box_lo=55), low(last={**LAST, "lo": None}, cur_val=48)] == [50, 45, 50, 48]

    def test_a_single_bear_box_takes_its_high_and_low_at_the_quarters(self):
        row, meta, *_ = build_bear_scenario(1, LAST, 5, 4, 100, 80.0, 40.0, 139)
        assert row[8:16] == (100, 139, 80.0, 40.0, 110, 130, 40, 100.0)
        assert (row[16:19], meta["dur_bear"]) == ((100.0, -50.0, -60.0), 40)
        assert build_bear_scenario(1, LAST, 5, 4, 100, 80.0, 40.0, 112)[0] is None
        assert build_bear_scenario(1, LAST, 5, 4, 100, 80.0, 40.0, 113)[0] is not None

    def test_bull_boxes_climb_from_the_bottom_to_the_peak(self):
        rows, path = bull_chain(ref_bull_ranges=[50, 100], ref_bull_pullbacks=[-10])
        assert boxes(rows) == [(7, 101, 140, 30, 20), (8, 141, 180, 54, 27), (9, 181, 220, 250, 45.9)]
        assert rows[1][12:19] == (151, 171, 40, pytest.approx(100), pytest.approx(8), pytest.approx(-50), pytest.approx(440))
        p = points(path)
        assert [p[d] for d in (100, 111, 140, 151, 180, 191, 220)] == pytest.approx([20, 30, 54, 54, 250, 250, 250])

    def test_bull_boxes_without_references_use_42_and_15_percent(self):
        assert boxes(bull_chain()[0])[:2] == [(7, 101, 140, 28.4, 20), (8, 141, 180, 24.14 * 1.42, 24.14)]

    def test_the_number_of_bull_boxes_follows_the_days(self):
        for peak_day, count in [(101, 0), (102, 2), (180, 2), (181, 3), (900, 5)]:
            with self.subTest(peak_day=peak_day, count=count):
                assert len(bull_chain(peak_day)[0]) == count

    def test_the_number_of_bull_boxes_can_be_limited(self):
        assert [r[8:10] for r in bull_chain(900, max_bull_chain=2)[0]] == [(101, 500), (501, 900)]

    def test_the_single_bull_box_starts_from_the_bottom_or_the_last_low(self):
        for bottom, last, start in [
            ((150, 30), {}, (150, 30)), ((90, 30), {}, (90, 30)), ((89, 30), {}, (80, 50.0)), ((150, None), {}, (131, 80)), ((None, 30), {}, (131, 80)),
            ((None, None), {"hi_day": 131}, (131, 80)), ((None, None), {"hi_day": 132}, (80, 50.0)), ((None, None), {"hi_day": 132, "lo_day": None}, (99, 50.0)),
            ((79, 30), {"phase": "BULL", "lo_day": None}, (99, 50.0)),
        ]:
            with self.subTest(bottom=bottom, last=last, start=start):
                row, path, meta = build_bull_scenario(1, {**LAST, **last}, 5, 4, 101, 50, 40, 120, 80, 40, bottom_day=bottom[0], bottom_lo=bottom[1])
                assert (meta["cur_day"], meta["cur_val"], path[0][6:]) == (*start, start)
                assert row[8:19] == (101, 140, 120, 80, 111, 131, 40, 50.0, 140.0, pytest.approx(-100 / 3), 200.0)

    def test_model_output_becomes_prices(self):
        assert predicted(math.log1p(60), -math.log1p(25))[0] == [0.3, 0.7, 80, 60, 30]
        assert predicted(-math.log1p(20), math.log1p(50))[0][2:4] == [60, 40]  # 40 and 40 * 1.5, put in order.
        assert predicted(math.log1p(60), -math.log1p(25), last={"lo": None})[0][2] == 80
        assert predicted(9, 9, dur=-1)[0][2:] == [299.8, 150, 1]

    def test_a_model_receives_the_columns_it_was_trained_on(self):
        names = FEATURE_COLS[3:1:-1]
        assert predicted(0, 0, names=names)[1] == names
        assert predicted(0, 0)[1] == FEATURE_COLS

    def test_the_most_similar_pattern_is_the_nearest_one(self):
        rows = [{**{c: float(v) for c in FEATURE_COLS}, "meta_symbol": s, "meta_cycle": v, "meta_box_index": 7} for s, v in (("A", 0), ("B", 5))]
        now = pd.DataFrame([{**{c: 5.0 for c in FEATURE_COLS}, FEATURE_COLS[0]: 8.0}])
        assert find_most_similar_pattern(pd.DataFrame(rows), now) == ("B", 5, 7, 0.25)

    def test_features_describe_the_box_within_its_cycle(self):
        f, days = features(btc={4: 160.0})
        expected = {"hi_rel_to_cycle_lo": math.log(2), "lo_rel_to_cycle_lo": math.log(1.5), "cycle_progress_ratio": 0.2, "cycle_low_pos_ratio": 0.25,
                    "rel_to_prev_cycle_low": 0.25, "rel_to_prev_support_mean": 0.2, "phase_box_index_ratio": 0.75, "phase_avg_box_count": 4,
                    "btc_prev_peak_ratio": 0.5, "log_cycle_number": math.log(6), "is_bull": 1, "box_index": 2, "norm_duration": 1, "norm_hi_change_pct": 1}
        assert {k: v for k, v in expected.items() if v != f[k]} == {} and days == 365
        assert set(BOX_FEATURE_WEIGHTS) <= set(f)
        assert features(last={"phase": "BEAR"})[0]["phase_avg_box_count"] == 6

    def test_features_without_history_are_neutral(self):
        f, days = features(cinfo={}, counts={}, cstat={"min_lo": None})
        assert (days, f["rel_to_prev_cycle_low"], f["rel_to_prev_support_mean"], f["phase_box_index_ratio"]) == (200, 0, 0, 1)
        assert f["phase_avg_box_count"] == 3 and f["hi_rel_to_cycle_lo"] == math.log(80)
        for last, cstat in (({"hi": 0, "lo": 0}, {}), ({}, {"min_lo": -1})):
            f, _ = features(last=last, cstat=cstat)
            assert (f["hi_rel_to_cycle_lo"], f["lo_rel_to_cycle_lo"]) == (0, 0)

    def test_only_bitcoin_is_compared_with_its_previous_peak(self):
        for options, ratio in [
            ({"btc": {4: 160.0}, "last": {"symbol": "ETH"}}, 0), ({"btc": {3: 160.0}}, 0), ({"btc": {0: 160.0}, "max_cyc": 1}, 0),
            ({"btc": {1: 160.0}, "max_cyc": 2}, 0.5), ({"btc": {4: 0}}, 0), ({"btc": {4: -5}}, 0),
        ]:
            with self.subTest(options=options, ratio=ratio):
                assert features(**options)[0]["btc_prev_peak_ratio"] == ratio

    def test_the_next_cycle_continues_the_trend(self):
        for coin_id in [1, None]:
            with self.subTest(coin_id=coin_id):
                assert counts(4, coin_id, c1=(1, 2), c2=(2, 4), c3=(3, 6)) == (4, 8, 12, {"bear": False, "bull": False})

    def test_a_shrinking_trend_is_guarded_by_the_previous_cycle(self):
        bear, bull, total, guard = counts(4, c1=(9, 9), c2=(6, 6), c3=(5, 3))
        assert (bull, guard["bull"]) == (3, True) and total == bear + bull

    def test_a_finished_cycle_reports_its_own_boxes(self):
        cycles = dict(c1=(1, 2), c2=(8, 9), c4=(9, 10))
        assert counts(4, **cycles)[:3] == (9, 10, 19)  # The trend alone would give 10.
        assert counts(2, **cycles)[:3] == (8, 9, 17)
        assert counts(3, **cycles) is None
        assert counts(5, c1=(1, 2)) is None

    # --- Edges of the boxes ---
    def test_a_price_exactly_a_thousandth_away_is_not_joined(self):
        p = points(build_bear_box_day_points(1, LAST, 5, 10, 30, 1200, 999, 10, 20, 9, 1000, 0, next_box_lo=900))
        assert p[10] == 999

    def test_the_chain_without_a_model_handles_short_and_even_periods(self):
        assert [r[8:10] for r in heuristic(bottom_day=101)] == [(100, 101)]
        assert [(r[8], r[9], r[14]) for r in heuristic(bottom_day=156)] == [(100, 113, 14), (114, 127, 14), (128, 141, 14), (142, 156, 15)]
        assert heuristic(cur_day=157) == []  # The bottom has already been reached.

    def test_the_chain_without_a_model_keeps_five_percent_between_low_and_high(self):
        row = heuristic(ref_bear_ranges=[1])[0]
        assert (row[10], row[11], row[18]) == (52.5, 50, -50)

    def test_the_chain_without_a_model_ignores_a_missing_last_low(self):
        low = lambda value, **extra: heuristic(last={**LAST, "lo": value}, cur_val=48, **extra)[0][11]
        assert [low(None, active_box_lo=45), low(math.nan, active_box_lo=55), low(math.nan)] == [45, 48, 48]

    def test_a_single_bear_box_needs_a_bottom_price_and_day(self):
        assert build_bear_scenario(1, LAST, 5, 4, 100, 80.0, None, 139)[0] is None
        assert build_bear_scenario(1, LAST, 5, 4, 100, 80.0, 40.0, None)[0] is None

    def test_the_chain_with_a_model_ends_at_the_bottom_or_at_20_percent(self):
        models = {"ALT_BEAR": {TARGET_HI: None}}
        assert [heuristic(models=models, bottom_lo=value)[-1][11] for value in (30, None)] == [30, 20]

    def test_a_bottom_moved_to_today_is_still_the_low_of_the_last_box(self):
        # predict.py moves an overdue bottom to today, which leaves one box from the start to today.
        rows, path = bear_chain(today_day=143)
        assert boxes(rows) == [(4, 100, 143, 26.4, 20)]
        assert points(path)[143] == pytest.approx(20 + 6.4 * 0.0015)

    def test_the_chain_without_a_model_ends_at_the_bottom_when_that_is_today(self):
        rows, path = build_bear_chain(1, LAST, 5, 4, 143, 40, 99, 60, {}, 365, {}, "ALT", box_start_x=100, today_day=143)
        assert boxes(rows) == [(4, 100, 143, 52.8, 40)]
        assert points(path)[143] == pytest.approx(40 + 12.8 * 0.0015)

    def test_the_chain_without_a_model_draws_every_day_once(self):
        rows, path = build_bear_chain(1, LAST, 5, 4, 150, 20, 99, 50, {}, 365, {}, "ALT", box_start_x=100)
        assert [r[6] for r in path] == list(range(99, 151))
        # Each box ends near the low of the next one; the last ends at the bottom.
        lows, highs, p = [r[11] for r in rows], [r[10] for r in rows], points(path)
        assert [p[r[9]] for r in rows[:-1]] == pytest.approx([low + (high - low) * 0.0015 for low, high in zip(lows[1:], highs)])
        assert p[150] == pytest.approx(20 + (highs[-1] - 20) * 0.0015)

    def test_a_forecast_that_starts_on_the_day_of_the_last_low_keeps_that_price(self):
        # One box to the bottom: 60 today, up or down to the high 52.8, then down to 40.
        rows, path = build_bear_chain(1, LAST, 5, 4, 143, 40, 100, 60, {}, 365, {}, "ALT", box_start_x=100, max_bear_chain=1)
        assert boxes(rows) == [(4, 100, 143, 52.8, 40)]
        assert [r[6] for r in path] == list(range(100, 144))
        p = points(path)
        assert (p[100], p[rows[0][12]]) == (60, pytest.approx(52.8))
        assert 52.8 <= p[101] < 60
        assert p[143] == pytest.approx(40 + 12.8 * 0.0015)

    def test_a_low_inside_the_first_box_is_not_a_second_price_for_that_day(self):
        for low_day in (99, 100, 101, 110):
            for limit in (1, 5):
                with self.subTest(low_day=low_day, limit=limit):
                    for _, path in (build_bear_chain(1, LAST, 5, 4, 170, 40, low_day, 60, {}, 365, {}, "ALT", box_start_x=100, max_bear_chain=limit),
                                    bear_chain(bear_chain_day=low_day, bear_chain_val=60, bottom_day=170, max_bear_chain=limit)):
                        assert [r[6] for r in path] == list(range(min(low_day, 100), 171))

    def test_a_two_day_forecast_still_ends_at_the_bottom(self):
        # There is no day left to fall after the high, so the last day is the bottom itself.
        for joint in (99, 100):
            with self.subTest(joint=joint):
                _, path = build_bear_chain(1, LAST, 5, 4, 101, 40, joint, 60, {}, 365, {}, "ALT", box_start_x=100)
                assert [r[6] for r in path] == list(range(joint, 102))
                assert points(path)[joint] == 60
                assert points(path)[101] == 40
        assert points(bear_chain(bottom_day=101)[1])[101] == 20


if __name__ == "__main__":
    unittest.main()
