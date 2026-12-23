"""Every catalogue index as a pure function, with inputs small enough to check by hand."""
import math, unittest
import numpy as np
from pam.indices import core as C


class MeiTests(unittest.TestCase):
    def test_parity_and_weights(self):
        a = {"cpm": 100, "cpc": 10, "cpa": 500}
        self.assertAlmostEqual(C.mei(a, a)["value"], 1.0)
        # CPM at half the benchmark (ratio 2, weight .25), CPC equal (1, .25), CPA double (0.5, .5): exp(.25 ln2 + .5 ln.5) = 2^-0.25
        v = C.mei({"cpm": 50, "cpc": 10, "cpa": 1000}, a)["value"]
        self.assertAlmostEqual(v, 2 ** -0.25)

    def test_missing_components_renormalise(self):
        r = C.mei({"cpm": 50, "cpc": None, "cpa": None}, {"cpm": 100, "cpc": 10, "cpa": 500})
        self.assertAlmostEqual(r["value"], 2.0); self.assertEqual(list(r["components"]), ["cpm"])
        self.assertIsNone(C.mei({"cpm": 50}, {})["value"]); self.assertIn("reason", C.mei({"cpm": 50}, {}))

    def test_score(self):
        self.assertEqual(C.score_mei(1.0), 50); self.assertEqual(C.score_mei(2.0), 100); self.assertEqual(C.score_mei(0.5), 0); self.assertEqual(C.score_mei(8), 100)
        self.assertIsNone(C.score_mei(None))


class DecompositionTests(unittest.TestCase):
    A = {"spend": 1000.0, "impressions": 100000.0, "clicks": 1000.0, "results": 100.0}     # CPM 10, CTR 1%, CVR 10%, CPA 10

    def test_pure_cpm_effect(self):
        b = dict(self.A, spend=1500.0)                                                     # CPM 15, same CTR/CVR → CPA 15
        d = C.cpa_decomposition(self.A, b)
        self.assertAlmostEqual(d["total_pct"], 50); self.assertAlmostEqual(d["cpm_pts"], 50); self.assertAlmostEqual(d["ctr_pts"], 0); self.assertAlmostEqual(d["cvr_pts"], 0)

    def test_mixed_effects_sum(self):
        b = {"spend": 1200.0, "impressions": 100000.0, "clicks": 800.0, "results": 100.0}  # CPM +20%, CTR -20%, CVR +25% → CPA 12
        d = C.cpa_decomposition(self.A, b)
        self.assertAlmostEqual(d["total_pct"], 20)
        self.assertAlmostEqual(d["cpm_log"], math.log(1.2)); self.assertAlmostEqual(d["ctr_log"], -math.log(0.8)); self.assertAlmostEqual(d["cvr_log"], -math.log(1.25))
        self.assertAlmostEqual(d["cpm_pts"] + d["ctr_pts"] + d["cvr_pts"], 20)
        self.assertAlmostEqual(d["cpm_log"] + d["ctr_log"] + d["cvr_log"], math.log(1.2))
        self.assertAlmostEqual(d["cvr_pts"], 20 * -math.log(1.25) / math.log(1.2))

    def test_no_results_uses_cpc(self):
        a = dict(self.A, results=0.0); b = dict(a, spend=2000.0)
        d = C.cpa_decomposition(a, b)
        self.assertEqual(d["metric"], "cpc"); self.assertAlmostEqual(d["total_pct"], 100); self.assertIsNone(d["cvr_pts"])
        self.assertIsNone(C.cpa_decomposition(dict(self.A, impressions=0.0), self.A)["value"])

    def test_lever_saving(self):
        d = C.cpa_decomposition(self.A, dict(self.A, spend=1500.0))
        s = C.lever_saving(d, 1500.0)
        self.assertEqual(s["lever"], "cpm"); self.assertAlmostEqual(s["saving"], 500.0)   # at the old CPM the same results cost 1,000
        better = C.cpa_decomposition(self.A, dict(self.A, spend=800.0))
        self.assertIsNone(C.lever_saving(better, 800.0)["lever"])

    def test_score(self):
        self.assertEqual(C.score_cpa_change(0), 50); self.assertEqual(C.score_cpa_change(50), 0); self.assertEqual(C.score_cpa_change(-30), 80)
        self.assertEqual(C.score_cpa_change(40, significant=False), 50)


