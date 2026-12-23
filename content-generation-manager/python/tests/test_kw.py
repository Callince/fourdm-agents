"""Keyword analyser: kw_extract, kw_plan, kw_check. No network."""
import json
import subprocess
import sys
import os
import unittest

from cgm import kw

TABLE = [["Keyword", "Search Volume", "KD", "Intent"],
         ["Tea Powder", "12,100", "45", "Commercial"],
         ["best tea powder in india", "2.4K", "38", "commercial"],
         ["assam tea powder", "1900", "30", "informational"],
         ["tea powder price", "880", "22", "transactional"],
         ["how to make strong tea with tea powder", "320", "12", "informational"],
         ["tea powder best india", "210", "20", ""],
         ["ctc tea", "5400", "41", ""],
         ["ctc tea vs leaf tea", "590", "18", ""],
         ["buy tea powder online", "720", "35", "transactional"],
         ["premium assam ctc tea 1kg price", "90", "9", ""],
         ["tea powder", "12100", "45", "commercial"]]

LIST_TEXT = """Primary keywords:
- filter coffee powder
- instant coffee - 8100
Secondary:
south indian filter coffee
coffee decoction (1,300)
best coffee powder for filter coffee
"""

PROSE = """We want this campaign to feel warm and expert. The audience is home cooks who care about taste more than price,
and most of them already buy loose tea from a local shop.

Target keywords: masala chai recipe, chai masala powder and ginger tea benefits.

Please also work in the phrase "morning tea ritual" somewhere natural. Avoid jargon, and never promise health cures.
"""


class ExtractTest(unittest.TestCase):
    def test_table_with_volume_and_kd_columns(self):
        r = kw.kw_extract({"docs": [{"filename": "keywords.xlsx", "text": "", "tables": [TABLE]}], "seeds": []})
        for key in ("keywords", "documents", "rejected", "gaps"):
            self.assertIn(key, r)
        doc = r["documents"][0]
        self.assertEqual(doc["understood_as"], "keyword table")
        self.assertEqual(doc["columns"], {"keyword": "Keyword", "volume": "Search Volume", "difficulty": "KD", "intent": "Intent"})
        self.assertEqual(doc["keywords_found"], 10)  # the repeated "tea powder" row is merged
        by = dict((k["keyword"], k) for k in r["keywords"])
        self.assertEqual(by["tea powder"]["volume"], 12100)
        self.assertEqual(by["tea powder"]["difficulty"], 45.0)
        self.assertEqual(by["tea powder"]["intent"], "commercial")
        self.assertEqual(by["best tea powder in india"]["volume"], 2400)
        self.assertIsNone(by["ctc tea"]["intent"])
        self.assertEqual(by["ctc tea"]["source"], "keywords.xlsx")
        self.assertEqual(set(r["keywords"][0]), {"keyword", "volume", "difficulty", "intent", "declared_type", "source"})

    def test_csv_text_with_type_column(self):
        r = kw.kw_extract({"docs": [{"filename": "gsc.csv", "text": "query,volume,type\ngreen tea,9900,primary\ngreen tea benefits,4400,secondary\ngreen tea for weight loss in winter,210,long tail\n"}]})
        self.assertEqual(r["documents"][0]["understood_as"], "keyword table")
        self.assertEqual([k["declared_type"] for k in r["keywords"]], ["primary", "secondary", "long_tail"])
        self.assertEqual(r["keywords"][1]["volume"], 4400)

    def test_plain_list_with_sections_and_inline_volumes(self):
        r = kw.kw_extract({"docs": [{"filename": "list.txt", "text": LIST_TEXT}], "seeds": []})
        self.assertEqual(r["documents"][0]["understood_as"], "keyword list")
        by = dict((k["keyword"], k) for k in r["keywords"])
        self.assertEqual(len(by), 5)
        self.assertEqual(by["filter coffee powder"]["declared_type"], "primary")
        self.assertIsNone(by["filter coffee powder"]["volume"])
        self.assertEqual(by["instant coffee"]["volume"], 8100)
        self.assertEqual(by["coffee decoction"]["volume"], 1300)
        self.assertEqual(by["coffee decoction"]["declared_type"], "secondary")

    def test_prose_takes_only_explicit_keywords(self):
        r = kw.kw_extract({"docs": [{"filename": "brief.docx", "text": PROSE}], "seeds": []})
        self.assertEqual(r["documents"][0]["understood_as"], "prose")
        got = sorted(k["keyword"] for k in r["keywords"])
        self.assertEqual(got, ["chai masala powder", "ginger tea benefits", "masala chai recipe", "morning tea ritual"])
        self.assertTrue(all(k["volume"] is None for k in r["keywords"]))  # nothing invented
        self.assertTrue(any("volume" in g for g in r["gaps"]))

    def test_seeds_empty_doc_and_no_input(self):
        r = kw.kw_extract({"docs": [{"filename": "blank.pdf", "text": "  "}], "seeds": [{"keyword": " Electric Scooter ", "volume": 5400, "type": "primary"}, {"keyword": "https://example.com"}]})
        self.assertEqual(r["keywords"], [{"keyword": "electric scooter", "volume": 5400, "difficulty": None, "intent": None, "declared_type": "primary", "source": "brief"}])
        self.assertEqual(r["documents"][0]["understood_as"], "empty")
        self.assertEqual(r["rejected"][0]["why"], "a URL, not a keyword")
        self.assertTrue(any("blank.pdf" in g for g in r["gaps"]))
        r = kw.kw_extract({})
        self.assertEqual(r["keywords"], [])
        self.assertTrue(r["gaps"])


