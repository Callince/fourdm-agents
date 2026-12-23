import unittest
from pam import features as F

HINT = "VM_<Funnel>_<Objective>_<Theme>_<Audience>_<Geo>, e.g. VM_BOFU_Leads_TestRide_LAL-1pc_BLR"


class HintTests(unittest.TestCase):
    def test_parse_hint(self):
        c = F.parse_hint(HINT)
        self.assertEqual(c["delim"], "_")
        self.assertEqual(c["slots"], [("literal", "VM"), "funnel_stage", "objective", "theme", "audience", "geo"])
        self.assertIsNone(F.parse_hint("")); self.assertIsNone(F.parse_hint("we name things by hand"))
        self.assertEqual(F.parse_hint("{Stage}|{Audience}|{City}")["slots"], ["funnel_stage", "audience", "geo"])


class ConventionTests(unittest.TestCase):
    conv = F.parse_hint(HINT)

    def test_lookalike(self):
        p = F.parse_campaign("VM_BOFU_Leads_TestRide_LAL-1pc_BLR", self.conv)
        self.assertEqual((p["funnel_stage"], p["objective"], p["theme"], p["audience"], p["audience_type"], p["geo"], p["parse_method"]),
                         ("conversion", "leads", "TestRide", "LAL-1pc", "lookalike", "BLR", "convention"))
        self.assertEqual(p["parse_confidence"], 0.95)

    def test_all_six_part_demo_names(self):
        want = {"VM_TOFU_Awareness_S2-Launch-Video_Broad_IN-5Cities": ("awareness", "broad", "IN-5Cities"),
                "VM_MOFU_Traffic_S2-Range_Interest-EV_BLR-CHN": ("consideration", "interest", "BLR-CHN"),
                "VM_BOFU_Leads_TestRide_RTG-30d_All": ("conversion", "retargeting", "All"),
                "VM_BOFU_Leads_Exchange-Offer_Broad_HYD-PUN": ("conversion", "broad", "HYD-PUN"),
                "VM_MOFU_Engagement_Reels_Students_KOC": ("consideration", "", "KOC")}
        for name, (stage, aud, geo) in want.items():
            p = F.parse_campaign(name, self.conv)
            self.assertEqual((p["funnel_stage"], p["audience_type"], p["geo"], p["parse_method"]), (stage, aud, geo, "convention"), name)

    def test_wrong_shape_falls_to_rules(self):
        for name, stage, typ in [("VM_Search_Brand_Exact_IN", "conversion", "search"), ("VM_Search_NonBrand_EV-Scooter_IN-5Cities", "conversion", "search"),
                                 ("VM_Search_Competitor_Conquest_IN", "conversion", "search"), ("VM_PMax_Leads_TestRide_IN", "conversion", "pmax"),
                                 ("VM_YouTube_Awareness_Instream_IN-5Cities", "awareness", "video"), ("VM_Display_RTG_30d_IN", "retargeting", "display")]:
            p = F.parse_campaign(name, self.conv)
            self.assertEqual((p["funnel_stage"], p["campaign_type"], p["parse_method"]), (stage, typ, "rules"), name)
            self.assertIn("IN", p["geo"])
        # six parts, but the funnel slot holds a campaign type → not the convention
        p = F.parse_campaign("VM_Search_Brand_Exact_Phrase_IN", self.conv)
        self.assertEqual(p["parse_method"], "rules")


