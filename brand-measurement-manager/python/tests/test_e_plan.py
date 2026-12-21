"""Slice E — curves, optimiser, power analysis, causal read.   cd python && ../.venv/bin/python -m unittest tests.test_e_plan"""
import unittest

import numpy as np
import pandas as pd

from bmm import curves as cv
from bmm import causal


def _series(n, lo, hi, seed):
    rng = np.random.default_rng(seed)
    return rng.uniform(lo, hi, n)


class Curves(unittest.TestCase):
    def test_recovers_known_parameters(self):
        vmax, k, s, d = 500.0, 30000.0, 1.3, 0.3
        x = _series(48, 500, 45000, 1)
        y = cv._hill(cv._adstock(x, d), vmax, k, s) * (1 + np.random.default_rng(2).normal(0, 0.02, 48))
        f = cv.fit_channel(x, y)
        self.assertEqual(f["status"], "ready")
        self.assertGreater(f["r2"], 0.95)
        # the planning curve is the steady-state one: compare predictions, and the parameters loosely
        for spend in (10000.0, 20000.0, 30000.0):     # inside the range the data covered
            truth = float(cv._hill(spend / (1 - d), vmax, k, s))
            self.assertAlmostEqual(float(cv.response(spend, f)) / truth, 1.0, delta=0.12)
        self.assertAlmostEqual(f["vmax"] / vmax, 1.0, delta=0.2)
        self.assertAlmostEqual(f["s"], s, delta=0.4)

    def test_minimum_data_rules(self):
        self.assertEqual(cv.fit_channel([100] * 5, [3] * 5)["status"], "below_minimum")
        self.assertEqual(cv.fit_channel([1000 + i for i in range(20)], [10] * 20)["status"], "too_little_variation")
        self.assertEqual(cv.fit_channel(list(_series(20, 100, 900, 3)), [0] * 20)["status"], "no_results")

    def test_marginal_matches_slope(self):
        c = {"vmax": 300.0, "k": 8000.0, "s": 1.4}
        num = (float(cv.response(5001.0, c)) - float(cv.response(4999.0, c))) / 2.0
        self.assertAlmostEqual(cv.marginal(5000.0, c), num, places=6)


class Causal(unittest.TestCase):
    def test_detects_a_planted_lift(self):
        rng = np.random.default_rng(11)
        control = 1000 + rng.normal(0, 60, 24)
        outcome = 0.5 * control + rng.normal(0, 8, 24)
        outcome[16:] *= 1.25
        r = causal.prepost(outcome, control, 16)
        self.assertEqual(r["status"], "ready")
        self.assertAlmostEqual(r["effect"], 0.25, delta=0.06)
        self.assertTrue(r["significant"])
        self.assertIn("regression", r["method"].lower())

    def test_below_minimum_is_said(self):
        self.assertEqual(causal.prepost([1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5, 6], 3)["status"], "below_minimum")
        rng = np.random.default_rng(1)
        r = causal.prepost(rng.normal(100, 5, 20), rng.normal(100, 5, 20), 12)
        self.assertEqual(r["status"], "below_minimum")
        self.assertIn("control series", r["note"])

    def test_no_clean_pre_period(self):
        r = causal.cmd_prepost({"weeks": [{"week": "2025-01-%02d" % (i + 1), "outcome": 10 + i, "control": 20 + i, "spend": 100} for i in range(20)]})
        self.assertEqual(r["status"], "below_minimum")


if __name__ == "__main__":
    unittest.main()
