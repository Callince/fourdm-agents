"""Brand score.

    sb_score {entities:[{name, is_brand, tier?, metrics:{<metric>: number|None}}]}

Each metric is turned into 0–100 by its position within the set being compared (the brand plus the competitors that
were measured on it), so the score answers "where does this brand stand in its competitive set", not an absolute.
A dimension with no measured metric is absent (None) and the overall score is the weighted mean of the dimensions
that WERE measured — the coverage says which. Fewer than three entities on a metric: scored against fixed
reference points instead, and labelled so.
"""
import math

from sb.util import safe_div

# dimension → (weight, [(metric, higher_is_better, reference low, reference high, log scale)])
DIMENSIONS = [
    ("Website & technical", 0.16, [("tech_score", True, 40, 95, False), ("pagespeed_mobile", True, 30, 90, False)]),
    ("Content depth", 0.12, [("site_words", True, 2000, 60000, True), ("blog_pages", True, 0, 30, False), ("pages_crawled", True, 5, 40, False)]),
    ("Social reach", 0.14, [("followers_total", True, 1000, 2000000, True), ("platforms_active", True, 1, 6, False)]),
    ("Social engagement", 0.16, [("engagement_rate", True, 0.001, 0.04, False), ("median_interactions", True, 5, 5000, True)]),
    ("Publishing consistency", 0.10, [("posts_per_week", True, 0.5, 10, False), ("days_since_last_post", False, 60, 1, False)]),
    ("Reputation", 0.14, [("rating", True, 3.2, 4.7, False), ("ratings_count", True, 20, 20000, True)]),
    ("Sales touchpoints", 0.08, [("marketplace_share", True, 0.02, 0.5, False), ("marketplace_rating", True, 3.5, 4.6, False)]),
    ("Paid & PR presence", 0.10, [("ads_live", True, 0, 40, False), ("news_items", True, 0, 60, False)]),
]


def _scale(v, lo, hi, logscale):
    if logscale:
        v, lo, hi = math.log10(max(v, 1e-9)), math.log10(max(lo, 1e-9)), math.log10(max(hi, 1e-9))
    if hi == lo:
        return 50.0
    return max(0.0, min(100.0, 100.0 * (v - lo) / (hi - lo)))


def sb_score(inp):
    ents = [e for e in (inp.get("entities") or []) if e.get("name")]
    out = []
    for e in ents:
        m = e.get("metrics") or {}
        dims, wsum, acc = [], 0.0, 0.0
        for label, w, metrics in DIMENSIONS:
            parts = []
            for key, hib, lo, hi, logs in metrics:
                v = m.get(key)
                if v is None or not isinstance(v, (int, float)) or not math.isfinite(float(v)):
                    continue
                peers = sorted(float(x["metrics"].get(key)) for x in ents if isinstance((x.get("metrics") or {}).get(key), (int, float)))
                if len(peers) >= 3:
                    below = sum(1 for p in peers if p < float(v)) + 0.5 * sum(1 for p in peers if p == float(v))
                    pct = 100.0 * below / len(peers)
                    rel = pct if hib else 100.0 - pct
                    absolute = _scale(float(v), lo, hi, logs)
                    s, basis = 0.5 * rel + 0.5 * absolute, "half position in the compared set (%d measured), half fixed reference range" % len(peers)
                else:
                    s, basis = _scale(float(v), lo, hi, logs), "fixed reference range (fewer than three brands measured)"
                parts.append({"metric": key, "value": v, "score": round(s), "basis": basis})
            ds = safe_div(sum(p["score"] for p in parts), len(parts))
            dims.append({"dimension": label, "weight": w, "score": None if ds is None else round(ds), "metrics": parts})
            if ds is not None:
                wsum += w
                acc += w * ds
        overall = safe_div(acc, wsum)
        out.append({"name": e["name"], "is_brand": bool(e.get("is_brand")), "tier": e.get("tier"), "score": None if overall is None else round(overall),
                    "coverage": round(wsum / sum(w for _l, w, _m in DIMENSIONS), 2), "dimensions": dims,
                    "strongest": [d["dimension"] for d in sorted([d for d in dims if d["score"] is not None], key=lambda d: -d["score"])[:2]],
                    "weakest": [d["dimension"] for d in sorted([d for d in dims if d["score"] is not None], key=lambda d: d["score"])[:2]]})
    ranked = sorted([o for o in out if o["score"] is not None], key=lambda o: -o["score"])
    for i, o in enumerate(ranked):
        o["rank"] = i + 1
        o["of"] = len(ranked)
    return {"entities": out, "method": "Each metric is scored 0–100 (half by position among the brands measured, half against a fixed reference range), averaged into eight dimensions, "
                                       "then weighted. Dimensions with no data are left out and the weights re-based; 'coverage' is the share of the weight that was measured."}


COMMANDS = {"sb_score": sb_score}
