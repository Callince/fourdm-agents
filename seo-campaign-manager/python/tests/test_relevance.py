"""The brand relevance gate: nothing unrelated to the brand, its category or its product lines gets through,
whatever its search volume.   cd python && ../.venv/bin/python -m unittest tests.test_relevance"""
import csv, os, tempfile, unittest

from scm import relevance
from scm.relevance import Gate

COFFEE = {
    "brand": "Levista", "category": "Coffee", "brand_terms": ["levista"], "negative_terms": ["cheap"],
    "seed_keywords": ["filter coffee powder", "instant coffee", "south indian filter coffee", "coffee decoction"],
    "named_keywords": [], "competitor_names": ["Bru", "Nescafe", "Narasus"], "cities": ["Chennai", "Bengaluru"],
    "pages": [["Levista Premium Instant Coffee 200g | Levista", "Premium Instant Coffee", "product"], ["Strong Filter Coffee Powder 500g", "Strong Filter Coffee", "product"],
              ["Coffee Chicory Blend 80:20", "Coffee Chicory Blend", "product"], ["How to make filter coffee decoction at home", "Filter coffee decoction", "article"],
              ["About us | Levista", "Our story", "other"]],
    "queries": [["levista coffee", 900], ["filter coffee powder", 300], ["chicory coffee", 40], ["instant coffee price", 60], ["coorg estate", 5]],
    "overrides": {},
}


class GateTest(unittest.TestCase):
    def setUp(self):
        self.g = Gate(COFFEE)

    def test_reported_junk_is_out(self):
        for k in ["sex", "sex position", "sex positions", "chia seeds", "chia seeds benefits", "keto diet", "how to lose weight", "pregnancy symptoms", "vitamin d foods"]:
            self.assertEqual(self.g.judge(k)[0], "off", k)

    def test_category_and_products_are_in(self):
        for k in ["coffee", "best filter coffee powder", "instant coffee price in chennai", "coffee decoction", "how to make filter coffee", "chicory coffee blend", "levista", "levista instant coffee 200g"]:
            self.assertIn(self.g.judge(k)[0], ("core", "brand"), k)
        self.assertEqual(self.g.anchors, {"coffee"})

    def test_volume_never_admits(self):
        # the gate has no volume input at all: a keyword is judged on its words alone
        self.assertEqual(self.g.judge("chia seeds")[0], "off")
        self.assertFalse(self.g.keep("protein powder"))            # shares only a qualifier with "coffee powder"
        self.assertFalse(self.g.keep("water filter"))

    def test_weak_links_need_the_model(self):
        self.assertEqual(self.g.judge("chicory")[0], "review")     # one qualifier: not kept by code
        self.assertFalse(self.g.keep("chicory"))
        self.assertEqual(self.g.judge("espresso powder", hint=True)[0], "review")
        g2 = Gate(dict(COFFEE, overrides={"chicory": "on", "coffee table": "off"}))
        self.assertTrue(g2.keep("chicory"))
        self.assertFalse(g2.keep("coffee table"))                  # the model judge removed a look-alike

    def test_inappropriate_and_negative_terms(self):
        self.assertEqual(self.g.judge("coffee sex drive")[1], "not appropriate for the brand")
        self.assertEqual(self.g.judge("coffee casino")[0], "off")
        self.assertEqual(self.g.judge("cheap coffee powder")[0], "off")
        self.assertFalse(self.g.keep("model override attempt xxx"))
        self.assertEqual(Gate(dict(COFFEE, overrides={"sex position": "on"})).judge("sex position")[0], "off")   # a model cannot admit it
        self.assertTrue(self.g.keep("seaweed coffee"))             # word boundaries: "weed" inside a word is not a hit

    def test_competitor_only(self):
        self.assertEqual(self.g.judge("nescafe")[0], "off")
        self.assertEqual(self.g.judge("bru instant coffee")[0], "core")

    def test_multiword_category_picks_the_real_anchor(self):
        g = Gate({"brand": "Volt", "category": "Electric scooters", "brand_terms": ["volt"], "seed_keywords": ["electric scooter price", "best electric scooter", "scooter on road price", "ev scooter range"]})
        self.assertIn("scooter", g.anchors)
        self.assertTrue(g.keep("electric scooter in pune"))
        self.assertFalse(g.keep("electric kettle"))
        self.assertFalse(g.keep("sex position"))

    def test_brand_whose_category_is_blocked_elsewhere(self):
        g = Gate({"brand": "Lucky", "category": "Online poker", "brand_terms": ["lucky"], "seed_keywords": ["poker online", "poker rules"]})
        self.assertTrue(g.keep("poker rules for beginners"))
        self.assertFalse(g.keep("poker sex"))

    def test_seed_heads_and_first_party_clicks(self):
        g = Gate({"brand": "Northwind", "category": "Bicycles", "brand_terms": ["northwind"], "seed_keywords": ["city bike", "hybrid bicycle"],
                  "queries": [["cycle shop in pune", 40], ["gear cycle price", 2], ["sex position", 50]]})
        self.assertTrue({"bicycle", "bike"} <= g.anchors)
        self.assertTrue(g.keep("best city bike under 20000"))
        self.assertTrue(g.keep("cycle shop in pune near me"))      # the brand's own pages already earn clicks on these words
        self.assertEqual(g.judge("gear cycle price")[0], "review")  # too few clicks to count as proof: needs the model
        self.assertFalse(g.keep("sex position"))                    # clicks never admit an inappropriate term
        self.assertFalse(g.keep("chia seeds"))

    def test_empty_profile_only_blocks(self):
        g = Gate({"brand": "X", "brand_terms": ["x"]})
        self.assertEqual(g.judge("anything at all")[0], "review")
        self.assertEqual(g.judge("sex position")[0], "off")


