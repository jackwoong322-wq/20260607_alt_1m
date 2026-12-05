"""lib.common.binance_public 단위 테스트 (#8). 외부 API 는 requests.get mock."""
import unittest
from unittest import mock

import requests

from lib.common import binance_public as bp

CHAIN = ["https://h1.test/", "https://h2.test"]
HOSTS = ["https://h1.test"]


def _res(status, payload=None, text=""):
    r = mock.Mock(status_code=status, text=text)
    r.json.return_value = payload
    return r


class BinanceTestBase(unittest.TestCase):
    def setUp(self):
        self.get = mock.patch.object(bp.requests, "get").start()
        self.sleep = mock.patch.object(bp.time, "sleep").start()
        mock.patch.object(bp, "BINANCE_REST_BASE_CHAIN", CHAIN).start()
        mock.patch.object(bp, "BINANCE_HOSTS", HOSTS).start()
        mock.patch.object(bp, "_working_host", None).start()

    def tearDown(self):
        mock.patch.stopall()


class WorkingHostTest(BinanceTestBase):
    def test_returns_first_host_with_200_and_caches_it(self):
        self.get.side_effect = [requests.ConnectionError("down"), _res(200, [])]
        self.assertEqual(bp._get_working_host("BTC", "USDT"), "https://h2.test")
        self.assertEqual(self.get.call_args.kwargs["params"]["symbol"], "BTCUSDT")
        self.get.reset_mock()
        self.assertEqual(bp._get_working_host("BTC", "USDT"), "https://h2.test")
        self.get.assert_not_called()

    def test_returns_none_when_no_host_responds(self):
        self.get.return_value = _res(451)
        self.assertIsNone(bp._get_working_host("BTC", "USDT"))


class GetJsonTest(BinanceTestBase):
    def test_200_returns_json(self):
        self.get.return_value = _res(200, {"ok": 1})
        self.assertEqual(bp._get_json("u", None), {"ok": 1})

    def test_429_waits_and_retries(self):
        self.get.side_effect = [_res(429), _res(200, [1])]
        self.assertEqual(bp._get_json("u", None), [1])
        self.sleep.assert_called_once_with(60)

    def test_451_404_and_other_errors_return_none_without_retry(self):
        for status in (451, 404, 500):
            with self.subTest(status=status):
                self.get.reset_mock()
                self.get.return_value = _res(status, text="err")
                self.assertIsNone(bp._get_json("u", None))
                self.assertEqual(self.get.call_count, 1)

    def test_request_exception_retries_then_gives_up(self):
        self.get.side_effect = requests.Timeout("t")
        self.assertIsNone(bp._get_json("u", None))
        self.assertEqual(self.get.call_count, bp._MAX_RETRIES)
        self.assertEqual([c.args[0] for c in self.sleep.call_args_list], [5, 10, 15])


class SpotGetTest(BinanceTestBase):
    def test_first_working_falls_back_to_next_host(self):
        self.get.side_effect = [_res(451), _res(200, {"a": 1})]
        self.assertEqual(bp.spot_get_first_working("/api/v3/x"), ({"a": 1}, "https://h2.test"))
        self.assertEqual(self.get.call_args.args[0], "https://h2.test/api/v3/x")

    def test_first_working_primary_host(self):
        self.get.return_value = _res(200, [1])
        self.assertEqual(bp.spot_get_first_working("/p"), ([1], "https://h1.test"))

    def test_first_working_all_fail(self):
        self.get.return_value = _res(404)
        self.assertEqual(bp.spot_get_first_working("/p"), (None, None))

    def test_same_base_strips_trailing_slash(self):
        self.get.return_value = _res(200, [])
        bp.spot_get_same_base("https://h1.test/", "/p", {"k": 1})
        self.assertEqual(self.get.call_args.args[0], "https://h1.test/p")


class KlinesPageTest(BinanceTestBase):
    def test_non_list_payload_returns_none(self):
        self.get.return_value = _res(200, {"code": -1})
        self.assertIsNone(bp._fetch_klines_page("h", {}))

    def test_429_then_success(self):
        self.get.side_effect = [_res(429), _res(200, [[1]])]
        self.assertEqual(bp._fetch_klines_page("h", {}), [[1]])

    def test_exceptions_exhaust_retries(self):
        self.get.side_effect = RuntimeError("boom")
        self.assertIsNone(bp._fetch_klines_page("h", {}))
        self.assertEqual(self.get.call_count, bp._MAX_RETRIES)

    def test_non_200_non_429_retries_then_none(self):
        self.get.return_value = _res(500)
        self.assertIsNone(bp._fetch_klines_page("h", {}))


class FetchKlinesPaginatedTest(BinanceTestBase):
    def test_no_host_returns_empty(self):
        with mock.patch.object(bp, "_get_working_host", return_value=None):
            self.assertEqual(bp.fetch_klines_paginated("BTC", "USDT"), [])

    def test_pages_until_short_page(self):
        page1 = [[i, 0, 0, 0, 0, 0, i * 10] for i in range(1000)]
        page2 = [[9, 0, 0, 0, 0, 0, 99]]
        with mock.patch.object(bp, "_get_working_host", return_value="https://h1.test"), \
             mock.patch.object(bp, "_fetch_klines_page", side_effect=[page1, page2]) as page:
            out = bp.fetch_klines_paginated("BTC", "USDT", start_ms=5, delay=0)
        self.assertEqual(len(out), 1001)
        self.assertEqual(page.call_args_list[0].args[1]["startTime"], 5)
        self.assertEqual(page.call_args_list[1].args[1]["startTime"], 999 * 10 + 1)
        self.assertEqual(page.call_args_list[0].args[1]["symbol"], "BTCUSDT")

    def test_stops_on_empty_page(self):
        with mock.patch.object(bp, "_get_working_host", return_value="h"), \
             mock.patch.object(bp, "_fetch_klines_page", return_value=None):
            self.assertEqual(bp.fetch_klines_paginated("BTC", "USDT"), [])
        self.sleep.assert_called_with(bp.BINANCE_DELAY)


if __name__ == "__main__":
    unittest.main()
