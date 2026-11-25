"""S5 lead classification — unit tests (no network).

    cd python && ../.venv/bin/python -m unittest discover -s tests -p "test_s5*.py" -v
"""
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

ROWS = [
    ["Lead ID", "Name", "Email", "Phone", "Source", "City", "Created", "Status"],
    ["L-1", "Asha Rao", "asha.rao@gmail.com", "+91 9812345678", "Google Search", "Pune", "03/11/2025", "Converted"],
    ["L-2", "Vikram Shah", "vikram@tcs.example", "9822211133", "Meta Lead Form", "Mumbai", "14/11/2025", "Not Interested"],
    ["L-3", "Neha Iyer", "neha.iyer@yahoo.com", "9000011122", "Referral", "Chennai", "21/11/2025", "Qualified"],
    ["L-4", "Imran Khan", "imran@outlook.com", "9765432101", "Instagram", "Delhi", "25/11/2025", "Junk"],
    ["L-5", "Divya Nair", "divya.nair@gmail.com", "9345678123", "Google Search", "Kochi", "02/12/2025", "New"],
    ["L-6", "Rahul Verma", "rahul.v@gmail.com", "9456781234", "Affiliate", "Indore", "09/12/2025", "Lost"],
]


def make_pdf(path, lines):
    """A minimal one-page, text-only PDF (Courier, one text line per row) — no extra library needed."""
    def esc(s):
        return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    content = "BT /F1 8 Tf 30 800 Td 11 TL\n" + "\n".join("(%s) Tj T*" % esc(l) for l in lines) + "\nET"
    objs = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 900 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        "<< /Length %d >>\nstream\n%s\nendstream" % (len(content.encode("latin-1")), content),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
    ]
    out = b"%PDF-1.4\n"
    offsets = []
    for i, o in enumerate(objs):
        offsets.append(len(out))
        out += ("%d 0 obj\n%s\nendobj\n" % (i + 1, o)).encode("latin-1")
    xref = len(out)
    out += ("xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)).encode()
    for off in offsets:
        out += ("%010d 00000 n \n" % off).encode()
    out += ("trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)).encode()
    with open(path, "wb") as f:
        f.write(out)


class IngestTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix="s5-ingest-")

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.dir, ignore_errors=True)

    def _check(self, prof, rows=6, pdf=False):
        self.assertEqual(prof["rows"], rows)
        names = [c["name"] for c in prof["columns"]]
        self.assertEqual(names, ["lead_id", "name", "email", "phone", "source", "city", "created", "status"])
        types = {c["name"]: (c["type"], c["pii"]) for c in prof["columns"]}
        self.assertEqual(types["email"], ("pii", "email"))
        self.assertEqual(types["phone"], ("pii", "phone"))
        self.assertEqual(types["name"], ("pii", "name"))
        self.assertEqual(types["created"][0], "datetime")
        blob = json.dumps(prof["columns"])
        self.assertNotIn("asha.rao@gmail.com", blob)          # personal values are masked in the profile
        self.assertNotIn("9812345678", blob)
        self.assertNotIn("Asha Rao", blob)
        t = prof["targets"][0]
        self.assertEqual(t["column"], "status")
        self.assertTrue(t["candidate"])
        self.assertEqual(sorted(t["positive"]), ["Converted", "Qualified"])
        self.assertEqual(t["open"], ["New"])
        self.assertEqual(sorted(t["negative"]), ["Junk", "Lost", "Not Interested"])
        self.assertEqual(prof["date_range"]["column"], "created")
        self.assertEqual(prof["date_range"]["from"], "2025-11-03")   # day-first, not March
        self.assertEqual(prof["date_range"]["to"], "2025-12-09")

    def _ingest(self, path):
        from pcm.leads.ingest import ingest
        out = os.path.join(self.dir, os.path.basename(path) + ".csv")
        prof = ingest({"path": path, "out_csv": out})
        self.assertTrue(os.path.exists(out))
        return prof

    def test_xlsx_picks_sheet_and_header_row(self):
        import openpyxl
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "Notes"
        ws.append(["This workbook holds the lead register"])
        ws2 = wb.create_sheet("Leads")
        ws2.append(["Lead register export"])
        ws2.append([])
        for r in ROWS:
            ws2.append(r)
        p = os.path.join(self.dir, "leads.xlsx")
        wb.save(p)
        prof = self._ingest(p)
        self._check(prof)
        self.assertIn("Leads", prof["source"]["used"])
        self.assertEqual(prof["source"]["header_row"], 3)

    def test_csv_semicolon(self):
        p = os.path.join(self.dir, "leads.csv")
        with open(p, "w", encoding="utf-8-sig") as f:
            f.write("\n".join(";".join(r) for r in ROWS))
        self._check(self._ingest(p))

    def test_docx_table_continued(self):
        import docx
        d = docx.Document()
        d.add_paragraph("Quarterly lead report")
        for chunk in (ROWS[:4], [ROWS[0]] + ROWS[4:]):           # same header, two tables
            t = d.add_table(rows=len(chunk), cols=len(ROWS[0]))
            for i, r in enumerate(chunk):
                for j, v in enumerate(r):
                    t.cell(i, j).text = v
            d.add_paragraph("")
        p = os.path.join(self.dir, "leads.docx")
        d.save(p)
        self._check(self._ingest(p))

    def test_docx_without_table_says_so(self):
        import docx
        from pcm.leads.ingest import ingest
        d = docx.Document()
        d.add_paragraph("We had many leads this year.")
        p = os.path.join(self.dir, "prose.docx")
        d.save(p)
        with self.assertRaises(ValueError) as cm:
            ingest({"path": p})
        self.assertIn("No table found", str(cm.exception))

    def test_pptx_tables_across_slides(self):
        from pptx import Presentation
        from pptx.util import Inches
        prs = Presentation()
        for chunk in (ROWS[:4], [ROWS[0]] + ROWS[4:]):
            s = prs.slides.add_slide(prs.slide_layouts[5])
            tb = s.shapes.add_table(len(chunk), len(ROWS[0]), Inches(0.3), Inches(1.2), Inches(9), Inches(3)).table
            for i, r in enumerate(chunk):
                for j, v in enumerate(r):
                    tb.cell(i, j).text = v
        p = os.path.join(self.dir, "leads.pptx")
        prs.save(p)
        self._check(self._ingest(p))

    def test_pdf_table_best_effort(self):
        widths = [8, 14, 24, 17, 17, 10, 13, 16]
        lines = ["Lead register — exported 10 Dec 2025"] + ["".join(v.ljust(w + 2) for v, w in zip(r, widths)).rstrip() for r in ROWS] + ["Page 1 of 1"]
        p = os.path.join(self.dir, "leads.pdf")
        make_pdf(p, [l.replace("—", "-") for l in lines])
        prof = self._ingest(p)
        self._check(prof)
        self.assertEqual(prof["source"]["kind"], "pdf")
        self.assertTrue(any("best effort" in w for w in prof["warnings"]))
        self.assertEqual(prof["source"]["lines_skipped"], 2)      # title + page footer are reported, not hidden

    def test_pdf_without_table_says_so(self):
        from pcm.leads.ingest import ingest
        p = os.path.join(self.dir, "prose.pdf")
        make_pdf(p, ["Dear team,", "Lead volumes were strong in November.", "Regards"])
        with self.assertRaises(ValueError) as cm:
            ingest({"path": p})
        self.assertIn("No extractable table", str(cm.exception))

    def test_unsupported_and_old_xls(self):
        from pcm.leads.ingest import ingest
        p = os.path.join(self.dir, "x.json")
        open(p, "w").write("{}")
        with self.assertRaises(ValueError):
            ingest({"path": p})
        try:
            import xlrd  # noqa: F401
        except Exception:
            q = os.path.join(self.dir, "old.xls")
            open(q, "wb").write(b"\xd0\xcf\x11\xe0")
            with self.assertRaises(ValueError) as cm:
                ingest({"path": q})
            self.assertIn(".xlsx", str(cm.exception))