class PipelineTest(unittest.TestCase):
    """The commands that build gaps, clusters and the portfolio, run with the gate active."""

    def tearDown(self):
        relevance.activate(None)

    def _csv(self, rows, cols):
        f = tempfile.NamedTemporaryFile("w", suffix=".csv", delete=False, newline="")
        w = csv.writer(f)
        w.writerow(cols)
        w.writerows(rows)
        f.close()
        return f.name

    def test_competitor_gaps_and_clusters(self):
        from scm.competitors import sov
        relevance.activate(COFFEE)
        rows = [["levista.in", True, "filter coffee powder", 6, "https://levista.in/a", 9000, 0, "", "dataforseo", "2026-11"],
                ["bru.in", False, "filter coffee powder", 2, "https://bru.in/a", 9000, 0, "", "dataforseo", "2026-11"],
                ["bru.in", False, "instant coffee", 1, "https://bru.in/b", 40000, 0, "", "dataforseo", "2026-11"],
                ["bru.in", False, "sex position", 3, "https://bru.in/x", 900000, 0, "", "dataforseo", "2026-11"],
                ["bru.in", False, "chia seeds", 4, "https://bru.in/y", 500000, 0, "", "dataforseo", "2026-11"]]
        p = self._csv(rows, ["domain", "is_brand", "keyword", "position", "url", "volume", "traffic_est", "cluster", "source", "snap"])
        out = sov({"path": p, "brand_domain": "levista.in", "brand_terms": ["levista"], "competitors": [{"domain": "bru.in", "name": "Bru"}]})
        text = repr(out)
        self.assertTrue(out["has_data"])
        self.assertNotIn("sex", text)
        self.assertNotIn("chia", text)
        self.assertEqual([m["keyword"] for m in out["keyword_gap"]["missing"]], ["instant coffee"])

    def test_keyword_portfolio(self):
        from scm.kwselect import build
        relevance.activate(COFFEE)
        met = self._csv([["filter coffee powder", 9000, 30, 1, "commercial", "", "", "dataforseo"], ["instant coffee", 40000, 45, 1, "commercial", "", "", "dataforseo"],
                         ["sex position", 900000, 10, 1, "informational", "", "", "dataforseo"], ["chia seeds", 500000, 12, 1, "informational", "", "", "dataforseo"],
                         ["coffee decoction", 3000, 20, 1, "informational", "", "", "dataforseo"]],
                        ["keyword", "volume", "difficulty", "cpc", "intent", "serp_features", "ai_overview", "source"])
        out = build({"metrics_path": met, "brand_domain": "levista.in", "brand_terms": ["levista"], "seed_keywords": COFFEE["seed_keywords"], "gap_keywords": ["sex position", "chia seeds", "instant coffee"],
                     "category": "Coffee", "period_months": 6, "cities": []})
        kws = [p["keyword"] for p in out["portfolio"]] + [t["keyword"] for t in out["tracked_list"]] + [c["cluster"] for c in out["clusters"]]
        self.assertTrue(out["has_data"])
        self.assertGreaterEqual(out["off_topic"], 2)
        for k in kws:
            self.assertNotIn("sex", k)
            self.assertNotIn("chia", k)
        self.assertIn("instant coffee", kws)


if __name__ == "__main__":
    unittest.main()
