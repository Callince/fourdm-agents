"""Competitor profiles from the shared market stores (slice D, stage S8). Observed figures only — exact counts.

`market_profile` turns stored ad-library rows and public posts into, per brand: activity (active ads, new creatives per
week, median run days), format and placement mix, organic posting rate and engagement, the theme / offer / hook / tone
mix from the tagging ladder, and the footprint the spend model reads. `market_footprints` builds the same footprint per
calendar month (used to rebuild the calibration set).
"""
import json
import os

from pam.util import log, safe_div

FORMAT_ALIASES = {"image_and_meme": "image", "meme": "image", "photo": "image", "img": "image", "images": "image", "videos": "video", "dco": "carousel", "dpa": "carousel", "multi_images": "carousel",
                  "multi_image": "carousel", "carousel": "carousel", "text": "text", "video": "video", "image": "image"}


def _read(path):
    import pandas as pd
    if not path or not os.path.exists(path):
        return pd.DataFrame()
    try:
        df = pd.read_csv(path, keep_default_na=False, dtype=str)
    except pd.errors.EmptyDataError:   # a query with no rows writes a file with no header
        df = pd.DataFrame()
    try:
        os.remove(path)
    except OSError:
        pass
    return df


def _fmt(s):
    s = (s or "").strip().lower()
    return FORMAT_ALIASES.get(s, s or "unknown")


def _shares(series):
    vc = series.value_counts()
    tot = float(vc.sum())
    return dict((str(k), round(v / tot, 4)) for k, v in vc.items()) if tot else {}


def _prep_ads(df):
    import pandas as pd
    if df.empty:
        return df
    df = df.copy()
    df["first_seen"] = pd.to_datetime(df["first_seen"], errors="coerce")
    df["last_seen"] = pd.to_datetime(df["last_seen"], errors="coerce")
    df["active"] = df["active"].astype(str).str.lower().isin(["true", "t", "1"])
    df["format"] = df["format"].map(_fmt)

    def places(v):
        try:
            x = json.loads(v) if v else []
            return [str(p).lower() for p in x] if isinstance(x, list) else []
        except ValueError:
            return []
    df["places"] = df["placements"].map(places) if "placements" in df.columns else [[] for _ in range(len(df))]
    df["tag_confidence"] = pd.to_numeric(df.get("tag_confidence"), errors="coerce")
    return df


def footprint(active_df, new_last_28, end):
    """The spend model's footprint of one brand on one platform at one moment."""
    import numpy as np
    n = int(len(active_df))
    if not n:
        return {"active_ads": 0}
    run = ((end - active_df["first_seen"]).dt.days + 1).clip(lower=1)
    fm = _shares(active_df["format"])
    return {"active_ads": n, "run_days": float(np.nanmedian(run)) if run.notna().any() else None, "new_creatives_per_week": round(new_last_28 / 4.0, 2),
            "video_share": fm.get("video", 0.0), "carousel_share": fm.get("carousel", 0.0), "placements": round(float(active_df["places"].map(len).mean()), 2), "format_mix": fm}


def _platform_block(df, end, cap):
    import numpy as np
    import pandas as pd
    if df.empty:
        return {"active_ads": 0, "total_ads": 0, "new_per_week": None, "run_days_median": None, "formats": {}, "placements": {}, "capped": False}, {"active_ads": 0}
    act = df[df["active"]]
    recent = int((df["first_seen"] >= end - pd.Timedelta(days=27)).sum())
    run = ((end - act["first_seen"]).dt.days + 1).clip(lower=1)
    places = {}
    for ps in act["places"]:
        for p in ps:
            places[p] = places.get(p, 0) + 1
    block = {"active_ads": int(len(act)), "total_ads": int(len(df)), "new_per_week": round(recent / 4.0, 1), "run_days_median": float(np.nanmedian(run)) if len(act) and run.notna().any() else None,
             "formats": _shares(act["format"] if len(act) else df["format"]), "placements": dict((k, round(v / float(len(act)), 4)) for k, v in sorted(places.items(), key=lambda kv: -kv[1])) if len(act) else {},
             # Pulls are active-only and capped: when the ACTIVE ads alone fill the cap, there may be more that were not read.
             "capped": bool(cap and len(act) >= cap)}
    return block, footprint(act, recent, end)


