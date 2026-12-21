"""The achievement blocks. Each takes a Pack and returns a plain dict with `gaps` and `method`.

Nothing here judges the site: there are no issue lists and no scores. Every block answers what organic search achieved
in the period, against the comparison period and the pre-campaign baseline, and how sure the read is.
"""
import datetime, math, re

from bmm.util import log, safe_div
from .core import (BANDS, NOT_RANKING, PAGE_ONE, TOP3, SOURCE_ORDER, START_LOOKBACK, END_LOOKBACK, MIN_DAYS_SIG, GRAIN_NOTE,
                   band_of, d, delta, fmt_day, fmt_int, iso, ndays, num, sig, totals)

DAY = datetime.timedelta(days=1)
ENGINE_LABEL = {"chatgpt": "ChatGPT", "claude": "Claude", "perplexity": "Perplexity", "gemini": "Gemini", "copilot": "Microsoft Copilot",
                "google_ai_overview": "Google AI Overviews", "google_ai_mode": "Google AI Mode"}
MIN_PAGE_IMPRESSIONS = 20     # a query x page needs this many impressions in the period before "newly on page one" is said
ATTR_DAYS = 28                # days before and after a shipped item
ATTR_MIN_CLICKS = 30          # clicks on the page across both windows before a read is given
HALO_MIN_WEEKS = 20


# ───────────────────────── visibility ─────────────────────────
def _metric_block(now, before, base, keys):
    return {k: {"vs_compare": delta(now.get(k), before.get(k) if before else None), "vs_baseline": delta(now.get(k), base.get(k) if base else None)} for k in keys}


def visibility(pack):
    df, meta = pack.daily()
    now = pack.daily_in(pack.period)
    gaps, expected = [], ndays(pack.period)
    out = {"source": meta["source"], "source_label": meta["label"], "source_note": meta["note"], "split_note": meta["split"], "available": bool(len(now)),
           "days": {"now": int(now["date"].nunique()) if len(now) else 0, "expected": expected}, "gaps": gaps,
           "method": "Sums of daily rows for the period, the comparison period and the pre-campaign baseline (the equal-length window just before the brief's start). "
                     "CTR = clicks ÷ impressions; position is weighted by impressions. Significance: a day-level bootstrap of the relative change in the daily mean "
                     "(1,000 resamples, 95%% interval); a change whose interval includes zero is called not significant. Minimum %d days on each side." % MIN_DAYS_SIG}
    if not len(now):
        gaps.append(pack.coverage_line("Search Console", "gsc"))
        out.update(totals=None, brand=None, non_brand=None, significance={}, series=[], by_device=[], by_country=[], yoy=None, seasonality_note="")
        return out
    if meta["source"] == "query_rows":
        gaps.append(meta["note"])
    if out["days"]["now"] < expected:
        gaps.append("Search Console has data for %d of the %d days in this period, so the totals cover only those days." % (out["days"]["now"], expected))
    bef = pack.daily_in(pack.compare) if pack.compare else None
    base = pack.daily_in(pack.baseline) if pack.baseline else None
    tn, tb, tz = totals(now), totals(bef) if bef is not None and len(bef) else None, totals(base) if base is not None and len(base) else None
    if pack.compare and tb is None:
        gaps.append("No Search Console rows exist for the comparison period (%s – %s), so changes are not shown." % (fmt_day(pack.compare[0]), fmt_day(pack.compare[1])))
    if pack.baseline and tz is None:
        gaps.append("No Search Console rows exist for the pre-campaign baseline (%s – %s)." % (fmt_day(pack.baseline[0]), fmt_day(pack.baseline[1])))
    elif not pack.baseline:
        gaps.append("The brief has no start date, so there is no pre-campaign baseline to compare with.")
    if tb is not None and tb["days"] < ndays(pack.compare):
        gaps.append("The comparison period has data for %d of its %d days; its totals are lower for that reason alone." % (tb["days"], ndays(pack.compare)))

    out["totals"] = _metric_block(tn, tb, tz, ["clicks", "impressions", "ctr", "position"])
    seg = lambda p: {"clicks": p + "_clicks", "impressions": p + "_impressions"}
    for name in ("brand", "non_brand"):
        k = seg(name)
        pick = lambda t: None if t is None else {"clicks": t[k["clicks"]], "impressions": t[k["impressions"]], "ctr": safe_div(t[k["clicks"]], t[k["impressions"]])}
        out[name] = _metric_block(pick(tn), pick(tb), pick(tz), ["clicks", "impressions", "ctr"])
        out[name]["share_of_clicks"] = safe_div(tn[k["clicks"]], tn["clicks"])
    out["reading"] = {"non_brand": "Non-brand growth is the SEO achievement: people who did not search for the brand and still arrived.",
                      "brand": "Brand growth is brand demand: people already looking for the brand. SEO protects it; campaigns and reputation create it."}
    s = {}
    if bef is not None and len(bef):
        for key, col in (("clicks", "clicks"), ("impressions", "impressions"), ("non_brand_clicks", "non_brand_clicks"), ("brand_clicks", "brand_clicks"), ("brand_impressions", "brand_impressions")):
            s[key] = sig(bef[col].tolist(), now[col].tolist())
    out["significance"] = s

    # daily series with the comparison period laid over it, day for day
    by_now = now.set_index("date")
    by_bef = bef.set_index("date") if bef is not None and len(bef) else None
    series = []
    for i in range(expected):
        day = pack.period[0] + DAY * i
        row = {"date": iso(day), "clicks": None, "impressions": None, "position": None, "brand_clicks": None, "non_brand_clicks": None,
               "cmp_clicks": None, "cmp_impressions": None, "cmp_brand_clicks": None, "cmp_non_brand_clicks": None}
        if day in by_now.index:
            r = by_now.loc[day]
            row.update(clicks=float(r["clicks"]), impressions=float(r["impressions"]), position=safe_div(r["posw"], r["impressions"]), brand_clicks=float(r["brand_clicks"]), non_brand_clicks=float(r["non_brand_clicks"]))
        if by_bef is not None and pack.compare:
            cday = pack.compare[0] + DAY * i
            if cday in by_bef.index:
                r = by_bef.loc[cday]
                row.update(cmp_clicks=float(r["clicks"]), cmp_impressions=float(r["impressions"]), cmp_brand_clicks=float(r["brand_clicks"]), cmp_non_brand_clicks=float(r["non_brand_clicks"]))
        series.append(row)
    out["series"] = series

    dims = pack.frame("gsc_dims")
    for dim, key, cap in (("device", "by_device", 6), ("country", "by_country", 10)):
        rows = []
        x = dims[dims["dim"] == dim]
        if len(x):
            n = x[x["w"] == "now"].groupby("key")[["clicks", "impressions", "posw"]].sum()
            b = x[x["w"] == "before"].groupby("key")[["clicks", "impressions", "posw"]].sum()
            for k, r in n.sort_values("clicks", ascending=False).head(cap).iterrows():
                if not k:
                    continue
                pb = b.loc[k] if k in b.index else None
                rows.append({"key": k, "clicks": delta(r["clicks"], pb["clicks"] if pb is not None else None), "impressions": delta(r["impressions"], pb["impressions"] if pb is not None else None),
                             "ctr": safe_div(r["clicks"], r["impressions"]), "position": safe_div(r["posw"], r["impressions"])})
        out[key] = rows
    if out["by_device"] or out["by_country"]:
        out["dims_note"] = "Device and country splits come from query rows, so they undercount against the site totals."
    else:
        out["dims_note"] = ""
        gaps.append("Search Console rows carry no device or country for this period, so those splits are not shown.")

    # seasonality: a year of history lets the same dates last year stand beside the comparison
    out["yoy"], out["seasonality_note"] = None, ""
    if pack.yoy:
        y = pack.daily_in(pack.yoy)
        if len(y) and y["date"].nunique() >= 0.8 * ndays(pack.yoy):
            ty = totals(y)
            out["yoy"] = {"from": iso(pack.yoy[0]), "to": iso(pack.yoy[1]), "clicks": delta(tn["clicks"], ty["clicks"]), "impressions": delta(tn["impressions"], ty["impressions"]),
                          "non_brand_clicks": delta(tn["non_brand_clicks"], ty["non_brand_clicks"]), "brand_clicks": delta(tn["brand_clicks"], ty["brand_clicks"])}
            if pack.compare_mode != "yoy":
                out["seasonality_note"] = "The comparison is with the period just before, so a seasonal rise or fall in demand can be part of the change. The same dates last year are shown alongside."
        elif pack.compare_mode != "yoy" and pack.compare:
            out["seasonality_note"] = "Less than a year of history is stored, so the change cannot be checked against the same dates last year. Seasonal demand may be part of it."
    return out


