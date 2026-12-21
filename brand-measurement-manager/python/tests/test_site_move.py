"""Website movement and audience: statistics rules, flow reconciliation, behaviour, funnel, search intent, demo breakdowns."""
import csv
import os
import tempfile
import unittest

from bmm import sitemove as M
from bmm import whois as W
from bmm.sitemove import _stats as S


def write(header, rows):
    fd, path = tempfile.mkstemp(suffix=".csv")
    with os.fdopen(fd, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)
    return path


def empty():
    fd, path = tempfile.mkstemp(suffix=".csv")
    with os.fdopen(fd, "w") as f:
        f.write("\n")
    return path


class Stats(unittest.TestCase):
    def test_rate_under_385_is_not_quoted(self):
        r = S.rate(200, 384)
        self.assertIsNone(r["value"])
        self.assertFalse(r["quoted"])
        self.assertIn("384", r["note"])
        r = S.rate(200, 385)
        self.assertTrue(r["quoted"])
        self.assertAlmostEqual(r["value"], 200 / 385)
        self.assertTrue(r["low"] < r["value"] < r["high"])

    def test_two_prop(self):
        self.assertEqual(S.two_prop(700, 1000, 500, 1000)["verdict"], "above")
        self.assertEqual(S.two_prop(300, 1000, 500, 1000)["verdict"], "below")
        same = S.two_prop(500, 1000, 505, 1000)
        self.assertEqual(same["verdict"], "same")
        self.assertFalse(same["significant"])
        self.assertTrue(same["low"] < 0 < same["high"])
        self.assertEqual(S.two_prop(10, 20, 500, 1000)["verdict"], "thin")

    def test_index_is_100_at_the_average(self):
        self.assertAlmostEqual(S.index(100, 1000, 1000, 10000)["value"], 100.0)
        self.assertAlmostEqual(S.index(300, 1000, 1000, 10000)["value"], 300.0)
        self.assertIsNone(S.index(10, 100, 1000, 10000)["value"])

    def test_delta(self):
        d = S.delta(120, 100)
        self.assertAlmostEqual(d["change"], 0.2)
        self.assertIsNone(S.delta(5, None)["change"])
        self.assertIsNone(S.delta(5, 0)["change"])


PATHS = ["side", "source", "landing_page", "step", "from_page", "to_page", "sessions", "conversions"]


def path_rows(side="now", scale=1):
    # exact paths: 1000 enter on /, 600 on /s2
    return [
        [side, "bigquery", "/", 1, "/", "(exit)", 400 * scale, 0],
        [side, "bigquery", "/", 1, "/", "/s2", 600 * scale, 30],
        [side, "bigquery", "/", 2, "/s2", "(exit)", 350 * scale, 0],
        [side, "bigquery", "/", 2, "/s2", "/book", 250 * scale, 30],
        [side, "bigquery", "/", 3, "/book", "(exit)", 250 * scale, 30],
        [side, "bigquery", "/s2", 1, "/s2", "(exit)", 450 * scale, 0],
        [side, "bigquery", "/s2", 1, "/s2", "/book", 150 * scale, 20],
        [side, "bigquery", "/s2", 2, "/book", "(exit)", 150 * scale, 20],
    ]


class Flow(unittest.TestCase):
    def run_flow(self, rows):
        pages = write(["page_path", "page_type"], [["/", "home"], ["/s2", "product"], ["/book", "form"]])
        return M.flow({"paths": write(PATHS, rows), "pages": pages})

    def test_reconciles(self):
        rows = path_rows()
        out = self.run_flow(rows)
        total = sum(r[6] for r in rows)
        exits = sum(r[6] for r in rows if r[5] == "(exit)")
        self.assertTrue(out["exact"])
        for key in ("page", "type"):
            v = out[key]
            self.assertAlmostEqual(v["totals"]["links"], total)
            self.assertAlmostEqual(sum(l["value"] for l in v["links"]) + v["totals"]["beyond"], total)
            self.assertAlmostEqual(v["totals"]["exits"], exits)
            self.assertAlmostEqual(v["totals"]["entries"], 1600)
            self.assertTrue(all(l["source"] != l["target"] for l in v["links"]))
        self.assertAlmostEqual(out["page"]["totals"]["entry_exit_rate"]["value"], 850 / 1600)
        e = {x["page"]: x for x in out["page"]["entries"]}
        self.assertAlmostEqual(e["/"]["sessions"], 1000)
        self.assertEqual(e["/"]["top_next"], "/s2")
        self.assertAlmostEqual(e["/"]["top_next_share"], 0.6)
        self.assertEqual({x["page"] for x in out["type"]["entries"]}, {"home", "product"})
        self.assertIsNone(out["compare"]["entries"]["before"])

    def test_compare(self):
        out = self.run_flow(path_rows() + path_rows("before", 0.5))
        self.assertAlmostEqual(out["compare"]["entries"]["before"], 800)
        self.assertAlmostEqual(out["compare"]["entries"]["change"], 1.0)

    def test_routes_to_a_key_event(self):
        out = self.run_flow(path_rows())
        top = out["page"]["before_key_event"][0]
        self.assertEqual(top["path"][-1], "/book")
        self.assertGreater(top["conversions"], 0)

    def test_empty(self):
        out = M.flow({"paths": empty(), "pages": empty()})
        self.assertIsNone(out["page"])
        self.assertIsNone(out["type"])


