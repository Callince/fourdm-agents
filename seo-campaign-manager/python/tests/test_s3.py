"""S3 (Keywords) — no network.   cd python && ../.venv/bin/python -m unittest tests.test_s3"""
import csv, datetime, os, tempfile, unittest

from scm import demoworld as W
from scm.kwselect import demo, build, norm_key, mix_shares, TYPES
from scm.kwselect.common import make_ctr, page_type_of, intent_of, assign_clusters, DEFAULT_CTR
from scm import competitors, analyser, serp, winprob

TODAY = "2026-11-17"


def write_csv(rows, cols):
    f = tempfile.NamedTemporaryFile("w", suffix=".csv", delete=False, newline="")
    w = csv.writer(f)
    w.writerow(cols)
    for r in rows:
        w.writerow([r.get(c, "") if isinstance(r, dict) else r[i] for i, c in enumerate(cols)])
    f.close()
    return f.name


class Common(unittest.TestCase):
    def test_ctr_curve_default_is_assumed_and_own_is_observed(self):
        fn, basis, _ = make_ctr(None)
        self.assertEqual(basis, "assumed")
        self.assertAlmostEqual(fn(1), DEFAULT_CTR[1])
        self.assertEqual(fn(None), 0.0)
        self.assertEqual(fn(150), 0.0)
        self.assertGreater(fn(11), fn(30))
        own = [{"position": p, "ctr": 0.4 / p, "impressions": 100} for p in range(1, 11)]
        fn2, basis2, _ = make_ctr(own)
        self.assertEqual(basis2, "observed")
        self.assertAlmostEqual(fn2(2), 0.2)

    def test_page_type_never_guesses(self):
        self.assertEqual(page_type_of("https://x.com/some-page"), "other")
        self.assertEqual(page_type_of("https://x.com/blog/abc"), "article")
        self.assertEqual(page_type_of("https://x.com/dealers/pune"), "location")
        self.assertEqual(page_type_of("https://x.com/"), "home")

    def test_intent_and_near_duplicates(self):
        self.assertEqual(intent_of("electric scooter price", ["voltra"]), "transactional")
        self.assertEqual(intent_of("voltra", ["voltra"]), "navigational")
        self.assertEqual(intent_of("how does a battery work", []), "informational")
        self.assertEqual(norm_key("Electric Scooters price"), norm_key("price of electric scooter"))

    def test_clusters_reuse_seed_names(self):
        got = assign_clusters(["electric scooter price", "scooter price list"], {"pricing": ["electric scooter price", "scooter price"]}, None, ["voltra"])
        self.assertEqual(got["electric scooter price"], "pricing")

    def test_mix_shares_sum_to_one_and_lean_with_period(self):
        short, _, _ = mix_shares(3, "grow enquiries", [])
        long, _, _ = mix_shares(12, "grow visibility", [])
        self.assertAlmostEqual(sum(short.values()), 1.0)
        self.assertEqual(set(short), set(TYPES))
        self.assertGreater(short["striking"], long["striking"])
        self.assertGreater(long["category"], short["category"])


