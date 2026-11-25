"""Scorecard analysis: every mention of a brand, personality or problem, cut every way.

Reads one JSON document on stdin (mentions, narratives, AI answers, attention, filters) and writes
one JSON document on stdout. Everything here is computed, not written by a model:
  - scores 0-100 with each component shown (reputation for a brand or personality, severity for a problem),
    with a bootstrap interval over mentions
  - correlation matrices (Pearson and Spearman, with p-values) across daily channel series, sentiment and
    attention, and across mention-level features
  - lagged cross-correlations between channels (which channel moves first)
  - crosstabs with chi-square, Cramer's V and standardised residuals (which cells over-index)
  - drivers of negativity: lift of each segment, channel, place, language and narrative, with Wilson intervals
  - daily series with robust (median/MAD) anomaly days, narrative and outlet tables, hashtags, and the words
    that separate negative from positive mentions (log-odds with an informative Dirichlet prior)
  - plain statements generated from those numbers
Filters (channel, media, segment, geography, language, narrative, tone) are applied before any of it.
Works with pandas 1.4+ and scipy 1.9+.
"""
import json
import math
import re
import sys
import warnings
from collections import Counter

import numpy as np
import pandas as pd
from scipy import stats

NEG, POS = -0.15, 0.15
warnings.filterwarnings("ignore")

STOP = set("""a an and are as at be been but by for from has have had he her his i in into is it its of on or our she that the their them they this
to was were will with would can could should may might not no yes do does did about after before over under than then there these those which who
whom what when where why how also more most new said says say just only very up out off all any some such per via amid against between during while
you your we us my me so if like get got one two three amp http https www com rt via now today news video watch""".split())


def clean(o):
    """JSON-safe: NaN and infinities become null, numpy scalars become Python numbers."""
    if isinstance(o, dict):
        return {str(k): clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean(v) for v in o]
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.floating, float)):
        f = float(o)
        return None if math.isnan(f) or math.isinf(f) else round(f, 4)
    if isinstance(o, (np.bool_,)):
        return bool(o)
    return o


def wilson(k, n, z=1.96):
    if n == 0:
        return (None, None)
    p = k / n
    d = 1 + z * z / n
    c = p + z * z / (2 * n)
    r = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return ((c - r) / d, (c + r) / d)


def tone(s):
    return np.where(s < NEG, "negative", np.where(s > POS, "positive", "neutral"))


def frame(mentions):
    df = pd.DataFrame(mentions)
    cols = {"channel": "other", "media": "earned", "platform": "", "outlet": "", "segment": "Unknown", "geo_from": None, "geo_about": None,
            "lang": "en", "narrative": None, "dated": True, "stance": "neutral", "emotion": "neutral", "text": "", "reach": 0, "credibility": 0.5, "sentiment": 0.0, "posted": None}
    for c, d in cols.items():
        if c not in df:
            df[c] = d
    df["sentiment"] = pd.to_numeric(df["sentiment"], errors="coerce").fillna(0.0).clip(-1, 1)
    df["reach"] = pd.to_numeric(df["reach"], errors="coerce").fillna(0).clip(lower=0)
    df["credibility"] = pd.to_numeric(df["credibility"], errors="coerce").fillna(0.5).clip(0, 1)
    df["posted"] = pd.to_datetime(pd.to_numeric(df["posted"], errors="coerce"), unit="ms", utc=True).dt.tz_convert("Asia/Kolkata")
    # Undated items (AI answers, the search page) carry no time and stay out of every time-based measure.
    df["dated"] = df["dated"].fillna(True).astype(bool)
    df.loc[~df["dated"], "posted"] = pd.NaT
    df["day"] = df["posted"].dt.strftime("%Y-%m-%d")
    df["tone"] = tone(df["sentiment"].values)
    df["neg"] = (df["tone"] == "negative").astype(int)
    df["pos"] = (df["tone"] == "positive").astype(int)
    # A mention's weight: how many people it plausibly reached, and how much its source is trusted.
    df["w"] = (1 + np.log1p(df["reach"])) * (0.5 + df["credibility"])
    df["geo"] = df["geo_about"].fillna(df["geo_from"])
    df["narrative"] = df["narrative"].fillna("Unassigned")
    # Romanised Indian languages (hi-Latn: Hinglish) stay distinct from the script form.
    lg = df["lang"].fillna("en").astype(str).str.lower()
    df["lang"] = np.where(lg.str.endswith("-latn"), lg, lg.str.split("-").str[0])
    for c in ["channel", "media", "segment", "lang", "stance", "emotion", "outlet", "platform"]:
        df[c] = df[c].fillna("Unknown").astype(str)
    return df


def apply_filters(df, f):
    if not f:
        return df
    keys = {"channel": "channel", "media": "media", "segment": "segment", "geo": "geo", "lang": "lang", "narrative": "narrative", "tone": "tone", "platform": "platform"}
    for k, col in keys.items():
        v = f.get(k)
        if v:
            v = v if isinstance(v, list) else [v]
            df = df[df[col].isin(v)]
    return df


def options(df):
    out = {}
    for k, col in [("channel", "channel"), ("media", "media"), ("segment", "segment"), ("geo", "geo"), ("lang", "lang"), ("narrative", "narrative"), ("tone", "tone"), ("platform", "platform")]:
        vc = df[col].dropna().value_counts()
        out[k] = [{"value": i, "n": int(n)} for i, n in vc.items()]
    return out


def wmean(x, w):
    w = np.asarray(w, float)
    return float(np.average(x, weights=w)) if len(x) and w.sum() > 0 else 0.0


def net(df):
    if not len(df):
        return 0.0
    return float((df["w"] * (df["pos"] - df["neg"])).sum() / df["w"].sum())


def net_by(df, by):
    """Net tone per group, computed directly: groupby.apply returns a frame, not a series, when there is one group."""
    d = df.assign(_wn=df["w"] * (df["pos"] - df["neg"]))
    g = d.groupby(by)[["_wn", "w"]].sum()
    return g["_wn"] / g["w"].where(g["w"] > 0)


def scale(x):
    return float(max(0, min(100, 50 + 50 * x)))


def voice(df):
    """What others say: the subject's own posts, pages and its own ads are left out of tone and reputation.
    They stay in channel tables and visibility, where the subject's own activity is the point."""
    own = (df["media"] == "owned") | ((df["channel"] == "paid") & (df["segment"] == "Brand & PR"))
    return df[~own]


# A narrative score needs this share of what others say to be in a named narrative.
NARR_MIN = 0.30


