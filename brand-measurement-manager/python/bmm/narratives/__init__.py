"""bmm.narratives — which communication narratives work, and where (slice B2).

Commands
  narratives_classify   each distinct ad message → theme (rules, then nearest neighbours), hook, offer, tone, call to
                        action, and emergent sub-themes inside a theme (TF-IDF + KMeans, k by silhouette)
  narratives_verdicts   theme × platform against the platform's other themes in the same funnel stage, with intervals
  narratives_fatigue    weekly CTR per narrative and the robust (Theil–Sen) slope
  narratives_demo_check does the demo show a narrative that works on one platform and not on another?

A verdict is never given on thin data: the minimums are in MINIMUMS and are returned with every result.
"""
import datetime
import math
import re

from bmm.util import log, safe_div

THEMES = ["price_value", "offer_urgency", "product_feature", "performance_quality", "trust_proof", "emotion_story", "lifestyle_identity", "problem_solution",
          "innovation_new", "sustainability_purpose", "convenience_service", "community_social", "education_howto", "brand_legacy", "other"]
# bmm.tagging's taxonomy → ours. price_offer is split by whether the message carries an offer or urgency.
_FROM_TAGGING = {
    "finance_emi": "price_value", "savings": "price_value", "exchange_upgrade": "offer_urgency", "festive_seasonal": "offer_urgency",
    "performance": "performance_quality", "features_tech": "product_feature", "trial_demo": "convenience_service", "availability_network": "convenience_service",
    "sustainability": "sustainability_purpose", "quality_trust": "trust_proof", "launch_new": "innovation_new", "social_proof": "community_social",
}
_OWN = {
    "emotion_story": [r"\bstory\b", r"\bjourney\b", r"\bway home\b", r"\bfamily\b", r"\blove\b", r"\bdream", r"\bmemor", r"\bfeel(?:ing)?\b", r"\btogether\b", r"\bheart\b", r"\bdil\b", r"\bquiet is\b"],
    "lifestyle_identity": [r"\bpov\b", r"\bcollege\b", r"\bcampus\b", r"\bstyle\b", r"\bvibe\b", r"\bcolou?rs?\b", r"\bstatement\b", r"\bcouldn'?t be us\b", r"\byour first\b", r"\blifestyle\b", r"\bweekend\b", r"\bmade for (?:you|the)\b"],
    "problem_solution": [r"\btired of\b", r"\bno more\b", r"\bsay goodbye\b", r"\bstop(?:ped)? (?:paying|counting|worrying|waiting)", r"\bstill (?:thinking|paying|waiting)\b", r"\bcomparing\b", r"\bpetrol at\b", r"\bproblem\b",
                         r"\bsolution\b", r"\bworr(?:y|ied)\b", r"\bhassle", r"\bpays for itself\b"],
    "education_howto": [r"\bhow to\b", r"\bhere'?s how\b", r"\bhow it works\b", r"\b(?:\d|two|three|four|five) (?:easy |simple )?steps\b", r"\bguide\b", r"\bexplained\b", r"\blearn\b", r"\btips\b", r"\bwe (?:rode|tested|tried)\b", r"\bkaise\b"],
    "brand_legacy": [r"\bsince \d{4}\b", r"\blegacy\b", r"\bheritage\b", r"\bofficial (?:site|store|page)\b", r"®", r"\bmade in india\b", r"\byears of\b", r"\bproud\b", r"\biconic\b", r"\bthe original\b"],
    "convenience_service": [r"\bdoorstep\b", r"\bto your door\b", r"\bhome delivery\b", r"\bin \d+ minutes?\b", r"\beasy\b", r"\bhassle[- ]free\b", r"\b24[x/]7\b", r"\bonline booking\b"],
    "innovation_new": [r"\bis here\b", r"\bmeet the\b", r"\bfirst[- ]ever\b", r"\bnext[- ]gen", r"\bthe new\b", r"\binnovat"],
    "performance_quality": [r"\bquiet\b", r"\bquick\b", r"\bone charge\b", r"\bsmooth\b", r"\bcharged for\b", r"\bride till\b"],
    "community_social": [r"^[\"“][^\"”]{6,}[\"”]\s*[—–-]\s*\w+", r"[—–]\s*(?-i:[A-Z][a-z]+,\s*[A-Z])", r"\bowners? (?:say|club)\b", r"\bcommunity\b", r"\bjoin (?:the|\d)", r"\briders like you\b"],
    "price_value": [r"\bfrom ₹", r"₹\s?[\d,.]+\s?(?:a|per) (?:month|km|day)", r"\bfor less\b", r"\baffordable\b", r"\bbudget\b", r"\blakh\b"],
    "offer_urgency": [r"\b(?:today|now) only\b", r"\blimited\b", r"\bhurry\b", r"\bends? (?:soon|today)\b", r"\bfree (?:test ride|helmet|charger|accessor)", r"₹\s?[\d,.]+\s*off\b"],
    "trust_proof": [r"\bcertified\b", r"\btested\b", r"\bproven\b", r"\bguarantee"],
}
_OWN_RX = dict((k, [re.compile(p, re.I) for p in v]) for k, v in _OWN.items())
_URGENT = re.compile(r"\b(?:hurry|limited|last (?:few|chance|day)|ends? (?:soon|today|tonight|on)|only till|today only|offer valid|don'?t miss|while stocks)\b|\boff\b|\bcashback\b|\bbonus\b|\bdiscount", re.I)
_CTA = [
    ("Book", re.compile(r"\b(?:book|reserve|pre[- ]?book|schedule)\b", re.I)),
    ("Buy", re.compile(r"\b(?:buy|shop|order|own (?:it|one|yours))\b", re.I)),
    ("Get the offer", re.compile(r"\b(?:get (?:₹|your|it|flat|up)|claim|avail|redeem|exchange your|grab)\b", re.I)),
    ("Try it", re.compile(r"\b(?:try|ride it|test[- ]?ride|test[- ]?drive|demo|experience it)\b", re.I)),
    ("Learn more", re.compile(r"\b(?:learn more|know more|see (?:the|how|why)|discover|explore|compare|find out|here'?s how|watch)\b", re.I)),
    ("Sign up", re.compile(r"\b(?:sign up|register|subscribe|join)\b", re.I)),
    ("Contact", re.compile(r"\b(?:call|whatsapp|visit (?:us|your|a)|enquire|talk to)\b", re.I)),
]
_STOP = set("the a an and or of to in on for with your you our we is are it its this that at by from be as us one all new now get".split())

