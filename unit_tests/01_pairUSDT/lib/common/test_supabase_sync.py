"""lib.common.supabase_sync 단위 테스트 (#12). 메모리 PostgREST fake 사용."""
import sys
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from fake_postgrest import FakePostgrest  # noqa: E402

from lib.common import supabase_sync as ss

URL, KEY = "https://sb.test", "key"
KEYS = ("coin_id", "cycle_number", "box_index")


def _row(coin, cyc, idx, hi=1.0, **kw):
    return {"coin_id": coin, "cycle_number": cyc, "box_index": idx, "hi": hi, "is_prediction": 0, **kw}


class SyncTestBase(unittest.TestCase):
    def make(self, tables):
        self.fake = FakePostgrest(tables)
        for p in self.fake.patch_requests(ss.requests):
            p.start()
        return self.fake

    def tearDown(self):
        mock.patch.stopall()

    def rows(self, table):
        return sorted(self.fake.tables.get(table, []), key=lambda r: r["id"])


class BasicsTest(unittest.TestCase):
    def test_headers(self):
        h = ss.headers("k", include_json=True, prefer="return=minimal")
        self.assertEqual(h, {"apikey": "k", "Authorization": "Bearer k", "Content-Type": "application/json", "Prefer": "return=minimal"})
        with self.assertRaises(ValueError):
            ss.headers("")

    def test_table_url_requires_base(self):
        with self.assertRaises(ValueError):
            ss._table_url("", "t")
        self.assertEqual(ss._table_url("https://x/", "t"), "https://x/rest/v1/t")

    def test_normalize_value(self):
        self.assertIs(type(ss.normalize_value(np.int64(3))), int)
        self.assertEqual(ss.normalize_value("a"), "a")

    def test_normalize_value_non_finite_to_none(self):
        # #16: 032 에만 있던 NaN/inf → None 정규화를 공용 헬퍼로 이동 (모든 스크립트 적용)
        for v in (float("nan"), float("inf"), -float("inf"), np.float64("nan")):
            with self.subTest(v=v):
                self.assertIsNone(ss.normalize_value(v))
        self.assertEqual(ss.normalize_value(1.5), 1.5)

    def test_http_error_includes_response_body(self):
        res = mock.Mock(ok=False, status_code=400, text='{"message":"null value in column \"phase\""}')
        with self.assertRaises(ss.requests.HTTPError) as err:
            ss._raise_for_status(res, "coin_analysis_results", "insert/upsert")
        self.assertIn("phase", str(err.exception))
        self.assertIn("coin_analysis_results", str(err.exception))


class FetchAndDeleteTest(SyncTestBase):
    def test_fetch_all_pages_until_empty_page(self):
        self.make({"t": [{"id": i, "v": i} for i in range(1, 2502)]})
        rows = ss.fetch_all(URL, KEY, "t", "id")
        self.assertEqual(len(rows), 2501)
        gets = [c for c in self.fake.calls if c[0] == "GET"]
        self.assertEqual(len(gets), 4)  # 1000 + 1000 + 501 + 빈 페이지
        self.assertEqual(gets[0][2]["order"], "id.asc")

    def test_fetch_all_survives_server_max_rows_smaller_than_page(self):
        # #12 리뷰: 서버 max-rows(예: 100) < PAGE_SIZE 여도 '짧은 페이지'에서 멈추지 않음
        self.make({"t": [{"id": i} for i in range(1, 251)]})
        self.fake.page_size = 100
        self.assertEqual([r["id"] for r in ss.fetch_all(URL, KEY, "t", "id")], list(range(1, 251)))

    def test_fetch_all_is_ordered_by_id(self):
        self.make({"t": [{"id": 3}, {"id": 1}, {"id": 2}]})
        self.assertEqual([r["id"] for r in ss.fetch_all(URL, KEY, "t", "id")], [1, 2, 3])

    def test_caller_order_gets_id_tiebreaker(self):
        # #16 리뷰: 호출자 정렬(coin_id 등)이 고유하지 않으면 페이지 순서가 흔들림 → id 를 마지막 기준으로 추가
        self.make({"t": [{"id": i, "coin_id": "a"} for i in range(1, 251)]})
        self.fake.page_size = 100
        rows = ss.fetch_all(URL, KEY, "t", "id", {"order": "coin_id.asc"})
        self.assertEqual([r["id"] for r in rows], list(range(1, 251)))
        self.assertEqual(self.fake.calls[0][2]["order"], "coin_id.asc,id.asc")

    def test_caller_order_with_id_is_kept(self):
        self.make({"t": [{"id": 1}]})
        ss.fetch_all(URL, KEY, "t", "id", {"order": "id.desc"})
        self.assertEqual(self.fake.calls[0][2]["order"], "id.desc")

    def test_count_rows_uses_exact_count(self):
        self.make({"t": [{"id": i, "coin_id": "a" if i % 2 else "b"} for i in range(1, 11)]})
        self.assertEqual(ss.count_rows(URL, KEY, "t"), 10)
        self.assertEqual(ss.count_rows(URL, KEY, "t", {"coin_id": "eq.a"}), 5)
        self.assertEqual(ss.count_rows(URL, KEY, "t", {"coin_id": "eq.zzz"}), 0)

    def test_count_rows_without_total_raises(self):
        self.make({"t": []})
        res = mock.Mock(status_code=200, headers={"Content-Range": "0-0/*"})
        with mock.patch.object(ss.requests, "get", return_value=res):
            with self.assertRaises(ss.SupabaseSyncError):
                ss.count_rows(URL, KEY, "t")

    def test_fetch_all_with_scope(self):
        self.make({"t": [{"id": 1, "coin_id": "a"}, {"id": 2, "coin_id": "b"}]})
        self.assertEqual(ss.fetch_all(URL, KEY, "t", "id", {"coin_id": "eq.b"}), [{"id": 2}])

    def test_delete_ids_in_chunks(self):
        self.make({"t": [{"id": i} for i in range(1, 451)]})
        self.assertEqual(ss.delete_ids(URL, KEY, "t", range(1, 451)), 450)
        self.assertEqual(self.fake.tables["t"], [])
        self.assertEqual(sum(1 for c in self.fake.calls if c[0] == "DELETE"), 3)


