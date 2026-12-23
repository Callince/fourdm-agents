"""The measurement index catalogue as pure functions (SPEC "Measurement index catalogue").

Every function takes plain numbers / sequences and returns a dict with at least `value` (None when it cannot be
computed) and, when it is None, `reason`. No I/O, no globals, no randomness without a seed — each is unit-tested with
hand-checkable inputs in tests/test_b_indices.py. Percentages are returned as percent numbers (25.0 = 25%).

Scores (0-100, higher is better) come from the score_* functions below; the scale each one uses is written in its
docstring so a reader can check a score by hand. A status is derived from the score alone: good >= 67, watch >= 40,
poor < 40.
"""
import math
import re

from pam import stats


def _f(v):
    try:
        v = float(v)
        return v if math.isfinite(v) else None
    except (TypeError, ValueError):
        return None


def div(a, b):
    a, b = _f(a), _f(b)
    return a / b if a is not None and b not in (None, 0) else None


def clip(v, lo=0.0, hi=100.0):
    return None if v is None else max(lo, min(hi, v))


def status_of(score):
    if score is None:
        return "na"
    return "good" if score >= 67 else ("watch" if score >= 40 else "poor")


def rates(spend, impressions, clicks, results):
    """The four media rates from totals. A ratio with a zero denominator is None."""
    cpm = div(spend, impressions)
    return {"cpm": cpm * 1000 if cpm is not None else None, "cpc": div(spend, clicks), "ctr": div(clicks, impressions), "cvr": div(results, clicks), "cpa": div(spend, results)}


# ───────────── Media Efficiency Index ─────────────
MEI_WEIGHTS = {"cpm": 0.25, "cpc": 0.25, "cpa": 0.5}


def mei(actual, bench, weights=None):
    """Weighted geometric mean of benchmark / actual for CPM, CPC and CPA (CPL). 1.0 = bought at the benchmark price;
    above 1 = cheaper than the benchmark. Components missing on either side are left out and the weights re-normalised."""
    w = weights or MEI_WEIGHTS
    parts, tot, acc = {}, 0.0, 0.0
    for k, wk in w.items():
        a, b = _f((actual or {}).get(k)), _f((bench or {}).get(k))
        if a is None or b is None or a <= 0 or b <= 0:
            continue
        parts[k] = {"actual": a, "benchmark": b, "ratio": b / a}
        tot += wk
        acc += wk * math.log(b / a)
    if not parts:
        return {"value": None, "reason": "no benchmark for CPM, CPC or CPA", "components": {}}
    return {"value": math.exp(acc / tot), "components": parts}


def score_mei(v):
    """50 at parity; 100 when media cost half the benchmark (MEI 2.0); 0 when it cost double (MEI 0.5). Log scale."""
    return None if v is None or v <= 0 else clip(50 + 50 * max(-1.0, min(1.0, math.log(v, 2))))


# ───────────── CPA decomposition ─────────────
def cpa_decomposition(a, b):
    """Log split of the change in cost per result from period a to period b. Each period is
    {spend, impressions, clicks, results}. CPA = CPM/1000 / (CTR x CVR), so
        ln(CPA_b / CPA_a) = dln(CPM) - dln(CTR) - dln(CVR).
    The three log effects are exact and additive; `*_pts` shares the total % change between them in proportion to
    their log effects (they sum to total_pct). When either period has no results the split is done on cost per click
    (CPM and CTR effects only) and `metric` says so."""
    ra, rb = rates(a["spend"], a["impressions"], a["clicks"], a.get("results")), rates(b["spend"], b["impressions"], b["clicks"], b.get("results"))
    metric = "cpa" if ra["cpa"] and rb["cpa"] and ra["cvr"] and rb["cvr"] else "cpc"
    need = ("cpm", "ctr") + (("cvr",) if metric == "cpa" else ())
    if any(not ra[k] or not rb[k] for k in need) or not ra[metric] or not rb[metric]:
        return {"value": None, "reason": "one of the two periods has no impressions or clicks", "metric": metric}
    cpm_log = math.log(rb["cpm"] / ra["cpm"])
    ctr_log = -math.log(rb["ctr"] / ra["ctr"])
    cvr_log = -math.log(rb["cvr"] / ra["cvr"]) if metric == "cpa" else 0.0
    total_log = cpm_log + ctr_log + cvr_log
    total_pct = (math.exp(total_log) - 1) * 100
    share = (lambda x: total_pct * x / total_log) if abs(total_log) > 1e-12 else (lambda x: x * 100)
    return {"value": total_pct, "metric": metric, "total_pct": total_pct, "cpm_pts": share(cpm_log), "ctr_pts": share(ctr_log), "cvr_pts": share(cvr_log) if metric == "cpa" else None,
            "cpm_log": cpm_log, "ctr_log": ctr_log, "cvr_log": cvr_log if metric == "cpa" else None, "a": ra, "b": rb}


