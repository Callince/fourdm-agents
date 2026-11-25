"""Social, marketplace, review and ad analytics — pandas over rows already read through the platform crawlers.

    sb_social_analyse  {accounts:[{brand, platform, is_brand, profile:{followers,…}, posts:[{id,url,text,date,likes,comments,shares,views,type,hashtags}]}], window_days?}
    sb_market_analyse  {listings:[{brand, platform, query, items:[{title,url,price,currency,rating,reviews_count,brand,sponsored}]}],
                        reviews:[{brand, platform, place?, rating_overall?, reviews_total?, items:[{rating,text,date}]}],
                        ads:[{brand, platform, items:[{text,start_date,format,platforms,cta,landing_url}]}], mentions:[{brand, platform, items:[{title,text,date,likes,comments,subreddit?}]}]}

Every figure is computed here. A rate with a zero or missing denominator is None, never 0.
"""
import math
import re
from collections import Counter

from sb.util import log, safe_div

HASHTAG = re.compile(r"#([A-Za-z0-9_ऀ-ॿ]{2,})")


def _num(v):
    try:
        if v is None or isinstance(v, bool):
            return None
        f = float(v)
        return f if math.isfinite(f) else None
    except Exception:
        return None


def _round(v, n=2):
    return None if v is None else round(float(v), n)


def _posts_frame(posts):
    import pandas as pd
    rows = []
    for p in posts or []:
        if not isinstance(p, dict):
            continue
        text = p.get("text") or ""
        tags = p.get("hashtags") or []
        if isinstance(tags, str):
            tags = [tags]
        tags = [str(t).lstrip("#").lower() for t in tags if t] or [t.lower() for t in HASHTAG.findall(text)]
        rows.append({"id": p.get("id"), "url": p.get("url") or "", "text": str(text), "date": p.get("date"), "likes": _num(p.get("likes")), "comments": _num(p.get("comments")),
                     "shares": _num(p.get("shares")), "views": _num(p.get("views")), "type": (p.get("type") or "post"), "hashtags": tags})
    df = pd.DataFrame(rows, columns=["id", "url", "text", "date", "likes", "comments", "shares", "views", "type", "hashtags"])
    if len(df):
        df["date"] = pd.to_datetime(df["date"], errors="coerce", utc=True)
        df = df.drop_duplicates(subset=["url", "text"])
        # interactions = whatever the platform exposes; a post with no public counts stays None, not 0
        parts = df[["likes", "comments", "shares"]]
        df["interactions"] = parts.sum(axis=1, min_count=1)
        df["words"] = df["text"].str.split().str.len().fillna(0).astype(int)
    return df


