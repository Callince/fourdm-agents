"""SEO to Conversion — computed from the same aggregated exports the past agent uses.

  gsc_qp              query, page, clicks, impressions, posw, …_r, …_p
  ga4_landing         landing_page, month, <GA4 metrics>
  ga4_daily           date, device, <GA4 metrics>          (window + device totals)
  ga4_city            city, <GA4 metrics>
  ga4_landing_device  landing_page, device, <GA4 metrics>
  ga4_landing_city    landing_page, city, <GA4 metrics>
  ga4_paths           source, landing_page, step, from_page, to_page, sessions, conversions
"""
from scm.util import log, safe_div
from scm.past.common import GA4_METRICS, brand_regex, cluster_queries, ga4_block, intent_of, norm_path, r, rate, read_csv

P = lambda v, d=1: ("%." + str(d) + "f%%") % (v * 100) if v is not None else "—"
N = lambda v: "{:,}".format(int(round(v))) if v is not None else "—"


def value_model(bv, tot):
    """How leads, sales and revenue are valued. → (basis, method text, fn(row_sums) → {leads, sales, revenue}, lead_basis)"""
    bv = bv or {}
    lead_value, l2s, aov = bv.get("lead_value"), bv.get("lead_to_sale_pct"), bv.get("aov")
    lead_col = "leads" if (tot.get("leads") or 0) > 0 else "key_events"
    lead_basis = "GA4 lead events (generate_lead / form submit)" if lead_col == "leads" else "GA4 key events (no separate lead event is recorded, so every key event is counted as a lead)"
    if (tot.get("revenue") or 0) > 0:
        return "observed", "Revenue and purchases are GA4's own e-commerce figures for Organic Search sessions.", lambda s: {
            "leads": s[lead_col], "sales": s["purchases"], "revenue": s["revenue"]}, lead_basis
    if l2s and aov:
        return "assumed", "Sales = leads × the brief's lead-to-sale rate (%s%%); revenue = those sales × the brief's average order value (%s). Both are assumptions from the brief, not measured outcomes." % (
            ("%g" % l2s), N(aov)), lambda s: {"leads": s[lead_col], "sales": s[lead_col] * l2s / 100.0, "revenue": s[lead_col] * l2s / 100.0 * aov}, lead_basis
    if lead_value:
        return "assumed", "Revenue = leads × the brief's value per lead (%s)%s. An assumption from the brief, not a measured outcome." % (
            N(lead_value), ("; sales = leads × the brief's lead-to-sale rate (%g%%)" % l2s) if l2s else "; no lead-to-sale rate is in the brief, so sales are not estimated"), lambda s: {
            "leads": s[lead_col], "sales": (s[lead_col] * l2s / 100.0) if l2s else None, "revenue": s[lead_col] * lead_value}, lead_basis
    return "none", "The brief carries no value per lead, lead-to-sale rate or order value and GA4 records no revenue — leads are counted, sales and revenue are not available.", lambda s: {
        "leads": s[lead_col], "sales": None, "revenue": None}, lead_basis


