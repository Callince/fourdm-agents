"""Past organic assessment — every figure of Agent 2, computed from aggregated Search Console and GA4 exports.

Inputs are small CSVs the agent exports with SQL (see src/server/agents/past/data.ts):
  gsc_daily   date, is_brand(1 brand / 0 non-brand / -1 query hidden), clicks, impressions, posw
  gsc_dev     device, clicks, impressions, posw            gsc_country   country, clicks, impressions, posw
  gsc_qp      query, page, clicks, impressions, posw, clicks_r, impressions_r, posw_r, clicks_p, impressions_p, posw_p
              (_r = the latest 90 days of data, _p = the 90 days before them)
  gsc_qm      query, month, clicks, impressions            gsc_pm        page, month, clicks, impressions
  gsc_pos     pos (rounded position), is_brand, clicks, impressions
  ga4_daily   date, device, <GA4 metrics>                  ga4_landing   landing_page, month, <GA4 metrics>
  ga4_city    city, <GA4 metrics>                          ga4_hour      dow, hour, sessions, key_events
  ga4_pages   page_path, views, users, sessions, entrances, engagement_seconds, key_events
  ga4_paths   source, landing_page, step, from_page, to_page, sessions, conversions
  ga4_events  event_name, page_path, is_key_event, count   ga4_ai        engine, sessions, key_events
posw = sum(position x impressions), so an average position is always impression-weighted.
"""
import calendar
import datetime

from scm.util import log, safe_div
from scm.past.common import GA4_METRICS, brand_regex, cluster_queries, ga4_block, intent_of, norm_path, r, rate, read_csv

DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]


def _d(s):
    return datetime.date.fromisoformat(str(s)[:10])


def complete_months(dmin, dmax):
    """Calendar months fully covered by [dmin, dmax] → ['YYYY-MM', …] oldest first."""
    out = []
    y, m = dmin.year, dmin.month
    while (y, m) <= (dmax.year, dmax.month):
        first = datetime.date(y, m, 1)
        last = datetime.date(y, m, calendar.monthrange(y, m)[1])
        if first >= dmin and last <= dmax:
            out.append("%04d-%02d" % (y, m))
        m += 1
        if m > 12:
            y, m = y + 1, 1
    return out


def gsc_block(clicks, imps, posw):
    return {"clicks": r(clicks, 0), "impressions": r(imps, 0), "ctr": rate(clicks, imps), "position": r(safe_div(posw, imps), 1)}


def change(now, prev):
    return r(safe_div((now or 0) - (prev or 0), prev), 4) if prev else None


def ctr_curve(pos):
    """The brand's own position → CTR curve from non-brand query rows. Observed CTR per rounded position 1-20, plus a
    monotone (isotonic) fit that downstream agents use for share of voice."""
    if pos.empty:
        return [], {"basis": "none", "note": "No query-level Search Console rows — the brand's own CTR curve cannot be measured."}
    nb = pos[pos["is_brand"] == 0]
    used = "non-brand queries"
    if nb["impressions"].sum() < 2000:  # too thin without brand queries
        nb, used = pos[pos["is_brand"] >= 0], "all queries (non-brand rows alone are too few)"
    g = nb.groupby("pos", as_index=False)[["clicks", "impressions"]].sum()
    g = g[(g["pos"] >= 1) & (g["pos"] <= 20)].sort_values("pos")
    if g.empty or g["impressions"].sum() <= 0:
        return [], {"basis": "none", "note": "No ranking impressions in positions 1-20."}
    g["ctr"] = g["clicks"] / g["impressions"].where(g["impressions"] > 0)
    fit = None
    ok = g[g["impressions"] > 0]
    if len(ok) >= 3:
        from sklearn.isotonic import IsotonicRegression
        iso = IsotonicRegression(increasing=False, out_of_bounds="clip")
        iso.fit(ok["pos"].values, ok["ctr"].values, sample_weight=ok["impressions"].values)
        fit = dict(zip(ok["pos"].astype(int).tolist(), iso.predict(ok["pos"].values).tolist()))
    rows = [{"position": int(x.pos), "ctr": r(x.ctr, 4), "ctr_fit": r(fit.get(int(x.pos)), 4) if fit else None, "impressions": r(x.impressions, 0), "clicks": r(x.clicks, 0),
             "thin": bool(x.impressions < 200)} for x in g.itertuples()]
    return rows, {"basis": "observed", "source": "gsc", "built_on": used, "impressions": r(g["impressions"].sum(), 0),
                  "note": "Measured on the brand's own Search Console rows; ctr_fit is the same data forced to fall with position (isotonic fit)."}


def curve_fn(curve):
    m = {c["position"]: (c["ctr_fit"] if c.get("ctr_fit") is not None else c["ctr"]) for c in curve if c.get("ctr") is not None}

    def f(pos):
        """The brand's own CTR at a position; None where the brand has no measured impressions at or above it."""
        if not m or pos is None:
            return None
        p = int(round(max(1, min(20, pos))))
        while p not in m and p > 1:
            p -= 1
        return m.get(p)
    f.best = min([c["position"] for c in curve if c.get("ctr") is not None and not c.get("thin")] or [c["position"] for c in curve if c.get("ctr") is not None] or [None], key=lambda v: v if v is not None else 99)
    return f


def site_seeds(qp, brand_rx, max_sections=24):
    """Seeds from the site's own sections: section (first path segments of the page a query mostly lands on) → its top queries."""
    if qp.empty:
        return {}
    top = qp.sort_values("clicks", ascending=False).drop_duplicates("query")
    top = top[top["query"] != ""]
    if brand_rx is not None:
        top = top[~top["query"].map(lambda q: bool(brand_rx.search(q)))]

    def section(p):
        seg = [s for s in p.split("/") if s]
        if not seg:
            return ""
        return " / ".join(s.replace("-", " ").replace("_", " ") for s in seg[:2])[:48]
    top = top.assign(section=top["page"].map(section))
    top = top[top["section"] != ""]
    out = {}
    for sec, g in top.groupby("section"):
        g = g.sort_values("impressions", ascending=False)
        if len(g) >= 3 and g["impressions"].sum() > 0:
            out[sec] = (g["impressions"].sum(), g["query"].head(8).tolist())
    keep = sorted(out.items(), key=lambda kv: -kv[1][0])[:max_sections]
    return {k: v[1] for k, v in keep}


