"""Slice C — audience stage: tier derivation, funnel rates, overlap rules, and the whole command on a tiny fixture.
Run:  cd python && ../.venv/bin/python -m unittest tests.test_c_audience tests.test_c_models"""
import csv, os, tempfile, unittest

import pandas as pd

from pam.audience import run
from pam.audience import segments as seg
from pam.audience.funnel import build_funnel, labels_for
from pam.audience.tiers import derive_tiers, mix, score_users


def frame(rows):
    cols = ["sessions", "engaged_sessions", "key_events", "users", "new_users", "engagement_seconds", "eval_signal"]
    return pd.DataFrame(rows, columns=cols)


class Tiers(unittest.TestCase):
    def test_hand_checked_split(self):
        # five campaign-days, each 100 sessions, 60 engaged, 10 key events → 40 bounced, 10 high intent, 50 to split.
        # only signal: evaluation views per session = 0, .25, .5, .75, 1 → the brand's q25 = .25, q75 = .75
        # → positions 0, 0, .5, 1, 1 → evaluating 0, 0, 25, 50, 50
        d, info = derive_tiers(frame([[100, 60, 10, 0, 0, 0, e] for e in (0, 25, 50, 75, 100)]))
        self.assertEqual(info["signals_used"], ["eval_rate"])
        self.assertEqual(sorted(info["signals_missing"]), ["engaged_seconds", "return_rate"])
        self.assertAlmostEqual(info["cutoffs"]["eval_rate"]["q25"], 0.25)
        self.assertAlmostEqual(info["cutoffs"]["eval_rate"]["q75"], 0.75)
        self.assertEqual(d["bounced"].tolist(), [40.0] * 5)
        self.assertEqual(d["high_intent"].tolist(), [10.0] * 5)
        self.assertEqual(d["evaluating"].tolist(), [0.0, 0.0, 25.0, 50.0, 50.0])
        self.assertEqual(d["browsing"].tolist(), [50.0, 50.0, 25.0, 0.0, 0.0])
        # the four tiers always add back to the sessions
        self.assertEqual((d["bounced"] + d["browsing"] + d["evaluating"] + d["high_intent"]).tolist(), [100.0] * 5)

    def test_key_events_capped_and_engaged_capped(self):
        d, _ = derive_tiers(frame([[100, 20, 50, 0, 0, 0, 10], [50, 80, 0, 0, 0, 0, 10]]))
        self.assertEqual(d["high_intent"].tolist(), [20.0, 0.0])      # never more high-intent sessions than engaged sessions
        self.assertEqual(d["bounced"].tolist(), [80.0, 0.0])          # engaged sessions capped at sessions

    def test_two_signals_average(self):
        # eval rate positions 0 and 1; engagement-time positions 1 and 0 → both days split the remainder 50/50
        d, info = derive_tiers(frame([[100, 50, 0, 0, 0, 50 * 10, 0], [100, 50, 0, 0, 0, 50 * 90, 0],
                                      [100, 50, 0, 0, 0, 50 * 10, 100], [100, 50, 0, 0, 0, 50 * 90, 100]]))
        self.assertEqual(info["signals_used"], ["eval_rate", "engaged_seconds"])
        self.assertEqual(d["evaluating"].tolist(), [0.0, 25.0, 25.0, 50.0])

    def test_no_signal_is_said_not_filled(self):
        d, info = derive_tiers(frame([[100, 60, 5, 0, 0, 0, float("nan")]] * 3))
        self.assertFalse(info["split_available"])
        self.assertEqual(d["evaluating"].sum(), 0.0)
        self.assertEqual(d["browsing"].tolist(), [55.0] * 3)

    def test_mix_zero_sessions_is_null(self):
        m = mix({})
        self.assertIsNone(m["bounced"])
        self.assertIsNone(m["ids"])
        m = mix({"bounced": 50, "browsing": 30, "evaluating": 15, "high_intent": 5})
        self.assertAlmostEqual(m["bounced"], 0.5)
        self.assertAlmostEqual(m["ids"], 100 * (0.3 / 3 + 2 * 0.15 / 3 + 0.05))

    def test_user_level(self):
        u = pd.DataFrame({"user_key": list("abcdef"), "sessions": [1, 1, 2, 2, 3, 4], "engaged_sessions": [0, 1, 1, 2, 3, 4], "engagement_seconds": [0, 10, 40, 200, 300, 500],
                          "pages": [1, 2, 4, 8, 12, 20], "days_active": [1, 1, 1, 2, 3, 4], "key_events": [0, 0, 0, 0, 0, 2], "converted": ["false"] * 5 + ["true"]})
        s, info = score_users(u)
        self.assertEqual(s["tier"].tolist()[0], "bounced")
        self.assertEqual(s["tier"].tolist()[-1], "high_intent")
        self.assertEqual(s["tier"].tolist()[1:5], ["browsing", "browsing", "evaluating", "evaluating"])   # cut at the brand's own median score
        self.assertIsNotNone(info["cutoffs"]["ids_median_engaged_no_key_event"]["q50"])


