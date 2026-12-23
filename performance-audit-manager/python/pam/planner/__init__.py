"""Next-campaign planner (slice E, S9).

    planner_plan {path, budget, weeks_next, bounds?, tests?, causal?}   the budget split + test sizes + the causal read
    planner_power {p1, mde_rel, alpha?, power?}                          sample size per arm

`path` is a CSV of weekly facts: week, platform, funnel_stage, in_window, days, spend, results (read, then deleted).
A channel is platform × funnel stage. The method follows the data, and the output says which was used and why:
  * "mmm"              — about 52 complete weeks: one regularised regression mix model (ridge, non-negative) with adstock
                         and Hill saturation over all channels, validated on the last 8 weeks. Not a Bayesian MMM.
  * "response_curves"  — fewer weeks: one adstock + Hill curve per channel (scipy least squares).
  * "proportional"     — too little variation to fit any curve: last period's split tilted towards the cheaper results.
The split is found by scipy.optimize (SLSQP): maximise the summed curves subject to bounds per channel and the total
equal to the budget.
"""
import math, os

from pam.util import log, safe_div
from pam import curves as cv


def power_two_proportions(p1, mde_rel, alpha=0.05, power=0.8):
    """Sample size PER ARM to detect a relative change `mde_rel` in a proportion `p1` (two-sided z-test, pooled variance under H0)."""
    from scipy.stats import norm
    p1 = float(p1)
    p2 = p1 * (1.0 + float(mde_rel))
    if not (0 < p1 < 1) or not (0 < p2 < 1) or p1 == p2:
        return None
    try:                                   # slice B's shared implementation when it is there; the same formula is kept below
        from pam import stats as st
        n = st.power_two_proportions(p1, float(mde_rel), alpha, power)
        if n is not None and float(n) > 0:
            return int(math.ceil(float(n)))
    except Exception:
        pass
    za, zb = norm.ppf(1 - alpha / 2.0), norm.ppf(power)
    pb = (p1 + p2) / 2.0
    n = (za * math.sqrt(2 * pb * (1 - pb)) + zb * math.sqrt(p1 * (1 - p1) + p2 * (1 - p2))) ** 2 / (p1 - p2) ** 2
    return int(math.ceil(n))


def optimise(chs, total, lo, hi, x0):
    """Maximise Σ response_i(x_i) with Σ x_i = total and lo_i ≤ x_i ≤ hi_i. chs: list of curve dicts (vmax, k, s). Returns (x, info)."""
    import numpy as np
    from scipy.optimize import minimize
    n = len(chs)
    lo, hi, x0 = np.asarray(lo, float), np.asarray(hi, float), np.asarray(x0, float)
    if n == 0:
        return x0, {"success": True, "message": "nothing to optimise"}
    if n == 1:
        return np.array([total]), {"success": True, "message": "one channel"}
    scale = max(float(total), 1e-9)
    ymax = max(sum(float(cv.response(h, c)) for h, c in zip(hi, chs)), 1e-9)

    def f(z):
        x = z * scale
        return -sum(float(cv.response(xi, c)) for xi, c in zip(x, chs)) / ymax

    def g(z):
        x = z * scale
        return np.array([-cv.marginal(xi, c) * scale / ymax for xi, c in zip(x, chs)])
    start = np.clip(x0, lo, hi)
    start = start * (total / start.sum()) if start.sum() > 0 else np.full(n, total / n)
    start = np.clip(start, lo, hi)
    best = None
    for z0 in (start / scale, ((lo + hi) / 2.0) / scale):
        r = minimize(f, z0, jac=g, method="SLSQP", bounds=list(zip(lo / scale, hi / scale)),
                     constraints=[{"type": "eq", "fun": lambda z: z.sum() - total / scale, "jac": lambda z: np.ones(n)}], options={"maxiter": 300, "ftol": 1e-10})
        if r.success and abs(r.x.sum() * scale - total) <= max(1e-6 * total, 1e-6) and (best is None or r.fun < best.fun):
            best = r
    if best is None:
        return start, {"success": False, "message": "the optimiser did not converge; the split stays at last period's proportions"}
    x = np.clip(best.x * scale, lo, hi)
    return x, {"success": True, "message": str(best.message), "iterations": int(best.nit)}