# ───────────────────────── rankings ─────────────────────────
def _readings(pack):
    """→ {keyword: {source, rows: [(date, position|None, url)] sorted}} choosing one source per keyword."""
    ranks = pack.frame("ranks")
    out = {}
    if not len(ranks):
        return out
    lo = pack.period[0] - DAY * START_LOOKBACK
    for kw, g in ranks.groupby("keyword"):
        by_src = {}
        for src, gs in g.groupby("source"):
            by_src[src] = gs
        live = [s for s in SOURCE_ORDER if s in by_src and ((by_src[s]["date"] >= lo) & (by_src[s]["date"] <= pack.period[1])).any()]
        pick = live[0] if live else next((s for s in SOURCE_ORDER if s in by_src), sorted(by_src)[0])
        gs = by_src[pick].sort_values("date")
        out[kw] = {"source": pick, "rows": [(r.date, num(r.position), r.url or "") for r in gs.itertuples() if r.date is not None]}
    return out


def _at(rows, lo, hi):
    """The last reading dated within [lo, hi] → (date, position, url) or None."""
    hit = None
    for r in rows:
        if r[0] > hi:
            break
        if r[0] >= lo:
            hit = r
    return hit


def ctr_curve(pack):
    """The brand's own position → CTR curve from its non-brand query rows (as the SEO Campaign Manager fits it):
    observed CTR per rounded position 1–20 and a monotone (isotonic) fit, with a Wilson interval per position."""
    from bmm.stats import proportion_ci
    qp = pack.frame("gsc_qp")
    meta = {"basis": "none", "note": "No query-level Search Console rows — the brand's own CTR curve cannot be fitted."}
    if not len(qp):
        return [], meta
    x = qp[qp["w"].isin(["now", "before"]) & (qp["impressions"] > 0)]
    nb = x[x["is_brand"].fillna(0) == 0]
    used = "non-brand queries"
    if nb["impressions"].sum() < 2000:
        nb, used = x, "all queries (non-brand rows alone are too few)"
    if not len(nb):
        return [], meta
    nb = nb.assign(pos=(nb["posw"] / nb["impressions"]).round().clip(lower=1))
    g = nb[nb["pos"] <= 20].groupby("pos", as_index=False)[["clicks", "impressions"]].sum().sort_values("pos")
    if not len(g) or g["impressions"].sum() <= 0:
        return [], {"basis": "none", "note": "No impressions in positions 1–20, so no CTR curve can be fitted."}
    g["ctr"] = g["clicks"] / g["impressions"]
    fit = None
    if len(g) >= 3:
        from sklearn.isotonic import IsotonicRegression
        m = IsotonicRegression(increasing=False, out_of_bounds="clip")
        m.fit(g["pos"].values, g["ctr"].values, sample_weight=g["impressions"].values)
        fit = dict(zip(g["pos"].astype(int).tolist(), m.predict(g["pos"].values).tolist()))
    rows = []
    for r in g.itertuples():
        lo, hi = proportion_ci(min(r.clicks, r.impressions), r.impressions)
        rows.append({"position": int(r.pos), "ctr": float(r.ctr), "ctr_fit": float(fit[int(r.pos)]) if fit else None, "low": lo, "high": hi, "impressions": float(r.impressions), "clicks": float(r.clicks), "thin": bool(r.impressions < 200)})
    return rows, {"basis": "observed", "built_on": used, "impressions": float(g["impressions"].sum()),
                  "note": "Fitted on the brand's own Search Console rows (%s): CTR per rounded position, forced to fall with position (isotonic fit)." % used}


def _curve_fn(curve, key):
    pts = sorted((c["position"], c.get(key) if c.get(key) is not None else c["ctr"]) for c in curve if c.get("ctr") is not None)

    def f(pos):
        if not pts or pos is None:
            return 0.0 if pts else None
        p = max(1.0, float(pos))
        if p > 20.5:
            return 0.0                      # beyond page two the brand's rows show no measurable CTR
        best = min(pts, key=lambda t: abs(t[0] - p))
        return float(best[1] or 0.0)
    return f