class Funnel(unittest.TestCase):
    def days(self, n, **cols):
        return pd.DataFrame(dict((k, [v] * n) for k, v in cols.items()), index=["d%02d" % i for i in range(n)])

    def test_rates_and_zero_denominators(self):
        win = self.days(10, impressions=1000, link_clicks=0, sessions=0, engaged_sessions=0, evaluation=0, key_events=0, qualified=0)
        f = build_funnel(win, None, labels_for("leads"))
        st = dict((s["stage"], s) for s in f["stages"])
        self.assertEqual(st["link_clicks"]["rate_from_prev"], 0.0)       # 0 ÷ 10,000 is a real zero
        self.assertIsNone(st["sessions"]["rate_from_prev"])              # 0 ÷ 0 is not a number, and is never shown as 0
        self.assertIsNone(st["qualified"]["rate_from_prev"])
        self.assertIsNone(f["leak_index"])
        self.assertIsNone(st["sessions"]["benchmark_own"])

    def test_benchmarks_gap_worst_and_leak(self):
        win = self.days(30, impressions=10000, link_clicks=100, sessions=80, engaged_sessions=40, evaluation=20, key_events=4, qualified=1)
        hist = self.days(30, impressions=10000, link_clicks=100, sessions=80, engaged_sessions=40, evaluation=20, key_events=8, qualified=2)
        f = build_funnel(win, hist, labels_for("leads"), category={"link_clicks": {"median": 0.012, "brands": 4}})
        st = dict((s["stage"], s) for s in f["stages"])
        self.assertAlmostEqual(st["link_clicks"]["rate_from_prev"], 0.01)
        self.assertAlmostEqual(st["link_clicks"]["benchmark_category"], 0.012)
        self.assertAlmostEqual(st["sessions"]["rate_from_prev"], 0.8)
        self.assertAlmostEqual(st["key_events"]["rate_from_prev"], 0.2)
        self.assertAlmostEqual(st["key_events"]["benchmark_own"], 0.4)
        self.assertAlmostEqual(st["key_events"]["gap_pts"], -20.0)
        self.assertTrue(st["key_events"]["significant"])                  # constant days: the interval is the point itself
        self.assertEqual(f["worst_stage"], "key_events")
        self.assertAlmostEqual(f["leak_index"], 50.0)                      # half the key events the brand's own rates would have produced
        self.assertAlmostEqual(st["qualified"]["gap_pts"], 0.0)
        self.assertFalse(st["qualified"]["significant"])

    def test_missing_stage_is_named_and_skipped(self):
        win = self.days(10, impressions=1000, link_clicks=50, sessions=40, engaged_sessions=20, evaluation=0, key_events=5, qualified=0)
        f = build_funnel(win, None, labels_for("leads"), missing={"evaluation": "no evaluation signal", "qualified": "no lead sheet"})
        st = dict((s["stage"], s) for s in f["stages"])
        self.assertIsNone(st["evaluation"]["value"])
        self.assertEqual(st["evaluation"]["missing"], "no evaluation signal")
        self.assertEqual(st["key_events"]["from"], "engaged_sessions")     # rate taken from the last stage that exists
        self.assertAlmostEqual(st["key_events"]["rate_from_prev"], 0.25)
        self.assertIsNone(st["qualified"]["value"])
        self.assertEqual(f["worst_stage"], "key_events")
        self.assertIn("no history", f["worst_basis"])