def reputation(df, ai, kind):
    """Brand or personality: how favourably, how visibly and how credibly it is talked about."""
    comp = []
    v = voice(df)
    comp.append({"key": "sentiment", "name": "Net sentiment", "weight": 0.30, "value": scale(net(v)) if len(v) else None,
                 "how": f"Reach- and credibility-weighted share of positive minus negative mentions, across every channel, from {len(v)} mentions by others (the subject's own posts and ads are left out)."})
    news = df[df["channel"].isin(["news", "pr", "official", "blogs"]) & (df["credibility"] >= 0.6)]
    comp.append({"key": "media", "name": "Earned media quality", "weight": 0.15, "value": scale(net(news)) if len(news) >= 3 else None,
                 "how": f"Net sentiment in {len(news)} articles from established outlets (the source register's higher tiers; not a factuality rating)."})
    nar = v[v["narrative"] != "Unassigned"]
    assigned = float(nar["w"].sum() / v["w"].sum()) if len(v) and v["w"].sum() else 0.0
    if len(nar) >= 5 and assigned >= NARR_MIN:
        g = nar.assign(ws=nar["w"] * nar["sentiment"]).groupby("narrative")[["ws", "w"]].sum()
        g["s"] = g["ws"] / g["w"]
        fav = float(((g["s"] > POS) * g["w"]).sum() - ((g["s"] < NEG) * g["w"]).sum()) / float(g["w"].sum())
    else:
        fav = None
    comp.append({"key": "narrative", "name": "Narrative favourability", "weight": 0.15, "value": scale(fav) if fav is not None else None,
                 "how": f"Share of reach carried by favourable narratives minus unfavourable ones; {round(100 * assigned)}% of what others say is in a named narrative" + ("." if fav is not None else f", under the {round(100 * NARR_MIN)}% needed, so it is not measured.")})
    if ai:
        a = pd.DataFrame(ai)
        rate = float(a["mentioned"].mean())
        pos = a.loc[a["mentioned"], "position"].dropna()
        posn = float(1 - (min(pos.mean(), 10) - 1) / 9) if len(pos) else 0.0
        sent = float(a.loc[a["mentioned"], "sentiment"].fillna(0).mean()) if rate else 0.0
        comp.append({"key": "ai", "name": "AI answer standing", "weight": 0.15, "value": float(100 * (0.5 * rate + 0.25 * posn + 0.25 * (sent + 1) / 2)),
                     "how": f"Named in {round(100 * rate)}% of {len(a)} AI answers, how early it is named, and how it is described."})
    else:
        comp.append({"key": "ai", "name": "AI answer standing", "weight": 0.15, "value": None, "how": "No AI answers were collected."})
    breadth = df["channel"].nunique() / 10
    vol = math.log10(1 + df["w"].sum()) / 3.5
    comp.append({"key": "visibility", "name": "Visibility", "weight": 0.15, "value": float(100 * min(1, 0.5 * min(1, breadth) + 0.5 * min(1, vol))),
                 "how": f"Present on {df['channel'].nunique()} of 10 channel families, and the weighted volume of mentions."})
    mv = momentum(v); M = MOMENTUM_HOW
    how = ("Trend of net sentiment across the window, estimated within each channel, with a 90% interval from resampling days"
           + (f": no significant change (the interval, {M['lo']:+.2f} to {M['hi']:+.2f}, includes zero), so it counts as steady (50)." if M["how"] == "flat" else
              f": {'rising' if M['how'] == 'rising' else 'falling'} by {M['change']:+.2f} (interval {M['lo']:+.2f} to {M['hi']:+.2f}), scored on the end of the interval nearest zero." if M["how"] in ("rising", "falling") else
              "; too few dated mentions spread over enough time and channels to estimate a trend, so it is not measured."))
    comp.append({"key": "momentum", "name": "Momentum", "weight": 0.10, "value": mv, "how": how})
    return comp


# Collection that leans to the end of the window: searches and platform feeds return recent posts first, so
# a late pile-up can be how the posts were found, not how the talk grew. Set once per run by recency().
RECENCY = {"leaning": False, "stable": []}
STEADY = {"news", "pr", "official", "blogs", "websites", "owned site", "owned social", "reviews", "messages"}  # crawled or synced continuously


def recency(df, window=None):
    d = df.dropna(subset=["posted"])
    if len(d) < 20:
        return {"leaning": False, "late_share": None, "expected": 1 / 3, "n": int(len(d)), "by_channel": {}, "stable": [], "note": None}
    t0 = pd.Timestamp(window["from"], unit="ms", tz="UTC").tz_convert("Asia/Kolkata") if window and window.get("from") else d["posted"].min()
    t1 = pd.Timestamp(window["to"], unit="ms", tz="UTC").tz_convert("Asia/Kolkata") if window and window.get("to") else d["posted"].max()
    cut = t0 + (t1 - t0) * 2 / 3
    late = lambda g: float((g["posted"] > cut).mean())
    share = late(d)
    by = {c: {"late_share": late(g), "n": int(len(g))} for c, g in d.groupby("channel") if len(g) >= 10}
    # A channel collected steadily that does not lean shows the late pile-up elsewhere is collection.
    # The subject's own posts are left out of momentum, so they cannot be its check.
    stable = [c for c, v in by.items() if not c.startswith("owned") and v["late_share"] < 0.5 and (c in STEADY or v["late_share"] <= share - 0.2)]
    leaning = share >= 0.6
    note = None
    if leaning:
        note = (f"{round(100 * share)}% of dated mentions fall in the last third of the window (a third would be even): searches return recent posts first. "
                "Spikes are therefore tested against the days around them in that dense late part, and momentum is estimated within channels with an interval, so the late pile-up itself is not read as a rise.")
    return {"leaning": leaning, "late_share": share, "expected": 1 / 3, "n": int(len(d)), "by_channel": by, "stable": stable, "note": note, "cut": cut.strftime("%Y-%m-%d")}


# Momentum is the trend of net sentiment over the window, not a comparison of two halves:
#  - each mention is placed in its week; the slope of net sentiment on week is estimated WITHIN each channel
#    (channel intercepts), so a change in which channels were found is never read as a change of tone;
#  - its 90% interval comes from a bootstrap that resamples whole days (mentions on one day are not independent);
#  - a slope whose interval includes zero is measured as "no significant change" and scores 50, so day-to-day
#    fluctuation never moves the score; only a trend the data can show moves it, by the lower end of its interval;
#  - when collection leans to the end of the window, at least two channels must each have dated mentions in both
#    halves (a channel whose early posts are only the few a search still returns cannot show a trend on its own).
MOMENTUM_HOW = {"how": "none", "change": None, "lo": None, "hi": None, "weeks": None, "channels": 0}


def _trend(d, reps=400):
    # Within-channel weighted slope from per (day, channel) sums, so the day bootstrap is a matrix product.
    t0 = d["posted"].min()
    d = d.assign(t=(d["posted"] - t0).dt.total_seconds() / (7 * 86400), y=d["pos"] - d["neg"], dd=d["posted"].dt.strftime("%Y-%m-%d"))
    d = d.assign(wt=d["w"] * d["t"], wy=d["w"] * d["y"], wtt=d["w"] * d["t"] ** 2, wty=d["w"] * d["t"] * d["y"])
    cube = d.pivot_table(index="dd", columns="channel", values=["w", "wt", "wy", "wtt", "wty"], aggfunc="sum", fill_value=0)
    stat = np.stack([cube[k].values for k in ["w", "wt", "wy", "wtt", "wty"]], axis=-1)   # days x channels x 5
    def slope(T):   # T: channels x 5 totals
        W, Wt, Wy, Wtt, Wty = T[..., 0], T[..., 1], T[..., 2], T[..., 3], T[..., 4]
        ok = W > 0
        num = np.where(ok, Wty - Wt * Wy / np.where(ok, W, 1), 0).sum(-1)
        den = np.where(ok, Wtt - Wt ** 2 / np.where(ok, W, 1), 0).sum(-1)
        return num, den
    num, den = slope(stat.sum(0))
    if den <= 1e-9:
        return None
    rng = np.random.default_rng(11); nd = stat.shape[0]
    counts = rng.multinomial(nd, [1 / nd] * nd, size=reps)              # reps x days
    tot = np.tensordot(counts, stat, axes=(1, 0))                      # reps x channels x 5
    bn, bd = slope(tot); ok = bd > 1e-9
    boots = bn[ok] / bd[ok]
    lo, hi = (np.percentile(boots, [5, 95]) if len(boots) >= 50 else (None, None))
    return {"slope": float(num / den), "lo": lo, "hi": hi, "weeks": float(d["t"].max())}


