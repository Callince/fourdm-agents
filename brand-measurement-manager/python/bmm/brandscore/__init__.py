"""bmm.brandscore — the brand connect score: six pillars built from observed behaviour, 0-100.

Scoring, exactly:
  1. Each signal is measured for the window (a ratio of sums over its days, or a growth rate against the equal-length
     window just before it).
  2. Anchor score: linear between the signal's printed anchors (low -> 0, high -> 100), clipped to 0-100.
  3. Own-history score: the mid-rank percentile of the window's value among the brand's own equal-length windows ending
     every 7 days up to the window's end, winsorised to 5-95. It needs at least MIN_WINDOWS such windows.
  4. Signal score = 50% anchor + 50% own-history; the anchor alone when the history is too short or the signal has no
     daily series (reach, a monthly breakdown).
  5. Pillar = mean of its signals that exist. Composite = weighted mean of the pillars that exist, weights re-scaled to
     sum to 1; `coverage` = share of the full weight that was available. A pillar with no data is "not available" with
     the reason; it is never scored 0.
  6. Interval: days of the window are resampled with replacement (bootstrap), every signal and score is recomputed, and
     the 2.5th-97.5th percentiles of the composite are reported. A change against the comparison period is called real
     only when the two intervals do not overlap.

It is built from behaviour (search, site, social, delivery). It is not a survey-based brand-lift or awareness study.
"""
import datetime
import os
from bmm.util import log, safe_div
from bmm.segmodel.fmt import fmt_int

MIN_WINDOWS = 8
MIN_DAY_COVER = 0.6
PILLARS = [("reach", "Reach", 0.15), ("recall", "Recall", 0.20), ("engagement", "Engagement", 0.20), ("loyalty", "Loyalty", 0.15), ("intent", "Intent", 0.20), ("advocacy", "Advocacy", 0.10)]
BANDS = [(80, "Strong connect"), (60, "Building"), (40, "Shallow"), (0, "Weak")]

# pillar, key, label, kind, numerator, denominator, scale, (anchor low, anchor high), format, what one more unit is
SIGNALS = [
    ("reach", "fill", "Funnel fill: reached ÷ available planned audience", "external", None, None, 1, (0.0, 0.60), "pct", ""),
    ("reach", "reach_growth", "Reach growth against the comparison period", "external", None, None, 1, (-0.30, 0.30), "growth", ""),
    ("recall", "brand_clicks_per_k", "Branded search clicks per 1,000 search impressions", "ratio", "brand_clicks", "search_impressions", 1000, (0.0, 50.0), "per_k", "branded search clicks"),
    ("recall", "brand_impr_share", "Branded share of search impressions", "ratio", "brand_impressions", "search_impressions", 1, (0.0, 0.30), "pct", "branded search impressions"),
    ("recall", "brand_clicks_growth", "Growth in branded search clicks a day", "growth", "brand_clicks", None, 1, (-0.30, 0.30), "growth", "branded search clicks"),
    ("recall", "direct_share", "Direct share of sessions", "ratio", "direct_sessions", "sessions", 1, (0.05, 0.35), "pct", "direct sessions"),
    ("recall", "direct_growth", "Growth in direct sessions a day", "growth", "direct_sessions", None, 1, (-0.30, 0.30), "growth", "direct sessions"),
    ("engagement", "engaged_rate", "Engaged-session rate", "ratio", "engaged_sessions", "sessions", 1, (0.30, 0.70), "pct", "engaged sessions"),
    ("engagement", "secs_per_session", "Engagement time per session", "ratio", "engagement_seconds", "sessions", 1, (20.0, 120.0), "secs", ""),
    ("engagement", "pages_per_session", "Pages per session", "ratio", "views", "sessions", 1, (1.2, 4.0), "num", "page views"),
    ("loyalty", "returning_share", "Returning-visitor share", "ratio", "returning_users", "users", 1, (0.10, 0.50), "pct", "returning visitors"),
    ("loyalty", "sessions_per_user", "Sessions per user (users counted per day)", "ratio", "sessions", "users", 1, (1.0, 1.6), "num2", "sessions"),
    ("intent", "key_event_rate", "Key-event rate", "ratio", "key_events", "sessions", 1, (0.005, 0.05), "pct2", "key events"),
    ("intent", "high_intent_share", "Share of page views on high-intent pages", "ratio", "intent_views", "page_views", 1, (0.02, 0.25), "pct", "views of high-intent pages"),
    ("intent", "intent_events_rate", "Form starts, calls and chat clicks per session", "ratio", "intent_events", "sessions", 1, (0.01, 0.15), "pct2", "form starts, calls and chat clicks"),
    ("advocacy", "social_engagement_rate", "Organic social engagement rate: engagements ÷ reach", "ratio", "social_engagements", "social_reach", 1, (0.005, 0.06), "pct2", "social engagements"),
    ("advocacy", "follower_growth", "Follower growth per 30 days", "follower", "new_followers", "followers", 1, (0.0, 0.03), "pct2", "new followers"),
    ("advocacy", "saves_shares_per_k", "Saves and shares per 1,000 people reached by posts", "ratio", "post_saves_shares", "post_reach", 1000, (1.0, 15.0), "per_k", "saves and shares"),
]
NO_DATA = {
    "reach": "No planned audience with a known size, or no reach reported for the period. Add the planned audience on the funnel page.",
    "recall": "No Search Console data and no GA4 sessions for this period.",
    "engagement": "No GA4 sessions for this period.",
    "loyalty": "No GA4 users for this period.",
    "intent": "No GA4 sessions for this period.",
    "advocacy": "No organic social data (account or post level) for this period.",
}


