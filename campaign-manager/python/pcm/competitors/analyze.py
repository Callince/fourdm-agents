"""Competitive intelligence in pandas, from the stored ad rows + the brand's own measured costs.

Honesty contract of this module:
  • counts, dates, formats, landing pages, longevity → computed from observed rows (basis "observed")
  • campaigns / ad sets                              → NOT public; rows are grouped by landing page +
                                                       theme + format and labelled "inferred"
  • spend, CPM, CPC                                  → NOT public; a low–high range with the method
                                                       spelled out (basis "estimated"), unless the source
                                                       itself printed a spend range (basis "observed")
  • CPL, leads, audiences                            → not observable; stated as such, never filled
  • "what worked"                                    → longevity is a proxy, and is called a proxy
"""
import datetime
import math
import re
from urllib.parse import urlparse

from pcm.util import log, safe_div
from pcm.competitors.assumptions import (DELIVERY, OWN_ANCHOR_SPREAD, LONG_RUN_DAYS, SHORT_RUN_DAYS, assumed_cost, delivery_key)

THEMES = [
    ("Price & offers", r"\b(offer|offers|discount|off\b|cashback|save|saving|deal|price|prices|starting at|starts at|from ₹|from rs|₹|rs\.?\s?\d|free\b|bonus|voucher|coupon|benefit)"),
    ("Finance & EMI", r"\b(emi|finance|loan|down payment|downpayment|interest|per month|a month|instal|subscription|lease|zero cost|no cost)"),
    ("Trial & lead capture", r"\b(test ride|test drive|book now|book a|book your|demo|free trial|try it|try now|enquire|enquiry|sign up|register|get a quote|callback|reserve|pre-?book|appointment)"),
    ("Performance & specs", r"\b(range|km|kmph|km/h|speed|power|torque|acceleration|battery|charge|charging|performance|mileage|engine|fast|faster|capacity|specs?)"),
    ("Technology & features", r"\b(smart|app|connected|touchscreen|display|navigation|feature|features|ai\b|software|update|bluetooth|digital|tech|technology|dashboard)"),
    ("Savings & running cost", r"\b(running cost|per km|petrol|fuel|save on|savings|cost of ownership|maintenance|economical|pays for itself)"),
    ("Trust & proof", r"\b(warranty|guarantee|certified|award|trusted|rated|reviews?|customers|riders|owners|safety|safe|reliable|years of|no\.?\s?1|india's|bestsell)"),
    ("Availability & network", r"\b(dealer|dealership|showroom|store|stores|near you|delivery|in stock|available|service centre|service center|experience centre|experience center|cities|now in)"),
    ("Exchange & upgrade", r"\b(exchange|upgrade|trade.?in|switch|old (scooter|bike|car|phone)|replace)"),
    ("Festive & seasonal", r"\b(festive|festival|diwali|dussehra|navratri|onam|pongal|eid|christmas|new year|independence day|republic day|summer|monsoon|season|akshaya|ugadi|sale)"),
    ("Sustainability", r"\b(green|zero emission|emission|sustainab|eco|clean|planet|carbon|pollution|electric future)"),
    ("Launch & new", r"\b(new\b|launch|launching|introducing|all-new|arrived|unveil|meet the|now available|just in|first ever|limited edition)"),
    ("Lifestyle & brand", r"\b(style|design|iconic|classic|premium|love|freedom|city|family|everyday|commute|ride|journey|feel|life|live|made for)"),
]
THEME_RX = [(n, re.compile(rx, re.I)) for n, rx in THEMES]
STOP_EXTRA = ["https", "www", "com", "now", "today", "get", "just", "new", "know", "learn", "click", "visit"]


def themes_of(text):
    hits = [(len(rx.findall(text or "")), i, n) for i, (n, rx) in enumerate(THEME_RX)]
    hits = [(c, i, n) for c, i, n in hits if c > 0]
    if not hits:
        return ["Brand / other"]
    # generic lifestyle words only win when nothing more specific is present
    spec = [h for h in hits if h[2] != "Lifestyle & brand"] or hits
    spec.sort(key=lambda h: (-h[0], h[1]))
    return [n for _, _, n in spec]


def landing_key(url):
    if not url:
        return ""
    try:
        p = urlparse(url if "://" in url else "https://" + url)
        host = (p.hostname or "").replace("www.", "")
        path = re.sub(r"/+$", "", p.path or "") or "/"
        return (host + path)[:90]
    except Exception:
        return str(url)[:90]


def norm_platform(p):
    p = (p or "").lower().strip()
    if p in ("meta", "facebook", "instagram", "fb", "facebook_ads", "meta_ads"):
        return "meta"
    if p in ("google", "google_ads", "googleads", "adwords", "youtube", "dv360"):
        return "google"
    return p or "other"


MEDIUM_WORDS = re.compile(r"search|youtube|display|shopping|maps|instagram|facebook|messenger|reels|stories|feed|video|pmax|performance max|discover|gmail")
PLATFORM_LABEL = {"meta": "Meta", "google": "Google", "linkedin": "LinkedIn", "tiktok": "TikTok", "other": "Other"}


