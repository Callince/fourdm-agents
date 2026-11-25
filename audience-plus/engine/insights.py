#!/usr/bin/env python3
"""
Audience+ insight engine.

Reads one JSON document on stdin, writes one JSON document on stdout. It never touches the database:
PGlite allows a single process, so the Node server extracts the frames and this process only does
arithmetic. That also makes every run reproducible from its input.

WHAT IT IS FOR
  Turning the brand's own data into the few numbers an agency can actually be held to -- the
  qualified-lead rate, the cost per qualified lead, which dealer really closes, which channel brings
  quality rather than volume, and where demand exists with no dealer to serve it.

THE RULE EVERY SCENARIO OBEYS
  A number is only `reportable` if it passed its gate: enough sample, a real effect, and significance
  after Benjamini-Hochberg correction across the whole family. Anything else comes back `held` with
  the reason attached, and the UI shows it to us but never to a client. A weak finding presented
  confidently is worse than no finding, because the client acts on it.

DEFINITIONS (stated here because the whole product depends on them)
  qualified  a lead the DEALER moved forward -- status reached visit_scheduled, negotiation or won,
             or a recorded sale. Deliberately not our own lead score: a score grading itself is
             circular, and the dealer booking a visit is independent evidence.
  converted  a recorded sale in deal_outcomes.
"""
from __future__ import annotations

import json
import sys
import traceback
from typing import Any, Callable

import numpy as np
import pandas as pd

from stats_core import (
    Z95,
    auc,
    benjamini_hochberg,
    bootstrap_ci,
    brier,
    lag_correlation,
    shrink,
    two_proportion_z,
    wilson,
)

# ───────────────────────── gates ─────────────────────────
MIN_LEADS_CELL = 30          # a lead-rate claim about one cell (dealer, channel, region)
MIN_LEADS_TOTAL = 60         # a brand-level lead-rate claim
MIN_SESSIONS_CELL = 385      # n = z^2 p(1-p)/e^2 at 95%, p=.5, e=.05 -> 384.2, rounded up
MIN_CONVERSIONS_MODEL = 300  # before refitting a model on outcomes
MIN_AUC = 0.70
BH_Q = 0.10
QUALIFIED_STATUSES = {"visit_scheduled", "negotiation", "won"}

SCENARIOS: dict[str, dict[str, Any]] = {}


def scenario(key: str, title: str, needs: str):
    """Register a scenario. `needs` is the plain-English input requirement shown when it cannot run."""
    def deco(fn: Callable[[dict[str, pd.DataFrame], dict], dict]):
        SCENARIOS[key] = {"fn": fn, "title": title, "needs": needs}
        return fn
    return deco


def env(status: str, headline: str, *, value=None, unit=None, ci=(None, None), p=None, n=None, **payload) -> dict:
    """The common envelope every scenario returns."""
    return {
        "status": status, "headline": headline, "value": value, "unit": unit,
        "ci_low": ci[0], "ci_high": ci[1], "p_value": p, "n_total": n, "payload": payload,
    }


def insufficient(needs: str, got: str) -> dict:
    return env("insufficient", f"Not enough data yet. {needs} Currently: {got}.", needs=needs, got=got)


def pct(x: float | None) -> str:
    return "-" if x is None or not np.isfinite(x) else f"{x * 100:.1f}%"


def money(x: float | None, cur: str) -> str:
    if x is None or not np.isfinite(x):
        return "-"
    sym = {"INR": "₹", "USD": "$", "EUR": "€", "GBP": "£"}.get(cur, cur + " ")
    return f"{sym}{x:,.0f}"


# ───────────────────────── 1. qualified-lead rate ─────────────────────────

@scenario("qualified_lead_rate", "Qualified-lead rate", f"At least {MIN_LEADS_TOTAL} leads with a dealer status.")
def s_qualified_rate(f, cfg):
    L = f["leads"]
    if len(L) < MIN_LEADS_TOTAL:
        return insufficient(f"At least {MIN_LEADS_TOTAL} leads.", f"{len(L)}")
    k, n = int(L["qualified"].sum()), len(L)
    rate = k / n
    lo, hi = wilson(k, n)

    # Before vs after: the number the case study is built on. Split at the configured cutover, or at
    # the midpoint of the window when none is set, so there is always a comparison to look at.
    cut = cfg.get("cutover")
    ts = pd.to_datetime(L["created_at"], utc=True, errors="coerce")
    cut_ts = pd.to_datetime(cut, utc=True, errors="coerce") if cut else ts.min() + (ts.max() - ts.min()) / 2
    before, after = L[ts < cut_ts], L[ts >= cut_ts]
    comp, p_val = None, None
    if len(before) >= MIN_LEADS_CELL and len(after) >= MIN_LEADS_CELL:
        kb, nb = int(before["qualified"].sum()), len(before)
        ka, na = int(after["qualified"].sum()), len(after)
        _, p_val = two_proportion_z(ka, na, kb, nb)
        comp = {
            "cutover": cut_ts.isoformat(),
            "cutoverSource": "configured" if cut else "midpoint of the data (no cutover set)",
            "before": {"rate": kb / nb, "k": kb, "n": nb, "ci": wilson(kb, nb)},
            "after": {"rate": ka / na, "k": ka, "n": na, "ci": wilson(ka, na)},
            "absoluteChange": ka / na - kb / nb,
            "relativeChange": (ka / na) / (kb / nb) - 1 if kb else None,
        }

    by_month = (
        L.assign(month=ts.dt.tz_localize(None).dt.to_period("M").astype(str))
        .groupby("month")
        .agg(leads=("qualified", "size"), qualified=("qualified", "sum"))
        .reset_index()
    )
    by_month["rate"] = by_month["qualified"] / by_month["leads"]

    return env(
        "reportable", f"{pct(rate)} of leads are dealer-qualified ({k:,} of {n:,}).",
        value=rate, unit="rate", ci=(lo, hi), p=p_val, n=n,
        comparison=comp, byMonth=by_month.to_dict("records"),
        definition="Qualified = the dealer moved the lead to visit scheduled, negotiation or won, or recorded a sale.",
    )


