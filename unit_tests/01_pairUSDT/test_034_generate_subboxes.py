"""034_generate_subboxes 단위 테스트 (#8). Supabase REST 는 requests mock."""
import sys
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from script_loader import fake_response, load_script_module  # noqa: E402

M = load_script_module("034_generate_subboxes.py")


class ScriptTestBase(unittest.TestCase):
    def setUp(self):
        mock.patch.object(M, "SUPABASE_URL", "https://sb.test").start()
        mock.patch.object(M, "SUPABASE_ANON_KEY", "key").start()
        self.get = mock.patch.object(M.requests, "get").start()
        self.post = mock.patch.object(M.requests, "post").start()
        self.delete = mock.patch.object(M.requests, "delete").start()

    def tearDown(self):
        mock.patch.stopall()


class HeadersAndFetchTest(ScriptTestBase):
    def test_headers_require_credentials(self):
        with mock.patch.object(M, "SUPABASE_URL", ""):
            with self.assertRaises(ValueError):
                M.get_supabase_headers()

    def test_headers_with_json(self):
        h = M.get_supabase_headers(include_json=True)
        self.assertEqual((h["apikey"], h["Authorization"], h["Content-Type"]), ("key", "Bearer key", "application/json"))
        self.assertNotIn("Content-Type", M.get_supabase_headers())

    def test_fetch_all_pages_with_range_header(self):
        self.get.side_effect = [fake_response(200, [{}] * M.SUPABASE_PAGE_SIZE), fake_response(200, [{}] * 3)]
        rows = M.fetch_all_supabase("t", "a,b", {"order": "a.asc"})
        self.assertEqual(len(rows), M.SUPABASE_PAGE_SIZE + 3)
        first, second = self.get.call_args_list
        self.assertEqual(first.kwargs["headers"]["Range"], "0-999")
        self.assertEqual(second.kwargs["headers"]["Range"], "1000-1999")
        self.assertEqual(first.kwargs["params"], {"select": "a,b", "order": "a.asc"})
        self.assertEqual(first.args[0], "https://sb.test/rest/v1/t")

    def test_fetch_raises_on_http_error(self):
        self.get.return_value = fake_response(500)
        with self.assertRaises(M.requests.HTTPError):
            M.fetch_all_supabase("t", "a")


class LoadDataTest(ScriptTestBase):
    def test_groups_cycle_rows_and_skips_invalid(self):
        cycle_rows = [
            {"coin_id": "btc", "cycle_number": 1, "days_since_peak": 0, "close_rate": 100, "high_rate": 101, "low_rate": 99},
            {"coin_id": "btc", "cycle_number": 1, "days_since_peak": 1, "close_rate": 90, "high_rate": 95, "low_rate": 85},
            {"coin_id": None, "cycle_number": 1},
            {"coin_id": "eth", "cycle_number": None},
        ]
        boxes = [{"coin_id": "btc", "cycle_number": 1, "box_index": 0}]
        with mock.patch.object(M, "fetch_all_supabase", side_effect=[cycle_rows, boxes]) as f:
            cycles, box_rows = M.load_data()
        self.assertEqual(list(cycles), ["btc"])
        self.assertEqual(cycles["btc"][1][1], {"x": 1, "close": 90.0, "high": 95.0, "low": 85.0})
        self.assertEqual(box_rows, boxes)
        self.assertEqual(f.call_args_list[1].args[2]["is_prediction"], "eq.0")