MOMENTUM_FIXED = {"on": False, "value": None}


def momentum(df):
    if MOMENTUM_FIXED["on"]:
        return MOMENTUM_FIXED["value"]   # resamples of the score reuse the trend; its own interval is from resampling days
    MOMENTUM_HOW.update(how="none", change=None, lo=None, hi=None, weeks=None, channels=0)
    d = df.dropna(subset=["posted"])
    if len(d) < 20:
        return None
    span = (d["posted"].max() - d["posted"].min()).total_seconds() / 86400
    if span < 14:
        return None
    mid = d["posted"].min() + (d["posted"].max() - d["posted"].min()) / 2
    both = [c for c, g in d.groupby("channel") if (g["posted"] <= mid).sum() >= 5 and (g["posted"] > mid).sum() >= 5]
    if RECENCY["leaning"] and len(both) < 2:
        return None
    d = d[d["channel"].isin(both)] if both else d
    if not both or len(d) < 20:
        return None
    tr = _trend(d)
    if tr is None or tr["lo"] is None:
        return None
    # The change across the whole window, in net-sentiment units (-2 to 2), and its interval.
    ch, lo, hi = tr["slope"] * tr["weeks"], tr["lo"] * tr["weeks"], tr["hi"] * tr["weeks"]
    MOMENTUM_HOW.update(change=ch, lo=lo, hi=hi, weeks=tr["weeks"], channels=len(both))
    if lo <= 0 <= hi:
        MOMENTUM_HOW["how"] = "flat"
        return 50.0
    MOMENTUM_HOW["how"] = "rising" if ch > 0 else "falling"
    # Scored by the end of the interval nearest zero: the change the data can vouch for, not the point estimate.
    return scale(lo if ch > 0 else hi)


def severity(df, ai):
    """Problem: how negative, widespread, fast-growing, emotionally charged and institutionally recognised it is."""
    comp = []
    negshare = float((df["w"] * df["neg"]).sum() / df["w"].sum()) if len(df) else 0
    comp.append({"key": "negativity", "name": "Negative intensity", "weight": 0.25, "value": 100 * negshare, "how": "Weighted share of mentions that are negative about the situation."})
    ch = df["channel"].value_counts(normalize=True)
    ent = float(-(ch * np.log(ch)).sum() / math.log(10)) if len(ch) > 1 else 0
    geo = df["geo"].dropna().nunique()
    comp.append({"key": "spread", "name": "Spread", "weight": 0.20, "value": float(100 * (0.6 * min(1, ent) + 0.4 * min(1, geo / 12))),
                 "how": f"How evenly it is discussed across channels (entropy), and in how many places ({geo})."})
    d = df.dropna(subset=["posted"]).sort_values("posted")
    if RECENCY["leaning"]:
        d = d[d["channel"].isin(RECENCY["stable"])]
    accel = None
    if len(d) >= 8:
        mid = d["posted"].min() + (d["posted"].max() - d["posted"].min()) / 2
        a, b = (d["posted"] <= mid).sum(), (d["posted"] > mid).sum()
        accel = float(np.clip(math.log2((b + 1) / (a + 1)) / 2, -1, 1))
    vol = math.log10(1 + df["w"].sum()) / 3.5
    comp.append({"key": "volume", "name": "Volume and acceleration", "weight": 0.20, "value": float(100 * min(1, 0.6 * min(1, vol) + 0.4 * ((accel or 0) + 1) / 2)),
                 "how": "Weighted volume of mentions, and whether the later half of the window carries more of them."})
    heat = float(df["emotion"].isin(["anger", "fear", "sadness", "disgust"]).mean()) if len(df) else 0
    comp.append({"key": "emotion", "name": "Emotional heat", "weight": 0.15, "value": 100 * min(1, heat * 1.5), "how": "Share of mentions carrying anger, fear, sadness or disgust."})
    inst = float(df["channel"].isin(["news", "official", "pr"]).mean()) if len(df) else 0
    comp.append({"key": "institutional", "name": "Institutional attention", "weight": 0.10, "value": 100 * min(1, inst * 2), "how": "Share of mentions in news, official and press sources."})
    if ai:
        a = pd.DataFrame(ai)
        comp.append({"key": "ai", "name": "AI recognition", "weight": 0.10, "value": float(100 * a["mentioned"].mean()), "how": f"Share of {len(a)} AI answers that recognise and describe the problem."})
    else:
        comp.append({"key": "ai", "name": "AI recognition", "weight": 0.10, "value": None, "how": "No AI answers were collected."})
    return comp


# One fixed formula: a component that could not be measured counts as neutral (50) at its own weight,
# instead of the others being reweighted to fill its place. Two runs of the same subject are then scored
# the same way, and the share of the formula actually measured is reported beside the score.
NEUTRAL = 50.0


def combine(comp):
    if not any(c["value"] is not None for c in comp):
        return None
    return sum((c["value"] if c["value"] is not None else NEUTRAL) * c["weight"] for c in comp) / sum(c["weight"] for c in comp)


# The core score uses only components every run can measure, so it compares across runs, depths and subjects
# (two Jawa runs at two depths: full scores 63 and 72, core scores 68 and 71).
# Momentum is not in it: when collection leans to the end of the window it cannot be measured.
CORE = {"brand": ["sentiment", "ai", "visibility"], "personality": ["sentiment", "ai", "visibility"],
        "problem": ["negativity", "spread", "volume", "emotion", "institutional"]}


def core_of(comp, kind):
    keys = CORE.get(kind, CORE["brand"])
    have = [c for c in comp if c["key"] in keys]
    if len(have) < len(keys) or any(c["value"] is None for c in have):
        return None
    return sum(c["value"] * c["weight"] for c in have) / sum(c["weight"] for c in have)