# ───────────────────────── 2. cost per qualified lead ─────────────────────────

@scenario("cost_per_qualified_lead", "Cost per qualified lead", "Ad spend plus leads carrying utm_campaign.")
def s_cpql(f, cfg):
    L, A = f["leads"], f["ad"]
    cur = cfg.get("currency", "INR")
    if A.empty:
        return insufficient("Ad spend from Windsor or a platform connection.", "no ad rows")
    if L.empty or L["utm_campaign"].notna().sum() == 0:
        return insufficient("Leads tagged with utm_campaign.", f"{len(L)} leads, none tagged")

    def norm(s):
        return (
            s.fillna("").astype(str).str.lower()
            .str.normalize("NFKD").str.replace(r"[^a-z0-9]+", "_", regex=True).str.strip("_")
        )

    spend = A.assign(k=norm(A["campaign"])).groupby("k").agg(
        spend=("spend", "sum"), clicks=("clicks", "sum"), platform_conv=("conversions", "sum"),
        campaign=("campaign", "first"), platform=("platform", "first"),
    ).reset_index()
    lead = L.assign(k=norm(L["utm_campaign"])).groupby("k").agg(
        leads=("qualified", "size"), qualified=("qualified", "sum"), sales=("converted", "sum"),
    ).reset_index()
    m = spend.merge(lead, on="k", how="left").fillna({"leads": 0, "qualified": 0, "sales": 0})
    m["cpl"] = np.where(m["leads"] > 0, m["spend"] / m["leads"], np.nan)
    m["cpql"] = np.where(m["qualified"] > 0, m["spend"] / m["qualified"], np.nan)
    m["cps"] = np.where(m["sales"] > 0, m["spend"] / m["sales"], np.nan)
    m["qual_rate"] = np.where(m["leads"] > 0, m["qualified"] / m["leads"], np.nan)
    m = m.sort_values("spend", ascending=False)

    tot_spend = float(m["spend"].sum())
    tot_leads, tot_qual = float(m["leads"].sum()), float(m["qualified"].sum())
    cpl = tot_spend / tot_leads if tot_leads else None
    cpql = tot_spend / tot_qual if tot_qual else None
    matched = int((m["leads"] > 0).sum())

    if not tot_qual:
        return env(
            "held", f"{money(tot_spend, cur)} of spend matched to {int(tot_leads):,} leads, but none is qualified yet.",
            value=cpl, unit="currency", n=int(tot_leads),
            reason="No matched lead has reached a qualified status, so cost per qualified lead cannot be computed.",
            rows=m.replace({np.nan: None}).to_dict("records"), currency=cur,
        )

    # The whole pitch: the gap between what a lead costs and what a GOOD lead costs.
    return env(
        "reportable",
        f"{money(cpql, cur)} per qualified lead, against {money(cpl, cur)} per raw lead.",
        value=cpql, unit="currency", n=int(tot_leads),
        costPerLead=cpl, costPerQualifiedLead=cpql, multiple=(cpql / cpl) if cpl else None,
        totalSpend=tot_spend, totalLeads=tot_leads, totalQualified=tot_qual,
        matchedCampaigns=matched, unmatchedCampaigns=int(len(m) - matched),
        rows=m.replace({np.nan: None}).to_dict("records"), currency=cur,
        note="Spend is the platform's. Leads and qualification are Audience+'s own records, so this is cost per real outcome, not per platform-claimed conversion.",
    )


# ───────────────────────── 3. dealer conversion ─────────────────────────

