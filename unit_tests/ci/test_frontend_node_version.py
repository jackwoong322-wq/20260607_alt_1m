"""프론트엔드 Node.js 24 지정 회귀 테스트 (#4).

Vercel 은 package.json 의 engines.node 로 빌드 Node 버전을 정한다.
루트(vercel.json 기준 프로젝트)와 03_frontend(하위 vercel.json 기준 프로젝트) 양쪽을 검증한다.
"""
import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
FRONTEND = ROOT / "03_frontend"
PACKAGES = [ROOT / "package.json", FRONTEND / "package.json"]
NVMRC = FRONTEND / ".nvmrc"
REQUIRED_MAJOR = 24
ids = lambda p: str(p.relative_to(ROOT))


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def major_of(spec):
    m = re.match(r"^\s*(?:>=|\^|~)?\s*(\d+)", spec)
    assert m, f"unparseable node spec: {spec!r}"
    return int(m.group(1))


# ---------------------------------------------------------------- engines.node
@pytest.mark.parametrize("path", PACKAGES, ids=ids)
def test_package_json_is_valid_json(path):
    assert isinstance(load(path), dict)


@pytest.mark.parametrize("path", PACKAGES, ids=ids)
def test_engines_node_defined(path):
    assert "node" in load(path).get("engines", {})


@pytest.mark.parametrize("path", PACKAGES, ids=ids)
def test_engines_node_is_24(path):
    assert major_of(load(path)["engines"]["node"]) == REQUIRED_MAJOR


@pytest.mark.parametrize("path", PACKAGES, ids=ids)
def test_engines_node_uses_major_range(path):
    # Vercel 권장 형식 "24.x" — 마이너/패치 자동 추종
    assert load(path)["engines"]["node"] == f"{REQUIRED_MAJOR}.x"


@pytest.mark.parametrize("path", PACKAGES, ids=ids)
def test_engines_node_not_deprecated_versions(path):
    assert major_of(load(path)["engines"]["node"]) not in (16, 18, 20, 22)


@pytest.mark.parametrize("path", PACKAGES, ids=ids)
def test_engines_node_has_no_open_upper_bound(path):
    # ">=24" 같은 열린 범위는 Vercel 이 최신 메이저로 올려버릴 수 있음
    assert not load(path)["engines"]["node"].strip().startswith(">")


@pytest.mark.parametrize("path", PACKAGES, ids=ids)
def test_only_node_engine_constraint(path):
    assert set(load(path)["engines"]) == {"node"}


def test_root_and_frontend_engines_match():
    a, b = (load(p)["engines"]["node"] for p in PACKAGES)
    assert a == b


# ---------------------------------------------------------------- .nvmrc
def test_nvmrc_exists():
    assert NVMRC.is_file()


def test_nvmrc_is_24():
    assert NVMRC.read_text(encoding="utf-8").strip() == str(REQUIRED_MAJOR)


def test_nvmrc_matches_engines():
    assert int(NVMRC.read_text(encoding="utf-8").strip()) == major_of(load(FRONTEND / "package.json")["engines"]["node"])


# ---------------------------------------------------------------- 기존 설정 보존
def test_frontend_build_script_unchanged():
    assert load(FRONTEND / "package.json")["scripts"]["build"] == "tsc -p tsconfig.json && vite build"


def test_frontend_package_name_preserved():
    assert load(FRONTEND / "package.json")["name"] == "cryptochart-frontend"


@pytest.mark.parametrize("vercel", [ROOT / "vercel.json", FRONTEND / "vercel.json"], ids=ids)
def test_vercel_json_does_not_pin_other_node_runtime(vercel):
    # vercel.json 에서 다른 Node 런타임을 지정하면 engines 와 충돌
    text = vercel.read_text(encoding="utf-8")
    assert "nodejs1" not in text and "nodejs2" not in text and "nodeVersion" not in text


def test_root_vercel_builds_frontend():
    v = load(ROOT / "vercel.json")
    assert "03_frontend" in v["buildCommand"] and v["outputDirectory"] == "03_frontend/dist"
