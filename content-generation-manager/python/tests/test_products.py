import json
import shutil
import tempfile
import unittest

import cgm.products as products
from cgm.site import _write
from cgm.util import to_jsonable
from tests import fixtures_site as fx

ITEMS = [
    {"idx": 1, "topic": "What makes winter frost tea rare", "keywords": ["frost tea", "nilgiri winter harvest"]},
    {"idx": 2, "topic": "A stronger breakfast cup", "keywords": ["breakfast tea with milk", "everyday black tea"]},
    {"idx": 3, "topic": "Choosing a green tea that is not bitter", "keywords": ["green tea", "highgrown teas"]},
    {"idx": 4, "topic": "Renewing a motorcycle insurance policy", "keywords": ["two-wheeler insurance"]},
]


class TestCatalog(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = fx.build(tempfile.mkdtemp(prefix="cgm-products-"))
        cls.cat = products.products_catalog({"cache_dir": cls.dir, "brand_key": "brand"})
        cls.by = dict((p["name"], p) for p in cls.cat["products"])

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.dir, ignore_errors=True)

    def test_shape(self):
        c = self.cat
        self.assertEqual(set(c), {"products", "count", "method", "gaps"})
        json.dumps(to_jsonable(c), allow_nan=False)
        self.assertEqual(c["count"], 3)
        self.assertEqual(c["count"], len(c["products"]))
        self.assertEqual(c["method"], "schema+page")
        for p in c["products"]:
            self.assertEqual(set(p), {"name", "url", "price", "currency", "description", "category", "source"})
            self.assertIn(p["source"], ("schema", "page"))

    def test_schema_product(self):
        p = self.by["Winter Frost Tea 100 g"]
        self.assertEqual((p["source"], p["price"], p["currency"]), ("schema", 650.0, "INR"))
        self.assertEqual(p["url"], fx.B + "/products/frost-tea")
        self.assertIn("plucked before sunrise", p["description"])

    def test_page_products(self):
        p = self.by["Estate Breakfast Tea 250 g"]
        self.assertEqual((p["source"], p["price"], p["currency"], p["category"]), ("page", 380.0, "INR", "black tea"))
        self.assertTrue(p["description"].startswith("Estate Breakfast Tea is our everyday black tea"))
        g = self.by["Highgrown Green Tea 100 g"]
        self.assertEqual(g["category"], "green tea")
        self.assertIsNone(g["price"])  # the page states no price: none is made up
        self.assertIsNone(g["currency"])
        self.assertTrue(any("1 of 3 product(s) show no price" in x for x in self.cat["gaps"]))

    def test_listing_pages_are_not_products(self):
        self.assertNotIn("All teas", self.by)
        self.assertFalse(any(p["url"].endswith("/collections/all") for p in self.cat["products"]))

    def test_duplicates_collapse_by_url_then_name(self):
        d = tempfile.mkdtemp(prefix="cgm-products-dup-")
        try:
            u = "https://shop.example"
            pages = [
                fx.page(u + "/products/assam-gold", "product", "Assam Gold 250 g | Shop", "Assam Gold is a malty second-flush tea from Dibrugarh that stands up to milk and sugar.",
                        ld=[{"name": "Assam Gold 250 g", "price": None, "currency": None, "source": "schema.org"}], prices=[{"text": "₹ 420", "currency": "INR", "value": 420.0}]),
                fx.page(u + "/products/assam-gold/", "product", "Assam Gold 250 g | Shop", "Assam Gold is a malty second-flush tea."),
                fx.page(u + "/collections/black/products/assam-gold", "product", "Buy Assam Gold 250 g Online | Shop", "Assam Gold again, reached through the black tea collection.", h1=["Assam Gold 250 g"]),
                fx.page(u + "/collections/black", "product", "Black teas | Shop", "Assam Gold. Nilgiri Frost.",
                        ld=[{"name": "Assam Gold 250 g", "price": 420.0, "currency": "INR", "source": "schema.org"}, {"name": "Nilgiri Frost 50 g", "price": 900.0, "currency": "INR", "source": "schema.org"}],
                        links=[{"url": u + "/products/nilgiri-frost", "text": "Nilgiri Frost 50 g"}]),
            ]
            _write(d, "brand", "Shop", u, "scrapy", pages, [], [])
            c = products.products_catalog({"cache_dir": d})
            names = sorted(p["name"] for p in c["products"])
            self.assertEqual(names, ["Assam Gold 250 g", "Nilgiri Frost 50 g"])
            by = dict((p["name"], p) for p in c["products"])
            self.assertEqual(by["Assam Gold 250 g"]["url"], u + "/products/assam-gold")
            self.assertEqual(by["Assam Gold 250 g"]["price"], 420.0)  # the price printed on its own page
            self.assertEqual(by["Assam Gold 250 g"]["source"], "schema")
            self.assertEqual(by["Nilgiri Frost 50 g"]["url"], u + "/products/nilgiri-frost")  # the listing's link to it
            self.assertEqual(c["method"], "schema")
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_missing_or_productless_site(self):
        d = tempfile.mkdtemp(prefix="cgm-products-none-")
        try:
            c = products.products_catalog({"cache_dir": d})
            self.assertEqual((c["products"], c["count"], c["method"]), ([], 0, "none"))
            self.assertTrue(any("not been read" in g for g in c["gaps"]))
            _write(d, "brand", "Chai Crate", fx.C1, "requests", fx.COMP1_PAGES, [], [])
            c = products.products_catalog({"cache_dir": d})
            self.assertEqual(c["count"], 0)
            self.assertTrue(any("No product was found" in g for g in c["gaps"]))
            m = products.products_match({"cache_dir": d, "items": ITEMS})
            self.assertEqual(m["catalog_size"], 0)
            self.assertEqual([x["products"] for x in m["matches"]], [[], [], [], []])
        finally:
            shutil.rmtree(d, ignore_errors=True)
        with self.assertRaises(ValueError):
            products.products_catalog({})


