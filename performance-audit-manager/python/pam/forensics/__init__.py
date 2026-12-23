"""pam.forensics — S6: one verdict per campaign from explicit rules over the S5 indices (slice B).

THE RULES (in this order; every threshold is a named constant below):
  insufficient  the campaign delivered too little to judge: under the spend floor, fewer than 14 active days,
                (unless it took 1% of spend or more), under 2,000 impressions, or (a conversion-stage campaign) fewer than 10 results on less than three
                times the account's cost per result. The spend floor is 0.5% of account spend, or — in an account
                of many campaigns, where 0.5% would leave all but a handful unjudged — a quarter of the average
                campaign's share, whichever is lower (spend_floor()).
  stop          (a) the traffic is not real — Click-to-Session Integrity under 60% AND either the Intent Depth Score
                is poor or the qualified-lead rate is under 60% of the target; or
                (b) cost is at least 2.5 times the benchmark, or at least 1.5 times with poor lead quality, AND no
                fixable index explains it (fragmentation / learning, search waste, creative fatigue, impression share
                lost to rank, Quality Score, a significant CPA rise with a named lever).
  scale         none of the blocking flags is raised, the campaign score is at least 60, and it is efficient for its
                funnel stage: cost per (qualified) result at or under 0.9 x the benchmark for conversion and
                retargeting campaigns; Media Efficiency at or above parity — or sound traffic — for upper funnel.
                Limited headroom (frequency saturated, impression share above 85%) is said in `better`.
  fix           everything else: the campaign is worth keeping once the named lever is repaired.
Flags (what raises them): traffic_integrity — Click-to-Session under 60%; low_intent — Intent Depth scored under 40;
lead_quality — qualified rate under 60% of the target; cost — cost per (qualified) result at 1.5x the conversion-stage
benchmark, or Media Efficiency under 0.67 for upper funnel; fragmentation — three or more ad sets live AND (under 40%
of spend in ad sets that exited learning, or twice as split as its benchmark); search_waste — 15% or more of
search-term spend; rank_loss — 40% or more of impression share lost to rank; quality_score — under 5; fatigue — CTR
down 25% or more from its peak; cpa_rising — a significant rise of 20% or more in cost per result.
Confidence is high / medium / low from how much delivery the verdict rests on and whether the deciding evidence
(GA4 tie, CRM outcomes) exists for the campaign.

The CPA decomposition compares the two halves of the campaign's own flight inside the window (history → window
when a half is too thin), with a bootstrap interval over days; a change whose interval crosses zero is "not
significant" and no saving is claimed from it. Anomalies are robust z-scores (median / MAD) on the residuals of an
STL-like weekly decomposition of each daily series, for campaigns with at least 4 weeks of daily data.
"""
import math, os

from pam.indices import core as C

MIN_SPEND_SHARE, MIN_DAYS, MIN_IMPRESSIONS, MIN_RESULTS = 0.005, 14, 2000, 10
CSI_BROKEN, LQI_POOR_RATIO, COST_HIGH, COST_SEVERE, COST_GOOD = 60.0, 0.6, 1.5, 2.5, 0.9
WASTE_FLAG, FATIGUE_FLAG, RANK_LOSS_FLAG, BUDGET_LOSS_FLAG, QS_FLAG, CPA_RISE_FLAG, SATURATED_SHARE = 15.0, 25.0, 40.0, 15.0, 5.0, 20.0, 0.25
SCALE_SCORE, ANOMALY_Z, ANOMALY_MIN_DAYS, SPLIT_MIN_ADSETS, IS_FULL = 60.0, 4.0, 28, 3, 85.0
FIXABLE = ("fragmentation", "search_waste", "fatigue", "rank_loss", "quality_score", "cpa_rising")
BLOCKING = ("traffic_integrity", "lead_quality", "cost", "fragmentation", "search_waste", "fatigue", "cpa_rising", "quality_score", "rank_loss")
LEVER_WORD = {"cpm": "the price of media (CPM)", "ctr": "click-through rate", "cvr": "conversion rate"}


def spend_floor(account):
    """The share of account spend under which a campaign is too small to judge. 0.5% suits an account of a few dozen
    campaigns; a real account can run several hundred (one per state, dealer or model), where the average campaign is
    itself under 0.5%. There the floor is a quarter of the average campaign's share, so the floor never hides most of
    the account."""
    n = int(account.get("n_campaigns") or 0)
    return min(MIN_SPEND_SHARE, 0.25 / n) if n > 0 else MIN_SPEND_SHARE