class PlanTest(unittest.TestCase):
    def setUp(self):
        self.kws = kw.kw_extract({"docs": [{"filename": "keywords.xlsx", "text": "", "tables": [TABLE]}]})["keywords"]

    def test_plan_with_volumes(self):
        p = kw.kw_plan({"keywords": self.kws, "word_count": 1200, "outputs_count": 3, "kind": "blog", "brand_terms": ["levista"],
                        "gsc": [{"query": "ctc tea", "clicks": 41, "impressions": 2100, "position": 8.4}]})
        for key in ("groups", "clusters", "density", "placements", "allocation", "risks", "counts", "basis", "gaps"):
            self.assertIn(key, p)
        g = p["groups"]
        self.assertEqual(g["primary"][0]["keyword"], "tea powder")
        self.assertIn("highest demand", g["primary"][0]["basis"])
        self.assertEqual(set(g["primary"][0]), {"keyword", "volume", "words", "cluster", "basis", "gsc", "status", "priority", "also_typed"})
        self.assertLessEqual(len(g["primary"]), 3)
        self.assertIn("how to make strong tea with tea powder", [k["keyword"] for k in g["long_tail"]])
        self.assertEqual(p["counts"]["total"], 10)
        self.assertEqual(p["counts"]["primary"] + p["counts"]["secondary"] + p["counts"]["long_tail"], 10)
        ctc = [k for grp in g.values() for k in grp if k["keyword"] == "ctc tea"][0]
        self.assertEqual(ctc["gsc"], {"clicks": 41, "impressions": 2100, "position": 8.4})
        # clusters: the tea-powder phrases sit together, named by their head term
        tp = [c for c in p["clusters"] if c["cluster"] == "tea powder"][0]
        self.assertIn("assam tea powder", tp["keywords"])
        self.assertEqual(tp["volume"], sum(k["volume"] for k in self.kws if k["keyword"] in tp["keywords"]))
        d = p["density"]
        self.assertEqual((d["primary"]["pct_min"], d["primary"]["pct_max"], d["all_keywords_pct_max"]), (0.6, 1.2, 3.0))
        self.assertTrue(2 <= d["primary"]["uses_min"] <= d["primary"]["uses_max"] <= 12)
        self.assertEqual((d["long_tail"]["uses_min"], d["long_tail"]["uses_max"]), (1, 2))
        places = [x["place"] for x in p["placements"]]
        self.assertIn("meta_title", places)
        self.assertIn("faq", places)
        self.assertNotIn("hashtags", places)
        self.assertEqual([a["idx"] for a in p["allocation"]], [1, 2, 3])
        sets = [(a["primary"], tuple(a["secondary"]), tuple(a["long_tail"])) for a in p["allocation"]]
        self.assertEqual(len(set(sets)), 3, "every output gets a different keyword set")
        for a in p["allocation"]:
            self.assertIsNotNone(a["primary"])
            for k in [a["primary"]] + a["secondary"] + a["long_tail"]:
                self.assertIn(k, a["uses"])
                self.assertLessEqual(a["uses"][k]["min"], a["uses"][k]["max"])
            # two orderings of one phrase never share an output
            self.assertFalse({"best tea powder in india", "tea powder best india"} <= set(a["long_tail"]))
        risks = dict(((r["keyword"], r["issue"]), r) for r in p["risks"])
        ung = risks[("tea powder best india", "ungrammatical")]
        self.assertEqual(ung["natural_forms"][0], "the best tea powder in India")
        self.assertIn(("tea powder best india", "near_duplicate"), risks)
        self.assertIn(("how to make strong tea with tea powder", "too_long"), risks)
        self.assertIn("volume", p["basis"])

    def test_plan_without_volumes_uses_head_terms_and_length(self):
        kws = ["electric scooter", "electric scooter price", "best electric scooter in india", "electric scooter range", "scooter charging time",
               "how long does an electric scooter battery last", "electric scooter subsidy", "ev charging", "ev charging stations near me", "scooter buy online",
               "levista scooter scooter offer"]
        p = kw.kw_plan({"keywords": kws, "word_count": 90, "outputs_count": 4, "kind": "social", "brand_terms": ["Levista"]})
        prim = [k["keyword"] for k in p["groups"]["primary"]]
        self.assertEqual(prim[0], "electric scooter")
        self.assertIn("contain", p["groups"]["primary"][0]["basis"])
        self.assertTrue(all(k["volume"] is None for g in p["groups"].values() for k in g))
        self.assertIn("how long does an electric scooter battery last", [k["keyword"] for k in p["groups"]["long_tail"]])
        self.assertIn("length", p["basis"])
        self.assertEqual(len(p["allocation"]), 4)
        self.assertEqual(p["allocation"][0]["uses"]["electric scooter"], {"min": 1, "max": 2})  # under 150 words
        self.assertIsNone(p["density"]["all_keywords_pct_max"])
        self.assertEqual(len(set((a["primary"], tuple(a["secondary"]), tuple(a["long_tail"])) for a in p["allocation"])), 4)
        self.assertEqual([x["place"] for x in p["placements"]], ["hook", "body", "hashtags"])
        issues = set((r["keyword"], r["issue"]) for r in p["risks"])
        self.assertIn(("ev charging stations near me", "ungrammatical"), issues)
        self.assertIn(("scooter buy online", "ungrammatical"), issues)
        self.assertIn(("levista scooter scooter offer", "double_wording"), issues)
        self.assertIn(("levista scooter scooter offer", "brand_conflict"), issues)
        self.assertTrue(any("volumes" in g for g in p["gaps"]))

    def test_declared_types_win(self):
        p = kw.kw_plan({"keywords": [{"keyword": "premium assam ctc tea 1kg price", "volume": 90, "declared_type": "primary"},
                                     {"keyword": "tea powder", "volume": 12100, "declared_type": "secondary"},
                                     {"keyword": "ctc tea", "volume": 5400}], "word_count": 800, "outputs_count": 1, "kind": "landing"})
        self.assertEqual([k["keyword"] for k in p["groups"]["primary"]], ["premium assam ctc tea 1kg price"])
        self.assertIn("tea powder", [k["keyword"] for k in p["groups"]["secondary"]])
        self.assertIn("declared", p["basis"])

    def test_zero_keywords(self):
        p = kw.plan({"keywords": [], "word_count": 900, "outputs_count": 3, "kind": "blog"})
        self.assertEqual(p["allocation"], [{"idx": i, "primary": None, "secondary": [], "long_tail": [], "uses": {}} for i in (1, 2, 3)])
        self.assertEqual(p["counts"], {"total": 0, "primary": 0, "secondary": 0, "long_tail": 0})
        self.assertEqual(p["groups"], {"primary": [], "secondary": [], "long_tail": []})
        self.assertTrue(p["gaps"])
        p = kw.kw_plan({})
        self.assertIsNone(p["density"])
        self.assertEqual(len(p["allocation"]), 1)

    def test_natural_forms(self):
        self.assertEqual(kw.natural_forms("tea powder best india")[0][0], "the best tea powder in India")
        self.assertEqual(kw.natural_forms("tea powder buy online")[0], ["buy tea powder online"])
        self.assertEqual(kw.natural_forms("best tea powder in india")[0], [])
        self.assertEqual(kw.natural_forms("assam tea powder")[0], [])
        self.assertEqual(kw.natural_forms("how to make tea")[0], [])


