"""bmm.stats — the shared statistics library (slice B). Every slice imports these instead of re-implementing them.

All functions are deterministic (a fixed seed unless one is passed), vectorised with numpy, and never return NaN
where a value cannot be computed — they return None. Methods are named for what they are:

  bootstrap_ci        percentile bootstrap (resampling observations with replacement)
  delta_ci            two-sample percentile bootstrap of a difference / relative change, with "significant" = the
                      interval does not include zero
  robust_z            median / MAD z-score (0.6745 * (x - median) / MAD)
  stl_like            additive moving-average decomposition into trend + seasonal + residual. It is NOT Cleveland's
                      loess STL (statsmodels is not installed) — it is the classical centred-moving-average method
                      with one robustness pass, and is named "STL-like" everywhere it is reported.
  power_two_proportions  normal-approximation sample size per arm for a two-sided test of two proportions (scipy)
  hill, adstock       saturation and geometric carry-over curves
  piecewise_break     continuous two-segment ("hinge") least-squares regression with the break found by grid search
  quantile_cuts       quantile cut-offs of the finite values
  proportion_ci       Wilson score interval for k successes in n trials
"""
import math

COMMANDS = {}
DEFAULT_SEED = 7
_MAX_CELLS = 4000000  # resample-matrix cells per chunk


def _np():
    import numpy as np
    return np


def _finite_1d(values):
    np = _np()
    a = np.asarray(values, dtype=float).ravel()
    return a[np.isfinite(a)]


def _pairs(values):
    """→ (num, den) float arrays when `values` is a sequence of (num, den) pairs, else None."""
    np = _np()
    a = np.asarray(values, dtype=float)
    if a.ndim == 2 and a.shape[1] == 2:
        ok = np.isfinite(a).all(axis=1)
        return a[ok, 0], a[ok, 1]
    return None


def _stat_fn(stat):
    np = _np()
    if callable(stat):
        return stat
    table = {"mean": lambda m: m.mean(axis=1), "median": lambda m: np.median(m, axis=1), "sum": lambda m: m.sum(axis=1)}
    if stat not in table:
        raise ValueError("unknown stat %r (mean | median | sum | ratio | a callable taking a 2-D array)" % (stat,))
    return table[stat]


def _point(values, stat):
    """The statistic on the observed sample, or None."""
    np = _np()
    p = _pairs(values)
    if p is not None or stat == "ratio":
        if p is None:
            raise ValueError("stat='ratio' needs (numerator, denominator) pairs")
        num, den = p
        d = den.sum()
        return float(num.sum() / d) if len(num) and d != 0 else None
    a = _finite_1d(values)
    if not len(a):
        return None
    return float(_stat_fn(stat)(a[None, :])[0])