def analyse_account(acc, window_days=365):
    import pandas as pd
    from sb import textkit as T
    prof = acc.get("profile") or {}
    followers = _num(prof.get("followers"))
    df = _posts_frame(acc.get("posts"))
    out = {"brand": acc.get("brand"), "platform": acc.get("platform"), "is_brand": bool(acc.get("is_brand")), "url": acc.get("url") or prof.get("url") or "",
           "handle": prof.get("handle") or "", "followers": None if followers is None else int(followers), "posts_total_on_profile": _num(prof.get("posts_count")),
           "bio": (prof.get("bio") or "")[:300], "verified": prof.get("verified"), "posts_sampled": int(len(df)), "note": acc.get("note") or ""}
    if not len(df):
        out.update({"posts_per_week": None, "avg_interactions": None, "median_interactions": None, "engagement_rate": None, "avg_views": None, "formats": [], "top_posts": [],
                    "hashtags": [], "themes": [], "best_days": [], "best_hours": [], "monthly": [], "span_days": None, "caption_words": None, "last_post": None})
        return out
    dated = df.dropna(subset=["date"])
    span = None
    if len(dated) >= 2:
        span = max(1.0, (dated["date"].max() - dated["date"].min()).total_seconds() / 86400.0)
    out["span_days"] = None if span is None else int(round(span))
    out["first_post"] = dated["date"].min().strftime("%Y-%m-%d") if len(dated) else None
    out["last_post"] = dated["date"].max().strftime("%Y-%m-%d") if len(dated) else None
    out["days_since_last_post"] = int((pd.Timestamp.now(tz="UTC") - dated["date"].max()).days) if len(dated) else None
    # frequency over the span the sample covers (n-1 gaps between n posts)
    out["posts_per_week"] = _round(safe_div((len(dated) - 1) * 7.0, span), 2) if span and len(dated) >= 3 else None
    inter = df["interactions"].dropna()
    out["avg_interactions"] = _round(inter.mean(), 1) if len(inter) else None
    out["median_interactions"] = _round(inter.median(), 1) if len(inter) else None
    out["avg_likes"] = _round(df["likes"].dropna().mean(), 1) if df["likes"].notna().any() else None
    out["avg_comments"] = _round(df["comments"].dropna().mean(), 1) if df["comments"].notna().any() else None
    out["avg_shares"] = _round(df["shares"].dropna().mean(), 1) if df["shares"].notna().any() else None
    out["avg_views"] = _round(df["views"].dropna().mean(), 0) if df["views"].notna().any() else None
    # engagement rate = median interactions per post / followers (median resists one viral post)
    out["engagement_rate"] = _round(safe_div(out["median_interactions"], followers), 5) if followers else None
    out["engagement_rate_basis"] = "median interactions per post ÷ followers" if followers else "followers not available"
    out["caption_words"] = int(round(df["words"].median()))
    fm = []
    for t, g in df.groupby(df["type"].astype(str).str.lower()):
        gi = g["interactions"].dropna()
        fm.append({"format": t, "posts": int(len(g)), "share": _round(safe_div(len(g), len(df)), 3), "avg_interactions": _round(gi.mean(), 1) if len(gi) else None,
                   "avg_views": _round(g["views"].dropna().mean(), 0) if g["views"].notna().any() else None})
    out["formats"] = sorted(fm, key=lambda r: -r["posts"])
    top = df.dropna(subset=["interactions"]).sort_values("interactions", ascending=False).head(5)
    out["top_posts"] = [{"url": r.url, "text": r.text[:240], "date": r.date.strftime("%Y-%m-%d") if pd.notna(r.date) else None, "interactions": int(r.interactions), "type": str(r.type),
                         "views": None if pd.isna(r.views) else int(r.views)} for r in top.itertuples()]
    low = df.dropna(subset=["interactions"]).sort_values("interactions").head(3)
    out["weakest_posts"] = [{"url": r.url, "text": r.text[:200], "interactions": int(r.interactions), "type": str(r.type)} for r in low.itertuples()]
    tags = Counter(t for tl in df["hashtags"] for t in tl)
    out["hashtags"] = [{"tag": t, "posts": c} for t, c in tags.most_common(15)]
    stop = T.tokens(acc.get("brand") or "") + [t for t, _ in tags.most_common(40)]
    out["themes"] = T.top_terms([HASHTAG.sub(" ", x) for x in df["text"].tolist()], 25, stop)
    if len(dated) >= 6:
        local = dated.assign(local=dated["date"].dt.tz_convert("Asia/Kolkata"))
        dn = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
        bd = local.groupby(local["local"].dt.dayofweek).agg(posts=("id", "size"), avg=("interactions", "mean")).reset_index()
        out["best_days"] = [{"day": dn[int(r["local"])], "posts": int(r["posts"]), "avg_interactions": _round(r["avg"], 1) if pd.notna(r["avg"]) else None} for _, r in bd.iterrows()]
        local = local.assign(slot=(local["local"].dt.hour // 3) * 3)
        bh = local.groupby("slot").agg(posts=("id", "size"), avg=("interactions", "mean")).reset_index()
        out["best_hours"] = [{"slot": "%02d:00–%02d:00 IST" % (int(r["slot"]), int(r["slot"]) + 3), "posts": int(r["posts"]), "avg_interactions": _round(r["avg"], 1) if pd.notna(r["avg"]) else None} for _, r in bh.iterrows()]
        mo = dated.groupby(dated["date"].dt.strftime("%Y-%m")).agg(posts=("id", "size"), interactions=("interactions", "sum")).reset_index().rename(columns={"date": "month"})
        out["monthly"] = [{"month": r["month"], "posts": int(r["posts"]), "interactions": None if pd.isna(r["interactions"]) else int(r["interactions"])} for _, r in mo.iterrows()][-18:]
    else:
        out["best_days"], out["best_hours"], out["monthly"] = [], [], []
    out["sample_captions"] = [t[:260] for t in df.sort_values("date", ascending=False)["text"].tolist() if len(t) > 30][:8]
    return out


def sb_social_analyse(inp):
    accounts = [a for a in (inp.get("accounts") or []) if isinstance(a, dict)]
    res = [analyse_account(a, int(inp.get("window_days") or 365)) for a in accounts]
    log("Social: %d account(s) analysed, %d posts" % (len(res), sum(r["posts_sampled"] for r in res)))
    # platform league table: each brand against the others on the same platform
    league = []
    plats = sorted(set(r["platform"] for r in res))
    for pl in plats:
        rows = [r for r in res if r["platform"] == pl]

        def rank(key, r):
            vals = sorted([x[key] for x in rows if x.get(key) is not None], reverse=True)
            return (vals.index(r[key]) + 1) if r.get(key) is not None and vals else None
        for r in rows:
            league.append({"platform": pl, "brand": r["brand"], "is_brand": r["is_brand"], "followers": r["followers"], "posts_per_week": r["posts_per_week"],
                           "median_interactions": r["median_interactions"], "engagement_rate": r["engagement_rate"], "avg_views": r.get("avg_views"),
                           "rank_followers": rank("followers", r), "rank_engagement": rank("engagement_rate", r), "rank_frequency": rank("posts_per_week", r), "of": len(rows)})
    # per-brand roll-up
    brands = {}
    for r in res:
        b = brands.setdefault(r["brand"], {"brand": r["brand"], "is_brand": r["is_brand"], "platforms": 0, "followers_total": 0, "have_followers": 0, "posts_sampled": 0, "er": [], "ppw": []})
        b["platforms"] += 1
        b["posts_sampled"] += r["posts_sampled"]
        if r["followers"] is not None:
            b["followers_total"] += r["followers"]
            b["have_followers"] += 1
        if r["engagement_rate"] is not None:
            b["er"].append(r["engagement_rate"])
        if r["posts_per_week"] is not None:
            b["ppw"].append(r["posts_per_week"])
    roll = []
    for b in brands.values():
        roll.append({"brand": b["brand"], "is_brand": b["is_brand"], "platforms_read": b["platforms"], "followers_total": b["followers_total"] if b["have_followers"] else None,
                     "posts_sampled": b["posts_sampled"], "avg_engagement_rate": _round(safe_div(sum(b["er"]), len(b["er"])), 5), "posts_per_week_all": _round(sum(b["ppw"]), 2) if b["ppw"] else None})
    return {"accounts": res, "league": league, "brands": roll, "platforms": plats}


# ───────────── marketplaces, reviews, ads, community mentions ─────────────

POS = r"\b(good|great|excellent|love\w*|best|amazing|awesome|perfect|fresh|tasty|delicious|quality|recommend\w*|happy|satisf\w+|nice|super|worth|fast|genuine|smooth|comfortable)\b"
NEG = r"\b(bad|worst|poor|terrible|awful|waste|fake|damag\w+|broken|late|delay\w*|refund\w*|return\w*|complain\w*|rude|expired|stale|spoil\w*|overpriced|costly|expensive|never|not good|disappoint\w+|issue\w*|problem\w*|defect\w*|leak\w*|scam)\b"


def _brand_match(brand, text):
    b = re.sub(r"[^a-z0-9]+", " ", (brand or "").lower()).strip()
    t = re.sub(r"[^a-z0-9]+", " ", (text or "").lower())
    return bool(b) and (" %s " % b) in (" %s " % t)


def analyse_listings(l):
    import statistics as S
    items = [i for i in (l.get("items") or []) if isinstance(i, dict) and i.get("title")]
    brand = l.get("brand") or ""
    own = [i for i in items if _brand_match(brand, i.get("brand") or "") or _brand_match(brand, i.get("title") or "")]
    prices = [_num(i.get("price")) for i in own if _num(i.get("price"))]
    ratings = [(_num(i.get("rating")), _num(i.get("reviews_count")) or 0) for i in own if _num(i.get("rating"))]
    wsum = sum(r * max(n, 1) for r, n in ratings)
    wn = sum(max(n, 1) for r, n in ratings)
    other = Counter((i.get("brand") or "").strip() for i in items if i not in own and (i.get("brand") or "").strip())
    first = next((k + 1 for k, i in enumerate(items) if i in own), None)
    return {"brand": brand, "platform": l.get("platform"), "query": l.get("query"), "results_read": len(items), "own_listings": len(own),
            "share_of_results": _round(safe_div(len(own), len(items)), 3), "first_own_position": first,
            "sponsored_results": sum(1 for i in items if i.get("sponsored")), "own_sponsored": sum(1 for i in own if i.get("sponsored")),
            "price_min": min(prices) if prices else None, "price_median": _round(S.median(prices), 2) if prices else None, "price_max": max(prices) if prices else None,
            "currency": next((i.get("currency") for i in own if i.get("currency")), None),
            "rating_weighted": _round(safe_div(wsum, wn), 2), "ratings_total": int(sum(n for _r, n in ratings)) if ratings else None,
            "other_brands_in_results": [{"brand": b, "results": c} for b, c in other.most_common(8)],
            "top_own": [{"title": (i.get("title") or "")[:120], "url": i.get("url"), "price": _num(i.get("price")), "rating": _num(i.get("rating")), "reviews": _num(i.get("reviews_count"))}
                        for i in sorted(own, key=lambda i: -(_num(i.get("reviews_count")) or 0))[:6]]}


def analyse_reviews(r):
    from sb import textkit as T
    items = [i for i in (r.get("items") or []) if isinstance(i, dict)]
    stars = [_num(i.get("rating")) for i in items if _num(i.get("rating")) is not None]
    dist = Counter(int(round(s)) for s in stars)
    pos = [i.get("text") or "" for i in items if (_num(i.get("rating")) or 0) >= 4 and i.get("text")]
    neg = [i.get("text") or "" for i in items if _num(i.get("rating")) is not None and _num(i.get("rating")) <= 2 and i.get("text")]
    stop = T.tokens(r.get("brand") or "")
    return {"brand": r.get("brand"), "platform": r.get("platform"), "place": r.get("place"), "rating_overall": _num(r.get("rating_overall")), "reviews_total": _num(r.get("reviews_total")),
            "reviews_sampled": len(items), "sample_avg": _round(safe_div(sum(stars), len(stars)), 2),
            "distribution": [{"stars": s, "reviews": dist.get(s, 0)} for s in (5, 4, 3, 2, 1)] if stars else [],
            "negative_share": _round(safe_div(sum(1 for s in stars if s <= 2), len(stars)), 3),
            "praise_terms": [x["text"] for x in T.top_terms(pos, 12, stop)], "complaint_terms": [x["text"] for x in T.top_terms(neg, 12, stop)],
            "praise_quotes": [t[:220] for t in sorted(pos, key=len, reverse=True)[:3]], "complaint_quotes": [t[:220] for t in sorted(neg, key=len, reverse=True)[:4]],
            "basis": "the platform's own overall rating where given; themes from the %d most recent reviews read" % len(items)}


def analyse_ads(a):
    from sb import textkit as T
    items = [i for i in (a.get("items") or []) if isinstance(i, dict)]
    fmt = Counter(str(i.get("format") or "unknown").lower() for i in items)
    cta = Counter(str(i.get("cta") or "").strip() for i in items if i.get("cta"))
    plats = Counter()
    for i in items:
        p = i.get("platforms") or []
        for x in (p if isinstance(p, list) else [p]):
            if x:
                plats[str(x).lower()] += 1
    texts = [str(i.get("text") or "") for i in items if i.get("text")]
    uniq = list(dict.fromkeys(t.strip() for t in texts if len(t.strip()) > 20))
    starts = sorted(str(i.get("start_date"))[:10] for i in items if i.get("start_date"))
    lands = Counter(re.sub(r"[?#].*$", "", str(i.get("landing_url") or "")) for i in items if i.get("landing_url"))
    return {"brand": a.get("brand"), "platform": a.get("platform"), "ads_read": len(items), "unique_copies": len(uniq),
            "formats": [{"format": k, "ads": v} for k, v in fmt.most_common(6)], "ctas": [{"cta": k, "ads": v} for k, v in cta.most_common(6)],
            "placements": [{"placement": k, "ads": v} for k, v in plats.most_common(6)], "oldest_running": starts[0] if starts else None, "newest": starts[-1] if starts else None,
            "landing_pages": [{"url": k, "ads": v} for k, v in lands.most_common(5)],
            "themes": [x["text"] for x in T.top_terms(uniq, 15, T.tokens(a.get("brand") or ""))], "sample_copies": [t[:300] for t in uniq[:6]],
            "tone": T.tone_profile(" ".join(uniq))[:4]}


def analyse_mentions(m):
    from sb import textkit as T
    items = [i for i in (m.get("items") or []) if isinstance(i, dict)]
    brand = m.get("brand") or ""
    rel = [i for i in items if _brand_match(brand, "%s %s" % (i.get("title") or "", i.get("text") or ""))]
    texts = ["%s. %s" % (i.get("title") or "", i.get("text") or "") for i in rel]
    pos = sum(len(re.findall(POS, t, flags=re.I)) for t in texts)
    neg = sum(len(re.findall(NEG, t, flags=re.I)) for t in texts)
    subs = Counter(str(i.get("subreddit") or "") for i in rel if i.get("subreddit"))
    top = sorted(rel, key=lambda i: -((_num(i.get("likes")) or 0) + (_num(i.get("comments")) or 0)))[:6]
    return {"brand": brand, "platform": m.get("platform"), "results_read": len(items), "mentions": len(rel),
            "positive_words": pos, "negative_words": neg, "sentiment_balance": _round(safe_div(pos - neg, pos + neg), 2),
            "sentiment_basis": "count of positive vs negative words in the matching posts — a rough lexicon signal, not a classifier",
            "communities": [{"community": k, "posts": v} for k, v in subs.most_common(8)], "themes": [x["text"] for x in T.top_terms(texts, 15, T.tokens(brand))],
            "top_threads": [{"title": (i.get("title") or i.get("text") or "")[:160], "url": i.get("url"), "score": _num(i.get("likes")), "comments": _num(i.get("comments")), "date": str(i.get("date") or "")[:10]} for i in top]}


def sb_market_analyse(inp):
    out = {"listings": [analyse_listings(l) for l in inp.get("listings") or []], "reviews": [analyse_reviews(r) for r in inp.get("reviews") or []],
           "ads": [analyse_ads(a) for a in inp.get("ads") or []], "mentions": [analyse_mentions(m) for m in inp.get("mentions") or []]}
    log("Touchpoints: %d listing set(s), %d review set(s), %d ad set(s), %d mention set(s)" % (len(out["listings"]), len(out["reviews"]), len(out["ads"]), len(out["mentions"])))
    return out


COMMANDS = {"sb_social_analyse": sb_social_analyse, "sb_market_analyse": sb_market_analyse}
