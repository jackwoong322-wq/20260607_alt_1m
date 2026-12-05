"""GitHub Actions 워크플로 회귀 테스트 (#2).

pipeline-analyze.yml / pipeline-predict.yml 을 실제로 파싱하여
액션 런타임(node24 이상), 파이썬 설정, 캐시 경로, 트리거, 실행 스크립트를 검증한다.
의존성: pyyaml (requirements_test.txt)
"""
import functools
import posixpath
import re
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
WF_DIR = ROOT / ".github" / "workflows"
ANALYZE = WF_DIR / "pipeline-analyze.yml"
PREDICT = WF_DIR / "pipeline-predict.yml"
WORKFLOWS = (ANALYZE, PREDICT)

# 각 액션이 node24 로 전환된 첫 메이저 (이보다 낮으면 node20 이하 → deprecated 경고)
MIN_NODE24_MAJOR = {
    "actions/checkout": 5,
    "actions/setup-python": 6,
}


@functools.lru_cache(maxsize=None)
def load(path):
    with open(path, encoding="utf-8") as f:
        return yaml.safe_load(f)


def triggers(wf):
    """'on' 을 dict 로 정규화. PyYAML(YAML 1.1)은 'on' 키를 True 로 파싱한다."""
    on = wf.get("on", wf.get(True))
    if isinstance(on, str):
        return {on: None}
    if isinstance(on, list):
        return {k: None for k in on}
    return on or {}


def steps(wf):
    return [s for job in wf["jobs"].values() for s in job.get("steps", [])]


def uses_map(wf):
    out = {}
    for s in steps(wf):
        if "uses" in s:
            name, ref = s["uses"].split("@", 1)
            out[name] = ref
    return out


def major_of(ref):
    """'v7' / 'v7.0.1' → 7. 커밋 SHA 등 메이저를 알 수 없으면 None."""
    m = re.fullmatch(r"v(\d+)(?:\.\d+){0,2}", ref)
    return int(m.group(1)) if m else None


def setup_python_with(wf):
    for s in steps(wf):
        if s.get("uses", "").startswith("actions/setup-python@"):
            return s.get("with", {})
    raise AssertionError("setup-python step not found")


def working_dir(wf):
    jobs = list(wf["jobs"].values())
    assert len(jobs) == 1, "single job expected"
    return jobs[0].get("defaults", {}).get("run", {}).get("working-directory", ".")


def python_scripts(wf):
    return [s["run"].split()[1] for s in steps(wf) if s.get("run", "").startswith("python ")]


def cron_minutes(expr):
    """'M H * * *' 형식의 고정 시각을 하루 중 분으로 변환."""
    fields = expr.split()
    assert len(fields) == 5 and fields[0].isdigit() and fields[1].isdigit(), f"fixed-time cron expected: {expr!r}"
    return int(fields[1]) * 60 + int(fields[0])


class WorkflowStructureTest(unittest.TestCase):
    def test_files_exist_and_parse(self):
        for path in WORKFLOWS:
            with self.subTest(path.name):
                self.assertTrue(path.is_file())
                self.assertIsInstance(load(path), dict)
                self.assertTrue(load(path).get("name"))

    def test_checkout_runs_before_setup_python(self):
        for path in WORKFLOWS:
            with self.subTest(path.name):
                names = [s["uses"].split("@")[0] for s in steps(load(path)) if "uses" in s]
                self.assertLess(names.index("actions/checkout"), names.index("actions/setup-python"))