def show(v, fmt):
    if v is None:
        return "—"
    v = float(v)
    if fmt == "pct":
        return "%.1f%%" % (v * 100)
    if fmt == "pct2":
        return "%.2f%%" % (v * 100)
    if fmt == "growth":
        return "%+.1f%%" % (v * 100)
    if fmt == "secs":
        return "%d s" % round(v)
    if fmt == "per_k":
        return "%.1f per 1,000" % v
    if fmt == "num2":
        return "%.2f" % v
    return "%.1f" % v


def anchor_score(v, lo, hi):
    """Linear between the anchors, clipped to 0-100. None stays None."""
    if v is None:
        return None
    return max(0.0, min(1.0, (float(v) - lo) / (hi - lo))) * 100.0


def percentile_score(v, dist):
    """Mid-rank percentile of v among dist (which includes v's own window), winsorised to 5-95. None with too few windows."""
    vals = [d for d in dist if d is not None]
    if v is None or len(vals) < MIN_WINDOWS:
        return None
    below = sum(1 for d in vals if d < v - 1e-12)
    equal = sum(1 for d in vals if abs(d - v) <= 1e-12)
    return max(5.0, min(95.0, 100.0 * (below + 0.5 * equal) / len(vals)))


def signal_score(v, lo, hi, dist):
    """-> (score, anchor part, history part or None)."""
    a = anchor_score(v, lo, hi)
    if a is None:
        return None, None, None
    p = percentile_score(v, dist) if dist is not None else None
    return (0.5 * a + 0.5 * p if p is not None else a), a, p


def band_of(score):
    if score is None:
        return None
    return next(label for m, label in BANDS if score >= m)


