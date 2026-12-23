"""pam.indices — S5: every index of the catalogue, at every level it applies to, with both benchmarks (slice B).

`indices_compute` reads the canonical layer (CSV exports of fact_daily, dim_entity, fact_ga4_daily and the
first-party side tables), runs the pure functions in `core` once for the audit window and once for the six months
before it (the brand's own benchmark), attaches the category medians it is handed, scores each value and builds the
headline Performance Audit Score. Nothing loops over daily rows: pandas group-bys produce per-entity series and
totals; Python-level loops run over entities (campaigns, ad sets, creatives), never over days.
"""
import math, os

from pam.indices import core as C

LEVEL_KEYS = {"account": [], "platform": ["platform"], "campaign": ["platform", "campaign"], "adset": ["platform", "campaign", "adset"], "creative": ["platform", "campaign", "adset", "ad"]}
SUMS = ["spend", "impressions", "clk", "res"]
CONVERSION_OBJECTIVES = ("leads", "sales", "app_installs", "messages")
UNITS = {"mei": "ratio", "cpa_decomp": "pct", "csi": "pct", "ids": "score", "funnel_leak": "pct", "fatigue": "pct", "freq_sat": "ratio", "learning": "pct", "fragmentation": "ratio",
         "search_waste": "pct", "is_loss": "pct", "qs_mix": "index", "pacing": "pct", "hhi": "ratio", "brand_lift": "pct", "lqi": "pct", "ad_sov": "pct", "search_sov": "pct",
         "social_sov": "pct", "algo_align": "pct", "lp_health": "score"}
# Documented defaults, used when S1's checks are not available (the output says so).
DEFAULT_CHECKS = [
    {"rule_key": "default.meta.learning.50_per_week", "platform": "meta", "metric": "conversions_7d", "level": "adset", "op": ">=", "threshold": 50, "window_days": 7},
    {"rule_key": "default.meta.ads_per_adset.max_6", "platform": "meta", "metric": "ads_per_adset", "level": "adset", "op": "<=", "threshold": 6, "window_days": 0},
    {"rule_key": "default.google.smart_bidding.30_per_30d", "platform": "google_ads", "metric": "conversions_30d", "level": "campaign", "op": ">=", "threshold": 30, "window_days": 30},
    {"rule_key": "default.google.search.lost_is_budget_10", "platform": "google_ads", "metric": "lost_is_budget", "level": "campaign", "op": "<=", "threshold": 0.10, "window_days": 0},
    {"rule_key": "default.google.search.quality_score_7", "platform": "google_ads", "metric": "quality_score", "level": "campaign", "op": ">=", "threshold": 7, "window_days": 0},
]
METRIC_ALIASES = {
    "conversions_7d": ("conversions7d", "weeklyconversions", "conversionsperweek", "conversionsperadsetweek", "adsetweeklyconversions", "optimizationeventsperweek", "optimisationeventsperweek",
                       "conversionsperadsetper7d", "learningconversions", "adsetconversions7d", "conversionsweekly", "resultsperweek", "results7d", "resultsperadset7d"),
    "adset_weekly_spend_over_cpa": ("adsetweeklyspendovercpa", "weeklyspendovercpa"),
    "spend_share_qs_le_4": ("spendshareqsle4", "lowqualityscorespendshare"),
    "search_waste_share": ("searchwasteshare",),
    "lcp_seconds": ("lcpseconds", "lcp"), "inp_ms": ("inpms", "inp"), "cls": ("cls",),
    "conversions_30d": ("conversions30d", "monthlyconversions", "conversionspermonth", "conversionsper30d", "campaignconversions30d"),
    "ads_per_adset": ("adsperadset", "activeadsperadset", "creativesperadset", "adsperadgroup"),
    "adsets_per_campaign": ("adsetspercampaign", "activeadsetspercampaign", "adgroupspercampaign"),
    "frequency_7d": ("frequency7d", "weeklyfrequency", "frequency", "frequencyperweek"),
    "quality_score": ("qualityscore", "qs", "spendweightedqualityscore", "avgqualityscore"),
    "lost_is_budget": ("lostisbudget", "searchlostisbudget", "impressionsharelostbudget", "islostbudget", "lostimpressionsharebudget"),
    "lost_is_rank": ("lostisrank", "searchlostisrank", "impressionsharelostrank", "islostrank", "lostimpressionsharerank"),
    "impression_share": ("impressionshare", "searchimpressionshare", "is"),
    "ctr": ("ctr",), "cvr": ("cvr", "conversionrate"),
    "daily_budget_to_cpa": ("dailybudgettocpa", "budgettocpa", "dailyspendtocpa", "dailybudgetcparatio"),
    "adsets_per_lakh_week": ("adsetsperlakhweek", "fragmentation", "adsetsperlakh", "activeadsetsperlakh", "adsetsperunitweeklybudget"),
    "learning_spend_share": ("learningspendshare", "learninghealth", "spendshareexitedlearning"),
    "search_waste_pct": ("searchwastepct", "searchwaste"), "csi": ("csi", "clicktosession", "clicktosessionintegrity"),
}


def _norm(s):
    import re
    return re.sub(r"[^a-z0-9]+", "", str(s or "").lower())


def metric_name(raw):
    n = _norm(raw)
    for canon, al in METRIC_ALIASES.items():
        if n == _norm(canon) or n in al:
            return canon
    return None


def _read(path, text_cols=(), date_cols=()):
    import pandas as pd
    if not path or not os.path.exists(path):
        return pd.DataFrame()
    try:
        df = pd.read_csv(path, dtype={c: str for c in text_cols}, keep_default_na=False, na_values=[""], low_memory=False)
    except pd.errors.EmptyDataError:        # a query with no rows writes a file with no header
        df = pd.DataFrame()
    os.remove(path)
    if df.empty:
        return pd.DataFrame()
    for c in text_cols:
        if c in df:
            df[c] = df[c].fillna("")
    for c in date_cols:
        if c in df:
            df[c] = pd.to_datetime(df[c].astype(str).str.slice(0, 10), errors="coerce")
    for c in df.columns:
        if c == "in_window":
            df[c] = df[c].astype(str).str.lower().isin(("true", "t", "1"))
        elif c not in text_cols and c not in date_cols:
            df[c] = pd.to_numeric(df[c], errors="coerce")
    return df


def _ek(df, level):
    """Vectorised entity key for a level ('' at account level)."""
    import pandas as pd
    keys = LEVEL_KEYS[level]
    if not keys:
        return pd.Series("", index=df.index)
    out = df[keys[0]].astype(str)
    for k in keys[1:]:
        out = out + "|" + df[k].astype(str)
    return out.str.strip().str.lower()


def _totals(df, level, cols=SUMS):
    """Sums per entity → DataFrame indexed by entity key, with `platform`."""
    import pandas as pd
    if df.empty:
        return pd.DataFrame(columns=list(cols) + ["platform"])
    d = df.assign(_ek=_ek(df, level))
    if level == "adset":
        d = d[d["adset"] != ""]
    if level == "creative":
        d = d[d["ad"] != ""]
    out = d.groupby("_ek", sort=False)[list(cols)].sum()
    out["platform"] = d.groupby("_ek", sort=False)["platform"].first() if level != "account" else ""
    return out


def _rates_of(row):
    return C.rates(row["spend"], row["impressions"], row["clk"], row["res"]) if row is not None else None


def _row(tot, ek):
    return tot.loc[ek] if (len(tot) and ek in tot.index) else None


def _daily(df, level, cols):
    """{entity_key: DataFrame(date-indexed sums)} — one group-by, then a split per entity."""
    if df.empty:
        return {}
    d = df.assign(_ek=_ek(df, level))
    g = d.groupby(["_ek", "date"], sort=True)[list(cols)].sum().reset_index()
    return {k: v.set_index("date")[list(cols)] for k, v in g.groupby("_ek", sort=False)}


class Store(dict):
    """(index_key, level, entity_key) → row."""

    def put(self, key, level, ek, platform, res, score=None, basis="observed", **extra):
        res = dict(res or {})
        value = res.pop("value", None)
        reason = res.pop("reason", None)
        ci_low, ci_high, sig = res.pop("ci_low", None), res.pop("ci_high", None), res.pop("significant", None)
        computed = value is not None or bool(res.get("computed"))
        row = {"index_key": key, "level": level, "entity_key": ek, "platform": platform or "", "value": value, "unit": UNITS.get(key, ""), "score": score if computed else None,
               "status": C.status_of(score if computed else None), "ci_low": ci_low, "ci_high": ci_high, "significant": sig, "basis": basis,
               "reason_na": None if computed else (reason or "could not be computed"), "detail": res, "computed": computed}
        row.update(extra)
        self[(key, level, ek)] = row
        return row


def _na(store, key, reason, platforms=()):
    store.put(key, "account", "", "", {"value": None, "reason": reason})