def synth(n=700, seed=7):
    """History with a known outcome + the traps: ids, names, a planted proxy and an after-the-fact column."""
    import numpy as np
    import pandas as pd
    from pcm.leads.demo import generate
    df = generate(n, seed, pd.Timestamp("2025-01-01"), pd.Timestamp("2025-12-31"))
    df = df.drop_duplicates().reset_index(drop=True)
    rng = np.random.default_rng(seed)
    pos = df["Status"].isin(["Qualified", "Converted"]).to_numpy()
    # neutral name, 99% identical to the outcome → only the single-feature power test can catch it
    df["CRM Flag"] = np.where(pos ^ (rng.random(len(df)) < 0.01), "A", "B")
    # neutral name, filled only for positives → only the fill-pattern test can catch it
    df["Agent Code"] = np.where(pos, rng.choice(["K12", "M07", "P33", "R90"], size=len(df)), None)
    return df


class TrainTests(unittest.TestCase):
    OPTS = {"n_estimators": 40, "search_iter": 2, "cv_folds": 3, "importance_repeats": 2, "seed": 3}

    @classmethod
    def setUpClass(cls):
        from pcm.leads.ingest import ingest
        from pcm.leads.train import train
        cls.dir = tempfile.mkdtemp(prefix="s5-train-")
        df = synth()
        cls.raw = os.path.join(cls.dir, "history.csv")
        df.to_csv(cls.raw, index=False)
        cls.csv = os.path.join(cls.dir, "clean.csv")
        cls.profile = ingest({"path": cls.raw, "out_csv": cls.csv})
        cls.args = dict(cls.OPTS, csv=cls.csv, target="status", positive_values=["Qualified", "Converted"])
        cls.res = train(dict(cls.args, model_dir=os.path.join(cls.dir, "m1")))

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.dir, ignore_errors=True)

    def _rep(self, res, col):
        return [r for r in res["features"]["report"] if r["column"] == col][0]

    def test_leakage_guard_catches_planted_columns(self):
        r = self._rep(self.res, "crm_flag")
        self.assertEqual((r["action"], r["rule"]), ("dropped", "near_perfect_proxy"))
        self.assertGreater(r["evidence"]["single_auc"], 0.97)
        r = self._rep(self.res, "agent_code")
        self.assertEqual((r["action"], r["rule"]), ("dropped", "filled_after_outcome"))
        for col, rule in (("lead_id", "identifier"), ("name", "personal_name"), ("closed_date", "post_outcome_name"), ("deal_value", "post_outcome_name"),
                          ("disqualification_reason", "post_outcome_name"), ("sales_notes", "post_outcome_name")):
            r = self._rep(self.res, col)
            self.assertEqual((r["action"], r["rule"]), ("dropped", rule), col)
            self.assertTrue(r["reason"])
        used = set(self.res["features"]["used"])
        self.assertFalse(used & {"crm_flag", "agent_code", "lead_id", "name", "closed_date", "deal_value", "disqualification_reason", "sales_notes", "status"})
        self.assertIn("source", used)
        self.assertIn("calls_connected", used)

    def test_honest_metrics_shape(self):
        m = self.res["metrics"]
        c = m["confusion"]
        n = c["tn"] + c["fp"] + c["fn"] + c["tp"]
        self.assertEqual(n, self.res["split"]["test_rows"])
        self.assertAlmostEqual(m["accuracy"], (c["tn"] + c["tp"]) / float(n), places=9)
        self.assertLessEqual(m["ci"]["low"], m["accuracy"])
        self.assertGreaterEqual(m["ci"]["high"], m["accuracy"])
        self.assertTrue(0.5 <= m["baseline"]["accuracy"] < 0.8)
        self.assertAlmostEqual(m["lift_over_baseline"], m["accuracy"] - m["baseline"]["accuracy"], places=9)
        for k in ("balanced_accuracy", "precision", "recall", "f1", "roc_auc", "pr_auc"):
            self.assertIsNotNone(m[k], k)
        self.assertEqual(m["support"]["total"], n)
        self.assertEqual(self.res["split"]["method"], "time")
        self.assertLess(self.res["split"]["train_range"]["to"], self.res["split"]["test_range"]["to"])
        names = {c["name"] for c in self.res["candidates"]}
        self.assertEqual(names, {"logistic_regression", "random_forest", "extra_trees", "hist_gradient_boosting", "soft_voting_ensemble"})
        self.assertEqual(sum(1 for c in self.res["candidates"] if c["selected"]), 1)
        self.assertGreaterEqual(len(self.res["learning_curve"]["points"]), 3)
        # the synthetic data is noisy by construction: the pipeline must not claim the 98% target
        self.assertEqual(self.res["status"], "below_target")
        self.assertFalse(self.res["verdict"]["met"])
        self.assertTrue(any(d["factor"] == "weak_features" for d in self.res["diagnosis"]))
        side = json.load(open(self.res["sidecar_path"]))
        for k in ("columns", "dtypes", "threshold", "versions"):
            self.assertIn(k, side)
        self.assertIn("scikit_learn", side["versions"])

    def test_status_ready_only_when_holdout_meets_target(self):
        from pcm.leads.train import train
        acc = self.res["metrics"]["accuracy"]
        low = train(dict(self.args, model_dir=os.path.join(self.dir, "m-low"), target_accuracy=round(acc - 0.05, 3)))
        self.assertEqual(low["status"], "ready")                 # same data, an achievable target → ready
        self.assertAlmostEqual(low["metrics"]["accuracy"], acc, places=9)

    def test_force_keep_overrides_the_guard_and_inflates_accuracy(self):
        from pcm.leads.train import train
        forced = train(dict(self.args, model_dir=os.path.join(self.dir, "m-forced"), force_keep=["crm_flag"]))
        r = self._rep(forced, "crm_flag")
        self.assertEqual(r["action"], "forced")
        self.assertIn("crm_flag", forced["features"]["used"])
        # this is exactly the fake accuracy the guard exists to prevent
        self.assertGreater(forced["metrics"]["accuracy"], self.res["metrics"]["accuracy"] + 0.1)

    def test_holdout_is_never_used_for_selection(self):
        """Corrupt the held-out labels: every choice made before the final evaluation must come out identical."""
        import pcm.leads.train as T
        orig_split, orig_sel, orig_eval = T.split_train_test, T.select_and_fit, T.evaluate_holdout
        seen = {"select_rows": [], "eval_calls": 0, "order": []}

        def split_flipped(*a, **k):
            Xtr, ytr, Xte, yte, info = orig_split(*a, **k)
            seen["n_train"], seen["n_test"] = len(ytr), len(yte)
            return Xtr, ytr, Xte, 1 - yte, info                   # every held-out label inverted

        def sel(F, y, **k):
            seen["select_rows"].append(len(y))
            seen["order"].append("select")
            return orig_sel(F, y, **k)

        def ev(*a, **k):
            seen["eval_calls"] += 1
            seen["order"].append("evaluate")
            return orig_eval(*a, **k)

        T.split_train_test, T.select_and_fit, T.evaluate_holdout = split_flipped, sel, ev
        try:
            flipped = T.train(dict(self.args, model_dir=os.path.join(self.dir, "m-flip")))
        finally:
            T.split_train_test, T.select_and_fit, T.evaluate_holdout = orig_split, orig_sel, orig_eval
        self.assertEqual(seen["select_rows"], [seen["n_train"]])   # selection saw the training rows only
        self.assertEqual(seen["eval_calls"], 1)                    # the held-out set was scored once
        self.assertEqual(seen["order"], ["select", "evaluate"])    # … and only after everything was chosen
        a, b = self.res, flipped
        self.assertEqual(a["algo"], b["algo"])
        self.assertEqual(a["metrics"]["threshold"], b["metrics"]["threshold"])
        self.assertEqual(a["candidates"] and [(c["label"], c["params"], round(c["cv_accuracy"], 9)) for c in a["candidates"]],
                         [(c["label"], c["params"], round(c["cv_accuracy"], 9)) for c in b["candidates"]])
        self.assertEqual([(r["column"], r["action"], r["rule"]) for r in a["features"]["report"]], [(r["column"], r["action"], r["rule"]) for r in b["features"]["report"]])
        self.assertEqual(a["learning_curve"]["points"], b["learning_curve"]["points"])
        # only the reported held-out numbers change — and they collapse, as they must with inverted labels
        self.assertAlmostEqual(a["metrics"]["accuracy"] + b["metrics"]["accuracy"], 1.0, places=9)

    def test_random_outcomes_do_not_produce_accuracy(self):
        """No signal in → no accuracy out: with shuffled outcomes the model must sit at the baseline."""
        import numpy as np
        import pandas as pd
        from pcm.leads.train import train
        df = pd.read_csv(self.csv, dtype=str, keep_default_na=False)
        df = df.drop(columns=["crm_flag", "agent_code", "closed_date", "deal_value", "disqualification_reason", "sales_notes"])
        rng = np.random.default_rng(11)
        df["status"] = rng.permutation(df["status"].to_numpy())
        p = os.path.join(self.dir, "shuffled.csv")
        df.to_csv(p, index=False)
        res = train(dict(self.args, csv=p, model_dir=os.path.join(self.dir, "m-rand")))
        self.assertEqual(res["status"], "below_target")
        self.assertLess(abs(res["metrics"]["accuracy"] - res["metrics"]["baseline"]["accuracy"]), 0.12)
        self.assertLess(res["metrics"]["roc_auc"], 0.65)

    def test_minimum_data_guards(self):
        import pandas as pd
        from pcm.leads.train import train
        df = pd.read_csv(self.csv, dtype=str, keep_default_na=False).head(60)
        p = os.path.join(self.dir, "tiny.csv")
        df.to_csv(p, index=False)
        with self.assertRaises(ValueError) as cm:
            train(dict(self.args, csv=p, model_dir=os.path.join(self.dir, "m-tiny")))
        self.assertIn("Too little data", str(cm.exception))
        with self.assertRaises(ValueError) as cm:
            train(dict(self.args, positive_values=["Nope"], model_dir=os.path.join(self.dir, "m-none")))
        self.assertIn("nothing to tell apart", str(cm.exception))

    def test_open_outcomes_are_excluded_and_reported(self):
        t = self.res["target"]
        ex = {v["value"] for v in t["excluded_values"]}
        self.assertTrue(ex & {"New", "Contacted", "Follow-up"})
        self.assertEqual(t["n_positive"] + t["n_negative"] + t["n_excluded"], t["n_total"])
        self.assertEqual(t["n_positive"] + t["n_negative"], self.res["data"]["rows_labelled"])

    def test_scoring_tolerates_unseen_categories_and_missing_columns(self):
        from pcm.leads.score import score
        rows = [
            {"Source": "TikTok Spark Ads", "City": "Reykjavik", "Purchase Timeline": "Immediately", "Calls Connected": 3, "Calls Attempted": 3,
             "Test Ride Requested": "Yes", "Email": "ceo@bigco.example", "Phone": "+91 9812345670", "Created At": "2026-02-01 11:00", "Brand New Column": "x"},
            {"Source": "Affiliate", "Purchase Timeline": "Just exploring", "Calls Connected": 0, "Calls Attempted": 4, "Phone": "12345", "Created At": "not a date"},
            {"Source": None},
        ]
        out = score({"model_path": self.res["model_path"], "rows": rows})
        self.assertEqual(len(out["rows"]), 3)
        for r in out["rows"]:
            self.assertTrue(0.0 <= r["probability"] <= 1.0)
            self.assertIn(r["label"], ("Qualified", "Not qualified"))
            self.assertIn(r["band"], ("Hot", "Warm", "Cold"))
        self.assertGreater(out["rows"][0]["probability"], out["rows"][1]["probability"])
        self.assertIn("source", out["unseen"])
        self.assertIn("tiktok spark ads", out["unseen"]["source"]["examples"])
        self.assertIn("budget_band", out["missing_columns"])
        self.assertIn("brand_new_column", out["extra_columns"])
        self.assertTrue(out["rows"][0]["reasons"])
        self.assertIn("occlusion", out["reason_method"])
        self.assertEqual(out["summary"]["rows"], 3)
        with self.assertRaises(ValueError):
            score({"model_path": self.res["model_path"], "rows": [{"unrelated": 1}]})

    def test_scoring_a_file(self):
        import pandas as pd
        from pcm.leads.demo import generate
        from pcm.leads.score import score
        nf = generate(40, 99, pd.Timestamp("2026-01-05"), pd.Timestamp("2026-01-12"), with_outcome=False)
        p = os.path.join(self.dir, "new.csv")
        nf.to_csv(p, index=False)
        out = score({"model_path": self.res["model_path"], "path": p})
        self.assertEqual(out["summary"]["rows"], 40)
        self.assertEqual(out["summary"]["qualified"], sum(1 for r in out["rows"] if r["label"] == "Qualified"))
        self.assertEqual(sum(out["summary"]["bands"].values()), 40)


class DemoTests(unittest.TestCase):
    def test_demo_workbook_is_flagged_synthetic_and_ingestable(self):
        from pcm.leads.demo import demo
        from pcm.leads.ingest import ingest
        d = tempfile.mkdtemp(prefix="s5-demo-")
        try:
            res = demo({"out_xlsx": os.path.join(d, "demo.xlsx"), "rows": 400, "new_dir": os.path.join(d, "new"), "new_weeks": 2, "new_per_week": 15})
            self.assertTrue(res["synthetic"])
            self.assertEqual(len(res["new_batches"]), 2)
            prof = ingest({"path": res["xlsx"], "out_csv": os.path.join(d, "demo.csv")})
            self.assertEqual(prof["rows"], res["rows"])
            self.assertIn("Lead Register", prof["source"]["used"])
            self.assertEqual(prof["targets"][0]["column"], "status")
        finally:
            shutil.rmtree(d, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
