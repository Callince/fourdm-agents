"""Keyword analyser (Agent 7) and the live keyword status board.

Every owned keyword is classed from its position history for BOTH comparison windows (30 and 60 days: the last N days
against the N days before), on the clicks-weighted average position. The reason for a change is CHECKED in code, in
the order the brief lists; a reason is "evidence" only when a check fired on stored rows, otherwise "inferred".
"""
import math
from scm.util import log, safe_div
from scm.kwselect.common import read_csv, is_brand, assign_clusters, page_type_of, r

CHECK_ORDER = ["competitor", "content", "intent", "algorithm", "technical", "links", "cannibalisation", "serp_feature", "seasonality"]
PUSHING = ("ai_overview", "featured_snippet", "local_pack", "shopping", "video")
LABEL = {"ai_overview": "an AI overview", "featured_snippet": "a featured snippet", "local_pack": "a local pack", "shopping": "a shopping block", "video": "a video block"}


def _wavg(g):
    """clicks-weighted average position; impressions-weighted when the keyword had no clicks; plain mean otherwise."""
    c, i, p = g["clicks"].to_numpy(), g["impressions"].to_numpy(), g["position"].to_numpy()
    if c.sum() > 0:
        return float((p * c).sum() / c.sum()), "clicks"
    if i.sum() > 0:
        return float((p * i).sum() / i.sum()), "impressions"
    return float(p.mean()), "days"


def _path(u):
    import re
    return re.sub(r"^https?://[^/]+", "", u or "") or "/"


