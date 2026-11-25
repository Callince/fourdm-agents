"""Small, dependency-free statistics used by the funnel analysis. Every function returns None
rather than a made-up number when the inputs cannot support a result."""
import math

Z95 = 1.959964


def rate(k, n):
    """k / n, None when n is 0 or missing (a ratio with a zero denominator is absent, never 0)."""
    try:
        if n is None or k is None or float(n) <= 0:
            return None
        v = float(k) / float(n)
        return v if math.isfinite(v) else None
    except Exception:
        return None


def wilson(k, n, z=Z95):
    """Wilson 95% interval for a proportion. (None, None) when it is not a proportion (k > n) or n is 0."""
    try:
        k, n = float(k), float(n)
    except Exception:
        return (None, None)
    if n <= 0 or k < 0 or k > n:
        return (None, None)
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (max(0.0, c - h), min(1.0, c + h))


def two_prop_z(k1, n1, k2, n2):
    """z for p1 - p2 (pooled). None when either sample is empty or the pooled rate is 0 or 1."""
    try:
        k1, n1, k2, n2 = float(k1), float(n1), float(k2), float(n2)
    except Exception:
        return None
    if n1 <= 0 or n2 <= 0 or k1 > n1 or k2 > n2:
        return None
    p = (k1 + k2) / (n1 + n2)
    if p <= 0 or p >= 1:
        return None
    se = math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2))
    return None if se == 0 else (k1 / n1 - k2 / n2) / se


def welch_z(a, b):
    """Welch statistic for mean(a) - mean(b) over daily values; None with fewer than 2 values a side
    or zero variance on both sides."""
    a = [float(x) for x in a]
    b = [float(x) for x in b]
    if len(a) < 2 or len(b) < 2:
        return None
    ma, mb = sum(a) / len(a), sum(b) / len(b)
    va = sum((x - ma) ** 2 for x in a) / (len(a) - 1)
    vb = sum((x - mb) ** 2 for x in b) / (len(b) - 1)
    se = math.sqrt(va / len(a) + vb / len(b))
    return None if se == 0 else (ma - mb) / se


def change(cur, prev):
    """Relative change cur vs prev; None when prev is 0 / missing."""
    r = rate(cur, prev)
    return None if r is None else r - 1.0


def shrunk(k, n, prior_rate, prior_n):
    """Volume-weighted (empirical-Bayes style) rate: small samples are pulled towards the site average."""
    if prior_rate is None:
        return rate(k, n)
    return rate(float(k) + prior_rate * prior_n, float(n) + prior_n)
