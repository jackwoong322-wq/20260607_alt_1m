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


def _count_response(total):
    res = fake_response(206 if total else 200)
    res.headers = {"Content-Range": f"0-0/{total}" if total else "*/0"}
    return res


class CountRowsTest(ScriptTestBase):
    def test_parses_content_range_total(self):
        self.get.return_value = _count_response(42)
        self.assertEqual(M.count_rows_supabase("coin_sub_boxes"), 42)
        kw = self.get.call_args.kwargs
        self.assertEqual((kw["headers"]["Prefer"], kw["headers"]["Range"]), ("count=exact", "0-0"))

    def test_empty_table(self):
        self.get.return_value = _count_response(0)
        self.assertEqual(M.count_rows_supabase("coin_sub_boxes"), 0)

    def test_unknown_total_raises_http_error(self):
        res = fake_response(200)
        res.headers = {"Content-Range": "0-0/*"}
        self.get.return_value = res
        with self.assertRaises(M.requests.HTTPError):
            M.count_rows_supabase("coin_sub_boxes")


class SyncTest(ScriptTestBase):
    def setUp(self):
        super().setUp()
        self.delete.return_value = fake_response(204)
        self.post.return_value = fake_response(201)
        self.get.return_value = _count_response(0)

    def test_clears_then_inserts_in_chunks_with_numpy_normalized(self):
        rows = [{"a": np.int64(i), "b": np.float64(0.5)} for i in range(M.SUPABASE_PAGE_SIZE + 1)]
        M.sync_subboxes_to_supabase(rows)
        self.assertEqual(self.post.call_count, 2)
        payload = self.post.call_args_list[0].kwargs["json"]
        self.assertIs(type(payload[0]["a"]), int)
        self.assertIs(type(payload[0]["b"]), float)
        self.assertEqual(self.delete.call_args.kwargs["headers"]["Prefer"], "return=minimal")

    def test_delete_has_filter_targeting_all_rows(self):
        # #10: 필터 없는 DELETE 는 PostgREST 가 거부 → id>0 필터로 전체 삭제 (032 와 동일)
        M.sync_subboxes_to_supabase([])
        self.assertEqual(self.delete.call_args.args[0], "https://sb.test/rest/v1/coin_sub_boxes")
        self.assertEqual(self.delete.call_args.kwargs["params"], {"id": "gt.0"})

    def test_empty_rows_only_clears(self):
        M.sync_subboxes_to_supabase([])
        self.post.assert_not_called()

    def test_delete_error_status_stops_before_insert(self):
        # #10: 삭제 실패(4xx/5xx/예상 외 2xx) 시 requests.HTTPError 로 통일, INSERT 안 함
        for status in (400, 500, 202):
            with self.subTest(status=status):
                self.post.reset_mock()
                self.delete.return_value = mock.Mock(status_code=status, text="err")
                with self.assertLogs(M.log, level="ERROR"), self.assertRaises(M.requests.HTTPError):
                    M.sync_subboxes_to_supabase([{"a": 1}])
                self.post.assert_not_called()

    def test_silent_delete_with_rows_remaining_stops_before_insert(self):
        # #10 리뷰: RLS 로 204 를 받아도 실제 삭제가 안 될 수 있음 → 남은 행이 있으면 중단
        self.get.return_value = _count_response(5)
        with self.assertLogs(M.log, level="ERROR") as cm, self.assertRaises(M.requests.HTTPError):
            M.sync_subboxes_to_supabase([{"a": 1}])
        self.assertIn("5행 남음", cm.output[-1])
        self.post.assert_not_called()

    def test_insert_failure_raises(self):
        self.post.return_value = fake_response(400)
        with self.assertRaises(M.requests.HTTPError):
            M.sync_subboxes_to_supabase([{"a": 1}])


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
