"""S4 (Site) unit tests — parsers and checks on HTML fixtures written here. No network.

    cd python && ../.venv/bin/python -m unittest tests.test_s4
"""
import csv
import json
import os
import tempfile
import unittest

from scm import demoworld as W
from scm.sitecrawl.parse import parse_html, norm_url, in_scope, render_diff, registrable
from scm.sitecrawl.robots import parse_robots, robots_allows, blocking_rule, parse_sitemap
from scm.sitecrawl.schema import validate_blocks, build_jsonld, expected_types, has_type, placeholders
from scm.sitecrawl.assemble import assemble, path_patterns, to_row, classify_page_type
from scm.sitecrawl.load import rows_to_csv, load_pages, norm_path
from scm.sitecrawl.run import dedupe, pick_render_samples
from scm.sitecrawl.demo import demo_crawl, build_site
from scm.onpage import copy as C

PAGE = """<!doctype html><html lang="en-IN"><head><meta charset="utf-8"><title>Blue Widget – Price &amp; Specs | Acme</title>
<meta name="description" content="The Acme blue widget: price, sizes and delivery."><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="index, follow"><link rel="canonical" href="/widgets/blue?utm_source=x"><link rel="alternate" hreflang="en-in" href="https://acme.test/widgets/blue">
<link rel="alternate" hreflang="en_GB" href="https://acme.test/uk/widgets/blue"><meta property="og:title" content="Blue Widget">
<script src="/a.js"></script><script src="https://cdn.other.test/t.js" async></script><script src="/b.js" defer></script>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Blue Widget","offers":{"@type":"Offer","price":"499"}}</script>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Article",}</script>
</head><body><header><nav><a href="/">Home</a><a href="/widgets">Widgets</a></nav></header>
<main><h1>Blue Widget</h1><p>The blue widget is our most popular widget for small workshops.</p><h3>Sizes</h3><p>Small, medium and large.</p>
<h2>How long does delivery take?</h2><p>Two to four working days anywhere in India.</p>
<img src="/img/blue-widget-front.jpg" alt="Blue widget, front view" width="600" height="400"><img src="/img/IMG_0042.jpg"><img src="/px.gif" width="1" height="1">
<a href="/widgets/red">Red widget</a> <a href="/widgets/red#specs">click here</a> <a href="/docs/manual.pdf">Manual</a> <a href="https://other.test/x" rel="nofollow">Partner</a>
<a href="mailto:hi@acme.test">Mail</a><form action="/buy" method="post"><input name="q"></form><iframe src="https://www.youtube.com/embed/abc"></iframe></main>
<script>var hidden = "these words are script, not copy";</script></body></html>"""


