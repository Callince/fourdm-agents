"""Plain-words profile of each segment: size, what defines it, where it comes from, a draft name and a value tier."""
import re
from bmm.util import safe_div
from .fmt import fmt_val, fmt_pct, wilson
from .features import CHANNEL_LABEL, PAGE_LABEL, INTENT_OF, NOT_CAMPAIGN

TIERS = {
    "high_intent": "High intent", "warming": "Warming", "cold": "Cold", "at_risk": "At risk",
}
TIER_RULES = ("High intent: the lower bound of the key-event rate is above 1.25 times the overall rate. "
              "Cold: the upper bound is below 0.6 times the overall rate and the engaged rate is below average. "
              "At risk: the key-event rate fell by at least 15% against the comparison period and the interval of the fall excludes zero. "
              "Warming: everything else.")


def _top(seg, allu, col, n=5, labels=None):
    """Share of the segment's weight by value of `col`, with an index against the share in all rows."""
    if col not in seg.columns:
        return []
    sw, aw = float(seg["w"].sum()), float(allu["w"].sum())
    if sw <= 0:
        return []
    g = seg.groupby(col)["w"].sum().sort_values(ascending=False, kind="stable")
    ga = allu.groupby(col)["w"].sum()
    out = []
    for val, wv in g.head(n).items():
        share = float(wv) / sw
        base = float(ga.get(val, 0.0)) / aw if aw else None
        out.append({"key": str(val), "label": (labels or {}).get(val, str(val)) or "(not set)", "share": share, "sessions": float(wv),
                    "index": safe_div(share, base)})
    return out


def _traits(seg, scaler, n=4):
    """The features on which the segment differs most from all visits, in SD units of the whole audience."""
    out = []
    sw = float(seg["w"].sum())
    for p in scaler:
        if p["key"] not in seg.columns or sw <= 0:
            continue
        v = float((seg[p["key"]] * seg["w"]).sum() / sw)
        sd = p.get("overall_sd") or 0.0
        if sd <= 1e-9:
            continue
        z = (v - p["overall"]) / sd
        d, od = fmt_val(v, p["fmt"]), fmt_val(p["overall"], p["fmt"])
        if p["kind"] == "flag":
            text = "%s of this group is %s, against %s of everyone" % (d, p["phrase"], od)
        else:
            text = "%s is %s, against %s overall" % (p["label"], d, od)
        out.append({"key": p["key"], "label": p["label"], "kind": p["kind"], "z": z, "value": v, "overall": p["overall"], "display": d, "overall_display": od,
                    "direction": "higher" if z > 0 else "lower", "text": text})
    # A flag that is simply absent says little; keep flags only where the segment over-indexes.
    keep = [t for t in out if abs(t["z"]) >= 0.35 and not (t["kind"] == "flag" and t["z"] < 0)]
    keep.sort(key=lambda t: -abs(t["z"]))
    return keep[:n], out


def _dominant(items, min_share=0.5):
    return items[0]["key"] if items and items[0]["share"] >= min_share else None


def draft_name(p, level):
    """A rule-written working name such as "Weekend mobile comparers from paid social". An analyst can rename it."""
    parts = []
    day = p.get("dayparts") or []
    wk = next((d for d in day if d["key"] == "weekend"), None)
    if wk and wk["share"] >= 0.6 and (wk.get("index") or 0) >= 1.3:
        parts.append("Weekend")
    dev = p.get("devices") or []
    if dev and dev[0]["share"] >= 0.75 and (dev[0].get("index") or 0) >= 1.1 and dev[0]["key"].lower() in ("mobile", "desktop", "tablet"):
        parts.append(dev[0]["key"].lower())
    pt = _dominant(p.get("page_types") or [], 0.5)
    intent = INTENT_OF.get(pt or "", "")
    ei, ki = p.get("engaged_index"), p.get("key_event_index")
    if level == "user":
        noun = "converters" if (p.get("key_event_rate") or 0) >= 0.5 else "returning engaged users" if (p.get("sessions_per_unit") or 0) >= 2.5 and (ei or 0) >= 1 else \
            "engaged first-time users" if (ei or 0) >= 1.1 else "light one-visit users" if (ei or 0) < 0.85 else "occasional visitors"
    elif pt == "form" or (ki is not None and ki >= 2.0 and intent == "buy"):
        noun = "enquiry-ready visitors"
    elif pt == "pricing":
        noun = "price checkers"
    elif pt == "locator":
        noun = "dealer seekers"
    elif pt == "compare":
        noun = "comparers"
    elif pt == "article":
        noun = "researchers"
    elif pt == "product":
        noun = "product browsers"
    elif pt == "home":
        noun = "brand visitors"
    elif ki is not None and ki >= 1.5:
        noun = "high-intent visitors"
    elif ei is not None and ei < 0.8:
        noun = "quick-exit visitors"
    elif ei is not None and ei >= 1.15:
        noun = "engaged browsers"
    else:
        noun = "mixed browsers"
    if level != "user" and pt not in ("form",) and ei is not None and ei < 0.75 and noun not in ("quick-exit visitors",):
        noun = "skimming " + noun
    parts.append(noun)
    ch = _dominant(p.get("channels") or [], 0.5)
    if ch:
        parts.append("from " + CHANNEL_LABEL.get(ch, ch).lower())
    else:
        parts.append("from mixed sources")
    name = " ".join(parts)
    return name[0].upper() + name[1:]


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:60]


