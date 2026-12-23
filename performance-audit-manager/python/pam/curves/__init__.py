"""Response curves (slice E, S9).

    curves_fit {weeks: [{week, channel, spend, results}], min_weeks?}  → per-channel adstock + Hill fits

Each channel's weekly results are modelled as  hill(adstock(spend, decay), vmax, k, s)  and fitted with
scipy.optimize.least_squares. With about 52 weeks, `fit_mix` fits ONE regression of the total outcome on every
channel's adstocked, saturated spend — a regularised (ridge, non-negative) mix model. It is NOT a Bayesian marketing-mix
model (pymc is not installed) and is never called one.

Minimum-data rules (CONTRACT rule 5): a channel needs MIN_WEEKS weeks with spend and enough week-to-week variation in
spend for a curve to be identified; below that the channel has no curve and the planner says so.
"""
import math

MIN_WEEKS = 8          # weeks with spend before a channel's curve is fitted
MIN_CV = 0.12          # coefficient of variation of weekly spend below which a curve cannot be identified
MMM_WEEKS = 52         # complete weeks before the mix model is attempted
DECAYS = (0.0, 0.15, 0.3, 0.45, 0.6)


def _hill(x, vmax, k, s):
    import numpy as np
    x = np.maximum(np.asarray(x, dtype=float), 0.0)
    xs = np.power(x, s)
    return vmax * xs / (np.power(k, s) + xs + 1e-300)


def _adstock(x, decay):
    import numpy as np
    x = np.asarray(x, dtype=float)
    out = np.zeros_like(x)
    carry = 0.0
    for i in range(len(x)):
        carry = x[i] + decay * carry
        out[i] = carry
    return out


_FNS = None


def fns():
    """(hill, adstock): slice B's shared pam.stats versions when they are there and behave as the contract says, else the private ones."""
    global _FNS
    if _FNS is None:
        _FNS = (_hill, _adstock, "private")
        try:
            from pam import stats as st  # noqa
            import numpy as np
            h = float(np.asarray(st.hill(np.array([100.0]), 10.0, 100.0, 1.3)).ravel()[0])
            a = np.asarray(st.adstock(np.array([1.0, 0.0, 0.0]), 0.5), dtype=float)
            if abs(h - 5.0) < 1e-6 and np.allclose(a, [1.0, 0.5, 0.25]):
                _FNS = (st.hill, st.adstock, "pam.stats")
        except Exception:
            pass
    return _FNS


def hill(x, vmax, k, s):
    return fns()[0](x, vmax, k, s)


def adstock(x, decay):
    import numpy as np
    return np.asarray(fns()[1](x, decay), dtype=float)


def response(x, c):
    """Weekly results expected from a STEADY weekly spend x on a fitted channel (c: vmax, k, s — k already in steady-state spend)."""
    return hill(x, c["vmax"], c["k"], c["s"])


def marginal(x, c):
    """d results / d spend at weekly spend x."""
    x = max(float(x), 1e-9)
    vmax, k, s = c["vmax"], c["k"], c["s"]
    xs, ks = x ** s, k ** s
    return vmax * s * ks * (x ** (s - 1)) / ((ks + xs) ** 2)


def fit_channel(spend, results, min_weeks=MIN_WEEKS):
    """Fit one channel. Returns {status: ready | below_minimum | too_little_variation | no_results | failed, …}."""
    import numpy as np
    from scipy.optimize import least_squares
    x = np.asarray(spend, dtype=float)
    y = np.asarray(results, dtype=float)
    ok = np.isfinite(x) & np.isfinite(y)
    x, y = x[ok], y[ok]
    active = x > 0
    n = int(active.sum())
    if n < min_weeks:
        return {"status": "below_minimum", "weeks": n, "reason": "too few weeks with spend for a curve to be fitted"}
    if float(y.sum()) <= 0:
        return {"status": "no_results", "weeks": n, "reason": "the channel recorded no results, so there is nothing to fit a curve to"}
    cv = float(x[active].std() / x[active].mean()) if x[active].mean() > 0 else 0.0
    if cv < MIN_CV:
        return {"status": "too_little_variation", "weeks": n, "cv": cv, "reason": "weekly spend barely moved, so the shape of the curve cannot be told from the data"}
    sst = float(((y - y.mean()) ** 2).sum())
    ymax = float(y.max())
    best = None
    for d in DECAYS:
        xa = adstock(x, d)
        med = float(np.median(xa[xa > 0]))
        xmax = float(xa.max())
        lo = [ymax * 0.6, max(med * 0.05, 1e-6), 0.5]
        hi = [ymax * 12.0, xmax * 6.0, 3.0]
        for k0 in (med * 0.6, med * 1.5, xmax):
            for s0 in (1.0, 1.6):
                p0 = [min(max(ymax * 2.0, lo[0] * 1.01), hi[0] * 0.99), min(max(k0, lo[1] * 1.01), hi[1] * 0.99), s0]
                try:
                    r = least_squares(lambda p: _hill(xa, p[0], p[1], p[2]) - y, p0, bounds=(lo, hi), loss="soft_l1", f_scale=max(float(y.std()), 1e-9), max_nfev=400)
                except Exception:
                    continue
                pred = _hill(xa, *r.x)
                sse = float(((pred - y) ** 2).sum())
                if best is None or sse < best["sse"]:
                    best = {"sse": sse, "p": [float(v) for v in r.x], "decay": d, "xa_max": xmax}
    if best is None:
        return {"status": "failed", "weeks": n, "reason": "the fit did not converge"}
    vmax, k, s = best["p"]
    d = best["decay"]
    r2 = 1.0 - best["sse"] / sst if sst > 0 else 0.0
    k_eff = k * (1.0 - d)                                   # in steady weekly spend
    resid_sd = math.sqrt(best["sse"] / max(1, len(y) - 4))
    out = {"status": "ready", "weeks": n, "cv": cv, "vmax": vmax, "k": k_eff, "s": s, "decay": d, "r2": r2, "resid_sd": resid_sd,
           "max_weekly_spend": float(x.max()), "identified": bool(best["xa_max"] >= 0.5 * k),
           "saturation_spend": k_eff * (4.0 ** (1.0 / s))}   # steady weekly spend at which the curve reaches 80% of its ceiling
    if r2 < 0.15:
        out["status"] = "poor_fit"
        out["reason"] = "the curve explains too little of the week-to-week movement to plan on"
    return out