class TrafficTests(unittest.TestCase):
    def test_csi(self):
        self.assertAlmostEqual(C.csi(830, 1000)["value"], 83.0); self.assertIsNone(C.csi(10, 0)["value"])
        self.assertEqual(C.score_csi(100), 100); self.assertEqual(C.score_csi(80), 100); self.assertEqual(C.score_csi(55), 50); self.assertEqual(C.score_csi(20), 0)
        self.assertEqual(C.score_csi(140), 80); self.assertEqual(C.score_csi(300), 60)

    def test_ids(self):
        comp = C.ids_components(sessions=1000, engaged_sessions=600, engagement_seconds=45000, views=2500, key_events=50, users=800, new_users=600)
        self.assertEqual(comp, {"engagement_rate": 0.6, "engaged_seconds_per_session": 45.0, "pages_per_session": 2.5, "key_event_rate": 0.05, "return_rate": 0.25})
        mean = {"engagement_rate": 0.5, "engaged_seconds_per_session": 30.0, "pages_per_session": 2.0, "key_event_rate": 0.03, "return_rate": 0.25}
        std = {"engagement_rate": 0.1, "engaged_seconds_per_session": 15.0, "pages_per_session": 0.5, "key_event_rate": 0.02, "return_rate": 0.1}
        r = C.intent_depth(comp, mean, std)                         # z = 1, 1, 1, 1, 0 → mean 0.8 → 62
        self.assertAlmostEqual(r["value"], 62.0); self.assertEqual(len(r["used"]), 5)
        self.assertAlmostEqual(C.intent_depth(mean, mean, std)["value"], 50.0)
        self.assertIsNone(C.intent_depth({"engagement_rate": 0.6}, mean, std)["value"])
        self.assertEqual(C.intent_depth(dict(comp, engagement_rate=5.0), mean, std)["z"]["engagement_rate"], 3.0)   # capped
        self.assertEqual([C.score_ids(v) for v in (50, 60, 40, 80, 20)], [50, 70, 30, 100, 0])


class FunnelTests(unittest.TestCase):
    def test_worst_step(self):
        stages = [("impressions", 100000), ("clicks", 1000), ("sessions", 600), ("engaged_sessions", 300), ("key_events", 30)]
        bench = {"impressions>clicks": 0.01, "clicks>sessions": 0.8, "sessions>engaged_sessions": 0.5, "engaged_sessions>key_events": 0.08}
        r = C.funnel_leakage(stages, bench)
        self.assertEqual(r["worst_stage"], "clicks>sessions"); self.assertAlmostEqual(r["value"], 25.0)       # 0.6 against 0.8
        self.assertEqual(C.score_funnel(25.0), 50)
        ok = C.funnel_leakage(stages, {"impressions>clicks": 0.005})
        self.assertEqual(ok["value"], 0.0); self.assertIsNone(ok["worst_stage"])
        self.assertIsNone(C.funnel_leakage(stages, {})["value"])
        self.assertIsNone(C.funnel_leakage([("clicks", 10), ("sessions", 5)], {"clicks>sessions": 0.9})["value"])   # base under the minimum


class CreativeTests(unittest.TestCase):
    def test_fatigue(self):
        x = np.arange(1, 21, dtype=float)
        ctr = np.where(x <= 8, 0.02, 0.02 - 0.001 * (x - 8))        # flat at 2%, then down to 0.8% by day 20
        r = C.creative_fatigue(x, ctr)
        self.assertAlmostEqual(r["value"], 60.0, places=4); self.assertAlmostEqual(r["break_x"], 8); self.assertTrue(r["fatigued"])
        self.assertEqual(C.score_fatigue(60.0), 0); self.assertEqual(C.score_fatigue(10), 80)
        flat = C.creative_fatigue(x, np.full(20, 0.02))
        self.assertAlmostEqual(flat["value"], 0.0); self.assertFalse(flat["fatigued"])
        rising = C.creative_fatigue(x, 0.01 + 0.001 * x)
        self.assertAlmostEqual(rising["value"], 0.0, places=6)
        short = C.creative_fatigue([1, 2, 3], [0.02, 0.02, 0.01])
        self.assertIsNone(short["value"]); self.assertIn("below minimum data", short["reason"])


