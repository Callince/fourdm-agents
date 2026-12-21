"""Slice E — QA gate, charts and the three files.   cd python && ../.venv/bin/python -m unittest tests.test_e_report"""
import copy, os, shutil, tempfile, unittest

from bmm import qa, charts
from bmm import reportpptx as rp
from tests.e_fixture import payload

TONE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "tone.md")


class Numbers(unittest.TestCase):
    def setUp(self):
        self.p = payload()
        self.d = qa.Displays([c["display"] for c in self.p["cells"]], self.p["allow"])

    def test_clean_narratives_pass(self):
        r = qa.run_checks(self.p, TONE)
        self.assertEqual(r["mismatches"], [])
        self.assertTrue(r["passed"])
        self.assertEqual(r["modelled_unlabelled"], [])
        self.assertEqual(r["unsourced"], [])
        self.assertEqual(r["tone"], [])
        self.assertGreater(r["numbers_checked"], 10)

    def test_catches_a_planted_wrong_number(self):
        p = copy.deepcopy(self.p)
        p["narratives"][0]["text"] = p["narratives"][0]["text"].replace("₹642", "₹624")
        r = qa.run_checks(p, TONE)
        self.assertFalse(r["passed"])
        self.assertEqual([m["figure"] for m in r["mismatches"]], ["₹624"])
        self.assertIn("₹624 each", r["mismatches"][0]["sentence"])
        self.assertEqual(r["mismatches"][0]["where"], "summary")

    def test_same_rules_as_the_typescript_guard(self):
        f = lambda t: [x["figure"] for x in qa.number_check(t, self.d)]
        self.assertEqual(f("From 2026-05-01 to 31 October 2026; in May 2026; since 2025; S5 and GA4; 3 campaigns; hold for 7 days; a 30-day window; 1. first"), [])
        self.assertEqual(f("%s and VM_Display_RTG_30d_IN ran." % self.p["allow"][0]), [])
        self.assertEqual(f("CTR fell 33% over 47 ad sets at ₹1,2400 and 4.1x; stale after 90 days."), ["33%", "47", "₹1,2400", "4.1x", "90 days"])
        self.assertEqual(f("Spend was Rs 58,40,000 and leads 9,096; up +32%; ₹18,00,000–₹26,00,000 modelled."), [])
        self.assertEqual(f("| A | ₹99 |"), ["₹99"])
        self.assertEqual([x["figure"] for x in qa.number_check("| A | ₹99 |\nprose 77", self.d, skip_tables=True)], ["77"])

    def test_modelled_label_and_band(self):
        p = copy.deepcopy(self.p)
        p["narratives"][2]["text"] = "Ather Energy's Meta spend was ₹18,00,000–₹26,00,000 for the window."
        p["narratives"][3]["text"] = "The plan puts ₹33,00,000 to work and is modelled to return 5,420 leads."
        p["narratives"][3]["cells_used"] = ["S9.next.budget", "S9.target.results"]
        r = qa.run_checks(p, TONE)
        issues = [u["issue"] for u in r["modelled_unlabelled"]]
        self.assertTrue(any("not called modelled" in i for i in issues))
        self.assertTrue(any("without its range" in i for i in issues))
        self.assertTrue(r["passed"])            # a labelling flag does not block; a number mismatch does

    def test_unsourced_claims(self):
        p = copy.deepcopy(self.p)
        p["external_claims"] += [{"where": "s5", "claim": "A rival cut prices", "url": "", "pulled": "2026-11-01"}, {"where": "s5", "claim": "A rival ran TV", "url": "https://x.example", "pulled": None}]
        r = qa.run_checks(p, TONE)
        self.assertEqual([u["missing"] for u in r["unsourced"]], ["source", "date pulled"])

    def test_tone_lint(self):
        rules = qa.load_tone(TONE)
        self.assertGreater(len(rules["banned"]), 40)
        t = qa.tone_lint("This is a game-changer! We will leverage it to optimize spend.", rules)
        self.assertTrue(any("exclamation" in x for x in t))
        self.assertTrue(any("game-changer" in x for x in t))
        self.assertTrue(any("leverage" in x for x in t))
        self.assertTrue(any("optimise" in x for x in t))
        self.assertTrue(any("sentence of" in x for x in qa.tone_lint(" ".join(["word"] * 40) + ".", rules)))
        self.assertEqual(qa.tone_lint("The account spent its budget on three campaigns. Stop one of them.", rules), [])
        self.assertEqual(qa.tone_lint("Ads were read from the Google Ads Transparency Center.", rules), [])            # a proper name keeps its spelling
        self.assertTrue(qa.tone_lint("The center of the plan is search.", rules))


class Charts(unittest.TestCase):
    def test_render_and_checks(self):
        d = tempfile.mkdtemp()
        try:
            res = {r["name"]: r for r in charts.render_all(payload()["charts"], d)}
            for k in ("scores", "split", "funnel"):
                self.assertTrue(res[k]["ok"], res[k])
                self.assertGreater(os.path.getsize(res[k]["path"]), 5000)
            self.assertFalse(res["empty"]["ok"])
            self.assertIn("empty series", res["empty"]["issue"])
            self.assertIsNone(res["empty"]["path"])
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_clipped_label_is_detected(self):
        plt = charts._plt()
        fig, ax = plt.subplots(figsize=(3, 2))
        ax.text(1.4, 0.5, "this label runs far past the right edge of the canvas", transform=ax.transAxes)
        self.assertTrue(charts.clipped(fig))
        plt.close(fig)
        fig, ax = plt.subplots(figsize=(4, 3), constrained_layout=True)
        ax.plot([1, 2, 3])
        self.assertEqual(charts.clipped(fig), [])
        plt.close(fig)