class TestMatch(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = fx.build(tempfile.mkdtemp(prefix="cgm-products-"))
        cls.out = products.products_match({"cache_dir": cls.dir, "items": ITEMS})
        cls.by = dict((m["idx"], m["products"]) for m in cls.out["matches"])

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.dir, ignore_errors=True)

    def test_shape(self):
        o = self.out
        self.assertEqual(set(o), {"matches", "catalog_size", "gaps"})
        json.dumps(to_jsonable(o), allow_nan=False)
        self.assertEqual(o["catalog_size"], 3)
        self.assertEqual([m["idx"] for m in o["matches"]], [1, 2, 3, 4])
        for m in o["matches"]:
            self.assertLessEqual(len(m["products"]), 3)
            rel = [p["relevance"] for p in m["products"]]
            self.assertEqual(rel, sorted(rel, reverse=True))
            for p in m["products"]:
                self.assertEqual(set(p), {"name", "url", "price", "currency", "relevance", "shared_terms"})
                self.assertGreaterEqual(p["relevance"], 0.06)
                self.assertTrue(p["shared_terms"])

    def test_right_product_first(self):
        self.assertEqual(self.by[1][0]["name"], "Winter Frost Tea 100 g")
        self.assertIn("frost", self.by[1][0]["shared_terms"])
        self.assertEqual(self.by[1][0]["price"], 650.0)
        self.assertEqual(self.by[2][0]["name"], "Estate Breakfast Tea 250 g")
        self.assertIn("breakfast", self.by[2][0]["shared_terms"])
        self.assertEqual(self.by[3][0]["name"], "Highgrown Green Tea 100 g")
        self.assertIn("green", self.by[3][0]["shared_terms"])

    def test_unrelated_item_matches_nothing(self):
        self.assertEqual(self.by[4], [])
        self.assertTrue(any("1 of 4 item(s) have no product" in g for g in self.out["gaps"]))

    def test_top_and_floor(self):
        one = products.products_match({"cache_dir": self.dir, "items": ITEMS[:1], "top": 1})
        self.assertEqual(len(one["matches"][0]["products"]), 1)
        strict = products.products_match({"cache_dir": self.dir, "items": ITEMS[:3], "min_relevance": 0.99})
        self.assertTrue(all(m["products"] == [] for m in strict["matches"]))
        empty = products.products_match({"cache_dir": self.dir, "items": [{"idx": 7, "topic": "", "keywords": []}]})
        self.assertEqual(empty["matches"], [{"idx": 7, "products": []}])
        self.assertTrue(any("Item 7" in g for g in empty["gaps"]))


if __name__ == "__main__":
    unittest.main()