class ReachTests(unittest.TestCase):
    def test_weekly_saturation(self):
        spend = [100.0] * 8
        reach = [1000, 1000, 900, 800, 600, 450, 400, 350]         # start rate 10/₹; first week under 5 that stays under: week 6 (4.5)
        freq = [1.2, 1.5, 1.8, 2.2, 2.6, 3.1, 3.5, 3.9]
        r = C.frequency_saturation(spend, reach, freq)
        self.assertTrue(r["reached"]); self.assertEqual(r["value"], 3.1); self.assertAlmostEqual(r["spend_after_share"], 3 / 8)
        self.assertEqual(C.score_freq_sat(r), 25)

    def test_cumulative_and_not_reached(self):
        r = C.frequency_saturation([100, 200, 300, 400, 500], [1000, 2000, 2900, 3300, 3600], [1.1, 1.3, 1.6, 2.2, 2.9], cumulative=True)
        self.assertTrue(r["reached"]); self.assertEqual(r["value"], 2.2)                  # marginal 10, 10, 9, 4, 3
        n = C.frequency_saturation([100] * 5, [1000, 990, 980, 970, 960], [1.1, 1.2, 1.3, 1.4, 1.5])
        self.assertFalse(n["reached"]); self.assertIsNone(n["value"]); self.assertEqual(C.score_freq_sat(n), 100); self.assertEqual(n["max_frequency"], 1.5)
        two = C.frequency_saturation([100] * 8, [1000, 1000, 400, 300, 1000, 900, 400, 300], [1, 1.5, 3, 4, 1, 1.5, 3, 4])   # two flights
        self.assertEqual(two["value"], 3); self.assertAlmostEqual(two["spend_after_share"], 4 / 8)                       # only the weeks under the floor count
        blip = C.frequency_saturation([100] * 6, [1000, 1000, 400, 900, 900, 900], [1, 1, 1, 1, 1, 1])
        self.assertFalse(blip["reached"])                           # one bad week is not saturation
        few = C.frequency_saturation([100, 100], [10, 10], [1, 1])
        self.assertIsNone(few["value"]); self.assertIn("below minimum data", few["reason"]); self.assertIsNone(C.score_freq_sat(few))