class ParseTests(unittest.TestCase):
    def setUp(self):
        self.r = parse_html(PAGE, "https://acme.test/widgets/blue", 200, {"X-Robots-Tag": "noarchive", "Strict-Transport-Security": "max-age=1", "X-Powered-By": "Next.js"})

    def test_head(self):
        r = self.r
        self.assertEqual(r["title"], "Blue Widget – Price & Specs | Acme")
        self.assertEqual((r["title_count"], r["desc_count"], r["h1_count"]), (1, 1, 1))
        self.assertEqual(r["meta_description"], "The Acme blue widget: price, sizes and delivery.")
        self.assertEqual(r["canonical"], "https://acme.test/widgets/blue")  # resolved, tracking parameter dropped
        self.assertEqual(r["lang"], "en-IN")
        self.assertTrue(r["viewport"] and r["charset"] and r["doctype"])
        self.assertIn("x-robots-tag: noarchive", r["robots"])
        self.assertFalse(r["noindex"])
        self.assertEqual([h["lang"] for h in r["hreflang"]], ["en-in", "en_GB"])
        self.assertTrue(r["security"]["hsts"])
        self.assertFalse(r["security"]["csp"])
        self.assertEqual(r["server"], "Next.js")

    def test_noindex_from_header_and_meta(self):
        self.assertTrue(parse_html("<html><body>x</body></html>", "https://a.test/", 200, {"x-robots-tag": "noindex"})["noindex"])
        self.assertTrue(parse_html('<html><head><meta name="ROBOTS" content="NOINDEX,follow"></head><body>x</body></html>', "https://a.test/")["noindex"])

    def test_copy_headings_and_faq(self):
        r = self.r
        self.assertNotIn("script", r["text_excerpt"])
        self.assertTrue(25 <= r["word_count"] <= 45, r["word_count"])  # nav + main copy; script text not counted
        self.assertEqual([h["level"] for h in r["headings"]], [1, 3, 2])
        self.assertEqual(r["heading_skips"], 1)  # h1 → h3
        self.assertEqual(r["faq_pairs"], [{"q": "How long does delivery take?", "a": "Two to four working days anywhere in India."}])

    def test_links_images_scripts(self):
        r = self.r
        to = [l["to"] for l in r["links"]]
        self.assertIn("https://acme.test/widgets/red", to)
        self.assertIn("https://acme.test/", to)
        self.assertNotIn("https://acme.test/docs/manual.pdf", to)
        self.assertEqual(r["pdf_links"], ["https://acme.test/docs/manual.pdf"])
        self.assertEqual(r["external_links"], 1)
        self.assertEqual(r["generic_anchors"], 1)
        self.assertTrue(next(l for l in r["links"] if l["to"] == "https://acme.test/widgets")["nav"])
        self.assertEqual((r["images"], r["images_missing_alt"]), (2, 1))  # the 1×1 pixel is not a content image
        self.assertEqual(r["image_samples"][0], {"src": "https://acme.test/img/IMG_0042.jpg", "alt": ""})
        self.assertEqual((r["scripts_external"], r["scripts_blocking"]), (3, 1))
        self.assertEqual(r["third_party_hosts"], ["cdn.other.test"])
        self.assertEqual((r["forms"], r["videos"]), (1, 1))  # the form is counted, never submitted
        self.assertIn("Next.js", parse_html('<html><body><script id="__NEXT_DATA__" type="application/json">{}</script></body></html>', "https://a.test/")["signs"])

    def test_jsonld(self):
        r = self.r
        self.assertIn("Product", r["schema_types"])
        self.assertIn("Offer", r["schema_types"])
        self.assertTrue(any("clean-up" in e["error"] for e in r["schema_errors"]))  # trailing comma block
        issues = validate_blocks(r["schema_blocks"])
        self.assertTrue(any(i["severity"] == "error" and "Offer is missing required priceCurrency" in i["error"] for i in issues), issues)
        self.assertTrue(any(i["severity"] == "error" and "Article is missing required headline" in i["error"] for i in issues))
        bad = parse_html('<html><head><script type="application/ld+json">{not json</script></head><body></body></html>', "https://a.test/")
        self.assertEqual(bad["schema_errors"][0]["error"], "JSON-LD is not valid JSON")

    def test_nested_organization_is_not_an_error(self):
        blocks = [{"@context": "https://schema.org", "@type": "Service", "name": "Fitting", "provider": {"@type": "Organization", "name": "Acme"}}]
        self.assertEqual([i for i in validate_blocks(blocks) if i["severity"] == "error"], [])
        self.assertTrue(any("FAQPage question needs" in i["error"] for i in validate_blocks([{"@context": "https://schema.org", "@type": "FAQPage", "mainEntity": [{"@type": "Question", "name": "Q"}]}])))

    def test_urls_and_scope(self):
        self.assertEqual(norm_url("HTTPS://Acme.Test:443/a?utm_medium=x&b=1#frag"), "https://acme.test/a?b=1")
        self.assertEqual(norm_url("mailto:x@y.z"), "")
        self.assertEqual(registrable("https://shop.acme.co.in/x"), "acme.co.in")
        self.assertTrue(in_scope("https://blog.acme.test/x", "https://www.acme.test/", "domain"))
        self.assertFalse(in_scope("https://blog.acme.test/x", "https://www.acme.test/", "subdomain"))
        self.assertTrue(in_scope("https://acme.test/in/shop/a", "https://www.acme.test/in/", "folder"))
        self.assertFalse(in_scope("https://acme.test/us/shop/a", "https://www.acme.test/in/", "folder"))
        self.assertFalse(in_scope("https://acme.test/india", "https://www.acme.test/in", "folder"))

    def test_render_diff(self):
        raw = parse_html('<html><head><title>Loading</title></head><body><div id="root"></div><a href="/a">A</a></body></html>', "https://a.test/p")
        ren = parse_html('<html><head><title>Blue Widget</title><script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"x","offers":{}}</script></head><body><h1>Blue</h1><p>'
                         + "word " * 300 + '</p><a href="/a">A</a><a href="/b">B</a><a href="/c">C</a></body></html>', "https://a.test/p")
        d = render_diff(raw, ren)
        self.assertEqual((d["words_raw"], d["links_raw"], d["links_rendered"]), (1, 1, 3))
        self.assertGreater(d["words_rendered"], 300)
        self.assertTrue(d["title_changed"] and d["h1_only_rendered"])
        self.assertEqual(d["schema_only_rendered"], ["Product"])
        self.assertEqual(d["links_only_rendered"], ["https://a.test/b", "https://a.test/c"])


