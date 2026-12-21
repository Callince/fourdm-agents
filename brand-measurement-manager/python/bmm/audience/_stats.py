"""Statistics for the audience package. The shared implementation is `bmm.stats` (slice B): quantile cut-offs and the
day-resampling bootstrap come from there. The numpy fallbacks below do the same thing and are used only if `bmm.stats`
cannot be imported, so this stage never fails for want of it."""
import math

try:
    from bmm import stats as _shared
except Exception:  # pragma: no cover - only when the shared module is broken
    _shared = None


def quantile_cuts(values, qs):
    """Quantiles of the finite values (numpy's default linear interpolation). [None, …] when there is nothing to cut."""
    if _shared is not None:
        return _shared.quantile_cuts(list(values), list(qs))
    import numpy as np
    arr = np.asarray(list(values), dtype=float)
    arr = arr[np.isfinite(arr)]
    if arr.size == 0:
        return [None for _ in qs]
    return [float(v) for v in np.quantile(arr, list(qs))]


def ratio_delta_ci(num_a, den_a, num_b, den_b, n=1000, seed=7, min_days=7):
    """Bootstrap interval (2.5–97.5%) of rate_a − rate_b where rate = Σnum / Σden over DAYS, resampling days with
    replacement inside each period. Returns (low, high) or (None, None) when either period is too thin."""
    import numpy as np
    na, da = np.asarray(num_a, dtype=float), np.asarray(den_a, dtype=float)
    nb, db = np.asarray(num_b, dtype=float), np.asarray(den_b, dtype=float)
    if len(na) < min_days or len(nb) < min_days or da.sum() <= 0 or db.sum() <= 0:
        return None, None
    if _shared is not None:
        r = _shared.delta_ci(np.column_stack([nb, db]), np.column_stack([na, da]), stat="ratio", n=n, seed=seed)
        return (r["low"], r["high"]) if r.get("low") is not None else (None, None)
    rng = np.random.default_rng(seed)
    ia = rng.integers(0, len(na), size=(n, len(na)))
    ib = rng.integers(0, len(nb), size=(n, len(nb)))
    sa, sb = da[ia].sum(axis=1), db[ib].sum(axis=1)
    ok = (sa > 0) & (sb > 0)
    if ok.sum() < n * 0.5:
        return None, None
    d = na[ia].sum(axis=1)[ok] / sa[ok] - nb[ib].sum(axis=1)[ok] / sb[ok]
    lo, hi = np.quantile(d, [0.025, 0.975])
    return (float(lo), float(hi)) if math.isfinite(lo) and math.isfinite(hi) else (None, None)
