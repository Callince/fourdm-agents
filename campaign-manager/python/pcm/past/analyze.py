"""Past-campaign analysis in pandas. Every figure the product shows about history is computed here.

Input  {"rows": [ {platform, medium, campaign, campaign_objective, adset, audience, ad, narrative, date, spend,
                   impressions, clicks, leads, conversions, revenue, …} ]            (or "columns" + "data")
        "currency": "INR", "campaign": {start_date, end_date, objective}, "thresholds": {…optional overrides…}}
Output the `past` contract object (see CONTRACT.md) plus trends, fatigue, day-of-week, rules and coverage.

Rules that matter:
* a ratio with a zero denominator is None — never 0;
* verdicts are computed here with the thresholds in RULES and each reason quotes the numbers it used;
* thin data gets verdict "insufficient" (not continue / fix / drop).
"""
from pcm.util import log

DIMS = ["platform", "medium", "campaign", "campaign_objective", "adset", "audience", "ad", "narrative"]
SUMS = ["spend", "impressions", "reach", "clicks", "clicks_all", "leads", "conversions", "revenue", "video_views"]

RULES = {
    "min_spend_share": 0.01,      # an entity needs at least 1% of account spend …
    "min_days": 7,                # … and 7 active days …
    "min_clicks": 100,            # … and 100 clicks before it gets a verdict
    "continue_ratio": 0.85,       # cost per outcome at or below 85% of the benchmark → continue
    "drop_ratio": 1.40,           # above 140% of the benchmark → drop
    "zero_outcome_multiple": 3.0, # spent 3x the benchmark cost per outcome without one outcome → drop
    "fatigue_weeks": 6,           # weeks of delivery needed to read a trend
    "fatigue_slope": 0.03,        # CTR falling ≥3% a week while cost per outcome rises ≥3% a week = fatigue
}

LABELS = {"meta": "Meta", "google_ads": "Google Ads", "google": "Google Ads", "bing": "Microsoft Ads", "linkedin": "LinkedIn", "tiktok": "TikTok",
          "dv360": "DV360 (programmatic)", "x": "X", "twitter": "X", "snapchat": "Snapchat", "pinterest": "Pinterest", "amazon": "Amazon Ads"}


def _frame(payload):
    import pandas as pd
    if payload.get("columns") and payload.get("data") is not None:
        df = pd.DataFrame(payload["data"], columns=payload["columns"])
    else:
        df = pd.DataFrame(payload.get("rows") or [])
    if df.empty:
        return df
    for d in DIMS:
        if d not in df.columns:
            df[d] = ""
        df[d] = df[d].fillna("").astype(str).str.strip()
    for s in SUMS:
        if s not in df.columns:
            df[s] = 0.0
        df[s] = pd.to_numeric(df[s], errors="coerce").fillna(0.0).astype(float)
    df["date"] = pd.to_datetime(df.get("date"), errors="coerce")
    bad = int(df["date"].isna().sum())
    if bad:
        log("dropped %d rows with an unreadable date" % bad)
        df = df[df["date"].notna()]
    df.loc[df["medium"] == "", "medium"] = "(not set)"
    return df.reset_index(drop=True)


def _ratios(g, outcome):
    """Add derived metrics to an aggregated frame; zero denominators → NaN (→ null in JSON)."""
    import numpy as np
    g = g.copy()

    def div(a, b, k=1.0):
        return np.where(g[b] > 0, g[a] / g[b].where(g[b] > 0, np.nan) * k, np.nan)
    g["cpm"] = div("spend", "impressions", 1000.0)
    g["cpc"] = div("spend", "clicks")
    g["ctr"] = div("clicks", "impressions")
    g["cvr"] = div("leads", "clicks")
    g["cpl"] = div("spend", "leads")
    g["cpa"] = div("spend", "conversions")
    g["roas"] = np.where((g["spend"] > 0) & (g["revenue"] > 0), g["revenue"] / g["spend"].where(g["spend"] > 0, np.nan), np.nan)
    g["outcomes"] = g[outcome]
    g["cpo"] = div("spend", outcome)
    return g


def _agg(df, keys, outcome, extra=None):
    import pandas as pd
    spec = {s: (s, "sum") for s in SUMS}
    spec["first_date"] = ("date", "min")
    spec["last_date"] = ("date", "max")
    spec["days"] = ("date", "nunique")
    if extra:
        spec.update(extra)
    if keys:
        g = df.groupby(keys, sort=False, as_index=False).agg(**spec)
    else:
        g = pd.DataFrame([{k: getattr(df[c], f)() for k, (c, f) in spec.items()}])
    return _ratios(g, outcome)


def _shares(g):
    ts, to = g["spend"].sum(), g["outcomes"].sum()
    g["spend_share"] = g["spend"] / ts if ts > 0 else float("nan")
    g["outcome_share"] = g["outcomes"] / to if to > 0 else float("nan")
    g["share_gap"] = g["outcome_share"] - g["spend_share"]
    return g