def lever_saving(decomp, spend_b):
    """The lever (cpm | ctr | cvr) that raised cost per result the most, and what the period-b spend would have been
    for the SAME results had that one lever stayed at its period-a level: saving = spend_b x (1 - exp(-effect))."""
    if not decomp or decomp.get("value") is None:
        return {"lever": None, "saving": None}
    effects = {k: decomp.get(k + "_log") for k in ("cpm", "ctr", "cvr") if decomp.get(k + "_log") is not None}
    lever = max(effects, key=lambda k: effects[k]) if effects else None
    if lever is None or effects[lever] <= 0:
        return {"lever": None, "saving": None}
    return {"lever": lever, "saving": spend_b * (1 - math.exp(-effects[lever])), "effect_log": effects[lever]}


def score_cpa_change(total_pct, significant=None):
    """50 when cost per result did not move (or the move is not significant); 0 at +50% or worse; 100 at -50% or better."""
    if total_pct is None:
        return None
    return 50.0 if significant is False else clip(50 - total_pct)


# ───────────── Click-to-Session Integrity ─────────────
def csi(ga4_sessions, link_clicks):
    """GA4 paid sessions / platform link clicks, in percent."""
    v = div(ga4_sessions, link_clicks)
    return {"value": v * 100, "sessions": ga4_sessions, "clicks": link_clicks} if v is not None else {"value": None, "reason": "no platform clicks"}


def score_csi(v):
    """100 between 80% and 120%; falls in a straight line to 0 at 30%; above 120% it eases to 60 at 160% (more
    sessions than clicks points at tagging overlap, a smaller problem than lost clicks)."""
    if v is None:
        return None
    if v < 80:
        return clip((v - 30) / 50 * 100)
    if v <= 120:
        return 100.0
    return clip(100 - (v - 120) / 40 * 40, 60, 100)


# ───────────── Intent Depth Score ─────────────
IDS_COMPONENTS = ("engagement_rate", "engaged_seconds_per_session", "pages_per_session", "key_event_rate", "return_rate")


def ids_components(sessions, engaged_sessions, engagement_seconds, views, key_events, users=None, new_users=None):
    """The raw components of the Intent Depth Score from GA4 totals. Scroll depth is not in the canonical layer and
    is left out (the score says which components it used)."""
    return {"engagement_rate": div(engaged_sessions, sessions), "engaged_seconds_per_session": div(engagement_seconds, sessions), "pages_per_session": div(views, sessions),
            "key_event_rate": div(key_events, sessions), "return_rate": (1 - div(new_users, users)) if div(new_users, users) is not None else None}


def intent_depth(components, ref_mean, ref_std):
    """z-scored blend: each component is z-scored against the brand's own reference distribution (mean, std), the
    z-scores (capped at +-3) are averaged with equal weight, and the result is put on a 0-100 scale:
    50 + 15 x mean z (so 50 = the brand's typical paid traffic, 65 = one standard deviation better)."""
    zs = {}
    for k in IDS_COMPONENTS:
        v, m, s = _f((components or {}).get(k)), _f((ref_mean or {}).get(k)), _f((ref_std or {}).get(k))
        if v is None or m is None or not s:
            continue
        zs[k] = max(-3.0, min(3.0, (v - m) / s))
    if len(zs) < 2:
        return {"value": None, "reason": "fewer than two engagement components could be scored", "z": zs}
    return {"value": clip(50 + 15 * sum(zs.values()) / len(zs)), "z": zs, "used": sorted(zs)}


def score_ids(v):
    """The Intent Depth Score doubled around its centre: 50 (the brand's typical paid traffic) stays 50, 60 (two
    thirds of a standard deviation better) → 70, 40 → 30."""
    return None if v is None else clip(2 * v - 50)


