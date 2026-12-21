"""S7 — audience and funnel. One command, `audience_run`: intent tiers, the funnel, the segments and (user level only)
Markov attribution and the conversion-driver model. Every figure is computed here; the stage (TypeScript) only registers
and prints them. Heavy imports stay inside the functions."""
from bmm.util import log, safe_div

PAID_COLD_EXCLUDE = ("retargeting", "remarketing", "custom", "customer_list", "crm")


def _read(path, delete=True):
    import os
    import pandas as pd
    if not path:
        return None
    try:
        df = pd.read_csv(path, keep_default_na=False, na_values=[""])
    finally:
        if delete:
            try:
                os.remove(path)
            except Exception:
                pass
    return df


def _flag(series):
    return series.astype(str).str.lower().isin(["true", "t", "1"])


def _num(df, cols):
    for c in cols:
        if c not in df:
            df[c] = 0.0
        df[c] = df[c].astype(float).fillna(0.0)
    return df


def _key(platform, campaign):
    return ("%s|%s" % (platform, campaign)).lower()


def assemble(inp):
    """Read the CSVs and return the daily frames the rest of the stage works on."""
    import numpy as np
    import pandas as pd
    delete = inp.get("delete", True)
    w_from, w_to = inp["window"]["from"], inp["window"]["to"]
    idx = ["date", "platform", "campaign"]

    ads = _read(inp.get("ads_csv"), delete)
    if ads is None or not len(ads):
        ads = pd.DataFrame(columns=idx + ["in_window"])
    ads = _num(ads, ["impressions", "clicks", "link_clicks", "thruplays", "video_views", "spend", "leads", "purchases"])
    ga4 = _read(inp.get("ga4_csv"), delete)
    if ga4 is None or not len(ga4):
        ga4 = pd.DataFrame(columns=idx + ["in_window"])
    ga4 = _num(ga4, ["sessions", "engaged_sessions", "users", "new_users", "views", "engagement_seconds", "key_events", "leads", "purchases"])
    for f in (ads, ga4):
        f["campaign"] = f["campaign"].fillna("").astype(str)
        f["platform"] = f["platform"].fillna("").astype(str)
        f["date"] = f["date"].astype(str).str[:10]
        f["in_window"] = _flag(f["in_window"]).astype(bool)

    ev = _read(inp.get("eval_csv"), delete)
    eval_source = "none"
    if ev is not None and len(ev):
        ev = _num(ev, ["eval_events", "eval_landings", "start_events", "complete_events"])
        ev["campaign"] = ev["campaign"].fillna("").astype(str)
        ev["date"] = ev["date"].astype(str).str[:10]
        ev = ev.groupby(idx, as_index=False)[["eval_events", "eval_landings", "start_events", "complete_events"]].sum()
        if ev["eval_events"].sum() > 0:
            eval_source, ev["eval_signal"] = "ga4_events", ev["eval_events"]
        elif ev["eval_landings"].sum() > 0:
            eval_source, ev["eval_signal"] = "ga4_rows landing pages", ev["eval_landings"]
        ga4 = ga4.merge(ev, on=idx, how="left")
    for c in ("start_events", "complete_events"):
        if c not in ga4:
            ga4[c] = 0.0
        ga4[c] = ga4[c].fillna(0.0)
    if eval_source == "none":
        ga4["eval_signal"] = np.nan
    else:
        ga4["eval_signal"] = ga4["eval_signal"].fillna(0.0)

    crm = _read(inp.get("crm_csv"), delete)
    crm_info = {"rows": 0, "graded": 0, "mapped_share": None}
    if crm is not None and len(crm):
        crm = _num(crm, ["leads", "qualified", "won", "graded", "value"])
        crm["date"] = crm["date"].astype(str).str[:10]
        look = {}
        for m in inp.get("mapping", []):
            look[str(m.get("ga4_campaign", "")).lower()] = (m["platform"], m["campaign"])
        for e in inp.get("entities", []):
            look.setdefault(str(e["campaign"]).lower(), (e["platform"], e["campaign"]))
        alias = {"facebook": "meta", "fb": "meta", "instagram": "meta", "ig": "meta", "meta": "meta", "google": "google_ads", "adwords": "google_ads", "google_ads": "google_ads", "youtube": "google_ads", "linkedin": "linkedin"}
        plats, camps = [], []
        for utm, plat, src in zip(crm["utm_campaign"].fillna("").astype(str), crm["platform"].fillna("").astype(str), crm["utm_source"].fillna("").astype(str)):
            hit = look.get(utm.lower())
            if hit:
                plats.append(hit[0]); camps.append(hit[1])
            else:
                plats.append(alias.get(plat.lower()) or alias.get(src.lower()) or ""); camps.append("")
        crm["platform"], crm["campaign"] = plats, camps
        crm_info = {"rows": float(crm["leads"].sum()), "graded": float(crm["graded"].sum()),
                    "mapped_share": safe_div(crm.loc[crm["campaign"] != "", "leads"].sum(), crm["leads"].sum())}
        crm = crm.groupby(idx, as_index=False)[["leads", "qualified", "won", "value"]].sum().rename(columns={"leads": "crm_leads", "value": "crm_value"})
        crm["in_window"] = (crm["date"] >= w_from) & (crm["date"] <= w_to)
    else:
        crm = None
    return ads, ga4, crm, crm_info, eval_source