def weighted_median(values, weights):
    """Median of `values` weighted by `weights` (ignores NaN / non-positive weights). None when nothing qualifies."""
    import numpy as np
    v = np.asarray(values, dtype=float)
    w = np.asarray(weights, dtype=float)
    ok = np.isfinite(v) & np.isfinite(w) & (w > 0)
    if not ok.any():
        return None
    v, w = v[ok], w[ok]
    order = np.argsort(v, kind="stable")
    v, w = v[order], w[order]
    cum = np.cumsum(w)
    return float(v[int(np.searchsorted(cum, cum[-1] / 2.0))])


def objective_class(text):
    t = (text or "").lower()
    if any(k in t for k in ["lead", "conversion", "sales", "purchase", "app install", "catalog", "shopping", "enquiry", "message", "whatsapp", "performance max", "pmax", "search"]):
        return "outcome"
    if any(k in t for k in ["traffic", "click", "visit", "landing"]):
        return "traffic"
    if any(k in t for k in ["aware", "reach", "video", "view", "brand", "engagement", "impression", "ctv"]):
        return "awareness"
    return "outcome"


PEER_MIN = 3


def _arch(platform, medium):
    if medium is None:
        return None
    from pcm.budget.mediums import archetype
    return archetype(platform, medium)


def _money(v, cur):
    if v is None or v != v:
        return "n/a"
    sym = {"INR": "₹", "USD": "$", "EUR": "€", "GBP": "£"}.get(cur, cur + " ")
    return "%s%s" % (sym, "{:,.0f}".format(v) if abs(v) >= 100 else "{:,.2f}".format(v))


def _pct(v, d=2):
    return "n/a" if v is None or v != v else ("%." + str(d) + "f%%") % (v * 100)


def _trend(df, keys, outcome, rules):
    """Weekly CTR and cost-per-outcome slope per entity (% of the entity's own mean per week, least squares over
    the last 12 weeks with delivery). Returns {key tuple: {...}}."""
    import numpy as np
    w = df.assign(week=df["date"].dt.to_period("W-SUN").dt.start_time)
    g = w.groupby(keys + ["week"], sort=True, as_index=False)[["spend", "impressions", "clicks", outcome]].sum()
    out = {}
    for key, grp in g.groupby(keys, sort=False):
        grp = grp[grp["impressions"] > 0].tail(12)
        n = len(grp)
        rec = {"weeks": int(n), "ctr_slope": None, "cpo_slope": None, "fatigue": False, "recent_cpo": None, "prior_cpo": None, "recent_change": None}
        if n >= rules["fatigue_weeks"]:
            x = np.arange(n, dtype=float)
            ctr = (grp["clicks"] / grp["impressions"]).to_numpy(dtype=float)
            if np.isfinite(ctr).all() and ctr.mean() > 0:
                rec["ctr_slope"] = float(np.polyfit(x, ctr, 1)[0] / ctr.mean())
            has = grp[outcome].to_numpy(dtype=float) > 0
            if has.sum() >= rules["fatigue_weeks"]:
                cpo = (grp["spend"].to_numpy(dtype=float)[has] / grp[outcome].to_numpy(dtype=float)[has])
                if cpo.mean() > 0:
                    rec["cpo_slope"] = float(np.polyfit(x[has], cpo, 1)[0] / cpo.mean())
            if rec["ctr_slope"] is not None and rec["cpo_slope"] is not None:
                rec["fatigue"] = bool(rec["ctr_slope"] <= -rules["fatigue_slope"] and rec["cpo_slope"] >= rules["fatigue_slope"])
        if n >= 8:
            r, p = grp.tail(4), grp.iloc[-8:-4]
            if r[outcome].sum() > 0 and p[outcome].sum() > 0:
                rec["recent_cpo"] = float(r["spend"].sum() / r[outcome].sum())
                rec["prior_cpo"] = float(p["spend"].sum() / p[outcome].sum())
                rec["recent_change"] = rec["recent_cpo"] / rec["prior_cpo"] - 1.0
        out[key if isinstance(key, tuple) else (key,)] = rec
    return out


