"""Category tracker maths.

    sb_category_scan {category, country_code, lang?, queries:[..], brands:[names], years?, demand?:[{keyword, monthly:[{month:'YYYY-MM', value}]}], demand_basis?, corpora?:{name: text}}

  news     Google News RSS (the public feed) for the category queries and for each brand name, in half-year windows
           over the last `years` years: how much is written, by whom, and each brand's share of that voice.
  demand   pandas over the monthly search-interest series passed in (read by the app through a search-data tool):
           yearly totals, year-on-year growth, seasonality, and a projection at 3 / 6 / 12 / 18 / 24 months.
  cloud    the category word cloud from the headlines and the site copy of the brands compared.

The projection is a damped-trend + seasonal model fitted in numpy; it is an ESTIMATE with a range, never a fact.
"""
import datetime
import math
import re
import time
from collections import Counter

from sb.util import log, safe_div

HORIZONS = (3, 6, 12, 18, 24)


def _windows(years):
    """Half-year windows, oldest first: [(after, before, label)]."""
    today = datetime.date.today()
    out = []
    y, h = today.year, 1 if today.month <= 6 else 2
    for _ in range(int(years * 2)):
        a = datetime.date(y, 1 if h == 1 else 7, 1)
        b = datetime.date(y, 7, 1) if h == 1 else datetime.date(y + 1, 1, 1)
        out.append((a.isoformat(), min(b, today + datetime.timedelta(days=1)).isoformat(), "%d H%d" % (y, h)))
        h -= 1
        if h == 0:
            y, h = y - 1, 2
    return list(reversed(out))


def _news(query, cc, lang, after=None, before=None, session=None):
    """One Google News RSS search → [{title, source, date, url}] (the feed returns at most ~100 items)."""
    import email.utils
    import requests
    from urllib.parse import quote
    from xml.etree import ElementTree as ET
    from sb.fastcrawl import USER_AGENT, host_turn
    q = query + ((" after:%s" % after) if after else "") + ((" before:%s" % before) if before else "")
    url = "https://news.google.com/rss/search?q=%s&hl=%s-%s&gl=%s&ceid=%s:%s" % (quote(q), lang, cc, cc, cc, lang)
    host_turn(url, 1.2)   # one request at a time to the feed, a little over a second apart
    r = (session or requests).get(url, timeout=15, headers={"User-Agent": USER_AGENT})
    if r.status_code != 200:
        raise RuntimeError("Google News feed answered HTTP %d" % r.status_code)
    items = []
    for it in ET.fromstring(r.content).iter("item"):
        title = (it.findtext("title") or "").strip()
        src = (it.findtext("source") or "").strip()
        if src and title.endswith(" - " + src):
            title = title[:-(len(src) + 3)]
        d = None
        try:
            d = email.utils.parsedate_to_datetime(it.findtext("pubDate") or "").date().isoformat()
        except Exception:
            pass
        items.append({"title": title[:240], "source": src[:80], "date": d, "url": (it.findtext("link") or "")[:400]})
    return items


def news_scan(category_queries, brands, cc, lang, years, hint=""):
    import requests
    sess = requests.Session()
    wins = _windows(years)
    gaps, series, seen = [], [], {}
    headlines = []
    for a, b, label in wins:
        n, capped = 0, False
        for q in category_queries[:2]:
            try:
                got = _news(q, cc, lang, a, b, sess)
            except Exception as e:
                gaps.append("News for “%s” (%s) could not be read — %s." % (q, label, e))
                continue
            capped = capped or len(got) >= 95
            for g in got:
                k = g["title"].lower()[:90]
                if k not in seen:
                    seen[k] = 1
                    n += 1
                    headlines.append(dict(g, window=label))
        series.append({"window": label, "from": a, "to": b, "articles": n, "capped": capped})
    log("Category news: %d headlines over %d half-years" % (len(headlines), len(wins)))
    voice = []
    since = (datetime.date.today() - datetime.timedelta(days=365)).isoformat()
    for name in brands[:18]:
        try:
            got = _news(('"%s" %s' % (name, hint)).strip(), cc, lang, since, None, sess)
        except Exception as e:
            gaps.append("News for %s could not be read — %s." % (name, e))
            continue
        srcs = Counter(g["source"] for g in got if g["source"])
        voice.append({"brand": name, "articles_12m": len(got), "capped": len(got) >= 95, "top_sources": [s for s, _ in srcs.most_common(5)],
                      "recent": [{"title": g["title"], "source": g["source"], "date": g["date"], "url": g["url"]} for g in sorted(got, key=lambda g: g["date"] or "", reverse=True)[:6]]})
    tot = sum(v["articles_12m"] for v in voice)
    for v in voice:
        v["share_of_voice"] = None if not tot else round(float(v["articles_12m"]) / tot, 3)
    srcs = Counter(h["source"] for h in headlines if h["source"])
    headlines.sort(key=lambda h: h["date"] or "", reverse=True)
    return {"series": series, "headlines": headlines[:60], "headline_count": len(headlines), "top_sources": [{"source": s, "articles": c} for s, c in srcs.most_common(12)],
            "brand_voice": sorted(voice, key=lambda v: -v["articles_12m"]),
            "brand_basis": "articles in the last 12 months whose text matches the brand name%s" % ((" together with “%s”" % hint) if hint else ""),
            "basis": "Google News feed; each search returns at most about 100 items, so a half-year marked 'capped' is a floor, not a count"}, gaps