def classify(inp):
    import numpy as np, pandas as pd
    tol = float(inp.get("tolerance") or 1.0)
    windows = [int(w) for w in (inp.get("windows") or [30, 60])]
    limit = int(inp.get("limit") or 150)
    brand_terms = inp.get("brand_terms") or []
    thresholds = {"tolerance_positions": tol, "windows_days": windows, "top": 3, "striking_distance": [4, 20], "volatile_std": 3.0, "min_days_for_volatile": 8,
                  "sustained": "an improvement counts when the second half of the window is no worse than the first half by more than the tolerance",
                  "lost": "dropped by more than the tolerance, or fell out of the top 10, the top 20 or the results",
                  "position": "clicks-weighted average position over the window (impressions-weighted when the keyword had no clicks)",
                  "competitor_move": 2, "cannibal_share": 0.2, "ctr_drop_for_feature": 0.3, "seasonal_drop": 0.1}
    df = read_csv(inp.get("path"))
    pages = read_csv(inp.get("pages_path"))
    comp = read_csv(inp.get("comp_path"))
    blank = lambda: {"from": None, "to": None, "prev_from": None, "prev_to": None, "counts": {"winning": 0, "lost": 0, "retention": 0, "ai": 0}, "clicks_at_stake": {"winning": 0, "lost": 0, "retention": 0},
                     "keywords": [], "keywords_total": 0, "sub_tag_counts": {}, "reason_counts": {}}
    out = {"has_data": False, "as_of": None, "windows": {str(w): blank() for w in windows}, "tolerance": thresholds, "by_cluster": []}
    if df.empty or "keyword" not in df:
        return out
    df["keyword"] = df["keyword"].astype(str).str.strip().str.lower()
    from scm import relevance
    df = relevance.filter_frame(df, "keyword")     # the status board never carries a keyword with no direct link to the brand
    if df.empty:
        return out
    df["date"] = pd.to_datetime(df["date"], errors="coerce")
    for c in ("clicks", "impressions", "position"):
        df[c] = pd.to_numeric(df.get(c), errors="coerce")
    df = df.dropna(subset=["date", "position"])
    df = df[df["position"] > 0]
    df["clicks"], df["impressions"] = df["clicks"].fillna(0.0), df["impressions"].fillna(0.0)
    df["url"] = df.get("url", "").fillna("").astype(str) if "url" in df else ""
    df["source"] = df.get("source", "gsc").fillna("gsc").astype(str) if "source" in df else "gsc"
    if df.empty:
        return out
    # Search Console wins for a keyword-day; a rank tracker fills the days it has none
    df["_p"] = (df["source"] != "gsc").astype(int)
    df = df.sort_values("_p").drop_duplicates(["keyword", "date"], keep="first")
    to = df["date"].max()
    out["as_of"], out["has_data"] = to.date().isoformat(), True

    stored = dict(inp.get("clusters") or {})
    cl = assign_clusters(df["keyword"].unique().tolist(), inp.get("seeds"), stored, brand_terms)
    ai = {str(k).lower(): v for k, v in (inp.get("ai") or {}).items()}
    feats = {str(k).lower(): v for k, v in (inp.get("serp") or {}).items()}          # keyword -> {features[], brand_in[], top_types[]}
    sr = read_csv(inp.get("serp_path"))          # serp_rows: keyword, kind, rank, domain, url
    if not sr.empty and "keyword" in sr:
        bd = (inp.get("brand_domain") or "").lower()
        sr["keyword"] = sr["keyword"].astype(str).str.strip().str.lower()
        sr["domain"] = sr["domain"].fillna("").astype(str).str.lower()
        sr["url"] = sr["url"].fillna("").astype(str)
        sr["rank"] = pd.to_numeric(sr["rank"], errors="coerce")
        for k, g in sr.groupby("keyword"):
            kinds = [x for x in g["kind"].unique().tolist() if x != "organic"]
            tt = [page_type_of(u) for u in g[g["kind"] == "organic"].sort_values("rank").head(5)["url"].tolist() if u]
            vc = pd.Series(tt).value_counts() if tt else None
            feats[k] = {"features": kinds, "brand_in": [x for x in kinds if ((g["kind"] == x) & (g["domain"] == bd)).any()],
                        "top_types": vc.index.tolist() if vc is not None else [], "top_type_share": float(vc.iloc[0]) / len(tt) if vc is not None else 0}
    algo = sorted([a for a in (inp.get("algo") or []) if a.get("date")], key=lambda a: a["date"])
    tech = inp.get("technical") or {}        # path -> [issue text]
    tech_site = inp.get("technical_sitewide") or []
    links = inp.get("links_lost") or {}      # path -> {lost, domains[]}
    decayed = set(_path(p) for p in (inp.get("decayed_pages") or []))
    season = {int(k): float(v) for k, v in (inp.get("seasonality") or {}).items() if v is not None}
    types = inp.get("kw_types") or {}

    # cannibalisation and the ranking URL, from query x page rows of the latest 60 days
    url_of, cannibal = {}, {}
    if not pages.empty and "query" in pages:
        pages["query"] = pages["query"].astype(str).str.strip().str.lower()
        for c in ("clicks", "impressions"):
            pages[c] = pd.to_numeric(pages[c], errors="coerce").fillna(0)
        pages = pages.sort_values(["clicks", "impressions"], ascending=False)
        url_of = pages.drop_duplicates("query").set_index("query")["page"].to_dict()
        tot = pages.groupby("query")["impressions"].transform("sum")
        big = pages[(tot > 0) & (pages["impressions"] / tot.replace(0, np.nan) >= thresholds["cannibal_share"])]
        for k, g in big.groupby("query"):
            if len(g) >= 2:
                cannibal[k] = g["page"].tolist()[:4]
    last_url = df[df["url"] != ""].sort_values("date").drop_duplicates("keyword", keep="last").set_index("keyword")["url"].to_dict()

    # competitor movement between rank snapshots: {keyword: [(domain, before, now, url)]}
    comp_now, comp_by_date = {}, {}
    if not comp.empty and "domain" in comp:
        comp["keyword"] = comp["keyword"].astype(str).str.strip().str.lower()
        comp["position"] = pd.to_numeric(comp["position"], errors="coerce")
        comp["at"] = pd.to_datetime(comp["at"], errors="coerce")
        comp = comp.dropna(subset=["position", "at"])
        for at, g in comp.groupby("at"):
            comp_by_date[at] = g.sort_values("position").drop_duplicates(["keyword", "domain"]).set_index(["keyword", "domain"])[["position", "url"]]
    snap_dates = sorted(comp_by_date)

    def competitor_moves(k, window, brand_now):
        if len(snap_dates) < 2:
            return None
        now_d = snap_dates[-1]
        target = now_d - pd.Timedelta(days=int(window * 1.5))      # the middle of the comparison period
        prev_d = min(snap_dates[:-1], key=lambda d: abs((d - target).days))
        a, b = comp_by_date[prev_d], comp_by_date[now_d]
        if k not in b.index.get_level_values(0):
            return None
        best = None
        for dom, x in b.xs(k, level=0).iterrows():
            before = a.at[(k, dom), "position"] if (k, dom) in a.index else None
            now = float(x["position"])
            gained = (before - now) if before is not None else None
            entered = before is None and now <= 10
            if (entered or (gained is not None and gained >= thresholds["competitor_move"])) and (brand_now is None or now < brand_now):
                cand = {"domain": dom, "before": r(before, 0), "now": r(now, 0), "url": x["url"] if isinstance(x["url"], str) else "", "entered": bool(entered), "from": prev_d.date().isoformat(), "to": now_d.date().isoformat()}
                if best is None or now < best["now"]:
                    best = cand
        return best

    def competitor_drops(k, window, brand_now):
        if len(snap_dates) < 2:
            return None
        now_d = snap_dates[-1]
        target = now_d - pd.Timedelta(days=int(window * 1.5))
        prev_d = min(snap_dates[:-1], key=lambda d: abs((d - target).days))
        a, b = comp_by_date[prev_d], comp_by_date[now_d]
        if k not in a.index.get_level_values(0):
            return None
        for dom, x in a.xs(k, level=0).sort_values("position").iterrows():
            now = b.at[(k, dom), "position"] if (k, dom) in b.index else None
            if brand_now is not None and x["position"] < brand_now + 3 and (now is None or now - x["position"] >= thresholds["competitor_move"]) and (now is None or now > brand_now):
                return {"domain": dom, "before": r(x["position"], 0), "now": r(now, 0), "from": prev_d.date().isoformat(), "to": now_d.date().isoformat()}
        return None

    result_windows, per_kw_status = {}, {}
    for w in windows:
        cur_from, prev_to = to - pd.Timedelta(days=w - 1), to - pd.Timedelta(days=w)
        prev_from = prev_to - pd.Timedelta(days=w - 1)
        mid = to - pd.Timedelta(days=w // 2)
        cur = df[(df["date"] >= cur_from) & (df["date"] <= to)]
        prev = df[(df["date"] >= prev_from) & (df["date"] <= prev_to)]
        algo_in = [a for a in algo if prev_from.date().isoformat() <= str(a["date"])[:10] <= to.date().isoformat()]
        m_now, m_prev = to.month, prev_to.month
        seasonal_drop = (season.get(m_prev) and season.get(m_now) and (season[m_now] / season[m_prev] - 1) <= -thresholds["seasonal_drop"])
        rows = []
        gcur, gprev = dict(tuple(cur.groupby("keyword"))), dict(tuple(prev.groupby("keyword")))
        for k in sorted(set(gcur) | set(gprev)):
            c, p = gcur.get(k), gprev.get(k)
            pos_now, wnow = _wavg(c) if c is not None else (None, None)
            pos_prev, _wp = _wavg(p) if p is not None else (None, None)
            clicks = float(c["clicks"].sum()) if c is not None else 0.0
            impr = float(c["impressions"].sum()) if c is not None else 0.0
            clicks_prev = float(p["clicks"].sum()) if p is not None else 0.0
            impr_prev = float(p["impressions"].sum()) if p is not None else 0.0
            delta = (pos_prev - pos_now) if pos_now is not None and pos_prev is not None else None
            tags = []
            sustained = True
            if c is not None and len(c) >= 4:
                h1, h2 = c[c["date"] < mid], c[c["date"] >= mid]
                if len(h1) and len(h2):
                    sustained = _wavg(h2)[0] <= _wavg(h1)[0] + tol
                if len(c) >= thresholds["min_days_for_volatile"] and float(c["position"].std()) >= thresholds["volatile_std"]:
                    tags.append("volatile")
            if pos_now is None:
                status = "lost"
            elif pos_prev is None:
                tags.append("new")
                status = "winning" if pos_now <= 10.5 else "retention"
            elif pos_now < 3.5:
                status = "winning"
                if delta < -tol:
                    tags.append("slipping")
            elif delta > tol and sustained:
                status = "winning"
            elif delta < -tol or (pos_prev <= 10.5 < pos_now) or (pos_prev <= 20.5 < pos_now):
                status = "lost"
            else:
                status = "retention"
                if delta > tol and not sustained and "volatile" not in tags:
                    tags.append("volatile")
            if pos_now is not None and 3.5 <= pos_now <= 20.5:
                tags.append("striking distance")
            if k in cannibal:
                tags.append("cannibalised")
            url = url_of.get(k) or last_url.get(k) or ""
            f = feats.get(k) or {}
            fl = [x for x in (f.get("features") or []) if x in PUSHING and x not in (f.get("brand_in") or [])]
            ctr_now, ctr_prev = safe_div(clicks, impr), safe_div(clicks_prev, impr_prev)
            ctr_fell = ctr_now is not None and ctr_prev and (ctr_now / ctr_prev - 1) <= -thresholds["ctr_drop_for_feature"]
            if fl and (status == "lost" or ctr_fell):
                tags.append("lost to an AI overview" if "ai_overview" in fl else "lost to a SERP feature")

            # ── reasons, checked in the brief's order ──
            checks = []
            moved = delta is not None and abs(delta) > tol
            if status == "lost" or (moved and delta < 0):
                cm = competitor_moves(k, w, pos_now)
                if cm:
                    checks.append({"check": "competitor", "text": ("%s entered the top 10 at position %s" % (cm["domain"], cm["now"])) if cm["entered"] else ("%s moved from position %s to %s (%s to %s)" % (cm["domain"], cm["before"], cm["now"], cm["from"], cm["to"])), "ref": cm["url"] or cm["domain"], "data": cm})
                if _path(url) in decayed:
                    checks.append({"check": "content", "text": "the ranking page %s is losing clicks across its queries (flagged as decaying in the past-performance analysis) - its content has aged against the results above it" % _path(url), "ref": url})
                tt = f.get("top_types") or []
                if tt and tt[0] != "other" and url and page_type_of(url) not in ("other", "home") and page_type_of(url) not in tt[:2] and f.get("top_type_share", 0) >= 0.6:
                    checks.append({"check": "intent", "text": "the top results are now mostly %s pages (%d%% of the top 5) while the brand ranks a %s page" % (tt[0], round(f.get("top_type_share", 0) * 100), page_type_of(url)), "ref": "serp_rows keyword=%s" % k})
                if algo_in and c is not None and p is not None:
                    for a in algo_in:
                        d0 = pd.Timestamp(str(a["date"])[:10])
                        both = pd.concat([p, c])
                        before = both[(both["date"] < d0) & (both["date"] >= d0 - pd.Timedelta(days=14))]
                        after = both[(both["date"] >= d0) & (both["date"] < d0 + pd.Timedelta(days=14))]
                        if len(before) >= 3 and len(after) >= 3 and after["position"].mean() - before["position"].mean() > tol:
                            checks.append({"check": "algorithm", "text": "position fell from %.1f to %.1f across the %s update dated %s" % (before["position"].mean(), after["position"].mean(), a.get("title") or a.get("engine") or "search", str(a["date"])[:10]), "ref": a.get("url") or "algo_updates date=%s" % str(a["date"])[:10]})
                            break
                ti = tech.get(_path(url)) or []
                if ti:
                    checks.append({"check": "technical", "text": "the ranking page has an open technical issue: %s" % "; ".join(ti[:2]), "ref": url})
                ll = links.get(_path(url))
                if ll and ll.get("lost"):
                    checks.append({"check": "links", "text": "%d referring domain%s to %s were lost in the period (%s)" % (ll["lost"], "" if ll["lost"] == 1 else "s", _path(url), ", ".join((ll.get("domains") or [])[:3])), "ref": "backlinks target_url=%s lost=true" % url})
                if k in cannibal:
                    checks.append({"check": "cannibalisation", "text": "%d of the brand's pages share this query's impressions (%s)" % (len(cannibal[k]), ", ".join(_path(u) for u in cannibal[k][:3])), "ref": "gsc_rows query=%s by page" % k})
                if fl:
                    checks.append({"check": "serp_feature", "text": "the results page carries %s the brand does not hold%s" % (" and ".join(LABEL[x] for x in fl[:2]), (" and click-through fell from %.1f%% to %.1f%%" % (ctr_prev * 100, ctr_now * 100)) if ctr_fell else ""), "ref": "serp_rows keyword=%s" % k})
                if seasonal_drop and impr_prev and impr < impr_prev * (1 - thresholds["seasonal_drop"]):
                    checks.append({"check": "seasonality", "text": "category demand is seasonally lower (index %.2f against %.2f the period before) and impressions fell %d%%" % (season[m_now], season[m_prev], round((1 - impr / impr_prev) * 100)), "ref": "seasonality month=%d" % m_now})
            elif moved and delta > 0:
                cd = competitor_drops(k, w, pos_now)
                if cd:
                    checks.append({"check": "competitor", "text": "%s fell from position %s to %s (%s to %s)" % (cd["domain"], cd["before"], cd["now"] if cd["now"] is not None else "outside the results", cd["from"], cd["to"]), "ref": cd["domain"]})
            checks.sort(key=lambda x: CHECK_ORDER.index(x["check"]))
            if status == "lost" and pos_now is None:
                base = "no impressions in the last %d days (position %.1f the period before) - out of the results" % (w, pos_prev)
            elif pos_prev is None:
                base = "first seen in the last %d days at position %.1f" % (w, pos_now)
            elif not moved and status == "lost":
                base = "fell out of the top %d: %.1f -> %.1f (a small move, but across the line)" % (10 if pos_prev <= 10.5 else 20, pos_prev, pos_now)
            elif not moved:
                base = "position held at %.1f (%.1f the period before), within the tolerance of %g" % (pos_now, pos_prev, tol)
            else:
                base = "%s %.1f places: %.1f -> %.1f" % ("up" if delta > 0 else "down", abs(delta), pos_prev, pos_now)
            if checks:
                reason, basis, primary = "%s. %s" % (base[0].upper() + base[1:], checks[0]["text"][0].upper() + checks[0]["text"][1:]), "evidence", checks[0]["check"]
            elif not moved and status != "lost" and pos_now is not None and pos_prev is not None:
                reason, basis, primary = base[0].upper() + base[1:], "evidence", "held"
            elif pos_prev is None:
                reason, basis, primary = base[0].upper() + base[1:], "evidence", "new"
            else:
                why = "None of the nine checks found a cause in the stored data, so the cause is not established" if delta is None or delta < 0 else "No stored evidence explains the gain (no competitor fell away in the rank snapshots), so the cause is not established"
                reason, basis, primary = "%s. %s" % (base[0].upper() + base[1:], why), "inferred", "unknown"
            rows.append({"keyword": k, "cluster": cl.get(k) or "other", "kw_type": types.get(k) or ("brand" if is_brand(k, brand_terms) else ""), "status": status, "ai": k in ai, "ai_source": (ai.get(k) or {}).get("source") if k in ai else None,
                         "sub_tags": tags, "pos_prev": r(pos_prev, 1), "pos_now": r(pos_now, 1), "delta": r(delta, 1), "url": url, "clicks": r(clicks, 0), "impressions": r(impr, 0),
                         "clicks_prev": r(clicks_prev, 0), "impressions_prev": r(impr_prev, 0), "weighted_by": wnow, "reason": reason, "reason_basis": basis, "reason_check": primary,
                         "checks": [{"check": x["check"], "text": x["text"], "ref": x.get("ref") or ""} for x in checks]})
        # priority, action and strategy (rules; the agent's model may reword the top rows)
        stake = sorted([max(x["clicks"] or 0, x["clicks_prev"] or 0) for x in rows], reverse=True)
        hi = stake[max(0, int(len(stake) * 0.1) - 1)] if stake else 0
        mid_v = stake[max(0, int(len(stake) * 0.4) - 1)] if stake else 0
        for x in rows:
            s = max(x["clicks"] or 0, x["clicks_prev"] or 0)
            if x["status"] == "lost":
                x["priority"] = 1 if s >= hi and s > 0 else (2 if s >= mid_v else 3)
            elif x["status"] == "winning":
                x["priority"] = 2 if ("striking distance" in x["sub_tags"] and s >= mid_v) else (3 if s >= mid_v else 4)
            else:
                x["priority"] = 2 if ("striking distance" in x["sub_tags"] and s >= hi and s > 0) else (3 if s >= mid_v else 4)
            x["action"], x["strategy"] = _advice(x)
        rows.sort(key=lambda x: (x["priority"], -max(x["clicks"] or 0, x["clicks_prev"] or 0)))
        counts = {s: sum(1 for x in rows if x["status"] == s) for s in ("winning", "lost", "retention")}
        counts["ai"] = sum(1 for x in rows if x["ai"])
        tag_counts, reason_counts = {}, {}
        for x in rows:
            for t in x["sub_tags"]:
                tag_counts[t] = tag_counts.get(t, 0) + 1
            if x["status"] == "lost" or (x["delta"] is not None and abs(x["delta"]) > tol):
                reason_counts[x["reason_check"]] = reason_counts.get(x["reason_check"], 0) + 1
        result_windows[str(w)] = {
            "from": cur_from.date().isoformat(), "to": to.date().isoformat(), "prev_from": prev_from.date().isoformat(), "prev_to": prev_to.date().isoformat(), "counts": counts,
            "clicks_at_stake": {"winning": r(sum(x["clicks"] or 0 for x in rows if x["status"] == "winning"), 0), "lost": r(sum(x["clicks_prev"] or 0 for x in rows if x["status"] == "lost"), 0),
                                "retention": r(sum(x["clicks"] or 0 for x in rows if x["status"] == "retention"), 0), "ai": r(sum(x["clicks"] or 0 for x in rows if x["ai"]), 0)},
            "clicks_lost": r(sum(max(0, (x["clicks_prev"] or 0) - (x["clicks"] or 0)) for x in rows if x["status"] == "lost"), 0),
            "clicks_at_stake_note": "winning / retention / AI = clicks in the window; lost = clicks those keywords brought in the period before",
            "keywords": rows[:limit], "keywords_total": len(rows), "sub_tag_counts": tag_counts, "reason_counts": reason_counts,
            "evidence_share": r(safe_div(sum(1 for x in rows if x["reason_basis"] == "evidence"), len(rows)), 3)}
        per_kw_status[str(w)] = rows
        log("%d-day window (%s to %s vs %s to %s): %d winning, %d lost, %d holding, %d with an AI citation" % (w, cur_from.date(), to.date(), prev_from.date(), prev_to.date(), counts["winning"], counts["lost"], counts["retention"], counts["ai"]))
    out["windows"] = result_windows
    by = {}
    for w, rows in per_kw_status.items():
        for x in rows:
            b = by.setdefault(x["cluster"], {"cluster": x["cluster"]})
            c = b.setdefault(w, {"keywords": 0, "winning": 0, "lost": 0, "retention": 0, "ai": 0, "clicks": 0.0, "clicks_prev": 0.0})
            c["keywords"] += 1; c[x["status"]] += 1; c["ai"] += 1 if x["ai"] else 0; c["clicks"] += x["clicks"] or 0; c["clicks_prev"] += x["clicks_prev"] or 0
    first = str(windows[0])
    out["by_cluster"] = sorted(by.values(), key=lambda b: -((b.get(first) or {}).get("clicks", 0) + (b.get(first) or {}).get("clicks_prev", 0)))[:60]
    return out


def _advice(x):
    """Rule-written action and strategy from the fired check (the model may reword them; it never changes the facts)."""
    k, url, chk = x["keyword"], x["url"] or "the ranking page", x["reason_check"]
    if x["status"] == "lost":
        table = {
            "competitor": ("Open %s next to the page that overtook it and close the gap: sections, depth, freshness, media, internal links." % url, "Win the position back by out-serving the competitor page on this query, then add internal links to it from the cluster's strongest pages."),
            "content": ("Refresh %s: update facts and dates, add the sections the higher results cover, and re-date it only after real changes." % url, "Treat the page as decaying: a full content refresh, not a metadata tweak, then request re-indexing."),
            "intent": ("Match the page type the results now reward for \"%s\" - build or re-shape the page into that format." % k, "Follow the intent: serve the format the top results use, and keep the current page for the intent it still fits."),
            "algorithm": ("Audit %s against the update's stated focus before changing anything else." % url, "The drop coincides with a search-engine update: fix what that update targets rather than chasing positions."),
            "technical": ("Fix the open technical issue on %s first; content changes will not show until it is resolved." % url, "Clear the technical blocker, re-submit the URL, then re-check the position after two weeks."),
            "links": ("Reclaim the lost links to %s: contact the linking sites, restore moved URLs with redirects." % url, "Recover lost authority before building new links; a reclaimed link is the cheapest link."),
            "cannibalisation": ("Pick one page for \"%s\", consolidate the others into it and point internal links at the keeper." % k, "One keyword, one page: merge or re-target the competing pages."),
            "serp_feature": ("Shape %s to win or sit inside the feature: a direct answer block, the right schema, the missing media." % url, "Compete for the feature that is taking the clicks rather than only for the blue link."),
            "seasonality": ("Hold the page steady and plan the content for the next demand peak.", "Demand is seasonally lower; judge this keyword against the same season, not the last period."),
        }
        return table.get(chk, ("Review %s against the current top results for \"%s\" and record what changed." % (url, k), "Cause not established from the stored data - investigate before spending effort."))
    if x["status"] == "winning":
        if "striking distance" in x["sub_tags"]:
            return ("Push %s into the top 3: tighten the title and H1 on \"%s\", add 2-3 internal links from the cluster's strongest pages." % (url, k), "Momentum is in the brand's favour - a small, focused push now is the cheapest gain available.")
        if "slipping" in x["sub_tags"]:
            return ("Defend %s: check what moved above it and refresh the page before the slip continues." % url, "Still in the top 3 but falling - defend before it becomes a loss.")
        return ("Keep %s fresh and protect its internal links; do not restructure it." % url, "Defend a winning position; reuse what works on this page across the cluster.")
    if "striking distance" in x["sub_tags"]:
        return ("Improve %s for \"%s\": cover the sub-topics the top 3 cover and add internal links." % (url, k), "Stable but short of the top 3 - a content and internal-link push can move it.")
    if "cannibalised" in x["sub_tags"]:
        return ("Consolidate the pages competing for \"%s\" into one." % k, "Holding, but split across pages - consolidation usually lifts the keeper.")
    return ("No change needed on %s; re-check next period." % url, "Holding position - maintain.")


COMMANDS = {"analyser_classify": classify}
