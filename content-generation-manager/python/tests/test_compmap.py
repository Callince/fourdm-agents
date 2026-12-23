import json
import shutil
import tempfile
import unittest

import cgm.compmap as compmap
from cgm.util import to_jsonable
from tests import fixtures_site as fx

ITEMS = [
    {"idx": 1, "topic": "How to brew black tea at home", "keywords": ["how to brew black tea", "black tea steeping time", "samovar brewing"]},
    {"idx": 2, "topic": "Storing loose leaf tea", "keywords": ["how to store tea", "does tea go stale"]},
    {"idx": 3, "topic": "Health benefits of black tea", "keywords": ["black tea benefits", "caffeine in black tea"]},
    {"idx": 4, "topic": "Quarterly payroll software for dentists", "keywords": ["dental payroll"]},
]


class TestCompMap(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = fx.build(tempfile.mkdtemp(prefix="cgm-compmap-"))
        cls.out = compmap.comp_map({"cache_dir": cls.dir, "brand_key": "brand", "competitor_keys": ["comp-0", "comp-1"], "serp_key": "serp", "items": ITEMS, "kind": "blog"})
        cls.cov = dict((c["idx"], c) for c in cls.out["coverage"])

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.dir, ignore_errors=True)

    def test_shape(self):
        o = self.out
        self.assertEqual(set(o), {"coverage", "category", "saturation", "gaps"})
        json.dumps(to_jsonable(o), allow_nan=False)
        self.assertEqual([c["idx"] for c in o["coverage"]], [1, 2, 3, 4])
        for c in o["coverage"]:
            self.assertEqual(set(c), {"idx", "topic", "brand_best", "competitors", "depth_target_words", "common_themes", "untouched_terms"})
            self.assertLessEqual(len(c["competitors"]), 6)
            for x in c["competitors"]:
                self.assertEqual(set(x), {"label", "url", "title", "similarity", "words", "h2"})
                self.assertGreaterEqual(x["similarity"], 0.05)
            self.assertEqual(len(set(x["label"] for x in c["competitors"])), len(c["competitors"]))  # best page per site
            sims = [x["similarity"] for x in c["competitors"]]
            self.assertEqual(sims, sorted(sims, reverse=True))

    def test_brewing_item(self):
        c = self.cov[1]
        self.assertEqual(c["brand_best"]["url"], fx.B + "/blogs/journal/how-to-brew-nilgiri-black-tea")
        self.assertEqual(set(c["brand_best"]), {"url", "title", "similarity", "words"})
        by = dict((x["label"], x) for x in c["competitors"])
        self.assertEqual(by["Steepwell"]["url"], fx.C0 + "/blog/how-to-brew-black-tea")
        self.assertEqual(by["Chai Crate"]["url"], fx.C1 + "/blog/how-to-brew-black-tea-perfectly")
        self.assertIn("teaadvice.example", by)  # the ranking page from the search results is its own site
        self.assertEqual(by["Steepwell"]["words"], 1450)
        self.assertIn("4. Time Your Steep", by["Steepwell"]["h2"])
        # 1.2 × median(1450, 2100, 1300) = 1740
        self.assertEqual(c["depth_target_words"], 1740)
        themes = dict((t["term"], t["pages"]) for t in c["common_themes"])
        self.assertTrue(any("milk" in t for t in themes), themes)
        self.assertTrue(any("water temperature" == t or "temperature" in t for t in themes), themes)
        self.assertTrue(all(2 <= n <= 3 for n in themes.values()))
        self.assertIn("samovar", c["untouched_terms"])
        self.assertNotIn("brew", c["untouched_terms"])
        self.assertNotIn("black", c["untouched_terms"])

    def test_other_items(self):
        self.assertEqual(self.cov[2]["brand_best"]["url"], fx.B + "/blogs/journal/storing-loose-leaf-tea")
        self.assertEqual(sorted(x["url"] for x in self.cov[2]["competitors"] if "example/blog" in x["url"]), [fx.C1 + "/blog/storing-tea-guide", fx.C0 + "/blog/how-to-store-tea"])
        self.assertNotIn("tea", self.cov[2]["untouched_terms"])
        self.assertTrue(any("tea last" in t["term"] or "refrigerate" in t["term"] for t in self.cov[2]["common_themes"]), self.cov[2]["common_themes"])
        h = self.cov[3]
        self.assertEqual(sorted(x["label"] for x in h["competitors"])[:2], ["Chai Crate", "Steepwell"])
        # the brand has no page on health benefits: whatever is nearest scores below the competitors' dedicated pages
        top = max(x["similarity"] for x in h["competitors"])
        self.assertTrue(h["brand_best"] is None or h["brand_best"]["similarity"] < top)

    def test_item_nobody_covers(self):
        c = self.cov[4]
        self.assertIsNone(c["brand_best"])
        self.assertEqual(c["competitors"], [])
        self.assertIsNone(c["depth_target_words"])
        self.assertEqual(c["common_themes"], [])
        self.assertEqual(set(c["untouched_terms"]), {"quarterly", "payroll", "software", "dentists", "dental"})
        self.assertTrue(any("Item 4" in g for g in self.out["gaps"]))

    def test_category_and_saturation(self):
        cat = self.out["category"]
        self.assertEqual(set(cat), {"pages", "avg_words", "median_words", "title_patterns", "heading_patterns"})
        self.assertEqual(cat["pages"], len(fx.COMP0_PAGES) + len(fx.COMP1_PAGES) + 1)  # the brand's own ranking page is not competition
        self.assertTrue(any("brand's own site" in g for g in self.out["gaps"]))
        tp = cat["title_patterns"]
        self.assertEqual(set(tp), {"avg_len", "with_number_share", "question_share", "with_year_share", "with_brand_share"})
        self.assertAlmostEqual(tp["with_year_share"], 1 / 12.0, places=2)  # "(2026)"
        self.assertAlmostEqual(tp["with_number_share"], 2 / 12.0, places=2)  # "7 Steps", "9 Health Benefits" — a year is not a number
        self.assertGreater(tp["question_share"], 0.3)
        self.assertGreater(tp["with_brand_share"], 0.2)
        self.assertTrue(30 < tp["avg_len"] < 70)
        pats = dict((p["pattern"], p["share"]) for p in cat["heading_patterns"])
        self.assertGreater(pats["title case"], 0.6)
        self.assertGreater(pats["question"], 0.2)
        self.assertIn("numbered", pats)
        self.assertTrue(all(0 < v <= 1 for v in pats.values()))
        sat = dict((s["term"], s["sites"]) for s in self.out["saturation"])
        self.assertIn("black tea", sat)
        self.assertEqual(sat["black tea"], 3)
        self.assertTrue(all(v >= 2 for v in sat.values()))
        self.assertFalse(any("steepwell" in t or "crate" in t for t in sat))

    def test_depth_target_is_clamped(self):
        d = tempfile.mkdtemp(prefix="cgm-compmap-clamp-")
        try:
            from cgm.site import _write
            _write(d, "comp-0", "Short Co", "https://short.example", "requests", [fx.page("https://short.example/brew", "blog", "How to brew black tea", "Brew black tea for three minutes.", words=90)], [], [])
            _write(d, "comp-1", "Long Co", "https://long.example", "requests", [fx.page("https://long.example/brew", "blog", "How to brew black tea: the long read", "Brew black tea slowly.", words=9000)], [], [])
            lo = compmap.comp_map({"cache_dir": d, "competitor_keys": ["comp-0"], "items": ITEMS[:1]})
            self.assertEqual(lo["coverage"][0]["depth_target_words"], 300)
            self.assertIsNone(lo["coverage"][0]["brand_best"])
            self.assertTrue(any("brand" in g for g in lo["gaps"]))
            self.assertEqual(lo["saturation"], [])
            hi = compmap.comp_map({"cache_dir": d, "competitor_keys": ["comp-1"], "items": ITEMS[:1]})
            self.assertEqual(hi["coverage"][0]["depth_target_words"], 4000)
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_nothing_cached(self):
        d = tempfile.mkdtemp(prefix="cgm-compmap-empty-")
        try:
            o = compmap.comp_map({"cache_dir": d, "competitor_keys": ["comp-0"], "serp_key": "serp", "items": ITEMS[:2] + [{"idx": 9}]})
            self.assertEqual(len(o["coverage"]), 3)
            self.assertTrue(all(c["brand_best"] is None and c["competitors"] == [] and c["depth_target_words"] is None for c in o["coverage"]))
            self.assertEqual(o["category"]["pages"], 0)
            self.assertIsNone(o["category"]["avg_words"])
            self.assertIsNone(o["category"]["title_patterns"]["avg_len"])
            self.assertEqual(o["category"]["heading_patterns"], [])
            self.assertEqual(o["saturation"], [])
            self.assertGreaterEqual(len(o["gaps"]), 4)
            self.assertEqual(compmap.comp_map({"cache_dir": d})["coverage"], [])
        finally:
            shutil.rmtree(d, ignore_errors=True)
        with self.assertRaises(ValueError):
            compmap.comp_map({"items": ITEMS})


if __name__ == "__main__":
    unittest.main()
