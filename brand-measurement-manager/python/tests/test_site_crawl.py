"""Site read: page parsing and typing on local HTML (no network), topics, the demo pages."""
import unittest

from bmm import sitecrawl as C
from bmm.sitecrawl import parse as P
from bmm.sitecrawl.topics import assign_topics


def html(title, h1, body, head=""):
    return "<html><head><title>%s</title>%s</head><body><h1>%s</h1>%s</body></html>" % (title, head, h1, body)


PRODUCT = html("Volt S2 electric scooter", "Volt S2", "<p>" + "range battery motor " * 40 + "</p><span>Rs 1,29,000</span>",
               '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Volt S2","offers":{"@type":"Offer","price":"129000"}}</script>')
ARTICLE = html("How to choose an electric scooter", "Buying guide", "<article><p>" + "charging guide tips " * 60 + "</p></article>",
               '<meta property="og:type" content="article">')
FORM = html("Book a test ride", "Book a test ride", '<form action="/lead"><input name="name"><input name="phone" type="tel"><textarea name="msg"></textarea><button>Send</button></form>')
SEARCH_ONLY = html("About us", "About", '<form role="search"><input type="search" name="q"></form><p>' + "company story " * 30 + "</p>")


class Parse(unittest.TestCase):
    def test_product_from_schema(self):
        r = P.parse_html(PRODUCT, "https://x.test/scooters/volt-s2", 200)
        self.assertEqual(r["page_type"], "product")
        self.assertEqual(r["page_path"], "/scooters/volt-s2")
        self.assertEqual(r["title"], "Volt S2 electric scooter")
        self.assertEqual(r["h1"], "Volt S2")
        self.assertTrue(r["has_price"])
        self.assertGreater(r["word_count"], 100)
        self.assertIn(r["intent"], P.INTENTS)

    def test_article_from_og(self):
        r = P.parse_html(ARTICLE, "https://x.test/stories/choose", 200)
        self.assertEqual(r["page_type"], "article")
        self.assertEqual(r["intent"], "learn")
        self.assertFalse(r["has_form"])

    def test_form_page(self):
        r = P.parse_html(FORM, "https://x.test/s2/test-ride", 200)
        self.assertEqual(r["page_type"], "form")
        self.assertTrue(r["has_form"])

    def test_search_box_is_not_a_form(self):
        r = P.parse_html(SEARCH_ONLY, "https://x.test/about", 200)
        self.assertFalse(r["has_form"])
        self.assertEqual(r["page_type"], "about")

    def test_url_rules(self):
        for path, want in [("/", "home"), ("/compare", "compare"), ("/dealers", "locator"), ("/s2/price", "pricing"), ("/blog/a-guide", "article"), ("/support/faq", "support")]:
            self.assertEqual(P.type_by_path(path), want, path)
        self.assertIn(P.type_by_path("/zzz/qqq"), P.PAGE_TYPES)

    def test_path_only_row_is_marked(self):
        r = P.by_path_only("/dealers", "https://x.test/dealers")
        self.assertEqual(r["method"], "path_rules")
        self.assertEqual(r["page_type"], "locator")

    def test_norm_path(self):
        self.assertEqual(P.norm_path("https://x.test/a/b/?utm=1#x"), P.norm_path("/a/b"))
        self.assertEqual(P.norm_path(""), "/")

    def test_every_type_has_an_intent(self):
        for t in P.PAGE_TYPES:
            self.assertIn(P.intent_of(t), P.INTENTS)

    def test_broken_html_does_not_raise(self):
        r = P.parse_html("<html><body><h1>Half", "https://x.test/x", 200)
        self.assertEqual(r["h1"], "Half")
        self.assertEqual(P.parse_html("", "https://x.test/y", 404)["status"], 404)


class Topics(unittest.TestCase):
    def test_few_pages_fall_back(self):
        pages = [P.parse_html(PRODUCT, "https://x.test/s2"), P.parse_html(ARTICLE, "https://x.test/blog/a")]
        t = assign_topics(pages, ["volt"])
        self.assertEqual(len(t["labels"]), 2)
        self.assertTrue(all(t["labels"]))
        self.assertEqual(t["clustered"], 0)

    def test_deterministic(self):
        a, b = C.demo({}), C.demo({})
        self.assertEqual([r["topic"] for r in a["rows"]], [r["topic"] for r in b["rows"]])


class Demo(unittest.TestCase):
    def test_demo_pages(self):
        out = C.demo({})
        rows = {r["page_path"]: r for r in out["rows"]}
        self.assertEqual(len(rows), 12)
        self.assertEqual(rows["/"]["page_type"], "home")
        self.assertEqual(rows["/compare"]["page_type"], "compare")
        self.assertEqual(rows["/dealers"]["page_type"], "locator")
        self.assertTrue(all(r["method"] == "demo" and r["topic"] and r["intent"] in P.INTENTS for r in out["rows"]))
        self.assertEqual(sum(out["types"].values()), 12)

    def test_read_without_urls_is_refused(self):
        with self.assertRaises(ValueError):
            C.read({"urls": []})


if __name__ == "__main__":
    unittest.main()
