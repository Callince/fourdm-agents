"""S5 — Authority + AI: algo, backlinks, aivis, local, eeat, media. No network.
   cd python && ../.venv/bin/python -m unittest tests.test_s5
"""
import csv, datetime, json, os, tempfile, unittest

from scm import algo, aivis, backlinks, eeat, local, media
from scm import demoworld as W

COMPS = [{"name": n, "domain": d} for n, d, _a, _s in W.COMPETITORS[:4]]


def to_csv(rows, json_cols=()):
    fd, path = tempfile.mkstemp(suffix=".csv")
    with os.fdopen(fd, "w", newline="", encoding="utf-8") as f:  # the analysers read UTF-8; Windows would write cp1252
        if rows:
            w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
            w.writeheader()
            for r in rows:
                w.writerow(dict((k, json.dumps(v) if k in json_cols else ("" if v is None else v)) for k, v in r.items()))
        else:
            f.write("\n")           # what the app writes for a query with no rows
    return path


class Algo(unittest.TestCase):
    def test_status_dashboard_keeps_ranking_incidents_only(self):
        doc = json.dumps([
            {"begin": "2026-03-27T10:00:00+00:00", "end": "2026-04-10T10:00:00+00:00", "external_desc": "March 2026 core update", "service_name": "Ranking", "uri": "incidents/abc",
             "most_recent_update": {"text": "Released the March 2026 core update <https://developers.google.com/search/docs/appearance/core-updates>."}},
            {"begin": "2026-02-25T10:00:00+00:00", "external_desc": "Serving was experiencing an issue", "service_name": "Serving", "uri": "incidents/x"},
            {"begin": "2026-03-24T10:00:00+00:00", "external_desc": "March 2026 spam update", "service_name": "Ranking", "uri": "incidents/def", "most_recent_update": {"text": "done"}}])
        items = algo.parse_status_json(doc)
        self.assertEqual([i["kind"] for i in items], ["core", "spam"])
        self.assertEqual(items[0]["date"], "2026-03-27")
        self.assertEqual(items[0]["url"], "https://status.search.google.com/incidents/abc")
        self.assertTrue(all(i["official"] and i["engine"] == "google" for i in items))
        self.assertIn("Rollout finished 2026-04-10", items[0]["summary"])

    def test_rss_dates_kinds_and_tracker_filter(self):
        rss = """<?xml version="1.0"?><rss version="2.0"><channel><title>x</title>
          <item><title>Updated guidance on preventing user-generated spam</title><link>https://developers.google.com/search/updates#a</link><description>&lt;p&gt;What: updated&lt;/p&gt;</description><pubDate>Mon, 26 Oct 2026 00:00:00 +0000</pubDate></item>
          <item><title>Weekend recipe roundup</title><link>https://example.org/r</link><pubDate>Sun, 25 Oct 2026 00:00:00 +0000</pubDate></item>
          <item><title>Google November 2026 Core Update Ranking Flux</title><link>https://tracker.example/c</link><pubDate>Mon, 16 Nov 2026 09:00:00 +0000</pubDate></item></channel></rss>"""
        official = algo.parse_rss(rss, "google")
        self.assertEqual(len(official), 3)
        self.assertEqual(official[0]["date"], "2026-10-26")
        self.assertEqual(official[0]["kind"], "documentation")   # guidance ABOUT spam is not a spam update
        self.assertEqual(algo.classify_kind("September 2026 spam update"), "spam")
        self.assertEqual(algo.classify_kind("November 2026 core update"), "core")
        self.assertEqual(official[0]["summary"], "What: updated")
        tracker = algo.parse_rss(rss, "google", official=False, only=algo.TRACKER_FILTER)
        self.assertEqual([t["title"] for t in tracker], ["Google November 2026 Core Update Ranking Flux"])
        self.assertFalse(tracker[0]["official"])            # industry trackers are never official
        self.assertEqual(tracker[0]["kind"], "core")

    def test_yandex_russian_dates(self):
        html = ('<a class="b-post_yablogs-major__title-link" href="/blog/a"><div class="b-post_yablogs-major__title">Обновление</div></a><div class="b-post_yablogs-major__date">29 октября, 14:06</div>'
                '<a class="b-post_yablogs__title-link" href="/blog/b"><div class="t">Старый пост</div></a><div class="b-post_yablogs__date">3 марта 2025</div>'
                '<a class="b-post_yablogs__title-link" href="/blog/c"><div class="t">Декабрь</div></a><div class="b-post_yablogs__date">20 декабря, 10:00</div>')
        items = algo.parse_yandex_html(html, today=datetime.date(2026, 11, 17))
        self.assertEqual([i["date"] for i in items], ["2026-10-29", "2025-03-03", "2025-12-20"])   # a yearless date never lands in the future
        self.assertEqual(items[0]["url"], "https://webmaster.yandex.ru/blog/a")

    def test_baidu_json(self):
        items = algo.parse_baidu_json(json.dumps({"count": 1, "list": [{"id": "3541", "title": "百度搜索的工作原理", "abstract": "搜索引擎", "publish_time": "2023-12-21 00:00:00"}]}))
        self.assertEqual((items[0]["engine"], items[0]["date"], items[0]["url"]), ("baidu", "2023-12-21", "https://ziyuan.baidu.com/college/articleinfo?id=3541"))

    def test_baseline_every_system_is_confirmed_with_url_or_inferred(self):
        b = algo.baseline()
        self.assertRegex(b["as_of"], r"^\d{4}-\d{2}-\d{2}$")
        self.assertEqual(b["engines"]["yahoo"]["covered_by"], "bing")
        for e, v in b["engines"].items():
            self.assertTrue(v["systems"], e)
            for s in v["systems"]:
                self.assertIn(s["status"], ("confirmed", "inferred"))
                if s["status"] == "confirmed":
                    self.assertTrue(s["source"].startswith("https://"), s["name"])
        for a in ("keywords", "content", "technical", "backlinks", "ai", "local", "architecture", "eeat"):
            self.assertGreaterEqual(len(b["directives"][a]), 3, a)
        links = " ".join(d["text"].lower() for d in b["directives"]["backlinks"])
        self.assertIn("never buy links", links)

    def test_overlay_before_after_and_missing_data(self):
        start = datetime.date(2026, 1, 1)
        rows = [{"date": (start + datetime.timedelta(days=i)).isoformat(), "clicks": 100 if i < 60 else 80, "impressions": 1000} for i in range(100)]
        upd = [{"date": (start + datetime.timedelta(days=60)).isoformat(), "title": "drop"}, {"date": (start + datetime.timedelta(days=95)).isoformat(), "title": "too recent"},
               {"date": None, "title": "undated"}, {"date": "2025-06-01", "title": "before the data"}]
        out = algo.overlay({"path": to_csv(rows), "updates": upd, "window": 14})
        a, b, c, d = [u["brand_impact"] for u in out["updates"]]
        self.assertEqual((a["before_clicks"], a["after_clicks"], a["change_pct"], a["verdict"], a["basis"]), (1400, 1120, -0.2, "lost", "observed"))
        for x in (b, c, d):                                   # not enough days on one side → absent, never 0
            self.assertIsNone(x["change_pct"])
            self.assertEqual(x["verdict"], "no data")
            self.assertTrue(x["note"])
        self.assertEqual(out["range"]["days"], 100)

    def test_overlay_without_search_console(self):
        out = algo.overlay({"path": to_csv([]), "updates": [{"date": "2026-03-01"}]})
        self.assertFalse(out["has_gsc"])
        self.assertIsNone(out["updates"][0]["brand_impact"]["change_pct"])
        self.assertIn("not connected", out["updates"][0]["brand_impact"]["note"])


