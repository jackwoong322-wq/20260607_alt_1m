"""Hand-calculated expectations for the prediction arithmetic."""

import unittest
import math
import sqlite3
from unittest.mock import MagicMock, patch

import numpy as np
import pandas as pd
import pytest

from lib.common.config import FEATURE_COLS, TARGET_DUR, TARGET_HI, TARGET_LO, TARGET_PHASE
from lib.predictor import predict, predict_paths
from lib.predictor.predict_btc_anchor import calc_btc_anchor
from lib.predictor.predict_bottom import calc_bottom_alt, calc_bottom_btc
from lib.predictor.predict_judge import judge_btc_with_signal, judge_bull_bear
from lib.predictor.predict_peak import calc_peak_alt, calc_peak_btc, calc_peak_hybrid_for_coin, compute_cross_coin_peak_ratio

LAST = pd.Series({"symbol": "BTC", "coin_rank": 1, "cycle_name": "Current", "cycle_number": 5, "end_x": 100})


def cycles(rows, **extra):
    """rows: (cycle_number, value, day)"""
    return pd.DataFrame([
        {"coin_id": 1, "symbol": "BTC", "phase": "BULL", "cycle_number": c, "box_index": i, "lo": v, "hi": v,
         "lo_day": d, "hi_day": d, "end_x": 999, **extra}
        for i, (c, v, d) in enumerate(rows)
    ])


def model(value):
    m = MagicMock()
    m.predict.return_value = np.array([value])
    m.predict_proba.return_value = np.array([[0.3, 0.7]])
    return m


# --- Peak ---
PEAKS = [(1, math.e**4, 100), (2, math.e**3, 200), (3, math.e**1.5, 300)]


# --- Bull or bear ---
def judge(prob_bull=0.5, bottom_day=None, anchor=None, prev_lo=40.0, **last):
    last = {"symbol": "ETH", "end_x": 100, "lo": 50.0, "gain_pct": 0.0, "lo_change_pct": 0.0, **last}
    grp = pd.DataFrame([{"lo": prev_lo, "end_x": 50}, {"lo": last["lo"], "end_x": 100}])
    result = judge_bull_bear(pd.Series(last), grp, 5, prob_bull, 1 - prob_bull, bottom_day, anchor, 45)
    return result[0], result[7]


def row(start, end, hi, lo, hi_day, lo_day):
    values = [0] * 26
    values[7:14] = ["PRED", start, end, hi, lo, hi_day, lo_day]
    values[16:19] = [-10, 20, 0]
    return tuple(values)


# --- Model choice ---
def phase1(models, prob_bear, bottom_models=None, **last):
    proba = MagicMock()
    proba.predict_proba.return_value = np.array([[prob_bear, 1 - prob_bear]])
    models = {"ALT": {TARGET_PHASE: proba}, **{k: {TARGET_HI: 1, TARGET_LO: 1, TARGET_DUR: 1} for k in models}}
    last = pd.Series({**LAST, "symbol": "ALT1", "lo": 50.0, "hi": 60.0, "gain_pct": 0, "lo_change_pct": 0,
                      "box_index": 0, "is_prediction": 0, "is_completed": 1, "start_x": 90, **last})
    grp = pd.DataFrame([dict(last)])
    df_all = cycles([(1, 50, 5)], symbol="ALT1")
    seen = {}

    def predictions(group, x, row_, reg_key):
        seen["key"] = reg_key
        return 0, 0, 0, prob_bear, 1 - prob_bear, 100.0, 50.0, 20

    with patch.object(predict, "build_feature_vector", return_value=({c: 0 for c in FEATURE_COLS}, 365)), \
            patch.object(predict, "get_model_predictions", side_effect=predictions), \
            patch.object(predict, "judge_bull_bear", side_effect=lambda *a, **k: seen.update(day=a[5], lo=k["bottom_lo"]) or (1,)):
        predict._predict_one_coin_phase1(*phase1_args(last, grp, df_all, models, bottom_models or {}))
    return seen