def curve_points(c, upto, n=24):
    import numpy as np
    xs = np.linspace(0.0, max(float(upto), 1.0), n)
    ys = response(xs, c)
    return [{"spend": float(a), "results": float(b)} for a, b in zip(xs, ys)]


def fit_mix(spend_by_channel, total, holdout=8):
    """Regularised regression mix model over all channels (needs about 52 weeks).

    spend_by_channel: {channel: [weekly spend]}, total: [weekly outcome]. Each channel's spend is adstocked (decay from a
    grid, the one most correlated with the outcome) and saturated with a Hill curve of slope 1 (half-saturation at the
    channel's median adstocked spend); a ridge regression with non-negative coefficients, an intercept and a linear trend
    is fitted, the penalty chosen on a time-ordered hold-out. Validation = the last `holdout` weeks, never seen in fitting.
    """
    import numpy as np
    from sklearn.linear_model import Ridge
    y = np.asarray(total, dtype=float)
    n = len(y)
    names = [c for c in sorted(spend_by_channel) if float(np.sum(spend_by_channel[c])) > 0]
    if n < MMM_WEEKS:
        return {"status": "below_minimum", "reason": "%d complete weeks; the mix model needs about %d" % (n, MMM_WEEKS)}
    if len(names) < 2:
        return {"status": "below_minimum", "reason": "a mix model needs at least two channels with spend"}
    feats, meta = [], {}
    for c in names:
        x = np.asarray(spend_by_channel[c], dtype=float)
        bd, bc = 0.0, -2.0
        for d in DECAYS:
            xa = adstock(x, d)
            cc = float(np.corrcoef(xa, y)[0, 1]) if xa.std() > 0 and y.std() > 0 else -1.0
            if cc > bc:
                bd, bc = d, cc
        xa = adstock(x, bd)
        k = float(np.median(xa[xa > 0])) if (xa > 0).any() else 1.0
        feats.append(xa / (xa + k))
        meta[c] = {"decay": bd, "k_ad": k}
    t = np.linspace(0.0, 1.0, n)
    X = np.column_stack(feats + [t, -t])
    cut = n - holdout

    def fit(alpha, upto):
        m = Ridge(alpha=alpha, positive=True, fit_intercept=True)
        m.fit(X[:upto], y[:upto])
        return m
    best = None
    for alpha in (0.01, 0.1, 1.0, 10.0):
        m = fit(alpha, cut)
        pred = m.predict(X[cut:])
        sse = float(((pred - y[cut:]) ** 2).sum())
        if best is None or sse < best[0]:
            best = (sse, alpha, pred)
    sse, alpha, pred = best
    yh = y[cut:]
    sst = float(((yh - yh.mean()) ** 2).sum())
    r2_hold = 1.0 - sse / sst if sst > 0 else 0.0
    mape = float(np.mean(np.abs(pred - yh) / np.maximum(np.abs(yh), 1e-9)))
    m = fit(alpha, n)
    fitted = m.predict(X)
    r2_in = 1.0 - float(((fitted - y) ** 2).sum()) / max(float(((y - y.mean()) ** 2).sum()), 1e-9)
    resid_sd = float(np.std(y - fitted))
    out = {"status": "ready", "weeks": n, "alpha": alpha, "r2": r2_in, "r2_holdout": r2_hold, "mape_holdout": mape, "holdout_weeks": holdout, "resid_sd": resid_sd, "channels": {}}
    if mape > 0.35 and r2_hold < 0.2:
        out["status"] = "failed_validation"
        out["reason"] = "on the weeks held out of the fit, the mix model's error was too large to plan on"
    for i, c in enumerate(names):
        coef = float(m.coef_[i])
        d, k = meta[c]["decay"], meta[c]["k_ad"]
        x = np.asarray(spend_by_channel[c], dtype=float)
        ch = {"vmax": coef, "k": k * (1.0 - d), "s": 1.0, "decay": d, "r2": r2_in, "max_weekly_spend": float(x.max()), "identified": True,
              "resid_sd": resid_sd / math.sqrt(len(names)), "saturation_spend": k * (1.0 - d) * 4.0, "status": "ready" if coef > 1e-9 else "no_contribution"}
        if coef <= 1e-9:
            ch["reason"] = "the mix model found no measurable contribution from this channel's spend"
        out["channels"][c] = ch
    return out


def cmd_fit(inp):
    import pandas as pd
    df = pd.DataFrame(inp.get("weeks") or [])
    if df.empty:
        return {"channels": []}
    out = []
    for ch, g in df.sort_values("week").groupby("channel"):
        f = fit_channel(g["spend"].tolist(), g["results"].tolist(), int(inp.get("min_weeks") or MIN_WEEKS))
        f["channel"] = ch
        if f.get("status") == "ready":
            f["points"] = curve_points(f, f["max_weekly_spend"] * 1.5)
        out.append(f)
    return {"channels": out, "functions": fns()[2]}


COMMANDS = {"curves_fit": cmd_fit}