MINIMUMS = {"impressions": 5000, "events": 50, "conversions": 30, "sessions": 200, "days_for_bootstrap": 8, "material_change": 0.05, "fatigue_weeks": 6, "fatigue_weekly_impressions": 1000, "sub_theme_messages": 8}
STAGES = ["awareness", "consideration", "conversion", "retargeting"]
# metric → (numerator, denominator, higher is better, minimum on the numerator, minimum on the denominator, label, kind)
METRICS = {
    "ctr": ("clicks", "impressions", True, "events", "impressions", "Click-through rate", "rate"),
    "view_rate": ("video_views", "impressions", True, "events", "impressions", "View rate", "rate"),
    "engagement_rate": ("engagements", "impressions", True, "events", "impressions", "Engagement rate", "rate"),
    "cvr": ("conversions", "clicks", True, "conversions", None, "Conversion rate", "rate"),
    "cpa": ("spend", "conversions", False, None, "conversions", "Cost per conversion", "cost"),
    "engaged_session_rate": ("engaged_sessions", "sessions", True, None, "sessions", "Engaged-session rate", "rate"),
    "cost_per_engaged_session": ("spend", "engaged_sessions", False, None, "sessions", "Cost per engaged session", "cost"),
}
PRIMARY = {"awareness": ["view_rate", "engagement_rate"], "consideration": ["ctr", "engaged_session_rate"], "conversion": ["cvr", "cpa"], "retargeting": ["cvr", "cpa"], "": ["ctr", "cvr"]}
SUMS = ["spend", "impressions", "clicks", "link_clicks", "conversions", "video_views", "engagements", "sessions", "engaged_sessions"]


