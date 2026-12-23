"""The data that feeds the keyword, voice and originality scores: full workbook reading, subject-matched keyword plans,
spelling slips, and the brand's own scale for voice."""
import os
import tempfile
import unittest

from cgm.kw import kw_extract, kw_plan
from cgm.score import voice_check
from cgm.textstats import voice_score


def _workbook(rows, extra_sheet=None):
    import openpyxl
    wb = openpyxl.Workbook()
    if extra_sheet:
        ws0 = wb.active
        ws0.title = "Summary"
        for r in extra_sheet:
            ws0.append(r)
        ws = wb.create_sheet("All keywords")
    else:
        ws = wb.active
    for r in rows:
        ws.append(r)
    path = os.path.join(tempfile.mkdtemp(), "kw.xlsx")
    wb.save(path)
    return path


class WorkbookTest(unittest.TestCase):
    def test_every_row_and_the_search_console_columns(self):
        rows = [["Keyword", "Status", "Cluster", "Position now", "Impressions now", "Clicks now", "Priority"]]
        rows += [["tea kettle %d litre" % i, "lost", "kettles", 8.5, 100 + i, 3, 2] for i in range(1, 901)]
        path = _workbook(rows, extra_sheet=[["Places gained", 12], ["Things to do", "review"]])
        out = kw_extract({"docs": [{"filename": "kw.xlsx", "path": path, "text": ""}], "seeds": [], "brand_terms": []})
        kws = out["keywords"]
        self.assertEqual(len(kws), 900)                       # not cut at 400 rows
        self.assertFalse(any("places gained" in k["keyword"] or "things to do" in k["keyword"] for k in kws))
        k = kws[0]
        self.assertEqual((k["impressions"], k["position"], k["status"], k["cluster"]), (101, 8.5, "lost", "kettles"))


class PlanTest(unittest.TestCase):
    def setUp(self):
        base = [("steel kettle", 900), ("steel kettle price", 300), ("best steel kettle", 250), ("steel kettle for induction", 120),
                ("glass teapot", 800), ("glass teapot with infuser", 200), ("glass teapot care", 90), ("how to clean a glass teapot", 60),
                ("cast iron pan", 700), ("cast iron pan seasoning", 260), ("how to season a cast iron pan", 150), ("cast iron pan rust", 80),
                ("garden hose", 600), ("garden hose reel", 200), ("kitchen sink", 500), ("bath towel", 400)]
        self.kws = [{"keyword": k, "impressions": v} for k, v in base] + [{"keyword": "brewley kettle", "impressions": 40}, {"keyword": "brewly kettle", "impressions": 70}] \
            + [{"keyword": "brewly %s" % w, "impressions": 5} for w in ("store", "shop", "warranty", "offers")]
        self.items = [{"idx": 1, "topic": "Choosing a steel kettle", "angle": "", "reader_question": "Which steel kettle should I buy?"},
                      {"idx": 2, "topic": "Looking after a glass teapot", "angle": "", "reader_question": "How do I clean a glass teapot?"},
                      {"idx": 3, "topic": "Seasoning a cast iron pan", "angle": "", "reader_question": "How do I season a cast iron pan?"}]

    def test_each_output_gets_its_own_subject(self):
        p = kw_plan({"keywords": self.kws, "word_count": 1200, "outputs_count": 3, "kind": "blog", "brand_terms": ["Brewly"], "items": self.items, "focus": "kettle teapot cast iron pan kitchenware"})
        a = p["allocation"]
        self.assertEqual([x["primary"] for x in a][:2], ["steel kettle", "glass teapot"])
        self.assertIn("cast iron pan", a[2]["primary"])
        for x, word in zip(a, ("kettle", "teapot", "pan")):
            for k in x["secondary"] + x["long_tail"]:
                self.assertIn(word, k)
        used = [k for x in a for k in [x["primary"]] + x["secondary"] + x["long_tail"]]
        self.assertEqual(len(used), len(set(used)))           # no keyword serves two outputs
        self.assertIn("impressions", p["demand_unit"])
        self.assertTrue(any(c["typed"] == "brewley kettle" and c["written"] == "brewly kettle" for c in p["corrections"]))

    def test_a_given_target_is_kept(self):
        items = [dict(self.items[0], target_keyword="best steel kettle")] + self.items[1:]
        p = kw_plan({"keywords": self.kws, "word_count": 1200, "outputs_count": 3, "kind": "blog", "brand_terms": ["Brewly"], "items": items})
        self.assertEqual(p["allocation"][0]["primary"], "best steel kettle")


class VoiceScaleTest(unittest.TestCase):
    def test_the_brands_own_typical_page_scores_85(self):
        ref = {"_own": {"median": 0.25, "p75": 0.31, "n": 20}}
        self.assertEqual(round(voice_score(0.25, ref)), 85)
        self.assertEqual(round(voice_score(0.31, ref)), 80)
        self.assertEqual(round(voice_score(0.10, ref)), 100)
        self.assertLess(voice_score(0.5, ref), 50)

    def test_voice_check_without_a_reference(self):
        self.assertEqual(voice_check({"text": "Some text."})["score"], None)


if __name__ == "__main__":
    unittest.main()
