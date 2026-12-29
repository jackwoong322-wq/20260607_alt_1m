"""테스트용 메모리 PostgREST 흉내 (GET/POST/DELETE, eq./in. 필터, Range 페이지, merge-duplicates)."""
from unittest import mock

import requests


def _match(row, params):
    for col, cond in (params or {}).items():
        if col in ("select", "limit", "order"):
            continue
        op, _, val = cond.partition(".")
        if op == "eq" and str(row.get(col)) != val:
            return False
        if op == "in" and str(row.get(col)) not in val.strip("()").split(","):
            return False
    return True


def _res(status, payload=None):
    r = mock.Mock(status_code=status, text="", ok=status < 400)
    r.json.return_value = payload
    if status >= 400:
        r.raise_for_status.side_effect = requests.HTTPError(f"HTTP {status}", response=r)
    return r


class FakePostgrest:
    def __init__(self, tables=None, page_size=1000):
        self.tables = {t: [dict(r) for r in rows] for t, rows in (tables or {}).items()}
        self.next_id = 1 + max((r["id"] for rows in self.tables.values() for r in rows), default=0)
        self.calls = []
        self.ignore_deletes = False  # RLS 로 삭제가 조용히 무시되는 상황 재현
        self.fail_post_after = None   # n 번째 POST 이후 실패
        self.page_size = page_size
        self.rpc = {}  # 함수 이름 → 처리 함수. 없으면 DB 에 함수가 설치되지 않은 상태(404)

    @staticmethod
    def _table(url):
        return url.rstrip("/").rsplit("/", 1)[-1]

    def get(self, url, params=None, headers=None, timeout=None):
        self.calls.append(("GET", self._table(url), params))
        rows = [r for r in self.tables.get(self._table(url), []) if _match(r, params)]
        order = (params or {}).get("order")
        if order:
            for part in reversed(order.split(",")):
                col, _, direction = part.partition(".")
                rows = sorted(rows, key=lambda r: (r.get(col) is None, r.get(col)), reverse=direction == "desc")
        cols = (params or {}).get("select", "*").split(",")
        start, end = 0, len(rows) - 1
        if headers and "Range" in headers:
            start, end = map(int, headers["Range"].split("-"))
        end = min(end, start + self.page_size - 1)  # 서버 max-rows
        if "limit" in (params or {}):
            end = min(end, start + int(params["limit"]) - 1)
        page = rows[start : end + 1]
        res = _res(200, [r if cols == ["*"] else {c: r.get(c) for c in cols} for r in page])
        res.headers = {}
        if headers and "count=exact" in (headers.get("Prefer") or ""):
            res.headers["Content-Range"] = f"{start}-{start + len(page) - 1}/{len(rows)}" if page else f"*/{len(rows)}"
        return res

    def post(self, url, headers=None, json=None, timeout=None):
        if "/rpc/" in url:
            handler = self.rpc.get(self._table(url))
            return handler(json) if handler else _res(404, {"code": "PGRST202"})
        self.calls.append(("POST", self._table(url), headers.get("Prefer")))
        posts = sum(1 for c in self.calls if c[0] == "POST")
        if self.fail_post_after is not None and posts > self.fail_post_after:
            return _res(500)
        table = self.tables.setdefault(self._table(url), [])
        merge = "merge-duplicates" in (headers.get("Prefer") or "")
        for row in json:
            if "id" in row:
                found = next((r for r in table if r["id"] == row["id"]), None)
                if found is not None:
                    if not merge:
                        return _res(409)
                    found.update(row)
                    continue
            new = dict(row)
            new.setdefault("id", self.next_id)
            self.next_id = max(self.next_id, new["id"]) + 1
            table.append(new)
        return _res(201)

    def delete(self, url, params=None, headers=None, timeout=None):
        self.calls.append(("DELETE", self._table(url), params))
        if not params:
            return _res(400)  # PostgREST: 필터 없는 DELETE 거부
        if not self.ignore_deletes:
            t = self._table(url)
            self.tables[t] = [r for r in self.tables.get(t, []) if not _match(r, params)]
        return _res(204)

    def patch_requests(self, module_requests):
        """대상 모듈의 requests.get/post/delete 를 이 fake 로 교체하는 patcher 목록."""
        return [
            mock.patch.object(module_requests, "get", side_effect=self.get),
            mock.patch.object(module_requests, "post", side_effect=self.post),
            mock.patch.object(module_requests, "delete", side_effect=self.delete),
        ]