class Demo(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.d = demo.build({"today": TODAY})

    def test_rows_derive_from_demoworld(self):
        kws = {k["keyword"] for k in W.keywords()}
        self.assertEqual({m["keyword"] for m in self.d["kw_metrics"]}, kws)
        self.assertTrue(all(r["source"] == "demo" for r in self.d["domain_keywords"]))
        kw = W.keywords()[0]
        row = [r for r in self.d["domain_keywords"] if r["keyword"] == kw["keyword"] and r["is_brand"] and r["fetched_at"] == TODAY]
        self.assertEqual(row[0]["position"] if row else None, W.position(W.DOMAIN, kw, 0))
        self.assertEqual(demo.build({"today": TODAY})["serp_rows"], self.d["serp_rows"])      # deterministic

    def test_share_of_voice(self):
        rows = [dict(r, snap=r["fetched_at"][:7]) for r in self.d["domain_keywords"]]
        path = write_csv(rows, ["domain", "is_brand", "keyword", "position", "url", "volume", "traffic_est", "cluster", "source", "snap"])
        out = competitors.sov({"path": path, "brand_domain": W.DOMAIN, "brand_terms": W.BRAND_TERMS, "cities": W.CITIES,
                               "competitors": [{"name": n, "domain": d} for n, d, _a, _s in W.COMPETITORS[:4]]})
        self.assertFalse(os.path.exists(path))
        self.assertTrue(out["has_data"])
        self.assertAlmostEqual(sum(o["sov"] for o in out["sov"]["overall"]), 1.0, places=3)
        self.assertEqual(out["sov"]["ctr_basis"], "assumed")
        self.assertEqual({c["kind"] for c in out["competitors"]}, {"listed"})  # only the competitors named in the brief
        self.assertGreaterEqual(len(out["sov"]["trend"]), 6)
        # hand check: the brand's share of voice in one cluster
        fn, _, _ = make_ctr(None)
        latest = max(r["snap"] for r in rows)
        cl = "charging"
        tot, mine = 0.0, 0.0
        allowed = {W.DOMAIN} | {d for _n, d, _a, _s in W.COMPETITORS[:4]}   # share of voice is among the brand and the competitors named in the brief
        for r in rows:
            if r["snap"] == latest and r["cluster"] == cl and r["domain"] in allowed:
                c = r["volume"] * fn(r["position"])
                tot += c
                mine += c if r["is_brand"] else 0
        got = [c for c in out["sov"]["by_cluster"] if c["cluster"] == cl][0]["shares"][W.DOMAIN]
        self.assertAlmostEqual(got, mine / tot, places=3)
        for m in out["keyword_gap"]["missing"]:
            self.assertLessEqual(m["position"], 20)
        self.assertEqual(competitors.sov({"path": None})["has_data"], False)

    def _history(self):
        return [[k, d, p] for k, d, p, _u in self.d["rank_history"]]

    def test_win_probability_holdout_and_fallback(self):
        meta = {m["keyword"]: {"difficulty": m["difficulty"], "volume": m["volume"], "comp_top10": 2} for m in self.d["kw_metrics"]}
        out = winprob.train({"rows": self._history(), "meta": meta, "horizon_days": 150, "brand_terms": W.BRAND_TERMS})
        self.assertIn(out["status"], ("ready", "insufficient_data"))
        for t in ("top3", "top10"):
            m = out["metrics"][t]
            if m["status"] == "ready":
                self.assertIn("hold-out", m["measured_on"])
                self.assertTrue(0 <= m["accuracy"] <= 1 and m["n_test"] >= winprob.MIN_TEST)
            else:
                self.assertIn("need", m)
        short = winprob.train({"rows": [r for r in self._history() if r[1] >= "2026-08-01"], "meta": meta, "horizon_days": 150})
        self.assertEqual(short["status"], "insufficient_data")
        self.assertIn("more days", short["need"])
        self.assertNotIn("accuracy", str(short["metrics"]))
        self.assertEqual(winprob.train({"rows": [], "horizon_days": 90})["status"], "insufficient_data")
        p = winprob.predict(None, [{"keyword": "x", "position": 8, "difficulty": 30}, {"keyword": "y", "position": None, "difficulty": 80}], 6)
        self.assertEqual(p[0]["basis_top10"], "assumed")
        self.assertGreater(p[0]["top10"], p[1]["top10"])
        self.assertLessEqual(p[0]["top3"], p[0]["top10"])

    def _analyse(self, **kw):
        rows = [{"keyword": k, "date": d, "clicks": 0, "impressions": 0, "position": p, "url": u, "source": "demo"} for k, d, p, u in self.d["rank_history"] if d >= "2026-07-01"]
        path = write_csv(rows, ["keyword", "date", "clicks", "impressions", "position", "url", "source"])
        comp = write_csv([dict(r, at=r["fetched_at"]) for r in self.d["domain_keywords"] if not r["is_brand"] and r["fetched_at"] >= "2026-07-01"], ["domain", "keyword", "position", "url", "at"])
        sp = write_csv(self.d["serp_rows"], ["keyword", "kind", "rank", "domain", "url"])
        return analyser.classify(dict({"path": path, "comp_path": comp, "serp_path": sp, "brand_domain": W.DOMAIN, "brand_terms": W.BRAND_TERMS, "limit": 500,
                                       "clusters": {k["keyword"]: k["cluster"] for k in W.keywords()}}, **kw))

    def test_analyser_both_windows(self):
        out = self._analyse()
        self.assertEqual(sorted(out["windows"]), ["30", "60"])
        self.assertEqual(out["tolerance"]["tolerance_positions"], 1.0)
        for w, n in (("30", 30), ("60", 60)):
            W_ = out["windows"][w]
            a, b = datetime.date.fromisoformat(W_["from"]), datetime.date.fromisoformat(W_["to"])
            self.assertEqual((b - a).days + 1, n)
            self.assertEqual((datetime.date.fromisoformat(W_["prev_to"]) - datetime.date.fromisoformat(W_["prev_from"])).days + 1, n)
            self.assertEqual(datetime.date.fromisoformat(W_["prev_to"]) + datetime.timedelta(days=1), a)
            self.assertEqual(sum(W_["counts"][s] for s in ("winning", "lost", "retention")), W_["keywords_total"])
            for k in W_["keywords"]:
                if k["pos_now"] is not None and k["pos_now"] < 3.5:
                    self.assertEqual(k["status"], "winning")
                if k["status"] == "retention" and k["delta"] is not None:
                    self.assertLessEqual(abs(k["delta"]), 1.0 + 1e-9) if "volatile" not in k["sub_tags"] else None
                if k["reason_basis"] == "evidence" and k["reason_check"] not in ("held", "new"):
                    self.assertTrue(k["checks"])
                if k["reason_basis"] == "inferred":
                    self.assertIn("not established", k["reason"])
        for W_ in out["windows"].values():
            for k in W_["keywords"]:
                if k["status"] == "lost":
                    self.assertNotIn("held", k["reason"].lower())
                    self.assertNotEqual(k["reason_check"], "held")
        # the demo world loses 'comparisons' to aggregators ~40 days ago: the competitor check must find it
        lost = [k for k in out["windows"]["60"]["keywords"] if k["cluster"] == "comparisons" and k["status"] == "lost"]
        self.assertTrue(lost)
        self.assertTrue(any(k["reason_check"] == "competitor" for k in lost))

    def test_analyser_reason_order_and_ai_flag(self):
        kw = [k for k in W.keywords() if k["cluster"] == "comparisons" and W.position(W.DOMAIN, k, 0)][0]
        out = self._analyse(technical={kw["page"]: ["noindex on the template"]}, links_lost={kw["page"]: {"lost": 3, "domains": ["a.com"]}}, ai={kw["keyword"]: {"source": "AI overview citation"}})
        row = [k for k in out["windows"]["60"]["keywords"] if k["keyword"] == kw["keyword"]][0]
        self.assertTrue(row["ai"])
        order = [c["check"] for c in row["checks"]]
        self.assertEqual(order, sorted(order, key=analyser.CHECK_ORDER.index))
        if row["status"] == "lost":
            self.assertIn("technical", order)
            self.assertIn("links", order)
        self.assertEqual(analyser.classify({"path": None})["has_data"], False)

    def test_weighted_position_uses_clicks(self):
        rows = []
        for i in range(60):
            d = (datetime.date(2026, 11, 17) - datetime.timedelta(days=i)).isoformat()
            # last 30 days: position 2 on the days with clicks, 30 on a no-click day
            rows.append({"keyword": "k", "date": d, "clicks": 0 if i % 10 == 0 else 5, "impressions": 50, "position": 30 if i % 10 == 0 else 2, "url": "https://b.example/p", "source": "gsc"})
        out = analyser.classify({"path": write_csv(rows, ["keyword", "date", "clicks", "impressions", "position", "url", "source"])})
        k = out["windows"]["30"]["keywords"][0]
        self.assertEqual(k["pos_now"], 2.0)
        self.assertEqual(k["status"], "winning")

    def test_serp_features(self):
        sp = write_csv(self.d["serp_rows"], ["keyword", "kind", "rank", "domain", "url"])
        targets = [{"keyword": k["keyword"], "volume": k["volume"], "position": W.position(W.DOMAIN, k, 0), "cluster": k["cluster"]} for k in W.keywords()[:30]]
        out = serp.features({"path": sp, "keywords": targets + [{"keyword": "never seen keyword", "volume": 100}], "brand_domain": W.DOMAIN})
        self.assertEqual(len(out["keywords"]), 31)
        unseen = out["keywords"][-1]
        self.assertEqual((unseen["source"], unseen["features"], unseen["click_opportunity"], unseen["ai_overview"]), ("not measured", [], None, None))
        for k in out["keywords"][:-1]:
            self.assertTrue(k["click_opportunity"] is None or 0 <= k["click_opportunity"] <= 1)
            self.assertEqual(k["basis"], "assumed")       # no Search Console click-through was supplied
        for w in out["winnable"]:
            if w["feature"] in ("featured_snippet", "ai_overview"):
                self.assertLessEqual(w["position"], 10)

    def test_keyword_selection(self):
        g = demo.gsc_rows({"today": TODAY, "days": 480})["rows"]
        agg = {}
        for d, q, page, c, i, p in g:
            if d >= "2026-08-18":
                a = agg.setdefault((q, page), [0, 0, 0.0])
                a[0] += c; a[1] += i; a[2] += p * i
        gsc = write_csv([[q, pg, v[0], v[1], v[2] / v[1]] for (q, pg), v in agg.items()], ["query", "page", "clicks", "impressions", "position"])
        hist = write_csv([[q, d, p] for d, q, _pg, _c, _i, p in g], ["keyword", "date", "position"])
        dk = write_csv([r for r in self.d["domain_keywords"] if r["fetched_at"] == TODAY], ["domain", "is_brand", "keyword", "position", "url", "volume", "cluster"])
        import json
        met = write_csv([dict(m, serp_features=json.dumps(m["serp_features"])) for m in self.d["kw_metrics"]], ["keyword", "volume", "difficulty", "cpc", "intent", "serp_features", "ai_overview", "source"])
        months = ["2026-11", "2026-12", "2027-01", "2027-02", "2027-03", "2027-04"]
        out = build({"gsc_path": gsc, "history_path": hist, "dk_path": dk, "metrics_path": met, "gsc_days": 90, "brand_domain": W.DOMAIN, "brand_terms": W.BRAND_TERMS, "cities": W.CITIES,
                     "negative_terms": ["subsidy"], "seed_keywords": ["electric scooter"], "months": months, "horizon_days": 181, "objective": "grow test-ride enquiries", "cap": 40, "size": 120})
        self.assertTrue(out["has_data"])
        kws = [p["keyword"] for p in out["portfolio"]]
        self.assertEqual(len(kws), len(set(kws)))
        self.assertEqual({m["kw_type"] for m in out["mix"]}, set(TYPES))
        self.assertTrue(all(m["why"] for m in out["mix"]))
        self.assertGreaterEqual(len({p["kw_type"] for p in out["portfolio"]}), 8)
        self.assertFalse([k for k in kws if "subsidy" in k])
        self.assertTrue(any("must not be associated" in e["why"] for e in out["excluded"]))
        self.assertLessEqual(out["tracked"], 40)
        self.assertEqual(len(out["tracked_list"]), out["tracked"])
        self.assertEqual([t["keyword"] for t in out["tracked_list"]][: min(40, len(kws))], kws[:40])     # portfolio first
        for p in out["portfolio"]:
            self.assertIn(p["page_action"], ("improve", "create"))
            self.assertTrue(p["target_page"].startswith("https://"))
            self.assertLessEqual(p["win_prob_top3"], p["win_prob_top10"] + 1e-9)
            self.assertIn(p["target_month"], months)
            if p["volume"] is None:
                self.assertNotIn("third-party", p["demand_basis"])
        self.assertIn(out["model"]["status"], ("ready", "insufficient_data"))
        # no data at all: an empty, explained result - never invented keywords
        empty = build({"brand_domain": "x.example", "months": months})
        self.assertFalse(empty["has_data"])
        self.assertEqual(empty["portfolio"], [])


if __name__ == "__main__":
    unittest.main()
