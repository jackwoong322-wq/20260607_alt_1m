"""
Supabase(PostgREST) 테이블 동기화 공용 헬퍼.

scope(예: coin_id=eq.btc) 안의 행을 새 행으로 교체한다.

기본: DB 함수 replace_rows(supabase/012_replace_rows_function.sql)를 한 번 호출한다. 삭제와 삽입이 한 트랜잭션이라
실패하면 이전 행이 그대로 남고, 같은 테이블을 동시에 교체해도 차례로 실행된다.

DB 에 그 함수가 없으면 경고를 남기고 여러 요청으로 나눠 교체한다.
    1. scope 안의 기존 행을 id + 키 컬럼만 조회
    2. 새 행마다 같은 키의 기존 행이 있으면 그 id 를 붙여 upsert(갱신), 없으면 insert
    3. 이번에 쓰이지 않은 기존 id(사라진 행, 기존 중복)를 삭제
    4. scope 안의 키 목록이 새 행의 키와 같은지 검증
이 방식도 테이블이 비지는 않지만, 동시에 실행하면 다른 실행이 갱신한 행을 지울 수 있다.
검증은 확인 시점의 불일치만 알리므로 동시에 실행하지 않아야 한다.
"""

from __future__ import annotations

import logging
import math
from collections import Counter
from typing import Iterable, Sequence

import numpy as np
import requests

log = logging.getLogger(__name__)

PAGE_SIZE = 1000
DELETE_ID_CHUNK = 200  # id=in.(...) URL 길이 제한 대비
REPLACE_TIMEOUT = 180  # DB 함수의 statement_timeout(120초)보다 길게


class SupabaseSyncError(requests.HTTPError):
    """동기화 결과 검증 실패 (요청 자체는 성공했지만 테이블 상태가 기대와 다름)."""


def headers(api_key: str, *, include_json: bool = False, prefer: str | None = None) -> dict:
    if not api_key:
        raise ValueError("SUPABASE_ANON_KEY가 설정되지 않았습니다.")
    h = {"apikey": api_key, "Authorization": f"Bearer {api_key}"}
    if include_json:
        h["Content-Type"] = "application/json"
    if prefer:
        h["Prefer"] = prefer
    return h


def normalize_value(v):
    """numpy 스칼라 → 파이썬 기본형, NaN/inf → None (JSON 직렬화·키 비교용).

    NaN/inf 행은 기본적으로 쓰기 전에 _check_finite 로 거부되고, nan_to_null=True 일 때만 여기서 null 로 바뀐다.
    """
    if isinstance(v, np.generic):
        v = v.item()
    if isinstance(v, float) and not math.isfinite(v):
        return None
    return v


def _raise_for_status(res, table: str, action: str) -> None:
    """실패 시 PostgREST 응답 본문(어느 컬럼·제약인지)을 포함한 HTTPError."""
    if res.ok:
        return
    body = (res.text or "")[:500]
    raise requests.HTTPError(f"Supabase {action} failed for {table}: status={res.status_code}, body={body}", response=res)


def _table_url(base_url: str, table: str) -> str:
    if not base_url:
        raise ValueError("SUPABASE_URL이 설정되지 않았습니다.")
    return f"{base_url.rstrip('/')}/rest/v1/{table}"


def fetch_all(base_url: str, api_key: str, table: str, select: str, params: dict | None = None) -> list[dict]:
    """Range 헤더로 페이지를 넘기며 전체 행 조회.

    - order=id.asc 로 페이지 간 순서를 고정 (정렬 없으면 페이지마다 순서가 달라 누락·중복 가능)
    - 서버 max-rows 가 PAGE_SIZE 보다 작을 수 있으므로 '짧은 페이지'가 아니라 '빈 페이지'에서 종료
    """
    rows: list[dict] = []
    offset = 0
    query = {"select": select, "order": "id.asc", **(params or {})}
    if not any(part.strip().startswith("id.") for part in query["order"].split(",")):
        query["order"] += ",id.asc"  # 호출자 정렬이 고유하지 않아도 페이지 순서가 고정되도록 id 를 마지막 기준으로
    while True:
        page_headers = {
            **headers(api_key),
            "Range-Unit": "items",
            "Range": f"{offset}-{offset + PAGE_SIZE - 1}",
        }
        res = requests.get(_table_url(base_url, table), params=query, headers=page_headers, timeout=60)
        _raise_for_status(res, table, "select")
        batch = res.json()
        if not batch:
            return rows
        rows.extend(batch)
        offset += len(batch)


