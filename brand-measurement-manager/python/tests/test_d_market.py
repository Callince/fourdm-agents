"""The tagging ladder, on the demo market fixture (bmm.demomarket: deterministic competitor ads and posts).
Run:  cd python && ../.venv/bin/python -m unittest tests.test_d_market      (no network, no model)"""
import datetime
import math
import unittest

from bmm import demomarket, tagging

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


if __name__ == "__main__":
    unittest.main()