class Daily(object):
    """The daily series as arrays from the first to the last day with any data, with prefix sums for window totals."""

    def __init__(self, df):
        import numpy as np
        import pandas as pd
        self.np = np
        if df is None or not len(df):
            self.start, self.n, self.cols = None, 0, {}
            return
        df = df.copy()
        df["date"] = pd.to_datetime(df["date"]).dt.date
        df["value"] = pd.to_numeric(df["value"], errors="coerce")
        wide = df.pivot_table(index="date", columns="metric", values="value", aggfunc="sum")
        self.start = min(wide.index)
        end = max(wide.index)
        self.n = (end - self.start).days + 1
        idx = [self.start + datetime.timedelta(days=i) for i in range(self.n)]
        wide = wide.reindex(idx)
        if "users" in wide.columns and "new_users" in wide.columns:
            wide["returning_users"] = (wide["users"] - wide["new_users"]).clip(lower=0)
        self.cols = {}
        for c in wide.columns:
            x = wide[c].to_numpy(float)
            has = np.isfinite(x)
            self.cols[c] = {"x": np.where(has, x, 0.0), "has": has, "cs": np.concatenate([[0.0], np.cumsum(np.where(has, x, 0.0))]), "ch": np.concatenate([[0], np.cumsum(has.astype(int))])}

    def off(self, d):
        return (d - self.start).days

    def total(self, m, a, b):
        """(sum, days with data) of metric m over day offsets [a, b]; (None, 0) when the window is not covered."""
        c = self.cols.get(m)
        if c is None or b < a:
            return None, 0
        need = MIN_DAY_COVER * (b - a + 1)
        a2, b2 = max(a, 0), min(b, self.n - 1)   # a window that starts a little before the data is still measured, if enough of it is covered
        if b2 < a2:
            return None, 0
        days = int(c["ch"][b2 + 1] - c["ch"][a2])
        if days < need:
            return None, days
        return float(c["cs"][b2 + 1] - c["cs"][a2]), days

    def first_value(self, m, a, b):
        c = self.cols.get(m)
        a, b = max(a, 0), min(b, self.n - 1)
        if c is None or b < a:
            return None
        idx = self.np.flatnonzero(c["has"][a:b + 1])
        return float(c["x"][a + idx[0]]) if len(idx) else None


def raw_value(D, sig, a, b):
    """The signal's value over day offsets [a, b] (None when it cannot be measured)."""
    _, _, _, kind, num, den, scale, _, _, _ = sig
    if kind == "ratio":
        n, _ = D.total(num, a, b)
        d, _ = D.total(den, a, b)
        v = safe_div(n, d)
        return v * scale if v is not None else None
    if kind == "growth":
        L = b - a + 1
        n1, d1 = D.total(num, a, b)
        n0, d0 = D.total(num, a - L, a - 1)
        if n1 is None or n0 is None or not d1 or not d0:
            return None
        return safe_div(n1 / d1, n0 / d0) - 1 if safe_div(n1 / d1, n0 / d0) is not None else None
    if kind == "follower":
        n, _ = D.total(num, a, b)
        f = D.first_value(den, a, b)
        v = safe_div(n, f)
        return v * 30.0 / (b - a + 1) if v is not None else None
    return None


def distribution(D, sig, b, L):
    """The signal over every equal-length window ending 7 days apart, back from offset b."""
    out = []
    e = b
    while e - L + 1 >= 0:
        out.append(raw_value(D, sig, e - L + 1, e))
        e -= 7
    return out


def _external(ext, key):
    e = (ext or {}).get(key)
    if isinstance(e, dict) and e.get("value") is not None:
        return e
    return None


