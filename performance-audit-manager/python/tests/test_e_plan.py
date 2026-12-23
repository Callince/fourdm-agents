"""Slice E — curves, optimiser, power analysis, causal read.   cd python && ../.venv/bin/python -m unittest tests.test_e_plan"""
import unittest

import numpy as np
import pandas as pd

from pam import curves as cv
from pam import planner, causal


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


def _frame(weeks, seed=5):
    rng = np.random.default_rng(seed)
    rows = []
    truth = {"meta|conversion": (400.0, 30000.0, 1.2), "google_ads|conversion": (250.0, 15000.0, 1.0), "meta|awareness": (0.0, 1.0, 1.0)}
    for w in range(weeks):
        wk = (pd.Timestamp("2025-01-06") + pd.Timedelta(weeks=w)).strftime("%Y-%m-%d")
        for ch, (vmax, k, s) in truth.items():
            p, f = ch.split("|")
            spend = float(rng.uniform(8000, 60000)) if vmax else float(rng.uniform(5000, 9000))
            res = float(cv._hill(spend, vmax, k, s) * (1 + rng.normal(0, 0.04))) if vmax else 0.0
            rows.append({"week": wk, "platform": p, "funnel_stage": f, "in_window": w >= weeks // 2, "days": 7, "spend": spend, "results": res})
    return pd.DataFrame(rows)


class Planner(unittest.TestCase):
    def test_split_sums_to_budget_and_respects_bounds(self):
        df = _frame(30)
        r = planner.plan(df, 3300000, 13)
        self.assertEqual(r["method"], "response_curves")
        self.assertIn("52", r["minimum_note"])
        self.assertAlmostEqual(sum(x["amount"] for x in r["split"]), 3300000, delta=1e-6)
        for x in r["split"]:
            base = x["was_share"] * 3300000
            self.assertGreaterEqual(x["amount"], 0.5 * base - 200)
            self.assertLessEqual(x["amount"], 2.0 * base + 200)
        held = [x for x in r["split"] if x["held"]]
        self.assertTrue(any(x["channel"] == "meta|awareness" for x in held))          # no results → no curve → held, with the reason
        self.assertTrue(all(x.get("held_why") for x in held))
        self.assertTrue(r["optimiser"]["success"])
        self.assertGreaterEqual(r["expected_total"]["value"], r["same_split_expected"] - 1e-6)   # never worse than last period's proportions

    def test_optimiser_equalises_marginal_returns(self):
        a, b = {"vmax": 400.0, "k": 30000.0, "s": 1.0}, {"vmax": 250.0, "k": 15000.0, "s": 1.0}
        x, info = planner.optimise([a, b], 60000.0, [1000.0, 1000.0], [59000.0, 59000.0], [30000.0, 30000.0])
        self.assertTrue(info["success"])
        self.assertAlmostEqual(float(x.sum()), 60000.0, places=3)
        self.assertAlmostEqual(cv.marginal(x[0], a) / cv.marginal(x[1], b), 1.0, delta=0.02)

    def test_mix_model_named_honestly_at_52_weeks(self):
        r = planner.plan(_frame(56), 2000000, 13)
        self.assertIn(r["method"], ("mmm", "response_curves"))
        if r["method"] == "mmm":
            self.assertIn("not a Bayesian", r["minimum_note"])
        self.assertAlmostEqual(sum(x["amount"] for x in r["split"]), 2000000, delta=1e-6)

    def test_proportional_fallback_says_why(self):
        rows = []
        for w in range(12):
            wk = (pd.Timestamp("2025-01-06") + pd.Timedelta(weeks=w)).strftime("%Y-%m-%d")
            rows += [{"week": wk, "platform": "meta", "funnel_stage": "conversion", "in_window": True, "days": 7, "spend": 10000 + w, "results": 50},
                     {"week": wk, "platform": "google_ads", "funnel_stage": "conversion", "in_window": True, "days": 7, "spend": 10000 - w, "results": 25}]
        r = planner.plan(pd.DataFrame(rows), 500000, 10)
        self.assertEqual(r["method"], "proportional")
        self.assertIn("too little variation", r["minimum_note"])
        self.assertAlmostEqual(sum(x["amount"] for x in r["split"]), 500000, delta=1e-6)
        by = {x["platform"]: x for x in r["split"]}
        self.assertGreater(by["meta"]["share"], by["google_ads"]["share"])           # the cheaper results get more

    def test_power_analysis_known_value(self):
        # 10% → 12% (a 20% relative lift), alpha 0.05 two-sided, power 0.8: 3,841 per arm (Fleiss; statsmodels NormalIndPower gives 3,835).
        n = planner.power_two_proportions(0.10, 0.20)
        self.assertAlmostEqual(n, 3841, delta=12)
        self.assertIsNone(planner.power_two_proportions(0.0, 0.2))
        t = planner.size_tests([{"id": "T1", "p1": 0.10, "mde_rel": 0.2, "daily_n": 1000, "unit_cost": 12}])[0]
        self.assertEqual(t["duration_days"], int(np.ceil(2 * n / 1000)))
        self.assertAlmostEqual(t["budget"], 2 * n * 12)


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
