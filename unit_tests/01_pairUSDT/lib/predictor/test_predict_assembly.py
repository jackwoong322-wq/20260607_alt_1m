"""How the bear chain, the bull chain and the recorded boxes are joined into one forecast."""

import unittest
import sqlite3
from types import SimpleNamespace
from unittest.mock import patch

import pandas as pd
import pytest

from lib.predictor import predict


def row(phase, index, start, end, hi=100.0, lo=50.0):
    """A stored prediction row; the first fields match INSERT_SQL."""
    values = [1, "X", 1, 5, "Current", index, phase, "PRED", start, end, hi, lo, start, end, end - start + 1, 0, 0, 0, 0] + [0] * 11
    return tuple(values)


def path(scenario, *points):
    return [(1, "X", 5, scenario, 0, 0, day, value) for day, value in points]


def history():
    """Finished boxes of the 2021 cycle, plus rows that must be ignored."""
    rows = []
    for phase, boxes in {"BEAR": [(80, 60, 33), (70, 40, 75), (50, 35, 43)], "BULL": [(100, 70, 43), (150, 90, 67), (200, 120, 66)]}.items():
        for i, (hi, lo, pct) in enumerate(boxes):
            good = {"symbol": "x", "cycle_name": "Cycle 2021", "phase": phase, "is_completed": 1, "box_index": i, "hi": hi, "lo": lo, "range_pct": pct}
            rows += [good, {**good, "symbol": "OTHER", "range_pct": 1}, {**good, "is_completed": 0, "range_pct": 2}, {**good, "cycle_name": "Cycle 2017", "range_pct": 3}]
    return pd.DataFrame(rows[::-1])


def run(active=False, bear=None, bull=None, days=(), counts=None, done=(), last=None, **extra):
    """Runs the assembly with recorded chain builders. Returns the bundle and the arguments they received."""
    last = pd.Series({"symbol": "X", "coin_rank": 1, "cycle_name": "Current", "start_x": 90, "end_x": 100, "hi": 60.0, "lo": 45.0,
                      "hi_day": 92, "lo_day": 95, "is_completed": 0 if active else 1, "box_index": 3, "phase": "BEAR", **(last or {})})
    grp = pd.DataFrame([{"phase": p, "is_completed": 1, "box_index": i, "hi": 1.0, "lo": 1.0} for i, p in enumerate(done)] + [dict(last)])
    grp.loc[grp.index[-1], "is_completed"] = int(last["is_completed"])
    if not active:
        grp.loc[grp.index[-1], "phase"] = "NONE"  # Keeps the offsets to the boxes listed in `done`.
    bundle = dict(last=last, coin_id=1, max_cyc=5, feat={}, pred_hi_bull=200.0, pred_lo_bull=50.0, pred_dur_bull=40, pred_is_bull=0,
                  bottom_lo=30.0, bottom_day=200, start_x=90 if active else 101, next_box_idx=4, ref_lo=45.0, cycle_lo=40.0, btc_anchor=None,
                  has_active_box=active, grp=grp, df_all=history(), avg_cycle_days=365, models={}, group_key="ALT", peak_hi=300.0,
                  peak_day_pred=400, train_df=None, X_pred=None)
    bundle.update(extra)
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE alt_cycle_data (coin_id, cycle_number, days_since_peak, low_rate)")
    conn.executemany("INSERT INTO alt_cycle_data VALUES (1, 5, ?, ?)", days)
    seen = {}

    def bear_chain(**kwargs):
        seen["bear"] = kwargs
        return bear if bear is not None else ([], [])

    def bull_chain(*args, **kwargs):
        seen["bull"], seen["bull_refs"] = args, kwargs
        return bull if bull is not None else ([], [])

    def bull_scenario(*args, **kwargs):
        seen.setdefault("scenarios", []).append(args)
        return row("BULL", args[3], args[4], args[4] + 39, 200.0, 50.0), path("bull", (args[4], 1), (200, 5), (210, 6)), {}

    with patch.object(predict, "build_bear_chain", side_effect=bear_chain), patch.object(predict, "build_bull_chain", side_effect=bull_chain), \
            patch.object(predict, "build_bull_scenario", side_effect=bull_scenario), \
            patch.object(predict, "predict_cycle_box_counts", return_value=counts), \
            patch.object(predict, "find_most_similar_pattern", return_value=("", 0, 0, 0)):
        predict._predict_one_coin_phase2(conn, bundle)
    conn.close()
    return bundle, seen


