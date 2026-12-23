"""SEO plan and SEO check. Builds a site cache in a temp dir; no network."""
import json
import os
import shutil
import tempfile
import unittest

from cgm import seoplan


def page(url, kind, title, h1, h2, text, links=(), schema=()):
    return {"url": url, "kind": kind, "title": title, "meta_description": "", "h1": [h1] if h1 else [], "h2": list(h2), "h3": [], "text": text,
            "word_count": len(text.split()), "internal_links": [{"url": u, "text": t} for u, t in links], "ld_products": [], "prices": [],
            "schema_types": list(schema), "lang": "en"}


BRAND_PAGES = [
    page("https://www.hillcrest-tea.example/", "home", "Hillcrest Tea | Estate tea from Valparai", "Tea from our own estate in Valparai", ["Shop by strength", "From the garden"],
         "Hillcrest has grown and packed tea on the same slopes above Valparai since 1962. We sell tea powder, leaf tea and gift tins directly from the estate, packed within a week of the auction.",
         links=[("https://www.hillcrest-tea.example/blog/how-to-brew-strong-tea", "How to brew strong tea"), ("https://www.hillcrest-tea.example/about", "Our story")]),
    page("https://www.hillcrest-tea.example/about", "about", "About Hillcrest Tea", "Our story", ["Three generations on one hill"],
         "My grandfather bought forty acres of neglected garden in 1962. Today the estate employs ninety pluckers and still packs every tin by hand in the old factory shed."),
    page("https://www.hillcrest-tea.example/contact", "contact", "Contact us", "Contact", [], "Write to the estate office at Valparai or call between nine and five on weekdays."),
    page("https://www.hillcrest-tea.example/privacy-policy", "other", "Privacy policy", "Privacy policy", [], "We keep your name and address only to deliver your order and never sell them."),
    page("https://www.hillcrest-tea.example/blog/how-to-brew-strong-tea", "article", "How to brew strong tea without bitterness | Hillcrest Tea", "How to brew strong tea without bitterness",
         ["Start with less water", "Two minutes, not five", "When to add milk"],
         "Strong tea is about the ratio of tea powder to water, not about boiling it longer. Use one heaped spoon of dust-grade tea powder for each cup and take the pan off the flame after two minutes. "
         "Milk goes in after the boil, never before, or the liquor stays pale.", schema=["Article"]),
    page("https://www.hillcrest-tea.example/blog/ctc-vs-leaf", "article", "CTC tea and leaf tea: what is the difference?", "CTC tea and leaf tea: what is the difference?",
         ["How CTC is made", "Which one suits milk tea"],
         "CTC stands for crush, tear, curl. The leaf passes through rollers that cut it into small hard pellets, which is why CTC tea brews dark and fast. "
         "Whole leaf tea opens slowly and keeps more of the garden's aroma, so it suits black tea without milk.", schema=["Article"]),
    page("https://www.hillcrest-tea.example/blog/storing-tea", "article", "Storing tea through the monsoon", "Storing tea through the monsoon", ["Why tea goes flat", "The right tin"],
         "Tea powder absorbs moisture and kitchen smells within days of opening. Keep it in a steel tin with a tight lid, away from the stove, and buy only what you will use in two months."),
    page("https://www.hillcrest-tea.example/shop/assam-blend-dust-500g", "product", "Assam blend dust tea powder 500 g", "Assam Blend Dust", ["Tasting notes", "How to brew"],
         "A dark, malty tea powder blended from Assam and Nilgiri dust grades. Brews a brick-red cup in two minutes and stands up to milk and sugar. Packed weekly at the estate."),
]
COMP_PAGES = [
    page("https://rival-tea.example/blog/tea-powder-guide", "article", "Tea powder buying guide 2026", "Tea powder buying guide", ["What is tea powder made of?", "How long does tea powder stay fresh?", "Our top picks", "Is dust tea bad for health?"],
         "Tea powder is the everyday name for CTC dust and fannings. This guide compares grades and brands sold across India and explains what the pack labels mean for the cup."),
    page("https://rival-tea.example/blog/filter-coffee", "article", "Filter coffee at home", "Filter coffee at home", ["Which coffee powder should you buy?"],
         "South Indian filter coffee needs a medium grind with a little chicory. Pour hot water over the powder and wait for the decoction to drip through."),
]