def rankings(pack):
    kws = pack.inp.get("keywords") or []
    implicit = bool(pack.inp.get("implicit_keywords"))
    reads = _readings(pack)
    if implicit:
        kws = [{"keyword": k, "cluster": "", "kw_type": "", "volume": None} for k in sorted(reads)]
    gaps = []
    method = ("Each tracked keyword has one reading for the start of the period (its last reading between %d days before the first day and day 7) and one for the end "
              "(its last reading in the final %d days). Tracker positions (DataForSEO, an import) are used where they exist; otherwise the weekly Search Console "
              "average position, which is an average over the searches where the site was shown and not a rank for every searcher. Bands: top 3 = better than 3.5, "
              "page one = better than 10.5. A keyword with no reading is counted as not ranking. Estimated clicks use the brand's own CTR-by-position curve." % (START_LOOKBACK, END_LOOKBACK + 1))
    out = {"tracked": len(kws), "implicit": implicit, "available": bool(kws), "gaps": gaps, "method": method, "start_date": iso(pack.period[0]), "end_date": iso(pack.period[1])}
    empty = {"bands": [], "movers": {"entered_top3": [], "entered_top10": [], "new_rankings": [], "climbers": [], "fell": []}, "counts": {}, "clusters": [], "rows": [], "sources": {}, "page_one": delta(None, None),
             "top3": delta(None, None), "est_clicks": None, "curve": [], "no_reading": 0}
    if not kws:
        gaps.append("No keywords are tracked and Search Console has no query rows for this period. Add keywords, or use Take from Search Console on the Keywords tab.")
        out.update(empty)
        return out
    if implicit:
        gaps.append("No keywords are tracked yet, so this shows the top Search Console queries of the period with their average positions. Use Take from Search Console to track a fixed set.")
    s_lo, s_hi = pack.period[0] - DAY * START_LOOKBACK, min(pack.period[0] + DAY * 6, pack.period[1])
    e_lo, e_hi = max(pack.period[1] - DAY * END_LOOKBACK, pack.period[0]), pack.period[1]
    qp = pack.frame("gsc_qp")
    imps = {}
    if len(qp):
        n = qp[qp["w"] == "now"].groupby(qp["query"].str.lower())[["impressions", "clicks"]].sum()
        imps = {k: (float(r["impressions"]), float(r["clicks"])) for k, r in n.iterrows()}
    rows, sources, no_reading, any_in_period = [], {}, 0, False
    for k in kws:
        kw = k.get("keyword") or ""
        rd = reads.get(kw)
        a = b = None
        src = rd["source"] if rd else ""
        if rd:
            a, b = _at(rd["rows"], s_lo, s_hi), _at(rd["rows"], e_lo, e_hi)
            if b and a and b[0] < a[0]:
                b = a
            any_in_period = any_in_period or any(pack.period[0] <= r[0] <= pack.period[1] for r in rd["rows"])
            sources[src] = sources.get(src, 0) + 1
        if not rd or (a is None and b is None):
            no_reading += 1
        before, after = (a[1] if a else None), (b[1] if b else None)
        im = imps.get(kw.lower(), (None, None))
        rows.append({"keyword": kw, "cluster": k.get("cluster") or "", "kw_type": k.get("kw_type") or "", "source": src, "before": before, "after": after,
                     "before_date": iso(a[0]) if a else None, "after_date": iso(b[0]) if b else None, "change": (before - after) if before is not None and after is not None else None,
                     "url": (b[2] if b else "") or (a[2] if a else ""), "volume": num(k.get("volume")), "impressions": im[0], "clicks": im[1],
                     "band_before": band_of(before), "band_after": band_of(after)})
    if not any_in_period:
        gaps.append("No position reading falls inside this period, so rankings are not shown for it. Run Update rankings, or pick a period that has readings.")
        out.update(empty)
        out["available"] = False
        out["no_reading"] = len(kws)
        return out
    if no_reading:
        gaps.append("%d of %d tracked keywords have no reading at either end of the period; they are counted as not ranking." % (no_reading, len(kws)))
    if sources.get("gsc") and not (sources.get("dataforseo") or sources.get("import") or sources.get("demo")):
        gaps.append("Rank tracking needs a DataForSEO key — until then positions come from Search Console averages.")
    labels = [(k, l) for k, l, _a, _b in BANDS] + [NOT_RANKING]
    out["bands"] = [{"band": k, "label": l, "start": sum(1 for r in rows if r["band_before"] == k), "end": sum(1 for r in rows if r["band_after"] == k)} for k, l in labels]
    in_top = lambda p, cut: p is not None and p < cut
    top = lambda key, n=25: sorted([r for r in rows if key(r)], key=lambda r: (-(r["change"] if r["change"] is not None else 1000), r["after"] if r["after"] is not None else 999, r["keyword"]))[:n]
    movers = {
        "entered_top3": top(lambda r: in_top(r["after"], TOP3) and not in_top(r["before"], TOP3)),
        "entered_top10": top(lambda r: in_top(r["after"], PAGE_ONE) and not in_top(r["before"], PAGE_ONE)),
        "new_rankings": top(lambda r: r["before"] is None and r["after"] is not None),
        "climbers": top(lambda r: r["change"] is not None and r["change"] >= 1),
        "fell": sorted([r for r in rows if (r["change"] is not None and r["change"] <= -1) or (r["before"] is not None and r["after"] is None)],
                       key=lambda r: (r["change"] if r["change"] is not None else -1000, r["keyword"]))[:25],
    }
    out["movers"] = movers
    c = lambda f: sum(1 for r in rows if f(r))
    out["counts"] = {"improved": c(lambda r: r["change"] is not None and r["change"] >= 1), "declined": c(lambda r: r["change"] is not None and r["change"] <= -1),
                     "unchanged": c(lambda r: r["change"] is not None and abs(r["change"]) < 1),
                     "entered_top3": c(lambda r: in_top(r["after"], TOP3) and not in_top(r["before"], TOP3)), "entered_top10": c(lambda r: in_top(r["after"], PAGE_ONE) and not in_top(r["before"], PAGE_ONE)),
                     "new_rankings": c(lambda r: r["before"] is None and r["after"] is not None), "lost_ranking": c(lambda r: r["before"] is not None and r["after"] is None),
                     "left_top10": c(lambda r: in_top(r["before"], PAGE_ONE) and not in_top(r["after"], PAGE_ONE)), "left_top3": c(lambda r: in_top(r["before"], TOP3) and not in_top(r["after"], TOP3))}
    out["page_one"] = delta(c(lambda r: in_top(r["after"], PAGE_ONE)), c(lambda r: in_top(r["before"], PAGE_ONE)))
    out["top3"] = delta(c(lambda r: in_top(r["after"], TOP3)), c(lambda r: in_top(r["before"], TOP3)))
    out["sources"], out["no_reading"] = sources, no_reading

    clusters = {}
    for r in rows:
        if r["cluster"]:
            clusters.setdefault(r["cluster"], []).append(r)
    cl = []
    for name, rs in clusters.items():
        both = [r for r in rs if r["before"] is not None and r["after"] is not None]
        t10s, t10e = sum(1 for r in rs if in_top(r["before"], PAGE_ONE)), sum(1 for r in rs if in_top(r["after"], PAGE_ONE))
        cl.append({"cluster": name, "keywords": len(rs), "top10_start": t10s, "top10_end": t10e, "top3_start": sum(1 for r in rs if in_top(r["before"], TOP3)), "top3_end": sum(1 for r in rs if in_top(r["after"], TOP3)),
                   "avg_start": safe_div(sum(r["before"] for r in both), len(both)), "avg_end": safe_div(sum(r["after"] for r in both), len(both)),
                   "won": bool(len(rs) >= 2 and t10e > len(rs) / 2.0 and t10s <= len(rs) / 2.0)})
    out["clusters"] = sorted(cl, key=lambda x: (-(x["top10_end"] - x["top10_start"]), x["cluster"]))
    out["clusters_note"] = "A cluster counts as won when more than half of its keywords are on page one at the end and that was not so at the start."

    # estimated clicks from the position changes, on the brand's own curve
    curve, cmeta = ctr_curve(pack)
    out["curve"], out["curve_note"] = curve, cmeta.get("note", "")
    est = None
    if curve:
        f, flo, fhi = _curve_fn(curve, "ctr_fit"), _curve_fn(curve, "low"), _curve_fn(curve, "high")
        v = lo = hi = 0.0
        used = 0
        for r in rows:
            if not r["impressions"] or r["after"] is None or (r["before"] is None and r["after"] is None) or r["before"] == r["after"]:
                continue
            used += 1
            b4 = r["before"] if r["before"] is not None else 101.0
            x = r["impressions"] * (f(r["after"]) - f(b4))
            v += x
            lo += r["impressions"] * (flo(r["after"]) - fhi(b4))
            hi += r["impressions"] * (fhi(r["after"]) - flo(b4))
            r["est_clicks"] = x
        if used:
            est = {"value": v, "low": min(lo, v), "high": max(hi, v), "basis": "estimated", "keywords": used,
                   "note": "Estimated: each keyword's Search Console impressions in the period × the difference in the brand's own CTR between its start and end positions. "
                           "The range comes from the 95%% interval of the CTR at each position. %d of %d keywords moved and have impressions." % (used, len(rows))}
    if est is None:
        gaps.append("Clicks from position changes are not estimated: " + (cmeta.get("note") if not curve else "no tracked keyword both moved and has Search Console impressions in the period."))
    out["est_clicks"] = est
    out["rows"] = sorted(rows, key=lambda r: (r["after"] if r["after"] is not None else 999, r["keyword"]))[:600]
    return out


# ───────────────────────── pages ─────────────────────────
def pages(pack):
    pg, first, qp = pack.frame("pages"), pack.frame("page_first"), pack.frame("gsc_qp")
    gaps = []
    src = pack.inp.get("pages_source") or "query_rows"
    out = {"source": src, "gaps": gaps, "gainers": [], "new_pages": [], "newly_page_one": [], "pages_with_clicks": delta(None, None), "available": False,
           "method": "Pages are compared on Search Console clicks and impressions in the period and the comparison period (%s). A new page is one whose first stored click falls in the period, "
                     "with at least %d days of stored history before it. A page is newly on page one for a query when its average position for that query is better than 10.5 in the period, "
                     "was not in the comparison period, and it had at least %d impressions." % ("page totals" if src == "page_totals" else "query rows — undercounts rare queries", ATTR_DAYS, MIN_PAGE_IMPRESSIONS)}
    now = pg[pg["w"] == "now"].groupby("page")[["clicks", "impressions", "posw"]].sum() if len(pg) else None
    if now is None or not len(now):
        gaps.append("No page-level Search Console rows exist for this period.")
        return out
    out["available"] = True
    ref_w = "before" if pack.compare else ("base" if pack.baseline else None)
    ref = pg[pg["w"] == ref_w].groupby("page")[["clicks", "impressions", "posw"]].sum() if ref_w else None
    has_ref = ref is not None and len(ref) > 0
    out["reference"] = ("comparison period" if ref_w == "before" else "pre-campaign baseline") if has_ref else None
    if not has_ref:
        gaps.append("There is no earlier period with page rows to compare with, so pages are listed by clicks, without gains.")
    rows = []
    for page, r in now.iterrows():
        b = ref.loc[page] if has_ref and page in ref.index else None
        bc, bi = (float(b["clicks"]) if b is not None else (0.0 if has_ref else None)), (float(b["impressions"]) if b is not None else (0.0 if has_ref else None))
        rows.append({"page": page, "clicks": delta(r["clicks"], bc), "impressions": delta(r["impressions"], bi), "gain": float(r["clicks"]) - bc if bc is not None else None,
                     "impressions_gain": float(r["impressions"]) - bi if bi is not None else None,
                     "position": delta(safe_div(r["posw"], r["impressions"]), safe_div(b["posw"], b["impressions"]) if b is not None else None)})
    key = (lambda x: -(x["gain"] or 0)) if has_ref else (lambda x: -(x["clicks"]["now"] or 0))
    out["gainers"] = [x for x in sorted(rows, key=key) if (not has_ref) or (x["gain"] or 0) > 0][:20]
    out["by_impressions"] = [x for x in sorted(rows, key=lambda x: -(x["impressions_gain"] or 0)) if (x["impressions_gain"] or 0) > 0][:10] if has_ref else []
    out["pages_with_clicks"] = delta(int((now["clicks"] > 0).sum()), int((ref["clicks"] > 0).sum()) if has_ref else None)

    hist_from = d((pack.inp.get("coverage") or {}).get("gsc_from"))
    if len(first):
        for r in first.itertuples():
            fc = r.first_click
            if fc is None or not (pack.period[0] <= fc <= pack.period[1]):
                continue
            if hist_from is None or (fc - hist_from).days < ATTR_DAYS:
                continue
            if r.page in now.index and now.loc[r.page]["clicks"] > 0:
                n = now.loc[r.page]
                out["new_pages"].append({"page": r.page, "first_click": iso(fc), "clicks": float(n["clicks"]), "impressions": float(n["impressions"])})
        out["new_pages"] = sorted(out["new_pages"], key=lambda x: -x["clicks"])[:20]
    if hist_from is None or (pack.period[0] - hist_from).days < ATTR_DAYS:
        gaps.append("Stored Search Console history starts too close to this period to tell a new page from an old one, so new pages are not listed.")

    if len(qp) and has_ref:
        n = qp[(qp["w"] == "now") & (qp["impressions"] >= MIN_PAGE_IMPRESSIONS)]
        n = n.assign(pos=n["posw"] / n["impressions"])
        n = n[n["pos"] < PAGE_ONE]
        b = qp[(qp["w"] == ref_w) & (qp["impressions"] > 0)]
        bpos = {(r.query, r.page): r.posw / r.impressions for r in b.itertuples()}
        hits = []
        for r in n.itertuples():
            pb = bpos.get((r.query, r.page))
            if pb is None or pb >= PAGE_ONE:
                hits.append({"page": r.page, "query": r.query, "position_before": pb, "position_now": float(r.pos), "impressions": float(r.impressions), "clicks": float(r.clicks), "is_brand": bool(r.is_brand)})
        out["newly_page_one"] = sorted(hits, key=lambda x: (-x["clicks"], -x["impressions"]))[:25]
        out["newly_page_one_total"] = len(hits)
    else:
        out["newly_page_one_total"] = None
    return out


