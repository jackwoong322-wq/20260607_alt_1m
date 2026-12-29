"""Replacing rows through the database function, and what is checked when it is not installed."""
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from fake_postgrest import FakePostgrest, _res  # noqa: E402

from lib.common import supabase_sync as ss

URL, KEYS = "https://sb.test", ("coin_id", "day")
SCOPE = {"coin_id": "eq.btc"}


def row(day, coin="btc", value=1.0):
    return {"coin_id": coin, "day": day, "value": value}


class ReplaceFunctionTest(unittest.TestCase):
    def setUp(self):
        self.addCleanup(mock.patch.stopall)
        self.fake = FakePostgrest({"t": [{"id": 1, **row(1)}, {"id": 2, **row(2)}]})
        for patcher in self.fake.patch_requests(ss.requests):
            patcher.start()
        self.sent = []
        self.answer = _res(200, {"inserted": 2, "deleted": 5})

        def answer(body):
            self.sent.append(body)
            return self.answer

        self.fake.rpc["replace_rows"] = answer

    def test_everything_is_sent_in_one_request(self):
        for replace in (ss.replace_rows, ss.replace_rows_by_key):
            with self.subTest(replace=replace.__name__):
                self.sent.clear()
                stats = replace(URL, "key", "t", [row(1), row(3, value=float("nan"))], KEYS, SCOPE, nan_to_null=True)
                self.assertEqual(stats, {"updated": 0, "inserted": 2, "deleted": 5})
                self.assertEqual(self.sent, [{"p_table": "t", "p_rows": [row(1), row(3, value=None)], "p_scope": {"coin_id": "btc"}}])
        self.assertEqual(ss.requests.post.call_args.args[0], "https://sb.test/rest/v1/rpc/replace_rows")
        self.assertEqual(self.fake.calls, [])  # No separate read, insert or delete another run could slip between.

    def test_repeated_keys_and_a_whole_table_also_use_the_function(self):
        with self.assertLogs(ss.log, level="WARNING"):
            ss.replace_rows(URL, "key", "t", [row(1), row(1)], KEYS)
        self.assertEqual(self.sent, [{"p_table": "t", "p_rows": [row(1), row(1)], "p_scope": {}}])
        self.assertEqual(self.fake.calls, [])

    def test_a_failure_in_the_database_does_not_fall_back(self):
        for status, body in ((400, {"code": "P0001"}), (404, {"code": "42P01"}), (500, None)):
            with self.subTest(status=status):
                self.answer = _res(status, body)
                with self.assertRaises(ss.requests.HTTPError):
                    ss.replace_rows(URL, "key", "t", [row(1)], KEYS)
        self.assertEqual(self.fake.calls, [])

    def test_only_equality_can_limit_the_rows(self):
        with self.assertRaisesRegex(ValueError, "gt.5"):
            ss.replace_rows(URL, "key", "t", [row(1)], KEYS, {"day": "gt.5"})
        self.assertEqual((self.sent, self.fake.calls), ([], []))

    def test_a_dot_in_the_limiting_value_is_kept(self):
        ss.replace_rows(URL, "key", "t", [], KEYS, {"coin_id": "eq.a.b"})
        self.assertEqual(self.sent[0]["p_scope"], {"coin_id": "a.b"})

    def test_bad_rows_are_refused_before_sending(self):
        for rows in ([row(1, value=float("inf"))], [row(1), row(1)]):
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                ss.replace_rows_by_key(URL, "key", "t", rows, KEYS)
        self.assertEqual(self.sent, [])


class WithoutFunctionTest(unittest.TestCase):
    def setUp(self):
        self.addCleanup(mock.patch.stopall)
        self.fake = FakePostgrest({"t": [{"id": 1, **row(1)}]})
        for patcher in self.fake.patch_requests(ss.requests):
            patcher.start()

    def replace(self, rows, **options):
        with self.assertLogs(ss.log, level="WARNING") as logs:
            try:
                return ss.replace_rows(URL, "key", "t", rows, KEYS, **options)
            finally:
                self.logs = "\n".join(logs.output)

    def other_run(self, change):
        delete = ss.requests.delete.side_effect

        def delete_then_change(*args, **kwargs):
            result = delete(*args, **kwargs)
            self.fake.tables["t"] = change(self.fake.tables["t"])
            return result

        ss.requests.delete.side_effect = delete_then_change

    def test_the_missing_function_is_reported_and_rows_are_still_replaced(self):
        self.assertEqual(self.replace([row(2)]), {"updated": 0, "inserted": 1, "deleted": 1})
        self.assertIn("012_replace_rows_function.sql", self.logs)
        self.assertEqual([r["day"] for r in self.fake.tables["t"]], [2])

    def test_repeated_and_empty_keys_are_accepted_when_all_of_them_are_stored(self):
        self.assertEqual(self.replace([row(1), row(1), row(None)])["inserted"], 3)

    def test_a_different_key_is_reported_even_with_the_same_count(self):
        self.other_run(lambda rows: [*rows[:-1], {"id": 99, **row(7)}])
        for rows in ([row(1), row(1)], [row(1), row(None)]):
            with self.subTest(rows=rows), self.assertRaisesRegex(ss.SupabaseSyncError, r"\('btc', 7\)"):
                self.replace(rows)


if __name__ == "__main__":
    unittest.main()
