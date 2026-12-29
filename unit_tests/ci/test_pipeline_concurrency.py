"""The pipelines write the same tables, so GitHub must not run them at the same time."""
import unittest
from pathlib import Path

import yaml

WORKFLOWS = Path(__file__).resolve().parents[2] / ".github" / "workflows"


class PipelineConcurrencyTest(unittest.TestCase):
    def test_every_pipeline_waits_in_one_queue(self):
        settings = {path.name: yaml.safe_load(path.read_text(encoding="utf-8")).get("concurrency") for path in WORKFLOWS.glob("pipeline-*.yml")}
        self.assertGreaterEqual(len(settings), 2)
        for name, concurrency in settings.items():
            with self.subTest(name):
                # A fixed group for every branch, and a running job is never stopped halfway through its writes.
                self.assertEqual(concurrency, {"group": "supabase-pipeline", "cancel-in-progress": False})


if __name__ == "__main__":
    unittest.main()