def score_window(D, period, ext, with_ci=True, seed=7, n_boot=300, dists=None):
    """Score one window. `ext` carries the signals that have no daily series: {fill, reach_growth, returning_share}, each
    {value, basis, note}, and `reasons` {pillar: why it is missing}."""
    np = D.np
    f, t = (datetime.date.fromisoformat(period["from"]), datetime.date.fromisoformat(period["to"]))
    L = (t - f).days + 1
    a, b = (D.off(f), D.off(t)) if D.start else (0, -1)
    ext = ext or {}
    sig_rows = {}
    for sig in SIGNALS:
        pillar, key, label, kind, num, den, scale, (lo, hi), fmt, _ = sig
        e = _external(ext, key)
        dist = None
        if e is not None:
            v, basis, note = float(e["value"]), e.get("basis") or "observed", e.get("note") or ""
        elif kind == "external" or not D.start:
            v, basis, note = None, "observed", ""
        else:
            v = raw_value(D, sig, a, b)
            basis = "estimated" if key in ("returning_share", "sessions_per_user") else "observed"
            note = "Users are counted per day, so this is the share of daily users who were not new." if key == "returning_share" else ""
            if v is not None:
                dist = dists[key] if dists and dists.get(key) is not None else distribution(D, sig, b, L)
        if key == "intent_events_rate" and sig_rows.get("high_intent_share", {}).get("value") is not None:
            continue  # the page-based signal exists; the event-based one is its fallback
        s, an, pc = signal_score(v, lo, hi, dist)
        n_win = len([d for d in (dist or []) if d is not None])
        sig_rows[key] = {
            "pillar": pillar, "key": key, "label": label, "value": v, "display": show(v, fmt), "format": fmt, "basis": basis, "note": note,
            "score": s, "anchor_score": an, "history_score": pc, "windows": n_win,
            "blend": None if s is None else ("50% anchor + 50% own history" if pc is not None else "anchor only"),
            "anchor": {"low": lo, "high": hi, "low_display": show(lo, fmt), "high_display": show(hi, fmt)},
            "_sig": sig, "_dist": dist,
        }
    if sig_rows.get("high_intent_share", {}).get("value") is None and "intent_events_rate" in sig_rows and sig_rows["intent_events_rate"]["value"] is not None:
        sig_rows.pop("high_intent_share", None)
    elif "intent_events_rate" in sig_rows and sig_rows["intent_events_rate"]["value"] is None:
        sig_rows.pop("intent_events_rate", None)

    def compose(scores):
        pillars, num, den = {}, 0.0, 0.0
        for pk, _, w in PILLARS:
            vals = [scores[k] for k, r in sig_rows.items() if r["pillar"] == pk and scores.get(k) is not None]
            pillars[pk] = sum(vals) / len(vals) if vals else None
            if vals:
                num += w * pillars[pk]
                den += w
        return (num / den if den > 0 else None), den, pillars

    composite, cover, pscores = compose({k: r["score"] for k, r in sig_rows.items()})
    low = high = None
    if with_ci and composite is not None and D.start and b >= max(a, 0) and a < D.n:
        rng = np.random.default_rng(seed)
        reps = []
        cols = sorted({m for r in sig_rows.values() for m in (r["_sig"][4], r["_sig"][5]) if m and m in D.cols})
        if cols:
            a2, b2 = max(a, 0), min(b, D.n - 1)
            M = np.column_stack([D.cols[m]["x"][a2:b2 + 1] for m in cols])
            pa = a - L
            Mp = np.column_stack([D.cols[m]["x"][pa:a] for m in cols]) if pa >= 0 else None
            ci = {m: i for i, m in enumerate(cols)}
            n_days = M.shape[0]
            for _ in range(int(n_boot)):
                idx = rng.integers(0, n_days, size=n_days)
                tot = M[idx].sum(axis=0)
                totp = Mp[rng.integers(0, L, size=L)].sum(axis=0) if Mp is not None else None
                sc = {}
                for k, r in sig_rows.items():
                    _, _, _, kind, num, den, scale, (lo, hi), _, _ = r["_sig"]
                    if r["score"] is None:
                        continue
                    if r["_dist"] is None or kind == "follower":
                        sc[k] = r["score"]
                        continue
                    if kind == "ratio":
                        v = safe_div(tot[ci[num]], tot[ci[den]])
                        v = v * scale if v is not None else None
                    else:
                        v = (safe_div(tot[ci[num]], totp[ci[num]]) - 1) if totp is not None and safe_div(tot[ci[num]], totp[ci[num]]) is not None else None
                    sc[k] = signal_score(v, lo, hi, r["_dist"])[0] if v is not None else r["score"]
                c, _, _ = compose(sc)
                if c is not None:
                    reps.append(c)
            if len(reps) >= 20:
                low, high = (float(x) for x in np.quantile(reps, [0.025, 0.975]))
                low, high = min(low, composite), max(high, composite)
    reasons = ext.get("reasons") or {}
    pillars = []
    for pk, plabel, w in PILLARS:
        sigs = [r for r in sig_rows.values() if r["pillar"] == pk]
        have = [r for r in sigs if r["score"] is not None]
        pillars.append({
            "key": pk, "label": plabel, "weight": w, "score": pscores[pk], "available": bool(have),
            "reason": None if have else (reasons.get(pk) or NO_DATA[pk]),
            "coverage": safe_div(len(have), len(sigs)), "basis": "estimated" if any(r["basis"] != "observed" for r in have) else "observed",
            "signals": [{k: v for k, v in r.items() if not k.startswith("_") and k != "pillar"} for r in sigs],
        })
    return {"from": period["from"], "to": period["to"], "days": L, "score": composite, "low": low, "high": high, "coverage": cover, "band": band_of(composite), "pillars": pillars,
            "_sig_rows": sig_rows}