def judge(c, flags, eff, account):
    """The verdict rules above as one pure function. `c` = {spend, days, impressions, results, stage, score};
    `flags` = set of raised flags; `eff` = {cost_ratio, mei, csi_score, ids}. → (verdict, rule that decided)."""
    conv = c["stage"] in ("conversion", "retargeting")
    share = C.div(c["spend"], account["spend"]) or 0.0
    floor = spend_floor(account)
    # A short flight that still took a real share of the budget (a reservation buy, a launch burst) is judged.
    short = c["days"] < MIN_DAYS and share < 2 * MIN_SPEND_SHARE
    if share < floor or short or c["impressions"] < MIN_IMPRESSIONS:
        return "insufficient", "too little delivery: under %s%% of spend, fewer than 14 active days (on under 1%% of spend) or under 2,000 impressions" % ("%.2f" % (floor * 100)).rstrip("0").rstrip(".")
    if conv and c["results"] < MIN_RESULTS and account.get("conv_cpa") and c["spend"] < 3 * account["conv_cpa"]:
        return "insufficient", "fewer than 10 results on less than three times the account's cost per result"
    fixable = [f for f in FIXABLE if f in flags]
    if "traffic_integrity" in flags and ("low_intent" in flags or "lead_quality" in flags):
        return "stop", "the traffic is not real: clicks do not arrive as sessions, and what arrives does not engage or qualify"
    ratio = eff.get("cost_ratio")
    if ratio is not None and not fixable and (ratio >= COST_SEVERE or (ratio >= COST_HIGH and "lead_quality" in flags)):
        return "stop", "cost per result is far above the benchmark and no single fixable index explains the gap"
    if not (set(BLOCKING) & flags) and "untracked" not in flags and (c["score"] or 0) >= SCALE_SCORE:
        if conv and ratio is not None and ratio <= COST_GOOD:
            return "scale", "cost per result is at least 10% under the benchmark and no index is flagged"
        if not conv and ((eff.get("mei") or 0) >= 1.0 or ((eff.get("csi_score") or 0) >= 67 and (eff.get("ids") or 0) >= 50)):
            return "scale", "media was bought at or under the benchmark price (or the traffic is sound) and no index is flagged"
    if fixable:
        return "fix", "the flagged lever can be repaired: " + ", ".join(fixable)
    if "untracked" in flags:
        return "fix", "GA4 cannot see its traffic, so its quality is unproven: tag it before it is given more budget"
    return "fix", "no blocking failure, but it has not earned more budget as it runs: " + (", ".join(sorted(flags)) if flags else "its score is under the bar for scaling")


def confidence(c, conv, has_ga4, has_crm, crm_expected):
    """high / medium / low from the volume the verdict rests on, one step lower when the deciding evidence is missing."""
    vol = c["results"] if conv else c["clicks"] / 10.0
    # "Long enough" is 60 days, or most of the audit window when the window itself is shorter than that.
    long_, mid = min(60, 0.85 * (c.get("window_days") or 60)), min(28, 0.45 * (c.get("window_days") or 60))
    level = 2 if (c["days"] >= long_ and vol >= 100) else (1 if (c["days"] >= mid and vol >= 30) else 0)
    if not has_ga4 or (crm_expected and conv and not has_crm):
        level = max(0, level - 1)
    return ("low", "medium", "high")[level]


def decompose(d, hist, n=2000):
    """CPA decomposition for one campaign from its daily frame `d` (window) and `hist` (the six months before).
    Halves of the campaign's own flight first; history → window when a half has under 7 active days."""
    from pam import stats
    tot = lambda x: {"spend": float(x["spend"].sum()), "impressions": float(x["impressions"].sum()), "clicks": float(x["clk"].sum()), "results": float(x["res"].sum())}
    live = d[d["impressions"] > 0]
    out = None
    if len(live) >= 14:
        mid = live.index[0] + (live.index[-1] - live.index[0]) / 2
        a, b = live[live.index <= mid], live[live.index > mid]
        if len(a) >= 7 and len(b) >= 7:
            out = (a, b, {"a": {"from": str(a.index[0].date()), "to": str(a.index[-1].date()), "label": "first half of its flight"},
                          "b": {"from": str(b.index[0].date()), "to": str(b.index[-1].date()), "label": "second half of its flight"}})
    if out is None and hist is not None and len(hist[hist["impressions"] > 0]) >= 14 and len(live) >= 7:
        h = hist[hist["impressions"] > 0]
        out = (h, live, {"a": {"from": str(h.index[0].date()), "to": str(h.index[-1].date()), "label": "the six months before the window"},
                         "b": {"from": str(live.index[0].date()), "to": str(live.index[-1].date()), "label": "the audit window"}})
    if out is None:
        return None
    a, b, period = out
    dec = C.cpa_decomposition(tot(a), tot(b))
    if dec.get("value") is None:
        return None
    den = "res" if dec["metric"] == "cpa" else "clk"
    ci = stats.delta_ci(a[["spend", den]].to_numpy(), b[["spend", den]].to_numpy(), stat="ratio", relative=True, n=n)
    sav = C.lever_saving(dec, float(b["spend"].sum()))
    return {"metric": dec["metric"], "prev": dec["a"][dec["metric"]], "now": dec["b"][dec["metric"]], "total_pct": dec["total_pct"], "cpm_pts": dec["cpm_pts"], "ctr_pts": dec["ctr_pts"], "cvr_pts": dec["cvr_pts"],
            "ci_low": ci["low"] * 100 if ci["low"] is not None else None, "ci_high": ci["high"] * 100 if ci["high"] is not None else None, "significant": ci["significant"],
            "period": period, "lever": sav["lever"], "lever_saving": sav["saving"], "spend_b": float(b["spend"].sum()),
            "rates_a": {k: dec["a"][k] for k in ("cpm", "ctr", "cvr", "cpa", "cpc")}, "rates_b": {k: dec["b"][k] for k in ("cpm", "ctr", "cvr", "cpa", "cpc")}}


