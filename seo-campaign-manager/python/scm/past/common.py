"""Helpers shared by the past and sales packages (both read the same first-party CSV exports)."""
import os
import re

from scm.util import safe_div

GA4_METRICS = ["sessions", "engaged_sessions", "users", "new_users", "views", "key_events", "leads", "purchases", "revenue", "engagement_seconds"]

INTENT_RULES = [
    ("transactional", r"\b(buy|price|prices|cost|book|booking|order|emi|loan|offer|offers|deal|discount|cheap|cheapest|near me|showroom|dealer|dealers|test ride|quote|coupon|on road|exchange|for sale|shop|store|rent)\b"),
    ("commercial", r"\b(best|top|vs|versus|compare|comparison|review|reviews|alternative|alternatives|which)\b"),
    ("informational", r"\b(how|what|why|when|where|who|guide|tips|meaning|is|are|does|do|can|should|explained|ideas|examples|benefits|subsidy|cost of|life|time)\b"),
]


def read_csv(paths, name, required=None):
    """A temp CSV written by the agent → DataFrame (deleted after reading). Missing / empty → empty frame."""
    import pandas as pd
    p = (paths or {}).get(name)
    if not p or not os.path.exists(p):
        return pd.DataFrame(columns=required or [])
    try:
        df = pd.read_csv(p, keep_default_na=False, na_values=[""], dtype={"query": str, "page": str, "landing_page": str, "from_page": str, "to_page": str, "page_path": str, "city": str, "device": str, "country": str, "event_name": str, "month": str, "date": str, "source": str})
    except Exception:
        df = pd.DataFrame(columns=required or [])
    finally:
        if not (paths or {}).get("_keep"):
            try:
                os.remove(p)
            except OSError:
                pass
    for c in required or []:
        if c not in df.columns:
            df[c] = None
    for c in ("query", "page", "landing_page", "from_page", "to_page", "page_path", "city", "device", "country", "event_name", "source"):
        if c in df.columns:
            df[c] = df[c].fillna("").astype(str)
    return df


def norm_path(u):
    """Full URL or path → site path, no query string / fragment, no trailing slash (root stays '/')."""
    s = str(u or "").strip()
    if not s:
        return ""
    if s.startswith("("):  # (exit), (not set)
        return s
    s = re.sub(r"^[a-z]+://[^/]+", "", s, flags=re.I)
    s = s.split("#")[0].split("?")[0]
    if not s.startswith("/"):
        s = "/" + s
    if len(s) > 1 and s.endswith("/"):
        s = s[:-1]
    return s


def brand_regex(terms):
    ts = sorted({t.strip().lower() for t in (terms or []) if t and t.strip()}, key=len, reverse=True)
    return re.compile(r"(^|[^a-z0-9])(%s)([^a-z0-9]|$)" % "|".join(re.escape(t) for t in ts)) if ts else None


def intent_of(query, brand_rx=None):
    q = (query or "").lower()
    if brand_rx is not None and brand_rx.search(q):
        return "navigational"
    for name, rx in INTENT_RULES:
        if re.search(rx, q):
            return name
    return "commercial" if len(q.split()) <= 3 else "informational"


def r(x, n=2):
    try:
        if x is None:
            return None
        v = float(x)
        if v != v or v in (float("inf"), float("-inf")):
            return None
        return round(v, n)
    except Exception:
        return None


def rate(a, b, n=4):
    return r(safe_div(a, b), n)


def ga4_block(row):
    """Derived session metrics from summed GA4 columns (dict-like). A ratio with a zero denominator is None."""
    g = lambda k: float(row.get(k) or 0)
    s = g("sessions")
    return {
        "sessions": r(s, 0), "engaged_sessions": r(g("engaged_sessions"), 0), "engagement_rate": rate(g("engaged_sessions"), s),
        "avg_engagement_s": r(safe_div(g("engagement_seconds"), s), 1), "pages_per_session": r(safe_div(g("views"), s), 2),
        "key_events": r(g("key_events"), 0), "cvr": rate(g("key_events"), s), "leads": r(g("leads"), 0), "revenue": r(g("revenue"), 2),
        "new_share": rate(g("new_users"), g("users")),
    }


def cluster_queries(queries, seeds, brand_terms, cap):
    """{query: cluster}. `queries` must be ordered most important first; beyond `cap` they are left as 'long tail (not clustered)'."""
    from scm.cluster import cluster_keywords
    qs = [q for q in queries if q]
    head, tail = qs[:cap], qs[cap:]
    # A query that IS one of a seed's example keywords belongs to that seed (the shared function compares a keyword with
    # the whole seed text, which dilutes even an exact member of a large seed).
    exact = {}
    for name, kws in (seeds or {}).items():
        for k in kws or []:
            exact.setdefault(str(k).strip().lower(), name)
    rx = brand_regex(brand_terms)
    fixed = {q: exact[q.strip().lower()] for q in head if q.strip().lower() in exact and not (rx is not None and rx.search(q.lower()))}
    # A query that contains every word of a seed keyword (two words or more) is a variant of it — "electric scooter emi 2026"
    # belongs with "electric scooter emi". The longest seed keyword contained wins.
    from scm.cluster import _tokens
    stem = lambda t: t[:-1] if len(t) > 3 and t.endswith("s") and not t.endswith("ss") else t
    seed_tok = []
    for k, name in exact.items():
        ts = frozenset(stem(t) for t in _tokens(k))
        if len(ts) >= 2:
            seed_tok.append((ts, name))
    seed_tok.sort(key=lambda x: -len(x[0]))
    if seed_tok:
        for q in head:
            if q in fixed or (rx is not None and rx.search(q.lower())):
                continue
            qt = set(stem(t) for t in _tokens(q))
            for ts, name in seed_tok:
                if ts <= qt:
                    fixed[q] = name
                    break
    rest = [q for q in head if q not in fixed]
    out = cluster_keywords(rest, seeds=seeds or None, brand_terms=brand_terms or None) if rest else {}
    out = {q: fixed.get(q) or out.get(q.strip().lower(), "other") for q in head}
    for q in tail:
        out[q] = "long tail (not clustered)"
    return out