class RobotsSitemapTests(unittest.TestCase):
    TXT = "User-agent: *\nDisallow: /private/\nAllow: /private/open\nDisallow: /*?sort=\nDisallow: /tmp$\n\nUser-agent: Googlebot\nDisallow: /nogoogle/\nfoo bar\nSitemap: https://a.test/sitemap.xml\nCrawl-delay: 2\n"

    def test_robots(self):
        p = parse_robots(self.TXT)
        self.assertEqual(p["sitemaps"], ["https://a.test/sitemap.xml"])
        self.assertEqual(p["crawl_delay"], 2.0)
        self.assertTrue(any("unparseable" in e for e in p["errors"]))
        self.assertFalse(robots_allows(p, "https://a.test/private/x", "bingbot"))
        self.assertTrue(robots_allows(p, "https://a.test/private/open/x", "bingbot"))  # the longer Allow wins
        self.assertFalse(robots_allows(p, "https://a.test/list?sort=price", "bingbot"))
        self.assertTrue(robots_allows(p, "https://a.test/tmp/x", "bingbot"))
        self.assertFalse(robots_allows(p, "https://a.test/tmp", "bingbot"))
        self.assertTrue(robots_allows(p, "https://a.test/private/x", "googlebot"))  # Googlebot has its own group
        self.assertFalse(robots_allows(p, "https://a.test/nogoogle/x", "googlebot"))
        self.assertEqual(blocking_rule(p, "https://a.test/private/x", "bingbot"), "/private/")
        self.assertTrue(parse_robots("<html><body>404</body></html>")["errors"])
        self.assertTrue(robots_allows(parse_robots(""), "https://a.test/x"))

    def test_sitemap(self):
        idx = parse_sitemap(b'<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://a.test/s1.xml</loc></sitemap></sitemapindex>')
        self.assertEqual((idx["kind"], idx["sitemaps"]), ("index", ["https://a.test/s1.xml"]))
        us = parse_sitemap('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc> https://a.test/a </loc><lastmod>2026-01-02</lastmod></url><url><loc>https://a.test/b</loc></url></urlset>')
        self.assertEqual(us["urls"], [{"loc": "https://a.test/a", "lastmod": "2026-01-02"}, {"loc": "https://a.test/b", "lastmod": ""}])
        import gzip
        self.assertEqual(parse_sitemap(gzip.compress(b"<urlset><url><loc>https://a.test/z</loc></url></urlset>"))["urls"][0]["loc"], "https://a.test/z")
        self.assertEqual(parse_sitemap(b"<html><body>no</body></html>")["kind"], "invalid")


class SchemaPackTests(unittest.TestCase):
    def test_expected_and_builders(self):
        page = {"url": "https://acme.test/widgets/blue", "page_type": "product", "h1": "Blue Widget", "title": "Blue Widget | Acme", "meta_description": "The Acme blue widget.", "faq_pairs": [], "videos": 1,
                "image_samples": [{"src": "https://acme.test/i.jpg", "alt": ""}]}
        types = [t for t, _why in expected_types(page)]
        self.assertEqual(types, ["BreadcrumbList", "Product", "VideoObject"])
        self.assertEqual([t for t, _ in expected_types({"url": "https://acme.test/", "page_type": "home"})], ["Organization", "WebSite"])
        self.assertTrue(has_type(["AutoDealer"], "LocalBusiness") and has_type(["BlogPosting"], "Article") and not has_type(["Product"], "Article"))
        for t in ("Organization", "WebSite", "BreadcrumbList", "Product", "Offer", "Review", "FAQPage", "Article", "LocalBusiness", "Service", "VideoObject", "Event"):
            block = build_jsonld(t, page, "Acme", "https://acme.test")
            self.assertTrue(block.startswith('<script type="application/ld+json">'), t)
            data = json.loads(block.split("\n", 1)[1].rsplit("\n", 1)[0])
            self.assertEqual(data["@context"], "https://schema.org")
            # a built block is structurally valid: the only thing left to do is replace the marked placeholders
            self.assertEqual([i for i in validate_blocks([data]) if i["severity"] == "error"], [], t)
        prod = build_jsonld("Product", page, "Acme", "https://acme.test")
        self.assertIn('"name": "Blue Widget"', prod)        # filled from the page
        self.assertIn('"price": "REPLACE:', prod)            # a price is never invented
        self.assertGreaterEqual(placeholders(prod), 4)
        crumbs = json.loads(build_jsonld("BreadcrumbList", page, "Acme", "https://acme.test").split("\n", 1)[1].rsplit("\n", 1)[0])
        self.assertEqual([i["name"] for i in crumbs["itemListElement"]], ["Home", "Widgets", "Blue Widget"])
        faq = build_jsonld("FAQPage", dict(page, faq_pairs=[{"q": "Is it blue?", "a": "Yes."}]), "Acme", "https://acme.test")
        self.assertIn('"name": "Is it blue?"', faq)
        self.assertEqual(placeholders(faq), 0)