def anomalies_for(d, platform, campaign):
    """Robust z on the residuals of an STL-like weekly decomposition, per metric. Needs 4 weeks of daily data."""
    import numpy as np
    import pandas as pd
    from pam import stats
    full = d.reindex(pd.date_range(d.index.min(), d.index.max()))
    if len(full) < ANOMALY_MIN_DAYS or (full["impressions"].fillna(0) > 0).sum() < ANOMALY_MIN_DAYS:
        return None
    series = {"cpm": np.where(full["impressions"] >= 500, full["spend"] / full["impressions"] * 1000, np.nan), "ctr": np.where(full["impressions"] >= 500, full["clk"] / full["impressions"], np.nan),
              "cvr": np.where((full["clk"] >= 200) & (full["res"] >= 3), full["res"] / full["clk"], np.nan), "spend": np.where(full["spend"] > 0, full["spend"], np.nan)}
    out = []
    for metric, v in series.items():
        v = np.asarray(v, dtype=float)
        ok = np.isfinite(v) & (v > 0)
        if ok.sum() < ANOMALY_MIN_DAYS:
            continue
        logv = np.where(ok, np.log(np.where(ok, v, 1.0)), np.nan)
        dec = stats.stl_like(logv, period=7)
        z = stats.robust_z(dec["resid"])
        for i in np.where(np.isfinite(z) & (np.abs(z) >= ANOMALY_Z))[0]:
            expected = float(np.exp(dec["trend"][i] + dec["seasonal"][i])) if np.isfinite(dec["trend"][i]) else None
            out.append({"date": str(full.index[i].date()), "platform": platform, "campaign": campaign, "metric": metric, "z": round(float(z[i]), 2), "value": float(v[i]), "expected": expected,
                        "note": "%s far %s its own trend for that weekday" % ({"cpm": "CPM", "ctr": "Click-through rate", "cvr": "Conversion rate", "spend": "Spend"}[metric], "above" if z[i] > 0 else "below")})
    return out