def phase1_args(last, grp, df_all, models, bottom_models):
    import inspect
    known = {"coin_id": 1, "max_cyc": 5, "last": last, "grp": grp, "df_all": df_all, "models": models, "bottom_models": bottom_models}
    return [known.get(name) for name in inspect.signature(predict._predict_one_coin_phase1).parameters]


# --- Daily paths ---
def box(phase, start, end, hi, lo, hi_day, lo_day):
    return {"phase": phase, "start_x": start, "end_x": end, "hi": hi, "lo": lo, "hi_day": hi_day, "lo_day": lo_day}


def rebuilt(boxes, bottom=None, coin_id=1):
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE coin_prediction_paths (coin_id, symbol, cycle_number, scenario, start_x, end_x, day_x, value)")
    conn.execute("CREATE TABLE coin_prediction_peaks (coin_id, cycle_number, peak_type, predicted_day, predicted_value)")
    conn.execute("CREATE TABLE coin_analysis_results (coin_id, symbol, cycle_number, phase, start_x, end_x, hi, lo, hi_day, lo_day, is_prediction)")
    if bottom:
        conn.execute("INSERT INTO coin_prediction_peaks VALUES (?, 5, 'BOTTOM', ?, ?)", (coin_id, *bottom))
    for b in boxes:
        conn.execute("INSERT INTO coin_analysis_results VALUES (?,'X',5,?,?,?,?,?,?,?,1)", (coin_id, *b.values()))
    predict_paths.rebuild_prediction_paths(conn)
    out = {}
    for scenario, start, end, day, value in conn.execute("SELECT scenario, start_x, end_x, day_x, value FROM coin_prediction_paths"):
        out.setdefault(scenario, {"range": (start, end)})[day] = value
    conn.close()
    return out


BEAR = box("BEAR", 10, 20, 80, 60, 12, 16)
BULL = box("BULL", 21, 31, 120, 70, 29, 23)