# ───────────── the audit period: what ran, from which accounts, in what shape ─────────────
# Everything below is OBSERVED from the public libraries or INFERRED from what an ad itself shows, and each figure says
# which. Nothing here is a competitor's targeting setup, budget or result: outside the EU the libraries publish none of
# those for commercial ads.

CTA_OBJECTIVE = [
    ("Leads / enquiries", r"sign.?up|book|enquir|inquir|quote|apply|register|contact|call|whatsapp|message|subscribe|test.?ride|get.?offer|request|lead"),
    ("Sales", r"shop|buy|order|purchase"),
    ("App", r"install|download|use.?app|play.?game"),
    ("Site traffic", r"learn.?more|see.?more|view|visit|explore|know.?more|open.?link"),
    ("Video views", r"watch"),
]
SCRIPTS = [("Hindi / Marathi", 0x0900, 0x097F), ("Bengali", 0x0980, 0x09FF), ("Punjabi", 0x0A00, 0x0A7F), ("Gujarati", 0x0A80, 0x0AFF), ("Odia", 0x0B00, 0x0B7F),
           ("Tamil", 0x0B80, 0x0BFF), ("Telugu", 0x0C00, 0x0C7F), ("Kannada", 0x0C80, 0x0CFF), ("Malayalam", 0x0D00, 0x0D7F)]
PLACES = ["mumbai", "delhi", "bengaluru", "bangalore", "hyderabad", "chennai", "kolkata", "pune", "ahmedabad", "jaipur", "lucknow", "surat", "kochi", "coimbatore", "indore", "nagpur", "bhopal", "chandigarh",
          "patna", "guwahati", "visakhapatnam", "vizag", "thiruvananthapuram", "trivandrum", "mysuru", "mysore", "nashik", "vadodara", "ludhiana", "goa", "noida", "gurgaon", "gurugram", "kerala",
          "tamil nadu", "karnataka", "maharashtra", "gujarat", "rajasthan", "punjab", "telangana", "andhra", "west bengal", "uttar pradesh", "madhya pradesh", "odisha", "assam", "bihar", "haryana"]


def _objective(cta_type, cta):
    import re
    t = ("%s %s" % (cta_type or "", cta or "")).lower().replace("_", " ")
    if not t.strip():
        return "No button (reach / brand)"
    for name, rx in CTA_OBJECTIVE:
        if re.search(rx, t):
            return name
    return "Other button"


def _language(text):
    for ch in text or "":
        o = ord(ch)
        for name, lo, hi in SCRIPTS:
            if lo <= o <= hi:
                return name
    return "English / Latin script"


def _landing(url):
    from urllib.parse import urlparse
    if not url:
        return "(no landing page shown)"
    try:
        u = urlparse(url if "://" in url else "https://" + url)
        host = (u.hostname or "").replace("www.", "")
        segs = [x for x in (u.path or "").split("/") if x][:2]
        return (host + ("/" + "/".join(segs) if segs else ""))[:80] or "(no landing page shown)"
    except ValueError:
        return str(url)[:80]


