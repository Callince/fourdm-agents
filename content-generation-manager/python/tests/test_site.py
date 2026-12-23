import datetime
import json
import os
import shutil
import tempfile
import unittest

import cgm.crawl
import cgm.fastcrawl
import cgm.site as site
from tests import fixtures_site as fx

SUMMARY_KEYS = {"key", "label", "url", "pages", "words", "method", "cached", "by_kind", "sample", "gaps", "notes"}

HOME_HTML = """<html lang="en-GB"><head><title>Steepwell — Loose Leaf Tea</title><meta name="description" content="Loose leaf tea, delivered fresh."></head><body>
<nav><a href="/login">Log in</a><a href="/cart">Cart (0)</a></nav><main><h1>Tea you will actually finish</h1>
<p>We are a small team who source loose leaf tea from growers we have met, and we ship it within a week of roasting. Every pouch carries the name of the estate and the month it was picked.</p>
<a href="/blog/how-to-brew-black-tea-without-bitterness">How to brew black tea without bitterness</a>
<a href="/blog/">Blog</a><a href="/products/everyday-assam">Everyday Assam</a><a href="/privacy-policy">Privacy</a>
<a href="/about-us">About us</a><a href="/account/register">Create account</a><a href="/files/menu.pdf">Menu</a>
<a href="https://elsewhere.example/tea">A partner</a></main></body></html>"""
ARTICLE_HTML = """<html><head><title>How to brew black tea without bitterness</title></head><body><main><h1>How to brew black tea without bitterness</h1>
<h2>Start with the water</h2><p>Bitter tea is nearly always a matter of heat or time. Bring fresh water to the boil, let it stand for half a minute, and pour it over one teaspoon of leaf for each cup.</p>
<h2>Time the steep</h2><p>Three minutes is enough for most black teas. If you want a stronger cup, add more leaf rather than more time, because the extra minutes only draw out tannin.</p></main></body></html>"""