# ───────────────────────── traffic and equivalent media value ─────────────────────────
def _tokens(s):
    return set(t for t in re.split(r"[^a-z0-9]+", (s or "").lower()) if len(t) > 1)


def media_value(pack):
    """Non-brand organic clicks × the CPC the brand pays for the same or nearest query in its own Google Ads.
    Order of match: the exact search term → the exact keyword → the nearest paid term (word overlap of 0.5 or more) →
    the average CPC of the keyword's cluster → the brand's average non-brand CPC → the keyword tool's CPC."""
    qp, paid = pack.frame("gsc_qp"), pack.frame("paid_terms")
    kws = pack.inp.get("keywords") or []
    cur = pack.inp.get("ads_currency") or pack.currency
    none = {"value": None, "low": None, "high": None, "basis": "estimated", "currency": cur, "before": None, "change": None, "coverage": None, "top": [], "avg_cpc": None}
    tn = totals(pack.daily_in(pack.period))
    nb_total = tn["non_brand_clicks"]
    if not nb_total:
        return dict(none, note="There are no non-brand organic clicks in this period to value.", gap="Equivalent media value is not available: no non-brand organic clicks in this period.")
    paid = paid[(paid["clicks"] > 0) & (paid["spend"] > 0)] if len(paid) else paid
    tool = {(k.get("keyword") or "").lower(): num(k.get("cpc")) for k in kws if num(k.get("cpc"))}
    cluster_of = {(k.get("keyword") or "").lower(): (k.get("cluster") or "") for k in kws}
    if not len(paid) and not tool:
        return dict(none, note="No CPC source exists for this brand.",
                    gap="Equivalent media value is not available: the brand has no Google Ads search terms or keywords stored, and no tracked keyword carries a CPC. Connect Google Ads, or import keywords with a CPC.")
    terms = {}
    for r in paid.sort_values("kind", ascending=False).itertuples():      # search_term rows win over keyword rows
        cpc = r.spend / r.clicks
        lo, hi = num(r.cpc_min), num(r.cpc_max)
        terms[r.term.lower().strip()] = {"cpc": cpc, "low": min(lo if lo is not None else cpc, cpc), "high": max(hi if hi is not None else cpc, cpc), "kind": r.kind, "is_brand": bool(r.is_brand), "clicks": float(r.clicks), "spend": float(r.spend)}
    nb_terms = {t: v for t, v in terms.items() if not v["is_brand"]} or terms
    avg = lo_avg = hi_avg = None
    if nb_terms:
        import numpy as np
        avg = sum(v["spend"] for v in nb_terms.values()) / sum(v["clicks"] for v in nb_terms.values())
        cp = np.array([v["cpc"] for v in nb_terms.values()])
        lo_avg, hi_avg = min(float(np.quantile(cp, 0.25)), avg), max(float(np.quantile(cp, 0.75)), avg)
    index = {}
    for t in nb_terms:
        for tok in _tokens(t):
            index.setdefault(tok, []).append(t)
    cluster_cpc = {}
    for kw, cl in cluster_of.items():
        if cl and kw in terms:
            c = cluster_cpc.setdefault(cl, [0.0, 0.0, [], []])
            c[0] += terms[kw]["spend"]; c[1] += terms[kw]["clicks"]; c[2].append(terms[kw]["low"]); c[3].append(terms[kw]["high"])

    def price(q):
        k = q.lower().strip()
        if k in terms:
            t = terms[k]
            return t["cpc"], t["low"], t["high"], "exact", k
        toks = _tokens(k)
        best, score = None, 0.0
        for cand in set(c for tok in toks for c in index.get(tok, [])):
            ct = _tokens(cand)
            j = len(toks & ct) / float(len(toks | ct))
            if j > score or (j == score and best is not None and cand < best):
                best, score = cand, j
        if best is not None and score >= 0.5:
            t = terms[best]
            return t["cpc"], t["low"], t["high"], "nearest", best
        cl = cluster_of.get(k)
        if cl and cl in cluster_cpc and cluster_cpc[cl][1] > 0:
            c = cluster_cpc[cl]
            v = c[0] / c[1]
            return v, min(min(c[2]), v), max(max(c[3]), v), "cluster", cl
        if avg is not None:
            return avg, lo_avg, hi_avg, "average", ""
        if k in tool:
            return tool[k], tool[k] * 0.75, tool[k] * 1.25, "tool", ""
        return None, None, None, "none", ""

    def value_for(w):
        x = qp[(qp["w"] == w) & (qp["is_brand"].fillna(0) == 0) & (qp["clicks"] > 0)] if len(qp) else qp
        per_q = x.groupby("query")["clicks"].sum().sort_values(ascending=False) if len(x) else {}
        v = lo = hi = 0.0
        cov = {"exact": 0.0, "nearest": 0.0, "cluster": 0.0, "average": 0.0, "tool": 0.0, "none": 0.0}
        top = []
        listed = 0.0
        for q, clicks in (per_q.items() if len(x) else []):
            clicks = float(clicks)
            listed += clicks
            cpc, l, h, how, hit = price(q)
            cov[how] += clicks
            if cpc is None:
                continue
            v += clicks * cpc; lo += clicks * l; hi += clicks * h
            if len(top) < 15:
                top.append({"query": q, "clicks": clicks, "cpc": cpc, "value": clicks * cpc, "match": how, "matched_term": hit})
        return v, lo, hi, cov, top, listed

    v, lo, hi, cov, top, listed = value_for("now")
    # clicks the query rows do not list (Google hides rare queries) are valued at the average CPC
    hidden = max(0.0, nb_total - listed)
    if hidden and avg is not None:
        v += hidden * avg; lo += hidden * lo_avg; hi += hidden * hi_avg
        cov["average"] += hidden
    elif hidden:
        cov["none"] += hidden
    valued = sum(cov[k] for k in ("exact", "nearest", "cluster", "average", "tool"))
    if valued <= 0:
        return dict(none, note="No non-brand query could be matched to a CPC.", gap="Equivalent media value is not available: none of the period's non-brand queries could be matched to a CPC.")
    before = None
    if pack.compare:
        tb = totals(pack.daily_in(pack.compare))
        if tb["non_brand_clicks"]:
            vb, _l, _h, _c, _t, listed_b = value_for("before")
            hb = max(0.0, tb["non_brand_clicks"] - listed_b)
            before = vb + (hb * avg if avg is not None else 0.0)
    dl = delta(v, before)
    share = lambda k: safe_div(cov[k], nb_total)
    note = ("Estimated: what these non-brand organic clicks would have cost at the CPC the brand pays in its own Google Ads. %.0f%% of the clicks are priced at the exact query's CPC, "
            "%.0f%% at the nearest paid term's, %.0f%% at an average. It is a yardstick for scale, not money earned or saved."
            % (100 * (share("exact") or 0), 100 * (share("nearest") or 0), 100 * ((share("cluster") or 0) + (share("average") or 0) + (share("tool") or 0))))
    return {"value": v, "low": min(lo, v), "high": max(hi, v), "basis": "estimated", "currency": cur, "before": dl["before"], "change": dl["change"], "avg_cpc": safe_div(v, valued),
            "non_brand_clicks": nb_total, "clicks_valued": valued,
            "coverage": {"exact_clicks": cov["exact"], "nearest_clicks": cov["nearest"], "cluster_clicks": cov["cluster"], "average_clicks": cov["average"], "tool_clicks": cov["tool"], "unvalued_clicks": cov["none"],
                         "exact_share": share("exact"), "nearest_share": share("nearest"), "average_share": safe_div(cov["cluster"] + cov["average"] + cov["tool"], nb_total), "paid_terms": len(terms)},
            "top": top, "note": note, "gap": None,
            "range_note": "Low and high use each paid term's lowest and highest monthly CPC, and the 25th and 75th percentile of the brand's CPCs where an average is used."}


