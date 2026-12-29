"""The database function that replaces rows: who may call it and which tables it accepts."""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class ReplaceRowsFunctionTest(unittest.TestCase):
    def setUp(self):
        sql = (ROOT / "supabase/012_replace_rows_function.sql").read_text(encoding="utf-8")
        self.sql = " ".join(re.sub(r"--[^\n]*", "", sql).split())

    def test_only_the_secret_key_can_call_it(self):
        name = r"public\.replace_rows\(text, jsonb, jsonb\)"
        revoke = re.search(rf"REVOKE ALL ON FUNCTION {name} FROM PUBLIC, anon, authenticated;", self.sql)
        self.assertGreater(revoke.start(), self.sql.index("CREATE OR REPLACE FUNCTION"))
        self.assertEqual(re.findall(rf"GRANT (\w+) ON FUNCTION {name} TO ([^;]+);", self.sql), [("EXECUTE", "service_role")])
        self.assertIn("SECURITY INVOKER", self.sql)
        self.assertNotIn("SECURITY DEFINER", self.sql)

    def test_it_accepts_exactly_the_tables_the_pipeline_replaces(self):
        allowed = re.search(r"p_table NOT IN \(([^)]*)\)", self.sql)[1]
        used = set()
        for script in ("021_altCycleAnalysisUsdt", "031_box_analyzer_to_supabase", "032_train_and_predict_box", "034_generate_subboxes"):
            source = (ROOT / f"01_pairUSDT/{script}.py").read_text(encoding="utf-8")
            used |= set(re.findall(r'replace_(?:rows_by_key|coin_rows_supabase|prediction_table)\((?:\s*SUPABASE_URL,\s*SUPABASE_ANON_KEY,)?\s*"(\w+)"', source))
        self.assertEqual(set(re.findall(r"'(\w+)'", allowed)), used)
        self.assertEqual(len(used), 6)


if __name__ == "__main__":
    unittest.main()
