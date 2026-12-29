"""What replace_rows_by_key reports when another run writes the same table meanwhile."""
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from fake_postgrest import FakePostgrest  # noqa: E402

from lib.common import supabase_sync as ss

KEYS = ("coin_id", "box_index")


def box(index, coin="btc", **extra):
    return {"coin_id": coin, "box_index": index, **extra}


class ReplacedKeysTest(unittest.TestCase):
    def setUp(self):
        self.addCleanup(mock.patch.stopall)
        self.fake = FakePostgrest({"car": [{"id": 1, **box(0)}, {"id": 2, **box(1)}, {"id": 3, **box(9)}, {"id": 4, **box(0, "eth")}]})
        self.after_delete = lambda rows: rows
        for patcher in self.fake.patch_requests(ss.requests):
            patcher.start()
        delete = ss.requests.delete.side_effect

        def delete_then_other_run(*args, **kwargs):
            result = delete(*args, **kwargs)
            self.fake.tables["car"] = self.after_delete(self.fake.tables["car"])
            return result

        ss.requests.delete.side_effect = delete_then_other_run

    def replace(self, **options):
        return ss.replace_rows_by_key("https://sb.test", "key", "car", [box(0), box(1)], KEYS, {"coin_id": "eq.btc"}, **options)

    def test_the_expected_keys_pass(self):
        self.assertEqual(self.replace(), {"updated": 2, "inserted": 0, "deleted": 1})

    def test_an_updated_row_deleted_by_another_run_is_reported_even_with_the_same_count(self):
        # The other run deletes box 1, which this run has just updated, and adds box 7.
        self.after_delete = lambda rows: [r for r in rows if r["id"] != 2] + [{"id": 8, **box(7)}]
        with self.assertLogs(ss.log, level="ERROR"), self.assertRaises(ss.SupabaseSyncError) as error:
            self.replace()
        self.assertIn("('btc', 1)", str(error.exception))
        self.assertIn("('btc', 7)", str(error.exception))

    def test_a_repeated_or_empty_key_is_reported(self):
        for extra in (box(1), box(None)):
            with self.subTest(extra=extra):
                self.setUp()
                self.after_delete = lambda rows, extra=extra: [r for r in rows if r["id"] != 1] + [{"id": 8, **extra}]
                with self.assertLogs(ss.log, level="ERROR"), self.assertRaises(ss.SupabaseSyncError):
                    self.replace()
                mock.patch.stopall()

    def test_the_check_can_be_skipped(self):
        self.after_delete = lambda rows: []
        self.assertEqual(self.replace(verify=False)["deleted"], 1)


if __name__ == "__main__":
    unittest.main()