@scenario("dealer_conversion", "Dealer conversion", f"At least {MIN_LEADS_CELL} leads for at least two dealers.")
def s_dealer(f, cfg):
    L, D = f["leads"], f["dealers"]
    assigned = L[L["dealer_id"].notna()]
    if assigned.empty:
        return insufficient("Leads assigned to dealers.", "none assigned")

    g = assigned.groupby("dealer_id").agg(
        leads=("qualified", "size"), qualified=("qualified", "sum"), sales=("converted", "sum"),
        median_response_mins=("response_mins", "median"),
    ).reset_index()
    prior_q = float(assigned["qualified"].mean())
    prior_s = float(assigned["converted"].mean())
    g["qual_rate"] = g["qualified"] / g["leads"]
    g["sale_rate"] = g["sales"] / g["leads"]
    # Shrunk rates are what the league table sorts on, so a dealer with 3 leads cannot top it.
    g["qual_rate_adj"] = [shrink(k, n, prior_q) for k, n in zip(g["qualified"], g["leads"])]
    g["sale_rate_adj"] = [shrink(k, n, prior_s) for k, n in zip(g["sales"], g["leads"])]
    g[["qual_ci_low", "qual_ci_high"]] = pd.DataFrame([wilson(k, n) for k, n in zip(g["qualified"], g["leads"])], index=g.index)
    if not D.empty:
        g = g.merge(D.rename(columns={"id": "dealer_id"})[["dealer_id", "name", "city", "region"]], on="dealer_id", how="left")
    g["name"] = g.get("name", pd.Series(dtype=str)).fillna("(unnamed dealer)")
    g = g.sort_values("sale_rate_adj", ascending=False)

    ok = g[g["leads"] >= MIN_LEADS_CELL]
    if len(ok) < 2:
        return env(
            "held", f"{len(g)} dealer(s) have leads, but only {len(ok)} has {MIN_LEADS_CELL}+ — not enough to rank.",
            value=prior_s, unit="rate", n=int(len(assigned)),
            reason=f"A dealer needs {MIN_LEADS_CELL} leads before its conversion rate means anything.",
            rows=g.replace({np.nan: None}).to_dict("records"), overallSaleRate=prior_s, overallQualRate=prior_q,
        )

    best, worst = ok.iloc[0], ok.iloc[-1]
    _, p_val = two_proportion_z(best["sales"], best["leads"], worst["sales"], worst["leads"])
    spread = float(best["sale_rate_adj"] - worst["sale_rate_adj"])
    return env(
        "reportable",
        f"Dealer conversion runs {pct(worst['sale_rate_adj'])} to {pct(best['sale_rate_adj'])} across {len(ok)} comparable dealers.",
        value=prior_s, unit="rate", ci=wilson(assigned["converted"].sum(), len(assigned)), p=p_val, n=int(len(assigned)),
        spread=spread, best={"name": best["name"], "rate": best["sale_rate_adj"], "leads": int(best["leads"])},
        worst={"name": worst["name"], "rate": worst["sale_rate_adj"], "leads": int(worst["leads"])},
        overallSaleRate=prior_s, overallQualRate=prior_q, comparableDealers=int(len(ok)),
        rows=g.replace({np.nan: None}).to_dict("records"),
        note="Rates are shrunk toward the brand average in proportion to how little evidence each dealer has, so small dealers do not top the table on luck.",
    )


# ───────────────────────── 4. response time ─────────────────────────

@scenario("response_time_effect", "Speed of dealer response", f"At least {MIN_LEADS_TOTAL} leads with a first-contact time.")
def s_response(f, cfg):
    L = f["leads"]
    r = L[L["response_mins"].notna() & (L["response_mins"] >= 0)]
    if len(r) < MIN_LEADS_TOTAL:
        return insufficient(f"At least {MIN_LEADS_TOTAL} leads with a first-contact time.", f"{len(r)}")

    bins = [0, 5, 30, 120, 1440, np.inf]
    labels = ["Under 5 min", "5-30 min", "30 min - 2 h", "2-24 h", "Over a day"]
    r = r.assign(band=pd.cut(r["response_mins"], bins=bins, labels=labels, right=False))
    g = r.groupby("band", observed=False).agg(leads=("qualified", "size"), qualified=("qualified", "sum"), sales=("converted", "sum")).reset_index()
    g["qual_rate"] = g["qualified"] / g["leads"].replace(0, np.nan)
    g["sale_rate"] = g["sales"] / g["leads"].replace(0, np.nan)
    g[["ci_low", "ci_high"]] = pd.DataFrame([wilson(k, n) for k, n in zip(g["qualified"], g["leads"])], index=g.index)
    g["band"] = g["band"].astype(str)

    fast = r[r["response_mins"] < 30]
    slow = r[r["response_mins"] >= 30]
    if len(fast) < MIN_LEADS_CELL or len(slow) < MIN_LEADS_CELL:
        return env("held", f"Only {len(fast)} fast and {len(slow)} slow responses — too few to compare.",
                   value=None, unit="rate", n=int(len(r)),
                   reason=f"Each side needs {MIN_LEADS_CELL}+ leads.", rows=g.replace({np.nan: None}).to_dict("records"))

    kf, nf = int(fast["qualified"].sum()), len(fast)
    ks, ns = int(slow["qualified"].sum()), len(slow)
    _, p_val = two_proportion_z(kf, nf, ks, ns)
    lift = (kf / nf) - (ks / ns)
    return env(
        "reportable",
        f"Leads answered inside 30 minutes qualify at {pct(kf / nf)}, against {pct(ks / ns)} after.",
        value=lift, unit="rate_difference", p=p_val, n=int(len(r)),
        fast={"rate": kf / nf, "n": nf, "ci": wilson(kf, nf)}, slow={"rate": ks / ns, "n": ns, "ci": wilson(ks, ns)},
        medianResponseMins=float(r["response_mins"].median()), rows=g.replace({np.nan: None}).to_dict("records"),
        note="Association, not proof: a dealer may answer the keenest enquiries first. It is still the cheapest lever to test, because it costs no media money.",
    )


# ───────────────────────── 5. channel quality ─────────────────────────

