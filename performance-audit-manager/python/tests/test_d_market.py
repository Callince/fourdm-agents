"""Slice D: the tagging ladder, the spend model (leave one brand out on the synthetic panel) and the display rules.
Run:  cd python && ../.venv/bin/python -m unittest tests.test_d_market      (no network, no model)"""
import copy
import datetime
import math
import random
import unittest

from pam import demomarket, spendmodel, tagging

COMPS = [("Ather Energy", "atherenergy.com"), ("Ola Electric", "olaelectric.com"), ("TVS iQube", "tvsmotor.com"), ("Bajaj Chetak", "chetak.com"), ("Hero Vida", "vidaworld.com")]
BRIEF = {"brand": {"name": "Voltra Motors", "key": "voltramotors.example", "domain": "voltramotors.example"},
         "competitors": [{"name": n, "key": k, "domain": k} for n, k in COMPS], "end": "2026-10-31"}


class DemoMarket(unittest.TestCase):
    def test_deterministic_and_keyed_off_names(self):
        a, b = demomarket.build(BRIEF), demomarket.build(BRIEF)
        self.assertEqual(a["ads"], b["ads"])
        self.assertEqual(a["calibration"], b["calibration"])
        keys = set(x["competitor_key"] for x in a["ads"])
        self.assertEqual(keys, set(k for _, k in COMPS) | {"voltramotors.example"})
        # a name the designer never saw still gets a footprint
        other = demomarket.build({"competitors": [{"name": "Zed Mobility", "key": "zed-mobility", "domain": ""}], "end": "2026-10-31"})
        self.assertGreater(len(other["ads"]), 10)

    def test_panel_shape(self):
        cal = demomarket.build(BRIEF)["calibration"]
        self.assertEqual(len(set(p["brand_key"] for p in cal)), 14)
        self.assertEqual(set(p["platform"] for p in cal), {"meta", "google", "search"})
        self.assertTrue(all(p["truth"] > 0 for p in cal))
        self.assertFalse(any("voltra" in p["brand_key"] for p in cal))


class TaggingLadder(unittest.TestCase):
    def setUp(self):
        self.d = demomarket.build(BRIEF)
        self.items = [{"id": a["ad_id"], "kind": "ad", "headline": a["headline"], "text": a["body"]} for a in self.d["ads"]]
        self.out = tagging.run({"items": self.items})

    def test_rules_first_and_methods_recorded(self):
        st = self.out["stats"]
        self.assertEqual(st["n"], len(self.items))
        self.assertGreater(st["by_method"]["rules"], 0.7 * st["n"])
        for it in self.out["items"]:
            self.assertIn(it["method"], ("rules", "local"))
            self.assertTrue(0 <= it["confidence"] <= 1)
            self.assertIn(it["theme"], tagging.THEME_LABEL)

    def test_only_the_unsure_go_to_a_model_and_are_capped(self):
        st = self.out["stats"]
        self.assertLessEqual(len(self.out["unsure_ids"]), int(math.ceil(0.10 * st["n"])))
        self.assertLess(st["unsure_share"], 0.2)
        unsure = set(i["id"] for i in self.out["items"] if i["unsure"])
        self.assertTrue(set(self.out["unsure_ids"]) <= unsure)
        self.assertEqual(tagging.run({"items": self.items, "max_model": 5})["unsure_ids"].__len__(), 5)
        self.assertEqual(tagging.run({"items": self.items, "max_model": 0})["unsure_ids"], [])

    def test_agreement_with_designed_labels(self):
        designed = dict((a["ad_id"], a["raw"]["designed_theme"]) for a in self.d["ads"])
        sure = [i for i in self.out["items"] if not i["unsure"] and designed[i["id"]]]
        ok = sum(1 for i in sure if i["theme"] == designed[i["id"]])
        self.assertGreaterEqual(ok / float(len(sure)), 0.9)
        # copy with no lexicon signal is mostly left to the next rung, never forced into a theme with confidence
        vague = [i for i in self.out["items"] if designed[i["id"]] is None]
        self.assertGreater(sum(1 for i in vague if i["unsure"]) / float(len(vague)), 0.6)

    def test_offers_hooks_tone(self):
        r = tagging.run({"items": [{"id": 1, "kind": "ad", "headline": "Flat ₹10,000 off on the S1 Pro", "text": "Offer ends soon. Hurry!"},
                                   {"id": 2, "kind": "ad", "headline": "EMI from ₹2,499 per month", "text": "Zero down payment and no-cost EMI. Apply for a loan online."},
                                   {"id": 3, "kind": "ad", "headline": "Why pay for petrol?", "text": "Running cost of 25 paise per km. Save more."}]})["items"]
        self.assertEqual(r[0]["theme"], "price_offer")
        self.assertIn("10,000 off", r[0]["offer"])
        self.assertEqual(r[1]["theme"], "finance_emi")
        self.assertIn("emi from", r[1]["offer"])
        self.assertEqual(r[2]["theme"], "savings")
        self.assertEqual(r[2]["hook"], "question")

    def test_sentiment_english_and_hinglish(self):
        cases = [("Mast scooter hai, range bhi badhiya", 1), ("Bahut accha experience", 1), ("Service bilkul bekar hai", -1), ("Ghatiya build quality, paisa barbaad", -1),
                 ("Accha nahi hai, mat lo", -1), ("Not good, range is not what they claim", -1), ("Worst after sales", -1), ("Love the design", 1), ("Price kitna hai on road?", 0), ("EMI details please", 0)]
        for text, want in cases:
            s, conf, unsure = tagging.sentiment_of(text)
            self.assertEqual((s > 0) - (s < 0), want, text)
            self.assertFalse(unsure, text)
        s, conf, unsure = tagging.sentiment_of("Good scooter but service is slow")
        self.assertTrue(unsure)            # mixed → next rung
        self.assertTrue(tagging.sentiment_of("hmm ok")[2])

    def test_empty(self):
        self.assertEqual(tagging.run({"items": []})["items"], [])