def _verdicts(g, bench, total_spend, cur, rules, outcome_word, trends=None, keys=None):
    """Attach verdict + machine-written reason to every row of an aggregated frame."""
    min_spend = max(rules["min_spend_share"] * total_spend, 0.0)
    verdicts, reasons, ratios, basis = [], [], [], []
    for row in g.itertuples(index=False):
        cls = objective_class(getattr(row, "campaign_objective", "")) if hasattr(row, "campaign_objective") else "outcome"
        metric, name = ("cpo", "cost per %s" % outcome_word)
        if cls == "traffic":
            metric, name = "cpc", "CPC"
        elif cls == "awareness":
            metric, name = "cpm", "CPM"
        peers_missing = False
        if metric == "cpo":
            b = bench.get("cpo")
        else:
            arch = _arch(getattr(row, "platform", ""), getattr(row, "medium", None))
            b = (bench.get("peer") or {}).get((cls, arch)) if arch else None
            peers_missing = b is None
        val = getattr(row, metric)
        val = None if val != val else float(val)
        tr = (trends or {}).get(tuple(getattr(row, k) for k in keys)) if (trends and keys) else None
        thin = []
        if row.spend < min_spend:
            thin.append("spend %s is under %.0f%% of account spend (%s)" % (_money(row.spend, cur), rules["min_spend_share"] * 100, _money(min_spend, cur)))
        if row.days < rules["min_days"]:
            thin.append("ran %d day%s (needs %d)" % (row.days, "" if row.days == 1 else "s", rules["min_days"]))
        if row.clicks < rules["min_clicks"] and cls != "awareness":
            thin.append("%d clicks (needs %d)" % (row.clicks, rules["min_clicks"]))
        ratio = (val / b) if (val is not None and b) else None
        if thin:
            v, why = "insufficient", "Insufficient data: " + "; ".join(thin) + ". No verdict."
        elif peers_missing:
            v = "insufficient"
            why = "Not benchmarked: a %s activity is judged on %s (%s here on %s spend) against at least %d like-for-like campaigns on the same kind of medium, and the account has too few. It is not judged on cost per %s. Review it on reach, frequency and the lift it creates in search and direct demand." % (
                "reach" if cls == "awareness" else "traffic", name, _money(val, cur), _money(row.spend, cur), PEER_MIN, outcome_word)
        elif b is None:
            v, why = "insufficient", "Insufficient data: the account has no %s benchmark to compare with." % name
        elif val is None:
            if metric == "cpo" and row.spend >= rules["zero_outcome_multiple"] * b:
                v = "drop"
                why = "Spent %s over %d days without a single %s — %.1fx the account's median cost per %s (%s)." % (
                    _money(row.spend, cur), row.days, outcome_word, row.spend / b, outcome_word, _money(b, cur))
            else:
                v, why = "insufficient", "Insufficient data: no %s recorded and spend %s is below %.0fx the account median cost per %s (%s)." % (
                    outcome_word, _money(row.spend, cur), rules["zero_outcome_multiple"], outcome_word, _money(b, cur))
        else:
            diff = "%.0f%% %s" % (abs(ratio - 1) * 100, "below" if ratio < 1 else "above")
            facts = "%s %s is %s the %s (%s) on %s spend" % (name, _money(val, cur), diff, "account's spend-weighted median" if metric == "cpo" else "median of like-for-like campaigns", _money(b, cur), _money(row.spend, cur))
            if metric == "cpo":
                facts += ", %s %ss" % ("{:,.0f}".format(row.outcomes), outcome_word)
            if ratio <= rules["continue_ratio"]:
                v, why = "continue", facts + "."
            elif ratio > rules["drop_ratio"]:
                v, why = "drop", facts + " — past the drop line (%.0f%% of median)." % (rules["drop_ratio"] * 100)
            else:
                v, why = "fix", facts + " — inside the fix band (%.0f%%–%.0f%% of median)." % (rules["continue_ratio"] * 100, rules["drop_ratio"] * 100)
            if tr and tr.get("fatigue"):
                why += " Fatigue: CTR falling %.1f%% a week while cost per %s rises %.1f%% a week over %d weeks." % (
                    abs(tr["ctr_slope"]) * 100, outcome_word, tr["cpo_slope"] * 100, tr["weeks"])
                if v == "continue":
                    v = "fix"
                    why += " Downgraded from continue to fix — refresh creative before scaling."
            elif tr and tr.get("recent_change") is not None and abs(tr["recent_change"]) >= 0.25 and metric == "cpo":
                why += " Last 4 weeks: cost per %s %s vs the 4 weeks before (%+.0f%%)." % (outcome_word, _money(tr["recent_cpo"], cur), tr["recent_change"] * 100)
        verdicts.append(v)
        reasons.append(why)
        ratios.append(ratio)
        basis.append(metric if metric != "cpo" else "cost_per_" + outcome_word)
    g = g.copy()
    g["verdict"], g["reason"], g["vs_median"], g["judged_on"] = verdicts, reasons, ratios, basis
    return g


RATIO_COLS = {"ctr", "cvr", "spend_share", "outcome_share", "share_gap", "vs_median", "ctr_slope", "cpo_slope", "roas"}


def _records(g, cols, limit=None):
    g = g if limit is None else g.head(limit)
    cols = [c for c in cols if c in g.columns]
    out = g[cols].copy()
    for c in cols:
        if c in ("first_date", "last_date"):
            out[c] = g[c].dt.strftime("%Y-%m-%d")
        elif out[c].dtype.kind == "f":
            out[c] = out[c].round(6 if c in RATIO_COLS else 2)
    return out.astype(object).where(out.notna(), None).to_dict(orient="records")