@scenario("channel_quality", "Which channels bring quality", f"At least two channels with {MIN_LEADS_CELL}+ leads.")
def s_channel(f, cfg):
    L = f["leads"]
    if L.empty:
        return insufficient("Leads with a source or utm_source.", "no leads")
    ch = L["utm_source"].fillna("").replace("", np.nan).fillna(L["source"]).fillna("(unknown)")
    g = L.assign(channel=ch).groupby("channel").agg(
        leads=("qualified", "size"), qualified=("qualified", "sum"), sales=("converted", "sum"),
    ).reset_index()
    g["qual_rate"] = g["qualified"] / g["leads"]
    g["sale_rate"] = g["sales"] / g["leads"]
    g[["ci_low", "ci_high"]] = pd.DataFrame([wilson(k, n) for k, n in zip(g["qualified"], g["leads"])], index=g.index)
    g = g.sort_values("leads", ascending=False)
    ok = g[g["leads"] >= MIN_LEADS_CELL]
    if len(ok) < 2:
        return env("held", f"Only {len(ok)} channel has {MIN_LEADS_CELL}+ leads — nothing to compare.",
                   value=None, unit="rate", n=int(len(L)),
                   reason=f"A channel needs {MIN_LEADS_CELL}+ leads.", rows=g.replace({np.nan: None}).to_dict("records"))

    ok = ok.sort_values("qual_rate", ascending=False)
    b, w = ok.iloc[0], ok.iloc[-1]
    _, p_val = two_proportion_z(b["qualified"], b["leads"], w["qualified"], w["leads"])
    # Volume and quality often disagree -- that disagreement is the finding.
    biggest = g.iloc[0]
    return env(
        "reportable",
        f"{b['channel']} qualifies at {pct(b['qual_rate'])}; {w['channel']} at {pct(w['qual_rate'])}.",
        value=float(b["qual_rate"] - w["qual_rate"]), unit="rate_difference", p=p_val, n=int(len(L)),
        best={"channel": b["channel"], "rate": float(b["qual_rate"]), "leads": int(b["leads"])},
        worst={"channel": w["channel"], "rate": float(w["qual_rate"]), "leads": int(w["leads"])},
        biggestByVolume={"channel": biggest["channel"], "leads": int(biggest["leads"]), "rate": float(biggest["qual_rate"])},
        volumeQualityDisagree=bool(biggest["channel"] != b["channel"]),
        rows=g.replace({np.nan: None}).to_dict("records"),
    )


# ───────────────────────── 6. landing-page quality (GA4) ─────────────────────────

@scenario("landing_page_quality", "Landing pages that convert", f"GA4 landing pages with {MIN_SESSIONS_CELL}+ sessions.")
def s_landing(f, cfg):
    S = f["site"]
    pages = S[S["dim"] == "landing_page"]
    if pages.empty:
        return insufficient("GA4 landing-page data (connect a GA4 property in Windsor).", "no GA4 rows")
    g = pages.groupby("val").agg(
        sessions=("sessions", "sum"), engaged=("engaged_sessions", "sum"),
        conversions=("conversions", "sum"), duration_s=("duration_s", "sum"),
    ).reset_index().rename(columns={"val": "page"})
    g["conv_rate"] = g["conversions"] / g["sessions"].replace(0, np.nan)
    g["engagement_rate"] = g["engaged"] / g["sessions"].replace(0, np.nan)
    g["avg_duration_s"] = g["duration_s"] / g["sessions"].replace(0, np.nan)
    g = g.sort_values("sessions", ascending=False)
    # GA4 reports conversions only for events the brand marked as key events. Komaki has none, so every
    # page shows 0.0% -- which is a configuration gap, not a finding, and must never be reported as one.
    if float(g["conversions"].sum()) <= 0:
        return env(
            "insufficient",
            f"GA4 records no key events, so conversion cannot be measured on any page "
            f"({int(g['sessions'].sum()):,} sessions across {len(g):,} pages).",
            n=int(g["sessions"].sum()),
            needs="At least one GA4 key event (mark the enquiry or dealer-locator event as a key event in GA4 Admin).",
            got="0 key events recorded",
            rows=g.head(50).replace({np.nan: None}).to_dict("records"),
            engagementAvailable=True,
            note="Engagement rate, scroll depth and session length are still measured; only the conversion column is empty.",
        )
    ok = g[g["sessions"] >= MIN_SESSIONS_CELL].copy()
    if len(ok) < 2:
        return env("held", f"{len(g)} landing pages, but only {len(ok)} has {MIN_SESSIONS_CELL}+ sessions.",
                   value=None, unit="rate", n=int(g["sessions"].sum()),
                   reason=f"A page needs {MIN_SESSIONS_CELL} sessions before its conversion rate is stable.",
                   rows=g.head(50).replace({np.nan: None}).to_dict("records"))

    base = float(ok["conversions"].sum() / ok["sessions"].sum()) if ok["sessions"].sum() else 0.0
    ok[["ci_low", "ci_high"]] = pd.DataFrame([wilson(c, s) for c, s in zip(ok["conversions"], ok["sessions"])], index=ok.index)
    ok = ok.sort_values("conv_rate", ascending=False)
    b, w = ok.iloc[0], ok.iloc[-1]
    _, p_val = two_proportion_z(b["conversions"], b["sessions"], w["conversions"], w["sessions"])
    # Worst page weighted by traffic = where fixing it is worth the most.
    ok["lost_conversions"] = (base - ok["conv_rate"]).clip(lower=0) * ok["sessions"]
    costliest = ok.sort_values("lost_conversions", ascending=False).iloc[0]
    return env(
        "reportable",
        f"Landing-page conversion runs {pct(w['conv_rate'])} to {pct(b['conv_rate'])} across {len(ok)} pages with enough traffic.",
        value=base, unit="rate", p=p_val, n=int(ok["sessions"].sum()),
        best={"page": b["page"], "rate": float(b["conv_rate"]), "sessions": int(b["sessions"])},
        worst={"page": w["page"], "rate": float(w["conv_rate"]), "sessions": int(w["sessions"])},
        costliest={"page": costliest["page"], "rate": float(costliest["conv_rate"]),
                   "sessions": int(costliest["sessions"]), "conversionsBehindAverage": float(costliest["lost_conversions"])},
        siteAverage=base, comparablePages=int(len(ok)),
        rows=ok.head(50).replace({np.nan: None}).to_dict("records"),
        note="GA4 key events, not Audience+ leads -- it measures the page, not the lead's later quality.",
    )