def _clean(w):
    return {k: v for k, v in w.items() if not k.startswith("_")} if w else None


def _moved(now, before):
    """Pillar contributions to the change in the composite (weights re-scaled over the pillars available now)."""
    if not now or not before or now["score"] is None or before["score"] is None:
        return None
    pn = {p["key"]: p for p in now["pillars"]}
    pb = {p["key"]: p for p in before["pillars"]}
    wsum = sum(p["weight"] for p in now["pillars"] if p["score"] is not None)
    steps, total = [], 0.0
    for pk, label, w in PILLARS:
        a, b = pn[pk]["score"], pb[pk]["score"]
        if a is None or b is None or wsum <= 0:
            continue
        c = w / wsum * (a - b)
        total += c
        steps.append({"pillar": pk, "label": label, "contribution": c, "score_now": a, "score_before": b})
    delta = now["score"] - before["score"]
    return {"delta": delta, "steps": steps, "other": delta - total,
            "other_note": "The part of the change that comes from a pillar being available in one period and not the other." if abs(delta - total) > 0.05 else ""}


def _five_points(D, now):
    """What a 5-point rise of the composite needs from one signal alone, in the signal's own units."""
    out = []
    wsum = sum(p["weight"] for p in now["pillars"] if p["score"] is not None)
    if not wsum or now["score"] is None:
        return out
    f, t = datetime.date.fromisoformat(now["from"]), datetime.date.fromisoformat(now["to"])
    a, b = (D.off(f), D.off(t)) if D.start else (0, -1)
    for p in now["pillars"]:
        if p["score"] is None:
            continue
        have = [s for s in p["signals"] if s["score"] is not None]
        need_pillar = 5.0 * wsum / p["weight"]
        best = None
        for s in have:
            r = now["_sig_rows"][s["key"]]
            _, key, label, kind, num, den, scale, (lo, hi), fmt, unit = r["_sig"]
            need = need_pillar * len(have)
            target = s["score"] + need
            if target > 100.0 or s["value"] is None:
                continue
            v0 = s["value"]
            top = max([hi] + [d for d in (r["_dist"] or []) if d is not None])
            found = None
            for i in range(1, 401):
                v = v0 + (top - v0) * i / 400.0
                if signal_score(v, lo, hi, r["_dist"])[0] >= target - 1e-9:
                    found = v
                    break
            if found is None:
                continue
            dv = found - v0
            if fmt in ("pct", "pct2", "growth"):
                disp = "+%.1f pts of %s" % (dv * 100, label[0].lower() + label[1:])
            elif fmt == "secs":
                disp = "+%d s of %s" % (round(dv), label[0].lower() + label[1:])
            elif fmt == "per_k":
                disp = "+%.1f %s" % (dv, label[0].lower() + label[1:])
            else:
                disp = "+%.2f %s" % (dv, label[0].lower() + label[1:])
            real = None
            if kind == "ratio" and unit and den:
                dsum, ddays = D.total(den, a, b)
                if dsum and ddays:
                    extra = dv / scale * dsum / ddays * 7.0
                    real = {"value": extra, "display": "about %s more %s a week at the current volume" % (fmt_int(extra), unit)}
            cand = {"pillar": p["key"], "pillar_label": p["label"], "signal": key, "label": label, "from": s["display"], "to": show(found, fmt), "need": disp, "real": real,
                    "rel": abs(dv) / (hi - lo)}
            if best is None or cand["rel"] < best["rel"]:
                best = cand
        if best:
            best.pop("rel", None)
            out.append(best)
        else:
            out.append({"pillar": p["key"], "pillar_label": p["label"], "signal": None, "label": None, "need": None, "real": None,
                        "note": "No single signal of this pillar can lift the composite by five points on its own; it needs several to move together."})
    return out


