"""Similarity and the content score. Builds a competitor cache in a temp dir; no network, no model."""
import json
import os
import shutil
import tempfile
import unittest
from unittest import mock

from cgm import score
from cgm.textstats import md_to_text, voice_vector
from tests.test_kw import GOOD as TEA_ARTICLE

TEMPLATE_A = """# 5 reasons to switch to an electric scooter in 2026

Thinking about an electric scooter? You are not alone. Here are five reasons riders across India are making the switch this year.

## 1. Lower running costs

An electric scooter costs far less to run than a petrol one. Charging at home costs a fraction of a tank of fuel.

- Save on fuel every month
- Save on servicing every year
- Save on road tax in most states

## 2. Easy charging at home

You can charge an electric scooter from any ordinary socket. Most models reach a full charge overnight.

- Plug in before bed
- Ride out in the morning
- Top up at work if needed

## 3. A quieter ride

Electric motors make almost no noise. Your morning commute becomes calmer from the first day.

- No engine vibration
- No exhaust noise
- No gear changes

## Final thoughts

Switching to an electric scooter is easier than ever. Visit a showroom near you and book a test ride today.
"""

TEMPLATE_B = """# 5 reasons to switch to a solar water heater in 2026

Thinking about a solar water heater? You are not alone. Here are five reasons families across India are making the switch this year.

## 1. Lower running costs

A solar water heater costs far less to run than an electric geyser. Heating with sunlight costs a fraction of a monthly power bill.

- Save on electricity every month
- Save on repairs every year
- Save on subsidies in most states

## 2. Easy installation at home

You can fit a solar water heater on any ordinary terrace. Most models are installed in a single afternoon.

- Book a visit this week
- Bathe in hot water tomorrow
- Add a backup coil if needed

## 3. A greener home

Solar panels make almost no emissions. Your household footprint becomes smaller from the first day.

- No coal power
- No gas cylinders
- No standby losses

## Final thoughts

Switching to a solar water heater is easier than ever. Visit a dealer near you and book a site survey today.
"""

DIFFERENT = """My father kept bees for thirty years and never once wore gloves. He said the bees could smell fear, which I now think was a story he told to get out of buying gloves.

When he died we found eleven hives at the bottom of the orchard and no notes at all. The first summer I lost four of them to wax moth because I did not know what the grey webbing meant.

| Year | Hives | Honey (kg) |
|------|-------|-----------|
| 2023 | 7 | 61 |
| 2024 | 9 | 104 |

### What I would tell a beginner

Start with two hives, not one. A single colony gives you nothing to compare against, and when it fails, as mine did, you learn only that it failed. Join the district association before you buy anything; the secretary in ours has lent me an extractor every August since.
"""

COMP_TEXT = md_to_text(TEMPLATE_A) + " Electric scooters are also eligible for state subsidies, and insurers have begun to offer lower premiums for battery vehicles."


def fake_scan(inp):
    """Stands in for the AI check gate so pass/fail logic is tested on fixed numbers."""
    bad = "final thoughts" in inp["text"].lower()
    return {"score": 58 if bad else 97, "pass": not bad, "threshold": inp.get("threshold", 95), "words": len(inp["text"].split()),
            "blocking": ([{"kind": "structure", "term": "Final thoughts", "count": 1, "severity": 3, "why": "stock closing section", "fix": "end on the last real point", "example": "Final thoughts"}] if bad else []),
            "hits": [{"kind": "lexical", "term": "t%d" % i, "count": 1, "severity": 1, "why": "", "fix": "", "example": ""} for i in range(12)] if bad else [],
            "notes": ["fixture"], "verdict": "Reads as machine-written." if bad else "Reads as written by a person."}


def with_gate(fn):
    real = score._optional

    def opt(module, attr):
        return (fn, None) if module == "cgm.aigate" else real(module, attr)
    return mock.patch.object(score, "_optional", side_effect=opt)


def without_gate():
    real = score._optional

    def opt(module, attr):
        return (None, "cgm.aigate.scan is not available (ModuleNotFoundError: fixture).") if module == "cgm.aigate" else real(module, attr)
    return mock.patch.object(score, "_optional", side_effect=opt)