def tier_of(p, overall):
    R, E = overall.get("key_event_rate"), overall.get("engaged_rate")
    lo, hi, er = p.get("key_event_low"), p.get("key_event_high"), p.get("engaged_rate")
    if R and lo is not None and lo > 1.25 * R:
        return "high_intent", "Its key-event rate is at least %s, clearly above the overall %s." % (fmt_pct(lo, 2), fmt_pct(R, 2))
    if R and hi is not None and hi < 0.6 * R and er is not None and E is not None and er < E:
        return "cold", "Its key-event rate is at most %s against %s overall, and it engages less than average." % (fmt_pct(hi, 2), fmt_pct(R, 2))
    return "warming", "Its key-event rate is close to the overall %s, or the sample cannot separate it." % fmt_pct(R, 2)


def overall_of(units, level):
    w = float(units["w"].sum())
    n, k = float(units["conv_n"].sum()), float(units["conv_k"].sum())
    lo, hi = wilson(k, n)
    sess = float(units["sessions"].sum())
    return {
        "level": level, "rows": int(len(units)), "size": w, "size_unit": "users" if level == "user" else "sessions",
        "sessions": sess, "key_events": float(units["key_events"].sum()), "converting": k,
        "key_event_rate": safe_div(k, n), "key_event_low": lo, "key_event_high": hi,
        "engaged_rate": safe_div(float(units["engaged_sessions"].sum()), sess),
        "secs_per_session": safe_div(float(units["engagement_seconds"].sum()), sess),
        "views_per_session": safe_div(float(units["views"].sum()) if "views" in units.columns else float(units["pages"].sum()), sess),
    }


def profile_segments(units, labels, scaler, level, stab, overall):
    import numpy as np
    k = int(labels.max()) + 1
    total = float(units["w"].sum())
    out, used = [], {}
    for j in range(k):
        seg = units[labels == j]
        w = float(seg["w"].sum())
        sess = float(seg["sessions"].sum())
        n, kk = float(seg["conv_n"].sum()), float(seg["conv_k"].sum())
        lo, hi = wilson(kk, n)
        traits, all_traits = _traits(seg, scaler)
        p = {
            "idx": j, "size": w, "size_unit": overall["size_unit"], "share": safe_div(w, total), "rows": int(len(seg)),
            "sessions": sess, "sessions_per_unit": safe_div(sess, w) if level == "user" else None,
            "key_events": float(seg["key_events"].sum()), "converting": kk,
            "key_event_rate": safe_div(kk, n), "key_event_low": lo, "key_event_high": hi,
            "engaged_rate": safe_div(float(seg["engaged_sessions"].sum()), sess),
            "secs_per_session": safe_div(float(seg["engagement_seconds"].sum()), sess),
            "views_per_session": safe_div(float(seg["views"].sum()) if "views" in seg.columns else float(seg["pages"].sum()), sess),
            "new_share": safe_div(float(seg["new_users"].sum()), float(seg["users"].sum())) if "new_users" in seg.columns else None,
            "traits": traits,
            "feature_means": {t["key"]: t["value"] for t in all_traits},
            "landing_pages": _top(seg, units, "landing_page", 5), "page_types": _top(seg, units, "page_type", 4, PAGE_LABEL),
            "channels": _top(seg, units, "channel_group", 4, CHANNEL_LABEL), "devices": _top(seg, units, "device", 3),
            "cities": _top(seg, units, "city", 5), "dayparts": _top(seg, units, "daypart", 2, {"weekday": "Weekdays", "weekend": "Weekends"}),
            "stability": stab["per_cluster"][j] if stab and j < len(stab["per_cluster"]) else None,
        }
        paid = seg[(seg["paid"] > 0) & (~seg["campaign"].isin(NOT_CAMPAIGN))] if "paid" in seg.columns else seg.iloc[0:0]
        camp = []
        if len(paid) and w > 0:
            g = paid.groupby("campaign").agg(w=("w", "sum"), k=("conv_k", "sum"), n=("conv_n", "sum")).sort_values("w", ascending=False, kind="stable").head(5)
            camp = [{"label": str(i), "sessions": float(r["w"]), "share": float(r["w"]) / w, "key_event_rate": safe_div(float(r["k"]), float(r["n"]))} for i, r in g.iterrows()]
        p["campaigns"] = camp
        p["paid_share"] = safe_div(float(seg.loc[seg["paid"] > 0, "w"].sum()), w) if "paid" in seg.columns else None
        p["engaged_index"] = safe_div(p["engaged_rate"], overall.get("engaged_rate"))
        p["key_event_index"] = safe_div(p["key_event_rate"], overall.get("key_event_rate"))
        from .cluster import verdict
        p["stability_verdict"] = verdict(p["stability"])
        p["dominant"] = {"page_type": _dominant(p["page_types"], 0.4), "channel": _dominant(p["channels"], 0.4), "device": _dominant(p["devices"], 0.6),
                         "intent": INTENT_OF.get(_dominant(p["page_types"], 0.4) or "", "")}
        base = draft_name(p, level)
        name = base
        if name in used:
            extra = next((c["label"] for c in p["cities"] if c["label"] not in ("(not set)", "") and (c.get("index") or 0) > 1.1), None)
            cand = "%s (%s)" % (base, extra) if extra else None
            if cand and cand not in used:
                name = cand
            else:
                i = 2
                while "%s (%d)" % (base, i) in used:
                    i += 1
                name = "%s (%d)" % (base, i)
        used[name] = 1
        p["draft_name"] = name
        p["key"] = slug(name)
        p["tier"], p["tier_reason"] = tier_of(p, overall)
        out.append(p)
    return out