class ReplaceRowsTest(SyncTestBase):
    def test_inserts_into_empty_table(self):
        self.make({})
        stats = ss.replace_rows_by_key(URL, KEY, "car", [_row("btc", 1, 0), _row("btc", 1, 1)], KEYS)
        self.assertEqual(stats, {"updated": 0, "inserted": 2, "deleted": 0})
        self.assertEqual(len(self.rows("car")), 2)

    def test_updates_matched_rows_in_place_and_keeps_ids(self):
        self.make({"car": [{"id": 10, **_row("btc", 1, 0, hi=1.0)}, {"id": 11, **_row("btc", 1, 1, hi=1.0)}]})
        stats = ss.replace_rows_by_key(URL, KEY, "car", [_row("btc", 1, 0, hi=5.0), _row("btc", 1, 1, hi=6.0)], KEYS)
        self.assertEqual(stats, {"updated": 2, "inserted": 0, "deleted": 0})
        self.assertEqual([(r["id"], r["hi"]) for r in self.rows("car")], [(10, 5.0), (11, 6.0)])
        prefer = [c[2] for c in self.fake.calls if c[0] == "POST"]
        self.assertEqual(prefer, ["resolution=merge-duplicates,return=minimal"])

    def test_mixed_update_insert_and_stale_delete(self):
        self.make({"car": [{"id": 1, **_row("btc", 1, 0)}, {"id": 2, **_row("btc", 1, 1)}, {"id": 3, **_row("btc", 1, 2)}]})
        stats = ss.replace_rows_by_key(URL, KEY, "car", [_row("btc", 1, 0, hi=9.0), _row("btc", 1, 5)], KEYS)
        self.assertEqual(stats, {"updated": 1, "inserted": 1, "deleted": 2})
        self.assertEqual(sorted(r["box_index"] for r in self.rows("car")), [0, 5])

    def test_existing_duplicates_are_collapsed(self):
        self.make({"car": [{"id": 1, **_row("btc", 1, 0)}, {"id": 2, **_row("btc", 1, 0)}, {"id": 3, **_row("btc", 1, 0)}]})
        stats = ss.replace_rows_by_key(URL, KEY, "car", [_row("btc", 1, 0, hi=7.0)], KEYS)
        self.assertEqual(stats["deleted"], 2)
        self.assertEqual([(r["id"], r["hi"]) for r in self.rows("car")], [(1, 7.0)])

    def test_scope_leaves_other_rows_untouched(self):
        self.make({"car": [{"id": 1, **_row("btc", 1, 0)}, {"id": 2, **_row("btc", 1, 0, is_prediction=1)}, {"id": 3, **_row("eth", 1, 0)}]})
        ss.replace_rows_by_key(URL, KEY, "car", [], KEYS, {"coin_id": "eq.btc", "is_prediction": "eq.0"})
        self.assertEqual([r["id"] for r in self.rows("car")], [2, 3])

    def test_numpy_keys_match_existing(self):
        self.make({"car": [{"id": 1, **_row("btc", 1, 0)}]})
        stats = ss.replace_rows_by_key(URL, KEY, "car", [_row("btc", np.int64(1), np.int64(0), hi=np.float64(2.0))], KEYS)
        self.assertEqual(stats["updated"], 1)
        self.assertIs(type(self.rows("car")[0]["hi"]), float)

    def test_empty_or_nan_key_rejected_before_any_write(self):
        self.make({})
        for bad in (None, float("nan"), np.nan):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                ss.replace_rows_by_key(URL, KEY, "car", [_row("btc", 1, bad)], KEYS)
        self.assertEqual(self.fake.calls, [])

    def test_duplicate_new_keys_rejected_before_any_write(self):
        self.make({})
        with self.assertRaises(ValueError):
            ss.replace_rows_by_key(URL, KEY, "car", [_row("btc", 1, 0), _row("btc", 1, 0)], KEYS)
        self.assertEqual(self.fake.calls, [])

    def test_failed_write_keeps_previous_rows(self):
        # 삭제→삽입과 달리, 쓰기 도중 실패해도 기존 행이 남아 테이블이 비지 않음
        self.make({"car": [{"id": 1, **_row("btc", 1, 0)}, {"id": 2, **_row("btc", 1, 1)}]})
        self.fake.fail_post_after = 0
        with self.assertRaises(ss.requests.HTTPError):
            ss.replace_rows_by_key(URL, KEY, "car", [_row("btc", 1, 0, hi=3.0), _row("btc", 1, 9)], KEYS)
        self.assertEqual(len(self.rows("car")), 2)
        self.assertFalse(any(c[0] == "DELETE" for c in self.fake.calls))

    def test_silently_ignored_delete_fails_verification(self):
        self.make({"car": [{"id": 1, **_row("btc", 1, 0)}, {"id": 2, **_row("btc", 1, 1)}]})
        self.fake.ignore_deletes = True
        with self.assertLogs(ss.log, level="ERROR"), self.assertRaises(ss.SupabaseSyncError):
            ss.replace_rows_by_key(URL, KEY, "car", [_row("btc", 1, 0)], KEYS)

    def test_verify_can_be_skipped(self):
        self.make({"car": [{"id": 1, **_row("btc", 1, 0)}, {"id": 2, **_row("btc", 1, 1)}]})
        self.fake.ignore_deletes = True
        ss.replace_rows_by_key(URL, KEY, "car", [_row("btc", 1, 0)], KEYS, verify=False)

    def test_large_sets_are_chunked(self):
        existing = [{"id": i + 1, **_row("btc", 1, i)} for i in range(1500)]
        self.make({"car": existing})
        new = [_row("btc", 1, i, hi=2.0) for i in range(1200)] + [_row("btc", 2, i) for i in range(300)]
        stats = ss.replace_rows_by_key(URL, KEY, "car", new, KEYS)
        self.assertEqual(stats, {"updated": 1200, "inserted": 300, "deleted": 300})
        self.assertEqual(len(self.rows("car")), 1500)


    def test_existing_rows_with_empty_key_are_treated_as_stale(self):
        # #16: DB 에 키가 비어 있는 옛 행이 있어도 오류 없이 삭제 대상으로 처리 (경고 로그)
        self.make({"car": [{"id": 1, **_row("btc", 1, None)}, {"id": 2, **_row("btc", 1, 0)}]})
        with self.assertLogs(ss.log, level="WARNING") as cm:
            stats = ss.replace_rows_by_key(URL, KEY, "car", [_row("btc", 1, 0, hi=4.0)], KEYS)
        self.assertIn("비어 있는 기존 행 1개", "\n".join(cm.output))
        self.assertEqual(stats, {"updated": 1, "inserted": 0, "deleted": 1})
        self.assertEqual([(r["id"], r["hi"]) for r in self.rows("car")], [(2, 4.0)])