def _rec(url, links=(), status=200, **kw):
    r = {"url": url, "status": status, "is_own": True, "links": [{"to": u, "anchor": "a"} for u in links], "schema_types": [], "dom_sig": kw.pop("sig", "s1"), "canonical": "", "noindex": False}
    r.update(kw)
    return r


class AssembleTests(unittest.TestCase):
    def test_graph_chain_orphan_indexable(self):
        H = "https://a.test"
        recs = [
            _rec(H + "/", [H + "/old", H + "/shop", H + "/gone"]), _rec(H + "/shop", [H + "/shop/a", H + "/"]), _rec(H + "/shop/a", [H + "/shop/b"]), _rec(H + "/shop/b", canonical=H + "/shop/a"),
            _rec(H + "/old", status=301, redirect_to=H + "/mid"), _rec(H + "/mid", status=302, redirect_to=H + "/shop"), _rec(H + "/gone", status=404),
            _rec(H + "/lonely"), _rec(H + "/secret", noindex=True), _rec(H + "/private/x"),
        ]
        robots = parse_robots("User-agent: *\nDisallow: /private/\n")
        recs, summary = assemble(recs, H + "/", robots, [H + "/lonely", H + "/shop", H + "/old"])
        by = {r["url"]: r for r in recs}
        self.assertEqual([by[H + p]["depth"] for p in ("/", "/shop", "/shop/a", "/shop/b")], [0, 1, 2, 3])
        self.assertIsNone(by[H + "/lonely"]["depth"])
        self.assertTrue(by[H + "/lonely"]["orphan"] and by[H + "/lonely"]["in_sitemap"])
        self.assertFalse(by[H + "/shop"]["orphan"])
        self.assertEqual(by[H + "/shop"]["inlinks"], 1)  # the home page, through the redirect chain
        self.assertEqual(summary["chains"][0]["from"], H + "/old")
        self.assertEqual(summary["chains"][0]["hops"], [H + "/mid", H + "/shop"])
        self.assertEqual(by[H + "/"]["redirect_out"][0]["final"], H + "/shop")
        self.assertEqual(by[H + "/"]["broken_out"][0]["status"], 404)
        self.assertEqual(summary["broken_targets"], 1)
        self.assertFalse(by[H + "/shop/b"]["indexable"])   # canonical points elsewhere
        self.assertFalse(by[H + "/secret"]["indexable"])   # noindex
        self.assertFalse(by[H + "/private/x"]["indexable"])  # robots.txt
        self.assertTrue(by[H + "/shop/a"]["indexable"])
        self.assertEqual(by[H + "/"]["page_type"], "home")
        row = to_row(by[H + "/"], "a.test")
        self.assertEqual(row["facts"]["redirect_out"][0]["hops"], 2)
        self.assertNotIn("schema_blocks", row)

    def test_redirect_loop(self):
        H = "https://a.test"
        recs, summary = assemble([_rec(H + "/", [H + "/x"]), _rec(H + "/x", status=301, redirect_to=H + "/y"), _rec(H + "/y", status=301, redirect_to=H + "/x")], H + "/")
        self.assertTrue(any(r.get("chain_loop") for r in recs))

    def test_templates_and_types(self):
        urls = ["https://a.test/dealers/pune", "https://a.test/dealers/kochi", "https://a.test/dealers/chennai", "https://a.test/about", "https://a.test/blog/2024/post", "https://a.test/p/12345"]
        pats = path_patterns(urls)
        self.assertEqual(pats["https://a.test/dealers/pune"], "/dealers/*")
        self.assertEqual(pats["https://a.test/about"], "/about")
        self.assertEqual(pats["https://a.test/p/12345"], "/p/{n}")
        self.assertEqual(classify_page_type({"url": "https://a.test/blog/x", "schema_types": []}, "https://a.test/"), "article")
        self.assertEqual(classify_page_type({"url": "https://a.test/x", "schema_types": ["Product"]}, "https://a.test/"), "product")
        self.assertEqual(classify_page_type({"url": "https://a.test/stores/pune", "schema_types": []}, "https://a.test/"), "location")
        self.assertEqual(classify_page_type({"url": "https://a.test/privacy-policy", "schema_types": []}, "https://a.test/"), "other")

    def test_dedupe_and_samples(self):
        recs = dedupe([{"url": "https://a.test/x", "status": 301, "redirect_to": "https://a.test/y"}, {"url": "https://a.test/x/", "status": 200}, {"url": "https://a.test/y", "status": None}])
        self.assertEqual(sorted((r["url"], r["status"]) for r in recs), [("https://a.test/x/", 200), ("https://a.test/y", None)])
        samples, n = pick_render_samples([{"url": "u1", "status": 200, "template": "A", "inlinks": 1}, {"url": "u2", "status": 200, "template": "A", "inlinks": 9}, {"url": "u3", "status": 200, "template": "B", "inlinks": 2}], 1)
        self.assertEqual((samples, n), (["u2"], 2))


class DemoSiteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.d = demo_crawl()
        cls.rows = {r["url"].replace("https://" + W.DOMAIN, ""): r for r in cls.d["rows"] if r["is_own"]}
        cls.tmp = tempfile.mkdtemp()
        cls.csv = rows_to_csv(cls.d["rows"], os.path.join(cls.tmp, "pages.csv"))

    def test_derives_from_demoworld_and_is_deterministic(self):
        for p in W.pages():
            self.assertIn(p["path"], self.rows, p["path"])
            self.assertEqual(self.rows[p["path"]]["page_type"], p["page_type"], p["path"])
        self.assertEqual(json.dumps(demo_crawl()["rows"], sort_keys=True), json.dumps(self.d["rows"], sort_keys=True))
        self.assertTrue(all(r["facts"]["source"] == "demo" for r in self.d["rows"]))

    def test_deliberate_imperfections(self):
        r = self.rows
        self.assertEqual(r["/s1"]["title"], r["/s2"]["title"])
        self.assertGreaterEqual(len([x for x in r.values() if x["status"] == 200 and x["indexable"] and not x["meta_description"]]), 7)
        self.assertLess(r["/guides/ev-subsidy"]["word_count"], 200)
        d = r["/s1"]["render_diff"] or r["/s2"]["render_diff"]
        self.assertGreater(d["words_rendered"], 10 * d["words_raw"])
        self.assertGreaterEqual(len(d["links_only_rendered"]), 3)
        self.assertNotIn("Product", r["/s2"]["schema_types"])
        self.assertNotIn("FAQPage", r["/faq"]["schema_types"])
        self.assertEqual(len(r["/faq"]["facts"]["faq_pairs"]), 8)
        self.assertEqual(sorted(p for p, x in r.items() if x["facts"].get("orphan")), sorted("/charging/" + W.slug(c) for c in W.CITIES))
        self.assertEqual(r["/scooters"]["facts"]["chain"][-1], "https://%s/electric-scooters" % W.DOMAIN)
        self.assertEqual(r["/charging/installation"]["status"], 404)
        self.assertFalse(r["/s2/price/pune"]["indexable"])
        self.assertEqual(r["/technology/battery-range"]["depth"], 4)
        self.assertGreaterEqual(sum(x["images_missing_alt"] or 0 for x in r.values()), 9)
        self.assertEqual(r["/about"]["h1"], "")
        self.assertEqual(r["/compare"]["facts"]["h1_count"], 2)
        self.assertEqual(r["/about"]["facts"]["mixed_content"], 1)
        self.assertNotIn("?", "".join(r))  # the JS-only colour variants are never discovered by the raw-HTML crawl
        site, robots, sitemap = build_site()
        self.assertNotIn("Sitemap:", robots)
        self.assertIn("/scooters</loc>", sitemap)

    def test_technical_audit(self):
        from scm.technical.audit import audit
        o = audit({"pages_csv": self.csv, "keep_csv": True, "site_info": dict(self.d["site_info"], summary=self.d["summary"]), "brand": W.BRAND, "brand_url": "https://" + W.DOMAIN, "cms_brief": "Headless (Next.js / Nuxt / other)",
                   "directives": ["Serve primary content without requiring JavaScript [confirmed]", "Use valid structured data", "Something no check covers"]})
        self.assertTrue(0 < o["score"] < 100)
        self.assertEqual([a["area"] for a in o["areas"]], ["Crawling & indexing", "Performance & page experience", "JavaScript", "Schema", "Code & templates", "Platform"])
        checks = " | ".join(i["check"] for i in o["issues"])
        for needle in ("Redirects go straight", "missing pages (4xx)", "reachable through internal links", "canonicalised to another URL", "Main content is in the raw HTML", "Product markup", "Images have alt text", "The sitemap is declared"):
            self.assertIn(needle, checks)
        for i in o["issues"]:
            self.assertTrue(i["id"].startswith("TI-") and i["severity"] in ("critical", "high", "medium", "low") and i["status"] in ("fail", "warn") and len(i["fix"]) > 30 and i["why"], i)
        self.assertEqual(o["platform"]["cms"], "Next.js")
        self.assertTrue(o["platform"]["matches_brief"])
        self.assertEqual([d["status"] for d in o["directives"]], ["fail", "fail", "not mapped"])
        self.assertTrue(any(n["check"].startswith("Core Web Vitals") for n in o["not_assessed"]))  # no speed data given → not assessed, not passed
        miss = {(m["type"], m["page_type"]) for m in o["schema"]["missing"]}
        self.assertIn(("FAQPage", "faq"), miss)
        self.assertIn(("LocalBusiness", "location"), miss)
        self.assertNotIn("https://%s/dealers" % W.DOMAIN, next(m for m in o["schema"]["missing"] if m["type"] == "LocalBusiness")["urls"])  # a list of dealers is not one business
        self.assertTrue(all(v["basis"] == "crawl" for v in o["vs_competitors"]))

    def test_technical_audit_on_an_unreadable_site(self):
        from scm.technical.audit import audit
        o = audit({"pages_csv": None, "site_info": {"robots_status": 403, "robots": {}, "sitemaps": [], "summary": {}}, "brand": "Acme", "brand_url": "https://acme.invalid"})
        self.assertIsNone(o["score"])
        self.assertEqual((o["issues"], o["wins"]), ([], []))
        self.assertEqual(len(o["not_assessed"]), 6)

    def test_load_roundtrip(self):
        pages = load_pages(self.csv, keep=True)
        self.assertEqual(len(pages), len(self.d["rows"]))
        p = next(x for x in pages if x["url"].endswith("/faq"))
        self.assertTrue(p["is_own"] and p["indexable"] and isinstance(p["links"], list) and isinstance(p["facts"]["faq_pairs"], list) and isinstance(p["word_count"], int))
        self.assertEqual(norm_path("https://A.test/Blog/Post/?x=1"), "/blog/post")

    def _gsc(self):
        path = os.path.join(self.tmp, "gsc.csv")
        H = "https://" + W.DOMAIN
        rows = [[H + "/guides/ev-subsidy", "electric scooter subsidy", 9, 2700, 38, 36, 2700], [H + "/blog/old-fame-subsidy-explained", "electric scooter subsidy", 27, 3150, 14, 54, 3100],
                [H + "/compare", "ather vs ola", 18, 4500, 21, 99, 4500], [H + "/charging", "electric scooter charging", 108, 5400, 9, 72, 5300], [H + "/s2", "voltra s2", 3600, 14400, 1.2, 3400, 14000],
                [H + "/electric-scooters", "electric scooter", 225, 81000, 27, 216, 80000]]
        with open(path, "w", newline="") as f:
            w = csv.writer(f)
            w.writerow(["page", "query", "clicks", "impressions", "position", "clicks_prev", "impressions_prev"])
            w.writerows(rows)
        return path

    def _portfolio(self):
        H = "https://" + W.DOMAIN
        return [{"keyword": k["keyword"], "cluster": k["cluster"], "kw_type": k["kw_type"], "intent": k["intent"], "volume": k["volume"], "target_page": (H + k["page"]) if k["page"] else H + "/rent/" + W.slug(k["keyword"].split(" in ")[-1]),
                 "page_action": "improve" if k["page"] else "create", "exp_clicks": round(k["volume"] * 0.03)} for k in W.keywords()]

    def test_onpage_audit(self):
        from scm.onpage.audit import audit
        o = audit({"pages_csv": self.csv, "keep_csv": True, "gsc_csv": self._gsc(), "portfolio": self._portfolio(), "brand": W.BRAND, "brand_terms": W.BRAND_TERMS, "capacity": 12, "months": ["2026-11", "2026-12", "2027-01"]})
        by = {p["path"]: p for p in o["pages"]}
        self.assertTrue(o["has_gsc"] and not o["has_ga4"])
        self.assertIn(by["/blog/old-fame-subsidy-explained"]["decision"], ("merge", "redirect"))
        self.assertEqual(by["/blog/old-fame-subsidy-explained"]["merge_into"], "/guides/ev-subsidy")  # the keyword agent's target page keeps the keyword
        self.assertEqual(by["/guides/ev-subsidy"]["decision"], "improve")
        self.assertTrue(any("thin" in i for i in by["/guides/ev-subsidy"]["issues"]) and any("outdated" in i for i in by["/guides/ev-subsidy"]["issues"]))
        self.assertTrue(any("decayed" in i for i in by["/compare"]["issues"]))
        self.assertTrue(any("JavaScript" in i for i in by["/s2"]["issues"]) and not any(i.startswith("thin") for i in by["/s2"]["issues"]))  # unknown rendered length is not called thin
        self.assertEqual(by["/charging"]["traffic"]["clicks"], 108.0)
        self.assertEqual(by["/charging"]["traffic"]["basis"], "observed")
        self.assertIsNone(by["/charging"]["traffic"]["sessions"])  # GA4 not supplied → absent, not zero
        self.assertEqual(by["/guides/ev-subsidy"]["vs_top"]["verdict"], "thinner")
        self.assertEqual(o["metadata"]["counts"]["dup_title"], 2)
        self.assertGreaterEqual(o["metadata"]["counts"]["missing_desc"], 7)
        titles = [r["title_new"].lower() for r in o["metadata"]["rewrites"] if r["title_new"]]
        self.assertEqual(len(titles), len(set(titles)))
        for r in o["metadata"]["rewrites"]:
            self.assertTrue(r["title_new"] is None or len(r["title_new"]) <= 60, r["title_new"])
            self.assertTrue(r["desc_new"] is None or len(r["desc_new"]) <= 160, r["desc_new"])
        self.assertTrue(any(g["page_to_create"] and "rent" in g["page_to_create"] for g in o["gaps"]))
        self.assertTrue(all(len([i for i in m["items"] if i["counts_to_capacity"]]) <= 12 for m in o["calendar"]))
        self.assertTrue(o["briefs"] and all(b["outline"] and b["proof"] and b["keyword"] for b in o["briefs"]))
        self.assertTrue(all(a["needs_review"] for a in o["alt"]["rewrites"]))

    def test_onpage_without_first_party_or_portfolio(self):
        from scm.onpage.audit import audit
        o = audit({"pages_csv": self.csv, "keep_csv": True, "brand": W.BRAND, "months": ["2026-11"]})
        self.assertFalse(o["has_gsc"])
        self.assertTrue(all(p["traffic"] is None for p in o["pages"]))
        self.assertFalse(any(p["decision"] == "remove" for p in o["pages"]))  # nothing is removed on traffic grounds without traffic data
        self.assertEqual(o["gaps"], [])
        self.assertEqual(o["capacity"]["basis"], "assumed")

    def test_architecture_audit(self):
        from scm.architecture import _audit, pagerank
        H = "https://" + W.DOMAIN
        o = _audit({"pages_csv": self.csv, "keep_csv": True, "gsc_csv": self._gsc(), "portfolio": self._portfolio(), "brand_terms": W.BRAND_TERMS, "priority_pages": [H + "/s2"], "start_url": H + "/"})
        self.assertEqual(len(o["orphans"]), 5)
        self.assertTrue(any(d["url"].endswith("/technology/battery-range") and d["depth"] == 4 for d in o["deep_targets"]))
        c = next(x for x in o["cannibalisation"] if x["keyword"] == "electric scooter subsidy")
        self.assertTrue(c["keep"].endswith("/guides/ev-subsidy") and c["decision"] in ("merge", "redirect"))
        self.assertTrue(any(r["from"].endswith("/scooters") and r["to"].endswith("/electric-scooters") and r["kind"] == "chain" for r in o["redirects"]))
        self.assertTrue(any(r["from"].endswith("/charging/installation") and r["to"].endswith("/charging") for r in o["redirects"]))
        self.assertEqual(len(set((r["from"], r["to"]) for r in o["redirects"])), len(o["redirects"]))
        self.assertTrue(any(l["from"].endswith("/charging") and l["to"].endswith("/charging/pune") and "pune" in l["anchor"] for l in o["internal_links"]))
        self.assertTrue(all(l["from"] != l["to"] and l["anchor"] for l in o["internal_links"]))
        self.assertEqual(o["fix_links"][0]["change_to"], H + "/electric-scooters")
        self.assertTrue(all(0 <= a["internal_rank"] <= 100 for a in o["authority"]))
        hub = next(h for h in o["hubs"] if h["cluster"] == "charging")
        self.assertTrue(hub["pillar"].endswith("/charging"))
        # PageRank: a hub that everything links to outranks its spokes; ranks sum to 1; dangling pages are handled
        pr = pagerank(4, [(1, 0), (2, 0), (3, 0), (0, 1)])
        self.assertAlmostEqual(float(pr.sum()), 1.0, places=9)
        self.assertEqual(int(pr.argmax()), 0)
        self.assertGreater(pr[1], pr[2])
        self.assertAlmostEqual(float(pagerank(3, []).sum()), 1.0)

    def test_international_audit(self):
        from scm.international import _audit
        H = "https://shop.test"
        def page(path, lang, hl):
            r = parse_html('<html lang="%s"><head><title>t</title>%s</head><body><h1>x</h1></body></html>' % (lang, "".join('<link rel="alternate" hreflang="%s" href="%s%s">' % (c, H, u) for c, u in hl)), H + path, 200, {})
            r.update({"is_own": True})
            return r
        recs = [page("/en-in/", "en-IN", [("en-IN", "/en-in/"), ("de-DE", "/de-de/")]), page("/de-de/", "en", [("de_DE", "/de-de/")]), page("/en-in/about", "en-IN", [])]
        recs, _ = assemble(recs, H + "/en-in/")
        p = rows_to_csv([to_row(r, "shop.test") for r in recs], os.path.join(self.tmp, "intl.csv"))
        g = os.path.join(self.tmp, "gsc_c.csv")
        with open(g, "w") as f:
            f.write("country,clicks,impressions,position\nIND,900,20000,7.5\nDEU,100,6000,18.2\nUSA,50,900,22\n")
        o = _audit({"pages_csv": p, "gsc_country_csv": g, "countries": [{"name": "India", "code": "IN", "language_code": "en"}, {"name": "Germany", "code": "DE", "language_code": "de"}], "languages": "English, German", "brand_url": H,
                    "engines": [{"engine": "google", "weight": 0.9, "basis": "assumed"}, {"engine": "bing", "weight": 0.06, "basis": "assumed"}]})
        self.assertEqual(o["structure"]["current"], "folders per market")
        self.assertEqual([(m["market"], m["clicks"], m["has_section"]) for m in o["markets"]], [("India", 900.0, True), ("Germany", 100.0, True)])
        self.assertAlmostEqual(o["markets"][0]["share"], 900 / 1050)
        self.assertEqual(o["other_countries"][0]["country"], "USA")
        issues = " | ".join(i["issue"] for i in o["hreflang"]["issues"])
        for needle in ("Invalid hreflang codes", "Missing return links", "No x-default", "Only part of the site", "disagrees"):
            self.assertIn(needle, issues)
        self.assertIn('hreflang="de-DE" href="https://shop.test/de-de/"', o["hreflang"]["snippet"])
        self.assertEqual([e["engine"] for e in o["engines"]], ["bing"])
        none = _audit({"pages_csv": self.csv, "keep_csv": True, "countries": [{"name": "India", "code": "IN", "language_code": "en"}, {"name": "Germany", "code": "DE", "language_code": "de"}], "brand_url": "https://" + W.DOMAIN})
        self.assertEqual(none["hreflang"]["found"], 0)
        self.assertEqual(none["structure"]["current"], "one site, no market or language sections")
        self.assertTrue(all(m["clicks"] is None for m in none["markets"]))  # no country rows → absent, never zero