def cuts_of(units):
    """Simple one-dimension cuts used for the learnings (sessions, engaged rate, key-event rate with its interval)."""
    out = {}
    for col, labels, n in (("page_type", PAGE_LABEL, 8), ("channel_group", CHANNEL_LABEL, 9), ("device", None, 3), ("daypart", {"weekday": "Weekdays", "weekend": "Weekends"}, 2), ("city", None, 8), ("city_tier", {"metro": "Metro cities", "other_city": "Other cities", "unknown": "City not known"}, 3)):
        if col not in units.columns:
            continue
        g = units.groupby(col).agg(w=("w", "sum"), n=("conv_n", "sum"), k=("conv_k", "sum"), sessions=("sessions", "sum"), engaged=("engaged_sessions", "sum")).sort_values("w", ascending=False, kind="stable").head(n)
        rows = []
        for val, r in g.iterrows():
            lo, hi = wilson(float(r["k"]), float(r["n"]))
            rows.append({"key": str(val), "label": (labels or {}).get(val, str(val)) or "(not set)", "size": float(r["w"]), "n": float(r["n"]), "k": float(r["k"]),
                         "rate": safe_div(float(r["k"]), float(r["n"])), "low": lo, "high": hi, "engaged_rate": safe_div(float(r["engaged"]), float(r["sessions"]))})
        out[col] = rows
    return out


def map_points(space, units, labels, level, seed, max_points=500):
    """A 2-d picture of the segments: PCA of the space the clustering ran in. Returns (points, centroids, explained)."""
    import numpy as np
    from sklearn.decomposition import PCA
    if space.shape[1] < 2 or len(space) < 3:
        return [], [], None
    pca = PCA(n_components=2, random_state=seed).fit(space)
    xy = pca.transform(space)
    w = units["w"].to_numpy(float)
    order = np.argsort(-w, kind="stable")[:max_points] if level != "user" else np.sort(np.random.default_rng(seed).choice(len(units), size=min(max_points, len(units)), replace=False))
    pts = []
    for i in order.tolist():
        r = units.iloc[i]
        label = " · ".join(str(r[c]) for c in ("landing_page", "channel", "device", "city", "daypart") if c in units.columns and str(r[c]) not in ("", "nan")) if level != "user" else ""
        pts.append({"x": float(xy[i, 0]), "y": float(xy[i, 1]), "seg": int(labels[i]), "w": float(w[i]), "label": label})
    cents = []
    for j in range(int(labels.max()) + 1):
        m = labels == j
        cents.append({"seg": j, "x": float((xy[m, 0] * w[m]).sum() / w[m].sum()), "y": float((xy[m, 1] * w[m]).sum() / w[m].sum()), "w": float(w[m].sum())})
    return pts, cents, [float(v) for v in pca.explained_variance_ratio_]