def _daily(frame, mask, cols):
    """Sum `cols` by date for the masked rows → one row per day."""
    if frame is None or not len(frame):
        return None
    f = frame.loc[mask]
    if not len(f):
        return None
    return f.groupby("date")[cols].sum()


def _group_funnel(ads, ga4, crm, sel, labels, objective, flags, category, n_ci):
    """Funnel for one selection (sel = function(frame) → boolean mask)."""
    import pandas as pd
    from bmm.audience.funnel import build_funnel, STAGES
    missing = {}
    frames = {}
    for win in (True, False):
        a = _daily(ads, sel(ads) & (ads["in_window"] == win), ["impressions", "lc"]) if len(ads) else None
        g = _daily(ga4, sel(ga4) & (ga4["in_window"] == win), ["sessions", "engaged_sessions", "evaluation", "key_events", "purchases"]) if len(ga4) else None
        c = _daily(crm, sel(crm) & (crm["in_window"] == win), ["qualified"]) if crm is not None else None
        parts = []
        if a is not None:
            parts.append(a.rename(columns={"lc": "link_clicks"}))
        if g is not None:
            g = g.copy()
            if objective == "sales":
                g["qualified"] = g["purchases"]
            parts.append(g.drop(columns=["purchases"]))
        if c is not None and objective != "sales":
            parts.append(c)
        day = pd.concat(parts, axis=1).fillna(0.0) if parts else pd.DataFrame()
        if win:
            if a is None:
                missing["impressions"] = missing["link_clicks"] = "no ad delivery rows for this selection in the audit window (fact_daily)"
            if g is None:
                for st in ("sessions", "engaged_sessions", "evaluation", "key_events"):
                    missing[st] = "no GA4 sessions are matched to this selection (fact_ga4_daily) — the traffic is untagged or its UTM campaign does not match"
                if objective == "sales":
                    missing["qualified"] = missing["sessions"]
            if not flags["split"]:
                missing["evaluation"] = "no evaluation signal in GA4 (no evaluation-page views, engagement time or returning-user counts) — the stage cannot be estimated"
            if objective != "sales":
                if not flags["crm_rows"]:
                    missing["qualified"] = "no lead sheet or CRM rows (crm_leads) — lead quality is unknown"
                elif not flags["crm_graded"]:
                    missing["qualified"] = "the lead rows carry no qualified flag (crm_leads.qualified is empty)"
        for st in STAGES:
            if st not in day:
                day[st] = 0.0
        frames[win] = day
    hist = frames[False] if len(frames[False]) else None
    f = build_funnel(frames[True], hist, labels, missing, category, ci=n_ci > 0)
    return f