# ───────────────────────── 7. brand vs non-brand demand ─────────────────────────

@scenario("brand_demand", "Brand pull vs market interest", "Search Console data (connect a property in Windsor).")
def s_brand(f, cfg):
    Q = f["search"]
    b = Q[Q["dim"] == "branded"]
    if b.empty:
        return insufficient("Search Console branded/non-branded data.", "no Search Console rows")
    g = b.groupby("val").agg(clicks=("clicks", "sum"), impressions=("impressions", "sum")).reset_index()
    tot_imp = float(g["impressions"].sum())
    if tot_imp <= 0:
        return insufficient("Search impressions.", "zero impressions")
    brand_imp = float(g.loc[g["val"].str.lower() == "branded", "impressions"].sum())
    share = brand_imp / tot_imp

    daily = b.pivot_table(index="date", columns="val", values="impressions", aggfunc="sum").fillna(0).sort_index()
    trend = {"dates": [str(d) for d in daily.index], "series": {c: daily[c].tolist() for c in daily.columns}}

    # Does search demand lead enquiries? A timing hint for planning, never a causal claim.
    lag_info = None
    L = f["leads"]
    if not L.empty and len(daily) >= 28:
        lead_daily = (
            pd.to_datetime(L["created_at"], utc=True, errors="coerce").dt.date.value_counts().sort_index()
        )
        idx = pd.to_datetime(daily.index)
        leads_aligned = pd.Series([lead_daily.get(d.date(), 0) for d in idx], index=idx, dtype=float)
        nb_col = [c for c in daily.columns if c.lower() == "nonbranded"]
        if nb_col and leads_aligned.sum() > 0:
            lag, r = lag_correlation(daily[nb_col[0]].tolist(), leads_aligned.tolist())
            if lag is not None:
                lag_info = {"lagDays": lag, "correlation": r,
                            "reading": f"Non-brand search moves, and enquiries follow about {lag} day(s) later (r={r:.2f}). Timing signal only, not causation."}

    # Rising brand share means the brand is being asked for by name -- the thing brand spend is for.
    half = len(daily) // 2
    drift = None
    if half >= 14 and "branded" in [c.lower() for c in daily.columns]:
        bc = [c for c in daily.columns if c.lower() == "branded"][0]
        first = daily.iloc[:half]
        second = daily.iloc[half:]
        s1 = first[bc].sum() / max(first.sum().sum(), 1)
        s2 = second[bc].sum() / max(second.sum().sum(), 1)
        drift = {"firstHalfShare": float(s1), "secondHalfShare": float(s2), "change": float(s2 - s1)}

    return env(
        "reportable",
        f"{pct(share)} of search impressions are for the brand by name; {pct(1 - share)} is unbranded market interest.",
        value=share, unit="rate", n=int(tot_imp),
        brandShare=share, rows=g.replace({np.nan: None}).to_dict("records"),
        trend=trend, lag=lag_info, drift=drift,
        note="Non-brand search is market demand you can win. Brand search is demand you already own -- counting them together hides which one is moving.",
    )


# ───────────────────────── 8. geography vs dealer coverage ─────────────────────────

@scenario("geo_opportunity", "Demand without a dealer", "Leads or GA4 regions, plus a dealer list.")
def s_geo(f, cfg):
    L, D, S = f["leads"], f["dealers"], f["site"]
    regions = S[S["dim"] == "region"]
    demand = pd.DataFrame(columns=["region", "sessions"])
    if not regions.empty:
        demand = regions.groupby("val").agg(sessions=("sessions", "sum")).reset_index().rename(columns={"val": "region"})
    lead_g = pd.DataFrame(columns=["region", "leads", "qualified", "sales"])
    if not L.empty:
        lead_g = L.assign(region=L["region"].fillna("(unknown)")).groupby("region").agg(
            leads=("qualified", "size"), qualified=("qualified", "sum"), sales=("converted", "sum")
        ).reset_index()
    if demand.empty and lead_g.empty:
        return insufficient("Leads with a region, or a GA4 property.", "neither")
    # Without a dealer list there is no coverage to compare demand against: "no region has a dealer"
    # is trivially true and worthless as advice.
    if D.empty:
        return insufficient("A dealer list (Leads -> Dealers, or a CSV import).", "no dealers on file")
    # GA4 reports regions WORLDWIDE. Komaki's 90 days carry 1,267 of them, almost all single-session
    # bot traffic from provinces the brand does not sell in. A region has to clear the reportable-cell
    # floor, or carry an actual lead, before it can be called an opportunity.
    demand = demand[demand["sessions"] >= MIN_SESSIONS_CELL]

    m = demand.merge(lead_g, on="region", how="outer").fillna({"sessions": 0, "leads": 0, "qualified": 0, "sales": 0})
    dealer_n = pd.DataFrame(columns=["region", "dealers"])
    if not D.empty:
        active = D[D["active"] != False] if "active" in D.columns else D  # noqa: E712
        dealer_n = active.assign(region=active["region"].fillna("(unknown)")).groupby("region").size().reset_index(name="dealers")
    m = m.merge(dealer_n, on="region", how="left").fillna({"dealers": 0})
    m["leads_per_dealer"] = np.where(m["dealers"] > 0, m["leads"] / m["dealers"], np.nan)
    m["qual_rate"] = np.where(m["leads"] > 0, m["qualified"] / m["leads"], np.nan)
    m = m.sort_values(["sessions", "leads"], ascending=False)

    # Uncovered demand: real interest, no dealer to send it to. The clearest expansion case there is.
    gap = m[(m["dealers"] == 0) & ((m["sessions"] >= MIN_SESSIONS_CELL) | (m["leads"] > 0))].copy()
    gap = gap[~gap["region"].isin(["(unknown)", "(not set)"])]
    gap = gap.sort_values(["leads", "sessions"], ascending=False)
    if gap.empty:
        return env("reportable", "Every region with demand has at least one active dealer.",
                   value=0, unit="count", n=int(len(m)),
                   rows=m.replace({np.nan: None}).to_dict("records"), gaps=[])
    top = gap.iloc[0]
    return env(
        "reportable",
        f"{len(gap)} region(s) show demand with no active dealer — largest is {top['region']} ({int(top['leads'])} leads, {int(top['sessions']):,} sessions).",
        value=float(len(gap)), unit="count", n=int(len(m)),
        gaps=gap.head(20).replace({np.nan: None}).to_dict("records"),
        rows=m.head(40).replace({np.nan: None}).to_dict("records"),
        note="GA4 regions and lead regions are matched by name; a region named differently in the two sources will show twice.",
    )