def period_view(df, start, end, asof):
    """One brand's Meta + Google ads → what ran in [start, end]: counts, accounts, weekly rhythm, inferred campaigns,
    targeting signals the ads themselves carry, and outcome proxies."""
    import pandas as pd
    empty = {"start": start.strftime("%Y-%m-%d"), "end": end.strftime("%Y-%m-%d"), "ads": 0, "meta_ads": 0, "google_ads": 0, "versions": 0, "new_ads": 0, "new_per_week": None, "undated": 0, "weekly": [],
             "pages": [], "campaigns": [], "signals": {"objectives": [], "languages": [], "places": [], "placements": [], "eu_targeting": []}, "outcomes": {"median_run_days": None, "long_running": 0, "scaled": 0, "still_live": 0, "longest": []}}
    if df.empty:
        return empty
    df = df.copy()
    for c in ("page_name", "page_url", "page_role", "cta", "cta_type", "landing_url", "versions", "headline", "body", "theme"):
        if c not in df.columns:
            df[c] = ""
    df["versions"] = pd.to_numeric(df["versions"], errors="coerce").fillna(1).clip(lower=1)
    undated = df["first_seen"].isna()
    live = df[undated | ((df["first_seen"] <= end) & (df["last_seen"].isna() | (df["last_seen"] >= start) | df["active"]))]
    if live.empty:
        return empty
    meta = live[live["platform"] == "meta"]
    new = live[(live["first_seen"] >= start) & (live["first_seen"] <= end)]
    weeks = max(1.0, ((end - start).days + 1) / 7.0)
    wk = new.assign(week=new["first_seen"].dt.to_period("W-SUN").dt.start_time).groupby("week").agg(new_ads=("ad_id", "size"), versions=("versions", "sum")).reset_index()
    weekly = [{"week": w.strftime("%Y-%m-%d"), "new_ads": int(n), "versions": int(v)} for w, n, v in zip(wk["week"], wk["new_ads"], wk["versions"])]
    # ad accounts: the advertiser pages the ads ran from
    pages = []
    if len(meta):
        pg = meta.assign(page=meta["page_name"].where(meta["page_name"].astype(str).str.len() > 0, "(page not named)")).groupby("page").agg(
            ads=("ad_id", "size"), versions=("versions", "sum"), live=("active", "sum"), own=("page_role", lambda s: bool((s == "own").any())), url=("page_url", "first")).sort_values("ads", ascending=False)
        pages = [{"page": str(k), "ads": int(r.ads), "versions": int(r.versions), "live_now": int(r.live), "own": bool(r.own), "url": str(r.url)} for k, r in pg.head(12).iterrows()]
        pages_total = int(len(pg))
    else:
        pages_total = 0
    # inferred campaigns: same destination + same kind of button = one push
    live = live.assign(objective=[_objective(a, b) for a, b in zip(live["cta_type"], live["cta"])], landing=[_landing(u) for u in live["landing_url"]],
                       language=[_language("%s %s" % (h, b)) for h, b in zip(live["headline"], live["body"])])
    run_end = live["last_seen"].where(~live["active"], asof).fillna(asof).clip(upper=asof)
    live = live.assign(run_days=((run_end - live["first_seen"]).dt.days + 1).clip(lower=1))
    camps = []
    for (land, obj), g in live.groupby(["landing", "objective"]):
        th = g[g["theme"].astype(str).str.len() > 0]["theme"].value_counts()
        fm = g["format"].value_counts()
        head = g.sort_values("versions", ascending=False)["headline"].astype(str)
        head = next((h for h in head if h.strip()), "")
        camps.append({"landing": str(land), "objective": str(obj), "platforms": sorted(set(g["platform"].astype(str))), "ads": int(len(g)), "versions": int(g["versions"].sum()),
                      "first": g["first_seen"].min().strftime("%Y-%m-%d") if g["first_seen"].notna().any() else None, "last": run_end.loc[g.index].max().strftime("%Y-%m-%d"),
                      "median_run_days": float(g["run_days"].median()) if g["run_days"].notna().any() else None, "live_now": int(g["active"].sum()), "top_format": str(fm.index[0]) if len(fm) else "",
                      "theme": str(th.index[0]) if len(th) else "", "example": head[:110], "pages": int(g["page_name"].replace("", pd.NA).nunique())})
    camps.sort(key=lambda c: (-c["versions"], -c["ads"]))
    # signals an ad carries about who it is for
    def top(series, n=6):
        vc = series.value_counts()
        tot = float(vc.sum())
        return [{"name": str(k), "ads": int(v), "share": round(v / tot, 4)} for k, v in vc.head(n).items()] if tot else []
    text = (live["headline"].astype(str) + " " + live["body"].astype(str) + " " + live["page_name"].astype(str)).str.lower()
    place_hits = [(p, int(text.str.contains(r"\b%s\b" % p, regex=True).sum())) for p in PLACES]
    places = [{"name": p.title(), "ads": n, "share": round(n / float(len(live)), 4)} for p, n in sorted(place_hits, key=lambda x: -x[1]) if n > 0][:8]
    place_counts = {}
    for ps in meta["places"]:
        for p in ps:
            place_counts[p] = place_counts.get(p, 0) + 1
    placements = [{"name": k, "ads": v, "share": round(v / float(len(meta)), 4)} for k, v in sorted(place_counts.items(), key=lambda kv: -kv[1])][:6] if len(meta) else []
    dated = live[live["first_seen"].notna()]
    longest = dated.sort_values("run_days", ascending=False).head(5)
    outcomes = {"median_run_days": float(dated["run_days"].median()) if len(dated) else None, "long_running": int((dated["run_days"] >= 30).sum()), "scaled": int((live["versions"] >= 3).sum()),
                "still_live": int(live["active"].sum()),
                "longest": [{"headline": (str(r.headline) or str(r.body))[:100], "days": int(r.run_days), "versions": int(r.versions), "live_now": bool(r.active), "format": str(r.format), "objective": str(r.objective)} for r in longest.itertuples()]}
    return {"start": start.strftime("%Y-%m-%d"), "end": end.strftime("%Y-%m-%d"), "ads": int(len(live)), "meta_ads": int(len(meta)), "google_ads": int((live["platform"] == "google").sum()),
            "versions": int(live["versions"].sum()), "new_ads": int(len(new)), "new_per_week": round(len(new) / weeks, 1), "undated": int(undated.loc[live.index].sum()), "weekly": weekly,
            "pages": pages, "pages_total": pages_total, "campaigns": camps[:10], "campaigns_total": len(camps),
            "signals": {"objectives": top(live["objective"]), "languages": top(live["language"]), "places": places, "placements": placements},
            "outcomes": outcomes}