METRICS = ["spend", "impressions", "clicks", "leads", "conversions", "revenue", "cpm", "cpc", "ctr", "cvr", "cpl", "cpa", "roas"]


def empty(currency, why):
    return {"has_data": False, "message": why, "window": {"from": None, "to": None}, "currency": currency,
            "totals": {k: None for k in ["spend", "impressions", "clicks", "leads", "conversions", "cpm", "cpc", "ctr", "cvr", "cpl"]},
            "by_platform": [], "by_medium": [], "campaigns": [], "adsets": [], "narratives": [], "final_table": [], "monthly": [],
            "learnings": [], "optimisations": [], "continue": [], "drop": [], "audiences_saved": [], "rules": RULES}


def analyze(payload):
    import numpy as np
    import pandas as pd
    cur = payload.get("currency") or "INR"
    rules = dict(RULES)
    rules.update({k: v for k, v in (payload.get("thresholds") or {}).items() if k in RULES})
    df = _frame(payload)
    if df.empty or float(df["spend"].sum()) <= 0 and float(df["impressions"].sum()) <= 0:
        log("no ad rows to analyse")
        return empty(cur, "No past campaign rows are stored for this brand — connect an ad account (or upload an export) and pull its history.")
    log("analysing %s rows · %d platforms · %d campaigns" % ("{:,}".format(len(df)), df["platform"].nunique(), df.groupby(["platform", "campaign"]).ngroups))

    df["platform_label"] = df["platform"].map(lambda p: LABELS.get(p.lower(), p))
    outcome = "leads" if df["leads"].sum() > 0 else ("conversions" if df["conversions"].sum() > 0 else "clicks")
    outcome_word = {"leads": "lead", "conversions": "conversion", "clicks": "click"}[outcome]
    if outcome != "leads":
        log("no leads recorded in the account — verdicts use cost per %s instead" % outcome_word)

    tot = _agg(df, [], outcome).iloc[0]
    total_spend = float(tot["spend"])
    totals = {k: (None if tot[k] != tot[k] else float(tot[k])) for k in METRICS}
    # "clicks" are link clicks; clicks_all is every click the platform counts (Meta "Clicks (all)").
    totals["clicks_all"] = float(max(df["clicks_all"].sum(), df["clicks"].sum()))
    totals["outcomes"], totals["cost_per_outcome"] = float(tot["outcomes"]), (None if tot["cpo"] != tot["cpo"] else float(tot["cpo"]))

    # ── campaign level ──
    ck = ["platform", "medium", "campaign"]
    obj = {"campaign_objective": ("campaign_objective", lambda s: s[s != ""].mode().iat[0] if (s != "").any() else ""),
           "adsets": ("adset", "nunique"), "narratives": ("narrative", "nunique")}
    # a campaign that ran on several mediums is judged once, on its dominant medium
    camp_medium = df.groupby(["platform", "campaign", "medium"], as_index=False)["spend"].sum().sort_values("spend", ascending=False).drop_duplicates(["platform", "campaign"])
    dfc = df.drop(columns=["medium"]).merge(camp_medium[["platform", "campaign", "medium"]], on=["platform", "campaign"], how="left")
    camps = _agg(dfc, ck, outcome, obj)
    camps["class"] = camps["campaign_objective"].map(objective_class)
    oc = camps[camps["class"] == "outcome"]
    oc = oc[oc["outcomes"] > 0]
    bench = {
        "cpo": weighted_median(oc["cpo"], oc["spend"]) if len(oc) else None,
        "cpc": weighted_median(camps["cpc"], camps["spend"]),
        "cpm": weighted_median(camps["cpm"], camps["spend"]),
        "peer": {},
    }
    if bench["cpo"] is None:
        bench["cpo"] = weighted_median(camps["cpo"], camps["spend"])
    camps["arch"] = [_arch(a, b) for a, b in zip(camps["platform"], camps["medium"])]
    for (cls, arch), grp in camps[camps["class"] != "outcome"].groupby(["class", "arch"]):
        if len(grp) >= PEER_MIN:
            bench["peer"][(cls, arch)] = weighted_median(grp["cpc" if cls == "traffic" else "cpm"], grp["spend"])
    log("benchmarks (spend-weighted medians): cost per %s %s · CPC %s · CPM %s" % (outcome_word, _money(bench["cpo"], cur), _money(bench["cpc"], cur), _money(bench["cpm"], cur)))
    ctrend = _trend(dfc, ck, outcome, rules)
    camps = _shares(_verdicts(camps, bench, total_spend, cur, rules, outcome_word, ctrend, ck)).sort_values("spend", ascending=False)
    camps["fatigue"] = [bool(ctrend.get((r.platform, r.medium, r.campaign), {}).get("fatigue")) for r in camps.itertuples(index=False)]
    camps["ctr_slope"] = [ctrend.get((r.platform, r.medium, r.campaign), {}).get("ctr_slope") for r in camps.itertuples(index=False)]
    camps["cpo_slope"] = [ctrend.get((r.platform, r.medium, r.campaign), {}).get("cpo_slope") for r in camps.itertuples(index=False)]
    camps["objective"] = camps["campaign_objective"]

    # ── ad set level ──
    ak = ["platform", "medium", "campaign", "adset"]
    aobj = {"campaign_objective": ("campaign_objective", "first"),
            "audience": ("audience", lambda s: s[s != ""].mode().iat[0] if (s != "").any() else "")}
    adsets = _agg(df[df["adset"] != ""], ak, outcome, aobj) if (df["adset"] != "").any() else None
    if adsets is not None and len(adsets):
        adsets = _shares(_verdicts(adsets, bench, total_spend, cur, dict(rules, min_spend_share=rules["min_spend_share"] / 2), outcome_word)).sort_values("spend", ascending=False)

    # ── narrative (creative) level ──
    nk = ["platform", "narrative"]
    narr = None
    if (df["narrative"] != "").any():
        narr = _agg(df[df["narrative"] != ""], nk, outcome, {"campaigns": ("campaign", "nunique"), "campaign_objective": ("campaign_objective", lambda s: s.mode().iat[0] if len(s) else "")})
        ntrend = _trend(df[df["narrative"] != ""], nk, outcome, rules)
        narr = _shares(_verdicts(narr, bench, total_spend, cur, dict(rules, min_spend_share=rules["min_spend_share"] / 2), outcome_word, ntrend, nk)).sort_values("spend", ascending=False)
        narr["fatigue"] = [bool(ntrend.get((r.platform, r.narrative), {}).get("fatigue")) for r in narr.itertuples(index=False)]

    # ── audiences ──
    aud = None
    if (df["audience"] != "").any():
        aud = _agg(df[df["audience"] != ""], ["platform", "audience"], outcome, {"adsets": ("adset", "nunique"), "campaign_objective": ("campaign_objective", lambda s: s.mode().iat[0] if len(s) else "")})
        aud = _shares(_verdicts(aud, bench, total_spend, cur, dict(rules, min_spend_share=rules["min_spend_share"] / 2), outcome_word)).sort_values("spend", ascending=False)

    by_platform = _shares(_agg(df, ["platform"], outcome, {"campaigns": ("campaign", "nunique"), "mediums": ("medium", "nunique")})).sort_values("spend", ascending=False)
    by_platform["label"] = by_platform["platform"].map(lambda p: LABELS.get(p.lower(), p))
    by_medium = _shares(_agg(df, ["platform", "medium"], outcome, {"campaigns": ("campaign", "nunique")})).sort_values("spend", ascending=False)
    by_objective = _shares(_agg(df.assign(campaign_objective=df["campaign_objective"].replace("", "(not set)")), ["campaign_objective"], outcome, {"campaigns": ("campaign", "nunique")})).sort_values("spend", ascending=False)

    df["month"] = df["date"].dt.strftime("%Y-%m")
    monthly = _agg(df, ["month"], outcome, {"campaigns": ("campaign", "nunique")}).sort_values("month")
    pm = _agg(df, ["platform", "month"], outcome).sort_values(["platform", "month"])
    weekly = _agg(df.assign(week=df["date"].dt.to_period("W-SUN").dt.start_time.dt.strftime("%Y-%m-%d")), ["week"], outcome).sort_values("week")
    dow = _agg(df.assign(dow=df["date"].dt.dayofweek), ["dow"], outcome).sort_values("dow")
    dow["day"] = dow["dow"].map(lambda i: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][int(i)])
    dow = _shares(dow)

    final = _agg(df, ["platform", "medium", "campaign", "adset", "narrative"], outcome, {"audience": ("audience", "first")}).sort_values("spend", ascending=False)
    log("final table: %s platform → medium → campaign → ad set → narrative lines" % "{:,}".format(len(final)))

    # week-to-week volatility of the account's cost per outcome (used by the benchmark agent for range width)
    wv = weekly[weekly["outcomes"] > 0]["cpo"]
    volatility = float(wv.std() / wv.mean()) if len(wv) >= 6 and wv.mean() > 0 else None

    # ── peak month (festive spike detection, by the numbers only) ──
    peak = None
    full = monthly[monthly["days"] >= 20]
    if len(full) >= 4:
        med_spend, med_cpm = float(full["spend"].median()), float(full["cpm"].median())
        top = full.sort_values("spend", ascending=False).iloc[0]
        if med_spend > 0 and top["spend"] / med_spend >= 1.25:
            peak = {"month": top["month"], "spend": float(top["spend"]), "spend_vs_median": float(top["spend"] / med_spend),
                    "cpm_vs_median": (float(top["cpm"] / med_cpm) if med_cpm > 0 and top["cpm"] == top["cpm"] else None),
                    "cpl": None if top["cpl"] != top["cpl"] else float(top["cpl"]),
                    "cpl_vs_account": (float(top["cpl"] / totals["cpl"]) if totals["cpl"] and top["cpl"] == top["cpl"] else None)}

    # ── machine-written learnings / optimisations (numbers only; the model may rewrite the prose, never the numbers) ──
    learn, opt = [], []
    judged = camps[camps["verdict"] != "insufficient"]
    cont, drop, fix = camps[camps["verdict"] == "continue"], camps[camps["verdict"] == "drop"], camps[camps["verdict"] == "fix"]
    if len(by_platform) > 1:
        bp = by_platform[by_platform["cpo"].notna()].sort_values("cpo")
        if len(bp) > 1:
            a, z = bp.iloc[0], bp.iloc[-1]
            learn.append("%s is the cheapest platform per %s at %s (%s of spend, %s of %ss); %s is the dearest at %s (%s of spend, %s of %ss)." % (
                a["label"], outcome_word, _money(a["cpo"], cur), _pct(a["spend_share"], 0), _pct(a["outcome_share"], 0), outcome_word,
                z["label"], _money(z["cpo"], cur), _pct(z["spend_share"], 0), _pct(z["outcome_share"], 0), outcome_word))
    bm = by_medium[(by_medium["cpo"].notna()) & (by_medium["spend"] >= 0.03 * total_spend)].sort_values("cpo")
    if len(bm) > 1:
        a, z = bm.iloc[0], bm.iloc[-1]
        learn.append("Best medium: %s · %s at %s per %s (CTR %s, click-to-%s %s). Weakest with real spend: %s · %s at %s." % (
            LABELS.get(a["platform"].lower(), a["platform"]), a["medium"], _money(a["cpo"], cur), outcome_word, _pct(a["ctr"]), outcome_word, _pct(a["cvr"] if outcome == "leads" else None),
            LABELS.get(z["platform"].lower(), z["platform"]), z["medium"], _money(z["cpo"], cur)))
    if len(cont) and total_spend > 0:
        learn.append("%d of %d judged campaigns earn a continue against the account median cost per %s (%s): they took %s of spend and returned %s of %ss." % (
            len(cont), len(judged), outcome_word, _money(bench["cpo"], cur), _pct(cont["spend"].sum() / total_spend, 0),
            _pct(cont["outcomes"].sum() / tot["outcomes"] if tot["outcomes"] else None, 0), outcome_word))
    if len(drop):
        saved = float(drop["spend"].sum())
        learn.append("%d campaign%s sit past the drop line and consumed %s (%s of spend) for %s of %ss." % (
            len(drop), "" if len(drop) == 1 else "s", _money(saved, cur), _pct(saved / total_spend, 0), _pct(drop["outcomes"].sum() / tot["outcomes"] if tot["outcomes"] else None, 0), outcome_word))
        if bench["cpo"]:
            opt.append("Stop the %d drop-verdict campaign%s and move their %s to the continue set: at the continue set's blended cost per %s (%s) that spend would have bought about %s %ss instead of %s — an upper bound, because cost per %s rises as the continue set is scaled." % (
                len(drop), "" if len(drop) == 1 else "s", _money(saved, cur), outcome_word,
                _money(cont["spend"].sum() / cont["outcomes"].sum() if len(cont) and cont["outcomes"].sum() else bench["cpo"], cur),
                "{:,.0f}".format(saved / (cont["spend"].sum() / cont["outcomes"].sum() if len(cont) and cont["outcomes"].sum() else bench["cpo"])), outcome_word, "{:,.0f}".format(drop["outcomes"].sum()), outcome_word))
    if narr is not None and len(narr[narr["cpo"].notna()]) > 1:
        nn = narr[(narr["cpo"].notna()) & (narr["verdict"] != "insufficient") & (narr["judged_on"].str.startswith("cost_per"))].sort_values("cpo")
        if len(nn) > 1:
            a, z = nn.iloc[0], nn.iloc[-1]
            learn.append("Creative: \"%s\" (%s) delivered the lowest cost per %s at %s with CTR %s; \"%s\" was the weakest at %s with CTR %s." % (
                a["narrative"], LABELS.get(a["platform"].lower(), a["platform"]), outcome_word, _money(a["cpo"], cur), _pct(a["ctr"]), z["narrative"], _money(z["cpo"], cur), _pct(z["ctr"])))
            opt.append("Build the next creative round on \"%s\"; retire \"%s\" (cost per %s %.1fx the best narrative)." % (a["narrative"], z["narrative"], outcome_word, z["cpo"] / a["cpo"]))
    if aud is not None:
        aa = aud[(aud["cpo"].notna()) & (aud["verdict"] != "insufficient") & (aud["judged_on"].str.startswith("cost_per"))].sort_values("cpo")
        if len(aa) > 1:
            a, z = aa.iloc[0], aa.iloc[-1]
            learn.append("Audience: \"%s\" converts at %s per %s; \"%s\" costs %s (%.1fx)." % (a["audience"], _money(a["cpo"], cur), outcome_word, z["audience"], _money(z["cpo"], cur), z["cpo"] / a["cpo"]))
    fat = camps[camps["fatigue"]]
    for r in fat.head(3).itertuples(index=False):
        opt.append("Refresh creative on \"%s\": CTR is falling %.1f%% a week while cost per %s rises %.1f%% a week." % (r.campaign, abs(r.ctr_slope) * 100, outcome_word, r.cpo_slope * 100))
    if peak:
        s = "Peak month %s: spend %.1fx the median month" % (peak["month"], peak["spend_vs_median"])
        if peak["cpm_vs_median"]:
            s += ", CPM %.2fx" % peak["cpm_vs_median"]
        if peak["cpl_vs_account"]:
            s += ", CPL %s (%.2fx the account average)" % (_money(peak["cpl"], cur), peak["cpl_vs_account"])
        learn.append(s + ".")
    dd = dow[dow["cpo"].notna()]
    if len(dd) == 7 and dd["cpo"].min() > 0 and dd["cpo"].max() / dd["cpo"].min() >= 1.15:
        a, z = dd.sort_values("cpo").iloc[0], dd.sort_values("cpo").iloc[-1]
        learn.append("Day of week: %s is cheapest per %s (%s), %s dearest (%s) — a %.0f%% spread." % (a["day"], outcome_word, _money(a["cpo"], cur), z["day"], _money(z["cpo"], cur), (z["cpo"] / a["cpo"] - 1) * 100))
        opt.append("Weight daily budgets towards %s and trim %s (cost per %s gap %.0f%%)." % (a["day"], z["day"], outcome_word, (z["cpo"] / a["cpo"] - 1) * 100))
    for r in fix.head(3).itertuples(index=False):
        opt.append("Fix \"%s\" (%s · %s): %s" % (r.campaign, LABELS.get(r.platform.lower(), r.platform), r.medium, r.reason))
    cls_map = {o: objective_class(o) for o in df["campaign_objective"].unique()}
    dfo = df[df["campaign_objective"].map(cls_map) == "outcome"]
    bmo = _shares(_agg(dfo, ["platform", "medium"], outcome)) if len(dfo) else by_medium.head(0)
    over = bmo[(bmo["share_gap"] <= -0.05)].sort_values("share_gap")
    for r in over.head(2).itertuples(index=False):
        opt.append("%s · %s takes %s of outcome-objective spend but returns %s of %ss — cap it until its cost per %s (%s) approaches the account's %s." % (
            LABELS.get(r.platform.lower(), r.platform), r.medium, _pct(r.spend_share, 0), _pct(r.outcome_share, 0), outcome_word, outcome_word, _money(r.cpo, cur), _money(totals["cost_per_outcome"], cur)))
    thin_n = int((camps["verdict"] == "insufficient").sum())
    if thin_n:
        learn.append("%d campaign%s carry no verdict: too little delivery (under %.0f%% of spend, %d days or %d clicks) or a reach / traffic activity with no like-for-like peers to benchmark against." % (
            thin_n, "" if thin_n == 1 else "s", rules["min_spend_share"] * 100, rules["min_days"], rules["min_clicks"]))

    ccols = ["platform", "medium", "campaign", "objective", "class", "spend", "impressions", "clicks", "leads", "conversions", "revenue", "cpm", "cpc", "ctr", "cvr", "cpl", "cpa", "roas",
             "days", "first_date", "last_date", "adsets", "narratives", "spend_share", "outcome_share", "verdict", "reason", "vs_median", "judged_on", "fatigue", "ctr_slope", "cpo_slope"]
    brief = lambda g: [{"platform": r.platform, "medium": r.medium, "campaign": r.campaign, "spend": float(r.spend), "leads": float(r.leads),
                        "cpl": None if r.cpl != r.cpl else float(r.cpl), "reason": r.reason} for r in g.itertuples(index=False)]
    saved = []
    if aud is not None:
        keep = aud[aud["verdict"].isin(["continue", "fix"])].sort_values("cpo")
        saved = _records(keep, ["platform", "audience", "spend", "impressions", "clicks", "leads", "ctr", "cvr", "cpl", "cpm", "adsets", "verdict", "reason"], 25)

    out = {
        "has_data": True,
        "window": {"from": df["date"].min().strftime("%Y-%m-%d"), "to": df["date"].max().strftime("%Y-%m-%d"), "days": int(df["date"].nunique())},
        "currency": cur,
        "outcome_metric": outcome,
        "totals": totals,
        "counts": {"rows": int(len(df)), "platforms": int(df["platform"].nunique()), "mediums": int(by_medium.shape[0]), "campaigns": int(len(camps)),
                   "adsets": int(0 if adsets is None else len(adsets)), "narratives": int(0 if narr is None else len(narr)), "audiences": int(0 if aud is None else len(aud)),
                   "continue": int(len(cont)), "fix": int(len(fix)), "drop": int(len(drop)), "insufficient": thin_n},
        "benchmarks": {"peer_medians": [{"class": k[0], "medium_type": k[1], "value": v} for k, v in bench["peer"].items()], "cost_per_outcome_median": bench["cpo"], "cpc_median": bench["cpc"], "cpm_median": bench["cpm"], "weekly_volatility": volatility,
                       "method": "spend-weighted median across campaigns: half of the spend ran below this cost per %s, half above. Reach and traffic campaigns are compared on CPM / CPC with at least %d like-for-like campaigns, or not at all" % (outcome_word, PEER_MIN)},
        "rules": rules,
        "by_platform": _records(by_platform, ["platform", "label", "campaigns", "mediums"] + METRICS + ["spend_share", "outcome_share", "share_gap", "days"]),
        "by_medium": _records(by_medium, ["platform", "medium", "campaigns"] + METRICS + ["spend_share", "outcome_share", "share_gap", "days"], 60),
        "by_objective": _records(by_objective, ["campaign_objective", "campaigns"] + METRICS + ["spend_share", "outcome_share"], 20),
        "campaigns": _records(camps, ccols, 120),
        "adsets": [] if adsets is None else _records(adsets, ["platform", "medium", "campaign", "adset", "audience"] + METRICS + ["days", "spend_share", "outcome_share", "verdict", "reason", "vs_median"], 150),
        "narratives": [] if narr is None else _records(narr, ["platform", "narrative", "campaigns"] + METRICS + ["days", "spend_share", "outcome_share", "verdict", "reason", "judged_on", "fatigue"], 60),
        "audiences": [] if aud is None else _records(aud, ["platform", "audience", "adsets"] + METRICS + ["spend_share", "outcome_share", "verdict", "reason", "judged_on"], 60),
        "final_table": _records(final, ["platform", "medium", "campaign", "adset", "audience", "narrative", "spend", "impressions", "clicks", "leads", "cpm", "cpc", "ctr", "cpl"], 300),
        "final_table_rows": int(len(final)),
        "monthly": _records(monthly, ["month", "campaigns", "days"] + METRICS),
        "platform_monthly": _records(pm, ["platform", "month", "spend", "impressions", "clicks", "leads", "cpm", "cpc", "cpl"], 240),
        "weekly": _records(weekly.tail(60), ["week", "spend", "impressions", "clicks", "leads", "cpm", "cpc", "ctr", "cpl"]),
        "day_of_week": _records(dow, ["day", "spend", "clicks", "leads", "ctr", "cpc", "cpl", "spend_share", "outcome_share"]),
        "peak_month": peak,
        "learnings": learn,
        "optimisations": opt,
        "continue": brief(cont.head(40)),
        "fix": brief(fix.head(40)),
        "drop": brief(drop.head(40)),
        "audiences_saved": saved,
    }
    # keep the stored output under ~140 KB: trim the long tables (largest spenders stay) and say what was trimmed
    import json
    from pcm.util import to_jsonable
    full = {"final_table": int(len(final)), "adsets": out["counts"]["adsets"], "campaigns": out["counts"]["campaigns"], "narratives": out["counts"]["narratives"], "audiences": out["counts"]["audiences"]}
    steps = [("adsets", 100), ("final_table", 200), ("campaigns", 80), ("adsets", 60), ("audiences", 40), ("narratives", 40), ("platform_monthly", 120), ("final_table", 150),
             ("campaigns", 50), ("adsets", 40), ("audiences", 25), ("platform_monthly", 0), ("final_table", 100), ("campaigns", 30), ("adsets", 25), ("weekly", 26), ("final_table", 60)]
    for key, n in steps:
        if len(json.dumps(to_jsonable(out))) <= 140000:
            break
        out[key] = out[key][:n]
    out["truncated"] = {k: {"shown": len(out[k]), "total": v} for k, v in full.items() if len(out[k]) < v}
    if out["truncated"]:
        log("output trimmed to fit: " + ", ".join("%s %d of %d" % (k, v["shown"], v["total"]) for k, v in out["truncated"].items()) + " (largest by spend kept; totals cover everything)")
    log("verdicts: %d continue · %d fix · %d drop · %d insufficient data" % (len(cont), len(fix), len(drop), thin_n))
    return out