# ───────────── Funnel Leakage ─────────────
def funnel_leakage(stages, bench_rates, min_base=50):
    """Largest stage-to-stage shortfall against the benchmark. `stages` = [(name, count), …] in funnel order;
    `bench_rates` = {"from>to": rate}. For each step rate = next / this; shortfall % = (bench - rate) / bench x 100
    (0 when at or above the benchmark). value = the largest shortfall; `worst_stage` names it. A step whose base is
    under `min_base` or has no benchmark is skipped."""
    steps = []
    for (n0, v0), (n1, v1) in zip(stages[:-1], stages[1:]):
        key = "%s>%s" % (n0, n1)
        rate, bench = div(v1, v0), _f((bench_rates or {}).get(key))
        if rate is None or (_f(v0) or 0) < min_base:
            continue
        steps.append({"step": key, "from": n0, "to": n1, "rate": rate, "benchmark": bench,
                      "shortfall_pct": (max(0.0, (bench - rate) / bench * 100) if bench else None)})
    scored = [s for s in steps if s["shortfall_pct"] is not None]
    if not scored:
        return {"value": None, "reason": "no funnel step has both enough volume and a benchmark rate", "steps": steps}
    worst = max(scored, key=lambda s: s["shortfall_pct"])
    return {"value": worst["shortfall_pct"], "worst_stage": worst["step"] if worst["shortfall_pct"] > 0 else None, "steps": steps}


def score_funnel(v):
    """100 with no shortfall; 0 when the worst step converts at half its benchmark rate or less."""
    return None if v is None else clip(100 - 2 * v)


# ───────────── Creative Fatigue ─────────────
def creative_fatigue(exposure, ctr, weights=None, min_days=7):
    """Piecewise (two-segment) regression of daily CTR on cumulative exposure (cumulative frequency where reach is
    known, else cumulative impressions). value = the fitted CTR decline from the creative's peak fitted CTR to its
    last day, in percent of the peak (0 when CTR did not decline). Needs `min_days` days of delivery."""
    n = sum(1 for e, c in zip(exposure, ctr) if _f(e) is not None and _f(c) is not None)
    if n < min_days:
        return {"value": None, "reason": "below minimum data: %d day(s) of delivery, %d needed" % (n, min_days), "days": n}
    fit = stats.piecewise_break(exposure, ctr, w=weights, min_seg=3, max_candidates=30)
    if fit["slope_before"] is None:
        return {"value": None, "reason": "CTR could not be fitted against exposure", "days": n}
    xs = [float(e) for e, c in zip(exposure, ctr) if _f(e) is not None and _f(c) is not None]
    x0, x1, bx = min(xs), max(xs), fit["break_x"]

    def at(x):
        return fit["intercept"] + fit["slope_before"] * x + ((fit["slope_after"] - fit["slope_before"]) * max(0.0, x - bx) if bx is not None else 0.0)

    pts = [at(x0), at(x1)] + ([at(bx)] if bx is not None else [])
    peak, end = max(pts), at(x1)
    decay = max(0.0, (peak - end) / peak * 100) if peak > 0 else 0.0
    decay = min(decay, 100.0)
    return {"value": decay, "break_x": bx, "slope_before": fit["slope_before"], "slope_after": fit["slope_after"], "r2": fit["r2"], "days": n,
            "ctr_peak": peak, "ctr_end": max(end, 0.0), "fatigued": bool(decay >= 20 and (fit["slope_after"] or 0) < 0)}


def score_fatigue(v):
    """100 with no CTR decay; 0 when CTR has fallen to half its peak or lower."""
    return None if v is None else clip(100 - 2 * v)