def count_rows(base_url: str, api_key: str, table: str, params: dict | None = None) -> int:
    """PostgREST count=exact 로 행 수만 조회 (본문 1행 이하, Content-Range: '0-0/N' 또는 '*/N')."""
    res = requests.get(
        _table_url(base_url, table),
        params={"select": "id", "limit": 1, **(params or {})},
        headers={**headers(api_key), "Prefer": "count=exact"},
        timeout=60,
    )
    _raise_for_status(res, table, "count")
    content_range = res.headers.get("Content-Range", "")
    total = content_range.rsplit("/", 1)[-1]
    if not total.isdigit():
        raise SupabaseSyncError(f"{table} 행 수 확인 실패: Content-Range={content_range!r}")
    return int(total)


def _is_non_finite(v) -> bool:
    if isinstance(v, np.generic):
        v = v.item()
    return isinstance(v, float) and not math.isfinite(v)


def _check_finite(table: str, rows: list[dict]) -> None:
    """NaN/inf 가 있으면 쓰기 전에 오류 (조용히 null 로 저장되어 데이터 문제가 감춰지는 것 방지)."""
    for i, row in enumerate(rows):
        bad = [k for k, v in row.items() if _is_non_finite(v)]
        if bad:
            raise ValueError(f"{table}: {i}번째 행에 NaN/inf 값 {bad} — 의도한 것이면 nan_to_null=True")


def _post_chunks(base_url: str, api_key: str, table: str, rows: list[dict], prefer: str) -> None:
    url = _table_url(base_url, table)
    h = headers(api_key, include_json=True, prefer=prefer)
    for i in range(0, len(rows), PAGE_SIZE):
        chunk = [{k: normalize_value(v) for k, v in row.items()} for row in rows[i : i + PAGE_SIZE]]
        _raise_for_status(requests.post(url, headers=h, json=chunk, timeout=60), table, "insert/upsert")


def delete_ids(base_url: str, api_key: str, table: str, ids: Iterable[int]) -> int:
    ids = sorted(int(i) for i in ids)
    url = _table_url(base_url, table)
    h = headers(api_key, prefer="return=minimal")
    for i in range(0, len(ids), DELETE_ID_CHUNK):
        chunk = ids[i : i + DELETE_ID_CHUNK]
        res = requests.delete(
            url,
            params={"id": f"in.({','.join(map(str, chunk))})"},
            headers=h,
            timeout=60,
        )
        _raise_for_status(res, table, "delete")
    return len(ids)


def _raw_key(row: dict, key_cols: Sequence[str]) -> tuple:
    return tuple(normalize_value(row.get(c)) for c in key_cols)


def _key_of(row: dict, key_cols: Sequence[str]) -> tuple:
    key = _raw_key(row, key_cols)
    for col, v in zip(key_cols, key):
        if v is None:  # None / NaN(→None) 은 매칭 불가 → 중복 원인
            raise ValueError(f"키 컬럼 {col} 값이 비어 있습니다: {row!r}")
    return key


def _valid_key_or_none(row: dict, key_cols: Sequence[str]) -> tuple | None:
    try:
        return _key_of(row, key_cols)
    except ValueError:
        return None


def keys_are_clean(rows: list[dict], key_cols: Sequence[str]) -> bool:
    """모든 행의 키가 비어 있지 않고 서로 다르면 True (replace_rows_by_key 사용 가능)."""
    keys = [_valid_key_or_none(r, key_cols) for r in rows]
    return None not in keys and len(set(keys)) == len(keys)


def _verify_count(base_url: str, api_key: str, table: str, scope: dict | None, expected: int) -> None:
    """RLS 등으로 요청은 성공했지만 반영되지 않은 경우 감지."""
    actual = count_rows(base_url, api_key, table, scope)
    if actual != expected:
        log.error("%s 동기화 검증 실패: 기대 %d행, 실제 %d행 (scope=%s)", table, expected, actual, scope)
        raise SupabaseSyncError(f"{table} 동기화 검증 실패: 기대 {expected}행, 실제 {actual}행")