class SiteCase(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="cgm-site-")
        self._crawl, self._fetch = cgm.crawl.crawl_site, cgm.fastcrawl.fetch_many

        def no_network(*a, **k):
            raise AssertionError("the network must not be touched in this test")
        cgm.crawl.crawl_site = no_network
        cgm.fastcrawl.fetch_many = no_network

    def tearDown(self):
        cgm.crawl.crawl_site, cgm.fastcrawl.fetch_many = self._crawl, self._fetch
        shutil.rmtree(self.dir, ignore_errors=True)

    def _age(self, key, hours):
        path = os.path.join(self.dir, key + ".json")
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
        doc["read_at"] = (datetime.datetime.utcnow() - datetime.timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(doc, f)


class TestCacheAndSummary(SiteCase):
    def test_cache_file_matches_the_contract(self):
        fx.build(self.dir)
        with open(os.path.join(self.dir, "brand.json"), encoding="utf-8") as f:
            doc = json.load(f)
        self.assertEqual(doc["key"], "brand")
        self.assertEqual(doc["label"], "Nilgiri Leaf")
        self.assertRegex(doc["read_at"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
        for p in doc["pages"]:
            self.assertEqual(set(p), set(site.PAGE_FIELDS))
            self.assertNotIn("status", p)
        self.assertEqual(len(doc["pages"]), len(fx.BRAND_PAGES))

    def test_fresh_cache_is_reused_without_a_crawl(self):
        fx.build(self.dir)
        out = site.site_read({"key": "brand", "label": "Nilgiri Leaf", "urls": [fx.B], "cache_dir": self.dir})
        self.assertTrue(SUMMARY_KEYS <= set(out))
        self.assertTrue(out["cached"])
        self.assertEqual(out["pages"], len(fx.BRAND_PAGES))
        self.assertEqual(out["method"], "scrapy")
        self.assertEqual(out["words"], sum(p["word_count"] for p in fx.BRAND_PAGES))

    def test_summary_builder(self):
        fx.build(self.dir)
        doc, gap = site.load_cache(self.dir, "comp-0")
        self.assertIsNone(gap)
        s = site.summarise(doc, cached=True)
        self.assertEqual(s["pages"], 6)
        kinds = dict((k["kind"], k) for k in s["by_kind"])
        self.assertEqual(kinds["blog"]["pages"], 4)
        self.assertEqual(kinds["blog"]["words"], 1450 + 1120 + 980 + 1680)
        self.assertEqual(s["by_kind"][0]["kind"], "blog")
        counts = [x["word_count"] for x in s["sample"]]
        self.assertEqual(counts, sorted(counts, reverse=True))
        self.assertEqual(s["sample"][0]["word_count"], 1680)
        self.assertEqual(set(s["sample"][0]), {"url", "title", "kind", "word_count"})
        self.assertLessEqual(len(s["sample"]), 25)
        # a page with no body text is counted and mentioned, never dropped
        b = site.summarise(site.load_cache(self.dir, "brand")[0], cached=True)
        self.assertTrue(any("no body text" in n for n in b["notes"]))

    def test_missing_and_broken_cache(self):
        doc, gap = site.load_cache(self.dir, "comp-9")
        self.assertEqual(doc["pages"], [])
        self.assertIn("not been read", gap)
        with open(os.path.join(self.dir, "serp.json"), "w") as f:
            f.write("{not json")
        doc, gap = site.load_cache(self.dir, "serp")
        self.assertEqual(doc["pages"], [])
        self.assertIn("could not be read", gap)

    def test_bad_input(self):
        with self.assertRaises(ValueError):
            site.site_read({"key": "../etc/passwd", "urls": [fx.B], "cache_dir": self.dir})
        with self.assertRaises(ValueError):
            site.site_read({"key": "brand", "urls": [fx.B]})
        with self.assertRaises(ValueError):
            site.site_read({"key": "brand", "urls": [], "cache_dir": self.dir})

    def test_stale_cache_or_force_crawls_again_and_rewrites(self):
        fx.build(self.dir)
        calls = []

        def fake_crawl(urls, max_pages=40, budget_s=90, label="site", selenium=True, apify_token=None):
            calls.append((list(urls), max_pages, budget_s, selenium))
            pages = [dict(p, depth=0, seed=True) for p in fx.BRAND_PAGES[:3]] + [dict(fx.BRAND_PAGES[3], status=404)]
            return {"pages": pages, "method": "scrapy", "notes": ["1 URL(s) skipped because robots.txt disallows them."], "gaps": [], "stats": {}, "seconds": 1.2}
        cgm.crawl.crawl_site = fake_crawl
        self._age("brand", 30)
        out = site.site_read({"key": "brand", "label": "Nilgiri Leaf", "urls": ["nilgirileaf.example"], "cache_dir": self.dir, "max_pages": 5, "budget_s": 30, "selenium": False})
        self.assertFalse(out["cached"])
        self.assertEqual(out["pages"], 3)  # the 404 page is not kept
        self.assertEqual(calls[0], (["https://nilgirileaf.example"], 5, 30, False))
        self.assertTrue(any("robots.txt" in n for n in out["notes"]))
        again = site.site_read({"key": "brand", "urls": [fx.B], "cache_dir": self.dir})
        self.assertTrue(again["cached"])
        self.assertEqual(len(calls), 1)
        site.site_read({"key": "brand", "urls": [fx.B], "cache_dir": self.dir, "force": True})
        self.assertEqual(len(calls), 2)

    def test_failed_reread_keeps_the_old_copy(self):
        fx.build(self.dir)
        cgm.crawl.crawl_site = lambda *a, **k: {"pages": [], "method": "none", "notes": [], "gaps": ["Nilgiri Leaf: the server did not answer."], "stats": {}, "seconds": 3}
        out = site.site_read({"key": "brand", "label": "Nilgiri Leaf", "urls": [fx.B], "cache_dir": self.dir, "force": True})
        self.assertEqual(out["pages"], len(fx.BRAND_PAGES))
        self.assertTrue(out["cached"])
        self.assertIn("Nilgiri Leaf: the server did not answer.", out["gaps"])
        self.assertEqual(len(site.load_cache(self.dir, "brand")[0]["pages"]), len(fx.BRAND_PAGES))

    def test_unreadable_site_is_a_gap_not_a_crash(self):
        cgm.crawl.crawl_site = lambda *a, **k: {"pages": [], "method": "none", "notes": [], "gaps": ["X: no page could be read."], "stats": {}, "seconds": 3}
        out = site.site_read({"key": "comp-3", "label": "X", "urls": ["https://x.example"], "cache_dir": self.dir})
        self.assertEqual((out["pages"], out["words"], out["method"]), (0, 0, "none"))
        self.assertEqual(out["by_kind"], [])
        self.assertTrue(out["gaps"])


class TestFetchPaths(SiteCase):
    def test_pick_links_prefers_content_and_skips_chrome(self):
        from cgm.crawl.parse import parse_page
        home = parse_page(HOME_HTML, fx.C0 + "/", 200, 0)
        picked = site.pick_links(home, 4)
        self.assertEqual(picked[0], fx.C0 + "/blog/how-to-brew-black-tea-without-bitterness")
        self.assertIn(fx.C0 + "/products/everyday-assam", picked)
        joined = " ".join(picked)
        for bad in ("login", "cart", "privacy", "register", ".pdf", "elsewhere"):
            self.assertNotIn(bad, joined)

    def test_read_many_side_by_side(self):
        asked = []

        def fake_fetch(urls, workers=12, timeout=12):
            asked.append(list(urls))
            out = []
            for u in urls:
                if "chaicrate" in u:
                    out.append({"url": u, "final_url": u, "status": None, "html": "", "error": "did not answer (ConnectTimeout)"})
                elif u.rstrip("/") == fx.C0:
                    out.append({"url": u, "final_url": fx.C0 + "/", "status": 200, "html": HOME_HTML, "error": None})
                elif "about-us" in u:
                    out.append({"url": u, "final_url": u, "status": 404, "html": "<html></html>", "error": "HTTP 404"})
                else:
                    out.append({"url": u, "final_url": u, "status": 200, "html": ARTICLE_HTML, "error": None})
            return out
        cgm.fastcrawl.fetch_many = fake_fetch
        out = site.site_read_many({"sites": [{"key": "comp-0", "label": "Steepwell", "url": fx.C0}, {"key": "comp-1", "label": "Chai Crate", "url": "www.chaicrate.example"},
                                            {"key": "comp-2", "label": "No URL"}], "pages_each": 3, "cache_dir": self.dir})
        self.assertEqual(len(out["sites"]), 3)
        a, b, c = out["sites"]
        for s in out["sites"]:
            self.assertTrue(SUMMARY_KEYS <= set(s))
        self.assertEqual(a["pages"], 3)
        self.assertEqual(a["method"], "requests")
        self.assertFalse(a["cached"])
        self.assertEqual(a["sample"][0]["kind"], "blog")
        self.assertEqual(b["pages"], 0)
        self.assertTrue(any("ConnectTimeout" in g for g in b["gaps"]))
        self.assertTrue(any("no URL" in g for g in c["gaps"]))
        self.assertEqual(asked[0], [fx.C0, "https://www.chaicrate.example"])
        self.assertTrue(os.path.isfile(os.path.join(self.dir, "comp-0.json")))
        # second call: the fresh copy is reused, only the failed site is asked again
        del asked[:]
        again = site.site_read_many({"sites": [{"key": "comp-0", "label": "Steepwell", "url": fx.C0}, {"key": "comp-1", "label": "Chai Crate", "url": fx.C1}], "cache_dir": self.dir})
        self.assertTrue(again["sites"][0]["cached"])
        self.assertEqual(asked[0], [fx.C1])

    def test_fetch_urls(self):
        def fake_fetch(urls, workers=12, timeout=12):
            return [{"url": u, "final_url": u, "status": 200, "html": ARTICLE_HTML, "error": None} if "good" in u else
                    {"url": u, "final_url": u, "status": 403, "html": "<html><title>Just a moment...</title></html>", "error": "HTTP 403"} for u in urls]
        cgm.fastcrawl.fetch_many = fake_fetch
        out = site.site_fetch_urls({"key": "serp", "label": "Search results", "urls": ["https://a.example/good-guide", "https://b.example/blocked"], "cache_dir": self.dir})
        self.assertTrue(SUMMARY_KEYS <= set(out))
        self.assertEqual(out["pages"], 1)
        self.assertEqual(len(out["gaps"]), 1)
        self.assertIn("HTTP 403", out["gaps"][0])
        doc, gap = site.load_cache(self.dir, "serp")
        self.assertIsNone(gap)
        self.assertEqual(doc["pages"][0]["h2"], ["Start with the water", "Time the steep"])
        self.assertGreater(doc["pages"][0]["word_count"], 60)
        with self.assertRaises(ValueError):
            site.site_fetch_urls({"key": "serp", "urls": [], "cache_dir": self.dir})


if __name__ == "__main__":
    unittest.main()
