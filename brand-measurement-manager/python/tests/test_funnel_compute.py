"""Funnel fill: matching, the reach rule (observed / floor–ceiling), stage roll-up, the cumulative curve and pace."""
import datetime
import unittest

import numpy as np

from bmm import funnelfill as F

D0 = datetime.date(2026, 6, 1)   # a Monday


def day(n):
    return (D0 + datetime.timedelta(days=n)).isoformat()


def facts(platform, campaign, adset, days, imps=1000.0, spend=100.0):
    return [{"platform": platform, "campaign": campaign, "adset": adset, "date": day(n), "spend": spend, "impressions": imps, "clicks": imps * 0.02, "link_clicks": imps * 0.015,
             "conversions": 1.0, "leads": 1.0, "video_views": 0.0, "engagements": 0.0} for n in days]


def weekly_reach(platform, level, campaign, adset, weeks, reach):
    return [{"platform": platform, "level": level, "campaign": campaign, "adset": adset, "period_start": day(7 * w), "period_end": day(7 * w + 6), "reach": reach} for w in weeks]


def world():
    ents = [
        {"platform": "meta", "campaign": "TOFU_Video", "adset": "Broad", "funnel_stage": "awareness", "audience": "All adults", "audience_type": "broad"},
        {"platform": "meta", "campaign": "BOFU_Leads", "adset": "LAL", "funnel_stage": "conversion", "audience": "1% lookalike", "audience_type": "lookalike"},
        {"platform": "meta", "campaign": "BOFU_Leads", "adset": "RTG", "funnel_stage": "conversion", "audience": "Site visitors", "audience_type": "retargeting"},
        {"platform": "google_ads", "campaign": "Search_Brand", "adset": "Core", "funnel_stage": "conversion", "audience": "brand", "audience_type": "keyword"},
        {"platform": "google_ads", "campaign": "Search_Generic", "adset": "Core", "funnel_stage": "conversion", "audience": "generic", "audience_type": "keyword"},
        {"platform": "meta", "campaign": "Side_Project", "adset": "X", "funnel_stage": "consideration", "audience": "", "audience_type": ""},
    ]
    f = (facts("meta", "TOFU_Video", "Broad", range(28)) + facts("meta", "BOFU_Leads", "LAL", range(28)) + facts("meta", "BOFU_Leads", "RTG", range(28), imps=200.0)
         + facts("google_ads", "Search_Brand", "Core", range(28)) + facts("google_ads", "Search_Generic", "Core", range(28)) + facts("meta", "Side_Project", "X", range(28), spend=50.0))
    r = (weekly_reach("meta", "campaign", "TOFU_Video", "", range(4), 4000)
         + [{"platform": "meta", "level": "campaign", "campaign": "tofu_video", "adset": "", "period_start": day(0), "period_end": day(27), "reach": 9000}]     # the exact row, different case
         + weekly_reach("meta", "adset", "BOFU_Leads", "LAL", range(4), 3000)
         + weekly_reach("meta", "adset", "BOFU_Leads", "RTG", range(4), 150)
         + [{"platform": "google_ads", "level": "campaign", "campaign": "Search_Brand", "adset": "", "period_start": day(0), "period_end": day(27), "reach": 5000},
            {"platform": "google_ads", "level": "campaign", "campaign": "Search_Generic", "adset": "", "period_start": day(0), "period_end": day(27), "reach": 8000}])
    segs = [
        {"id": "aw", "name": "Adults", "funnel_stage": "awareness", "platform": "meta", "available_size": 20000, "size_basis": "observed", "sort": 0, "match": {}},
        {"id": "rt", "name": "Visitors", "funnel_stage": "retargeting", "platform": "", "available_size": 400, "sort": 1, "match": {"audience_types": ["retargeting"]}},
        {"id": "lal", "name": "Lookalikes", "funnel_stage": "conversion", "platform": "meta", "available_size": 50000, "sort": 2, "match": {"campaign_like": ["bofu"]}},
        {"id": "srch", "name": "Searchers", "funnel_stage": "conversion", "platform": "google_ads", "available_size": 10000, "planned_reach": 9000, "sort": 3, "match": {"campaign_like": ["search_"]}},
        {"id": "nosize", "name": "No size", "funnel_stage": "consideration", "platform": "linkedin", "available_size": None, "sort": 4, "match": {}},
    ]
    return {"segments": segs, "entities": ents, "facts": f, "reach": r, "ga4": [{"platform": "google_ads", "campaign": "Search_Brand", "date": day(3), "sessions": 300, "engaged_sessions": 200, "key_events": 20}],
            "periods": {"now": {"from": day(0), "to": day(27)}, "to_date": {"from": day(0), "to": day(27)}, "before": {"from": day(-28), "to": day(-1)}}}


