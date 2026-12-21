"""The brand measurement report: the three files on a small synthetic document.
   cd python && ../.venv/bin/python -m unittest tests.test_report_build      (no network, no database)"""
import hashlib, os, shutil, tempfile, unittest, zipfile

from bmm.report import COMMANDS, charts, model

HEADLINE = "Spend rose while the cost of a conversion fell, and search carried more of the load."


def fact(i, label, display, value=None, unit=None, group="Totals", basis="observed"):
    return {"id": i, "label": label, "display": display, "value": value, "unit": unit, "group": group, "basis": basis, "source": "test"}


def perf_facts():
    fs = []
    for k, label, unit, now, prev, dn, dp, ch in (
            ("spend", "Spend", "currency", 1240000, 1000000, u"₹12,40,000", u"₹10,00,000", "+24.0%"),
            ("clicks", "Clicks", "count", 48211, 40100, "48,211", "40,100", "+20.2%"),
            ("ctr", "CTR", "pct", 0.0131, 0.0122, "1.31%", "1.22%", "+7.4%")):
        fs += [fact("perf.%s" % k, "%s, this period" % label, dn, now, unit), fact("perf.%s.prev" % k, "%s, comparison period" % label, dp, prev, unit),
               fact("perf.%s.change" % k, "%s, change against the comparison period" % label, ch, 0.2, "pct")]
    for p, name, v, d in (("meta", "Meta", 700000, u"₹7,00,000"), ("google", "Google", 400000, u"₹4,00,000"), ("linkedin", "LinkedIn", 140000, u"₹1,40,000")):
        fs.append(fact("perf.spend.%s" % p, "Spend on %s, this period" % name, d, v, "currency", "Platforms"))
        fs.append(fact("perf.ctr.%s" % p, "CTR on %s" % name, "1.%d%%" % len(p), 0.01 + len(p) / 1000.0, "pct", "Platforms"))
    fs.append(fact("perf.reach", "Reach, this period (a floor: the largest single reported period)", "8,40,000", 840000, "count", basis="estimated"))
    fs.append(fact("perf.top", "Largest campaign by spend", "VOLT_Awareness_Q3", None))
    return fs


def document(out_dir, **over):
    finding = {"title": "Meta carries the spend", "body": u"Meta took ₹7,00,000 of the spend at a CTR of 1.4%.", "evidence": ["perf.spend.meta"], "kind": "win", "confidence": "high",
               "action": "Hold the Meta budget and test one new audience.", "horizon": "now"}
    doc = {
        "out_dir": out_dir, "basename": "Voltra-report", "brand": "Voltra Motors", "brief_name": "Festive launch", "currency": "INR", "is_demo": True, "generated": "2026-12-13",
        "period": {"from": "2026-06-01", "to": "2026-11-30"}, "compare": {"from": "2025-12-01", "to": "2026-05-31"},
        "overview": {"source": "rules", "headline": HEADLINE},
        "scorecard": [{"key": "perf", "part": 1, "title": "Campaigns & spend", "tiles": [
            {"label": "Spend", "now": u"₹12,40,000", "before": u"₹10,00,000", "change": "+24.0%", "tone": "flat", "now_value": 1240000, "before_value": 1000000, "change_value": 0.24},
            {"label": "Clicks", "now": "48,211", "before": "40,100", "change": "+20.2%", "tone": "good"},
            {"label": "Cost per conversion", "now": u"₹412", "before": u"₹455", "change": "-9.5%", "tone": "good"}]},
            {"key": "seo", "part": 3, "title": "SEO achievements", "tiles": [], "error": "search data missing"}],
        "sections": [
            {"key": "performance", "group": "perf", "part": 1, "title": "Campaigns & spend", "source": "rules", "headline": "Spend grew and efficiency held.",
             "findings": [finding], "facts": perf_facts(), "gaps": ["LinkedIn reported no reach for this period."]},
            {"key": "website", "group": "site", "part": 2, "title": "Website movement", "source": "rules", "headline": "", "findings": [], "facts": [], "gaps": []},
            {"key": "seo", "group": "seo", "part": 3, "title": "SEO achievements", "source": "rules", "headline": "", "findings": [], "facts": [], "gaps": [], "error": "search data missing"},
        ],
        "gaps": ["Segments & nurture could not be measured for this period: no GA4 user export."],
        "score_bands": [{"min": 80, "label": "Strong connect", "read": "Protect it."}, {"min": 0, "label": "Weak", "read": "Revisit the message."}],
    }
    doc.update(over)
    return doc


