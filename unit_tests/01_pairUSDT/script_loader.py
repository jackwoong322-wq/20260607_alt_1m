"""숫자로 시작하는 파이프라인 스크립트(예: 034_*.py)를 모듈로 로드하는 테스트 헬퍼."""
import importlib.util
import sys
import uuid
from pathlib import Path

PAIRUSDT_ROOT = Path(__file__).resolve().parents[2] / "01_pairUSDT"


def load_script_module(script_name: str):
    module_name = f"script_{script_name.replace('.', '_')}_{uuid.uuid4().hex}"
    spec = importlib.util.spec_from_file_location(module_name, PAIRUSDT_ROOT / script_name)
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


def fake_response(status=200, payload=None, text=""):
    from unittest import mock

    import requests

    res = mock.Mock(status_code=status, text=text, ok=status < 400)
    res.json.return_value = payload if payload is not None else []
    if status >= 400:
        res.raise_for_status.side_effect = requests.HTTPError(f"HTTP {status}", response=res)
    return res