GOOD = """# Tea powder for a stronger morning cup

Most kitchens in Coimbatore keep one tin next to the stove, and it is usually whatever the nearest shop stocks. We wanted to know whether the tin matters.
So for three weeks last November, four of us brewed forty cups a day at the estate in Valparai, changing one thing at a time: the water, the boil, the milk,
and finally the tea powder itself.

## What changed the cup, and what did not

Water mattered less than we expected. The borewell at the estate is hard, the bottled water we carried up was soft, and only one taster could tell them apart.
Boiling time mattered a great deal. Two minutes gave colour without bite. Four minutes gave a cup that needed a second spoon of sugar to be drinkable,
and by six minutes the pot smelled like wet cardboard.

Milk was the surprise. Poured in early, it held the liquor back and the cup stayed pale however long it sat on the flame. Poured in after the boil,
the same leaf came out the colour of a brick.

## Why Assam tea powder brews darker

Leaf from the Brahmaputra valley is cut finer than ours, so it gives up its colour in well under two minutes. That is useful when the milk goes in first,
which is how most of our neighbours make it. Our tasters picked the Assam cup blind nine times out of ten, and seven of them preferred it before breakfast.
After lunch the vote went the other way: the Nilgiri leaf is lighter, and nobody wanted a heavy cup at three in the afternoon.

## What the pack does not tell you

Grade matters more than brand. Dust brews fastest and strongest, fannings sit in the middle, and broken leaf needs patience. None of the eleven packs
we bought printed the grade anywhere a shopper would look.

Age matters more than grade. A tin packed in March tastes flat by October, whatever the label promises. We opened two tins from the same garden,
packed seven months apart, and the older one lost every blind round. Check the packing date before anything else, and buy the smaller tin if the
larger one will last you past the monsoon.

## So which one should you buy?

People ask us for the best tea powder in India as if there were one answer. There is not. There is the freshest dust-grade tin you can get
from a garden you trust, brewed for two minutes, with the milk added late. In our kitchen that beat every expensive pack on the table.

If your cup tastes thin tomorrow morning, do not blame the brand first. Look at the date on the tin, then time the boil. Good tea powder smells of malt
when you open it. If yours smells of nothing, that is your answer.
"""