def seg(out, sid):
    return next(s for s in out["segments"] if s["id"] == sid)


class ReachRule(unittest.TestCase):
    def setUp(self):
        self.out = F.compute(world())
        self.now = self.out["now"]

    def test_exact_row_is_observed(self):
        s = seg(self.now, "aw")
        self.assertEqual(s["reached"]["basis"], "observed")
        self.assertEqual(s["reached"]["value"], 9000)
        self.assertAlmostEqual(s["fill"], 0.45)
        self.assertAlmostEqual(s["frequency"], 28000 / 9000.0)
        self.assertAlmostEqual(s["cost_per_1000_reached"], 2800 / 9000.0 * 1000)

    def test_no_exact_row_is_a_floor_and_a_ceiling(self):
        s = seg(self.now, "lal")           # the LAL ad set only: four weekly rows, no row for the four weeks together
        r = s["reached"]
        self.assertEqual(r["basis"], "estimated")
        self.assertEqual(r["low"], 3000)
        self.assertEqual(r["high"], 12000)
        self.assertEqual(r["value"], r["low"])
        self.assertTrue(r["low"] <= r["value"] <= r["high"] <= s["available"]["value"])
        self.assertEqual(s["matched_entities"], 1)

    def test_several_units_overlap_unknown_capped_at_available(self):
        s = seg(self.now, "srch")          # two campaigns, each with an exact row
        r = s["reached"]
        self.assertEqual(r["basis"], "estimated")
        self.assertEqual(r["low"], 8000)
        self.assertEqual(r["high"], 10000)   # 13,000 capped at the 10,000 available
        self.assertIn("Overlap", r["note"])
        self.assertAlmostEqual(s["vs_plan"], 8000 / 9000.0)
        self.assertEqual(len(s["matched"]), 2)

    def test_first_segment_by_sort_wins_and_part_campaign_uses_ad_sets(self):
        s = seg(self.now, "rt")            # the retargeting ad set is claimed before the BOFU campaign rule
        self.assertEqual(s["impressions"], 28 * 200.0)
        self.assertEqual(s["reached"]["low"], 150)
        self.assertEqual(s["reached"]["high"], 400)   # 600 capped at the available 400
        self.assertEqual(seg(self.now, "lal")["impressions"], 28 * 1000.0)

    def test_fill_is_null_without_a_size_and_without_delivery(self):
        s = seg(self.now, "nosize")
        self.assertIsNone(s["fill"])
        self.assertIsNone(s["available"]["value"])
        self.assertIsNone(s["reached"]["value"])
        self.assertTrue(any("No available audience size" in g for g in self.out["gaps"]))

    def test_unplanned_is_total_minus_matched(self):
        tot = self.now["all_delivery"]
        planned = sum(s["spend"] for s in self.now["segments"])
        self.assertAlmostEqual(self.now["unplanned"]["spend"], tot["spend"] - planned)
        self.assertAlmostEqual(self.now["unplanned"]["spend"], 28 * 50.0)
        self.assertEqual(self.now["unplanned"]["entities"], 1)
        self.assertEqual(self.now["unplanned"]["rows"][0]["campaign"], "Side_Project")

    def test_stage_roll_up(self):
        st = dict((s["stage"], s) for s in self.now["stages"])
        self.assertEqual(st["awareness"]["reached"]["basis"], "observed")
        self.assertEqual(st["conversion"]["available"], 60000)          # different platforms: summed
        self.assertFalse(st["conversion"]["available_overlap"])
        self.assertEqual(st["conversion"]["reached"]["low"], 8000)
        self.assertEqual(st["conversion"]["reached"]["high"], 22000)
        self.assertEqual(st["conversion"]["sessions"], 300)
        self.assertEqual(self.now["top_of_funnel"]["reach"]["value"], 9000)
        self.assertEqual(self.now["total"]["available"], 60000)

    def test_same_platform_segments_use_the_largest_unless_declared(self):
        w = world()
        w["segments"].append({"id": "srch2", "name": "More searchers", "funnel_stage": "conversion", "platform": "google_ads", "available_size": 4000, "sort": 9, "match": {"campaign_like": ["zzz"]}})
        st = dict((s["stage"], s) for s in F.compute(w)["now"]["stages"])
        self.assertEqual(st["conversion"]["available"], 60000)
        self.assertTrue(st["conversion"]["available_overlap"])
        for s in w["segments"]:
            if s["id"] in ("srch", "srch2"):
                s["match"]["non_overlapping"] = True
        st = dict((s["stage"], s) for s in F.compute(w)["now"]["stages"])
        self.assertEqual(st["conversion"]["available"], 64000)
        self.assertFalse(st["conversion"]["available_overlap"])

    def test_before_period_has_no_delivery(self):
        b = self.out["before"]
        self.assertEqual(b["all_delivery"]["spend"], 0)
        self.assertIsNone(seg(b, "aw")["reached"]["value"])

    def test_partial_week_counts_for_its_share(self):
        w = world()
        w["periods"] = {"now": {"from": day(3), "to": day(9)}}     # cuts two weekly rows
        s = seg(F.compute(w)["now"], "lal")
        self.assertEqual(s["reached"]["basis"], "estimated")
        self.assertAlmostEqual(s["reached"]["low"], 3000 * 4 / 7.0)
        self.assertEqual(s["reached"]["high"], 6000)

    def test_curve_never_falls_and_ends_on_the_reported_reach(self):
        c = self.out["curves"]["aw"]
        vals = [p["value"] for p in c["points"]]
        self.assertEqual(len(vals), 4)
        self.assertTrue(all(b >= a for a, b in zip(vals, vals[1:])))
        self.assertAlmostEqual(vals[-1], 9000, delta=1)
        self.assertEqual(c["basis"], "estimated")
        self.assertIn("overlap model", c["method"])
        floor = self.out["curves"]["lal"]
        self.assertEqual([p["value"] for p in floor["points"]], [3000, 3000, 3000, 3000])
        self.assertEqual(floor["points"][-1]["high"], 12000)


