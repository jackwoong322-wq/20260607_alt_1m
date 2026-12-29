"""Exact boxes for short price series. Same prices as chart-calculations.test.mjs."""

import unittest

from lib.analyzer.box_detector import detect_bear_bull, detect_box_zones

FLAT = (95, 90, 92)
FALL = [(101, 99, 100), (92, 88, 90), (82, 78, 80), (84, 79, 83), (86, 80, 85), (85, 79, 80), (84, 80, 82), (70, 66, 68)]
RISE = [(90, 80, 88), (100, 92, 98), FLAT, (96, 85, 90), (97, 88, 95), *[FLAT] * 12, (120, 110, 115),
        (118, 112, 113), (110, 100, 105), *[(108, 102, 105)] * 4]


def bars(rows):
    return [{"x": x, "high": h, "low": lo, "close": c} for x, (h, lo, c) in enumerate(rows)]


def shape(zone):
    return (zone["phase"], zone["result"], zone["start_x"], zone["end_x"], zone["hi"], zone["lo"],
            zone["hi_day"], zone["lo_day"], zone["duration"], round(zone["range_pct"], 1))


# Prices sitting exactly on a rule. chart-boundaries.test.mjs checks the same cases in the browser.
def falling(last):
    return [(130, 120, 125), (115, 110, 112), (106, 100, 104), (107, 101, 106), *[(106, 102, 105)] * 3, last]


SHALLOW = [(130, 120, 125), (115, 110, 112), (103, 100, 102)]


class BoxDetectorValuesTest(unittest.TestCase):
    def test_boxes_of_a_finished_cycle(self):
        assert [shape(z) for z in detect_box_zones(bars(FALL + RISE))] == [
            ("BEAR", "DOWN", 2, 6, 86, 78, 3, 2, 5, 10.3),
            ("BULL", "UP", 9, 24, 100, 85, 9, 11, 16, 17.6),
            ("BULL", "UP", 25, 31, 120, 100, 25, 27, 7, 20.0),
        ]

    def test_a_running_cycle_has_no_bull_boxes(self):
        assert {z["phase"] for z in detect_box_zones(bars(FALL + RISE), is_last_cycle=True)} == {"BEAR"}

    def test_boxes_shorter_than_five_days_are_ignored(self):
        assert detect_box_zones(bars(FALL[:5] + FALL[6:])) == []
        low = (94, 91, 92)
        assert detect_box_zones(bars([(100, 90, 95)] + [low] * 3)) == []
        assert len(detect_box_zones(bars([(100, 90, 95)] + [low] * 4))) == 1

    def test_too_little_data(self):
        for data in [None, [], bars([(1, 1, 1)])]:
            with self.subTest(data=data):
                assert detect_box_zones(data) == []

    def test_phases_split_at_the_lowest_close(self):
        closes = [100, 90, 80, 70, 60, 50, 40, 50, 60, 70, 80, 90]
        data = [{"x": x + 1, "close": c} for x, c in enumerate(closes)]
        bear, bull = detect_bear_bull(data)
        assert (bear["start_x"], bear["end_x"], bear["pct"], bear["days"]) == (1, 7, -60, 6)
        assert (bull["start_x"], bull["end_x"], bull["pct"], bull["days"]) == (7, 12, 125, 5)
        assert [s["type"] for s in detect_bear_bull(data[1:])] == ["BULL"]
        assert [s["type"] for s in detect_bear_bull(data[:11])] == ["BEAR"]
        assert detect_bear_bull([]) == []

    def test_prices_exactly_on_a_rule(self):
        for case, rows, expected in [
            ("close at 98 percent stays in the bear box", falling((95, 90, 98)), [("BEAR", 2, 7)]),
            ("close below 98 percent ends it", falling((95, 90, 97.9)), [("BEAR", 2, 6)]),
            ("rebound of 5 percent", [*SHALLOW, *[(105, 102, 104)] * 5, (95, 90, 91)], [("BEAR", 2, 7)]),
            ("rebound under 5 percent", [*SHALLOW, *[(104.9, 102, 104)] * 5, (94, 90, 91)], []),
            ("first of equal lows", [(130, 120, 125), (115, 110, 112), *[(106, 100, 104)] * 6, (95, 90, 91)], [("BEAR", 2, 7)]),
            ("box from the first day", [(100, 90, 95), *[(96, 91, 93)] * 5, (80, 70, 75)], [("BEAR", 0, 5)]),
            ("lower low on the third day", [(130, 120, 125), (115, 110, 112), (106, 100, 104), (106, 101, 104), (106, 101, 104), (106, 99, 104),
                  *[(106, 102, 104)] * 4, (90, 80, 85)], [("BEAR", 5, 9)]),
            ("first of equal cycle lows", [(100, 90, 95), *[(94, 90, 92)] * 5], [("BULL", 0, 5)]),
            ("close at 110 percent", [(10, 5, 9), *[(9, 6, 8)] * 15, (12, 9, 11), *[(9, 8, 8.5)] * 2], [("BULL", 0, 18)]),
            ("last of equal highs", [(10, 5, 9), (10, 8, 9), *[(9, 6, 8)] * 6], [("BULL", 1, 7)]),
            ("higher high on day 15", [(10, 5, 9), *[(9, 6, 8)] * 14, (10.5, 6, 9), *[(9, 6, 8)] * 5], [("BULL", 15, 20)]),
            ("pullback of 5 percent", [(100, 90, 98), *[(99, 95, 97)] * 6], [("BULL", 0, 6)]),
            ("smaller pullback", [(100, 90, 98), *[(99, 95.1, 97)] * 6], []),
            ("breakout before the pullback", [(100, 90, 98), *[(99, 96, 98)] * 15, (120, 112, 118), *[(100, 94, 95)] * 5], [("BULL", 0, 21)]),
        ]:
            with self.subTest(case):
                assert [(z["phase"], z["start_x"], z["end_x"]) for z in detect_box_zones(bars(rows))] == expected

    def test_two_days_with_a_gap_and_the_first_of_equal_lows(self):
        gap = [{"x": 0, "high": 100, "low": 90, "close": 95}, {"x": 6, "high": 94, "low": 91, "close": 92}]
        assert [(z["start_x"], z["end_x"]) for z in detect_box_zones(gap)] == [(0, 6)]
        assert detect_box_zones(bars([(100, 90, 95), *[(94, 90, 92)] * 5]))[0]["lo_day"] == 0


if __name__ == "__main__":
    unittest.main()
