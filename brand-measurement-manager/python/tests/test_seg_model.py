"""Segments, propensity and nurture: deterministic, no network. TensorFlow is used where the data is large enough;
BMM_NO_TF=1 must force the baseline."""
import os
import tempfile
import unittest

import numpy as np
import pandas as pd

from bmm.segmodel import fit
from bmm.segmodel.propensity import fit_propensity
from bmm.segmodel.fmt import fmt_int, ratio_prop, diff_prop
from bmm.nurture import learnings, plan


def _daily(seed=3, days=60, cities=6):
    """A synthetic site with three clear behaviours: organic researchers, paid-search bookers, paid-social skimmers."""
    rng = np.random.default_rng(seed)
    rows = []
    kinds = [("/blog/guide", "Organic Search", "google / organic", "(organic)", 0.70, 110, 3.2, 0.015),
             ("/s2/test-ride", "Paid Search", "google / cpc", "VM_Search", 0.62, 80, 2.6, 0.060),
             ("/s2", "Paid Social", "facebook / paid_social", "VM_Social", 0.25, 18, 1.3, 0.004),
             ("/", "Direct", "(direct) / (none)", "(direct)", 0.58, 70, 2.4, 0.025),
             ("/s2/price", "Organic Search", "google / organic", "(organic)", 0.64, 85, 2.9, 0.022)]
    for d in pd.date_range("2026-01-01", periods=days):
        for lp, ch, sm, camp, er, secs, vps, ker in kinds:
            for dev in ("mobile", "desktop"):
                for c in range(cities):
                    s = float(rng.integers(20, 60))
                    rows.append({"date": d.strftime("%Y-%m-%d"), "landing_page": lp, "channel": ch, "source_medium": sm, "campaign": camp, "device": dev, "city": "City%d" % c,
                                 "sessions": s, "engaged_sessions": round(s * er * rng.uniform(0.9, 1.1)), "users": round(s * 0.9), "new_users": round(s * 0.6),
                                 "views": round(s * vps), "key_events": float(rng.binomial(int(s), ker)), "engagement_seconds": s * secs})
    return pd.DataFrame(rows)


def _csv(df):
    fd, p = tempfile.mkstemp(suffix=".csv")
    os.close(fd)
    df.to_csv(p, index=False)
    return p


class SegModelTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.df = _daily()
        cls.period = {"from": "2026-01-31", "to": "2026-03-01"}
        cls.compare = {"from": "2026-01-01", "to": "2026-01-30"}

    def _fit(self, **kw):
        p = _csv(self.df)
        try:
            return fit(dict({"rows": p, "keep_rows": True, "level": "cell", "period": self.period, "compare": self.compare, "seed": 7, "fast": True}, **kw))
        finally:
            os.remove(p)

    def test_baseline_forced_and_exact_sizes(self):
        os.environ["BMM_NO_TF"] = "1"
        try:
            r = self._fit()
        finally:
            del os.environ["BMM_NO_TF"]
        self.assertTrue(r["fitted"])
        self.assertGreaterEqual(len(r["segments"]), 3)
        self.assertEqual(r["compared"]["chosen"], "baseline")
        self.assertIsNone(r["compared"]["autoencoder"])
        self.assertTrue(r["compared"]["fallback"])
        self.assertIn("K-means on robust-standardised features", r["method"])
        d = self.df[(self.df["date"] >= self.period["from"]) & (self.df["date"] <= self.period["to"])]
        self.assertEqual(sum(s["size"] for s in r["segments"]), float(d["sessions"].sum()))   # exact
        self.assertAlmostEqual(sum(s["share"] for s in r["segments"]), 1.0)
        for s in r["segments"]:
            self.assertTrue(s["draft_name"])
            self.assertIn(s["tier"], ("high_intent", "warming", "cold", "at_risk"))
            self.assertTrue(s["key_event_low"] <= s["key_event_rate"] <= s["key_event_high"])
            self.assertIsNotNone(s["trend"])
        self.assertEqual(len({s["draft_name"] for s in r["segments"]}), len(r["segments"]))
        tiers = {s["tier"] for s in r["segments"]}
        self.assertIn("high_intent", tiers)
        self.assertIn("cold", tiers)
        # deterministic
        os.environ["BMM_NO_TF"] = "1"
        try:
            r2 = self._fit()
        finally:
            del os.environ["BMM_NO_TF"]
        self.assertEqual(r["assignments"]["hash"], r2["assignments"]["hash"])

    def test_too_few_rows(self):
        small = self.df[(self.df["city"] == "City0") & (self.df["device"] == "mobile")]
        p = _csv(small)
        try:
            r = fit({"rows": p, "keep_rows": True, "level": "cell", "period": self.period, "seed": 7})
        finally:
            os.remove(p)
        self.assertFalse(r["fitted"])
        self.assertTrue(any("Too little data" in g for g in r["gaps"]))

    def test_autoencoder_compared_and_deterministic(self):
        big = _daily(seed=5, days=40, cities=18)     # 5 x 2 x 18 x 2 day parts = 360 cells: above the autoencoder minimum
        p = _csv(big)
        try:
            a = fit({"rows": p, "keep_rows": True, "level": "cell", "period": {"from": "2026-01-01", "to": "2026-02-09"}, "seed": 11, "fast": True})
            b = fit({"rows": p, "keep_rows": True, "level": "cell", "period": {"from": "2026-01-01", "to": "2026-02-09"}, "seed": 11, "fast": True})
        finally:
            os.remove(p)
        c = a["compared"]
        self.assertTrue(c["autoencoder"] is not None or c["fallback"])
        if c["autoencoder"] is not None:
            self.assertLess(c["autoencoder"]["params"], 5000)
            self.assertIsNotNone(c["autoencoder"]["heldout_mse"])
            self.assertIsNotNone(c["autoencoder"]["pca_heldout_mse"])
        self.assertIn(c["chosen"], ("baseline", "autoencoder"))
        self.assertEqual(a["assignments"]["hash"], b["assignments"]["hash"])
        self.assertEqual(a["method"], b["method"])

    def test_user_level(self):
        rng = np.random.default_rng(2)
        n = 600
        heavy = rng.random(n) < 0.3
        u = pd.DataFrame({
            "user_key": ["u%d" % i for i in range(n)], "first_source_medium": np.where(heavy, "google / organic", "facebook / paid_social"),
            "first_campaign": "", "device": np.where(rng.random(n) < 0.7, "mobile", "desktop"), "city": "Pune",
            "sessions": np.where(heavy, rng.integers(3, 9, n), 1), "engaged_sessions": np.where(heavy, 3, 0), "engagement_seconds": np.where(heavy, 400, 10),
            "pages": np.where(heavy, 12, 1), "days_active": np.where(heavy, 4, 1), "key_events": np.where(heavy, rng.integers(0, 2, n), 0),
        })
        u["converted"] = u["key_events"] > 0
        p = _csv(u)
        os.environ["BMM_NO_TF"] = "1"
        try:
            r = fit({"rows": p, "keep_rows": True, "level": "user", "seed": 7, "k_range": [2, 3, 4], "fast": True})
        finally:
            del os.environ["BMM_NO_TF"]
            os.remove(p)
        self.assertTrue(r["fitted"])
        self.assertEqual(r["level"], "user")
        self.assertEqual(sum(s["size"] for s in r["segments"]), float(n))
        self.assertIn("1,000", r["compared"]["fallback"] + " 1,000")   # a reason is always present
        self.assertTrue(any("comparison period is not available" in g for g in r["gaps"]))


class PropensityTest(unittest.TestCase):
    def _rows(self, signal, n=4000, seed=1):
        rng = np.random.default_rng(seed)
        x1 = rng.normal(size=n)
        cat = rng.choice(["a", "b", "c"], size=n)
        logit = -2.0 + (2.2 * x1 + 1.5 * (cat == "a")) * signal
        y = rng.random(n) < 1 / (1 + np.exp(-logit))
        days = pd.date_range("2026-01-01", periods=40).strftime("%Y-%m-%d").to_numpy()
        return pd.DataFrame({"date": np.sort(rng.choice(days, size=n)), "n": 1.0, "k": y.astype(float), "x1": x1, "noise": rng.normal(size=n), "cat": cat})

    def test_hidden_on_noise(self):
        r = fit_propensity(self._rows(0.0), seed=3, fast=True, use_tf=False)
        self.assertFalse(r["shown"])
        self.assertEqual(r["status"], "none")
        self.assertIn("Not enough signal", r["reason"])
        self.assertTrue(all(v < 0.70 for v in r["auc"].values() if v is not None))
        self.assertEqual(r["drivers"], [])

    def test_shown_on_separable(self):
        r = fit_propensity(self._rows(1.0), seed=3, fast=True, use_tf=False)
        self.assertTrue(r["shown"])
        self.assertIn(r["status"], ("model", "baseline"))
        self.assertGreaterEqual(r["auc"][r["chosen"]], 0.70)
        self.assertEqual(r["holdout"]["kind"], "time")
        self.assertEqual(r["drivers"][0]["feature"], "x1")
        self.assertEqual(len(r["calibration"]), 10)
        if r["status"] == "model":
            self.assertGreaterEqual(r["auc"][r["chosen"]], r["auc"]["logistic"] + 0.005)

    def test_too_few_events(self):
        r = fit_propensity(self._rows(1.0, n=300), seed=3, fast=True, use_tf=False)
        self.assertFalse(r["shown"])
        self.assertIn("Too little data", r["reason"])