def own_costs(own, platform, medium):
    """The brand's measured CPM/CPC for this platform (medium-level when it has it) → dict or None."""
    if not own:
        return None
    plat = norm_platform(platform)
    want = set(MEDIUM_WORDS.findall((medium or "").lower()))

    def pool(rows):
        sp = sum(float(r.get("spend") or 0) for r in rows)
        im = sum(float(r.get("impressions") or 0) for r in rows)
        cl = sum(float(r.get("clicks") or 0) for r in rows)
        ld = sum(float(r.get("leads") or 0) for r in rows)
        if rows and not sp and any(r.get("cpm") or r.get("cpc") for r in rows):  # ratios supplied without sums
            r = rows[0]
            return {"cpm": r.get("cpm"), "cpc": r.get("cpc"), "cpl": r.get("cpl")}
        return {"cpm": None if safe_div(sp, im) is None else safe_div(sp, im) * 1000.0, "cpc": safe_div(sp, cl), "cpl": safe_div(sp, ld)}

    med = [r for r in (own.get("by_medium") or []) if norm_platform(r.get("platform")) == plat and want and want & set(MEDIUM_WORDS.findall((r.get("medium") or "").lower()))]
    scope = None
    got = pool(med) if med else None
    if got and (got["cpm"] or got["cpc"]):
        scope = "%s · %s" % (PLATFORM_LABEL.get(plat, plat), " + ".join(sorted({r.get("medium") for r in med}))[:60])
    else:
        plat_rows = [r for r in (own.get("by_platform") or []) if norm_platform(r.get("platform")) == plat]
        got = pool(plat_rows) if plat_rows else None
        scope = PLATFORM_LABEL.get(plat, plat)
    if not got or (not got["cpm"] and not got["cpc"]):
        return None
    return {"cpm": got["cpm"], "cpc": got["cpc"], "cpl": got["cpl"], "scope": scope}


def cost_basis(own, platform, medium, currency):
    """→ {cpm:(lo,hi), cpc:(lo,hi), anchor:'own'|'assumed', note}"""
    key = delivery_key(platform, medium)
    oc = own_costs(own, platform, medium)
    assumed = assumed_cost(key, currency)
    lo, hi = OWN_ANCHOR_SPREAD
    out = {"key": key, "anchor": "assumed", "cpm": assumed["cpm"], "cpc": assumed["cpc"], "own_cpm": None, "own_cpc": None, "scope": None}
    if oc:
        out["scope"] = oc["scope"]
        if oc.get("cpm"):
            out["cpm"], out["own_cpm"], out["anchor"] = (oc["cpm"] * lo, oc["cpm"] * hi), oc["cpm"], "own"
        if oc.get("cpc"):
            out["cpc"], out["own_cpc"], out["anchor"] = (oc["cpc"] * lo, oc["cpc"] * hi), oc["cpc"], "own"
    return out


def estimate_row(days, platform, medium, own, currency, spend_low=None, spend_high=None, imp_low=None, imp_high=None):
    """One ad → (low, high, basis, method_code). Days = live days inside the window."""
    if spend_low is not None and not (isinstance(spend_low, float) and math.isnan(spend_low)):
        hi = spend_high if spend_high is not None and not (isinstance(spend_high, float) and math.isnan(spend_high)) else spend_low
        return float(spend_low), float(hi), "observed", "published"
    cb = cost_basis(own, platform, medium, currency)
    d = DELIVERY.get(cb["key"]) or DELIVERY["other"]
    if imp_low is not None and not (isinstance(imp_low, float) and math.isnan(imp_low)) and cb["cpm"][0] is not None:
        ih = imp_high if imp_high is not None and not (isinstance(imp_high, float) and math.isnan(imp_high)) else imp_low
        return imp_low * cb["cpm"][0] / 1000.0, ih * cb["cpm"][1] / 1000.0, "estimated", "impressions×cpm:" + cb["anchor"]
    if days is None or (isinstance(days, float) and math.isnan(days)) or days <= 0:
        return None, None, "estimated", "undated"
    if d["unit"] == "clicks" or cb["cpm"][0] is None:
        dl, dh = (d["low"], d["high"]) if d["unit"] == "clicks" else (d["low"] * 0.008, d["high"] * 0.02)
        return days * dl * cb["cpc"][0], days * dh * cb["cpc"][1], "estimated", "days×clicks×cpc:" + cb["anchor"]
    return days * d["low"] * cb["cpm"][0] / 1000.0, days * d["high"] * cb["cpm"][1] / 1000.0, "estimated", "days×impressions×cpm:" + cb["anchor"]


def _r(v, nd=0):
    if v is None or (isinstance(v, float) and not math.isfinite(v)):
        return None
    return round(float(v), nd) if nd else float(round(float(v)))


def _mode(s):
    s = s[s.astype(str).str.len() > 0]
    return s.value_counts().index[0] if len(s) else ""