def analyze(inp):
    import pandas as pd
    paths = inp.get("paths") or {}
    brand_terms = [t for t in (inp.get("brand_terms") or []) if t]
    brand_rx = brand_regex(brand_terms)
    gaps, sources, evidence, actions, limits = [], [], [], [], []

    def ev(kind, ref, note):
        eid = "SE-%03d" % (len(evidence) + 1)
        evidence.append({"id": eid, "kind": kind, "ref": ref, "note": note})
        return eid

    def act(**a):
        a["id"] = "S-%03d" % (len(actions) + 1)
        actions.append(a)

    num = lambda df, cols: df.assign(**{c: pd.to_numeric(df[c], errors="coerce").fillna(0.0) for c in cols if c in df.columns})
    G = ["clicks", "impressions", "posw"]
    qp = num(read_csv(paths, "gsc_qp", ["query", "page"] + G), G)
    gl = num(read_csv(paths, "ga4_landing", ["landing_page", "month"] + GA4_METRICS), GA4_METRICS)
    gd = num(read_csv(paths, "ga4_daily", ["date", "device"] + GA4_METRICS), GA4_METRICS)
    gc = num(read_csv(paths, "ga4_city", ["city"] + GA4_METRICS), GA4_METRICS)
    gld = num(read_csv(paths, "ga4_landing_device", ["landing_page", "device"] + GA4_METRICS), GA4_METRICS)
    glc = num(read_csv(paths, "ga4_landing_city", ["landing_page", "city"] + GA4_METRICS), GA4_METRICS)
    gpaths = num(read_csv(paths, "ga4_paths", ["source", "landing_page", "step", "from_page", "to_page", "sessions", "conversions"]), ["sessions", "conversions", "step"])
    read_csv(paths, "ga4_events")  # exported for the past agent; removed here so no temp file is left behind

    has_ga4 = bool(len(gl) and gl["sessions"].sum() > 0)
    has_gsc = bool(len(qp) and qp["impressions"].sum() > 0)
    limits.append("Search Console and GA4 cannot be joined at the level of an individual visitor: the join is at landing page and date-window level. A cluster's sessions and conversions are those of the landing pages its queries mostly lead to.")
    if not has_ga4:
        gaps.append("GA4 has no stored Organic Search sessions — the SEO to Conversion table is empty and no conversion rate can be computed.")
    else:
        sources.append("ga4")
    if not has_gsc:
        gaps.append("Search Console is not connected — landing pages cannot be tied to query clusters or clicks.")
    else:
        sources.append("gsc")
    tot = gl[GA4_METRICS].sum().to_dict() if has_ga4 else {m: 0.0 for m in GA4_METRICS}
    basis, method, valuer, lead_basis = value_model(inp.get("business_value"), tot)
    cur = (inp.get("business_value") or {}).get("currency") or "INR"
    out = {"has_conversions": bool(tot.get("key_events", 0) > 0), "value_basis": basis if has_ga4 else "none", "value_method": method if has_ga4 else "No GA4 data — nothing to value.",
           "lead_basis": lead_basis if has_ga4 else None, "currency": cur, "window": {"from": gd["date"].min() if len(gd) else None, "to": gd["date"].max() if len(gd) else None}}
    if not has_ga4:
        sheet = None
        if inp.get("sales_sheet"):
            from scm.sales.sheet import analyse_sheet
            sheet = analyse_sheet(inp["sales_sheet"], [])
            sheet.pop("by_page", None)
        out.update({"table": [], "quadrants": {"high_traffic_low_cvr": [], "low_traffic_high_cvr": []}, "assisted": {"available": False, "reason": "No GA4 data is stored."}, "by_device": [], "by_location": [],
                    "by_cluster": [], "by_intent": [], "totals": {}, "sheet": sheet, "limits": limits, "actions": [], "evidence": [], "coverage": {"sources": sources, "gaps": gaps}})
        return out

    # ───────────── query → cluster → page ─────────────
    qp["page"] = qp["page"].map(norm_path)
    qq = qp[qp["query"] != ""].groupby(["query", "page"], as_index=False)[G].sum()
    pg_clicks = qp.groupby("page")["clicks"].sum().to_dict()
    q = qq.groupby("query", as_index=False)[G].sum().sort_values("impressions", ascending=False)
    seeds = inp.get("seeds") or {}
    if not seeds and inp.get("is_demo"):
        from scm import demoworld
        for k in demoworld.keywords():
            if k["kw_type"] != "brand":
                seeds.setdefault(k["cluster"], []).append(k["keyword"])
    cmap = cluster_queries(q["query"].tolist(), seeds, brand_terms, 3000) if len(q) else {}
    qq = qq.assign(cluster=qq["query"].map(cmap).fillna("other"), intent=qq["query"].map(lambda s: intent_of(s, brand_rx)))
    pc_ = qq.groupby(["page", "cluster"], as_index=False)[["clicks", "impressions"]].sum().sort_values(["clicks", "impressions"], ascending=False).drop_duplicates("page")
    page_cluster = pc_.set_index("page")["cluster"].to_dict()
    pi = qq.groupby(["page", "intent"], as_index=False)[["impressions"]].sum().sort_values("impressions", ascending=False).drop_duplicates("page")
    page_intent = pi.set_index("page")["intent"].to_dict()
    page_kws = {p: g.sort_values("clicks", ascending=False)["query"].head(3).tolist() for p, g in qq.groupby("page")}
    if has_gsc:
        log("%d queries mapped to %d clusters; %d landing pages carry a cluster" % (len(q), len(set(cmap.values())), len(page_cluster)))

    # ───────────── flows per landing page ─────────────
    flow = {}
    if len(gpaths) and gpaths["sessions"].sum() > 0:
        for c in ("landing_page", "from_page", "to_page"):
            gpaths[c] = gpaths[c].map(norm_path)
        s1 = gpaths[(gpaths["step"] == 1)].groupby(["landing_page", "to_page"], as_index=False)[["sessions", "conversions"]].sum()
        for lp, g in s1.groupby("landing_page"):
            total = g["sessions"].sum()
            onward = g[(g["to_page"] != "(exit)") & (g["to_page"] != lp)].sort_values("sessions", ascending=False)
            ex = g[g["to_page"] == "(exit)"]["sessions"].sum()
            n0 = onward.iloc[0] if len(onward) else None
            flow[lp] = {"exit_rate": rate(ex, total), "next_page": n0["to_page"] if n0 is not None else None, "next_share": rate(n0["sessions"], total) if n0 is not None else None,
                        "next_cvr": rate(n0["conversions"], n0["sessions"]) if n0 is not None else None}
        srcs = set(gpaths["source"].str.lower())
        out["paths_source"] = "bigquery" if all("bigquery" in s for s in srcs) else "reconstructed"
        limits.append("On-site paths are %s." % ("exact (GA4 BigQuery export)" if out["paths_source"] == "bigquery" else "reconstructed from landing-page and next-page aggregates — an approximation, so the ‘where they went’ part of each reason is indicative"))
    else:
        out["paths_source"] = "none"
        gaps.append("No page-to-page rows are stored, so the reasons cannot say where visitors went after landing.")

    # ───────────── landing-page table ─────────────
    gl["landing_page"] = gl["landing_page"].map(norm_path)
    land = gl.groupby("landing_page", as_index=False)[GA4_METRICS].sum()
    land = land[(land["landing_page"] != "") & (land["sessions"] > 0)].sort_values("sessions", ascending=False)
    site = ga4_block(tot)
    site_cvr = site["cvr"]
    gld["landing_page"] = gld["landing_page"].map(norm_path)
    dev_by = {}
    for (lp, d), g in gld.groupby(["landing_page", "device"]):
        dev_by.setdefault(lp, {})[d] = ga4_block(g[GA4_METRICS].sum().to_dict())

    sheet = None
    if inp.get("sales_sheet"):
        from scm.sales.sheet import analyse_sheet
        sheet = analyse_sheet(inp["sales_sheet"], land["landing_page"].tolist())
        log("Sales sheet %s: %d rows, columns used %s, %d joined to landing pages" % (sheet["filename"], sheet["rows"], sheet["columns_used"], sheet["joined_rows"]))
        limits.extend("Sales sheet — " + n_ for n_ in sheet["notes"])
        sources.append("sales sheet (%s)" % sheet["filename"])
    by_sheet = (sheet or {}).get("by_page") or {}

    rows = []
    sess_all = land["sessions"]
    hi = float(sess_all[sess_all >= 30].quantile(0.66)) if (sess_all >= 30).sum() >= 3 else None
    med = float(sess_all[sess_all >= 30].median()) if (sess_all >= 30).sum() >= 3 else None
    for x in land.to_dict("records"):
        lp = x["landing_page"]
        b = ga4_block(x)
        v = valuer(x)
        f = flow.get(lp, {})
        intent = page_intent.get(lp)
        kws = page_kws.get(lp, [])
        d = dev_by.get(lp, {})
        mob, desk = d.get("mobile"), d.get("desktop")
        rel = safe_div(b["cvr"], site_cvr) if (b["cvr"] is not None and site_cvr) else None
        # reasoning from the flow (an inference from aggregates — labelled so)
        why = []
        if kws:
            why.append("Visitors arrive on %s queries such as “%s”" % (intent or "unclassified", "”, “".join(kws[:2])))
        else:
            why.append("No Search Console query is tied to this page (hidden queries or not connected)")
        if f.get("exit_rate") is not None:
            why.append("%s of sessions end on the page without a second view" % P(f["exit_rate"], 0))
        if f.get("next_page"):
            why.append("the most common next step is %s (%s of sessions%s)" % (f["next_page"], P(f["next_share"], 0), (", which then converts at %s" % P(f["next_cvr"])) if f.get("next_cvr") is not None else ""))
        if b["cvr"] is not None and site_cvr:
            why.append("the page converts at %s against the site's %s" % (P(b["cvr"], 2), P(site_cvr, 2)))
        missing, action = None, None
        mob_gap = bool(mob and desk and mob["cvr"] is not None and desk["cvr"] and (mob["sessions"] or 0) >= 50 and mob["cvr"] < 0.5 * desk["cvr"] and (mob["sessions"] or 0) > (desk["sessions"] or 0))
        if rel is not None and rel < 0.5:
            if intent == "informational" and (f.get("exit_rate") or 0) >= 0.6:
                missing, action = "no clear next step for a reader who came for an answer", "Add a visible onward link from the answer to the matching product / enquiry page; keep the article for reach, do not judge it on direct conversions alone."
            elif intent in ("transactional", "commercial"):
                missing, action = "buying-intent traffic that is not being closed — form friction, weak proof or no price at the point of action", "Put the enquiry action and proof (price, reviews, warranty) in the first screen and shorten the form to the fields sales really needs."
            else:
                missing, action = "the page does not lead towards an enquiry", "Add one primary call to action matched to the queries that land here."
        elif rel is not None and rel >= 1.5 and (b["key_events"] or 0) >= 3:
            missing, action = None, "This page sells: give it more organic traffic — more supporting content, internal links and a striking-distance push for its queries."
        elif rel is not None:
            action = "Hold: converting in line with the site."
        if mob_gap:
            why.append("mobile converts at %s against %s on desktop while carrying most of the sessions" % (P(mob["cvr"], 2), P(desk["cvr"], 2)))
            missing = (missing + "; " if missing else "") + "mobile friction (form, speed or layout)"
            action = (action or "") + " Test the page and its form on a mid-range phone and fix what slows or blocks completion."
        if missing:
            why.append("what is missing: " + missing)
        sh = by_sheet.get(lp)
        row = {"cluster": page_cluster.get(lp), "keyword_group": kws, "landing_page": lp, "intent": intent, "clicks": r(pg_clicks.get(lp), 0) if lp in pg_clicks else None,
               "sessions": b["sessions"], "engaged_sessions": b["engaged_sessions"], "engagement_rate": b["engagement_rate"], "key_events": b["key_events"], "cvr": b["cvr"],
               "leads": r(v["leads"], 1), "sales": r(v["sales"], 2), "revenue": r(v["revenue"], 0), "value_per_session": r(safe_div(v["revenue"], x["sessions"]), 2) if v["revenue"] is not None else None,
               "value_basis": basis, "cvr_vs_site": r(rel, 2), "exit_rate": f.get("exit_rate"), "next_page": f.get("next_page"), "next_cvr": f.get("next_cvr"),
               "mobile_cvr": mob["cvr"] if mob else None, "desktop_cvr": desk["cvr"] if desk else None,
               "sheet_leads": sh["leads"] if sh else None, "sheet_sales": sh["sales"] if sh else None, "sheet_revenue": sh["revenue"] if sh else None,
               "reasoning": "; ".join(why) + ".", "reasoning_basis": "inferred from aggregates", "action": (action or "Not enough conversions to judge — keep measuring.").strip()}
        rows.append(row)
    out["table"] = rows[:60]
    out["table_rows_total"] = len(rows)
    ev_ga = ev("ga4", "ga4_rows where channel = 'Organic Search' grouped by landing_page", "%d landing pages, %s sessions, %s key events" % (len(rows), N(tot["sessions"]), N(tot["key_events"])))
    ev_gsc = ev("gsc", "gsc_rows grouped by query and page (search_type = web)", "queries and clicks per landing page; cluster = the cluster with most clicks to the page") if has_gsc else None
    ev_flow = ev("ga4", "ga4_paths step 1 by landing page (%s)" % out["paths_source"], "exit share and next page per landing page") if flow else None
    ids = lambda *x: [i for i in x if i]

    def agg(key_fn, label):
        buckets = {}
        for x in land.to_dict("records"):
            k = key_fn(x["landing_page"])
            a = buckets.setdefault(k, dict({m: 0.0 for m in GA4_METRICS}, clicks=0.0, pages=0))
            for m in GA4_METRICS:
                a[m] += x[m]
            a["clicks"] += pg_clicks.get(x["landing_page"], 0.0)
            a["pages"] += 1
        res = []
        for k, a in buckets.items():
            b, v = ga4_block(a), valuer(a)
            res.append({label: k or "not mapped to a query cluster", "pages": a["pages"], "clicks": r(a["clicks"], 0), "sessions": b["sessions"], "engaged_sessions": b["engaged_sessions"], "key_events": b["key_events"], "cvr": b["cvr"],
                        "leads": r(v["leads"], 1), "sales": r(v["sales"], 2), "revenue": r(v["revenue"], 0), "value_per_session": r(safe_div(v["revenue"], a["sessions"]), 2) if v["revenue"] is not None else None,
                        "share_of_sessions": rate(a["sessions"], tot["sessions"]), "share_of_key_events": rate(a["key_events"], tot["key_events"]), "cvr_vs_site": r(safe_div(b["cvr"], site_cvr), 2) if b["cvr"] is not None else None})
        return sorted(res, key=lambda z: -(z["sessions"] or 0))
    out["by_cluster"] = agg(lambda p: page_cluster.get(p), "cluster")[:40]
    out["by_intent"] = agg(lambda p: page_intent.get(p), "intent")

    def split(df, key, top=None):
        res = []
        g = df.groupby(key, as_index=False)[GA4_METRICS].sum().sort_values("sessions", ascending=False)
        for x in (g.head(top) if top else g).to_dict("records"):
            b, v = ga4_block(x), valuer(x)
            res.append({key: x[key] or "(not set)", "sessions": b["sessions"], "engaged_sessions": b["engaged_sessions"], "key_events": b["key_events"], "cvr": b["cvr"], "leads": r(v["leads"], 1), "sales": r(v["sales"], 2),
                        "revenue": r(v["revenue"], 0), "share_of_sessions": rate(x["sessions"], tot["sessions"]), "share_of_key_events": rate(x["key_events"], tot["key_events"])})
        return res
    out["by_device"] = split(gd, "device")
    out["by_location"] = [dict(x, location=x.pop("city")) for x in split(gc, "city", 20)]
    tv = valuer(tot)
    out["totals"] = dict(site, clicks=r(sum(pg_clicks.values()), 0) if has_gsc else None, leads=r(tv["leads"], 1), sales=r(tv["sales"], 2), revenue=r(tv["revenue"], 0),
                         value_per_session=r(safe_div(tv["revenue"], tot["sessions"]), 2) if tv["revenue"] is not None else None)

    # ───────────── quadrants ─────────────
    q_hi = [x for x in rows if hi and x["sessions"] >= hi and (x["cvr"] is None or (site_cvr and x["cvr"] < 0.5 * site_cvr))]
    q_lo = [x for x in rows if med and x["sessions"] < med and (x["key_events"] or 0) >= 3 and site_cvr and (x["cvr"] or 0) >= 1.5 * site_cvr]
    slim = lambda x: {k: x[k] for k in ("landing_page", "cluster", "intent", "sessions", "key_events", "cvr", "cvr_vs_site", "revenue", "exit_rate", "reasoning", "action")}
    out["quadrants"] = {"high_traffic_low_cvr": [slim(x) for x in q_hi[:12]], "low_traffic_high_cvr": [slim(x) for x in sorted(q_lo, key=lambda x: -(x["cvr"] or 0))[:12]],
                        "rules": {"high_traffic": ("sessions ≥ %s (top third of landing pages with 30+ sessions)" % N(hi)) if hi else "not computed — fewer than three landing pages with 30+ sessions",
                                  "low_cvr": "conversion rate under half the site's organic rate (%s)" % P(site_cvr, 2), "low_traffic": ("sessions under the median (%s)" % N(med)) if med else "not computed",
                                  "high_cvr": "conversion rate at least 1.5x the site's, with 3+ key events"}}

    # ───────────── assisted ─────────────
    if sheet and sheet.get("assisted"):
        out["assisted"] = sheet["assisted"]
    else:
        out["assisted"] = {"available": False, "reason": "Assisted conversions (organic as the first touch, another channel closing) need user-level touch-point data: GA4's attribution paths / BigQuery export, or a sales sheet "
                           "with both a first-touch and a last-touch source column. The stored GA4 rows are session-level aggregates by channel, so only conversions inside an organic session are counted here — organic's assisting role is not measured."}
        limits.append("Assisted conversions are not measured: only key events fired inside an Organic Search session are counted, which understates organic's contribution where another channel closes.")
    if sheet:
        sh = dict(sheet)
        sh.pop("by_page", None)
        out["sheet"] = sh
    else:
        out["sheet"] = None
    if basis == "assumed":
        limits.append("Sales and revenue are assumed from the brief's business values, not measured: " + method)
    elif basis == "none":
        limits.append(method)
    limits.append("Leads are %s." % lead_basis)
    limits.append("GA4 reports can be thresholded for small counts, and Search Console hides some queries: small rows and query-level clicks are lower bounds.")
    out["limits"] = limits
    if not out["has_conversions"]:
        gaps.append("GA4 recorded no key event for Organic Search sessions — conversion rate, leads, sales and revenue are not available until a key event is configured.")

    # ───────────── actions ─────────────
    for x in q_hi[:5]:
        est = None
        if site_cvr and x["cvr"] is not None:
            est = max(0.0, x["sessions"] * (0.5 * site_cvr - x["cvr"]))  # key events gained if the page reached half the site rate
        act(title="Convert the traffic %s already has" % x["landing_page"],
            detail="%s organic sessions and %s key events: a conversion rate of %s against the site's %s. %s" % (N(x["sessions"]), N(x["key_events"]), P(x["cvr"], 2), P(site_cvr, 2), x["reasoning"]),
            how_to="1. Open %s on a phone and a desktop as a visitor arriving from “%s” would: note what the first screen offers and how many taps the enquiry takes.\n"
                   "2. %s\n"
                   "3. Add proof next to the action: price or price range, review score, warranty or delivery promise — whatever the page currently makes the visitor hunt for.\n"
                   "4. Keep the form to name, phone and one qualifying field; move everything else to the follow-up call.\n"
                   "5. Ask the developer to fire a GA4 event on the new action and on form start, so drop-off between the two is visible.\n"
                   "6. Compare the page's conversion rate over the four weeks after the change with %s." % (x["landing_page"], (x.get("keyword_group") or ["its main query"])[0] if isinstance(x.get("keyword_group"), list) and x.get("keyword_group") else "its main query", x["action"], P(x["cvr"], 2)),
            workstream="conversion", owner="designer", page=x["landing_page"], cluster=x["cluster"], keywords=[], effort_hours=6,
            impact={"metric": "key events per window analysed, if the page reached half the site's conversion rate", "value": r(est, 0), "low": r((est or 0) * 0.4, 0), "high": r(est, 0), "basis": "estimated"} if est else None,
            priority=1, journey_stage="decision" if x["intent"] == "transactional" else "consideration", evidence_ids=ids(ev_ga, ev_flow))
    for x in sorted(q_lo, key=lambda x: -(x["cvr"] or 0))[:5]:
        act(title="Send more organic traffic to %s — it sells" % x["landing_page"],
            detail="Only %s organic sessions but a conversion rate of %s, %sx the site's %s (%s key events). Cluster: %s." % (N(x["sessions"]), P(x["cvr"], 2), x["cvr_vs_site"], P(site_cvr, 2), N(x["key_events"]), x["cluster"] or "not mapped"),
            how_to="1. List the queries this page already shows for in Search Console (Performance → Pages → this URL → Queries) and pick those in positions 4-20.\n"
                   "2. Strengthen the page for those queries: add the sections and questions the top results cover, keep the enquiry action where it is.\n"
                   "3. Add internal links to it from the site's highest-traffic related pages%s, with the target query as anchor text.\n"
                   "4. Plan two supporting articles for the cluster “%s” that link to this page as their next step.\n"
                   "5. Track sessions and key events for the page monthly; the aim is more sessions at the same conversion rate." % (
                       (" (for example %s)" % rows[0]["landing_page"]) if rows and rows[0]["landing_page"] != x["landing_page"] else "", x["cluster"] or "its topic"),
            workstream="content", owner="seo", page=x["landing_page"], cluster=x["cluster"], keywords=[], effort_hours=8,
            impact={"metric": "conversion rate of added organic sessions", "value": x["cvr"], "basis": "observed"}, priority=2, journey_stage="decision", evidence_ids=ids(ev_ga, ev_gsc))
    devs = [d for d in out["by_device"] if d["cvr"] is not None and (d["sessions"] or 0) >= 200]
    if len(devs) >= 2:
        best, worst = max(devs, key=lambda d: d["cvr"]), min(devs, key=lambda d: d["cvr"])
        if worst["cvr"] < 0.6 * best["cvr"] and (worst["share_of_sessions"] or 0) >= 0.3:
            gain = worst["sessions"] * (best["cvr"] - worst["cvr"]) * 0.5
            act(title="Close the %s conversion gap" % worst["device"],
                detail="%s carries %s of organic sessions and converts at %s; %s converts at %s. Closing half the gap is worth about %s key events over the window analysed." % (
                    worst["device"].capitalize(), P(worst["share_of_sessions"], 0), P(worst["cvr"], 2), best["device"], P(best["cvr"], 2), N(gain)),
                how_to="1. Run the three highest-traffic organic landing pages through the enquiry journey on a mid-range %s device on a mobile connection; record every point of friction (slow first paint, sticky banners over the button, long forms, keyboard type on phone fields).\n"
                       "2. Make the primary action a sticky button on small screens and use tel: / WhatsApp links where a call is the real next step.\n"
                       "3. Set input types (tel, email) and autocomplete attributes on the form so the device fills it in.\n"
                       "4. Fix the largest speed problem the technical agent reports for these templates.\n"
                       "5. Compare %s conversion rate four weeks after the release with %s." % (worst["device"], worst["device"], P(worst["cvr"], 2)),
                workstream="conversion", owner="developer", effort_hours=12,
                impact={"metric": "key events per window analysed", "value": r(gain, 0), "low": r(gain * 0.4, 0), "high": r(gain * 2, 0), "basis": "estimated"}, priority=2, journey_stage="decision", evidence_ids=ids(ev_ga))
    if not out["has_conversions"]:
        act(title="Configure a GA4 key event for the enquiry or purchase",
            detail="%s organic sessions and no key event: nothing in the SEO to Conversion table can be judged until the conversion is tracked." % N(tot["sessions"]),
            how_to="1. In GA4: Admin → Data display → Events → find the event fired by the form submit, booking, call click or purchase and switch on ‘Mark as key event’.\n2. If no such event exists, ask the developer to send generate_lead on a successful form submission (not on button click).\n3. Check it in GA4 DebugView, wait 48 hours, then run this agent again.",
            workstream="tracking", owner="developer", effort_hours=3, impact=None, priority=1, evidence_ids=ids(ev_ga))
    sheet_ok = bool(sheet and sheet.get("joinable") and sheet.get("has_outcome"))
    if basis != "observed" and not sheet_ok:
        act(title="Replace assumed sales values with real outcomes",
            detail="Leads are measured in GA4, but sales and revenue %s. A sales or enquiry sheet with a landing-page column would make them observed%s." % (
                "are not available" if basis == "none" else "are assumed from the brief's lead-to-sale rate and order value", "" if not sheet else " — the uploaded sheet could not be used for this (see limits)"),
            how_to="1. Export enquiries / orders from the CRM for the same period with these columns: date, source or channel, landing page URL (the page the form was submitted from), status (won / lost / open) and order value.\n"
                   "2. If the CRM does not store the landing page, ask the developer to add hidden form fields capturing the page URL and the first landing page of the session.\n"
                   "3. Upload the sheet in the brief (Sales sheet) and run this agent again — it will join it to landing pages and report sales and revenue per cluster as observed.",
            workstream="tracking", owner="seo", effort_hours=4, impact=None, priority=3, evidence_ids=[])
    out["actions"], out["evidence"] = actions, evidence
    out["coverage"] = {"sources": sources, "gaps": gaps}
    return out