def build_flows(paths, meta, site_cvr):
    """Leaf paths (up to three moves after the landing page) from step-level edges, split into useful / not useful."""
    import pandas as pd
    if paths.empty or paths["sessions"].sum() <= 0:
        return {"source": "none", "useful": [], "not_useful": [], "meaning": ["No page-to-page data is stored for organic sessions, so audience flow cannot be described. Connect GA4 (and its BigQuery export, when the property has one) and run this agent again."],
                "by_landing": [], "note": "No ga4_paths rows."}
    srcs = set(paths["source"].str.lower())
    source = "bigquery" if srcs and all("bigquery" in s for s in srcs) else "reconstructed"
    df = paths.copy()
    for c in ("landing_page", "from_page", "to_page"):
        df[c] = df[c].map(norm_path)
    df["step"] = pd.to_numeric(df["step"], errors="coerce").fillna(1).astype(int)
    df = df.groupby(["landing_page", "step", "from_page", "to_page"], as_index=False)[["sessions", "conversions"]].sum()
    edges = {}
    for x in df.itertuples():
        edges.setdefault((x.landing_page, x.step, x.from_page), []).append((x.to_page, float(x.sessions), float(x.conversions)))
    leaves, by_landing = [], []
    landings = df[df["step"] == 1].groupby("landing_page")["sessions"].sum().sort_values(ascending=False)

    inflow = {}
    for (lp, st, _frm), outs in edges.items():
        for to, s_, _c in outs:
            inflow[(lp, st, to)] = inflow.get((lp, st, to), 0.0) + s_

    def walk(landing, step, page, trail, sess, conv, scale):
        nxt = edges.get((landing, step, page)) or []
        total = sum(s for _t, s, _c in nxt)
        if step > 3 or not nxt:
            if len(trail) > 1:
                leaves.append({"landing": landing, "path": trail, "sessions": sess, "conversions": conv, "kind": "continues", "exit_rate": None, "approx": scale < 0.999})
            return
        if step >= 3:  # the edge only knows the page it starts from: share it between the trails that reach that page
            scale = scale * min(1.0, safe_div(sess, inflow.get((landing, step - 1, page))) or 1.0) if scale >= 0.999 else scale
        for to, s, c in sorted(nxt, key=lambda e: -e[1]):
            if to == page:
                continue  # a reload of the same page is not a move
            s, c = s * scale, c * scale
            if to == "(exit)":
                kind = "converted" if c > 0 else "bounce" if len(trail) == 1 else "dead_end"
                leaves.append({"landing": landing, "path": trail + ["(exit)"], "sessions": s, "conversions": c, "kind": kind, "exit_rate": safe_div(s, total * scale), "approx": scale < 0.999})
            elif to in trail:
                leaves.append({"landing": landing, "path": trail + [to], "sessions": s, "conversions": c, "kind": "loop", "exit_rate": None, "approx": scale < 0.999})
            else:
                walk(landing, step + 1, to, trail + [to], s, c, scale)

    for landing, total in landings.head(40).items():
        if not landing or total <= 0:
            continue
        walk(landing, 1, landing, [landing], total, 0.0, 1.0)
        e1 = sorted(edges.get((landing, 1, landing)) or [], key=lambda e: -e[1])
        exit_s = sum(s for t, s, _c in e1 if t == "(exit)")
        onward = [(t, s, c) for t, s, c in e1 if t != "(exit)"]
        conv = sum(c for _t, _s, c in e1)
        m = meta.get(landing, {})
        by_landing.append({"landing": landing, "cluster": m.get("cluster"), "intent": m.get("intent"), "sessions": r(total, 0), "exit_rate": rate(exit_s, total),
                           "conversions": r(conv, 0), "cvr": rate(conv, total),
                           "next": [{"page": t, "sessions": r(s, 0), "share": rate(s, total), "cvr": rate(c, s)} for t, s, c in onward[:4]]})
    for lf in leaves:
        lf["cvr"] = safe_div(lf["conversions"], lf["sessions"])
    low = (site_cvr or 0) * 0.25
    useful = sorted([l for l in leaves if l["conversions"] > 0 and (l["cvr"] or 0) > low], key=lambda l: (-l["conversions"], -(l["cvr"] or 0)))[:15]
    not_useful = sorted([l for l in leaves if l["conversions"] <= 0 or (l["cvr"] or 0) <= low], key=lambda l: -l["sessions"])[:15]
    fmt = lambda l, extra: dict({"path": [p for p in l["path"] if not (l["kind"] == "converted" and p == "(exit)")], "sessions": r(l["sessions"], 0), "conversions": r(l["conversions"], 0), "cvr": r(l["cvr"], 4), "kind": l["kind"], "approx": bool(l.get("approx")),
                                 "cluster": meta.get(l["landing"], {}).get("cluster")}, **extra)
    meaning = []
    for b in by_landing[:6]:
        pct = lambda v: "%.0f%%" % (v * 100) if v is not None else "an unmeasured share"
        line = "%s (%s; %s intent): %s of %s organic sessions end on the landing page without a second page view" % (
            b["landing"], b["cluster"] or "no query cluster mapped", b["intent"] or "unclassified", pct(b["exit_rate"]), "{:,}".format(int(b["sessions"] or 0)))
        if b["next"]:
            n0 = b["next"][0]
            line += "; the most common next page is %s (%s of sessions)%s." % (n0["page"], pct(n0["share"]), (", and sessions taking that step later reach a key event at %.1f%%" % (n0["cvr"] * 100)) if n0["cvr"] is not None else "")
        else:
            line += "; no onward page is recorded."
        if b["exit_rate"] is not None and b["exit_rate"] >= 0.6 and (b["cvr"] or 0) <= low:
            line += " Reading: most visitors either got the answer on the page or found no obvious next step — the page needs a clear onward link matched to the query's intent."
        elif b["next"] and (b["next"][0]["cvr"] or 0) > (site_cvr or 0):
            line += " Reading: the onward step is what converts — this landing page works as a bridge and the link to %s should be more prominent." % b["next"][0]["page"]
        elif (b["cvr"] or 0) > (site_cvr or 0):
            line += " Reading: the landing page itself carries the conversion; protect its rankings."
        meaning.append(line)
    return {"source": source, "useful": [fmt(l, {}) for l in useful], "not_useful": [fmt(l, {"exit_rate": r(l["exit_rate"], 4)}) for l in not_useful],
            "meaning": meaning, "by_landing": by_landing[:25],
            "note": ("Exact page-to-page paths from the GA4 BigQuery export." if source == "bigquery" else
                     "Reconstructed from landing-page, previous-page and next-page aggregates — an approximation of the real paths, not a session-level record.") +
                    " Paths are assembled from step-level edges: the first two moves are exact for the given landing page; a third move is joined at the page level."}


