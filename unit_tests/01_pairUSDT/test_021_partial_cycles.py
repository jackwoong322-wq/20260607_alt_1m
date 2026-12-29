import sys
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from unittest import mock

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake_postgrest import FakePostgrest
from script_loader import load_script_module

analysis = load_script_module("021_altCycleAnalysisUsdt.py")
boxes = load_script_module("031_box_analyzer_to_supabase.py")
DAY = analysis.ONE_DAY_MS
START = analysis.date_to_ms("2021-11-10")
END = analysis.date_to_ms("2025-10-06")
PAST = dict(cycle_number=4, cycle_name="Cycle 2021", peak_ts=START,
            peak_date="2021/11/10", next_peak_ts=END, is_current=False)
CURRENT = dict(cycle_number=5, cycle_name="Current Cycle (2025)", peak_ts=END,
               peak_date="2025/10/06", next_peak_ts=None, is_current=True)


def bar(day, close=10.0, high=15.0, low=8.0, start=START):
    return dict(timestamp=start + day * DAY, high=high, low=low, close=close)


def calculate(*bars, template=PAST):
    return analysis.calculate_cycle_by_btc_template(pd.DataFrame(bars), template, allow_partial=True)


def summarize(*bars):
    return analysis.build_summary_by_btc_templates(pd.DataFrame(bars), [PAST, CURRENT], allow_partial=True)


class PartialCyclesTest(unittest.TestCase):
    def test_2017_listing_ends_before_the_2021_peak(self):
        peak = analysis.date_to_ms("2017-12-17")
        template = dict(PAST, cycle_number=3, cycle_name="Cycle 2017", peak_ts=peak,
                        peak_date="2017/12/17", next_peak_ts=START)
        rows = calculate(bar(500, start=peak), bar(-1), bar(0), template=template)
        self.assertEqual([r["timestamp"] for r in rows], ["2019/05/01", "2021/11/09"])
        self.assertEqual(rows[0]["days_since_peak"], 500)

    def test_log_distinguishes_the_btc_peak_from_the_price_date(self):
        output = StringIO()
        with redirect_stdout(output):
            analysis.print_coin_result(summarize(bar(800), bar(805, low=6)))
        self.assertIn("2021/11/10", output.getvalue())
        self.assertIn("2024/01/19 @", output.getvalue())
        self.assertIn("in 5d", output.getvalue())

    def test_first_actual_day_is_not_moved_to_the_peak(self):
        row = calculate(bar(800))[0]
        self.assertEqual(row["days_since_peak"], 800)
        self.assertEqual(row["peak_date"], "2021/11/10")
        self.assertEqual(row["timestamp"], analysis.ms_to_date(START + 800 * DAY))

    def test_ohlc_rates_use_first_close(self):
        first, second = calculate(bar(3), bar(4, 12))
        self.assertEqual((first["close_rate"], first["low_rate"], first["high_rate"]), (100, 80, 150))
        self.assertEqual((second["peak_price"], second["close_rate"]), (10, 120))

    def test_different_cycle_boundaries_are_exclusive(self):
        self.assertEqual(calculate(bar(-1), bar(0, start=END)), [])
        self.assertEqual(summarize(bar(-1), bar(0, start=END))[0]["cycle_number"], 5)

    def test_last_day_belongs_to_previous_cycle(self):
        self.assertEqual(calculate(bar(-1, start=END))[0]["timestamp"], "2025/10/05")

    def test_missing_middle_days_are_not_collapsed_or_filled(self):
        self.assertEqual([r["days_since_peak"] for r in calculate(bar(3), bar(8))], [3, 8])

    def test_earliest_valid_day_wins_even_if_input_is_unsorted(self):
        rows = calculate(bar(7, 12), bar(4, 10))
        self.assertEqual([r["close_rate"] for r in rows], [100, 120])

    def test_invalid_first_close_is_not_a_denominator(self):
        for invalid in [0, -1, float("nan"), float("inf"), None]:
            with self.subTest(invalid=invalid):
                bars = (bar(0, invalid), bar(5))
                self.assertEqual([r["days_since_peak"] for r in calculate(*bars)], [5])
                self.assertEqual(summarize(*bars)[0]["peak_price"], 10)

    def test_no_valid_data_has_no_summary_or_series(self):
        for bars in [(), (bar(0, 0),), (bar(-5),), (bar(4, low=float("nan")),)]:
            self.assertEqual(calculate(*bars), [])
            self.assertEqual(summarize(*bars), [])

    def test_complete_history_keeps_original_label_and_day_zero(self):
        first = calculate(bar(0), bar(1))[0]
        self.assertEqual(first["cycle_name"], PAST["cycle_name"])
        self.assertEqual(first["days_since_peak"], 0)
        self.assertEqual(summarize(bar(0))[0]["cycle_name"], first["cycle_name"])

    def test_partial_label_is_consistent_in_both_tables(self):
        row = calculate(bar(5))[0]
        self.assertIn("First close = 100", row["cycle_name"])
        self.assertEqual(summarize(bar(5))[0]["cycle_name"], row["cycle_name"])

    def test_minimum_is_relative_to_the_first_close(self):
        summary = summarize(bar(7), bar(20, low=6))[0]
        self.assertEqual(summary["low_date"], "2021/11/30")
        self.assertEqual(summary["low_pct_from_peak"], -40)

    def test_current_cycle_has_no_confirmed_low(self):
        row = summarize(bar(9, start=END))[0]
        self.assertIsNone(row["low_price"])
        self.assertTrue(boxes.is_current_cycle(row))

    def test_current_cycle_accepts_a_late_listing(self):
        first = calculate(bar(3, start=END), template=CURRENT)[0]
        self.assertEqual((first["days_since_peak"], first["close_rate"]), (3, 100))

    def test_each_cycle_has_an_independent_base(self):
        past, current = summarize(bar(10), bar(0, 12, start=END))
        self.assertEqual((past["peak_price"], current["peak_price"]), (10, 12))
        self.assertEqual(current["prev_low_price"], 8)
        self.assertEqual(current["peak_pct_from_low"], 50)

    def test_strict_mode_remains_available_for_btc(self):
        df = pd.DataFrame([bar(1)])
        self.assertEqual(analysis.calculate_cycle_by_btc_template(df, PAST), [])
        self.assertEqual(analysis.build_summary_by_btc_templates(df, [PAST]), [])

    def test_more_than_1000_days_keep_the_last_offset(self):
        rows = calculate(*(bar(i) for i in range(5, 1010)))
        self.assertEqual((len(rows), rows[-1]["days_since_peak"]), (1005, 1009))

    def test_detected_btc_peak_is_the_anchor_for_a_later_listing(self):
        btc = pd.DataFrame([bar(0, high=30)] + [bar(day) for day in range(1, 366)])
        with redirect_stdout(StringIO()):
            templates = analysis.build_btc_cycle_templates(btc)
        self.assertEqual(templates[0]["peak_ts"], START)
        self.assertEqual(calculate(bar(45), template=templates[0])[0]["days_since_peak"], 45)

    def test_short_btc_history_cannot_define_a_template(self):
        self.assertEqual(analysis.build_btc_cycle_templates(pd.DataFrame([bar(0)])), [])