def _verify_keys(
    base_url: str, api_key: str, table: str, scope: dict | None, key_cols: Sequence[str], expected: list[tuple]
) -> None:
    """저장된 키가 expected 와 정확히 같은지 확인. 행 수가 같아도 다른 실행이 바꾼 행을 찾는다."""
    rows = fetch_all(base_url, api_key, table, ",".join(["id", *key_cols]), scope)
    actual = Counter(_raw_key(r, key_cols) for r in rows)
    wanted = Counter(expected)
    missing, extra = list((wanted - actual).elements()), list((actual - wanted).elements())
    if missing or extra:
        message = (f"{table} 동기화 검증 실패: 기대 {len(expected)}행, 실제 {len(rows)}행, "
                   f"누락 {len(missing)}개 {missing[:5]}, 초과 {len(extra)}개 {extra[:5]}")
        log.error("%s (scope=%s)", message, scope)
        raise SupabaseSyncError(message)


def _scope_values(scope: dict | None) -> dict:
    """{"coin_id": "eq.btc"} → {"coin_id": "btc"}. DB 함수는 같음 비교만 지원한다."""
    values = {}
    for col, cond in (scope or {}).items():
        op, _, value = str(cond).partition(".")
        if op != "eq":
            raise ValueError(f"scope 는 eq. 조건만 지원합니다: {col}={cond}")
        values[col] = value
    return values


def _replace_in_database(base_url: str, api_key: str, table: str, rows: list[dict], scope: dict | None) -> dict | None:
    """DB 함수로 한 트랜잭션에서 교체. DB 에 함수가 없으면 None."""
    res = requests.post(
        _table_url(base_url, "rpc/replace_rows"),
        headers=headers(api_key, include_json=True),
        json={
            "p_table": table,
            "p_rows": [{k: normalize_value(v) for k, v in row.items()} for row in rows],
            "p_scope": _scope_values(scope),
        },
        timeout=REPLACE_TIMEOUT,
    )
    if res.status_code == 404 and (res.json() or {}).get("code") == "PGRST202":
        log.warning("%s: DB 함수 replace_rows 가 없어 여러 요청으로 교체합니다. 동시에 실행하지 마세요 "
                    "(supabase/012_replace_rows_function.sql 실행 필요)", table)
        return None
    _raise_for_status(res, table, "replace")
    result = res.json()
    stats = {"updated": 0, "inserted": result["inserted"], "deleted": result["deleted"]}
    log.info("%s 동기화 완료(DB 함수, scope=%s): %s", table, scope, stats)
    return stats


def replace_rows_append(
    base_url: str,
    api_key: str,
    table: str,
    rows: list[dict],
    scope: dict | None = None,
    *,
    verify: bool = True,
    nan_to_null: bool = False,
    key_cols: Sequence[str] | None = None,
) -> dict:
    """키 없이 scope 안의 행을 교체: 새 행 전부 삽입 → 이전 행 id 삭제 → 검증.

    행을 구분할 키가 없거나 중복될 때 쓴다. key_cols 를 주면 빈 키와 중복 횟수까지 비교하고, 없으면 행 수만 확인한다.
    DB 함수가 있으면 그 함수로 한 번에 교체한다. 삽입과 삭제 사이에 잠깐 이전·새 행이 함께 보이지만
    테이블이 비는 순간은 없다. 삽입 도중 실패하면 이전 행은 그대로 남는다.
    """
    if not nan_to_null:
        _check_finite(table, rows)
    replaced = _replace_in_database(base_url, api_key, table, rows, scope)
    if replaced is not None:
        return replaced
    old_ids = [r["id"] for r in fetch_all(base_url, api_key, table, "id", scope)]
    if rows:
        _post_chunks(base_url, api_key, table, rows, "return=minimal")
    deleted = delete_ids(base_url, api_key, table, old_ids) if old_ids else 0

    if verify and key_cols:
        _verify_keys(base_url, api_key, table, scope, key_cols, [_raw_key(r, key_cols) for r in rows])
    elif verify:
        _verify_count(base_url, api_key, table, scope, len(rows))

    stats = {"updated": 0, "inserted": len(rows), "deleted": deleted}
    log.info("%s 동기화 완료(append, scope=%s): %s", table, scope, stats)
    return stats