# ───────────── classification ─────────────
def theme_scores(text):
    """Distinct lexicon patterns that hit, per theme of our taxonomy."""
    from bmm import tagging
    out = {}
    for k, n in tagging.theme_scores(text).items():
        if k == "price_offer":
            key = "offer_urgency" if (tagging.offer_of(text) or _URGENT.search(text)) else "price_value"
        else:
            key = _FROM_TAGGING.get(k)
        if key:
            out[key] = out.get(key, 0) + n
    for k, rxs in _OWN_RX.items():
        n = sum(1 for rx in rxs if rx.search(text))
        if n:
            out[k] = out.get(k, 0) + n
    return out


def rule_theme(text):
    """→ (theme | None, confidence, tied themes). Sure when one theme leads by at least one pattern."""
    sc = theme_scores(text)
    if not sc:
        return None, 0.0, []
    ranked = sorted(sc.items(), key=lambda kv: (-kv[1], THEMES.index(kv[0])))
    top, s1 = ranked[0]
    s2 = ranked[1][1] if len(ranked) > 1 else 0
    if s1 - s2 >= 1:
        return top, min(0.97, 0.6 + 0.08 * s1 + 0.07 * (s1 - s2)), []
    return top, 0.45, [k for k, v in ranked if v == s1]


def cta_of(text):
    for name, rx in _CTA:
        if rx.search(text):
            return name
    return "None"


def _tfidf(texts, max_df=1.0):
    from sklearn.feature_extraction.text import TfidfVectorizer
    vec = TfidfVectorizer(ngram_range=(1, 2), lowercase=True, sublinear_tf=True, max_df=max_df, token_pattern=r"(?u)[a-zA-Z₹][a-zA-Z0-9₹']+|\d{2,}")
    return vec, vec.fit_transform(texts)


def _neighbour_step(texts, themes, conf, tied):
    """Messages the rules could not settle take the theme of the most similar settled messages (cosine on TF-IDF)."""
    import numpy as np
    sure = [i for i, c in enumerate(conf) if c >= 0.6]
    open_ = [i for i, c in enumerate(conf) if c < 0.6]
    moved = {}
    if len(sure) < 3 or not open_:
        return moved
    try:
        _, m = _tfidf(texts)
    except ValueError:
        return moved
    sims = (m[open_] @ m[sure].T).toarray()
    for row, i in enumerate(open_):
        best = {}
        for col, j in enumerate(sure):
            if tied[i] and themes[j] not in tied[i]:
                continue
            best[themes[j]] = max(best.get(themes[j], 0.0), float(sims[row, col]))
        if not best:
            continue
        ranked = sorted(best.items(), key=lambda kv: -kv[1])
        top, s1 = ranked[0]
        s2 = ranked[1][1] if len(ranked) > 1 else 0.0
        floor = 0.12 if tied[i] else 0.22
        if s1 >= floor and s1 - s2 >= 0.04:
            moved[i] = (top, float(min(0.85, 0.5 + s1 * 0.6)))
    _ = np
    return moved


