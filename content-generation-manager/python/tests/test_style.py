import json
import shutil
import tempfile
import unittest

import cgm.style as style
from cgm.textstats import VOICE_KEYS
from cgm.util import to_jsonable
from tests import fixtures_site as fx

PROFILE_KEYS = {"label", "pages", "words", "voice", "sentence_len_mean", "sentence_len_cv", "paragraph_len_mean", "word_len_mean", "readability", "person",
                "question_rate", "exclamation_rate", "contraction_rate", "passive_rate", "emdash_per_1k", "emoji_per_1k", "ttr", "top_openers", "top_bigrams",
                "top_terms", "heading_style", "cta_phrases", "spelling", "formality", "ai_likeness", "content_types", "clusters", "samples", "enough"}
NUMERIC = ["sentence_len_mean", "sentence_len_cv", "word_len_mean", "question_rate", "exclamation_rate", "contraction_rate", "passive_rate", "emdash_per_1k",
           "emoji_per_1k", "ttr", "formality"]

ESSAY = """# Why we still roll our tea by hand

Most estates in the Nilgiris moved to machines in the 1980s. We did not, and people often ask us why.

The honest answer is that my father distrusted anything he could not repair himself. A rolling table needs a carpenter. A CTC machine needs an engineer from Coimbatore, and he charges for the journey.

## What hand rolling changes

A rolled leaf is bruised, not cut. The cell walls break slowly and the leaf darkens over two hours instead of twenty minutes — you can smell it turn from cut grass to something closer to baked apple. Does it taste different? We think so. So do the buyers who come back each spring.

It is slower. Four people roll in a day what a machine handles in an hour, and that is why our tea costs more than the estate next door. We are not embarrassed by the price. I would rather explain it than hide it.

## What it does not change

It doesn't make the tea healthier, whatever you may have read. It doesn't make it organic; that is a separate decision about what goes on the soil. And it will not rescue bad leaf. Poor plucking is poor plucking, however carefully you treat it afterwards.

- Two leaves and a bud, nothing coarser
- Withered overnight on bamboo trays
- Rolled for forty minutes, rested, rolled again
"""


class StyleCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = fx.build(tempfile.mkdtemp(prefix="cgm-style-"))
        cls.brand = style.style_profile({"cache_dir": cls.dir, "key": "brand"})
        cls.cmp = style.style_compare({"cache_dir": cls.dir, "brand_key": "brand", "competitor_keys": ["comp-0", "comp-1", "comp-7"], "top_terms": 25})

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.dir, ignore_errors=True)


