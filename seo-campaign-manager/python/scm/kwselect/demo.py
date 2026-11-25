"""Demo rows for the Keywords slice — everything derives from scm.demoworld (synthetic; only for is_demo campaigns)."""
import datetime
from scm import demoworld as W

GEO = "IN"
SNAPSHOT_DAYS = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330]   # monthly snapshots -> share-of-voice trend
HISTORY_DAYS = 480
FILLER = ["wikipedia.org", "youtube.com", "91wheels.com", "autocarindia.com", "team-bhp.com", "quora.com"]


def features_of(kw):
    """Deterministic SERP features for a demo keyword."""
    name, intent, typ = kw["keyword"], kw["intent"], kw["kw_type"]
    f = []
    q = name.split(" ")[0] in ("how", "what", "which", "is", "why")
    if (intent == "informational" and W.h("f-ai", name) < 0.6) or q or (intent != "navigational" and W.h("f-ai", name) < 0.18):
        f.append("ai_overview")
    if intent == "informational" and W.h("f-fs", name) < 0.4:
        f.append("featured_snippet")
    if typ != "brand" and W.h("f-paa", name) < 0.72:
        f.append("people_also_ask")
    if typ in ("location", "programmatic") or "near me" in name or "showroom" in name or "dealers" in name:
        f.append("local_pack")
    if W.h("f-vid", name) < 0.3:
        f.append("video")
    if W.h("f-img", name) < 0.25:
        f.append("images")
    if intent == "transactional" and W.h("f-shop", name) < 0.3:
        f.append("shopping")
    if kw["cluster"] == "subsidy & policy" and W.h("f-news", name) < 0.6:
        f.append("news")
    if typ == "brand":
        f.append("knowledge_panel")
    return f


PREFIX = {"category": "category/", "product": "price/", "article": "guides/", "service": "help/", "home": ""}


def comp_url(domain, kw):
    """A competitor's ranking URL whose path says what kind of page it is (so page types can be read from it)."""
    ptype = W.CLUSTERS.get(kw["cluster"], (None, "location"))[1]
    if kw["kw_type"] == "programmatic" or "near me" in kw["keyword"] or "showroom" in kw["keyword"]:
        return "https://www.%s/dealers/%s" % (domain, W.slug(kw["keyword"]))
    if kw["cluster"] == "comparisons":
        return "https://www.%s/compare/%s" % (domain, W.slug(kw["keyword"]))
    if domain in ("bikedekho.com", "zigwheels.com") and W.h("cu", domain, kw["keyword"]) < 0.5:
        return "https://www.%s/news/%s" % (domain, W.slug(kw["keyword"]))
    return "https://www.%s/%s%s" % (domain, PREFIX.get(ptype, ""), W.slug(kw["cluster"].split("(")[0].strip()) if W.h("cu", domain, kw["keyword"]) < 0.6 else W.slug(kw["keyword"]))


