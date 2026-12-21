"""Slice D: SEO achievements — the blocks on a small synthetic bundle, the import reader, the demo generator.
   cd python && ../.venv/bin/python -m unittest tests.test_seo_wins      (no network, no database)"""
import csv, datetime, os, tempfile, unittest

from bmm.seowins import COMMANDS
from bmm.seowins import blocks
from bmm.seowins.core import Pack, band_of, delta

D0 = datetime.date(2026, 1, 1)
day = lambda i: (D0 + datetime.timedelta(days=i)).isoformat()


def bundle(**over):
    """180 days of data; period = the last 60 days, comparison = the 60 before, brief starts on day 120."""
    site, gsc, ga = [], [], []
    for i in range(180):
        up = 1.0 + (0.4 if i >= 120 else 0.0) + (i % 7) * 0.01
        tot, br = round(1000 * up), round(300 * up)
        site += [{"date": day(i), "segment": "total", "clicks": tot, "impressions": tot * 20, "position": 9.0},
                 {"date": day(i), "segment": "brand", "clicks": br, "impressions": br * 3, "position": 1.2}]
        gsc += [{"date": day(i), "is_brand": 1, "clicks": br - 10, "impressions": br * 3 - 30, "posw": (br * 3 - 30) * 1.2},
                {"date": day(i), "is_brand": 0, "clicks": tot - br - 90, "impressions": (tot - br) * 22, "posw": (tot - br) * 22 * 10.0}]
        ga += [{"date": day(i), "organic": 1, "sessions": tot * 1.1, "engaged_sessions": tot * 0.7, "key_events": round(tot * 0.02), "revenue": 0, "new_users": tot * 0.5, "users": tot, "leads": round(tot * 0.01)},
               {"date": day(i), "organic": 0, "sessions": 2000, "engaged_sessions": 1000, "key_events": 30, "revenue": 0, "new_users": 900, "users": 1800, "leads": 12}]
    kws = [{"keyword": "k%d" % j, "cluster": "c%d" % (j % 2), "kw_type": "non_brand", "volume": 1000, "cpc": None} for j in range(6)]
    start_end = {"k0": (12, 2), "k1": (8, 9), "k2": (None, 7), "k3": (4, None), "k4": (30, 15), "k5": (3, 3)}
    ranks = []
    for k, (a, b) in start_end.items():
        ranks += [{"keyword": k, "date": day(119), "position": a, "url": "/p", "source": "dataforseo"}, {"keyword": k, "date": day(178), "position": b, "url": "/p", "source": "dataforseo"},
                  {"keyword": k, "date": day(176), "position": 55.5, "url": "/g", "source": "gsc"}]
    qp = []
    for w in ("now", "before", "base"):
        qp += [{"w": w, "query": "k0", "page": "/p", "is_brand": 0, "clicks": 4000 if w == "now" else 2000, "impressions": 60000, "posw": 60000 * 5.0},
               {"w": w, "query": "other thing", "page": "/q", "is_brand": 0, "clicks": 1000, "impressions": 30000, "posw": 30000 * 9.0},
               {"w": w, "query": "brandname", "page": "/", "is_brand": 1, "clicks": 9000, "impressions": 20000, "posw": 20000 * 1.0}]
    inp = {"period": {"from": day(120), "to": day(179)}, "compare": {"from": day(60), "to": day(119)}, "baseline": {"from": day(60), "to": day(119)}, "yoy": None, "compare_mode": "prev",
           "brief": {"start": day(120), "end": day(179)}, "brand": "Brandname", "brand_terms": ["brandname"], "currency": "INR", "ads_currency": "INR",
           "site_daily": site, "gsc_daily": gsc, "ga4_daily": ga, "gsc_qp": qp, "ranks": ranks, "keywords": kws, "implicit_keywords": False,
           "paid_terms": [{"term": "k0", "kind": "search_term", "is_brand": 0, "spend": 5000, "clicks": 250, "cpc_min": 15, "cpc_max": 25},
                          {"term": "other stuff", "kind": "keyword", "is_brand": 0, "spend": 3000, "clicks": 100, "cpc_min": 25, "cpc_max": 35}],
           "authority": [], "ai": [], "work": [], "users": None, "market": [], "coverage": {"gsc_from": day(0), "gsc_to": day(179), "ga4_from": day(0), "ga4_to": day(179)},
           "site_source": "gsc", "pages_source": "query_rows"}
    inp.update(over)
    return inp