GOOD = """# Tea powder: what actually makes a strong cup

Most kitchens keep one tin next to the stove and never think about it again. We wanted to know whether the tea powder in that tin matters, so four of us
brewed forty cups a day for three weeks at the estate in Valparai.

## Water, boil and milk

Water mattered less than we expected. Boiling time mattered a great deal: two minutes gave colour without bite, and by six minutes the pot smelled like wet cardboard.
Milk was the surprise. Poured in early, it held the liquor back. Our own guide on [how to brew strong tea](/blog/how-to-brew-strong-tea) has the timings.

## Why grade matters more than brand

Dust brews fastest, fannings sit in the middle, and broken leaf needs patience. The Tea Board of India publishes the [grading standards](https://www.teaboard.gov.in/) that every
auction follows. If you want the longer story, read [CTC tea and leaf tea](https://www.hillcrest-tea.example/blog/ctc-vs-leaf) next.

![A steel tin of dust-grade tea beside a brass measuring spoon](/img/tin.jpg)

## How long does a tin stay fresh?

About two months once opened. A tin packed in March tastes flat by October, so check the date and buy the smaller size.

## Is dust grade worse than leaf?

No. It is cut smaller, which is why it suits milk tea. It is not sweepings from the factory floor.

## Which one should you buy?

Buy the freshest dust-grade tin you can find from a garden you trust. Brew it for two minutes and add the milk late.
"""

BAD = """# Guide

### Introduction

# Another title

In the modern household there are numerous considerations that must necessarily be evaluated when determining the appropriate selection of caffeinated beverages for consumption, and it is consequently imperative that individuals undertake comprehensive investigation of the multifarious characteristics, including but not limited to granulation, provenance, oxidation and packaging methodologies, that collectively determine the organoleptic properties of the resulting infusion, particularly given the considerable heterogeneity that is observable across the various manufacturers and geographical regions from which such agricultural commodities are habitually procured by wholesalers, distributors, retailers and ultimately the purchasing public, whose preferences are themselves subject to considerable variation according to regional custom, household tradition, seasonal availability and prevailing economic circumstances throughout the calendar year in every district, notwithstanding the equally considerable influence that is exerted upon such determinations by promotional activity, by the recommendations of acquaintances and relations, by the availability of credit at the neighbourhood establishment, and by the entirely understandable reluctance of the habitual purchaser to depart from a selection that has proved satisfactory on previous occasions.

![](/img/untitled.jpg)
"""


class SeoPlanTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix="cgm-seoplan-")
        for key, label, pages in (("brand", "Hillcrest Tea", BRAND_PAGES), ("comp-0", "Rival Tea", COMP_PAGES)):
            with open(os.path.join(cls.dir, key + ".json"), "w", encoding="utf-8") as f:
                json.dump({"key": key, "label": label, "url": pages[0]["url"], "read_at": "2026-12-10T10:00:00Z", "method": "scrapy", "pages": pages}, f)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.dir, ignore_errors=True)

    def items(self):
        return [{"idx": 1, "topic": "How to choose tea powder for a strong cup of milk tea", "primary": "tea powder", "secondary": ["strong tea"], "long_tail": ["how long does tea powder stay fresh"]},
                {"idx": 2, "topic": "CTC tea compared with whole leaf tea", "primary": "ctc tea", "secondary": ["leaf tea"], "long_tail": ["ctc tea vs leaf tea"]}]

    def test_plan_for_a_blog(self):
        p = seoplan.seo_plan({"cache_dir": self.dir, "competitor_keys": ["comp-0", "comp-1"], "kind": "blog", "word_count": 1200, "items": self.items(), "brand": "Hillcrest Tea", "max_links": 4})
        for key in ("requirements", "interlinks", "faq_candidates", "eeat", "score_targets", "gaps"):
            self.assertIn(key, p)
        req = p["requirements"]
        self.assertEqual(req["meta_title"], {"min": 45, "max": 60})
        self.assertEqual(req["meta_description"], {"min": 130, "max": 158})
        self.assertEqual(req["slug"], {"max_words": 6})
        self.assertEqual(req["h1"], {"count": 1, "has_primary": True})
        self.assertEqual(req["opening"], {"primary_within_words": 100})
        self.assertEqual(req["readability"], {"flesch_min": 50})
        self.assertEqual(req["paragraphs"], {"max_words": 120})
        self.assertLess(req["h2"]["min"], req["h2"]["max"])
        self.assertEqual(req["h2"]["min"], 3)
        self.assertEqual(req["internal_links"]["max"], 4)
        self.assertGreaterEqual(req["external_references"]["min"], 1)
        self.assertIn("Article", req["schema"])
        self.assertIn("FAQPage", req["schema"])
        # interlinks: the matching article leads, anchors are natural phrases from the page's own heading
        l1 = [x for x in p["interlinks"] if x["idx"] == 1][0]["links"]
        self.assertTrue(1 <= len(l1) <= 4)
        self.assertEqual(set(l1[0]), {"url", "title", "anchor", "relevance"})
        urls1 = [l["url"] for l in l1]
        self.assertIn("https://www.hillcrest-tea.example/blog/how-to-brew-strong-tea", urls1)
        l2 = [x for x in p["interlinks"] if x["idx"] == 2][0]["links"]
        self.assertEqual(l2[0]["url"], "https://www.hillcrest-tea.example/blog/ctc-vs-leaf")
        home = "https://www.hillcrest-tea.example/"
        self.assertLessEqual(urls1.count(home) + [l["url"] for l in l2].count(home), 1)
        for l in l1 + l2:
            self.assertTrue(2 <= len(l["anchor"].split()) <= 6, l["anchor"])
            self.assertNotIn(l["anchor"].lower(), ("click here", "read more"))
            self.assertGreaterEqual(l["relevance"], 0.05)
            self.assertNotIn("/contact", l["url"])
        self.assertEqual(len(set(urls1)), len(urls1))
        # FAQ candidates: the question-form long-tail, competitor question headings, and patterns from the primary
        q1 = [x for x in p["faq_candidates"] if x["idx"] == 1][0]["questions"]
        self.assertIn("How long does tea powder stay fresh?", q1)
        self.assertIn("What is tea powder made of?", q1)
        self.assertIn("What is tea powder?", q1)
        self.assertNotIn("Which coffee powder should you buy?", q1)
        self.assertTrue(all(q.endswith("?") and q[0].isupper() for q in q1))
        # E-E-A-T, checked against the cached site
        eeat = dict((e["signal"], e) for e in p["eeat"])
        self.assertEqual(set(p["eeat"][0]) >= {"signal", "how", "applies"}, True)
        self.assertTrue(eeat["About page"]["found_on_site"])
        self.assertTrue(eeat["Contact page"]["found_on_site"])
        self.assertTrue(eeat["Policy pages"]["found_on_site"])
        self.assertFalse(eeat["Named author with credentials"]["found_on_site"])
        self.assertTrue(eeat["Named author with credentials"]["applies"])
        self.assertEqual(p["score_targets"], {"overall": 80, "human": 95, "seo": 85, "keywords": 85})
        self.assertTrue(any("comp-1" in g for g in p["gaps"]))  # the missing competitor cache is a gap, not an error

    def test_plan_for_social_has_no_seo_elements(self):
        p = seoplan.plan({"cache_dir": self.dir, "kind": "social", "word_count": 90, "items": [{"idx": 1, "topic": "Monsoon storage tip", "primary": None, "secondary": [], "long_tail": []}]})
        self.assertEqual(p["requirements"], {})
        self.assertEqual(p["interlinks"], [{"idx": 1, "links": []}])
        self.assertIsNone(p["score_targets"]["seo"])
        self.assertIsNone(p["score_targets"]["keywords"])
        self.assertFalse([e for e in p["eeat"] if e["signal"] == "About page"][0]["applies"])

    def test_plan_without_a_cache(self):
        empty = tempfile.mkdtemp(prefix="cgm-seoplan-empty-")
        try:
            p = seoplan.seo_plan({"cache_dir": empty, "kind": "landing", "word_count": 700, "items": self.items()})
            self.assertEqual([x["links"] for x in p["interlinks"]], [[], []])
            self.assertTrue(any("brand" in g for g in p["gaps"]))
            self.assertIsNone([e for e in p["eeat"] if e["signal"] == "About page"][0]["found_on_site"])
            self.assertIn("What is tea powder?", p["faq_candidates"][0]["questions"])
            self.assertIn("meta_title", p["requirements"])
        finally:
            shutil.rmtree(empty, ignore_errors=True)

    def test_pattern_questions_are_grammatical(self):
        self.assertEqual(seoplan._pattern_questions("electric scooters")[0], "What are electric scooters?")
        self.assertIn("Which is the best tea powder in India?", seoplan._pattern_questions("tea powder best india"))
        self.assertIn("Where can you buy tea powder online?", seoplan._pattern_questions("buy tea powder online"))
        self.assertEqual(seoplan._pattern_questions("how to store tea"), ["How do you store tea?"])