def score_block(df, ai, kind, reps=100):
    fn = severity if kind == "problem" else lambda d, a: reputation(d, a, kind)
    comp = fn(df, ai)
    mc = next((c for c in comp if c["key"] == "momentum"), None)
    MOMENTUM_FIXED.update(on=True, value=mc["value"] if mc else None)
    s = combine(comp)
    core = core_of(comp, kind)
    lo = hi = clo = chi = None
    if len(df) >= 10:
        rng = np.random.default_rng(7)
        boots, cboots = [], []
        for _ in range(reps):
            b = df.iloc[rng.integers(0, len(df), len(df))]
            bc = fn(b, ai)
            v = combine(bc)
            if v is not None:
                boots.append(v)
            cv = core_of(bc, kind)
            if cv is not None:
                cboots.append(cv)
        if boots:
            lo, hi = np.percentile(boots, [5, 95])
        if cboots:
            clo, chi = np.percentile(cboots, [5, 95])
    MOMENTUM_FIXED.update(on=False, value=None)
    name = "Severity score" if kind == "problem" else "Reputation score"
    band = None
    if s is not None:
        band = (["Low", "Moderate", "High", "Critical"][min(3, int(s // 25))] if kind == "problem" else ["Poor", "Weak", "Fair", "Good", "Strong"][min(4, int(s // 20))])
    total = sum(c["weight"] for c in comp)
    measured = sum(c["weight"] for c in comp if c["value"] is not None) / total if total else 0
    return {"name": name, "value": s, "lo": lo, "hi": hi, "band": band, "components": comp, "n": int(len(df)),
            "measured": measured, "missing": [c["name"] for c in comp if c["value"] is None], "own": int(len(df) - len(voice(df))),
            "core": {"value": core, "lo": clo, "hi": chi, "keys": CORE.get(kind, CORE["brand"])} if core is not None else None}


def fast_r(x, y):
    """Pearson r and its two-sided p-value without scipy's per-call overhead."""
    n = len(x)
    r = float(np.corrcoef(x, y)[0, 1])
    if n < 3 or abs(r) >= 1:
        return r, 0.0
    t = r * math.sqrt((n - 2) / (1 - r * r))
    return r, float(2 * stats.t.sf(abs(t), n - 2))


def bh(ps):
    """Benjamini-Hochberg q-values (false-discovery rate) for one family of tests; None stays None."""
    idx = [i for i, p in enumerate(ps) if p is not None and not (isinstance(p, float) and math.isnan(p))]
    out = [None] * len(ps)
    if not idx:
        return out
    order = sorted(idx, key=lambda i: ps[i])
    m, prev = len(order), 1.0
    for rank in range(m, 0, -1):
        i = order[rank - 1]
        prev = min(prev, ps[i] * m / rank)
        out[i] = min(1.0, prev)
    return out


def sidak(p, k):
    """The best of k tries (lags searched) is not one test: its p-value, corrected for having picked it."""
    return None if p is None else float(1 - (1 - min(1.0, max(0.0, p))) ** k)


ALPHA = 0.05


def corr_matrix(m, method):
    cols = list(m.columns)
    r = np.full((len(cols), len(cols)), np.nan)
    p = np.full((len(cols), len(cols)), np.nan)
    for i, a in enumerate(cols):
        for j in range(i, len(cols)):
            x, y = m[a], m[cols[j]]
            ok = (x.notna() & y.notna()).values
            xv, yv = x.values[ok].astype(float), y.values[ok].astype(float)
            if ok.sum() < 5 or xv.std() == 0 or yv.std() == 0:
                continue
            # Spearman is Pearson on ranks.
            if method == "spearman":
                xv, yv = stats.rankdata(xv), stats.rankdata(yv)
            r[i, j], p[i, j] = fast_r(xv, yv)
            r[j, i], p[j, i] = r[i, j], p[i, j]
    # One family: every pair in the upper triangle.
    iu = [(i, j) for i in range(len(cols)) for j in range(i + 1, len(cols)) if not np.isnan(p[i, j])]
    qs = bh([float(p[i, j]) for i, j in iu])
    qm = np.full((len(cols), len(cols)), np.nan)
    for (i, j), qv in zip(iu, qs):
        qm[i, j] = qm[j, i] = qv
    return {"vars": cols, "r": r.tolist(), "p": p.tolist(), "q": qm.tolist(), "n": int(len(m))}


def daily(df, attention, firstparty=None):
    d = df.dropna(subset=["day"])
    if not len(d):
        return None, None
    top = d["channel"].value_counts().index[:7].tolist()
    days = pd.date_range(d["posted"].min().normalize(), d["posted"].max().normalize(), freq="D").strftime("%Y-%m-%d")
    vol = d[d["channel"].isin(top)].pivot_table(index="day", columns="channel", values="w", aggfunc="size", fill_value=0).reindex(days, fill_value=0)
    vol.columns = [f"{c} volume" for c in vol.columns]
    g = d.groupby("day")
    vol["All mentions"] = g.size().reindex(days, fill_value=0)
    vol["Net sentiment"] = net_by(d, "day").reindex(days)
    vol["Negative share"] = g["neg"].mean().reindex(days)
    vol["Reach (log)"] = np.log1p(g["reach"].sum().reindex(days, fill_value=0))
    if attention:
        a = pd.DataFrame(attention).set_index("date")["views"]
        vol["Wikipedia views"] = a.reindex(days)
    # The subject's own Search Console and GA4 (through Windsor): searches for its name, and site sessions.
    if firstparty:
        fp = pd.DataFrame(firstparty).set_index("date")
        if "brand_searches" in fp:
            vol["Brand searches"] = fp["brand_searches"].reindex(days)
        if "sessions" in fp:
            vol["Website sessions"] = fp["sessions"].reindex(days)
    return vol, top


def demand_link(vol, maxlag=3):
    """Do mentions move searches for the name and visits to the site? Day-to-day changes, best lag 0-3 days
    (mentions first), so two series that merely trend together are not reported as linked."""
    out = []
    if vol is None or len(vol) < 8:
        return out
    for col in ["Brand searches", "Website sessions"]:
        if col not in vol or vol[col].notna().sum() < 8:
            continue
        best = None
        for k in range(0, maxlag + 1):
            x, y = vol["All mentions"].diff(), vol[col].diff().shift(-k)
            ok = x.notna() & y.notna()
            if ok.sum() < 6 or x[ok].std() == 0 or y[ok].std() == 0:
                continue
            r, p = fast_r(x[ok].values, y[ok].values)
            if best is None or abs(r) > abs(best["r"]):
                best = {"series": col, "lag": k, "r": r, "p": p, "n": int(ok.sum())}
        if best:
            best["p_raw"], best["p"] = best["p"], sidak(best["p"], maxlag + 1)
            out.append(best)
    for d, qv in zip(out, bh([d["p"] for d in out])):
        d["q"], d["survives"] = qv, qv is not None and qv < ALPHA
    return out


def lagged(vol, top, maxlag=3):
    out = []
    # A series needs mentions on at least four days and eight in all, or its correlations are noise.
    names = [f"{c} volume" for c in top if f"{c} volume" in vol and (vol[f"{c} volume"] > 0).sum() >= 4 and vol[f"{c} volume"].sum() >= 8]
    if len(vol) < 8:
        return out
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            best = None
            # Day-to-day changes, not levels: two series that both trend upward correlate at every lag.
            for k in range(-maxlag, maxlag + 1):
                x, y = vol[a].diff(), vol[b].diff().shift(-k)
                ok = x.notna() & y.notna()
                if ok.sum() < 6 or x[ok].std() == 0 or y[ok].std() == 0:
                    continue
                r, p = fast_r(x[ok].values, y[ok].values)
                if best is None or abs(r) > abs(best["r"]):
                    best = {"a": a.replace(" volume", ""), "b": b.replace(" volume", ""), "lag": k, "r": r, "p": p, "n": int(ok.sum())}
            if best:
                best["p_raw"], best["p"] = best["p"], sidak(best["p"], 2 * maxlag + 1)
                out.append(best)
    # Every pair tried is in the family, including the weak ones, so dropping them does not flatter the rest.
    for d, qv in zip(out, bh([d["p"] for d in out])):
        d["q"], d["survives"] = qv, qv is not None and qv < ALPHA
    return sorted([d for d in out if abs(d["r"]) >= 0.3], key=lambda x: -abs(x["r"]))[:12]


def crosstab(df, row, col, top=10):
    d = df[[row, col]].dropna()
    if d[row].nunique() < 2 or d[col].nunique() < 2:
        return None
    keep = d[row].value_counts().index[:top]
    d = d[d[row].isin(keep)]
    t = pd.crosstab(d[row], d[col])
    if t.shape[0] < 2 or t.shape[1] < 2:
        return None
    chi2, p, dof, exp = stats.chi2_contingency(t)
    n = t.values.sum()
    v = math.sqrt(chi2 / (n * (min(t.shape) - 1))) if n else 0
    resid = (t.values - exp) / np.sqrt(np.maximum(exp, 1e-9))
    return {"row": row, "col": col, "rows": t.index.tolist(), "cols": t.columns.tolist(), "counts": t.values.tolist(),
            "rowpct": (t.div(t.sum(axis=1), axis=0)).values.tolist(), "resid": resid.tolist(), "chi2": chi2, "p": p, "dof": int(dof), "cramers_v": v, "n": int(n)}


def drivers(df):
    base = df["neg"].mean() if len(df) else 0
    out = []
    if base <= 0 or base >= 1:
        return out
    # Emotion is left out: anger and sadness are negative by definition, so their "lift" says nothing.
    dims = [("channel", "Channel"), ("segment", "Audience"), ("geo", "Place"), ("lang", "Language"), ("narrative", "Narrative"), ("media", "Media type")]
    # Platform only where it splits a channel (social into Facebook, Instagram and the rest).
    if (df["platform"] != df["channel"]).any():
        dims.append(("platform", "Platform"))
    seen = set()
    for dim, label in dims:
        for v, g in df.groupby(dim):
            if len(g) < 5 or v in ("Unknown", "Unassigned", None):
                continue
            # The same mentions under another name (Reddit the channel and reddit the platform) are listed once.
            key = frozenset(g.index)
            if key in seen:
                continue
            seen.add(key)
            k, n = int(g["neg"].sum()), len(g)
            rest = df[df[dim] != v]
            p = None
            if len(rest) >= 5:
                t = [[k, n - k], [int(rest["neg"].sum()), len(rest) - int(rest["neg"].sum())]]
                p = stats.fisher_exact(t)[1] if min(min(t[0]), min(t[1])) < 5 else stats.chi2_contingency(t)[1]
            lo, hi = wilson(k, n)
            out.append({"dim": label, "value": v, "n": n, "neg": k / n, "lo": lo, "hi": hi, "lift": (k / n) / base if base else None, "p": p,
                        "sentiment": float(g["sentiment"].mean())})
    # One family: every group tested against the rest.
    for d, qv in zip(out, bh([d["p"] for d in out])):
        d["q"], d["survives"] = qv, qv is not None and qv < ALPHA
    return sorted(out, key=lambda x: -(x["lift"] or 0))


# A spike is a day the data can vouch for, not a fluctuation:
#  1. its baseline is local: the 15 days around it (the day itself left out), and when collection leans to the end of
#     the window, only days in that dense late part, so the late pile-up of recent search results is the baseline,
#     not a spike, and the empty early days do not make every late day look high;
#  2. the excess is tested with an overdispersed Poisson z whose dispersion is measured on those same days, so a
#     bursty series makes bursts look normal; the days' p-values are corrected together (Benjamini-Hochberg);
#  3. it must be large in itself: at least 8 mentions and 2.5 times the baseline;
#  4. it must be broad: at least two channels with 2 or more mentions each, and no channel above three quarters of
#     the day, so one thread or one video's comments is not a spike of public attention.
# Days that fail any of these are listed as fluctuations and never stated as findings.
def anomalies(vol, df):
    if vol is None or len(vol) < 10:
        return []
    s = vol["All mentions"].astype(float); days = list(s.index)
    cut = RECENCY.get("cut") if RECENCY["leaning"] else None
    exp_, z_, ps = [], [], []
    for k, day in enumerate(days):
        lo, hi = max(0, k - 7), min(len(days), k + 8)
        idx = [i for i in range(lo, hi) if i != k and (cut is None or day <= cut or days[i] > cut)]
        if cut and day > cut and len(idx) < 5:
            idx = [i for i in range(len(days)) if i != k and days[i] > cut]
        base = s.iloc[idx] if idx else s.drop(day)
        m = max(float(base.median()), float(base.mean()) * 0.5, 0.5)
        phi = max(1.0, float(base.var(ddof=1)) / max(float(base.mean()), 0.5)) if len(base) > 2 else 1.0
        zz = (float(s.iloc[k]) - m) / math.sqrt(m * phi)
        exp_.append(m); z_.append(zz); ps.append(float(stats.norm.sf(zz)))
    q = bh(ps)
    out = []
    for k, day in enumerate(days):
        n = int(s.iloc[k])
        if n < 8 or n < 2.5 * exp_[k] or z_[k] < 2:
            continue
        g = df[df["day"] == day].sort_values("w", ascending=False)
        chs = g["channel"].value_counts()
        broad = int((chs >= 2).sum()) >= 2 and float(chs.iloc[0]) / max(1, n) <= 0.75   # no single channel carries over three quarters
        sig = q[k] is not None and q[k] < ALPHA
        out.append({"day": day, "n": n, "expected": float(exp_[k]), "ratio": float(n / exp_[k]), "z": float(z_[k]), "q": q[k], "broad": broad, "confirmed": bool(sig and broad),
                    "net": net(g), "top": g.loc[g["channel"] != "messages", "text"].head(1).str.slice(0, 220).tolist(), "channels": chs.head(3).to_dict(),
                    "why": None if sig and broad else ("not significant against the days around it once every day is tested together" if not sig else "carried by a single channel")})
    return sorted(out, key=lambda a: (not a["confirmed"], -a["z"]))


# How many mentions by others the score needs. The sentiment part (30% of the score) is a weighted net share; its
# 90% half-width is 50 * 1.645 * sqrt(v / n_eff), where v = p+ + p- - (p+ - p-)^2 and n_eff is Kish's effective size
# under the reach weights. The target is +-5 points on that part and a whole-score range no wider than 10; the
# mentions needed are scaled back from effective to actual by the design effect, with a floor of 100.
SAMPLE_TARGET = 5.0


def sufficiency(df, sc):
    v = voice(df)
    if not len(v):
        return None
    w = v["w"].astype(float)
    n = int(len(v)); neff = float(w.sum() ** 2 / (w ** 2).sum()) if (w ** 2).sum() > 0 else float(n)
    pp = float((w * v["pos"]).sum() / w.sum()); pn = float((w * v["neg"]).sum() / w.sum())
    var1 = max(pp + pn - (pp - pn) ** 2, 0.05)
    half = 50 * 1.645 * math.sqrt(var1 / max(neff, 1))
    deff = n / max(neff, 1)
    need_sent = math.ceil((50 * 1.645) ** 2 * var1 / SAMPLE_TARGET ** 2 * deff)
    width = (sc["hi"] - sc["lo"]) if sc.get("lo") is not None else None
    need_range = math.ceil(n * (width / 10) ** 2) if width and width > 10 else 0
    need = max(100, need_sent, need_range)
    return {"n": n, "n_eff": round(neff, 1), "design_effect": round(deff, 2), "half_width": round(half, 1), "target": SAMPLE_TARGET,
            "needed": need, "deficit": max(0, need - n), "met": n >= need}


WORD = re.compile(r"[a-z][a-z'\-]{2,}")


def words_by_tone(df, top=15):
    """Words that separate negative from positive mentions: log-odds ratio with an informative Dirichlet prior (Monroe, Colaresi and Quinn 2008)."""
    neg = Counter(w for t in df.loc[df["tone"] == "negative", "text"] for w in WORD.findall(str(t).lower()) if w not in STOP)
    pos = Counter(w for t in df.loc[df["tone"] == "positive", "text"] for w in WORD.findall(str(t).lower()) if w not in STOP)
    if sum(neg.values()) < 20 or sum(pos.values()) < 20:
        return None
    allc = neg + pos
    a0 = sum(allc.values())
    n1, n2 = sum(neg.values()), sum(pos.values())
    res = []
    for w, c in allc.items():
        if c < 3:
            continue
        aw = c / a0 * 500
        y1, y2 = neg.get(w, 0), pos.get(w, 0)
        d = math.log((y1 + aw) / (n1 + 500 - y1 - aw)) - math.log((y2 + aw) / (n2 + 500 - y2 - aw))
        var = 1 / (y1 + aw) + 1 / (y2 + aw)
        res.append((w, d / math.sqrt(var), y1, y2))
    res.sort(key=lambda x: x[1])
    return {"negative": [{"word": w, "z": z, "neg": a, "pos": b} for w, z, a, b in res[::-1][:top] if z > 1.96],
            "positive": [{"word": w, "z": -z, "neg": a, "pos": b} for w, z, a, b in res[:top] if z < -1.96]}


TAG = re.compile(r"#([\wऀ-෿]{2,40})", re.U)


def hashtags(df, top=20):
    rows = []
    for _, r in df.iterrows():
        for t in set(TAG.findall(str(r["text"]))):
            rows.append((t.lower(), r["sentiment"], r["channel"], r["reach"]))
    if not rows:
        return []
    h = pd.DataFrame(rows, columns=["tag", "s", "ch", "reach"])
    g = h.groupby("tag").agg(n=("s", "size"), sentiment=("s", "mean"), reach=("reach", "sum"), channels=("ch", lambda x: x.value_counts().head(3).to_dict()))
    return [{"tag": "#" + i, **r} for i, r in g.sort_values("n", ascending=False).head(top).to_dict("index").items()]


def table(df, by, top=15, label=None):
    if not len(df):
        return []
    g = df.groupby(by)
    t = pd.DataFrame({"n": g.size(), "reach": g["reach"].sum(), "sentiment": g["sentiment"].mean(), "negative": g["neg"].mean(), "positive": g["pos"].mean(),
                      "net": net_by(df, by), "share": g.size() / len(df), "credibility": g["credibility"].mean()})
    t = t.sort_values(["n", "reach"], ascending=False).head(top)
    return [{"key": k, **v} for k, v in t.to_dict("index").items()]


def narratives(df, defs):
    out = []
    lab = {d.get("id"): d for d in defs or []}
    d0 = df.dropna(subset=["posted"])
    t1 = d0["posted"].min() + (d0["posted"].max() - d0["posted"].min()) * 2 / 3 if len(d0) else None
    for k, g in df.groupby("narrative"):
        meta = lab.get(k, {})
        late = int((g["posted"] > t1).sum()) if t1 is not None else 0
        out.append({"id": k, "label": meta.get("label", k), "thesis": meta.get("thesis"), "source": meta.get("source", "story"), "n": int(len(g)), "share": len(g) / len(df), "reach": float(g["reach"].sum()),
                    "sentiment": float(g["sentiment"].mean()), "net": net(g), "negative": float(g["neg"].mean()), "channels": g["channel"].value_counts().head(5).to_dict(),
                    "geo": g["geo"].value_counts().head(3).to_dict(), "segments": g["segment"].value_counts().head(3).to_dict(), "late_share": late / len(g),
                    "sample": g[g["channel"] != "messages"].sort_values("w", ascending=False)["text"].head(2).str.slice(0, 220).tolist()})
    return sorted(out, key=lambda x: -x["n"])


def narrative_coverage(df):
    """How much of the talk the narratives cover: shown beside every narrative chart."""
    v = df[df["channel"] != "ai"]
    if not len(v):
        return None
    un = v["narrative"] == "Unassigned"
    return {"assigned": float(1 - un.mean()), "unassigned": float(un.mean()), "unassigned_n": int(un.sum()), "n": int(len(v)),
            "unassigned_reach": float(v.loc[un, "w"].sum() / v["w"].sum()) if v["w"].sum() else None}


def ai_block(ai):
    if not ai:
        return None
    a = pd.DataFrame(ai)
    for c in ["position", "sentiment"]:
        if c not in a:
            a[c] = np.nan
    eng = []
    for e, g in a.groupby("engine"):
        m = g[g["mentioned"]]
        eng.append({"engine": e, "answers": int(len(g)), "mention_rate": float(g["mentioned"].mean()), "position": float(m["position"].mean()) if len(m) else None,
                    "sentiment": float(m["sentiment"].mean()) if len(m) else None, "framing": m["framing"].dropna().head(3).tolist() if "framing" in m else []})
    cites = Counter(h for c in a.get("citations", pd.Series([[]] * len(a))) for h in (c or []))
    by_prompt = [{"prompt": p, "mention_rate": float(g["mentioned"].mean()), "sentiment": float(g.loc[g["mentioned"], "sentiment"].mean()) if g["mentioned"].any() else None}
                 for p, g in a.groupby("prompt_kind")]
    # Repeat runs (deeper levels ask each question again): how often an engine gives the same verdict twice.
    stab = None
    if "run" in a and a["run"].max() > 1:
        g = a.groupby(["engine", "prompt_kind"])
        multi = [x for _, x in g if len(x) > 1]
        if multi:
            same = np.mean([x["mentioned"].nunique() == 1 for x in multi])
            spread = np.nanmean([x["sentiment"].std() for x in multi if x["sentiment"].notna().sum() > 1] or [np.nan])
            stab = {"pairs": len(multi), "same_verdict": float(same), "tone_sd": None if np.isnan(spread) else float(spread), "runs": int(a["run"].max())}
    return {"engines": sorted(eng, key=lambda x: -x["mention_rate"]), "by_prompt": by_prompt, "stability": stab, "citations": [{"host": h, "n": n} for h, n in cites.most_common(15)],
            "mention_rate": float(a["mentioned"].mean()), "answers": int(len(a))}


def feature_corr(df):
    if len(df) < 20:
        return None
    f = pd.DataFrame({"Sentiment": df["sentiment"], "Reach (log)": np.log1p(df["reach"]), "Credibility": df["credibility"], "Length": df["text"].str.len().clip(upper=2000)})
    for e in ["anger", "fear", "joy", "sadness", "humour"]:
        if (df["emotion"] == e).sum() >= 3:
            f["Emotion: " + e] = (df["emotion"] == e).astype(int)
    for c in df["channel"].value_counts().index[:6]:
        f["Channel: " + c] = (df["channel"] == c).astype(int)
    for c in df["media"].value_counts().index[:4]:
        if df["media"].nunique() > 1:
            f["Media: " + c] = (df["media"] == c).astype(int)
    f = f.loc[:, f.std() > 0]
    return corr_matrix(f, "pearson")


CH = {"news": "news", "pr": "PR", "official": "official sources", "blogs": "blogs", "websites": "websites", "forums": "forums and reviews", "owned site": "its own website", "owned social": "its own social accounts", "reviews": "reviews and ratings", "messages": "messages to it",
      "social": "social posts", "comments": "comments", "video": "video", "reddit": "Reddit", "quora": "Quora", "search": "search", "paid": "paid ads", "ai": "AI answers", "podcast": "podcasts"}
DIM = {"channel": "Channel", "segment": "Audience", "geo": "Place", "lang": "Language", "narrative": "Narrative", "media": "Media type", "emotion": "Emotion", "stance": "Stance", "tone": "tone"}


def valid_ct(c):
    """Chi-square is trustworthy when most expected counts are five or more."""
    t = np.array(c["counts"], float)
    exp = np.outer(t.sum(1), t.sum(0)) / t.sum()
    return c["n"] >= 30 and (exp >= 5).mean() >= 0.8


def statements(sc, drv, lag, ct, tl, an, ai, df, kind, words, nlabel):
    out = []
    name = lambda dim, v: CH.get(v, v) if dim in ("Channel", "channel") else nlabel.get(v, v) if dim in ("Narrative", "narrative") else v
    if sc["value"] is not None:
        # Ranges first: the point estimate is one draw inside them, and is given only as the best estimate.
        if sc["lo"] is not None:
            out.append(f"{sc['name']}: between {sc['lo']:.0f} and {sc['hi']:.0f} out of 100 (90% interval; best estimate {sc['value']:.0f}, {sc['band'].lower()}), from {sc['n']} mentions.")
        else:
            out.append(f"{sc['name']}: about {sc['value']:.0f} out of 100, {sc['band'].lower()}, from only {sc['n']} mentions: too few for an interval, so treat it as a rough indication.")
        if sc.get("core"):
            c = sc["core"]
            out.append(f"Core score, comparable across runs and subjects: between {c['lo']:.0f} and {c['hi']:.0f} (best estimate {c['value']:.0f}), from the parts every run measures." if c["lo"] is not None else f"Core score, comparable across runs and subjects: about {c['value']:.0f}.")
        if sc.get("missing"):
            out.append(f"The score measures {round(100 * sc['measured'])}% of its formula: {', '.join(m.lower() for m in sc['missing'])} could not be measured and count as neutral (50), so read it with that in mind.")
        if sc.get("own"):
            out.append(f"Tone and reputation leave out the subject's own {sc['own']} posts, pages and ads; they count in visibility and in the channel tables.")
        comp = [c for c in sc["components"] if c["value"] is not None]
        if comp:
            lo = min(comp, key=lambda c: c["value"]) if kind != "problem" else max(comp, key=lambda c: c["value"])
            out.append(f"{'Weakest' if kind != 'problem' else 'Strongest driver'}: {lo['name'].lower()} at {lo['value']:.0f}.")
    # Only findings that survive the false-discovery correction (Benjamini-Hochberg, q < 0.05) are stated.
    fmtq = lambda qv: "< 0.01" if qv < 0.01 else "= " + format(qv, ".2f")
    sig = [d for d in drv if d.get("survives") and d["lift"] and d["lift"] >= 1.3]
    for d in sig[:4]:
        out.append(f"{d['dim']} '{name(d['dim'], d['value'])}' is unusually negative: {round(100 * d['neg'])}% negative against {round(100 * df['neg'].mean())}% overall ({d['lift']:.1f} times, q {fmtq(d['q'])} after correcting for {len([x for x in drv if x['p'] is not None])} comparisons, n {d['n']}).")
    calm = [d for d in drv if d.get("survives") and d["lift"] is not None and d["lift"] <= 0.6]
    for d in calm[:2]:
        out.append(f"{d['dim']} '{name(d['dim'], d['value'])}' is markedly less negative: {round(100 * d['neg'])}% negative (n {d['n']}).")
    for l in lag[:3]:
        if l["r"] < 0:
            continue
        if l.get("survives") and l["lag"] != 0:
            lead, follow = (l["a"], l["b"]) if l["lag"] > 0 else (l["b"], l["a"])
            lead, follow = CH.get(lead, lead), CH.get(follow, follow)
            out.append(f"{lead[0].upper() + lead[1:]} moves first: day-to-day changes in {follow} follow it by {abs(l['lag'])} day{'s' if abs(l['lag']) > 1 else ''} (r {l['r']:.2f}, q {l['q']:.3f}, {l['n']} days).")
        elif l.get("survives"):
            a, b = CH.get(l["a"], l["a"]), CH.get(l["b"], l["b"])
            out.append(f"{a[0].upper() + a[1:]} and {b} rise and fall on the same days (r {l['r']:.2f}, q {l['q']:.3f}).")
    for c in ct:
        if c and c.get("survives") and c["cramers_v"] >= 0.15:
            i, j = np.unravel_index(np.argmax(np.array(c["resid"])), np.array(c["resid"]).shape)
            out.append(f"{DIM.get(c['row'], c['row'])} and {DIM.get(c['col'], c['col']).lower()} are linked (Cramer's V {c['cramers_v']:.2f}, q {c['q']:.3f}): '{name(c['row'], c['rows'][i])}' over-indexes on '{name(c['col'], c['cols'][j])}'.")
    if tl is not None and len(tl) >= 3 and tl["All mentions"].max() >= 3:
        pk = tl["All mentions"].idxmax()
        out.append(f"Busiest day: {pk}, with {int(tl['All mentions'].max())} mentions.")
    conf = [a for a in an if a.get("confirmed")]
    for a in conf[:2]:
        out.append(f"Spike on {a['day']}: {a['n']} mentions against about {a['expected']:.0f} on the days around it ({a['ratio']:.1f} times, q {fmtq(a['q'])} after testing every day, across {len(a['channels'])} channels).")
    fl = [a for a in an if not a.get("confirmed")]
    if fl:
        out.append("Not spikes to act on: " + "; ".join(f"{a['day']} ({a['n']} mentions, {a['why']})" for a in fl[:3]) + ".")
    M = MOMENTUM_HOW
    if M["how"] == "flat":
        out.append(f"Momentum: no significant change in tone across the window (change {M['change']:+.2f} on a -2 to 2 scale, 90% interval {M['lo']:+.2f} to {M['hi']:+.2f}, within {M['channels']} channels); treat ups and downs between days as noise.")
    elif M["how"] in ("rising", "falling"):
        out.append(f"Momentum: tone is {M['how']} across the window by {M['change']:+.2f} on a -2 to 2 scale (90% interval {M['lo']:+.2f} to {M['hi']:+.2f}, within {M['channels']} channels), a trend the data can vouch for.")
    if ai:
        best = ai["engines"][0] if ai["engines"] else None
        worst = ai["engines"][-1] if ai["engines"] else None
        out.append(f"AI engines name it in {round(100 * ai['mention_rate'])}% of {ai['answers']} answers" + (f"; most often {best['engine']} ({round(100 * best['mention_rate'])}%), least {worst['engine']} ({round(100 * worst['mention_rate'])}%)." if best and worst and best is not worst else "."))
    if ai:
        disc = next((b for b in ai.get("by_prompt", []) if b["prompt"] == "discovery"), None)
        if disc is not None:
            n_eng = len(ai["engines"])
            out.append(f"Unprompted AI visibility: asked for the best in its category without being given the name, the engines named it in {round(100 * disc['mention_rate'])}% of answers" + (" — it is missing from AI recommendations." if disc["mention_rate"] == 0 else "."))
    if ai and ai.get("stability"):
        st = ai["stability"]
        out.append(f"AI answers are {'stable' if st['same_verdict'] >= 0.85 else 'unstable'}: asked the same question {st['runs']} times, an engine gave the same verdict in {round(100 * st['same_verdict'])}% of {st['pairs']} cases" + (f" (tone varied by {st['tone_sd']:.2f} on a -1 to 1 scale)." if st.get("tone_sd") is not None else "."))
    if words and words.get("negative"):
        out.append("Words that mark negative mentions: " + ", ".join(w["word"] for w in words["negative"][:6]) + ".")
    return out


def main():
    inp = json.load(sys.stdin)
    kind = inp.get("type", "brand")
    full = frame(inp.get("mentions") or [])
    opts = options(full) if len(full) else {}
    df = apply_filters(full, inp.get("filters") or {})
    ai = inp.get("ai") or []
    if not len(df):
        print(json.dumps(clean({"empty": True, "options": opts, "total": int(len(full))})))
        return
    rc = recency(df, inp.get("window"))
    RECENCY.update(leaning=rc["leaning"], stable=rc["stable"], cut=rc.get("cut"))
    sc = score_block(df, ai, kind)
    vol, top = daily(df, inp.get("attention"), inp.get("firstparty"))
    ct = [crosstab(df, "channel", "tone"), crosstab(df, "segment", "tone"), crosstab(df, "geo", "tone"), crosstab(df, "narrative", "channel"),
          crosstab(df, "lang", "tone"), crosstab(df, "media", "tone"), crosstab(df, "emotion", "channel"), crosstab(df, "segment", "stance")]
    ct = [c for c in ct if c]
    # One family: the eight crosstabs. A table whose chi-square is not trustworthy does not survive either.
    for c, qv in zip(ct, bh([c["p"] for c in ct])):
        c["q"], c["survives"] = qv, qv is not None and qv < ALPHA and valid_ct(c)
    vdf = voice(df)
    drv = drivers(vdf)
    lag = lagged(vol, top) if vol is not None else []
    an = anomalies(vol, df)
    aib = ai_block(ai)
    words = words_by_tone(df)
    series = None
    if vol is not None:
        sv = vol.copy()
        sv["Net sentiment (3-day)"] = sv["Net sentiment"].rolling(3, min_periods=1).mean()
        series = {"days": sv.index.tolist(), "cols": {c: sv[c].tolist() for c in sv.columns}}
    out = {
        "type": kind, "total": int(len(full)), "n": int(len(df)), "filters": inp.get("filters") or {}, "options": opts,
        "score": sc,
        # Tone is what others say; the subject's own posts and ads are left out (and counted in "own").
        "tone": {"positive": float(vdf["pos"].mean()), "negative": float(vdf["neg"].mean()), "neutral": float(1 - vdf["pos"].mean() - vdf["neg"].mean()), "net": net(vdf), "own": int(len(df) - len(vdf)),
                 "mean": float(vdf["sentiment"].mean()) if len(vdf) else 0.0},
        "by": {k: table(df, k, top=12) for k in ["channel", "media", "platform", "segment", "geo", "lang", "emotion", "stance", "outlet"]},
        "share_of_voice": {k: (df.groupby(k)["w"].sum() / df["w"].sum()).sort_values(ascending=False).head(12).to_dict() for k in ["channel", "media", "segment"]},
        "narratives": narratives(df, inp.get("narratives")),
        "crosstabs": ct, "recency": rc, "narrative_coverage": narrative_coverage(df), "alpha": ALPHA,
        "corr": {"daily_pearson": corr_matrix(vol, "pearson") if vol is not None and len(vol) >= 5 else None,
                 "daily_spearman": corr_matrix(vol, "spearman") if vol is not None and len(vol) >= 5 else None,
                 "features": feature_corr(df)},
        "lagged": lag, "demand": demand_link(vol), "drivers": drv[:40], "series": series, "anomalies": an, "ai": aib, "words": words, "hashtags": hashtags(df),
        "voices": table(df[df["outlet"].str.startswith("@")], "outlet", top=12),
    }
    out["sample"] = sufficiency(df, sc)
    nlabel = {n.get("id"): n.get("label") for n in inp.get("narratives") or []}
    out["statements"] = statements(sc, drv, lag, out["crosstabs"], vol, an, aib, vdf, kind, words, nlabel)
    for d in out["demand"]:
        what = "searches for the name" if d["series"] == "Brand searches" else "visits to the website"
        when = "the same day" if d["lag"] == 0 else f"{d['lag']} day{'s' if d['lag'] > 1 else ''} later"
        if d.get("survives") and abs(d["r"]) >= 0.3:
            out["statements"].append(f"Days with more mentions were followed by {'more' if d['r'] > 0 else 'fewer'} {what} {when} (r = {d['r']:.2f}, q = {d['q']:.3f}, {d['n']} days), from the subject's own data.")
        else:
            out["statements"].append(f"Mention volume did not move {what} in a way the {d['n']} days can show (best r = {d['r']:.2f}, p = {d['p']:.2f}).")
    if rc["note"]:
        out["statements"].append(rc["note"])
    nc = out["narrative_coverage"]
    if nc and nc["unassigned"] >= 0.3 and out["narratives"]:
        out["statements"].append(f"{round(100 * nc['unassigned'])}% of mentions ({nc['unassigned_n']}) belong to no named narrative; narrative shares are of the rest.")
    hid = sum(1 for d in drv if d["p"] is not None and d["p"] < ALPHA and not d.get("survives")) + sum(1 for l in lag if l["p_raw"] < ALPHA and not l.get("survives")) + sum(1 for c in ct if c["p"] < ALPHA and not c.get("survives"))
    if hid:
        out["statements"].append(f"{hid} result{'s' if hid > 1 else ''} with p under 0.05 did not survive the correction for testing many things at once and {'are' if hid > 1 else 'is'} not reported as findings.")
    sm = out["sample"]
    if sm:
        out["statements"].insert(1, f"Sample: {sm['n']} mentions by others ({sm['n_eff']:.0f} effective after reach weighting) put the sentiment part within about +-{sm['half_width']:.0f} points; " + ("enough for the +-5 target." if sm["met"] else f"+-5 needs about {sm['needed']}, so {sm['deficit']} more."))
    if len(df) < 60:
        out["statements"].append(f"Read these with care: {len(df)} mentions is a small base, so intervals are wide and only large differences reach significance.")
    print(json.dumps(clean(out)))


if __name__ == "__main__":
    main()