def cmd_compute(inp):
    import pandas as pd
    from pam.indices import _read, prepare_facts
    from pam.util import log
    F = _read(inp.get("facts_csv"), ("platform", "campaign"), ("date",))
    if F.empty:
        raise ValueError("fact_daily is empty for this audit — run S4 (features) and S5 (indices) first")
    prepare_facts(F, inp.get("objective_type"))
    F["_ek"] = (F["platform"] + "|" + F["campaign"]).str.lower()
    G = _read(inp.get("ga4_csv"), ("platform",), ())
    crm = _read(inp.get("crm_csv"), ("platform",), ())
    camps = inp.get("campaigns") or []
    idx = {}
    for r in inp.get("index_rows") or []:
        idx[(r["index_key"], r["level"], r["entity_key"])] = r
    acct = lambda k: idx.get((k, "account", ""))
    account = dict(inp.get("totals") or {})
    account["n_campaigns"] = int(inp.get("n_campaigns") or len(camps))
    conv_camps = [c for c in camps if c.get("funnel_stage") in ("conversion", "retargeting")]
    account["conv_cpa"] = C.div(sum(c["spend"] for c in conv_camps), sum(c["results"] for c in conv_camps))
    lq = acct("lqi")
    acc_cpql = (lq.get("detail") or {}).get("cost_per_qualified") if lq and lq.get("value") is not None else None
    # the cost-per-qualified-lead benchmark is the conversion-stage campaigns together, like the CPA benchmark
    q_sp = q_q = 0.0
    for c in conv_camps:
        r = idx.get(("lqi", "campaign", c["entity_key"]))
        if r and r.get("value") is not None and (r.get("detail") or {}).get("qualified"):
            q_sp += c["spend"]
            q_q += r["detail"]["qualified"]
    conv_cpql = C.div(q_sp, q_q)
    lqi_target = (inp.get("lqi_target") or {}).get("value")
    crm_expected = bool(lq and lq.get("value") is not None)
    cur_unit = inp.get("fragment_unit_label") or "one lakh rupees"

    Fw, Fh = F[F["in_window"]], F[~F["in_window"]]
    cols = ["spend", "impressions", "clk", "res"]
    dw = {k: v.set_index("date")[cols] for k, v in Fw.groupby(["_ek", "date"])[cols].sum().reset_index().groupby("_ek")}
    dh = {k: v.set_index("date")[cols] for k, v in Fh.groupby(["_ek", "date"])[cols].sum().reset_index().groupby("_ek")} if len(Fh) else {}

    cells, out, anomalies, actions = [], [], [], []
    n_anom_ok = n_anom_short = 0
    cell = lambda cid, label, value, unit, **kw: cells.append(dict({"id": cid, "label": label, "value": value, "unit": unit, "source": "fact_daily + index_values"}, **kw)) or cid
    for c in camps:
        ek, plat, name, stage = c["entity_key"], c["platform"], c["campaign"], c.get("funnel_stage") or ""
        d = dw.get(ek)
        if d is None:
            continue
        conv = stage in ("conversion", "retargeting")
        days = int((d["impressions"] > 0).sum())
        g = lambda k: idx.get((k, "campaign", ek))
        val = lambda k: (g(k) or {}).get("value")
        det = lambda k: (g(k) or {}).get("detail") or {}
        sc = lambda k: (g(k) or {}).get("score")
        tok = lambda what: "{{S6.%s.%s}}" % (what, ek)
        cell("S6.spend.%s" % ek, "Spend — %s" % name, c["spend"], "currency")
        cell("S6.results.%s" % ek, "Results — %s" % name, c["results"], "count")
        cell("S6.cpa.%s" % ek, "Cost per result — %s" % name, c.get("cpa"), "currency")
        cell("S6.score.%s" % ek, "Campaign score — %s" % name, c.get("score"), "score")

        # ── flags ──
        flags, drivers = set(), []

        def flag(name_, index_key, text, unit=None, value=None, what=None):
            flags.add(name_)
            if value is not None:
                cell("S6.%s.%s" % (what or index_key, ek), "%s — %s" % (what or index_key, name), value, unit or "pct")
            drivers.append({"flag": name_, "index_key": index_key, "text": text})

        onp = C.on_platform(c.get("campaign_type"), c.get("objective"))
        if onp:
            drivers.append({"flag": "on_platform", "index_key": "csi", "text": "It collects its results on the platform itself (a lead form, calls, video views, reach or engagement), so it is judged on cost and the price of media, not on website visits."})
        if val("csi") is not None and val("csi") < CSI_BROKEN:
            flag("traffic_integrity", "csi", "Only %s of its clicks arrive as GA4 sessions." % tok("csi"), "pct", val("csi"))
        if not onp and g("csi") and val("csi") is None and "no GA4 paid sessions are tied" in str(g("csi").get("reason_na") or ""):
            flags.add("untracked")
            drivers.append({"flag": "untracked", "index_key": "csi", "text": "No GA4 sessions can be tied to it: the ads are untagged or the utm_campaign does not match the campaign name."})
        if sc("ids") is not None and sc("ids") < 40:
            flag("low_intent", "ids", "Its Intent Depth Score is %s, well under the brand's typical paid traffic." % tok("ids"), "score", val("ids"))
        cpql = det("lqi").get("cost_per_qualified")
        if val("lqi") is not None and lqi_target and val("lqi") < LQI_POOR_RATIO * lqi_target:
            flag("lead_quality", "lqi", "Only %s of its leads qualified." % tok("lqi"), "pct", val("lqi"))
        ratio = None
        if conv:
            if cpql and conv_cpql:
                ratio = cpql / conv_cpql
                cell("S6.cpql.%s" % ek, "Cost per qualified lead — %s" % name, cpql, "currency")
            elif c.get("cpa") and account.get("conv_cpa"):
                ratio = c["cpa"] / account["conv_cpa"]
            if ratio is not None:
                cell("S6.cost_ratio.%s" % ek, "Cost per %sresult against the conversion-stage benchmark — %s" % ("qualified " if cpql and conv_cpql else "", name), ratio, "x")
                if ratio >= COST_HIGH:
                    flags.add("cost")
                    drivers.append({"flag": "cost", "index_key": "lqi" if cpql and conv_cpql else "mei",
                                    "text": "Its cost per %sresult is %s the account's conversion-stage level." % ("qualified " if cpql and conv_cpql else "", tok("cost_ratio"))})
        elif val("mei") is not None and val("mei") < 1 / COST_HIGH:
            flag("cost", "mei", "Media cost well above the benchmark: Media Efficiency Index %s." % tok("mei"), "ratio", val("mei"))
        n_sets = det("fragmentation").get("active_adsets") or 0
        thin = (sc("fragmentation") is not None and sc("fragmentation") < 40) or (val("learning") is not None and val("learning") < 40)
        if thin and n_sets >= SPLIT_MIN_ADSETS:
            if val("fragmentation") is not None:
                cell("S6.fragmentation.%s" % ek, "Active ad sets per unit of weekly spend — %s" % name, val("fragmentation"), "ratio")
                cell("S6.adsets.%s" % ek, "Ad sets active in an average week — %s" % name, n_sets, "count")
            if val("learning") is not None:
                cell("S6.learning.%s" % ek, "Spend in ad sets that exited learning — %s" % name, val("learning"), "pct")
            flags.add("fragmentation")
            parts = []
            if val("fragmentation") is not None:
                parts.append("%s ad sets were live in an average week, which is %s for every %s of weekly spend" % (tok("adsets"), tok("fragmentation"), cur_unit))
            if val("learning") is not None:
                parts.append("%s of its spend sat in ad sets that exited the learning phase" % tok("learning"))
            drivers.append({"flag": "fragmentation", "index_key": "fragmentation", "text": "The budget is split too thinly: " + " and ".join(parts) + "."})
        elif val("learning") is not None and val("learning") < 40:
            cell("S6.learning.%s" % ek, "Spend in ad sets that exited learning — %s" % name, val("learning"), "pct")
            drivers.append({"flag": "learning_limited", "index_key": "learning", "text": "It is not split, but it is small: %s of its spend sat in ad sets that gathered enough results in a week to leave the learning phase." % tok("learning")})
        waste_spend = det("search_waste").get("waste_spend")
        if val("search_waste") is not None and val("search_waste") >= WASTE_FLAG:
            cell("S6.waste_spend.%s" % ek, "Spend on zero-conversion, off-target search terms — %s" % name, waste_spend, "currency")
            flag("search_waste", "search_waste", "%s of its search-term spend (%s) went to queries that never converted and do not match its keywords." % (tok("search_waste"), tok("waste_spend")), "pct", val("search_waste"))
        if val("is_loss") is not None:
            if det("is_loss").get("lost_rank", 0) >= RANK_LOSS_FLAG:
                flag("rank_loss", "is_loss", "It lost %s of its eligible impressions to ad rank." % tok("lost_rank"), "pct", det("is_loss")["lost_rank"], "lost_rank")
            if det("is_loss").get("lost_budget", 0) >= BUDGET_LOSS_FLAG:
                cell("S6.lost_budget.%s" % ek, "Impression share lost to budget — %s" % name, det("is_loss")["lost_budget"], "pct")
                drivers.append({"flag": "budget_headroom", "index_key": "is_loss", "text": "It lost %s of its eligible impressions to budget — there is room to spend more." % tok("lost_budget")})
            if det("is_loss").get("impression_share", 0) >= IS_FULL:
                cell("S6.impression_share.%s" % ek, "Search impression share — %s" % name, det("is_loss")["impression_share"], "pct")
                drivers.append({"flag": "is_full", "index_key": "is_loss", "text": "It already wins %s of the impressions it is eligible for, so there is little more to buy." % tok("impression_share")})
        if val("qs_mix") is not None and val("qs_mix") < QS_FLAG:
            flag("quality_score", "qs_mix", "Its spend-weighted Quality Score is %s." % tok("qs_mix"), "index", val("qs_mix"))
        if val("fatigue") is not None and val("fatigue") >= FATIGUE_FLAG:
            flag("fatigue", "fatigue", "Its creatives have worn out: click-through rate is down %s from its peak as exposure built up." % tok("fatigue"), "pct", val("fatigue"))
        fs = det("freq_sat")
        saturated = bool(fs.get("reached")) and (fs.get("spend_after_share") or 0) >= SATURATED_SHARE
        if saturated:
            cell("S6.freq_sat.%s" % ek, "Frequency at which reach stopped being worth buying — %s" % name, val("freq_sat"), "x")
            cell("S6.spend_after_sat.%s" % ek, "Spend after the saturation point — %s" % name, fs.get("spend_after"), "currency")
            drivers.append({"flag": "saturated", "index_key": "freq_sat", "text": "Reach saturated at a frequency of %s; %s was spent after that point." % (tok("freq_sat"), tok("spend_after_sat"))})

        # ── decomposition ──
        dec = decompose(d, dh.get(ek))
        lever = could_save = save_basis = None
        if dec:
            what = "cost per result" if dec["metric"] == "cpa" else "cost per click"
            cell("S6.cpa_prev.%s" % ek, "%s, %s — %s" % (what, dec["period"]["a"]["label"], name), dec["prev"], "currency")
            cell("S6.cpa_now.%s" % ek, "%s, %s — %s" % (what, dec["period"]["b"]["label"], name), dec["now"], "currency")
            cell("S6.cpa_change.%s" % ek, "Change in %s — %s" % (what, name), dec["total_pct"], "pct", low=dec["ci_low"], high=dec["ci_high"])
            if dec["ci_low"] is not None:
                cell("S6.cpa_change_low.%s" % ek, "Change in %s, lower bound — %s" % (what, name), dec["ci_low"], "pct")
                cell("S6.cpa_change_high.%s" % ek, "Change in %s, upper bound — %s" % (what, name), dec["ci_high"], "pct")
            for k in ("cpm", "ctr", "cvr"):
                if dec[k + "_pts"] is not None:
                    cell("S6.%s_pts.%s" % (k, ek), "%s effect on %s, points — %s" % (k.upper(), what, name), dec[k + "_pts"], "pct")
            if dec["significant"] and dec["total_pct"] > 0 and dec["lever"]:
                lever, could_save = dec["lever"], dec["lever_saving"]
                save_basis = "%s held at its level in %s, for the same results" % (LEVER_WORD[lever], dec["period"]["a"]["label"])
            if dec["significant"] and dec["total_pct"] >= CPA_RISE_FLAG and dec["lever"]:
                flags.add("cpa_rising")
        if waste_spend and "search_waste" in flags and (could_save is None or waste_spend > could_save):
            lever, could_save, save_basis = "cvr", waste_spend, "the spend on zero-conversion, off-target search terms removed with negative keywords (those clicks never convert, so they sit in the conversion rate)"
        save_cell = cell("S6.could_save.%s" % ek, "What repairing the costliest lever would have saved — %s" % name, could_save, "currency", basis="modelled") if could_save else None

        eff = {"cost_ratio": ratio, "mei": val("mei"), "csi_score": sc("csi"), "ids": val("ids")}
        cc = {"window_days": int((inp.get("window") or {}).get("days") or 0) or None, "spend": c["spend"], "days": days, "impressions": c["impressions"], "results": c["results"], "clicks": c["clicks"], "stage": stage, "score": c.get("score")}
        verdict, rule = judge(cc, flags, eff, account)
        conf = "low" if verdict == "insufficient" else confidence(cc, conv, onp or val("csi") is not None, val("lqi") is not None, crm_expected)

        # ── templated finding ──
        why = []
        if dec:
            what = "Cost per result" if dec["metric"] == "cpa" else "Cost per click"
            if dec["significant"]:
                parts = ["the price of media (CPM) accounts for %s points" % tok("cpm_pts"), "click-through rate for %s" % tok("ctr_pts")] + (["conversion rate for %s" % tok("cvr_pts")] if dec["cvr_pts"] is not None else [])
                why.append("%s moved by %s between %s and %s (%s to %s; interval %s to %s): %s." % (what, tok("cpa_change"), dec["period"]["a"]["label"], dec["period"]["b"]["label"], tok("cpa_prev"), tok("cpa_now"),
                                                                                         tok("cpa_change_low"), tok("cpa_change_high"), ", ".join(parts)))
            elif dec["ci_low"] is not None:
                why.append("%s changed by %s between %s and %s, which is not significant (the interval, %s to %s, includes zero)." % (what, tok("cpa_change"), dec["period"]["a"]["label"], dec["period"]["b"]["label"], tok("cpa_change_low"), tok("cpa_change_high")))
        else:
            why.append("It did not run long enough in the window to split its cost into CPM, click-through and conversion-rate effects.")
        why += [x["text"] for x in drivers if x["flag"] not in ("budget_headroom", "saturated", "is_full", "learning_limited")]
        if verdict == "scale":
            why.insert(0, "It is efficient for its place in the funnel and no index flags a problem" + (": its cost per %sresult is %s the conversion-stage level." % ("qualified " if cpql and conv_cpql else "", tok("cost_ratio")) if conv and ratio is not None else "."))
        if verdict == "insufficient":
            why = ["It delivered too little in the window to judge (%s of spend over the days it ran)." % tok("spend")]
        better = []
        NOTES = ("budget_headroom", "saturated", "is_full", "learning_limited")
        room = [x["text"] for x in drivers if x["flag"] == "budget_headroom"]
        limits = [x["text"] for x in drivers if x["flag"] in ("saturated", "is_full", "learning_limited")]
        if could_save:
            better.append("Had %s, it would have cost about %s less." % (save_basis, tok("could_save")))
        fixes = {"fragmentation": "Consolidate its ad sets so each can gather enough results in a week to leave the learning phase.", "search_waste": "Add the off-target queries as negative keywords and tighten broad match.",
                 "fatigue": "Rotate in fresh creative; the current ads are past the point where click-through holds.", "rank_loss": "Raise ad rank — Quality Score and bids — before raising budget.",
                 "quality_score": "Rewrite ads and landing pages around the keywords; relevance is what is costing it.", "traffic_integrity": "Check placements and tagging before spending more: the clicks are not turning into visits.",
                 "untracked": "Tag its ads with a utm_campaign that matches the campaign name so GA4 can see its traffic.", "lead_quality": "Tighten the audience and the lead form: most of what it produces does not qualify."}
        better += [fixes[f] for f in ("fragmentation", "search_waste", "fatigue", "rank_loss", "quality_score", "traffic_integrity", "lead_quality", "untracked") if f in flags]
        limited = bool(limits) and not room
        if verdict == "scale":
            better.insert(0, "Keep it fully funded and scale carefully — headroom is limited." if limited else "Give it more budget in steps, watching cost per result after each step.")
        better += room + limits
        if verdict == "stop":
            better.insert(0, "Stop it and move the budget to the campaigns marked scale.")
        row = {"entity_key": ek, "platform": plat, "campaign": name, "funnel_stage": stage, "verdict": verdict, "verdict_rule": rule, "confidence": conf, "score": c.get("score"), "spend": c["spend"], "results": c["results"],
               "cpa": c.get("cpa"), "cpa_prev": dec["prev"] if dec and dec["metric"] == "cpa" else None, "cpa_change_pct": dec["total_pct"] if dec else None,
               "decomposition": ({k: dec[k] for k in ("metric", "cpm_pts", "ctr_pts", "cvr_pts", "total_pct", "ci_low", "ci_high", "significant", "period", "rates_a", "rates_b")} if dec else None),
               "drivers": drivers, "flags": sorted(flags), "lever": lever, "could_save": could_save, "could_save_cell": save_cell, "could_save_basis": save_basis,
               "why": " ".join(why), "better": " ".join(better), "written": False, "days": days, "cost_ratio": ratio, "headroom": "limited" if limited else "open",
               "cells": {"spend": "S6.spend.%s" % ek, "results": "S6.results.%s" % ek, "cpa": "S6.cpa.%s" % ek, "score": "S6.score.%s" % ek}}
        out.append(row)
        an = anomalies_for(d, plat, name)
        if an is None:
            n_anom_short += 1
        else:
            n_anom_ok += 1
            anomalies += an

    out.sort(key=lambda r: -(r["score"] if r["score"] is not None else -1))
    for i, r in enumerate(out):
        r["rank"] = i + 1
    anomalies.sort(key=lambda a: -abs(a["z"]))
    log("Judged %d campaign(s): %s" % (len(out), ", ".join("%d %s" % (sum(1 for r in out if r["verdict"] == v), v) for v in ("scale", "fix", "stop", "insufficient"))))

    # ── strengths and weaknesses of the account ──
    area = {"mei": "media buying", "cpa_decomp": "media buying", "csi": "tracking and traffic", "ids": "audience", "funnel_leak": "funnel", "fatigue": "creative", "freq_sat": "reach", "learning": "setup",
            "fragmentation": "setup", "search_waste": "paid search", "is_loss": "paid search", "qs_mix": "paid search", "pacing": "setup", "hhi": "setup", "brand_lift": "demand", "lqi": "lead quality",
            "ad_sov": "competitive presence", "search_sov": "competitive presence", "social_sov": "competitive presence", "algo_align": "algorithm alignment", "lp_health": "landing pages"}
    SAY = {  # index → (as a strength, as a weakness); %s is the cell token
        "mei": ("Media was bought below the benchmark price (Media Efficiency Index %s).", "Media cost more than the benchmark (Media Efficiency Index %s)."),
        "cpa_decomp": ("Cost per result came down against the six months before (%s).", "Cost per result rose against the six months before (%s)."),
        "csi": ("Clicks arrive as visits: %s of platform clicks show up as GA4 sessions.", "Too many clicks never arrive: only %s of platform clicks show up as GA4 sessions."),
        "ids": ("Paid traffic engages more deeply than the brand's norm (Intent Depth Score %s).", "Paid traffic engages less than the brand's norm (Intent Depth Score %s)."),
        "funnel_leak": ("No funnel step falls far short of the brand's own history (largest shortfall %s).", "One funnel step converts well under the brand's own history (shortfall %s)."),
        "fatigue": ("Creative is holding up: click-through is down only %s from its peak.", "Creative has worn out: click-through is down %s from its peak."),
        "freq_sat": ("Reach was still worth buying at the frequencies delivered (saturation point %s).", "Spend continued past the point where reach stopped being worth buying (saturation at a frequency of %s)."),
        "learning": ("Ad sets gather enough results to leave the learning phase (%s of spend).", "Most conversion spend sits in ad sets that never left the learning phase (only %s exited)."),
        "fragmentation": ("The budget is concentrated in few ad sets (%s per unit of weekly spend).", "The budget is split more thinly than before (%s ad sets per unit of weekly spend)."),
        "search_waste": ("Search spend goes to relevant queries (waste %s).", "A large share of search spend goes to queries that never convert and do not fit (%s)."),
        "is_loss": ("Search campaigns win most of the impressions they are eligible for (lost %s).", "Search campaigns lose much of the impression share they are eligible for (%s)."),
        "qs_mix": ("Quality Score is strong (spend-weighted %s).", "Quality Score is weak (spend-weighted %s)."),
        "pacing": ("Spend ran to plan (%s of the planned amount).", "Spend ran away from plan (%s of the planned amount)."),
        "hhi": ("Spend is spread across campaigns (Herfindahl index %s).", "Spend leans heavily on one campaign (Herfindahl index %s)."),
        "brand_lift": ("Awareness flights lifted brand search (%s).", "Brand search fell during the awareness flights (%s)."),
        "lqi": ("Leads are real: %s of them qualified.", "Too few leads are real: %s of them qualified."),
        "ad_sov": ("The brand holds a strong share of the category's ads (%s).", "The brand holds a small share of the category's ads (%s)."),
        "search_sov": ("The brand holds a strong share of organic search visibility (%s).", "The brand holds a small share of organic search visibility (%s)."),
        "social_sov": ("The brand holds a strong share of organic social engagement (%s).", "The brand holds a small share of organic social engagement (%s)."),
        "algo_align": ("The setup follows most of the platforms' own rules (%s).", "The setup works against the platforms' own rules (only %s followed)."),
        "lp_health": ("Landing pages pass Core Web Vitals on mobile (score %s).", "Landing pages are slow on mobile (Core Web Vitals score %s)."),
    }
    strengths, weaknesses = [], []
    for r in inp.get("index_rows") or []:
        if r["level"] != "account" or r.get("status") not in ("good", "poor") or not r.get("cell_id"):
            continue
        good = r["status"] == "good"
        say = SAY.get(r["index_key"])
        text = (say[0 if good else 1] % ("{{%s}}" % r["cell_id"])) if say else "%s is %s: %s." % (r.get("label") or r["index_key"], "a strength" if good else "a weakness", "{{%s}}" % r["cell_id"])
        item = {"area": area.get(r["index_key"], "account"), "index_key": r["index_key"], "label": r.get("label") or r["index_key"], "cell_id": r["cell_id"], "score": r.get("score"), "text": text}
        (strengths if good else weaknesses).append(item)
    strengths.sort(key=lambda x: -(x["score"] or 0))
    weaknesses.sort(key=lambda x: (x["score"] or 0))

    # ── platform vs GA4 vs CRM ──
    by = lambda df, col: {str(k): float(v) for k, v in df.groupby("platform")[col].sum().items()} if len(df) else {}
    plat_conv = by(Fw, "res")
    ga4_ke = by(G[G["platform"].isin(list(plat_conv))], "key_events") if len(G) else {}
    crm_n, crm_q = (by(crm, "n"), by(crm, "qualified")) if len(crm) else ({}, {})
    sbs = {"platform_conversions": {"total": sum(plat_conv.values()), "by_platform": plat_conv, "result": inp.get("result_name")},
           "ga4_key_events": {"total": sum(ga4_ke.values()), "by_platform": ga4_ke} if len(G) else None,
           "crm_leads": {"total": float(crm["n"].sum()), "qualified": float(crm["qualified"].sum()), "by_platform": crm_n, "qualified_by_platform": crm_q} if len(crm) else None}
    cell("S6.sbs.platform", "Conversions the platforms report in the window", sbs["platform_conversions"]["total"], "count")
    note = ["The ad platforms report {{S6.sbs.platform}} results in the window."]
    if sbs["ga4_key_events"]:
        cell("S6.sbs.ga4", "GA4 key events from paid traffic in the window", sbs["ga4_key_events"]["total"], "count")
        note.append("GA4 records {{S6.sbs.ga4}} key events from the same platforms' paid traffic.")
    else:
        note.append("GA4 is not connected, so there is no second count.")
    if sbs["crm_leads"]:
        cell("S6.sbs.crm", "Leads in the CRM / lead sheet in the window", sbs["crm_leads"]["total"], "count")
        cell("S6.sbs.crm_qualified", "Qualified leads in the CRM / lead sheet in the window", sbs["crm_leads"]["qualified"], "count")
        note.append("The lead sheet holds {{S6.sbs.crm}} leads, {{S6.sbs.crm_qualified}} of them qualified — it is the source of truth for lead counts and quality wherever the three disagree.")
    else:
        note.append("No CRM or lead sheet is connected, so lead quality cannot be checked against a source of truth.")
    sbs["note"] = " ".join(note)

    return {"campaigns": out, "ranked": [r["entity_key"] for r in out], "strengths": strengths[:8], "weaknesses": weaknesses[:8], "anomalies": anomalies[:40], "side_by_side": sbs, "cells": cells,
            "models": [{"kind": "anomaly", "status": "ready" if n_anom_ok else "below_minimum", "method": "STL-like weekly decomposition (centred moving average) of each daily log series, robust z (median / MAD) on the residuals; flagged at |z| >= 4",
                        "minimum_rule": "4 weeks of daily data per campaign", "fallback": None if n_anom_ok else "no anomaly scan: no campaign has 4 weeks of daily data",
                        "metrics": {"campaigns_scanned": n_anom_ok, "campaigns_below_minimum": n_anom_short, "anomalies": len(anomalies)}}],
            "conv_cpa": account.get("conv_cpa"), "conv_cpql": conv_cpql, "account_cpql": acc_cpql}


COMMANDS = {"forensics_compute": cmd_compute}