# ───────────── Frequency Saturation Point ─────────────
def frequency_saturation(spend, reach, frequency, cumulative=False, floor=0.5, min_periods=4):
    """The frequency at which marginal reach per unit of spend falls below `floor` (50%) of its starting level.
    Periods are in time order. With weekly rows the rate is that week's reach / spend; with cumulative rows it is
    d(reach) / d(spend). The start is the median rate of the first two periods; saturation is the first later period
    whose rate is under floor x start AND stays under it in the next period (or is the last period). The spend
    "after saturation" is the spend of that and every later period whose rate is under the floor.
    → value = the frequency in that period (None with reached=False when the flight never saturated)."""
    rows = [(s, r, f) for s, r, f in zip(spend, reach, frequency) if _f(s) is not None and _f(r) is not None and _f(f) is not None]
    if cumulative and rows:
        rows = [rows[0]] + [(s1 - s0, r1 - r0, f1) for (s0, r0, _), (s1, r1, f1) in zip(rows[:-1], rows[1:])]
    rows = [(float(s), float(r), float(f)) for s, r, f in rows if s > 0 and r >= 0]
    if len(rows) < min_periods:
        return {"value": None, "reason": "below minimum data: %d reach period(s), %d needed" % (len(rows), min_periods), "periods": len(rows)}
    rate = [r / s for s, r, _ in rows]
    start = sorted(rate[:2])[0] / 2 + sorted(rate[:2])[1] / 2
    if start <= 0:
        return {"value": None, "reason": "no reach in the first periods", "periods": len(rows)}
    total = sum(s for s, _, _ in rows)
    for i in range(2, len(rows)):
        if rate[i] < floor * start and (i == len(rows) - 1 or rate[i + 1] < floor * start):
            # spend "after saturation" = the spend of every later period that is itself under the floor (a fresh
            # flight that starts again above it is not counted)
            after = sum(rows[j][0] for j in range(i, len(rows)) if rate[j] < floor * start)
            return {"value": rows[i][2], "reached": True, "period_index": i, "start_rate": start, "rate_at": rate[i], "spend_after": after, "spend_after_share": after / total,
                    "max_frequency": max(f for _, _, f in rows), "periods": len(rows)}
    return {"value": None, "reached": False, "computed": True, "start_rate": start, "spend_after": 0.0, "spend_after_share": 0.0, "max_frequency": max(f for _, _, f in rows), "periods": len(rows)}


def score_freq_sat(result):
    """100 when the flight never saturated; otherwise 100 minus twice the share of spend delivered after the
    saturation point (half the spend after saturation → 0)."""
    if not result or (result.get("value") is None and not result.get("computed")):
        return None
    return clip(100 - 200 * (result.get("spend_after_share") or 0.0))


# ───────────── Learning Health ─────────────
def best_rolling_sum(daily, window=7):
    """Largest sum over any `window` consecutive days of a daily series."""
    import numpy as np
    a = np.nan_to_num(np.asarray(daily, dtype=float))
    if not len(a):
        return 0.0
    c = np.concatenate([[0.0], np.cumsum(a)])
    w = min(window, len(a))
    return float(np.max(c[w:] - c[:-w]))


def learning_health(adsets, threshold=50):
    """Share of spend (percent) in ad sets that exited the learning phase: those whose best 7-day stretch reached
    `threshold` optimisation events. `adsets` = [{spend, best_7d}]."""
    tot = sum(max(0.0, _f(a.get("spend")) or 0.0) for a in adsets)
    if not adsets or tot <= 0:
        return {"value": None, "reason": "no conversion-objective ad sets with spend"}
    out = [a for a in adsets if (_f(a.get("best_7d")) or 0.0) >= threshold]
    return {"value": sum(_f(a.get("spend")) or 0.0 for a in out) / tot * 100, "exited": len(out), "adsets": len(adsets), "threshold": threshold}


def score_pct(v):
    """The percentage itself (already 0-100, higher is better)."""
    return clip(v)


# ───────────── Fragmentation ─────────────
def fragmentation(active_per_week, weekly_spend, unit=100000.0):
    """Active ad sets per `unit` of weekly spend (₹1 lakh by default): mean active ad sets in a week / (mean weekly
    spend / unit)."""
    a = [x for x in (_f(v) for v in active_per_week) if x is not None]
    s = [x for x in (_f(v) for v in weekly_spend) if x is not None]
    if not a or not s or sum(s) <= 0:
        return {"value": None, "reason": "no weekly spend"}
    mean_a, mean_s = sum(a) / len(a), sum(s) / len(s)
    return {"value": mean_a / (mean_s / unit), "active_adsets": mean_a, "weekly_spend": mean_s, "unit": unit}


def score_fragmentation(v, good=2.0, poor=10.0):
    """100 at `good` (2) active ad sets per ₹1 lakh a week or fewer; 0 at `poor` (10) or more; straight line between."""
    return None if v is None else clip(100 - (v - good) / (poor - good) * 100)


def score_fragmentation_relative(v, bench):
    """Against a benchmark (the brand's own history, else the category): 50 at the benchmark, 100 when half as
    split, 0 when twice as split. Log scale."""
    if v is None or not bench or v <= 0 or bench <= 0:
        return None
    return clip(50 + 50 * max(-1.0, min(1.0, math.log(bench / v, 2))))