STUFFED = """# Tea Powder Guide

tea powder is what most Indian kitchens reach for at six in the morning. A good tea powder, tea powder best india, changes the cup.
We tested tea powder from nine estates and the tea powder powder from Assam won.

## Assam tea powder and how it differs

Assam tea powder brews darker than most. If you are looking for buy tea powder online, check the pack date first. The tea powder price moves with the season.

Our tasters brewed forty cups over three days. Nobody agreed on which tea powder to keep.
"""

ITEM = {"idx": 1, "primary": "tea powder", "secondary": ["assam tea powder", "tea powder price"], "long_tail": ["tea powder best india", "buy tea powder online"],
        "uses": {"tea powder": {"min": 2, "max": 5}, "assam tea powder": {"min": 1, "max": 2}, "tea powder price": {"min": 1, "max": 2},
                 "tea powder best india": {"min": 1, "max": 2}, "buy tea powder online": {"min": 1, "max": 2}}}


class CheckTest(unittest.TestCase):
    def test_clean_text_scores_high(self):
        item = {"idx": 1, "primary": "tea powder", "secondary": ["assam tea powder"], "long_tail": ["tea powder best india"],
                "uses": {"tea powder": {"min": 2, "max": 4}, "assam tea powder": {"min": 1, "max": 2}, "tea powder best india": {"min": 1, "max": 2}}}
        meta = {"meta_title": "Tea Powder: what actually changes the cup", "slug": "tea-powder-stronger-cup",
                "meta_description": "We brewed forty cups a day for three weeks to find what makes tea powder taste strong. The answer was not the brand."}
        r = kw.kw_check({"text": GOOD, "meta": meta, "item": item, "density": kw.density_for(450), "kind": "blog"})
        for key in ("score", "keywords", "placements", "stuffing", "double_wording", "forced", "total_keyword_pct", "notes"):
            self.assertIn(key, r)
        by = dict((k["keyword"], k) for k in r["keywords"])
        self.assertTrue({"keyword", "group", "count", "exact", "variants", "min", "max", "status", "density_pct"} <= set(by["tea powder"]))
        self.assertEqual(by["tea powder"]["group"], "primary")
        self.assertEqual(by["tea powder"]["count"], 5)
        self.assertEqual(by["tea powder"]["nested"], 2)  # inside "Assam tea powder" and "the best tea powder in India"
        self.assertEqual(by["tea powder"]["status"], "ok")
        self.assertEqual(by["assam tea powder"]["status"], "ok")
        # the search-order keyword is counted through its natural form, as a variant
        self.assertEqual(by["tea powder best india"]["exact"], 0)
        self.assertEqual(by["tea powder best india"]["variants"], 1)
        self.assertEqual(by["tea powder best india"]["status"], "ok")
        self.assertEqual(r["stuffing"], [])
        self.assertEqual(r["double_wording"], [])
        self.assertEqual(r["forced"], [])
        hit = dict((p["place"], p["hit"]) for p in r["placements"])
        for place in ("meta_title", "meta_description", "url_slug", "h1", "opening", "h2", "body", "closing"):
            self.assertTrue(hit[place], place)
        self.assertGreaterEqual(r["score"], 95)
        self.assertLessEqual(r["total_keyword_pct"], 3.0)

    def test_detects_stuffing_double_wording_and_forced_keyword(self):
        r = kw.check({"text": STUFFED, "meta": {}, "item": ITEM, "density": kw.density_for(600), "kind": "blog"})
        self.assertEqual([k["status"] for k in r["keywords"] if k["keyword"] == "tea powder"], ["over"])
        notes = " ".join(s["note"] for s in r["stuffing"])
        self.assertIn("twice in one sentence", notes)
        self.assertIn("sentences in a row", notes)
        self.assertIn("limit is 3.0", notes)
        self.assertEqual([d["text"] for d in r["double_wording"]], ["powder powder"])
        self.assertIn("from Assam won", r["double_wording"][0]["sentence"])
        forced = dict((f["keyword"], f) for f in r["forced"])
        self.assertIn("lower-case", forced["tea powder"]["why"])
        self.assertIn("between commas", forced["tea powder best india"]["why"])
        self.assertIn("the best tea powder in India", forced["tea powder best india"]["why"])
        self.assertIn("for buy", forced["buy tea powder online"]["why"])
        self.assertIn("looking for buy tea powder online", forced["buy tea powder online"]["sentence"])
        self.assertLess(r["score"], 40)
        self.assertGreater(r["total_keyword_pct"], 3.0)

    def test_missing_keyword_and_no_keywords(self):
        r = kw.kw_check({"text": "Our tasters brewed forty cups over three days in Valparai. Nobody agreed on sugar, and the milk ran out twice.",
                         "meta": {}, "item": {"primary": "filter coffee powder", "secondary": [], "long_tail": []}, "kind": "social"})
        self.assertEqual(r["keywords"][0]["status"], "missing")
        self.assertEqual(r["keywords"][0]["count"], 0)
        self.assertLessEqual(r["score"], 70)
        r = kw.kw_check({"text": GOOD, "meta": {}, "item": {"idx": 1, "primary": None, "secondary": [], "long_tail": [], "uses": {}}, "kind": "blog"})
        self.assertIsNone(r["score"])
        self.assertEqual(r["keywords"], [])
        self.assertEqual(r["notes"], ["No keywords were planned for this output."])
        r = kw.kw_check({"text": "", "item": ITEM, "kind": "blog"})
        self.assertIsNone(r["total_keyword_pct"])
        self.assertTrue(all(k["density_pct"] is None for k in r["keywords"]))

    def test_social_hashtags(self):
        r = kw.kw_check({"text": "Forty cups a day for three weeks. That is how we chose this season's tea powder.\n\n#teapowder #valparai",
                         "meta": {}, "item": {"primary": "tea powder", "secondary": [], "long_tail": []}, "kind": "social"})
        hit = dict((p["place"], p["hit"]) for p in r["placements"])
        self.assertTrue(hit["hashtags"])
        self.assertFalse(hit["hook"])
        self.assertEqual(r["keywords"][0]["status"], "ok")


class DispatcherTest(unittest.TestCase):
    def test_through_the_dispatcher(self):
        here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        out = subprocess.run([sys.executable, "-m", "cgm", "kw_plan"], input=json.dumps({"keywords": ["tea powder", "assam tea powder"], "word_count": 600, "outputs_count": 2, "kind": "blog"}),
                             capture_output=True, text=True, cwd=here, timeout=120)
        d = json.loads(out.stdout)
        self.assertTrue(d["ok"], out.stdout[:300])
        self.assertEqual(len(d["data"]["allocation"]), 2)


if __name__ == "__main__":
    unittest.main()