def analyze(inp):
    import numpy as np
    import pandas as pd

    ads = inp.get("ads") or []
    comps = inp.get("competitors") or []
    own = inp.get("own") or None
    currency = (inp.get("currency") or (own or {}).get("currency") or "INR").upper()
    today = pd.Timestamp(inp.get("today") or datetime.date.today().isoformat())
    win = inp.get("window") or {}
    w_to = pd.Timestamp(win.get("to") or today)
    w_from = pd.Timestamp(win.get("from") or (w_to - pd.Timedelta(days=182)))
    window_days = int((w_to - w_from).days) + 1
    window_months = window_days / 30.44
    names = [c.get("name") for c in comps if c.get("name")]
    sites = {c.get("name"): (c.get("site") or {}) for c in comps}

    cols = ["competitor", "platform", "medium", "ad_id", "first_seen", "last_seen", "active", "format", "headline", "body", "cta", "landing_url",
            "spend_low", "spend_high", "impressions_low", "impressions_high", "basis", "source"]
    df = pd.DataFrame(ads)
    for c in cols:
        if c not in df.columns:
            df[c] = None
    # One library entry can stand for several creative versions (Meta groups them: collation_count).
    def _versions(a):
        try:
            return max(1, int(float(((a.get("raw") or {}) if isinstance(a, dict) else {}).get("versions") or 1)))
        except Exception:
            return 1
    df["versions"] = [_versions(a) for a in ads] if len(ads) == len(df) else 1
    df["own_page"] = [(((a.get("raw") or {}).get("page_role") or "") == "own page") if isinstance(a, dict) else False for a in ads] if len(ads) == len(df) else False
    df = df[cols + ["versions", "own_page"]].copy()
    n_all = len(df)
    for c in ("competitor", "platform", "medium", "ad_id", "format", "headline", "body", "cta", "landing_url", "source"):
        df[c] = df[c].fillna("").astype(str)
    df["platform"] = df["platform"].map(norm_platform)
    df["format"] = df["format"].str.lower().replace("", "not published")
    df["medium"] = df["medium"].replace("", "not published")
    for c in ("spend_low", "spend_high", "impressions_low", "impressions_high"):
        df[c] = pd.to_numeric(df[c], errors="coerce")
    df["first"] = pd.to_datetime(df["first_seen"], errors="coerce")
    df["last"] = pd.to_datetime(df["last_seen"], errors="coerce")
    df["active"] = df["active"].map(lambda v: None if v is None or (isinstance(v, float) and math.isnan(v)) else bool(v))
    is_active = df["active"].fillna(False).astype(bool)
    df["end"] = df["last"].where(~is_active, today)
    df.loc[df["end"].isna() & is_active, "end"] = today
    df["dated"] = df["first"].notna() & df["end"].notna()
    # outside the 6-month window → excluded from every figure (and counted, so the exclusion is visible)
    outside = df["dated"] & ((df["end"] < w_from) | (df["first"] > w_to))
    n_outside = int(outside.sum())
    df = df[~outside].copy()
    is_active = df["active"].fillna(False).astype(bool)
    df["days_total"] = ((df["end"] - df["first"]).dt.days + 1).where(df["dated"])
    s = df["first"].clip(lower=w_from)
    e = df["end"].clip(upper=w_to)
    df["days_window"] = ((e - s).dt.days + 1).where(df["dated"]).clip(lower=0)
    df["text"] = (df["headline"] + ". " + df["body"] + ". " + df["cta"]).str.strip()
    th = df["text"].map(themes_of)
    df["theme"] = th.map(lambda l: l[0])
    df["themes_all"] = th
    df["landing"] = df["landing_url"].map(landing_key)
    df["long_run"] = df["days_total"] >= LONG_RUN_DAYS
    df["short_run"] = (~is_active) & df["dated"] & (df["days_total"] < SHORT_RUN_DAYS)

    est = [estimate_row(r.days_window, r.platform, r.medium, own, currency, r.spend_low, r.spend_high, r.impressions_low, r.impressions_high) for r in df.itertuples()]
    df["est_low"] = [x[0] for x in est]
    df["est_high"] = [x[1] for x in est]
    df["est_basis"] = [x[2] for x in est]
    df["est_method"] = [x[3] for x in est]
    df["est_low"] = pd.to_numeric(df["est_low"], errors="coerce")
    df["est_high"] = pd.to_numeric(df["est_high"], errors="coerce")
    n = len(df)
    log("pandas: %d ad rows in the %d-day window (%d outside it excluded, %d without dates)" % (n, window_days, n_outside, int((~df["dated"]).sum()) if n else 0))

    def spend_obj(sub):
        lo, hi = sub["est_low"].sum(min_count=1), sub["est_high"].sum(min_count=1)
        if pd.isna(lo):
            return {"low": None, "high": None, "basis": "estimated"}
        obs = bool(len(sub) and (sub["est_basis"] == "observed").all())
        return {"low": _r(lo), "high": _r(hi), "basis": "observed" if obs else "estimated"}

    def method_text(sub):
        codes = sub["est_method"].value_counts()
        parts = []
        for code, cnt in codes.items():
            if code == "published":
                parts.append("%d ad(s): spend range printed by the source" % cnt)
            elif code == "undated":
                parts.append("%d ad(s) have no run dates and are left out of the estimate" % cnt)
            else:
                how, anchor = code.split(":")
                how = {"days×impressions×cpm": "live days × assumed impressions per ad-day × CPM", "days×clicks×cpc": "live days × assumed clicks per ad-day × CPC", "impressions×cpm": "published impression range × CPM"}[how]
                parts.append("%d ad(s): %s (%s)" % (cnt, how, "CPM/CPC anchored on your own measured cost ×%.1f–%.1f" % OWN_ANCHOR_SPREAD if anchor == "own" else "CPM/CPC from category assumptions — you have no measured cost on this platform"))
        return "; ".join(parts)

    # ── per competitor ──
    comp_out = []
    order = names + [c for c in df["competitor"].unique() if c not in names] if n else names
    for name in order:
        sub = df[df["competitor"] == name]
        site = sites.get(name) or {}
        url = next((c.get("url") for c in comps if c.get("name") == name), "") or ""
        if not len(sub):
            comp_out.append({"name": name, "url": url, "mediums": [], "ads_observed": 0, "active_ads": 0, "formats": {}, "narratives": [],
                             "est_monthly_spend": {"low": None, "high": None, "basis": "estimated", "method": "No ads were observed for this competitor, so there is nothing to estimate from."},
                             "landing_pages": [x.get("url") for x in (site.get("landing_pages") or [])][:5], "takeaways": [], "platforms_tagged": site.get("platforms_tagged") or [],
                             "site": site, "themes": [], "ended_ads": 0, "long_running": 0, "short_lived": 0, "median_days": None, "share_of_observed": None, "platforms": {}})
            continue
        so = spend_obj(sub)
        mediums = [{"platform": PLATFORM_LABEL.get(p, p.title()), "medium": m, "ads": int(c)} for (p, m), c in sub.groupby(["platform", "medium"]).size().sort_values(ascending=False).items()]
        tcount = sub["theme"].value_counts()
        themes = [{"theme": t, "ads": int(c), "share": _r(c / len(sub), 3), "median_days": _r(sub.loc[sub["theme"] == t, "days_total"].median()),
                   "long_running": int(sub.loc[sub["theme"] == t, "long_run"].sum()), "example": _mode(sub.loc[sub["theme"] == t, "headline"]) or _mode(sub.loc[sub["theme"] == t, "body"])[:120]}
                  for t, c in tcount.items()][:8]
        lp = sub[sub["landing"] != ""].groupby("landing").agg(ads=("ad_id", "size"), url=("landing_url", "first"), long=("long_run", "sum")).sort_values("ads", ascending=False).head(6)
        comp_out.append({
            "name": name, "url": url,
            "mediums": [("%s · %s" % (m["platform"], m["medium"])) for m in mediums], "medium_rows": mediums,
            "platforms": {PLATFORM_LABEL.get(k, k.title()): int(v) for k, v in sub["platform"].value_counts().items()},
            "ads_observed": int(len(sub)), "active_ads": int(sub["active"].fillna(False).astype(bool).sum()),
            "creative_versions": int(sub["versions"].sum()), "own_page_ads": int(sub["own_page"].sum()),
            "ended_ads": int((sub["active"] == False).sum()), "undated_ads": int((~sub["dated"]).sum()),  # noqa: E712
            "share_of_observed": _r(len(sub) / n, 3),
            "formats": {k: int(v) for k, v in sub["format"].value_counts().items()},
            "median_days": _r(sub["days_total"].median()), "max_days": _r(sub["days_total"].max()),
            "long_running": int(sub["long_run"].sum()), "short_lived": int(sub["short_run"].sum()),
            "narratives": [t["theme"] for t in themes[:5]], "themes": themes,
            "est_window_spend": so,
            "est_monthly_spend": {"low": _r(so["low"] / window_months) if so["low"] is not None else None, "high": _r(so["high"] / window_months) if so["high"] is not None else None,
                                  "basis": so["basis"], "method": method_text(sub) + ". Divided by the %.1f months of the window." % window_months},
            "landing_pages": [r.url or k for k, r in lp.iterrows()][:6],
            "landing_rows": [{"landing": k, "url": r.url, "ads": int(r.ads), "long_running": int(r.long)} for k, r in lp.iterrows()],
            "first_seen": sub["first"].min().date().isoformat() if sub["first"].notna().any() else None,
            "platforms_tagged": site.get("platforms_tagged") or [], "site": site, "takeaways": [],
        })

    # ── by medium ──
    by_medium = []
    if n:
        for (p, m), sub in df.groupby(["platform", "medium"]):
            so = spend_obj(sub)
            cb = cost_basis(own, p, m, currency)
            by_medium.append({"platform": PLATFORM_LABEL.get(p, p.title()), "medium": m, "ads": int(len(sub)), "share": _r(len(sub) / n, 3),
                              "active": int(sub["active"].fillna(False).astype(bool).sum()), "competitors": sorted(sub["competitor"].unique().tolist()),
                              "n_competitors": int(sub["competitor"].nunique()), "median_days": _r(sub["days_total"].median()), "long_running": int(sub["long_run"].sum()),
                              "top_format": _mode(sub["format"]), "spend_low": so["low"], "spend_high": so["high"], "basis": so["basis"],
                              "cpm_low": _r(cb["cpm"][0], 2), "cpm_high": _r(cb["cpm"][1], 2), "cpc_low": _r(cb["cpc"][0], 2), "cpc_high": _r(cb["cpc"][1], 2),
                              "cost_anchor": cb["anchor"], "own_cpm": _r(cb["own_cpm"], 2), "own_cpc": _r(cb["own_cpc"], 2), "cost_basis": "estimated" if cb["anchor"] == "own" else "assumed"})
        by_medium.sort(key=lambda r: -r["ads"])

    by_platform = []
    if n:
        for p, sub in df.groupby("platform"):
            so = spend_obj(sub)
            by_platform.append({"platform": PLATFORM_LABEL.get(p, p.title()), "ads": int(len(sub)), "share": _r(len(sub) / n, 3), "competitors": int(sub["competitor"].nunique()),
                                "spend_low": so["low"], "spend_high": so["high"], "basis": so["basis"]})
        by_platform.sort(key=lambda r: -r["ads"])

    # ── formats & themes (all competitors) ──
    formats = [{"format": k, "ads": int(v), "share": _r(v / n, 3), "median_days": _r(df.loc[df["format"] == k, "days_total"].median())} for k, v in df["format"].value_counts().items()] if n else []
    theme_rows = []
    if n:
        base_long = safe_div(int(df["long_run"].sum()), int(df["dated"].sum()))
        for t, sub in df.groupby("theme"):
            dated = int(sub["dated"].sum())
            lr = safe_div(int(sub["long_run"].sum()), dated)
            theme_rows.append({"theme": t, "ads": int(len(sub)), "share": _r(len(sub) / n, 3), "competitors": sorted(sub["competitor"].unique().tolist()),
                               "median_days": _r(sub["days_total"].median()), "active": int(sub["active"].fillna(False).astype(bool).sum()),
                               "long_running": int(sub["long_run"].sum()), "short_lived": int(sub["short_run"].sum()),
                               "long_run_rate": _r(lr, 3), "short_run_rate": _r(safe_div(int(sub["short_run"].sum()), dated), 3),
                               "vs_average": _r(safe_div(lr, base_long), 2) if lr is not None else None,
                               "example": _mode(sub["headline"]) or _mode(sub["body"])[:120], "basis": "observed"})
        theme_rows.sort(key=lambda r: -r["ads"])

    # ── TF-IDF: distinctive terms per competitor + narrative clusters ──
    distinctive, clusters = {}, []
    texts = df["text"].tolist() if n else []
    if n >= 8 and sum(1 for t in texts if len(t) > 12) >= 8:
        try:
            from sklearn.feature_extraction.text import TfidfVectorizer, ENGLISH_STOP_WORDS
            from sklearn.cluster import KMeans
            brand_tokens = set()
            for nm in list(df["competitor"].unique()):
                brand_tokens.update(re.findall(r"[a-z0-9]+", nm.lower()))
            stop = list(ENGLISH_STOP_WORDS.union(STOP_EXTRA).union(brand_tokens))
            docs = df.groupby("competitor")["text"].apply(lambda s: " ".join(s)).reindex(df["competitor"].unique())
            if len(docs) >= 2:
                v = TfidfVectorizer(stop_words=stop, ngram_range=(1, 2), min_df=1, max_df=0.85, sublinear_tf=True, token_pattern=r"(?u)\b[a-zA-Z][a-zA-Z\-]{2,}\b")
                X = v.fit_transform(docs.values)
                terms = np.array(v.get_feature_names_out())
                for i, nm in enumerate(docs.index):
                    row = X[i].toarray().ravel()
                    distinctive[nm] = [terms[j] for j in row.argsort()[::-1][:8] if row[j] > 0]
            v2 = TfidfVectorizer(stop_words=stop, ngram_range=(1, 2), min_df=2, max_df=0.6, sublinear_tf=True, token_pattern=r"(?u)\b[a-zA-Z][a-zA-Z\-]{2,}\b")
            X2 = v2.fit_transform(texts)
            k = int(max(3, min(8, round(math.sqrt(n / 2.0)))))
            if X2.shape[1] >= k and X2.shape[0] > k:
                km = KMeans(n_clusters=k, n_init=10, random_state=7).fit(X2)
                df["cluster"] = km.labels_
                t2 = np.array(v2.get_feature_names_out())
                for ci in range(k):
                    sub = df[df["cluster"] == ci]
                    if not len(sub):
                        continue
                    top = [t2[j] for j in km.cluster_centers_[ci].argsort()[::-1][:4]]
                    clusters.append({"terms": top, "label": " · ".join(top[:3]), "ads": int(len(sub)), "share": _r(len(sub) / n, 3), "competitors": sorted(sub["competitor"].unique().tolist()),
                                     "median_days": _r(sub["days_total"].median()), "long_running": int(sub["long_run"].sum()), "top_theme": _mode(sub["theme"]),
                                     "example": _mode(sub["headline"]) or _mode(sub["body"])[:120]})
                clusters.sort(key=lambda r: -r["ads"])
        except Exception as ex:  # clustering is a nicety; counts above never depend on it
            log("TF-IDF clustering skipped: %s" % ex)
    for c in comp_out:
        c["distinctive_terms"] = distinctive.get(c["name"], [])

    # ── monthly timeline ──
    months = []
    cur = pd.Timestamp(w_from.year, w_from.month, 1)
    while cur <= w_to:
        months.append(cur)
        cur = cur + pd.offsets.MonthBegin(1)
    timeline, by_month_comp = [], []
    dd = df[df["dated"]] if n else df
    for m0 in months:
        m1 = m0 + pd.offsets.MonthEnd(0)
        a, b = max(m0, w_from), min(m1, w_to)
        row = {"month": m0.strftime("%Y-%m"), "label": m0.strftime("%b %y"), "partial": bool(a > m0 or b < m1)}
        tot_live = tot_new = 0
        lo_sum = hi_sum = 0.0
        for name in order:
            sub = dd[dd["competitor"] == name]
            ov = ((sub["end"].clip(upper=b) - sub["first"].clip(lower=a)).dt.days + 1).clip(lower=0) if len(sub) else pd.Series(dtype=float)
            live = int((ov > 0).sum()) if len(sub) else 0
            new = int(((sub["first"] >= a) & (sub["first"] <= b)).sum()) if len(sub) else 0
            frac = (ov / sub["days_window"].where(sub["days_window"] > 0)).fillna(0) if len(sub) else pd.Series(dtype=float)
            lo = float((sub["est_low"].fillna(0) * frac).sum()) if len(sub) else 0.0
            hi = float((sub["est_high"].fillna(0) * frac).sum()) if len(sub) else 0.0
            row[name] = live
            by_month_comp.append({"month": row["month"], "competitor": name, "live_ads": live, "new_ads": new, "spend_low": _r(lo), "spend_high": _r(hi), "basis": "estimated"})
            tot_live += live
            tot_new += new
            lo_sum += lo
            hi_sum += hi
        row.update({"live_ads": tot_live, "new_ads": tot_new, "spend_low": _r(lo_sum), "spend_high": _r(hi_sum), "spend_basis": "estimated"})
        timeline.append(row)

    # ── inferred campaign → ad set → narrative table ──
    final = []
    if n:
        g = df.groupby(["competitor", "platform", "medium", "landing", "theme", "format"], dropna=False)
        for (comp, p, m, land, theme, fmt), sub in g:
            so = spend_obj(sub)
            cb = cost_basis(own, p, m, currency)
            dated = sub[sub["dated"]]
            act = int(sub["active"].fillna(False).astype(bool).sum())
            med = dated["days_total"].median() if len(dated) else None
            longs, shorts = int(sub["long_run"].sum()), int(sub["short_run"].sum())
            if so["basis"] == "observed":
                cost_note = "Spend range printed by the source."
            elif cb["anchor"] == "own":
                bits = []
                clicks_unit = (DELIVERY.get(cb["key"]) or {}).get("unit") == "clicks"
                if cb["own_cpm"] and not (clicks_unit and cb["own_cpc"]):
                    bits.append("CPM %s–%s" % (_fm(cb["cpm"][0], currency), _fm(cb["cpm"][1], currency)))
                if cb["own_cpc"]:
                    bits.append("CPC %s–%s" % (_fm(cb["cpc"][0], currency), _fm(cb["cpc"][1], currency)))
                cost_note = "Estimated %s — your own measured %s cost ×%.1f–%.1f. Competitor CPL is not public." % (", ".join(bits), cb["scope"] or PLATFORM_LABEL.get(p, p), OWN_ANCHOR_SPREAD[0], OWN_ANCHOR_SPREAD[1])
            else:
                bits = []
                if cb["cpm"][0] is not None:
                    bits.append("CPM %s–%s" % (_fm(cb["cpm"][0], currency), _fm(cb["cpm"][1], currency)))
                if cb["cpc"][0] is not None:
                    bits.append("CPC %s–%s" % (_fm(cb["cpc"][0], currency), _fm(cb["cpc"][1], currency)))
                cost_note = "Assumed %s (category assumption — you have no measured cost here). Competitor CPL is not public." % ", ".join(bits)
            if not len(dated):
                outcome = "No run dates published — longevity unknown. Results are not public."
            else:
                outcome = "%d of %d still live; median run %d days" % (act, len(sub), int(med))
                if longs:
                    outcome += "; %d kept ≥%d days (proxy for “worked”)" % (longs, LONG_RUN_DAYS)
                if shorts:
                    outcome += "; %d ended <%d days (proxy for “dropped”)" % (shorts, SHORT_RUN_DAYS)
                outcome += ". Leads / sales are not public."
            short = "run dates not published" if not len(dated) else "%d of %d live · median %d d%s%s" % (act, len(sub), int(med), (" · %d kept ≥%dd" % (longs, LONG_RUN_DAYS)) if longs else "", (" · %d ended <%dd" % (shorts, SHORT_RUN_DAYS)) if shorts else "")
            final.append({
                "competitor": comp, "platform": PLATFORM_LABEL.get(p, p.title()), "medium": m,
                "campaign": "%s → %s" % (theme, land or "landing page not published"), "campaign_basis": "inferred",
                "adset": "%s creatives ×%d (targeting not public)" % (fmt if fmt != "not published" else "format n/a", len(sub)), "adset_basis": "inferred",
                "narrative": (_mode(sub["headline"]) or _mode(sub["body"]))[:140] or theme, "theme": theme,
                "ads": int(len(sub)), "active": act, "first_seen": dated["first"].min().date().isoformat() if len(dated) else None,
                "last_seen": (None if act else dated["end"].max().date().isoformat()) if len(dated) else None, "median_days": _r(med),
                "spend_low": so["low"], "spend_high": so["high"], "cost_note": cost_note, "outcome_note": outcome, "outcome_short": short, "audience_note": "Not published by the source",
                "basis": so["basis"], "landing_url": _mode(sub["landing_url"]),
            })
        final.sort(key=lambda r: (-(r["spend_high"] or 0), -r["ads"]))
    final_total = len(final)
    final = final[:80]

    # ── proxies: what worked / what did not ──
    def ad_card(r):
        return {"competitor": r.competitor, "platform": PLATFORM_LABEL.get(r.platform, r.platform.title()), "medium": r.medium, "format": r.format, "headline": r.headline[:140],
                "body": r.body[:200], "cta": r.cta, "landing_url": r.landing_url, "theme": r.theme, "days": _r(r.days_total), "active": bool(r.active) if r.active is not None else None,
                "first_seen": r.first.date().isoformat() if pd.notna(r.first) else None, "ad_id": r.ad_id, "source": r.source}
    worked = [ad_card(r) for r in df[df["long_run"]].sort_values("days_total", ascending=False).head(12).itertuples()] if n else []
    dropped = [ad_card(r) for r in df[df["short_run"]].sort_values("days_total").head(10).itertuples()] if n else []
    examples = [ad_card(r) for r in df.sort_values(["days_total"], ascending=False, na_position="last").groupby("competitor").head(6).itertuples()][:28] if n else []

    # ── against the brand's own first-party record ──
    own_med = [{"platform": PLATFORM_LABEL.get(norm_platform(r.get("platform")), str(r.get("platform"))), "medium": r.get("medium") or "", "spend": r.get("spend"), "cpm": r.get("cpm"), "cpc": r.get("cpc"), "cpl": r.get("cpl")}
               for r in ((own or {}).get("by_medium") or [])]
    own_plats = sorted({norm_platform(r.get("platform")) for r in ((own or {}).get("by_platform") or [])})
    comp_plats = sorted(df["platform"].unique().tolist()) if n else []
    vs_own = {
        "has_own_data": bool(own and (own.get("by_platform") or own.get("by_medium"))),
        "own_platforms": [PLATFORM_LABEL.get(p, p.title()) for p in own_plats],
        "competitor_only_platforms": [PLATFORM_LABEL.get(p, p.title()) for p in comp_plats if p not in own_plats],
        "own_only_platforms": [PLATFORM_LABEL.get(p, p.title()) for p in own_plats if p not in comp_plats],
        "own_by_medium": own_med[:20], "own_window": (own or {}).get("window"),
        "own_monthly_spend": _r(safe_div((own or {}).get("spend"), (own or {}).get("months"))) if own else None,
    }

    # ── code-written learnings (each one a computed fact) ──
    learn = []
    if n:
        top = max(comp_out, key=lambda c: c["ads_observed"])
        if top["ads_observed"]:
            learn.append("%s ran the most observed ads: %d of %d (%.0f%%) in the last %d days." % (top["name"], top["ads_observed"], n, 100.0 * top["ads_observed"] / n, window_days))
        if by_medium:
            bm = by_medium[0]
            learn.append("%s · %s carries the most competitor ads (%d, %.0f%% of all observed), used by %d of %d competitors." % (bm["platform"], bm["medium"], bm["ads"], 100 * bm["share"], bm["n_competitors"], len(order)))
        if formats:
            learn.append("%s is the most common creative format (%.0f%% of ads)." % (formats[0]["format"].capitalize(), 100 * formats[0]["share"]))
        tr = [t for t in theme_rows if t["ads"] >= max(4, 0.04 * n) and t["long_run_rate"] is not None]
        if tr:
            best = max(tr, key=lambda t: t["long_run_rate"])
            worst = max(tr, key=lambda t: (t["short_run_rate"] or 0))
            learn.append("“%s” ads are kept running longest: %.0f%% stayed live ≥%d days (median %s days). Longevity is a proxy for “it worked” — results are not public."
                         % (best["theme"], 100 * best["long_run_rate"], LONG_RUN_DAYS, _i(best["median_days"])))
            if (worst["short_run_rate"] or 0) > 0 and worst["theme"] != best["theme"]:
                learn.append("“%s” ads are dropped fastest: %.0f%% ended inside %d days — a proxy for tested-and-killed (or deliberately short promotions)." % (worst["theme"], 100 * worst["short_run_rate"], SHORT_RUN_DAYS))
        act_share = safe_div(int(df["active"].fillna(False).astype(bool).sum()), n)
        if act_share is not None:
            learn.append("%.0f%% of observed ads are still live today; the rest ended inside the window." % (100 * act_share))
        lead = df[df["theme"] == "Trial & lead capture"]
        if len(lead):
            learn.append("%d ads (%.0f%%) lead with a trial / booking / enquiry ask, from %d competitor(s)." % (len(lead), 100.0 * len(lead) / n, lead["competitor"].nunique()))
        if timeline:
            pk = max(timeline, key=lambda r: r["new_ads"])
            if pk["new_ads"]:
                learn.append("New-ad launches peaked in %s (%d new ads)." % (pk["label"], pk["new_ads"]))
        if vs_own["has_own_data"] and vs_own["competitor_only_platforms"]:
            learn.append("Competitors advertise on %s, where your connected accounts show no spend." % ", ".join(vs_own["competitor_only_platforms"]))
    silent = [c["name"] for c in comp_out if not c["ads_observed"]]
    if silent:
        learn.append("No ads were observed for %s — that is an absence in the sources read, not proof they do not advertise." % ", ".join(silent))

    total = spend_obj(df) if n else {"low": None, "high": None, "basis": "estimated"}
    anchors = sorted({m["cost_anchor"] for m in by_medium})
    assumptions = [
        "Ad libraries publish that an ad ran and for how long — not what was spent. Every spend, CPM and CPC figure here is an estimate with a low–high range.",
        "Estimate per ad = live days inside the window × assumed delivery per ad-day × cost. Delivery assumptions: " + "; ".join(
            "%s %s–%s %s/ad-day" % (k, _n(v["low"]), _n(v["high"]), v["unit"]) for k, v in DELIVERY.items() if k in {delivery_key(r["platform"].lower(), r["medium"]) for r in by_medium}) + ".",
        ("Cost anchor: your own measured CPM/CPC for the same platform over your connected history, widened ×%.1f–%.1f." % OWN_ANCHOR_SPREAD) if "own" in anchors else None,
        "Where you have no measured cost on a platform, a category assumption table is used instead and the row is marked “assumed”." if "assumed" in anchors else None,
        "Campaign and ad-set names are not public. Rows are grouped by landing page, theme and format; that grouping is inferred, not the advertiser's own structure.",
        "Audience targeting, CPL, leads and sales of competitors are not published by any source read and are not estimated.",
        "“Worked” = an ad kept live ≥%d days; “dropped” = ended inside %d days. These are proxies: an advertiser can also keep a weak ad running or end a strong one." % (LONG_RUN_DAYS, SHORT_RUN_DAYS),
    ]
    return {
        "window": {"from": w_from.date().isoformat(), "to": w_to.date().isoformat(), "days": window_days, "months": _r(window_months, 1)},
        "currency": currency,
        "totals": {"ads": n, "creative_versions": int(df["versions"].sum()) if n else 0, "active": int(df["active"].fillna(False).astype(bool).sum()) if n else 0, "competitors_with_ads": int(df["competitor"].nunique()) if n else 0, "competitors": len(order),
                   "platforms": len(by_platform), "mediums": len(by_medium), "long_running": int(df["long_run"].sum()) if n else 0, "short_lived": int(df["short_run"].sum()) if n else 0,
                   "median_days": _r(df["days_total"].median()) if n else None, "undated": int((~df["dated"]).sum()) if n else 0, "outside_window": n_outside, "rows_received": n_all,
                   "est_spend": total, "est_monthly_spend": {"low": _r(total["low"] / window_months) if total["low"] is not None else None, "high": _r(total["high"] / window_months) if total["high"] is not None else None, "basis": total["basis"]}},
        "competitors": comp_out, "by_medium": by_medium, "by_platform": by_platform, "formats": formats, "themes": theme_rows, "narrative_clusters": clusters,
        "timeline": timeline, "by_month_competitor": by_month_comp, "final_table": final, "final_table_total": final_total,
        "what_worked": worked, "what_dropped": dropped, "examples": examples, "vs_own": vs_own, "learnings": learn, "assumptions": [a for a in assumptions if a],
        "proxy_rule": {"long_run_days": LONG_RUN_DAYS, "short_run_days": SHORT_RUN_DAYS},
    }


SYM = {"INR": "₹", "USD": "$", "EUR": "€", "GBP": "£"}


def _fm(v, currency):
    if v is None:
        return "—"
    return "%s%s" % (SYM.get(currency, currency + " "), ("{:,.0f}".format(v) if v >= 20 else "{:,.2f}".format(v)))


def _n(v):
    return "{:,.0f}".format(v)


def _i(v):
    return "—" if v is None else "%d" % int(v)