# ───────────── Search Waste ─────────────
STOP = {"a", "an", "the", "for", "in", "on", "of", "under", "above", "below", "between", "to", "and", "or", "near", "me", "is", "are", "with", "at", "by", "from", "how", "what", "which", "best", "top", "vs", "my"}
NEGATIVE_INTENT = {"free", "job", "jobs", "salary", "career", "careers", "internship", "toy", "toys", "kids", "game", "games", "wallpaper", "images", "image", "photo", "photos",
                   "drawing", "cartoon", "pdf", "meaning", "wikipedia", "wiki", "diy", "download", "apk", "repair", "used", "secondhand", "olx", "rental", "rent", "hire"}


def _stem(t):
    return t[:-1] if len(t) > 3 and t.endswith("s") and not t.endswith("ss") else t


def term_tokens(text):
    """Content words of a query: lower-case, plural folded, stop words and bare numbers dropped."""
    return [_stem(t) for t in re.split(r"[^a-z0-9]+", str(text or "").lower()) if t and t not in STOP and not t.isdigit()]


ON_PLATFORM_TYPES = ("lead_form", "video", "call", "calls", "messages")
ON_PLATFORM_OBJECTIVES = ("engagement", "video_views", "reach", "awareness", "calls", "messages")
ON_PLATFORM_WHY = "not applicable: this campaign collects its results on the platform itself (a lead form, calls, video views, reach or engagement), so it is not expected to send visits to the website"


def on_platform(campaign_type, objective):
    """True when a campaign's job is done ON the ad platform — an instant lead form, a call, a video view, reach,
    post engagement — so few or none of its clicks are meant to become website sessions. For these campaigns the
    website-traffic indices (Click-to-Session Integrity, Intent Depth, Funnel Leakage) are not a measure of quality,
    and a missing GA4 tie is not a tagging fault."""
    t, o = str(campaign_type or "").strip().lower(), str(objective or "").strip().lower()
    return t in ON_PLATFORM_TYPES or o in ON_PLATFORM_OBJECTIVES


def term_relevance(term, vocab):
    """Share of a search term's content words that appear in the campaign's vocabulary (its keywords, the brand terms
    and the category words). 0 when a word of plainly different intent (jobs, toys, free downloads, repairs, second
    hand …) is present and that word is not itself in the vocabulary. 1.0 for an empty term."""
    toks = term_tokens(term)
    if not toks:
        return 1.0
    v = set(vocab)
    if any(t in NEGATIVE_INTENT or _stem(t) in NEGATIVE_INTENT for t in toks if t not in v):
        return 0.0
    return sum(1 for t in toks if t in v) / float(len(toks))


def search_waste(terms, vocab, min_relevance=0.75):
    """Spend on search terms with ZERO conversions AND low relevance / total search-term spend, in percent.
    `terms` = [{term, spend, conversions}]. Low relevance = term_relevance below `min_relevance`: more than a quarter
    of the term's content words are foreign to the campaign's keywords, the brand terms and the category words, or
    the term carries a plainly different intent. Both conditions must hold — a relevant term that has not converted
    yet is not waste, and neither is an odd term that converts."""
    tot = sum(_f(t.get("spend")) or 0.0 for t in terms)
    if not terms or tot <= 0:
        return {"value": None, "reason": "no search-term spend"}
    v = set(vocab)
    waste = [t for t in terms if (_f(t.get("conversions")) or 0.0) <= 0 and (_f(t.get("spend")) or 0.0) > 0 and term_relevance(t.get("term"), v) < min_relevance]
    w = sum(_f(t["spend"]) for t in waste)
    top = sorted(waste, key=lambda t: -(_f(t["spend"]) or 0))[:10]
    return {"value": w / tot * 100, "waste_spend": w, "term_spend": tot, "waste_terms": len(waste), "terms": len(terms), "top_terms": [{"term": t.get("term"), "spend": _f(t["spend"])} for t in top]}


def score_search_waste(v):
    """100 with no waste; loses 3 points per percentage point (a third of spend wasted → 0)."""
    return None if v is None else clip(100 - 3 * v)


# ───────────── Impression Share Loss ─────────────
def impression_share_loss(rows):
    """Search impression share lost to budget and to rank, weighted by eligible impressions (impressions / share).
    `rows` = [{impressions, impression_share, lost_budget, lost_rank}] as fractions 0-1; rows whose share the
    platform withheld (None) are left out. value = total share lost, in percent."""
    elig = lb = lr = got = 0.0
    used = 0
    for r in rows:
        imp, sh = _f(r.get("impressions")), _f(r.get("impression_share"))
        if imp is None or not sh or sh <= 0:
            continue
        e = imp / sh
        elig += e
        got += imp
        lb += e * (_f(r.get("lost_budget")) or 0.0)
        lr += e * (_f(r.get("lost_rank")) or 0.0)
        used += 1
    if elig <= 0:
        return {"value": None, "reason": "no impression-share rows with a reported share"}
    b, k = lb / elig * 100, lr / elig * 100
    return {"value": b + k, "lost_budget": b, "lost_rank": k, "impression_share": got / elig * 100, "dominant": "budget" if b > k else "rank", "rows": used, "withheld": len(rows) - used}


