"""Slice A: the demo world, the demo first-party generator and the lead-sheet reader.
   cd python && ../.venv/bin/python -m unittest tests.test_a_demo      (no network, no database)"""
import csv, datetime, os, tempfile, unittest

from bmm import demofirst, demoworld as W
from bmm.ingest import leads


class DemoWorld(unittest.TestCase):
    def setUp(self):
        self.w = W.window("2026-05-01", "2026-10-31")

    def test_window_matches_the_brief(self):
        w = self.w
        self.assertEqual((W.iso(w["history_start"]), W.iso(w["history_end"])), ("2025-11-01", "2026-04-30"))
        self.assertEqual((len(w["months"]), len(w["window_months"]), w["days"]), (12, 6, 184))
        d = W.window(today="2026-11-26")                      # derived exactly as src/server/demo/brief.ts does
        self.assertEqual((W.iso(d["start"]), W.iso(d["end"])), ("2026-05-01", "2026-10-31"))
        j = W.window(today="2027-01-03")
        self.assertEqual((W.iso(j["start"]), W.iso(j["end"]), W.iso(j["history_start"])), ("2026-07-01", "2026-12-31", "2026-01-01"))

    def test_twelve_named_campaigns(self):
        names = [c["name"] for c in W.CAMPAIGNS]
        self.assertEqual(len(names), 12)
        self.assertEqual(len(set(names)), 12)
        self.assertEqual(sum(c["platform"] == "meta" for c in W.CAMPAIGNS), 6)
        for n in ("VM_TOFU_Awareness_S2-Launch-Video_Broad_IN-5Cities", "VM_BOFU_Leads_Exchange-Offer_Broad_HYD-PUN", "VM_Search_NonBrand_EV-Scooter_IN-5Cities", "VM_Display_RTG_30d_IN", "VM_PMax_Leads_TestRide_IN"):
            self.assertIs(W.campaign(n), W.campaign(n.lower()))
            self.assertIsNotNone(W.campaign(n))
        for c in W.CAMPAIGNS:
            self.assertTrue(1 <= len(c["adsets"]) <= 14 and 1 <= len(c["creatives"]) <= 6, c["name"])
            self.assertAlmostEqual(sum(p[1] for p in c["placements"]), 1.0, places=6)
            self.assertAlmostEqual(sum(x[3] for x in c["creatives"]), 1.0, places=6)
            self.assertTrue(all(x[2] for x in c["creatives"]), "every creative has headline text")
        self.assertEqual(len(W.campaign("bofu_exchange")["adsets"]), 14)
        self.assertEqual({c["ga4"]["match"] for c in W.CAMPAIGNS}, {"exact", "normalised", "unmatched"})
        self.assertEqual(len(W.COMPETITORS), 5)

    def test_designed_characters(self):
        w = self.w
        ex = W.campaign("bofu_exchange")
        early, late = W.params(ex, w["start"] + datetime.timedelta(days=20), w), W.params(ex, w["start"] + datetime.timedelta(days=150), w)
        self.assertGreater(late["cpm"] / early["cpm"], 1.4)             # CPM rises mid-window …
        self.assertAlmostEqual(late["ctr"], early["ctr"])              # … while CTR and CVR do not move
        dis = W.campaign("display_rtg")
        self.assertLess(W.params(dis, w["end"], w)["ctr"], 0.5 * W.params(dis, w["start"], w)["ctr"])   # fatigue
        tofu = W.campaign("tofu_video")
        a, b = W.flights(tofu, w)[1]
        self.assertGreater(W.params(tofu, b, w)["daily_freq"], 2 * W.params(tofu, a, w)["daily_freq"])    # frequency saturates late in the flight
        self.assertFalse(W.active(tofu, w["window_months"][2], w))
        self.assertGreater(W.brand_lift(a + datetime.timedelta(days=30), w), 1.25)
        self.assertLess(W.brand_lift(w["window_months"][2] + datetime.timedelta(days=25), w), 1.1)
        waste = sum(t["share"] for t in W.SEARCH_TERMS["search_nonbrand"] if not t["relevant"])
        self.assertAlmostEqual(waste, 0.25, places=6)
        self.assertGreater(W.IMPRESSION_SHARE["search_nonbrand"]["lost_rank"], W.IMPRESSION_SHARE["search_nonbrand"]["lost_budget"])
        self.assertTrue(all(k[4] <= 4 for k in W.KEYWORDS["search_conquest"]) and all(k[4] >= 9 for k in W.KEYWORDS["search_brand"]))
        exp = W.expected()
        self.assertEqual(exp["VM_BOFU_Leads_TestRide_LAL-1pc_BLR"]["verdict"], "continue")
        self.assertEqual(exp["VM_MOFU_Engagement_Reels_Students_KOC"]["verdict"], "drop")
        self.assertEqual(exp["VM_BOFU_Leads_Exchange-Offer_Broad_HYD-PUN"]["lever"], "cpm")

    def test_deterministic(self):
        self.assertEqual(W.rnd("a", 1), W.rnd("a", 1))
        self.assertNotEqual(W.rnd("a", 1), W.rnd("a", 2))
        self.assertTrue(0 <= W.rnd("x") < 1)