class NonFiniteTest(SyncTestBase):
    def test_nan_rejected_by_default_before_any_request(self):
        # #16 리뷰: 021/031/034 는 NaN 이 조용히 null 로 저장되지 않도록 기본 거부
        self.make({})
        for fn in (lambda r: ss.replace_rows_by_key(URL, KEY, "car", r, KEYS),
                   lambda r: ss.replace_rows_append(URL, KEY, "car", r),
                   lambda r: ss.replace_rows(URL, KEY, "car", r, KEYS)):
            with self.assertRaises(ValueError) as err:
                fn([_row("btc", 1, 0, hi=float("nan"))])
            self.assertIn("hi", str(err.exception))
        self.assertEqual(self.fake.calls, [])

    def test_nan_to_null_opt_in(self):
        self.make({})
        ss.replace_rows(URL, KEY, "car", [_row("btc", 1, 0, hi=np.float64("inf"))], KEYS, nan_to_null=True)
        self.assertIsNone(self.rows("car")[0]["hi"])
        ss.replace_rows_append(URL, KEY, "t2", [{"v": float("nan")}], nan_to_null=True)
        self.assertIsNone(self.fake.tables["t2"][0]["v"])

    def test_select_error_includes_body(self):
        res = mock.Mock(ok=False, status_code=400, text='{"message":"column car.box_idx does not exist"}')
        with mock.patch.object(ss.requests, "get", return_value=res):
            with self.assertRaises(ss.requests.HTTPError) as err:
                ss.fetch_all(URL, KEY, "car", "id")
        self.assertIn("box_idx", str(err.exception))