def _history(D, grain, to_date, ext_hist):
    """Score over time. weekly: the 28 days ending each week; monthly: each calendar month. Reach is left out (it is only
    measured for the selected period)."""
    out = []
    if not D.start:
        return out
    end = min(datetime.date.fromisoformat(to_date), D.start + datetime.timedelta(days=D.n - 1))
    if grain == "monthly":
        m = datetime.date(D.start.year, D.start.month, 1)
        wins = []
        while m <= end:
            nxt = datetime.date(m.year + (m.month == 12), m.month % 12 + 1, 1)
            last = nxt - datetime.timedelta(days=1)
            if m >= D.start and last <= end:
                wins.append((m, last))
            m = nxt
    else:
        wins, e = [], end
        while (e - datetime.timedelta(days=27)) >= D.start:
            wins.append((e - datetime.timedelta(days=27), e))
            e -= datetime.timedelta(days=7)
        wins.reverse()
    cache = {}
    for f, t in wins:
        L = (t - f).days + 1
        # one distribution per window length, taken up to the last day, so every point is ranked against the same history
        if L not in cache:
            cache[L] = {sig[1]: distribution(D, sig, D.off(end), L) for sig in SIGNALS if sig[3] != "external"}
        w = score_window(D, {"from": f.isoformat(), "to": t.isoformat()}, {"reasons": {"reach": "Reach is measured for the selected period only."}}, with_ci=False, dists=cache[L])
        out.append({"from": w["from"], "to": w["to"], "score": w["score"], "coverage": w["coverage"], "band": w["band"],
                    "pillars": {p["key"]: p["score"] for p in w["pillars"]}})
    return out