def sha(path):
    with open(path, "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()


def docx_text(path):
    from docx import Document
    d = Document(path)
    parts = [p.text for p in d.paragraphs]
    for t in d.tables:
        for row in t.rows:
            parts += [c.text for c in row.cells]
    return "\n".join(parts)


def pptx_text(prs):
    out = []
    for s in prs.slides:
        for sh in s.shapes:
            if sh.has_text_frame:
                out.append(sh.text_frame.text)
    return "\n".join(out)


class ReportBuild(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix="bmm-report-test-")
        cls.res = COMMANDS["report_build"](document(cls.dir))
        cls.paths = {f["format"]: f["path"] for f in cls.res["files"]}

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.dir, ignore_errors=True)

    def test_files_are_written(self):
        self.assertEqual(sorted(self.paths), ["docx", "pptx", "xlsx"])
        for f in self.res["files"]:
            self.assertTrue(os.path.exists(f["path"]))
            self.assertGreater(f["size"], 5000)
            self.assertEqual(f["size"], os.path.getsize(f["path"]))
        self.assertGreaterEqual(self.res["charts"], 2)

    def test_docx_content(self):
        text = docx_text(self.paths["docx"])
        for needle in ("Brand measurement report", "Voltra Motors", "Generated: 2026-12-13", HEADLINE, u"₹12,40,000", "+24.0%", "Rules read", "Part 1", "Part 2", "Part 3",
                       "Meta carries the spend", "Hold the Meta budget", "What could not be measured", "LinkedIn reported no reach", "no GA4 user export", "search data missing",
                       "Method note", "estimated", "Demo brand"):
            self.assertIn(needle, text, needle)
        with zipfile.ZipFile(self.paths["docx"]) as z:
            media = [n for n in z.namelist() if n.startswith("word/media/") and n.endswith(".png")]
            self.assertGreaterEqual(len(media), 2)
            self.assertEqual(z.read(media[0])[:8], b"\x89PNG\r\n\x1a\n")

    def test_pptx_content(self):
        from pptx import Presentation
        from pptx.enum.shapes import MSO_SHAPE_TYPE
        prs = Presentation(self.paths["pptx"])
        self.assertEqual(len(prs.slides), self.res["slides"])
        self.assertLessEqual(len(prs.slides), 18)
        text = pptx_text(prs)
        for needle in (HEADLINE, u"₹12,40,000", "Voltra Motors", "Meta carries the spend", "What could not be measured", "LinkedIn reported no reach", "search data missing", "Decisions for the team"):
            self.assertIn(needle, text, needle)
        pics = sum(1 for s in prs.slides for sh in s.shapes if sh.shape_type == MSO_SHAPE_TYPE.PICTURE)
        self.assertGreaterEqual(pics, 1)

    def test_seven_sections_give_twelve_to_eighteen_slides(self):
        from pptx import Presentation
        d = tempfile.mkdtemp(prefix="bmm-report-test-")
        try:
            secs = [dict(key="s%d" % i, group="g%d" % i, part=1 + i % 3, title="Section %d" % i, source="rules", headline="A headline.", findings=[], gaps=[],
                         facts=[dict(f, id=f["id"].replace("perf.", "s%d." % i)) for f in perf_facts()]) for i in range(7)]
            r = COMMANDS["report_build"](document(d, sections=secs, formats=["pptx"]))
            n = len(Presentation(r["files"][0]["path"]).slides)
            self.assertTrue(12 <= n <= 18, n)
            self.assertEqual(n, 18)
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_xlsx_content(self):
        from openpyxl import load_workbook
        wb = load_workbook(self.paths["xlsx"])
        for name in ("About", "Scorecard", "Campaigns & spend", "Website movement", "SEO achievements", "Findings", "Gaps"):
            self.assertIn(name, wb.sheetnames)
        ws = wb["Campaigns & spend"]
        rows = list(ws.iter_rows(values_only=True))
        self.assertEqual(rows[0][:5], ("Id", "Group", "Label", "Display", "Value (number)"))
        self.assertEqual(len(rows) - 1, len(perf_facts()))
        spend = [r for r in rows if r[0] == "perf.spend"][0]
        self.assertEqual(spend[3], u"₹12,40,000")
        self.assertEqual(spend[4], 1240000)
        self.assertEqual([r for r in rows if r[0] == "perf.reach"][0][6], "estimated")
        self.assertEqual(wb["Findings"].cell(2, 4).value, "Meta carries the spend")
        gaps = [r[1] for r in wb["Gaps"].iter_rows(min_row=2, values_only=True)]
        self.assertEqual(len(gaps), 3)
        self.assertTrue(any("LinkedIn" in g for g in gaps))
        self.assertEqual(wb["Scorecard"].cell(2, 4).value, u"₹12,40,000")
        self.assertEqual(wb["About"].cell(8, 2).value, HEADLINE)

    def test_council_read_is_labelled(self):
        d = tempfile.mkdtemp(prefix="bmm-report-test-")
        try:
            doc = document(d, formats=["docx", "pptx"], overview={"source": "council", "headline": "The council's headline.", "summary_md": "First point.\n\n- **Bold** bullet\n- Second bullet",
                           "decisions": ["Move budget to Meta."], "watchouts": ["Reach is a floor."], "read_at": "2026-12-10T08:00:00Z", "analysts": 4, "analysts_of": 5, "verification": {"checked": 6, "rejected": 1}})
            doc["sections"][0] = dict(doc["sections"][0], source="council", analysts=4, analysts_of=5, findings=[dict(doc["sections"][0]["findings"][0], agree=3, of=4)])
            r = COMMANDS["report_build"](doc)
            text = docx_text(r["files"][0]["path"])
            for needle in ("Insight council read of the whole picture on 2026-12-10, 4 of 5 analysts answered.", "The council's headline.", "Bold bullet", "Move budget to Meta.", "3 of 4 analysts agree", "6 checked, 1 removed"):
                self.assertIn(needle, text, needle)
            self.assertNotIn("**", text)
            from pptx import Presentation
            ptext = pptx_text(Presentation(r["files"][1]["path"]))
            self.assertIn("Move budget to Meta.", ptext)
            self.assertIn("3 of 4 analysts", ptext)
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_empty_document_does_not_crash(self):
        d = tempfile.mkdtemp(prefix="bmm-report-test-")
        try:
            r = COMMANDS["report_build"]({"out_dir": d, "brand": "Nobody", "generated": "2026-12-13", "period": {"from": "2026-01-01", "to": "2026-01-31"}, "compare": None,
                                          "sections": [{"key": "performance", "part": 1, "title": "Campaigns & spend", "facts": [], "findings": [], "gaps": []}]})
            self.assertEqual(len(r["files"]), 3)
            self.assertEqual(r["charts"], 0)
            self.assertIn("no comparison period", docx_text(r["files"][0]["path"]))
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_same_input_same_bytes(self):
        d = tempfile.mkdtemp(prefix="bmm-report-test-")
        try:
            r = COMMANDS["report_build"](document(d))
            for f in r["files"]:
                self.assertEqual(sha(f["path"]), sha(self.paths[f["format"]]), f["format"])
        finally:
            shutil.rmtree(d, ignore_errors=True)


