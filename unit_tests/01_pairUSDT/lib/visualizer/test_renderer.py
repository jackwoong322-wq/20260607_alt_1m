"""lib.visualizer.renderer 단위 테스트 (#8)."""
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from lib.visualizer import renderer

TEMPLATE = (
    '<link href="chart.css">\n'
    "<script>var ALL_DATA = __CHART_DATA__;</script>\n"
    '<script type="module" src="dist/chart.js"></script>\n'
    '<script src="../pairUSDT/template_script.js"></script>'
)


class RewriteDistImportsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_appends_version_to_relative_imports(self):
        f = self.dir / "a.js"
        f.write_text("import x from './b.js';\nimport y from \"./c.js\";\n", encoding="utf-8")
        renderer.rewrite_dist_imports(self.dir, 7)
        text = f.read_text(encoding="utf-8")
        self.assertIn("from './b.js?v=7'", text)
        self.assertIn('from "./c.js?v=7"', text)

    def test_leaves_files_without_relative_imports_untouched(self):
        f = self.dir / "a.js"
        f.write_text("import React from 'react';\n", encoding="utf-8")
        before = f.stat().st_mtime_ns
        renderer.rewrite_dist_imports(self.dir, 7)
        self.assertEqual(f.read_text(encoding="utf-8"), "import React from 'react';\n")
        self.assertEqual(f.stat().st_mtime_ns, before)

    def test_ignores_non_js_files(self):
        f = self.dir / "a.txt"
        f.write_text("from './b.js'", encoding="utf-8")
        renderer.rewrite_dist_imports(self.dir, 7)
        self.assertEqual(f.read_text(encoding="utf-8"), "from './b.js'")


class GenerateHtmlTest(unittest.TestCase):
    def setUp(self):
        self.patcher = mock.patch.object(Path, "read_text", return_value=TEMPLATE)
        self.patcher.start()

    def tearDown(self):
        self.patcher.stop()

    def test_injects_json_without_ascii_escape(self):
        html = renderer.generate_html({"btc": {"name": "비트코인"}}, script_version=1)
        self.assertIn('{"btc": {"name": "비트코인"}}', html)
        self.assertNotIn("__CHART_DATA__", html)

    def test_inserts_console_script_before_module(self):
        html = renderer.generate_html({}, script_version=1)
        self.assertLess(html.index("[예측 데이터]"), html.index('<script type="module"'))

    def test_rewrites_asset_paths_with_version(self):
        html = renderer.generate_html({}, script_version=42)
        self.assertIn('href="templates/chart.css"', html)
        self.assertIn('src="templates/dist/chart.js?v=42"', html)
        self.assertIn("./pairUSDT/template_script.js", html)

    def test_defaults_version_to_current_time(self):
        with mock.patch.object(renderer.time, "time", return_value=1234.9):
            html = renderer.generate_html({})
        self.assertIn("chart.js?v=1234", html)


if __name__ == "__main__":
    unittest.main()