BEAR = ([row("BEAR", 4, 101, 150), row("BEAR", 5, 151, 200)], path("bear", (101, 60), (200, 30)))
BULL = ([row("BULL", 6, 201, 300), row("BULL", 7, 301, 420)], path("bull", (199, 9), (200, 30), (400, 300)))
phases = lambda bundle: [(r[6], r[5]) for r in bundle["pred_rows"]]
line = lambda bundle: [(r[3], r[6], r[7]) for r in bundle["path_rows"]]


class PredictAssemblyTest(unittest.TestCase):
    def test_bear_boxes_are_followed_by_bull_boxes_from_the_bottom_to_the_peak(self):
        bundle, seen = run(bear=BEAR, bull=BULL)
        assert phases(bundle) == [("BEAR", 4), ("BEAR", 5), ("BULL", 6), ("BULL", 7)]
        assert line(bundle) == [("bear", 101, 60), ("bear", 200, 30), ("bull", 200, 30), ("bull", 400, 300)]
        assert seen["bull"][3:8] == (6, 200, 30.0, 400, 300.0)
        assert bundle["bull_meta"] == {"next_box_idx": 4, "bull_start": 201, "bull_end": 420, "bull_hi": 300.0, "bull_lo": 50.0, "range_bull": 500.0}

    def test_an_unusable_bull_low_gives_no_range(self):
        assert run(bear=BEAR, bull=BULL, pred_lo_bull=0.0)[0]["bull_meta"]["range_bull"] == 0.0

    def test_without_bull_boxes_the_single_bull_path_follows_the_bear_path(self):
        bundle, _ = run(bear=BEAR, bull=([], []))
        assert bundle["bull_meta"]["bull_start"] == 201 and bundle["bull_meta"]["bull_end"] == 240
        assert phases(bundle) == [("BEAR", 4), ("BEAR", 5)]
        assert line(bundle) == [("bear", 101, 60), ("bear", 200, 30), ("bull", 200, 30), ("bull", 210, 6)]

    def test_without_a_later_peak_one_bull_box_starts_the_day_after_the_bottom(self):
        for peak in [{"peak_hi": None}, {"peak_day_pred": None}, {"peak_day_pred": 200}]:
            with self.subTest(peak=peak):
                bundle, seen = run(bear=BEAR, **peak)
                assert "bull" not in seen
                assert phases(bundle) == [("BEAR", 4), ("BEAR", 5), ("BULL", 6)]
                assert seen["scenarios"][1][3:5] == (6, 201)
                meta = bundle["bull_meta"]
                assert (meta["bull_start"], meta["bull_end"], meta["bull_hi"], meta["bull_lo"]) == (201, 240, 200.0, 50.0)
                points = {day: value for scenario, day, value in line(bundle) if scenario == "bull"}
                assert list(points) == list(range(200, 241)) and len(line(bundle)) == 2 + 41  # One value a day.
                assert (points[200], max(points, key=points.get)) == (30, 211)  # The high comes after a quarter of 40 days.

    def test_no_bottom_leaves_a_single_bull_box(self):
        bundle, seen = run(bottom_lo=None, bottom_day=None)
        assert "bear" not in seen
        assert (phases(bundle), line(bundle)) == ([("BULL", 4)], [("bull", 101, 1), ("bull", 200, 5), ("bull", 210, 6)])

    def test_a_bear_phase_needs_fourteen_days(self):
        for bottom_day, has_bear in [(113, False), (114, True)]:
            with self.subTest(bottom_day=bottom_day, has_bear=has_bear):
                assert ("bear" in run(bottom_day=bottom_day)[1]) == has_bear

    def test_a_bottom_needs_a_day_too(self):
        assert "bear" not in run(bottom_day=None)[1]

    def test_an_empty_bear_chain_keeps_the_bull_box(self):
        assert phases(run(bear=([], []))[0]) == [("BULL", 4)]

    # --- Where the bear chain starts ---
    def test_the_bear_chain_starts_at_the_lowest_recorded_day_since_the_last_box(self):
        days = [(99, 1), (100, 44), (120, 38), (200, 41), (201, 2)]
        bear = run(days=days)[1]["bear"]
        assert (bear["cur_day"], bear["cur_val"], bear["box_start_x"], bear["today_day"]) == (120, 38.0, 120, 201)
        assert (bear["bottom_day"], bear["bottom_lo"], bear["next_box_idx"], bear["max_bear_chain"]) == (200, 30.0, 4, None)
        assert (bear["active_box_hi"], bear["active_box_lo"]) == (None, None)

    def test_without_recorded_days_the_last_box_is_used(self):
        for last, expected in [({}, (95, 45.0)), ({"lo_day": None}, (100, 45.0)), ({"lo": None}, (95, 60.0))]:
            with self.subTest(last=last, expected=expected):
                bear = run(last=last)[1]["bear"]
                assert (bear["cur_day"], bear["cur_val"], bear["today_day"]) == (*expected, None)

    def test_an_active_box_continues_from_what_was_seen(self):
        first = ([row("BEAR", 3, 90, 95, 55.0, 48.0), row("BEAR", 4, 96, 130)], path("bear", (90, 60), (130, 30)))
        bundle, seen = run(active=True, bear=first, days=[(80, 10)], next_box_idx=3)
        bear = seen["bear"]
        assert (bear["box_start_x"], bear["cur_day"], bear["cur_val"], bear["today_day"]) == (90, 95, 45.0, 100)
        assert (bear["active_box_hi"], bear["active_box_lo"]) == (60.0, 45.0)
        active, following = bundle["pred_rows"][:2]
        assert active[7:14] == ("PRED_BEAR_ACTIVE", 90, 100, 60.0, 45.0, 92, 95)
        assert following[7:10] == ("PRED", 101, 135)

    def test_a_bottom_in_the_past_moves_to_today(self):
        assert run(active=True, bottom_day=110, days=[(140, 44)])[1]["bear"]["bottom_day"] == 140
        assert run(active=True, bottom_day=110, days=[(105, 44)])[1]["bear"]["bottom_day"] == 110

    def test_an_active_box_without_a_bear_phase_becomes_the_bull_forecast(self):
        bundle, _ = run(active=True, bottom_lo=None, bottom_day=None)
        assert [(r[7], r[8]) for r in bundle["pred_rows"]] == [("PRED_BULL_ACTIVE", 90)]
        assert line(bundle)[0][1:] == (90, 45.0)  # From the start and low of the active box.
        without_low, _ = run(active=True, bottom_lo=None, bottom_day=None, last={"lo": None})
        assert line(without_low)[0][1:] == (90, 50.0)

    # --- The 2021 cycle as a reference ---
    def test_the_previous_cycle_supplies_the_boxes_not_reached_yet(self):
        _, seen = run(bear=BEAR, bull=BULL, done=["BEAR", "BULL"])
        assert seen["bear"]["ref_bear_ranges"] == [75, 43]
        assert seen["bear"]["ref_bear_declines"] == pytest.approx([(35 - 70) / 70 * 100])
        assert seen["bull_refs"]["ref_bull_ranges"] == [67, 66]
        assert seen["bull_refs"]["ref_bull_pullbacks"] == pytest.approx([(120 - 150) / 150 * 100])

    def test_all_reference_boxes_are_used_at_first_and_none_at_the_end(self):
        _, seen = run(bear=BEAR, bull=BULL)
        assert seen["bear"]["ref_bear_ranges"] == [33, 75, 43]
        assert seen["bear"]["ref_bear_declines"] == pytest.approx([-50, -50])
        assert seen["bull_refs"]["ref_bull_pullbacks"] == pytest.approx([-10, -20])
        _, seen = run(bear=BEAR, bull=BULL, done=["BEAR"] * 3 + ["BULL"] * 3)
        assert [seen["bear"]["ref_bear_ranges"], seen["bear"]["ref_bear_declines"], *seen["bull_refs"].values()] == [None] * 5

    def test_the_expected_box_counts_are_capped_at_five(self):
        def limits(bears, bulls):
            counts = SimpleNamespace(bear_count=bears, bull_count=bulls, method="m", guard_applied={"bear": 0, "bull": 0})
            _, seen = run(bear=BEAR, bull=BULL, counts=counts)
            return seen["bear"]["max_bear_chain"], seen["bull_refs"]["max_bull_chain"]
        assert [limits(2, 3), limits(9, 8)] == [(2, 3), (5, 5)]

    def test_a_reference_box_without_a_price_uses_default_changes(self):
        zero = history().assign(hi=0.0)
        _, seen = run(bear=BEAR, bull=BULL, df_all=zero)
        assert (seen["bear"]["ref_bear_declines"], seen["bull_refs"]["ref_bull_pullbacks"]) == ([-30.0] * 2, [-10.0] * 2)

    def test_the_active_bull_path_starts_where_the_box_started(self):
        for low, first in [(44.0, 44.0), (float("nan"), 50.0), (None, 50.0)]:
            with self.subTest(low=low, first=first):
                active = pd.Series({"symbol": "X", "coin_rank": 1, "cycle_name": "Current", "start_x": 90, "lo": low}, dtype=object)
                points = predict._build_active_bull_path_rows(row("BULL", 3, 95, 134, 200.0, 50.0), active)
                assert points[0][6:] == (90, first)