class AppendAndAutoTest(SyncTestBase):
    def test_keys_are_clean(self):
        self.assertTrue(ss.keys_are_clean([_row("a", 1, 0), _row("a", 1, 1)], KEYS))
        self.assertFalse(ss.keys_are_clean([_row("a", 1, 0), _row("a", 1, 0)], KEYS))
        self.assertFalse(ss.keys_are_clean([_row("a", 1, None)], KEYS))
        self.assertTrue(ss.keys_are_clean([], KEYS))

    def test_append_inserts_new_then_deletes_old_within_scope(self):
        self.make({"t": [{"id": 1, "coin_id": "a", "v": 1}, {"id": 2, "coin_id": "a", "v": 2}, {"id": 3, "coin_id": "b", "v": 3}]})
        stats = ss.replace_rows_append(URL, KEY, "t", [{"coin_id": "a", "v": 9}] * 3, {"coin_id": "eq.a"})
        self.assertEqual(stats, {"updated": 0, "inserted": 3, "deleted": 2})
        rows = self.rows("t")
        self.assertEqual(sorted(r["v"] for r in rows if r["coin_id"] == "a"), [9, 9, 9])
        self.assertTrue(any(r["id"] == 3 for r in rows))
        writes = [c[0] for c in self.fake.calls if c[0] in ("POST", "DELETE")]
        self.assertEqual(writes, ["POST", "DELETE"])  # 선삽입 → 삭제

    def test_append_with_empty_rows_clears_scope(self):
        self.make({"t": [{"id": 1, "v": 1}]})
        self.assertEqual(ss.replace_rows_append(URL, KEY, "t", []), {"updated": 0, "inserted": 0, "deleted": 1})
        self.assertEqual(self.fake.tables["t"], [])

    def test_append_insert_failure_keeps_old_rows(self):
        self.make({"t": [{"id": 1, "v": 1}]})
        self.fake.fail_post_after = 0
        with self.assertRaises(ss.requests.HTTPError):
            ss.replace_rows_append(URL, KEY, "t", [{"v": 2}])
        self.assertEqual([r["id"] for r in self.fake.tables["t"]], [1])

    def test_append_verification_failure(self):
        self.make({"t": [{"id": 1, "v": 1}]})
        self.fake.ignore_deletes = True
        with self.assertLogs(ss.log, level="ERROR"), self.assertRaises(ss.SupabaseSyncError):
            ss.replace_rows_append(URL, KEY, "t", [{"v": 2}])

    def test_replace_rows_uses_upsert_when_keys_clean(self):
        self.make({"car": [{"id": 5, **_row("btc", 1, 0)}]})
        stats = ss.replace_rows(URL, KEY, "car", [_row("btc", 1, 0, hi=3.0)], KEYS)
        self.assertEqual(stats["updated"], 1)
        self.assertEqual(self.rows("car")[0]["id"], 5)

    def test_replace_rows_falls_back_to_append_on_duplicate_keys(self):
        self.make({"car": [{"id": 5, **_row("btc", 1, 0)}]})
        with self.assertLogs(ss.log, level="WARNING") as cm:
            stats = ss.replace_rows(URL, KEY, "car", [_row("btc", 1, 0), _row("btc", 1, 0)], KEYS)
        self.assertIn("append", cm.output[0])
        self.assertIn("중복 1개", cm.output[0])
        self.assertEqual(stats, {"updated": 0, "inserted": 2, "deleted": 1})
        self.assertEqual(len(self.rows("car")), 2)


if __name__ == "__main__":
    unittest.main()