class Core(unittest.TestCase):
    def test_bands_and_delta(self):
        self.assertEqual([band_of(p) for p in (1, 3.4, 3.6, 10.4, 10.6, 20, 50.2, 100, None)], ["top3", "top3", "p4_10", "p4_10", "p11_20", "p11_20", "p21_50", "p51_100", "not_ranking"])
        self.assertEqual(delta(120, 100)["change"], 0.2)
        self.assertIsNone(delta(5, 0)["change"])            # a ratio with no base is null, never zero
        self.assertIsNone(delta(None, 10)["now"])

    def test_site_totals_are_the_grain(self):
        inp = bundle()
        v = blocks.visibility(Pack(inp))
        want = sum(r["clicks"] for r in inp["site_daily"] if r["segment"] == "total" and r["date"] >= day(120))
        self.assertEqual(v["source"], "site_totals")
        self.assertEqual(v["totals"]["clicks"]["vs_compare"]["now"], want)
        self.assertEqual(v["brand"]["clicks"]["vs_compare"]["now"] + v["non_brand"]["clicks"]["vs_compare"]["now"], want)
        self.assertEqual(v["significance"]["clicks"]["verdict"], "up")
        self.assertLess(v["significance"]["clicks"]["low"], v["significance"]["clicks"]["high"])

    def test_query_rows_stand_in_and_say_so(self):
        inp = bundle(site_daily=[])
        v = blocks.visibility(Pack(inp))
        want = sum(r["clicks"] for r in inp["gsc_daily"] if r["date"] >= day(120))
        self.assertEqual(v["source"], "query_rows")
        self.assertIn("undercounts", v["source_label"])
        self.assertEqual(v["totals"]["clicks"]["vs_compare"]["now"], want)
        self.assertEqual(v["brand"]["clicks"]["vs_compare"]["now"] + v["non_brand"]["clicks"]["vs_compare"]["now"], want)

    def test_short_windows_get_no_verdict(self):
        inp = bundle(period={"from": day(170), "to": day(179)}, compare={"from": day(160), "to": day(169)})
        s = blocks.visibility(Pack(inp))["significance"]["clicks"]
        self.assertEqual(s["verdict"], "too little data")
        self.assertIsNone(s["significant"])

    def test_no_data_in_the_period(self):
        inp = bundle(period={"from": "2024-01-01", "to": "2024-01-31"}, compare=None, baseline=None)
        out = blocks.run_all(Pack(inp))
        self.assertFalse(out["visibility"]["available"])
        self.assertIsNone(out["visibility"]["totals"])
        self.assertIn("Data is stored from", out["visibility"]["gaps"][0])
        self.assertFalse(out["rankings"]["available"])
        self.assertIsNone(out["rankings"]["page_one"]["now"])
        self.assertIsNone(out["traffic_value"]["media_value"]["value"])


class Rankings(unittest.TestCase):
    def setUp(self):
        self.r = blocks.rankings(Pack(bundle()))

    def test_bands_sum_to_the_tracked_set(self):
        r = self.r
        self.assertEqual(r["tracked"], 6)
        self.assertEqual(sum(b["start"] for b in r["bands"]), 6)
        self.assertEqual(sum(b["end"] for b in r["bands"]), 6)
        self.assertEqual((r["page_one"]["before"], r["page_one"]["now"]), (3, 4))
        self.assertEqual((r["top3"]["before"], r["top3"]["now"]), (1, 2))

    def test_tracker_reading_beats_the_search_console_average(self):
        self.assertEqual(self.r["sources"], {"dataforseo": 6})
        row = [x for x in self.r["rows"] if x["keyword"] == "k0"][0]
        self.assertEqual((row["before"], row["after"], row["change"], row["before_date"], row["after_date"]), (12, 2, 10, day(119), day(178)))

    def test_movers_and_fallers(self):
        m = self.r["movers"]
        names = lambda k: sorted(x["keyword"] for x in m[k])
        self.assertEqual(names("entered_top3"), ["k0"])
        self.assertEqual(names("entered_top10"), ["k0", "k2"])
        self.assertEqual(names("new_rankings"), ["k2"])
        self.assertEqual(names("fell"), ["k1", "k3"])           # a small slip and a lost ranking are both shown
        self.assertEqual(m["climbers"][0]["keyword"], "k4")
        self.assertEqual(self.r["counts"]["lost_ranking"], 1)