class SeoCheckTest(unittest.TestCase):
    ITEM = {"idx": 1, "primary": "tea powder", "secondary": ["strong tea"], "long_tail": []}

    def test_good_article_passes(self):
        req = seoplan.requirements_for("blog", 300)
        meta = {"meta_title": "Tea Powder: What Actually Makes a Strong Cup of Tea", "slug": "tea-powder-strong-cup",
                "meta_description": "We brewed forty cups a day for three weeks to learn what makes tea powder brew strong. Grade and freshness beat brand every time."}
        r = seoplan.seo_check({"text": GOOD, "title": "Tea powder: what actually makes a strong cup", "meta": meta, "requirements": req, "item": self.ITEM, "kind": "blog",
                               "brand_domain": "hillcrest-tea.example"})
        self.assertEqual(set(r), {"score", "checks"})
        by = dict((c["check"], c) for c in r["checks"])
        self.assertEqual(set(r["checks"][0]), {"check", "status", "value", "target", "note"})
        for name in ("meta_title_length", "meta_description_length", "slug", "single_h1", "h1_has_primary", "h2_count", "primary_in_opening", "faq_count",
                     "internal_links", "external_references", "alt_texts", "flesch", "longest_paragraph", "heading_order"):
            self.assertIn(name, by)
        self.assertEqual(by["meta_title_length"]["value"], len(meta["meta_title"]))
        self.assertEqual(by["internal_links"]["value"], 2)   # one relative, one on the brand's domain
        self.assertEqual(by["external_references"]["value"], 1)
        self.assertEqual(by["faq_count"]["value"], 3)
        self.assertEqual(by["single_h1"]["status"], "pass")
        self.assertEqual(by["h1_has_primary"]["status"], "pass")
        self.assertEqual(by["primary_in_opening"]["status"], "pass")
        self.assertEqual(by["heading_order"]["status"], "pass")
        self.assertEqual(by["alt_texts"]["status"], "pass")
        self.assertEqual([c["check"] for c in r["checks"] if c["status"] == "fail"], [])
        self.assertGreaterEqual(r["score"], 85)

    def test_bad_article_fails_check_by_check(self):
        r = seoplan.check({"text": BAD, "title": "Guide", "meta": {"meta_title": "Guide", "slug": "The_Complete_Guide_To_Everything_About_Tea_Powder_2026"},
                           "requirements": seoplan.requirements_for("blog", 1200), "item": self.ITEM, "kind": "blog"})
        by = dict((c["check"], c["status"]) for c in r["checks"])
        self.assertEqual(by["meta_title_length"], "fail")
        self.assertEqual(by["meta_description_length"], "fail")
        self.assertEqual(by["slug"], "fail")
        self.assertEqual(by["single_h1"], "fail")
        self.assertEqual(by["h1_has_primary"], "fail")
        self.assertEqual(by["h2_count"], "fail")
        self.assertEqual(by["primary_in_opening"], "fail")
        self.assertEqual(by["internal_links"], "fail")
        self.assertEqual(by["alt_texts"], "fail")
        self.assertEqual(by["longest_paragraph"], "fail")
        self.assertEqual(by["heading_order"], "fail")
        self.assertEqual(by["flesch"], "fail")
        self.assertLess(r["score"], 20)

    def test_social_and_empty(self):
        r = seoplan.seo_check({"text": "Forty cups a day for three weeks. Here is what we learned.", "title": "", "meta": {}, "requirements": {}, "item": None, "kind": "social"})
        self.assertIsNone(r["score"])
        self.assertEqual(r["checks"], [])
        r = seoplan.seo_check({"text": "", "kind": "blog"})   # no requirements given: defaults for the kind; nothing crashes on an empty text
        self.assertIsInstance(r["score"], int)
        by = dict((c["check"], c["status"]) for c in r["checks"])
        self.assertEqual(by["flesch"], "n/a")
        self.assertEqual(by["h1_has_primary"], "n/a")


if __name__ == "__main__":
    unittest.main()
