"""021 main(): 부분 사이클은 알트코인에만 허용하고 BTC 에는 허용하지 않는다."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_021_partial_cycles as partial  # noqa: E402


class BtcStrictCycleTest(unittest.TestCase):
    setUp = partial.PartialCycleStorageTest.setUp
    run_pipeline = partial.PartialCycleStorageTest.run_pipeline

    def test_btc_without_its_peak_day_is_not_rebased(self):
        ohlcv = self.db.tables["ohlcv"]
        self.db.tables["ohlcv"] = [r for r in ohlcv if (r["coin_id"], r["date"]) != ("btc", "2021-11-10")]
        # main() 은 BTC 일봉 365개 이상을 요구하므로 뺀 하루를 뒤에 보충한다.
        self.db.tables["ohlcv"].append(dict(coin_id="btc", date="2022-11-10", close=10.0, low=8.0, high=15.0))
        self.assertEqual([r["days_since_peak"] for r in self.run_pipeline()], [800, 805])
        self.assertEqual({r["coin_id"] for r in self.db.tables["alt_cycle_data"]}, {"alt"})
        self.assertEqual({r["coin_id"] for r in self.db.tables["alt_cycle_summary"]}, {"alt"})


if __name__ == "__main__":
    unittest.main()