class Backlinks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.demo = backlinks.demo({"today": "2026-11-17"})
        cls.out = backlinks.analyse({"path": to_csv(cls.demo["rows"]), "brand_domain": W.DOMAIN, "brand_terms": W.BRAND_TERMS, "competitors": COMPS, "authority": cls.demo["authority"], "months": 6, "today": "2026-11-17"})

    def test_demo_is_deterministic_and_synthetic(self):
        again = backlinks.demo({"today": "2026-11-17"})
        self.assertEqual(self.demo["rows"], again["rows"])
        self.assertTrue(all(r["source"].startswith("demo") for r in self.demo["rows"]))
        self.assertEqual(self.demo["authority"][W.DOMAIN], W.BRAND_AUTHORITY)

    def test_brand_profile_counts_match_the_rows(self):
        rows = [r for r in self.demo["rows"] if r["domain"] == W.DOMAIN and not r["source"].endswith(":broken")]
        live = set(r["ref_domain"] for r in rows if not r["lost"])
        b = self.out["brand"]
        self.assertEqual(b["ref_domains"], len(live))
        self.assertEqual(b["lost_total"], len(set(r["ref_domain"] for r in rows if r["lost"])))
        self.assertAlmostEqual(b["dofollow_share"], sum(1 for r in rows if not r["lost"] and r["dofollow"]) / float(len(live)), places=6)
        self.assertAlmostEqual(sum(m["share"] for m in b["anchor_mix"]), 1.0, places=6)
        self.assertEqual(len(b["new_lost_monthly"]), 12)
        self.assertEqual(b["trend"][-1]["ref_domains"], b["ref_domains"])     # the running count ends at today's live count
        self.assertTrue(any(r["kind"] == "broken target" for r in b["reclaim"]))
        self.assertGreater(b["toxic_count"], 0)

    def test_gap_intersect_targets_velocity(self):
        o = self.out
        for c in o["competitors"]:
            self.assertEqual(c["gap"], c["ref_domains"] - o["brand"]["ref_domains"])
        brand_refs = set(r["ref_domain"] for r in self.demo["rows"] if r["domain"] == W.DOMAIN and not r["lost"])
        for i in o["intersect"]:
            self.assertGreaterEqual(len(i["links_to"]), 2)
            self.assertNotIn(i["ref_domain"], brand_refs)
        for t in o["targets"]:
            self.assertNotIn(t["domain"], brand_refs)
            for k in ("dr", "relevance", "why", "method", "priority"):
                self.assertIsNotNone(t[k])
            self.assertNotRegex(t["method"].lower(), r"\bbuy\b|\bpurchase\b|exchange links|pbn")
        v = o["velocity"]
        self.assertGreater(v["needed_per_month"], 0)
        self.assertIn("estimate", v["basis"])
        self.assertTrue(any("paid" in r["risk"].lower() for r in o["risks"]))   # paid / site-wide links are flagged as a risk
        self.assertTrue(o["never"])

    def test_no_data_is_null_not_zero(self):
        o = backlinks.analyse({"path": to_csv([]), "brand_domain": "x.test", "competitors": COMPS, "authority": {}})
        self.assertFalse(o["has_data"])
        self.assertIsNone(o["brand"]["ref_domains"])
        self.assertIsNone(o["velocity"]["needed_per_month"])
        self.assertEqual(o["targets"], [])

    def test_site_type_and_anchor_kind(self):
        self.assertEqual(backlinks.site_type("iitm.ac.in"), "university")
        self.assertEqual(backlinks.site_type("dailynews.example"), "media")
        self.assertEqual(backlinks.anchor_kind("Voltra Motors", W.BRAND_TERMS, W.DOMAIN), "brand")
        self.assertEqual(backlinks.anchor_kind("click here", W.BRAND_TERMS, W.DOMAIN), "generic")
        self.assertEqual(backlinks.anchor_kind("best electric scooter", W.BRAND_TERMS, W.DOMAIN), "keyword")
        self.assertEqual(backlinks.anchor_kind("", W.BRAND_TERMS, W.DOMAIN), "empty / image")