def build(inp=None):
    inp = inp or {}
    today = datetime.date.fromisoformat(inp["today"]) if inp.get("today") else datetime.date.today()
    kws = W.keywords()
    doms = W.domains()
    kw_metrics, domain_keywords, serp_rows, rank_history = [], [], [], []
    for kw in kws:
        feats = features_of(kw)
        cpc = round(4 + W.h("cpc", kw["keyword"]) * (55 if kw["intent"] in ("transactional", "commercial") else 14), 2)
        trend = []
        for m in range(11, -1, -1):
            d = (today.replace(day=1) - datetime.timedelta(days=30 * m)).replace(day=1)
            trend.append({"month": d.strftime("%Y-%m"), "volume": int(round(kw["volume"] * W.seasonality(d.month)))})
        kw_metrics.append({"keyword": kw["keyword"], "geo": GEO, "volume": kw["volume"], "difficulty": kw["difficulty"], "cpc": cpc, "intent": kw["intent"],
                           "trend": trend, "serp_features": feats, "ai_overview": "ai_overview" in feats, "source": "demo"})
        # what each domain ranks for, as monthly snapshots
        for days in SNAPSHOT_DAYS:
            for dom, _auth, _s in doms:
                pos = W.position(dom, kw, days)
                if pos is None:
                    continue
                brand = dom == W.DOMAIN
                url = ("https://%s%s" % (W.DOMAIN, kw["page"] or "/")) if brand else comp_url(dom, kw)
                domain_keywords.append({"domain": dom, "is_brand": brand, "keyword": kw["keyword"], "position": pos, "url": url, "volume": kw["volume"],
                                        "traffic_est": round(kw["volume"] * W.ctr(pos), 1), "cluster": kw["cluster"], "source": "demo",
                                        "fetched_at": (today - datetime.timedelta(days=days)).isoformat()})
        # today's results page: the brand keeps its exact position, competitors are bumped off a taken rank
        taken, organic = {}, []
        bpos = W.position(W.DOMAIN, kw, 0)
        if bpos is not None and bpos <= 30:
            taken[bpos] = (W.DOMAIN, "https://%s%s" % (W.DOMAIN, kw["page"] or "/"))
        for dom, _a, _s in doms[1:]:
            p = W.position(dom, kw, 0)
            if p is None or p > 30:
                continue
            while p in taken:
                p += 1
            taken[p] = (dom, comp_url(dom, kw))
        i = 0
        for rank in range(1, 11):          # fill the first page with well-known third-party sites
            if rank not in taken:
                dom = FILLER[int(W.h("fill", kw["keyword"], rank) * len(FILLER) + i) % len(FILLER)]
                i += 1
                taken[rank] = (dom, "https://www.%s/%s" % (dom, W.slug(kw["keyword"])))
        for rank in sorted(taken):
            dom, url = taken[rank]
            organic.append((rank, dom, url))
            serp_rows.append({"keyword": kw["keyword"], "geo": GEO, "device": "mobile", "kind": "organic", "rank": rank, "domain": dom, "url": url,
                              "title": "%s - %s" % (kw["keyword"].title(), dom.split(".")[0].title()), "source": "demo"})
        top = organic[:6]
        for f in feats:
            if f == "ai_overview":
                cited = [top[j] for j in range(len(top)) if W.h("aio", kw["keyword"], j) < 0.5][:3] or top[:1]
                if bpos is not None and ((bpos <= 20 and W.h("aio-b", kw["keyword"]) < 0.7) or W.h("aio-b", kw["keyword"]) < 0.15) and not any(c[1] == W.DOMAIN for c in cited):
                    cited.append((bpos, W.DOMAIN, "https://%s%s" % (W.DOMAIN, kw["page"] or "/")))
                for n, (_rk, dom, url) in enumerate(cited):
                    serp_rows.append({"keyword": kw["keyword"], "geo": GEO, "device": "mobile", "kind": "ai_overview", "rank": n + 1, "domain": dom, "url": url, "title": "", "source": "demo"})
            elif f in ("featured_snippet", "knowledge_panel"):
                holder = (1, W.DOMAIN, "https://%s/" % W.DOMAIN) if f == "knowledge_panel" else top[0]
                serp_rows.append({"keyword": kw["keyword"], "geo": GEO, "device": "mobile", "kind": f, "rank": 1, "domain": holder[1], "url": holder[2], "title": "", "source": "demo"})
            elif f == "local_pack":
                pack = [d for d, _a, _s in doms if W.h("lp", d, kw["keyword"]) < 0.5][:3]
                for n, dom in enumerate(pack):
                    serp_rows.append({"keyword": kw["keyword"], "geo": GEO, "device": "mobile", "kind": "local_pack", "rank": n + 1, "domain": dom, "url": "", "title": "", "source": "demo"})
                if not pack:
                    serp_rows.append({"keyword": kw["keyword"], "geo": GEO, "device": "mobile", "kind": "local_pack", "rank": 1, "domain": "", "url": "", "title": "", "source": "demo"})
            elif f == "video":
                serp_rows.append({"keyword": kw["keyword"], "geo": GEO, "device": "mobile", "kind": "video", "rank": 1, "domain": "youtube.com", "url": "", "title": "", "source": "demo"})
            else:
                serp_rows.append({"keyword": kw["keyword"], "geo": GEO, "device": "mobile", "kind": f, "rank": 1, "domain": "", "url": "", "title": "", "source": "demo"})
        # the brand's daily positions (stands in for a rank tracker)
        url = "https://%s%s" % (W.DOMAIN, kw["page"] or "/")
        for days in range(HISTORY_DAYS, -1, -1):
            p = W.position(W.DOMAIN, kw, days)
            if p is not None:
                rank_history.append([kw["keyword"], (today - datetime.timedelta(days=days)).isoformat(), p, url])
    return {"kw_metrics": kw_metrics, "domain_keywords": domain_keywords, "serp_rows": serp_rows, "rank_history": rank_history,
            "today": today.isoformat(), "note": "synthetic rows derived from scm.demoworld"}


def ranks_today(inp=None):
    """Today's demo positions for the brand (the live board's daily refresh on the demo campaign)."""
    today = datetime.date.fromisoformat((inp or {}).get("today")) if (inp or {}).get("today") else datetime.date.today()
    rows = []
    for kw in W.keywords():
        p = W.position(W.DOMAIN, kw, 0)
        if p is not None:
            rows.append([kw["keyword"], today.isoformat(), p, "https://%s%s" % (W.DOMAIN, kw["page"] or "/")])
    return {"rows": rows}


def gsc_rows(inp=None):
    """Search Console-shaped daily rows for the demo brand, straight from the demo world. Used by tests only, while the
    Connect slice's own demo seeder is not there: [date, query, page, clicks, impressions, position]."""
    inp = inp or {}
    today = datetime.date.fromisoformat(inp["today"]) if inp.get("today") else datetime.date.today()
    rows = []
    for kw in W.keywords():
        page = "https://%s%s" % (W.DOMAIN, kw["page"] or "/")
        for days in range(int(inp.get("days") or 480), 2, -1):          # Search Console arrives two to three days late
            p = W.position(W.DOMAIN, kw, days)
            if p is None:
                continue
            d = today - datetime.timedelta(days=days)
            seen = 0.92 if p <= 10 else (0.4 if p <= 20 else (0.1 if p <= 40 else 0.02))
            impr = int(round(kw["volume"] / 30.0 * W.seasonality(d.month) * seen * (0.85 + 0.3 * W.h("gi", kw["keyword"], days))))
            if impr <= 0:
                continue
            rows.append([d.isoformat(), kw["keyword"], page, int(round(impr * W.ctr(p))), impr, float(p)])
    return {"rows": rows}