def traffic_value(pack):
    ga = pack.frame("ga4_daily")
    gaps = []
    out = {"gaps": gaps, "available": False, "organic": None, "share": None, "series": [], "significance": {},
           "method": "GA4 rows whose default channel group is Organic Search, summed for the period, the comparison period and the baseline. Shares are organic ÷ all channels. "
                     "Equivalent media value = non-brand organic clicks × the CPC the brand pays for the same or nearest query in its own Google Ads; it is an estimate with a range."}

    def sums(w):
        if not w or not len(ga):
            return None
        x = ga[(ga["date"] >= w[0]) & (ga["date"] <= w[1])]
        if not len(x):
            return None
        cols = ["sessions", "engaged_sessions", "key_events", "revenue", "new_users", "users", "leads"]
        o, a = x[x["organic"] == 1][cols].sum(), x[cols].sum()
        r = {c: float(o[c]) for c in cols}
        r.update({"all_" + c: float(a[c]) for c in cols})
        r["engaged_rate"], r["key_event_rate"] = safe_div(o["engaged_sessions"], o["sessions"]), safe_div(o["key_events"], o["sessions"])
        r["share_sessions"], r["share_key_events"], r["share_new_users"] = safe_div(o["sessions"], a["sessions"]), safe_div(o["key_events"], a["key_events"]), safe_div(o["new_users"], a["new_users"])
        r["days"] = int(x["date"].nunique())
        return r

    now, bef, base = sums(pack.period), sums(pack.compare), sums(pack.baseline)
    if now is None:
        gaps.append(pack.coverage_line("GA4", "ga4"))
    else:
        out["available"] = True
        if not now["sessions"]:
            gaps.append("GA4 has rows for this period but none in the Organic Search channel.")
        if pack.compare and bef is None:
            gaps.append("No GA4 rows exist for the comparison period, so changes in sessions and key events are not shown.")
        g = lambda k: {"vs_compare": delta(now.get(k), bef.get(k) if bef else None), "vs_baseline": delta(now.get(k), base.get(k) if base else None)}
        out["organic"] = {k: g(k) for k in ["sessions", "engaged_sessions", "key_events", "revenue", "new_users", "leads", "engaged_rate", "key_event_rate"]}
        out["share"] = {"sessions": g("share_sessions"), "key_events": g("share_key_events"), "new_users": g("share_new_users")}
        if not now["revenue"]:
            gaps.append("GA4 reports no revenue on organic sessions in this period, so organic revenue is not shown as a result.")
        x = ga[(ga["date"] >= pack.period[0]) & (ga["date"] <= pack.period[1]) & (ga["organic"] == 1)].groupby("date")[["sessions", "engaged_sessions", "key_events"]].sum()
        out["series"] = [{"date": iso(i), "sessions": float(r["sessions"]), "engaged_sessions": float(r["engaged_sessions"]), "key_events": float(r["key_events"])} for i, r in x.iterrows()]
        if pack.compare and bef is not None:
            y = ga[(ga["date"] >= pack.compare[0]) & (ga["date"] <= pack.compare[1]) & (ga["organic"] == 1)].groupby("date")[["sessions", "key_events"]].sum()
            out["significance"] = {"sessions": sig(y["sessions"].tolist(), x["sessions"].tolist()), "key_events": sig(y["key_events"].tolist(), x["key_events"].tolist())}
    mv = media_value(pack)
    if mv.get("gap"):
        gaps.append(mv["gap"])
    out["media_value"] = mv
    return out


# ───────────────────────── authority ─────────────────────────
def authority(pack):
    rows = [r for r in (pack.inp.get("authority") or []) if r.get("is_brand", True) and d(r.get("date"))]
    gaps = []
    out = {"available": False, "gaps": gaps, "series": [], "ref_domains": delta(None, None), "backlinks": delta(None, None), "gained": None, "lost": None, "net": None, "net_delta": delta(None, None),
           "method": "Snapshots of the link index (one row per reading). Opening = the latest snapshot on or before the period's first day (or the first one inside it); closing = the latest on or before its last day. "
                     "Net change = closing − opening. Gained and lost are the index's own new and lost counts summed over the snapshots inside the period. A third-party index: an estimate of the web, not a census."}
    if not rows:
        gaps.append("No authority snapshots are stored. Run Update rankings with a DataForSEO key to record referring domains and backlinks; change is measured from the second snapshot on.")
        return out
    src = next((s for s in ["dataforseo", "ahrefs", "import", "demo"] if any(r.get("source") == s for r in rows)), rows[0].get("source"))
    rows = sorted([r for r in rows if r.get("source") == src], key=lambda r: d(r["date"]))
    out["source"], out["domain"] = src, rows[0].get("domain")
    out["series"] = [{"date": iso(d(r["date"])), "ref_domains": num(r.get("ref_domains")), "backlinks": num(r.get("backlinks")), "domain_rank": num(r.get("domain_rank")), "new": num(r.get("new_ref_domains")), "lost": num(r.get("lost_ref_domains"))} for r in rows]

    def span(w):
        if not w:
            return None
        inside = [r for r in rows if w[0] <= d(r["date"]) <= w[1]]
        prior = [r for r in rows if d(r["date"]) <= w[0]]
        opening = prior[-1] if prior else (inside[0] if inside else None)
        closing = inside[-1] if inside else None
        if opening is None or closing is None or d(opening["date"]) >= d(closing["date"]):
            return {"opening": opening, "closing": closing, "ok": False, "inside": inside}
        after = [r for r in inside if d(r["date"]) > d(opening["date"])]
        g = [num(r.get("new_ref_domains")) for r in after]
        l = [num(r.get("lost_ref_domains")) for r in after]
        return {"opening": opening, "closing": closing, "ok": True, "inside": inside,
                "gained": sum(x for x in g if x is not None) if any(x is not None for x in g) else None, "lost": sum(x for x in l if x is not None) if any(x is not None for x in l) else None}
    now, bef = span(pack.period), span(pack.compare)
    if not now or not now["ok"]:
        n_in = len(now["inside"]) if now else 0
        gaps.append("Authority change needs two snapshots that bracket the period; %d fall inside it. Snapshots exist from %s to %s." % (n_in, fmt_day(rows[0]["date"]), fmt_day(rows[-1]["date"])))
        if now and now.get("closing"):
            out["closing"] = {"date": iso(d(now["closing"]["date"])), "ref_domains": num(now["closing"].get("ref_domains")), "backlinks": num(now["closing"].get("backlinks")), "domain_rank": num(now["closing"].get("domain_rank"))}
        return out
    o, c = now["opening"], now["closing"]
    out["available"] = True
    pick = lambda r: {"date": iso(d(r["date"])), "ref_domains": num(r.get("ref_domains")), "backlinks": num(r.get("backlinks")), "domain_rank": num(r.get("domain_rank"))}
    out["opening"], out["closing"] = pick(o), pick(c)
    out["ref_domains"], out["backlinks"] = delta(c.get("ref_domains"), o.get("ref_domains")), delta(c.get("backlinks"), o.get("backlinks"))
    out["domain_rank"] = delta(c.get("domain_rank"), o.get("domain_rank"))
    sub = lambda a, b: (num(a) - num(b)) if num(a) is not None and num(b) is not None else None
    out["net"] = sub(c.get("ref_domains"), o.get("ref_domains"))
    out["net_backlinks"] = sub(c.get("backlinks"), o.get("backlinks"))
    out["gained"], out["lost"] = now.get("gained"), now.get("lost")
    out["snapshots"] = len(now["inside"])
    net_b = sub(bef["closing"].get("ref_domains"), bef["opening"].get("ref_domains")) if bef and bef["ok"] else None
    out["net_delta"] = delta(out["net"], net_b)
    if pack.compare and net_b is None:
        gaps.append("No pair of authority snapshots brackets the comparison period, so the gain is not compared.")
    if src == "dataforseo":
        out["rank_note"] = "Domain rank is DataForSEO's own 0–1000 measure, not Ahrefs DR."
    return out


# ───────────────────────── AI answers ─────────────────────────
def _two_prop(k1, n1, k0, n0):
    if not n1 or not n0:
        return None, None
    p = (k1 + k0) / float(n1 + n0)
    se = math.sqrt(p * (1 - p) * (1.0 / n1 + 1.0 / n0))
    if se == 0:
        return 0.0, 1.0
    z = (k1 / float(n1) - k0 / float(n0)) / se
    return z, math.erfc(abs(z) / math.sqrt(2))