def score_is_loss(v):
    """100 minus the share lost (percent)."""
    return None if v is None else clip(100 - v)


# ───────────── Quality Score Mix ─────────────
def quality_score_mix(keywords):
    """Spend-weighted Quality Score and its distribution. `keywords` = [{quality_score, spend}]; keywords without a
    score are left out. Bands: low 1-4, mid 5-6, high 7-10 (shares of scored spend, percent)."""
    rows = [(float(k["quality_score"]), max(0.0, _f(k.get("spend")) or 0.0)) for k in keywords if _f(k.get("quality_score")) is not None]
    tot = sum(s for _, s in rows)
    if not rows or tot <= 0:
        return {"value": None, "reason": "no keywords with a Quality Score and spend"}
    band = lambda lo, hi: sum(s for q, s in rows if lo <= q <= hi) / tot * 100
    return {"value": sum(q * s for q, s in rows) / tot, "low_share": band(1, 4), "mid_share": band(5, 6), "high_share": band(7, 10), "keywords": len(rows)}


def score_qs(v):
    """Quality Score 1 → 0, 10 → 100."""
    return None if v is None else clip((v - 1) / 9 * 100)


# ───────────── Budget Pacing ─────────────
def budget_pacing(actual, planned):
    """Actual / planned spend, in percent (100 = on plan), over the periods both have. `actual`, `planned` =
    {period: amount}. Also the mean absolute deviation of the per-period pacing from 100."""
    keys = sorted(k for k in planned if (_f(planned[k]) or 0) > 0)
    if not keys:
        return {"value": None, "reason": "no planned spend in the brief"}
    by = [{"period": k, "actual": _f(actual.get(k)) or 0.0, "planned": float(planned[k]), "pct": (_f(actual.get(k)) or 0.0) / float(planned[k]) * 100} for k in keys]
    tot_p = sum(b["planned"] for b in by)
    return {"value": sum(b["actual"] for b in by) / tot_p * 100, "by_period": by, "mean_abs_dev": sum(abs(b["pct"] - 100) for b in by) / len(by)}


def score_pacing(v):
    """100 on plan; loses 2 points per percentage point off plan in either direction (50% off → 0)."""
    return None if v is None else clip(100 - 2 * abs(v - 100))


# ───────────── Spend Concentration ─────────────
def hhi(spends):
    """Herfindahl index of spend shares (0-1). 1/n when spend is spread evenly over n campaigns; 1 with a single one."""
    s = [x for x in (_f(v) for v in spends) if x and x > 0]
    tot = sum(s)
    if not s:
        return {"value": None, "reason": "no spend"}
    h = sum((x / tot) ** 2 for x in s)
    return {"value": h, "top_share": max(s) / tot * 100, "effective_n": 1 / h, "n": len(s)}


def score_hhi(v):
    """100 at 0.15 or below (unconcentrated); 0 at 0.50 or above; straight line between."""
    return None if v is None else clip(100 - (v - 0.15) / 0.35 * 100)