class PredictionValuesTest(unittest.TestCase):
    # --- Bottom ---
    def test_btc_bottom_adds_the_average_increase_without_the_oldest_cycle(self):
        df = cycles([(1, 5, 400), (2, 10, 360), (2, 30, 100), (3, 16, 370), (4, 24, 390), (5, 1, 1)])
        # Lows 10 -> 16 -> 24 rise by 7 on average, days 360 -> 370 -> 390 by 15.
        assert calc_bottom_btc(df, 5, LAST) == (pytest.approx(31), 405)

    def test_btc_bottom_day_never_moves_back_and_stays_after_the_last_box(self):
        df = cycles([(1, 5, 400), (2, 10, 390), (3, 16, 360)])
        assert calc_bottom_btc(df, 4, LAST) == (pytest.approx(22), 360)
        late = pd.Series({**LAST, "end_x": 500})
        assert calc_bottom_btc(df, 4, late)[1] == 502

    def test_btc_bottom_with_few_cycles(self):
        assert calc_bottom_btc(cycles([(1, 5, 400), (2, 10, 360)]), 3, LAST) == (17, 410)
        assert calc_bottom_btc(cycles([(1, 5, 400)]), 2, LAST) == (5, 400)
        assert calc_bottom_btc(cycles([(1, 5, 400)]), 1, LAST) == (None, None)

    def test_btc_bottom_is_limited_and_uses_the_box_end_without_a_low_day(self):
        assert calc_bottom_btc(cycles([(1, 5, 1), (2, 100, 1), (3, 140, 1)]), 4, LAST)[0] == 150
        assert calc_bottom_btc(cycles([(1, 5, 1), (2, 90, 1), (3, 10, 1)]), 4, LAST)[0] == 0.01
        assert calc_bottom_btc(cycles([(1, 5, None)]), 2, LAST) == (5, 999)

    def test_alt_bottom_is_converted_from_log_and_limited(self):
        for raw, day, expected, expected_day in [
            (math.log1p(40), 150.4, 40, 150), (math.log1p(900), 101, 150, 102), (-1, 150, 0.01, 150),
        ]:
            with self.subTest(raw=raw, day=day, expected=expected, expected_day=expected_day):
                models = {"ALT": {"bottom_lo": model(raw), "bottom_day": model(day), "trend": model(0)}}
                assert calc_bottom_alt(models, "ALT", None, LAST) == (pytest.approx(expected), expected_day, 0.3, 0.7)
                assert calc_bottom_alt(models, "BTC", None, LAST) == (None, None, None, None)

    def test_peak_shrinks_by_the_log_ratio_weighted_to_recent_cycles(self):
        # Log ratios 0.75 and 0.5 with weights 1 and 2. Days 100, 200, 300 with weights 1, e^1.25, e^2.5.
        hi, day = calc_peak_btc(cycles(PEAKS), 4, LAST, 1, None)
        assert hi == pytest.approx(math.e**1.5 * 1.75 / 3)
        assert day == 267

    def test_peak_blends_the_coin_ratio_with_the_common_ratio(self):
        hi, _ = calc_peak_btc(cycles(PEAKS), 4, LAST, 1, 0.75)
        assert hi == pytest.approx(math.e**1.5 * 2 / 3)

    def test_peak_needs_two_usable_cycles_of_the_same_coin(self):
        assert calc_peak_btc(cycles(PEAKS), 2, LAST, 1, 0.75) == (None, None)
        assert calc_peak_btc(cycles(PEAKS), 4, LAST, 2, 0.75) == (None, None)
        assert calc_peak_btc(cycles(PEAKS, phase="BEAR"), 4, LAST, 1, 0.75) == (None, None)
        assert calc_peak_btc(cycles([(1, 1, 5), (2, 50, 5)]), 4, LAST, 1, 0.75) == (None, None)

    def test_two_cycles_are_enough_for_a_peak(self):
        hi, day = calc_peak_btc(cycles(PEAKS[:2]), 3, LAST, 1, None)
        assert hi == pytest.approx(math.e**3 * 0.75)
        assert day == round((100 + 200 * math.exp(2.5)) / (1 + math.exp(2.5)))

    def test_peak_day_stays_after_the_last_box(self):
        late = pd.Series({**LAST, "end_x": 400})
        assert calc_peak_hybrid_for_coin(cycles(PEAKS), 1, 4, late, None, "X")[1] == 402

    def test_alt_peak_is_limited_and_falls_back_to_another_group(self):
        models = {"ALT_BULL": {"peak_hi": model(math.log1p(900)), "peak_day": model(101), "trend": model(0)}}
        assert calc_peak_alt(models, "ALT", None, LAST) == (299.8, 102, 0.3, 0.7)
        assert calc_peak_alt({}, "ALT", None, LAST) == (None, None, None, None)

    def test_the_more_likely_phase_wins_and_a_tie_is_bull(self):
        assert [judge(p)[0] for p in (0.51, 0.5, 0.49)] == [1, 1, 0]

    def test_a_falling_box_forces_bear(self):
        for last, reasons in [
            ({"gain_pct": -10.0}, []), ({"gain_pct": -10.1}, ["slope_down"]),
            ({"lo_change_pct": -5.0}, []), ({"lo_change_pct": -5.1}, ["slope_down"]),
            ({"lo": 40.0}, []), ({"lo": 39.9}, ["lower_low"]),
        ]:
            with self.subTest(last=last, reasons=reasons):
                assert judge(0.9, **last) == (0 if reasons else 1, reasons)

    def test_the_forecast_bottom_must_be_reached_first(self):
        assert judge(0.9, bottom_day=101) == (0, ["before_bottom"])
        assert judge(0.9, bottom_day=100) == (1, [])
        assert judge(0.9, bottom_day=100, gain_pct=-20) == (0, ["slope_down"])
        assert judge(0.9, bottom_day=100, prev_lo=45.0, gain_pct=-20) == (0, ["slope_down"])
        assert judge(0.9, bottom_day=100, prev_lo=46.0, gain_pct=-20) == (0, ["slope_down_no_bottom"])

    def test_a_late_falling_bitcoin_cycle_forces_other_coins_to_bear(self):
        for symbol, slope, progress, bull in [
            ("ETH", True, 0.61, 0), ("ETH", True, 0.6, 1), ("ETH", False, 0.9, 1), ("BTC", True, 0.9, 1),
        ]:
            with self.subTest(symbol=symbol, slope=slope, progress=progress, bull=bull):
                assert judge(0.9, anchor={"slope_down": slope, "cycle_progress_ratio": progress}, symbol=symbol)[0] == bull

    def test_bull_targets_are_lowered_late_in_a_falling_bitcoin_cycle(self):
        for symbol, slope, progress, factor in [
            ("ETH", True, 0.6, 1), ("ETH", True, 0.8, 0.775), ("ETH", True, 1.0, 0.70), ("ETH", True, 3.0, 0.70),
            ("ETH", False, 0.8, 1), ("btc", True, 0.8, 1),
        ]:
            with self.subTest(symbol=symbol, slope=slope, progress=progress, factor=factor):
                anchor = {"slope_down": slope, "cycle_progress_ratio": progress}
                assert predict._apply_btc_anchor_cap({"symbol": symbol}, anchor, 200.0, 100.0) == pytest.approx((200 * factor, 100 * factor))

    # --- Rows ---
    def test_peak_rows_need_both_a_value_and_a_day(self):
        rows = predict._collect_peak_rows(1, LAST, 5, 200, 300, 30, 90)
        assert [row[5:] for row in rows] == [("PEAK", 200, 300), ("BOTTOM", 30, 90)]
        assert predict._collect_peak_rows(1, LAST, 5, 200, None, None, 90) == []
        assert predict._collect_peak_rows(1, LAST, 5, None, 300, 30, None) == []

    def test_a_forecast_never_contradicts_the_prices_already_seen(self):
        out = predict._reconcile_active_prediction_row(
            row(10, 20, 100, 50, 12, 18), pd.Series({"end_x": 25, "hi": 120, "lo": 40, "hi_day": 14, "lo_day": None}))
        assert out[8:16] == (10, 25, 120, 40, 14, 25, 16, pytest.approx(200))
        assert out[19:26] == pytest.approx((math.log1p(120), math.log1p(40), math.log1p(200), math.log1p(16), -math.log1p(10), math.log1p(20), 0))
        same = predict._reconcile_active_prediction_row(
            row(10, 20, 100, 50, 5, 30), pd.Series({"end_x": 15, "hi": 90, "lo": 60, "hi_day": 14, "lo_day": 15}))
        assert same[8:16] == (10, 20, 100, 50, 10, 20, 11, pytest.approx(100))

    def test_an_equal_price_keeps_the_forecast_day_and_a_missing_day_uses_the_box_end(self):
        seen = {"end_x": 15, "hi": 100, "lo": 50, "hi_day": 11, "lo_day": 11}
        assert predict._reconcile_active_prediction_row(row(10, 20, 100, 50, 12, 18), pd.Series(seen))[12:14] == (12, 18)
        no_days = pd.Series({**seen, "hi": 101, "lo": 49, "hi_day": float("nan"), "lo_day": float("nan")})
        assert predict._reconcile_active_prediction_row(row(10, 20, 100, 50, 12, 18), no_days)[12:14] == (15, 15)

    def test_overlapping_forecast_boxes_move_after_the_previous_one(self):
        rows = [row(10, 20, 9, 8, 12, 18), row(20, 30, 9, 8, 22, 28), row(40, 45, 9, 8, 41, 42)]
        out = predict._shift_rows_after_previous_end(rows)
        assert [(r[8], r[9], r[12], r[13], r[14]) for r in out] == [(10, 20, 12, 18, 11), (21, 31, 23, 29, 11), (40, 45, 41, 42, 6)]

    def test_a_new_forecast_starts_at_the_active_box_or_after_the_last_one(self):
        grp = pd.DataFrame([{"box_index": 0, "is_prediction": 0}, {"box_index": 1, "is_prediction": 0}, {"box_index": 7, "is_prediction": 1}])
        anchor = lambda done: predict._resolve_prediction_anchor(grp, pd.Series({"is_completed": done, "box_index": 1, "start_x": 30, "end_x": 50}))
        assert anchor(0) == {"has_active_box": True, "prediction_box_idx": 1, "prediction_start_x": 30}
        assert anchor(1) == {"has_active_box": False, "prediction_box_idx": 2, "prediction_start_x": 51}

    def test_the_price_model_follows_the_likelier_phase(self):
        both = ["ALT_BEAR", "ALT_BULL"]
        assert [phase1(both, p)["key"] for p in (0.6, 0.5, 0.4)] == ["ALT_BEAR", "ALT_BEAR", "ALT_BULL"]
        assert phase1(["ALT_BULL"], 0.9)["key"] == "ALT_BULL"
        assert phase1([], 0.9) == {}

    def test_bitcoin_uses_the_common_models_when_it_has_none(self):
        assert phase1(["ALT_BEAR"], 0.6, symbol="BTC")["key"] == "ALT_BEAR"

    def test_a_coin_without_a_bottom_model_gets_a_default_bottom(self):
        assert phase1(["ALT_BEAR"], 0.6) == {"key": "ALT_BEAR", "day": 130, "lo": pytest.approx(35)}
        assert phase1(["ALT_BEAR"], 0.6, lo=5.0)["lo"] == 5
        assert phase1(["ALT_BEAR"], 0.6, lo=None)["lo"] == pytest.approx(35)

    def test_the_bull_path_starts_at_the_last_bear_low(self):
        paths = rebuilt([BEAR, BULL])
        bear, bull = paths["bear"], paths["bull"]
        assert [bear[d] for d in (10, 12, 14, 16, 20)] == [80, 80, 70, 60, 80] and bear["range"] == (10, 20)
        assert [bull[d] for d in (16, 21, 23, 26, 29, 31)] == [60, 60, 70, 95, 120, 120] and bull["range"] == (16, 31)
        assert bear[11] == 80 and bear[13] == pytest.approx(80 - 20 * 0.15625)

    def test_a_bull_only_path_starts_at_the_forecast_bottom(self):
        assert rebuilt([BULL])["bull"]["range"] == (21, 31)
        paths = rebuilt([BULL], bottom=(15, 55))
        assert "bear" not in paths
        assert (paths["bull"]["range"], paths["bull"][15], paths["bull"][21]) == ((15, 31), 55, 70)
        assert rebuilt([BULL], bottom=(21, 55))["bull"][21] == 70

    def test_paths_visit_the_high_and_low_in_the_order_they_happen(self):
        low_first = rebuilt([box("BEAR", 10, 20, 80, 60, 16, 12), box("BEAR", 21, 30, 70, 50, 23, 27)])["bear"]
        assert [low_first[d] for d in (10, 12, 16, 20, 27)] == [80, 60, 80, 70, 50]
        high_first = rebuilt([box("BULL", 10, 20, 120, 70, 12, 16)])["bull"]
        assert [high_first[d] for d in (10, 12, 16, 20)] == [70, 120, 70, 120]
        assert rebuilt([]) == {}

    def test_each_box_leads_to_the_high_of_the_next_one(self):
        path = rebuilt([box("BEAR", 10, 20, 80, 60, 12, 16), box("BEAR", 21, 30, 70, 50, 23, 27), box("BEAR", 31, 40, 65, 40, 33, 37)])["bear"]
        assert [path[d] for d in (10, 20, 21, 30, 31, 40)] == [80, 70, 70, 65, 65, 65]

    def test_a_high_and_low_on_the_same_day_follow_the_direction_of_the_path(self):
        same_day = dict(start=10, end=20, hi=80, lo=60, hi_day=15, lo_day=15)
        assert rebuilt([box("BEAR", *same_day.values())])["bear"][12] == 80
        assert rebuilt([box("BULL", *same_day.values())], bottom=None)["bull"][12] == 60

    def test_the_forecast_bottom_is_found_for_text_ids_and_added_only_before_the_path(self):
        assert rebuilt([BULL], bottom=(15, 55), coin_id="bitcoin")["bull"][15] == 55
        conn = MagicMock()
        result = conn.cursor.return_value.execute.return_value
        result.fetchall.return_value = [(1, "X", 5, *BULL.values())]
        conn.execute.return_value.fetchall.return_value = [(1, 5, 21, 55)]
        predict_paths.rebuild_prediction_paths(conn)
        rows = conn.cursor.return_value.executemany.call_args[0][1]
        assert 55 not in [r[7] for r in rows]

    def test_the_bitcoin_context_compares_the_last_two_boxes(self):
        for lows, gain, change, lower_low, slope_down in [
            ((50, 50), -10, -5, False, False), ((50, 49), -10.1, 0, True, True), ((50, 51), 0, -5.1, False, True),
        ]:
            with self.subTest(lows=lows, gain=gain, change=change, lower_low=lower_low, slope_down=slope_down):
                df = pd.DataFrame([{"coin_id": 1, "symbol": "BTC", "cycle_number": 5, "box_index": i, "lo": lo, "end_x": 73 * (i + 1),
                                    "is_completed": 1, "gain_pct": gain, "lo_change_pct": change} for i, lo in enumerate(lows)])
                anchor = calc_btc_anchor(df, {(1, 5): {"total_days": 999}}, {1: {"avg_cycle_days": 365}})
                assert (anchor["lower_low"], anchor["slope_down"], anchor["cycle_progress_ratio"]) == (lower_low, slope_down, 0.4)

    def test_the_common_peak_ratio_needs_a_usable_history(self):
        def ratio(*highs):
            conn = sqlite3.connect(":memory:")
            conn.execute("CREATE TABLE coin_analysis_results (coin_id, symbol, cycle_number, cycle_name, hi, is_prediction)")
            conn.executemany("INSERT INTO coin_analysis_results VALUES (1,'X',?,'Cycle',?,0)", list(enumerate(highs)))
            try:
                return compute_cross_coin_peak_ratio(conn)
            finally:
                conn.close()
        assert [ratio(), ratio(500.1), ratio(500), ratio(300, 200, 150)] == [None, None, 0.7504, 0.7504]