def _ai_not_measured(run):
    """Why no AI answer is stored, read from the latest pipeline run (status, stages) — never a guess about the key."""
    head = "Presence in AI answers is not measured yet: "
    if not run:
        return head + "the AI-answers pipeline has not been run for this brief. Run it on the AI answers tab (or with Update rankings)."
    if run.get("status") == "running":
        return head + "an AI-answers run is in progress; its answers appear here when it finishes."
    stop = next((s for s in run.get("stages") or [] if s.get("status") in ("failed", "skipped")), None)
    why = "%s — %s: %s" % (stop.get("label") or stop.get("key"), stop.get("status"), stop.get("detail") or "no reason recorded") if stop else "no stage recorded a reason"
    return head + "the last AI-answers run (%s) stored no answers. %s" % (fmt_day(run.get("started")), why)


def ai(pack):
    """Presence in AI answers: the per-engine rates and their change, then the deeper analysis (depth.ai_depth)."""
    from . import depth
    return depth.ai_depth(pack, _ai_rates(pack))


def _ai_rates(pack):
    from bmm.stats import proportion_ci
    from . import depth
    all_rows = pack.inp.get("ai") or depth.ai_aggregate(depth.ai_rows(pack))
    lo, hi, late = depth.ai_window(pack, [d(r["run"]) for r in all_rows if d(r.get("run"))])
    rows = [r for r in all_rows if d(r.get("run")) and lo <= d(r["run"]) <= hi]
    gaps = []
    out = {"available": False, "gaps": gaps, "engines": [], "overall": None, "runs": [], "first_citations": [], "late": late,
           "method": "Each probe is one answer from one AI engine to one buyer question; the brand is mentioned when its name appears as a whole word and cited when the answer links to its domain. "
                     "Rates are mentions ÷ answers with the number of answers and a 95% Wilson interval. Change = first probe run in the period against the last, by a two-proportion z-test; "
                     "it is called only when p < 0.05, because AI answers vary from run to run."}
    if not rows:
        if all_rows:
            ds = sorted(d(r["run"]) for r in all_rows if d(r.get("run")))
            gaps.append("No AI-answer probes fall in this period. Probes exist from %s to %s." % (fmt_day(ds[0]), fmt_day(ds[-1])))
        else:
            gaps.append(_ai_not_measured(pack.inp.get("ai_last_run")))
        return out
    out["available"] = True
    runs = sorted(set(d(r["run"]) for r in rows))
    out["runs"] = [iso(x) for x in runs]
    if late:
        gaps.append("No AI answers were read inside this period (it ends %s), so the latest answers read after it are shown: %s." % (fmt_day(pack.period[1]), ", ".join(fmt_day(x) for x in runs)))

    def agg(rs):
        n, m, c = sum(int(r.get("n") or 0) for r in rs), sum(int(r.get("mentioned") or 0) for r in rs), sum(int(r.get("cited") or 0) for r in rs)
        ml, mh = proportion_ci(m, n)
        cl, ch = proportion_ci(c, n)
        return {"n": n, "mentions": m, "cited": c, "mention_rate": safe_div(m, n), "citation_rate": safe_div(c, n), "mention_ci": [ml, mh], "citation_ci": [cl, ch]}

    def block(key, rs):
        b = agg(rs)
        b["engine"], b["label"] = key, ENGINE_LABEL.get(key, key.replace("_", " ").title() if key != "overall" else "All engines")
        first, last = agg([r for r in rs if d(r["run"]) == runs[0]]), agg([r for r in rs if d(r["run"]) == runs[-1]])
        b["first"], b["last"] = dict(first, run=iso(runs[0])), dict(last, run=iso(runs[-1]))
        if len(runs) < 2 or not first["n"] or not last["n"]:
            b.update(change_points=None, citation_change_points=None, p=None, verdict="one run only" if len(runs) < 2 else "not measured in both runs")
        else:
            z, p = _two_prop(last["mentions"], last["n"], first["mentions"], first["n"])
            _zc, pc = _two_prop(last["cited"], last["n"], first["cited"], first["n"])
            b["change_points"] = 100 * (last["mention_rate"] - first["mention_rate"])
            b["citation_change_points"] = 100 * (last["citation_rate"] - first["citation_rate"])
            b["p"], b["citation_p"] = p, pc
            b["verdict"] = ("up" if z > 0 else "down") if p is not None and p < 0.05 else "no detectable change"
            b["citation_verdict"] = ("up" if b["citation_change_points"] > 0 else "down") if pc is not None and pc < 0.05 else "no detectable change"
        return b
    for e in sorted(set(r.get("engine") or "" for r in rows)):
        out["engines"].append(block(e, [r for r in rows if r.get("engine") == e]))
    out["overall"] = block("overall", rows)
    if len(runs) < 2:
        gaps.append("Only one probe run falls in this period, so the rates are a single reading with no change to report.")
    # first citation per engine that happened inside the period (no citation in any earlier stored run)
    for e in sorted(set(r.get("engine") or "" for r in all_rows)):
        cited = sorted(d(r["run"]) for r in all_rows if r.get("engine") == e and int(r.get("cited") or 0) > 0 and d(r.get("run")))
        earlier = [d(r["run"]) for r in all_rows if r.get("engine") == e and d(r.get("run")) and (not cited or d(r["run"]) < cited[0])]
        if cited and lo <= cited[0] <= hi and earlier:
            out["first_citations"].append({"engine": e, "label": ENGINE_LABEL.get(e, e), "date": iso(cited[0])})
    return out


# ───────────────────────── work shipped → outcome ─────────────────────────
def _path(u):
    p = re.sub(r"^https?://[^/]+", "", (u or "").strip())
    p = re.sub(r"[?#].*$", "", p)
    return (re.sub(r"/+$", "", p) or "/").lower()


def attribution(pack):
    from bmm.causal import prepost, METHOD
    work = pack.inp.get("work") or []
    pd_ = pack.frame("page_daily")
    df, _meta = pack.daily()
    gaps = []
    out = {"gaps": gaps, "items": [], "readable": 0, "available": bool(work), "minimum": "%d days of Search Console data on each side of the date and at least %d clicks on the page across both windows" % (ATTR_DAYS, ATTR_MIN_CLICKS),
           "method": "For each shipped item with a page and a date: the page's clicks in the %d days before against the %d days after, beside the same change for the rest of the site. "
                     "Where the rest of the site tracked the page beforehand, a %s gives the expected clicks without the change. "
                     "This shows what followed the work. Other things changed in the same weeks, so it is not proof of cause." % (ATTR_DAYS, ATTR_DAYS, METHOD.lower())}
    if not work:
        gaps.append("No shipped SEO work is logged. Add items on the Work & milestones tab, or import the SEO Campaign Manager's work plan.")
        return out
    site = {r.date: float(r.clicks) for r in df.itertuples()} if len(df) else {}
    last_day = max(site) if site else None
    first_day = min(site) if site else None
    by_page = {}
    if len(pd_):
        x = pd_.assign(key=pd_["page"].map(_path))
        for key, g in x.groupby("key"):
            by_page[key] = g.groupby("date")[["clicks", "impressions", "posw"]].sum()
    for w in sorted(work, key=lambda w: str(w.get("done_on") or "")):
        done = d(w.get("done_on"))
        item = {"id": w.get("id"), "done_on": iso(done), "title": w.get("title") or "", "workstream": w.get("workstream") or "", "page": w.get("page") or "", "keywords": w.get("keywords") or [],
                "in_period": bool(done and pack.period[0] <= done <= pack.period[1]), "status": "no_read", "clicks": None, "site": None, "position": None, "prepost": None, "sentence": ""}
        if not done:
            item["status"], item["sentence"] = "no_date", "No date is logged, so there is no before and after."
        elif not item["page"]:
            item["status"], item["sentence"] = "no_page", "Site-wide item: there is no single page to compare."
        elif last_day is None or first_day is None:
            item["status"], item["sentence"] = "too_little", "No Search Console data is stored."
        elif (last_day - done).days < ATTR_DAYS:
            item["status"], item["sentence"] = "too_recent", "Too little data: %d of the %d days after this change are stored so far." % (max(0, (last_day - done).days), ATTR_DAYS)
        elif (done - first_day).days < ATTR_DAYS:
            item["status"], item["sentence"] = "too_little", "Too little data: fewer than %d days are stored before this change." % ATTR_DAYS
        else:
            pg = by_page.get(_path(item["page"]))
            pre_days = [done - DAY * i for i in range(ATTR_DAYS, 0, -1)]
            post_days = [done + DAY * i for i in range(1, ATTR_DAYS + 1)]
            get = lambda day, col="clicks": float(pg.loc[day][col]) if pg is not None and day in pg.index else 0.0
            cb, ca = sum(get(x) for x in pre_days), sum(get(x) for x in post_days)
            sb, sa = sum(site.get(x, 0.0) for x in pre_days) - cb, sum(site.get(x, 0.0) for x in post_days) - ca
            item["clicks"], item["site"] = delta(ca, cb), delta(sa, sb)
            pos = lambda days: safe_div(sum(get(x, "posw") for x in days), sum(get(x, "impressions") for x in days))
            item["position"] = delta(pos(post_days), pos(pre_days))
            if cb + ca < ATTR_MIN_CLICKS:
                item["status"] = "too_little"
                item["sentence"] = "Too little data: the page had %s clicks across both windows; a read needs %d." % (fmt_int(cb + ca), ATTR_MIN_CLICKS)
            else:
                item["status"] = "read"
                out["readable"] += 1
                ch, sch = item["clicks"]["change"], item["site"]["change"]
                verb = "rose" if (ch or 0) > 0 else "fell" if (ch or 0) < 0 else "held"
                item["sentence"] = "After this change, clicks on this page %s %s (rest of the site: %s)." % (
                    verb, ("%.0f%%" % abs(100 * ch)) if ch is not None else "from %s to %s" % (fmt_int(cb), fmt_int(ca)), ("%+.0f%%" % (100 * sch)) if sch is not None else "not measured")
                # counterfactual from the rest of the site, daily, with up to 56 days of history before the date
                hist = [done - DAY * i for i in range(2 * ATTR_DAYS, 0, -1) if (done - DAY * i) >= first_day]
                y = [get(x) for x in hist + post_days]
                c = [site.get(x, 0.0) - get(x) for x in hist + post_days]
                try:
                    r = prepost(y, c, len(hist), post_weeks=ATTR_DAYS, n_boot=400)
                except Exception as e:  # a degenerate series must not hide the descriptive read
                    r = {"status": "below_minimum", "note": "The counterfactual could not be fitted (%s)." % type(e).__name__}
                item["prepost"] = {k: r.get(k) for k in ("status", "effect", "ci_low", "ci_high", "significant", "control_corr", "note", "actual_post", "expected_post")}
                item["prepost"]["unit"] = "days"
        out["items"].append(item)
    if not out["readable"]:
        gaps.append("No logged item has enough data for a before-and-after read yet (%s)." % out["minimum"])
    return out