def noisy(points, sd, seed=3):
    r = random.Random(seed)
    out = copy.deepcopy(points)
    eff = {}
    for p in out:
        e = eff.setdefault((p["brand_key"], p["platform"]), r.gauss(0, sd))
        p["truth"] = p["truth"] * math.exp(e)
    return out


class SpendModel(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cal = demomarket.build(BRIEF)["calibration"]
        cls.ads = [p for p in cls.cal if p["platform"] != "search"]
        cls.predict = [{"key": "ather", "platform": "meta", "category_key": "electric-two-wheelers", "geo": "IN", "footprint": {"active_ads": 84, "run_days": 36, "new_creatives_per_week": 5.5, "video_share": .56, "carousel_share": .16, "placements": 3.1}},
                       {"key": "ather", "platform": "google", "category_key": "electric-two-wheelers", "geo": "IN", "footprint": {"active_ads": 0}},
                       {"key": "new", "platform": "meta", "category_key": "never-seen-category", "geo": "IN", "footprint": {"active_ads": 30, "run_days": 20, "new_creatives_per_week": 2, "video_share": .3, "carousel_share": .2, "placements": 2}}]
        cls.fit = spendmodel.fit({"points": cls.ads, "predict": cls.predict, "modelled_ok": True})

    def test_lobo_on_the_synthetic_panel(self):
        m = self.fit["model"]
        self.assertEqual(m["status"], "ready")
        self.assertEqual(m["n_brands"], 14)
        self.assertEqual(m["validation"], "leave-one-brand-out")
        self.assertEqual(m["held_out_points"], len(self.ads))     # every point was scored while its brand was held out
        self.assertGreaterEqual(m["pairwise_accuracy"], 0.90)
        self.assertGreaterEqual(m["band_coverage"], 0.80)
        self.assertLess(m["band_coverage"], 0.99)                 # a band that covers everything says nothing
        self.assertIn("BayesianRidge", m["method"])
        self.assertIn("not a full hierarchical", m["method"])

    def test_spend_is_a_range_never_a_point(self):
        p = self.fit["predictions"][0]
        self.assertLess(p["low"], p["mid"])
        self.assertLess(p["mid"], p["high"])
        self.assertGreater(p["high"] / p["low"], 1.2)
        self.assertIsNone(self.fit["predictions"][1]["low"])       # no active ads → no figure
        unseen = self.fit["predictions"][2]
        self.assertFalse(unseen["category_seen"])
        self.assertGreater(unseen["high"] / unseen["low"], p["high"] / p["low"])   # an unseen category gets the wider band

    def test_not_calibrated_below_eight_brands(self):
        seven = sorted(set(p["brand_key"] for p in self.ads))[:7]
        out = spendmodel.fit({"points": [p for p in self.ads if p["brand_key"] in seven], "predict": self.predict, "modelled_ok": True})
        self.assertEqual(out["model"]["status"], "not_calibrated")
        self.assertEqual(out["predictions"], [])                   # no spend range at all
        self.assertFalse(out["display"]["spend"]["shown"])
        self.assertFalse(out["display"]["rank"]["shown"])
        self.assertEqual(out["display"]["accuracy"]["pairwise"]["label"], "not_calibrated")

    def test_noisy_panel_becomes_directional(self):
        out = spendmodel.fit({"points": noisy(self.ads, 1.2), "predict": self.predict, "modelled_ok": True})
        self.assertLess(out["model"]["pairwise_accuracy"], 0.90)
        self.assertFalse(out["display"]["rank"]["shown"])
        self.assertEqual(out["display"]["accuracy"]["pairwise"]["label"], "directional")
        self.assertTrue(out["display"]["spend"]["shown"])          # still only ever a range

    def test_drift_pauses_the_metric(self):
        out = spendmodel.fit({"points": self.ads, "predict": self.predict, "modelled_ok": True, "baseline": {"pairwise_accuracy": 1.0, "band_coverage": 0.99}})
        self.assertEqual(out["model"]["status"], "paused")
        self.assertIn("spend_band", out["model"]["paused"])
        self.assertFalse(out["display"]["spend"]["shown"])
        ok = spendmodel.fit({"points": self.ads, "modelled_ok": True, "baseline": {"pairwise_accuracy": self.fit["model"]["pairwise_accuracy"] + 0.05, "band_coverage": self.fit["model"]["band_coverage"]}})
        self.assertEqual(ok["model"]["status"], "ready")           # 5 points is not drift


class DisplayRules(unittest.TestCase):
    base = {"status": "ready", "n_brands": 14, "pairwise_accuracy": 0.93, "band_coverage": 0.84, "paused": []}

    def test_all_targets_met(self):
        d = spendmodel.display_rules(self.base, True)
        self.assertTrue(d["rank"]["shown"] and d["spend"]["shown"])
        self.assertEqual(d["spend"]["label"], "range")
        self.assertEqual(d["accuracy"]["pairwise"]["label"], "validated")

    def test_rank_hidden_below_ninety(self):
        d = spendmodel.display_rules(dict(self.base, pairwise_accuracy=0.899), True)
        self.assertFalse(d["rank"]["shown"])
        self.assertIn("below the 90% target", d["rank"]["why_not"])

    def test_band_below_target_is_directional(self):
        d = spendmodel.display_rules(dict(self.base, band_coverage=0.79), True)
        self.assertTrue(d["spend"]["shown"])
        self.assertEqual(d["spend"]["label"], "directional")

    def test_ask_before_modelled(self):
        for answer in (None, False):
            d = spendmodel.display_rules(self.base, answer)
            self.assertFalse(d["spend"]["shown"])
            self.assertFalse(d["rank"]["shown"])
            self.assertIn("confirmed", d["spend"]["why_not"])

    def test_not_calibrated_and_paused(self):
        d = spendmodel.display_rules({"status": "not_calibrated", "n_brands": 3}, True)
        self.assertFalse(d["spend"]["shown"])
        self.assertIn("at least 8", d["spend"]["why_not"])
        d = spendmodel.display_rules(dict(self.base, status="paused", paused=["pairwise"]), True)
        self.assertFalse(d["rank"]["shown"])
        self.assertTrue(d["spend"]["shown"])


class Traffic(unittest.TestCase):
    def test_median_and_bias_only_with_client_truth(self):
        cal = [p for p in demomarket.build(BRIEF)["calibration"] if p["platform"] == "search"]
        t = [{"key": "a", "sources": {"dataforseo": 300000, "ahrefs": 350000, "semrush": 460000}}, {"key": "none", "sources": {}}]
        got = spendmodel.traffic({"targets": t, "calibration": cal, "category_key": "electric-two-wheelers"})
        self.assertTrue(got["category"]["corrected"])
        self.assertEqual(got["category"]["brands"], 4)
        self.assertIsNotNone(got["category"]["error_pct"])
        self.assertLess(got["targets"][0]["low"], got["targets"][0]["high"])
        self.assertIsNone(got["targets"][1]["low"])
        raw = spendmodel.traffic({"targets": t, "calibration": cal, "category_key": "a-category-with-no-clients"})
        self.assertFalse(raw["category"]["corrected"])
        self.assertLessEqual(raw["targets"][0]["low"], 175000)      # the median halved…
        self.assertGreaterEqual(raw["targets"][0]["high"], 700000)  # …and doubled
        self.assertIn("assumed band", raw["category"]["note"])


if __name__ == "__main__":
    unittest.main()