class SyncTest(ScriptTestBase):
    def test_delegates_to_replace_with_subbox_key(self):
        rows = [{"coin_id": "btc", "cycle_number": 1, "parent_box_index": 0, "sub_box_index": 0}]
        with mock.patch.object(M, "replace_rows_by_key", return_value={"updated": 0, "inserted": 1, "deleted": 0}) as rep:
            M.sync_subboxes_to_supabase(rows)
        rep.assert_called_once_with("https://sb.test", "key", "coin_sub_boxes", rows,
                                    ("coin_id", "cycle_number", "parent_box_index", "sub_box_index"))

    def test_end_to_end_replaces_and_collapses_duplicates_without_unfiltered_delete(self):
        # #10/#12: 필터 없는 DELETE 없이, 기존 중복·사라진 서브박스를 정리하고 테이블이 비는 순간이 없음
        from fake_postgrest import FakePostgrest
        from lib.common import supabase_sync

        def sb(pid, sid, upper=1.0, id_=None):
            r = {"coin_id": "btc", "cycle_number": 1, "parent_box_index": pid, "sub_box_index": sid, "upper": upper}
            return {"id": id_, **r} if id_ else r

        fake = FakePostgrest({"coin_sub_boxes": [sb(0, 0, id_=1), sb(0, 0, id_=2), sb(0, 1, id_=3), sb(5, 0, id_=4)]})
        for p in fake.patch_requests(supabase_sync.requests):
            p.start()
        M.sync_subboxes_to_supabase([sb(0, 0, upper=np.float64(9.0)), sb(0, 1, upper=8.0), sb(1, 0, upper=7.0)])
        left = sorted((r["parent_box_index"], r["sub_box_index"], r["upper"]) for r in fake.tables["coin_sub_boxes"])
        self.assertEqual(left, [(0, 0, 9.0), (0, 1, 8.0), (1, 0, 7.0)])
        deletes = [c for c in fake.calls if c[0] == "DELETE"]
        self.assertTrue(deletes and all(c[2] and c[2]["id"].startswith("in.(") for c in deletes))
        self.assertEqual([c[0] for c in fake.calls if c[0] in ("POST", "DELETE")][-1], "DELETE")

    def test_failed_write_keeps_existing_rows(self):
        from fake_postgrest import FakePostgrest
        from lib.common import supabase_sync

        fake = FakePostgrest({"coin_sub_boxes": [{"id": 1, "coin_id": "btc", "cycle_number": 1, "parent_box_index": 0, "sub_box_index": 0}]})
        fake.fail_post_after = 0
        for p in fake.patch_requests(supabase_sync.requests):
            p.start()
        with self.assertRaises(M.requests.HTTPError):
            M.sync_subboxes_to_supabase([{"coin_id": "btc", "cycle_number": 1, "parent_box_index": 0, "sub_box_index": 0}])
        self.assertEqual(len(fake.tables["coin_sub_boxes"]), 1)


class MainTest(ScriptTestBase):
    def test_detects_with_forced_active_parent_and_keeps_original_result(self):
        data = [{"x": i, "close": 1, "high": 1, "low": 1} for i in range(10)]
        boxes = [
            {"coin_id": "btc", "cycle_number": 1, "box_index": 0, "phase": "BEAR", "result": "DOWN", "start_x": 0, "end_x": 9},
            {"coin_id": "eth", "cycle_number": 1, "box_index": 0, "phase": "BEAR", "result": "DOWN", "start_x": 0, "end_x": 9},
        ]
        sb = {"sub_box_index": 0, "sub_box_label": "A", "start_x": 0, "end_x": 5, "upper": 2, "lower": 1,
              "duration": 6, "range_pct": 100.0, "is_completed": 1}
        with mock.patch.object(M, "load_data", return_value=({"btc": {1: data}}, boxes)), \
             mock.patch.object(M, "detect_sub_boxes", return_value=[sb]) as detect, \
             mock.patch.object(M, "sync_subboxes_to_supabase") as sync:
            M.main()
        detect.assert_called_once()
        self.assertEqual(detect.call_args.args[1]["result"], "ACTIVE")
        self.assertEqual(detect.call_args.kwargs, {"min_duration": 5, "breakout_buffer_pct": 0.75})
        rows = sync.call_args.args[0]
        self.assertEqual(len(rows), 1)  # eth 는 데이터 없음 → 건너뜀
        self.assertEqual((rows[0]["parent_result"], rows[0]["sub_box_label"], rows[0]["coin_id"]), ("DOWN", "A", "btc"))


if __name__ == "__main__":
    unittest.main()