def demand_model(demand):
    """Monthly interest series → history, growth, seasonality and the projection."""
    import numpy as np
    import pandas as pd
    rows = []
    for d in demand or []:
        for m in d.get("monthly") or []:
            try:
                rows.append({"keyword": d.get("keyword"), "month": str(m["month"])[:7], "value": float(m["value"])})
            except Exception:
                continue
    if not rows:
        return None
    df = pd.DataFrame(rows)
    # each keyword is indexed to its own mean so one large keyword does not drown the rest, then averaged
    df["idx"] = df.groupby("keyword")["value"].transform(lambda s: s / s.mean() * 100.0 if s.mean() else s)
    s = df.groupby("month")["idx"].mean().sort_index()
    s = s[s.index >= s.index[-min(len(s), 60)]]
    months = list(s.index)
    y = s.values.astype(float)
    n = len(y)
    if n < 12:
        return {"months": [{"month": m, "index": round(float(v), 1)} for m, v in zip(months, y)], "note": "Fewer than 12 months of history — no growth rate or projection is computed.", "keywords": int(df["keyword"].nunique())}
    yearly = {}
    for m, v in zip(months, y):
        yearly.setdefault(m[:4], []).append(v)
    yr = [{"year": k, "months": len(v), "avg_index": round(float(np.mean(v)), 1)} for k, v in sorted(yearly.items())]
    last12, prev12 = y[-12:].mean(), (y[-24:-12].mean() if n >= 24 else None)
    yoy = None if prev12 in (None, 0) else float(last12 / prev12 - 1.0)
    cagr = None
    if n >= 36:
        first12 = y[-36:-24].mean()
        cagr = None if not first12 else float((last12 / first12) ** 0.5 - 1.0)
    # seasonality: month-of-year mean of the ratio to a centred 12-month moving average
    ma = pd.Series(y).rolling(12, center=True, min_periods=6).mean().values
    ratio = np.where(ma > 0, y / ma, np.nan)
    seas = {}
    for m, r in zip(months, ratio):
        if not math.isnan(r):
            seas.setdefault(int(m[5:7]), []).append(r)
    sidx = dict((k, float(np.mean(v))) for k, v in seas.items())
    norm = np.mean(list(sidx.values())) if sidx else 1.0
    sidx = dict((k, v / norm) for k, v in sidx.items())
    des = np.array([v / sidx.get(int(m[5:7]), 1.0) for m, v in zip(months, y)])
    # trend on the last 24 months of the de-seasonalised series (robust to an old regime), damped as it runs forward
    k = min(n, 24)
    x = np.arange(k, dtype=float)
    slope, intercept = np.polyfit(x, des[-k:], 1)
    resid = des[-k:] - (slope * x + intercept)
    sd = float(np.std(resid, ddof=2)) if k > 3 else 0.0
    level = float(slope * (k - 1) + intercept)
    phi = 0.92
    last = datetime.date(int(months[-1][:4]), int(months[-1][5:7]), 1)
    fc, cum = [], 0.0
    for h in range(1, 25):
        cum += phi ** h
        mo = (last.month - 1 + h) % 12 + 1
        yr_ = last.year + (last.month - 1 + h) // 12
        base = level + slope * cum
        v = max(0.0, base * sidx.get(mo, 1.0))
        band = 1.28 * sd * math.sqrt(h) * sidx.get(mo, 1.0)   # ~80% range, widening with the horizon
        fc.append({"month": "%04d-%02d" % (yr_, mo), "h": h, "expected": round(v, 1), "low": round(max(0.0, v - band), 1), "high": round(v + band, 1)})
    # each horizon is compared with the SAME three months one year earlier, so seasonality does not pose as growth
    allv = dict(zip(months, [float(v) for v in y]))
    allv.update(dict((f["month"], f["expected"]) for f in fc))

    def year_before(m):
        return "%04d-%s" % (int(m[:4]) - 1, m[5:7])
    horizons = []
    for h in HORIZONS:
        win = [f for f in fc if h - 2 <= f["h"] <= h]
        e, lo, hi = np.mean([f["expected"] for f in win]), np.mean([f["low"] for f in win]), np.mean([f["high"] for f in win])
        ref = [allv.get(year_before(f["month"])) for f in win]
        base = float(np.mean(ref)) if all(r is not None for r in ref) and np.mean(ref) > 0 else None
        horizons.append({"months_ahead": h, "month": fc[h - 1]["month"], "expected_index": round(float(e), 1), "low": round(float(lo), 1), "high": round(float(hi), 1),
                         "change_vs_year_before": None if not base else round(float(e / base - 1.0), 3), "change_low": None if not base else round(float(lo / base - 1.0), 3),
                         "change_high": None if not base else round(float(hi / base - 1.0), 3)})
    names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    per_kw = []
    for kw, g in df.groupby("keyword"):
        g = g.sort_values("month")
        v = g["value"].values
        a, b = (v[-12:].mean(), v[-24:-12].mean()) if len(v) >= 24 else (v[-12:].mean(), None)
        per_kw.append({"keyword": kw, "avg_last_12m": round(float(a), 1), "yoy": None if not b else round(float(a / b - 1.0), 3)})
    per_kw.sort(key=lambda r: -(r["yoy"] if r["yoy"] is not None else -9))
    return {"months": [{"month": m, "index": round(float(v), 1)} for m, v in zip(months, y)], "keywords": int(df["keyword"].nunique()),
            "yearly": yr, "yoy": None if yoy is None else round(yoy, 3), "cagr_2y": None if cagr is None else round(cagr, 3),
            "trend_per_month": round(float(slope / level), 4) if level else None,
            "seasonality": [{"month": names[k - 1], "index": round(100 * v)} for k, v in sorted(sidx.items())],
            "peak_months": [names[k - 1] for k, v in sorted(sidx.items(), key=lambda kv: -kv[1])[:3]], "low_months": [names[k - 1] for k, v in sorted(sidx.items(), key=lambda kv: kv[1])[:2]],
            "forecast": fc, "horizons": horizons, "by_keyword": per_kw[:25],
            "method": "Index of search interest (each keyword indexed to its own mean = 100, then averaged). Projection: linear trend of the last %d de-seasonalised months, damped (φ = 0.92), "
                      "multiplied by the month's seasonal index; range ≈ 80%% from the residual spread, widening with the horizon. An estimate, not a market-size forecast." % k}


