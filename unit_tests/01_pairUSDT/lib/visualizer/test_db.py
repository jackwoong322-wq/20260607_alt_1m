"""lib.visualizer.db 단위 테스트 (#8). sqlite in-memory 사용."""
import io
import sqlite3
import unittest
from contextlib import redirect_stdout
from unittest import mock

from lib.visualizer import db as vdb


def _schema(conn, with_preds=True):
    conn.execute("CREATE TABLE coins (id TEXT, symbol TEXT, name TEXT, rank INTEGER)")
    conn.execute("CREATE TABLE alt_cycle_data (coin_id TEXT, cycle_number INTEGER, cycle_name TEXT, days_since_peak INTEGER, "
                 "close_rate REAL, high_rate REAL, low_rate REAL, peak_date TEXT, peak_price REAL, timestamp TEXT)")
    conn.execute("CREATE TABLE coin_analysis_results (coin_id TEXT, cycle_number INTEGER, box_index INTEGER, phase TEXT, result TEXT, "
                 "start_x INTEGER, end_x INTEGER, hi REAL, lo REAL, hi_day INTEGER, lo_day INTEGER, duration INTEGER, range_pct REAL, "
                 "is_prediction INTEGER, is_completed INTEGER, rise_days INTEGER, decline_days INTEGER)")
    if with_preds:
        conn.execute("CREATE TABLE coin_prediction_paths (coin_id TEXT, cycle_number INTEGER, scenario TEXT, day_x INTEGER, value REAL)")
        conn.execute("CREATE TABLE coin_prediction_peaks (coin_id TEXT, cycle_number INTEGER, peak_type TEXT, predicted_value REAL, predicted_day INTEGER)")


def _box(coin, cyc, idx, phase, result, pred=0, done=1, rp=12.34):
    return (coin, cyc, idx, phase, result, idx * 10, idx * 10 + 9, 100.0, 80.0, 5, 2, 10, rp, pred, done, 3, 2)


class VisualizerDbTestBase(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        _schema(self.conn)
        self.conn.executemany("INSERT INTO coins VALUES (?,?,?,?)", [
            ("btc", "btc", "Bitcoin", 1), ("eth", "eth", "Ethereum", 2), ("boxonly", "bo", "BoxOnly", 3), ("none", "n", "None", 4)])
        self.conn.executemany("INSERT INTO alt_cycle_data VALUES (?,?,?,?,?,?,?,?,?,?)", [
            ("btc", 1, "C1", 0, 100.0, 100.0, 100.0, "2021-11-10", 69000, "t0"),
            ("btc", 1, "C1", 1, 90.0, 95.0, 85.0, "2021-11-10", 69000, "t1"),
            ("eth", 1, "C1", 0, 100.0, 100.0, 100.0, "2021-11-10", 4800, "t0"),
        ])
        self.conn.executemany("INSERT INTO coin_analysis_results VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [
            _box("btc", 1, 0, "BEAR", "DOWN"),
            _box("btc", 1, 1, "BULL", "ACTIVE", done=0, rp=None),
            _box("btc", 1, 2, "BEAR", "PRED_BEAR_CHAIN", pred=1, done=0),
            _box("boxonly", 3, 0, "BEAR", "DOWN"),
        ])
        self.conn.executemany("INSERT INTO coin_prediction_paths VALUES (?,?,?,?,?)", [
            ("btc", 1, "bear", 2, 70.0), ("btc", 1, "BULL", 1, 80.0), ("btc", 1, None, 3, 90.0)])
        self.conn.executemany("INSERT INTO coin_prediction_peaks VALUES (?,?,?,?,?)", [("btc", 1, "bottom", 30.0, 400)])

    def tearDown(self):
        self.conn.close()


