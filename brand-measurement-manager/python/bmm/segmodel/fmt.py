"""Display strings, written once so every sentence and every fact prints a figure the same way."""


def fmt_int(n):
    """Indian digit grouping: 1234567 -> 12,34,567."""
    if n is None:
        return "—"
    n = int(round(float(n)))
    s = str(abs(n))
    if len(s) > 3:
        head, tail = s[:-3], s[-3:]
        parts = []
        while len(head) > 2:
            parts.insert(0, head[-2:])
            head = head[:-2]
        if head:
            parts.insert(0, head)
        s = ",".join(parts) + "," + tail
    return ("-" if n < 0 else "") + s


def fmt_pct(v, digits=1):
    return "—" if v is None else "%.*f%%" % (digits, float(v) * 100)


def fmt_pts(v, digits=1):
    """A change in percentage points, signed."""
    return "—" if v is None else "%+.*f pts" % (digits, float(v) * 100)


def fmt_x(v):
    return "—" if v is None else "%.1fx" % float(v)


def fmt_val(v, kind):
    if v is None:
        return "—"
    v = float(v)
    if kind == "pct":
        return fmt_pct(v, 1)
    if kind == "pct2":
        return fmt_pct(v, 2)
    if kind == "secs":
        return "%d s" % round(v)
    if kind == "num2":
        return "%.2f" % v
    return "%.1f" % v


def wilson(k, n):
    """Wilson 95% interval for k of n -> (low, high) or (None, None)."""
    from bmm.stats import proportion_ci
    try:
        if n is None or n <= 0:
            return (None, None)
        r = proportion_ci(min(float(k), float(n)), float(n))
        if isinstance(r, dict):
            return (r.get("low"), r.get("high"))
        return (r[0], r[1])
    except Exception:
        return (None, None)


def diff_prop(k1, n1, k2, n2):
    """Difference of two proportions p2 - p1 with a 95% normal-approximation interval.
    -> {delta, low, high, significant} (all None when either side has no trials)."""
    import math
    if not n1 or not n2 or n1 <= 0 or n2 <= 0:
        return {"delta": None, "low": None, "high": None, "significant": None}
    p1, p2 = min(k1 / n1, 1.0), min(k2 / n2, 1.0)
    se = math.sqrt(max(p1 * (1 - p1) / n1 + p2 * (1 - p2) / n2, 0.0))
    d = p2 - p1
    lo, hi = d - 1.96 * se, d + 1.96 * se
    return {"delta": d, "low": lo, "high": hi, "significant": bool(lo > 0 or hi < 0)}


def ratio_prop(k1, n1, k2, n2):
    """Ratio of two proportions (k1/n1) / (k2/n2) with a 95% interval on the log scale (Katz).
    -> {ratio, low, high, significant}; None when a side has no successes."""
    import math
    if not n1 or not n2 or k1 <= 0 or k2 <= 0:
        return {"ratio": None, "low": None, "high": None, "significant": None}
    p1, p2 = k1 / n1, k2 / n2
    r = p1 / p2
    se = math.sqrt(max(1.0 / k1 - 1.0 / n1 + 1.0 / k2 - 1.0 / n2, 0.0))
    lo, hi = r * math.exp(-1.96 * se), r * math.exp(1.96 * se)
    return {"ratio": r, "low": lo, "high": hi, "significant": bool(lo > 1 or hi < 1)}