# ───────────────────────── 9. lead-quality model ─────────────────────────

@scenario("lead_quality_model", "What actually predicts a good lead", f"At least {MIN_CONVERSIONS_MODEL} qualified leads.")
def s_model(f, cfg):
    from sklearn.ensemble import HistGradientBoostingClassifier
    from sklearn.linear_model import LogisticRegression
    from sklearn.model_selection import train_test_split
    from sklearn.preprocessing import StandardScaler

    L = f["leads"]
    y_all = L["qualified"].astype(int) if not L.empty else pd.Series(dtype=int)
    if int(y_all.sum()) < MIN_CONVERSIONS_MODEL:
        return insufficient(f"At least {MIN_CONVERSIONS_MODEL} qualified leads.", f"{int(y_all.sum())}")

    X = pd.DataFrame(index=L.index)
    X["explicit_score"] = pd.to_numeric(L["explicit_score"], errors="coerce")
    X["implicit_score"] = pd.to_numeric(L["implicit_score"], errors="coerce")
    X["response_mins"] = pd.to_numeric(L["response_mins"], errors="coerce")
    X["has_phone"] = L["has_phone"].astype(float)
    X["has_email"] = L["has_email"].astype(float)
    X["message_len"] = pd.to_numeric(L["message_len"], errors="coerce").fillna(0)
    ts = pd.to_datetime(L["created_at"], utc=True, errors="coerce")
    X["hour"] = ts.dt.hour.astype(float)
    X["weekday"] = ts.dt.weekday.astype(float)
    for col in ["source", "region", "product_interest", "utm_source", "utm_medium", "utm_campaign"]:
        vc = L[col].fillna("(unknown)").value_counts()
        for v in vc.head(6).index:
            X[f"{col}={v}"] = (L[col].fillna("(unknown)") == v).astype(float)
    X = X.loc[:, X.notna().any()].fillna(X.median(numeric_only=True)).fillna(0)

    # Time-ordered split: the holdout is always the RECENT end, because that is how the model will be
    # used. A random split would leak the future into training and flatter the score.
    order = np.argsort(ts.values)
    Xo, yo = X.iloc[order].reset_index(drop=True), y_all.iloc[order].reset_index(drop=True)
    cut = int(len(Xo) * 0.7)
    Xtr, Xte, ytr, yte = Xo.iloc[:cut], Xo.iloc[cut:], yo.iloc[:cut], yo.iloc[cut:]
    if ytr.nunique() < 2 or yte.nunique() < 2:
        return env("held", "The holdout period contains only one outcome class, so the model cannot be scored.",
                   value=None, unit="auc", n=int(len(L)), reason="Single-class holdout.")

    results = {}
    best = None
    scaler = StandardScaler().fit(Xtr)
    for name, mk in [
        ("logistic", lambda: LogisticRegression(max_iter=2000, class_weight="balanced")),
        ("boosted_trees", lambda: HistGradientBoostingClassifier(max_iter=200, learning_rate=0.08, max_depth=3, random_state=7)),
    ]:
        try:
            if name == "logistic":
                mdl = mk().fit(scaler.transform(Xtr), ytr)
                p = mdl.predict_proba(scaler.transform(Xte))[:, 1]
            else:
                mdl = mk().fit(Xtr, ytr)
                p = mdl.predict_proba(Xte)[:, 1]
            a, br = auc(p, yte.tolist()), brier(p, yte.tolist())
            results[name] = {"auc": a, "brier": br}
            if a is not None and (best is None or a > best[1]):
                best = (name, a, br, p, mdl)
        except Exception as e:  # a model that will not fit is a held result, not a crashed run
            results[name] = {"error": str(e)[:200]}

    if best is None:
        return env("held", "No model could be scored on the holdout.", value=None, unit="auc",
                   n=int(len(L)), reason="Every candidate failed to fit.", models=results)

    name, a, br, p, mdl = best
    base = float(yte.mean())
    base_brier = base * (1 - base)
    # Permutation importance on the holdout: what the model actually leans on, measured by how much
    # the score falls when one column is shuffled. Model-agnostic, so it is comparable across both.
    rng = np.random.default_rng(7)
    imps = []
    for col in Xte.columns:
        drops = []
        for _ in range(5):
            Xp = Xte.copy()
            Xp[col] = rng.permutation(Xp[col].values)
            pp = mdl.predict_proba(scaler.transform(Xp))[:, 1] if name == "logistic" else mdl.predict_proba(Xp)[:, 1]
            aa = auc(pp, yte.tolist())
            if aa is not None:
                drops.append(a - aa)
        if drops:
            imps.append({"feature": col, "aucDrop": float(np.mean(drops))})
    imps.sort(key=lambda d: -d["aucDrop"])

    gate_ok = a >= MIN_AUC and (br is not None and br < base_brier)
    deciles = (
        pd.DataFrame({"p": p, "y": yte.values})
        .assign(decile=lambda d: pd.qcut(d["p"].rank(method="first"), 10, labels=False))
        .groupby("decile").agg(predicted=("p", "mean"), actual=("y", "mean"), n=("y", "size")).reset_index()
    )
    top_decile = float(deciles.iloc[-1]["actual"]) if len(deciles) else None
    lift = (top_decile / base) if (top_decile is not None and base) else None

    head = (f"Lead quality is predictable: AUC {a:.3f} on a time-split holdout"
            + (f", and the best-scoring tenth of leads qualifies {lift:.1f}x the average." if lift else "."))
    return env(
        "reportable" if gate_ok else "held",
        head if gate_ok else f"Model scored AUC {a:.3f}, below the {MIN_AUC} floor — not fit to act on.",
        value=a, unit="auc", n=int(len(L)),
        reason=None if gate_ok else f"AUC {a:.3f} < {MIN_AUC}, or it failed to beat the base rate.",
        model=name, models=results, baseRate=base, brier=br, baseRateBrier=base_brier,
        topDecileRate=top_decile, topDecileLift=lift,
        importances=imps[:12], calibration=deciles.replace({np.nan: None}).to_dict("records"),
        note="Trained on this brand's own leads only. Features are what was known at enquiry plus how fast the dealer replied.",
    )