# ───────────────────────────── the period pass ─────────────────────────────
def compute_period(D, inp, is_window, other=None):
    """Every index for one period. `other` is the history pass's totals when this is the window pass (the indices
    that compare the window with the brand's own history need both)."""
    import numpy as np
    import pandas as pd
    from pam import stats
    from pam.util import log
    S = Store()
    F = D["F"][D["F"]["in_window"] == is_window]
    G = D["G"][D["G"]["in_window"] == is_window] if len(D["G"]) else D["G"]
    lo, hi = pd.Timestamp(inp["window"]["from"] if is_window else inp["history"]["from"]), pd.Timestamp(inp["window"]["to"] if is_window else inp["history"]["to"])
    n_boot = 1000 if is_window else 0
    stage_of, obj_of, type_of = D["stage_of"], D["obj_of"], D["type_of"]
    T = {lv: _totals(F, lv) for lv in LEVEL_KEYS}
    S.totals = T
    if F.empty:
        return S
    camp_keys = list(T["campaign"].index)
    plat_of = T["campaign"]["platform"].to_dict()
    platforms = list(T["platform"].index)
    max_cre = int(inp.get("max_creatives") or 400) if is_window else 200
    top_creatives = list(T["creative"].sort_values("spend", ascending=False).index[:max_cre]) if len(T["creative"]) else []
    ck = lambda ek: "|".join(ek.split("|")[:2])        # campaign key of any deeper entity key

    def category(platform, stage, metric):
        cat = D["category"]
        for k in ((platform, stage, metric), (platform, "", metric), ("all", stage, metric), ("all", "", metric)):
            if k in cat:
                return cat[k]["median"]
        return None

    # ── Media Efficiency Index & CPA decomposition: the window against the brand's own six months ──
    if is_window:
        H = other.totals if other is not None else {lv: _totals(F.iloc[0:0], lv) for lv in LEVEL_KEYS}
        h_acc = _rates_of(_row(H["account"], ""))
        # history by platform × funnel stage, for entities with no history of their own
        Fh = D["F"][~D["F"]["in_window"]]
        hs = {}
        if len(Fh):
            st = Fh.assign(_stage=(Fh["platform"] + "|" + Fh["campaign"]).str.lower().map(stage_of).fillna("")).groupby(["platform", "_stage"])[SUMS].sum()
            hs = {k: C.rates(r["spend"], r["impressions"], r["clk"], r["res"]) for k, r in st.iterrows()}
        for level in LEVEL_KEYS:
            tot = T[level]
            eks = top_creatives if level == "creative" else list(tot.index)
            for ek in eks:
                r = tot.loc[ek]
                plat = r["platform"]
                stage = stage_of.get(ck(ek), "") if level not in ("account", "platform") else ""
                actual = _rates_of(r)
                own, own_basis = None, None
                hr = _row(H[level], ek)
                if hr is not None and hr["impressions"] >= 1000 and hr["spend"] > 0:
                    own, own_basis = _rates_of(hr), "the same %s, trailing 6 months" % ("account" if level == "account" else level)
                elif level not in ("account", "platform") and (plat, stage) in hs:
                    own, own_basis = hs[(plat, stage)], "%s %s campaigns, trailing 6 months" % (plat, stage or "unclassified")
                elif level != "account" and _row(H["platform"], plat) is not None:
                    own, own_basis = _rates_of(H["platform"].loc[plat]), "%s account, trailing 6 months" % plat
                elif h_acc is not None and level != "account":
                    own, own_basis = h_acc, "whole account, trailing 6 months"
                cat = {m: category(plat or "all", stage, m) for m in ("cpm", "cpc", "cpa")}
                m_own = C.mei(actual, own) if own else {"value": None}
                m_cat = C.mei(actual, cat) if any(v for v in cat.values()) else {"value": None}
                v = m_own["value"] if m_own["value"] is not None else m_cat["value"]
                res = {"value": v, "vs_own": m_own["value"], "vs_category": m_cat["value"], "own_basis": own_basis, "components": (m_own if m_own["value"] is not None else m_cat).get("components", {}),
                       "actual": actual, "compared_with": "own history" if m_own["value"] is not None else ("category median" if m_cat["value"] is not None else None),
                       "reason": "no history in the six months before the window and no category benchmark yet"}
                S.put("mei", level, ek, plat, res, C.score_mei(v))

        # CPA decomposition: history → window; when the entity has no history, first half → second half of the window
        mid = lo + (hi - lo) / 2
        for level in ("account", "platform", "campaign", "adset"):
            tot = T[level]
            dw = _daily(F, level, SUMS) if level != "adset" else {}
            dh = _daily(Fh, level, SUMS) if level != "adset" and len(Fh) else {}
            if level == "adset":
                Fa = F[F["adset"] != ""]
                halves = {True: _totals(Fa[Fa["date"] <= mid], level), False: _totals(Fa[Fa["date"] > mid], level)}
            for ek in tot.index:
                r = tot.loc[ek]
                hr = _row(H[level], ek)
                a = b = None
                arr_a = arr_b = None
                if hr is not None and hr["impressions"] >= 1000 and hr["clk"] > 0:
                    a, b, period = hr, r, {"a": dict(inp["history"], label="the six months before the window"), "b": dict(inp["window"], label="the audit window")}
                    arr_a, arr_b = dh.get(ek), dw.get(ek)
                elif level == "adset":
                    a, b = _row(halves[True], ek), _row(halves[False], ek)
                    period = {"a": {"from": inp["window"]["from"], "to": str(mid.date()), "label": "first half of the window"}, "b": {"from": str((mid + pd.Timedelta(days=1)).date()), "to": inp["window"]["to"], "label": "second half of the window"}}
                else:
                    d = dw.get(ek)
                    if d is not None:
                        arr_a, arr_b = d[d.index <= mid], d[d.index > mid]
                        a, b = arr_a.sum(), arr_b.sum()
                    period = {"a": {"from": inp["window"]["from"], "to": str(mid.date()), "label": "first half of the window"}, "b": {"from": str((mid + pd.Timedelta(days=1)).date()), "to": inp["window"]["to"], "label": "second half of the window"}}
                if a is None or b is None:
                    S.put("cpa_decomp", level, ek, r["platform"], {"value": None, "reason": "no delivery in one of the two periods"})
                    continue
                to_d = lambda x: {"spend": float(x["spend"]), "impressions": float(x["impressions"]), "clicks": float(x["clk"]), "results": float(x["res"])}
                dec = C.cpa_decomposition(to_d(a), to_d(b))
                if dec.get("value") is not None and arr_a is not None and arr_b is not None and n_boot:
                    den = "res" if dec["metric"] == "cpa" else "clk"
                    ci = stats.delta_ci(arr_a[["spend", den]].to_numpy(), arr_b[["spend", den]].to_numpy(), stat="ratio", relative=True, n=n_boot)
                    if ci["low"] is not None:
                        dec.update(ci_low=ci["low"] * 100, ci_high=ci["high"] * 100, significant=ci["significant"])
                dec["period"] = period
                dec.pop("a", None), dec.pop("b", None)
                dec["rates_a"], dec["rates_b"] = _rates_of(a), _rates_of(b)
                S.put("cpa_decomp", level, ek, r["platform"], dec, C.score_cpa_change(dec.get("value"), dec.get("significant")))

    # ── GA4-based: Click-to-Session Integrity, Intent Depth, Funnel Leakage ──
    gcols = ["sessions", "engaged_sessions", "users", "new_users", "views", "engagement_seconds", "key_events"]
    if len(G):
        Gp = G[G["platform"].isin(platforms)]
        Gm = Gp[Gp["campaign"] != ""]
        gt = {"account": _totals(Gp, "account", gcols), "platform": _totals(Gp, "platform", gcols), "campaign": _totals(Gm, "campaign", gcols)}
        gd = {"account": _daily(Gp, "account", ["sessions"]), "platform": _daily(Gp, "platform", ["sessions"]), "campaign": _daily(Gm, "campaign", ["sessions"])}
        # Campaigns that collect their results on the platform (lead forms, calls, video views, reach, engagement) are
        # not expected to send website visits: they are left out of the click side of every website-traffic index.
        onp = set(ek for ek in camp_keys if C.on_platform(type_of.get(ek), obj_of.get(ek)))
        Fs = F[~_ek(F, "campaign").isin(onp)] if onp else F
        Ts = {lv: _totals(Fs, lv) for lv in ("account", "platform", "campaign")}
        S.site_totals = Ts
        fd = {lv: _daily(Fs, lv, ["clk"]) for lv in ("account", "platform", "campaign")}
        # reference distribution for the Intent Depth Score: campaign × week cells of paid traffic, both periods
        ref = D.get("ids_ref")
        for level in ("account", "platform", "campaign"):
            for ek in T[level].index:
                r = T[level].loc[ek]
                if level == "campaign" and ek in onp:
                    for key in ("csi", "ids") + (("funnel_leak",) if is_window else ()):
                        S.put(key, level, ek, r["platform"], {"value": None, "reason": C.ON_PLATFORM_WHY})
                    continue
                rs = _row(Ts[level], ek)
                if rs is None:
                    for key in ("csi", "ids") + (("funnel_leak",) if is_window else ()):
                        S.put(key, level, ek, r["platform"], {"value": None, "reason": "not applicable: every campaign here collects its results on the platform itself, so none is expected to send visits to the website"})
                    continue
                r = rs
                g = _row(gt[level], ek)
                if g is None or g["sessions"] <= 0:
                    why = "no GA4 paid sessions are tied to this campaign (untagged, or the utm_campaign does not match)" if level == "campaign" else "no GA4 paid sessions for this platform"
                    for key in ("csi", "ids") + (("funnel_leak",) if is_window else ()):
                        S.put(key, level, ek, r["platform"], {"value": None, "reason": why})
                    continue
                # CSI
                if r["clk"] < 100:
                    S.put("csi", level, ek, r["platform"], {"value": None, "reason": "below minimum data: %d click(s), 100 needed" % int(r["clk"])})
                else:
                    res = C.csi(float(g["sessions"]), float(r["clk"]))
                    if n_boot and ek in gd[level] and ek in fd[level]:
                        j = fd[level][ek].join(gd[level][ek], how="outer").fillna(0.0)
                        lo_, hi_ = stats.bootstrap_ci(j[["sessions", "clk"]].to_numpy(), stat="ratio", n=n_boot)
                        if lo_ is not None:
                            res.update(ci_low=lo_ * 100, ci_high=hi_ * 100)
                    S.put("csi", level, ek, r["platform"], res, C.score_csi(res["value"]))
                # IDS
                comp = C.ids_components(g["sessions"], g["engaged_sessions"], g["engagement_seconds"], g["views"], g["key_events"], g["users"], g["new_users"])
                if g["sessions"] < 100:
                    S.put("ids", level, ek, r["platform"], {"value": None, "reason": "below minimum data: %d session(s), 100 needed" % int(g["sessions"])})
                elif not ref:
                    S.put("ids", level, ek, r["platform"], {"value": None, "reason": "below minimum data: fewer than 8 campaign-weeks with 30 or more paid sessions to form the brand's own distribution"})
                else:
                    res = C.intent_depth(comp, ref["mean"], ref["std"])
                    res.update(components=comp, sessions=float(g["sessions"]), note="scroll depth is not in the canonical layer and is not part of the blend")
                    S.put("ids", level, ek, r["platform"], res, C.score_ids(res.get("value")))
                # Funnel leakage (window, against the same entity's own history)
                if is_window:
                    stages = [("impressions", float(r["impressions"])), ("clicks", float(r["clk"])), ("sessions", float(g["sessions"])), ("engaged_sessions", float(g["engaged_sessions"])), ("key_events", float(g["key_events"]))]
                    bench, bench_basis = None, None
                    for b_level, b_ek, label in ((level, ek, "the same %s, trailing 6 months" % level), ("account", "", "whole account, trailing 6 months")):
                        hr, hg = _row(getattr(other, "site_totals", other.totals)[b_level], b_ek) if other is not None else None, _row(other.ga4[b_level], b_ek) if other is not None and getattr(other, "ga4", None) else None
                        if hr is not None and hg is not None and hr["impressions"] >= 1000 and hg["sessions"] >= 50:
                            hst = [float(hr["impressions"]), float(hr["clk"]), float(hg["sessions"]), float(hg["engaged_sessions"]), float(hg["key_events"])]
                            names = [s[0] for s in stages]
                            bench = {"%s>%s" % (names[i], names[i + 1]): C.div(hst[i + 1], hst[i]) for i in range(4)}
                            bench_basis = label
                            break
                    if not bench:
                        S.put("funnel_leak", level, ek, r["platform"], {"value": None, "reason": "no history in the six months before the window to benchmark the funnel steps against", "stages": stages})
                    else:
                        res = C.funnel_leakage(stages, bench)
                        res.update(stages=[{"stage": n, "value": v} for n, v in stages], benchmark_basis=bench_basis)
                        S.put("funnel_leak", level, ek, r["platform"], res, C.score_funnel(res.get("value")))
        S.ga4 = gt
    else:
        S.ga4 = None
        for key in ("csi", "ids") + (("funnel_leak",) if is_window else ()):
            S.put(key, "account", "", "", {"value": None, "reason": "GA4 is not connected (or holds no paid sessions in this period) — data needed"})

    # ── Creative Fatigue ──
    reach = D["reach"]
    ad_reach = {}
    if len(reach):
        rr = reach[(reach["level"] == "ad") & (reach["reach"] > 0)]
        if len(rr):
            ad_reach = rr.assign(_ek=_ek(rr, "creative")).groupby("_ek")["reach"].max().to_dict()
    cre = {}
    if top_creatives:
        Fa = F[(F["ad"] != "") & (F["impressions"] > 0)]
        dd = _daily(Fa, "creative", ["impressions", "clk", "spend"])
        for ek in top_creatives:
            d = dd.get(ek)
            if d is None:
                continue
            R = ad_reach.get(ek)
            x = d["impressions"].cumsum().to_numpy() / (R if R else 1000.0)
            res = C.creative_fatigue(x, (d["clk"] / d["impressions"]).to_numpy(), weights=d["impressions"].to_numpy())
            res["exposure_axis"] = "cumulative frequency (cumulative impressions / people reached over the flight)" if R else "cumulative impressions in thousands (no reach reported for this ad)"
            if res.get("value") is not None and is_window:
                step = max(1, len(d) // 40)
                res["curve"] = [{"x": round(float(a), 3), "ctr": round(float(b) * 100, 4)} for a, b in zip(x[::step], (d["clk"] / d["impressions"]).to_numpy()[::step])]
            cre[ek] = (res, float(T["creative"].loc[ek]["spend"]))
            S.put("fatigue", "creative", ek, T["creative"].loc[ek]["platform"], res, C.score_fatigue(res.get("value")))
    ok_cre = {k: v for k, v in cre.items() if v[0].get("value") is not None}
    for level in ("campaign", "platform", "account"):
        for ek in T[level].index:
            mine = {k: v for k, v in ok_cre.items() if level == "account" or (ck(k) == ek if level == "campaign" else k.split("|")[0] == ek)}
            sp = sum(s for _, s in mine.values())
            if not mine or sp <= 0:
                why = "no ad-level rows for this period" if not top_creatives else "below minimum data: no creative with 7 days of delivery"
                S.put("fatigue", level, ek, T[level].loc[ek]["platform"], {"value": None, "reason": why})
                continue
            v = sum(r["value"] * s for r, s in mine.values()) / sp
            worst = sorted(mine.items(), key=lambda kv: -kv[1][0]["value"])[:5]
            S.put("fatigue", level, ek, T[level].loc[ek]["platform"],
                  {"value": v, "creatives": len(mine), "fatigued": sum(1 for r, _ in mine.values() if r.get("fatigued")), "fatigued_spend_share": sum(s for r, s in mine.values() if r.get("fatigued")) / sp * 100,
                   "worst": [{"entity_key": k, "decay_pct": r["value"], "break_x": r.get("break_x")} for k, (r, _) in worst], "method": "piecewise regression of daily CTR on cumulative exposure, spend-weighted across creatives"},
                  C.score_fatigue(v))

    # ── Frequency Saturation Point ──
    done = False
    if len(reach):
        rc = reach[(reach["level"] == "campaign") & (reach["period_start"] >= lo) & (reach["period_end"] <= hi + pd.Timedelta(days=1)) & (reach["spend"] > 0)]
        span = (rc["period_end"] - rc["period_start"]).dt.days
        per = {}
        for ek, g in rc.assign(_ek=_ek(rc, "campaign"), _span=span).groupby("_ek", sort=False):
            weekly = g[g["_span"] <= 8].sort_values("period_start")
            starts = g.groupby("period_start").size()
            cumulative = len(weekly) < 4 and len(starts) and starts.max() >= 4
            if cumulative:                       # flight-to-date rows: the same start, a growing end
                g = g[g["period_start"] == starts.idxmax()].sort_values("period_end")
            else:
                g = weekly
            res = C.frequency_saturation(g["spend"].tolist(), g["reach"].tolist(), g["frequency"].tolist(), cumulative=bool(cumulative))
            res["rows"] = "cumulative flight-to-date" if cumulative else "one row per week"
            if is_window and res.get("periods", 0) >= 4:
                res["curve"] = [{"frequency": float(f), "reach_per_spend": C.div(r_, s_)} for s_, r_, f in zip(g["spend"], g["reach"], g["frequency"])][:60]
            if not len(g):
                continue
            per[ek] = (res, float(g["spend"].iloc[-1] if cumulative else g["spend"].sum()), g["platform"].iloc[0])
            S.put("freq_sat", "campaign", ek, g["platform"].iloc[0], res, C.score_freq_sat(res))
        comp = {k: v for k, v in per.items() if v[0].get("value") is not None or v[0].get("computed")}
        for level in ("platform", "account"):
            for ek in (T[level].index if level == "platform" else [""]):
                mine = {k: v for k, v in comp.items() if level == "account" or v[2] == ek}
                if not mine:
                    if level == "account" or any(v[2] == ek for v in per.values()):
                        S.put("freq_sat", level, ek, ek, {"value": None, "reason": "below minimum data: no campaign has 4 or more reach periods"})
                    continue
                done = True
                hit = {k: v for k, v in mine.items() if v[0].get("reached")}
                sp_all = sum(v[1] for v in mine.values())
                after = sum(v[0].get("spend_after") or 0.0 for v in mine.values())
                res = {"value": (sum(v[0]["value"] * v[1] for v in hit.values()) / sum(v[1] for v in hit.values())) if hit else None, "computed": True, "reached": bool(hit),
                       "campaigns": len(mine), "saturated": len(hit), "spend_after": after, "spend_after_share": after / sp_all if sp_all else 0.0,
                       "max_frequency": max(v[0].get("max_frequency") or 0 for v in mine.values()), "by_campaign": [{"entity_key": k, "frequency": v[0].get("value"), "reached": bool(v[0].get("reached"))} for k, v in mine.items()]}
                S.put("freq_sat", level, ek, ek, res, C.score_freq_sat(res))
    if not done and ("freq_sat", "account", "") not in S:
        S.put("freq_sat", "account", "", "", {"value": None, "reason": "no reach and frequency rows by campaign for this period — data needed"})

    # ── Learning Health (Meta) ──
    thr = D["thresholds"]["learning"]
    Fm = F[(F["platform"] == "meta") & (F["adset"] != "")]
    if len(Fm):
        Fm = Fm.assign(_ck=(Fm["platform"] + "|" + Fm["campaign"]).str.lower())
        conv = Fm["_ck"].map(lambda k: stage_of.get(k, "") in ("conversion", "retargeting") or obj_of.get(k, "") in CONVERSION_OBJECTIVES)
        Fm = Fm[conv]
    best = {}
    if len(Fm):
        Fm = Fm.assign(_ek=_ek(Fm, "adset"))
        piv = Fm.pivot_table(index="_ek", columns="date", values="res", aggfunc="sum", fill_value=0.0)
        piv = piv.reindex(columns=pd.date_range(piv.columns.min(), piv.columns.max()), fill_value=0.0)
        c = np.concatenate([np.zeros((len(piv), 1)), np.cumsum(piv.to_numpy(), axis=1)], axis=1)
        w = min(7, c.shape[1] - 1)
        best = dict(zip(piv.index, (c[:, w:] - c[:, :-w]).max(axis=1)))
        sp = Fm.groupby("_ek")["spend"].sum().to_dict()
        for ek, b7 in best.items():
            S.put("learning", "adset", ek, "meta", {"value": float(b7), "best_7d": float(b7), "threshold": thr, "exited": bool(b7 >= thr), "unit_note": "best 7-day count of results"}, C.clip(b7 / thr * 100), unit="count")
        for level, eks in (("campaign", sorted(set(ck(k) for k in best))), ("platform", ["meta"]), ("account", [""])):
            for ek in eks:
                sets = [{"spend": sp[k], "best_7d": v} for k, v in best.items() if level != "campaign" or ck(k) == ek]
                res = C.learning_health(sets, thr)
                res["rule"] = D["thresholds"]["learning_source"]
                S.put("learning", level, ek, "meta", res, C.score_pct(res.get("value")))
    else:
        S.put("learning", "account", "", "", {"value": None, "reason": "no Meta conversion-objective ad sets in this period"})
    S.best7 = best

    # ── Fragmentation ──
    # The delivery unit that splits a budget is the ad set where delivery learns per ad set (Meta, LinkedIn, TikTok …);
    # on Google Ads budgets and bid strategies sit on the campaign, so the campaign is the unit there and the index is
    # read at platform and account level only.
    unit = float(inp.get("fragment_unit") or 100000.0)
    Fw_ = F[F["spend"] > 0].assign(_week=lambda d: d["date"].dt.to_period("W").dt.start_time)
    by_set = Fw_["platform"] != "google_ads"
    Fw_ = Fw_.assign(_set=_ek(Fw_, "adset").where(by_set, _ek(Fw_, "campaign")))
    for level in ("campaign", "platform", "account"):
        d = Fw_[by_set] if level == "campaign" else Fw_
        d = d.assign(_ek=_ek(d, level))
        wk = d.groupby(["_ek", "_week"]).agg(active=("_set", "nunique"), spend=("spend", "sum")).reset_index()
        for ek, g in wk.groupby("_ek", sort=False):
            res = C.fragmentation(g["active"].tolist(), g["spend"].tolist(), unit)
            res.update(weeks=len(g), unit_counted="ad sets" if level == "campaign" or (level == "platform" and ek != "google_ads") else ("campaigns" if level == "platform" else "ad sets (campaigns on Google Ads)"))
            S.put("fragmentation", level, ek, T[level].loc[ek]["platform"] if ek in T[level].index else "", res, None)
    # ── Paid search: waste, impression share, Quality Score ──
    in_period = lambda df, col: df[(df[col] >= lo.to_period("M").start_time) & (df[col] <= hi)] if len(df) else df
    terms, kws, ish = in_period(D["terms"], "month"), in_period(D["kws"], "month"), in_period(D["is"], "date")
    gkey = lambda df: (df["platform"].astype(str) + "|" + df["campaign"].astype(str)).str.lower()
    if len(terms):
        terms = terms.assign(_ek=gkey(terms))
        kw_vocab = {}
        if len(D["kws"]):
            for ek, g in D["kws"].assign(_ek=gkey(D["kws"])).groupby("_ek"):
                kw_vocab[ek] = set(t for k in g["keyword"].unique() for t in C.term_tokens(k))
        tt = terms.groupby(["_ek", "search_term"], sort=False)[["spend", "clicks", "conversions"]].sum().reset_index()
        all_terms, waste_pairs = [], []
        for ek, g in tt.groupby("_ek", sort=False):
            vocab = D["vocab"] | kw_vocab.get(ek, set()) | set(C.term_tokens(D["theme_of"].get(ek, "")))
            recs = [{"term": t, "spend": s, "conversions": c} for t, s, c in zip(g["search_term"], g["spend"], g["conversions"])]
            res = C.search_waste(recs, vocab)
            res["relevance_rule"] = "a term is waste when it has zero conversions AND more than a quarter of its content words are foreign to the campaign's keywords, the brand terms, the category and the geography (or it carries a plainly different intent such as jobs, toys or repairs)"
            S.put("search_waste", "campaign", ek, ek.split("|")[0], res, C.score_search_waste(res.get("value")))
            for rec in recs:
                rec["_w"] = rec["spend"] if (rec["conversions"] <= 0 and rec["spend"] > 0 and C.term_relevance(rec["term"], vocab) < 0.75) else 0.0
            all_terms += [(ek.split("|")[0], r) for r in recs]
        for level, eks in (("platform", sorted(set(p for p, _ in all_terms))), ("account", [""])):
            for ek in eks:
                recs = [r for p, r in all_terms if level == "account" or p == ek]
                tot_s, w_s = sum(r["spend"] for r in recs), sum(r["_w"] for r in recs)
                if tot_s <= 0:
                    continue
                res = {"value": w_s / tot_s * 100, "waste_spend": w_s, "term_spend": tot_s, "terms": len(recs), "waste_terms": sum(1 for r in recs if r["_w"] > 0),
                       "top_terms": [{"term": r["term"], "spend": r["spend"]} for r in sorted((r for r in recs if r["_w"] > 0), key=lambda r: -r["_w"])[:10]]}
                if n_boot and len(recs) >= 20:
                    lo_, hi_ = stats.bootstrap_ci([(r["_w"], r["spend"]) for r in recs], stat="ratio", n=n_boot)
                    if lo_ is not None:
                        res.update(ci_low=lo_ * 100, ci_high=hi_ * 100)
                S.put("search_waste", level, ek, ek, res, C.score_search_waste(res["value"]))
    else:
        S.put("search_waste", "account", "", "", {"value": None, "reason": "no Google Ads search-terms report for this period — data needed"})
    if len(ish):
        ish = ish.assign(_ek=gkey(ish))
        for level, key in (("campaign", "_ek"), ("platform", "platform"), ("account", None)):
            groups = ish.groupby(key, sort=False) if key else [("", ish)]
            for ek, g in groups:
                res = C.impression_share_loss(g[["impressions", "impression_share", "lost_budget", "lost_rank"]].to_dict("records"))
                res["reading"] = None if res.get("value") is None else ("raise budget: most of the lost share is budget" if res["dominant"] == "budget" else "fix quality and bids: most of the lost share is rank")
                S.put("is_loss", level, ek, ek.split("|")[0] if ek else "", res, C.score_is_loss(res.get("value")))
    else:
        S.put("is_loss", "account", "", "", {"value": None, "reason": "no search impression-share rows for this period — data needed"})
    if len(kws):
        kws = kws.assign(_ek=gkey(kws))
        for level, key in (("campaign", "_ek"), ("platform", "platform"), ("account", None)):
            groups = kws.groupby(key, sort=False) if key else [("", kws)]
            for ek, g in groups:
                res = C.quality_score_mix(g.groupby("keyword").agg(quality_score=("quality_score", "mean"), spend=("spend", "sum")).reset_index().to_dict("records"))
                S.put("qs_mix", level, ek, ek.split("|")[0] if ek else "", res, C.score_qs(res.get("value")))
    else:
        S.put("qs_mix", "account", "", "", {"value": None, "reason": "no keyword Quality Score rows for this period — data needed"})

    # ── Spend concentration ──
    res = C.hhi(T["campaign"]["spend"].tolist())
    S.put("hhi", "account", "", "", res, C.score_hhi(res.get("value")))
    for p in platforms:
        res = C.hhi(T["campaign"][T["campaign"]["platform"] == p]["spend"].tolist())
        S.put("hhi", "platform", p, p, res, C.score_hhi(res.get("value")))

    # ── Lead Quality ──
    crm = D["crm"]
    crm = crm[(crm["lead_date"] >= lo) & (crm["lead_date"] <= hi)] if len(crm) else crm
    known = crm[crm["known"] > 0] if len(crm) else crm
    if len(known):
        target, target_basis = D["lqi_target"]
        for level, col in (("account", None), ("platform", "platform"), ("campaign", "_ek")):
            d = known if col is None else known[known[col] != ""]
            groups = [("", d)] if col is None else d.groupby(col, sort=False)
            for ek, g in groups:
                if col is not None and ek not in T[level].index:
                    continue
                res = C.lead_quality(g["qualified"].sum(), g["known"].sum())
                spend = float(T[level].loc[ek]["spend"]) if ek in T[level].index else None
                res.update(crm_leads=int(g["n"].sum()), won=int(g["won"].sum()), cost_per_qualified=C.div(spend, g["qualified"].sum()), cost_per_crm_lead=C.div(spend, g["n"].sum()), target=target, target_basis=target_basis)
                S.put("lqi", level, ek, (T[level].loc[ek]["platform"] if ek in T[level].index else ""), res, C.score_lqi(res.get("value"), target))
    else:
        S.put("lqi", "account", "", "", {"value": None, "reason": "no CRM or lead sheet with a qualified flag is connected — data needed" if not len(D["crm"]) else "the lead sheet has no leads with a known outcome in this period"})
    S.T = T
    return S


# ───────────────────────────── window-only indices ─────────────────────────────
def window_only(S, D, inp, H):
    import numpy as np
    import pandas as pd
    F = D["F"]
    Fw = F[F["in_window"]]
    T = S.totals
    lo, hi = pd.Timestamp(inp["window"]["from"]), pd.Timestamp(inp["window"]["to"])

    # Budget pacing
    b = inp.get("budget") or {}
    monthly = {m["month"]: float(m["amount"]) for m in (b.get("monthly") or []) if m.get("month") and m.get("amount")}
    basis = "observed"
    if not monthly and b.get("total"):
        days = pd.date_range(lo, hi)
        per = days.to_period("M").astype(str)
        monthly = (pd.Series(float(b["total"]) / len(days), index=per).groupby(level=0).sum()).to_dict()
        basis = "assumed"
    actual = Fw.groupby(Fw["date"].dt.to_period("M").astype(str))["spend"].sum().to_dict() if len(Fw) else {}
    res = C.budget_pacing(actual, monthly)
    if basis == "assumed":
        res["plan_basis"] = "the brief gives one total for the window; it is assumed to be spread evenly by day"
    S.put("pacing", "account", "", "", res, C.score_pacing(res.get("value")), basis=basis if res.get("value") is not None else "observed")

    # Brand search lift
    gsc = D["gsc"]
    if not len(gsc):
        S.put("brand_lift", "account", "", "", {"value": None, "reason": "Search Console is not connected — data needed"})
    elif not D["brand_terms"]:
        S.put("brand_lift", "account", "", "", {"value": None, "reason": "the brief lists no brand terms to tell brand queries from the rest"})
    else:
        wk = gsc.assign(_week=gsc["date"].dt.to_period("W").dt.start_time).groupby("_week")[["brand_impressions", "nonbrand_impressions"]].sum()
        days = gsc.assign(_week=gsc["date"].dt.to_period("W").dt.start_time).groupby("_week")["date"].nunique()
        wk = wk[days >= 7]                      # whole weeks only
        aw = F[(F["platform"] + "|" + F["campaign"]).str.lower().map(D["stage_of"]).fillna("") == "awareness"]
        if not len(aw) or aw[aw["in_window"]]["spend"].sum() <= 0:
            S.put("brand_lift", "account", "", "", {"value": None, "reason": "no awareness-stage campaign ran in the window, so there is no flight to measure a lift for"})
        else:
            sp = aw.assign(_week=aw["date"].dt.to_period("W").dt.start_time).groupby("_week")["spend"].sum().reindex(wk.index, fill_value=0.0)
            on = sp >= 0.2 * sp.max()
            in_w = (wk.index >= lo) & (wk.index <= hi)
            keep = (~on) | in_w                  # flights before the window are neither baseline nor treated
            res = C.brand_search_lift(wk["brand_impressions"][keep].to_numpy(), wk["nonbrand_impressions"][keep].to_numpy(), (on & in_w)[keep].to_numpy())
            res.update(control="non-brand queries in Search Console", flight_rule="weeks in the window with awareness spend at 20% or more of its peak week", minimum_rule="8 pre-period weeks")
            S.put("brand_lift", "account", "", "", res, C.score_brand_lift(res.get("value"), res.get("significant")))

    # Share of voice
    mk = inp.get("market") or {}
    reasons = mk.get("reasons") or {}
    ad = mk.get("ad")
    if ad and ad.get("competitors"):
        res = C.share_of_voice(ad.get("brand"), ad["competitors"])
        res["weighting"] = "active ads weighted by the days each has run"
        S.put("ad_sov", "account", "", "", res, C.score_sov(res.get("value"), res.get("fair_share")))
    else:
        S.put("ad_sov", "account", "", "", {"value": None, "reason": reasons.get("ad_sov") or "no competitor ads in the market store yet (S3 has not pulled the ad libraries) — data needed"})
    serp = D["serp"]
    doms = mk.get("competitor_domains") or {}
    bd = mk.get("brand_domain") or ""
    if len(serp) and bd and doms:
        vis = C.search_visibility(serp[serp["domain"].isin([bd] + list(doms))].to_dict("records"))
        res = C.share_of_voice(vis.get(bd, 0.0), {doms[d]: vis.get(d, 0.0) for d in doms})
        res.update(keywords=int(serp["keyword"].nunique()), curve="assumed click share by rank")
        S.put("search_sov", "account", "", "", res, C.score_sov(res.get("value"), res.get("fair_share")), basis="modelled")
    else:
        S.put("search_sov", "account", "", "", {"value": None, "reason": reasons.get("search_sov") or "no tracked-keyword rankings in the market store yet — data needed"})
    so = mk.get("social")
    if so and so.get("competitors"):
        res = C.share_of_voice(so.get("brand"), so["competitors"])
        res["measure"] = "engagements (likes, comments, shares) on organic posts in the window"
        S.put("social_sov", "account", "", "", res, C.score_sov(res.get("value"), res.get("fair_share")))
    else:
        S.put("social_sov", "account", "", "", {"value": None, "reason": reasons.get("social_sov") or "no competitor posts in the market store yet — data needed"})

    # Algorithm alignment
    checks = inp.get("checks") or []
    used_defaults = not checks
    if used_defaults:
        checks = DEFAULT_CHECKS
    M = metric_registry(S, D, inp)
    by_plat = {}
    aud_of = dict(zip(D["dim"]["entity_key"], D["dim"]["audience_type"])) if len(D["dim"]) else {}
    obj_type = inp.get("objective_type") or "leads"
    for c in checks:
        name = metric_name(c.get("metric"))
        rows = [m for m in M.get(name, []) if m["platform"] == "*" or not c.get("platform") or m["platform"] == c["platform"]] if name else []
        rows = [m for m in rows if m["level"] == c.get("level")] or rows          # the rule's own level when the data has it, else the nearest level it was measured at
        why = None if name else "this metric is not in the canonical layer"
        app = str(c.get("applies_to") or "")
        if app and rows:
            # Bid strategy and budget type are not in the canonical layer: a rule tied to one is applied by what CAN be
            # told (retargeting or not; the audit's objective), and left out — with the reason — when nothing can.
            if app == "prospecting":
                ckey = lambda ek: "|".join(ek.split("|")[:2])
                rows = [m for m in rows if aud_of.get(m["entity_key"], aud_of.get(ckey(m["entity_key"]), "")) != "retargeting" and D["stage_of"].get(ckey(m["entity_key"]), "") != "retargeting"]
            elif app == "target_cpa":
                rows = rows if obj_type in ("leads", "app_installs") else []
            elif app == "target_roas":
                rows = rows if obj_type == "sales" else []
            else:
                rows, why = [], "whether it applies (%s) cannot be told from the data" % app.replace("_", " ")
            if not rows and not why:
                why = "does not apply to this audit (%s)" % app.replace("_", " ")
        rows = [dict(m, passed=C.evaluate_check(m["value"], c.get("op"), c.get("threshold"))) for m in rows]
        rows = [m for m in rows if m["passed"] is not None]
        sp = sum(m["spend"] for m in rows)
        share = (sum(m["spend"] for m in rows if m["passed"]) / sp) if sp > 0 else (sum(1 for m in rows if m["passed"]) / len(rows) if rows else None)
        by_plat.setdefault(c.get("platform") or "", []).append({"rule_key": c.get("rule_key"), "title": c.get("title"), "metric": c.get("metric"), "op": c.get("op"), "threshold": c.get("threshold"), "pass_share": share, "entities": len(rows),
                                                                 "followed": None if share is None else share >= 0.6, "not_evaluated_because": None if share is not None else (why or "no entity on this platform carries the metric in the window")})
    all_rules = [r for rs in by_plat.values() for r in rs]
    res = C.algo_alignment(all_rules)
    res.update(rules=all_rules, rule_source="documented defaults (the S1 rule base returned no machine checks)" if used_defaults else "S1 rule base",
               applicability_note="bid strategy and budget type are not in the canonical layer: a rule tied to one is applied by the audit's objective, or left out with the reason")
    S.put("algo_align", "account", "", "", res, C.score_pct(res.get("value")), basis="assumed" if used_defaults else "observed")
    for p, rs in by_plat.items():
        if p and p in T["platform"].index:
            r2 = C.algo_alignment(rs)
            r2["rules"] = rs
            S.put("algo_align", "platform", p, p, r2, C.score_pct(r2.get("value")), basis="assumed" if used_defaults else "observed")

    # Landing page health
    lp = inp.get("lp") or {}
    pages = []
    for p in lp.get("pages") or []:
        r = C.landing_page_health(p.get("lcp_ms"), p.get("inp_ms"), p.get("cls"))
        if r.get("value") is not None:
            pages.append({"url": p.get("url"), "score": r["value"], "metrics": r["metrics"], "source": p.get("source")})
    if pages:
        src = set(p["source"] for p in pages)
        S.put("lp_health", "account", "", "", {"value": sum(p["score"] for p in pages) / len(pages), "pages": pages, "percentile": "p75, mobile", "source": ", ".join(sorted(str(s) for s in src))},
              sum(p["score"] for p in pages) / len(pages), basis="observed" if src == {"field"} else "modelled")
    else:
        S.put("lp_health", "account", "", "", {"value": None, "reason": lp.get("reason") or "no landing pages in the brief — data needed"})


def metric_registry(S, D, inp):
    """The account's value for each metric a platform rule may test → {metric: [{platform, level, entity_key, value, spend}]}."""
    import pandas as pd
    T = S.totals
    M = {}
    add = lambda name, plat, level, ek, value, spend: M.setdefault(name, []).append({"platform": plat, "level": level, "entity_key": ek, "value": value, "spend": float(spend or 0)})
    for ek, b7 in getattr(S, "best7", {}).items():
        add("conversions_7d", "meta", "adset", ek, b7, T["adset"].loc[ek]["spend"] if ek in T["adset"].index else 0)
    days = max(1, (pd.Timestamp(inp["window"]["to"]) - pd.Timestamp(inp["window"]["from"])).days + 1)
    stage_of, obj_of = D["stage_of"], D["obj_of"]
    for ek, r in T["campaign"].iterrows():
        conv = stage_of.get(ek, "") in ("conversion", "retargeting") or obj_of.get(ek, "") in CONVERSION_OBJECTIVES
        if conv:
            add("conversions_30d", r["platform"], "campaign", ek, r["res"] / days * 30, r["spend"])
            cpa = C.div(r["spend"], r["res"])
            if cpa:
                add("daily_budget_to_cpa", r["platform"], "campaign", ek, r["spend"] / days / cpa, r["spend"])
        add("ctr", r["platform"], "campaign", ek, C.div(r["clk"], r["impressions"]), r["spend"])
        add("cvr", r["platform"], "campaign", ek, C.div(r["res"], r["clk"]), r["spend"])
    Fw = D["F"][D["F"]["in_window"] & (D["F"]["spend"] > 0)]
    if len(Fw):
        ads = Fw[Fw["ad"] != ""]
        if len(ads):
            n = ads.assign(_ek=_ek(ads, "adset")).groupby("_ek").agg(n=("ad", "nunique"), spend=("spend", "sum"), platform=("platform", "first"))
            for ek, r in n.iterrows():
                add("ads_per_adset", r["platform"], "adset", ek, r["n"], r["spend"])
        sets = Fw[Fw["adset"] != ""]
        if len(sets):
            n = sets.assign(_ek=_ek(sets, "campaign")).groupby("_ek").agg(n=("adset", "nunique"), spend=("spend", "sum"), platform=("platform", "first"))
            for ek, r in n.iterrows():
                add("adsets_per_campaign", r["platform"], "campaign", ek, r["n"], r["spend"])
    for (key, level, ek), row in S.items():
        d, v, sp = row["detail"], row["value"], (T[level].loc[ek]["spend"] if level in T and ek in T[level].index else 0)
        if level != "campaign":
            continue
        if key == "is_loss" and v is not None:
            add("lost_is_budget", row["platform"], level, ek, d["lost_budget"] / 100, sp)
            add("lost_is_rank", row["platform"], level, ek, d["lost_rank"] / 100, sp)
            add("impression_share", row["platform"], level, ek, d["impression_share"] / 100, sp)
        elif key == "qs_mix" and v is not None:
            add("quality_score", row["platform"], level, ek, v, sp)
        elif key == "fragmentation" and v is not None:
            add("adsets_per_lakh_week", row["platform"], level, ek, v, sp)
        elif key == "search_waste" and v is not None:
            add("search_waste_pct", row["platform"], level, ek, v, sp)
        elif key == "csi" and v is not None:
            add("csi", row["platform"], level, ek, v, sp)
        elif key == "learning" and v is not None:
            add("learning_spend_share", row["platform"], level, ek, v, sp)
    Fm = Fw[(Fw["adset"] != "") & (Fw["platform"] == "meta")] if len(Fw) else Fw
    if len(Fm):
        a = Fm.assign(_ek=_ek(Fm, "adset"), _week=Fm["date"].dt.to_period("W").dt.start_time).groupby("_ek").agg(res=("res", "sum"), weeks=("_week", "nunique"), spend=("spend", "sum"))
        for ek, r in a.iterrows():
            if stage_of.get("|".join(ek.split("|")[:2]), "") in ("conversion", "retargeting") and r["weeks"] > 0:
                add("adset_weekly_spend_over_cpa", "meta", "adset", ek, r["res"] / r["weeks"], r["spend"])       # weekly spend / cost per result = results per week
    for (key, level, ek), row in S.items():
        if key == "qs_mix" and level == "account" and row["value"] is not None:
            add("spend_share_qs_le_4", "google_ads", "account", ek, row["detail"]["low_share"] / 100, 1.0)
        if key == "search_waste" and level == "campaign" and row["value"] is not None:
            add("search_waste_share", row["platform"], level, ek, row["value"] / 100, T["campaign"].loc[ek]["spend"] if ek in T["campaign"].index else 0)
    for pg in (inp.get("lp") or {}).get("pages") or []:
        for name, v in (("lcp_seconds", (pg.get("lcp_ms") or 0) / 1000.0 if pg.get("lcp_ms") is not None else None), ("inp_ms", pg.get("inp_ms")), ("cls", pg.get("cls"))):
            if v is not None:
                add(name, "*", "page", pg.get("url"), v, 1.0)
    reach = D["reach"]
    if len(reach):
        rc = reach[(reach["level"] == "campaign") & reach["frequency"].notna() & ((reach["period_end"] - reach["period_start"]).dt.days <= 8)]
        if len(rc):
            for ek, g in rc.assign(_ek=_ek(rc, "campaign")).groupby("_ek"):
                add("frequency_7d", g["platform"].iloc[0], "campaign", ek, float(g["frequency"].mean()), float(g["spend"].sum()))
    return M


def prepare_facts(F, objective_type):
    """Add the two derived columns every index reads: `res` (the audit's result — leads, purchases or installs by
    objective, falling back to the platform's conversions; 0 when the account reports none) and `clk` (link clicks
    where the platform reports them, else clicks). → the name of the result column, or None."""
    import numpy as np
    for c in ("spend", "impressions", "clicks", "link_clicks", "conversions", "leads", "purchases", "installs", "revenue"):
        F[c] = F[c].fillna(0.0) if c in F else 0.0
    pick = {"leads": "leads", "sales": "purchases", "app_installs": "installs"}.get(objective_type or "leads")
    Fw = F[F["in_window"]]
    if pick and Fw[pick].sum() > 0:
        res_col = pick
    elif Fw["conversions"].sum() > 0:
        res_col = "conversions"
    else:
        res_col = None
    F["res"] = F[res_col] if res_col else 0.0
    link = F.groupby("platform")["link_clicks"].sum()
    F["clk"] = np.where(F["platform"].map(lambda p: link.get(p, 0) > 0), F["link_clicks"], F["clicks"])
    return res_col


# ───────────────────────────── the command ─────────────────────────────
def load(inp):
    import numpy as np
    import pandas as pd
    from pam.features import ga4_platform, match_ga4
    txt = ("platform", "campaign", "adset", "ad")
    F = _read(inp.get("facts_csv"), txt, ("date",))
    if F.empty:
        raise ValueError("fact_daily is empty for this audit — run S4 (features) first")
    res_col = prepare_facts(F, inp.get("objective_type"))
    dim = _read(inp.get("dim_csv"), ("platform", "campaign", "adset", "ad", "level", "entity_key", "campaign_type", "objective", "funnel_stage", "audience", "audience_type", "geo", "format", "theme", "parse_method"))
    dc = dim[dim["level"] == "campaign"] if len(dim) else dim
    stage_of = dict(zip(dc["entity_key"], dc["funnel_stage"])) if len(dc) else {}
    obj_of = dict(zip(dc["entity_key"], dc["objective"])) if len(dc) else {}
    type_of = dict(zip(dc["entity_key"], dc["campaign_type"])) if len(dc) else {}
    theme_of = dict(zip(dc["entity_key"], dc["theme"])) if len(dc) else {}
    G = _read(inp.get("ga4_csv"), ("platform", "campaign", "match"), ("date",))
    reach = _read(inp.get("reach_csv"), ("platform", "level", "campaign", "adset", "ad"), ("period_start", "period_end"))
    terms = _read(inp.get("terms_csv"), ("platform", "campaign", "search_term"), ("month",))
    kws = _read(inp.get("keywords_csv"), ("platform", "campaign", "keyword"), ("month",))
    ish = _read(inp.get("is_csv"), ("platform", "campaign"), ("date",))
    gsc = _read(inp.get("gsc_csv"), (), ("date",))
    crm = _read(inp.get("crm_csv"), ("platform", "utm_source", "utm_campaign"), ("lead_date",))
    import pandas as _pd
    serp = _pd.DataFrame((inp.get("market") or {}).get("serp") or [], columns=["keyword", "domain", "position", "volume"])
    if len(crm):
        clist = [{"platform": k.split("|")[0], "campaign": c, "campaign_ext_id": ""} for k, c in zip(dc["entity_key"], dc["campaign"])] if len(dc) else []
        plat_of_src = {s: ga4_platform(s) for s in crm["utm_source"].unique()}
        crm["platform"] = [p if p else (plat_of_src.get(s) if plat_of_src.get(s) != "other" else "") for p, s in zip(crm["platform"], crm["utm_source"])]
        cache = {}
        eks, plats = [], []
        for p, u in zip(crm["platform"], crm["utm_campaign"]):
            if (p, u) not in cache:
                mp, mc, how = match_ga4(u, p or "other", clist)
                cache[(p, u)] = (("%s|%s" % (mp, mc)).lower() if mc else "", mp or p)
            eks.append(cache[(p, u)][0])
            plats.append(cache[(p, u)][1] or "")
        crm["_ek"], crm["platform"] = eks, plats
    brand = inp.get("brand") or {}
    vocab = set()
    for t in list(brand.get("terms") or []) + [brand.get("name") or "", brand.get("category") or "", brand.get("geography") or ""]:
        vocab |= set(C.term_tokens(t))

    # thresholds from S1's checks, else the documented defaults
    th = {"learning": 50.0, "learning_source": "documented default: about 50 optimisation events in 7 days to exit Meta's learning phase", "frag_good": 2.0, "frag_poor": 10.0}
    for c in inp.get("checks") or []:
        name = metric_name(c.get("metric"))
        try:
            t = float(c.get("threshold"))
        except (TypeError, ValueError):
            continue
        if name == "conversions_7d" and (c.get("platform") in (None, "", "meta")) and t > 0:
            th["learning"], th["learning_source"] = t, "S1 rule %s" % c.get("rule_key")
        if name == "adsets_per_lakh_week" and t > 0:
            th["frag_good"], th["frag_poor"], th["frag_from_rule"] = t, max(t * 5, t + 4), True

    # reference distribution for the Intent Depth Score
    ids_ref = None
    if len(G):
        g = G[G["sessions"] > 0].assign(_week=lambda d: d["date"].dt.to_period("W").dt.start_time)
        cells = g.groupby(["platform", "campaign", "_week"])[["sessions", "engaged_sessions", "users", "new_users", "views", "engagement_seconds", "key_events"]].sum()
        cells = cells[cells["sessions"] >= 30]
        if len(cells) >= 8:
            comp = pd.DataFrame({"engagement_rate": cells["engaged_sessions"] / cells["sessions"], "engaged_seconds_per_session": cells["engagement_seconds"] / cells["sessions"],
                                 "pages_per_session": cells["views"] / cells["sessions"], "key_event_rate": cells["key_events"] / cells["sessions"],
                                 "return_rate": 1 - (cells["new_users"] / cells["users"].where(cells["users"] > 0))})
            sd = comp.std(ddof=0)
            ids_ref = {"mean": comp.mean().to_dict(), "std": {k: (float(v) if v and v > 1e-12 else None) for k, v in sd.items()}, "cells": int(len(cells))}

    cat = {}
    for b in inp.get("category") or []:
        if b.get("median") is not None:
            cat[(b.get("platform") or "all", b.get("funnel_stage") or "", b.get("metric"))] = b
    # the qualified-rate target the Lead Quality Index is scored against
    target, basis = None, None
    for k in inp.get("kpis_promised") or []:
        if "qualif" in str(k.get("kpi", "")).lower() and k.get("target") and ("%" in str(k.get("unit", "")) or float(k["target"]) <= 100):
            target, basis = float(k["target"]), "the qualified-lead rate promised in the brief"
    return {"F": F, "G": G, "reach": reach, "terms": terms, "kws": kws, "is": ish, "gsc": gsc, "crm": crm, "serp": serp, "stage_of": stage_of, "obj_of": obj_of, "type_of": type_of, "theme_of": theme_of,
            "vocab": vocab, "thresholds": th, "ids_ref": ids_ref, "category": cat, "brand_terms": brand.get("terms") or [], "lqi_target": (target, basis), "res_col": res_col, "dim": dim}


def cmd_compute(inp):
    from pam.util import log
    D = load(inp)
    catalogue = inp["catalogue"]
    label = {c["key"]: c["label"] for c in catalogue}
    pillar_of = {c["key"]: c["pillar"] for c in catalogue}
    log("Computing %d indices for the six months before the window (the brand's own benchmark)…" % len(catalogue))
    H = compute_period(D, inp, False)
    if D["lqi_target"][0] is None:
        h = H.get(("lqi", "account", ""))
        cat = D["category"].get(("all", "", "idx:lqi"))
        if h and h["value"] is not None:
            D["lqi_target"] = (h["value"], "the brand's own qualified rate in the six months before the window")
        elif cat:
            D["lqi_target"] = (cat["median"], "the category median")
        else:
            D["lqi_target"] = (40.0, "an assumed 40% (no target in the brief, no history, no category benchmark)")
    demo_category = []
    if inp.get("demo"):
        demo_category = demo_benchmarks(H, D)
        for b in demo_category:
            D["category"][(b["platform"], b["funnel_stage"], b["metric"])] = b
        log("Demo brand: category medians are synthetic, derived from the demo world (flagged as demo data, never used for a real brand)")
    log("Computing the indices for the audit window at account, platform, campaign, ad-set and creative level…")
    W = compute_period(D, inp, True, H)
    window_only(W, D, inp, H)
    T = W.totals

    # catalogue completeness: every index is computed at account level, or says why not
    for c in catalogue:
        if (c["key"], "account", "") not in W:
            any_row = next((r for (k, lv, _), r in W.items() if k == c["key"] and r["computed"]), None)
            W.put(c["key"], "account", "", "", {"value": None, "reason": "computed below account level only" if any_row else "the data this index needs is not connected — data needed"})

    rows = []
    for (key, level, ek), r in W.items():
        h = H.get((key, level, ek))
        own = h["value"] if h and h["value"] is not None else None
        d = r["detail"]
        note = ""
        if key == "mei":
            own = 1.0 if d.get("vs_own") is not None else None
            note = "1.0 = parity. Against %s: %s. Against the category median: %s." % (d.get("own_basis") or "own history", _fmt(d.get("vs_own")), _fmt(d.get("vs_category")))
        elif key == "cpa_decomp":
            own, note = (0.0 if r["computed"] else None), "the change is measured against %s" % ((d.get("period") or {}).get("a", {}).get("label") or "the earlier period")
        elif key == "funnel_leak":
            own, note = (0.0 if r["computed"] else None), "0 = every step at or above %s" % (d.get("benchmark_basis") or "the benchmark")
        elif key == "pacing":
            own, note = (100.0 if r["computed"] else None), "100% = on the plan in the brief"
        plat = r["platform"] or "all"
        stage = D["stage_of"].get("|".join(ek.split("|")[:2]), "") if level in ("campaign", "adset", "creative") else ""
        cat = None
        if key == "mei":
            cat = 1.0 if d.get("vs_category") is not None else None
        else:
            for k in ((plat, stage, "idx:" + key), (plat, "", "idx:" + key)) if level != "account" else (("all", "", "idx:" + key),):
                if k in D["category"]:
                    cat = D["category"][k]["median"]
                    break
        if cat is None and not note:
            note = inp.get("category_note") or ""
        if key == "fragmentation" and r["computed"]:
            th = D["thresholds"]
            bench = own if own else cat
            if th.get("frag_from_rule"):
                r["score"], how = C.score_fragmentation(r["value"], th["frag_good"], th["frag_poor"]), "scored on the S1 rule's threshold"
            elif bench:
                r["score"], how = C.score_fragmentation_relative(r["value"], bench), "scored against %s: half as split scores 100, twice as split scores 0" % ("the brand's own trailing six months" if own else "the category median")
            else:
                r["score"], how = C.score_fragmentation(r["value"], th["frag_good"], th["frag_poor"]), "no benchmark: scored on an assumed scale (2 per unit of weekly spend = 100, 10 = 0)"
            r["status"], note = C.status_of(r["score"]), how
        rows.append(dict(r, benchmark_own=own, benchmark_category=cat, benchmark_note=note, label=label.get(key, key), pillar=pillar_of.get(key)))

    # the headline score
    acct = {r["index_key"]: r for r in rows if r["level"] == "account"}
    weights = inp["pillar_weights"]
    pillars = {}
    for c in catalogue:
        r = acct.get(c["key"])
        if r and r["score"] is not None:
            pillars.setdefault(c["pillar"], []).append((c["key"], r["score"]))
    head = C.audit_score({p: (sum(s for _, s in pillars[p]) / len(pillars[p]) if p in pillars else None) for p in weights}, weights)
    for p in head["pillars"]:
        p["indices"] = [k for k, _ in pillars[p["pillar"]]]
    # campaign scores: the same pillar weights over the campaign's own index scores
    by_camp = {}
    for r in rows:
        if r["level"] == "campaign" and r["entity_key"] in T["campaign"].index:
            by_camp.setdefault(r["entity_key"], {})[r["index_key"]] = r
    campaigns = []
    for ek, t in T["campaign"].iterrows():
        idx = by_camp.get(ek, {})
        ps = {}
        for k, r in idx.items():
            if r["score"] is not None and pillar_of.get(k):
                ps.setdefault(pillar_of[k], []).append(r["score"])
        sc = C.audit_score({p: (sum(v) / len(v) if p in ps else None) for p, v in list(ps.items()) + [(p, None) for p in weights if p not in ps]}, weights)
        rt = C.rates(t["spend"], t["impressions"], t["clk"], t["res"])
        campaigns.append({"entity_key": ek, "platform": t["platform"], "campaign": D["dim"][D["dim"]["entity_key"] == ek]["campaign"].iloc[0] if len(D["dim"]) and (D["dim"]["entity_key"] == ek).any() else ek.split("|", 1)[1],
                          "funnel_stage": D["stage_of"].get(ek, ""), "spend": float(t["spend"]), "impressions": float(t["impressions"]), "clicks": float(t["clk"]), "results": float(t["res"]),
                          "cpa": rt["cpa"], "cpm": rt["cpm"], "ctr": rt["ctr"], "cvr": rt["cvr"], "score": sc["value"], "pillars_used": [p["pillar"] for p in sc["pillars"]],
                          "indices": {k: {"value": r["value"], "unit": r["unit"], "status": r["status"], "score": r["score"]} for k, r in idx.items()}})
    campaigns.sort(key=lambda c: -(c["score"] if c["score"] is not None else -1))
    tot = T["account"].loc[""]
    acc_rates = C.rates(tot["spend"], tot["impressions"], tot["clk"], tot["res"])
    models = []
    fat = [r for r in rows if r["index_key"] == "fatigue" and r["level"] == "creative"]
    models.append({"kind": "fatigue", "status": "ready" if any(r["computed"] for r in fat) else "below_minimum", "method": "piecewise (two-segment) least-squares regression of daily CTR on cumulative exposure",
                   "minimum_rule": "7 days of delivery per creative", "fallback": None if any(r["computed"] for r in fat) else "no fatigue reading; CTR trend not fitted",
                   "metrics": {"creatives_fitted": sum(1 for r in fat if r["computed"]), "creatives_below_minimum": sum(1 for r in fat if not r["computed"])}})
    bl = acct.get("brand_lift")
    models.append({"kind": "causal_impact", "status": "ready" if bl and bl["computed"] else "below_minimum", "method": "difference-in-differences on weekly Search Console impressions (brand vs non-brand control) with a bootstrap interval — not a Bayesian structural time series",
                   "minimum_rule": "8 pre-period weeks and a stable control series", "fallback": None if bl and bl["computed"] else "no lift is reported: %s" % (bl["reason_na"] if bl else "not computed"),
                   "metrics": {k: bl["detail"].get(k) for k in ("pre_weeks", "flight_weeks")} if bl else {}})
    hist_days = int(D["F"][~D["F"]["in_window"]]["date"].nunique())
    log("Performance Audit Score %s from %d pillar(s); %d index value(s) across %d campaign(s)" % ("—" if head["value"] is None else round(head["value"], 1), len(head["pillars"]), len(rows), len(campaigns)))
    return {"rows": rows, "score": head, "campaigns": campaigns, "result_name": D["res_col"] or "none",
            "totals": {"spend": float(tot["spend"]), "impressions": float(tot["impressions"]), "clicks": float(tot["clk"]), "results": float(tot["res"]), **acc_rates},
            "platform_totals": [dict({"platform": p, "spend": float(r["spend"]), "impressions": float(r["impressions"]), "clicks": float(r["clk"]), "results": float(r["res"])}, **C.rates(r["spend"], r["impressions"], r["clk"], r["res"])) for p, r in T["platform"].iterrows()],
            "history_days": hist_days, "lqi_target": {"value": D["lqi_target"][0], "basis": D["lqi_target"][1]}, "models": models,
            "thresholds": D["thresholds"], "ids_reference": D["ids_ref"], "demo_category": demo_category}


def _demo_rnd(*key):
    """Deterministic 0-1 from the demo world's own generator (a local hash when that helper is not there)."""
    try:
        from pam import demoworld
        f = getattr(demoworld, "rnd", None) or getattr(demoworld, "h", None)
        if f:
            return float(f("bench", *key))
    except Exception:
        pass
    import hashlib
    return int.from_bytes(hashlib.sha256("|".join(str(k) for k in ("bench",) + key).encode()).digest()[:8], "big") / float(1 << 64)


def demo_benchmarks(H, D, brands=14):
    """SYNTHETIC category medians for the demo brand only: the demo brand's own six-month history, moved by a
    deterministic factor between 0.85 and 1.20 drawn from the demo world, as if it were the median of the
    14-brand demo panel. Rows are flagged is_demo and are never read for a real brand."""
    out = []
    def add(platform, stage, metric, v):
        if v is None or not math.isfinite(v) or v <= 0:
            return
        m = v * (0.85 + 0.35 * _demo_rnd(platform, stage, metric))
        out.append({"platform": platform, "funnel_stage": stage, "metric": metric, "median": m, "p25": m * 0.85, "p75": m * 1.15, "brands": brands, "is_demo": True})
    Fh = D["F"][~D["F"]["in_window"]]
    if len(Fh):
        st = Fh.assign(_stage=(Fh["platform"] + "|" + Fh["campaign"]).str.lower().map(D["stage_of"]).fillna(""))
        groups = [(("all", ""), Fh[SUMS].sum())] + [((p, ""), r) for p, r in Fh.groupby("platform")[SUMS].sum().iterrows()] + [((p, s_), r) for (p, s_), r in st.groupby(["platform", "_stage"])[SUMS].sum().iterrows() if s_]
        for (platform, stage), r in groups:
            for metric, v in C.rates(r["spend"], r["impressions"], r["clk"], r["res"]).items():
                add(platform, stage, metric, v)
    for (key, level, ek), r in H.items():
        if level in ("account", "platform") and r["value"] is not None and key not in ("mei", "cpa_decomp", "funnel_leak", "pacing"):
            add("all" if level == "account" else ek, "", "idx:" + key, r["value"])
    return out


def cmd_demo_lp(inp):
    """SYNTHETIC Core Web Vitals for the demo brand's landing pages (PageSpeed is never called for the demo brand):
    deterministic values from the demo world, flagged source 'demo'."""
    pages = []
    for url in inp.get("urls") or []:
        a, b, c = _demo_rnd("lp", url, "lcp"), _demo_rnd("lp", url, "inp"), _demo_rnd("lp", url, "cls")
        pages.append({"url": url, "lcp_ms": round(1900 + 2400 * a), "inp_ms": round(140 + 300 * b), "cls": round(0.03 + 0.2 * c, 3), "source": "demo"})
    return {"pages": pages}


def _fmt(v):
    return "not available" if v is None else ("%.2f" % v)


COMMANDS = {"indices_compute": cmd_compute, "indices_demo_lp": cmd_demo_lp}
