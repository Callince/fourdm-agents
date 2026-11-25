import re

from scm.util import safe_div


def r(x, n=0):
    try:
        if x is None:
            return None
        v = float(x)
        return None if v != v else (int(round(v)) if n == 0 else round(v, n))
    except Exception:
        return None


N = lambda v: "{:,}".format(int(round(v))) if v is not None else "—"
PC = lambda v, d=0: ("%+." + str(d) + "f%%") % (v * 100) if v is not None else "—"
P = lambda v, d=1: ("%." + str(d) + "f%%") % (v * 100) if v is not None else "—"

KPI_WORDS = [
    ("non_brand_clicks", r"non[- ]?brand"),
    ("sov_pct", r"share of voice|\bsov\b|visibility share"),
    ("revenue", r"revenue|turnover"),
    ("sales", r"\bsales?\b|orders?|purchases?|bookings? paid"),
    ("leads", r"enquir|inquir|leads?|form fills?|sign[- ]?ups?|test[- ]?rides?|bookings?|appointments?|quotes?|calls?"),
    ("organic_sessions", r"sessions?|traffic|visits?|visitors?"),
    ("non_brand_clicks", r"clicks?"),
]
LABEL = {"non_brand_clicks": "Non-brand organic clicks", "organic_sessions": "Organic sessions", "leads": "Organic leads", "sales": "Sales from organic", "revenue": "Revenue from organic",
         "sov_pct": "Share of voice", "named_keywords": "Priority keywords in the top 3"}
ORDER = ["revenue", "sales", "leads", "non_brand_clicks", "organic_sessions", "sov_pct", "named_keywords"]


def parse_objective(text):
    """Percentages written in the objective, each tied to the KPI its clause talks about. → ({kpi: pct}, [kpi in order of first mention])"""
    pcts, mentions = {}, []
    low = (text or "").lower()
    for clause in re.split(r",|;|\band\b|\.\s", low):
        kpi = next((k for k, rx in KPI_WORDS if re.search(rx, clause)), None)
        if kpi and kpi not in mentions:
            mentions.append(kpi)
        m = re.search(r"(\d+(?:\.\d+)?)\s?(%|percent|per cent)", clause)
        if m and kpi and kpi not in pcts and not re.search(r"top\s?\d", clause[: m.start()][-12:]):
            pcts[kpi] = float(m.group(1)) / 100.0
    return pcts, mentions


def ramp(n):
    """Share of the planned uplift in place by each campaign month — technical fixes land first, content next, authority last.
    A planning assumption, not a measurement."""
    out = []
    cl = lambda v: max(0.0, min(1.0, v))
    for i in range(1, n + 1):
        tech = cl(i / max(1.0, 0.34 * n))
        content = cl((i - 0.17 * n) / max(1.0, 0.6 * n))
        auth = cl((i - 0.4 * n) / max(1.0, 0.6 * n))
        if i == n:
            tech = content = auth = 1.0
        out.append({"technical": round(tech, 3), "content": round(content, 3), "authority": round(auth, 3), "share": round(0.25 * tech + 0.45 * content + 0.30 * auth, 3)})
    return out


