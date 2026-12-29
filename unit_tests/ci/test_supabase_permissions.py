"""공개 키로 데이터를 바꿀 수 있는 권한이 SQL에 다시 들어가지 않는지 확인한다."""

import re
from pathlib import Path

import pytest

SQL_DIR = Path(__file__).resolve().parents[2] / "supabase"
SQL_FILES = sorted(SQL_DIR.glob("*.sql"))
PUBLIC_ROLES = re.compile(r"\b(anon|authenticated|public)\b", re.IGNORECASE)


def _statements(path):
    sql = re.sub(r"--[^\n]*", "", path.read_text(encoding="utf-8"))
    return [" ".join(statement.split()) for statement in sql.split(";")]


@pytest.mark.parametrize("path", SQL_FILES, ids=lambda path: path.name)
def test_public_roles_get_only_read_access(path):
    for statement in _statements(path):
        match = re.search(r"\bGRANT (.+?) ON (.+?) TO (.+)", statement, re.IGNORECASE)
        if not match or not PUBLIC_ROLES.search(match[3]):
            continue
        allowed = "USAGE" if match[2].upper().startswith("SCHEMA") else "SELECT"
        assert match[1].upper() == allowed, statement


def test_setup_revokes_existing_public_write_access():
    statements = _statements(SQL_DIR / "011_create_coins_ohlcv.sql")
    revoke = "REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated"
    grant = "GRANT SELECT ON ALL TABLES IN SCHEMA public TO anon, authenticated"
    last_create = max(i for i, s in enumerate(statements) if s.upper().startswith("CREATE TABLE"))
    assert last_create < statements.index(revoke) < statements.index(grant)