def run(inp):
    import numpy as np
    import pandas as pd
    from bmm.audience import segments as seg
    from bmm.audience.funnel import labels_for
    from bmm.audience.tiers import derive_tiers, mix, score_users, TIER_KEYS, METHOD_AGGREGATE, METHOD_USER

    objective = inp.get("objective_type") or "leads"
    w_from, w_to = inp["window"]["from"], inp["window"]["to"]
    gaps, sources = [], []
    ads, ga4, crm, crm_info, eval_source = assemble(inp)
    ents = dict(((e["platform"], e["campaign"]), e) for e in inp.get("entities", []))
    log("audience: %d ad campaign-days, %d GA4 campaign-days, %s lead rows" % (len(ads), len(ga4), int(crm_info["rows"])))
    if len(ads):
        sources.append("fact_daily (ad delivery, audit currency)")
    if len(ga4):
        sources.append("fact_ga4_daily (GA4 sessions matched to campaigns by S4)")
    if eval_source != "none":
        sources.append("evaluation signal: " + eval_source)
    if crm is not None:
        sources.append("crm_leads (lead sheet / CRM)")

    # link clicks: the platform's link-click count where it reports one, else all clicks (named)
    click_basis = {}
    if len(ads):
        tot = ads.groupby("platform")[["link_clicks", "clicks"]].sum()
        use_all = set(tot.index[tot["link_clicks"] <= 0])
        ads["lc"] = np.where(ads["platform"].isin(use_all), ads["clicks"], ads["link_clicks"])
        click_basis = dict((p, "all clicks (the platform reports no separate link-click count)" if p in use_all else "link clicks") for p in tot.index)
    else:
        ads["lc"] = 0.0
        gaps.append("No ad delivery rows (fact_daily is empty for this audit) — the funnel starts at GA4 sessions.")

    # ── tiers at aggregate depth (always computed: the funnel's evaluation stage needs them) ──
    ga4, tinfo = derive_tiers(ga4) if len(ga4) else (ga4.assign(bounced=0.0, browsing=0.0, evaluating=0.0, high_intent=0.0), {"cutoffs": {}, "signals_used": [], "signals_missing": [], "split_available": False, "units": 0})
    ga4["evaluation"] = ga4["evaluating"] + ga4["high_intent"]
    if not len(ga4):
        gaps.append("No GA4 sessions are matched to paid campaigns (fact_ga4_daily is empty) — tiers and every on-site funnel stage are not available.")
    elif not tinfo["split_available"]:
        gaps.append("GA4 carries no evaluation signal for these campaigns, so Browsing and Evaluating cannot be told apart: the engaged remainder is reported as Browsing.")
    for s in tinfo.get("signals_missing", []):
        gaps.append("Tier signal not available: %s." % s.replace("_", " "))
    gw = ga4[ga4["in_window"]] if len(ga4) else ga4

    def tier_row(frame):
        return mix(dict((k, float(frame[k].sum())) for k in TIER_KEYS))

    def extras(platform=None, campaign=None):
        a = ads[ads["in_window"]] if len(ads) else ads
        if platform is not None and len(a):
            a = a[a["platform"] == platform]
        if campaign is not None and len(a):
            a = a[a["campaign"] == campaign]
        spend, lc = (float(a["spend"].sum()), float(a["lc"].sum())) if len(a) else (None, None)
        return spend, lc

    agg_overall = tier_row(gw) if len(gw) else mix({})
    by_campaign, by_platform = [], []
    if len(gw):
        for (plat, camp), f in gw.groupby(["platform", "campaign"]):
            if not camp:
                continue
            e = ents.get((plat, camp), {})
            r = tier_row(f)
            spend, lc = extras(plat, camp)
            interested = r["counts"]["evaluating"] + r["counts"]["high_intent"]
            r.update(entity_key=e.get("entity_key") or _key(plat, camp), platform=plat, campaign=camp, funnel_stage=e.get("funnel_stage", ""),
                     audience_type=e.get("audience_type", ""), spend=spend, link_clicks=lc, cpc=safe_div(spend, lc), sessions_per_click=safe_div(r["sessions"], lc),
                     cost_per_interested_session=safe_div(spend, interested))
            by_campaign.append(r)
        for plat, f in gw.groupby("platform"):
            r = tier_row(f)
            spend, lc = extras(plat)
            r.update(platform=plat, spend=spend, link_clicks=lc, sessions_per_click=safe_div(r["sessions"], lc),
                     unattributed_sessions=float(f.loc[f["campaign"] == "", "sessions"].sum()))
            by_platform.append(r)
    by_campaign.sort(key=lambda r: -(r["sessions"] or 0))
    by_platform.sort(key=lambda r: -(r["sessions"] or 0))
    # ad campaigns that delivered but have no GA4 sessions at all are listed, never dropped
    seen = set((r["platform"], r["campaign"]) for r in by_campaign)
    unmatched = []
    if len(ads):
        aw = ads[ads["in_window"]].groupby(["platform", "campaign"])[["spend", "lc"]].sum()
        for (plat, camp), row in aw.iterrows():
            if camp and (plat, camp) not in seen and row["spend"] > 0:
                unmatched.append({"platform": plat, "campaign": camp, "entity_key": ents.get((plat, camp), {}).get("entity_key") or _key(plat, camp), "spend": float(row["spend"]), "link_clicks": float(row["lc"])})
    if unmatched:
        gaps.append("%d campaign(s) with spend have no GA4 sessions matched to them, so they have no tier mix: %s." % (len(unmatched), "; ".join(u["campaign"] for u in unmatched[:6])))

    # ── the funnel: overall, by platform, by campaign ──
    labels = labels_for(objective)
    flags = {"split": tinfo["split_available"], "crm_rows": crm is not None, "crm_graded": crm_info["graded"] > 0}
    category = inp.get("category") or {}
    every = lambda f: pd.Series(True, index=f.index)
    overall = _group_funnel(ads, ga4, crm, every, labels, objective, flags, category.get("", {}), 1)
    f_platform, f_campaign = [], []
    plats = sorted(set(ads["platform"].unique() if len(ads) else []) | set(ga4["platform"].unique() if len(ga4) else []))
    for plat in plats:
        f = _group_funnel(ads, ga4, crm, (lambda fr, p=plat: fr["platform"] == p), labels, objective, flags, category.get(plat, {}), 1)
        f["platform"] = plat
        f["click_basis"] = click_basis.get(plat)
        f_platform.append(f)
    pairs = sorted(set(seen) | set((u["platform"], u["campaign"]) for u in unmatched))
    for plat, camp in pairs:
        f = _group_funnel(ads, ga4, crm, (lambda fr, p=plat, c=camp: (fr["platform"] == p) & (fr["campaign"] == c)), labels, objective, flags, category.get(plat, {}), 1)
        f.update(platform=plat, campaign=camp, entity_key=ents.get((plat, camp), {}).get("entity_key") or _key(plat, camp))
        f_campaign.append(f)
    log("audience: funnel built overall, for %d platforms and %d campaigns; worst stage overall: %s" % (len(f_platform), len(f_campaign), overall["worst_stage"] or "none below history"))
    if not any(s["benchmark_own"] is not None for s in overall["stages"]):
        gaps.append("No comparison history (rows before the audit window) — stage rates carry no own-history benchmark.")
    for st in overall["stages"]:
        if st["missing"]:
            gaps.append("Funnel stage '%s' is empty: %s." % (st["label"], st["missing"]))
    funnel = dict(overall, by_platform=f_platform, by_campaign=f_campaign, click_basis=click_basis, labels=labels,
                  evaluation_basis="estimated: Evaluating + High-intent tier sessions (derived from aggregates)" if tinfo["split_available"] else None)

    # ── user level (GA4 BigQuery export) ──
    users = _read(inp.get("users_csv"), inp.get("delete", True))
    depth = "user_level" if users is not None and len(users) else "aggregate"
    members, attribution, lookalike = None, None, None
    tiers = {"basis": "derived from aggregates", "method": METHOD_AGGREGATE, "unit": "sessions", "cutoffs": tinfo["cutoffs"], "signals_used": tinfo["signals_used"],
             "signals_missing": tinfo["signals_missing"], "split_available": tinfo["split_available"], "eval_source": eval_source, "overall": agg_overall,
             "by_campaign": by_campaign, "by_platform": by_platform, "unmatched_campaigns": unmatched,
             "ids_note": "Intent Depth Score here = 100 × (Browsing ÷ 3 + 2 × Evaluating ÷ 3 + High intent), the tier-weighted share of sessions."}
    if depth == "user_level":
        from bmm import attribution as attr_mod, lookalike as look_mod
        u, uinfo = score_users(users)
        look = dict((str(m.get("ga4_campaign", "")).lower(), (m["platform"], m["campaign"])) for m in inp.get("mapping", []))
        for e in inp.get("entities", []):
            look.setdefault(str(e["campaign"]).lower(), (e["platform"], e["campaign"]))
        fc = u["first_campaign"].fillna("").astype(str).str.lower() if "first_campaign" in u else pd.Series("", index=u.index)
        u["platform_m"] = [look.get(c, ("", ""))[0] for c in fc]
        u["campaign_m"] = [look.get(c, ("", ""))[1] for c in fc]

        def umix(frame):
            c = frame["tier"].value_counts()
            r = mix(dict((k, float(c.get(k, 0))) for k in TIER_KEYS), "users")
            r["sessions"] = float(frame["sessions"].sum())
            r["ids_mean_user"] = float(frame["ids"].mean()) if len(frame) else None
            return r
        ub_c, ub_p = [], []
        paid = u[u["campaign_m"] != ""]
        for (plat, camp), f in paid.groupby(["platform_m", "campaign_m"]):
            r = umix(f)
            e = ents.get((plat, camp), {})
            r.update(entity_key=e.get("entity_key") or _key(plat, camp), platform=plat, campaign=camp, funnel_stage=e.get("funnel_stage", ""), audience_type=e.get("audience_type", ""))
            ub_c.append(r)
        for plat, f in paid.groupby("platform_m"):
            r = umix(f)
            r["platform"] = plat
            ub_p.append(r)
        ub_c.sort(key=lambda r: -r["users"])
        tiers.update(basis="scored per user", method=METHOD_USER, unit="users", cutoffs=uinfo["cutoffs"], signals_used=uinfo["signals_used"], signals_missing=[],
                     overall=umix(paid) if len(paid) else umix(u), overall_scope="users whose first campaign is a paid campaign of this audit" if len(paid) else "all users (none could be tied to a paid campaign)",
                     by_campaign=ub_c, by_platform=ub_p, aggregate_overall=agg_overall)
        sources.append("ga4_users (GA4 BigQuery export, %d users)" % len(u))
        cold_set = set((p, c) for (p, c), e in ents.items() if _is_cold(e))
        is_cold = pd.Series([(p, c) in cold_set for p, c in zip(u["platform_m"], u["campaign_m"])], index=u.index)
        keyu = u["user_key"].astype(str)
        convs = u[u["converted_flag"]]
        val = convs["value"].astype(float).fillna(0.0) if "value" in convs else pd.Series(0.0, index=convs.index)
        top_n = int(np.ceil(0.1 * len(convs))) if len(convs) else 0
        top = convs.assign(_v=val).sort_values(["_v", "key_events"], ascending=False).head(top_n)
        members = {
            "hot_abandoners": set(keyu[(u["key_events"] > 0) & ~u["converted_flag"]]),
            "evaluators": set(keyu[u["tier"] == "evaluating"]),
            "converters": set(keyu[u["converted_flag"]]),
            "high_value_seed": set(top["user_key"].astype(str)),
            "cold_bouncers": set(keyu[(u["tier"] == "bounced") & is_cold]),
        }
        attribution = attr_mod.from_users(u, inp.get("ga4_channels"))
        lookalike = look_mod.fit(u, int(inp.get("min_converters", look_mod.MIN_CONVERTERS)))
    else:
        from bmm import lookalike as look_mod
        reason = "needs the GA4 BigQuery export"
        attribution = {"available": False, "method": "", "channels": [], "reason": reason,
                       "note": "Markov-chain attribution needs each user's ordered touchpoints, which only the GA4 BigQuery export provides. It is not estimated from aggregates."}
        lookalike = {"status": "not_available", "auc": None, "drivers": [], "converters": None, "method": look_mod.METHOD, "minimum_rule": look_mod.MINIMUM_RULE, "reason": reason,
                     "note": "The conversion-driver model needs user-level rows (the GA4 BigQuery export) and about 1,000 converting users. Neither is estimated from aggregates."}

    # ── segments ──
    key_event = inp.get("key_event")
    cold_names = sorted(c for (p, c), e in ents.items() if _is_cold(e))
    defs = seg.definitions(objective, key_event, inp.get("eval_regex") or seg.EVAL_PAGE_REGEX, cold_names)
    sizes, facts = _segment_sizes(ads, ga4, crm, ents, w_to, tinfo, objective, crm_info)
    if members is not None:
        note = "observed: users in the audit window's user-level data (the recency window applies when the audience is built)"
        for k, m in members.items():
            sizes[k] = {"size": float(len(m)), "basis": note}
    segs = seg.build_segments(sizes, defs)
    pairs_in = seg.observed_pairs(members) if members is not None else seg.nesting_pairs(facts)
    if members is not None:  # the video segment lives on the platform: its overlap with site segments stays an estimate
        pairs_in += [p for p in seg.nesting_pairs(facts) if "engaged_video_viewers" in (p["a"], p["b"])]
    segs, overlap = seg.apply_overlap(segs, pairs_in)
    for s in segs:
        if s["size"] is None:
            gaps.append("Segment '%s' has no size: %s." % (s["name"], s["size_basis"]))
    log("audience: %d segments, %d pair(s) above %d%% overlap given an exclusion rule" % (len(segs), sum(1 for o in overlap if o["rule"]), int(seg.THRESHOLD_PCT)))

    totals = {"sessions": float(gw["sessions"].sum()) if len(gw) else 0.0, "users": float(gw["users"].sum()) if len(gw) else 0.0,
              "unattributed_sessions": float(gw.loc[gw["campaign"] == "", "sessions"].sum()) if len(gw) else 0.0,
              "crm": crm_info, "users_per_session": facts.get("users_per_session")}
    return {"depth": depth, "tiers": tiers, "funnel": funnel, "segments": segs, "overlap": overlap, "overlap_threshold_pct": seg.THRESHOLD_PCT,
            "overlap_basis": "observed from user-level membership" if members is not None else "estimated from how the definitions nest — no user can be looked up at aggregate depth",
            "attribution": attribution, "lookalike": lookalike, "totals": totals, "window": {"from": w_from, "to": w_to}, "gaps": gaps, "sources": sources}


