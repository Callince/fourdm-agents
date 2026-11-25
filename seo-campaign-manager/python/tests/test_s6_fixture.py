"""Fixture for the Plan + tracking slice: stored rows and contract-shaped outputs of the 18 upstream agents, every figure
derived from scm.demoworld so the pieces agree (same keywords, same positions, same pages). Synthetic — tests only.

    python -m tests.test_s6_fixture <out.json> [days]     (from ./python)
"""
import datetime, json, sys

from scm import demoworld as W

MON = lambda d: d.strftime("%Y-%m")


def _months_ahead(today, n=6):
    out, y, m = [], today.year, today.month
    for _ in range(n):
        out.append("%04d-%02d" % (y, m))
        m += 1
        if m > 12:
            y, m = y + 1, 1
    return out


def daily_rows(days=480, today=None):
    """Search Console rows (day × query × page) and GA4 organic rows (day × landing page). GSC ends 3 days ago (its lag)."""
    today = today or datetime.date.today()
    kws = W.keywords()
    gsc, ga4 = [], {}
    for ago in range(days + 2, 2, -1):
        d = today - datetime.timedelta(days=ago)
        season = W.seasonality(d.month) * (1.0 + 0.0006 * (days - ago)) * (0.86 if d.weekday() >= 5 else 1.0)
        for kw in kws:
            pos = W.position(W.DOMAIN, kw, ago)
            if pos is None or not kw["page"]:
                continue
            imp = kw["volume"] / 30.0 * season * (0.9 if pos <= 10 else 0.25 if pos <= 20 else 0.05)
            clicks = imp * W.ctr(pos)
            gsc.append({"date": d.isoformat(), "query": kw["keyword"], "page": "https://%s%s" % (W.DOMAIN, kw["page"]), "clicks": round(clicks, 3), "impressions": round(imp, 2), "position": pos})
            key = (d.isoformat(), kw["page"])
            g = ga4.setdefault(key, [0.0, 0.0, 0.0])
            cvr = 0.045 if "test-ride" in kw["page"] else 0.022 if "price" in kw["page"] or kw["page"] in ("/s2", "/dealers") else 0.006
            g[0] += clicks * 1.07
            g[1] += clicks * 1.07 * 0.62
            g[2] += clicks * 1.07 * cvr
    ga = [{"date": k[0], "landing_page": k[1], "sessions": round(v[0], 3), "engaged_sessions": round(v[1], 3), "key_events": round(v[2], 4)} for k, v in sorted(ga4.items())]
    return gsc, ga


def _act(pfx, n, title, ws, owner, effort, priority, ev, page=None, cluster=None, keywords=None, impact=None, detail=None, how=None, stage=None):
    a = {"id": "%s-%03d" % (pfx, n), "title": title, "detail": detail or ("Finding behind: %s." % title), "how_to": how or ("1. Open the page or template. 2. %s. 3. Re-check it on the live site and mark the work item done." % title),
         "workstream": ws, "owner": owner, "effort_hours": effort, "impact": impact, "priority": priority, "evidence_ids": ev}
    if page:
        a["page"] = page
    if cluster:
        a["cluster"] = cluster
    if keywords:
        a["keywords"] = keywords
    if stage:
        a["journey_stage"] = stage
    return a


def _ev(pfx, n, kind, ref, note):
    return {"id": "%sE-%03d" % (pfx, n), "kind": kind, "ref": ref, "note": note}


