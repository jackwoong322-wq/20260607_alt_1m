"""lib.subbox.payload 단위 테스트 (#8)."""
import unittest
from unittest import mock

from lib.subbox import payload as pl


def _pt(x, h, l, c):
    return {"x": x, "high": h, "low": l, "close": c}


class CoerceTest(unittest.TestCase):
    def test_as_int_and_float_with_defaults(self):
        self.assertEqual(pl._as_int("3.9"), 3)
        self.assertEqual(pl._as_int(None, 7), 7)
        self.assertEqual(pl._as_int("x", 1), 1)
        self.assertEqual(pl._as_float("2.5"), 2.5)
        self.assertEqual(pl._as_float(None, 1.5), 1.5)

    def test_latest_day(self):
        self.assertEqual(pl._latest_day([{"x": 3}, {"x": "10"}, {"y": 1}]), 10)
        self.assertIsNone(pl._latest_day([{"y": 1}]))


class FindActiveMacroBoxTest(unittest.TestCase):
    def test_picks_latest_started_active_observed_box(self):
        zones = [
            {"start_x": 0, "is_completed": 0, "is_prediction": 0, "result": "ACTIVE", "id": "old"},
            {"startX": 50, "is_completed": 0, "is_prediction": 0, "result": "active", "id": "new"},
            {"start_x": 60, "is_completed": 0, "is_prediction": 1, "result": "ACTIVE", "id": "pred"},
            {"start_x": 70, "is_completed": 1, "is_prediction": 0, "result": "ACTIVE", "id": "done"},
            {"start_x": 80, "is_completed": 0, "is_prediction": 0, "result": "UP", "id": "up"},
            {"start_x": 999, "is_completed": 0, "is_prediction": 0, "result": "", "id": "future"},
        ]
        self.assertEqual(pl._find_active_macro_box(zones, latest_day=100)["id"], "new")

    def test_empty_result_counts_as_active(self):
        z = {"start_x": 5, "is_completed": 0, "is_prediction": 0}
        self.assertIs(pl._find_active_macro_box([z], 10), z)

    def test_none_when_no_candidates(self):
        self.assertIsNone(pl._find_active_macro_box(None, 10))


class DetectorParentTest(unittest.TestCase):
    def test_clamps_end_to_latest_day_and_forces_active(self):
        p = pl._to_detector_parent({"boxIndex": "2", "phase": "BEAR", "startX": 10, "endX": 500}, 100)
        self.assertEqual(p, {"box_index": 2, "phase": "BEAR", "result": "ACTIVE", "start_x": 10, "end_x": 100})

    def test_missing_end_uses_latest_day(self):
        self.assertEqual(pl._to_detector_parent({"start_x": 10, "end_x": 0}, 100)["end_x"], 100)


class ChartSubBoxTest(unittest.TestCase):
    def test_maps_snake_to_camel_and_formats_range(self):
        out = pl._to_chart_sub_box({"start_x": 1, "end_x": 5, "range_pct": 3.456, "sub_box_label": "A", "scenario_role": "r"})
        self.assertEqual((out["startX"], out["endX"], out["rangePct"], out["subBoxLabel"], out["scenarioRole"]), (1, 5, "3.5", "A", "r"))


class BuildPayloadTest(unittest.TestCase):
    def setUp(self):
        self.detect = mock.patch.object(pl, "detect_sub_boxes", return_value=[{"start_x": 1, "range_pct": 1}]).start()
        self.cand = mock.patch.object(pl, "generate_sub_box_candidate", return_value={"start_x": 9, "range_pct": 2}).start()

    def tearDown(self):
        mock.patch.stopall()

    def test_no_data_or_no_active_zone_returns_empty(self):
        self.assertEqual(pl.build_sub_box_payload([], []), ([], []))
        self.assertEqual(pl.build_sub_box_payload([_pt(1, 1, 1, 1)], []), ([], []))
        self.detect.assert_not_called()

    def test_builds_observed_and_candidate(self):
        data = [_pt(i, 10, 9, 9.5) for i in range(20)]
        zone = {"start_x": 5, "end_x": 30, "is_completed": 0, "is_prediction": 0, "result": "ACTIVE", "phase": "BEAR"}
        subs, cands = pl.build_sub_box_payload(data, [zone], min_duration=4, min_range_pct=1.0, watch_days=3)
        self.assertEqual([s["startX"] for s in subs], [1])
        self.assertEqual([c["startX"] for c in cands], [9])
        parent = self.detect.call_args.args[1]
        self.assertEqual((parent["start_x"], parent["end_x"]), (5, 19))
        self.assertEqual(self.detect.call_args.kwargs, {"min_duration": 4, "min_range_pct": 1.0})
        self.assertEqual(self.cand.call_args.kwargs, {"watch_days": 3})

    def test_no_candidate(self):
        self.cand.return_value = None
        zone = {"start_x": 0, "is_completed": 0, "is_prediction": 0}
        self.assertEqual(pl.build_sub_box_payload([_pt(3, 1, 1, 1)], [zone])[1], [])


if __name__ == "__main__":
    unittest.main()