def compute(inp):
    import pandas as pd
    path = inp.get("daily")
    df = None
    if path and os.path.exists(path):
        try:
            df = pd.read_csv(path)
        except pd.errors.EmptyDataError:
            df = None
        finally:
            if not inp.get("keep_rows"):
                try:
                    os.remove(path)
                except OSError:
                    pass
    elif inp.get("rows") is not None:
        df = pd.DataFrame(inp["rows"], columns=["date", "metric", "value"])
    D = Daily(df)
    seed = int(inp.get("seed", 7))
    n_boot = int(inp.get("n_boot", 300))
    period, compare = inp["period"], inp.get("compare")
    ext = inp.get("external") or {}
    now = score_window(D, period, ext.get("now"), True, seed, n_boot)
    # the comparison period is ranked against the same history as the period, so the two scores are on one scale
    ref = {k: r["_dist"] for k, r in now["_sig_rows"].items() if r["_dist"] is not None}
    before = score_window(D, compare, ext.get("before"), True, seed + 1, n_boot, dists=ref) if compare else None
    gaps = list(inp.get("gaps") or [])
    for p in now["pillars"]:
        if not p["available"]:
            gaps.append("%s is not available: %s" % (p["label"], p["reason"]))
        else:
            miss = [s["label"] for s in p["signals"] if s["score"] is None]
            if miss:
                gaps.append("%s is scored on %d of %d signals; not measured: %s." % (p["label"], len(p["signals"]) - len(miss), len(p["signals"]), "; ".join(miss)))
    short = sorted({s["label"] for p in now["pillars"] for s in p["signals"] if s["score"] is not None and s["history_score"] is None and now["_sig_rows"][s["key"]]["_dist"] is not None})
    if short:
        gaps.append("Too little history for an own-history rank (fewer than %d equal-length windows), so these are scored on the anchor alone: %s." % (MIN_WINDOWS, "; ".join(short)))
    change = None
    if before and now["score"] is not None and before["score"] is not None:
        real = None
        if None not in (now["low"], now["high"], before["low"], before["high"]):
            real = bool(now["low"] > before["high"] or now["high"] < before["low"])
        change = {"delta": now["score"] - before["score"], "real": real,
                  "note": "The intervals do not overlap: the change is real." if real else "The intervals overlap: the change is within the noise of the data." if real is False else "No interval on one side, so the change cannot be called."}
    avail = [p for p in now["pillars"] if p["score"] is not None]
    weakest = min(avail, key=lambda p: p["score"]) if avail else None
    strongest = max(avail, key=lambda p: p["score"]) if avail else None
    hist = _history(D, inp["history"], period["to"], ext) if inp.get("history") else None
    anchors = [{"pillar": s[0], "key": s[1], "label": s[2], "low": s[7][0], "high": s[7][1], "low_display": show(s[7][0], s[8]), "high_display": show(s[7][1], s[8])} for s in SIGNALS]
    res = {
        "period": _clean(now), "compare": _clean(before), "change": change, "moved": _moved(now, before),
        "weakest": {"key": weakest["key"], "label": weakest["label"], "score": weakest["score"]} if weakest else None,
        "strongest": {"key": strongest["key"], "label": strongest["label"], "score": strongest["score"]} if strongest else None,
        "five_points": _five_points(D, now), "anchors": anchors, "history": hist,
        "data": {"from": D.start.isoformat() if D.start else None, "to": (D.start + datetime.timedelta(days=D.n - 1)).isoformat() if D.start else None, "days": D.n},
        "formula": [
            "Signal value: a ratio of sums over the days of the period, or growth against the equal-length period just before.",
            "Anchor score: linear from 0 at the low anchor to 100 at the high anchor, clipped to 0–100.",
            "Own-history score: the percentile of the period's value among the brand's own equal-length periods ending a week apart, limited to 5–95. It needs at least %d such periods." % MIN_WINDOWS,
            "The comparison period is ranked against the same history as the period, so both scores are on one scale.",
            "Signal score = half anchor, half own history. The anchor alone when history is too short or the signal has no daily series.",
            "Pillar = mean of its signals that exist. Composite = weighted mean of the pillars that exist, weights re-scaled to sum to one.",
            "Coverage = the share of the full weight that could be scored. A pillar with no data is not available; it is never scored 0.",
            "Interval: %d bootstrap resamples of the period's days; the 2.5th to 97.5th percentile of the composite. A change is called real only when the two intervals do not overlap." % n_boot,
        ],
        "method": "Behavioural composite of six pillars; each signal scored half on a fixed anchor scale and half on its percentile in the brand's own trailing history; day-bootstrap interval (%d resamples)." % n_boot,
        "not": ["It is not a survey-based brand-lift or awareness study: nobody was asked anything.", "It measures what people did — searched, visited, returned, enquired, engaged — not what they think.",
                "It cannot be compared with another brand's score: half of every signal is ranked against this brand's own history."],
        "gaps": gaps, "min_windows": MIN_WINDOWS,
    }
    return res


COMMANDS = {"brandscore_compute": compute}