def profile(inp):
    """{ads_path, posts_path, entities:[{name, key, is_brand}], end:'YYYY-MM-DD', caps:{meta, google}}
    → {profiles:{key: {...}}, sov:{ad[], social[]}, completeness, theme_agreement, tag_methods}"""
    import pandas as pd
    ads = _prep_ads(_read(inp.get("ads_path")))
    posts = _read(inp.get("posts_path"))
    end = pd.Timestamp(str(inp.get("end"))[:10])
    caps = inp.get("caps") or {}
    win = inp.get("window") or {}
    w_end = pd.Timestamp(str(win.get("end"))[:10]) if win.get("end") else end
    w_start = pd.Timestamp(str(win.get("start"))[:10]) if win.get("start") else w_end - pd.Timedelta(days=89)
    if not posts.empty:
        posts["date"] = pd.to_datetime(posts["date"], errors="coerce")
        for c in ("likes", "comments", "shares", "views", "followers"):
            posts[c] = pd.to_numeric(posts[c], errors="coerce")
        posts = posts[posts["date"] >= end - pd.Timedelta(days=183)]
    out = {}
    fields_ok = fields_n = 0
    agree = agree_n = 0
    methods = {}
    for e in inp.get("entities") or []:
        key = e["key"]
        mine = ads[ads["competitor_key"] == key] if not ads.empty else ads
        meta, fp_meta = _platform_block(mine[mine["platform"] == "meta"] if not mine.empty else mine, end, caps.get("meta"))
        google, fp_google = _platform_block(mine[mine["platform"] == "google"] if not mine.empty else mine, end, caps.get("google"))
        google = {"active_ads": google["active_ads"], "total_ads": google["total_ads"], "formats": google["formats"], "new_per_week": google["new_per_week"], "run_days_median": google["run_days_median"], "capped": google["capped"]}
        themes, offers, hooks, tone = [], [], [], None
        if not mine.empty:
            pool = mine[mine["active"]] if mine["active"].any() else mine
            tagged = pool[pool["theme"].astype(str).str.len() > 0]
            if len(tagged):
                vc = tagged["theme"].value_counts()
                themes = [{"theme": str(k), "share": round(v / float(len(tagged)), 4), "ads": int(v)} for k, v in vc.items()]
                oc = tagged[tagged["offer"].astype(str).str.len() > 0]["offer"].value_counts().head(6)
                offers = [{"offer": str(k), "ads": int(v)} for k, v in oc.items()]
                hc = tagged[tagged["hook"].astype(str).str.len() > 0]["hook"].value_counts().head(4)
                hooks = [{"hook": str(k), "share": round(v / float(len(tagged)), 4)} for k, v in hc.items()]
                tc = tagged[tagged["tone"].astype(str).str.len() > 0]["tone"].value_counts()
                tone = str(tc.index[0]) if len(tc) else None
            for mth, v in mine[mine["tag_method"].astype(str).str.len() > 0]["tag_method"].value_counts().items():
                methods[str(mth)] = methods.get(str(mth), 0) + int(v)
            # Field completeness of what was pulled: an ad with its id, a first-seen date, a format and some text.
            ok = (mine["ad_id"].astype(str).str.len() > 0) & mine["first_seen"].notna() & (mine["format"] != "unknown") & ((mine["headline"].astype(str) + mine["body"].astype(str)).str.len() > 0)
            fields_ok += int(ok.sum())
            fields_n += int(len(mine))
            if "designed_theme" in mine.columns:
                chk = mine[(mine["designed_theme"].astype(str).str.len() > 0) & (mine["theme"].astype(str).str.len() > 0)]
                agree += int((chk["designed_theme"] == chk["theme"]).sum())
                agree_n += int(len(chk))
        organic = []
        eng_total = 0.0
        mp = posts[posts["competitor_key"] == key] if not posts.empty else posts
        if not mp.empty:
            for platform, g in mp.groupby("platform"):
                eng = g[["likes", "comments", "shares"]].fillna(0).sum(axis=1)
                fol = g["followers"].dropna()
                followers = float(fol.iloc[0]) if len(fol) else None
                span = max(1.0, ((g["date"].max() - g["date"].min()).days + 1) / 7.0)
                organic.append({"platform": str(platform), "posts": int(len(g)), "posts_per_week": round(len(g) / span, 2), "engagement_rate": safe_div(float(eng.mean()), followers),
                                "followers": followers, "engagements": float(eng.sum())})
                eng_total += float(eng.sum())
        present = (1 if meta["total_ads"] else 0) + (1 if google["total_ads"] else 0) + (1 if organic else 0)
        period = period_view(mine, w_start, w_end, end) if not mine.empty else period_view(pd.DataFrame(), w_start, w_end, end)
        out[key] = {"name": e["name"], "key": key, "is_brand": bool(e.get("is_brand")), "meta": meta, "google": google, "period": period, "organic": {"platforms": organic, "engagements": eng_total},
                    "themes": themes, "offers": offers, "hooks": hooks, "tone": tone, "footprint": {"meta": fp_meta, "google": fp_google}, "pillars_present": present}
    tot_ads = float(sum(p["meta"]["active_ads"] + p["google"]["active_ads"] for p in out.values()))
    tot_eng = float(sum(p["organic"]["engagements"] for p in out.values()))
    sov_ad = [{"name": p["name"], "key": k, "is_brand": p["is_brand"], "value": p["meta"]["active_ads"] + p["google"]["active_ads"], "share": safe_div(p["meta"]["active_ads"] + p["google"]["active_ads"], tot_ads)} for k, p in out.items()]
    sov_social = [{"name": p["name"], "key": k, "is_brand": p["is_brand"], "value": p["organic"]["engagements"], "share": safe_div(p["organic"]["engagements"], tot_eng)} for k, p in out.items()]
    # Share of voice for the audit period: ads that were live in it, and the same weighted by creative versions.
    tot_p = float(sum(p["period"]["ads"] for p in out.values()))
    tot_v = float(sum(p["period"]["versions"] for p in out.values()))
    sov_period = [{"name": p["name"], "key": k, "is_brand": p["is_brand"], "value": p["period"]["ads"], "share": safe_div(p["period"]["ads"], tot_p),
                   "versions": p["period"]["versions"], "share_versions": safe_div(p["period"]["versions"], tot_v)} for k, p in out.items()]
    log("competitor profiles: %d brand(s), %d stored ad(s), %d public post(s) in the last six months" % (len(out), len(ads), len(posts)))
    return {"profiles": out, "sov": {"ad": sov_ad, "social": sov_social, "period": sov_period}, "completeness": safe_div(fields_ok, fields_n), "records": fields_n,
            "theme_agreement": safe_div(agree, agree_n), "theme_check_items": agree_n, "tag_methods": methods}


def footprints(inp):
    """{ads_path, months:['YYYY-MM-01'…]} → [{competitor_key, platform, month, footprint}] — the footprint as it stood at each month's end."""
    import pandas as pd
    ads = _prep_ads(_read(inp.get("ads_path")))
    out = []
    if ads.empty:
        return out
    for mo in inp.get("months") or []:
        start = pd.Timestamp(str(mo)[:10])
        end = start + pd.offsets.MonthEnd(0)
        for (key, platform), g in ads.groupby(["competitor_key", "platform"]):
            live = g[(g["first_seen"] <= end) & (g["last_seen"].isna() | (g["last_seen"] >= start))]
            if live.empty:
                continue
            recent = int(((g["first_seen"] >= end - pd.Timedelta(days=27)) & (g["first_seen"] <= end)).sum())
            out.append({"competitor_key": str(key), "platform": str(platform), "month": str(mo)[:10], "footprint": footprint(live, recent, end)})
    return out


COMMANDS = {"market_profile": profile, "market_footprints": footprints}