class CopyTests(unittest.TestCase):
    def test_drafts_and_checks(self):
        t = C.draft_title("electric scooter price", "Voltra S2 price and on-road cost", "Voltra Motors")
        self.assertTrue(len(t) <= 60 and C.kw_in("electric scooter price", t), t)
        self.assertEqual(C.draft_title("ev charging", "", "Acme"), "EV Charging | Acme")
        taken = {t.lower()}
        self.assertNotEqual(C.draft_title("electric scooter price", "Voltra S2 price and on-road cost", "Voltra Motors", taken=taken).lower(), t.lower())
        d = C.draft_description("battery life", "Battery guide", "Battery guide. " + "The pack is rated for many years of daily riding and keeps most of its range. " * 4)
        self.assertTrue(70 <= len(d) <= 160 and C.kw_in("battery life", d), d)
        self.assertTrue(C.kw_in("electric scooters", "Buy an Electric Scooter today"))
        self.assertFalse(C.kw_in("electric scooter subsidy", "EV Subsidy Guide"))
        a, why = C.draft_alt("https://x.test/img/s2-red-side-view.jpg", "Voltra S2")
        self.assertEqual((a, why), ("Voltra S2 – s2 red side view", "from the file name"))
        a2, why2 = C.draft_alt("https://x.test/img/IMG_2041.jpg", "Voltra S2")
        self.assertEqual(a2, "Voltra S2")
        self.assertIn("describe what the image shows", why2)
        res = C.check_items({"taken_titles": ["Used Title"], "items": [
            {"url": "a", "keyword": "blue widget", "title": "Blue Widget – Price and Sizes | Acme", "description": "x" * 120},
            {"url": "b", "keyword": "blue widget", "title": "A title that is far too long to be shown in full on a results page by anyone", "description": "short"},
            {"url": "c", "keyword": "blue widget", "title": "Red Things for Sale at Acme Stores"}, {"url": "d", "keyword": "", "title": "used title"}, {"url": "e", "alt": "image of a thing"}]})["results"]
        self.assertEqual([r["ok"] for r in res], [True, False, False, False, False])
        self.assertEqual(len(res[1]["problems"]), 3)  # too long, keyword missing, description too short


if __name__ == "__main__":
    unittest.main()
