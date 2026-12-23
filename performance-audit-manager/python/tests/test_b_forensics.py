import unittest
import numpy as np, pandas as pd
from pam import forensics as X

ACC = {"spend": 1000000.0, "conv_cpa": 500.0}
BASE = {"spend": 100000.0, "days": 120, "impressions": 500000.0, "results": 300.0, "clicks": 5000.0, "stage": "conversion", "score": 72.0}


class JudgeTests(unittest.TestCase):
    def v(self, c=None, flags=(), eff=None):
        return X.judge(dict(BASE, **(c or {})), set(flags), dict({"cost_ratio": 0.8, "mei": 1.1, "csi_score": 90, "ids": 55}, **(eff or {})), ACC)[0]

    def test_scale(self):
        self.assertEqual(self.v(), "scale")
        self.assertEqual(self.v(eff={"cost_ratio": 1.0}), "fix")            # not 10% under the benchmark
        self.assertEqual(self.v(c={"score": 55.0}), "fix")
        self.assertEqual(self.v(c={"stage": "awareness"}, eff={"cost_ratio": None}), "scale")
        self.assertEqual(self.v(c={"stage": "awareness"}, eff={"cost_ratio": None, "mei": 0.8, "csi_score": 50}), "fix")

    def test_stop(self):
        self.assertEqual(self.v(flags=["traffic_integrity", "low_intent"]), "stop")
        self.assertEqual(self.v(flags=["traffic_integrity", "lead_quality"]), "stop")
        self.assertEqual(self.v(flags=["traffic_integrity"]), "fix")         # lost clicks alone is a tracking or placement fix
        self.assertEqual(self.v(flags=["cost"], eff={"cost_ratio": 3.0}), "stop")
        self.assertEqual(self.v(flags=["cost", "lead_quality"], eff={"cost_ratio": 1.8}), "stop")

    def test_fix_when_a_lever_explains_it(self):
        self.assertEqual(self.v(flags=["cost", "fragmentation"], eff={"cost_ratio": 3.0}), "fix")
        self.assertEqual(self.v(flags=["search_waste"]), "fix"); self.assertEqual(self.v(flags=["fatigue"]), "fix")
        self.assertEqual(self.v(flags=["untracked"]), "fix")               # efficient on platform numbers, but unseen in GA4
        self.assertIn("GA4", X.judge(dict(BASE), {"untracked"}, {"cost_ratio": 0.8}, ACC)[1])
        self.assertEqual(self.v(flags=["cost", "quality_score"], eff={"cost_ratio": 2.6}), "fix")

    def test_insufficient(self):
        self.assertEqual(self.v(c={"spend": 4000.0}), "insufficient"); self.assertEqual(X.judge(dict(BASE, days=9, spend=ACC["spend"] * 0.008), set(), {"cost_ratio": 0.8}, ACC)[0], "insufficient")
        # a short flight that took 1% of spend or more (a reservation buy, a launch burst) is judged, not skipped
        self.assertNotEqual(X.judge(dict(BASE, days=9, spend=ACC["spend"] * 0.05), set(), {"cost_ratio": 0.8}, ACC)[0], "insufficient")
        # in an account of several hundred campaigns the spend floor falls with the average campaign's share
        many = dict(ACC, n_campaigns=600)
        self.assertNotEqual(X.judge(dict(BASE, spend=ACC["spend"] * 0.002), set(), {"cost_ratio": 0.8}, many)[0], "insufficient")
        self.assertEqual(X.judge(dict(BASE, spend=ACC["spend"] * 0.002), set(), {"cost_ratio": 0.8}, ACC)[0], "insufficient")
        self.assertEqual(X.judge(dict(BASE, spend=ACC["spend"] * 0.0002), set(), {"cost_ratio": 0.8}, many)[0], "insufficient")
        self.assertEqual(self.v(c={"impressions": 900.0}), "insufficient"); self.assertEqual(X.judge(dict(BASE, results=2.0, spend=1200.0), set(), {"cost_ratio": 1.2}, {"spend": 100000.0, "conv_cpa": 500.0})[0], "insufficient")

    def test_confidence(self):
        self.assertEqual(X.confidence(BASE, True, True, True, True), "high")
        self.assertEqual(X.confidence(BASE, True, False, True, True), "medium")          # no GA4 tie
        self.assertEqual(X.confidence(BASE, True, True, False, True), "medium")          # CRM exists for the account but not for it
        self.assertEqual(X.confidence(dict(BASE, days=30, results=40.0), True, True, True, True), "medium")
        self.assertEqual(X.confidence(dict(BASE, days=20), True, True, True, True), "low")
        self.assertEqual(X.confidence(dict(BASE, stage="awareness", results=0.0), False, True, False, True), "high")


