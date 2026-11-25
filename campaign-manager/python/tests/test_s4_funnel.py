"""S4 first-party funnel — hand-checked funnel maths, zero denominators, empty input, grain handling.
Run:  cd python && ../.venv/bin/python -m unittest tests.test_s4_funnel -v      (no network)"""
import math
import unittest

from pcm.funnel import COMMANDS
from pcm.funnel.analyze import analyze, brand_terms, is_brand, intent_of, build_funnel, _n
from pcm.funnel.stats import rate, wilson, two_prop_z, welch_z, change, shrunk


def ga(date, sessions, engaged, key_events, leads, hour=None, channel="Direct", device="mobile", city="Pune", lp="/", users=None, new_users=None, purchases=0):
    return {"date": date, "hour": hour, "channel": channel, "device": device, "city": city, "landing_page": lp, "sessions": sessions,
            "engaged_sessions": engaged, "key_events": key_events, "leads": leads, "purchases": purchases, "revenue": purchases * 100,
            "users": sessions if users is None else users, "new_users": 0 if new_users is None else new_users}


def gsc(date, query, clicks, impressions, position):
    return {"date": date, "query": query, "clicks": clicks, "impressions": impressions, "position": position}


BASE = {
    "brand": "Acme", "today": "2026-03-10", "period": {"start": "2026-03-01", "end": "2026-03-31"},
    "ga4": [ga("2026-03-05", 1000, 400, 100, 20, channel="Paid Social", device="mobile", city="Pune", lp="/a", users=900, new_users=800),
            ga("2026-03-06", 500, 300, 90, 30, channel="Organic Search", device="desktop", city="Kochi", lp="/b", users=450, new_users=300)],
    "gsc": [gsc("2026-03-05", "acme scooter", 40, 400, 1.5), gsc("2026-03-05", "best electric scooter", 10, 1000, 8)],
}


def wilson_ref(k, n, z=1.959964):
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return c - h, c + h


class Stats(unittest.TestCase):
    def test_zero_denominators_are_absent_not_zero(self):
        self.assertIsNone(rate(5, 0))
        self.assertIsNone(rate(0, 0))
        self.assertIsNone(rate(5, None))
        self.assertEqual(rate(0, 10), 0.0)          # a measured zero stays a zero
        self.assertEqual(wilson(1, 0), (None, None))
        self.assertEqual(wilson(12, 10), (None, None))   # not a proportion
        self.assertIsNone(two_prop_z(1, 0, 1, 10))
        self.assertIsNone(two_prop_z(0, 10, 0, 10))      # pooled rate 0 → no test
        self.assertIsNone(change(10, 0))
        self.assertIsNone(welch_z([1], [2, 3]))
        self.assertIsNone(welch_z([2, 2], [2, 2]))

    def test_hand_checked_values(self):
        lo, hi = wilson(50, 1500)
        rlo, rhi = wilson_ref(50, 1500)
        self.assertAlmostEqual(lo, rlo, places=12)
        self.assertAlmostEqual(hi, rhi, places=12)
        self.assertAlmostEqual(lo, 0.02537, places=4)
        self.assertAlmostEqual(hi, 0.04370, places=4)
        # p1 = .02, p2 = .06, pooled = 50/1500; se = sqrt(p(1-p)(1/1000 + 1/500))
        p = 50 / 1500
        self.assertAlmostEqual(two_prop_z(20, 1000, 30, 500), (0.02 - 0.06) / math.sqrt(p * (1 - p) * (1 / 1000 + 1 / 500)), places=12)
        self.assertAlmostEqual(change(150, 100), 0.5)
        self.assertAlmostEqual(shrunk(2, 12, 0.02, 200), (2 + 4) / 212)
        self.assertAlmostEqual(welch_z([10, 12, 14], [1, 2, 3]), (12 - 2) / math.sqrt(4 / 3 + 1 / 3), places=12)

    def test_indian_grouping(self):
        self.assertEqual([_n(x) for x in (0, 999, 1000, 123456, 1234567, -45000)], ["0", "999", "1,000", "1,23,456", "12,34,567", "-45,000"])