def _round_to_total(amounts, total, step):
    """Round each amount to `step` and put the remainder on the largest, so the split sums exactly to the budget."""
    r = [round(a / step) * step for a in amounts]
    if r:
        i = max(range(len(r)), key=lambda j: r[j])
        r[i] += total - sum(r)
    return r


def plan(df, budget, weeks_next, bounds=None):
    import numpy as np
    import pandas as pd
    bounds = bounds or {}
    down, up = float(bounds.get("down", 0.6)), float(bounds.get("up", 1.6))
    df = df.copy()
    for c in ("spend", "results"):
        df[c] = pd.to_numeric(df[c], errors="coerce").fillna(0.0)
    df["funnel_stage"] = df["funnel_stage"].fillna("").replace("", "unclassified")
    df["channel"] = df["platform"].astype(str) + "|" + df["funnel_stage"].astype(str)
    df["week"] = df["week"].astype(str).str.slice(0, 10)
    if "days" in df:
        full = df.groupby("week")["days"].max()
        df = df[df["week"].isin(full[full >= 7].index)]
    if "in_window" not in df:
        df["in_window"] = True
    df["in_window"] = df["in_window"].astype(str).str.lower().isin(["true", "1", "t"])
    if df.empty or df["spend"].sum() <= 0:
        return {"method": "none", "why": "There are no complete weeks of spend to plan from.", "split": [], "curves": [], "channels": [], "total": budget}
    weeks = sorted(df["week"].unique())
    n_weeks = len(weeks)
    sp = df.pivot_table(index="week", columns="channel", values="spend", aggfunc="sum").reindex(weeks).fillna(0.0)
    rs = df.pivot_table(index="week", columns="channel", values="results", aggfunc="sum").reindex(weeks).fillna(0.0)
    win = df[df["in_window"]]
    if win.empty:
        win = df
    w_sp = win.groupby("channel")["spend"].sum()
    w_rs = win.groupby("channel")["results"].sum()
    w_weeks = max(1, win["week"].nunique())
    tot_sp = float(w_sp.sum())
    names = [c for c in sp.columns if float(w_sp.get(c, 0.0)) > 0]
    bw = float(budget) / float(weeks_next)
    info = {c: {"channel": c, "platform": c.split("|")[0], "funnel_stage": c.split("|")[1], "spend_window": float(w_sp.get(c, 0.0)), "results_window": float(w_rs.get(c, 0.0)),
                "share_last": float(w_sp.get(c, 0.0)) / tot_sp, "weekly_last": float(w_sp.get(c, 0.0)) / w_weeks, "cpa_last": safe_div(float(w_sp.get(c, 0.0)), float(w_rs.get(c, 0.0)))} for c in names}

    # ── choose the method ──
    method, why, mix, fits = "proportional", "", None, {}
    if n_weeks >= cv.MMM_WEEKS:
        log("planner: %d complete weeks — fitting the regression mix model" % n_weeks)
        mix = cv.fit_mix({c: sp[c].tolist() for c in names}, rs[names].sum(axis=1).tolist())
        if mix.get("status") == "ready":
            method = "mmm"
            fits = mix["channels"]
            why = "%d complete weeks of spend and results are available, enough for a mix model across channels. Held-out check on the last %d weeks: average error %.0f%%." % (n_weeks, mix["holdout_weeks"], mix["mape_holdout"] * 100)
        else:
            why = "A mix model was tried and set aside: %s. " % mix.get("reason", "it did not validate")
    if method != "mmm":
        fits = {c: cv.fit_channel(sp[c].tolist(), rs[c].tolist()) for c in names}
        ready_share = sum(info[c]["share_last"] for c in names if fits[c].get("status") == "ready")
        log("planner: fitted %d/%d response curves (%.0f%% of spend)" % (sum(1 for c in names if fits[c].get("status") == "ready"), len(names), ready_share * 100))
        if ready_share >= 0.3:
            method = "response_curves"
            why += "%d complete weeks of data: fewer than the %d a mix model needs, so each channel has its own response curve (adstock and Hill saturation)." % (n_weeks, cv.MMM_WEEKS) if n_weeks < cv.MMM_WEEKS else "Each channel has its own response curve (adstock and Hill saturation)."
        else:
            method = "proportional"
            why += "No channel's weekly spend moved enough for a response curve to be fitted, so the split starts from last period's proportions and leans towards the channels with the lower cost per result."
    minimum_note = {"mmm": "Regularised regression mix model (ridge, non-negative coefficients) with adstock and Hill saturation — not a Bayesian marketing-mix model.",
                    "response_curves": "Response curves only: a full marketing-mix model needs about %d weeks of weekly spend and results; %d complete weeks were available." % (cv.MMM_WEEKS, n_weeks),
                    "proportional": "Proportional split by cost per result: the weekly data had too little variation for curves (each channel needs %d weeks with spend and visible movement in spend)." % cv.MIN_WEEKS}[method]

    # ── allocate ──
    base = {c: info[c]["share_last"] * bw for c in names}
    x = dict(base)
    opt_info = {"success": True, "message": "not needed"}
    cur = [c for c in names if method != "proportional" and fits.get(c, {}).get("status") == "ready" and info[c]["share_last"] >= 0.01]
    extrapolated = False
    if method == "proportional":
        eff = {c: (info[c]["results_window"] / info[c]["spend_window"]) for c in names if info[c]["results_window"] > 0}
        if eff:
            med = float(np.median(list(eff.values())))
            raw = {c: base[c] * min(up, max(down, math.sqrt(eff[c] / med))) if c in eff else base[c] for c in names}
            free = [c for c in names if c in eff]
            held_sum = sum(raw[c] for c in names if c not in eff)
            k = (bw - held_sum) / max(sum(raw[c] for c in free), 1e-9)
            x = {c: raw[c] * k if c in eff else raw[c] for c in names}
    elif cur:
        lo = [down * base[c] for c in cur]
        hi = [up * base[c] for c in cur]
        target = bw - sum(base[c] for c in names if c not in cur)
        for i, c in enumerate(cur):
            cap = 1.5 * max(fits[c].get("max_weekly_spend") or 0.0, info[c]["weekly_last"])
            if hi[i] > cap >= lo[i]:
                hi[i] = cap
        if sum(hi) < target:           # the budget is beyond what the curves were fitted on
            extrapolated = True
            hi = [up * base[c] for c in cur]
        if sum(hi) < target or sum(lo) > target:
            lo, hi = [0.5 * base[c] for c in cur], [2.0 * base[c] for c in cur]
        xs, opt_info = optimise([fits[c] for c in cur], target, lo, hi, [base[c] for c in cur])
        for c, v in zip(cur, xs):
            x[c] = float(v)
    step = 100 if budget >= 100000 else 1
    order = sorted(names, key=lambda c: -x[c])
    amounts = dict(zip(order, _round_to_total([x[c] * weeks_next for c in order], float(budget), step)))

    split, curves_out = [], []
    exp_tot = exp_lo = exp_hi = cur_tot = 0.0
    have_exp = False
    for c in order:
        i, f = info[c], fits.get(c, {})
        wk = amounts[c] / weeks_next
        row = {"channel": c, "platform": i["platform"], "funnel_stage": i["funnel_stage"], "share": amounts[c] / float(budget), "amount": amounts[c], "weekly": wk,
               "was_share": i["share_last"], "change_pts": (amounts[c] / float(budget) - i["share_last"]) * 100.0, "cpa_last": i["cpa_last"], "held": c not in cur and method != "proportional"}
        if c in cur:
            e = float(cv.response(wk, f)) * weeks_next
            band = 1.28 * (f.get("resid_sd") or 0.0) * math.sqrt(weeks_next)
            m = cv.marginal(wk, f)
            row.update(expected_results=e, expected_low=max(0.0, e - band), expected_high=e + band, marginal_cpa=safe_div(1.0, m), basis="modelled")
            cur_tot += float(cv.response(base[c], f)) * weeks_next
            curves_out.append({"channel": c, "platform": i["platform"], "funnel_stage": i["funnel_stage"], "vmax": f["vmax"], "k": f["k"], "s": f["s"], "decay": f.get("decay"), "r2": f.get("r2"),
                               "saturation_spend": f.get("saturation_spend"), "identified": f.get("identified"), "current_weekly": base[c], "recommended_weekly": wk,
                               "points": cv.curve_points(f, max(1.6 * base[c], 1.2 * (f.get("max_weekly_spend") or 0.0), wk * 1.2))})
        else:
            e = safe_div(amounts[c], i["cpa_last"])
            row.update(expected_results=e, expected_low=None, expected_high=None, marginal_cpa=i["cpa_last"] if method == "proportional" else None, basis="assumed")
            if method != "proportional":
                row["held_why"] = f.get("reason") or ("under 1% of spend" if i["share_last"] < 0.01 else "no curve could be fitted")
            if e is not None:
                cur_tot += safe_div(base[c] * weeks_next, i["cpa_last"]) or 0.0
        if row["expected_results"] is not None:
            have_exp = True
            exp_tot += row["expected_results"]
            exp_lo += row["expected_low"] if row["expected_low"] is not None else row["expected_results"]
            exp_hi += row["expected_high"] if row["expected_high"] is not None else row["expected_results"]
        split.append(row)
    chans = [dict(info[c], status=fits.get(c, {}).get("status", "none"), reason=fits.get(c, {}).get("reason"), weeks=fits.get(c, {}).get("weeks"), r2=fits.get(c, {}).get("r2")) for c in order]
    return {"method": method, "why": why.strip(), "minimum_note": minimum_note, "weeks_available": n_weeks, "weeks_next": weeks_next, "total": float(budget), "weekly_budget": bw,
            "split": split, "curves": curves_out, "channels": chans, "optimiser": opt_info, "extrapolated": extrapolated, "functions": cv.fns()[2],
            "expected_total": {"value": exp_tot, "low": exp_lo, "high": exp_hi} if have_exp else None,
            "same_split_expected": cur_tot if have_exp else None, "uplift_pct": (safe_div(exp_tot, cur_tot) - 1.0) * 100.0 if have_exp and cur_tot > 0 else None,
            "mix": {k: mix.get(k) for k in ("status", "r2", "r2_holdout", "mape_holdout", "holdout_weeks", "alpha", "reason")} if mix else None}