def analyze(inp):
    import numpy as np
    import pandas as pd
    paths = inp.get("paths") or {}
    brand_terms = [t for t in (inp.get("brand_terms") or []) if t]
    brand_rx = brand_regex(brand_terms)
    depth = inp.get("depth") or "standard"
    gaps, sources_read, evidence, actions = [], [], [], []

    def ev(kind, ref, note):
        eid = "PE-%03d" % (len(evidence) + 1)
        evidence.append({"id": eid, "kind": kind, "ref": ref, "note": note})
        return eid

    def act(**a):
        a["id"] = "P-%03d" % (len(actions) + 1)
        actions.append(a)

    num = lambda df, cols: df.assign(**{c: pd.to_numeric(df[c], errors="coerce").fillna(0.0) for c in cols if c in df.columns})
    G = ["clicks", "impressions", "posw"]
    daily = num(read_csv(paths, "gsc_daily", ["date", "is_brand"] + G), G + ["is_brand"])
    dev = num(read_csv(paths, "gsc_dev", ["device"] + G), G)
    country = num(read_csv(paths, "gsc_country", ["country"] + G), G)
    QP = G + [c + s for s in ("_r", "_p") for c in G]
    qp = num(read_csv(paths, "gsc_qp", ["query", "page"] + QP), QP)
    qm = num(read_csv(paths, "gsc_qm", ["query", "month", "clicks", "impressions"]), ["clicks", "impressions"])
    pm = num(read_csv(paths, "gsc_pm", ["page", "month", "clicks", "impressions"]), ["clicks", "impressions"])
    pos = num(read_csv(paths, "gsc_pos", ["pos", "is_brand", "clicks", "impressions"]), ["pos", "is_brand", "clicks", "impressions"])
    gd = num(read_csv(paths, "ga4_daily", ["date", "device"] + GA4_METRICS), GA4_METRICS)
    gl = num(read_csv(paths, "ga4_landing", ["landing_page", "month"] + GA4_METRICS), GA4_METRICS)
    gc = num(read_csv(paths, "ga4_city", ["city"] + GA4_METRICS), GA4_METRICS)
    gh = num(read_csv(paths, "ga4_hour", ["dow", "hour", "sessions", "key_events"]), ["dow", "hour", "sessions", "key_events"])
    gp = num(read_csv(paths, "ga4_pages", ["page_path", "views", "users", "sessions", "entrances", "engagement_seconds", "key_events"]), ["views", "users", "sessions", "entrances", "engagement_seconds", "key_events"])
    gpaths = num(read_csv(paths, "ga4_paths", ["source", "landing_page", "step", "from_page", "to_page", "sessions", "conversions"]), ["sessions", "conversions"])
    gev = num(read_csv(paths, "ga4_events", ["event_name", "page_path", "is_key_event", "count"]), ["count"])
    gai = num(read_csv(paths, "ga4_ai", ["engine", "sessions", "key_events"]), ["sessions", "key_events"])

    has_gsc = bool(len(daily) and daily["impressions"].sum() > 0)
    has_ga4 = bool(len(gd) and gd["sessions"].sum() > 0)
    out = {"has_data": has_gsc or has_ga4, "sources": {"gsc": has_gsc, "ga4": has_ga4, "paths": "none"}}
    if not has_gsc:
        gaps.append("Search Console is not connected (no stored rows) — clicks, impressions, queries, clusters and the CTR curve are empty.")
    else:
        sources_read.append("gsc")
    if not has_ga4:
        gaps.append("GA4 has no stored Organic Search sessions — sessions, engagement, key events, landing pages and flows are empty.")
    else:
        sources_read.append("ga4")
    if not out["has_data"]:
        out.update({"window": {"from": None, "to": None}, "totals": {}, "monthly": [], "yoy": {"available": False, "reason": "no data"}, "brand_split": {"brand_clicks": None, "non_brand_clicks": None},
                    "clusters": [], "keywords": {"top": [], "low_ctr": [], "striking": [], "gained": [], "lost": []}, "pages": {"top": [], "decayed": [], "zero_click": [], "cannibal": []},
                    "landing": [], "favourites": [], "flows": {"source": "none", "useful": [], "not_useful": [], "meaning": []},
                    "sessions": {"by_device": [], "by_city": [], "by_hour": [], "new_vs_returning": None}, "ctr_curve": [], "anonymised_share": None, "update_overlay": [],
                    "final_table": [], "learnings": [], "continue": [], "drop": [], "actions": [], "evidence": [], "coverage": {"sources": [], "gaps": gaps}})
        return out

    # ───────────── window ─────────────
    dates = [d for d in list(daily["date"]) + list(gd["date"]) if d]
    dmin, dmax = _d(min(dates)), _d(max(dates))
    months_ok = complete_months(dmin, dmax)
    out["window"] = {"from": dmin.isoformat(), "to": dmax.isoformat(), "days": (dmax - dmin).days + 1, "complete_months": len(months_ok),
                     "gsc": {"from": daily["date"].min(), "to": daily["date"].max()} if has_gsc else None, "ga4": {"from": gd["date"].min(), "to": gd["date"].max()} if has_ga4 else None}
    log("Window %s → %s (%d days, %d complete months)" % (dmin, dmax, out["window"]["days"], len(months_ok)))

    # ───────────── totals, monthly, period comparisons ─────────────
    gtot = daily[G].sum() if has_gsc else {"clicks": 0, "impressions": 0, "posw": 0}
    atot = gd[GA4_METRICS].sum().to_dict() if has_ga4 else {}
    ga = ga4_block(atot) if has_ga4 else {}
    totals = dict(gsc_block(gtot["clicks"], gtot["impressions"], gtot["posw"]) if has_gsc else {"clicks": None, "impressions": None, "ctr": None, "position": None})
    totals.update({k: ga.get(k) for k in ("sessions", "engaged_sessions", "engagement_rate", "avg_engagement_s", "key_events", "cvr", "pages_per_session", "leads", "revenue")})
    totals["basis"] = "observed"
    out["totals"] = totals
    site_cvr = ga.get("cvr")

    daily["month"] = daily["date"].str[:7]
    gd["month"] = gd["date"].str[:7]
    mg = daily.groupby("month")[G].sum() if has_gsc else pd.DataFrame(columns=G)
    mb = daily.pivot_table(index="month", columns="is_brand", values="clicks", aggfunc="sum").fillna(0) if has_gsc else pd.DataFrame()
    ma = gd.groupby("month")[GA4_METRICS].sum() if has_ga4 else pd.DataFrame(columns=GA4_METRICS)
    monthly = []
    for m in sorted(set(mg.index) | set(ma.index)):
        row = {"month": m, "partial": m not in months_ok}
        if m in mg.index:
            row.update(gsc_block(mg.at[m, "clicks"], mg.at[m, "impressions"], mg.at[m, "posw"]))
            row["brand_clicks"] = r(mb.at[m, 1], 0) if (m in mb.index and 1 in mb.columns) else 0
            row["non_brand_clicks"] = r(mb.at[m, 0], 0) if (m in mb.index and 0 in mb.columns) else 0
        else:
            row.update({"clicks": None, "impressions": None, "ctr": None, "position": None, "brand_clicks": None, "non_brand_clicks": None})
        if m in ma.index:
            b = ga4_block(ma.loc[m].to_dict())
            row.update({k: b[k] for k in ("sessions", "engaged_sessions", "key_events", "cvr", "leads", "revenue")})
        else:
            row.update({"sessions": None, "engaged_sessions": None, "key_events": None, "cvr": None, "leads": None, "revenue": None})
        monthly.append(row)
    out["monthly"] = monthly
    by_month = {m["month"]: m for m in monthly}

    def sum_months(ms, key):
        vals = [by_month[m][key] for m in ms if m in by_month and by_month[m].get(key) is not None]
        return float(sum(vals)) if vals else None

    KEYS = ["clicks", "impressions", "non_brand_clicks", "brand_clicks", "sessions", "key_events", "leads", "revenue"]
    last3 = months_ok[-3:]
    base = {"months": last3, "basis": "observed", "method": "average of the last %d complete calendar months" % len(last3) if last3 else "no complete month in the stored data"}
    for k in KEYS:
        s = sum_months(last3, k)
        base[k] = r(s / len(last3), 1) if (s is not None and last3) else None
    base["cvr"] = rate(sum_months(last3, "key_events"), sum_months(last3, "sessions")) if last3 else None
    base["ctr"] = rate(sum_months(last3, "clicks"), sum_months(last3, "impressions")) if last3 else None
    out["baseline"] = base

    # year on year: the last (up to) 3 complete months against the same months a year earlier
    yoy = {"available": False, "reason": "Fewer than 13 complete months are stored, so the same months a year earlier are not available."}
    prev_y = ["%04d-%s" % (int(m[:4]) - 1, m[5:]) for m in last3]
    if last3 and all(p in months_ok for p in prev_y):
        yoy = {"available": True, "months": last3, "prev_months": prev_y, "basis": "observed"}
        for k in ("clicks", "impressions", "non_brand_clicks", "sessions", "key_events"):
            a, b = sum_months(last3, k), sum_months(prev_y, k)
            yoy[k] = {"now": r(a, 0), "prev": r(b, 0), "change": change(a, b)}
    out["yoy"] = yoy

    # period on period: latest 90 days against the 90 before
    def span(df, cols, lo, hi):
        if df.empty:
            return {c: None for c in cols}
        dd = df[(df["date"] > lo.isoformat()) & (df["date"] <= hi.isoformat())]
        return {c: float(dd[c].sum()) for c in cols}
    end = dmax
    mid, start = end - datetime.timedelta(days=90), end - datetime.timedelta(days=180)
    pop = {"available": (end - dmin).days >= 179, "now": {"from": (mid + datetime.timedelta(days=1)).isoformat(), "to": end.isoformat()},
           "prev": {"from": (start + datetime.timedelta(days=1)).isoformat(), "to": mid.isoformat()}, "basis": "observed"}
    if pop["available"]:
        gn, gpv = span(daily, G, mid, end), span(daily, G, start, mid)
        an, apv = span(gd, ["sessions", "key_events"], mid, end), span(gd, ["sessions", "key_events"], start, mid)
        for k in ("clicks", "impressions"):
            pop[k] = {"now": r(gn[k], 0), "prev": r(gpv[k], 0), "change": change(gn[k], gpv[k])}
        pop["position"] = {"now": r(safe_div(gn["posw"], gn["impressions"]), 1), "prev": r(safe_div(gpv["posw"], gpv["impressions"]), 1)}
        for k in ("sessions", "key_events"):
            pop[k] = {"now": r(an[k], 0), "prev": r(apv[k], 0), "change": change(an[k], apv[k])}
    else:
        pop["reason"] = "Fewer than 180 days are stored."
    out["pop"] = pop

    # brand / non-brand / hidden
    bsum = daily.groupby("is_brand")["clicks"].sum() if has_gsc else {}
    b1, b0, bh = float(bsum.get(1, 0)), float(bsum.get(0, 0)), float(bsum.get(-1, 0))
    out["brand_split"] = {"brand_clicks": r(b1, 0) if has_gsc else None, "non_brand_clicks": r(b0, 0) if has_gsc else None, "hidden_query_clicks": r(bh, 0) if has_gsc else None,
                          "brand_share": rate(b1, b1 + b0), "brand_terms": brand_terms, "basis": "observed",
                          "note": None if brand_terms else "The brief lists no brand terms, so every query is counted as non-brand."}
    if has_gsc:
        if bh > 0:
            out["anonymised_share"] = rate(bh, b1 + b0 + bh)
            out["anonymised_note"] = "Share of clicks on rows where Search Console withheld the query (stored with an empty query)."
        else:
            out["anonymised_share"] = None
            out["anonymised_note"] = "The stored rows carry no page-level remainder (rows with an empty query), so the share of clicks hidden as anonymised queries cannot be computed from them."
            gaps.append("Anonymised-query share: not computable — the stored Search Console rows have no page-level totals to compare query-level clicks against.")
    else:
        out["anonymised_share"] = None
    out["search"] = {
        "by_device": [dict({"device": x.device or "(not set)", "share": rate(x.clicks, dev["clicks"].sum())}, **gsc_block(x.clicks, x.impressions, x.posw)) for x in dev.sort_values("clicks", ascending=False).itertuples()],
        "by_country": [dict({"country": x.country or "(not set)", "share": rate(x.clicks, country["clicks"].sum())}, **gsc_block(x.clicks, x.impressions, x.posw)) for x in country.sort_values("clicks", ascending=False).head(15).itertuples()],
    }

    # ───────────── CTR curve ─────────────
    curve, curve_meta = ctr_curve(pos)
    out["ctr_curve"], out["ctr_curve_meta"] = curve, curve_meta
    cf = curve_fn(curve)

    # ───────────── queries, clusters ─────────────
    qp["page"] = qp["page"].map(norm_path)
    qp = qp.groupby(["query", "page"], as_index=False)[QP].sum()
    qq = qp[qp["query"] != ""]
    from scm import relevance
    _nq = qq["query"].nunique()
    qq = relevance.filter_frame(qq, "query", log, "Search Console queries")
    off_topic_queries = int(_nq - qq["query"].nunique())
    q = qq.groupby("query", as_index=False)[QP].sum().sort_values("impressions", ascending=False)
    top_page = qq.sort_values("clicks", ascending=False).drop_duplicates("query").set_index("query")["page"].to_dict()
    cap = 6000 if depth == "deep" else 3000
    seeds = inp.get("seeds") or {}
    seed_source = "supplied"
    if not seeds and inp.get("is_demo"):
        from scm import demoworld
        for k in demoworld.keywords():
            if k["kw_type"] != "brand":
                seeds.setdefault(k["cluster"], []).append(k["keyword"])
        seed_source = "the demo world's keyword groups (demo brand only)"
    if not seeds:
        seeds, seed_source = site_seeds(qq, brand_rx), "site sections"
    if len(q) > cap:
        log("Clustering the %d queries with the most impressions (cap for %s depth); the remaining %d stay in 'long tail (not clustered)'" % (cap, depth, len(q) - cap))
    cmap = cluster_queries(q["query"].tolist(), seeds, brand_terms, cap) if len(q) else {}
    q["cluster"] = q["query"].map(cmap).fillna("other")
    q["intent"] = q["query"].map(lambda s: intent_of(s, brand_rx))
    q["ctr"] = q["clicks"] / q["impressions"].where(q["impressions"] > 0)
    q["position"] = q["posw"] / q["impressions"].where(q["impressions"] > 0)
    q["pos_r"] = q["posw_r"] / q["impressions_r"].where(q["impressions_r"] > 0)
    q["pos_p"] = q["posw_p"] / q["impressions_p"].where(q["impressions_p"] > 0)
    q["page"] = q["query"].map(top_page).fillna("")
    qq = qq.assign(cluster=qq["query"].map(cmap).fillna("other"))
    log("%d queries grouped into %d clusters (seeded from %s: %d seeds)" % (len(q), q["cluster"].nunique() if len(q) else 0, seed_source, len(seeds)))

    # page → dominant cluster / intent (by clicks, then impressions)
    pc = qq.groupby(["page", "cluster"], as_index=False)[["clicks", "impressions"]].sum().sort_values(["clicks", "impressions"], ascending=False).drop_duplicates("page")
    page_cluster = pc.set_index("page")["cluster"].to_dict()
    cl_intent = {}
    for c, g in q.groupby("cluster"):
        cl_intent[c] = g.groupby("intent")["impressions"].sum().idxmax()
    page_meta = {p: {"cluster": c, "intent": cl_intent.get(c)} for p, c in page_cluster.items()}

    # GA4 landing pages
    gl["landing_page"] = gl["landing_page"].map(norm_path)
    land = gl.groupby("landing_page", as_index=False)[GA4_METRICS].sum().sort_values("sessions", ascending=False)
    land = land[land["landing_page"] != ""]
    land_by = {x["landing_page"]: x for x in land.to_dict("records")}

    cl_month = {}
    if len(qm):
        qm = relevance.filter_frame(qm, "query")
        qm["cluster"] = qm["query"].map(cmap).fillna("other")
        for (c, m), v in qm.groupby(["cluster", "month"])["clicks"].sum().items():
            cl_month.setdefault(c, {})[m] = r(v, 0)
    clusters = []
    for c, g in q.groupby("cluster"):
        tot = g[QP].sum()
        pages = qq[qq["cluster"] == c].groupby("page")["clicks"].sum().sort_values(ascending=False)
        lp = [p for p in pages.index if page_cluster.get(p) == c and p in land_by]
        ls = {k: sum(float(land_by[p][k]) for p in lp) for k in GA4_METRICS}
        row = dict({"cluster": c, "intent": cl_intent.get(c), "queries": int(len(g))}, **gsc_block(tot["clicks"], tot["impressions"], tot["posw"]))
        row.update({"trend_pct": change(tot["clicks_r"], tot["clicks_p"]), "clicks_90d": r(tot["clicks_r"], 0), "clicks_prev_90d": r(tot["clicks_p"], 0),
                    "position_90d": r(safe_div(tot["posw_r"], tot["impressions_r"]), 1), "position_prev_90d": r(safe_div(tot["posw_p"], tot["impressions_p"]), 1),
                    "share_of_clicks": rate(tot["clicks"], q["clicks"].sum()),
                    "top_queries": g.sort_values("clicks", ascending=False)["query"].head(6).tolist(), "top_pages": pages.head(3).index.tolist(),
                    "sessions": r(ls["sessions"], 0) if lp else None, "key_events": r(ls["key_events"], 0) if lp else None, "cvr": rate(ls["key_events"], ls["sessions"]) if lp else None,
                    "avg_engagement_s": r(safe_div(ls["engagement_seconds"], ls["sessions"]), 1) if lp else None,
                    "monthly": [{"month": m, "clicks": v} for m, v in sorted((cl_month.get(c) or {}).items())]})
        clusters.append(row)
    clusters.sort(key=lambda x: -(x["clicks"] or 0))
    out["clusters"] = clusters[:60]
    out["off_topic_queries"] = off_topic_queries
    out["cluster_method"] = {"function": "scm.cluster.cluster_keywords (TF-IDF + agglomerative)", "seeds": seed_source, "seed_names": list(seeds.keys())[:40], "queries": int(len(q)), "cap": cap,
                             "session_join": "Sessions, key events and conversion rate per cluster are the GA4 organic totals of the landing pages whose Search Console clicks come mostly from that cluster."}
    if has_gsc:
        ev("gsc", "gsc_rows grouped by query (search_type = web)", "%d queries with impressions in the window; clustered into %d clusters" % (len(q), len(clusters)))

    # ───────────── keywords ─────────────
    def krow(x, extra=None):
        d = {"keyword": x["query"], "cluster": x["cluster"], "intent": x["intent"], "page": x["page"], "clicks": r(x["clicks"], 0), "impressions": r(x["impressions"], 0),
             "ctr": r(x["ctr"], 4), "position": r(x["position"], 1)}
        d.update(extra or {})
        return d
    qd = q.to_dict("records")
    kw_top = [krow(x) for x in sorted(qd, key=lambda x: -x["clicks"])[:30]]
    low, strike, gained, lost = [], [], [], []
    # potential is priced at position 3 — or at the best position the brand's own curve has measured, when that is lower
    target_pos = max(3, int(cf.best)) if getattr(cf, "best", None) else None
    imp_floor = max(100.0, float(q["impressions"].quantile(0.6))) if len(q) else 100.0
    for x in qd:
        e = cf(x["position"]) if x["position"] == x["position"] else None
        if x["impressions"] >= imp_floor and x["position"] == x["position"] and x["position"] <= 10.5 and e and x["ctr"] == x["ctr"] and x["ctr"] < 0.6 * e and not (brand_rx and brand_rx.search(x["query"])):
            low.append(krow(x, {"expected_ctr": r(e, 4), "missed_clicks": r(x["impressions"] * (e - x["ctr"]), 0), "basis": "estimated"}))
        pr = x["pos_r"]
        if pr == pr and 3.5 <= pr <= 20.5 and x["impressions_r"] >= max(30.0, imp_floor * 0.15):
            c3 = cf(target_pos) if target_pos else None
            pot = max(0.0, x["impressions_r"] * c3 - x["clicks_r"]) if (c3 and pr > target_pos) else None
            strike.append(krow(x, {"position_90d": r(pr, 1), "impressions_90d": r(x["impressions_r"], 0), "clicks_90d": r(x["clicks_r"], 0),
                                   "potential_clicks_90d": r(pot, 0), "potential_at_position": target_pos if pot is not None else None, "basis": "estimated"}))
        d = x["clicks_r"] - x["clicks_p"]
        mv = {"clicks_90d": r(x["clicks_r"], 0), "clicks_prev_90d": r(x["clicks_p"], 0), "delta": r(d, 0), "position_90d": r(pr, 1), "position_prev_90d": r(x["pos_p"], 1),
              "new": bool(x["impressions_p"] == 0 and x["impressions_r"] > 0), "gone": bool(x["impressions_r"] == 0 and x["impressions_p"] > 0)}
        if d > 0:
            gained.append(krow(x, mv))
        elif d < 0:
            lost.append(krow(x, mv))
    low.sort(key=lambda x: -(x["missed_clicks"] or 0))
    strike.sort(key=lambda x: -(x["potential_clicks_90d"] or 0))
    gained.sort(key=lambda x: -x["delta"])
    lost.sort(key=lambda x: x["delta"])
    out["keywords"] = {"top": kw_top, "low_ctr": low[:25], "striking": strike[:40], "gained": gained[:20], "lost": lost[:20],
                       "counts": {"queries": int(len(q)), "low_ctr": len(low), "striking": len(strike), "gained": len(gained), "lost": len(lost)},
                       "rules": {"low_ctr": "impressions ≥ %d, average position ≤ 10 and CTR under 60%% of the brand's own CTR at that position; brand queries excluded" % imp_floor,
                                 "striking": "average position 4-20 over the latest 90 days", "gained_lost": "clicks in the latest 90 days against the 90 days before",
                                 "potential": ("impressions x the brand's own CTR at position %d, less current clicks — an estimate, not a forecast%s" % (target_pos, "" if target_pos == 3 else " (the brand has no measured non-brand impressions above position %d, so position 3 cannot be priced from its own data)" % target_pos)) if target_pos else "not computed — no CTR curve"},
                       "potential_position": target_pos}

    # ───────────── pages ─────────────
    pg = qp.groupby("page", as_index=False)[QP].sum()
    pg = pg[pg["page"] != ""]
    nq = qq.groupby("page")["query"].nunique().to_dict()
    tq = qq.sort_values("clicks", ascending=False).drop_duplicates("page").set_index("page")["query"].to_dict()

    def prow(x, extra=None):
        d = dict({"page": x["page"], "cluster": page_cluster.get(x["page"]), "queries": int(nq.get(x["page"], 0)), "top_query": tq.get(x["page"])}, **gsc_block(x["clicks"], x["impressions"], x["posw"]))
        d.update(extra or {})
        return d
    pgd = pg.to_dict("records")
    p_top = [prow(x, {"share_of_clicks": rate(x["clicks"], pg["clicks"].sum())}) for x in sorted(pgd, key=lambda x: -x["clicks"])[:25]]
    zero = [prow(x, {"impressions_90d": r(x["impressions_r"], 0)}) for x in sorted(pgd, key=lambda x: -x["impressions_r"]) if x["clicks_r"] == 0 and x["impressions_r"] >= 100][:20]
    decayed = []
    if len(pm) and len(months_ok) >= 6:
        pm["page"] = pm["page"].map(norm_path)
        piv = pm[pm["month"].isin(months_ok)].pivot_table(index="page", columns="month", values="clicks", aggfunc="sum").reindex(columns=months_ok).fillna(0.0)
        site = piv.sum(axis=0)
        roll, sroll = piv.T.rolling(3).sum().T, site.rolling(3).sum()
        recent_col = months_ok[-1]
        earlier = months_ok[2:-3]  # 3-month windows that end before the latest three months begin
        for page in piv.index:
            if not earlier:
                break
            peak_m = roll.loc[page, earlier].idxmax()
            peak, now = float(roll.at[page, peak_m]), float(roll.at[page, recent_col])
            if peak < 30 or now >= peak:
                continue
            site_ratio = safe_div(float(sroll[recent_col]), float(sroll[peak_m]))
            own = now / peak
            rel = safe_div(own, site_ratio) if site_ratio else None
            if own <= 0.7 and (rel is None or rel <= 0.8):
                decayed.append({"page": page, "cluster": page_cluster.get(page), "top_query": tq.get(page), "clicks_last_3m": r(now, 0), "clicks_peak_3m": r(peak, 0), "peak_ended": peak_m,
                                "change": r(own - 1, 4), "site_change_same_windows": r(site_ratio - 1, 4) if site_ratio else None, "lost_clicks_3m": r(peak - now, 0), "basis": "observed"})
        decayed.sort(key=lambda x: -x["lost_clicks_3m"])
    elif has_gsc:
        gaps.append("Decayed pages: needs at least 6 complete months of Search Console history (%d stored)." % len(months_ok))
    cann = []
    multi = qq[qq["impressions_r"] > 0].copy()
    if len(multi):
        multi["q_imp"] = multi.groupby("query")["impressions_r"].transform("sum")
        multi["share"] = multi["impressions_r"] / multi["q_imp"]
        m2 = multi[(multi["share"] >= 0.2) & (multi["impressions_r"] >= 30)]
        cnt = m2.groupby("query")["page"].nunique()
        for qy in cnt[cnt >= 2].index:
            g = m2[m2["query"] == qy].sort_values("impressions_r", ascending=False)
            cann.append({"query": qy, "cluster": cmap.get(qy), "impressions_90d": r(g["impressions_r"].sum(), 0), "clicks_90d": r(g["clicks_r"].sum(), 0),
                         "pages": [{"page": x.page, "impressions": r(x.impressions_r, 0), "clicks": r(x.clicks_r, 0), "position": r(safe_div(x.posw_r, x.impressions_r), 1), "share": r(x.share, 3)} for x in g.itertuples()]})
        cann.sort(key=lambda x: -x["impressions_90d"])
    out["pages"] = {"top": p_top, "decayed": decayed[:20], "zero_click": zero, "cannibal": cann[:20],
                    "counts": {"pages": int(len(pg)), "decayed": len(decayed), "zero_click": len(zero), "cannibal": len(cann)},
                    "rules": {"decayed": "clicks in the last 3 complete months at least 30% below the page's best earlier 3-month run, and at least 20% worse than the whole site moved between the same windows",
                              "zero_click": "≥ 100 impressions and no click in the latest 90 days", "cannibal": "two or more pages each taking ≥ 20% of a query's impressions (≥ 30 each) in the latest 90 days"}}

    # ───────────── landing pages, favourites, sessions ─────────────
    landing = []
    for x in land.head(40).to_dict("records"):
        b = ga4_block(x)
        m = page_meta.get(x["landing_page"], {})
        gs = pg[pg["page"] == x["landing_page"]]
        landing.append(dict({"page": x["landing_page"], "cluster": m.get("cluster"), "intent": m.get("intent"), "share_of_sessions": rate(x["sessions"], land["sessions"].sum()),
                             "gsc_clicks": r(gs["clicks"].sum(), 0) if len(gs) else None}, **b))
    out["landing"] = landing
    if has_ga4:
        ev("ga4", "ga4_rows where channel = 'Organic Search' grouped by landing_page", "%d landing pages, %s sessions" % (len(land), int(land["sessions"].sum())))
    unmapped = [l["page"] for l in landing if not l["cluster"]]
    if unmapped and has_gsc:
        gaps.append("%d of the top %d GA4 landing pages have no Search Console query rows, so no cluster is mapped to them (%s)." % (len(unmapped), len(landing), ", ".join(unmapped[:4])))

    fav = []
    gp["page_path"] = gp["page_path"].map(norm_path)
    gpp = gp.groupby("page_path", as_index=False)[["views", "users", "sessions", "entrances", "engagement_seconds", "key_events"]].sum()
    gpp = gpp[(gpp["page_path"] != "") & (gpp["views"] > 0)]
    if len(gpp):
        gpp["avg"] = gpp["engagement_seconds"] / gpp["views"]
        floor = max(20.0, float(gpp["views"].sum()) * 0.005)
        med = float(np.average(gpp["avg"], weights=gpp["views"]))
        scroll = {}
        if len(gev):
            gev["page_path"] = gev["page_path"].map(norm_path)
            sc = gev[gev["event_name"].str.lower().isin(["scroll", "scroll_depth", "scroll_90"])].groupby("page_path")["count"].sum()
            scroll = sc.to_dict()
        for x in gpp[gpp["views"] >= floor].sort_values("avg", ascending=False).head(12).itertuples():
            vpu = safe_div(x.views, x.users)
            sr = safe_div(scroll.get(x.page_path), x.views) if x.page_path in scroll else None
            why = ["%.0fs engaged per view, %.1fx the site's organic average of %.0fs" % (x.avg, x.avg / med, med) if med else "%.0fs engaged per view" % x.avg]
            if vpu and vpu >= 1.3:
                why.append("%.1f views per user (people come back to it)" % vpu)
            if sr is not None:
                why.append("scroll event on %.0f%% of views" % (min(sr, 1) * 100))
            if x.key_events > 0:
                why.append("%d key events recorded on it" % x.key_events)
            fav.append({"page": x.page_path, "cluster": page_cluster.get(x.page_path), "avg_engagement_s": r(x.avg, 1), "views": r(x.views, 0), "users": r(x.users, 0), "views_per_user": r(vpu, 2),
                        "scroll_rate": r(min(sr, 1), 3) if sr is not None else None, "key_events": r(x.key_events, 0), "vs_site_avg": r(safe_div(x.avg, med), 2), "why": "; ".join(why)})
        if not scroll:
            gaps.append("Scroll depth: no scroll event is stored for organic page views, so favourite spots are ranked on engaged time and repeat views only.")
    elif has_ga4:
        gaps.append("Favourite spots: no page-level GA4 rows (ga4_pages) are stored for Organic Search.")
    out["favourites"] = fav
    out["site_avg_engagement_per_view_s"] = r(med, 1) if len(gpp) else None

    flows = build_flows(gpaths, page_meta, site_cvr)
    out["flows"] = flows
    out["sources"]["paths"] = flows["source"]
    if flows["source"] == "none" and has_ga4:
        gaps.append("Audience flow: no page-to-page rows are stored — useful and not-so-useful flows are empty.")
    elif flows["source"] == "reconstructed":
        gaps.append("Audience flow is reconstructed from aggregates (the GA4 BigQuery export was not reachable) — treat path counts as an approximation.")
    if flows["source"] != "none":
        ev("ga4", "ga4_paths where channel = 'Organic Search' (%s)" % flows["source"], "%d step-level edges read" % len(gpaths))

    by_device = [dict({"device": d or "(not set)", "share": rate(g["sessions"].sum(), gd["sessions"].sum())}, **ga4_block(g[GA4_METRICS].sum().to_dict())) for d, g in gd.groupby("device")] if has_ga4 else []
    by_device.sort(key=lambda x: -(x["sessions"] or 0))
    by_city = [dict({"city": x["city"] or "(not set)", "share": rate(x["sessions"], gc["sessions"].sum())}, **ga4_block(x)) for x in gc.sort_values("sessions", ascending=False).head(15).to_dict("records")]
    by_hour, by_dow, heat = [], [], []
    if len(gh) and gh["sessions"].sum() > 0:
        hh = gh.groupby("hour")[["sessions", "key_events"]].sum()
        by_hour = [{"hour": int(h), "sessions": r(v.sessions, 0), "key_events": r(v.key_events, 0), "cvr": rate(v.key_events, v.sessions)} for h, v in hh.iterrows()]
        heat = [{"day": DOW[int(x.dow) % 7], "hour": int(x.hour), "sessions": r(x.sessions, 0)} for x in gh.groupby(["dow", "hour"], as_index=False)[["sessions"]].sum().itertuples()]
    elif has_ga4:
        gaps.append("Hour-of-day pattern: the stored GA4 rows are daily (hourly rows exist only for the most recent days once live tracking runs).")
    if has_ga4:
        dd = gd.groupby("date")[["sessions", "key_events"]].sum()
        dd["dow"] = [_d(x).weekday() for x in dd.index]
        for k, v in dd.groupby("dow")[["sessions", "key_events"]].sum().iterrows():
            n_days = int((dd["dow"] == k).sum())
            by_dow.append({"day": DOW[int(k)], "sessions": r(v.sessions, 0), "avg_sessions": r(safe_div(v.sessions, n_days), 1), "key_events": r(v.key_events, 0), "cvr": rate(v.key_events, v.sessions)})
    users, new = float(atot.get("users") or 0), float(atot.get("new_users") or 0)
    out["sessions"] = {"by_device": by_device, "by_city": by_city, "by_hour": by_hour, "by_dow": by_dow, "heat": heat,
                       "new_vs_returning": {"new_users": r(new, 0), "returning_users": r(max(users - new, 0), 0), "new_share": rate(new, users), "note": "Users are summed over daily rows, so a person active on several days is counted on each."} if has_ga4 and users > 0 else None,
                       "pages_per_session": ga.get("pages_per_session"),
                       "by_cluster": [{"cluster": c["cluster"], "sessions": c["sessions"], "key_events": c["key_events"], "cvr": c["cvr"], "avg_engagement_s": c["avg_engagement_s"]} for c in clusters if c["sessions"]][:30]}
    out["ai_referrals"] = [{"engine": x.engine, "sessions": r(x.sessions, 0), "key_events": r(x.key_events, 0)} for x in gai.sort_values("sessions", ascending=False).itertuples() if x.sessions > 0]
    ke = gev[gev["is_key_event"].astype(str).str.lower().isin(["true", "t", "1"])] if len(gev) else gev
    out["key_event_names"] = [{"event": k, "count": r(v, 0)} for k, v in ke.groupby("event_name")["count"].sum().sort_values(ascending=False).head(8).items()] if len(ke) else []
    if len(gev):
        low_ev = gev.assign(e=gev["event_name"].str.lower())
        ss = low_ev[low_ev["e"].isin(["view_search_results", "search"])]["count"].sum()
        nf = low_ev[low_ev["page_path"].str.contains("404|not-found", case=False, regex=True)]["count"].sum()
        out["other"] = {"site_search_events": r(ss, 0), "events_on_404_pages": r(nf, 0)}
    else:
        out["other"] = {"site_search_events": None, "events_on_404_pages": None}

    # ───────────── algorithm-update overlay ─────────────
    overlay = []
    ups = inp.get("updates")
    if ups is None:
        gaps.append("Algorithm-update overlay: the algorithm agent has not run and no update log is stored yet.")
    elif has_gsc:
        ds = daily.groupby("date")[["clicks", "impressions"]].sum()
        ds.index = [_d(x) for x in ds.index]
        for u in ups:
            try:
                ud = _d(u.get("date"))
            except Exception:
                continue
            if not (dmin + datetime.timedelta(days=14) <= ud <= dmax - datetime.timedelta(days=14)):
                continue
            before = ds[(ds.index >= ud - datetime.timedelta(days=14)) & (ds.index < ud)]
            after = ds[(ds.index > ud) & (ds.index <= ud + datetime.timedelta(days=14))]
            if len(before) < 10 or len(after) < 10:
                continue
            overlay.append({"date": ud.isoformat(), "engine": u.get("engine") or "", "title": (u.get("title") or "")[:140], "kind": u.get("kind") or "",
                            "clicks_before": r(before["clicks"].mean(), 1), "clicks_after": r(after["clicks"].mean(), 1), "change_pct": change(after["clicks"].mean(), before["clicks"].mean()),
                            "impressions_change_pct": change(after["impressions"].mean(), before["impressions"].mean()),
                            "note": "Average daily clicks in the 14 days after against the 14 days before. A coincidence in time, not proof of cause."})
        overlay.sort(key=lambda x: x["date"], reverse=True)
    out["update_overlay"] = overlay[:30]

    # ───────────── final table ─────────────
    final = []
    for x in sorted(qd, key=lambda x: -x["clicks"])[:200]:
        lp = land_by.get(x["page"])
        b = ga4_block(lp) if lp else {}
        final.append({"cluster": x["cluster"], "keyword": x["query"], "landing_page": x["page"], "clicks": r(x["clicks"], 0), "impressions": r(x["impressions"], 0), "ctr": r(x["ctr"], 4),
                      "position": r(x["position"], 1), "sessions": b.get("sessions"), "avg_engagement_s": b.get("avg_engagement_s"), "key_events": b.get("key_events"), "cvr": b.get("cvr")})
    out["final_table"] = final
    out["final_table_note"] = "Clicks, impressions, CTR and position are the keyword's own (Search Console). Sessions, engagement time, key events and conversion rate are the landing page's organic totals (GA4): GA4 does not report by keyword, so they repeat for keywords sharing a page."

    # ───────────── learnings / continue / drop (code-built; the model may rewrite the reasons) ─────────────
    P = lambda v, d=0: ("%." + str(d) + "f%%") % (v * 100) if v is not None else "—"
    N = lambda v: "{:,}".format(int(round(v))) if v is not None else "—"
    learn, cont, drop = [], [], []
    judged = [c for c in clusters if c["cluster"] not in ("brand", "long tail (not clustered)", "other") and (c["clicks_prev_90d"] or 0) + (c["clicks_90d"] or 0) > 0]
    for c in sorted([c for c in judged if (c["trend_pct"] or 0) >= 0.1], key=lambda c: -(c["clicks_90d"] or 0))[:4]:
        cv = (" and its landing pages convert at %s against a site rate of %s" % (P(c["cvr"], 2), P(site_cvr, 2))) if c["cvr"] is not None and site_cvr else ""
        cont.append("Cluster “%s”: clicks up %s in the latest 90 days (%s → %s), average position %s → %s%s. Keep publishing and linking into %s." % (
            c["cluster"], P(c["trend_pct"]), N(c["clicks_prev_90d"]), N(c["clicks_90d"]), c["position_prev_90d"], c["position_90d"], cv, (c["top_pages"] or ["its pages"])[0]))
    for c in sorted([c for c in judged if c["cvr"] is not None and site_cvr and c["cvr"] >= 1.3 * site_cvr and (c["sessions"] or 0) >= 50 and (c["trend_pct"] or 0) < 0.1], key=lambda c: -(c["key_events"] or 0))[:2]:
        cont.append("Cluster “%s”: converts at %s, %.1fx the site's %s, from %s sessions — it sells, so it deserves more pages and links even though clicks are flat." % (c["cluster"], P(c["cvr"], 2), c["cvr"] / site_cvr, P(site_cvr, 2), N(c["sessions"])))
    for c in sorted([c for c in judged if (c["trend_pct"] or 0) <= -0.15], key=lambda c: (c["clicks_90d"] or 0) - (c["clicks_prev_90d"] or 0))[:4]:
        learn.append("Cluster “%s” lost %s of its clicks in the latest 90 days (%s → %s) as average position moved %s → %s." % (c["cluster"], P(abs(c["trend_pct"])), N(c["clicks_prev_90d"]), N(c["clicks_90d"]), c["position_prev_90d"], c["position_90d"]))
    for d in decayed[:3]:
        drop.append("Stop leaving %s as it is: clicks fell %s from its best three months (%s → %s) while the site as a whole moved %s — refresh it or fold it into a current page." % (
            d["page"], P(abs(d["change"])), N(d["clicks_peak_3m"]), N(d["clicks_last_3m"]), ("%+.0f%%" % (d["site_change_same_windows"] * 100)) if d["site_change_same_windows"] is not None else "—"))
    for z in zero[:2]:
        drop.append("%s drew %s impressions in 90 days and not one click — either retarget it to the query it shows for (“%s”) or remove it from the index." % (z["page"], N(z["impressions_90d"]), z["top_query"] or "—"))
    for c in cann[:2]:
        drop.append("Stop splitting “%s” across %d pages (%s): consolidate onto one." % (c["query"], len(c["pages"]), ", ".join(p["page"] for p in c["pages"][:3])))
    if out["brand_split"]["brand_share"] is not None:
        learn.append("Brand queries bring %s of identified clicks (%s brand, %s non-brand) — %s." % (P(out["brand_split"]["brand_share"]), N(b1), N(b0),
                     "growth has to come from non-brand clusters" if out["brand_split"]["brand_share"] >= 0.4 else "the site already earns most of its clicks beyond its own name"))
    if low:
        learn.append("%d page-one keywords earn under 60%% of the CTR the brand's own curve gives at their position; the largest, “%s” (position %s, CTR %s against %s expected), leaves about %s clicks unclaimed." % (
            len(low), low[0]["keyword"], low[0]["position"], P(low[0]["ctr"], 1), P(low[0]["expected_ctr"], 1), N(low[0]["missed_clicks"])))
    if strike:
        pot_sum = sum(s["potential_clicks_90d"] or 0 for s in strike)
        learn.append("%d keywords sit in positions 4-20 over the latest 90 days%s" % (len(strike), ("; reaching position %d on all of them would add about %s clicks per 90 days at the brand's own CTR (an estimate, upper bound)." % (target_pos, N(pot_sum))) if pot_sum > 0 else "; the click potential cannot be priced because the brand's own CTR curve has no better position measured."))
    if by_device and len(by_device) > 1 and by_device[0]["cvr"] is not None:
        best = max([d for d in by_device if d["cvr"] is not None and (d["sessions"] or 0) >= 100] or by_device[:1], key=lambda d: d["cvr"] or 0)
        worst = min([d for d in by_device if d["cvr"] is not None and (d["sessions"] or 0) >= 100] or by_device[:1], key=lambda d: d["cvr"] or 0)
        if best["device"] != worst["device"]:
            learn.append("%s converts at %s against %s on %s, which carries %s of organic sessions." % (best["device"].capitalize(), P(best["cvr"], 2), P(worst["cvr"], 2), worst["device"], P(worst["share"])))
    if flows["by_landing"]:
        b = max(flows["by_landing"][:8], key=lambda x: (x["exit_rate"] or 0) * (x["sessions"] or 0))
        learn.append("The largest leak is %s: %s of its %s organic sessions end there without a second page." % (b["landing"], P(b["exit_rate"]), N(b["sessions"])))
    if yoy.get("available"):
        learn.append("Year on year (%s to %s against the same months a year earlier): clicks %s, sessions %s." % (last3[0], last3[-1], ("%+.0f%%" % (yoy["clicks"]["change"] * 100)) if yoy["clicks"]["change"] is not None else "—",
                     ("%+.0f%%" % (yoy["sessions"]["change"] * 100)) if yoy["sessions"]["change"] is not None else "—"))
    out["learnings"], out["continue"], out["drop"] = learn, cont, drop

    # ───────────── actions ─────────────
    e_kw = ev("gsc", "gsc_rows grouped by query, latest 90 days vs the 90 before", "keyword tables (top, low CTR, striking distance, gained, lost)") if has_gsc else None
    e_curve = ev("computed", "ctr_curve (gsc_rows grouped by rounded position, non-brand)", curve_meta.get("note", "")) if curve else None
    e_pages = ev("gsc", "gsc_rows grouped by page and month", "page tables (top, decayed, zero-click, cannibalising)") if has_gsc else None
    ids = lambda *x: [i for i in x if i]
    for k in low[:5]:
        act(title="Rewrite the title and meta description of %s for “%s”" % (k["page"] or "the ranking page", k["keyword"]),
            detail="“%s” ranks at position %s with %s impressions but a CTR of %s; the brand's own curve gives %s at that position — about %s clicks are being left on the results page." % (
                k["keyword"], k["position"], N(k["impressions"]), P(k["ctr"], 1), P(k["expected_ctr"], 1), N(k["missed_clicks"])),
            how_to="1. Search “%s” in an incognito window in the target geography and note what the top three titles promise (price, year, number, comparison) and which SERP features sit above the page.\n"
                   "2. Rewrite the <title> to ≤ 60 characters with the query's wording first and one concrete hook the page already supports (a figure, the year, the offer). Keep the brand name last.\n"
                   "3. Rewrite the meta description to 140-155 characters: answer the query in the first clause, then the reason to click, then the action.\n"
                   "4. Make sure the H1 and the first paragraph say the same thing as the new title so Google does not rewrite it.\n"
                   "5. Record the change date; compare CTR for this query over the following 28 days against %s." % (k["keyword"], P(k["ctr"], 1)),
            workstream="content", owner="writer", page=k["page"] or None, cluster=k["cluster"], keywords=[k["keyword"]], effort_hours=1.5,
            impact={"metric": "clicks (per window analysed)", "value": k["missed_clicks"], "low": r((k["missed_clicks"] or 0) * 0.4, 0), "high": k["missed_clicks"], "basis": "estimated"},
            priority=1, journey_stage="consideration", evidence_ids=ids(e_kw, e_curve))
    for k in strike[:6]:
        act(title="Lift “%s” from position %s towards the top 3 on %s" % (k["keyword"], k["position_90d"], k["page"] or "its ranking page"),
            detail="Striking distance: position %s over the latest 90 days, %s impressions and %s clicks. %s" % (
                k["position_90d"], N(k["impressions_90d"]), N(k["clicks_90d"]),
                ("At position %s the brand's own CTR curve implies about %s more clicks per 90 days." % (k["potential_at_position"], N(k["potential_clicks_90d"]))) if k["potential_clicks_90d"] is not None else "The gain cannot be priced from the brand's own CTR curve (no better position measured)."),
            how_to="1. Open %s and compare it with the three pages ranking above it for “%s”: list the sub-topics, questions and proof (data, tables, images, reviews) they cover that this page does not.\n"
                   "2. Add those sections to the page under clear H2s; put the direct answer to the query in the first 100 words.\n"
                   "3. Add 3-5 internal links to this page from the site's strongest related pages, using the query (or a close variant) as the anchor text.\n"
                   "4. Check the page is the only one targeting this query (see the cannibalisation list) and that its title carries the query.\n"
                   "5. Re-check average position after 4 and 8 weeks." % (k["page"] or "the page", k["keyword"]),
            workstream="content", owner="writer", page=k["page"] or None, cluster=k["cluster"], keywords=[k["keyword"]], effort_hours=4,
            impact={"metric": "clicks per 90 days", "value": k["potential_clicks_90d"], "low": r((k["potential_clicks_90d"] or 0) * 0.25, 0), "high": k["potential_clicks_90d"], "basis": "estimated"},
            priority=1 if (k["position_90d"] or 99) <= 10 else 2, journey_stage="consideration", evidence_ids=ids(e_kw, e_curve))
    for d in decayed[:4]:
        act(title="Refresh the decayed page %s" % d["page"],
            detail="Clicks over the last three complete months are %s against %s in its best earlier three months (%s), while the site moved %s between the same windows. About %s clicks per quarter have gone." % (
                N(d["clicks_last_3m"]), N(d["clicks_peak_3m"]), P(d["change"]), ("%+.0f%%" % (d["site_change_same_windows"] * 100)) if d["site_change_same_windows"] is not None else "—", N(d["lost_clicks_3m"])),
            how_to="1. In Search Console open the page's query report and compare the last 3 months with the 3 months ending %s: note which queries lost position.\n"
                   "2. Check every fact, figure, date, price and policy on the page against today's reality and correct what is out of date; state the update date visibly on the page.\n"
                   "3. Add the sections the current top results have that this page lacks; remove sections that no longer apply.\n"
                   "4. Update the title and H1 if they carry an old year or scheme name; keep the URL unchanged.\n"
                   "5. Request re-indexing in Search Console (URL inspection) and link to the refreshed page from two recent related pages." % d["peak_ended"],
            workstream="content", owner="writer", page=d["page"], cluster=d["cluster"], keywords=[d["top_query"]] if d["top_query"] else [], effort_hours=5,
            impact={"metric": "clicks per quarter recovered", "value": d["lost_clicks_3m"], "low": r(d["lost_clicks_3m"] * 0.3, 0), "high": d["lost_clicks_3m"], "basis": "estimated"},
            priority=2, journey_stage="awareness", evidence_ids=ids(e_pages))
    for c in cann[:4]:
        keep = max(c["pages"], key=lambda p: (p["clicks"] or 0, p["impressions"] or 0))
        others = [p["page"] for p in c["pages"] if p["page"] != keep["page"]]
        act(title="Stop %d pages competing for “%s”" % (len(c["pages"]), c["query"]),
            detail="In the latest 90 days “%s” showed %s (%s impressions in total). Splitting the signal holds both below where one page would rank." % (
                c["query"], "; ".join("%s at position %s with %s%% of impressions" % (p["page"], p["position"], int(round((p["share"] or 0) * 100))) for p in c["pages"][:3]), N(c["impressions_90d"])),
            how_to="1. Keep %s as the page for “%s” (it earns the most clicks).\n"
                   "2. On %s: remove the query from the title and H1 and re-angle the page to its own distinct query — or, if it has no distinct purpose, merge its unique content into the kept page and ask the developer for a 301 redirect to it.\n"
                   "3. Point internal links that use this query as anchor text to the kept page only.\n"
                   "4. If both pages must stay, add a clear link from the secondary page to the kept page near the top." % (keep["page"], c["query"], ", ".join(others) or "the other page"),
            workstream="architecture", owner="seo", page=keep["page"], cluster=c["cluster"], keywords=[c["query"]], effort_hours=3,
            impact={"metric": "impressions per 90 days consolidated onto one page", "value": c["impressions_90d"], "basis": "observed"}, priority=2, evidence_ids=ids(e_pages))
    for z in zero[:3]:
        act(title="Fix or retire %s — impressions with no clicks" % z["page"],
            detail="%s impressions in the latest 90 days at average position %s and no click. Its main query is “%s”." % (N(z["impressions_90d"]), z["position"], z["top_query"] or "not identified"),
            how_to="1. Check in Search Console which queries the page shows for and whether the page actually answers them.\n"
                   "2. If it does: rewrite the title and description to match that query and add the missing content so it can rise from position %s.\n"
                   "3. If it does not and no other query suits it: add a noindex tag or 301-redirect it to the closest useful page (developer), and remove it from the XML sitemap." % z["position"],
            workstream="content", owner="seo", page=z["page"], cluster=z["cluster"], keywords=[z["top_query"]] if z["top_query"] else [], effort_hours=2,
            impact={"metric": "impressions per 90 days currently wasted", "value": z["impressions_90d"], "basis": "observed"}, priority=3, evidence_ids=ids(e_pages))
    e_flow = ev("ga4", "ga4_paths step 1 by landing page", "exit share and next pages per landing page (%s)" % flows["source"]) if flows["by_landing"] else None
    leaks = sorted([b for b in flows["by_landing"] if (b["exit_rate"] or 0) >= 0.55 and (b["sessions"] or 0) >= 100 and (b["cvr"] or 0) <= (site_cvr or 0)], key=lambda b: -(b["exit_rate"] or 0) * (b["sessions"] or 0))[:4]
    for b in leaks:
        nxt = b["next"][0]["page"] if b["next"] else None
        act(title="Give organic visitors a next step on %s" % b["landing"],
            detail="%s of %s organic sessions that land here leave without a second page, and the page converts at %s against the site's %s. Intent of its queries: %s." % (
                P(b["exit_rate"]), N(b["sessions"]), P(b["cvr"], 2), P(site_cvr, 2), b["intent"] or "unclassified"),
            how_to="1. Decide the one next step that fits the visitor's intent (%s): for informational pages a link to the matching product or tool page; for commercial pages the enquiry / booking action.\n"
                   "2. Place that step as a visible button or linked sentence within the first screen and again after the main answer%s.\n"
                   "3. Add a short ‘related’ block with 3 links to the pages organic visitors already go to next.\n"
                   "4. Ask the developer to confirm the click on the new element is tracked as a GA4 event so the change can be measured.\n"
                   "5. Compare the page's exit share and conversion rate four weeks after the change." % (b["intent"] or "unclassified", (" — today the most common onward page is %s" % nxt) if nxt else ""),
            workstream="conversion", owner="designer", page=b["landing"], cluster=b["cluster"], keywords=[], effort_hours=4,
            impact={"metric": "organic sessions per window ending on this page", "value": r((b["exit_rate"] or 0) * (b["sessions"] or 0), 0), "basis": "observed"},
            priority=2, journey_stage="decision" if b["intent"] == "transactional" else "consideration", evidence_ids=ids(e_flow))
    if has_ga4 and not (totals.get("key_events") or 0):
        act(title="Mark the enquiry / purchase event as a key event in GA4",
            detail="GA4 recorded %s organic sessions and no key event in the window, so conversion rate cannot be measured for any landing page or cluster." % N(totals.get("sessions")),
            how_to="1. In GA4 open Admin → Data display → Events and find the event fired by the enquiry form, booking, call click or purchase.\n2. Toggle ‘Mark as key event’ for it. If no such event exists, ask the developer to fire one (e.g. generate_lead) on successful form submission.\n3. Wait 48 hours, then run this agent again.",
            workstream="tracking", owner="developer", effort_hours=2, impact=None, priority=1, evidence_ids=[])

    out["actions"], out["evidence"] = actions, evidence
    out["coverage"] = {"sources": sources_read + (["ga4 paths (%s)" % flows["source"]] if flows["source"] != "none" else []), "gaps": gaps}
    return out
