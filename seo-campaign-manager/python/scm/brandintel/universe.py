import re

from scm.util import log, safe_div
from scm.past.common import brand_regex, read_csv

# Planning curve used ONLY when the brand's own Search Console data does not cover positions 1-10. Labelled `assumed`.
PLANNING_CTR = {1: 0.28, 2: 0.15, 3: 0.10, 4: 0.07, 5: 0.05, 6: 0.04, 7: 0.03, 8: 0.025, 9: 0.02, 10: 0.018}
MARKETPLACES = {"amazon", "flipkart", "ebay", "walmart", "etsy", "alibaba", "aliexpress", "indiamart", "myntra", "meesho", "snapdeal", "nykaa", "ajio", "jiomart", "bigbasket", "olx", "justdial", "tradeindia", "target", "bestbuy", "noon", "lazada", "shopee"}
PUBLISHERS = {"wikipedia", "youtube", "quora", "reddit", "medium", "linkedin", "facebook", "instagram", "pinterest", "x", "twitter", "timesofindia", "indiatimes", "ndtv", "hindustantimes", "indianexpress", "livemint", "moneycontrol",
              "economictimes", "forbes", "bbc", "nytimes", "theguardian", "healthline", "webmd", "investopedia", "tripadvisor", "trustpilot", "g2", "capterra", "bikedekho", "bikewale", "zigwheels", "cardekho", "carwale", "91mobiles", "gadgets360"}
SEARCH_TYPES = [
    ("brand", None),
    ("comparison", r"\b(vs|versus|compare|comparison|best|top \d+|top|alternative|alternatives|review|reviews|which)\b"),
    ("location", r"\b(near me|nearby|in [a-z]+$|showroom|dealer|dealers|store|stores|centre|center|station)\b"),
    ("price", r"\b(price|prices|cost|emi|loan|cheap|cheapest|under \d|budget|on road|offer|offers|discount|subsidy)\b"),
    ("problem / how-to", r"\b(how|what|why|when|can|does|do|is|are|should|guide|tips|problem|fix|life|time|meaning)\b"),
    ("product", None),
]


def demo_world():
    from scm import demoworld as W
    kws = [k for k in W.keywords()]
    log("Demo brand: category keyword set, volumes and rankings come from the demo world (%d keywords, %d domains) — no provider is called" % (len(kws), len(W.domains())))
    positions = []
    for d, _a, _s in W.domains():
        for k in kws:
            p = W.position(d, k, 2)
            if p is not None:
                positions.append({"domain": d, "keyword": k["keyword"], "position": p})
    names = {d: n for n, d, _a, _s in W.COMPETITORS}
    return {"keywords": [{"keyword": k["keyword"], "volume": k["volume"], "cluster": k["cluster"], "intent": k["intent"], "kw_type": k["kw_type"]} for k in kws], "positions": positions,
            "names": names, "seasonality": [{"month": "%02d" % m, "index": W.seasonality(m)} for m in range(1, 13)], "curve": [{"position": p, "ctr": W.ctr(p)} for p in range(1, 21)],
            "source": "demo"}


def reg_label(domain):
    parts = (domain or "").lower().replace("www.", "").split(".")
    return parts[-3] if len(parts) >= 3 and parts[-2] in ("co", "com", "org", "net", "gov", "ac") else (parts[-2] if len(parts) >= 2 else (parts[0] if parts else ""))


def search_type(kw, brand_rx):
    q = kw.lower()
    if brand_rx is not None and brand_rx.search(q):
        return "brand"
    for name, rx in SEARCH_TYPES:
        if rx and re.search(rx, q):
            return name
    return "product"


