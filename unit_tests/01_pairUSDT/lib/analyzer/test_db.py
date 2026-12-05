"""lib.analyzer.db 단위 테스트 (#8). sqlite in-memory 로 실제 SQL 검증."""
import logging
import math
import sqlite3
import unittest
from unittest import mock

from lib.analyzer import db


def _zone(phase="BEAR", result="DOWN", sx=0, ex=9, hi=100.0, lo=80.0, hi_day=5, lo_day=2, **kw):
    z = {"phase": phase, "result": result, "start_x": sx, "end_x": ex, "hi": hi, "lo": lo,
         "hi_day": hi_day, "lo_day": lo_day, "duration": ex - sx + 1, "range_pct": (hi - lo) / lo * 100}
    z.update(kw)
    return z


class DbTestBase(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")

    def tearDown(self):
        self.conn.close()

    def rows(self, sql):
        return self.conn.execute(sql).fetchall()


class SetupTest(DbTestBase):
    def test_setup_creates_table_with_all_columns(self):
        db.setup_db(self.conn)
        cols = {r[1] for r in self.rows("PRAGMA table_info(coin_analysis_results)")}
        self.assertTrue({"hi_day", "lo_day", "rise_days", "decline_days", "rise_rate", "decline_intensity"} <= cols)

    def test_ensure_columns_adds_missing_ones(self):
        self.conn.execute("CREATE TABLE coin_analysis_results (id INTEGER, hi_day INTEGER)")
        db.ensure_analysis_result_columns(self.conn)
        cols = {r[1] for r in self.rows("PRAGMA table_info(coin_analysis_results)")}
        self.assertIn("decline_intensity", cols)

    def test_ensure_columns_falls_back_to_describe(self):
        conn = mock.Mock()
        describe = mock.Mock()
        describe.fetchall.return_value = [(c,) for c in ("hi_day", "lo_day", "rise_days", "decline_days", "rise_rate")]
        conn.execute.side_effect = [RuntimeError("no pragma"), describe, None]
        db.ensure_analysis_result_columns(conn)
        self.assertEqual(conn.execute.call_args_list[1].args[0], "DESCRIBE coin_analysis_results")
        self.assertIn("ADD COLUMN decline_intensity REAL", conn.execute.call_args_list[2].args[0])
        self.assertEqual(conn.execute.call_count, 3)


class InsertZonesTest(DbTestBase):
    def setUp(self):
        super().setUp()
        db.setup_db(self.conn)

    def test_inserts_rows_with_norms_and_completion(self):
        zones = [_zone(hi_change_pct=25.0, lo_change_pct=-20.0, gain_pct=-20.0), _zone(phase="BULL", result="ACTIVE", sx=10, ex=19)]
        n = db.insert_zones(self.conn, "ada", "ADA", 9, 4, "C4", zones)
        self.assertEqual(n, 2)
        r = self.rows("SELECT box_index, phase, is_completed, is_prediction, norm_hi, norm_hi_change_pct, norm_lo_change_pct FROM coin_analysis_results ORDER BY box_index")
        self.assertEqual(r[0][:4], (0, "BEAR", 1, 0))
        self.assertAlmostEqual(r[0][4], math.log1p(100.0))
        self.assertAlmostEqual(r[0][5], math.log1p(25.0))
        self.assertAlmostEqual(r[0][6], -math.log1p(20.0))
        self.assertEqual(r[1][:3], (1, "BULL", 0))
        self.assertIsNone(r[1][5])

    def test_empty_zones(self):
        self.assertEqual(db.insert_zones(self.conn, "ada", "ADA", 9, 4, "C4", []), 0)


class LoadTest(DbTestBase):
    def setUp(self):
        super().setUp()
        self.conn.execute("CREATE TABLE coins (id TEXT, symbol TEXT, name TEXT, rank INTEGER)")
        self.conn.execute("CREATE TABLE alt_cycle_data (coin_id TEXT, cycle_number INTEGER, cycle_name TEXT, days_since_peak INTEGER, "
                          "close_rate REAL, high_rate REAL, low_rate REAL, peak_date TEXT, peak_price REAL, timestamp TEXT)")
        self.conn.executemany("INSERT INTO coins VALUES (?,?,?,?)", [("eth", "ETH", "Ethereum", 2), ("btc", "BTC", "Bitcoin", 1), ("x", "X", "NoData", 3)])
        self.conn.executemany("INSERT INTO alt_cycle_data VALUES (?,?,?,?,?,?,?,?,?,?)", [
            ("btc", 2, "C2", 1, 90.123456, 95.0, 85.0, "2021-11-10", 69000, "t1"),
            ("btc", 1, "C1", 0, 100.0, 100.0, 100.0, "2017-12-17", 19000, "t0"),
            ("btc", 2, "C2", 0, 100.0, 100.0, 99.0, "2021-11-10", 69000, "t2"),
            ("eth", 1, "C1", 0, 100.0, 100.0, 100.0, "2018-01-13", 1400, "t3"),
        ])

    def test_load_all_coins_only_with_cycle_data_by_rank(self):
        self.assertEqual([r[0] for r in db.load_all_coins(self.conn)], ["btc", "eth"])

    def test_load_cycle_data_groups_and_rounds(self):
        cycles = db.load_cycle_data(self.conn, "btc")
        self.assertEqual(sorted(cycles), [1, 2])
        c2 = cycles[2]
        self.assertEqual((c2["cycle_name"], c2["peak_date"], c2["peak_price"]), ("C2", "2021-11-10", 69000))
        self.assertEqual([p["x"] for p in c2["data"]], [0, 1])
        self.assertEqual(c2["data"][1]["close"], 90.1235)
        self.assertEqual(c2["data"][1]["date"], "t1")


class DayMetricsTest(DbTestBase):
    def test_compute_day_metrics(self):
        db.setup_db(self.conn)
        db.insert_zones(self.conn, "ada", "ADA", 9, 4, "C4", [
            _zone(sx=0, ex=9, hi_day=6, lo_day=2),     # rise 4, decline = lo_day 2
            _zone(sx=10, ex=19, hi_day=18, lo_day=12),  # rise 6, decline 12-6=6
            _zone(sx=20, ex=29, hi_day=None, lo_day=25),  # rise None, decline 25-18=7
        ])
        db.compute_day_metrics(self.conn)
        r = self.rows("SELECT rise_days, decline_days, rise_rate, decline_intensity FROM coin_analysis_results ORDER BY box_index")
        self.assertEqual(r[0][:2], (4, 2))
        self.assertAlmostEqual(r[0][2], 0.4)
        self.assertAlmostEqual(r[0][3], 0.5)
        self.assertEqual(r[1][:2], (6, 6))
        self.assertAlmostEqual(r[1][3], 1.0)
        self.assertEqual(r[2], (None, 7, None, None))


class NormStatsTest(unittest.TestCase):
    def test_logs_summary(self):
        with self.assertLogs(db.log, level=logging.INFO) as cm:
            db.print_norm_stats("norm_x", [1, 2, 3])
        self.assertIn("min=1.000", cm.output[0])
        self.assertIn("n=3", cm.output[0])

    def test_empty_logs_nothing(self):
        with mock.patch.object(db.log, "info") as info:
            db.print_norm_stats("norm_x", [])
        info.assert_not_called()


if __name__ == "__main__":
    unittest.main()