class SetupTests(unittest.TestCase):
    def test_learning(self):
        self.assertEqual(C.best_rolling_sum([5, 10, 10, 10, 10, 10, 10, 1, 0, 0], 7), 65)
        self.assertEqual(C.best_rolling_sum([3, 4], 7), 7); self.assertEqual(C.best_rolling_sum([], 7), 0)
        r = C.learning_health([{"spend": 600, "best_7d": 80}, {"spend": 300, "best_7d": 20}, {"spend": 100, "best_7d": 49}])
        self.assertAlmostEqual(r["value"], 60.0); self.assertEqual((r["exited"], r["adsets"]), (1, 3))
        self.assertIsNone(C.learning_health([])["value"])

    def test_fragmentation(self):
        r = C.fragmentation([14, 14, 14, 14], [70000, 70000, 70000, 70000])   # 14 ad sets on ₹70k a week → 20 per ₹1 lakh
        self.assertAlmostEqual(r["value"], 20.0); self.assertEqual(C.score_fragmentation(20.0), 0)
        self.assertAlmostEqual(C.fragmentation([2], [200000])["value"], 1.0); self.assertEqual(C.score_fragmentation(1.0), 100); self.assertEqual(C.score_fragmentation(6.0), 50)
        self.assertIsNone(C.fragmentation([], [])["value"])
        self.assertEqual(C.score_fragmentation_relative(10, 10), 50); self.assertEqual(C.score_fragmentation_relative(5, 10), 100); self.assertEqual(C.score_fragmentation_relative(40, 10), 0)
        self.assertIsNone(C.score_fragmentation_relative(10, None))

    def test_pacing(self):
        r = C.budget_pacing({"2026-05": 900, "2026-06": 1300}, {"2026-05": 1000, "2026-06": 1000})
        self.assertAlmostEqual(r["value"], 110.0); self.assertAlmostEqual(r["mean_abs_dev"], 20.0); self.assertEqual(C.score_pacing(110.0), 80)
        self.assertIsNone(C.budget_pacing({"2026-05": 900}, {})["value"]); self.assertEqual(C.score_pacing(40), 0)

    def test_hhi(self):
        self.assertAlmostEqual(C.hhi([25, 25, 25, 25])["value"], 0.25); self.assertAlmostEqual(C.hhi([50, 30, 20])["value"], 0.38)
        self.assertEqual(C.hhi([100])["value"], 1.0); self.assertAlmostEqual(C.hhi([50, 30, 20])["effective_n"], 1 / 0.38)
        self.assertIsNone(C.hhi([0, 0])["value"])
        self.assertEqual(C.score_hhi(0.1), 100); self.assertEqual(C.score_hhi(0.5), 0); self.assertAlmostEqual(C.score_hhi(0.325), 50)

    def test_algo_alignment(self):
        self.assertTrue(C.evaluate_check(55, ">=", 50)); self.assertFalse(C.evaluate_check(0.2, "<=", 0.1)); self.assertIsNone(C.evaluate_check(None, ">=", 50))
        self.assertIsNone(C.evaluate_check(5, "between", 1)); self.assertTrue(C.evaluate_check(7, "gte", 7))
        r = C.algo_alignment([{"rule_key": "a", "pass_share": 1.0}, {"rule_key": "b", "pass_share": 0.5}, {"rule_key": "c", "pass_share": 0.0}, {"rule_key": "d", "pass_share": None}])
        self.assertAlmostEqual(r["value"], 50.0); self.assertEqual((r["evaluated"], r["followed"], r["not_evaluated"]), (3, 1, ["d"]))
        self.assertIsNone(C.algo_alignment([{"rule_key": "d", "pass_share": None}])["value"])