def universe(inp):
    import pandas as pd
    brand_domain = (inp.get("brand_domain") or "").lower()
    brand_terms = [t for t in (inp.get("brand_terms") or []) if t]
    brand_rx = brand_regex(brand_terms)
    listed = {str(x.get("domain") or "").lower(): x.get("name") or "" for x in (inp.get("listed") or []) if x.get("domain")}
    names = dict(inp.get("names") or {})
    src = inp.get("source") or "none"            # dataforseo | ahrefs | demo | none
    gaps, notes = [], []

    # ── the brand's own Search Console: CTR curve + floor ──
    paths = inp.get("paths") or {}
    pos = read_csv(paths, "gsc_pos", ["pos", "is_brand", "clicks", "impressions"])
    gq = read_csv(paths, "gsc_queries", ["query", "clicks", "impressions", "months"])
    gm = read_csv(paths, "gsc_months", ["month", "impressions", "clicks"])
    for df, cols in ((pos, ["pos", "is_brand", "clicks", "impressions"]), (gq, ["clicks", "impressions", "months"]), (gm, ["impressions", "clicks"])):
        for c in cols:
            df[c] = pd.to_numeric(df[c], errors="coerce").fillna(0.0)
    own_curve = []
    if len(pos):
        from scm.past.analyze import ctr_curve
        own_curve, _meta = ctr_curve(pos)
    own = {c["position"]: (c["ctr_fit"] if c.get("ctr_fit") is not None else c["ctr"]) for c in own_curve if c.get("ctr") is not None and not c.get("thin")}
    given = {int(c["position"]): float(c["ctr"]) for c in (inp.get("curve") or []) if c.get("ctr") is not None}
    if all(p in own for p in range(1, 11)):
        curve, curve_basis = own, "observed — the brand's own Search Console position → CTR curve"
    elif given:
        curve, curve_basis = given, "demo world CTR curve (demo brand only)"
    else:
        curve, curve_basis = dict(PLANNING_CTR), "assumed — a planning curve, because the brand's own Search Console data does not cover positions 1-10; the competitive agent re-prices share of voice with the brand's own curve"
        if len(pos):
            notes.append("The brand's own CTR curve covers positions %s only, so a planning curve is used for the universe." % (", ".join(str(p) for p in sorted(own)[:6]) or "none"))
    ctr = lambda p: curve.get(int(round(p)), 0.0) if p is not None and 1 <= round(p) <= 20 else 0.0
    top10_capture = sum(curve.get(p, 0.0) for p in range(1, 11))

    gsc_floor = None
    if len(gq):
        nb = gq[~gq["query"].map(lambda q: bool(brand_rx.search(q.lower())) if brand_rx is not None else False)]
        months = max(1.0, float(gq["months"].max() or 1))
        gsc_floor = {"queries": int(len(nb)), "monthly_impressions": round(float(nb["impressions"].sum()) / months), "monthly_clicks": round(float(nb["clicks"].sum()) / months), "months": int(months), "basis": "observed",
                     "note": "The brand's own non-brand Search Console queries: impressions are a floor on demand (the brand only sees searches it appeared for), not search volume."}

    kws = [k for k in (inp.get("keywords") or []) if k.get("keyword")]
    from scm import relevance
    n0 = len(kws)
    kws = [k for k in kws if relevance.on_topic(str(k["keyword"]))]
    if len(kws) < n0:
        log("relevance gate: %d of %d category keywords have no direct link to the brand's category or product lines - left out" % (n0 - len(kws), n0))
        notes.append("%d keyword ideas returned by the keyword tool were left out because they do not relate to the brand's category or product lines." % (n0 - len(kws)))
    seen, clean = set(), []
    for k in kws:
        q = str(k["keyword"]).strip().lower()
        if q and q not in seen and (k.get("volume") or 0) > 0:
            seen.add(q)
            clean.append(dict(k, keyword=q, volume=float(k["volume"])))
    cat = [k for k in clean if not (brand_rx is not None and brand_rx.search(k["keyword"]))]
    brand_kw = [k for k in clean if k not in cat]

    # seasonality: supplied (demo) → keyword monthly volumes → the brand's own impressions by calendar month
    season, season_basis = [], None
    if len(inp.get("seasonality") or []) == 12:
        season, season_basis = [{"month": str(s["month"])[-2:], "index": round(float(s["index"]), 3)} for s in inp["seasonality"]], "demo world" if src == "demo" else "supplied"
    else:
        tot = {}
        for k in cat:
            for m in k.get("monthly") or []:
                try:
                    tot.setdefault(int(m["month"]), []).append(float(m["volume"]))
                except Exception:
                    pass
        if len(tot) == 12:
            avg = sum(sum(v) for v in tot.values()) / 12.0
            if avg > 0:
                season, season_basis = [{"month": "%02d" % m, "index": round(sum(tot[m]) / avg, 3)} for m in range(1, 13)], "estimated — monthly search volumes of the category keyword set (%s)" % src
        if not season and len(gm) >= 12:
            g = gm.assign(cal=gm["month"].str[5:7]).groupby("cal")["impressions"].mean()
            if len(g) == 12 and g.mean() > 0:
                season, season_basis = [{"month": m, "index": round(float(v / g.mean()), 3)} for m, v in g.items()], "observed — the brand's own Search Console impressions by calendar month (the brand's visibility, not category demand)"
    if not season:
        gaps.append("Seasonality: no monthly search-volume history and under 12 months of Search Console data — no seasonal index.")

    if not cat:
        gaps.append("Category keyword set: no keyword-volume source was available (DataForSEO / Ahrefs), so the size of the organic universe, the leaders and the brand's share cannot be computed. Only the brand's own Search Console floor is shown.")
        return {"universe": {"keywords": gsc_floor["queries"] if gsc_floor else 0, "monthly_volume": None, "available_clicks": None, "brand_clicks": gsc_floor["monthly_clicks"] if gsc_floor else None, "brand_share": None, "leader": None,
                             "leader_share": None, "median_share": None, "basis": "observed — Search Console floor only; no third-party volumes" if gsc_floor else "none", "gsc_floor": gsc_floor, "curve_basis": curve_basis},
                "leaders": [], "headroom": {"to_median_clicks": None, "to_leader_clicks": None}, "seasonality": season, "seasonality_basis": season_basis, "search_behaviour": [], "subcategories": [], "brand_demand": None,
                "gaps": gaps, "notes": notes}

    # clusters (given for the demo world; otherwise the shared clustering function)
    if not all(k.get("cluster") for k in cat):
        from scm.cluster import cluster_keywords
        cm = cluster_keywords([k["keyword"] for k in cat], brand_terms=brand_terms or None)
        for k in cat:
            k["cluster"] = cm.get(k["keyword"], "other")
    vol = {k["keyword"]: k["volume"] for k in cat}
    cl_of = {k["keyword"]: k["cluster"] for k in cat}
    total_vol = sum(vol.values())
    available = total_vol * top10_capture

    P = pd.DataFrame([p for p in (inp.get("positions") or []) if p.get("keyword") and p.get("domain") and p.get("position") is not None])
    leaders, brand_clicks, brand_share, by_cluster = [], None, None, []
    if len(P):
        P["keyword"] = P["keyword"].str.lower().str.strip()
        P["domain"] = P["domain"].str.lower().str.replace(r"^www\.", "", regex=True)
        P = P[P["keyword"].isin(vol)].sort_values("position").drop_duplicates(["domain", "keyword"])
        P["volume"] = P["keyword"].map(vol)
        P["cluster"] = P["keyword"].map(cl_of)
        P["clicks"] = [v * ctr(p) for v, p in zip(P["volume"], P["position"])]
        n_cl = max(1, len(set(cl_of.values())))
        dom = P.groupby("domain").agg(clicks=("clicks", "sum"), keywords=("keyword", "nunique"), top3=("position", lambda s: int((s <= 3).sum())), top10=("position", lambda s: int((s <= 10).sum())),
                                      clusters=("cluster", "nunique")).reset_index().sort_values("clicks", ascending=False)
        dom["share"] = dom["clicks"] / available if available else None
        # Only the brand and the competitors named in the brief are ranked. Every other site that holds category
        # clicks (publishers, marketplaces, anyone the brief does not name) is counted in ONE total and never listed
        # or treated as a competitor.
        allowed = set(listed) | {brand_domain}
        others = dom[~dom["domain"].isin(allowed)]
        others_clicks, others_sites = float(others["clicks"].sum()), int(len(others))
        if others_sites:
            notes.append("%d other sites that are not in the brief hold about %.0f%% of the category's available clicks between them. They are not competitors and are not analysed." % (others_sites, 100 * (safe_div(others_clicks, available) or 0)))
        dom = dom[dom["domain"].isin(allowed)]
        P = P[P["domain"].isin(allowed)]
        bc = P.groupby(["cluster", "domain"], as_index=False)["clicks"].sum()
        lead_cl = bc.sort_values("clicks", ascending=False).drop_duplicates("cluster").set_index("cluster")
        cl_avail = {}
        for k_, v in vol.items():
            cl_avail[cl_of[k_]] = cl_avail.get(cl_of[k_], 0.0) + v * top10_capture
        brow = dom[dom["domain"] == brand_domain]
        brand_clicks = float(brow["clicks"].iloc[0]) if len(brow) else 0.0
        brand_share = safe_div(brand_clicks, available)
        for x in dom[dom["domain"] != brand_domain].head(10).itertuples():
            kind = "competitor"         # only sites named in the brief reach this loop
            owned = [c for c in lead_cl.index if lead_cl.at[c, "domain"] == x.domain]
            mine = bc[bc["domain"] == x.domain].sort_values("clicks", ascending=False)
            ww = ["Ranks in the top 3 for %d and the top 10 for %d of the %d category keywords" % (x.top3, x.top10, len(cat))]
            if owned:
                ww.append("Leads %d of %d sub-categories: %s" % (len(owned), n_cl, ", ".join(owned[:4])))
            if len(mine):
                mine = mine.assign(cshare=[safe_div(cl_, cl_avail.get(c_)) or 0.0 for c_, cl_ in zip(mine["cluster"], mine["clicks"])]).sort_values("cshare", ascending=False)
                ww.append("Strongest in “%s” — about %.0f%% of that sub-category's available clicks" % (mine.iloc[0]["cluster"], 100 * mine.iloc[0]["cshare"]))
            if kind != "competitor":
                ww.append("Covers %d of %d sub-categories — breadth of comparison and listing content rather than one product range" % (x.clusters, n_cl))
            leaders.append({"domain": x.domain, "name": listed.get(x.domain) or names.get(x.domain) or x.domain, "kind": kind, "listed": x.domain in listed, "share": round(x.share, 4) if x.share is not None else None,
                            "est_clicks": round(x.clicks), "keywords_ranking": int(x.keywords), "top3": int(x.top3), "top10": int(x.top10), "clusters_led": owned, "what_works": ww, "basis": "estimated"})
        for c in sorted(set(cl_of.values()), key=lambda c: -sum(v for k_, v in vol.items() if cl_of[k_] == c)):
            cv = sum(v for k_, v in vol.items() if cl_of[k_] == c)
            av = cv * top10_capture
            b = bc[(bc["cluster"] == c) & (bc["domain"] == brand_domain)]["clicks"].sum()
            by_cluster.append({"cluster": c, "keywords": sum(1 for k_ in vol if cl_of[k_] == c), "monthly_volume": round(cv), "available_clicks": round(av), "share_of_universe": round(safe_div(cv, total_vol) or 0, 4),
                               "brand_share": round(safe_div(b, av) or 0, 4), "leader": lead_cl.at[c, "domain"] if c in lead_cl.index else None,
                               "leader_share": round(safe_div(lead_cl.at[c, "clicks"], av) or 0, 4) if c in lead_cl.index else None})
        missing = [d for d in listed if d and d not in set(dom["domain"])]
        if missing:
            notes.append("Listed competitors with no ranking in the category keyword set: %s." % ", ".join(missing))
    else:
        gaps.append("Leaders and shares: the keyword source returned volumes but no ranking positions by domain, so who captures the category's clicks — and the brand's share — cannot be computed.")
        for c in sorted(set(cl_of.values()), key=lambda c: -sum(v for k_, v in vol.items() if cl_of[k_] == c)):
            cv = sum(v for k_, v in vol.items() if cl_of[k_] == c)
            by_cluster.append({"cluster": c, "keywords": sum(1 for k_ in vol if cl_of[k_] == c), "monthly_volume": round(cv), "available_clicks": round(cv * top10_capture), "share_of_universe": round(safe_div(cv, total_vol) or 0, 4),
                               "brand_share": None, "leader": None, "leader_share": None})
    shares = sorted([l["share"] for l in leaders if l["share"]], reverse=True)
    med = (shares[len(shares) // 2] if len(shares) % 2 else (shares[len(shares) // 2 - 1] + shares[len(shares) // 2]) / 2.0) if shares else None
    lead = leaders[0] if leaders else None

    # how people search
    st = {}
    for k in clean:
        t = search_type(k["keyword"], brand_rx)
        a = st.setdefault(t, {"type": t, "keywords": 0, "monthly_volume": 0.0, "examples": []})
        a["keywords"] += 1
        a["monthly_volume"] += k["volume"]
        a["examples"].append((k["volume"], k["keyword"]))
    allv = sum(a["monthly_volume"] for a in st.values()) or 1.0
    behaviour = [{"type": a["type"], "keywords": a["keywords"], "monthly_volume": round(a["monthly_volume"]), "share": round(a["monthly_volume"] / allv, 4), "examples": [e for _v, e in sorted(a["examples"], reverse=True)[:3]]}
                 for a in sorted(st.values(), key=lambda a: -a["monthly_volume"])]

    # observed check: the brand's Search Console clicks on the same keyword set
    observed = None
    if len(gq):
        hit = gq[gq["query"].str.lower().isin(vol)]
        months = max(1.0, float(gq["months"].max() or 1))
        observed = {"monthly_clicks": round(float(hit["clicks"].sum()) / months), "keywords_matched": int(len(hit)), "basis": "observed",
                    "note": "Search Console clicks on the same category keywords, monthly average — shown beside the estimate, not blended with it."}
    basis = "estimated"
    to = lambda s: round(max(0.0, (s - (brand_share or 0.0)) * available)) if (s is not None and brand_share is not None) else None
    return {
        "universe": {"keywords": len(cat), "monthly_volume": round(total_vol), "available_clicks": round(available), "brand_clicks": round(brand_clicks) if brand_clicks is not None else None,
                     "brand_share": round(brand_share, 4) if brand_share is not None else None, "leader": lead["domain"] if lead else None, "leader_share": lead["share"] if lead else None,
                     "median_share": round(med, 4) if med is not None else None, "basis": basis, "source": src, "top10_capture": round(top10_capture, 3), "curve_basis": curve_basis, "brand_clicks_observed": observed,
                     "gsc_floor": gsc_floor,
                     "method": "Monthly volume = sum of the category keyword set's search volumes (%s; brand-name keywords excluded). Available clicks = volume × the share of searches that click an organic top-10 result on the CTR curve (%.0f%%) — "
                               "what is left after ads, AI overviews and zero-click results. A domain's clicks = volume × CTR at its position for each keyword; share = its clicks ÷ available clicks." % (src, top10_capture * 100)},
        "leaders": leaders, "headroom": {"to_median_clicks": to(med), "to_leader_clicks": to(lead["share"] if lead else None), "basis": basis,
                                          "note": "Extra clicks a month if the brand matched the median leader's / the top domain's share of today's available clicks. An estimate built on third-party volumes."},
        "seasonality": season, "seasonality_basis": season_basis, "search_behaviour": behaviour, "subcategories": by_cluster[:30],
        "brand_demand": {"keywords": len(brand_kw), "monthly_volume": round(sum(k["volume"] for k in brand_kw)), "basis": basis} if brand_kw else None,
        "top_keywords": [{"keyword": k["keyword"], "volume": round(k["volume"]), "cluster": k["cluster"]} for k in sorted(cat, key=lambda k: -k["volume"])[:25]],
        "gaps": gaps, "notes": notes}
