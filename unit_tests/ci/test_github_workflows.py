"""GitHub Actions 워크플로 회귀 테스트 (#2).

pipeline-analyze.yml / pipeline-predict.yml 을 실제로 파싱하여
액션 버전(node24 기반 v7), 파이썬 설정, 캐시 경로, 트리거, 실행 스크립트를 검증한다.
"""
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
WF_DIR = ROOT / ".github" / "workflows"
ANALYZE = WF_DIR / "pipeline-analyze.yml"
PREDICT = WF_DIR / "pipeline-predict.yml"
WORKFLOWS = [ANALYZE, PREDICT]

# Node 20 기반(deprecated) 액션 버전
DEPRECATED_NODE20 = {
    "actions/checkout": {"v1", "v2", "v3", "v4"},
    "actions/setup-python": {"v1", "v2", "v3", "v4", "v5"},
}
REQUIRED_MAJOR = "v7"


def load(path):
    with open(path, encoding="utf-8") as f:
        return yaml.safe_load(f)


def triggers(wf):
    # PyYAML(YAML 1.1)은 'on' 키를 True 로 파싱한다
    return wf.get("on", wf.get(True))


def steps(wf):
    return [s for job in wf["jobs"].values() for s in job["steps"]]


def uses_map(wf):
    out = {}
    for s in steps(wf):
        if "uses" in s:
            name, ver = s["uses"].split("@", 1)
            out[name] = ver
    return out


def setup_python_with(wf):
    for s in steps(wf):
        if s.get("uses", "").startswith("actions/setup-python@"):
            return s.get("with", {})
    raise AssertionError("setup-python step not found")


def single_job(wf):
    jobs = list(wf["jobs"].values())
    assert len(jobs) == 1
    return jobs[0]


# ---------------------------------------------------------------- 파싱/구조
@pytest.mark.parametrize("path", WORKFLOWS, ids=lambda p: p.name)
def test_workflow_file_exists_and_parses(path):
    assert path.is_file()
    wf = load(path)
    assert isinstance(wf, dict) and wf.get("name")


# ---------------------------------------------------------------- 액션 버전
@pytest.mark.parametrize("path", WORKFLOWS, ids=lambda p: p.name)
def test_checkout_is_v7(path):
    assert uses_map(load(path))["actions/checkout"] == REQUIRED_MAJOR


@pytest.mark.parametrize("path", WORKFLOWS, ids=lambda p: p.name)
def test_setup_python_is_v7(path):
    assert uses_map(load(path))["actions/setup-python"] == REQUIRED_MAJOR


@pytest.mark.parametrize("path", WORKFLOWS, ids=lambda p: p.name)
def test_no_deprecated_node20_actions(path):
    for name, ver in uses_map(load(path)).items():
        assert ver not in DEPRECATED_NODE20.get(name, set()), f"{name}@{ver} is node20"


@pytest.mark.parametrize("path", WORKFLOWS, ids=lambda p: p.name)
def test_checkout_runs_before_setup_python(path):
    names = [s["uses"].split("@")[0] for s in steps(load(path)) if "uses" in s]
    assert names.index("actions/checkout") < names.index("actions/setup-python")


# ---------------------------------------------------------------- setup-python 설정
@pytest.mark.parametrize("path", WORKFLOWS, ids=lambda p: p.name)
def test_python_version_is_311(path):
    assert str(setup_python_with(load(path))["python-version"]) == "3.11"


@pytest.mark.parametrize("path", WORKFLOWS, ids=lambda p: p.name)
def test_pip_cache_enabled_and_dependency_file_exists(path):
    w = setup_python_with(load(path))
    assert w["cache"] == "pip"
    assert (ROOT / w["cache-dependency-path"]).is_file()


@pytest.mark.parametrize("path", WORKFLOWS, ids=lambda p: p.name)
def test_no_removed_pip_install_input(path):
    # setup-python v7 에서 pip-install 입력 제거됨
    assert "pip-install" not in setup_python_with(load(path))


@pytest.mark.parametrize("path", WORKFLOWS, ids=lambda p: p.name)
def test_install_step_uses_same_requirements_as_cache(path):
    wf = load(path)
    dep = setup_python_with(wf)["cache-dependency-path"]
    install = [s["run"] for s in steps(wf) if "pip install" in s.get("run", "")]
    assert install and f"../{dep}" in install[0]


# ---------------------------------------------------------------- 트리거
@pytest.mark.parametrize("path", WORKFLOWS, ids=lambda p: p.name)
def test_triggers_are_schedule_and_dispatch_only(path):
    on = triggers(load(path))
    assert set(on) == {"schedule", "workflow_dispatch"}
    # checkout v7 fork PR 제한 대상 트리거 미사용
    assert "pull_request_target" not in on and "workflow_run" not in on


def test_predict_scheduled_after_analyze():
    a = triggers(load(ANALYZE))["schedule"][0]["cron"].split()
    p = triggers(load(PREDICT))["schedule"][0]["cron"].split()
    assert (int(p[1]), int(p[0])) > (int(a[1]), int(a[0]))


# ---------------------------------------------------------------- 실행 스크립트
def _run_scripts(wf):
    job = single_job(wf)
    wd = ROOT / job["defaults"]["run"]["working-directory"]
    return wd, [s["run"].split()[1] for s in steps(wf) if s.get("run", "").startswith("python ")]


def test_analyze_runs_012_021_031_in_order():
    _, scripts = _run_scripts(load(ANALYZE))
    assert [s[:3] for s in scripts] == ["012", "021", "031"]


@pytest.mark.parametrize("path", WORKFLOWS, ids=lambda p: p.name)
def test_referenced_scripts_exist(path):
    wd, scripts = _run_scripts(load(path))
    assert scripts
    for s in scripts:
        assert (wd / s).is_file(), s


def test_predict_has_timeout():
    step = [s for s in steps(load(PREDICT)) if "032" in s.get("run", "")][0]
    assert 0 < step["timeout-minutes"] <= 60