# ───────────────────────── milestones ─────────────────────────
ROUND = [100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000, 250000, 500000, 1000000, 2500000, 5000000]
COUNT_STEPS = [5, 10, 20, 30, 50, 75, 100, 150, 200, 300, 500]


def milestones(pack, ai_block=None):
    df, meta = pack.daily()
    items, gaps = [], []
    p0, p1 = pack.period

    def add(day, kind, title, detail="", weight=1.0):
        if day and p0 <= day <= p1:
            items.append({"date": iso(day), "kind": kind, "title": title, "detail": detail, "weight": weight})
    # weekly clicks: thresholds passed for the first time in the stored history, and the record week
    if len(df):
        x = df.assign(week=df["date"].map(lambda v: v - DAY * v.weekday()))
        wk = x.groupby("week").agg(clicks=("clicks", "sum"), nb=("non_brand_clicks", "sum"), days=("date", "nunique")).reset_index()
        wk = wk[wk["days"] == 7].sort_values("week").reset_index(drop=True)
        if len(wk) >= 8:
            for col, label in (("clicks", "Organic clicks"), ("nb", "Non-brand organic clicks")):
                run_max = 0.0
                for r in wk.itertuples():
                    v = float(getattr(r, col))
                    passed = [t for t in ROUND if run_max < t <= v]
                    if passed and run_max > 0:
                        add(r.week + DAY * 6, "clicks", "%s passed %s in a week" % (label, fmt_int(passed[-1])), "%s in the week of %s." % (fmt_int(v), fmt_day(r.week)), 2.0 if col == "nb" else 1.5)
                    run_max = max(run_max, v)
            inside = wk[(wk["week"] >= p0 - DAY * 6) & (wk["week"] + DAY * 6 <= p1)]
            if len(inside) and len(wk) >= 12:
                best = wk.loc[wk["clicks"].idxmax()]
                if p0 <= best["week"] + DAY * 6 <= p1 and best["week"] != wk["week"].iloc[0]:
                    add(best["week"] + DAY * 6, "record", "Record week for organic clicks", "%s clicks in the week of %s — the highest of the %d full weeks stored." % (fmt_int(best["clicks"]), fmt_day(best["week"]), len(wk)), 2.5)
        else:
            gaps.append("Fewer than eight full weeks of Search Console history are stored, so weekly click milestones are not claimed.")
    # rankings: first page-one and first top-3 readings, and counts of keywords in the top 3 / on page one
    reads = _readings(pack)
    kws = {(k.get("keyword") or ""): k for k in (pack.inp.get("keywords") or [])}
    firsts, dates = [], {}
    for kw, rd in reads.items():
        if kw not in kws and not pack.inp.get("implicit_keywords"):
            continue
        rows = rd["rows"]
        if len(rows) < 2:
            continue
        for cut, kind, text in ((PAGE_ONE, "page_one", "First page-one ranking for “%s”"), (TOP3, "top3", "First top-3 ranking for “%s”")):
            hit = next((r for r in rows if r[1] is not None and r[1] < cut), None)
            # "first" needs an earlier reading that was worse, so the start of the history is not mistaken for a first
            if hit and hit[0] > rows[0][0] and p0 <= hit[0] <= p1:
                vol = num((kws.get(kw) or {}).get("volume")) or 0.0
                firsts.append((hit[0], kind, text % kw, "Position %s%s." % (("%.0f" % hit[1]) if float(hit[1]).is_integer() else ("%.1f" % hit[1]), " (Search Console average)" if rd["source"] == "gsc" else ""), vol))
        for r in rows:
            dates.setdefault(r[0], {})[kw] = r[1]
    for kind in ("top3", "page_one"):
        best = sorted([f for f in firsts if f[1] == kind], key=lambda f: (-f[4], f[0]))[:6]
        for f in best:
            add(f[0], f[1], f[2], f[3], 3.0 if kind == "top3" else 2.0)
    if dates:
        state, seen3, seen10 = {}, 0, 0
        first_date = min(dates)
        for day in sorted(dates):
            state.update(dates[day])
            n3, n10 = sum(1 for v in state.values() if v is not None and v < TOP3), sum(1 for v in state.values() if v is not None and v < PAGE_ONE)
            for n, seen, label, kind in ((n3, seen3, "in the top 3", "count_top3"), (n10, seen10, "on page one", "count_page_one")):
                passed = [t for t in COUNT_STEPS if seen < t <= n]
                if passed and day > first_date:
                    add(day, kind, "%d keywords %s" % (passed[-1], label), "%d tracked keywords were %s on %s." % (n, label, fmt_day(day)), 2.5)
            seen3, seen10 = max(seen3, n3), max(seen10, n10)
    # AI answers and authority
    for fc in (ai_block or {}).get("first_citations", []):
        add(d(fc["date"]), "ai", "First AI citation on %s" % fc["label"], "The first stored probe run in which %s linked to the brand's site." % fc["label"], 3.0)
    auth = sorted([r for r in (pack.inp.get("authority") or []) if r.get("is_brand", True) and num(r.get("ref_domains")) is not None and d(r.get("date"))], key=lambda r: d(r["date"]))
    run_max = None
    for r in auth:
        v = num(r["ref_domains"])
        if run_max is not None:
            passed = [t for t in ROUND if run_max < t <= v]
            if passed:
                add(d(r["date"]), "authority", "Referring domains passed %s" % fmt_int(passed[-1]), "%s referring domains in the snapshot of %s." % (fmt_int(v), fmt_day(r["date"])), 1.5)
        run_max = v if run_max is None else max(run_max, v)
    for w in pack.inp.get("work") or []:
        if w.get("milestone"):
            add(d(w.get("done_on")), "work", w.get("title") or "", w.get("workstream") or "", 1.0)
    items.sort(key=lambda i: (i["date"], -i["weight"], i["title"]))
    if not items:
        gaps.append("No milestone fell inside this period on the stored data. A milestone is only claimed when the data shows a first, a record or a threshold being passed.")
    return {"items": items[:60], "gaps": gaps, "available": bool(items),
            "method": "Every milestone is a dated fact from stored rows: a first reading better than 10.5 (page one) or 3.5 (top 3) after a worse one, a full week whose clicks pass a round number for the first time "
                      "in the stored history, the highest week on record, a count of tracked keywords passing a step, the first probe run with a citation, a snapshot passing a round number of referring domains."}


