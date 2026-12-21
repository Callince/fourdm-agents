"""Small-sample discipline shared by the website modules (movement and audience).

A rate is QUOTED only from at least MIN_SESSIONS sessions (385 = the sample that gives ±5 points at 95% for any
proportion). Below it the rate comes back as value None with quoted False and the sample it has — never a number
dressed up as a result. Every quoted rate carries its Wilson interval (bmm.stats.proportion_ci).
"""
import math

from bmm.stats import proportion_ci
from bmm.util import safe_div

MIN_SESSIONS = 385


def num(v):
    try:
        f = float(v)
        return f if math.isfinite(f) else 0.0
    except (TypeError, ValueError):
        return 0.0


def delta(now, before):
    """{now, before, change}: change is a fraction, None when either side is missing or the base is zero."""
    ch = None
    if now is not None and before is not None and before != 0:
        ch = (now - before) / abs(before)
    return {"now": now, "before": before, "change": ch}


def rate(k, n, min_n=MIN_SESSIONS):
    """k successes in n sessions → {value, low, high, n, k, quoted, note}. k is capped at n (an event counted at most
    once per session — an upper bound when a session fires several)."""
    n = num(n)
    k = min(max(num(k), 0.0), n)
    if n <= 0:
        return {"value": None, "low": None, "high": None, "n": 0.0, "k": 0.0, "quoted": False, "note": "no sessions"}
    if n < min_n:
        return {"value": None, "low": None, "high": None, "n": n, "k": k, "quoted": False,
                "note": "too little data: %d sessions, %d are needed before a rate is quoted" % (round(n), min_n)}
    lo, hi = proportion_ci(k, n)
    return {"value": k / n, "low": lo, "high": hi, "n": n, "k": k, "quoted": True, "note": ""}


def two_prop(k1, n1, k2, n2, min_n=MIN_SESSIONS):
    """Difference of two proportions (group 1 − group 2) with a 95% interval and a two-sided z-test.
    → {delta, low, high, p, significant, verdict: above|below|same|thin}"""
    from statistics import NormalDist
    n1, n2 = num(n1), num(n2)
    k1, k2 = min(num(k1), n1), min(num(k2), n2)
    if n1 < min_n or n2 < min_n:
        return {"delta": None, "low": None, "high": None, "p": None, "significant": False, "verdict": "thin"}
    p1, p2 = k1 / n1, k2 / n2
    d = p1 - p2
    se = math.sqrt(p1 * (1 - p1) / n1 + p2 * (1 - p2) / n2)
    pool = (k1 + k2) / (n1 + n2)
    se0 = math.sqrt(pool * (1 - pool) * (1 / n1 + 1 / n2))
    z = NormalDist().inv_cdf(0.975)
    p = 2 * (1 - NormalDist().cdf(abs(d) / se0)) if se0 > 0 else 1.0
    lo, hi = d - z * se, d + z * se
    sig = bool(p < 0.05 and (lo > 0 or hi < 0))
    return {"delta": d, "low": lo, "high": hi, "p": p, "significant": sig, "verdict": ("above" if d > 0 else "below") if sig else "same"}


def vs_rest(k, n, K, N, min_n=MIN_SESSIONS):
    """A group against the rest of the site (the site without the group, so the two samples do not overlap)."""
    return two_prop(k, n, num(K) - min(num(k), num(n)), num(N) - num(n), min_n)


def index(k, n, K, N, min_n=MIN_SESSIONS):
    """Index of a group's rate against the site's (100 = the site average), with the interval that the Wilson interval
    of the group's rate gives when the site rate is taken as fixed. → {value, low, high, quoted, n}"""
    n, N = num(n), num(N)
    k, K = min(num(k), n), min(num(K), N)
    base = safe_div(K, N)
    if n < min_n or not base:
        return {"value": None, "low": None, "high": None, "quoted": False, "n": n}
    lo, hi = proportion_ci(k, n)
    return {"value": 100.0 * (k / n) / base, "low": 100.0 * lo / base, "high": 100.0 * hi / base, "quoted": True, "n": n}


def read_csv(path, delete=True):
    """CSV written by exportCsv → DataFrame (empty when the query had no rows); the file is removed."""
    import os
    import pandas as pd
    if not path:
        return pd.DataFrame()
    try:
        df = pd.read_csv(path, keep_default_na=False, na_values=[""], dtype=str)
    except Exception:
        df = pd.DataFrame()
    if delete:
        try:
            os.remove(path)
        except Exception:
            pass
    return df


def numeric(df, cols):
    import pandas as pd
    for c in cols:
        if c in df:
            df[c] = pd.to_numeric(df[c], errors="coerce").fillna(0.0)
        else:
            df[c] = 0.0
    return df


def text(df, cols):
    for c in cols:
        if c in df:
            df[c] = df[c].fillna("").astype(str)
        else:
            df[c] = ""
    return df