class Pace(unittest.TestCase):
    def test_saturation_when_six_points(self):
        t = np.arange(1, 11)
        y = 1000 * (1 - np.exp(-t / 4.0))
        p = F.pace(list(y), 1500, D0.toordinal())
        self.assertEqual(p["kind"], "saturation")
        self.assertAlmostEqual(p["asymptote"], 1000, delta=20)
        half, most = p["targets"]
        self.assertEqual(half["status"], "reached")
        self.assertEqual(most["status"], "will_not")          # the curve flattens at 1,000, under 80% of 1,500
        p2 = F.pace(list(y), 1150, D0.toordinal())
        self.assertEqual(p2["targets"][1]["status"], "on_pace")
        self.assertGreater(p2["targets"][1]["date"], D0.isoformat())

    def test_linear_when_few_points(self):
        p = F.pace([100, 200, 300], 1000, D0.toordinal())
        self.assertEqual(p["kind"], "linear")
        self.assertIn("linear", p["method"])
        self.assertEqual(p["targets"][0]["status"], "on_pace")
        self.assertEqual(p["targets"][0]["weeks"], 2.0)
        self.assertEqual(p["targets"][0]["date"], (D0 + datetime.timedelta(days=14)).isoformat())
        flat = F.pace([300, 300, 300], 1000, D0.toordinal())
        self.assertEqual(flat["targets"][0]["status"], "will_not")
        self.assertIsNone(F.pace([1, 2, 3], None, D0.toordinal()))


class Matching(unittest.TestCase):
    def test_rules(self):
        e = {"platform": "meta", "funnel_stage": "conversion", "audience_type": "", "campaign_l": "vm_bofu", "adset_l": "a", "audience_l": "women 25-44"}
        self.assertTrue(F._belongs(F._rules({"platform": "meta", "funnel_stage": "conversion", "match": {}}), e))        # default: platform + stage
        self.assertFalse(F._belongs(F._rules({"platform": "google_ads", "funnel_stage": "conversion", "match": {}}), e))
        self.assertTrue(F._belongs(F._rules({"match": {"audience_types": [""]}}), e))                                   # "" = no audience type
        self.assertFalse(F._belongs(F._rules({"match": {"audience_types": ["broad"]}}), e))
        self.assertTrue(F._belongs(F._rules({"match": {"audience_like": ["WOMEN"], "campaign_like": ["x", "BOFU"]}}), e))
        self.assertEqual(F.norm_stage("Retention"), "retargeting")
        self.assertEqual(F.norm_stage("TOFU"), "awareness")
        self.assertEqual(F.norm_stage("Lead generation"), "conversion")


if __name__ == "__main__":
    unittest.main()
