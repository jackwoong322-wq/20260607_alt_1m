"""042_backtest_subbox_strategy 단위 테스트 (#8). 그래프 저장은 mock."""
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from script_loader import fake_response, load_script_module  # noqa: E402

M = load_script_module("042_backtest_subbox_strategy.py")


def _sb(coin, parent, idx, lower):
    return {"coin_id": coin, "cycle_number": 1, "parent_box_index": parent, "sub_box_index": idx, "lower": lower, "duration": 10}


class Backtest042Test(unittest.TestCase):
    def setUp(self):
        mock.patch.object(M, "SUPABASE_URL", "https://sb.test").start()
        mock.patch.object(M, "SUPABASE_ANON_KEY", "key").start()
        self.fetch = mock.patch.object(M, "fetch_all_supabase").start()
        self.plt = mock.patch.object(M, "plt").start()
        self.makedirs = mock.patch("os.makedirs").start()

    def tearDown(self):
        mock.patch.stopall()

    def _run(self):
        with self.assertLogs(M.log, level="INFO") as cm:
            M.run_backtest()
        return "\n".join(cm.output)

    def test_total_cost_is_round_trip_fee_plus_slippage(self):
        self.assertAlmostEqual(M.TOTAL_COST, (0.0004 + 0.0010) * 2)

    def test_no_trades_warns_and_skips_plot(self):
        self.fetch.return_value = [_sb("btc", 0, 0, 100.0), _sb("btc", 1, 0, 0.0), _sb("btc", 1, 1, 50.0)]
        with self.assertLogs(M.log, level="WARNING") as cm:
            M.run_backtest()
        self.assertIn("No trades", cm.output[-1])
        self.plt.savefig.assert_not_called()

    def test_short_pnl_win_rate_and_plot(self):
        self.fetch.return_value = [
            _sb("btc", 0, 0, 100.0), _sb("btc", 0, 1, 90.0),   # +10% - cost → win
            _sb("eth", 0, 0, 100.0), _sb("eth", 0, 1, 100.0),  # 0% - cost → loss
        ]
        out = self._run()
        self.assertIn("총 매매 횟수: 2회", out)
        self.assertIn("승리 횟수: 1회", out)
        self.assertIn("승률(Win Rate): 50.00%", out)
        net = [(0.10 - M.TOTAL_COST) * 100, (0.0 - M.TOTAL_COST) * 100]
        self.assertIn(f"단리 누적 순수익률: {sum(net):.2f}%", out)
        self.plt.savefig.assert_called_once_with("reports/backtest_pnl.png", dpi=150)
        history = self.plt.plot.call_args.args[0]
        self.assertAlmostEqual(history[-1], sum(net))
        self.makedirs.assert_called_once_with("reports", exist_ok=True)

    def test_fetch_and_headers(self):
        mock.patch.stopall()
        mock.patch.object(M, "SUPABASE_URL", "https://sb.test").start()
        mock.patch.object(M, "SUPABASE_ANON_KEY", "key").start()
        with mock.patch.object(M.requests, "get", return_value=fake_response(200, [{"a": 1}])) as get:
            self.assertEqual(M.fetch_all_supabase("t", "a", {"x": 1}), [{"a": 1}])
        self.assertEqual(get.call_args.kwargs["params"], {"select": "a", "x": 1})
        with mock.patch.object(M, "SUPABASE_URL", ""):
            with self.assertRaises(ValueError):
                M.get_supabase_headers()


if __name__ == "__main__":
    unittest.main()