def sb_category_scan(inp):
    from sb import textkit as T
    cat = (inp.get("category") or "").strip()
    cc, lang = (inp.get("country_code") or "IN").upper(), (inp.get("lang") or "en").lower()
    queries = [q for q in (inp.get("queries") or []) if q] or ([cat] if cat else [])
    brands = [b for b in (inp.get("brands") or []) if b]
    years = float(inp.get("years") or 3)
    gaps = []
    t0 = time.time()
    news = None
    if inp.get("news", True) and queries:
        try:
            news, g = news_scan(queries, brands, cc, lang, years, (inp.get("brand_hint") or "").strip())
            gaps.extend(g[:8])
        except Exception as e:
            gaps.append("Category news could not be read — %s." % e)
    dm = None
    try:
        dm = demand_model(inp.get("demand"))
    except Exception as e:
        gaps.append("The search-demand series could not be modelled — %s." % e)
    if dm is None and not inp.get("demand"):
        gaps.append("No search-demand history was available, so the category's 2–3 year performance and the projection are not computed.")
    if dm is not None:
        dm["basis"] = inp.get("demand_basis") or "search-interest estimate"
    stop = []
    for b in brands:
        stop.extend(T.tokens(b))
    corp = dict((k, v) for k, v in (inp.get("corpora") or {}).items() if isinstance(v, str) and v.strip())
    heads = [h["title"] for h in (news or {}).get("headlines", [])]
    cloud = T.top_terms(list(corp.values()) + heads, 80, stop + T.tokens(cat))
    news_cloud = T.top_terms(heads, 40, stop + T.tokens(cat)) if heads else []
    log("Category scan finished in %.0fs" % (time.time() - t0))
    return {"news": news, "demand": dm, "cloud": cloud, "news_cloud": news_cloud, "gaps": gaps}


COMMANDS = {"sb_category_scan": sb_category_scan}