class Overlap(unittest.TestCase):
    def segs(self):
        return seg.build_segments(dict((k, {"size": 100, "basis": "test"}) for k in seg.ORDER), seg.definitions("leads", "generate_lead", cold_campaigns=["X"]))

    def test_rule_only_above_ten_percent(self):
        s, o = seg.apply_overlap(self.segs(), [{"a": "cold_bouncers", "b": "evaluators", "pct": 10.0}, {"a": "hot_abandoners", "b": "evaluators", "pct": 10.1},
                                               {"a": "cold_bouncers", "b": "converters", "pct": None}])
        self.assertIsNone(o[0]["rule"])
        self.assertIn("Exclude 'Hot abandoners' from 'Evaluators'", o[1]["rule"])
        self.assertIsNone(o[2]["rule"])
        by = dict((x["key"], x) for x in s)
        self.assertEqual(by["evaluators"]["exclusions"], ["hot_abandoners"])
        self.assertEqual(by["evaluators"]["ga4_definition"]["exclude"][-1]["name"], "Hot abandoners")
        self.assertEqual(by["hot_abandoners"]["exclusions"], [])

    def test_priority_and_seed(self):
        s, o = seg.apply_overlap(self.segs(), seg.nesting_pairs({"completion_rate": 0.4, "video_click_rate": 0.02, "return_rate": 0.2, "evaluating_share": 0.3, "key_event_rate": 0.05}))
        rules = dict(((x["a"], x["b"]), x) for x in o)
        self.assertEqual(rules[("hot_abandoners", "converters")]["excluded"], "converters")
        self.assertEqual(rules[("hot_abandoners", "converters")]["exclude_from"], "hot_abandoners")
        self.assertAlmostEqual(rules[("hot_abandoners", "converters")]["pct"], 40.0)
        self.assertIn("only as the source", rules[("high_value_seed", "converters")]["rule"])
        self.assertIsNone(rules[("engaged_video_viewers", "evaluators")]["rule"])      # 2% — below the threshold
        self.assertIsNone(rules[("cold_bouncers", "evaluators")]["rule"])              # 6%
        for x in o:                                                                     # the gate: every pair above 10% has a rule
            self.assertTrue(x["pct"] is None or x["pct"] <= 10 or x["rule"])

    def test_observed_pairs(self):
        p = seg.observed_pairs({"converters": set("abcd"), "high_value_seed": set("a"), "evaluators": set("xyz")})
        d = dict(((x["a"], x["b"]), x["pct"]) for x in p)
        self.assertEqual(d[("converters", "high_value_seed")], 100.0)
        self.assertEqual(d[("evaluators", "converters")], 0.0)

    def test_six_segments_as_spec(self):
        s = self.segs()
        self.assertEqual([x["key"] for x in s], ["hot_abandoners", "evaluators", "engaged_video_viewers", "converters", "high_value_seed", "cold_bouncers"])
        self.assertEqual([x["recency_days"] for x in s], [7, 30, 30, 180, 180, 30])
        for x in s:
            self.assertTrue(x["ga4_definition"]["include"] and x["destination"] and x["use_next"])


