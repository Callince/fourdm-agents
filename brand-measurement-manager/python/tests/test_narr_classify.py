"""Narratives: the classification ladder (rules → nearest neighbours), presets, sub-themes."""
import unittest

from bmm import narratives as N


class Rules(unittest.TestCase):
    def test_themes(self):
        cases = {
            "Exchange your petrol scooter. Get ₹15,000 off the S2.": "offer_urgency",
            "Electric Scooter from ₹1.25 Lakh | Voltra S2": "price_value",
            "S2 from ₹2,999 a month": "price_value",
            "151 km on one charge": "performance_quality",
            "Book a free S2 test ride in Bengaluru.": "convenience_service",
            "Voltra Motors® Official Site | Book an S2 Test Ride": "brand_legacy",
            "POV: your first ride to college on an S2.": "lifestyle_identity",
            "\"I stopped counting petrol bills.\" — Anitha, Indiranagar": "community_social",
            "Zero emission rides for a cleaner planet": "sustainability_purpose",
            "5-year warranty. Certified safe.": "trust_proof",
        }
        for text, want in cases.items():
            theme, conf, _ = N.rule_theme(text)
            self.assertEqual(theme, want, text)
            self.assertGreaterEqual(conf, 0.6, text)

    def test_price_offer_is_split_by_the_offer(self):
        self.assertEqual(N.rule_theme("Flat 20% off this week. Hurry.")[0], "offer_urgency")
        self.assertEqual(N.rule_theme("Price starts at a number you will like")[0], "price_value")

    def test_nothing_matches(self):
        self.assertEqual(N.rule_theme("Zxqv plonk"), (None, 0.0, []))

    def test_cta(self):
        self.assertEqual(N.cta_of("Book a test ride"), "Book")
        self.assertEqual(N.cta_of("See how it works"), "Learn more")
        self.assertEqual(N.cta_of("151 km on one charge"), "None")


class Classify(unittest.TestCase):
    def setUp(self):
        self.items = [
            {"key": "a1", "text": "151 km on one charge"}, {"key": "a2", "text": "151 km  on one charge"},        # same message, spacing differs
            {"key": "b", "text": "Book a free test ride today"}, {"key": "c", "text": "Get ₹15,000 off on exchange. Hurry."},
            {"key": "d", "text": "Zxqv plonk"}, {"key": "e", "text": ""},
        ]

    def test_one_decision_per_message_and_valid_keys(self):
        out = N.classify({"items": self.items})
        by = dict((i["key"], i) for i in out["items"])
        self.assertEqual(set(by), {"a1", "a2", "b", "c", "d"})                     # the empty message is left out
        self.assertEqual(by["a1"]["theme"], by["a2"]["theme"])
        self.assertEqual(out["distinct"], 4)
        self.assertTrue(all(i["theme"] in N.THEMES for i in out["items"]))
        self.assertEqual(by["d"]["theme"], "other")
        self.assertLess(by["d"]["confidence"], 0.5)
        self.assertEqual(out["unsure"], ["Zxqv plonk"])
        self.assertEqual(by["c"]["offer"], "₹15,000 off")
        self.assertEqual(by["b"]["cta"], "Book")
        self.assertTrue(all(i["sub_theme"] == "" for i in out["items"]))          # under 8 messages: no sub-themes

    def test_presets_are_kept(self):
        items = [dict(i) for i in self.items]
        items[0]["preset"] = {"theme": "brand_legacy", "method": "manual", "confidence": 1}
        items[4]["preset"] = {"theme": "emotion_story", "method": "model", "confidence": 0.8}
        items[2]["preset"] = {"theme": "not_a_theme", "method": "model"}           # an invalid key is ignored
        out = N.classify({"items": items})
        by = dict((i["key"], i) for i in out["items"])
        self.assertEqual((by["a1"]["theme"], by["a1"]["method"]), ("brand_legacy", "manual"))
        self.assertEqual((by["a2"]["theme"], by["a2"]["method"]), ("brand_legacy", "manual"))   # same message
        self.assertEqual((by["d"]["theme"], by["d"]["method"]), ("emotion_story", "model"))
        self.assertEqual(by["b"]["method"], "rules")
        self.assertEqual(out["unsure"], [])

    def test_sub_themes_need_eight_messages(self):
        a = ["%d km range on one charge, city %d" % (100 + i, i) for i in range(6)]
        b = ["Top speed %d kmph with quick pick up, track %d" % (80 + i, i) for i in range(6)]
        out = N.classify({"items": [{"key": str(i), "text": t} for i, t in enumerate(a + b)]})
        self.assertEqual(set(i["theme"] for i in out["items"]), {"performance_quality"})
        subs = [i["sub_theme"] for i in out["items"]]
        self.assertTrue(all(subs))
        self.assertEqual(len(set(subs[:6])), 1)
        self.assertEqual(len(set(subs[6:])), 1)
        self.assertNotEqual(subs[0], subs[6])
        self.assertIn("performance_quality", out["sub_themes"])

    def test_neighbours_settle_what_rules_cannot(self):
        sure = [{"key": "s%d" % i, "text": t} for i, t in enumerate(["Book a free test ride today", "Book your test ride in Pune", "Test ride at your doorstep, book now"])]
        out = N.classify({"items": sure + [{"key": "x", "text": "Pune riders: your slot is waiting"}]})
        x = next(i for i in out["items"] if i["key"] == "x")
        self.assertIn(x["method"], ("cluster", "rules"))
        self.assertIn(x["theme"], N.THEMES)


if __name__ == "__main__":
    unittest.main()