def size_tests(tests):
    out = []
    for t in tests or []:
        n = power_two_proportions(t.get("p1") or 0, t.get("mde_rel") or 0, float(t.get("alpha") or 0.05), float(t.get("power") or 0.8))
        daily = float(t.get("daily_n") or 0)
        days = int(math.ceil(2.0 * n / daily)) if n and daily > 0 else None
        r = dict(t, sample_per_arm=n, duration_days=days, budget=(2.0 * n * float(t["unit_cost"])) if n and t.get("unit_cost") else None)
        if n is None:
            r["note"] = "The baseline rate is missing or not between 0 and 1, so no sample size can be computed."
        elif days is None:
            r["note"] = "Daily volume is unknown, so the duration cannot be stated."
        elif days > 56:
            r["note"] = "At current volume this would take over eight weeks: test a bigger change, or pool campaigns."
        out.append(r)
    return out


def cmd_plan(inp):
    import pandas as pd
    path = inp["path"]
    try:
        df = pd.read_csv(path)
    finally:
        try:
            os.remove(path)
        except OSError:
            pass
    res = plan(df, float(inp["budget"]), float(inp.get("weeks_next") or 13), inp.get("bounds"))
    res["tests"] = size_tests(inp.get("tests"))
    if inp.get("causal"):
        from pam import causal
        res["causal"] = causal.cmd_prepost(inp["causal"])
    return res


def cmd_power(inp):
    return {"sample_per_arm": power_two_proportions(inp["p1"], inp["mde_rel"], float(inp.get("alpha") or 0.05), float(inp.get("power") or 0.8))}


COMMANDS = {"planner_plan": cmd_plan, "planner_power": cmd_power}