def _sub_themes(texts, themes):
    """Emergent angles inside a theme: KMeans on TF-IDF, k chosen by silhouette. Themes with under 8 messages get none."""
    import numpy as np
    out = [""] * len(texts)
    info = {}
    by = {}
    for i, t in enumerate(themes):
        by.setdefault(t, []).append(i)
    for theme, idx in by.items():
        if theme == "other" or len(idx) < MINIMUMS["sub_theme_messages"]:
            continue
        try:
            from sklearn.cluster import KMeans
            from sklearn.metrics import silhouette_score
            vec, m = _tfidf([texts[i] for i in idx], max_df=0.6)   # a word most of the theme uses names no angle
        except Exception:
            continue
        best = None
        for k in range(2, min(6, len(idx) // 3) + 1):
            try:
                km = KMeans(n_clusters=k, n_init=10, random_state=7).fit(m)
                if len(set(km.labels_)) < 2:
                    continue
                s = float(silhouette_score(m, km.labels_, metric="cosine"))
            except Exception:
                continue
            if best is None or s > best[0] + 1e-9:
                best = (s, k, km)
        if best is None or best[0] < 0.03:
            continue
        s, k, km = best
        terms = np.array(vec.get_feature_names_out())
        labels = {}
        for c in range(k):
            order = np.argsort(-km.cluster_centers_[c])
            picked = []
            for j in order:
                term = terms[j]
                words = term.split()
                if all(w in _STOP for w in words) or any(term in p or p in term for p in picked):
                    continue
                picked.append(term)
                if len(picked) == 2:
                    break
            labels[c] = " · ".join(picked) if picked else "angle %d" % (c + 1)
        for pos, i in enumerate(idx):
            out[i] = labels[int(km.labels_[pos])]
        info[theme] = {"k": k, "silhouette": round(s, 3), "messages": len(idx)}
    return out, info


def classify(inp):
    """{items: [{key, text, preset?: {theme, method, confidence}}]}
    → {items: [{key, text, theme, sub_theme, hook, offer, tone, cta, method, confidence}], unsure: [text…], by_method, sub_themes}

    One decision per distinct message: every item with the same text gets the same answer. A `preset` (a manual
    correction or a model's answer) is kept as the theme; hook, offer, tone, cta and sub-themes are still derived."""
    from bmm import tagging
    items = [it for it in (inp.get("items") or []) if str(it.get("text") or "").strip()]
    texts, first = [], {}
    presets = {}
    for it in items:
        t = re.sub(r"\s+", " ", str(it["text"])).strip()
        if t not in first:
            first[t] = len(texts)
            texts.append(t)
        p = it.get("preset")
        if isinstance(p, dict) and p.get("theme") in THEMES:
            cur = presets.get(t)
            if cur is None or (p.get("method") == "manual" and cur.get("method") != "manual"):
                presets[t] = p
    n = len(texts)
    themes, conf, method, tied = [None] * n, [0.0] * n, ["rules"] * n, [[] for _ in range(n)]
    for i, t in enumerate(texts):
        p = presets.get(t)
        if p:
            themes[i], method[i] = p["theme"], str(p.get("method") or "manual")
            conf[i] = float(p["confidence"]) if isinstance(p.get("confidence"), (int, float)) else (1.0 if method[i] == "manual" else 0.8)
            continue
        th, c, tie = rule_theme(t)
        themes[i], conf[i], tied[i] = th, c, tie
    for i, (th, c) in _neighbour_step(texts, [x or "other" for x in themes], conf, tied).items():
        if method[i] == "rules":
            themes[i], conf[i], method[i] = th, c, "cluster"
    for i in range(n):
        if themes[i] is None:
            themes[i], conf[i] = "other", 0.2
    subs, sub_info = _sub_themes(texts, themes)
    rows = []
    for i, t in enumerate(texts):
        rows.append({"text": t, "theme": themes[i], "sub_theme": subs[i], "hook": tagging.hook_of(t), "offer": tagging.offer_of(t) or "", "tone": tagging.tone_of(t), "cta": cta_of(t),
                     "method": method[i], "confidence": round(float(conf[i]), 3)})
    out_items = []
    for it in items:
        t = re.sub(r"\s+", " ", str(it["text"])).strip()
        r = dict(rows[first[t]])
        r["key"] = it.get("key")
        out_items.append(r)
    by_method = {}
    for r in rows:
        by_method[r["method"]] = by_method.get(r["method"], 0) + 1
    unsure = [r["text"] for r in rows if r["confidence"] < 0.5 and r["method"] not in ("manual", "model")]
    log("narratives: %d distinct message(s) from %d ad(s): %s; %d under 0.5 confidence; sub-themes in %d theme(s)"
        % (n, len(items), ", ".join("%s %d" % kv for kv in sorted(by_method.items())) or "none", len(unsure), len(sub_info)))
    return {"items": out_items, "messages": rows, "unsure": unsure, "by_method": by_method, "sub_themes": sub_info, "distinct": n}


# ───────────── is it working ─────────────
def _ord(v):
    y, m, d = str(v)[:10].split("-")
    return datetime.date(int(y), int(m), int(d)).toordinal()


def _rows_frame(inp):
    import os
    import pandas as pd
    path = inp.get("path")
    if path:
        try:
            df = pd.read_csv(path, keep_default_na=False, dtype=str)
        except pd.errors.EmptyDataError:   # an export with no rows is a blank file
            df = pd.DataFrame()
        try:
            os.remove(path)
        except OSError:
            pass
    else:
        df = pd.DataFrame(inp.get("rows") or [])
    for c in ["platform", "stage", "date"] + list(inp.get("dims") or ["theme"]):
        if c not in df.columns:
            df[c] = ""
        df[c] = df[c].fillna("").astype(str)
    for c in SUMS:
        if c not in df.columns:
            df[c] = 0.0
        df[c] = pd.to_numeric(df[c], errors="coerce").fillna(0.0)
    df["stage"] = [s if s in STAGES else "" for s in df["stage"].str.lower()]
    df["platform"] = df["platform"].str.lower()
    return df


def _value(tot, metric):
    num, den = METRICS[metric][0], METRICS[metric][1]
    return safe_div(tot[num], tot[den]) if tot[den] else None


def _enough(tot, metric):
    """→ (ok, the sample in words)."""
    num, den, _, min_num, min_den, _, _ = METRICS[metric]
    ok = tot[den] > 0
    if min_num:
        ok = ok and tot[num] >= MINIMUMS[min_num]
    if min_den:
        ok = ok and tot[den] >= MINIMUMS[min_den]
    return bool(ok), "%s %s on %s %s" % (format(int(round(tot[num])), ","), num.replace("_", " "), format(int(round(tot[den])), ","), den.replace("_", " "))


def compare_metric(a_days, b_days, metric, seed=7):
    """One narrative (a) against the rest of its platform and stage (b) on one metric. `*_days` = daily totals
    (DataFrames with the SUMS columns). → {metric, label, value, baseline, delta, low, high, outcome, sample, method}
    outcome: better | worse | similar | thin. delta is relative: +0.12 = 12% above the rest (for a cost: 12% dearer)."""
    from bmm import stats
    num, den, higher, _, _, label, kind = METRICS[metric]
    ta = dict((c, float(a_days[c].sum())) for c in SUMS)
    tb = dict((c, float(b_days[c].sum())) for c in SUMS)
    ok_a, sample = _enough(ta, metric)
    ok_b, _ = _enough(tb, metric)
    va, vb = _value(ta, metric), _value(tb, metric)
    out = {"metric": metric, "label": label, "kind": kind, "higher_is_better": higher, "value": va, "baseline": vb, "delta": None, "low": None, "high": None, "outcome": "thin", "sample": sample, "method": ""}
    if va is None or not ok_a:
        out["reason"] = "Under the minimum sample for this metric."
        return out
    if vb is None or not ok_b or vb == 0:
        out["reason"] = "No other narrative on this platform and stage has enough data to compare with."
        return out
    pa = a_days[[num, den]][a_days[den] > 0].to_numpy(dtype=float)
    pb = b_days[[num, den]][b_days[den] > 0].to_numpy(dtype=float)
    delta = va / vb - 1.0
    low = high = None
    if len(pa) >= MINIMUMS["days_for_bootstrap"] and len(pb) >= MINIMUMS["days_for_bootstrap"]:
        ci = stats.delta_ci(pb, pa, stat="ratio", relative=True, n=1500, seed=seed)
        low, high = ci.get("low"), ci.get("high")
        out["method"] = "bootstrap over days (95% interval of the relative difference)"
    if (low is None or high is None) and kind == "rate":
        # two-proportion normal approximation on the pooled counts
        se = math.sqrt(max(va * (1 - va), 0) / ta[den] + max(vb * (1 - vb), 0) / tb[den]) if 0 <= va <= 1 and 0 <= vb <= 1 else None
        if se is not None:
            low, high = (va - vb - 1.96 * se) / vb, (va - vb + 1.96 * se) / vb
            out["method"] = "two-proportion interval on the pooled counts (too few days to resample)"
    out.update(delta=delta, low=low, high=high)
    if low is None or high is None:
        out["outcome"] = "similar"
        out["reason"] = "No interval could be computed, so no difference is claimed."
        return out
    mat = MINIMUMS["material_change"]
    good = (low > 0 and delta >= mat) if higher else (high < 0 and delta <= -mat)
    bad = (high < 0 and delta <= -mat) if higher else (low > 0 and delta >= mat)
    out["outcome"] = "better" if good else "worse" if bad else "similar"
    return out


def stage_verdict(outcomes):
    """Outcomes of the stage's primary metrics → working | mixed | not_working | thin."""
    known = [o for o in outcomes if o != "thin"]
    if not known:
        return "thin"
    better, worse = known.count("better"), known.count("worse")
    if better and not worse:
        return "working"
    if worse and not better:
        return "not_working"
    return "mixed"


def _cells(df, dim, seed=7):
    """Every value of `dim` × platform: totals, per-stage comparisons, and the verdict of its dominant stage."""
    cells = []
    if not len(df):
        return cells
    daily = df.groupby([dim, "platform", "stage", "date"], as_index=False)[SUMS].sum()
    for (plat, stage), block in daily.groupby(["platform", "stage"], sort=True):
        for g, a in block.groupby(dim, sort=True):
            b = block[block[dim] != g].groupby("date", as_index=False)[SUMS].sum()
            tot = dict((c, float(a[c].sum())) for c in SUMS)
            if tot["impressions"] <= 0 and tot["spend"] <= 0:
                continue
            metrics = {}
            for m in METRICS:
                if m == "view_rate" and tot["video_views"] <= 0:
                    continue
                if m in ("engaged_session_rate", "cost_per_engaged_session") and tot["sessions"] <= 0:
                    continue
                metrics[m] = compare_metric(a, b, m, seed)
            prim = [m for m in PRIMARY.get(stage, PRIMARY[""]) if m in metrics]
            v = stage_verdict([metrics[m]["outcome"] for m in prim])
            want = {"working": "better", "not_working": "worse"}.get(v)
            lead = next((m for m in prim if metrics[m]["outcome"] == want), None) or next((m for m in prim if metrics[m]["outcome"] != "thin"), prim[0] if prim else None)
            cells.append({"key": g, "platform": plat, "stage": stage, "totals": tot, "metrics": metrics, "primary": prim, "lead": lead, "verdict": v, "others": int(block[dim].nunique() - 1)})
    return cells


def _roll(cells):
    """Stage cells → one cell per key × platform (the verdict of the stage with the most spend)."""
    by = {}
    for c in cells:
        by.setdefault((c["key"], c["platform"]), []).append(c)
    out = []
    for (key, plat), parts in sorted(by.items()):
        parts.sort(key=lambda c: -c["totals"]["spend"])
        main = parts[0]
        tot = dict((k, sum(p["totals"][k] for p in parts)) for k in SUMS)
        lead = main["metrics"].get(main["lead"]) if main["lead"] else None
        reason = ""
        if main["verdict"] == "thin":
            reason = "No other narrative ran on this platform in this funnel stage." if main["others"] == 0 else (lead or {}).get("reason") or "Under the minimum sample."
        elif main["verdict"] == "mixed" and all(main["metrics"][m]["outcome"] in ("similar", "thin") for m in main["primary"]):
            reason = "No clear difference from the other narratives on this platform and stage."
        elif main["verdict"] == "mixed":
            reason = "The stage's two deciding metrics point in opposite directions."
        out.append({
            "key": key, "platform": plat, "stage": main["stage"], "verdict": main["verdict"], "reason": reason, "totals": tot,
            "ctr": safe_div(tot["clicks"], tot["impressions"]), "cvr": safe_div(tot["conversions"], tot["clicks"]), "cpa": safe_div(tot["spend"], tot["conversions"]) if tot["conversions"] else None,
            "primary": main["primary"], "lead": lead, "metrics": main["metrics"],
            "stages": [{"stage": p["stage"], "verdict": p["verdict"], "spend": p["totals"]["spend"], "impressions": p["totals"]["impressions"], "lead": p["metrics"].get(p["lead"]) if p["lead"] else None, "others": p["others"]} for p in parts],
        })
    return out


def verdicts(inp):
    """{rows | path: daily rows [{<dim…>, platform, stage, date, spend, impressions, clicks, link_clicks, conversions,
        video_views, engagements, sessions, engaged_sessions}], dims: ['theme', …], fatigue?: bool}
    → {<dim>: {cells: [...]}, fatigue: {...}, minimums, primary}"""
    df = _rows_frame(inp)
    dims = list(inp.get("dims") or ["theme"])
    out = {"minimums": MINIMUMS, "primary": PRIMARY, "metrics": dict((k, {"label": v[5], "higher_is_better": v[2], "kind": v[6]}) for k, v in METRICS.items())}
    for d in dims:
        out[d] = {"cells": _roll(_cells(df, d, int(inp.get("seed") or 7)))}
    if inp.get("fatigue", True):
        out["fatigue"] = _fatigue(df, dims[0])
    v = [c["verdict"] for c in out[dims[0]]["cells"]]
    log("narrative verdicts: %d %s × platform cell(s): %s" % (len(v), dims[0], ", ".join("%s %d" % (k, v.count(k)) for k in ("working", "mixed", "not_working", "thin") if v.count(k)) or "none"))
    return out


# ───────────── fatigue ─────────────
def fatigue_of(weeks):
    """weeks = [{week, impressions, clicks}] oldest first → {status, slope, low, high, change, weeks[]}.
    Theil–Sen slope of weekly CTR; `change` is the fitted relative change from the first week to the last.
    fatiguing: the whole 95% interval of the slope is below zero and the fitted drop is at least 15%."""
    import numpy as np
    pts = [w for w in weeks if w["impressions"] >= MINIMUMS["fatigue_weekly_impressions"]]
    series = [{"week": w["week"], "ctr": safe_div(w["clicks"], w["impressions"]), "impressions": w["impressions"]} for w in pts]
    out = {"status": "thin", "slope": None, "low": None, "high": None, "change": None, "weeks": series, "n": len(pts)}
    if len(pts) < MINIMUMS["fatigue_weeks"]:
        return out
    from scipy.stats import theilslopes
    y = np.array([s["ctr"] for s in series], dtype=float)
    x = np.arange(len(y), dtype=float)
    slope, intercept, lo, hi = theilslopes(y, x, 0.95)
    start = intercept if intercept > 0 else float(y[0])
    change = safe_div(slope * (len(y) - 1), start)
    out.update(slope=float(slope), low=float(lo), high=float(hi), change=change)
    if hi < 0 and change is not None and change <= -0.15:
        out["status"] = "fatiguing"
    elif lo > 0 and change is not None and change >= 0.15:
        out["status"] = "improving"
    else:
        out["status"] = "steady"
    return out


def _fatigue(df, dim):
    out = {}
    if not len(df):
        return out
    d = df.copy()
    o = [_ord(x) for x in d["date"]]
    d["week"] = [datetime.date.fromordinal(x - datetime.date.fromordinal(x).weekday()).isoformat() for x in o]
    last = max(o)
    full = datetime.date.fromordinal(last - datetime.date.fromordinal(last).weekday()).isoformat() if datetime.date.fromordinal(last).weekday() != 6 else None
    if full:
        d = d[d["week"] != full]      # a part week at the end would read as a drop
    for key, g in d.groupby(dim, sort=True):
        w = g.groupby("week", as_index=False)[["impressions", "clicks"]].sum().sort_values("week")
        res = fatigue_of(w.to_dict(orient="records"))
        plats = {}
        for plat, gp in g.groupby("platform", sort=True):
            wp = gp.groupby("week", as_index=False)[["impressions", "clicks"]].sum().sort_values("week")
            r = fatigue_of(wp.to_dict(orient="records"))
            plats[plat] = {"status": r["status"], "change": r["change"], "n": r["n"]}
        res["platforms"] = plats
        out[key] = res
    return out


def fatigue(inp):
    """{rows | path, dim?: 'theme'} → {<key>: {status, slope, low, high, change, weeks[], platforms{}}}"""
    df = _rows_frame({"rows": inp.get("rows"), "path": inp.get("path"), "dims": [inp.get("dim") or "theme"]})
    return {"fatigue": _fatigue(df, inp.get("dim") or "theme"), "minimums": MINIMUMS}


def demo_check(inp):
    """Does the board show one narrative that is working on one platform and not working on another?
    {cells: [{key, platform, verdict}]} → {ok, key, working_on, not_working_on}"""
    by = {}
    for c in inp.get("cells") or []:
        by.setdefault(c["key"], {})[c["platform"]] = c["verdict"]
    for key in sorted(by):
        w = sorted(p for p, v in by[key].items() if v == "working")
        nw = sorted(p for p, v in by[key].items() if v == "not_working")
        if w and nw:
            return {"ok": True, "key": key, "working_on": w, "not_working_on": nw}
    return {"ok": False, "key": None, "working_on": [], "not_working_on": []}


COMMANDS = {"narratives_classify": classify, "narratives_verdicts": verdicts, "narratives_fatigue": fatigue, "narratives_demo_check": demo_check}