# ───────────── Brand Search Lift ─────────────
def brand_search_lift(brand, control, flight, min_pre=8, n=2000, seed=stats.DEFAULT_SEED):
    """Difference-in-differences on weekly series: lift = (brand_flight / brand_pre) / (control_flight / control_pre) - 1,
    in percent, with a percentile-bootstrap interval from resampling weeks within the pre and the flight periods.
    `flight` marks the weeks an awareness flight ran; the other weeks are the pre-period. This is NOT a Bayesian
    structural time-series model — it is named "difference-in-differences with a bootstrap interval" wherever it is
    shown. Needs `min_pre` pre-period weeks and at least 2 flight weeks."""
    import numpy as np
    b, c, f = np.asarray(brand, dtype=float), np.asarray(control, dtype=float), np.asarray(flight, dtype=bool)
    ok = np.isfinite(b) & np.isfinite(c)
    b, c, f = b[ok], c[ok], f[ok]
    pre, post = np.where(~f)[0], np.where(f)[0]
    method = "difference-in-differences (brand vs non-brand queries), bootstrap interval over weeks"
    if len(post) < 2:
        return {"value": None, "reason": "no awareness flight of 2 weeks or more inside the Search Console history", "method": method, "pre_weeks": int(len(pre)), "flight_weeks": int(len(post))}
    if len(pre) < min_pre:
        return {"value": None, "reason": "below minimum data: %d pre-period week(s), %d needed" % (len(pre), min_pre), "method": method, "pre_weeks": int(len(pre)), "flight_weeks": int(len(post))}

    def did(bp, cp, bf, cf):
        with np.errstate(divide="ignore", invalid="ignore"):
            return (bf / bp) / (cf / cp) - 1

    point = did(b[pre].mean(), c[pre].mean(), b[post].mean(), c[post].mean())
    if not np.isfinite(point):
        return {"value": None, "reason": "the brand or the control series is zero in one of the periods", "method": method, "pre_weeks": int(len(pre)), "flight_weeks": int(len(post))}
    rng = np.random.default_rng(seed)
    ip, iq = rng.integers(0, len(pre), (n, len(pre))), rng.integers(0, len(post), (n, len(post)))
    reps = did(b[pre][ip].mean(1), c[pre][ip].mean(1), b[post][iq].mean(1), c[post][iq].mean(1))
    reps = reps[np.isfinite(reps)]
    lo, hi = (float(x) * 100 for x in np.quantile(reps, [0.025, 0.975])) if len(reps) >= 20 else (None, None)
    return {"value": float(point) * 100, "ci_low": lo, "ci_high": hi, "significant": (None if lo is None else bool(lo > 0 or hi < 0)), "method": method,
            "pre_weeks": int(len(pre)), "flight_weeks": int(len(post)), "brand_pre": float(b[pre].mean()), "brand_flight": float(b[post].mean()),
            "control_pre": float(c[pre].mean()), "control_flight": float(c[post].mean())}


def score_brand_lift(v, significant):
    """50 when the lift is not significant; otherwise 50 + 2 points per percentage point of lift (25% → 100)."""
    if v is None:
        return None
    return 50.0 if not significant else clip(50 + 2 * v)


# ───────────── Lead Quality ─────────────
def lead_quality(qualified, total, min_leads=20):
    """Qualified / total leads with a known outcome, in percent, with a Wilson score interval."""
    q, t = _f(qualified), _f(total)
    if not t or t < min_leads:
        return {"value": None, "reason": "below minimum data: %d lead(s) with a known outcome, %d needed" % (int(t or 0), min_leads), "leads": int(t or 0)}
    lo, hi = stats.proportion_ci(q, t)
    return {"value": q / t * 100, "ci_low": lo * 100, "ci_high": hi * 100, "qualified": int(q), "leads": int(t), "interval": "Wilson score interval"}


def score_lqi(v, target):
    """75 when the qualified rate equals the target, scaling in proportion (0 at 0%, 100 at 133% of target)."""
    return None if v is None or not target else clip(75 * v / target)


# ───────────── Share of voice ─────────────
def share_of_voice(brand, competitors):
    """Brand / (brand + competitors), in percent. `competitors` = {name: amount}. Used for ad share of voice (active
    ads weighted by run days), search (CTR-weighted rank x volume) and social (engagements)."""
    b = _f(brand) or 0.0
    comp = {k: (_f(v) or 0.0) for k, v in (competitors or {}).items()}
    tot = b + sum(comp.values())
    if tot <= 0 or not comp:
        return {"value": None, "reason": "no competitor data to share against"}
    shares = [{"name": k, "share": v / tot * 100, "is_brand": False} for k, v in sorted(comp.items(), key=lambda kv: -kv[1])]
    return {"value": b / tot * 100, "players": len(comp) + 1, "fair_share": 100.0 / (len(comp) + 1), "shares": [{"name": "brand", "share": b / tot * 100, "is_brand": True}] + shares}


# Share of clicks by organic position — an ASSUMED planning curve (the same shape the industry CTR studies show);
# search share of voice built on it is labelled "modelled".
RANK_CTR = {1: 0.285, 2: 0.157, 3: 0.11, 4: 0.08, 5: 0.072, 6: 0.051, 7: 0.04, 8: 0.032, 9: 0.028, 10: 0.025}