class BitcoinSignalTest(unittest.TestCase):
    def setUp(self):
        self.signal = MagicMock(confidence=0.5, box_progress_ratio=0.5, price_position=0.5, reason=["r"], signal="BUY")
        generator = patch("lib.predictor.btc_investment_signal.generate_btc_signal", return_value=self.signal)
        generator.start()
        self.addCleanup(generator.stop)

    def test_only_bitcoin_with_a_known_position_gets_a_signal(self):
        for symbol, position, expected in [("BTC", "here", self.signal), ("ETH", "here", None), ("BTC", None, None)]:
            with self.subTest(symbol=symbol, position=position):
                last = pd.Series({"symbol": symbol, "end_x": 100, "lo": 50.0, "gain_pct": 0.0, "lo_change_pct": 0.0})
                result = judge_btc_with_signal(last, pd.DataFrame([dict(last)]), 5, 0.6, 0.4, None, None, cycle_position=position)
                assert result[-1] is expected


class NoModelsTest(unittest.TestCase):
    def setUp(self):
        features = patch.object(predict, "build_feature_vector", return_value=({c: 0 for c in FEATURE_COLS}, 365))
        features.start()
        self.addCleanup(features.stop)

    def test_a_coin_without_any_model_is_skipped(self):
        assert predict._predict_one_coin_phase1(*phase1_args(LAST, None, None, {}, {})) is None


if __name__ == "__main__":
    unittest.main()
