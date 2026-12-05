"""lib.predictor.train 단위 테스트 (#8). XGBoost 모델은 가벼운 fake 로 대체."""
import logging
import sys
import types
import unittest
from unittest import mock

import numpy as np
import pandas as pd

from lib.common.config import (
    FEATURE_COLS, FEATURE_COLS_BEAR, FEATURE_COLS_BTC_REG, TARGET_DUR, TARGET_HI, TARGET_LO, TARGET_PHASE,
    XGB_REG_PARAMS, XGB_REG_PARAMS_BTC,
)
# xgboost 미설치 환경(로컬)에서만 import 동안 stub 주입 후 xgboost 키만 제거 (누수 방지)
try:
    import xgboost  # noqa: F401
    from lib.predictor import train as tr
except ImportError:
    sys.modules["xgboost"] = types.SimpleNamespace(XGBRegressor=object, XGBClassifier=object)
    try:
        from lib.predictor import train as tr
    finally:
        sys.modules.pop("xgboost", None)

ALL_COLS = sorted(set(FEATURE_COLS) | set(FEATURE_COLS_BEAR) | set(FEATURE_COLS_BTC_REG))


class FakeModel:
    instances = []

    def __init__(self, **params):
        self.params = params
        self.fit_cols = None
        FakeModel.instances.append(self)

    def fit(self, X, y):
        self.fit_cols = list(X.columns)
        self.mean = float(np.mean(y))
        self.feature_importances_ = np.linspace(1, 0, len(X.columns))
        return self

    def predict(self, X):
        return np.full(len(X), self.mean)


class FakeClassifier(FakeModel):
    def predict(self, X):
        return np.full(len(X), int(round(self.mean)))


def _frame(n, symbol="ADA", phase=None):
    rng = np.random.default_rng(0)
    df = pd.DataFrame(rng.random((n, len(ALL_COLS))), columns=ALL_COLS)
    df["symbol"] = symbol
    df[TARGET_HI] = rng.random(n)
    df[TARGET_LO] = -rng.random(n)
    df[TARGET_DUR] = rng.random(n) * 3
    df[TARGET_PHASE] = phase if phase is not None else np.arange(n) % 2
    return df


class TrainTestBase(unittest.TestCase):
    def setUp(self):
        FakeModel.instances = []
        mock.patch.object(tr, "XGBRegressor", FakeModel).start()
        mock.patch.object(tr, "XGBClassifier", FakeClassifier).start()

    def tearDown(self):
        mock.patch.stopall()


class BottomModelsTest(TrainTestBase):
    def test_empty_returns_empty(self):
        self.assertEqual(tr.train_bottom_models(pd.DataFrame()), {})

    def test_trains_only_groups_with_30_samples(self):
        btc = _frame(30, "BTC")
        alt = _frame(29, "ETH")
        df = pd.concat([btc, alt], ignore_index=True)
        df["bottom_norm_lo"], df["bottom_day"], df["trend_label"] = 1.0, 100, 0
        out = tr.train_bottom_models(df)
        self.assertEqual(set(out), {"BTC"})
        self.assertEqual(set(out["BTC"]), {"bottom_lo", "bottom_day", "trend"})
        self.assertEqual(out["BTC"]["bottom_lo"].fit_cols, FEATURE_COLS)


class BoxRegGroupTest(TrainTestBase):
    def test_too_few_samples_skipped(self):
        self.assertEqual(tr.train_box_reg_group("ALT_BEAR", _frame(7)), (None, None))

    def test_btc_group_uses_btc_cols_and_params(self):
        models, metrics = tr.train_box_reg_group("BTC_BULL", _frame(20, "BTC"))
        self.assertEqual(models[TARGET_HI].fit_cols, FEATURE_COLS_BTC_REG)
        self.assertEqual(models[TARGET_HI].params, XGB_REG_PARAMS_BTC)
        self.assertEqual(set(metrics), {TARGET_HI, TARGET_LO, TARGET_DUR})
        self.assertTrue(all(v >= 0 for v in models["sigma"].values()))

    def test_alt_bear_and_bull_feature_cols(self):
        bear, _ = tr.train_box_reg_group("ALT_BEAR", _frame(20))
        bull, _ = tr.train_box_reg_group("ALT_BULL", _frame(20))
        self.assertEqual(bear[TARGET_HI].fit_cols, FEATURE_COLS_BEAR)
        self.assertEqual(bull[TARGET_HI].fit_cols, FEATURE_COLS)
        self.assertEqual(bull[TARGET_HI].params, XGB_REG_PARAMS)


class BoxModelsTest(TrainTestBase):
    def test_insufficient_data_raises(self):
        with self.assertRaises(ValueError):
            tr.train_box_models(_frame(9))

    def test_trains_phase_and_regression_groups(self):
        df = pd.concat([_frame(40, "BTC"), _frame(40, "ETH")], ignore_index=True)
        models, metrics = tr.train_box_models(df)
        self.assertEqual(set(models), {"BTC", "ALT", "BTC_BEAR", "BTC_BULL", "ALT_BEAR", "ALT_BULL"})
        self.assertIn(TARGET_PHASE, models["BTC"])
        self.assertTrue(0.0 <= metrics["ALT"][TARGET_PHASE] <= 1.0)

    def test_small_btc_group_skipped_and_meta_symbol_supported(self):
        df = pd.concat([_frame(5, "BTC"), _frame(40, "ETH")], ignore_index=True).rename(columns={"symbol": "meta_symbol"})
        models, _ = tr.train_box_models(df)
        self.assertNotIn("BTC", models)
        self.assertNotIn("BTC_BEAR", models)
        self.assertIn("ALT", models)

    def test_feature_weights_applied_without_mutating_input(self):
        df = _frame(40, "ETH")
        before = df.copy()
        tr.train_box_models(df)
        pd.testing.assert_frame_equal(df, before)


class FeatureImportanceTest(TrainTestBase):
    def _models(self):
        df = pd.concat([_frame(40, "BTC"), _frame(40, "ETH")], ignore_index=True)
        return tr.train_box_models(df)[0]

    def test_get_feature_importance_structure(self):
        out = tr.get_feature_importance(self._models())
        self.assertEqual(set(out), {"BTC", "ALT", "BTC_BEAR", "BTC_BULL", "ALT_BEAR", "ALT_BULL"})
        self.assertEqual(out["BTC"]["phase"].index[0], FEATURE_COLS[0])
        self.assertEqual(set(out["ALT_BEAR"]), {TARGET_HI, TARGET_LO, TARGET_DUR, "combined"})
        self.assertEqual(list(out["ALT_BEAR"]["combined"].index)[0], FEATURE_COLS_BEAR[0])

    def test_get_feature_importance_empty(self):
        self.assertEqual(tr.get_feature_importance({}), {})

    def test_print_feature_importance_logs(self):
        with self.assertLogs(tr.log, level=logging.INFO) as cm:
            tr.print_feature_importance(self._models())
        text = "\n".join(cm.output)
        self.assertIn("[BTC phase]", text)
        self.assertIn("[ALT_BULL]", text)


if __name__ == "__main__":
    unittest.main()
