"""S1 (Brand + Competitors) — parsers on saved HTML, fact-pack logic and the analysis maths. No network.

    cd python && ../.venv/bin/python -m unittest tests.test_s1 -v
"""
import datetime
import json
import os
import unittest

from pcm.crawl import parse as P
from pcm.crawl import load_fixture_pages, brand_crawl
from pcm.crawl.facts import build_pack, peer_summary, landing_facts
from pcm.competitors import sources as S
from pcm.competitors import competitor_scan, demo_rows, site_summary
from pcm.competitors.analyze import analyze, estimate_row, themes_of, landing_key, cost_basis
from pcm.competitors.assumptions import DELIVERY, OWN_ANCHOR_SPREAD, assumed_cost, delivery_key

HERE = os.path.dirname(os.path.abspath(__file__))
FX = os.path.join(os.path.dirname(HERE), "pcm", "crawl", "fixtures")


def html(name):
    with open(os.path.join(FX, name), encoding="utf-8") as f:
        return f.read()


class ParsePage(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.p = P.parse_page(html("parser/tags_and_forms.html"), "https://www.northwind.example/get-a-quote?utm_source=x#top")

    def test_tracking_tags(self):
        t = self.p["tracking"]
        self.assertEqual(t["ga4"], ["G-N0RTHW1ND9"])
        self.assertEqual(t["google_ads"], ["AW-998877665"])
        self.assertEqual(t["meta_pixel"], ["445566778899001"])
        self.assertEqual(t["universal_analytics"], ["UA-1234567-2"])
        self.assertEqual(t["linkedin_insight"], ["7788991"])
        self.assertEqual(t["tiktok_pixel"], ["C9ABCDEFGHIJ1234"])
        self.assertEqual(t["microsoft_clarity"], ["k3x9zq1abc"])
        self.assertEqual(t["hotjar"], ["3344556"])
        self.assertEqual(t["hubspot"], ["556677"])
        self.assertIn("microsoft_ads_uet", t)
        self.assertNotIn("gtm", t)  # gtag.js alone is not a GTM container

    def test_no_false_positive_tags(self):
        self.assertEqual(P.detect_tracking("<p>Our G-SHOCK watch, model AW-12 and GTM-x. Call UA-12.</p>"), {})

    def test_forms_classified(self):
        kinds = [f["kind"] for f in self.p["forms"]]
        self.assertEqual(kinds, ["search", "newsletter", "login", "lead"])
        lead = self.p["forms"][3]
        self.assertEqual(lead["field_count"], 5)  # hidden + submit excluded
        self.assertEqual(lead["required_count"], 2)
        self.assertEqual(lead["submit"], "Request my quote")
        self.assertEqual(lead["fields"], ["name", "phone", "postcode", "roof", "notes"])

    def test_headings_meta_schema(self):
        self.assertEqual(self.p["h1"], ["Solar that pays for itself", "Second headline"])
        self.assertEqual(self.p["meta_description"], "Rooftop solar for homes. Systems from £4,995.")
        self.assertIn("Product", self.p["schema_types"])
        self.assertEqual(self.p["ld_products"], [{"name": "Home Solar 4kW", "price": 4995.0, "currency": "GBP", "source": "schema.org"}])
        self.assertEqual(self.p["kind"], "lead")
        self.assertEqual(self.p["url"], "https://www.northwind.example/get-a-quote")  # tracking params + fragment dropped
        self.assertEqual(self.p["lang"], "en-GB")

    def test_prices(self):
        got = {(x["currency"], x["value"]) for x in self.p["prices"]}
        self.assertIn(("GBP", 4995.0), got)
        self.assertIn(("USD", 1200.0), got)
        self.assertIn(("INR", 250000.0), got)
        self.assertIn(("INR", 30000000.0), got)
        # "hours of" / "owners. 48" must not read as "Rs 48"
        self.assertNotIn(("INR", 48.0), got)
        self.assertNotIn(("INR", 12.0), got)

    def test_links_ctas_contacts(self):
        texts = [c["text"] for c in self.p["ctas"]]
        self.assertIn("Get a free quote", texts)
        self.assertIn("Book a survey", texts)
        self.assertIn("Call us", texts)
        self.assertIn("WhatsApp us", texts)
        self.assertEqual(self.p["phones"], ["+442079460958"])
        self.assertEqual(len(self.p["whatsapp"]), 1)
        self.assertEqual(self.p["social"], {"x": "https://x.com/northwindsolar"})  # share / intent links are not profiles
        urls = [l["url"] for l in self.p["internal_links"]]
        self.assertIn("https://www.northwind.example/pricing", urls)
        self.assertFalse(any(u.endswith(".pdf") for u in urls))
        self.assertEqual(self.p["external_count"], 3)  # partner site + the two share links (external, but not profiles)

    def test_spa_shell_detected(self):
        p = P.parse_page(html("parser/spa_shell.html"), "https://app.example/")
        self.assertTrue(p["spa_shell"])
        self.assertLess(p["word_count"], 5)
        self.assertTrue(P.looks_js_rendered([p]))
        self.assertFalse(P.looks_js_rendered([self.p, dict(self.p, word_count=400)]))
        self.assertFalse(P.looks_js_rendered([]))

    def test_blocked_page_detected(self):
        self.assertTrue(P.looks_blocked("<html><title>Just a moment...</title></html>"))
        self.assertFalse(P.looks_blocked("<html><title>Welcome</title></html>"))

    def test_page_kind_and_domains(self):
        k = lambda u: P.page_kind("https://x.example" + u)
        self.assertEqual([k("/"), k("/en-in/"), k("/ai"), k("/handbook"), k("/book-a-demo"), k("/dealers"), k("/pricing"), k("/s2/test-ride"), k("/privacy-policy"), k("/cart")],
                         ["home", "home", "other", "blog", "lead", "store_locator", "pricing", "lead", "legal", "checkout"])
        self.assertEqual(P.page_kind("https://x.example/zz", "", ["Product"]), "product")
        self.assertEqual(P.registered_domain("https://www.shop.brand.co.in/a"), "brand.co.in")
        self.assertEqual(P.registered_domain("https://app.basecamp.com"), "basecamp.com")
        self.assertTrue(P.same_site("https://m.brand.co.in/x", "brand.co.in"))
        self.assertFalse(P.same_site("https://brand.com/x", "brand.co.in"))
        self.assertEqual(P.norm_url("HTTPS://Ex.com//a/b/?utm_medium=x&b=2&a=1#f"), "https://ex.com/a/b?a=1&b=2")
        self.assertEqual(P.norm_url("mailto:x@y.z"), "")


class FactPack(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(os.path.join(FX, "voltra", "manifest.json")) as f:
            cls.man = json.load(f)
        cls.pages = load_fixture_pages(cls.man["brand"], os.path.join(FX, "voltra"))
        cls.pack = build_pack(cls.pages, cls.man["brand_url"], cls.man["landing_url"])

    def test_site_facts(self):
        s = self.pack["site"]
        self.assertEqual(self.pack["pages_crawled"], 9)
        self.assertEqual(s["tracking"]["ga4"], ["G-VLT4R8S2QX"])
        self.assertEqual(s["tracking"]["gtm"], ["GTM-VLT7K2Q"])
        self.assertEqual(s["tracking_pages"], {"ga4": 9, "gtm": 9, "google_ads": 4, "meta_pixel": 6})
        self.assertEqual(s["ad_platforms_tagged"], ["Google Ads", "Meta"])
        self.assertEqual(sorted(s["social"]), ["facebook", "instagram", "linkedin", "youtube"])
        self.assertEqual(s["forms"], {"total": 4, "lead": 3, "median_lead_fields": 3, "max_lead_fields": 8})
        self.assertEqual(s["price_band"], [{"currency": "INR", "min": 104999.0, "max": 134999.0, "n": 2, "basis": "product prices"}])
        self.assertEqual(s["link_graph"]["unreachable_from_home"], 0)
        self.assertTrue(any("Tag Manager" in n for n in s["tracking_notes"]))

    def test_conversion_paths(self):
        paths = self.pack["site"]["conversion_paths"]
        self.assertEqual([p["type"] for p in paths], ["form", "form", "form", "whatsapp", "call", "store_locator"])
        self.assertEqual(paths[0]["path"], "Home → Book a test ride (form: 8 fields, submit “Book my test ride”)")
        self.assertEqual(paths[0]["clicks_from_home"], 1)

    def test_landing_page_audit(self):
        lp = self.pack["landing_page"]
        self.assertTrue(lp["found"])
        self.assertEqual((lp["form_fields"], lp["h1"]), (8, "Book your free Voltra S2 test ride"))
        self.assertTrue(any("8 fields" in i for i in lp["issues"]))
        missing = landing_facts(None, "https://x.example/lp", set())
        self.assertFalse(missing["found"])
        self.assertIsNone(missing["form_fields"])  # unknown, not 0
        self.assertEqual(len(missing["issues"]), 1)

    def test_products_and_pack_size(self):
        self.assertEqual([(p["name"], p["price"]) for p in self.pack["products"]], [("Voltra S2", 134999.0), ("Voltra S1", 104999.0)])
        self.assertLessEqual(len(self.pack["text_pack"]), 31000)
        self.assertLess(len(json.dumps(self.pack)), 60000)

    def test_empty_site(self):
        e = build_pack([], "https://nothing.example", None)
        self.assertEqual(e["pages_crawled"], 0)
        self.assertIsNone(e["home"])
        self.assertEqual(e["site"]["conversion_paths"], [])
        self.assertEqual(e["site"]["tracking"]["ga4"], None)  # not found ≠ empty list
        self.assertEqual(peer_summary("X", "u", []), {"name": "X", "url": "u", "pages_crawled": 0})

    def test_brand_crawl_demo_uses_fixture(self):
        d = brand_crawl({"demo": True, "brand": "Voltra Motors", "brand_url": self.man["brand_url"], "landing_url": self.man["landing_url"]})
        self.assertEqual((d["method"], d["is_demo"], d["pages_crawled"], len(d["peers"])), ("fixture", True, 9, 4))
        self.assertTrue(all(p["source"] == "demo" for p in d["peers"]))

    def test_brand_crawl_needs_url(self):
        with self.assertRaises(ValueError):
            brand_crawl({"brand": "X", "brand_url": ""})


class Sources(unittest.TestCase):
    def test_normalise_meta_camel_and_snake(self):
        camel = {"adArchiveID": "111", "pageName": "Acme Bikes", "startDate": 1756684800, "endDate": 1759276800, "isActive": False, "publisherPlatform": ["FACEBOOK", "INSTAGRAM"],
                 "snapshot": {"body": {"text": "Ride  more.\nPay less."}, "title": "Acme S1", "ctaText": "Book now", "linkUrl": "https://acme.example/s1", "displayFormat": "VIDEO"}}
        r = S.normalise_meta(camel, "Acme", "apify:x")
        self.assertEqual((r["ad_id"], r["medium"], r["format"], r["headline"], r["body"], r["cta"]), ("111", "Facebook + Instagram", "video", "Acme S1", "Ride more. Pay less.", "Book now"))
        self.assertEqual((r["first_seen"], r["last_seen"], r["active"]), ("2025-09-01", "2025-10-01", False))
        self.assertIsNone(r["spend_low"])  # commercial ads: no spend published
        snake = {"ad_archive_id": 222, "page_name": "Acme", "start_date_formatted": "2026-01-05 08:00:00", "is_active": True, "publisher_platform": ["instagram"],
                 "spend": {"lower_bound": "1000", "upper_bound": "4999"}, "impressions_with_index": {"impressions_text": "10K-50K"},
                 "snapshot": {"cards": [{"title": "Card one", "body": "B", "link_url": "https://acme.example/a", "cta_text": "Shop now"}, {"title": "two"}], "title": "{{product.name}}"}}
        r = S.normalise_meta(snake, "Acme", "apify:x")
        self.assertEqual((r["medium"], r["format"], r["headline"], r["active"], r["last_seen"]), ("Instagram", "carousel", "Card one", True, None))
        self.assertEqual((r["spend_low"], r["spend_high"], r["impressions_low"], r["impressions_high"]), (1000.0, 4999.0, 10000.0, 50000.0))

    def test_normalise_google(self):
        it = {"advertiserId": "AR1", "creativeId": "CR9", "advertiserName": "Acme", "format": "TEXT", "firstShown": "2026-03-01", "lastShown": "2026-04-10",
              "regionStats": [{"regionCode": "IN", "impressions": {"lowerBound": 1000, "upperBound": 2000}, "surfaceServingStats": [{"surfaceCode": "SEARCH"}, {"surfaceCode": "YOUTUBE"}]}],
              "variations": [{"headline": "Acme Scooters", "description": "Book a test ride", "clickUrl": "https://acme.example/x"}]}
        r = S.normalise_google(it, "Acme", "apify:y")
        self.assertEqual((r["platform"], r["medium"], r["ad_id"], r["format"], r["active"], r["last_seen"]), ("google", "Search + YouTube", "CR9", "text", False, "2026-04-10"))
        self.assertEqual((r["impressions_low"], r["impressions_high"], r["raw"]["medium_basis"]), (1000.0, 2000.0, "published surface"))
        r = S.normalise_google({"creativeId": "CR1", "format": "VIDEO"}, "Acme", "apify:y")
        self.assertEqual((r["medium"], r["raw"]["medium_basis"], r["first_seen"], r["active"]), ("YouTube", "inferred from creative format", None, None))

    def test_meta_library_page_text(self):
        text = ("Active\nLibrary ID: 123456789012\nStarted running on 3 Sep 2026\nPlatforms\nAcme Bikes\nSponsored\nRide more, pay less this season.\nACME.EXAMPLE\nThe new Acme S1\nBook now\n"
                "Inactive\nLibrary ID: 999888777666\n12 Jul 2026 - 30 Jul 2026\nPlatforms\nSomeone Else Motors\nSponsored\nAcme alternative!\nLearn more\n"
                "Inactive\nLibrary ID: 555444333222\n1 Jun 2026 - 9 Jun 2026\nAcme Bikes\nSponsored\nFestive offer\nShop now\n")
        rows = S.parse_meta_library_text(text, "Acme Bikes")
        self.assertEqual([r["ad_id"] for r in rows], ["123456789012", "555444333222"])  # the other advertiser is dropped
        self.assertEqual((rows[0]["first_seen"], rows[0]["active"], rows[0]["cta"], rows[0]["headline"]), ("2026-09-03", True, "Book now", "The new Acme S1"))
        self.assertEqual((rows[1]["first_seen"], rows[1]["last_seen"], rows[1]["active"]), ("2026-06-01", "2026-06-09", False))
        self.assertEqual(S.parse_meta_library_text("Log in to Facebook", "Acme"), [])

    def test_helpers(self):
        self.assertEqual(S.country_code("India — Bengaluru, Chennai"), "IN")
        self.assertEqual(S.country_code("Pune and Kochi"), "IN")
        self.assertEqual(S.country_code("UAE"), "AE")
        self.assertIsNone(S.country_code("Worldwide"))
        self.assertEqual(S._date(1756684800000), "2025-09-01")
        self.assertEqual(S._date("Sep 3, 2026"), "2026-09-03")
        self.assertIsNone(S._date("soon"))
        self.assertEqual(S._range("1K-5K"), (1000.0, 5000.0))
        self.assertEqual(S.domain_of("https://www.chetak.com/x"), "chetak.com")
        self.assertIn("country=IN", S.meta_library_url("Ola Electric", "IN", "2026-05-01"))
        self.assertIn("q=Ola%20Electric", S.meta_library_url("Ola Electric", "IN"))

    def test_scan_without_competitors_or_demo(self):
        r = competitor_scan({"competitors": []})
        self.assertEqual((r["ads"], r["competitors"]), ([], []))
        self.assertTrue(r["coverage"]["gaps"])

    def test_demo_fixture(self):
        rows = demo_rows(datetime.date(2026, 11, 14))
        self.assertGreaterEqual(len(rows), 110)
        self.assertTrue(all(r["source"] == "demo" and r["raw"]["synthetic"] and r["spend_low"] is None for r in rows))
        self.assertEqual(len({r["competitor"] for r in rows}), 4)
        self.assertTrue(all(r["first_seen"] >= "2026-05-15" for r in rows))
        scan = competitor_scan({"demo": True, "competitors": [{"name": "Ather Energy", "url": "https://www.atherenergy.com"}]})
        self.assertTrue(scan["is_demo"])
        self.assertEqual({r["competitor"] for r in scan["ads"]}, {"Ather Energy"})  # only competitors in the brief
        self.assertEqual(scan["competitors"][0]["site"]["platforms_tagged"], ["Google Ads", "Meta"])
        self.assertEqual(site_summary("x", "u", []), {"pages_crawled": 0})


def ad(comp="A", platform="meta", medium="Instagram", first="2026-08-01", last="2026-08-10", active=False, fmt="video", headline="Book a test ride today", landing="https://a.example/test-ride", **kw):
    r = {"competitor": comp, "platform": platform, "medium": medium, "ad_id": kw.pop("ad_id", "%s-%s-%s" % (comp, first, headline[:6])), "first_seen": first, "last_seen": last, "active": active,
         "format": fmt, "headline": headline, "body": "", "cta": "", "landing_url": landing, "spend_low": None, "spend_high": None, "impressions_low": None, "impressions_high": None, "basis": "observed", "source": "test"}
    r.update(kw)
    return r


WIN = {"from": "2026-05-15", "to": "2026-11-14"}
OWN = {"currency": "INR", "spend": 500000, "months": 5,
       "by_platform": [{"platform": "meta", "spend": 200000, "impressions": 1000000, "clicks": 16000, "leads": 250}, {"platform": "google_ads", "spend": 300000, "impressions": 250000, "clicks": 7500, "leads": 400}],
       "by_medium": [{"platform": "google_ads", "medium": "Search", "spend": 300000, "impressions": 250000, "clicks": 7500, "leads": 400}]}


class AnalysisMaths(unittest.TestCase):
    def run_(self, ads, own=OWN, comps=None):
        return analyze({"ads": ads, "competitors": comps or [{"name": "A", "url": "https://a.example"}, {"name": "B", "url": "https://b.example"}], "own": own, "currency": "INR", "window": WIN, "today": "2026-11-14"})

    def test_estimate_formula_own_anchor(self):
        # 10 live days on Meta; own CPM = 200000/1000000*1000 = 200 → range 140–280
        lo, hi, basis, method = estimate_row(10, "meta", "Instagram", OWN, "INR")
        d = DELIVERY["meta"]
        self.assertAlmostEqual(lo, 10 * d["low"] * 140 / 1000)
        self.assertAlmostEqual(hi, 10 * d["high"] * 280 / 1000)
        self.assertEqual((basis, method), ("estimated", "days×impressions×cpm:own"))
        # Search: clicks model, own CPC = 300000/7500 = 40 → 28–56
        lo, hi, basis, method = estimate_row(10, "google", "Search", OWN, "INR")
        d = DELIVERY["google:search"]
        self.assertAlmostEqual(lo, 10 * d["low"] * 28)
        self.assertAlmostEqual(hi, 10 * d["high"] * 56)
        self.assertEqual(method, "days×clicks×cpc:own")

    def test_estimate_assumed_published_and_undated(self):
        lo, hi, basis, method = estimate_row(10, "meta", "Instagram", None, "INR")
        a = assumed_cost("meta", "INR")
        self.assertAlmostEqual(lo, 10 * DELIVERY["meta"]["low"] * a["cpm"][0] / 1000)
        self.assertEqual(method, "days×impressions×cpm:assumed")
        self.assertEqual(estimate_row(10, "meta", "Instagram", OWN, "INR", spend_low=5000, spend_high=9000), (5000.0, 9000.0, "observed", "published"))
        lo, hi, basis, method = estimate_row(None, "meta", "Instagram", OWN, "INR", imp_low=100000, imp_high=200000)
        self.assertEqual((lo, hi, method), (100000 * 140 / 1000.0, 200000 * 280 / 1000.0, "impressions×cpm:own"))
        self.assertEqual(estimate_row(None, "meta", "Instagram", OWN, "INR"), (None, None, "estimated", "undated"))
        self.assertEqual(estimate_row(0, "meta", "Instagram", OWN, "INR")[:2], (None, None))
        self.assertEqual(delivery_key("google", "YouTube (Demand Gen)"), "google:youtube")
        self.assertEqual(cost_basis(None, "linkedin", "", "INR")["anchor"], "assumed")
        self.assertEqual(OWN_ANCHOR_SPREAD, (0.7, 1.4))

    def test_counts_longevity_and_window(self):
        ads = [
            ad(first="2026-08-01", last="2026-08-10"),                                   # 10 days, ended, short-lived
            ad(first="2026-07-01", last=None, active=True, headline="Zero down payment EMI"),  # live: 2026-07-01 → today = 137 days, long-running
            ad(first="2026-04-01", last="2026-05-20", headline="Festive offer"),         # straddles the window start: 50 days total, 6 inside
            ad(first="2025-01-01", last="2025-02-01", headline="Old one"),               # outside → excluded
            ad(first=None, last=None, active=None, headline="No dates"),                 # undated → counted, not estimated
            ad(comp="B", platform="google", medium="Search", fmt="text", first="2026-09-01", last="2026-09-30", headline="Scooter price offers", landing="https://b.example/offers?x=1"),
        ]
        r = self.run_(ads)
        t = r["totals"]
        self.assertEqual((t["ads"], t["outside_window"], t["undated"], t["active"], t["long_running"], t["short_lived"], t["rows_received"]), (5, 1, 1, 1, 1, 1, 6))
        a = r["competitors"][0]
        self.assertEqual((a["name"], a["ads_observed"], a["active_ads"], a["ended_ads"], a["undated_ads"], a["long_running"], a["short_lived"]), ("A", 4, 1, 2, 1, 1, 1))
        self.assertEqual(a["share_of_observed"], 0.8)
        # A's estimate = (10 + 137 + 6) live days in window × Meta delivery × own CPM range
        d = DELIVERY["meta"]
        self.assertEqual(a["est_window_spend"], {"low": round(153 * d["low"] * 140 / 1000), "high": round(153 * d["high"] * 280 / 1000), "basis": "estimated"})
        self.assertEqual(a["est_monthly_spend"]["basis"], "estimated")
        self.assertIn("no run dates", a["est_monthly_spend"]["method"])
        self.assertIn("anchored on your own measured cost", a["est_monthly_spend"]["method"])
        self.assertLess(a["est_monthly_spend"]["low"], a["est_monthly_spend"]["high"])
        b = r["competitors"][1]
        self.assertEqual((b["ads_observed"], b["formats"], b["landing_pages"]), (1, {"text": 1}, ["https://b.example/offers?x=1"]))
        self.assertEqual(b["est_window_spend"]["low"], round(30 * DELIVERY["google:search"]["low"] * 28))

    def test_tables_and_basis_labels(self):
        ads = [ad(ad_id=str(i), first="2026-06-01", last=None, active=True) for i in range(4)] + [ad(comp="B", ad_id="p", spend_low=1000, spend_high=2000)]
        r = self.run_(ads)
        fa = [x for x in r["final_table"] if x["competitor"] == "A"][0]
        self.assertEqual((fa["basis"], fa["campaign_basis"], fa["adset_basis"], fa["ads"], fa["active"], fa["last_seen"]), ("estimated", "inferred", "inferred", 4, 4, None))
        self.assertIn("not public", fa["cost_note"])
        self.assertIn("proxy", fa["outcome_note"])
        self.assertEqual(fa["campaign"], "Trial & lead capture → a.example/test-ride")
        fb = [x for x in r["final_table"] if x["competitor"] == "B"][0]
        self.assertEqual((fb["basis"], fb["spend_low"], fb["spend_high"]), ("observed", 1000.0, 2000.0))  # the source printed it
        self.assertEqual(r["totals"]["est_spend"]["basis"], "estimated")  # mixed → estimated
        m = r["by_medium"][0]
        self.assertEqual((m["platform"], m["medium"], m["ads"], m["cost_anchor"], m["cost_basis"], m["own_cpm"], m["cpm_low"], m["cpm_high"]), ("Meta", "Instagram", 5, "own", "estimated", 200.0, 140.0, 280.0))
        months = {x["month"]: x for x in r["timeline"]}
        self.assertEqual(list(months)[0], "2026-05")
        self.assertEqual((months["2026-06"]["A"], months["2026-06"]["new_ads"], months["2026-10"]["A"], months["2026-08"]["B"]), (4, 4, 4, 1))
        self.assertAlmostEqual(sum(x["spend_low"] for x in r["timeline"]), r["totals"]["est_spend"]["low"], delta=len(r["timeline"]))
        self.assertEqual(r["what_worked"][0]["days"], 167.0)
        self.assertTrue(any("proxies" in a for a in r["assumptions"]))

    def test_no_own_data_is_assumed_and_empty_is_empty(self):
        r = self.run_([ad()], own=None)
        self.assertEqual((r["by_medium"][0]["cost_anchor"], r["by_medium"][0]["cost_basis"], r["vs_own"]["has_own_data"]), ("assumed", "assumed", False))
        self.assertIn("category assumptions", r["competitors"][0]["est_monthly_spend"]["method"])
        e = self.run_([])
        self.assertEqual((e["totals"]["ads"], e["by_medium"], e["final_table"], e["themes"]), (0, [], [], []))
        self.assertEqual(e["totals"]["est_spend"], {"low": None, "high": None, "basis": "estimated"})  # absent, never 0
        self.assertIsNone(e["competitors"][0]["est_monthly_spend"]["low"])
        self.assertTrue(any("absence in the sources" in l for l in e["learnings"]))
        self.assertEqual(len(e["timeline"]), 7)

    def test_themes_and_landing(self):
        self.assertEqual(themes_of("Zero down payment EMI plans")[0], "Finance & EMI")
        self.assertEqual(themes_of("Book a test ride at your doorstep")[0], "Trial & lead capture")
        self.assertEqual(themes_of("Festive discount ends soon. Save big")[0], "Price & offers")
        self.assertEqual(themes_of("zzz"), ["Brand / other"])
        self.assertEqual(landing_key("https://www.a.example/x/?utm=1"), "a.example/x")
        self.assertEqual(landing_key(""), "")

    def test_demo_fixture_end_to_end(self):
        rows = demo_rows(datetime.date(2026, 11, 14))
        r = analyze({"ads": rows, "competitors": [{"name": n} for n in ("Ather Energy", "Ola Electric", "TVS iQube", "Bajaj Chetak")], "own": OWN, "currency": "INR", "window": WIN, "today": "2026-11-14"})
        self.assertEqual(r["totals"]["ads"], len(rows))
        self.assertEqual(sum(c["ads_observed"] for c in r["competitors"]), len(rows))
        self.assertEqual(sum(m["ads"] for m in r["by_medium"]), len(rows))
        self.assertEqual(sum(t["ads"] for t in r["themes"]), len(rows))
        self.assertAlmostEqual(sum(c["est_window_spend"]["low"] for c in r["competitors"]), r["totals"]["est_spend"]["low"], delta=4)
        self.assertTrue(all(x["basis"] == "estimated" and x["spend_low"] <= x["spend_high"] for x in r["final_table"]))
        self.assertGreaterEqual(len(r["narrative_clusters"]), 3)
        self.assertTrue(all(c["distinctive_terms"] for c in r["competitors"]))
        self.assertLess(len(json.dumps(r)), 140000)


if __name__ == "__main__":
    unittest.main()
