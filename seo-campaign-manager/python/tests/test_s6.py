"""Plan + tracking slice — Python side. No network, no database.

    cd python && ../.venv/bin/python -m unittest tests.test_s6
"""
import csv, json, os, tempfile, unittest

from scm.audit import run as audit_run
from scm.forecast import run as forecast_run
from scm.planxlsx import build as xlsx_build
from scm.reports import build as report_build
from scm.reports.md import blocks, runs
from tests.test_s6_fixture import build as fixture

FX = {}


def fx(days):
    if days not in FX:
        FX[days] = fixture(days)
    return FX[days]


def csvs(d, tmp):
    g, a = {}, {}
    for r in d["gsc"]:
        x = g.setdefault(r["date"], [0.0, 0.0, 0.0])
        x[0] += r["clicks"]
        x[1] += r["impressions"]
        x[2] += r["clicks"] if "voltra" in r["query"] else 0.0
    for r in d["ga4"]:
        x = a.setdefault(r["date"], [0.0, 0.0, 0.0])
        x[0] += r["sessions"]
        x[1] += r["engaged_sessions"]
        x[2] += r["key_events"]
    gp, ap = os.path.join(tmp, "g.csv"), os.path.join(tmp, "a.csv")
    with open(gp, "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["date", "clicks", "impressions", "brand_clicks"])
        for k in sorted(g):
            w.writerow([k] + g[k])
    with open(ap, "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["date", "sessions", "engaged_sessions", "key_events"])
        for k in sorted(a):
            w.writerow([k] + a[k])
    return gp, ap


def actions(d):
    out = []
    for agent, r in d["agents"].items():
        for a in r["output"].get("actions") or []:
            out.append(dict(a, agent=agent))
    return out


def forecast(days):
    d = fx(days)
    tmp = tempfile.mkdtemp()
    gp, ap = csvs(d, tmp)
    o = d["agents"]["objective"]["output"]
    return forecast_run({"gsc_path": gp, "ga4_path": ap, "months": d["months"], "portfolio": d["agents"]["keywords"]["output"]["portfolio"], "kw_clicks": {}, "kpis": o["kpis"], "primary": o["primary"]["kpi"],
                         "brief_targets": {}, "actions": actions(d), "win_model": d["agents"]["keywords"]["output"]["model"]}), gp, ap


class Forecast(unittest.TestCase):
    def test_ready_with_16_months(self):
        out, gp, ap = forecast(480)
        f = out["models"]["forecast"]
        self.assertEqual(f["status"], "ready")
        m = f["metrics"]
        self.assertIsInstance(m["mape"], float)
        self.assertGreater(m["blocks"], 0)
        self.assertGreaterEqual(m["folds"], 1)
        self.assertIn("rolling-origin", m["validation"])
        self.assertFalse(os.path.exists(gp) or os.path.exists(ap), "the temp CSVs are removed after reading")
        self.assertEqual(len(out["monthly"]), 6)
        for r in out["monthly"]:
            self.assertLessEqual(r["low"], r["expected"])
            self.assertLessEqual(r["expected"], r["high"])
            self.assertGreaterEqual(r["expected"], r["baseline"])        # the campaign case never sits under the baseline
            self.assertLess(r["baseline_low"], r["baseline_high"])       # never a single promised number
        self.assertEqual(set(out["series"]), {"clicks", "non_brand_clicks", "impressions", "sessions", "engaged_sessions", "key_events"})
        self.assertEqual(out["models"]["win_probability"]["status"], "ready")
        print("\n  forecast: clicks hold-out MAPE %.1f%% (naive %.1f%%) on %d blocks, band ±%.1f%%" % (100 * m["mape"], 100 * (m["naive_mape"] or 0), m["blocks"], 100 * m["band_pct"]))

    def test_kpis_and_gap(self):
        out, _, _ = forecast(480)
        k = dict((x["kpi"], x) for x in out["kpis"])
        nb = k["Non-brand organic clicks"]
        self.assertEqual(nb["series"], "non_brand_clicks")
        self.assertEqual(nb["compare"], "period_total")
        self.assertAlmostEqual(nb["gap"], nb["target"] - nb["expected_total"], places=0)
        self.assertIn(nb["verdict"], ("on track", "within range", "short"))
        self.assertIsNone(k["Share of voice"]["expected_total"])        # not forecast → said so, not invented
        self.assertTrue(k["Share of voice"]["note"])
        g = out["gap_to_objective"]
        self.assertEqual(g["kpi"], "Non-brand organic clicks")
        if g["gap"] > 0:
            self.assertTrue(g["would_close"])

    def test_actions_ranked(self):
        d = fx(480)
        out, _, _ = forecast(480)
        ra = out["ranked_actions"]
        self.assertEqual(len(ra), len(actions(d)))
        self.assertEqual([r["rank"] for r in ra], list(range(1, len(ra) + 1)))
        self.assertEqual([r["priority"] for r in ra], sorted(r["priority"] for r in ra))
        for r in ra:
            self.assertGreater(r["effort_hours"], 0)
            if r["impact_per_hour"] is None:
                self.assertIsNone(r["score"])
                self.assertTrue(r["impact_basis"])
            else:
                self.assertTrue(0 < r["score"] <= 100)
        self.assertTrue(any("derived" in r["impact_basis"] for r in ra), "actions with portfolio keywords get a derived, labelled impact")

    def test_insufficient_history_is_said(self):
        out, _, _ = forecast(150)
        f = out["models"]["forecast"]
        self.assertEqual(f["status"], "insufficient_data")
        self.assertIsNone(f["metrics"]["mape"])
        self.assertIn("simple projection", f["method"])
        self.assertGreater(f["needed"]["days_short"], 0)
        self.assertIn("more are needed", f["needed"]["note"])
        self.assertTrue(out["monthly"] and all(r["low"] < r["high"] for r in out["monthly"]))

    def test_no_data(self):
        out = forecast_run({"gsc_path": None, "ga4_path": None, "months": ["2026-11", "2026-12"], "portfolio": [], "actions": []})
        self.assertEqual(out["monthly"], [])
        self.assertEqual(out["models"]["forecast"]["status"], "insufficient_data")
        self.assertTrue(any("Search Console" in g for g in out["gaps"]))


class Audit(unittest.TestCase):
    def setUp(self):
        d = fx(480)
        self.d = d
        self.payload = {"reports": [{"agent": k, "output": v["output"], "markdown": v["markdown"]} for k, v in d["agents"].items()], "required": {"technical": ["score", "areas", "issues"], "eeat": ["scorecard", "plan"], "serp": ["keywords", "nonexistent_key"]},
                        "tracked": [t["keyword"] for t in d["tracked"]], "tracked_rows": d["tracked"], "tracked_count": len(d["tracked"]), "work_items": [], "work_items_count": 0, "merged": [], "brief_numbers": [30, 60]}
        self.out = audit_run(dict(self.payload))
        self.by = dict((r["agent"], r) for r in self.out["reports"])

    def test_clean_reports_pass(self):
        for a in ("technical", "past", "competitors", "ai", "analyser", "keywords", "objective"):
            self.assertEqual(self.by[a]["verdict"], "passed", "%s: %s" % (a, self.by[a]["flagged"]))
        self.assertGreater(self.by["past"]["numbers_checked"], 10)

    def test_untraceable_number_and_missing_evidence_are_flagged(self):
        e = self.by["eeat"]
        self.assertEqual(e["verdict"], "flagged")
        kinds = [f["kind"] for f in e["flagged"]]
        self.assertIn("untraceable_number", kinds)
        self.assertIn("no_evidence", kinds)
        claims = " ".join(f["claim"] for f in e["flagged"])
        self.assertIn("4.73", claims)
        self.assertIn("1,284", claims)
        self.assertNotIn("“48”", claims)                                  # 48 is in the output
        self.assertTrue(any(c["kind"] == "dangling_evidence" for c in e["corrected"]))

    def test_missing_required_key(self):
        self.assertEqual(self.by["serp"]["verdict"], "flagged")
        self.assertTrue(any(f["kind"] == "missing_key" and "nonexistent_key" in f["claim"] for f in self.by["serp"]["flagged"]))

    def test_rounding_tolerance(self):
        r = audit_run({"reports": [{"agent": "x", "output": {"a": 0.4567, "b": 1234567.4, "c": 12.34, "actions": [], "evidence": [], "coverage": {}}, "markdown": "Rate 45.7% and 1,234,567 visits, 1.2M in short, 12.3 average; also 99.9% unexplained.\n\n| k | v |\n| --- | --- |\n| row | 77 |"}]})["reports"][0]
        self.assertEqual(r["flagged_total"], 2, r["flagged"])
        self.assertEqual(sorted(f["claim"].split("”")[0].strip("“") for f in r["flagged"]), ["77", "99.9%"])

    def test_cross_checks(self):
        c = dict((x["check"], x) for x in self.out["cross_checks"])
        self.assertEqual(c["Every portfolio keyword is tracked"]["status"], "pass")
        self.assertEqual(c["One target page per keyword"]["status"], "pass", c["One target page per keyword"]["items"])
        self.assertEqual(c["The work plan covers every priority-1 action"]["status"], "n/a")     # no architect in this payload
        p = dict(self.payload)
        p["tracked"] = p["tracked"][5:]
        p["reports"] = p["reports"] + [{"agent": "architect", "output": {"items": 3}, "markdown": ""}]
        c2 = dict((x["check"], x) for x in audit_run(p)["cross_checks"])
        self.assertEqual(c2["Every portfolio keyword is tracked"]["status"], "fail")
        self.assertEqual(c2["The work plan covers every priority-1 action"]["status"], "fail")
        self.assertEqual(c2["The same metric is not reported with two values"]["status"], "fail")   # architect.items 3 vs 0 work items
        self.assertEqual(self.out["totals"]["reports"], len(self.d["agents"]))


class Markdown(unittest.TestCase):
    def test_blocks(self):
        b = blocks("# T\n\nPara **bold** and _it_.\n\n- a\n- b\n\n| h1 | h2 |\n| --- | --- |\n| 1 | 2 |\n\n> note\n\n```\ncode\n```")
        self.assertEqual([x[0] for x in b], ["h", "p", "ul", "table", "quote", "code"])
        self.assertEqual(b[3][2], [["1", "2"]])
        self.assertEqual([r[0] for r in runs("a **b** c")], ["a ", "b", " c"])


class Exports(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        d = fx(480)
        fo, _, _ = forecast(480)
        agents = dict((k, {"label": k.title(), "blurb": "Fixture report.", "markdown": v["markdown"], "output": v["output"], "mode": "rules"}) for k, v in d["agents"].items())
        agents["forecast"] = {"label": "Forecast", "blurb": "Fixture.", "markdown": "# Forecast\n\nRanges only.", "output": fo, "mode": "rules"}
        items = []
        for n, a in enumerate(actions(d)[:60], 1):
            items.append(dict(a, sort=n, action_id=a["id"], keywords=a.get("keywords") or [], page=a.get("page") or "", cluster=a.get("cluster") or "", start_month=d["months"][n % 6], end_month=d["months"][n % 6], depends_on="", journey_stage="consideration",
                              kpi="clicks", kpi_target="not quantified by the source agent", fits_capacity=n % 7 != 0, status="todo", evidence=[{"id": "X-1", "ref": "table"}]))
        months = [{"month": m, "items": 5, "effort_hours": 60.5, "capacity_hours": 40, "dev_hours": 38.0, "content_items": 12, "content_capacity": 12, "by_owner": {"developer": 38.0, "writer": 20.0, "seo": 2.5}} for m in d["months"]]
        cls.payload = {"generated_at": "2026-11-17T00:00:00Z", "campaign": {"brand": "Voltra Motors", "name": "Voltra — organic growth", "brand_url": "https://voltramotors.example", "category": "EV", "start_date": d["months"][0] + "-01", "end_date": d["months"][-1] + "-28", "geography": "India", "objective": "Grow ₹ value → “clicks”", "is_demo": True},
                       "order": [k for k in agents], "agents": agents, "not_run": [{"label": "International", "status": "out of scope for this brief"}],
                       "audit": {"eeat": {"verdict": "flagged", "checks": 9, "failed": 3, "flagged": [{"claim": "“4.73”", "why": "not in the output"}], "corrected": []}, "past": {"verdict": "passed", "checks": 20, "failed": 0}},
                       "audit_totals": {"reports": 17, "passed": 15, "corrected": 0, "flagged": 2, "checks": 200, "numbers_checked": 90, "cross_checks": 4, "cross_passed": 3},
                       "items": items, "plan": {"months": months, "workstreams": [{"workstream": "technical", "label": "Technical", "items": 10, "effort_hours": 120.0, "kpi": "Technical health score", "extra_items": 2}], "capacity": {"dev_hours_per_month": 40, "content_per_month": 12, "fit_plan_items": 50, "objective_plan_items": 60, "extra_items": 10, "would_need": {"dev_hours_per_month": 46, "content_per_month": 14}},
                                                "measurement": [{"workstream": "technical", "label": "Technical", "metric": "Technical health score", "shows_by": d["months"][1], "lag_months": 1, "where": "Live dashboard"}], "risks": ["A core update can move many keywords at once."], "strategy": "Unblock first, quick wins next."},
                       "changes": {"changes": [{"owner": "developer", "page": "product template", "kind": "JSON-LD to add", "what": "Add Product structured data", "current": "(none)", "new_value": json.dumps({"@type": "Product"}, indent=2), "why": "Missing", "effort_hours": 1, "effort_basis": "assumed", "priority": 2, "month": d["months"][0], "source": "technical schema", "evidence": "crawl"},
                                               {"owner": "writer", "page": "https://voltramotors.example/s2", "kind": "Title tag", "what": "Replace the title tag", "current": "Voltra", "new_value": "S2 — price, range | Voltra", "why": "Too short", "effort_hours": 0.2, "effort_basis": "assumed", "priority": 3, "month": "", "source": "onpage metadata", "evidence": "crawl"},
                                               {"owner": "pr", "page": "(site-wide / template)", "kind": "Backlinks & authority task", "what": "Pitch the data story", "current": "", "new_value": "1. Write.\n2. Pitch.", "why": "Authority gap", "effort_hours": 16, "effort_basis": "work plan", "priority": 2, "month": "beyond capacity", "source": "backlinks L-001", "evidence": ""}],
                                   "by_owner": [{"owner": "developer", "label": "Developer", "changes": 1, "hours": 1}, {"owner": "writer", "label": "Content writer", "changes": 1, "hours": 0.2}, {"owner": "pr", "label": "PR / outreach", "changes": 1, "hours": 16}], "missing": []}}
        cls.tmp = tempfile.mkdtemp()

    def _build(self, fn, kind, ext):
        pp = os.path.join(self.tmp, "p-%s.json" % kind)
        with open(pp, "w") as fh:
            json.dump(self.payload, fh)
        out = os.path.join(self.tmp, "%s.%s" % (kind, ext))
        info = fn({"payload_path": pp, "out": out, "kind": kind})
        self.assertFalse(os.path.exists(pp))
        self.assertGreater(os.path.getsize(out), 3000)
        return out, info

    def test_workbooks_open(self):
        import openpyxl
        want = {"workplan": ["Summary", "Work plan", "Month view (hours)", "Capacity by month", "Beyond capacity", "Workstreams", "Measurement plan", "Risks"], "keywords": ["Portfolio", "Status board 30 days", "Status board 60 days"],
                "issues": ["Issue register", "Schema to add"], "backlinks": ["Targets", "Link intersect"], "conversion": ["SEO to Conversion"], "changes": ["All changes", "Developer", "Content writer", "PR - outreach"]}
        for kind, sheets in want.items():
            out, info = self._build(xlsx_build, kind, "xlsx")
            wb = openpyxl.load_workbook(out)
            for s in sheets:
                self.assertIn(s, wb.sheetnames, kind)
        wb = openpyxl.load_workbook(os.path.join(self.tmp, "workplan.xlsx"))
        self.assertEqual(wb["Work plan"].max_row - 1, sum(1 for i in self.payload["items"] if i["fits_capacity"]))
        self.assertEqual(wb["Beyond capacity"].max_row - 1, sum(1 for i in self.payload["items"] if not i["fits_capacity"]))
        wb = openpyxl.load_workbook(os.path.join(self.tmp, "keywords.xlsx"))
        self.assertEqual(wb["Portfolio"].max_row - 1, len(self.payload["agents"]["keywords"]["output"]["portfolio"]))
        self.assertEqual(openpyxl.load_workbook(os.path.join(self.tmp, "changes.xlsx"))["All changes"].max_row - 1, 3)

    def test_documents_open(self):
        import docx, pptx, pypdf
        out, info = self._build(report_build, "strategy_docx", "docx")
        d = docx.Document(out)
        text = "\n".join(p.text for p in d.paragraphs)
        self.assertIn("Past", text)
        self.assertIn("Audit: flagged", text)
        self.assertGreaterEqual(len(d.inline_shapes), 5, "charts are embedded")
        self.assertEqual(info["sections"], len(self.payload["order"]))
        out, info = self._build(report_build, "changes_docx", "docx")
        d = docx.Document(out)
        text = "\n".join(p.text for p in d.paragraphs) + "\n".join(c.text for t in d.tables for r in t.rows for c in r.cells)
        self.assertIn("only recommends", text)
        self.assertIn("@type", text)
        self.assertEqual(info["changes"], 3)
        out, info = self._build(report_build, "strategy_pdf", "pdf")
        r = pypdf.PdfReader(out)
        self.assertGreaterEqual(len(r.pages), len(self.payload["order"]) + 1)
        self.assertIn("Voltra Motors", r.pages[0].extract_text())
        out, info = self._build(report_build, "pptx", "pptx")
        pr = pptx.Presentation(out)
        self.assertEqual(len(pr.slides), info["slides"])
        self.assertGreaterEqual(len(pr.slides), len(self.payload["order"]) + 5)
        print("\n  exports: pdf %d pages, pptx %d slides" % (len(r.pages), len(pr.slides)))

    def test_empty_payload_still_builds(self):
        import openpyxl
        pp = os.path.join(self.tmp, "empty.json")
        for kind in ("workplan", "keywords", "issues", "backlinks", "conversion", "changes"):
            with open(pp, "w") as fh:
                json.dump({"campaign": {"brand": "X"}, "agents": {}, "items": [], "plan": {}, "changes": {}}, fh)
            out = os.path.join(self.tmp, "empty-%s.xlsx" % kind)
            xlsx_build({"payload_path": pp, "out": out, "kind": kind})
            self.assertTrue(openpyxl.load_workbook(out).sheetnames)


if __name__ == "__main__":
    unittest.main()
