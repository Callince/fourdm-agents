"""Online brand research — parsers on saved pages and the demo path. No network.

    cd python && ../.venv/bin/python -m unittest tests.test_research -v
"""
import json
import os
import unittest

from pcm.research import brand_research, mentions, parse_appstore, parse_rss, parse_wikipedia, relevant_wiki, _browser, _refused, _run_fetch

FX = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "pcm", "research", "fixtures", "voltra")


def read(name):
    with open(os.path.join(FX, name), encoding="utf-8") as f:
        return f.read()


class Parsers(unittest.TestCase):
    def test_wikipedia(self):
        w = parse_wikipedia(read("wikipedia.html"), "https://en.wikipedia.org/wiki/Voltra_Motors")
        self.assertEqual(w["title"], "Voltra Motors")
        self.assertEqual(w["website"], "https://voltramotors.example")
        self.assertEqual(w["infobox"]["Founded"], "2019")  # citation marker removed
        self.assertIn("electric scooters", w["lead"])
        self.assertNotIn("[edit]", w["lead"])
        self.assertFalse(w["disambiguation"])
        self.assertEqual(relevant_wiki(w, "Voltra Motors", "Electric two-wheelers (scooters)"), (True, None))

    def test_wikipedia_wrong_article_is_rejected(self):
        w = {"title": "Voltra", "lead": "Voltra is a genus of moths found in South America and described in 1901.", "infobox": {}, "website": None, "disambiguation": False}
        ok, why = relevant_wiki(w, "Voltra Motors", "Electric two-wheelers (scooters)")
        self.assertFalse(ok)
        self.assertIn("category", why)
        d = parse_wikipedia('<h1>Voltra</h1><div class="mw-parser-output"><p>Voltra may refer to several things, including a moth and a scooter maker.</p></div>', "https://en.wikipedia.org/wiki/Voltra")
        self.assertTrue(d["disambiguation"])
        self.assertEqual(relevant_wiki(d, "Voltra Motors", ""), (False, "is a disambiguation page"))

    def test_rss(self):
        items = parse_rss(read("news.xml"), "Voltra Motors")
        self.assertEqual(len(items), 3)  # off-brand headline and duplicate dropped
        self.assertEqual(items[0]["date"], "2026-10-12")
        self.assertEqual(items[0]["source"], "Demo Auto Daily")
        self.assertFalse(items[0]["title"].endswith("Demo Auto Daily"))
        self.assertEqual(parse_rss("not xml", "Voltra"), [])

    def test_appstore(self):
        apps = parse_appstore(read("appstore.json"), "Voltra Motors")
        self.assertEqual([a["name"] for a in apps], ["Voltra - My Scooter"])
        self.assertEqual((apps[0]["rating"], apps[0]["ratings"]), (4.1, 1240))
        self.assertEqual(parse_appstore("{", "Voltra"), [])

    def test_mentions(self):
        self.assertTrue(mentions("Voltra S2 review", "Voltra Motors"))
        self.assertFalse(mentions("Volt Meter Pro", "Voltra Motors"))

    def test_refused(self):
        self.assertTrue(_refused({"status": 403}))
        self.assertFalse(_refused({"status": 404}))
        self.assertFalse(_refused({"error": "robots.txt disallows it"}))


class Fetch(unittest.TestCase):
    """The Scrapy fetcher against a local server: robots.txt obeyed, statuses kept, no internet."""

    def test_scrapy_fetch_local(self):
        import threading
        from http.server import BaseHTTPRequestHandler, HTTPServer
        pages = {"/robots.txt": "User-agent: *\nDisallow: /private\n", "/page": "<html><body><h1>Hello page</h1></body></html>", "/private": "<html>secret</html>"}

        class H(BaseHTTPRequestHandler):
            def do_GET(self):
                body = pages.get(self.path)
                self.send_response(200 if body is not None else 404)
                self.send_header("Content-Type", "text/plain" if self.path.endswith(".txt") else "text/html")
                self.end_headers()
                self.wfile.write((body or "not found").encode())

            def log_message(self, *a):
                pass

        srv = HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        base = "http://127.0.0.1:%d" % srv.server_address[1]
        try:
            got, err = _run_fetch([base + "/page", base + "/private", base + "/missing"], 20)
        finally:
            srv.shutdown()
        self.assertIsNone(err)
        self.assertEqual(got[base + "/page"]["status"], 200)
        self.assertIn("Hello page", got[base + "/page"]["body"])
        self.assertIn("robots", got[base + "/private"]["error"])
        self.assertEqual(got[base + "/missing"]["status"], 404)

    def test_browser_unavailable_is_a_reason(self):
        os.environ["PCM_NO_SELENIUM"] = "1"
        try:
            got, notes = _browser(["https://example.invalid/"])
        finally:
            del os.environ["PCM_NO_SELENIUM"]
        self.assertEqual(got, {})
        self.assertIn("Selenium is switched off", notes[0])


class Run(unittest.TestCase):
    def test_demo(self):
        r = brand_research({"brand": "Voltra Motors", "category": "Electric two-wheelers (scooters)", "geography": "India — Bengaluru", "demo": True})
        self.assertTrue(r["ran"])
        self.assertEqual(r["wikipedia"]["title"], "Voltra Motors")
        self.assertEqual(r["official_site"], "https://voltramotors.example")
        self.assertEqual((len(r["news"]), len(r["apps"])), (3, 1))
        self.assertTrue(all(s["method"] == "fixture" for s in r["sources"]))
        json.dumps(r)

    def test_switched_off_and_no_brand(self):
        os.environ["PCM_RESEARCH"] = "off"
        try:
            r = brand_research({"brand": "Acme"})
        finally:
            del os.environ["PCM_RESEARCH"]
        self.assertFalse(r["ran"])
        self.assertIn("switched off", r["gaps"][0])
        self.assertFalse(brand_research({"brand": ""})["ran"])


if __name__ == "__main__":
    unittest.main()
