"""The S5 and S6 commands end to end on small synthetic CSVs — including an account with nothing but ad rows
(no GA4, no reach, no search detail, no Search Console, no CRM, no history): every index must come back computed or
with the reason it could not be, and nothing may crash."""
import csv, os, tempfile, unittest
import numpy as np
from pam import indices, forensics

CATALOGUE = [{"key": k, "label": k, "pillar": p} for k, p in [
    ("mei", "efficiency"), ("cpa_decomp", "efficiency"), ("csi", "traffic_quality"), ("ids", "traffic_quality"), ("funnel_leak", "funnel"), ("fatigue", "creative"), ("freq_sat", "reach"),
    ("learning", "setup"), ("fragmentation", "setup"), ("search_waste", "search"), ("is_loss", "search"), ("qs_mix", "search"), ("pacing", "setup"), ("hhi", "setup"), ("brand_lift", "reach"),
    ("lqi", "lead_quality"), ("ad_sov", "competitive"), ("search_sov", "competitive"), ("social_sov", "competitive"), ("algo_align", "setup"), ("lp_health", "funnel")]]
WEIGHTS = {"efficiency": 0.22, "traffic_quality": 0.12, "funnel": 0.14, "creative": 0.08, "reach": 0.04, "setup": 0.1, "search": 0.08, "lead_quality": 0.18, "competitive": 0.04}


def write(dirname, name, header, rows):
    path = os.path.join(dirname, name)
    with open(path, "w", newline="") as f:
        if rows:
            w = csv.writer(f); w.writerow(header); w.writerows(rows)
    return path


def facts(with_history=False, adsets=("", ), ads=("", )):
    rng = np.random.default_rng(3)
    rows = []
    days = np.arange("2026-03-01" if with_history else "2026-05-01", "2026-07-01", dtype="datetime64[D]")
    for d in days:
        win = str(d) >= "2026-05-01"
        for plat, camp, cpm, ctr, cvr in (("meta", "Leads_A", 120.0, 0.012, 0.05), ("google_ads", "Search_B", 400.0, 0.04, 0.08)):
            for s in adsets:
                for a in ads:
                    imps = 20000 * (1 + rng.normal(0, 0.05))
                    k = cpm * (1.5 if (camp == "Leads_A" and str(d) >= "2026-06-01") else 1.0)
                    clicks = imps * ctr
                    rows.append([str(d), plat, camp, s, a, "true" if win else "false", imps / 1000 * k, imps, clicks, clicks if plat == "meta" else 0, clicks * cvr, clicks * cvr, 0, 0, 0])
    return ["date", "platform", "campaign", "adset", "ad", "in_window", "spend", "impressions", "clicks", "link_clicks", "conversions", "leads", "purchases", "installs", "revenue"], rows


def base_input(d, f_header, f_rows, dim_rows):
    return {"window": {"from": "2026-05-01", "to": "2026-06-30"}, "history": {"from": "2025-11-01", "to": "2026-04-30"}, "currency": "INR", "objective_type": "leads",
            "facts_csv": write(d, "f.csv", f_header, f_rows),
            "dim_csv": write(d, "d.csv", ["platform", "campaign", "adset", "ad", "level", "entity_key", "campaign_type", "objective", "funnel_stage", "audience", "audience_type", "geo", "format", "theme", "parse_method"], dim_rows),
            "ga4_csv": write(d, "g.csv", [], []), "reach_csv": write(d, "r.csv", [], []), "terms_csv": write(d, "t.csv", [], []), "keywords_csv": write(d, "k.csv", [], []), "is_csv": write(d, "i.csv", [], []),
            "gsc_csv": None, "crm_csv": write(d, "c.csv", [], []), "budget": {}, "brand": {"name": "Acme", "terms": ["acme"], "category": "widgets"}, "kpis_promised": [], "checks": [], "category": [],
            "category_note": "no category benchmark yet", "market": {"reasons": {}}, "lp": {"pages": [], "reason": "the brief lists no landing pages — data needed"}, "catalogue": CATALOGUE, "pillar_weights": WEIGHTS, "fragment_unit": 100000}


DIM = [["meta", "Leads_A", "", "", "campaign", "meta|leads_a", "social", "leads", "conversion", "", "broad", "", "", "", "rules"],
       ["google_ads", "Search_B", "", "", "campaign", "google_ads|search_b", "search", "leads", "conversion", "", "keyword", "", "", "", "rules"]]