def rank_ctr(pos):
    p = _f(pos)
    if p is None or p < 1:
        return 0.0
    return RANK_CTR[int(p)] if p <= 10 else max(0.001, 0.02 * math.exp(-(p - 10) / 9.0))


def search_visibility(rows):
    """CTR-weighted rank share by domain: sum over keywords of rank_ctr(position) x volume (volume 1 when unknown).
    `rows` = [{domain, position, volume}] → {domain: weight}."""
    out = {}
    for r in rows:
        out[r["domain"]] = out.get(r["domain"], 0.0) + rank_ctr(r.get("position")) * (_f(r.get("volume")) or 1.0)
    return out


def score_sov(v, fair_share):
    """50 at a fair share (100 / number of players); 100 at twice the fair share or more; 0 at none."""
    return None if v is None or not fair_share else clip(50 * v / fair_share)


# ───────────── Algorithm Alignment ─────────────
OPS = {">=": lambda a, b: a >= b, ">": lambda a, b: a > b, "<=": lambda a, b: a <= b, "<": lambda a, b: a < b, "==": lambda a, b: a == b, "=": lambda a, b: a == b,
       "gte": lambda a, b: a >= b, "gt": lambda a, b: a > b, "lte": lambda a, b: a <= b, "lt": lambda a, b: a < b, "eq": lambda a, b: a == b}


def evaluate_check(value, op, threshold):
    """One rule check → True / False, or None when it cannot be evaluated."""
    v, t, f = _f(value), _f(threshold), OPS.get(str(op or "").strip().lower())
    return None if v is None or t is None or f is None else bool(f(v, t))


def algo_alignment(rules):
    """Share of the platform rules the account follows, in percent. `rules` = [{rule_key, pass_share}] where
    pass_share is the spend-weighted share (0-1) of the rule's entities that pass, or None when the rule could not
    be evaluated on this account's data. value = the mean pass share of the evaluated rules; a rule counts as
    "followed" at a pass share of 0.6 or more."""
    ev = [r for r in rules if _f(r.get("pass_share")) is not None]
    if not ev:
        return {"value": None, "reason": "none of the platform rules could be evaluated on this account's data", "not_evaluated": [r.get("rule_key") for r in rules]}
    return {"value": sum(r["pass_share"] for r in ev) / len(ev) * 100, "evaluated": len(ev), "followed": sum(1 for r in ev if r["pass_share"] >= 0.6),
            "not_evaluated": [r.get("rule_key") for r in rules if _f(r.get("pass_share")) is None]}


# ───────────── Landing Page Health ─────────────
VITALS = {"lcp_ms": (2500.0, 4000.0), "inp_ms": (200.0, 500.0), "cls": (0.1, 0.25)}   # (good up to, poor from) — Core Web Vitals thresholds


def landing_page_health(lcp_ms=None, inp_ms=None, cls=None):
    """Core Web Vitals at the 75th percentile, mobile → a 0-100 score: each metric scores 100 at or under its
    "good" threshold (LCP 2.5 s, INP 200 ms, CLS 0.1), 0 at or over its "poor" threshold (4 s, 500 ms, 0.25), a
    straight line between; the page score is the mean of the metrics present."""
    parts = {}
    for k, v in (("lcp_ms", lcp_ms), ("inp_ms", inp_ms), ("cls", cls)):
        x = _f(v)
        if x is None:
            continue
        good, poor = VITALS[k]
        parts[k] = {"value": x, "score": clip(100 - (x - good) / (poor - good) * 100), "rating": "good" if x <= good else ("poor" if x >= poor else "needs improvement")}
    if not parts:
        return {"value": None, "reason": "no Core Web Vitals returned for the page"}
    return {"value": sum(p["score"] for p in parts.values()) / len(parts), "metrics": parts}


# ───────────── The headline score ─────────────
def audit_score(pillar_scores, weights):
    """Objective-weighted Performance Audit Score: sum of pillar score x weight over the pillars that have a score,
    with the weights of those pillars re-normalised to 1. `pillar_scores` = {pillar: score or None}."""
    have = {p: s for p, s in pillar_scores.items() if _f(s) is not None and (weights.get(p) or 0) > 0}
    tot = sum(weights[p] for p in have)
    if not have or tot <= 0:
        return {"value": None, "pillars": [], "dropped": sorted(pillar_scores)}
    return {"value": sum(have[p] * weights[p] for p in have) / tot,
            "pillars": [{"pillar": p, "score": have[p], "weight": weights[p] / tot} for p in have],
            "dropped": sorted(p for p in weights if p not in have)}