class ReportModel(unittest.TestCase):
    def test_trios_and_families(self):
        fs = perf_facts()
        tri = model.trios(fs)
        self.assertEqual([r["label"] for r in tri], ["Spend", "Clicks", "CTR"])
        self.assertEqual(tri[0]["prev"]["display"], u"₹10,00,000")
        fams = model.families(fs)
        titles = sorted(f["title"] for f in fams)
        self.assertEqual(titles, [u"CTR on …", u"Spend on …"])
        spend = [f for f in fams if f["title"] == u"Spend on …"][0]
        self.assertEqual([r["label"] for r in spend["rows"]], ["Meta", "Google", "LinkedIn"])
        self.assertEqual(spend["rows"][0]["display"], u"₹7,00,000")
        # one thing measured three ways is not a family
        mixed = [fact("nar.price.share", "Price & value: share of spend", "40%", 0.4), fact("nar.price.ctr", "Price & value: CTR", "1.2%", 0.012), fact("nar.price.cvr", "Price & value: conversion rate", "2%", 0.02)]
        self.assertEqual(model.families(mixed), [])

    def test_indian_grouping(self):
        self.assertEqual(charts.indian(12345678), "1,23,45,678")
        self.assertEqual(charts.indian(999), "999")
        self.assertEqual(charts.axis_label(1240000, "currency", "INR"), u"₹12.4 L")
        self.assertEqual(charts.axis_label(45000, "currency", "INR"), u"₹45,000")
        self.assertEqual(charts.axis_label(25000000, "count", "INR"), "2.5 Cr")
        self.assertEqual(charts.axis_label(0.4, "pct", "INR"), "")

    def test_cut_keeps_figures_whole(self):
        self.assertEqual(model.cut("Short.", 50), "Short.")
        self.assertEqual(model.cut("First sentence is here. Second sentence is much longer than the limit allows.", 40), "First sentence is here.")


if __name__ == "__main__":
    unittest.main()