def _resample(values, stat, n, rng):
    """n bootstrap replicates of the statistic (1-D float array; NaN where a replicate is undefined)."""
    np = _np()
    p = _pairs(values)
    if p is not None or stat == "ratio":
        if p is None:
            raise ValueError("stat='ratio' needs (numerator, denominator) pairs")
        num, den = p
        k = len(num)
        if k < 2:
            return np.array([])
        out = np.empty(n)
        step = max(1, _MAX_CELLS // k)
        for i in range(0, n, step):
            idx = rng.integers(0, k, size=(min(step, n - i), k))
            d = den[idx].sum(axis=1)
            with np.errstate(divide="ignore", invalid="ignore"):
                out[i:i + len(idx)] = np.where(d != 0, num[idx].sum(axis=1) / d, np.nan)
        return out
    a = _finite_1d(values)
    k = len(a)
    if k < 2:
        return np.array([])
    f = _stat_fn(stat)
    out = np.empty(n)
    step = max(1, _MAX_CELLS // k)
    for i in range(0, n, step):
        idx = rng.integers(0, k, size=(min(step, n - i), k))
        out[i:i + len(idx)] = f(a[idx])
    return out


def bootstrap_ci(values, stat="mean", n=2000, seed=DEFAULT_SEED, alpha=0.05):
    """Percentile bootstrap interval → (low, high), or (None, None) with fewer than 2 observations.

    `values` is a 1-D sequence (stat: "mean" | "median" | "sum" | callable(2-D array) → 1-D) or a sequence of
    (numerator, denominator) pairs, in which case the statistic is the ratio of sums (a rate such as CTR or CPA
    resampled over days). Deterministic for a given seed."""
    np = _np()
    reps = _resample(values, stat, int(n), np.random.default_rng(seed))
    reps = reps[np.isfinite(reps)]
    if len(reps) < 20:
        return (None, None)
    lo, hi = np.quantile(reps, [alpha / 2, 1 - alpha / 2])
    return (float(lo), float(hi))


def delta_ci(a, b, stat="mean", relative=False, n=2000, seed=DEFAULT_SEED, alpha=0.05):
    """Change from sample `a` to sample `b` with a two-sample percentile bootstrap interval.

    → {delta, low, high, significant}. delta = stat(b) - stat(a), or stat(b) / stat(a) - 1 when relative=True.
    `significant` is True only when the interval excludes zero; it is None (with low/high None) when either sample
    is too small to resample. Samples are (num, den) pairs for rates, or 1-D values."""
    np = _np()
    pa, pb = _point(a, stat), _point(b, stat)
    none = {"delta": None, "low": None, "high": None, "significant": None}
    if pa is None or pb is None or (relative and pa == 0):
        return none
    delta = pb / pa - 1 if relative else pb - pa
    rng = np.random.default_rng(seed)
    ra, rb = _resample(a, stat, int(n), rng), _resample(b, stat, int(n), rng)
    if not len(ra) or not len(rb):
        return {"delta": float(delta), "low": None, "high": None, "significant": None}
    with np.errstate(divide="ignore", invalid="ignore"):
        d = rb / ra - 1 if relative else rb - ra
    d = d[np.isfinite(d)]
    if len(d) < 20:
        return {"delta": float(delta), "low": None, "high": None, "significant": None}
    lo, hi = (float(x) for x in np.quantile(d, [alpha / 2, 1 - alpha / 2]))
    return {"delta": float(delta), "low": lo, "high": hi, "significant": bool(lo > 0 or hi < 0)}


def robust_z(series):
    """Median/MAD z-scores, same length as the input (NaN stays NaN). When the MAD is zero the mean absolute
    deviation is used instead; a constant series gives zeros."""
    np = _np()
    x = np.asarray(series, dtype=float).ravel()
    out = np.full(x.shape, np.nan)
    ok = np.isfinite(x)
    if not ok.any():
        return out
    v = x[ok]
    med = np.median(v)
    mad = np.median(np.abs(v - med))
    if mad > 0:
        out[ok] = 0.6744897501960817 * (v - med) / mad
        return out
    mean_ad = np.mean(np.abs(v - med))
    out[ok] = (v - med) / (1.2533141373155 * mean_ad) if mean_ad > 0 else 0.0
    return out


def _centred_ma(x, period):
    """Centred moving average of length `period` (a 2 x period average when period is even); the window shrinks at
    the edges so the trend has the full length."""
    np = _np()
    n = len(x)
    if period % 2:
        w = np.ones(period)
    else:
        w = np.ones(period + 1)
        w[0] = w[-1] = 0.5
    ok = np.isfinite(x)
    num = np.convolve(np.where(ok, x, 0.0), w, mode="same")
    den = np.convolve(ok.astype(float), w, mode="same")
    with np.errstate(divide="ignore", invalid="ignore"):
        return np.where(den > 0, num / den, np.nan)[:n]


def stl_like(series, period=7, robust=True):
    """Additive decomposition x = trend + seasonal + resid by centred moving average (see the module note — this is
    the classical method, not loess STL). The seasonal term is the median detrended value of each phase. With robust=True the trend
    and seasonal are re-estimated (up to four passes) with points whose residual robust z exceeds 3.5 replaced by
    their fitted value, so a spike does not bend the trend or its weekday's seasonal term.
    → {trend, seasonal, resid} as lists the length of the input. A series shorter than 2 periods has no seasonal
    component (zeros) and its trend is the moving average."""
    np = _np()
    x = np.asarray(series, dtype=float).ravel()
    n = len(x)
    if n == 0:
        return {"trend": [], "seasonal": [], "resid": []}
    period = int(max(1, period))

    half = period // 2

    def fit(v):
        if n < period:
            return np.full(n, np.nanmean(v) if np.isfinite(v).any() else np.nan), np.zeros(n)
        trend = _centred_ma(v, period)
        if n >= 2 * period and half:
            # The shrunken edge windows do not span a whole season, so the edge trend is extended as a straight line
            # from the nearest full-window stretch instead.
            inner = np.arange(half, n - half)
            for edge, ref in ((np.arange(0, half), inner[:period]), (np.arange(n - half, n), inner[-period:])):
                good = ref[np.isfinite(trend[ref])]
                if len(good) >= 2:
                    slope, icpt = np.polyfit(good, trend[good], 1)
                    trend[edge] = icpt + slope * edge
        seasonal = np.zeros(n)
        if period > 1 and n >= 2 * period:
            det = v - trend
            phase = np.arange(n) % period
            means = np.array([np.nanmedian(det[phase == p]) if np.isfinite(det[phase == p]).any() else 0.0 for p in range(period)])
            means = means - means.mean()
            seasonal = means[phase]
        return trend, seasonal

    trend, seasonal = fit(x)
    if robust and n >= 2 * period:
        # Each pass replaces the spikes with the current fit and re-estimates, so a spike's pull on the moving
        # average and on its weekday's seasonal term shrinks by about a factor of `period` per pass.
        spike = np.zeros(n, dtype=bool)
        for _ in range(4):
            z = robust_z(x - trend - seasonal)
            now = np.isfinite(z) & (np.abs(z) > 3.5)
            if not now.any() or (now == spike).all() and _ > 1:
                break
            spike = spike | now
            trend, seasonal = fit(np.where(spike, trend + seasonal, x))
    resid = x - trend - seasonal
    return {"trend": trend, "seasonal": seasonal, "resid": resid}


def power_two_proportions(p1, mde_rel, alpha=0.05, power=0.8):
    """Sample size PER ARM to detect a relative change `mde_rel` in a baseline proportion p1 (two-sided test,
    normal approximation with the pooled variance under H0): the standard two-proportion formula. None when the
    inputs cannot define a test (p1 outside (0, 1), a zero effect, or p2 outside (0, 1))."""
    from scipy.stats import norm
    try:
        p1, mde_rel = float(p1), float(mde_rel)
    except (TypeError, ValueError):
        return None
    p2 = p1 * (1 + mde_rel)
    if not (0 < p1 < 1) or not (0 < p2 < 1) or p1 == p2 or not (0 < alpha < 1) or not (0 < power < 1):
        return None
    za, zb = norm.ppf(1 - alpha / 2), norm.ppf(power)
    pbar = (p1 + p2) / 2
    n = (za * math.sqrt(2 * pbar * (1 - pbar)) + zb * math.sqrt(p1 * (1 - p1) + p2 * (1 - p2))) ** 2 / (p2 - p1) ** 2
    return int(math.ceil(n))


def hill(x, vmax, k, s):
    """Hill saturation curve: vmax * x^s / (k^s + x^s). k is the half-saturation point; x < 0 is treated as 0."""
    np = _np()
    x = np.maximum(np.asarray(x, dtype=float), 0.0)
    with np.errstate(divide="ignore", invalid="ignore"):
        xs, ks = np.power(x, s), float(k) ** float(s)
        y = np.where(xs + ks > 0, vmax * xs / (xs + ks), 0.0)
    return float(y) if y.ndim == 0 else y


def adstock(x, decay):
    """Geometric adstock: y[t] = x[t] + decay * y[t-1], 0 <= decay < 1."""
    np = _np()
    from scipy.signal import lfilter
    x = np.asarray(x, dtype=float).ravel()
    d = float(decay)
    if not (0 <= d < 1):
        raise ValueError("decay must be in [0, 1)")
    return lfilter([1.0], [1.0, -d], x) if len(x) else x


def piecewise_break(x, y, w=None, min_seg=3, max_candidates=80):
    """Continuous two-segment least squares: y = a + b1*x + b2*max(0, x - c), with the break c chosen by grid search
    over the interior x values (weighted by `w` when given). → {break_x, slope_before, slope_after, intercept, r2, n}.
    With too few points for two segments (fewer than 2*min_seg distinct x) a single line is fitted and break_x is
    None; with fewer than 3 points everything is None."""
    np = _np()
    x = np.asarray(x, dtype=float).ravel()
    y = np.asarray(y, dtype=float).ravel()
    ww = np.ones(len(x)) if w is None else np.asarray(w, dtype=float).ravel()
    ok = np.isfinite(x) & np.isfinite(y) & np.isfinite(ww) & (ww > 0)
    x, y, ww = x[ok], y[ok], ww[ok]
    n = len(x)
    none = {"break_x": None, "slope_before": None, "slope_after": None, "intercept": None, "r2": None, "n": int(n)}
    if n < 3 or np.ptp(x) == 0:
        return none
    order = np.argsort(x, kind="mergesort")
    x, y, ww = x[order], y[order], ww[order]
    sw = np.sqrt(ww)
    ybar = np.average(y, weights=ww)
    sst = float(np.sum(ww * (y - ybar) ** 2))

    def fit(design):
        beta, _, _, _ = np.linalg.lstsq(design * sw[:, None], y * sw, rcond=None)
        res = y - design @ beta
        return beta, float(np.sum(ww * res ** 2))

    ones = np.ones(n)
    beta1, sse1 = fit(np.column_stack([ones, x]))
    single = {"break_x": None, "slope_before": float(beta1[1]), "slope_after": float(beta1[1]), "intercept": float(beta1[0]),
              "r2": (1 - sse1 / sst) if sst > 0 else None, "n": int(n)}
    ux = np.unique(x)
    if len(ux) < 2 * min_seg:
        return single
    cands = ux[min_seg - 1: len(ux) - min_seg + 1]
    if len(cands) > max_candidates:
        cands = np.unique(np.quantile(cands, np.linspace(0, 1, max_candidates)))
    best = None
    for c in cands:
        beta, sse = fit(np.column_stack([ones, x, np.maximum(0.0, x - c)]))
        if best is None or sse < best[1] - 1e-12:
            best = (beta, sse, float(c))
    if best is None or best[1] >= sse1:
        return single
    beta, sse, c = best
    return {"break_x": c, "slope_before": float(beta[1]), "slope_after": float(beta[1] + beta[2]), "intercept": float(beta[0]),
            "r2": (1 - sse / sst) if sst > 0 else None, "n": int(n)}


def quantile_cuts(values, qs):
    """Quantile cut-offs of the finite values → list (None for each q when there are no values)."""
    np = _np()
    a = _finite_1d(values)
    qs = [float(q) for q in qs]
    if not len(a):
        return [None for _ in qs]
    return [float(v) for v in np.quantile(a, qs)]


def proportion_ci(k, n, alpha=0.05):
    """Wilson score interval for k successes in n trials → (low, high), or (None, None) when n is 0."""
    from statistics import NormalDist
    try:
        k, n = float(k), float(n)
    except (TypeError, ValueError):
        return (None, None)
    if n <= 0 or k < 0 or k > n:
        return (None, None)
    z = NormalDist().inv_cdf(1 - alpha / 2)
    p = k / n
    den = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / den
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return (0.0 if k == 0 else max(0.0, centre - half), 1.0 if k == n else min(1.0, centre + half))