class SearchTests(unittest.TestCase):
    VOCAB = {"electric", "scooter", "ev", "price", "voltra"}

    def test_relevance(self):
        self.assertEqual(C.term_relevance("electric scooters price", self.VOCAB), 1.0)                 # plural folded
        self.assertEqual(C.term_relevance("electric scooter toy for kids", self.VOCAB), 0.0)            # different intent
        self.assertAlmostEqual(C.term_relevance("petrol bike showroom price", self.VOCAB), 0.25)
        self.assertEqual(C.term_relevance("scooter rental", self.VOCAB | {"rental"}), 1.0)              # a rental brand's own word is not negative

    def test_waste(self):
        terms = [{"term": "electric scooter price", "spend": 500, "conversions": 5}, {"term": "ev scooter price 2026", "spend": 200, "conversions": 0},
                 {"term": "scooter repair near me", "spend": 150, "conversions": 0}, {"term": "bike jobs", "spend": 100, "conversions": 0},
                 {"term": "free scooter game", "spend": 50, "conversions": 1}]
        r = C.search_waste(terms, self.VOCAB)
        self.assertAlmostEqual(r["value"], 25.0)        # 150 + 100 of 1,000: zero conversions AND off-intent; the relevant zero-converter and the converting game term are not waste
        self.assertEqual(r["waste_spend"], 250); self.assertEqual(r["top_terms"][0]["term"], "scooter repair near me")
        self.assertEqual(C.score_search_waste(25.0), 25); self.assertIsNone(C.search_waste([], self.VOCAB)["value"])
        # two of three content words known (0.67) is under the 0.75 bar: a different product with a shared word
        self.assertAlmostEqual(C.search_waste([{"term": "kick scooter price", "spend": 40, "conversions": 0}, {"term": "electric scooter", "spend": 60, "conversions": 2}], self.VOCAB)["value"], 40.0)
        self.assertEqual(C.term_tokens("Electric scooters under 150 km"), ["electric", "scooter", "km"])

    def test_impression_share(self):
        rows = [{"impressions": 500, "impression_share": 0.5, "lost_budget": 0.1, "lost_rank": 0.4},     # eligible 1,000
                {"impressions": 900, "impression_share": 0.9, "lost_budget": 0.1, "lost_rank": 0.0},     # eligible 1,000
                {"impressions": 40, "impression_share": None, "lost_budget": None, "lost_rank": None}]
        r = C.impression_share_loss(rows)
        self.assertAlmostEqual(r["lost_budget"], 10.0); self.assertAlmostEqual(r["lost_rank"], 20.0); self.assertAlmostEqual(r["value"], 30.0)
        self.assertAlmostEqual(r["impression_share"], 70.0); self.assertEqual((r["dominant"], r["withheld"]), ("rank", 1)); self.assertEqual(C.score_is_loss(30.0), 70)
        self.assertIsNone(C.impression_share_loss([rows[2]])["value"])

    def test_quality_score(self):
        r = C.quality_score_mix([{"quality_score": 8, "spend": 600}, {"quality_score": 5, "spend": 300}, {"quality_score": 3, "spend": 100}, {"quality_score": None, "spend": 999}])
        self.assertAlmostEqual(r["value"], 6.6); self.assertEqual((r["high_share"], r["mid_share"], r["low_share"]), (60.0, 30.0, 10.0))
        self.assertEqual(C.score_qs(10), 100); self.assertEqual(C.score_qs(1), 0); self.assertAlmostEqual(C.score_qs(5.5), 50)
        self.assertIsNone(C.quality_score_mix([{"quality_score": None, "spend": 5}])["value"])


class DemandTests(unittest.TestCase):
    def test_brand_lift_detects_a_real_lift(self):
        rng = np.random.default_rng(11)
        flight = np.array([False] * 12 + [True] * 8)
        control = 10000 + rng.normal(0, 150, 20)
        brand = (2000 + rng.normal(0, 40, 20)) * np.where(flight, 1.25, 1.0)
        r = C.brand_search_lift(brand, control, flight)
        self.assertAlmostEqual(r["value"], 25, delta=3); self.assertTrue(r["significant"]); self.assertGreater(r["ci_low"], 15); self.assertLess(r["ci_high"], 35)
        self.assertIn("difference-in-differences", r["method"]); self.assertEqual((r["pre_weeks"], r["flight_weeks"]), (12, 8))
        self.assertEqual(C.brand_search_lift(brand, control, flight), r)                       # deterministic

    def test_control_absorbs_seasonality(self):
        flight = np.array([False] * 10 + [True] * 6)
        season = np.where(flight, 1.3, 1.0)                                                    # the whole market rose 30%
        r = C.brand_search_lift(2000 * season, 10000 * season, flight)
        self.assertAlmostEqual(r["value"], 0.0, places=6); self.assertFalse(r["significant"]); self.assertEqual(C.score_brand_lift(r["value"], r["significant"]), 50)

    def test_minimum_data(self):
        r = C.brand_search_lift([1] * 9, [1] * 9, [False] * 5 + [True] * 4)
        self.assertIsNone(r["value"]); self.assertIn("below minimum data", r["reason"])
        self.assertIn("no awareness flight", C.brand_search_lift([1] * 12, [1] * 12, [False] * 12)["reason"])
        self.assertEqual(C.score_brand_lift(20, True), 90); self.assertEqual(C.score_brand_lift(-30, True), 0)

    def test_lead_quality(self):
        r = C.lead_quality(45, 100)
        self.assertAlmostEqual(r["value"], 45.0); self.assertAlmostEqual(r["ci_low"], 35.6, places=1); self.assertAlmostEqual(r["ci_high"], 54.8, places=1)
        self.assertIn("below minimum data", C.lead_quality(3, 10)["reason"]); self.assertIsNone(C.lead_quality(0, 0)["value"])
        self.assertEqual(C.score_lqi(45, 45), 75); self.assertEqual(C.score_lqi(90, 45), 100); self.assertAlmostEqual(C.score_lqi(15, 45), 25); self.assertIsNone(C.score_lqi(45, None))


