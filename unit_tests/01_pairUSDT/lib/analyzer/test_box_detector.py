"""lib.analyzer.box_detector 단위 테스트 (#8).

임계값(config): MIN_BOX_DAYS=5, BEAR_REBOUND=1.05, BEAR_BREAKOUT=0.98,
BULL_DRAWDOWN=0.95, BULL_BREAKOUT=1.10, BULL_PEAK_LOOKAHEAD=15
"""
import unittest

from lib.analyzer import box_detector as bd


def _pt(x, h, l, c):
    return {"x": x, "high": h, "low": l, "close": c}


def _cycle():
    """하락(x0~x3) → 박스(x3~x9) → 하향 이탈(x10, 사이클 저점) → 횡보(x10~x16)."""
    rows = [
        (105, 100, 101), (95, 90, 91), (85, 80, 81),
        (72, 70, 71),            # x3 trough
        (75, 71, 74),            # x4 rebound (75 >= 70*1.05)
        *[(76, 71, 73)] * 5,     # x5~x9 box 유지
        (65, 58, 60),            # x10 close 60 < 70*0.98 → 이탈, 사이클 저점 58
        *[(62, 59, 60)] * 6,     # x11~x16
    ]
    return [_pt(i, *r) for i, r in enumerate(rows)]


def _bull_phase():
    """peak(x0=100) → 16일 조정 → x17 상향 돌파(close>110) → peak(x17=120) → 조정 유지."""
    rows = [(100, 95, 98)] + [(97, 93, 95)] * 16 + [(120, 105, 112)] + [(115, 108, 110)] * 6
    return [_pt(i, *r) for i, r in enumerate(rows)]


class FindCyclePhasesTest(unittest.TestCase):
    def test_splits_at_cycle_low_inclusive(self):
        data = _cycle()
        p1, p2, idx = bd._find_cycle_phases(data)
        self.assertEqual(idx, 10)
        self.assertEqual(p1[-1]["x"], 10)
        self.assertEqual(p2[0]["x"], 10)
        self.assertEqual(len(p1) + len(p2), len(data) + 1)


class BearBoxTest(unittest.TestCase):
    def test_completed_cycle_detects_down_bear_and_up_bull(self):
        zones = bd.detect_box_zones(_cycle(), is_last_cycle=False)
        bear = [z for z in zones if z["phase"] == "BEAR"]
        bull = [z for z in zones if z["phase"] == "BULL"]
        self.assertEqual(len(bear), 1)
        self.assertEqual((bear[0]["start_x"], bear[0]["end_x"], bear[0]["result"]), (3, 9, "DOWN"))
        self.assertEqual((bear[0]["hi"], bear[0]["lo"], bear[0]["lo_day"], bear[0]["hi_day"]), (76, 70, 3, 4))
        self.assertEqual(bear[0]["duration"], 7)
        self.assertAlmostEqual(bear[0]["range_pct"], (76 - 70) / 70 * 100)
        self.assertEqual(len(bull), 1)
        self.assertEqual((bull[0]["start_x"], bull[0]["end_x"], bull[0]["result"]), (10, 16, "UP"))

    def test_last_cycle_has_only_bear_boxes_ending_in_bottom(self):
        zones = bd.detect_box_zones(_cycle(), is_last_cycle=True)
        self.assertTrue(all(z["phase"] == "BEAR" for z in zones))
        self.assertEqual([(z["start_x"], z["end_x"], z["result"]) for z in zones], [(3, 9, "DOWN"), (10, 16, "BOTTOM")])
        self.assertTrue(all(z["cycle_min_idx"] == 16 for z in zones))

    def test_no_rebound_yields_no_bear_box(self):
        data = [_pt(i, 100 - i, 99 - i, 99.5 - i) for i in range(10)]
        self.assertEqual(bd._detect_bear_boxes(data, 9), [])

    def test_short_box_is_rejected(self):
        self.assertIsNone(bd._make_bear_zone(_cycle(), 3, 6, 76, 70, 3, 4, 10, "DOWN"))  # 4일 < 5


class BullBoxTest(unittest.TestCase):
    def test_breakout_closes_box_up_and_last_box_active(self):
        zones = bd._detect_bull_boxes(_bull_phase(), cycle_min_idx=0, is_last_cycle=True)
        self.assertEqual([(z["start_x"], z["end_x"], z["result"]) for z in zones], [(0, 16, "UP"), (17, 23, "ACTIVE")])
        self.assertEqual((zones[0]["hi"], zones[0]["lo"]), (100, 93))

    def test_last_box_is_up_when_not_last_cycle(self):
        zones = bd._detect_bull_boxes(_bull_phase(), cycle_min_idx=0, is_last_cycle=False)
        self.assertEqual(zones[-1]["result"], "UP")

    def test_no_drawdown_yields_no_bull_box(self):
        data = [_pt(i, 100 + i, 99 + i, 99.5 + i) for i in range(5)]
        self.assertEqual(bd._detect_bull_boxes(data, 0, False), [])

    def test_bull_box_hi_lo_uses_first_five_days_for_high(self):
        ph2 = [_pt(0, 10, 8, 9), _pt(1, 12, 7, 9), _pt(2, 11, 6, 9), _pt(3, 9, 7, 8), _pt(4, 9, 7, 8), _pt(5, 50, 5, 9)]
        # 고점은 진입 후 5일(0~4) 이내에서만, 저점은 전체 구간
        self.assertEqual(bd._bull_box_hi_lo(ph2, 0, 5), (12, 5, 1, 5))

    def test_short_bull_box_is_rejected(self):
        self.assertIsNone(bd._make_bull_zone(_bull_phase(), 0, 3, 100, 93, 0, 1, 0, "UP"))


class DetectBoxZonesEdgeTest(unittest.TestCase):
    def test_empty_or_single_point_returns_empty(self):
        self.assertEqual(bd.detect_box_zones([]), [])
        self.assertEqual(bd.detect_box_zones([_pt(0, 1, 1, 1)]), [])


class DetectBearBullTest(unittest.TestCase):
    def test_empty_returns_empty(self):
        self.assertEqual(bd.detect_bear_bull([]), [])

    def test_v_shape_has_bear_then_bull(self):
        closes = [100 - i * 5 for i in range(10)] + [55 + i * 5 for i in range(10)]
        data = [_pt(i, c + 1, c - 1, c) for i, c in enumerate(closes)]
        segs = bd.detect_bear_bull(data)
        self.assertEqual([s["type"] for s in segs], ["BEAR", "BULL"])
        self.assertEqual((segs[0]["start_x"], segs[0]["end_x"], segs[0]["days"]), (0, 9, 9))
        self.assertAlmostEqual(segs[0]["pct"], (55 - 100) / 100 * 100)
        self.assertAlmostEqual(segs[1]["pct"], (100 - 55) / 55 * 100)

    def test_bottom_near_edges_skips_segments(self):
        rising = [_pt(i, i + 11, i + 9, i + 10) for i in range(20)]
        self.assertEqual([s["type"] for s in bd.detect_bear_bull(rising)], ["BULL"])
        falling = [_pt(i, 31 - i, 29 - i, 30 - i) for i in range(20)]
        self.assertEqual([s["type"] for s in bd.detect_bear_bull(falling)], ["BEAR"])

    def test_zero_close_gives_zero_pct(self):
        data = [_pt(i, 1, 0, 0 if i in (0, 10) else 1) for i in range(20)]
        segs = bd.detect_bear_bull(data)
        self.assertTrue(all(s["pct"] == 0.0 for s in segs if s["start_val"] == 0))


if __name__ == "__main__":
    unittest.main()