class Command(unittest.TestCase):
    def write(self, d, name, header, rows):
        p = os.path.join(d, name)
        with open(p, "w", newline="") as f:
            w = csv.writer(f); w.writerow(header); w.writerows(rows)
        return p

    def test_aggregate_run(self):
        d = tempfile.mkdtemp()
        days_w = ["2026-06-%02d" % i for i in range(1, 31)]
        days_h = ["2026-05-%02d" % i for i in range(1, 31)]
        ads, ga4, ev = [], [], []
        for win, days in (("true", days_w), ("false", days_h)):
            for day in days:
                ads += [[day, "meta", "Cheap", win, 10000, 400, 400, 0, 1000], [day, "meta", "Good", win, 5000, 100, 100, 0, 2000]]
                # Cheap: 400 clicks → 100 sessions, 15 engaged, 0 key events.  Good: 100 clicks → 90 sessions, 70 engaged, 6 key events.
                ga4 += [[day, "meta", "Cheap", win, 100, 15, 95, 93, 110, 15 * 8, 0], [day, "meta", "Good", win, 90, 70, 80, 50, 400, 70 * 95, 6]]
                ev += [[day, "meta", "Cheap", 5, 0, 0, 0], [day, "meta", "Good", 120, 0, 12, 6]]
        out = run({
            "window": {"from": "2026-06-01", "to": "2026-06-30"}, "objective_type": "leads", "key_event": "generate_lead",
            "ads_csv": self.write(d, "ads.csv", ["date", "platform", "campaign", "in_window", "impressions", "clicks", "link_clicks", "thruplays", "spend"], ads),
            "ga4_csv": self.write(d, "ga4.csv", ["date", "platform", "campaign", "in_window", "sessions", "engaged_sessions", "users", "new_users", "views", "engagement_seconds", "key_events"], ga4),
            "eval_csv": self.write(d, "ev.csv", ["date", "platform", "campaign", "eval_events", "eval_landings", "start_events", "complete_events"], ev),
            "entities": [{"entity_key": "meta|cheap", "platform": "meta", "campaign": "Cheap", "funnel_stage": "consideration", "audience_type": "interest"},
                         {"entity_key": "meta|good", "platform": "meta", "campaign": "Good", "funnel_stage": "conversion", "audience_type": "lookalike"}],
        })
        self.assertEqual(os.listdir(d), [])                                # the temp CSVs are removed once read
        os.rmdir(d)
        self.assertEqual(out["depth"], "aggregate")
        self.assertEqual(out["tiers"]["basis"], "derived from aggregates")
        by = dict((r["campaign"], r) for r in out["tiers"]["by_campaign"])
        self.assertAlmostEqual(by["Cheap"]["bounced"], 0.85)
        self.assertAlmostEqual(by["Cheap"]["evaluating"], 0.0)             # at the brand's lower quartile on every signal
        self.assertAlmostEqual(by["Good"]["high_intent"], 6 / 90.0)
        self.assertAlmostEqual(by["Good"]["evaluating"], 64 / 90.0)        # at the upper quartile on every signal → all of the remainder
        self.assertAlmostEqual(by["Cheap"]["sessions_per_click"], 0.25)
        f = out["funnel"]
        st = dict((s["stage"], s) for s in f["stages"])
        self.assertEqual(st["impressions"]["value"], 30 * 15000.0)
        self.assertAlmostEqual(st["sessions"]["rate_from_prev"], 190 / 500.0)
        self.assertAlmostEqual(st["sessions"]["benchmark_own"], 190 / 500.0)
        self.assertIsNone(st["qualified"]["value"])                         # no lead sheet: named, not filled
        self.assertIn("crm_leads", st["qualified"]["missing"])
        self.assertIsNone(st["link_clicks"]["benchmark_category"])
        self.assertEqual(len(f["by_campaign"]), 2)
        self.assertEqual(f["by_platform"][0]["platform"], "meta")
        self.assertFalse(out["attribution"]["available"])
        self.assertIn("BigQuery", out["attribution"]["reason"])
        self.assertEqual(out["lookalike"]["status"], "not_available")
        segs = dict((s["key"], s) for s in out["segments"])
        self.assertEqual(len(segs), 6)
        self.assertAlmostEqual(segs["hot_abandoners"]["size"], 7 * 6.0)     # 12 starts − 6 completions a day, last 7 days
        self.assertAlmostEqual(segs["converters"]["size"], 60 * 6.0)        # key events in the window and the history before it
        self.assertIsNone(segs["engaged_video_viewers"]["size"])            # no video delivery: said, not invented
        self.assertTrue(any("Engaged video viewers" in g for g in out["gaps"]))
        for o in out["overlap"]:
            self.assertTrue(o["pct"] is None or o["pct"] <= 10 or o["rule"])
        self.assertIn("estimated", out["overlap_basis"])


if __name__ == "__main__":
    unittest.main()