ROWS = ["side", "channel", "device", "landing_page", "sessions", "engaged_sessions", "users", "new_users", "views", "key_events", "engagement_seconds"]


class Behaviour(unittest.TestCase):
    def run_b(self, rows):
        return M.behaviour({"rows": write(ROWS, rows), "hourly": empty(), "new_returning": empty(),
                            "pages": write(["page_path", "page_type"], [["/", "home"], ["/s2", "product"]])})

    def test_profiles(self):
        out = self.run_b([
            ["now", "Organic Search", "mobile", "/", 4000, 2800, 3500, 2000, 12000, 120, 300000],
            ["now", "Paid Social", "mobile", "/s2", 6000, 2400, 5800, 5000, 9000, 60, 150000],
            ["now", "Referral", "desktop", "/", 100, 90, 90, 50, 400, 9, 9000],
            ["before", "Organic Search", "mobile", "/", 5050, 3000, 4000, 2000, 12000, 100, 300000],
        ])
        self.assertAlmostEqual(out["totals"]["sessions"]["now"], 10100)
        self.assertAlmostEqual(out["totals"]["sessions"]["change"], 1.0)
        self.assertAlmostEqual(out["totals"]["engaged_rate"]["now"], 5290 / 10100)
        ch = {r["key"]: r for r in out["by_channel"]}
        self.assertAlmostEqual(sum(r["sessions"] for r in out["by_channel"]), 10100)
        self.assertEqual(ch["Organic Search"]["engaged_vs_site"]["verdict"], "above")
        self.assertEqual(ch["Paid Social"]["engaged_vs_site"]["verdict"], "below")
        self.assertIsNone(ch["Referral"]["engaged_rate"]["value"])        # 100 sessions: flagged, not quoted
        self.assertFalse(ch["Referral"]["engaged_rate"]["quoted"])
        self.assertEqual({r["key"] for r in out["by_landing_type"]}, {"home", "product"})
        self.assertFalse(out["heatmap"]["available"])
        self.assertTrue(any("hour" in g.lower() for g in out["gaps"]))

    def test_empty(self):
        out = M.behaviour({"rows": empty(), "hourly": empty(), "new_returning": empty(), "pages": empty()})
        self.assertIsNone(out["totals"]["sessions"]["now"])
        self.assertEqual(out["by_channel"], [])

    def test_funnel_and_paid_empty(self):
        f = M.funnel({"rows": empty(), "page_views": empty(), "events": empty(), "pages": empty()})
        self.assertEqual(f["steps"], [])
        p = M.paid_vs_organic({"rows": empty(), "campaigns": empty()})
        self.assertEqual(p["groups"], [])

    def test_funnel_steps(self):
        f = M.funnel({
            "rows": write(["side", "channel", "sessions", "engaged_sessions", "key_events"], [["now", "Direct", 10000, 6000, 200]]),
            "page_views": write(["side", "channel", "page_path", "sessions", "views"], [["now", "Direct", "/s2", 3000, 4000], ["now", "Direct", "/s2/price", 2000, 2500], ["now", "Direct", "/", 8000, 9000]]),
            "events": write(["side", "channel", "event_name", "count"], [["now", "Direct", "form_start", 700], ["now", "Direct", "page_view", 99999]]),
            "pages": write(["page_path", "page_type"], [["/", "home"], ["/s2", "product"], ["/s2/price", "pricing"]]),
        })
        s = {x["key"]: x for x in f["steps"]}
        self.assertEqual([x["key"] for x in f["steps"]], ["sessions", "engaged", "reached", "started", "key_event"])
        self.assertAlmostEqual(s["sessions"]["now"], 10000)
        self.assertAlmostEqual(s["reached"]["now"], 3000)          # the floor: the busiest single product or pricing page
        self.assertAlmostEqual(s["reached"]["high"], 5000)
        self.assertEqual(s["reached"]["basis"], "estimated")
        self.assertAlmostEqual(s["started"]["now"], 700)
        self.assertAlmostEqual(s["key_event"]["of_sessions"], 0.02)