class CompetitiveTests(unittest.TestCase):
    def test_share_of_voice(self):
        r = C.share_of_voice(200, {"A": 500, "B": 300})
        self.assertAlmostEqual(r["value"], 20.0); self.assertAlmostEqual(r["fair_share"], 100 / 3); self.assertEqual(r["shares"][1]["name"], "A")
        self.assertAlmostEqual(C.score_sov(20.0, r["fair_share"]), 30.0); self.assertEqual(C.score_sov(80, 25), 100)
        self.assertIsNone(C.share_of_voice(10, {})["value"]); self.assertIsNone(C.share_of_voice(0, {"A": 0})["value"])

    def test_search_visibility(self):
        self.assertEqual(C.rank_ctr(1), 0.285); self.assertEqual(C.rank_ctr(None), 0.0); self.assertAlmostEqual(C.rank_ctr(19), 0.02 * math.exp(-1))
        v = C.search_visibility([{"domain": "a.com", "position": 1, "volume": 1000}, {"domain": "b.com", "position": 3, "volume": 1000}, {"domain": "a.com", "position": 10, "volume": 400}])
        self.assertAlmostEqual(v["a.com"], 295.0); self.assertAlmostEqual(v["b.com"], 110.0)
        self.assertAlmostEqual(C.share_of_voice(v["a.com"], {"b.com": v["b.com"]})["value"], 295 / 405 * 100)


class PageAndScoreTests(unittest.TestCase):
    def test_landing_page(self):
        self.assertEqual(C.landing_page_health(2500, 200, 0.1)["value"], 100)
        r = C.landing_page_health(3250, 500, 0.1)        # LCP half-way → 50, INP poor → 0, CLS good → 100
        self.assertAlmostEqual(r["value"], 50.0); self.assertEqual(r["metrics"]["inp_ms"]["rating"], "poor"); self.assertEqual(r["metrics"]["lcp_ms"]["rating"], "needs improvement")
        self.assertAlmostEqual(C.landing_page_health(lcp_ms=4000)["value"], 0.0); self.assertIsNone(C.landing_page_health()["value"])

    def test_audit_score_reweights(self):
        w = {"efficiency": 0.5, "funnel": 0.3, "search": 0.2}
        r = C.audit_score({"efficiency": 80, "funnel": 40, "search": 60}, w)
        self.assertAlmostEqual(r["value"], 64.0); self.assertEqual(r["dropped"], [])
        r = C.audit_score({"efficiency": 80, "funnel": None, "search": 60}, w)               # funnel dropped → (80×.5 + 60×.2) / .7
        self.assertAlmostEqual(r["value"], 52 / 0.7); self.assertEqual(r["dropped"], ["funnel"])
        self.assertAlmostEqual(sum(p["weight"] for p in r["pillars"]), 1.0)
        self.assertIsNone(C.audit_score({"efficiency": None}, w)["value"])

    def test_status(self):
        self.assertEqual([C.status_of(s) for s in (None, 10, 40, 66.9, 67, 100)], ["na", "poor", "watch", "watch", "good", "good"])

    def test_rates(self):
        self.assertEqual(C.rates(1000, 100000, 1000, 100), {"cpm": 10.0, "cpc": 1.0, "ctr": 0.01, "cvr": 0.1, "cpa": 10.0})
        self.assertIsNone(C.rates(1000, 0, 0, 0)["cpa"]); self.assertIsNone(C.rates(1000, 0, 0, 0)["ctr"])


if __name__ == "__main__":
    unittest.main()