class LoadersTest(VisualizerDbTestBase):
    def test_load_all_coins_includes_box_only_coins(self):
        self.assertEqual([r[0] for r in vdb.load_all_coins(self.conn)], ["btc", "eth", "boxonly"])

    def test_load_cycle_data(self):
        c = vdb.load_cycle_data(self.conn, "btc")[1]
        self.assertEqual([p["x"] for p in c["data"]], [0, 1])
        self.assertEqual(c["peak_price"], 69000)

    def test_load_box_zones_formats_range(self):
        zones = vdb.load_box_zones(self.conn)["btc"][1]
        self.assertEqual([z["boxIndex"] for z in zones], [0, 1, 2])
        self.assertEqual((zones[0]["rangePct"], zones[1]["rangePct"]), ("12.3", "0.0"))
        self.assertEqual((zones[0]["startX"], zones[0]["endX"], zones[0]["rise_days"]), (0, 9, 3))

    def test_load_prediction_paths_normalizes_scenario(self):
        paths = vdb.load_prediction_paths(self.conn)["btc"][1]
        self.assertEqual(paths["bear"], [{"x": 2, "value": 70.0}])
        self.assertEqual(sorted(p["x"] for p in paths["bull"]), [1, 3])  # BULL 과 None → bull

    def test_load_peak_predictions(self):
        self.assertEqual(vdb.load_peak_predictions(self.conn), {"btc": {1: [{"type": "bottom", "value": 30.0, "day_x": 400}]}})

    def test_missing_prediction_tables_return_empty(self):
        conn = sqlite3.connect(":memory:")
        _schema(conn, with_preds=False)
        self.assertEqual((vdb.load_prediction_paths(conn), vdb.load_peak_predictions(conn)), ({}, {}))
        conn.close()


class ActiveDisplayTest(unittest.TestCase):
    def test_active_box_takes_first_prediction_phase(self):
        zones = [{"is_prediction": 0, "is_completed": 1, "phase": "BEAR", "result": "DOWN"},
                 {"is_prediction": 0, "is_completed": 0, "phase": "BULL", "result": "ACTIVE"},
                 {"is_prediction": 1, "is_completed": 0, "phase": "bear", "result": "PRED"}]
        out = vdb._apply_active_box_display_from_first_pred(zones)
        self.assertEqual((out[1]["phase"], out[1]["result"]), ("BEAR", "BEAR_ACTIVE"))
        self.assertEqual(out[0], zones[0])
        self.assertEqual(zones[1]["result"], "ACTIVE")  # 원본 불변

    def test_bull_prediction(self):
        out = vdb._apply_active_box_display_from_first_pred([
            {"is_prediction": 0, "is_completed": 0, "phase": "BEAR"}, {"is_prediction": 1, "phase": "BULL"}])
        self.assertEqual(out[0]["result"], "BULL_ACTIVE")

    def test_no_change_cases(self):
        z = [{"is_prediction": 0, "is_completed": 0, "phase": "BEAR"}]
        self.assertIs(vdb._apply_active_box_display_from_first_pred(z), z)
        self.assertEqual(vdb._apply_active_box_display_from_first_pred([]), [])
        weird = z + [{"is_prediction": 1, "phase": "SIDEWAYS"}]
        self.assertIs(vdb._apply_active_box_display_from_first_pred(weird), weird)


class BuildJsonTest(VisualizerDbTestBase):
    def setUp(self):
        super().setUp()
        self.payload = mock.patch.object(vdb, "build_sub_box_payload", return_value=(["sb"], ["cand"])).start()

    def tearDown(self):
        mock.patch.stopall()
        super().tearDown()

    def _build(self):
        with redirect_stdout(io.StringIO()) as out:
            result = vdb.build_json(self.conn, vdb.load_all_coins(self.conn) + [("none", "n", "None", 4)])
        return result, out.getvalue()

    def test_builds_per_coin_cycles(self):
        result, log = self._build()
        self.assertIn("4개 박스", log)
        self.assertEqual(set(result), {"btc", "eth", "boxonly"})
        btc = result["btc"]
        self.assertEqual((btc["symbol"], btc["name"], btc["rank"]), ("BTC", "Bitcoin", 1))
        c1 = btc["cycles"][0]
        self.assertEqual(c1["box_zones"][1]["result"], "BEAR_ACTIVE")
        self.assertEqual(c1["peak_predictions"][0]["type"], "bottom")
        self.assertEqual((c1["sub_boxes"], c1["sub_box_candidates"]), (["sb"], ["cand"]))
        self.assertEqual(result["eth"]["cycles"][0]["prediction_paths"], {"bull": [], "bear": []})

    def test_box_only_coin_gets_synthetic_cycle(self):
        result, _ = self._build()
        c = result["boxonly"]["cycles"][0]
        self.assertEqual((c["cycle_number"], c["cycle_name"], c["data"], c["peak_price"]), (3, "Cycle 3", [], None))

    def test_log_mentions_fallback_when_no_boxes(self):
        self.conn.execute("DELETE FROM coin_analysis_results")
        _, log = self._build()
        self.assertIn("JS 폴백", log)


if __name__ == "__main__":
    unittest.main()