class AIVisibility(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.demo = aivis.demo()
        cls.out = aivis.analyse({"path": to_csv(cls.demo["rows"], ("competitors", "sources")), "brand": W.BRAND, "brand_domain": W.DOMAIN, "competitors": COMPS, "prompt_set": cls.demo["prompts"], "brand_ref_domains": ["reddit.com"]})

    def test_demo_has_several_runs_per_prompt_per_engine(self):
        runs = {}
        for r in self.demo["rows"]:
            runs[(r["engine"], r["prompt"])] = runs.get((r["engine"], r["prompt"]), 0) + 1
        self.assertEqual(set(runs.values()), {5})
        self.assertEqual(set(r["engine"] for r in self.demo["rows"]), set(W.AI_ENGINES))

    def test_rates_carry_runs_and_match_the_rows(self):
        rows = self.demo["rows"]
        for e in self.out["engines"]:
            mine = [r for r in rows if r["engine"] == e["engine"]]
            if not mine:                                     # an engine with no probe is "not measured", never 0%
                self.assertEqual((e["runs"], e["mention_rate"], e["citation_rate"], e["sov"], e["basis"]), (0, None, None, None, "not measured"))
                continue
            self.assertEqual(e["runs"], len(mine))
            self.assertAlmostEqual(e["mention_rate"], sum(1 for r in mine if r["mentioned"]) / float(len(mine)), places=9)
            self.assertAlmostEqual(e["citation_rate"], sum(1 for r in mine if r["cited"]) / float(len(mine)), places=9)
            lo, hi = e["mention_ci"]
            self.assertTrue(lo <= e["mention_rate"] <= hi)
        self.assertTrue(any(e["engine"] == "google_ai_mode" and e["runs"] == 0 for e in self.out["engines"]))
        for p in self.out["prompts"]:
            self.assertEqual(p["runs"], 5)
            self.assertIsNone(p["accurate"])                 # accuracy is not judged by code

    def test_share_of_voice_and_sources(self):
        o = self.out
        b = sum(1 for r in self.demo["rows"] if r["mentioned"])
        c = sum(len(r["competitors"]) for r in self.demo["rows"])
        self.assertAlmostEqual(o["overall"]["sov"], b / float(b + c), places=9)
        brand_cluster = [x for x in o["sov_by_cluster"] if x["cluster"] == "brand"][0]
        self.assertEqual(brand_cluster["leader"], W.BRAND)
        self.assertNotIn(W.DOMAIN, [s["domain"] for s in o["trusted_sources"]])
        by = dict((s["domain"], s) for s in o["trusted_sources"])
        self.assertTrue(by["reddit.com"]["brand_present"])
        self.assertFalse(by["bikedekho.com"]["brand_present"])
        self.assertIsNone(by["atherenergy.com"]["brand_present"])      # a competitor's own site is not a place to be "present"
        for g in o["gaps"]:
            self.assertLess(g["brand_mention_rate"], 0.2)

    def test_no_probes_means_not_measured(self):
        o = aivis.analyse({"path": to_csv([]), "brand": "X", "brand_domain": "x.test", "competitors": COMPS, "prompt_set": [{"prompt": "Q?", "stage": "awareness"}]})
        self.assertFalse(o["has_data"])
        self.assertTrue(all(e["mention_rate"] is None and e["runs"] == 0 for e in o["engines"]))
        self.assertEqual(o["unmeasured_prompts"], ["Q?"])

    def test_score_one_answer(self):
        r = aivis.score({"answer": "The Voltra S2 and the Ather 450X both suit city use. Sources: https://voltramotors.example/s2 and https://www.bikedekho.com/x", "brand_terms": W.BRAND_TERMS, "brand_domain": W.DOMAIN,
                         "competitors": [{"name": "Ather", "domain": "atherenergy.com"}, {"name": "Ola Electric", "domain": "olaelectric.com"}]})
        self.assertEqual((r["mentioned"], r["cited"], r["cited_url"], r["competitors"]), (True, True, "https://voltramotors.example/s2", ["Ather"]))
        self.assertEqual(r["sources"], ["voltramotors.example", "bikedekho.com"])
        r = aivis.score({"answer": "Revolta scooters are fine.", "brand_terms": ["Volta"], "brand_domain": "volta.test", "competitors": []})
        self.assertFalse(r["mentioned"])                     # whole-word match only

    def test_prompts_and_stages(self):
        ps = aivis.prompts({"ai_keywords": [{"keyword": "how long does an electric scooter battery last", "cluster": "range"}], "clusters": [{"cluster": "price", "head": "electric scooter price"}],
                            "category": "Electric two-wheelers (scooters)", "brand": "Voltra", "competitors": ["Ather", "Ola"], "cities": ["Pune"], "cap": 20})
        texts = [p["prompt"] for p in ps]
        self.assertEqual(len(texts), len(set(t.lower() for t in texts)))
        self.assertTrue(all(t.endswith("?") for t in texts))
        self.assertEqual(ps[0]["from"], "keyword portfolio (AI type)")
        self.assertEqual(aivis.stage_of("electric scooter showroom near me"), "local action")
        self.assertEqual(aivis.stage_of("ather vs ola which is better"), "consideration")
        self.assertEqual(aivis.stage_of("electric scooter price in pune"), "local action")

    def test_wilson_interval(self):
        self.assertIsNone(aivis.wilson(0, 0))
        lo, hi = aivis.wilson(1, 5)
        self.assertTrue(0 < lo < 0.2 < hi < 0.7)             # a rate on 5 runs is wide — which is the point of showing it

    def test_robots_ai_crawlers(self):
        txt = "User-agent: *\nDisallow: /private/\n\nUser-agent: GPTBot\nUser-agent: ClaudeBot\nDisallow: /\n\nUser-agent: PerplexityBot\nDisallow: /\nAllow: /\n"
        bots = dict((b["bot"], b) for b in aivis.robots({"text": txt})["bots"])
        self.assertFalse(bots["GPTBot"]["allowed"])
        self.assertFalse(bots["ClaudeBot"]["allowed"])        # two user-agents sharing one group
        self.assertTrue(bots["PerplexityBot"]["allowed"])
        self.assertTrue(bots["Google-Extended"]["allowed"])   # falls back to the * group
        blocked_all = dict((b["bot"], b["allowed"]) for b in aivis.robots({"text": "User-agent: *\nDisallow: /\n"})["bots"])
        self.assertFalse(any(blocked_all.values()))
        self.assertIsNone(aivis.robots({"text": None})["has_file"])

    def test_readiness_from_crawl_and_without_it(self):
        pages = [
            {"url": "https://x.test/", "page_type": "home", "title": "X | Home", "headings": [], "schema_types": ["Organization"], "schema_raw": [{"@type": "Organization", "sameAs": ["https://linkedin.com/x", "https://youtube.com/x", "https://x.com/x"]}], "render_diff": {"words_raw": 500, "words_rendered": 520}},
            {"url": "https://x.test/guide", "page_type": "article", "title": "Guide | X", "headings": [{"level": 2, "text": "How long does it last?"}], "schema_types": ["Article"], "schema_raw": [{"@type": "Article", "dateModified": "2026-10-01"}], "render_diff": {"words_raw": 100, "words_rendered": 900}},
            {"url": "https://x.test/p", "page_type": "product", "title": "P", "headings": [{"level": 2, "text": "Specs"}], "schema_types": [], "schema_raw": [], "render_diff": None}]
        r = aivis.readiness({"pages_path": to_csv(pages, ("headings", "schema_types", "schema_raw", "render_diff")), "robots_text": "User-agent: *\nAllow: /\n", "brand_terms": ["X"]})
        by = dict((c["check"], c) for c in r["checks"])
        self.assertEqual(by["AI crawlers allowed in robots.txt"]["status"], "pass")
        self.assertEqual(by["Content readable without JavaScript"]["status"], "fail")      # 1 of 2 rendered pages hides its words
        self.assertEqual(by["Answer-first passages"]["value"], 0.5)
        self.assertEqual(by["Entity consistency (Organization markup and sameAs)"]["status"], "pass")
        self.assertEqual(by["Freshness signals"]["status"], "pass")
        none = aivis.readiness({"pages_path": to_csv([]), "robots_text": None})
        self.assertTrue(all(c["status"] == "warn" and c["value"] is None for c in none["checks"]))   # not verified ≠ failed


class Local(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.demo = local.demo()
        cls.out = local.analyse({"path": to_csv(cls.demo["rows"]), "brand": W.BRAND, "brand_domain": W.DOMAIN, "competitors": COMPS, "cities": W.CITIES,
                                 "own_paths": [p["path"] for p in W.pages() if "kochi" not in p["path"]], "demand": [{"location": "Kochi", "impressions": 900, "clicks": 10, "position": 12}]})

    def test_grid_is_cities_times_services(self):
        self.assertEqual(len(self.out["grid"]), len(W.CITIES) * len(self.demo["keywords"]))
        self.assertEqual(len(self.out["locations"]), len(W.CITIES))

    def test_scorecard_components_and_category_average(self):
        o = self.out
        self.assertEqual([c["entity"] for c in o["scorecard"]], [W.BRAND] + [c["name"] for c in COMPS])
        for c in o["scorecard"]:
            self.assertEqual(set(c["components"]), {"pack", "rank", "reviews", "rating", "pages", "citations"})
            self.assertIsNone(c["components"]["citations"])                      # not measured → absent, and weight 0
            self.assertTrue(0 <= c["score"] <= 100)
        others = [c["score"] for c in o["scorecard"] if not c["is_brand"]]
        self.assertAlmostEqual(o["category_avg"]["score"], round(sum(others) / len(others), 1), places=1)
        self.assertEqual(o["weights"]["citations"], 0)

    def test_pack_presence_matches_rows(self):
        rows = self.demo["rows"]
        for l in self.out["locations"]:
            cells = set(r["keyword"] for r in rows if r["location"] == l["location"] and r["kind"] == "pack" and r["is_brand"])
            self.assertAlmostEqual(l["pack_presence"], len(cells) / float(len(self.demo["keywords"])), places=9)

    def test_missing_page_and_presence_without_visibility(self):
        o = self.out
        self.assertEqual([m["location"] for m in o["missing_pages"]], ["Kochi"])
        self.assertEqual([m["location"] for m in o["demand_no_page"]], ["Kochi"])
        self.assertIn("Pune", [p["location"] for p in o["presence_no_visibility"]])
        kochi = [l for l in o["locations"] if l["location"] == "Kochi"][0]
        self.assertIsNone(kochi["avg_rank"])                                    # not listed → no rank, not a made-up one
        self.assertIsNone(kochi["rating"])

    def test_no_rows(self):
        o = local.analyse({"path": to_csv([]), "brand": "X", "brand_domain": "x.test", "competitors": COMPS, "cities": ["Pune"], "own_paths": None})
        self.assertFalse(o["has_data"])
        self.assertIsNone(o["locations"][0]["score"])
        self.assertIsNone(o["locations"][0]["has_page"])                        # crawl not run → not checked
        self.assertIsNone(o["category_avg"])

    def test_local_keywords_strip_city_and_near_me(self):
        ks = local.keywords({"portfolio": [{"keyword": "electric scooter showroom near me", "kw_type": "location", "volume": 9}, {"keyword": "electric scooter showroom in pune", "kw_type": "programmatic", "volume": 5},
                                           {"keyword": "ev charging station in pune", "kw_type": "programmatic", "volume": 4}, {"keyword": "electric scooter", "kw_type": "category", "volume": 99}], "cities": ["Pune"], "cap": 4})
        self.assertEqual(ks, ["electric scooter showroom", "ev charging station"])


class EEAT(unittest.TestCase):
    def pages(self):
        U = "https://x.test"
        mk = lambda path, typ, title, **k: dict({"site": "x.test", "is_own": True, "url": U + path, "status": 200, "page_type": typ, "title": title, "h1": title, "schema_types": [], "schema_raw": [], "text_excerpt": ""}, **k)
        return [mk("/", "home", "Xenon | Home", schema_types=["Organization"], schema_raw=[{"@type": "Organization", "name": "Xenon", "logo": U + "/l.png", "sameAs": ["https://www.linkedin.com/company/x", "https://www.youtube.com/@x", "https://www.instagram.com/x"]}]),
                mk("/about", "other", "About Xenon"), mk("/contact", "other", "Contact Xenon"),
                mk("/blog/a", "article", "A guide | Xenon", text_excerpt="Written by Asha Rao, service engineer."),
                mk("/s", "product", "Scooter | Xenon")]

    def test_site_signals_entity_and_scorecard(self):
        serp = [{"keyword": "xenon", "kind": "organic", "rank": 1, "domain": "x.test", "url": "https://x.test/", "title": "Xenon"},
                {"keyword": "xenon", "kind": "organic", "rank": 2, "domain": "mouthshut.com", "url": "", "title": "Xenon complaints and reviews"},
                {"keyword": "xenon", "kind": "organic", "rank": 3, "domain": "atherenergy.com", "url": "", "title": "Ather vs Xenon"},
                {"keyword": "xenon", "kind": "knowledge_panel", "rank": None, "domain": "", "url": "", "title": ""}]
        reviews = [{"entity": "Xenon", "is_brand": True, "platform": "Google Maps", "rating": 4.0, "count": 100, "locations": 2}, {"entity": "Ather Energy", "is_brand": False, "platform": "Google Maps", "rating": 4.5, "count": 900, "locations": 5}]
        o = eeat.analyse({"pages_path": to_csv(self.pages(), ("schema_types", "schema_raw")), "brand": "Xenon", "brand_domain": "x.test", "brand_terms": ["Xenon"], "negative_terms": ["fire"], "competitors": COMPS[:1],
                          "serp_rows": serp, "reviews": reviews, "authority": {"x.test": 30, "atherenergy.com": 68}})
        by = dict((s["signal"], s["status"]) for s in o["site_signals"])
        self.assertEqual((by["About page"], by["Contact page with address or phone"], by["Organization markup"], by["HTTPS on every page"]), ("pass", "pass", "pass", "pass"))
        self.assertEqual(by["Named authors on content"], "warn")                 # a byline in text, no author page or Person markup
        self.assertEqual(by["Editorial or review policy"], "fail")
        ent = dict((e["check"], e["status"]) for e in o["entity"])
        self.assertEqual((ent["Organization markup on the home page"], ent["Logo declared"], ent["sameAs links to official profiles"]), ("pass", "pass", "pass"))
        self.assertEqual(ent["Wikidata / Wikipedia entry linked"], "warn")
        k = o["brand_serp"]["keywords"][0]
        self.assertEqual((k["own_top10"], k["owns_position_1"], k["competitors_top10"], k["knowledge_panel"]), (1, True, 1, True))
        self.assertEqual([r["domain"] for r in k["negative_results"]], ["mouthshut.com"])
        me, comp = o["scorecard"]
        self.assertTrue(me["is_brand"])
        self.assertEqual(me["signals_measured"], 6)
        self.assertIsNone(comp["signals"]["site_trust"])                         # competitor site not crawled → not measured
        self.assertEqual(comp["signals_measured"], 3)
        self.assertEqual(o["reviews"][0]["vs_competitors"][0]["count"], 900)

    def test_empty_crawl_is_not_scored(self):
        o = eeat.analyse({"pages_path": to_csv([]), "brand": "X", "brand_domain": "x.test", "brand_terms": ["X"], "competitors": COMPS, "serp_rows": [], "reviews": [], "authority": {}})
        self.assertEqual((o["site_signals"], o["entity"], o["site_score"]), ([], [], None))
        self.assertFalse(o["brand_serp"]["measured"])
        self.assertIsNone(o["scorecard"][0]["score"])


class Media(unittest.TestCase):
    def test_surfaces_image_and_video(self):
        gsc = []
        for m in ("2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10"):
            gsc += [{"search_type": "web", "month": m, "clicks": 900, "impressions": 9000}, {"search_type": "image", "month": m, "clicks": 60, "impressions": 3000}]
        gsc += [{"search_type": "discover", "month": "2026-10", "clicks": 40, "impressions": 800}]
        pages = [{"url": "https://x.test/a", "page_type": "article", "images": 10, "images_missing_alt": 4, "image_samples": [{"src": "/i/a.jpg", "alt": ""}, {"src": "/i/b.webp?w=2", "alt": "image"}, {"src": "/i/c.JPEG", "alt": "A scooter"}], "schema_types": ["Article"]},
                 {"url": "https://x.test/b", "page_type": "product", "images": 0, "images_missing_alt": 0, "image_samples": [], "schema_types": ["VideoObject"]}]
        o = media.analyse({"gsc_path": to_csv(gsc), "pages_path": to_csv(pages, ("image_samples", "schema_types")), "brand_domain": "x.test", "keywords_checked": 10, "volumes": {"k1": 500},
                           "video_rows": [{"keyword": "k1", "domain": "youtube.com", "rank": 1, "title": "t"}, {"keyword": "k2", "domain": "x.test", "rank": 2, "title": "t"}]})
        by = dict((s["surface"], s) for s in o["surfaces"])
        self.assertEqual((by["web"]["clicks"], by["image"]["clicks"], by["discover"]["clicks"]), (5400, 360, 40))
        self.assertAlmostEqual(sum(s["share"] for s in o["surfaces"]), 1.0, places=6)
        self.assertFalse(by["news"]["present"])
        self.assertIsNone(by["news"]["ctr"])                                     # no impressions → CTR absent, not 0
        self.assertEqual(by["image"]["trend_pct"], 0.0)
        self.assertEqual((o["image"]["images"], o["image"]["missing_alt"], o["image"]["missing_alt_share"], o["image"]["generic_alt"]), (10, 4, 0.4, 1))
        self.assertEqual(dict((f["format"], f["images"]) for f in o["image"]["formats"]), {"jpg": 2, "webp": 1})
        v = o["video"]
        self.assertEqual((v["keywords_with_video"], v["share_with_video"], v["brand_present"], v["video_schema_pages"]), (2, 0.2, 1, 1))
        self.assertEqual(v["list"][0]["keyword"], "k1")
        self.assertTrue(o["discover"]["present"])

    def test_nothing_connected(self):
        o = media.analyse({"gsc_path": to_csv([]), "pages_path": to_csv([]), "video_rows": [], "keywords_checked": None, "brand_domain": "x.test"})
        self.assertFalse(o["has_gsc"])
        self.assertEqual(o["surfaces"], [])
        self.assertFalse(o["image"]["measured"])
        self.assertFalse(o["video"]["measured"])
        self.assertIsNone(o["discover"]["clicks"])


if __name__ == "__main__":
    unittest.main()
