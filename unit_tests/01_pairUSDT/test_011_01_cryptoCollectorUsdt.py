"""011_01_cryptoCollectorUsdt (단일 코인 수동 수집) 단위 테스트 (#8). Binance/Supabase 는 mock."""
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from script_loader import load_script_module  # noqa: E402

M = load_script_module("011_01_cryptoCollectorUsdt.py")
T0 = 1775001600000  # 2026-04-01 UTC


def _kline(ts, close="11"):
    return [ts, "10", "12", "9", close, "100", ts + 86_399_999, "1100", 7]


class FakeQuery:
    def __init__(self, sb, table):
        self.sb, self.table = sb, table
        self.is_count = False

    def upsert(self, payload, on_conflict):
        self.sb.upserts.append((self.table, payload, on_conflict))
        return self

    def select(self, *_a, **_k):
        self.is_count = True
        return self

    def eq(self, *_a):
        return self

    def limit(self, *_a):
        return self

    def execute(self):
        count = self.sb.counts.pop(0) if (self.is_count and self.sb.counts) else 0
        return mock.Mock(count=count)


class FakeSupabase:
    def __init__(self, counts=None):
        self.upserts = []
        self.counts = list(counts or [])

    def table(self, name):
        return FakeQuery(self, name)


class Collector011_01Test(unittest.TestCase):
    def setUp(self):
        mock.patch.object(M, "SUPABASE_URL", "https://sb.test").start()
        mock.patch.object(M, "SUPABASE_ANON_KEY", "key").start()
        self.spot = mock.patch.object(M, "spot_get_first_working").start()
        self.klines = mock.patch.object(M, "fetch_klines_paginated").start()

    def tearDown(self):
        mock.patch.stopall()

    def test_target_coin_is_configured(self):
        self.assertEqual(set(M.TARGET_COIN), {"id", "symbol", "name", "rank"})

    def test_client_requires_credentials(self):
        with mock.patch.object(M, "SUPABASE_URL", ""):
            with self.assertRaises(ValueError):
                M.get_supabase_client()

    def test_client_uses_supabase_create_client(self):
        fake_mod = mock.Mock()
        with mock.patch.dict(sys.modules, {"supabase": fake_mod}):
            M.get_supabase_client()
        fake_mod.create_client.assert_called_once_with("https://sb.test", "key")

    def test_has_usdt_symbol(self):
        self.spot.return_value = ({"symbols": [{"symbol": "ONDOUSDT", "status": "TRADING"}, {"symbol": "XUSDT", "status": "BREAK"}]}, "h")
        self.assertTrue(M.binance_has_usdt_symbol("ondo"))
        self.assertFalse(M.binance_has_usdt_symbol("X"))

    def test_has_usdt_symbol_raises_without_exchange_info(self):
        self.spot.return_value = (None, None)
        with self.assertRaises(RuntimeError):
            M.binance_has_usdt_symbol("ONDO")

    def test_parse_klines(self):
        rows = M.parse_binance_klines([_kline(T0)])
        self.assertEqual(rows[0]["date"], "2026-04-01")
        self.assertEqual((rows[0]["close"], rows[0]["volume_quote"], rows[0]["trade_count"], rows[0]["source"]), (11.0, 1100.0, 7, "binance"))

    def test_fetch_all_klines_from_epoch(self):
        M.binance_fetch_all_klines("ONDO")
        self.klines.assert_called_once_with("ONDO", "USDT", 0, delay=M.BINANCE_DELAY)

    def test_save_rows_in_500_chunks(self):
        sb = FakeSupabase()
        rows = M.parse_binance_klines([_kline(T0 + i * 86_400_000) for i in range(501)])
        self.assertEqual(M.save_rows_supabase(sb, "ondo", rows), (501, 2))
        self.assertEqual([len(u[1]) for u in sb.upserts], [500, 1])
        self.assertEqual(sb.upserts[0][2], "coin_id,date")
        self.assertEqual(M.save_rows_supabase(sb, "ondo", []), (0, 0))

    def test_main_happy_path(self):
        sb = FakeSupabase(counts=[10, 12])
        self.spot.return_value = ({"symbols": [{"symbol": f"{M.TARGET_COIN['symbol']}USDT", "status": "TRADING"}]}, "h")
        self.klines.return_value = [_kline(T0), _kline(T0 + 86_400_000)]
        with mock.patch.object(M, "get_supabase_client", return_value=sb), self.assertLogs(M.log, level="INFO") as cm:
            M.main()
        self.assertEqual([u[0] for u in sb.upserts], ["coins", "ohlcv"])
        self.assertEqual(sb.upserts[0][2], "id")
        self.assertIn("Inserted delta : 2", "\n".join(cm.output))

    def test_main_stops_when_pair_missing_or_no_rows(self):
        sb = FakeSupabase()
        with mock.patch.object(M, "get_supabase_client", return_value=sb):
            self.spot.return_value = ({"symbols": []}, "h")
            M.main()
            self.assertEqual(sb.upserts, [])
            self.spot.return_value = ({"symbols": [{"symbol": f"{M.TARGET_COIN['symbol']}USDT", "status": "TRADING"}]}, "h")
            self.klines.return_value = []
            M.main()
        self.assertEqual([u[0] for u in sb.upserts], ["coins"])


if __name__ == "__main__":
    unittest.main()