class ActionRuntimeTest(unittest.TestCase):
    def test_required_actions_present(self):
        for path in WORKFLOWS:
            with self.subTest(path.name):
                self.assertLessEqual(set(MIN_NODE24_MAJOR), set(uses_map(load(path))))

    def test_actions_on_node24_or_later(self):
        for path in WORKFLOWS:
            for name, ref in uses_map(load(path)).items():
                if name not in MIN_NODE24_MAJOR:
                    continue
                with self.subTest(f"{path.name}:{name}@{ref}"):
                    major = major_of(ref)
                    if major is None:  # SHA 고정은 메이저 판별 불가 → 형식만 확인
                        self.assertRegex(ref, r"^[0-9a-f]{40}$")
                    else:
                        self.assertGreaterEqual(major, MIN_NODE24_MAJOR[name], f"{name}@{ref} runs on node20 or older")

    def test_major_of_parses_tags(self):
        self.assertEqual(major_of("v7"), 7)
        self.assertEqual(major_of("v7.0.1"), 7)
        self.assertIsNone(major_of("a" * 40))


class SetupPythonTest(unittest.TestCase):
    def test_python_version_is_311(self):
        for path in WORKFLOWS:
            with self.subTest(path.name):
                self.assertEqual(str(setup_python_with(load(path))["python-version"]), "3.11")

    def test_pip_cache_and_dependency_file_exists(self):
        for path in WORKFLOWS:
            with self.subTest(path.name):
                w = setup_python_with(load(path))
                self.assertEqual(w.get("cache"), "pip")
                self.assertTrue((ROOT / w["cache-dependency-path"]).is_file())

    def test_no_removed_pip_install_input(self):
        # setup-python v7 에서 pip-install 입력 제거됨
        for path in WORKFLOWS:
            with self.subTest(path.name):
                self.assertNotIn("pip-install", setup_python_with(load(path)))

    def test_install_step_uses_same_requirements_as_cache(self):
        for path in WORKFLOWS:
            with self.subTest(path.name):
                wf = load(path)
                dep = setup_python_with(wf)["cache-dependency-path"]
                installs = [s["run"] for s in steps(wf) if "pip install" in s.get("run", "")]
                self.assertTrue(installs, "pip install step missing")
                req = installs[0].split("-r", 1)[1].split()[0]
                resolved = posixpath.normpath(posixpath.join(working_dir(wf), req))
                self.assertEqual(resolved, posixpath.normpath(dep))


class TriggerTest(unittest.TestCase):
    def test_triggers_are_schedule_and_dispatch_only(self):
        for path in WORKFLOWS:
            with self.subTest(path.name):
                self.assertEqual(set(triggers(load(path))), {"schedule", "workflow_dispatch"})

    def test_triggers_normalizes_scalar_and_list(self):
        self.assertEqual(set(triggers({True: "push"})), {"push"})
        self.assertEqual(set(triggers({"on": ["schedule", "push"]})), {"schedule", "push"})

    def test_predict_scheduled_after_analyze(self):
        a = cron_minutes(triggers(load(ANALYZE))["schedule"][0]["cron"])
        p = cron_minutes(triggers(load(PREDICT))["schedule"][0]["cron"])
        gap = (p - a) % (24 * 60)  # 자정 넘김 허용
        self.assertTrue(0 < gap <= 180, f"predict should run within 3h after analyze (gap={gap}m)")


class ScriptTest(unittest.TestCase):
    def test_analyze_runs_012_021_031_in_order(self):
        self.assertEqual([s[:3] for s in python_scripts(load(ANALYZE))], ["012", "021", "031"])

    def test_referenced_scripts_exist(self):
        for path in WORKFLOWS:
            wf = load(path)
            scripts = python_scripts(wf)
            self.assertTrue(scripts)
            for s in scripts:
                with self.subTest(f"{path.name}:{s}"):
                    self.assertTrue((ROOT / working_dir(wf) / s).is_file())

    def test_predict_has_timeout(self):
        matches = [s for s in steps(load(PREDICT)) if "032" in s.get("run", "")]
        self.assertTrue(matches, "032 step missing")
        timeout = matches[0].get("timeout-minutes")
        self.assertIsNotNone(timeout, "timeout-minutes missing on 032 step")
        self.assertTrue(0 < timeout <= 60)


if __name__ == "__main__":
    unittest.main()
