"""The funnel: impressions → link clicks → landing-page sessions → engaged sessions → evaluation → key events → qualified
leads / orders. Every stage-to-stage rate is set beside the brand's own history and the category benchmark. A stage whose
source is missing is named and left empty — it is never filled, and the next rate is taken from the last stage that exists."""
from pam.audience._stats import ratio_delta_ci

STAGES = ["impressions", "link_clicks", "sessions", "engaged_sessions", "evaluation", "key_events", "qualified"]


def labels_for(objective_type):
    last = "Orders" if objective_type == "sales" else "Qualified leads"
    key = "Key events (add to cart, checkout)" if objective_type == "sales" else "Key events (leads)"
    return {"impressions": "Impressions", "link_clicks": "Link clicks", "sessions": "Landing-page sessions", "engaged_sessions": "Engaged sessions",
            "evaluation": "Evaluation sessions", "key_events": key, "qualified": last}


def _rate(a, b):
    if a is None or b is None or b == 0:
        return None
    return float(a) / float(b)


def build_funnel(win, hist, labels, missing=None, category=None, ci=True, seed=7):
    """win / hist: DataFrames with one row per DAY and a column per stage (hist may be None or empty).
    missing: {stage: reason} for stages with no source. category: {stage: {"median": rate, "brands": n}}.
    Returns {stages[], worst_stage, worst_basis, leak_index, transitions}."""
    missing = dict(missing or {})
    category = category or {}
    has_hist = hist is not None and len(hist) > 0

    def total(frame, st):
        if frame is None or len(frame) == 0 or st in missing or st not in frame:
            return None
        return float(frame[st].fillna(0).sum())

    out, prev = [], None
    for st in STAGES:
        v = total(win, st)
        row = {"stage": st, "label": labels.get(st, st), "value": v, "history_value": total(hist, st) if has_hist else None, "from": prev, "rate_from_prev": None, "benchmark_own": None,
               "benchmark_category": None, "category_brands": None, "gap_pts": None, "ci_low": None, "ci_high": None, "significant": None,
               "missing": missing.get(st)}
        if v is not None and prev is not None:
            pv = total(win, prev)
            row["rate_from_prev"] = _rate(v, pv)
            if has_hist:
                row["benchmark_own"] = _rate(total(hist, st), total(hist, prev))
            cat = category.get(st)
            if cat and cat.get("median") is not None:
                row["benchmark_category"] = float(cat["median"])
                row["category_brands"] = cat.get("brands")
            if row["rate_from_prev"] is not None and row["benchmark_own"] is not None:
                row["gap_pts"] = (row["rate_from_prev"] - row["benchmark_own"]) * 100.0
                if ci:
                    lo, hi = ratio_delta_ci(win[st].fillna(0), win[prev].fillna(0), hist[st].fillna(0), hist[prev].fillna(0), seed=seed)
                    if lo is not None:
                        row["ci_low"], row["ci_high"] = lo * 100.0, hi * 100.0
                        row["significant"] = bool(lo > 0 or hi < 0)
        if v is not None:
            prev = st
        out.append(row)

    # The worst stage: the transition that fell furthest below the brand's own history, relative to that history.
    short = [(1.0 - r["rate_from_prev"] / r["benchmark_own"], r) for r in out
             if r["rate_from_prev"] is not None and r["benchmark_own"] not in (None, 0)]
    worst, basis, leak = None, None, None
    if short:
        keep = 1.0
        for sf, _r in short:
            keep *= min(1.0, 1.0 - sf)
        leak = 100.0 * (1.0 - keep)
        sf, r = max(short, key=lambda x: x[0])
        if sf > 0:
            worst, basis = r["stage"], "furthest below the brand's own history"
        else:
            basis = "no stage is below the brand's own history"
    else:
        post = [r for r in out if r["rate_from_prev"] is not None and r["stage"] not in ("impressions", "link_clicks")]
        if post:
            worst = min(post, key=lambda r: r["rate_from_prev"])["stage"]
            basis = "lowest post-click rate — no history to compare with"
    return {"stages": out, "worst_stage": worst, "worst_basis": basis, "leak_index": leak}
