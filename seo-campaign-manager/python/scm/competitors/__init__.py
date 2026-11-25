"""Competitive intelligence maths (Agent 4): share of voice, ownership, gaps, what worked. pandas only — no network.

Share of voice of a domain = sum over the category keyword universe of (search volume x click-through rate of the
position it holds) / the same sum over every domain measured. Volumes and competitor positions are third-party
estimates, so every figure here is an estimate; the click-through curve is the brand's own when it was measured.
"""
from scm.util import log, safe_div
from scm.kwselect.common import read_csv, make_ctr, is_brand, city_of, assign_clusters, page_type_of, r

OPEN_LEADER_SHARE = 0.35      # a cluster whose leader holds less than this is "open" (nobody leads)
WEAK_GAP = 3                  # the brand is "weak" on a keyword when a competitor ranks this many places higher


def _shares(df, col="clicks"):
    tot = df[col].sum()
    g = df.groupby("domain")[col].sum().sort_values(ascending=False)
    return {d: safe_div(v, tot) for d, v in g.items()}, float(tot)


def sov(inp):
    import pandas as pd
    brand = (inp.get("brand_domain") or "").lower()
    brand_terms = inp.get("brand_terms") or []
    listed = {(c.get("domain") or "").lower(): c.get("name") or c.get("domain") for c in inp.get("competitors") or [] if c.get("domain")}
    names = dict(inp.get("names") or {})
    cities = inp.get("cities") or []
    ctr, ctr_basis, ctr_note = make_ctr(inp.get("ctr_curve"))
    df = read_csv(inp.get("path"))
    # Competitors are exactly the ones named in the brief: rows for any other site never enter the analysis.
    if df is not None and len(df) and "domain" in df.columns:
        df = df[df["domain"].astype(str).str.lower().isin(set(listed) | {brand})]
    empty = {"has_data": False, "competitors": [], "sov": {"universe_keywords": 0, "basis": "estimated", "ctr_basis": ctr_basis, "ctr_note": ctr_note, "overall": [], "by_cluster": [],
             "brand_vs_nonbrand": {"brand": [], "non_brand": []}, "by_location": [], "trend": [], "total_est_clicks": None},
             "keyword_gap": {"missing": [], "weak": [], "unique": []}, "cluster_ownership": [], "what_worked": [], "final_table": [], "keywords_owned": [],
             "charts": {"sov": [], "heatmap": {"rows": [], "cols": [], "data": []}, "overlap": []}, "brand": None, "thresholds": {"open_leader_share": OPEN_LEADER_SHARE, "weak_gap": WEAK_GAP}}
    if df.empty or "domain" not in df:
        return empty
    df["domain"] = df["domain"].astype(str).str.lower()
    df["keyword"] = df["keyword"].astype(str).str.strip().str.lower()
    for c in ("position", "volume", "traffic_est"):
        df[c] = pd.to_numeric(df.get(c), errors="coerce")
    df["url"] = df.get("url", "").fillna("").astype(str)
    df["snap"] = df.get("snap", "").fillna("").astype(str)
    df["cluster"] = df.get("cluster", "").fillna("").astype(str)
    df = df[df["keyword"] != ""]
    from scm import relevance
    df = relevance.filter_frame(df, "keyword", log, "ranked keywords")
    if df.empty:
        empty["note"] = "no ranked keyword of the brand or the named competitors relates to the brand's category or product lines"
        return empty
    # one volume per keyword (the largest reported) so every domain is weighed on the same demand
    vol = df.groupby("keyword")["volume"].max()
    df["volume"] = df["keyword"].map(vol)
    no_vol = int(vol.isna().sum())
    df = df[df["volume"].notna() & (df["volume"] > 0)]
    if df.empty:
        empty["note"] = "no keyword carries a search volume, so a share of voice cannot be weighed"
        return empty
    stored = df[df["cluster"] != ""].drop_duplicates("keyword").set_index("keyword")["cluster"].to_dict()
    cl = assign_clusters(df["keyword"].unique().tolist(), inp.get("seeds"), stored, brand_terms)
    df["cluster"] = df["keyword"].map(cl).fillna("other")
    df["clicks"] = df["volume"] * df["position"].map(ctr)
    df["is_brand_kw"] = df["keyword"].map(lambda k: is_brand(k, brand_terms))
    snaps = sorted(s for s in df["snap"].unique() if s)
    latest = snaps[-1] if snaps else ""
    cur = df[df["snap"] == latest].sort_values("position").drop_duplicates(["domain", "keyword"]) if latest else df.sort_values("position").drop_duplicates(["domain", "keyword"])
    domains = cur.groupby("domain")["clicks"].sum().sort_values(ascending=False).index.tolist()
    if brand and brand not in domains:
        domains.append(brand)
    log("share of voice: %d keywords, %d domains, %d monthly snapshots (%s curve)" % (cur["keyword"].nunique(), len(domains), len(snaps), ctr_basis))

    overall_sh, total = _shares(cur)
    overall = [{"domain": d, "name": names.get(d) or listed.get(d) or d, "sov": r(overall_sh.get(d)), "est_clicks": r(cur.loc[cur["domain"] == d, "clicks"].sum(), 0), "is_brand": d == brand} for d in domains]

    # per cluster
    by_cluster, ownership, heat = [], [], []
    for cluster, g in cur.groupby("cluster"):
        sh, tot = _shares(g)
        if not tot:
            continue
        leader = max(sh, key=lambda d: sh[d] or 0)
        kv = g.drop_duplicates("keyword")["volume"].sum()
        by_cluster.append({"cluster": cluster, "leader": leader, "leader_sov": r(sh[leader]), "keywords": int(g["keyword"].nunique()), "volume": r(kv, 0), "shares": {d: r(sh.get(d, 0.0)) for d in domains}})
        is_open = (sh[leader] or 0) < OPEN_LEADER_SHARE
        ownership.append({"cluster": cluster, "owner": "nobody" if is_open else leader, "leader": leader, "leader_sov": r(sh[leader]), "brand_sov": r(sh.get(brand, 0.0)), "open": bool(is_open), "volume": r(kv, 0), "keywords": int(g["keyword"].nunique())})
        for d in domains:
            heat.append({"row": cluster, "col": names.get(d) or listed.get(d) or d, "value": r((sh.get(d) or 0.0) * 100, 1)})
    by_cluster.sort(key=lambda x: -(x["volume"] or 0))
    ownership.sort(key=lambda x: -(x["volume"] or 0))

    def split(mask):
        sub = cur[mask]
        if sub.empty:
            return []
        sh, _t = _shares(sub)
        return [{"domain": d, "sov": r(sh.get(d, 0.0)), "is_brand": d == brand} for d in domains]
    brand_vs = {"brand": split(cur["is_brand_kw"]), "non_brand": split(~cur["is_brand_kw"]),
                "brand_keywords": int(cur.loc[cur["is_brand_kw"], "keyword"].nunique()), "non_brand_keywords": int(cur.loc[~cur["is_brand_kw"], "keyword"].nunique())}

    # by location: keywords that name a city in the brief (or "near me")
    by_location = []
    cur = cur.assign(city=cur["keyword"].map(lambda k: city_of(k, cities) or ("near me" if "near me" in k else None)))
    for city, g in cur[cur["city"].notna()].groupby("city"):
        sh, tot = _shares(g)
        if tot:
            leader = max(sh, key=lambda d: sh[d] or 0)
            by_location.append({"location": city, "keywords": int(g["keyword"].nunique()), "leader": leader, "brand_sov": r(sh.get(brand, 0.0)), "shares": {d: r(sh.get(d, 0.0)) for d in domains}})

    # trend: one share per monthly snapshot (last 12)
    trend, trend_basis = [], "snapshots"
    for s in snaps[-12:]:
        g = df[df["snap"] == s].sort_values("position").drop_duplicates(["domain", "keyword"])
        sh, tot = _shares(g)
        if tot:
            row = {"month": s}
            row.update({d: r(sh.get(d, 0.0)) for d in domains})
            trend.append(row)
    if len(trend) < 2:
        # fall back to the tools' monthly traffic history: share of estimated organic traffic among the same domains
        hist = inp.get("traffic_history") or {}
        months = sorted(set(str(x.get("month")) for v in hist.values() for x in (v or []) if x.get("month")))[-12:]
        t2 = []
        for m in months:
            vals = {d: next((float(x.get("traffic") or 0) for x in (hist.get(d) or []) if str(x.get("month")) == m), None) for d in domains}
            tot = sum(v for v in vals.values() if v)
            if tot:
                row = {"month": m}
                row.update({d: r(safe_div(v or 0.0, tot)) for d, v in vals.items()})
                t2.append(row)
        if len(t2) >= 2:
            trend, trend_basis = t2, "traffic_history"
        elif len(trend) < 2:
            trend_basis = "none"

    # keywords owned (top 3) and per-domain profile
    owned = cur[cur["position"] <= 3].sort_values(["domain", "volume"], ascending=[True, False])
    keywords_owned = [{"domain": x.domain, "keyword": x.keyword, "position": int(x.position), "url": x.url, "page_type": page_type_of(x.url), "volume": r(x.volume, 0), "cluster": x.cluster}
                      for x in owned.groupby("domain").head(15).itertuples()]
    wide = cur.pivot_table(index="keyword", columns="domain", values="position", aggfunc="min")
    volume = cur.drop_duplicates("keyword").set_index("keyword")["volume"]
    kcluster = cur.drop_duplicates("keyword").set_index("keyword")["cluster"]
    others = [d for d in wide.columns if d != brand]
    bcol = wide[brand] if brand in wide.columns else pd.Series(index=wide.index, dtype=float)

    missing, weak, unique = [], [], []
    if others:
        best = wide[others].min(axis=1)
        best_dom = wide[others].idxmin(axis=1)
        for k in wide.index:
            bp, cp = bcol.get(k), best.get(k)
            row = {"keyword": k, "cluster": kcluster.get(k), "volume": r(volume.get(k), 0)}
            if pd.isna(bp) and pd.notna(cp) and cp <= 20:
                missing.append(dict(row, best_competitor=best_dom.get(k), position=int(cp)))
            elif pd.notna(bp) and pd.notna(cp) and bp - cp >= WEAK_GAP and bp > 3:
                weak.append(dict(row, brand_position=int(bp), best_competitor=best_dom.get(k), position=int(cp), est_clicks_gap=r(volume.get(k) * (ctr(cp) - ctr(bp)), 0)))
            elif pd.notna(bp) and (pd.isna(cp) or cp > 20) and bp <= 20:
                unique.append(dict(row, position=int(bp)))
    elif brand in wide.columns:
        unique = [{"keyword": k, "cluster": kcluster.get(k), "volume": r(volume.get(k), 0), "position": int(p)} for k, p in bcol.dropna().items() if p <= 20]
    missing.sort(key=lambda x: -(x["volume"] or 0)); weak.sort(key=lambda x: -(x.get("est_clicks_gap") or 0)); unique.sort(key=lambda x: -(x["volume"] or 0))

    # what worked: pages whose estimated clicks grew most between the snapshot ~6 months back and the latest
    what_worked, base_snap = [], None
    if len(snaps) >= 2:
        base_snap = snaps[max(0, len(snaps) - 7)]
        a = df[df["snap"] == base_snap].groupby(["domain", "url"])["clicks"].sum()
        b = cur.groupby(["domain", "url"]).agg(clicks=("clicks", "sum"), keywords=("keyword", "nunique"), top=("keyword", "first"), cluster=("cluster", "first"))
        b["before"] = a.reindex(b.index).fillna(0.0).values
        b["gain"] = b["clicks"] - b["before"]
        for (d, u), x in b[(b["gain"] > 0) & (b.index.get_level_values(0) != brand)].sort_values("gain", ascending=False).groupby(level=0).head(3).iterrows():
            if u:
                what_worked.append({"domain": d, "url": u, "page_type": page_type_of(u), "cluster": x["cluster"], "keywords": int(x["keywords"]), "example_keyword": x["top"],
                                    "est_clicks_before": r(x["before"], 0), "est_clicks_now": r(x["clicks"], 0), "gain": r(x["gain"], 0), "from": base_snap, "to": latest, "basis": "estimated"})
        what_worked.sort(key=lambda x: -(x["gain"] or 0))

    competitors, final_table, overlap = [], [], []
    brand_kws = set(bcol.dropna().index)
    cluster_vol = {c["cluster"]: c["volume"] or 0 for c in by_cluster}
    for d in domains:
        mine = cur[cur["domain"] == d]
        csh = {c["cluster"]: c["shares"].get(d) or 0.0 for c in by_cluster}
        owned_clusters = [o["cluster"] for o in ownership if o["owner"] == d]
        top3, top10 = int((mine["position"] <= 3).sum()), int((mine["position"] <= 10).sum())
        strong = sorted([c for c in csh if csh[c] >= 0.2], key=lambda c: -csh[c] * cluster_vol.get(c, 0))[:4]
        strengths = ["%s: %.0f%% share of voice" % (c, csh[c] * 100) for c in strong]
        ptypes = mine[mine["position"] <= 3]["url"].map(page_type_of)
        ptypes = ptypes[ptypes != "other"].value_counts()
        if len(ptypes):
            strengths.append("top-3 rankings come mostly from %s pages (%d of %d)" % (ptypes.index[0], int(ptypes.iloc[0]), top3))
        weak_cl = sorted([c for c in csh if csh[c] < 0.05 and cluster_vol.get(c, 0) > 0], key=lambda c: -cluster_vol.get(c, 0))[:4]
        gaps = ["%s: %.1f%% share of voice on %s monthly searches" % (c, csh[c] * 100, format(int(cluster_vol.get(c, 0)), ",")) for c in weak_cl]
        absent = [k for k in wide.index if (d not in wide.columns or pd.isna(wide.at[k, d]) or wide.at[k, d] > 20)]
        absent.sort(key=lambda k: -(volume.get(k) or 0))
        if absent:
            gaps.append("not in the top 20 for %d of %d universe keywords, e.g. %s" % (len(absent), len(wide.index), ", ".join(absent[:4])))
        have_types = set(mine[mine["position"] <= 10]["url"].map(page_type_of))
        lack = [t for t in ("location", "comparison", "article") if t not in have_types]
        if lack and d != brand:
            gaps.append("no %s page ranks in the top 10" % " / ".join(lack))
        tops = mine.groupby("url").agg(est_clicks=("clicks", "sum"), keywords=("keyword", "nunique")).sort_values("est_clicks", ascending=False).head(5)
        prof = {"name": names.get(d) or listed.get(d) or d, "domain": d, "kind": "brand" if d == brand else ("listed" if d in listed else "discovered"),
                "sov": r(overall_sh.get(d)), "est_traffic": r(mine["clicks"].sum(), 0), "est_traffic_basis": "estimated", "keywords": int(len(mine)), "keywords_top3": top3, "keywords_top10": top10,
                "clusters_owned": owned_clusters, "strengths": strengths, "gaps": gaps,
                "keywords_owned": [k for k in keywords_owned if k["domain"] == d][:10],
                "top_pages": [{"url": u, "page_type": page_type_of(u), "est_clicks": r(x["est_clicks"], 0), "keywords": int(x["keywords"])} for u, x in tops.iterrows() if u]}
        if d == brand:
            brand_profile = prof
        else:
            competitors.append(prof)
            theirs = set(mine["keyword"])
            overlap.append({"domain": d, "name": prof["name"], "shared": len(theirs & brand_kws), "only_competitor": len(theirs - brand_kws), "only_brand": len(brand_kws - theirs)})
        for c in by_cluster:
            sub = mine[mine["cluster"] == c["cluster"]]
            if len(sub) and d != brand:
                final_table.append({"competitor": prof["name"], "domain": d, "cluster": c["cluster"], "keywords_owned": int((sub["position"] <= 3).sum()), "keywords_ranking": int(len(sub)),
                                    "sov": c["shares"].get(d), "est_traffic": r(sub["clicks"].sum(), 0), "strengths": "; ".join(strengths[:2]), "gaps": "; ".join(gaps[:2])})
    final_table.sort(key=lambda x: (-(x["est_traffic"] or 0)))
    return {
        "has_data": True, "competitors": competitors, "brand": locals().get("brand_profile"),
        "sov": {"universe_keywords": int(cur["keyword"].nunique()), "keywords_without_volume": no_vol, "basis": "estimated",
                "among": "the brand and the competitors named in the brief — clicks held by any other site are outside this share", "ctr_basis": ctr_basis, "ctr_note": ctr_note, "total_est_clicks": r(total, 0),
                "snapshot": latest, "overall": overall, "by_cluster": by_cluster, "brand_vs_nonbrand": brand_vs, "by_location": by_location, "trend": trend, "trend_basis": trend_basis},
        "keyword_gap": {"missing": missing[:60], "weak": weak[:60], "unique": unique[:60], "counts": {"missing": len(missing), "weak": len(weak), "unique": len(unique)}},
        "cluster_ownership": ownership, "what_worked": what_worked[:20], "final_table": final_table[:80], "keywords_owned": keywords_owned,
        "charts": {"sov": [{"domain": o["name"], "sov": r((o["sov"] or 0) * 100, 1)} for o in overall],
                   "heatmap": {"rows": [c["cluster"] for c in by_cluster], "cols": [o["name"] for o in overall], "data": heat}, "overlap": overlap},
        "thresholds": {"open_leader_share": OPEN_LEADER_SHARE, "weak_gap": WEAK_GAP},
    }


COMMANDS = {"competitors_sov": sov}