def _is_cold(e):
    at = str(e.get("audience_type", "")).lower()
    return str(e.get("funnel_stage", "")).lower() != "retargeting" and at not in PAID_COLD_EXCLUDE


def _segment_sizes(ads, ga4, crm, ents, w_to, tinfo, objective, crm_info):
    """Aggregate-depth size estimates. Each carries its basis; a size that cannot be estimated is None with the reason."""
    import numpy as np
    import pandas as pd
    end = pd.Timestamp(w_to)

    def last(frame, days):
        if frame is None or not len(frame):
            return frame
        d = pd.to_datetime(frame["date"])
        return frame[(d > end - pd.Timedelta(days=days)) & (d <= end)]
    gw = ga4[ga4["in_window"]] if len(ga4) else ga4
    sess, usr = (float(gw["sessions"].sum()), float(gw["users"].sum())) if len(gw) else (0.0, 0.0)
    ups = min(1.0, usr / sess) if sess > 0 and usr > 0 else None
    conv = ups if ups is not None else 1.0
    unit = "users (sessions × the window's users-per-session ratio)" if ups is not None else "sessions (GA4 user counts are not available to convert them)"
    sizes = {}
    g30, g7, g180 = last(ga4, 30), last(ga4, 7), last(ga4, 180)
    have = len(ga4) > 0

    starts = float(ga4["start_events"].sum()) if have else 0.0
    if not have:
        sizes["hot_abandoners"] = {"size": None, "basis": "not available: no GA4 sessions matched to paid campaigns"}
    elif starts <= 0:
        sizes["hot_abandoners"] = {"size": None, "basis": "not available: GA4 records no key-event start (form_start, begin_checkout, add_to_cart) for paid campaigns, so abandonment cannot be counted"}
    else:
        sizes["hot_abandoners"] = {"size": max(0.0, float(g7["start_events"].sum() - g7["complete_events"].sum())),
                                   "basis": "estimate: key-event starts minus completions in the last 7 days of the window (events, an upper bound on people)"}
    if have and tinfo.get("split_available"):
        sizes["evaluators"] = {"size": float(g30["evaluating"].sum()) * conv, "basis": "estimate: Evaluating-tier sessions (derived from aggregates) in the last 30 days of the window, as " + unit}
    else:
        sizes["evaluators"] = {"size": None, "basis": "not available: the Evaluating tier cannot be separated without an evaluation signal in GA4"}

    a30 = last(ads, 30)
    thru = float(ads["thruplays"].sum()) if len(ads) else 0.0
    if thru > 0:
        sizes["engaged_video_viewers"] = {"size": float(a30["thruplays"].sum()), "basis": "proxy: ThruPlays / completed views in the last 30 days (plays, not people; the platform's own 50%-watched count is not in the pull — the audience is built on the platform)"}
    else:
        sizes["engaged_video_viewers"] = {"size": None, "basis": "not available: no video completions (thruplays) in the ad rows"}

    if have:
        k180 = float(g180["key_events"].sum())
        sizes["converters"] = {"size": k180, "basis": "upper bound: GA4 key events in the 180 days to the end of the window (a person converting twice is counted twice)"}
        graded = crm_info.get("graded", 0) > 0
        sizes["high_value_seed"] = {"size": float(np.ceil(0.1 * k180)) if k180 > 0 else 0.0,
                                    "basis": "by definition: 10% of Converters" + ("; rank them by the lead sheet's qualified flag and value" if graded else "; ranking them needs a CRM / lead list with quality or value, which is not loaded")}
        cold = set((p, c) for (p, c), e in ents.items() if _is_cold(e))
        if len(g30):
            mask = pd.Series([(p, c) in cold for p, c in zip(g30["platform"], g30["campaign"])], index=g30.index)
            sizes["cold_bouncers"] = {"size": float(g30.loc[mask, "bounced"].sum()) * conv, "basis": "estimate: not-engaged sessions of the %d cold campaign(s) in the last 30 days of the window, as %s" % (len(cold), unit)}
        else:
            sizes["cold_bouncers"] = {"size": 0.0, "basis": "no sessions in the last 30 days of the window"}
    else:
        for k in ("converters", "high_value_seed", "cold_bouncers"):
            sizes[k] = {"size": None, "basis": "not available: no GA4 sessions matched to paid campaigns"}

    # fractions the nesting estimate needs
    video = ads[(ads["thruplays"] > 0)] if len(ads) else ads
    vkeys = set(zip(video["platform"], video["campaign"])) if len(video) else set()
    vsess = float(gw.loc[[k in vkeys for k in zip(gw["platform"], gw["campaign"])], "sessions"].sum()) if len(gw) and vkeys else None
    vthru = float(ads.loc[ads["in_window"], "thruplays"].sum()) if len(ads) else 0.0
    e_ = float(gw["evaluating"].sum()) if len(gw) else 0.0
    h_ = float(gw["high_intent"].sum()) if len(gw) else 0.0
    eng = float(gw["engaged_sessions"].sum()) if len(gw) else 0.0
    newu = float(gw["new_users"].sum()) if len(gw) else 0.0
    facts = {
        "completion_rate": safe_div(float(gw["complete_events"].sum()), float(gw["start_events"].sum())) if len(gw) else None,
        "video_click_rate": safe_div(vsess, vthru) if vsess is not None else None,
        "return_rate": (max(0.0, 1.0 - newu / usr) if usr > 0 and newu > 0 else None),
        "evaluating_share": safe_div(e_, sess) if tinfo.get("split_available") else None,
        "key_event_rate": safe_div(h_, sess),
        "users_per_session": ups, "engaged_rate": safe_div(eng, sess),
    }
    if facts["completion_rate"] is not None:
        facts["completion_rate"] = min(1.0, facts["completion_rate"])
    if facts["video_click_rate"] is not None:
        facts["video_click_rate"] = min(1.0, facts["video_click_rate"])
    return sizes, facts


def _segments_xlsx(inp):
    from bmm.audience.export import segments_xlsx
    return segments_xlsx(inp)


COMMANDS = {"audience_run": run, "audience_segments_xlsx": _segments_xlsx}