def plan(inp):
    objective = (inp.get("objective") or "").strip().rstrip(".")
    targets = inp.get("targets") or {}
    months = [m for m in (inp.get("months") or []) if m]
    n = len(months)
    bv = inp.get("business_value") or {}
    cur = bv.get("currency") or "INR"
    past = inp.get("past") or {}
    base = past.get("baseline") or {}
    has_past = bool(past.get("has_data"))
    uni = inp.get("universe") or {}
    gaps, assumptions, sources = [], [], []
    if not has_past:
        gaps.append("No baseline: the past assessment has no Search Console / GA4 data, so targets are restated but cannot be tested or broken down against where the brand stands today.")
    else:
        sources.append("past assessment (Search Console + GA4 baseline: %s)" % ", ".join(base.get("months") or []))
    if not uni.get("available_clicks"):
        gaps.append("No category universe (the brand agent had no keyword-volume source), so the targets cannot be tested against the size of the market.")
    else:
        sources.append("brand agent universe (%s keywords, %s clicks available a month — third-party estimate)" % (N(uni.get("keywords")), N(uni.get("available_clicks"))))
    if not n:
        gaps.append("The brief has no campaign start / end date, so there are no monthly milestones.")
    pcts, mentions = parse_objective(objective)

    # seasonality index by calendar month (1.0 = average month)
    season, season_src = {}, None
    for s in inp.get("seasonality") or []:
        try:
            season[int(str(s.get("month"))[-2:])] = float(s.get("index"))
        except Exception:
            pass
    if len(season) == 12:
        season_src = inp.get("seasonality_source") or "category demand (brand agent)"
    else:
        season = {}
    if not season:
        assumptions.append("No seasonality is applied (no category demand curve is available, and the brand's own history mixes season with its own growth): every campaign month is planned on the same baseline.")
    else:
        assumptions.append("Seasonality by calendar month comes from %s." % season_src)
    s_of = lambda month: season.get(int(month[5:7]), 1.0) if season else 1.0
    base_months = base.get("months") or []
    s_base = (sum(s_of(m) for m in base_months) / len(base_months)) if (base_months and season) else 1.0
    rp = ramp(n) if n else []
    if n:
        assumptions.append("Ramp: %s of the uplift is assumed in place by the end of month 1, %s by the mid-point and 100%% in the final month — technical fixes first, content next, authority last. A planning assumption." % (
            P(rp[0]["share"], 0), P(rp[max(0, (n + 1) // 2 - 1)]["share"], 0)))

    # ───────────── baselines ─────────────
    lead_base = base.get("leads") if (base.get("leads") or 0) > 0 else base.get("key_events")
    l2s, aov, lead_value = bv.get("lead_to_sale_pct"), bv.get("aov"), bv.get("lead_value")
    sales_base, sales_basis = (None, None)
    rev_base, rev_basis = (base.get("revenue"), "observed") if (base.get("revenue") or 0) > 0 else (None, None)
    if lead_base is not None and l2s:
        sales_base, sales_basis = lead_base * l2s / 100.0, "assumed"
    if rev_base is None and lead_base is not None:
        if sales_base is not None and aov:
            rev_base, rev_basis = sales_base * aov, "assumed"
        elif lead_value:
            rev_base, rev_basis = lead_base * lead_value, "assumed"
    named = inp.get("named") or []
    named_kw = [str(k) for k in (targets.get("named_keywords") or []) if k]
    pos_by = {str(x.get("keyword", "")).lower(): x.get("position") for x in named}
    in_top3 = sum(1 for k in named_kw if pos_by.get(k.lower()) is not None and pos_by[k.lower()] <= 3.5) if has_past else None
    DEF = {
        "non_brand_clicks": (base.get("non_brand_clicks"), "clicks / month", "Search Console: clicks on queries that do not contain a brand term, monthly", "observed"),
        "organic_sessions": (base.get("sessions"), "sessions / month", "GA4: sessions where the session default channel group is Organic Search, monthly", "observed"),
        "leads": (lead_base, "leads / month", "GA4: key events (enquiry / lead events) in Organic Search sessions, monthly", "observed"),
        "sales": (sales_base, "sales / month", "Sales sheet or CRM joined to organic landing pages; until then leads × the brief's lead-to-sale rate", sales_basis or "assumed"),
        "revenue": (rev_base, "%s / month" % cur, "GA4 e-commerce revenue for Organic Search, or sales × order value from the brief", rev_basis or "assumed"),
        "sov_pct": ((uni.get("brand_share") * 100.0) if uni.get("brand_share") is not None else None, "% of available category clicks", "Competitive agent: brand's share of estimated clicks across the category keyword set, priced with the brand's own CTR curve", "estimated"),
        "named_keywords": (in_top3, "of %d keywords" % len(named_kw), "Search Console average position (28 days) for the named keywords; top 3 = position ≤ 3.5", "observed"),
    }
    raw = {"non_brand_clicks": targets.get("non_brand_clicks"), "organic_sessions": targets.get("organic_sessions"), "leads": targets.get("leads"), "sales": targets.get("sales"),
           "revenue": targets.get("revenue"), "sov_pct": targets.get("sov_pct"), "named_keywords": len(named_kw) if named_kw else None}
    keys = [k for k in ORDER if raw.get(k) is not None or k in pcts]
    if not keys:
        gaps.append("The brief sets no numeric target and the objective names no percentage, so there is nothing to break down by month — the KPIs below carry baselines only.")
        keys = [k for k in ("non_brand_clicks", "organic_sessions", "leads") if DEF[k][0] is not None] or ["non_brand_clicks", "organic_sessions", "leads"]

    # quick-win supply per month from the past assessment (estimates)
    kwc = past.get("keywords") or {}
    strike_pot = sum((s.get("potential_clicks_90d") or 0) for s in (kwc.get("striking") or [])) / 3.0 if kwc.get("striking") else None
    days = (past.get("window") or {}).get("days") or None
    low_pot = (sum((s.get("missed_clicks") or 0) for s in (kwc.get("low_ctr") or [])) * 30.0 / days) if (kwc.get("low_ctr") and days) else None
    supply = (strike_pot or 0) + (low_pot or 0) if (strike_pot is not None or low_pot is not None) else None
    cvr = base.get("cvr")
    hist = [m for m in (past.get("monthly") or []) if not m.get("partial")]

    def best_past(series_key):
        """Largest change the brand has achieved over a span as long as the campaign, on 3-month rolling averages."""
        v = [m.get(series_key) for m in hist]
        if n < 1 or len(v) < n + 4 or any(x is None for x in v):
            return None
        roll = [sum(v[i - 2:i + 1]) / 3.0 for i in range(2, len(v))]
        ch = [safe_div(roll[i + n] - roll[i], roll[i]) for i in range(0, len(roll) - n)]
        ch = [c for c in ch if c is not None]
        return max(ch) if ch else None
    SERIES = {"non_brand_clicks": "non_brand_clicks", "organic_sessions": "sessions", "leads": "key_events"}

    kpis = []
    for k in keys:
        b, unit, measure, basis = DEF[k]
        T, src, reading = raw.get(k), "brief target", None
        level = k in ("sov_pct", "named_keywords")
        b0 = (b / s_base) if (b is not None and not level and s_base) else b
        bau = [(b0 * s_of(m) if not level else b0) if b0 is not None else None for m in months]
        if T is None and k in pcts and b is not None:
            T, src = (bau[-1] if bau else b) * (1 + pcts[k]), "objective text (%s on the baseline)" % PC(pcts[k])
            reading = "monthly figure in the final campaign month"
        elif T is None and k in pcts:
            src = "objective text (%s) — no baseline to apply it to" % PC(pcts[k])
        monthly, total_reading = [], False
        if T is not None and not level and n:
            if b is not None and reading is None:
                gm, gt = safe_div(T - (bau[-1] or b), (bau[-1] or b)), safe_div(T - sum(bau), sum(bau))
                if k in pcts and gm is not None and gt is not None:
                    total_reading = abs(gt - pcts[k]) < abs(gm - pcts[k])
                elif gm is not None and gt is not None:
                    total_reading = not (-0.2 <= gm <= 3.0) and (-0.2 <= gt <= 3.0)
                reading = "total across the %d campaign months" % n if total_reading else "monthly figure in the final campaign month"
                assumptions.append("%s target of %s is read as the %s (the brief does not say which; this reading is the one closer to %s)." % (
                    LABEL[k], N(T), reading, ("the %s named in the objective" % PC(pcts[k])) if k in pcts else "a plausible change on the baseline"))
            elif reading is None:
                reading = "monthly figure in the final campaign month (assumed — there is no baseline to test the reading against)"
        if T is not None and n:
            if b0 is None:
                monthly = [{"month": m, "target": None, "bau": None} for m in months]
                monthly[-1]["target"] = r(T, 1 if level else 0)
            elif level:
                monthly = [{"month": m, "target": r(b0 + (T - b0) * rp[i]["share"], 1 if k == "sov_pct" else 0), "bau": r(b0, 1 if k == "sov_pct" else 0)} for i, m in enumerate(months)]
            elif total_reading:
                U = safe_div(T - sum(bau), sum(x["share"] for x in rp)) or 0.0
                monthly = [{"month": m, "target": r(bau[i] + U * rp[i]["share"]), "bau": r(bau[i])} for i, m in enumerate(months)]
            else:
                monthly = [{"month": m, "target": r(bau[i] + (T - bau[-1]) * rp[i]["share"]), "bau": r(bau[i])} for i, m in enumerate(months)]
        final = monthly[-1]["target"] if monthly else T
        final_bau = monthly[-1]["bau"] if monthly else b
        g_req = safe_div((final or 0) - (final_bau or 0), final_bau) if (final is not None and final_bau) else None
        row = {"key": k, "kpi": LABEL[k], "baseline": r(b, 1 if k == "sov_pct" else 0), "target": r(T, 1 if k == "sov_pct" else 0) if T is not None else None, "unit": unit, "monthly": monthly, "measure": measure,
               "basis": basis if b is not None else "none", "target_source": src if T is not None or k in pcts else None, "target_reading": reading if not level else "level reached by the final campaign month",
               "final_month_target": final, "final_month_bau": final_bau, "required_growth": round(g_req, 4) if g_req is not None else None,
               "campaign_total_target": r(sum(x["target"] for x in monthly)) if (monthly and not level and all(x["target"] is not None for x in monthly)) else None,
               "campaign_total_bau": r(sum(x["bau"] for x in monthly)) if (monthly and not level and all(x["bau"] is not None for x in monthly)) else None}
        # ── feasibility of this KPI ──
        verdict, why, need_txt = None, [], []
        if T is None:
            why.append("%s: no target is set." % LABEL[k])
        elif b is None:
            why.append("%s: target %s, but there is no baseline — not testable." % (LABEL[k], N(T)))
        else:
            need = (final or 0) - (final_bau or 0)
            hb = best_past(SERIES[k]) if k in SERIES else None
            row["best_past_change_same_span"] = round(hb, 4) if hb is not None else None
            req_share = safe_div(final, uni.get("available_clicks")) if (k == "non_brand_clicks" and uni.get("available_clicks")) else ((T / 100.0) if k == "sov_pct" else None)
            row["required_share_of_available_clicks"] = round(req_share, 4) if req_share is not None else None
            sup = supply if k in ("non_brand_clicks", "organic_sessions") else (supply * cvr if (k == "leads" and supply is not None and cvr) else None)
            row["quick_win_supply_per_month"] = r(sup) if sup is not None else None
            if need <= 0:
                verdict = "achievable"
                why.append("%s: the target (%s) is at or below the business-as-usual figure for the final month (%s)." % (LABEL[k], N(final), N(final_bau)))
            else:
                over_leader = req_share is not None and uni.get("leader_share") is not None and req_share > uni["leader_share"]
                over_median = req_share is not None and uni.get("median_share") is not None and req_share > uni["median_share"]
                if k == "named_keywords":
                    far = [kw for kw in named_kw if pos_by.get(kw.lower()) is None or pos_by[kw.lower()] > 20]
                    verdict = "not realistic" if (far and n <= 6 and len(far) == len(named_kw)) else "stretching" if far else "achievable"
                    why.append("%s: %d of %d are in the top 3 today; %d rank beyond position 20 or not at all (%s)." % (LABEL[k], b, len(named_kw), len(far), ", ".join("“%s” at %s" % (kw, ("position %.0f" % pos_by[kw.lower()]) if pos_by.get(kw.lower()) is not None else "no ranking") for kw in named_kw[:5])))
                    if far:
                        need_txt.append("%s must move from beyond position 20 into the top 3 within %d months — for head terms that usually needs new authority as well as a better page." % (", ".join("“%s”" % f for f in far[:4]), n))
                elif over_leader:
                    verdict = "not realistic"
                elif k == "sov_pct":
                    verdict = "stretching" if (over_median or (b and T > 1.5 * b)) else "achievable"
                elif g_req is not None and g_req > 2.0 and (sup is None or need > 3 * sup) and (hb is None or g_req > 3 * max(hb, 0.05)):
                    verdict = "not realistic"
                elif (sup is not None and need <= 0.6 * sup) or (hb is not None and g_req is not None and g_req <= hb):
                    verdict = "stretching" if over_median else "achievable"
                else:
                    verdict = "stretching"
                if n and n <= 3 and g_req is not None and g_req > 0.3 and verdict == "achievable":
                    verdict = "stretching"
                    why.append("A %d-month period leaves little time for content and authority work to show in rankings." % n)
                if k == "sov_pct":
                    why.append("Share of voice: target %s against %s today (median leader %s, top domain %s) — third-party estimates%s." % (P(T / 100.0), P(uni.get("brand_share")), P(uni.get("median_share")), P(uni.get("leader_share")),
                               "; the target is above the share the category's top domain holds" if over_leader else ""))
                    need_txt.append("Share of voice has to rise by %.1f points in %d months, which means out-ranking domains that hold those clicks today across the category keyword set." % (T - b, n))
                elif k != "named_keywords":
                    why.append("%s: %s by the final month against %s business-as-usual — %s (%s a month more)%s." % (
                        LABEL[k], N(final), N(final_bau), PC(g_req), N(need), ("; the brand's best change over any %d-month span in its history is %s" % (n, PC(hb))) if hb is not None else ""))
                    if sup is not None:
                        why.append("%s: striking-distance and low-CTR keywords could supply about %s a month if all were won (an estimate, upper bound) — %s of what is needed." % (LABEL[k], N(sup), P(safe_div(sup, need), 0)))
                        if need > sup:
                            need_txt.append("%s: about %s a month must come from rankings the brand does not hold today (new pages and new clusters), beyond the %s a month available from keywords already in positions 4-20." % (LABEL[k], N(need - sup), N(sup)))
                        else:
                            need_txt.append("%s: at least %s of the striking-distance and low-CTR potential (%s a month) has to be converted into clicks." % (LABEL[k], P(safe_div(need, sup), 0), N(sup)))
                    if req_share is not None and k == "non_brand_clicks":
                        why.append("%s: the target equals %s of the category's available clicks (estimated %s a month); the brand holds %s today, the median leader %s and the top domain %s." % (
                            LABEL[k], P(req_share), N(uni.get("available_clicks")), P(uni.get("brand_share")), P(uni.get("median_share")), P(uni.get("leader_share"))))
                        if uni.get("brand_share") is not None and req_share > uni["brand_share"]:
                            need_txt.append("The brand's share of available category clicks has to rise from %s to %s%s." % (P(uni.get("brand_share")), P(req_share), " — above the category median" if over_median else ""))
                    if g_req is not None and n:
                        need_txt.append("%s has to grow %s a month, compounded, for %d months." % (LABEL[k], P((1 + g_req) ** (1.0 / n) - 1), n))
                    if k == "leads" and cvr:
                        s_need = safe_div(final, cvr)
                        need_txt.append("At today's organic conversion rate of %s, %s leads a month need %s organic sessions a month (baseline %s) — or the conversion rate has to rise." % (P(cvr, 2), N(final), N(s_need), N(base.get("sessions"))))
        row["verdict"], row["reasons"], row["would_need"] = verdict, why, need_txt
        kpis.append(row)

    # ───────────── primary / overall ─────────────
    order = [k for k in mentions if k in keys] + [k for k in keys if k not in mentions]
    prim = next((x for x in kpis if x["key"] == order[0]), kpis[0]) if kpis else None
    tested = [x for x in kpis if x["verdict"]]
    rank = {"achievable": 0, "stretching": 1, "not realistic": 2}
    if prim and prim["verdict"]:
        verdict = prim["verdict"]
        worst = max(tested, key=lambda x: rank[x["verdict"]])
        if rank[worst["verdict"]] > rank[verdict]:
            verdict = "stretching" if verdict == "achievable" else verdict
    elif tested:
        verdict = max(tested, key=lambda x: rank[x["verdict"]])["verdict"]
    else:
        verdict = "stretching"
    reasons = [w for x in ([prim] if prim else []) + [y for y in kpis if y is not prim] for w in x["reasons"]]
    would = [w for x in ([prim] if prim else []) + [y for y in kpis if y is not prim] for w in x["would_need"]]
    if not tested:
        reasons.insert(0, "Not tested: there is no baseline (Search Console / GA4 are not connected) or no target to test. The verdict ‘stretching’ is a placeholder for ‘unknown’, not a finding.")
        would.insert(0, "Connect Search Console and GA4 and run the past assessment, so that the target can be compared with where the brand stands today.")
    if n:
        reasons.append("Period: %d months (%s to %s). With the planning ramp, %s of the uplift is in place at the mid-point; rankings from new content and links typically show in the second half." % (n, months[0], months[-1], P(rp[max(0, (n + 1) // 2 - 1)]["share"], 0)))
    if not would:
        would.append("Hold the current trajectory: the targets sit at or below what the baseline already delivers.")

    kpis.sort(key=lambda x: (0 if x is prim else 1, order.index(x["key"]) if x["key"] in order else 99))
    tgt = lambda x: ("no target set" if x["target"] is None else ("%.1f" % x["target"]) if x["key"] == "sov_pct" else N(x["target"])) + (" in total over the campaign" if "total across" in (x.get("target_reading") or "") else "")
    secondary = ["%s: baseline %s %s → target %s%s" % (x["kpi"], (N(x["baseline"]) if x["key"] != "sov_pct" else ("%.1f" % x["baseline"])) if x["baseline"] is not None else "not available", x["unit"], tgt(x),
                                                      (" — %s" % x["verdict"]) if x["verdict"] else " — not tested") for x in kpis if x is not prim]
    if "ai" in (inp.get("scope") or []):
        secondary.append("AI visibility: citation and mention rates across the AI engines — baseline and target are set by the AI visibility agent, not here.")
    guard = []
    if base.get("brand_clicks") is not None:
        guard.append("Do not lose existing brand traffic while chasing new clusters: brand clicks stay at or above %s a month (the baseline)." % N(base["brand_clicks"]))
    if cvr is not None:
        guard.append("Organic conversion rate stays at or above %s: new traffic that does not convert must not dilute it unnoticed — report it by cluster." % P(cvr, 2))
    if base.get("ctr") is not None:
        guard.append("Overall Search Console CTR does not fall below %s without an explanation (new low-position impressions are an acceptable one)." % P(base["ctr"], 2))
    sells = [c for c in (past.get("clusters") or []) if c.get("cvr") is not None and cvr and c["cvr"] >= 1.3 * cvr and c.get("cluster") != "brand"][:3]
    if sells:
        guard.append("Clusters that already sell keep their clicks: %s." % "; ".join("“%s” (%s clicks in the latest 90 days)" % (c["cluster"], N(c.get("clicks_90d"))) for c in sells))
    guard.append("No tactic that risks a manual action or a spam demotion (bought links, scaled thin pages, doorway city pages) is used to hit a monthly milestone.")
    prim_out = {"kpi": prim["kpi"], "key": prim["key"], "baseline": prim["baseline"], "target": prim["target"], "unit": prim["unit"], "basis": prim["basis"], "target_reading": prim["target_reading"]} if prim else {"kpi": None, "baseline": None, "target": None, "unit": None}
    return {"objective": objective or "No objective was written in the brief.", "primary": prim_out, "kpis": kpis,
            "feasibility": {"verdict": verdict, "tested": bool(tested), "reasons": reasons, "would_need": would,
                            "checks": {"quick_win_supply_clicks_per_month": r(supply) if supply is not None else None, "striking_potential_per_month": r(strike_pot) if strike_pot is not None else None,
                                       "low_ctr_potential_per_month": r(low_pot) if low_pot is not None else None, "universe_available_clicks": uni.get("available_clicks"), "brand_share": uni.get("brand_share"),
                                       "median_share": uni.get("median_share"), "leader_share": uni.get("leader_share"), "baseline_cvr": cvr}},
            "secondary": secondary, "guardrails": guard, "months": months, "ramp": [dict(x, month=months[i]) for i, x in enumerate(rp)], "percentages_in_objective": {k: v for k, v in pcts.items()},
            "seasonality_used": [{"month": m, "index": round(s_of(m), 3)} for m in months] if season else [], "assumptions": assumptions, "coverage": {"sources": sources, "gaps": gaps}}
