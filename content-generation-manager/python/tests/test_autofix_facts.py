import json, os, tempfile, unittest
from cgm.aigate import autofix, scan
from cgm.facts import fact_table, fact_pick, fact_check, figures


class AutofixTest(unittest.TestCase):
    def test_safe_swaps_and_protected_spans(self):
        t = "It is important to note that Brewly utilizes beans in order to keep it strong! Furthermore, we can leverage the blend — it sells. Read [our leverage guide](https://x.in/utilize-in-order-to). The leverage a buyer has is price."
        r = autofix({"text": t, "kind": "blog", "allow": ["Brewly"]})
        out = r["text"]
        self.assertIn("Brewly uses beans to keep it strong.", out)
        self.assertIn("Also, we can use the blend, it sells.", out)
        self.assertIn("(https://x.in/utilize-in-order-to)", out)
        self.assertIn("The leverage a buyer has", out)
        self.assertNotIn("important to note", out)
        self.assertTrue(sum(a["count"] for a in r["applied"]) >= 5)

    def test_gate_does_not_fall(self):
        t = ("Furthermore, the team utilized the press in order to brew. It is worth noting that the cup was hot. " * 6)
        r = autofix({"text": t, "kind": "blog"})
        self.assertGreaterEqual(scan({"text": r["text"], "kind": "blog"})["score"], scan({"text": t, "kind": "blog"})["score"])

    def test_clean_text_untouched(self):
        t = "# Tea\n\nWe boil the water. Then we wait four minutes."
        self.assertEqual(autofix({"text": t, "kind": "blog"})["text"], t)

    def test_social_keeps_exclamation(self):
        self.assertIn("!", autofix({"text": "New jar is here! Try it today.", "kind": "social", "platform": "instagram"})["text"])


class FactsTest(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        pages = [{"url": "https://b.in/p", "kind": "product", "title": "Filter 80:20", "text": "Our 80:20 filter coffee is sold in a 200 g pouch and it is the boldest blend we make. Free shipping on orders above 500/- across India for all of our customers.", "prices": [{"value": 195.0}]},
                 {"url": "https://b.in/a", "kind": "article", "title": "Story", "text": "The estate was planted in 1958 and it is still run by the same family in the hills of Coorg."}]
        json.dump({"pages": pages}, open(os.path.join(self.d, "brand.json"), "w"))

    def test_figures(self):
        keys = [k for _, k, _, _ in figures("Rs. 195 for 200 g of 80:20, up 12% since 1958, at 10:30 am")]
        for k in ("price:195", "weight:200", "ratio:80:20", "percent:12", "year:1958"):
            self.assertIn(k, keys)
        self.assertFalse(any(k.startswith("ratio:10:30") for k in keys))

    def test_table_and_pick(self):
        r = fact_table({"cache_dir": self.d})
        self.assertGreaterEqual(r["facts"], 2)
        p = fact_pick({"cache_dir": self.d, "queries": [{"idx": 1, "text": "when was the estate planted in Coorg"}], "n": 2})
        self.assertIn("1958", p["facts"]["1"][0]["text"])

    def test_check(self):
        text = "The 80:20 blend costs Rs. 195 for 200 g. It has 73% arabica. Boil 150 ml for 2 minutes. Launched in 2019 with 40% off."
        r = fact_check({"cache_dir": self.d, "text": text, "allowed_text": "Launch offer: 40% off", "year": 2026})
        bad = [u["figure"] for u in r["unsupported"]]
        self.assertEqual(sorted(bad), ["2019", "73%"])
        self.assertEqual(r["supported"], r["checked"] - 2)


if __name__ == "__main__":
    unittest.main()