class Funnel(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.a = analyze(BASE)

    def test_registered(self):
        self.assertIn("funnel_analyze", COMMANDS)

    def test_window_and_stages(self):
        a = self.a
        self.assertTrue(a["has_data"])
        self.assertEqual((a["window"]["from"], a["window"]["to"], a["window"]["basis"]), ("2026-03-01", "2026-03-06", "campaign_to_date"))
        f = {s["key"]: s for s in a["funnel"]}
        self.assertEqual([s["key"] for s in a["funnel"]], ["search_impressions", "search_clicks", "sessions", "engaged_sessions", "key_events", "leads"])
        self.assertEqual([s["value"] for s in a["funnel"]], [1400, 50, 1500, 700, 190, 50])
        self.assertAlmostEqual(f["search_clicks"]["rate"], 50 / 1400)
        self.assertIsNone(f["sessions"]["rate"])                 # search clicks → sessions is not a conversion step
        self.assertFalse(f["sessions"]["comparable"])
        self.assertAlmostEqual(f["engaged_sessions"]["rate"], 700 / 1500)
        self.assertAlmostEqual(f["key_events"]["rate"], 190 / 700)
        self.assertAlmostEqual(f["leads"]["rate"], 50 / 190)
        self.assertEqual(f["engaged_sessions"]["drop"], 800)
        self.assertEqual(f["leads"]["drop"], 140)
        self.assertNotIn("purchases", f)                          # no purchases recorded → stage absent, not zero
        self.assertAlmostEqual(a["rates"]["lead_rate"], 50 / 1500)
        self.assertEqual((a["leak"]["from"], a["leak"]["to"], a["leak"]["lost"]), ("key_events", "leads", 140))

    def test_breakdowns_and_search(self):
        a = self.a
        ch = {r["label"]: r for r in a["breakdowns"]["channel"]}
        self.assertAlmostEqual(ch["Paid Social"]["lead_rate"], 0.02)
        self.assertAlmostEqual(ch["Organic Search"]["lead_rate"], 0.06)
        self.assertAlmostEqual(ch["Paid Social"]["share"], 1000 / 1500)
        s = a["search"]["current"]
        self.assertEqual((s["brand"]["clicks"], s["non_brand"]["clicks"], s["non_brand"]["impressions"]), (40, 10, 1000))
        self.assertAlmostEqual(s["brand_click_share"], 0.8)
        self.assertAlmostEqual(s["brand"]["ctr"], 0.1)
        self.assertIsNone(a["search"]["previous"])                # no previous 30 days stored → absent
        self.assertFalse(a["heatmap"]["available"])               # daily-only data
        self.assertFalse(a["trend"]["previous_available"])
        self.assertTrue(all(m["previous"] is None and m["change"] is None for m in a["trend"]["metrics"]))

    def test_bucket_sizes(self):
        b = {x["key"]: x for x in self.a["buckets"]}
        self.assertEqual(b["visitors_30d"]["size"], 1500)
        self.assertEqual(b["engaged_no_lead_30d"]["size"], 650)      # 700 engaged − 50 leads
        self.assertEqual(b["engaged_no_lead_30d"]["basis"], "estimated")
        self.assertEqual(b["bounced_30d"]["size"], 800)              # 1500 − 700
        self.assertEqual(b["paid_social_30d"]["size"], 1000)
        self.assertEqual(b["organic_search_30d"]["size"], 500)
        self.assertEqual(b["returning_30d"]["size"], 250)            # 1350 users − 1100 new
        self.assertEqual(b["hot_7d"]["size"], 140)                   # 190 key events − 50 leads
        self.assertEqual(b["leads_90d"]["size"], 50)
        self.assertEqual(b["search_nonbrand_gap_30d"]["size"], 990)  # 1000 impressions − 10 clicks
        self.assertEqual(b["search_brand_30d"]["size"], 40)
        self.assertEqual(b["visitors_30d"]["users_upper"], 1350)
        for x in self.a["buckets"]:
            self.assertTrue(x["definition"] and x["stage"] and x["platforms"] and isinstance(x["expected"], str))
            self.assertIn(x["basis"], ("observed", "estimated"))
            self.assertIn("Stored data covers", x["definition"]) if x.get("days_covered") is not None else None

    def test_activation_arithmetic(self):
        acts = {x["id"]: x for x in self.a["activation"]}
        v = acts["visitors_30d:google"]
        lo, hi = wilson_ref(50, 1500)
        self.assertAlmostEqual(v["expected"]["low"], 1500 * 0.05 * lo, places=9)
        self.assertAlmostEqual(v["expected"]["high"], 1500 * 0.15 * hi, places=9)
        self.assertAlmostEqual(v["expected"]["mid"], 1500 * 0.10 * (50 / 1500), places=9)   # = 5.0
        self.assertEqual(v["basis"], "estimated")
        self.assertIn("[assumed]", v["arithmetic"])
        self.assertIn("50 ÷ 1,500", v["arithmetic"])
        e = acts["engaged_no_lead_30d:meta"]
        lo, hi = wilson_ref(50, 700)
        self.assertAlmostEqual(e["expected"]["low"], 650 * 0.05 * lo, places=9)
        g = acts["search_nonbrand_gap_30d:google"]                   # 990 × share × 1% CTR × organic-search lead rate (30/500)
        self.assertAlmostEqual(g["expected"]["mid"], 990 * 0.20 * 0.01 * 0.06, places=9)
        self.assertIsNone(acts["leads_90d:meta"]["expected"])        # no measured basis → not projected
        mids = [x["expected"]["mid"] for x in self.a["activation"] if x["expected"]]
        self.assertEqual(mids, sorted(mids, reverse=True))           # ordered by expected impact
        self.assertEqual([x["priority"] for x in self.a["activation"]], list(range(1, len(self.a["activation"]) + 1)))

    def test_custom_assumptions_scale_the_range(self):
        a = analyze(dict(BASE, assumptions={"return_share": [0.10, 0.30]}))
        v = {x["id"]: x for x in a["activation"]}["visitors_30d:google"]
        self.assertAlmostEqual(v["expected"]["mid"], 1500 * 0.20 * (50 / 1500), places=9)
        self.assertEqual(a["assumptions"]["return_share"], {"low": 0.10, "high": 0.30, "basis": "assumed"})


class Edges(unittest.TestCase):
    def test_empty_input(self):
        for inp in ({}, {"ga4": [], "gsc": []}, {"ga4": {"columns": ["date", "sessions"], "rows": []}}, {"ga4": [{"date": "not a date", "sessions": 5}]}):
            a = analyze(inp)
            self.assertFalse(a["has_data"])
            self.assertEqual((a["funnel"], a["buckets"], a["activation"], a["insights"]), ([], [], [], []))
            self.assertTrue(a["reason"])

    def test_zero_denominator_stages(self):
        a = analyze({"brand": "Acme", "ga4": [ga("2026-03-05", 200, 0, 0, 0)]})
        f = {s["key"]: s for s in a["funnel"]}
        self.assertEqual(f["engaged_sessions"]["rate"], 0.0)     # 0 of 200 is a measured 0
        self.assertIsNone(f["leads"]["rate"])                    # 0 of 0 engaged sessions is absent
        self.assertNotIn("key_events", f)                        # no key events anywhere → stage omitted and said so
        self.assertTrue(any("key events" in n.lower() for n in a["notes"]))
        self.assertEqual(a["rates"]["lead_rate"], 0.0)
        self.assertIsNone(a["rates"]["lead_per_engaged"])
        self.assertIsNone(a["rates"]["ctr"])
        self.assertFalse(a["search"]["available"])
        self.assertTrue(all(x["expected"] is None or x["expected"]["high"] >= 0 for x in a["activation"]))

    def test_gsc_only(self):
        a = analyze({"brand": "Acme", "gsc": BASE["gsc"]})
        self.assertTrue(a["has_data"])
        self.assertEqual([s["key"] for s in a["funnel"]], ["search_impressions", "search_clicks"])
        self.assertEqual(a["buckets"], [])
        self.assertTrue(any("GA4 is not connected" in n for n in a["notes"]))

    def test_columnar_input_equals_dict_input(self):
        cols = list(BASE["ga4"][0].keys())
        col = analyze(dict(BASE, ga4={"columns": cols, "rows": [[r[c] for c in cols] for r in BASE["ga4"]]}))
        self.assertEqual([s["value"] for s in col["funnel"]], [1400, 50, 1500, 700, 190, 50])

    def test_hourly_rows_win_over_daily_for_the_same_date(self):
        rows = [ga("2026-03-05", 1000, 400, 100, 20),                      # daily copy of the same day → must be ignored
                ga("2026-03-05", 60, 30, 5, 2, hour=9), ga("2026-03-05", 40, 10, 5, 1, hour=10),
                ga("2026-03-04", 300, 150, 30, 6)]
        a = analyze({"brand": "Acme", "ga4": rows})
        f = {s["key"]: s["value"] for s in a["funnel"]}
        self.assertEqual((f["sessions"], f["leads"]), (400, 9))             # 100 hourly + 300 daily, not 1,400
        self.assertTrue(any("both hourly and daily" in n for n in a["notes"]))
        self.assertTrue(a["heatmap"]["available"])
        self.assertEqual(sorted((c["dow"], c["hour"], c["sessions"]) for c in a["heatmap"]["cells"]), [("Thu", 9, 60.0), ("Thu", 10, 40.0)])
        self.assertTrue(a["window"]["includes_partial_day"])               # latest day has hours only up to 10

    def test_trend_whole_weeks_and_small_sample_flag(self):
        import datetime
        d0 = datetime.date(2026, 1, 1)
        rows = [ga((d0 + datetime.timedelta(days=i)).isoformat(), 1000 if i < 14 else 1500, 500 if i < 14 else 750, 50, 2 if i < 14 else 3) for i in range(28)]
        a = analyze({"brand": "Acme", "ga4": rows, "period": {"start": "2026-01-15", "end": "2026-02-28"}})
        t = {m["key"]: m for m in a["trend"]["metrics"] + a["trend"]["rates"]}
        self.assertEqual(a["trend"]["days"], 14)
        self.assertEqual((t["sessions"]["current"], t["sessions"]["previous"]), (21000, 14000))
        self.assertAlmostEqual(t["sessions"]["change"], 0.5)
        self.assertIsNone(t["sessions"]["z"])                    # constant daily values → zero variance → no test, not a fake "significant"
        self.assertFalse(t["sessions"]["significant"])
        self.assertAlmostEqual(t["lead_rate"]["current"], 42 / 21000)
        self.assertFalse(t["lead_rate"]["significant"])          # 0.2% vs 0.2% — no change

    def test_sharp_drop_detected_and_quiet_when_stable(self):
        import datetime
        d0 = datetime.date(2026, 2, 1)
        rows = []
        for i in range(9):
            for h in range(24):
                last_day = i == 8
                rows.append(ga((d0 + datetime.timedelta(days=i)).isoformat(), 100, 50, 10, 1 if last_day and h % 4 else (0 if last_day else 4), hour=h))
        a = analyze({"brand": "Acme", "ga4": rows})
        d = a["rate_drops"]["drops"]
        self.assertEqual(len([x for x in d if x["segment"] is None]), 1)     # one line per segment, not one per rate
        top = [x for x in d if x["segment"] is None][0]
        self.assertEqual(top["key"], "lead_rate")
        self.assertAlmostEqual(top["baseline_rate"], 0.04)
        self.assertAlmostEqual(top["recent_rate"], 18 / 2400)
        self.assertLess(top["change"], -0.3)
        stable = analyze({"brand": "Acme", "ga4": [dict(r, leads=4) for r in rows]})
        self.assertEqual(stable["rate_drops"]["drops"], [])


class Brand(unittest.TestCase):
    def test_brand_terms(self):
        self.assertEqual(brand_terms("Voltra Motors", "https://voltramotors.example"), ["voltra", "voltramotors"])
        t = brand_terms("Voltra Motors")
        self.assertTrue(is_brand("voltra s2 price", t))
        self.assertTrue(is_brand("voltramotors showroom", t))
        self.assertFalse(is_brand("electric scooter motors", t))          # the generic word 'motors' is not a brand term
        self.assertFalse(is_brand("array of scooters", brand_terms("Ray")))    # short terms need a word boundary
        self.assertTrue(is_brand("ray scooters", brand_terms("Ray")))
        self.assertEqual(brand_terms(""), [])

    def test_intents(self):
        self.assertEqual(intent_of("electric scooter price"), "Transactional")
        self.assertEqual(intent_of("ather vs ola"), "Comparison")
        self.assertEqual(intent_of("how to charge electric scooter"), "Informational")
        self.assertEqual(intent_of("electric scooter"), "Other / generic")

    def test_funnel_builder_without_search(self):
        f = build_funnel({"sessions": 10, "engaged_sessions": 5, "key_events": 0, "leads": 1, "purchases": 0}, {"impressions": 0, "clicks": 0}, True, False, None, False, False)
        self.assertEqual([s["key"] for s in f], ["sessions", "engaged_sessions", "leads"])
        self.assertIsNone(f[0]["rate"])
        self.assertTrue(f[0]["comparable"])
        self.assertAlmostEqual(f[2]["rate"], 0.2)


if __name__ == "__main__":
    unittest.main()
