"""프론트엔드 Node.js 24 지정 회귀 테스트 (#4).

Vercel 은 package.json 의 engines.node 로 빌드 Node 버전을 정한다.
루트(vercel.json 기준 프로젝트)와 03_frontend(하위 vercel.json 기준 프로젝트) 양쪽을 검증한다.
"""
import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FRONTEND = ROOT / "03_frontend"
PACKAGES = (ROOT / "package.json", FRONTEND / "package.json")
LOCKS = (ROOT / "package-lock.json", FRONTEND / "package-lock.json")
NVMRCS = (ROOT / ".nvmrc", FRONTEND / ".nvmrc")
VERCELS = (ROOT / "vercel.json", FRONTEND / "vercel.json")
REQUIRED = "24.x"
REQUIRED_MAJOR = 24


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def rel(path):
    return str(path.relative_to(ROOT))


def major_of(spec):
    m = re.match(r"^\s*[\^~]?\s*(\d+)", spec)
    return int(m.group(1)) if m else None


class EnginesTest(unittest.TestCase):
    def test_engines_node_is_24x(self):
        # "24.x": Vercel 권장 형식, 24 메이저 내 마이너/패치 자동 추종 (>=24 같은 열린 범위 금지)
        for path in PACKAGES:
            with self.subTest(rel(path)):
                self.assertEqual(load(path).get("engines", {}).get("node"), REQUIRED)

    def test_lockfile_root_engines_in_sync(self):
        # npm install 시 lockfile 에 diff 가 생기지 않도록 manifest 와 동기화
        for pkg, lock in zip(PACKAGES, LOCKS):
            with self.subTest(rel(lock)):
                self.assertEqual(load(lock)["packages"][""].get("engines"), load(pkg)["engines"])


class NvmrcTest(unittest.TestCase):
    def test_nvmrc_matches_engines(self):
        for path in NVMRCS:
            with self.subTest(rel(path)):
                self.assertTrue(path.is_file(), "missing .nvmrc")
                self.assertEqual(path.read_text(encoding="utf-8").strip(), str(REQUIRED_MAJOR))


class TypesNodeTest(unittest.TestCase):
    def test_types_node_matches_runtime_major(self):
        # @types/node 가 런타임보다 높으면 tsc 가 존재하지 않는 API 를 허용함
        spec = load(FRONTEND / "package.json")["devDependencies"]["@types/node"]
        self.assertEqual(major_of(spec), REQUIRED_MAJOR)

    def test_types_node_locked_to_runtime_major(self):
        locked = load(FRONTEND / "package-lock.json")["packages"]["node_modules/@types/node"]["version"]
        self.assertEqual(int(locked.split(".")[0]), REQUIRED_MAJOR)

    def test_major_of_parses_ranges(self):
        self.assertEqual(major_of("^24.19.4"), 24)
        self.assertEqual(major_of("~25.0.0"), 25)
        self.assertIsNone(major_of("latest"))


class VercelConfigTest(unittest.TestCase):
    def test_vercel_json_does_not_override_node_runtime(self):
        # vercel.json 의 functions.runtime 등으로 다른 Node 런타임을 지정하면 engines 와 충돌
        for path in VERCELS:
            with self.subTest(rel(path)):
                cfg = load(path)
                runtimes = [f.get("runtime", "") for f in cfg.get("functions", {}).values()]
                self.assertFalse(any("node" in r for r in runtimes), runtimes)
                self.assertNotIn("nodeVersion", cfg)


if __name__ == "__main__":
    unittest.main()