class Who(unittest.TestCase):
    def test_classify(self):
        b = ["voltra"]
        self.assertEqual(W.classify_query("voltra s2 price", b), "brand")
        self.assertEqual(W.classify_query("electric scooter price", b), "transactional")
        self.assertEqual(W.classify_query("ather vs ola", b), "commercial")
        self.assertEqual(W.classify_query("electric scooter showroom near me", b), "local")
        self.assertEqual(W.classify_query("how does regenerative braking work", b), "informational")
        self.assertEqual(W.action_kind("click_to_call"), "call")
        self.assertIsNone(W.action_kind("page_view"))

    def test_search_intent_adds_up(self):
        gsc = write(["side", "query", "clicks", "impressions", "pos_w"],
                    [["now", "voltra", 500, 4000, 4400], ["now", "best electric scooter", 120, 9000, 54000], ["now", "scooter dealers near me", 40, 900, 2700],
                     ["now", "what is an ev", 15, 3000, 30000], ["before", "voltra", 400, 3500, 3850]])
        out = W.intent({"cells": empty(), "events": empty(), "gsc": gsc, "geo": empty(), "site": {"now": {"sessions": 0, "engaged_sessions": 0, "key_events": 0}}, "brand_terms": ["voltra"]})
        s = out["search"]
        self.assertAlmostEqual(sum(x["clicks"] for x in s["intents"]), 675)
        self.assertAlmostEqual(s["total_clicks"], 675)
        self.assertAlmostEqual(sum(x["click_share"] or 0 for x in s["intents"]), 1.0)
        brand = [x for x in s["intents"] if x["key"] == "brand"][0]
        self.assertAlmostEqual(brand["clicks_change"], 0.25)
        self.assertAlmostEqual(brand["position"], 1.1)
        self.assertFalse(out["tiers"]["available"])

    def test_demographics_shares_and_threshold(self):
        demo = write(["side", "dim", "val", "sessions", "users", "new_users", "engaged_sessions", "engagement_seconds", "views", "key_events"],
                     [["now", "age", "25-34", 3000, 2500, 1000, 1800, 90000, 7000, 60], ["now", "age", "18-24", 2000, 1800, 900, 800, 40000, 4000, 20], ["now", "age", "65+", 100, 90, 40, 60, 3000, 200, 2]])
        out = W.demographics({"demo": demo, "ads": empty(), "site": {"now": {"sessions": 10000, "engaged_sessions": 6000, "key_events": 200}}})
        t = out["dims"]["age"]
        self.assertTrue(t["available"])
        self.assertAlmostEqual(t["coverage"], 0.51)
        self.assertLessEqual(sum(r["share"] for r in t["rows"]), 1.0 + 1e-9)
        rows = {r["val"]: r for r in t["rows"]}
        self.assertAlmostEqual(rows["25-34"]["engaged_index"]["value"], 100.0)
        self.assertAlmostEqual(rows["25-34"]["key_index"]["value"], 100.0)
        self.assertIsNone(rows["65+"]["key_index"]["value"])
        self.assertFalse(out["dims"]["gender"]["available"])
        self.assertTrue(out["gaps"])

    def test_demo_never_exceeds_totals(self):
        ga4, ads = [], []
        for m in ("2026-06-01", "2026-07-01"):
            for ch, s in (("Paid Social", 9000), ("Organic Search", 6000), ("Direct", 3000)):
                for dev, f in (("mobile", 0.7), ("desktop", 0.3)):
                    for city in ("Bengaluru", "Chennai", "Kochi"):
                        n = s * f / 3
                        ga4.append([m, ch, dev, city, n, n * 0.9, n * 0.6, n * 0.55, n * 40, n * 2.4, n * 0.02])
            ads.append([m, "meta", "act_1", "TOFU_Reach", 100000, 2000000, 20000, 50, 60, 0])
        out = W.demo({"ga4": write(["month", "channel", "device", "city", "sessions", "users", "new_users", "engaged_sessions", "engagement_seconds", "views", "key_events"], ga4),
                      "ads": write(["month", "platform", "account_id", "campaign", "spend", "impressions", "clicks", "leads", "conversions", "revenue"], ads)})
        site = 18000.0
        tot = {}
        for r in out["ga4_demo"]:
            self.assertLessEqual(r["engaged_sessions"], r["sessions"] + 1e-6)
            if r["channel"] == "" and r["dim"] != "interest":
                tot[(r["month"], r["dim"])] = tot.get((r["month"], r["dim"]), 0) + r["sessions"]
            if r["dim"] == "interest":
                self.assertLessEqual(r["sessions"], site + 1e-6)
        self.assertTrue(tot)
        for k, v in tot.items():
            self.assertLessEqual(v, site + 0.01, k)
        for d in ("age", "gender", "city", "device", "new_returning", "interest"):
            self.assertTrue(any(r["dim"] == d for r in out["ga4_demo"]), d)
        imp = {}
        for r in out["ad_demo"]:
            imp[(r["month"], r["dim"])] = imp.get((r["month"], r["dim"]), 0) + r["impressions"]
        self.assertTrue(imp)
        for k, v in imp.items():
            self.assertLessEqual(v, 2000000 + 0.01, k)
        again = W.demo({"ga4": write(["month", "channel", "device", "city", "sessions", "users", "new_users", "engaged_sessions", "engagement_seconds", "views", "key_events"], ga4),
                        "ads": write(["month", "platform", "account_id", "campaign", "spend", "impressions", "clicks", "leads", "conversions", "revenue"], ads)})
        self.assertEqual(out["ga4_demo"], again["ga4_demo"])


if __name__ == "__main__":
    unittest.main()