# ───────────────────────── the brand impact of SEO ─────────────────────────
def _halo(pack):
    df, _ = pack.daily()
    none = {"shown": False, "n_weeks": 0, "tested": [], "text": ""}
    if not len(df):
        return dict(none, text="No Search Console data to test.")
    x = df[df["date"] <= pack.period[1]]
    x = x.assign(week=x["date"].map(lambda v: v - DAY * v.weekday()))
    wk = x.groupby("week").agg(nb=("non_brand_clicks", "sum"), brand=("brand_impressions", "sum"), days=("date", "nunique")).reset_index()
    wk = wk[wk["days"] == 7].sort_values("week")
    if len(wk) < HALO_MIN_WEEKS:
        return dict(none, n_weeks=int(len(wk)), text="Too little data: %d full weeks are stored and the test needs %d." % (len(wk), HALO_MIN_WEEKS))
    import numpy as np
    from scipy import stats as st
    a, b = np.diff(wk["nb"].values.astype(float)), np.diff(wk["brand"].values.astype(float))
    tested, best = [], None
    for lag in (1, 2, 3, 4):
        u, v = a[:-lag], b[lag:]
        if len(u) < 12 or np.std(u) == 0 or np.std(v) == 0:
            continue
        r, p = st.pearsonr(u, v)
        row = {"lag_weeks": lag, "r": float(r), "p": float(p), "p_adjusted": float(min(1.0, p * 4)), "n": int(len(u))}
        tested.append(row)
        if r > 0 and (best is None or row["p_adjusted"] < best["p_adjusted"]):
            best = row
    shown = bool(best and best["p_adjusted"] < 0.05)
    out = {"shown": shown, "n_weeks": int(len(wk)), "tested": tested, "best": best if shown else None,
           "method": "Week-on-week changes in non-brand clicks against week-on-week changes in brand impressions one to four weeks later (Pearson correlation, p-values multiplied by four for the four lags tried)."}
    if shown:
        out["text"] = ("Weeks in which non-brand clicks rose were followed, %d week%s later, by weeks in which brand searches rose (correlation %.2f over %d weeks). "
                       "This is a correlation: campaigns and seasons move both, so it does not show that one caused the other." % (best["lag_weeks"], "" if best["lag_weeks"] == 1 else "s", best["r"], best["n"]))
    else:
        out["text"] = "No dependable link shows between non-brand clicks and later brand searches over the %d weeks stored, so no halo is claimed." % len(wk)
    return out


def brand_impact(pack, vis=None, tv=None, ai_block=None):
    vis = vis if vis is not None else visibility(pack)
    tv = tv if tv is not None else traffic_value(pack)
    ai_block = ai_block if ai_block is not None else ai(pack)
    gaps = []
    out = {"gaps": gaps,
           "method": "Branded demand = Search Console impressions and clicks on queries containing the brief's brand terms. Search share of voice (the brand's estimated organic clicks ÷ those of the brand and its named competitors, over every keyword each site ranks for) needs a like-for-like estimate for the brand and each competitor. "
                     "New users and assisted conversions come from GA4. The halo is a lagged correlation shown only when it passes a significance gate. Equivalent media value is an estimate."}
    # 1. branded demand
    if vis.get("available") and vis.get("brand"):
        out["branded_demand"] = {"impressions": vis["brand"]["impressions"], "clicks": vis["brand"]["clicks"], "share_of_clicks": vis["brand"].get("share_of_clicks"),
                                 "significance": {"impressions": (vis.get("significance") or {}).get("brand_impressions"), "clicks": (vis.get("significance") or {}).get("brand_clicks")},
                                 "yoy_clicks": (vis.get("yoy") or {}).get("brand_clicks"),
                                 "note": "More people searching for the brand by name is the plainest sign of brand demand. Campaigns, PR and word of mouth create it; organic search captures it."}
    else:
        out["branded_demand"] = None
        gaps.append("Branded search demand is not available: no Search Console data in this period.")
    # 2. search share of voice against competitors (the factory's named measure; the field keeps its old name)
    market = pack.inp.get("market") or []
    sos = {"available": False, "rows": [], "needs": "A like-for-like monthly estimate of search demand or organic visibility for the brand and each competitor (a DataForSEO key and a competitor pull)."}
    months = sorted(set(str(r.get("month"))[:7] for r in market if r.get("is_brand")))
    comp_months = set(str(r.get("month"))[:7] for r in market if not r.get("is_brand"))
    in_p = [m for m in months if m in comp_months and iso(pack.period[0])[:7] <= m <= iso(pack.period[1])[:7]]
    if in_p:
        tot = {}
        for r in market:
            if str(r.get("month"))[:7] in in_p and num(r.get("est_traffic")) is not None:
                k = (r.get("domain"), bool(r.get("is_brand")))
                tot[k] = tot.get(k, 0.0) + num(r["est_traffic"])
        s = sum(tot.values())
        if s > 0 and any(k[1] for k in tot):
            sos = {"available": True, "basis": "estimated", "months": in_p, "rows": sorted([{"domain": k[0], "is_brand": k[1], "est_traffic": v, "share": v / s} for k, v in tot.items()], key=lambda x: -x["share"]),
                   "brand_share": sum(v for k, v in tot.items() if k[1]) / s,
                   "note": "Share of estimated organic traffic among the brand and the competitors named in the brief, from a third-party index. Sites outside that set are not counted."}
    if not sos["available"]:
        gaps.append("Search share of voice against competitors is not available. It needs: " + sos["needs"])
    out["share_of_search"] = sos
    # 3. new users through organic
    if tv.get("available") and tv.get("organic"):
        out["new_users"] = {"organic": tv["organic"]["new_users"], "share": tv["share"]["new_users"], "note": "People GA4 saw for the first time, arriving from organic search."}
    else:
        out["new_users"] = None
        gaps.append("New users from organic search are not available: no GA4 data in this period.")
    # 4. organic's assisted role
    u = pack.inp.get("users")
    if u and num(u.get("converting_paths")):
        n, w, last = num(u["converting_paths"]), num(u.get("with_organic")) or 0.0, num(u.get("organic_last")) or 0.0
        from bmm.stats import proportion_ci
        lo, hi = proportion_ci(w, n)
        out["assisted"] = {"available": True, "converting_paths": n, "with_organic": w, "share": safe_div(w, n), "share_ci": [lo, hi], "organic_last": last, "assisted_only": max(0.0, w - last), "assisted_share": safe_div(max(0.0, w - last), n),
                           "note": "Of the converting paths in the GA4 export, the share that include an organic search visit. The export covers its own window, not exactly this period."}
    else:
        out["assisted"] = {"available": False, "note": "Organic's assisted role needs each user's ordered path to conversion, which only the GA4 BigQuery export provides. It is not estimated from aggregates."}
        gaps.append("Organic's assisted role is not available: " + out["assisted"]["note"])
    # 5. non-brand → brand halo
    out["halo"] = _halo(pack)
    # 6. AI answers and 7. media value
    o = ai_block.get("overall") if ai_block.get("available") else None
    out["ai"] = {"available": bool(o), "n": o["n"] if o else None, "mention_rate": o["mention_rate"] if o else None, "citation_rate": o["citation_rate"] if o else None,
                 "verdict": o.get("verdict") if o else None, "engines": len(ai_block.get("engines") or [])}
    if not o:
        gaps.append("Presence in AI answers is not measured for this period.")
    mv = tv.get("media_value") or {}
    out["media_value"] = {k: mv.get(k) for k in ("value", "low", "high", "basis", "currency", "before", "change", "note")}
    if mv.get("value") is None:
        gaps.append(mv.get("gap") or "Equivalent media value is not available.")
    return out


def run_all(pack):
    out = {}
    for name, fn in (("visibility", visibility), ("rankings", rankings), ("pages", pages), ("traffic_value", traffic_value), ("authority", authority), ("ai", ai), ("attribution", attribution)):
        out[name] = fn(pack)
        log("seowins: %s done" % name)
    out["milestones"] = milestones(pack, out["ai"])
    out["brand_impact"] = brand_impact(pack, out["visibility"], out["traffic_value"], out["ai"])
    from . import depth
    out["keyword_status"] = depth.keyword_status(pack, out["rankings"], out["ai"], _readings(pack))
    out["narratives"] = depth.narratives(pack, out["keyword_status"], out["ai"])
    out["scores"] = depth.scores(pack, out, out["keyword_status"])
    log("seowins: keyword status, narratives and scores done")
    pack.cleanup()
    return out