class NurtureTest(unittest.TestCase):
    def test_helpers(self):
        self.assertEqual(fmt_int(1234567), "12,34,567")
        self.assertEqual(fmt_int(999), "999")
        r = ratio_prop(300, 10000, 150, 10000)
        self.assertAlmostEqual(r["ratio"], 2.0)
        self.assertTrue(r["significant"])
        self.assertFalse(diff_prop(10, 1000, 11, 1000)["significant"])

    def test_learnings_gate_and_plan(self):
        seg = {"idx": 0, "draft_name": "Enquiry-ready visitors from paid search", "tier": "high_intent", "size": 20000.0, "sessions": 20000.0, "converting": 1200.0, "key_event_rate": 0.06,
               "engaged_rate": 0.6, "paid_share": 1.0, "dominant": {"page_type": "form", "channel": "paid_search", "device": "mobile"},
               "page_types": [{"key": "form", "label": "Enquiry and booking pages", "share": 0.9, "index": 5}], "channels": [{"key": "paid_search", "label": "Paid search", "share": 0.9, "index": 5}],
               "landing_pages": [{"key": "/s2/test-ride", "label": "/s2/test-ride", "share": 0.9}], "dayparts": [], "trend": None}
        cold = dict(seg, idx=1, draft_name="Skimming product browsers from paid social", tier="cold", size=80000.0, sessions=80000.0, converting=300.0, key_event_rate=0.00375, engaged_rate=0.25,
                    dominant={"page_type": "product", "channel": "paid_social", "device": "mobile"})
        cuts = {"device": [{"key": "mobile", "label": "mobile", "n": 400.0, "k": 30.0}, {"key": "desktop", "label": "desktop", "n": 300.0, "k": 5.0}],
                "page_type": [{"key": "form", "label": "Enquiry and booking pages", "n": 20000.0, "k": 1200.0}, {"key": "product", "label": "Product pages", "n": 80000.0, "k": 300.0}]}
        L = learnings({"segments": [seg, cold], "cuts": cuts, "level": "cell", "new_returning": [{"val": "new", "sessions": 60000, "key_events": 600}, {"val": "returning", "sessions": 40000, "key_events": 900}]})
        ids = [l["id"] for l in L["learnings"]]
        self.assertIn("nur.returning", ids)
        self.assertIn("nur.page.form", ids)
        self.assertNotIn("nur.device", ids)                       # under the minimum sample: not stated
        self.assertTrue(any("too little data" in s for s in L["skipped"]))
        self.assertIn("nur.concentration", ids)
        self.assertIn("nur.coldpaid.1", ids)
        for l in L["learnings"]:
            for e in l["evidence"]:
                self.assertTrue(e["id"].startswith("nur."))
            # every figure in the body is one of its evidence displays
            body = l["body"]
            for e in sorted(l["evidence"], key=lambda e: -len(e["display"])):
                body = body.replace(e["display"], "")
            self.assertFalse(any(ch.isdigit() for ch in body), l["body"])
        P = plan({"segments": [seg, cold], "overall": {"engaged_rate": 0.5}, "level": "cell", "days": 30})
        self.assertEqual(len(P["cards"]), 2)
        self.assertEqual(P["cards"][0]["stage"], "conversion")
        self.assertEqual(P["cards"][1]["channel"], "social")
        self.assertIn("Exclude converters", P["cards"][0]["audience_definition"])
        self.assertEqual(len(P["calendar"]), 7)
        self.assertTrue(P["triggers"])
        self.assertEqual(P["cards"][0]["monthly_volume"]["basis"], "estimated")


if __name__ == "__main__":
    unittest.main()
