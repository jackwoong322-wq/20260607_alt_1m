"""lib.common.coingecko_ohlcv 단위 테스트 (#8). 외부 API 는 requests.get mock."""
import os
import unittest
from unittest import mock

import requests

from lib.common import coingecko_ohlcv as cg

DAY = 86_400_000
T0 = 1775001600000  # 2026-04-01 00:00 UTC


def _res(status, payload=None):
    r = mock.Mock(status_code=status, text="err")
    r.json.return_value = payload
    return r


class CoingeckoTestBase(unittest.TestCase):
    def setUp(self):
        self.get = mock.patch.object(cg.requests, "get").start()
        self.sleep = mock.patch.object(cg.time, "sleep").start()
        mock.patch.dict(os.environ, {}, clear=False).start()
        for k in ("COINGECKO_PRO_API_KEY", "COINGECKO_DEMO_API_KEY"):
            os.environ.pop(k, None)

    def tearDown(self):
        mock.patch.stopall()


class HelpersTest(unittest.TestCase):
    def test_ts_ms_to_date_is_utc(self):
        self.assertEqual(cg.ts_ms_to_date(T0), "2026-04-01")
        self.assertEqual(cg.ts_ms_to_date(T0 + DAY - 1), "2026-04-01")

    def test_market_chart_to_rows_sorts_and_joins_volume(self):
        data = {"prices": [[T0 + DAY, 11], [T0, "10.5"]], "total_volumes": [[T0, 500]]}
        rows = cg.market_chart_to_rows(data)
        self.assertEqual([r["date"] for r in rows], ["2026-04-01", "2026-04-02"])
        r0 = rows[0]
        self.assertEqual((r0["open"], r0["high"], r0["low"], r0["close"]), (10.5,) * 4)
        self.assertEqual((r0["volume_quote"], rows[1]["volume_quote"]), (500.0, 0.0))
        self.assertEqual(r0["source"], "coingecko")

    def test_market_chart_to_rows_handles_missing_keys(self):
        self.assertEqual(cg.market_chart_to_rows({}), [])


class CgGetTest(CoingeckoTestBase):
    def test_success_without_key_sends_no_headers(self):
        self.get.return_value = _res(200, {"x": 1})
        self.assertEqual(cg._cg_get("u", {}), {"x": 1})
        self.assertIsNone(self.get.call_args.kwargs["headers"])

    def test_pro_key_takes_priority(self):
        os.environ["COINGECKO_PRO_API_KEY"] = "pro"
        os.environ["COINGECKO_DEMO_API_KEY"] = "demo"
        self.get.return_value = _res(200, {})
        cg._cg_get("u", {})
        self.assertEqual(self.get.call_args.kwargs["headers"], {"x-cg-pro-api-key": "pro"})

    def test_demo_key_used_when_no_pro(self):
        os.environ["COINGECKO_DEMO_API_KEY"] = "demo"
        self.get.return_value = _res(200, {})
        cg._cg_get("u", {})
        self.assertEqual(self.get.call_args.kwargs["headers"], {"x-cg-demo-api-key": "demo"})

    def test_429_retries(self):
        self.get.side_effect = [_res(429), _res(200, {"ok": 1})]
        self.assertEqual(cg._cg_get("u", {}), {"ok": 1})
        self.sleep.assert_called_once_with(60)

    def test_other_status_returns_none(self):
        self.get.return_value = _res(500)
        self.assertIsNone(cg._cg_get("u", {}))

    def test_request_exception_exhausts_retries(self):
        self.get.side_effect = requests.ConnectionError("x")
        self.assertIsNone(cg._cg_get("u", {}))
        self.assertEqual(self.get.call_count, cg._MAX_RETRIES)


class FetchTest(CoingeckoTestBase):
    def test_fetch_market_chart_daily_clamps_days_and_quotes_id(self):
        self.get.return_value = _res(200, {"prices": [[T0, 1]]})
        rows = cg.fetch_market_chart_daily("a b", 9999)
        self.assertEqual(len(rows), 1)
        self.assertIn("/coins/a%20b/market_chart", self.get.call_args.args[0])
        self.assertEqual(self.get.call_args.kwargs["params"]["days"], 365)
        cg.fetch_market_chart_daily("btc", 0)
        self.assertEqual(self.get.call_args.kwargs["params"]["days"], 1)

    def test_fetch_market_chart_daily_failure_returns_empty(self):
        self.get.return_value = _res(500)
        self.assertEqual(cg.fetch_market_chart_daily("btc", 10), [])

    def test_fetch_daily_range_filters_half_open_interval(self):
        prices = [[T0 + i * DAY, i] for i in range(5)]  # 04-01 ~ 04-05
        self.get.return_value = _res(200, {"prices": prices})
        rows = cg.fetch_daily_range("btc", "2026-04-02", "2026-04-04")
        self.assertEqual([r["date"] for r in rows], ["2026-04-02", "2026-04-03"])
        self.assertEqual(self.get.call_args.kwargs["params"]["days"], 2 + 5)

    def test_fetch_recent_daily_caps_at_365(self):
        with mock.patch.object(cg, "fetch_market_chart_daily", return_value=[]) as f:
            cg.fetch_recent_daily("btc", 1000)
        f.assert_called_once_with("btc", 365)


if __name__ == "__main__":
    unittest.main()