class PartialCycleStorageTest(unittest.TestCase):
    def setUp(self):
        self.db = FakePostgrest()
        self.db.tables.update({
            "coins": [dict(id="btc", symbol="BTC", name="Bitcoin", rank=1),
                      dict(id="alt", symbol="ALT", name="Alt", rank=2)],
            "ohlcv": [
                dict(coin_id=coin, date=analysis.ms_to_date(START + DAY * i).replace("/", "-"),
                     close=10.0, low=8.0, high=15.0)
                for coin, days in [("btc", range(365)), ("alt", [800, 805])] for i in days
            ],
        })
        patches = [
            *self.db.patch_requests(analysis.requests),
            mock.patch.object(analysis, "build_btc_cycle_templates", return_value=[PAST, CURRENT]),
        ]
        for module in (analysis, boxes):
            patches.extend([mock.patch.object(module, "SUPABASE_URL", "https://sb.test"),
                            mock.patch.object(module, "SUPABASE_ANON_KEY", "test")])
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)

    def run_pipeline(self):
        with redirect_stdout(StringIO()):
            analysis.main()
        return [r for r in self.db.tables["alt_cycle_data"] if r["coin_id"] == "alt"]

    def test_main_persists_real_dates_and_offsets(self):
        rows = self.run_pipeline()
        self.assertEqual([r["days_since_peak"] for r in rows], [800, 805])
        self.assertEqual(rows[0]["peak_date"], "2021-11-10")
        self.assertEqual(rows[0]["timestamp"], "2024-01-19T00:00:00+00:00")

    def test_main_includes_partial_cycle_in_menu_summary(self):
        rows = self.run_pipeline()
        summary = next(r for r in self.db.tables["alt_cycle_summary"] if r["coin_id"] == "alt")
        self.assertEqual(summary["cycle_number"], 4)
        self.assertEqual(summary["peak_price"], rows[0]["peak_price"])
        self.assertEqual(summary["cycle_name"], rows[0]["cycle_name"])
        self.assertNotIn("base_date", summary)

    def test_recalculation_is_idempotent(self):
        original = self.run_pipeline()
        self.assertEqual(len(original), 2)
        self.assertEqual(self.run_pipeline(), original)

    def test_more_than_one_page_of_source_prices_is_read(self):
        self.db.tables["ohlcv"] = [
            dict(coin_id="alt", date=analysis.ms_to_date(START + i * DAY).replace("/", "-"),
                 close=10, low=8, high=15) for i in range(5, 1010)
        ]
        frame = analysis.load_ohlcv_supabase("alt")
        self.assertEqual(len(frame), 1005)
        self.assertEqual(frame.iloc[-1]["timestamp"], START + 1009 * DAY)

    def test_coin_with_no_history_is_skipped(self):
        self.db.tables["coins"].append(dict(id="empty", rank=3, symbol="EMPTY", name="Empty"))
        self.run_pipeline()
        self.assertNotIn("empty", {r["coin_id"] for r in self.db.tables["alt_cycle_summary"]})

    def test_data_before_every_window_does_not_replace_previous_rows(self):
        original = self.run_pipeline()
        for row in self.db.tables["ohlcv"]:
            if row["coin_id"] == "alt":
                row["date"] = "2017-12-16"
        self.assertEqual(self.run_pipeline(), original)

    def test_box_analyzer_reads_btc_relative_days(self):
        self.run_pipeline()
        _, cycles = boxes.load_all_coins_and_cycles()
        self.assertEqual([p["x"] for p in cycles["alt"][4]["data"]], [800, 805])

    def test_failed_update_keeps_saved_days(self):
        original = self.run_pipeline()
        self.db.fail_post_after = 0
        with self.assertRaises(analysis.requests.HTTPError):
            analysis.save_cycle_data_supabase("alt", calculate(bar(810)))
        self.assertEqual([r for r in self.db.tables["alt_cycle_data"] if r["coin_id"] == "alt"], original)