class SimilarityTest(unittest.TestCase):
    def test_identical_structure_against_different_articles(self):
        r = score.similarity({"texts": [{"idx": 1, "text": TEMPLATE_A}, {"idx": 2, "text": TEMPLATE_B}, {"idx": 3, "text": DIFFERENT}, {"idx": 4, "text": TEA_ARTICLE}]})
        self.assertEqual(set(r) >= {"pairs", "max", "nearest"}, True)
        self.assertEqual(len(r["pairs"]), 6)
        self.assertEqual(set(r["pairs"][0]), {"a", "b", "text_similarity", "structure_similarity", "opening_similarity", "combined", "overlap"})
        by = dict(((p["a"], p["b"]), p) for p in r["pairs"])
        twins, strangers = by[(1, 2)], by[(3, 4)]
        self.assertGreaterEqual(twins["structure_similarity"], 0.95)   # the same skeleton, block for block
        self.assertGreater(twins["opening_similarity"], 0.5)
        self.assertLess(strangers["structure_similarity"], 0.6)
        self.assertLess(strangers["text_similarity"], 0.1)
        self.assertGreater(twins["combined"], 0.42)
        self.assertLess(strangers["combined"], 0.3)
        self.assertGreater(twins["combined"], 2 * strangers["combined"])
        for p in r["pairs"]:
            want = round(0.6 * p["text_similarity"] + 0.25 * p["structure_similarity"] + 0.15 * p["opening_similarity"], 3)
            self.assertAlmostEqual(p["combined"], want, places=2)
        self.assertEqual((r["max"]["a"], r["max"]["b"]), (1, 2))
        self.assertEqual(r["nearest"]["1"]["idx"], 2)
        self.assertEqual((r["nearest"]["2"]["idx"], r["nearest"]["2"]["combined"]), (1, twins["combined"]))

    def test_identical_text_and_edge_cases(self):
        r = score.similarity({"texts": [{"idx": "a", "text": TEA_ARTICLE}, {"idx": "b", "text": TEA_ARTICLE}]})
        self.assertGreaterEqual(r["pairs"][0]["combined"], 0.99)
        r = score.similarity({"texts": [{"idx": 1, "text": TEA_ARTICLE}]})
        self.assertEqual((r["pairs"], r["max"], r["nearest"]), ([], None, {}))
        r = score.similarity({"texts": [{"idx": 1, "text": ""}, {"idx": 2, "text": TEA_ARTICLE}]})
        self.assertEqual(r["pairs"], [])
        self.assertIsNone(r["max"])
        r = score.similarity({})
        self.assertEqual(r["pairs"], [])
        # two short posts have no structure to compare: that component is None and the rest is renormalised, not counted as "identical"
        r = score.similarity({"texts": [{"idx": 1, "text": "Forty cups a day for three weeks. That is how we chose this season's blend."},
                                        {"idx": 2, "text": "Our extractor broke in August, so the whole village queued at the secretary's shed."}]})
        self.assertIsNone(r["pairs"][0]["structure_similarity"])
        self.assertLess(r["pairs"][0]["combined"], 0.2)


class ContentScoreTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix="cgm-score-")
        pages = [{"url": "https://rival.example/why-go-electric", "kind": "article", "title": "Why go electric", "h1": ["Why go electric"], "h2": [], "h3": [], "text": COMP_TEXT,
                  "word_count": len(COMP_TEXT.split()), "internal_links": [], "ld_products": [], "prices": [], "schema_types": [], "lang": "en"},
                 {"url": "https://rival.example/empty", "kind": "other", "title": "", "h1": [], "h2": [], "h3": [], "text": "", "word_count": 0, "internal_links": []}]
        with open(os.path.join(cls.dir, "comp-0.json"), "w", encoding="utf-8") as f:
            json.dump({"key": "comp-0", "label": "Rival", "url": "https://rival.example", "read_at": "2026-12-10T10:00:00Z", "method": "scrapy", "pages": pages}, f)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.dir, ignore_errors=True)

    def payload(self):
        tea_item = {"idx": 1, "primary": "tea powder", "secondary": ["assam tea powder"], "long_tail": ["tea powder best india"],
                    "uses": {"tea powder": {"min": 2, "max": 4}, "assam tea powder": {"min": 1, "max": 2}, "tea powder best india": {"min": 1, "max": 2}}}
        tea_meta = {"meta_title": "Tea Powder: what actually changes the cup", "slug": "tea-powder-stronger-cup", "h1": "Tea powder for a stronger morning cup",
                    "meta_description": "We brewed forty cups a day for three weeks to find out what makes tea powder taste strong. The answer was not the brand on the tin.",
                    "alt_texts": [{"image": "tin.jpg", "alt": "A steel tin of dust-grade tea beside a brass spoon"}]}
        from cgm import kw, seoplan
        words_tea = len(TEA_ARTICLE.split())
        return {
            "outputs": [
                {"idx": 1, "title": "Tea powder for a stronger morning cup", "text": TEA_ARTICLE, "meta": tea_meta, "kind": "blog", "item": tea_item, "word_target": words_tea, "grammar_remaining": 0},
                {"idx": 2, "title": "5 reasons to switch to an electric scooter in 2026", "text": TEMPLATE_A, "meta": {}, "kind": "blog",
                 "item": {"idx": 2, "primary": "electric scooter", "secondary": [], "long_tail": []}, "word_target": 900, "grammar_remaining": 6},
                {"idx": 3, "title": "5 reasons to switch to a solar water heater in 2026", "text": TEMPLATE_B, "meta": {}, "kind": "blog", "item": None, "word_target": 180, "grammar_remaining": None},
            ],
            "density": kw.density_for(450), "requirements": seoplan.requirements_for("blog", 450), "voice": voice_vector(md_to_text(TEA_ARTICLE)),
            "allow": ["Valparai"], "banned_terms": ["book a test ride"], "must_include": ["Valparai", "packing date", "ISO 3720"], "call_to_action": "Check the date on the tin",
            "brand_domain": "hillcrest-tea.example", "cache_dir": self.dir, "competitor_keys": ["comp-0", "comp-9"], "threshold": 95, "similarity_limit": 0.42,
        }

    def test_every_part_and_a_sensible_pass_fail(self):
        with with_gate(fake_scan):
            r = score.content_score(self.payload())
        self.assertEqual(set(r) >= {"outputs", "similarity", "summary"}, True)
        self.assertEqual([o["idx"] for o in r["outputs"]], [1, 2, 3])
        for o in r["outputs"]:
            self.assertEqual(set(o), {"idx", "overall", "pass", "fail_reasons", "words", "parts", "detail"})
            self.assertEqual(set(o["parts"]), {"human", "seo", "keywords", "brief", "voice", "originality", "grammar"})
            self.assertEqual(set(o["detail"]), {"gate", "seo", "keywords", "brief", "voice", "voice_distance", "nearest", "competitor_overlap", "grammar_remaining"})
            self.assertEqual(set(o["detail"]["gate"]), {"score", "blocking", "hits", "notes", "verdict"})
            self.assertLessEqual(len(o["detail"]["gate"]["hits"]), 8)
            self.assertEqual(set(o["detail"]["brief"]), {"word_target", "words", "word_gap_pct", "must_include", "banned_found", "cta_found"})
            for v in o["parts"].values():
                self.assertTrue(v is None or 0 <= v <= 100)
        tea, scooter, solar = r["outputs"]

        # the carefully written article: every part measured, passes
        self.assertTrue(all(v is not None for v in tea["parts"].values()), tea["parts"])
        self.assertEqual(tea["parts"]["human"], 97)
        self.assertEqual(tea["parts"]["voice"], 100)          # it is its own voice sample
        self.assertEqual(tea["parts"]["grammar"], 100)
        self.assertEqual(tea["parts"]["brief"], 88)           # one must-include ("ISO 3720") is absent: −12
        self.assertEqual([m["found"] for m in tea["detail"]["brief"]["must_include"]], [True, True, False])
        self.assertTrue(tea["detail"]["brief"]["cta_found"])
        self.assertGreaterEqual(tea["parts"]["seo"], 60)
        self.assertGreaterEqual(tea["parts"]["keywords"], 90)
        self.assertGreaterEqual(tea["parts"]["originality"], 90)
        self.assertGreaterEqual(tea["overall"], 80)
        self.assertTrue(tea["pass"], tea["fail_reasons"])
        self.assertEqual(tea["fail_reasons"], [])

        # the templated article: gate fails and blocks, a twin exists, copied from a competitor, banned phrase, far off the word target
        self.assertFalse(scooter["pass"])
        reasons = " ".join(scooter["fail_reasons"])
        self.assertIn("Human score 58", reasons)
        self.assertIn("blocking", reasons)
        self.assertIn("Too close to output 3", reasons)
        self.assertEqual(scooter["detail"]["nearest"]["idx"], 3)
        self.assertGreater(scooter["detail"]["competitor_overlap"]["max_similarity"], 0.7)
        self.assertEqual(scooter["detail"]["competitor_overlap"]["url"], "https://rival.example/why-go-electric")
        self.assertEqual(scooter["parts"]["originality"], 0)
        self.assertEqual(scooter["detail"]["brief"]["banned_found"], ["book a test ride"])
        self.assertLess(scooter["detail"]["brief"]["word_gap_pct"], -70)
        self.assertLessEqual(scooter["parts"]["brief"], 10)
        self.assertLess(scooter["parts"]["grammar"], 100)
        self.assertLess(scooter["overall"], 60)

        # no keywords planned and no grammar count: those parts are None, not zero, and the weights are renormalised
        self.assertIsNone(solar["parts"]["keywords"])
        self.assertIsNone(solar["parts"]["grammar"])
        self.assertIsNotNone(solar["overall"])
        self.assertFalse(solar["pass"])

        s = r["summary"]
        self.assertEqual((s["outputs"], s["passed"], s["failed"]), (3, 1, 2))
        self.assertEqual(s["human_average"], round((97 + 58 + 58) / 3.0, 1))
        self.assertEqual(s["average"], round(sum(o["overall"] for o in r["outputs"]) / 3.0, 1))
        self.assertEqual(s["lowest"]["idx"], min(r["outputs"], key=lambda o: o["overall"])["idx"])
        self.assertEqual((r["similarity"]["max"]["a"], r["similarity"]["max"]["b"]), (2, 3))
        self.assertTrue(any("comp-9" in n for n in r["notes"]))

    def test_overall_is_the_weighted_mean_of_measured_parts(self):
        p = self.payload()
        p["weights"] = {"human": 1, "seo": 0, "keywords": 0, "brief": 1, "voice": 0, "originality": 0, "grammar": 0}
        with with_gate(fake_scan):
            r = score.content_score(p)
        tea = r["outputs"][0]
        self.assertEqual(tea["overall"], int(round((tea["parts"]["human"] + tea["parts"]["brief"]) / 2.0)))

    def test_gate_missing_gives_null_human_and_a_note(self):
        with without_gate():
            r = score.content_score(self.payload())
        tea = r["outputs"][0]
        self.assertIsNone(tea["parts"]["human"])
        self.assertIsNone(tea["detail"]["gate"])
        self.assertIsNotNone(tea["overall"])          # the other parts still score
        self.assertFalse(tea["pass"])                 # but nothing is cleared without the gate
        self.assertIn("could not be run", " ".join(tea["fail_reasons"]))
        self.assertTrue(any("cgm.aigate" in n for n in r["notes"]))
        self.assertIsNone(r["summary"]["human_average"])

    def test_with_whatever_gate_is_installed(self):
        """The real import path: with the gate present its score is used, without it the part is None — never a crash."""
        r = score.content_score({"outputs": [{"idx": 1, "title": "Tea powder for a stronger morning cup", "text": TEA_ARTICLE, "meta": {}, "kind": "blog", "item": None,
                                              "word_target": None, "grammar_remaining": None}]})
        o = r["outputs"][0]
        self.assertEqual(set(o["parts"]), {"human", "seo", "keywords", "brief", "voice", "originality", "grammar"})
        self.assertTrue(o["parts"]["human"] is None or 0 <= o["parts"]["human"] <= 100)
        self.assertIsNone(o["parts"]["originality"])  # one output, no competitors: nothing to compare with
        self.assertIsNone(o["parts"]["voice"])
        self.assertIsNone(o["detail"]["nearest"])
        self.assertEqual(o["parts"]["brief"], 100)

    def test_empty_inputs(self):
        r = score.content_score({})
        self.assertEqual(r["outputs"], [])
        self.assertEqual(r["summary"], {"outputs": 0, "average": None, "passed": 0, "failed": 0, "human_average": None, "lowest": None})
        with with_gate(fake_scan):
            r = score.content_score({"outputs": [{"idx": 1, "title": "", "text": "", "meta": None, "kind": "social", "item": None}]})
        o = r["outputs"][0]
        self.assertFalse(o["pass"])
        self.assertEqual(o["words"], 0)
        self.assertIsNone(o["parts"]["human"])
        self.assertIsNone(o["parts"]["seo"])
        self.assertIn("empty", " ".join(o["fail_reasons"]))


if __name__ == "__main__":
    unittest.main()