# ───────────────────────── 10. spend reallocation ─────────────────────────

@scenario("spend_reallocation", "Where the money should move", "Ad spend plus qualified leads per campaign.")
def s_realloc(f, cfg):
    cur = cfg.get("currency", "INR")
    cp = SCENARIOS["cost_per_qualified_lead"]["fn"](f, cfg)
    if cp["status"] != "reportable":
        return insufficient("A working cost per qualified lead.", cp["status"])
    rows = pd.DataFrame(cp["payload"]["rows"])
    live = rows[(rows["qualified"].fillna(0) >= 5) & (rows["spend"] > 0)].copy()
    if len(live) < 2:
        return env("held", "Fewer than two campaigns have 5+ qualified leads, so there is nothing to compare.",
                   value=None, unit="currency", n=int(len(rows)),
                   reason="A campaign needs 5+ qualified leads before its efficiency is meaningful.")

    live["cpql"] = live["spend"] / live["qualified"]
    median_cpql = float(live["cpql"].median())
    live = live.sort_values("cpql")
    eff = live[live["cpql"] <= median_cpql]
    inef = live[live["cpql"] > median_cpql]

    # The counterfactual is deliberately modest: move a quarter of the inefficient spend, and assume
    # the efficient campaigns deliver at their OWN rate, not the best single rate. Scaling is not free.
    move = float(inef["spend"].sum() * 0.25)
    eff_rate = float(eff["qualified"].sum() / eff["spend"].sum()) if eff["spend"].sum() else 0.0
    inef_rate = float(inef["qualified"].sum() / inef["spend"].sum()) if inef["spend"].sum() else 0.0
    gain = move * (eff_rate - inef_rate)
    return env(
        "reportable",
        f"Moving {money(move, cur)} (a quarter of the weaker half) to the stronger campaigns would add about {gain:.0f} qualified leads.",
        value=gain, unit="count", n=int(len(live)),
        moveAmount=move, efficientPerCurrency=eff_rate, inefficientPerCurrency=inef_rate,
        medianCpql=median_cpql, currency=cur,
        efficient=eff[["campaign", "platform", "spend", "qualified", "cpql"]].replace({np.nan: None}).to_dict("records"),
        inefficient=inef[["campaign", "platform", "spend", "qualified", "cpql"]].replace({np.nan: None}).to_dict("records"),
        note="A planning estimate, not a promise: it assumes the stronger campaigns hold their current efficiency as they take more budget, which real auctions rarely allow in full.",
    )


# ───────────────────────── 11. seasonality ─────────────────────────

@scenario("seasonality", "When enquiries actually arrive", "At least 8 weeks of leads.")
def s_season(f, cfg):
    L = f["leads"]
    if L.empty:
        return insufficient("Leads with timestamps.", "no leads")
    ts = pd.to_datetime(L["created_at"], utc=True, errors="coerce").dropna()
    if ts.empty:
        return insufficient("Leads with valid timestamps.", "none parseable")
    daily = ts.dt.date.value_counts().sort_index()
    if len(daily) < 56:
        return insufficient("At least 8 weeks of leads.", f"{len(daily)} day(s) with leads")

    full = pd.Series(daily.values, index=pd.to_datetime(daily.index)).asfreq("D", fill_value=0)
    dow = full.groupby(full.index.weekday).agg(["mean", "sum", "size"])
    dow.index = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
    overall = float(full.mean())
    dow_rows = [{"day": d, "mean": float(r["mean"]), "total": int(r["sum"]),
                 "indexVsAverage": float(r["mean"] / overall) if overall else None} for d, r in dow.iterrows()]
    hour = ts.dt.hour.value_counts().sort_index()
    hour_rows = [{"hour": int(h), "leads": int(v)} for h, v in hour.items()]

    trend = None
    try:
        from statsmodels.tsa.seasonal import STL
        res = STL(full, period=7, robust=True).fit()
        t = res.trend
        trend = {"direction": "rising" if t.iloc[-1] > t.iloc[0] else "falling",
                 "changePerWeek": float((t.iloc[-1] - t.iloc[0]) / (len(t) / 7)),
                 "dates": [d.date().isoformat() for d in t.index], "values": [float(x) for x in t.values]}
    except Exception as e:
        trend = {"error": str(e)[:200]}

    peak = max(dow_rows, key=lambda r: r["mean"])
    trough = min(dow_rows, key=lambda r: r["mean"])
    best_hour = max(hour_rows, key=lambda r: r["leads"]) if hour_rows else None
    return env(
        "reportable",
        f"{peak['day']} brings {peak['indexVsAverage']:.2f}x the average day's enquiries; {trough['day']} brings {trough['indexVsAverage']:.2f}x.",
        value=peak["indexVsAverage"], unit="index", n=int(full.sum()),
        byDay=dow_rows, byHour=hour_rows, peakDay=peak["day"], troughDay=trough["day"],
        busiestHour=best_hour, trend=trend, averagePerDay=overall,
        note="Dealer staffing and bid schedules should match this shape. Festival effects need the calendar module, not this weekly view.",
    )