class SkippedCoinTest(unittest.TestCase):
    def setUp(self):
        phase1 = patch.object(predict, "_predict_one_coin_phase1", return_value=None)
        phase1.start()
        self.addCleanup(phase1.stop)

    def test_a_skipped_coin_returns_nothing(self):
        assert predict._predict_one_coin(None, *[None] * 13) == ([], [], [], True)


class StoredPredictionsTest(unittest.TestCase):
    """Runs the real SQL, so a wrong table or column order changes the stored rows."""

    PRED = ("bitcoin", "BTC", 1, 5, "Current", 7, "BEAR", "PRED_BEAR", *range(108, 130))
    PATH = ("bitcoin", "BTC", 5, "bear", 100, 120, 110, 45.5)
    PEAK = ("bitcoin", "BTC", 1, 5, "Current", "PEAK", 147.5, 1200)
    TABLES = {
        "coin_analysis_results": ("coin_id, symbol, coin_rank, cycle_number, cycle_name, box_index, phase, result, start_x, end_x, hi, lo, hi_day, lo_day, "
                                  "duration, range_pct, hi_change_pct, lo_change_pct, gain_pct, norm_hi, norm_lo, norm_range_pct, norm_duration, "
                                  "norm_hi_change_pct, norm_lo_change_pct, norm_gain_pct, is_completed, is_prediction, rise_days, decline_days"),
        "coin_prediction_paths": "coin_id, symbol, cycle_number, scenario, start_x, end_x, day_x, value",
        "coin_prediction_peaks": "coin_id, symbol, coin_rank, cycle_number, cycle_name, peak_type, predicted_value, predicted_day",
    }

    def setUp(self):
        metrics = patch.object(predict, "compute_day_metrics")
        metrics.start()
        self.addCleanup(metrics.stop)
        self.conn = sqlite3.connect(":memory:")
        self.addCleanup(self.conn.close)
        self.old = {}
        for table, columns in self.TABLES.items():
            # Reversed, so that storing by position instead of by name is noticed.
            self.conn.execute(f"CREATE TABLE {table} ({', '.join(reversed(columns.split(', ')))})")
            self.old[table] = tuple(f"old {i}" for i in range(len(columns.split(", "))))
            self.conn.execute(f"INSERT INTO {table} ({columns}) VALUES ({', '.join('?' * len(self.old[table]))})", self.old[table])
        self.conn.commit()

    def stored(self, *rows):
        predict._insert_predictions_to_db(self.conn, *rows, 1, 0)
        self.conn.rollback()  # Only what was committed counts.
        return [self.conn.execute(f"SELECT {columns} FROM {table}").fetchall() for table, columns in self.TABLES.items()]

    def test_new_rows_are_added_and_only_peaks_are_replaced(self):
        boxes, paths, _ = self.old.values()
        assert self.stored([self.PRED], [self.PATH], [self.PEAK]) == [[boxes, self.PRED], [paths, self.PATH], [self.PEAK]]

    def test_nothing_new_keeps_every_stored_row(self):
        assert self.stored([], [], []) == [[row] for row in self.old.values()]


if __name__ == "__main__":
    unittest.main()