class Files(unittest.TestCase):
    def setUp(self):
        self.out = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.out, ignore_errors=True)

    def test_builds_three_openable_files(self):
        r = qa.cmd_run({"payload": payload(), "out_dir": self.out, "kinds": ["docx", "pptx", "xlsx"], "tone_path": TONE, "names": {"docx": "a.docx", "pptx": "a.pptx", "xlsx": "a.xlsx"}})
        self.assertFalse(r["blocked"], r["qa"]["mismatches"])
        self.assertEqual(sorted(f["kind"] for f in r["files"]), ["docx", "pptx", "xlsx"])
        from docx import Document
        from pptx import Presentation
        from pptx.util import Pt
        from openpyxl import load_workbook
        doc = Document(os.path.join(self.out, "a.docx"))
        heads = [p.text for p in doc.paragraphs if p.style.name == "Heading 1"]
        self.assertEqual(heads[0], "At a glance")
        self.assertEqual([h[:2] for h in heads[1:9]], ["%d." % i for i in range(1, 9)])       # the brief's questions, in order
        self.assertEqual(heads[-2:], ["Sources", "Overridden gates and stale rules"])
        self.assertGreaterEqual(len(doc.inline_shapes), 8)
        self.assertGreaterEqual(len(doc.tables), 10)
        prs = Presentation(os.path.join(self.out, "a.pptx"))
        self.assertGreaterEqual(len(prs.slides), 10)
        self.assertLessEqual(len(prs.slides), 16)
        emu_w, emu_h = prs.slide_width, prs.slide_height
        for sl in prs.slides:
            for sh in sl.shapes:
                self.assertGreaterEqual(sh.left, 0)
                self.assertLessEqual(sh.left + sh.width, emu_w + 1)
                self.assertLessEqual(sh.top + sh.height, emu_h + 1, "shape %s runs off slide" % sh.name)
                if sh.has_text_frame and sh.name in ("title", "body"):
                    for par in sh.text_frame.paragraphs:
                        for run in par.runs:
                            self.assertGreaterEqual(run.font.size, Pt(13))                      # never below a readable size
        self.assertTrue(all(x["ok"] for x in r["qa"]["layout"]), r["qa"]["layout"])
        self.assertTrue(any("(continued)" in (sh.text_frame.text if sh.has_text_frame else "") for sl in prs.slides for sh in sl.shapes))   # the long table was split, not shrunk
        wb = load_workbook(os.path.join(self.out, "a.xlsx"))
        self.assertEqual(wb.sheetnames, ["Campaigns", "Numbers register"])
        ws = wb["Campaigns"]
        self.assertEqual(ws["B5"].value, 910000)
        self.assertTrue(str(ws["A7"].value).startswith("'="))                                # no formula injection from a campaign name
        self.assertEqual(wb["Numbers register"].max_row, 4 + len(payload()["cells"]))
        self.assertEqual(r["qa"]["files_read_back"], 3)

    def test_export_is_blocked_on_a_wrong_number(self):
        p = payload()
        p["narratives"][1]["text"] = p["narratives"][1]["text"].replace("32%", "23%")
        r = qa.cmd_run({"payload": p, "out_dir": self.out, "kinds": ["docx", "pptx", "xlsx"], "tone_path": TONE})
        self.assertTrue(r["blocked"])
        self.assertEqual(r["files"], [])
        self.assertEqual(os.listdir(self.out), [])
        self.assertEqual(r["qa"]["mismatches"][0]["figure"], "23%")

    def test_a_wrong_number_inside_a_built_file_is_caught_on_read_back(self):
        p = payload()
        p["sections"][0]["blocks"][0]["text"] = "This paragraph carries ₹7,77,777 that no cell holds."      # not in `narratives`, so only the read-back can see it
        r = qa.cmd_run({"payload": p, "out_dir": self.out, "kinds": ["docx"], "tone_path": TONE})
        self.assertTrue(r["blocked"])
        self.assertEqual(os.listdir(self.out), [])
        self.assertEqual(r["qa"]["mismatches"][0]["figure"], "₹7,77,777")

    def test_text_fit(self):
        size, lines, ok = rp.fit("A short title", 12.0, 1.25, 30, 22, bold=True, step=2)
        self.assertEqual((size, ok), (30, True))
        size, lines, ok = rp.fit("word " * 80, 12.0, 1.25, 30, 22, bold=True, step=2)
        self.assertEqual((size, ok), (22, False))                                              # stops at the floor and reports it
        pages = rp.paginate_bullets(["A fairly long bullet point that takes more than one line on a slide of this width."] * 30, 12.0, 4.0)
        self.assertGreater(len(pages), 1)
        self.assertTrue(all(sz >= rp.MIN_BODY for sz, _ in pages))


if __name__ == "__main__":
    unittest.main()