class TestProfile(StyleCase):
    def test_keys_and_json(self):
        p = self.brand
        self.assertTrue(PROFILE_KEYS <= set(p), PROFILE_KEYS - set(p))
        json.dumps(to_jsonable(p), allow_nan=False)
        self.assertEqual(p["label"], "Nilgiri Leaf")
        self.assertEqual(p["pages"], len(fx.BRAND_PAGES))
        self.assertTrue(p["enough"])
        self.assertGreater(p["words"], 800)
        self.assertEqual(set(p["voice"]), set(VOICE_KEYS))
        for k in NUMERIC:
            self.assertIsNotNone(p[k], k)
        self.assertEqual(set(p["readability"]), {"flesch", "grade"})
        self.assertIsNotNone(p["readability"]["flesch"])
        self.assertIsNotNone(p["readability"]["grade"])
        self.assertEqual(set(p["person"]), {"first_plural", "second", "first_singular"})
        self.assertEqual(set(p["heading_style"]), {"count", "avg_words", "question_share", "title_case_share", "numbered_share", "colon_share"})

    def test_measures_follow_the_text(self):
        p = self.brand
        self.assertGreater(p["person"]["first_plural"], 2.0)  # "we", "our" throughout
        self.assertGreater(p["person"]["first_singular"], 0)  # the founder's "I" / "my"
        self.assertTrue(8 < p["sentence_len_mean"] < 25)
        self.assertTrue(0 <= p["passive_rate"] <= 1)
        self.assertTrue(0 <= p["formality"] <= 100)
        self.assertEqual(p["emoji_per_1k"], 0)
        self.assertEqual(p["spelling"], "en-GB")  # colour, flavour, organised
        self.assertGreater(p["spelling_counts"]["gb"], p["spelling_counts"]["us"])
        self.assertIn("tea", p["top_terms"])
        self.assertTrue(any("frost" in t for t in p["top_terms"]))
        self.assertTrue(all(" " in b for b in p["top_bigrams"]))
        self.assertTrue(p["top_openers"] and all(0 < o["share"] <= 1 and len(o["opener"].split()) == 2 for o in p["top_openers"]))
        self.assertGreater(p["heading_style"]["question_share"], 0)  # "Should you add milk?"
        self.assertTrue(any(c["text"] in ("shop now", "add to cart") for c in p["cta_phrases"]))
        kinds = dict((c["kind"], c) for c in p["content_types"])
        self.assertEqual(kinds["blog"]["pages"], 4)
        self.assertAlmostEqual(sum(c["share"] for c in p["content_types"]), 1.0, places=2)

    def test_paragraphs_unknown_for_cached_pages_is_none_with_a_gap(self):
        self.assertIsNone(self.brand["paragraph_len_mean"])
        self.assertTrue(any("paragraph" in g.lower() for g in self.brand["gaps"]))

    def test_clusters_and_samples(self):
        p = self.brand
        self.assertGreaterEqual(len(p["clusters"]), 2)
        self.assertLessEqual(len(p["clusters"]), 6)
        for c in p["clusters"]:
            self.assertTrue({"label", "terms", "pages", "share"} <= set(c))
            self.assertTrue(c["terms"])
        self.assertEqual(sum(c["pages"] for c in p["clusters"]), 10)  # the empty contact page is not clustered
        self.assertTrue(1 <= len(p["samples"]) <= 4)
        for s in p["samples"]:
            self.assertEqual(set(s), {"url", "title", "excerpt"})
            self.assertLessEqual(len(s["excerpt"]), 351)
            self.assertTrue(s["excerpt"])

    def test_ai_likeness_is_null_or_well_formed(self):
        a = self.brand["ai_likeness"]
        try:
            import cgm.aigate  # noqa: F401
        except Exception:
            self.assertIsNone(a)
            self.assertTrue(any("AI check gate" in g for g in self.brand["gaps"]))
            return
        if a is not None:
            self.assertTrue({"score", "sampled_words", "top_tells"} <= set(a))
            self.assertTrue(0 <= a["score"] <= 100)
            self.assertGreater(a["sampled_words"], 80)

    def test_kinds_filter(self):
        p = style.style_profile({"cache_dir": self.dir, "key": "brand", "kinds": ["blog"]})
        self.assertEqual(p["pages"], 4)
        self.assertEqual([c["kind"] for c in p["content_types"]], ["blog"])
        none = style.style_profile({"cache_dir": self.dir, "key": "brand", "kinds": ["careers"]})
        self.assertEqual(none["pages"], 0)
        self.assertFalse(none["enough"])
        self.assertTrue(any("careers" in g for g in none["gaps"]))

    def test_raw_markdown_texts(self):
        p = style.style_profile({"label": "Founder essay", "texts": [{"text": ESSAY, "source": "essay.md"}, {"text": ESSAY.replace("my father", "my mother")}]})
        self.assertTrue(PROFILE_KEYS <= set(p))
        self.assertEqual(p["label"], "Founder essay")
        self.assertEqual(p["pages"], 2)
        self.assertTrue(p["enough"])
        self.assertIsNotNone(p["paragraph_len_mean"])  # markdown keeps its paragraphs
        self.assertEqual(p["heading_style"]["count"], 6)
        self.assertGreater(p["heading_style"]["avg_words"], 3)
        self.assertGreater(p["emdash_per_1k"], 0)
        self.assertGreater(p["contraction_rate"], 0)
        self.assertGreater(p["question_rate"], 0)
        self.assertEqual(p["clusters"], [])  # under 6 pages
        self.assertEqual(p["samples"][0]["title"], "essay.md")

    def test_tiny_and_empty_inputs_give_nulls_and_a_gap(self):
        p = style.style_profile({"texts": [{"text": "We grow tea on one estate above Coonoor. It is good tea."}]})
        self.assertFalse(p["enough"])
        for k in NUMERIC + ["paragraph_len_mean"]:
            self.assertIsNone(p[k], k)
        self.assertTrue(all(v is None for v in p["voice"].values()))
        self.assertEqual(p["readability"], {"flesch": None, "grade": None})
        self.assertIsNone(p["ai_likeness"])
        self.assertTrue(any("under the 400" in g for g in p["gaps"]))
        json.dumps(to_jsonable(p), allow_nan=False)
        e = style.style_profile({"texts": [{"text": ""}]})
        self.assertEqual(e["words"], 0)
        self.assertFalse(e["enough"])
        m = style.style_profile({"cache_dir": self.dir, "key": "comp-9"})
        self.assertEqual(m["pages"], 0)
        self.assertTrue(any("not been read" in g for g in m["gaps"]))
        self.assertEqual(m["heading_style"]["count"], 0)
        self.assertIsNone(m["heading_style"]["avg_words"])
        with self.assertRaises(ValueError):
            style.style_profile({})

    def test_listing_text_is_not_measured_as_sentences(self):
        self.assertTrue(style._is_prose("We pluck the leaves before sunrise, when the frost is still on the bushes."))
        self.assertFalse(style._is_prose("Filters and Sort Clear All Apply 6 products Strong Instant Coffee Strong 1.6 g 336 Sachets Regular price Rs. 672.00 Extra Strong Pillow Pack 1 Kg Regular price Rs. 1,110.00"))
        self.assertTrue(style._is_prose("Add to cart."))
        d = tempfile.mkdtemp(prefix="cgm-style-grid-")
        try:
            from cgm.site import _write
            grid = " Classic Pouch 50 g Regular price Rs. 166.50 Sale price Rs. 150.00 Classic Jar 100 g Regular price Rs. 175.50 Strong Sachets 336 Regular price Rs. 672.00"
            pages = [dict(p, text=p["text"] + grid) for p in fx.BRAND_PAGES]
            _write(d, "brand", "Nilgiri Leaf", fx.B, "scrapy", pages, [], [])
            p = style.style_profile({"cache_dir": d, "key": "brand"})
            self.assertTrue(any("left out of the style measures" in n for n in p["notes"]))
            self.assertAlmostEqual(p["sentence_len_mean"], self.brand["sentence_len_mean"], delta=0.6)
            self.assertNotIn("regular price", p["top_bigrams"])
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_spelling_variants(self):
        us = style.style_profile({"cache_dir": self.dir, "key": "comp-0"})
        self.assertEqual(us["spelling"], "en-US")  # color, flavor, oxidize, favorite
        self.assertEqual(style._spelling("We organise the centre and they organize the center.")[0], "mixed")
        self.assertEqual(style._spelling("The tea is plucked at dawn.")[0], "unknown")


