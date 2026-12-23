"""A causal read where the minimum data exists (slice E, S9).

    causal_prepost {weeks: [{week, outcome, control}], event_week, post_weeks?}

Method actually used: a PRE/POST REGRESSION AGAINST A CONTROL SERIES. The outcome is regressed on the control over the
pre-period (ordinary least squares); that line, fed the control's post-period values, is the counterfactual — what the
outcome would have been without the campaign. The effect is actual minus counterfactual; the interval comes from a
bootstrap of the pre-period weeks. This is the simple, transparent stand-in for a Bayesian structural time series
(tfcausalimpact is not installed) and is named as such wherever it is printed.

Minimum data: 8 weeks before the event and a control that tracked the outcome before it (correlation of at least 0.5).
Below that nothing is estimated and the reason is returned.
"""
METHOD = "Pre/post regression against a control series (least-squares counterfactual, bootstrap interval)"
MIN_PRE = 8
MIN_CORR = 0.5


def prepost(outcome, control, event_index, post_weeks=8, n_boot=2000, seed=7):
    import numpy as np
    y = np.asarray(outcome, dtype=float)
    c = np.asarray(control, dtype=float)
    e = int(event_index)
    pre_y, pre_c = y[:e], c[:e]
    post_y, post_c = y[e:e + post_weeks], c[e:e + post_weeks]
    base = {"method": METHOD, "pre_weeks": int(len(pre_y)), "post_weeks": int(len(post_y)), "minimum_rule": "%d weeks before the event and a control series that tracked the outcome (correlation of %.1f or more)" % (MIN_PRE, MIN_CORR)}
    if len(pre_y) < MIN_PRE:
        return dict(base, status="below_minimum", note="Too few weeks of data before the event for the method.")
    if len(post_y) < 2:
        return dict(base, status="below_minimum", note="Fewer than two weeks after the event.")
    if pre_y.std() == 0 or pre_c.std() == 0:
        return dict(base, status="below_minimum", note="The outcome or the control did not move before the event, so no relationship can be fitted.")
    corr = float(np.corrcoef(pre_y, pre_c)[0, 1])
    base["control_corr"] = corr
    if corr < MIN_CORR:
        return dict(base, status="below_minimum", note="The control series did not track the outcome closely enough before the event, so it cannot stand in for 'no campaign'.")

    def fit(py, pc):
        b, a = np.polyfit(pc, py, 1)
        return a, b
    a, b = fit(pre_y, pre_c)
    exp_post = a + b * post_c
    if float(exp_post.sum()) <= 0:
        return dict(base, status="below_minimum", note="The counterfactual is not positive, so a relative effect cannot be stated.")
    effect = float(post_y.sum() / exp_post.sum() - 1.0)
    resid = pre_y - (a + b * pre_c)
    rng = np.random.default_rng(seed)
    n = len(pre_y)
    sims = []
    for _ in range(n_boot):
        idx = rng.integers(0, n, n)
        if np.std(pre_c[idx]) == 0:
            continue
        a2, b2 = fit(pre_y[idx], pre_c[idx])
        noise = rng.choice(resid, size=len(post_y), replace=True)
        cf = a2 + b2 * post_c + noise
        if cf.sum() > 0:
            sims.append(post_y.sum() / cf.sum() - 1.0)
    lo, hi = (float(np.percentile(sims, 2.5)), float(np.percentile(sims, 97.5))) if len(sims) > 100 else (None, None)
    sig = bool(lo is not None and (lo > 0 or hi < 0))
    return dict(base, status="ready", effect=effect, effect_abs=float(post_y.sum() - exp_post.sum()), ci_low=lo, ci_high=hi, significant=sig,
                actual_post=float(post_y.sum()), expected_post=float(exp_post.sum()),
                series=[{"i": int(i), "actual": float(y[i]), "expected": float(a + b * c[i]), "post": bool(i >= e)} for i in range(len(y[:e + post_weeks]))],
                note=("The lift is outside the range chance alone would produce." if sig else "Not significant: the interval includes zero, so the lift cannot be told apart from normal week-to-week movement."))


def find_flight(spend, min_pre=MIN_PRE):
    """Index of the first week of the largest flight that follows at least `min_pre` quiet weeks (spend under 10% of the flight's average), or None."""
    import numpy as np
    x = np.asarray(spend, dtype=float)
    if not len(x) or x.max() <= 0:
        return None
    on = x > 0.1 * x[x > 0].mean()
    best = None
    i = 0
    while i < len(x):
        if on[i]:
            j = i
            while j < len(x) and on[j]:
                j += 1
            quiet = 0
            k = i - 1
            while k >= 0 and not on[k]:
                quiet += 1
                k -= 1
            if quiet >= min_pre and j - i >= 2:
                tot = float(x[i:j].sum())
                if best is None or tot > best[1]:
                    best = (i, tot, j - i)
            i = j
        else:
            i += 1
    return None if best is None else {"index": int(best[0]), "weeks": int(best[2]), "spend": best[1]}


def cmd_prepost(inp):
    import pandas as pd
    df = pd.DataFrame(inp.get("weeks") or [])
    if df.empty or "outcome" not in df or "control" not in df:
        return {"method": METHOD, "status": "not_available", "note": "No outcome and control series were supplied."}
    df = df.sort_values("week").reset_index(drop=True)
    ev = inp.get("event_week")
    if ev is None:
        if "spend" not in df:
            return {"method": METHOD, "status": "not_available", "note": "No event date was supplied."}
        fl = find_flight(df["spend"].fillna(0).tolist())
        if fl is None:
            return {"method": METHOD, "status": "below_minimum", "note": "Awareness spend never paused long enough before a flight, so there is no clean 'before' period to compare with.",
                    "minimum_rule": "%d quiet weeks before a flight" % MIN_PRE}
        idx = fl["index"]
        post = min(int(inp.get("post_weeks") or 8), fl["weeks"])
    else:
        hits = df.index[df["week"].astype(str) >= str(ev)]
        if not len(hits):
            return {"method": METHOD, "status": "below_minimum", "note": "The event falls after the last week of data."}
        idx = int(hits[0])
        post = int(inp.get("post_weeks") or 8)
    r = prepost(df["outcome"].fillna(0).tolist(), df["control"].fillna(0).tolist(), idx, post)
    r["event_week"] = str(df["week"].iloc[idx])
    for s in r.get("series", []):
        s["week"] = str(df["week"].iloc[s["i"]])
    return r


COMMANDS = {"causal_prepost": cmd_prepost}