class RulesTests(unittest.TestCase):
    def test_words(self):
        p = F.parse_rules("Prospecting | Lead Gen | Lookalike 1% | Mumbai")
        self.assertEqual((p["funnel_stage"], p["objective"], p["audience_type"], p["geo"]), ("conversion", "leads", "lookalike", "Mumbai"))
        p = F.parse_rules("Performance Max - Sales - India")
        self.assertEqual((p["campaign_type"], p["objective"], p["funnel_stage"], p["geo"]), ("pmax", "sales", "conversion", "India"))
        p = F.parse_rules("Remarketing_Cart_7d_DEL")
        self.assertEqual((p["funnel_stage"], p["audience_type"], p["geo"]), ("retargeting", "retargeting", "DEL"))
        self.assertEqual(F.parse_rules("Non Brand Search")["audience_type"], "keyword")

    def test_settings_and_unsure(self):
        p = F.parse_rules("Diwali 2026 burst", objective_setting="OUTCOME_LEADS")
        self.assertEqual((p["funnel_stage"], p["parse_method"], p["objective"]), ("conversion", "settings", "leads"))
        p = F.parse_rules("Campaign 7", campaign_type="VIDEO")
        self.assertEqual((p["funnel_stage"], p["parse_method"]), ("awareness", "settings"))
        p = F.parse_rules("Diwali 2026 burst")
        self.assertEqual(p["funnel_stage"], ""); self.assertLess(p["parse_confidence"], 0.5)

    def test_in_is_a_country_only_in_capitals(self):
        self.assertEqual(F.parse_rules("Search_Brand_IN")["geo"], "IN")
        self.assertEqual(F.parse_rules("search brand in store")["geo"], "")


class Ga4Tests(unittest.TestCase):
    camps = [{"platform": "meta", "campaign": "VM_BOFU_Leads_TestRide_LAL-1pc_BLR", "campaign_ext_id": "120200000000001"},
             {"platform": "meta", "campaign": "VM_MOFU_Traffic_S2-Range_Interest-EV_BLR-CHN", "campaign_ext_id": "120200000000002"},
             {"platform": "google_ads", "campaign": "VM_Search_Brand_Exact_IN", "campaign_ext_id": "21000000001"}]

    def test_platform(self):
        self.assertEqual(F.ga4_platform("facebook / paid_social"), "meta"); self.assertEqual(F.ga4_platform("ig / cpc"), "meta")
        self.assertEqual(F.ga4_platform("google / cpc"), "google_ads"); self.assertEqual(F.ga4_platform("youtube / video"), "google_ads")
        self.assertEqual(F.ga4_platform("newsletter / paid"), "other"); self.assertEqual(F.ga4_platform("bigbasket / cpc"), "other")

    def test_ladder(self):
        m = lambda g, p: F.match_ga4(g, p, self.camps)[1:]
        self.assertEqual(m("VM_BOFU_Leads_TestRide_LAL-1pc_BLR", "meta"), ("VM_BOFU_Leads_TestRide_LAL-1pc_BLR", "exact"))
        self.assertEqual(m("vm-mofu-traffic-s2-range-interest-ev-blr-chn", "meta"), ("VM_MOFU_Traffic_S2-Range_Interest-EV_BLR-CHN", "normalised"))
        self.assertEqual(m("21000000001", "google_ads"), ("VM_Search_Brand_Exact_IN", "id"))
        self.assertEqual(m("VM_Search_Brand_Exact_INDIA", "google_ads"), ("VM_Search_Brand_Exact_IN", "fuzzy"))
        self.assertEqual(m("(not set)", "meta"), ("", "unmatched")); self.assertEqual(m("summer_sale", "meta"), ("", "unmatched"))
        self.assertEqual(m("VM_Search_Brand_Exact_IN", "meta"), ("", "unmatched"))        # never across platforms
        self.assertEqual(m("vm_search_brand_exact_in", "other"), ("VM_Search_Brand_Exact_IN", "normalised"))


class MiscTests(unittest.TestCase):
    def test_keys_and_fx(self):
        self.assertEqual(F.entity_key("meta", "VM_A"), "meta|vm_a"); self.assertEqual(F.entity_key("meta", "VM_A", "Set 1", "Ad 2"), "meta|vm_a|set 1|ad 2")
        self.assertEqual(F.entity_key("google_ads", "C", "", "Ad"), "google_ads|c||ad")
        t = {"USD": 1.0, "INR": 0.0125}
        self.assertEqual(F.fx_rate("INR", "INR"), 1.0); self.assertAlmostEqual(F.fx_rate("USD", "INR", t), 80.0)
        self.assertIsNone(F.fx_rate("XYZ", "INR", t)); self.assertIsNone(F.fx_rate("USD", "INR"))


if __name__ == "__main__":
    unittest.main()