class TestCompare(StyleCase):
    def test_shape(self):
        c = self.cmp
        self.assertEqual(set(c), {"brand", "competitors", "category", "deltas", "topics", "depth", "freshness", "takeaways", "gaps"})
        json.dumps(to_jsonable(c), allow_nan=False)
        self.assertTrue(PROFILE_KEYS <= set(c["brand"]))
        self.assertEqual([x["key"] for x in c["competitors"]], ["comp-0", "comp-1", "comp-7"])
        self.assertEqual(c["competitors"][0]["label"], "Steepwell")
        self.assertIsNone(c["competitors"][2]["profile"])
        self.assertTrue(any("comp-7" in g for g in c["gaps"]))

    def test_category_is_the_median_of_the_measured_competitors(self):
        c = self.cmp
        self.assertEqual(c["category"]["sites"], 2)
        self.assertEqual(c["category"]["pages"], len(fx.COMP0_PAGES) + len(fx.COMP1_PAGES))
        a, b = c["competitors"][0]["profile"], c["competitors"][1]["profile"]
        self.assertAlmostEqual(c["category"]["sentence_len_mean"], (a["sentence_len_mean"] + b["sentence_len_mean"]) / 2.0, places=1)
        self.assertAlmostEqual(c["category"]["contraction_rate"], (a["contraction_rate"] + b["contraction_rate"]) / 2.0, places=1)
        self.assertGreater(a["contraction_rate"], 2)  # Steepwell: "you're", "it's", "don't"
        self.assertGreater(b["passive_rate"], a["passive_rate"])  # Chai Crate writes in the passive
        self.assertGreater(b["formality"], a["formality"])

    def test_deltas_quote_their_numbers(self):
        c = self.cmp
        self.assertTrue(c["deltas"])
        for d in c["deltas"]:
            self.assertEqual(set(d), {"metric", "label", "brand", "category", "gap", "direction", "note"})
            self.assertIn(d["direction"], ("higher", "lower", "same"))
            self.assertAlmostEqual(d["gap"], d["brand"] - d["category"], places=2)
            if d["direction"] == "higher":
                self.assertGreater(d["gap"], 0)
            if d["direction"] == "lower":
                self.assertLess(d["gap"], 0)
            self.assertTrue(any(ch.isdigit() for ch in d["note"]))
        by = dict((d["metric"], d) for d in c["deltas"])
        self.assertEqual(by["second"]["direction"], "lower")  # the brand says "we", the category says "you"
        self.assertEqual(by["first_plural"]["direction"], "higher")
        self.assertNotIn("paragraph_len_mean", by)  # not measurable from cached pages: no delta is made up

    def test_topics_depth_freshness_takeaways(self):
        c = self.cmp
        t = c["topics"]
        self.assertEqual(set(t), {"brand_clusters", "brand_only_terms", "competitor_only_terms", "shared_terms"})
        self.assertIn("tea", t["shared_terms"])
        self.assertTrue(any("frost" in x or "estate" in x for x in t["brand_only_terms"]), t["brand_only_terms"])
        co = [x["term"] for x in t["competitor_only_terms"]]
        self.assertTrue(any(x in co for x in ("caffeine", "subscription", "health", "blood pressure")), co)
        self.assertTrue(all(1 <= x["sites"] <= 2 for x in t["competitor_only_terms"]))
        self.assertFalse(any("steepwell" in x or "nilgiri leaf" == x for x in co + t["brand_only_terms"]))
        d = c["depth"]
        self.assertEqual(d["deepest"], {"label": "Chai Crate", "url": fx.C1 + "/blog/how-to-brew-black-tea-perfectly", "words": 2100})
        self.assertGreater(d["category_median_words"], d["brand_median_words"])
        self.assertEqual(c["freshness"]["brand_dated_pages"], 1)  # "Published 14 March 2026"
        self.assertTrue(c["freshness"]["note"])
        self.assertGreaterEqual(len(c["takeaways"]), 3)
        self.assertTrue(all(any(ch.isdigit() for ch in x) or "Terms only" in x or "Topics" in x for x in c["takeaways"]))

    def test_no_brand_and_no_competitors(self):
        empty = tempfile.mkdtemp(prefix="cgm-style-empty-")
        try:
            c = style.style_compare({"cache_dir": empty, "competitor_keys": ["comp-0"]})
            self.assertIsNone(c["brand"])
            self.assertEqual(c["deltas"], [])
            self.assertEqual(c["category"]["sites"], 0)
            self.assertIsNone(c["category"]["sentence_len_mean"])
            self.assertIsNone(c["depth"]["brand_avg_words"])
            self.assertIsNone(c["depth"]["deepest"])
            self.assertEqual(c["freshness"]["brand_dated_pages"], 0)
            self.assertGreaterEqual(len(c["gaps"]), 2)
        finally:
            shutil.rmtree(empty, ignore_errors=True)
        solo = style.style_compare({"cache_dir": self.dir, "competitor_keys": []})
        self.assertIsNotNone(solo["brand"])
        self.assertEqual(solo["deltas"], [])
        self.assertEqual(solo["topics"]["competitor_only_terms"], [])
        with self.assertRaises(ValueError):
            style.style_compare({})


if __name__ == "__main__":
    unittest.main()
