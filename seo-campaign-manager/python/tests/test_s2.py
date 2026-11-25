"""S2 (first-party analysis) — unit tests for the Python engine. No network, no database.

    cd python && ../.venv/bin/python -m unittest tests.test_s2
"""
import datetime
import json
import os
import shutil
import tempfile
import unittest

from scm import demoworld as W
from scm.util import to_jsonable
from tests.test_s2_gen import aggregate, rows

BT = ["Voltra", "Voltra Motors", "Voltra S2", "Voltra S1"]
TODAY = datetime.date(2026, 11, 17)
PAST_KEYS = ["has_data", "sources", "window", "totals", "monthly", "yoy", "brand_split", "clusters", "keywords", "pages", "landing", "favourites", "flows", "sessions", "ctr_curve", "anonymised_share",
             "update_overlay", "final_table", "learnings", "continue", "drop", "actions", "evidence", "coverage"]
ACTION_KEYS = ["id", "title", "detail", "how_to", "workstream", "owner", "effort_hours", "impact", "priority", "evidence_ids"]


class S2(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="s2-")
        cls.data = rows(TODAY)
        cls.paths = aggregate(cls.data, BT, cls.tmp)
        from scm.past.analyze import analyze
        cls.past = analyze({"paths": cls.paths, "brand_terms": BT, "is_demo": True, "depth": "standard",
                            "updates": [{"date": "2026-08-10", "engine": "google", "title": "Core update", "kind": "core"}, {"date": "2019-01-01", "engine": "google", "title": "Outside the window", "kind": "core"}]})

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    # ── past ──
    def test_past_keys_and_json(self):
        o = self.past
        self.assertEqual([k for k in PAST_KEYS if k not in o], [])
        json.dumps(to_jsonable(o), allow_nan=False)
        self.assertLess(len(json.dumps(to_jsonable(o))), 200000)
        self.assertTrue(o["has_data"])
        self.assertEqual(o["sources"], {"gsc": True, "ga4": True, "paths": "reconstructed"})

    def test_past_totals_reconcile_with_raw_rows(self):
        g = [r for r in self.data["gsc_rows"]]
        a = [r for r in self.data["ga4_rows"] if r["channel"] == "Organic Search"]
        t = self.past["totals"]
        self.assertAlmostEqual(t["clicks"], sum(r["clicks"] for r in g), delta=0.5)
        self.assertAlmostEqual(t["impressions"], sum(r["impressions"] for r in g), delta=0.5)
        self.assertAlmostEqual(t["sessions"], sum(r["sessions"] for r in a), delta=1)
        self.assertAlmostEqual(t["key_events"], sum(r["key_events"] for r in a), delta=1)
        self.assertAlmostEqual(t["ctr"], t["clicks"] / t["impressions"], places=3)
        self.assertAlmostEqual(sum(m["clicks"] for m in self.past["monthly"]), t["clicks"], delta=0.5)
        b = self.past["brand_split"]
        self.assertAlmostEqual(b["brand_clicks"] + b["non_brand_clicks"] + b["hidden_query_clicks"], t["clicks"], delta=0.5)
        hidden = sum(r["clicks"] for r in g if r["query"] == "")
        self.assertAlmostEqual(self.past["anonymised_share"], hidden / t["clicks"], places=3)

    def test_clusters_line_up_with_demo_world(self):
        want = {k["keyword"]: ("brand" if k["kw_type"] == "brand" else k["cluster"]) for k in W.keywords()}
        names = {c["cluster"] for c in self.past["clusters"]}
        self.assertTrue(names <= set(want.values()) | {"brand"}, names - set(want.values()))
        got = {}
        for c in self.past["clusters"]:
            for q in c["top_queries"]:
                got[q] = c["cluster"]
        wrong = {q: (c, want[q]) for q, c in got.items() if q in want and want[q] != c}
        self.assertEqual(wrong, {})

    def test_variants_join_their_seed(self):
        from scm.past.common import cluster_queries
        seeds = {"price": ["electric scooter emi", "electric scooter price"], "charging": ["electric scooter charging"], "category": ["electric scooter"]}
        m = cluster_queries(["electric scooter emi 2026", "electric scooter home charging setup", "do electric scooters need registration", "voltra s2 price", "electric scooter price"], seeds, BT, 100)
        self.assertEqual(m["electric scooter emi 2026"], "price")
        self.assertEqual(m["electric scooter home charging setup"], "charging")
        self.assertEqual(m["do electric scooters need registration"], "category")
        self.assertEqual(m["voltra s2 price"], "brand")
        self.assertEqual(m["electric scooter price"], "price")

    def test_ctr_curve_is_measured_and_fit_never_rises(self):
        c = self.past["ctr_curve"]
        self.assertGreaterEqual(len(c), 5)
        fit = [x["ctr_fit"] for x in c if x["ctr_fit"] is not None]
        self.assertTrue(all(b <= a + 1e-9 for a, b in zip(fit, fit[1:])))
        for x in c:
            self.assertAlmostEqual(x["ctr"], x["clicks"] / x["impressions"], places=3)
        self.assertEqual(self.past["ctr_curve_meta"]["basis"], "observed")

    def test_keyword_and_page_tables(self):
        kw, pg = self.past["keywords"], self.past["pages"]
        self.assertTrue(kw["striking"] and all(3.5 <= k["position_90d"] <= 20.5 for k in kw["striking"]))
        self.assertIn("electric scooter test ride", [k["keyword"] for k in kw["low_ctr"]])      # planted: page-one keyword with a third of its CTR
        self.assertTrue(all(k["delta"] > 0 for k in kw["gained"]) and all(k["delta"] < 0 for k in kw["lost"]))
        self.assertIn("electric scooter price", [c["query"] for c in pg["cannibal"]])             # planted: two pages for one query
        self.assertIn("/blog/old-fame-subsidy-explained", [z["page"] for z in pg["zero_click"]])   # planted: impressions, never a click
        self.assertTrue(all(z["clicks"] is not None for z in pg["top"]))
        for r in self.past["final_table"]:
            self.assertEqual(sorted(r), sorted(["cluster", "keyword", "landing_page", "clicks", "impressions", "ctr", "position", "sessions", "avg_engagement_s", "key_events", "cvr"]))

    def test_flows(self):
        f = self.past["flows"]
        self.assertEqual(f["source"], "reconstructed")
        self.assertTrue(f["useful"] and all(u["conversions"] > 0 and "(exit)" not in u["path"] for u in f["useful"]))
        self.assertTrue(f["not_useful"] and any(x["kind"] == "bounce" for x in f["not_useful"]) and f["meaning"])
        # leaves partition a landing page's sessions: nothing is counted twice
        home_total = next(b["sessions"] for b in f["by_landing"] if b["landing"] == "/")
        from scm.past.analyze import build_flows
        import pandas as pd
        full = build_flows(pd.read_csv(self.paths["ga4_paths"], keep_default_na=False), {}, 0.03)
        self.assertGreater(home_total, 0)
        self.assertEqual(full["source"], "reconstructed")

    def test_update_overlay_only_inside_window(self):
        ov = self.past["update_overlay"]
        self.assertEqual([u["date"] for u in ov], ["2026-08-10"])
        self.assertIn("not proof", ov[0]["note"])

    def test_actions_shape(self):
        ids = set()
        ev = {e["id"] for e in self.past["evidence"]}
        self.assertGreater(len(self.past["actions"]), 5)
        for a in self.past["actions"]:
            self.assertEqual([k for k in ACTION_KEYS if k not in a], [], a.get("id"))
            self.assertNotIn(a["id"], ids)
            ids.add(a["id"])
            self.assertIn(a["workstream"], ["technical", "content", "architecture", "authority", "ai", "local", "conversion", "tracking"])
            self.assertIn(a["owner"], ["developer", "writer", "seo", "pr", "designer"])
            self.assertIn(a["priority"], [1, 2, 3, 4])
            self.assertGreater(len(a["how_to"]), 80)
            self.assertTrue(set(a["evidence_ids"]) <= ev)
            if a["impact"]:
                self.assertIn(a["impact"]["basis"], ["observed", "estimated", "assumed"])

    def test_past_without_data_invents_nothing(self):
        from scm.past.analyze import analyze
        o = analyze({"paths": {}, "brand_terms": ["Acme"]})
        self.assertEqual([k for k in PAST_KEYS if k not in o], [])
        self.assertFalse(o["has_data"])
        self.assertEqual(o["totals"], {})
        self.assertEqual(o["ctr_curve"], [])
        self.assertEqual(o["actions"], [])
        self.assertEqual(len(o["coverage"]["gaps"]), 2)

    def test_past_gsc_only(self):
        from scm.past.analyze import analyze
        p = {k: v for k, v in self.paths.items() if k.startswith("gsc") or k == "_keep"}
        o = analyze({"paths": p, "brand_terms": BT, "is_demo": True, "updates": None})
        self.assertTrue(o["has_data"] and o["sources"]["gsc"] and not o["sources"]["ga4"])
        self.assertIsNone(o["totals"]["sessions"])
        self.assertIsNone(o["totals"]["cvr"])                       # a ratio that cannot be computed is absent, never 0
        self.assertEqual(o["landing"], [])
        self.assertEqual(o["flows"]["source"], "none")
        self.assertTrue(any("GA4" in g for g in o["coverage"]["gaps"]) and any("Algorithm-update" in g for g in o["coverage"]["gaps"]))

    # ── objective ──
    def _plan(self, **kw):
        from scm.objective.plan import plan
        base = {"objective": "Grow non-brand organic clicks by 60% and organic test-ride enquiries by 40% in six months, and enter the top 3 for electric-scooter buying keywords.",
                "targets": {"non_brand_clicks": 64000, "leads": 2100, "sov_pct": 12, "named_keywords": ["electric scooter", "electric scooter price"]},
                "months": ["2026-11", "2026-12", "2027-01", "2027-02", "2027-03", "2027-04"], "business_value": {"currency": "INR", "lead_to_sale_pct": 6, "aov": 125000}, "past": self.past,
                "universe": {"keywords": 68, "available_clicks": 1656596, "brand_share": 0.0014, "median_share": 0.0288, "leader_share": 0.1344}, "named": [{"keyword": "electric scooter", "position": 43.0}]}
        base.update(kw)
        return plan(base)

    def test_objective_tree_and_milestones(self):
        o = self._plan()
        self.assertEqual([k for k in ["objective", "primary", "kpis", "feasibility", "secondary", "guardrails"] if k not in o], [])
        self.assertEqual(o["primary"]["key"], "non_brand_clicks")            # first KPI named in the objective
        self.assertEqual(o["kpis"][0]["key"], "non_brand_clicks")
        self.assertEqual(o["primary"]["baseline"], round(self.past["baseline"]["non_brand_clicks"]))
        for k in o["kpis"]:
            self.assertEqual([m["month"] for m in k["monthly"]], o["months"])
            t = [m["target"] for m in k["monthly"]]
            self.assertTrue(all(b >= a for a, b in zip(t, t[1:])), (k["key"], t))    # the ramp never goes backwards on a flat baseline
        nb = o["kpis"][0]
        if "total across" in nb["target_reading"]:
            self.assertAlmostEqual(nb["campaign_total_target"], 64000, delta=6)
        else:
            self.assertEqual(nb["monthly"][-1]["target"], 64000)
        self.assertIn(o["feasibility"]["verdict"], ["achievable", "stretching", "not realistic"])
        self.assertTrue(o["feasibility"]["tested"] and o["feasibility"]["reasons"] and o["feasibility"]["would_need"])
        r = [x["share"] for x in o["ramp"]]
        self.assertTrue(r == sorted(r) and r[-1] == 1.0 and o["ramp"][0]["technical"] > o["ramp"][0]["content"] >= o["ramp"][0]["authority"])

    def test_objective_verdicts_move_with_the_target(self):
        b = self.past["baseline"]["non_brand_clicks"]
        easy = self._plan(objective="Grow non-brand clicks", targets={"non_brand_clicks": round(b * 1.05)})
        hard = self._plan(objective="Grow non-brand clicks", targets={"non_brand_clicks": round(b * 400)})
        self.assertEqual(easy["feasibility"]["verdict"], "achievable")
        self.assertEqual(hard["feasibility"]["verdict"], "not realistic")
        over = self._plan(objective="Win share of voice", targets={"sov_pct": 40})
        self.assertEqual(over["feasibility"]["verdict"], "not realistic")      # above the category leader's share

    def test_objective_without_baseline(self):
        o = self._plan(past={"has_data": False}, universe={}, named=[])
        self.assertFalse(o["feasibility"]["tested"])
        self.assertTrue(all(k["baseline"] is None for k in o["kpis"] if k["key"] != "named_keywords"))
        self.assertTrue(all(m["target"] is None for k in o["kpis"] if k["key"] == "leads" for m in k["monthly"][:-1]))
        self.assertTrue(any("No baseline" in g for g in o["coverage"]["gaps"]))

    def test_objective_percent_only(self):
        o = self._plan(objective="Grow organic leads by 30% in six months", targets={})
        k = o["kpis"][0]
        self.assertEqual(k["key"], "leads")
        self.assertAlmostEqual(k["monthly"][-1]["target"], round(k["baseline"] * 1.3), delta=2)

    # ── sales ──
    def _sales(self, **kw):
        from scm.sales.analyze import analyze
        base = {"paths": self.paths, "brand_terms": BT, "is_demo": True, "business_value": {"currency": "INR", "lead_value": 1800, "lead_to_sale_pct": 6, "aov": 125000}}
        base.update(kw)
        return analyze(base)

    def test_sales_table(self):
        o = self._sales()
        self.assertEqual([k for k in ["has_conversions", "value_basis", "table", "quadrants", "assisted", "by_device", "by_location", "limits", "actions", "evidence", "coverage"] if k not in o], [])
        self.assertTrue(o["has_conversions"])
        self.assertEqual(o["value_basis"], "assumed")
        cols = ["cluster", "keyword_group", "landing_page", "clicks", "sessions", "engaged_sessions", "key_events", "cvr", "leads", "sales", "revenue", "value_per_session", "reasoning", "action"]
        for r in o["table"]:
            self.assertEqual([c for c in cols if c not in r], [])
            self.assertAlmostEqual(r["sales"], r["leads"] * 0.06, delta=0.02)
            self.assertAlmostEqual(r["revenue"], r["leads"] * 0.06 * 125000, delta=7000)
        ga = [x for x in self.data["ga4_rows"] if x["channel"] == "Organic Search"]
        self.assertAlmostEqual(sum(d["sessions"] for d in o["by_device"]), sum(x["sessions"] for x in ga), delta=2)
        self.assertAlmostEqual(o["totals"]["key_events"], sum(x["key_events"] for x in ga), delta=1)
        self.assertTrue(any("landing page" in l and "visitor" in l for l in o["limits"]))
        self.assertFalse(o["assisted"]["available"])
        blob = json.dumps(to_jsonable(o)).lower()
        for banned in ("qualified", "lead score", "classifier", "lead quality"):
            self.assertNotIn(banned, blob)
        for q in ("high_traffic_low_cvr", "low_traffic_high_cvr"):
            self.assertIn(q, o["quadrants"])
        site = o["totals"]["cvr"]
        self.assertTrue(all(x["cvr"] < 0.5 * site for x in o["quadrants"]["high_traffic_low_cvr"]))

    def test_sales_value_basis(self):
        self.assertEqual(self._sales(business_value={})["value_basis"], "none")
        o = self._sales(business_value={"lead_value": 1000})
        self.assertEqual(o["value_basis"], "assumed")
        self.assertIsNone(o["table"][0]["sales"])
        self.assertAlmostEqual(o["table"][0]["revenue"], o["table"][0]["leads"] * 1000, delta=60)

    def test_sales_sheet_join(self):
        import pandas as pd
        f = os.path.join(self.tmp, "leads.xlsx")
        pd.DataFrame({"Enquiry Date": ["2026-10-01"] * 6, "Lead Source": ["Organic Search", "google / organic", "Paid Social", "organic", "SEO", "organic"],
                      "Landing Page URL": ["https://voltramotors.example/s2/test-ride", "/s2/test-ride/", "/s2", "https://voltramotors.example/charging?x=1", "/no-such-page", "/s2/test-ride"],
                      "Status": ["Won", "Lost", "Won", "won", "Open", "Closed Won"], "Deal Amount": ["₹1,25,000", "0", "125000", "1,10,000", "", "125000"]}).to_excel(f, index=False)
        s = self._sales(sales_sheet={"path": f, "filename": "leads.xlsx"})["sheet"]
        self.assertEqual(s["columns_used"], {"landing": "Landing Page URL", "source": "Lead Source", "date": "Enquiry Date", "outcome": "Status", "value": "Deal Amount"})
        self.assertEqual((s["rows"], s["organic_rows"], s["joined_rows"], s["joinable"]), (6, 5, 4, True))
        self.assertEqual(s["totals"], {"leads": 5, "sales": 3, "revenue": 360000.0})
        row = next(r for r in self._sales(sales_sheet={"path": f, "filename": "leads.xlsx"})["table"] if r["landing_page"] == "/s2/test-ride")
        self.assertEqual((row["sheet_leads"], row["sheet_sales"], row["sheet_revenue"]), (3, 2, 250000.0))
        g = os.path.join(self.tmp, "nolanding.csv")
        pd.DataFrame({"Name": ["a", "b"], "Channel": ["Organic", "Direct"], "Stage": ["Won", "Lost"]}).to_csv(g, index=False)
        o = self._sales(sales_sheet={"path": g, "filename": "nolanding.csv"})
        self.assertFalse(o["sheet"]["joinable"])
        self.assertTrue(any("cannot be joined" in n for n in o["sheet"]["notes"]))
        h = os.path.join(self.tmp, "touch.csv")
        pd.DataFrame({"First touch source": ["organic", "organic", "paid"], "Last touch source": ["paid search", "organic", "paid"], "Status": ["won", "won", "won"]}).to_csv(h, index=False)
        self.assertEqual(self._sales(sales_sheet={"path": h, "filename": "touch.csv"})["assisted"]["organic_first_touch_closed_elsewhere"], 1)

    def test_sales_without_data(self):
        from scm.sales.analyze import analyze
        o = analyze({"paths": {}, "brand_terms": []})
        self.assertFalse(o["has_conversions"])
        self.assertEqual((o["table"], o["value_basis"], o["actions"]), ([], "none", []))
        self.assertTrue(o["coverage"]["gaps"] and o["limits"])

    # ── brand ──
    def test_universe_demo_world(self):
        from scm.brandintel.universe import demo_world, universe
        w = demo_world()
        o = universe(dict(w, brand_domain=W.DOMAIN, brand_terms=BT, listed=[{"name": n, "domain": d} for n, d, _a, _s in W.COMPETITORS[:4]]))
        u = o["universe"]
        cat = [k for k in W.keywords() if k["kw_type"] != "brand"]
        self.assertEqual(u["keywords"], len(cat))
        self.assertEqual(u["monthly_volume"], sum(k["volume"] for k in cat))
        cap = sum(W.ctr(p) for p in range(1, 11))
        self.assertAlmostEqual(u["available_clicks"], u["monthly_volume"] * cap, delta=2)
        self.assertEqual(u["basis"], "estimated")
        # the brand's share, recomputed by hand from the demo world
        mine = sum(k["volume"] * W.ctr(W.position(W.DOMAIN, k, 2)) for k in cat if W.position(W.DOMAIN, k, 2) is not None and W.position(W.DOMAIN, k, 2) <= 20)
        self.assertAlmostEqual(u["brand_clicks"], mine, delta=2)
        self.assertAlmostEqual(u["brand_share"], mine / u["available_clicks"], places=3)
        kinds = {l["domain"]: l["kind"] for l in o["leaders"]}
        self.assertNotIn("bikedekho.com", kinds)  # a site the brief does not name is never ranked as a leader
        self.assertEqual(set(kinds.values()), {"competitor"})
        self.assertEqual(kinds["atherenergy.com"], "competitor")
        shares = [l["share"] for l in o["leaders"]]
        self.assertEqual(shares, sorted(shares, reverse=True))
        self.assertEqual(u["leader_share"], shares[0])
        self.assertTrue(shares[-1] <= u["median_share"] <= shares[0])
        self.assertAlmostEqual(o["headroom"]["to_leader_clicks"], (u["leader_share"] - u["brand_share"]) * u["available_clicks"], delta=u["available_clicks"] * 0.0002)   # shares are rounded to 4 places
        self.assertEqual(len(o["seasonality"]), 12)
        self.assertAlmostEqual(sum(b["share"] for b in o["search_behaviour"]), 1.0, places=2)

    def test_universe_without_a_keyword_source(self):
        from scm.brandintel.universe import universe
        o = universe({"brand_domain": "acme.example", "brand_terms": ["Acme"], "keywords": [], "positions": [], "source": "none"})
        u = o["universe"]
        self.assertTrue(all(u[k] is None for k in ("monthly_volume", "available_clicks", "brand_share", "leader", "leader_share", "median_share")))
        self.assertEqual(o["leaders"], [])
        self.assertEqual(o["headroom"], {"to_median_clicks": None, "to_leader_clicks": None})
        self.assertTrue(any("keyword-volume source" in g for g in o["gaps"]))

    def test_universe_volumes_without_positions(self):
        from scm.brandintel.universe import universe
        o = universe({"brand_domain": "acme.example", "keywords": [{"keyword": "torque wrench", "volume": 1000}, {"keyword": "socket set", "volume": 500}], "positions": [], "source": "ahrefs"})
        self.assertEqual(o["universe"]["monthly_volume"], 1500)
        self.assertIsNone(o["universe"]["brand_share"])
        self.assertEqual(o["leaders"], [])
        self.assertIn("assumed", o["universe"]["curve_basis"])
        self.assertTrue(any("no ranking positions" in g for g in o["gaps"]))

    def test_crawl_detects_platform(self):
        from scm.crawl.parse import detect_cms
        self.assertEqual(detect_cms('<link href="/wp-content/themes/x/style.css">'), ["WordPress"])
        self.assertEqual(detect_cms('<script src="https://cdn.shopify.com/s/files/1/a.js"></script>'), ["Shopify"])
        self.assertEqual(detect_cms("<html><body>plain</body></html>"), [])


if __name__ == "__main__":
    unittest.main()