def replace_rows(
    base_url: str,
    api_key: str,
    table: str,
    rows: list[dict],
    key_cols: Sequence[str],
    scope: dict | None = None,
    *,
    verify: bool = True,
    nan_to_null: bool = False,
) -> dict:
    """키가 깨끗하면 replace_rows_by_key(upsert), 비거나 중복이면 replace_rows_append 로 교체."""
    if keys_are_clean(rows, key_cols):
        return replace_rows_by_key(base_url, api_key, table, rows, key_cols, scope, verify=verify, nan_to_null=nan_to_null)
    keys = [_valid_key_or_none(r, key_cols) for r in rows]
    empty = keys.count(None)
    dup = len(keys) - empty - len({k for k in keys if k is not None})
    log.warning("%s: 키(%s) 빈 값 %d개·중복 %d개 → append 방식으로 교체합니다 (상류 데이터 확인 필요)",
                table, ", ".join(key_cols), empty, dup)
    return replace_rows_append(base_url, api_key, table, rows, scope, verify=verify, nan_to_null=nan_to_null,
                               key_cols=key_cols)


def replace_rows_by_key(
    base_url: str,
    api_key: str,
    table: str,
    rows: list[dict],
    key_cols: Sequence[str],
    scope: dict | None = None,
    *,
    verify: bool = True,
    nan_to_null: bool = False,
) -> dict:
    """scope 안의 행을 rows 로 교체. DB 함수가 없으면 upsert → 미사용 행 삭제 → 검증.

    rows 의 모든 행은 같은 컬럼 구성이어야 하며 key_cols 조합이 서로 달라야 한다.
    반환: {"updated": n, "inserted": n, "deleted": n} (DB 함수는 모두 지우고 넣으므로 updated 가 0)
    """
    if not nan_to_null:
        _check_finite(table, rows)
    new_keys = [_key_of(r, key_cols) for r in rows]
    if len(set(new_keys)) != len(new_keys):
        raise ValueError(f"{table}: 새 행에 중복 키가 있습니다 ({', '.join(key_cols)})")
    replaced = _replace_in_database(base_url, api_key, table, rows, scope)
    if replaced is not None:
        return replaced

    existing = fetch_all(base_url, api_key, table, ",".join(["id", *key_cols]), scope)
    id_by_key: dict[tuple, int] = {}
    empty_key_ids = []
    for row in sorted(existing, key=lambda r: r["id"]):
        key = _valid_key_or_none(row, key_cols)
        if key is None:  # 키가 비어 있는 기존 행은 매칭 불가 → 아래에서 미사용 행으로 삭제
            empty_key_ids.append(row["id"])
        else:
            id_by_key.setdefault(key, row["id"])  # 기존 중복은 가장 작은 id 만 유지
    if empty_key_ids:
        log.warning("%s: 키(%s)가 비어 있는 기존 행 %d개를 삭제합니다 (id 예: %s)",
                    table, ", ".join(key_cols), len(empty_key_ids), empty_key_ids[:10])

    to_update, to_insert = [], []
    for row, key in zip(rows, new_keys):
        if key in id_by_key:
            to_update.append({"id": id_by_key[key], **row})
        else:
            to_insert.append(dict(row))

    # 1) 갱신/삽입 먼저 → 테이블이 비는 순간이 없음
    if to_update:
        _post_chunks(base_url, api_key, table, to_update, "resolution=merge-duplicates,return=minimal")
    if to_insert:
        _post_chunks(base_url, api_key, table, to_insert, "return=minimal")

    # 2) 이번에 쓰이지 않은 기존 행 삭제 (사라진 행 + 기존 중복)
    used_ids = {r["id"] for r in to_update}
    stale_ids = [r["id"] for r in existing if r["id"] not in used_ids]
    deleted = delete_ids(base_url, api_key, table, stale_ids) if stale_ids else 0

    # 3) 검증
    if verify:
        _verify_keys(base_url, api_key, table, scope, key_cols, new_keys)

    stats = {"updated": len(to_update), "inserted": len(to_insert), "deleted": deleted}
    log.info("%s 동기화 완료 (scope=%s): %s", table, scope, stats)
    return stats
