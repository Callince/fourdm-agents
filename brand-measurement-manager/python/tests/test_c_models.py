"""Slice C — Markov removal effect on a chain small enough to solve by hand, and the conversion-driver model's minimum-data rule."""
import unittest

import numpy as np
import pandas as pd

from bmm.attribution import from_users, markov_removal
from bmm.lookalike import fit


class Markov(unittest.TestCase):
    def test_known_chain(self):
        # paths: A>B converts, A alone is lost, B alone converts.
        # start→A 2/3, start→B 1/3; A→B 1/2, A→null 1/2; B→conversion 1.  P(conversion) = 2/3·1/2 + 1/3 = 2/3.
        # without A: only start→B survives → 1/3 → removal effect 1 − (1/3)/(2/3) = 1/2.  without B: 0 → removal effect 1.
        r = markov_removal([(["A", "B"], True, 1), (["A"], False, 1), (["B"], True, 1)])
        ch = dict((c["channel"], c) for c in r["channels"])
        self.assertAlmostEqual(r["p_conversion"], 2 / 3.0)
        self.assertAlmostEqual(ch["A"]["removal_effect"], 0.5)
        self.assertAlmostEqual(ch["B"]["removal_effect"], 1.0)
        self.assertAlmostEqual(ch["A"]["share"], 1 / 3.0)
        self.assertAlmostEqual(ch["B"]["share"], 2 / 3.0)

    def test_weights_and_loops(self):
        # a channel that repeats (A>A) must not break the solve; weights count as repeated paths
        r = markov_removal([(["A", "A"], True, 3), (["A"], False, 3)])
        # start→A 1; A→A 1/3, A→conversion 1/3, A→null 1/3 → P = (1/3)/(1 − 1/3) = 1/2
        self.assertAlmostEqual(r["p_conversion"], 0.5)
        self.assertAlmostEqual(r["channels"][0]["removal_effect"], 1.0)

    def test_no_conversions(self):
        r = markov_removal([(["A"], False, 1)])
        self.assertEqual(r["p_conversion"], 0.0)
        self.assertIsNone(r["channels"][0]["removal_effect"])            # 0 ÷ 0 — not shown as 0

    def test_from_users_minimum(self):
        u = pd.DataFrame({"touchpoints": ['["Paid Social","Paid Search"]', '["Paid Social"]'], "converted": ["true", "false"]})
        out = from_users(u, [])
        self.assertFalse(out["available"])
        self.assertEqual(out["reason"], "below minimum")
        big = pd.DataFrame({"touchpoints": ['["Paid Social","Paid Search"]'] * 40 + ['["Paid Social"]'] * 60, "converted": ["true"] * 40 + ["false"] * 60})
        out = from_users(big, [{"channel": "Paid Search", "key_events": 30}, {"channel": "Paid Social", "key_events": 10}])
        self.assertTrue(out["available"])
        ch = dict((c["channel"], c) for c in out["channels"])
        self.assertAlmostEqual(ch["Paid Search"]["ga4_share"], 0.75)
        self.assertAlmostEqual(ch["Paid Search"]["removal_effect"], 1.0)
        self.assertAlmostEqual(ch["Paid Social"]["removal_effect"], 1.0)


class Lookalike(unittest.TestCase):
    def users(self, n, rate_hi, rate_lo, seed=3):
        rng = np.random.default_rng(seed)
        days = rng.integers(1, 8, n)
        p = np.where(days >= 4, rate_hi, rate_lo)
        return pd.DataFrame({"user_key": np.arange(n), "sessions": rng.integers(1, 6, n), "engaged_sessions": rng.integers(0, 3, n), "engagement_seconds": rng.integers(0, 300, n),
                             "pages": rng.integers(1, 12, n), "days_active": days, "device": rng.choice(["mobile", "desktop"], n), "city": rng.choice(["Pune", "Kochi", "Chennai"], n),
                             "first_source_medium": rng.choice(["facebook / paid", "google / cpc"], n), "converted": rng.random(n) < p})

    def test_below_minimum_reports_the_count(self):
        u = self.users(2000, 0.2, 0.02)
        out = fit(u)
        self.assertEqual(out["status"], "below_minimum")
        self.assertEqual(out["converters"], int(u["converted"].sum()))
        self.assertIsNone(out["auc"])
        self.assertEqual(out["drivers"], [])
        self.assertIn("1,000", out["note"])

    def test_fits_above_minimum_and_finds_the_planted_driver(self):
        u = self.users(6000, 0.6, 0.05)
        self.assertGreaterEqual(int(u["converted"].sum()), 1000)
        out = fit(u)
        self.assertEqual(out["status"], "ready")
        self.assertGreater(out["auc"], 0.75)
        self.assertEqual(out["drivers"][0]["feature"], "days_active")
        self.assertEqual(out["drivers"][0]["direction"], "higher → more likely")
        self.assertIn("permutation", out["method"])


if __name__ == "__main__":
    unittest.main()