class MinimalAccountTests(unittest.TestCase):
    def test_ad_rows_only(self):
        with tempfile.TemporaryDirectory() as d:
            h, rows = facts()
            out = indices.cmd_compute(base_input(d, h, rows, DIM))
            self.assertEqual(os.listdir(d), [], "every CSV is removed once read")
        acct = {r["index_key"]: r for r in out["rows"] if r["level"] == "account"}
        self.assertEqual(sorted(acct), sorted(c["key"] for c in CATALOGUE))
        for k, r in acct.items():
            self.assertTrue(r["value"] is not None or r["reason_na"], k)
            if r["value"] is None:
                self.assertIsNone(r["score"], k); self.assertEqual(r["status"], "na", k)
        for k in ("csi", "ids", "funnel_leak", "search_waste", "is_loss", "qs_mix", "brand_lift", "lqi", "ad_sov", "search_sov", "social_sov", "lp_health", "pacing", "freq_sat"):
            self.assertIsNone(acct[k]["value"], k)
        self.assertIn("data needed", acct["lqi"]["reason_na"]); self.assertIn("GA4", acct["csi"]["reason_na"]); self.assertIn("planned spend", acct["pacing"]["reason_na"])
        self.assertIn("no history", acct["mei"]["reason_na"])                                  # no history and no category → no benchmark → not computed
        self.assertAlmostEqual(acct["hhi"]["value"], sum((r["spend"] / out["totals"]["spend"]) ** 2 for r in out["campaigns"]))
        self.assertIsNotNone(acct["cpa_decomp"]["value"])                                      # first half against second half of the window
        self.assertEqual(acct["cpa_decomp"]["detail"]["period"]["a"]["label"], "first half of the window")
        self.assertEqual(sorted(out["score"]["dropped"]), ["competitive", "creative", "funnel", "lead_quality", "reach", "search", "traffic_quality"])
        self.assertAlmostEqual(sum(p["weight"] for p in out["score"]["pillars"]), 1.0)
        self.assertEqual(out["result_name"], "leads"); self.assertEqual(len(out["campaigns"]), 2)

    def test_history_gives_mei_and_forensics_runs(self):
        with tempfile.TemporaryDirectory() as d:
            h, rows = facts(with_history=True, adsets=("Set 1", "Set 2"), ads=("Ad 1",))
            inp = base_input(d, h, rows, DIM)
            inp["budget"] = {"total": 1000000}
            out = indices.cmd_compute(inp)
            acct = {r["index_key"]: r for r in out["rows"] if r["level"] == "account"}
            self.assertIsNotNone(acct["mei"]["value"]); self.assertLess(acct["mei"]["value"], 1.0)        # CPM rose on the Meta campaign → dearer than its own history
            self.assertEqual(acct["mei"]["detail"]["compared_with"], "own history"); self.assertIsNone(acct["mei"]["detail"]["vs_category"])
            self.assertEqual(acct["pacing"]["basis"], "assumed"); self.assertIsNotNone(acct["fatigue"]["value"])
            self.assertIsNotNone(acct["learning"]["value"])
            levels = set(r["level"] for r in out["rows"])
            self.assertEqual(levels, {"account", "platform", "campaign", "adset", "creative"})
            # S6 from the same data, daily by campaign
            agg = {}
            for r in rows:
                k = (r[0], r[1], r[2], r[5])
                agg[k] = [a + b for a, b in zip(agg.get(k, [0.0] * 9), r[6:])]
            fc = write(d, "f2.csv", ["date", "platform", "campaign", "in_window", "spend", "impressions", "clicks", "link_clicks", "conversions", "leads", "purchases", "installs", "revenue"], [list(k) + v for k, v in agg.items()])
            res = forensics.cmd_compute({"window": inp["window"], "history": inp["history"], "currency": "INR", "objective_type": "leads", "facts_csv": fc, "ga4_csv": write(d, "g2.csv", [], []), "crm_csv": write(d, "c2.csv", [], []),
                                         "campaigns": out["campaigns"], "index_rows": [dict(r, cell_id="S5.%s.%s" % (r["index_key"], r["entity_key"] or "account")) for r in out["rows"] if r["level"] in ("account", "campaign")],
                                         "totals": out["totals"], "result_name": out["result_name"], "lqi_target": out["lqi_target"]})
        by = {c["campaign"]: c for c in res["campaigns"]}
        a = by["Leads_A"]
        self.assertTrue(a["decomposition"]["significant"]); self.assertEqual(a["lever"], "cpm"); self.assertGreater(a["decomposition"]["cpm_pts"] / a["decomposition"]["total_pct"], 0.9)
        self.assertEqual(a["verdict"], "fix"); self.assertIn("cpa_rising", a["flags"]); self.assertGreater(a["could_save"], 0)
        self.assertFalse(by["Search_B"]["decomposition"]["significant"]); self.assertIsNone(by["Search_B"]["could_save"])
        self.assertTrue(all(c["confidence"] in ("high", "medium", "low") for c in res["campaigns"]))
        self.assertIsNone(res["side_by_side"]["ga4_key_events"]); self.assertIsNone(res["side_by_side"]["crm_leads"]); self.assertIn("No CRM", res["side_by_side"]["note"])
        ids = [c["id"] for c in res["cells"]]
        self.assertEqual(len(ids), len(set(ids)), "cell ids are unique")


if __name__ == "__main__":
    unittest.main()