class Value(unittest.TestCase):
    def test_media_value_sits_in_its_range(self):
        mv = blocks.traffic_value(Pack(bundle()))["media_value"]
        self.assertEqual(mv["basis"], "estimated")
        self.assertLessEqual(mv["low"], mv["value"])
        self.assertLessEqual(mv["value"], mv["high"])
        exact = [t for t in mv["top"] if t["query"] == "k0"][0]
        self.assertEqual((exact["match"], exact["cpc"]), ("exact", 20.0))
        c = mv["coverage"]
        self.assertAlmostEqual(c["exact_clicks"] + c["nearest_clicks"] + c["cluster_clicks"] + c["average_clicks"] + c["tool_clicks"] + c["unvalued_clicks"], mv["non_brand_clicks"])

    def test_no_cpc_source_means_no_value(self):
        tv = blocks.traffic_value(Pack(bundle(paid_terms=[])))
        mv = tv["media_value"]
        self.assertIsNone(mv["value"])
        self.assertIsNone(mv["low"])
        self.assertTrue(mv["gap"])
        self.assertIn(mv["gap"], tv["gaps"])

    def test_ai_rates_carry_n(self):
        ai = [{"engine": "chatgpt", "run": day(125), "n": 10, "mentioned": 4, "cited": 1}, {"engine": "chatgpt", "run": day(170), "n": 10, "mentioned": 7, "cited": 3},
              {"engine": "gemini", "run": day(170), "n": 4, "mentioned": 1, "cited": 0}]
        a = blocks.ai(Pack(bundle(ai=ai)))
        g = [e for e in a["engines"] if e["engine"] == "chatgpt"][0]
        self.assertEqual((g["n"], g["mentions"], g["mention_rate"]), (20, 11, 0.55))
        self.assertLess(g["mention_ci"][0], 0.55)
        self.assertEqual(a["overall"]["n"], 24)
        self.assertNotEqual(g["verdict"], "up")                 # 4/10 → 7/10 is not a detectable change
        self.assertFalse(blocks.ai(Pack(bundle()))["available"])

    def test_ai_answers_read_after_the_period_are_shown_and_labelled(self):
        probe = lambda i, m: {"engine": "chatgpt", "prompt": "best k0?", "cluster": "c0", "stage": "consideration", "run": 1, "day": day(i), "mentioned": m, "cited": False, "competitors": [], "sources": []}
        late = [probe(185, True), probe(185, False)]                       # period ends on day 179; the run was on day 185
        a = blocks.ai(Pack(bundle(ai_rows=late)))
        self.assertTrue(a["available"] and a["late"])
        self.assertEqual((a["runs"], a["overall"]["n"], len(a["questions"])), ([day(185)], 2, 1))
        self.assertTrue(any("after it" in g for g in a["gaps"]))
        both = blocks.ai(Pack(bundle(ai_rows=[probe(170, True)] + late)))  # an answer inside the period wins; the later run waits
        self.assertEqual((both["runs"], both["late"]), ([day(170)], False))
        self.assertFalse(blocks.ai(Pack(bundle(ai_rows=[probe(179 + 29, True)])))["available"])   # beyond the 28 days

    def test_ai_not_measured_says_why(self):
        never = blocks.ai(Pack(bundle()))["gaps"][0]
        self.assertIn("has not been run", never)
        self.assertNotIn("key", never)
        stages = [{"key": "questions", "label": "Build the buyer questions", "status": "done", "detail": "10 built"},
                  {"key": "models", "label": "Check each engine's model", "status": "failed", "detail": "DataForSEO /v3/ai_optimization: Access denied"}]
        why = blocks.ai(Pack(bundle(ai_last_run={"status": "failed", "stages": stages, "started": day(185)})))["gaps"][0]
        self.assertIn("Check each engine's model — failed: DataForSEO /v3/ai_optimization: Access denied", why)
        self.assertIn("5 Jul 2026", why)
        self.assertIn("in progress", blocks.ai(Pack(bundle(ai_last_run={"status": "running", "stages": [], "started": day(185)})))["gaps"][0])

    def test_attribution_gives_no_read_below_the_minimum(self):
        pd = []
        for i in range(180):
            pd.append({"page": "https://x.example/busy", "date": day(i), "clicks": 40 + (25 if i >= 130 else 0), "impressions": 900, "posw": 900 * 6.0})
            if i % 30 == 0:
                pd.append({"page": "https://x.example/quiet", "date": day(i), "clicks": 1, "impressions": 20, "posw": 100})
        work = [{"id": 1, "done_on": day(130), "title": "Busy page rewrite", "workstream": "content", "page": "/busy", "keywords": []},
                {"id": 2, "done_on": day(130), "title": "Quiet page rewrite", "workstream": "content", "page": "https://x.example/quiet/", "keywords": []},
                {"id": 3, "done_on": day(172), "title": "Late change", "workstream": "content", "page": "/busy", "keywords": []},
                {"id": 4, "done_on": day(140), "title": "Template work", "workstream": "technical", "page": "", "keywords": []},
                {"id": 5, "done_on": None, "title": "Undated", "workstream": "", "page": "/busy", "keywords": []}]
        at = blocks.attribution(Pack(bundle(work=work, page_daily=pd)))
        st = {i["id"]: i for i in at["items"]}
        self.assertEqual([st[k]["status"] for k in (1, 2, 3, 4, 5)], ["read", "too_little", "too_recent", "no_page", "no_date"])
        self.assertAlmostEqual(st[1]["clicks"]["change"], 25 / 40.0)
        self.assertIn("rest of the site", st[1]["sentence"])
        for k in (2, 3, 4, 5):
            self.assertIsNone(st[k]["prepost"])
            self.assertNotIn("%", st[k]["sentence"])
        self.assertEqual(at["readable"], 1)