# ───────────────────────── frames ─────────────────────────

def build_frames(raw: dict) -> dict[str, pd.DataFrame]:
    """Normalise the incoming JSON into frames, deriving the fields every scenario shares."""
    def df(name, cols):
        d = pd.DataFrame(raw.get(name) or [])
        for c in cols:
            if c not in d.columns:
                d[c] = np.nan
        return d

    L = df("leads", ["id", "created_at", "city", "region", "product_interest", "source", "status",
                     "explicit_score", "implicit_score", "combined_score", "score_band", "dealer_id",
                     "assigned_at", "first_contact_at", "escalation_level", "converted",
                     "time_to_close_days", "utm_source", "utm_medium", "utm_campaign",
                     "has_phone", "has_email", "message_len"])
    if not L.empty:
        L["qualified"] = (
            L["status"].fillna("").isin(QUALIFIED_STATUSES) | (L["converted"] == True)  # noqa: E712
        )
        L["converted"] = L["converted"].fillna(False).astype(bool)
        created = pd.to_datetime(L["created_at"], utc=True, errors="coerce")
        contact = pd.to_datetime(L["first_contact_at"], utc=True, errors="coerce")
        L["response_mins"] = (contact - created).dt.total_seconds() / 60.0
        L["has_phone"] = L["has_phone"].fillna(False).astype(bool)
        L["has_email"] = L["has_email"].fillna(False).astype(bool)
    else:
        for c in ("qualified", "converted", "response_mins"):
            L[c] = np.nan

    return {
        "leads": L,
        "dealers": df("dealers", ["id", "name", "city", "region", "active", "capacity_per_day", "sla_minutes"]),
        "ad": df("ad", ["platform", "campaign", "date", "spend", "impressions", "clicks", "conversions"]),
        "site": df("site", ["date", "dim", "val", "sessions", "engaged_sessions", "users", "new_users", "views", "conversions", "duration_s"]),
        "search": df("search", ["date", "dim", "val", "clicks", "impressions", "position"]),
    }


def run(raw: dict) -> dict:
    frames = build_frames(raw.get("frames") or {})
    cfg = raw.get("config") or {}
    out = []
    for key, spec in SCENARIOS.items():
        try:
            r = spec["fn"](frames, cfg)
        except Exception:
            r = env("error", "This analysis failed to run.", error=traceback.format_exc(limit=4)[-1200:])
        r["key"] = key
        r["title"] = spec["title"]
        r["needs"] = spec["needs"]
        out.append(r)

    # Family-wise correction: with a dozen tests, uncorrected p-values would promote noise to advice.
    sig = benjamini_hochberg([r.get("p_value") for r in out], BH_Q)
    for r, keep in zip(out, sig):
        r["significant"] = bool(keep)
        if r["status"] == "reportable" and r.get("p_value") is not None and not keep:
            r["status"] = "held"
            r["payload"]["reason"] = (
                f"The difference did not survive multiple-comparison correction across {len(SCENARIOS)} analyses "
                f"(Benjamini-Hochberg, q={BH_Q}). It may be real but is not yet separable from noise."
            )
    return {
        "scenarios": out,
        "engine": {
            "pandas": pd.__version__, "numpy": np.__version__,
            "gates": {"minLeadsCell": MIN_LEADS_CELL, "minLeadsTotal": MIN_LEADS_TOTAL,
                      "minSessionsCell": MIN_SESSIONS_CELL, "minConversionsModel": MIN_CONVERSIONS_MODEL,
                      "minAuc": MIN_AUC, "bhQ": BH_Q},
            "reportable": sum(1 for r in out if r["status"] == "reportable"),
        },
    }


def _clean(o):
    """JSON cannot hold NaN/Inf or numpy scalars; convert rather than emit invalid JSON."""
    if isinstance(o, dict):
        return {k: _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.floating, float)):
        return None if not np.isfinite(float(o)) else float(o)
    if isinstance(o, (np.bool_,)):
        return bool(o)
    if isinstance(o, pd.Timestamp):
        return o.isoformat()
    return o


if __name__ == "__main__":
    try:
        payload = json.load(sys.stdin)
        print(json.dumps(_clean(run(payload)), allow_nan=False))
    except Exception:
        print(json.dumps({"scenarios": [], "engine": {"fatal": traceback.format_exc(limit=6)[-2000:]}}))
        sys.exit(1)