class DemoFirstParty(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.w, cls.f, cls.ad = demofirst.build({"start": "2026-05-01", "end": "2026-10-31"})

    def test_tables_and_grain(self):
        f = self.f
        self.assertEqual(set(f), {"ad_rows", "ad_reach", "ad_search_terms", "ad_keywords", "ad_impression_share", "ad_account_totals", "ga4_rows", "ga4_pages", "ga4_events", "ga4_paths", "gsc_rows", "gsc_page_totals", "social_rows", "social_posts", "crm_leads"})
        ad = f["ad_rows"]
        self.assertEqual(ad["campaign"].nunique(), 12)
        self.assertEqual(int(ad.duplicated(["platform", "campaign", "adset", "ad", "placement", "device", "date"]).sum()), 0)
        self.assertTrue((ad["clicks"] <= ad["impressions"]).all() and (ad["link_clicks"] <= ad["clicks"]).all() and (ad["leads"] <= ad["link_clicks"]).all() and (ad["reach"] <= ad["impressions"]).all())
        self.assertEqual(int(ad.isna().sum().sum()), 0)
        self.assertEqual((str(ad["date"].min()), str(ad["date"].max())), ("2025-11-01", "2026-10-31"))
        self.assertEqual(set(ad["format"]), {"image", "video", "carousel", "text", "responsive"})

    def test_totals_reconcile_within_one_percent(self):
        ad = self.ad.assign(month=demofirst._month(self.ad["date"]))
        d = ad.groupby(["platform", "month"], as_index=False)["spend"].sum().merge(self.f["ad_account_totals"], on=["platform", "month"], suffixes=("", "_total"))
        self.assertEqual(len(d), 24)
        gap = ((d["spend"] - d["spend_total"]).abs() / d["spend_total"]).max()
        self.assertLess(gap, 0.01)
        self.assertGreater(gap, 0)                                    # a real platform total is never the exact sum

    def test_budget_and_characters_in_the_rows(self):
        win = self.ad[self.ad["win"]]
        spend = win["spend"].sum()
        self.assertTrue(5.7e6 < spend < 6.2e6, spend)                  # the brief plans ₹60 lakh
        g = win.groupby("key")[["spend", "impressions", "clicks", "link_clicks", "leads"]].sum()
        cpl = g["spend"] / g["leads"]
        self.assertEqual(cpl.drop(["tofu_video", "youtube"]).idxmin(), "search_brand")
        self.assertLess(cpl["bofu_lal"], cpl["pmax"])
        self.assertGreater(cpl["search_conquest"], 4 * cpl["bofu_lal"])
        self.assertEqual(int(g.loc["tofu_video", "leads"]), 0)
        self.assertEqual(win[win["key"] == "bofu_exchange"]["adset"].nunique(), 14)
        ex = win[win["key"] == "bofu_exchange"]
        half = self.w["start"] + datetime.timedelta(days=92)
        a, b = ex[ex["date"] < half], ex[ex["date"] >= half]
        self.assertGreater((b["spend"].sum() / b["impressions"].sum()) / (a["spend"].sum() / a["impressions"].sum()), 1.3)
        ga = self.f["ga4_rows"]
        reels = ga[ga["campaign"] == "VM_MOFU_Engagement_Reels_Students_KOC"]["sessions"].sum()
        self.assertLess(reels / g.loc["mofu_reels", "clicks"], 0.2)   # clicks ≫ sessions
        terms = self.f["ad_search_terms"]
        nb = terms[terms["campaign"].str.contains("NonBrand")]
        self.assertTrue(0.2 < nb[nb["conversions"] == 0]["spend"].sum() / nb["spend"].sum() < 0.34)
        crm = self.f["crm_leads"]
        q = crm.groupby("utm_campaign")["qualified"].mean()
        self.assertGreater(q["VM_BOFU_Leads_TestRide_LAL-1pc_BLR"], 2 * q["VM_PMax_Leads_TestRide_IN"])
        self.assertLess(q["VM_MOFU_Engagement_Reels_Students_KOC"], 0.15)
        self.assertEqual(set(self.f["ga4_paths"]["step"]), {1, 2, 3, 4})

    def test_same_seed_same_rows(self):
        _, again, _ = demofirst.build({"start": "2026-05-01", "end": "2026-10-31"})
        for name in ("ad_rows", "ga4_rows", "crm_leads", "gsc_rows"):
            self.assertTrue(self.f[name].equals(again[name]), name)

    def test_generate_writes_one_csv_per_table(self):
        with tempfile.TemporaryDirectory() as d:
            r = demofirst.generate({"out_dir": d, "start": "2026-05-01", "end": "2026-10-31"})
            self.assertEqual(len(r["files"]), 15)
            for name, path in r["files"].items():
                with open(path, newline="") as fh:
                    self.assertEqual(sum(1 for _ in csv.reader(fh)) - 1, r["counts"][name], name)
            self.assertEqual(r["window"]["history_start"], "2025-11-01")


class LeadSheet(unittest.TestCase):
    def _run(self, text, name="leads.csv"):
        with tempfile.TemporaryDirectory() as d:
            p, out = os.path.join(d, name), os.path.join(d, "out.csv")
            with open(p, "w") as fh:
                fh.write(text)
            r = leads({"path": p, "out": out})
            with open(out, newline="") as fh:
                return r, list(csv.DictReader(fh))

    def test_columns_by_name_and_outcomes(self):
        r, rows = self._run("Date,Full Name,Email,Campaign Name,utm_source,Status,Qualified,Amount\n"
                            "31/10/2026,A B,a@b.c,VM_PMax_Leads_TestRide_IN,google,Booked,yes,125000\n"
                            "2026-10-30,C D,c@d.e,VM_PMax_Leads_TestRide_IN,google,New,,\n"
                            "30/10/2026,E F,e@f.g,,instagram,Junk,no,\n")
        self.assertEqual(r["columns_mapped"], {"lead_date": "Date", "utm_campaign": "Campaign Name", "utm_source": "utm_source", "stage": "Status", "qualified": "Qualified", "value": "Amount"})
        self.assertEqual(sorted(r["dropped_personal"]), ["Email", "Full Name"])
        self.assertEqual([x["lead_date"] for x in rows], ["2026-10-31", "2026-10-30", "2026-10-30"])
        self.assertEqual([x["qualified"] for x in rows], ["True", "", "False"])      # unknown stays empty
        self.assertEqual([x["won"] for x in rows], ["True", "False", "False"])
        self.assertEqual([x["platform"] for x in rows], ["google_ads", "google_ads", "meta"])
        self.assertNotIn("a@b.c", open(r["out"]).read() if os.path.exists(r["out"]) else "")

    def test_a_sheet_with_nothing_usable_says_so(self):
        r, rows = self._run("Customer Name,Phone\nA,1\nB,2\n")
        self.assertEqual((r["rows"], r["columns_mapped"]), (2, {}))
        self.assertTrue(any("quality cannot be computed" in n for n in r["notes"]))
        self.assertEqual(rows[0]["qualified"], "")
        with self.assertRaises(ValueError):
            leads({"path": "/nonexistent/file.csv"})


if __name__ == "__main__":
    unittest.main()