class Import(unittest.TestCase):
    def write(self, name, rows, bom=True):
        path = os.path.join(self.dir, name)
        with open(path, "w", newline="", encoding="utf-8-sig" if bom else "utf-8") as f:
            csv.writer(f).writerows(rows)
        return path

    def setUp(self):
        self.dir = tempfile.mkdtemp()

    def tearDown(self):
        import shutil
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_keyword_board(self):
        head = ["Keyword", "Status", "AI citation", "AI source", "Cluster", "Type", "Sub-tags", "Position before", "Position now", "Places gained (+) / lost (-)", "Ranking URL", "Clicks before", "Clicks now"]
        p = self.write("acme-keyword-board-60-days-2026-11-30.csv", [head, ["Best Scooter", "winning", "", "", "guides", "Non-brand", "", 14, 6, 8, "https://a.example/x", 1, 2], ["'=odd keyword", "lost", "", "", "", "", "", "", "", "", "", 0, 0]])
        r = COMMANDS["seowins_parse_import"]({"path": p})
        self.assertEqual(r["kind"], "keywords")
        self.assertEqual([k["keyword"] for k in r["keywords"]], ["best scooter", "=odd keyword"])
        self.assertEqual(r["keywords"][0]["cluster"], "guides")
        self.assertEqual(sorted((x["date"], x["position"]) for x in r["ranks"]), [("2026-10-01", 14.0), ("2026-11-30", 6.0)])
        self.assertTrue(all(x["source"] == "import" for x in r["ranks"]))

    def test_plain_list_without_a_date_keeps_positions_out(self):
        p = self.write("keywords.csv", [["Query", "Group", "Position"], ["a b", "g", 4], ["a b", "g", 5], ["c d", "", 9]], bom=False)
        r = COMMANDS["seowins_parse_import"]({"path": p})
        self.assertEqual((len(r["keywords"]), r["ranks"]), (2, []))
        self.assertTrue(any("no date" in n for n in r["notes"]))

    def test_work_plan(self):
        head = ["#", "Workstream", "Task", "Page / template", "Cluster", "Keywords", "Owner", "End month", "Status", "Why (finding)"]
        p = self.write("plan.csv", [head, [1, "Content", "Shipped thing", "https://a.example/p", "c", "k one, k two", "SEO", "2026-02", "done", "why"], [2, "Tech", "Later thing", "site-wide / template", "", "", "Dev", "2026-12", "planned", ""]])
        r = COMMANDS["seowins_parse_import"]({"path": p})
        self.assertEqual((r["kind"], len(r["work"])), ("work", 1))
        w = r["work"][0]
        self.assertEqual((w["done_on"], w["workstream"], w["keywords"], w["page"]), ("2026-02-28", "content", ["k one", "k two"], "https://a.example/p"))
        self.assertIn("end month", w["detail"])
        self.assertTrue(any("not marked done" in n for n in r["notes"]))

    def test_unknown_sheet(self):
        r = COMMANDS["seowins_parse_import"]({"path": self.write("x.csv", [["a", "b"], [1, 2]])})
        self.assertEqual(r["kind"], "unknown")


class Demo(unittest.TestCase):
    def test_demo_is_deterministic_and_has_fallers(self):
        a = COMMANDS["seowins_demo"]({"start": "2026-06-01", "end": "2026-11-30"})
        b = COMMANDS["seowins_demo"]({"start": "2026-06-01", "end": "2026-11-30"})
        self.assertEqual(a["ranks"][:50], b["ranks"][:50])
        self.assertGreaterEqual(len(a["keywords"]), 100)
        self.assertEqual(len(set(k["keyword"] for k in a["keywords"])), len(a["keywords"]))
        first = {r["keyword"]: r["position"] for r in a["ranks"] if r["date"] == "2026-06-01"}
        last = {r["keyword"]: r["position"] for r in a["ranks"] if r["date"] == "2026-11-30"}
        self.assertTrue(any(first[k] and (last[k] is None or last[k] > first[k]) for k in first))
        self.assertTrue(all(p["source"] == "demo" for p in a["ai_probes"]))
        self.assertTrue(all(p["at"] for p in a["ai_probes"]))


if __name__ == "__main__":
    unittest.main()