class DecomposeTests(unittest.TestCase):
    def frame(self, cpm2=1.0, noise=0.0, days=60):
        rng = np.random.default_rng(4)
        idx = pd.date_range("2026-05-01", periods=days)
        imps = np.full(days, 10000.0)
        cpm = np.where(np.arange(days) < days // 2, 100.0, 100.0 * cpm2) * (1 + rng.normal(0, noise, days))
        clk = imps * 0.01
        return pd.DataFrame({"spend": imps / 1000 * cpm, "impressions": imps, "clk": clk, "res": clk * 0.1}, index=idx)

    def test_cpm_rise_is_the_lever(self):
        d = X.decompose(self.frame(cpm2=1.5, noise=0.05), None)
        self.assertAlmostEqual(d["total_pct"], 50, delta=3); self.assertTrue(d["significant"]); self.assertEqual(d["lever"], "cpm")
        self.assertAlmostEqual(d["cpm_pts"], d["total_pct"], places=6); self.assertAlmostEqual(d["ctr_pts"], 0, places=6)
        self.assertAlmostEqual(d["lever_saving"], d["spend_b"] * (1 - 1 / (1 + d["total_pct"] / 100)), places=4)
        self.assertGreater(d["ci_low"], 40); self.assertLess(d["ci_high"], 60)

    def test_noise_is_not_significant(self):
        d = X.decompose(self.frame(cpm2=1.0, noise=0.3), None)
        self.assertFalse(d["significant"]); self.assertLess(d["ci_low"], 0); self.assertGreater(d["ci_high"], 0)

    def test_short_flight_uses_history_or_nothing(self):
        short = self.frame(days=10)
        self.assertIsNone(X.decompose(short, None))
        hist = self.frame(days=40).set_index(pd.date_range("2026-01-01", periods=40))
        d = X.decompose(short, hist)
        self.assertEqual(d["period"]["a"]["label"], "the six months before the window")


class AnomalyTests(unittest.TestCase):
    def test_spike_found_and_minimum(self):
        idx = pd.date_range("2026-05-01", periods=56)
        rng = np.random.default_rng(9)
        imps = 10000 * (1 + rng.normal(0, 0.02, 56))
        spend = imps / 1000 * 100 * (1 + rng.normal(0, 0.02, 56))
        spend[30] *= 3
        d = pd.DataFrame({"spend": spend, "impressions": imps, "clk": imps * 0.01, "res": imps * 0.001}, index=idx)
        a = X.anomalies_for(d, "meta", "C")
        hit = [x for x in a if x["metric"] == "cpm"]
        self.assertEqual([x["date"] for x in hit], ["2026-05-31"]); self.assertGreater(hit[0]["z"], 4)
        self.assertIsNone(X.anomalies_for(d.iloc[:20], "meta", "C"))



class OnPlatformTests(unittest.TestCase):
    def test_which_campaigns_collect_results_on_the_platform(self):
        from pam.indices import core as C
        for t, o in (("lead_form", "leads"), ("video", ""), ("video", "awareness"), ("social", "engagement"), ("social", "reach"), ("social", "awareness")):
            self.assertTrue(C.on_platform(t, o), (t, o))
        for t, o in (("search", ""), ("pmax", "sales"), ("social", "traffic"), ("social", "sales"), ("display", ""), ("demand_gen", ""), ("", "")):
            self.assertFalse(C.on_platform(t, o), (t, o))

if __name__ == "__main__":
    unittest.main()