def build(days=480, today=None):
    today = today or datetime.date.today()
    months = _months_ahead(today)
    kws = W.keywords()
    U = "https://%s" % W.DOMAIN
    gsc, ga4 = daily_rows(days, today)
    tot_c, tot_i = sum(r["clicks"] for r in gsc), sum(r["impressions"] for r in gsc)
    tot_s, tot_e, tot_k = sum(r["sessions"] for r in ga4), sum(r["engaged_sessions"] for r in ga4), sum(r["key_events"] for r in ga4)
    by_m = {}
    for r in gsc:
        m = by_m.setdefault(r["date"][:7], {"clicks": 0.0, "impressions": 0.0, "sessions": 0.0, "key_events": 0.0})
        m["clicks"] += r["clicks"]
        m["impressions"] += r["impressions"]
    for r in ga4:
        m = by_m.setdefault(r["date"][:7], {"clicks": 0.0, "impressions": 0.0, "sessions": 0.0, "key_events": 0.0})
        m["sessions"] += r["sessions"]
        m["key_events"] += r["key_events"]
    monthly = [{"month": k, "clicks": round(v["clicks"]), "impressions": round(v["impressions"]), "ctr": round(v["clicks"] / v["impressions"], 4) if v["impressions"] else None, "position": None, "sessions": round(v["sessions"]), "key_events": round(v["key_events"])} for k, v in sorted(by_m.items())]
    brand_clicks = sum(r["clicks"] for r in gsc if "voltra" in r["query"])
    last28 = sorted(set(r["date"] for r in gsc))[-28:]
    nb28 = sum(r["clicks"] for r in gsc if r["date"] in last28 and "voltra" not in r["query"])
    ke28 = sum(r["key_events"] for r in ga4 if r["date"] in last28)
    base_nb, base_ke = round(nb28 * 30 / 28.0), round(ke28 * 30 / 28.0)

    # ── keyword portfolio (non-brand keywords the brand ranks 4-40 for, plus a few it does not rank for) ──
    port, tracked = [], []
    for kw in kws:
        pos = W.position(W.DOMAIN, kw, 3)
        tracked.append({"keyword": kw["keyword"], "cluster": kw["cluster"], "kw_type": kw["kw_type"], "target_url": (U + kw["page"]) if kw["page"] else "", "target_position": 3 if kw["difficulty"] < 45 else 10,
                        "target_month": months[2 if kw["difficulty"] < 45 else 5], "priority": 1 if kw["cluster"] in ("test ride & buying", "price & on-road cost") else 2 if kw["difficulty"] < 50 else 3})
        if kw["kw_type"] == "brand" or (pos is not None and pos <= 3):
            continue
        if len(port) >= 48:
            continue
        tp = 3 if kw["difficulty"] < 45 else 10
        p3 = round(max(0.03, min(0.85, 0.9 - kw["difficulty"] / 100.0 - (0.2 if pos is None else pos / 120.0))), 3)
        p10 = round(min(0.95, p3 + 0.25), 3)
        exp = round(kw["volume"] * W.ctr(tp) * 0.9)
        port.append({"keyword": kw["keyword"], "cluster": kw["cluster"], "kw_type": kw["kw_type"], "intent": kw["intent"], "volume": kw["volume"], "difficulty": kw["difficulty"], "position": pos, "win_prob_top3": p3, "win_prob_top10": p10,
                     "target_position": tp, "target_month": months[2 if tp == 3 else 5], "target_page": (U + kw["page"]) if kw["page"] else U + "/guides/" + W.slug(kw["keyword"]), "page_action": "improve" if kw["page"] else "create",
                     "exp_clicks": exp, "exp_conversions": round(exp * 0.012, 1), "basis": "estimated"})
    rank = []
    for kw in kws:
        for ago in list(range(3, 12)) + list(range(12, 130, 7)):
            pos = W.position(W.DOMAIN, kw, ago)
            rank.append({"keyword": kw["keyword"], "date": (today - datetime.timedelta(days=ago)).isoformat(), "position": pos, "url": (U + kw["page"]) if kw["page"] else "", "source": "demo"})
    dk = []
    for dom, _a, _s in W.domains():
        for kw in kws:
            pos = W.position(dom, kw, 3)
            if pos is not None:
                dk.append({"domain": dom, "is_brand": dom == W.DOMAIN, "keyword": kw["keyword"], "position": pos, "url": "", "volume": kw["volume"], "traffic_est": round(kw["volume"] * W.ctr(pos)), "cluster": kw["cluster"], "source": "demo"})
    sov_tot = {}
    for r in dk:
        sov_tot[r["domain"]] = sov_tot.get(r["domain"], 0) + r["volume"] * W.ctr(r["position"])
    allv = sum(sov_tot.values())
    overall = sorted([{"domain": d, "sov": round(v / allv, 4), "is_brand": d == W.DOMAIN} for d, v in sov_tot.items()], key=lambda x: -x["sov"])
    by_cluster = []
    for cl in W.CLUSTERS:
        sh = {}
        for r in dk:
            if r["cluster"] == cl:
                sh[r["domain"]] = sh.get(r["domain"], 0) + r["volume"] * W.ctr(r["position"])
        t = sum(sh.values()) or 1.0
        by_cluster.append({"cluster": cl, "leader": max(sh, key=sh.get) if sh else None, "shares": dict((d, round(v / t, 4)) for d, v in sh.items())})
    backlinks = []
    for dom, auth, _s in W.domains():
        for i in range(int(auth * 1.5)):
            backlinks.append({"domain": dom, "is_brand": dom == W.DOMAIN, "ref_domain": "ref%d-%s.example" % (i, W.slug(dom)[:8]), "dr": round(15 + W.h("dr", dom, i) * 70, 1), "links": 1 + int(W.h("l", dom, i) * 5), "dofollow": W.h("df", dom, i) > 0.3,
                              "first_seen": (today - datetime.timedelta(days=int(W.h("fs", dom, i) * 400))).isoformat(), "last_seen": today.isoformat(), "lost": W.h("lost", dom, i) < 0.08, "anchor": "electric scooter", "target_url": "https://%s/" % dom, "source": "demo"})
    probes = []
    ai_prompts = [k for k in kws if k["kw_type"] == "ai"]
    for eng in W.AI_ENGINES:
        for kw in ai_prompts:
            for run in (1, 2, 3):
                probes.append({"engine": eng, "prompt": kw["keyword"], "cluster": kw["cluster"], "run": run, "mentioned": W.h("m", eng, kw["keyword"], run) < 0.4, "cited": W.h("c", eng, kw["keyword"], run) < 0.22, "cited_url": U + (kw["page"] or "/"), "source": "demo"})
    crawl = [{"site": W.DOMAIN, "is_own": True, "url": U + pg["path"], "status": 200, "depth": pg["path"].count("/"), "indexable": pg["path"] != "/blog/old-fame-subsidy-explained", "page_type": pg["page_type"], "template": pg["page_type"],
              "title": "%s | Voltra Motors" % pg["path"].strip("/").replace("/", " ").replace("-", " ").title(), "robots": "noindex" if pg["path"] == "/blog/old-fame-subsidy-explained" else "", "word_count": 400 + int(W.h("wc", pg["path"]) * 900)} for pg in W.pages()]

    # ── the 18 upstream agents ──
    A = {}
    cov = lambda *s: {"sources": list(s), "gaps": []}
    leader = overall[0]
    brand_row = [o for o in overall if o["is_brand"]][0]
    A["brand"] = {"output": {"summary": "Voltra Motors sells electric scooters in five Indian cities.", "category": {"name": "Electric two-wheelers", "dynamics": ["Aggregators hold the head terms"], "seasonality": [{"month": m, "index": W.seasonality(m)} for m in range(1, 13)], "search_behaviour": ["Price and range lead research"]},
                              "products": ["Voltra S1", "Voltra S2"], "audiences": ["Urban commuters"], "universe": {"keywords": len(kws), "monthly_volume": sum(k["volume"] for k in kws), "available_clicks": round(allv), "brand_clicks": round(sov_tot[W.DOMAIN]), "brand_share": brand_row["sov"], "leader": leader["domain"], "leader_share": leader["sov"], "median_share": sorted(o["sov"] for o in overall)[len(overall) // 2], "basis": "estimated"},
                              "leaders": [{"domain": o["domain"], "name": o["domain"], "kind": "publisher" if o["domain"] in ("bikedekho.com", "zigwheels.com") else "competitor", "share": o["sov"], "what_works": ["Comparison hubs"]} for o in overall[:4]], "what_works": ["Comparison hubs", "City pages"],
                              "headroom": {"to_median_clicks": 1000, "to_leader_clicks": 5000}, "site": {"pages_crawled": len(crawl), "cms_detected": "Next.js", "method": "demo"}, "sources": [{"url": U, "title": "Voltra Motors"}], "actions": [], "evidence": [_ev("B", 1, "computed", "domain_keywords", "share of estimated clicks")], "coverage": cov("crawl", "domain_keywords")},
                  "markdown": "# Brand and category\n\nThe organic universe holds %d keywords. %s leads with a share of %.1f%%; the brand holds %.1f%%.\n" % (len(kws), leader["domain"], leader["sov"] * 100, brand_row["sov"] * 100)}
    ctr_curve = [{"position": p, "ctr": W.CTR[p], "impressions": 1000 * (11 - p)} for p in range(1, 11)]
    A["past"] = {"output": {"has_data": True, "sources": {"gsc": True, "ga4": True, "paths": "reconstructed"}, "window": {"from": gsc[0]["date"], "to": gsc[-1]["date"]},
                             "totals": {"clicks": round(tot_c), "impressions": round(tot_i), "ctr": round(tot_c / tot_i, 4), "position": 14.2, "sessions": round(tot_s), "engaged_sessions": round(tot_e), "engagement_rate": round(tot_e / tot_s, 4), "avg_engagement_s": 71, "key_events": round(tot_k), "cvr": round(tot_k / tot_s, 4)},
                             "monthly": monthly, "yoy": None, "brand_split": {"brand_clicks": round(brand_clicks), "non_brand_clicks": round(tot_c - brand_clicks)}, "clusters": [{"cluster": c, "clicks": 0, "impressions": 0, "ctr": None, "position": None, "trend_pct": None, "top_queries": [k[0] for k in v[4][:3]], "top_pages": [v[0]]} for c, v in W.CLUSTERS.items()],
                             "keywords": {"top": [], "low_ctr": [], "striking": [], "gained": [], "lost": []}, "pages": {"top": [], "decayed": [], "zero_click": [], "cannibal": []}, "landing": [], "favourites": [], "flows": {"source": "reconstructed", "useful": [], "not_useful": [], "meaning": []},
                             "sessions": {"by_device": [], "by_city": [], "by_hour": [], "new_vs_returning": None}, "ctr_curve": ctr_curve, "anonymised_share": 0.0, "update_overlay": [], "final_table": [], "learnings": ["Charging and test-ride clusters are improving."], "continue": ["City pages"], "drop": ["Outdated subsidy page"],
                             "actions": [_act("P", 1, "Refresh the outdated subsidy guide that is losing clicks", "content", "writer", 5, 2, ["PE-001"], U + "/guides/ev-subsidy", "subsidy & policy", ["electric scooter subsidy"], {"metric": "clicks / month", "value": 900, "low": 400, "high": 1500, "basis": "estimated"})],
                             "evidence": [_ev("P", 1, "gsc", "gsc_rows: page = /guides/ev-subsidy", "clicks falling for 16 months")], "coverage": cov("gsc", "ga4")},
                 "markdown": "# Past organic performance\n\nSearch Console recorded %s clicks from %s impressions. GA4 recorded %s organic sessions and %s key events.\n\n| Month | Clicks | Sessions |\n| --- | --- | --- |\n%s\n" % (
                     format(round(tot_c), ","), format(round(tot_i), ","), format(round(tot_s), ","), format(round(tot_k), ","), "\n".join("| %s | %s | %s |" % (m["month"], format(m["clicks"], ","), format(m["sessions"], ",")) for m in monthly[-6:]))}
    kpi = lambda name, base, mult, unit: {"kpi": name, "baseline": base, "target": round(base * mult), "unit": unit, "monthly": [{"month": m, "target": round(base * (1 + (mult - 1) * (i + 1) / 6.0))} for i, m in enumerate(months)], "measure": "Search Console / GA4", "basis": "observed"}
    A["objective"] = {"output": {"objective": "Grow non-brand organic clicks by 60% and organic test-ride enquiries by 40% in six months.", "primary": {"kpi": "Non-brand organic clicks", "baseline": base_nb, "target": round(base_nb * 1.6), "unit": "clicks / month"},
                                  "kpis": [kpi("Non-brand organic clicks", base_nb, 1.6, "clicks / month"), kpi("Organic test-ride enquiries (key events)", base_ke, 1.4, "key events / month"), {"kpi": "Share of voice", "baseline": brand_row["sov"], "target": 0.12, "unit": "share", "monthly": [], "measure": "weekly", "basis": "estimated"}],
                                  "feasibility": {"verdict": "stretching", "reasons": ["60% in six months is above the trend"], "would_need": ["More content capacity"]}, "secondary": [], "guardrails": ["Hold brand clicks"], "actions": [], "evidence": [_ev("O", 1, "computed", "gsc_rows last 28 days", "baseline")], "coverage": cov("gsc", "ga4")},
                      "markdown": "# Objective\n\nThe primary KPI is non-brand organic clicks: a baseline of %s a month and a target of %s a month.\n" % (format(base_nb, ","), format(round(base_nb * 1.6), ","))}
    A["competitors"] = {"output": {"competitors": [{"name": n, "domain": d, "kind": "listed" if i < 4 else "discovered", "sov": next((o["sov"] for o in overall if o["domain"] == d), None), "est_traffic": round(sov_tot.get(d, 0)), "keywords_top3": 0, "keywords_top10": 0, "clusters_owned": [], "strengths": [], "gaps": []} for i, (n, d, _a, _s) in enumerate(W.COMPETITORS)],
                                    "sov": {"universe_keywords": len(kws), "basis": "estimated", "overall": overall, "by_cluster": by_cluster, "brand_vs_nonbrand": None, "by_location": [], "trend": []}, "keyword_gap": {"missing": [], "weak": [], "unique": []},
                                    "cluster_ownership": [{"cluster": b["cluster"], "owner": b["leader"], "brand_sov": b["shares"].get(W.DOMAIN, 0), "open": True} for b in by_cluster], "what_worked": [], "final_table": [], "learnings": [],
                                    "actions": [_act("C", 1, "Build a comparison hub to answer the aggregators", "content", "writer", 12, 2, ["CE-001"], U + "/compare", "comparisons", ["ather vs ola", "electric scooter comparison"])], "evidence": [_ev("C", 1, "serp", "domain_keywords cluster = comparisons", "aggregators lead")], "coverage": cov("domain_keywords")},
                        "markdown": "# Competitive intelligence\n\n| Domain | Share of voice |\n| --- | --- |\n%s\n" % "\n".join("| %s | %.1f%% |" % (o["domain"], o["sov"] * 100) for o in overall)}
    A["algorithms"] = {"output": {"engines": [{"engine": "google", "weight": 0.95, "basis": "assumed", "systems": [{"name": "Helpful content", "what": "people-first content", "status": "confirmed", "source": "developers.google.com"}]}], "directives": dict((k, []) for k in ("keywords", "content", "technical", "backlinks", "ai", "local", "architecture", "eeat")),
                                   "changelog": [{"date": (today - datetime.timedelta(days=20)).isoformat(), "engine": "google", "title": "Core update", "kind": "core", "official": True, "url": "https://status.search.google.com", "brand_impact": "none measured"}], "last_checked": today.isoformat(), "actions": [], "evidence": [_ev("G", 1, "web", "https://status.search.google.com", "update log")], "coverage": cov("official sources")},
                       "markdown": "# Algorithm intelligence\n\nGoogle carries an assumed weight of 0.95 for this geography.\n"}
    mix = {}
    for r in port:
        mix[r["kw_type"]] = mix.get(r["kw_type"], 0) + 1
    A["keywords"] = {"output": {"portfolio": port, "mix": [{"kw_type": k, "count": v, "share": round(v / float(len(port)), 4), "why": "role in the plan"} for k, v in mix.items()], "clusters": [{"cluster": c, "keywords": sum(1 for r in port if r["cluster"] == c), "volume": sum(r["volume"] for r in port if r["cluster"] == c), "target_page": U + v[0], "page_action": "improve"} for c, v in W.CLUSTERS.items()],
                                 "excluded": [{"keyword": "electric scooter fire", "why": "negative term in the brief"}], "tracked": len(tracked), "model": {"status": "ready", "metrics": {"auc": 0.81, "precision": 0.74, "recall": 0.69, "holdout_rows": 212}},
                                 "actions": [_act("K", 1, "Add the tracked keyword list to the weekly review", "tracking", "seo", 1, 3, ["KE-001"])], "evidence": [_ev("K", 1, "keyword", "tracked_keywords", "%d tracked" % len(tracked))], "coverage": cov("kw_metrics", "gsc")},
                     "markdown": "# Keyword selection\n\nThe portfolio holds %d keywords and %d are tracked. The win-probability model scored an AUC of 0.81 on 212 held-out rows.\n" % (len(port), len(tracked))}

    def window(wd):
        rows = []
        for kw in kws:
            now, prev = W.position(W.DOMAIN, kw, 3), W.position(W.DOMAIN, kw, 3 + wd)
            if now is None and prev is None:
                continue
            delta = (now - prev) if now is not None and prev is not None else None
            st = "winning" if (now is not None and (now <= 3 or (delta is not None and delta < -1))) else "lost" if (now is None or (delta is not None and delta > 1)) else "retention"
            rows.append({"keyword": kw["keyword"], "cluster": kw["cluster"], "status": st, "ai": kw["kw_type"] == "ai", "sub_tags": [], "pos_prev": prev, "pos_now": now, "delta": delta, "url": (U + kw["page"]) if kw["page"] else "", "clicks": 0, "impressions": 0, "reason": "position moved", "reason_basis": "inferred", "action": "review the page", "strategy": "hold", "priority": 2})
        cnt = lambda s: sum(1 for r in rows if r["status"] == s)
        return {"from": (today - datetime.timedelta(days=wd + 2)).isoformat(), "to": (today - datetime.timedelta(days=3)).isoformat(), "prev_from": (today - datetime.timedelta(days=2 * wd + 2)).isoformat(), "prev_to": (today - datetime.timedelta(days=wd + 3)).isoformat(),
                "counts": {"winning": cnt("winning"), "lost": cnt("lost"), "retention": cnt("retention"), "ai": sum(1 for r in rows if r["ai"])}, "clicks_at_stake": {"winning": 0, "lost": 0, "retention": 0}, "keywords": rows}
    w30, w60 = window(30), window(60)
    A["analyser"] = {"output": {"windows": {"30": w30, "60": w60}, "tolerance": 1, "by_cluster": [], "actions": [_act("N", 1, "Recover the comparison keywords lost to aggregators", "content", "writer", 6, 1, ["NE-001"], U + "/compare", "comparisons", ["ather vs ola"], {"metric": "clicks / month", "value": 600, "low": 250, "high": 1100, "basis": "estimated"})],
                                 "evidence": [_ev("N", 1, "keyword", "rank_history cluster = comparisons", "fell about six positions")], "coverage": cov("rank_history", "gsc")},
                     "markdown": "# Keyword analyser\n\n| Window | Winning | Lost | Retention |\n| --- | --- | --- | --- |\n| 30 days | %d | %d | %d |\n| 60 days | %d | %d | %d |\n" % (w30["counts"]["winning"], w30["counts"]["lost"], w30["counts"]["retention"], w60["counts"]["winning"], w60["counts"]["lost"], w60["counts"]["retention"])}
    brand_links = [b for b in backlinks if b["is_brand"] and not b["lost"]]
    A["backlinks"] = {"output": {"brand": {"ref_domains": len(brand_links), "dr": W.BRAND_AUTHORITY, "dofollow_share": round(sum(1 for b in brand_links if b["dofollow"]) / float(len(brand_links)), 4), "new_lost_monthly": [{"month": m["month"], "new": 3, "lost": 1} for m in monthly[-6:]], "anchors": [], "link_types": [], "deep_link_share": 0.3, "toxic": [], "reclaim": ["https://autoblog.example/voltra-review (404 target)"]},
                                  "competitors": [{"domain": d, "ref_domains": sum(1 for b in backlinks if b["domain"] == d and not b["lost"]), "dr": a, "gap": sum(1 for b in backlinks if b["domain"] == d and not b["lost"]) - len(brand_links)} for _n, d, a, _s in W.COMPETITORS], "category_patterns": [], "intersect": [{"ref_domain": "evreporter.example", "dr": 58, "links_to": ["atherenergy.com", "olaelectric.com"]}],
                                  "targets": [{"domain": "evreporter.example", "dr": 58, "relevance": "high", "why": "links to two competitors", "method": "data story", "priority": 1}, {"domain": "citycommute.example", "dr": 44, "relevance": "medium", "why": "city guides", "method": "guest feature", "priority": 2}], "velocity": {"needed_per_month": 6, "basis": "estimated"}, "plan": ["Publish a range test data story"],
                                  "actions": [_act("L", i + 1, t, "authority", "pr", e, p, ["LE-001"], cluster=c) for i, (t, e, p, c) in enumerate([("Pitch the real-world range test data story to EV publications", 16, 2, "range & battery"), ("Reclaim the broken review link", 1, 1, None), ("Earn city-guide features in five cities", 20, 3, "test ride & buying")])],
                                  "evidence": [_ev("L", 1, "backlink", "backlinks is_brand", "%d referring domains" % len(brand_links))], "coverage": cov("backlinks")},
                      "markdown": "# Backlinks and authority\n\nThe brand has %d referring domains and needs about 6 new ones a month.\n" % len(brand_links)}
    eng_rows = []
    for eng in W.AI_ENGINES:
        rs = [p for p in probes if p["engine"] == eng]
        eng_rows.append({"engine": eng, "prompts": len(ai_prompts), "runs": len(rs), "mention_rate": round(sum(1 for p in rs if p["mentioned"]) / float(len(rs)), 4), "citation_rate": round(sum(1 for p in rs if p["cited"]) / float(len(rs)), 4), "sov": None, "basis": "observed"})
    A["ai"] = {"output": {"engines": eng_rows, "prompts": [], "overviews": [], "sov_by_cluster": [], "trusted_sources": [], "readiness": [{"check": "llms-friendly FAQ markup", "status": "warn", "note": "FAQ page has no FAQPage schema"}], "referrals": [], "strategy": ["Answer the question in the first paragraph"], "targets_by_month": [],
                           "actions": [_act("I", 1, "Add direct-answer blocks to the five question pages", "ai", "writer", 5, 2, ["IE-001"], U + "/faq", "ownership & service"), _act("I", 2, "Get listed on the sources AI engines cite for scooter comparisons", "ai", "pr", 8, 3, ["IE-001"])],
                           "evidence": [_ev("I", 1, "ai", "ai_probes", "%d runs" % len(probes))], "coverage": cov("ai_probes")},
               "markdown": "# AI visibility\n\n| Engine | Runs | Mention rate | Citation rate |\n| --- | --- | --- | --- |\n%s\n" % "\n".join("| %s | %d | %.1f%% | %.1f%% |" % (e["engine"], e["runs"], e["mention_rate"] * 100, e["citation_rate"] * 100) for e in eng_rows)}
    A["local"] = {"output": {"locations": [{"location": c, "score": 40 + i * 6, "pack_presence": 0.3, "avg_rank": 6.0, "rating": 4.2, "reviews": 120, "has_page": True, "gaps": []} for i, c in enumerate(W.CITIES)], "scorecard": [{"entity": "Voltra Motors", "is_brand": True, "score": 52, "components": {"pack": 30, "rank": 50, "reviews": 60, "rating": 84, "pages": 100, "citations": 40}}], "category_avg": 61, "missing_pages": [], "grid": [], "plan": [],
                              "actions": [_act("LO", i + 1, "Complete the Business Profile for the %s showroom" % c, "local", "seo", 2, 2, ["LOE-001"], U + "/dealers/" + W.slug(c), "city pages (programmatic)", stage="local action") for i, c in enumerate(W.CITIES)],
                              "evidence": [_ev("LO", 1, "local", "local_rows", "five cities")], "coverage": cov("local_rows")},
                  "markdown": "# Location SEO\n\nThe brand scores 52 against a category average of 61.\n"}
    A["sales"] = {"output": {"has_conversions": True, "value_basis": "lead value from the brief", "table": [{"cluster": c, "keyword_group": c, "landing_page": v[0], "clicks": 100, "sessions": 107, "engaged_sessions": 66, "key_events": 3, "cvr": 0.028, "leads": 3, "sales": None, "revenue": None, "value_per_session": 50.5, "reasoning": "intent match", "action": "keep"} for c, v in W.CLUSTERS.items()],
                              "quadrants": {"high_traffic_low_cvr": [{"page": "/electric-scooters", "sessions": 5000, "cvr": 0.004}], "low_traffic_high_cvr": [{"page": "/s2/test-ride", "sessions": 600, "cvr": 0.045}]}, "assisted": None, "by_device": [{"device": "mobile", "sessions": 800, "cvr": 0.02}], "by_location": [], "limits": ["Sales sheet not uploaded"],
                              "actions": [_act("S", 1, "Add a test-ride call to action above the fold on the category page", "conversion", "designer", 3, 1, ["SE-001"], U + "/electric-scooters", "electric scooter (category)", impact={"metric": "key events / month", "value": 14, "low": 6, "high": 25, "basis": "estimated"}, stage="decision")],
                              "evidence": [_ev("S", 1, "ga4", "ga4_rows landing_page = /electric-scooters", "CVR 0.4%")], "coverage": cov("ga4", "gsc")},
                  "markdown": "# SEO to Sales\n\nThe category page converts at 0.4% against 4.5% on the test-ride page.\n"}
    pages = W.pages()
    writer_actions = [_act("OP", i + 1, "Rewrite the %s page to its brief" % pg["path"], "content", "writer", 4 + (i % 4), 1 + (i % 3), ["OPE-001"], U + pg["path"], pg["cluster"]) for i, pg in enumerate(pages)]
    writer_actions += [_act("OP", len(pages) + i + 1, "Create a new guide: %s" % r["keyword"], "content", "writer", 8, 2 + (i % 2), ["OPE-002"], r["target_page"], r["cluster"], [r["keyword"]]) for i, r in enumerate(port)]
    A["onpage"] = {"output": {"inventory": {"pages": len(pages), "by_type": [], "indexable": len(pages) - 1}, "pages": [], "gaps": [], "metadata": {"counts": {"missing_title": 0, "dup_title": 2, "long_title": 3, "missing_desc": 4, "dup_desc": 1, "missing_h1": 0, "multi_h1": 1},
                               "rewrites": [{"url": U + pg["path"], "title_now": "Voltra", "title_new": "%s — price, range and test ride | Voltra Motors" % pg["path"].strip("/").split("/")[-1].replace("-", " ").title(), "desc_now": "", "desc_new": "See the on-road price, real-world range and book a test ride for the Voltra electric scooter.", "h1_now": "Welcome", "h1_new": "Electric scooters built for city commutes"} for pg in pages[:8]]},
                               "alt": {"images": 60, "missing": 14, "rewrites": [{"url": U + "/s2", "src": "/img/s2-side.jpg", "alt_new": "Voltra S2 electric scooter, side view in graphite grey"}, {"url": U + "/s2", "src": "/img/s2-dash.jpg", "alt_new": "Voltra S2 dashboard showing range and battery"}]},
                               "briefs": [{"id": "BR-%03d" % (i + 1), "page": r["target_page"], "page_action": r["page_action"], "keyword": r["keyword"], "cluster": r["cluster"], "intent": r["intent"], "outline": ["What it costs", "How far it goes", "How to book"], "questions": ["Is there a subsidy?"], "proof": ["Range test data"], "internal_links": ["/s2/test-ride"], "schema": ["FAQPage"], "title": "%s — guide" % r["keyword"].title(), "description": "A plain guide to %s." % r["keyword"]} for i, r in enumerate(port[:10])],
                               "calendar": [], "actions": writer_actions, "evidence": [_ev("OP", 1, "crawl", "crawl_pages is_own", "%d pages" % len(pages)), _ev("OP", 2, "keyword", "keywords.portfolio", "create")], "coverage": cov("crawl_pages")},
                   "markdown": "# On-page content\n\nThe crawl found %d pages; 14 of 60 images have no alt text.\n" % len(pages)}
    tech_actions = [_act("T", i + 1, t, "technical", "developer", e, p, ["TE-001"], pg) for i, (t, e, p, pg) in enumerate([
        ("Remove the noindex from the subsidy guide template", 2, 1, U + "/blog/old-fame-subsidy-explained"), ("Server-render the price table so it is in the raw HTML", 36, 1, U + "/s2/price"), ("Fix the canonical tags on the city page template", 6, 1, None),
        ("Add Product and FAQPage JSON-LD to the product template", 8, 2, U + "/s2"), ("Cut Largest Contentful Paint on the category template", 30, 2, U + "/electric-scooters"), ("Rebuild the XML sitemap with lastmod", 4, 2, None),
        ("Move the dealer locator to static city pages", 60, 3, U + "/dealers"), ("Lazy-load below-the-fold images", 10, 3, None), ("Migrate blog URLs to /guides with redirects", 48, 3, U + "/blog/home-charging-setup"), ("Add hreflang-ready URL structure", 70, 4, None)])]
    A["technical"] = {"output": {"score": 64, "areas": [{"area": a, "score": s, "pass": 8, "warn": 2, "fail": 1} for a, s in (("Crawling", 80), ("Indexing", 58), ("Speed", 49), ("Schema", 55), ("JavaScript", 61))],
                                  "issues": [{"id": a["id"], "area": "Indexing", "check": a["title"], "severity": {1: "critical", 2: "high", 3: "medium", 4: "low"}[a["priority"]], "status": "fail", "urls_affected": 5, "sample_urls": [a.get("page") or U], "template": "product", "why": a["detail"], "fix": a["how_to"], "effort_hours": a["effort_hours"], "risk": "low"} for a in tech_actions],
                                  "wins": ["HTTPS everywhere"], "schema": {"found": [{"type": "Organization", "pages": 1}], "missing": [{"type": "Product", "page_type": "product", "why": "No product markup on S1 / S2", "jsonld": {"@context": "https://schema.org", "@type": "Product", "name": "Voltra S2", "brand": {"@type": "Brand", "name": "Voltra Motors"}}}], "errors": []},
                                  "js": {"templates": [{"template": "product", "sample_url": U + "/s2/price", "words_raw": 120, "words_rendered": 640, "links_raw": 12, "links_rendered": 38, "risk": "price table is rendered client-side"}]}, "cwv": {"field": None, "lab": [{"template": "category", "url": U + "/electric-scooters", "lcp": 4.1, "inp": 240, "cls": 0.08, "ttfb": 0.9}]},
                                  "platform": {"cms": "Next.js", "detected_by": "headers", "limits": [], "suggestions": []}, "vs_competitors": [], "crawl": {"pages": len(pages), "rendered": 6, "method": "demo", "capped": False}, "actions": tech_actions, "evidence": [_ev("T", 1, "crawl", "crawl_pages is_own", "%d pages" % len(pages))], "coverage": cov("crawl_pages")},
                      "markdown": "# Technical SEO\n\nThe technical health score is 64 out of 100.\n\n| Area | Score |\n| --- | --- |\n| Crawling | 80 |\n| Indexing | 58 |\n| Speed | 49 |\n| Schema | 55 |\n| JavaScript | 61 |\n"}
    A["architecture"] = {"output": {"depth": [{"depth": 1, "pages": 6}, {"depth": 2, "pages": 14}], "deep_targets": [], "orphans": [], "authority": [], "cannibalisation": [{"keyword": "electric scooter price", "urls": [U + "/s2/price", U + "/s1"], "decision": "consolidate", "keep": U + "/s2/price"}], "hubs": [],
                                     "internal_links": [{"from": U + "/blog/electric-scooter-buying-guide", "to": U + "/s2/test-ride", "anchor": "book a test ride", "why": "buying guide has no link to the conversion page"}, {"from": U + "/charging", "to": U + "/technology/battery-range", "anchor": "battery range explained", "why": "hub link missing"}],
                                     "redirects": [{"from": U + "/blog/old-fame-subsidy-explained", "to": U + "/guides/ev-subsidy", "why": "outdated duplicate of the subsidy guide"}],
                                     "actions": [_act("AR", 1, "Consolidate the two price pages", "architecture", "seo", 3, 1, ["ARE-001"], U + "/s2/price", "price & on-road cost", ["electric scooter price"]), _act("AR", 2, "Add hub links from every guide to its pillar", "architecture", "seo", 6, 2, ["ARE-001"])],
                                     "evidence": [_ev("AR", 1, "crawl", "crawl_pages links", "internal link graph")], "coverage": cov("crawl_pages")},
                         "markdown": "# Architecture and internal links\n\nOne keyword is split across two pages.\n"}
    A["serp"] = {"output": {"keywords": [], "feature_counts": [{"feature": "people_also_ask", "keywords": 30}], "winnable": [], "actions": [], "evidence": [_ev("SP", 1, "serp", "serp_rows", "features")], "coverage": cov("serp_rows")}, "markdown": "# SERP features\n\nNothing further to add.\n"}
    # A deliberately faulty report: one figure that is not in its output, one action with a dangling evidence id, one with none.
    A["eeat"] = {"output": {"scorecard": [{"entity": "Voltra Motors", "is_brand": True, "score": 48, "signals": {}}], "site_signals": [], "brand_serp": {}, "entity": [], "reviews": [], "plan": [],
                             "actions": [_act("E", 1, "Add named authors with credentials to every guide", "authority", "writer", 4, 2, ["EE-001", "EE-099"]), _act("E", 2, "Publish the warranty and returns policy", "authority", "writer", 2, 3, [])],
                             "evidence": [_ev("E", 1, "crawl", "crawl_pages page_type = article", "no author markup")], "coverage": cov("crawl_pages")},
                 "markdown": "# E-E-A-T\n\nThe brand scores 48. Its reviews average 4.73 stars across 1,284 reviews.\n"}
    A["media"] = {"output": {"surfaces": [{"surface": "web", "clicks": round(tot_c), "impressions": round(tot_i), "share": 1.0}], "image": {}, "video": {"keywords_with_video": 9}, "discover": None, "news": None, "plan": [],
                              "actions": [_act("M", 1, "Publish a walk-around video for the S2 and embed it on the product page", "content", "designer", 10, 3, ["ME-001"], U + "/s2")], "evidence": [_ev("M", 1, "serp", "serp_rows kind = video", "9 keywords")], "coverage": cov("gsc")},
                  "markdown": "# Image, video, Discover and news\n\nVideo results appear on 9 target keywords.\n"}
    return {"today": today.isoformat(), "months": months, "gsc": gsc, "ga4": ga4, "tracked": tracked, "rank": rank, "domain_keywords": dk, "backlinks": backlinks, "ai_probes": probes, "crawl": crawl, "agents": A, "skipped": ["international"]}


if __name__ == "__main__":
    data = build(int(sys.argv[2]) if len(sys.argv) > 2 else 480)
    with open(sys.argv[1], "w") as fh:
        json.dump(data, fh)
    print("fixture: %d gsc rows, %d ga4 rows, %d agents" % (len(data["gsc"]), len(data["ga4"]), len(data["agents"])))
