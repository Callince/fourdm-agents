"""S2 test data: first-party rows for the demo brand, derived from scm.demoworld (deterministic, no network).

`rows(today)` returns the same row shapes the Connect slice stores (gsc_rows, ga4_rows, ga4_pages, ga4_paths,
ga4_events); `aggregate(frames, …)` writes the CSV exports the agents build with SQL, so the Python engine can be
tested without a database. Used by tests/test_s2.py and scripts/s2-test.mts (when the Connect seeder is not there yet).
"""
import datetime
import os

from scm import demoworld as W

URL = "https://" + W.DOMAIN
DEV = [("MOBILE", 0.72), ("DESKTOP", 0.28)]
CVR = {"test ride & buying": 0.07, "price & on-road cost": 0.028, "brand": 0.035, "comparisons": 0.012, "range & battery": 0.008, "charging": 0.006,
       "subsidy & policy": 0.004, "ownership & service": 0.003, "electric scooter (category)": 0.011, "city pages (programmatic)": 0.04}
ENG = {"article": (0.66, 95), "service": (0.58, 60), "product": (0.7, 110), "category": (0.55, 50), "home": (0.6, 45), "location": (0.62, 55), "faq": (0.5, 70), "other": (0.4, 30)}
GA4_COLS = ["sessions", "engaged_sessions", "users", "new_users", "views", "key_events", "leads", "purchases", "revenue", "engagement_seconds"]


def _vis(pos):
    return 0.9 if pos <= 10 else 0.5 if pos <= 20 else 0.2 if pos <= 30 else 0.08


def rows(today=None, days=480):
    today = today or datetime.date.today()
    kws = [k for k in W.keywords() if k["page"]]
    ptype = {p["path"]: (p["page_type"], p["cluster"]) for p in W.pages()}
    gsc, ga4, pages, events = [], [], [], []
    for ago in range(2, days + 1):
        d = today - datetime.timedelta(days=ago)
        ds = d.isoformat()
        season = W.seasonality(d.month)
        per_page = {}
        for k in kws:
            pos = W.position(W.DOMAIN, k, ago)
            if pos is None:
                continue
            for dev, share in DEV:
                imp = k["volume"] / 30.0 * (0.12 if k["kw_type"] == "brand" else 0.9) * season * _vis(pos) * share * (0.85 + 0.3 * W.h("i", k["keyword"], ago, dev))
                ctr = W.ctr(pos) * (1.6 if k["kw_type"] == "brand" else 1.0) * (0.3 if k["keyword"] == "electric scooter test ride" else 1.0)
                imp_i = int(round(imp))
                if imp_i <= 0:
                    continue
                clicks = int(round(imp_i * min(ctr, 0.9)))
                p_main = k["page"]
                split = [(p_main, 1.0)]
                if k["keyword"] == "electric scooter price":      # two pages competing for one query
                    split = [(p_main, 0.62), ("/s2", 0.38)]
                for page, part in split:
                    i2, c2 = int(round(imp_i * part)), int(round(clicks * part))
                    if i2 <= 0:
                        continue
                    gsc.append({"site": URL, "date": ds, "query": k["keyword"], "page": URL + page, "clicks": c2, "impressions": i2,
                                "position": float(pos + (0.4 if dev == "DESKTOP" else 0) + (2 if page != p_main else 0)), "country": "ind", "device": dev, "search_type": "web"})
                    a = per_page.setdefault((page, dev), [0, 0])
                    a[0] += c2
                    a[1] += i2
            if k["keyword"] == "electric scooter subsidy":       # an old page that shows but is never clicked
                gsc.append({"site": URL, "date": ds, "query": k["keyword"], "page": URL + "/blog/old-fame-subsidy-explained", "clicks": 0, "impressions": int(8 + 6 * W.h("z", ago)),
                            "position": 38.0, "country": "ind", "device": "MOBILE", "search_type": "web"})
        for (page, dev), (c, _i) in sorted(per_page.items()):
            hidden = int(round(c * 0.12))
            if hidden:  # clicks whose query Search Console withholds
                gsc.append({"site": URL, "date": ds, "query": "", "page": URL + page, "clicks": hidden, "impressions": hidden * 6, "position": 9.0, "country": "ind", "device": dev, "search_type": "web"})
            sess = (c + hidden) * 0.93
            if sess <= 0:
                continue
            pt, cl = ptype.get(page, ("other", "brand"))
            er, eng_s = ENG.get(pt, ENG["other"])
            cvr = CVR.get(cl, 0.005) * (0.7 if dev == "MOBILE" else 1.5)
            cities = [W.CITIES[int(W.h("c", page, ago, n) * len(W.CITIES))] for n in (0, 1)]
            hourly = ago <= 4
            parts = [(cities[0], 0.6), (cities[1] if cities[1] != cities[0] else "(not set)", 0.4)]
            for city, part in parts:
                s = sess * part
                base = {"date": ds, "channel": "Organic Search", "source_medium": "google / organic", "landing_page": page, "device": dev.lower(), "city": city}
                slots = [(h, wt) for h, wt in zip(range(24), [1, 1, 1, 1, 1, 2, 3, 4, 5, 6, 7, 7, 7, 6, 6, 6, 6, 7, 8, 9, 9, 7, 4, 2])] if hourly else [(None, 1)]
                tot = float(sum(w for _h, w in slots))
                for hour, wt in slots:
                    x = s * wt / tot
                    ga4.append(dict(base, hour=hour, sessions=round(x, 3), engaged_sessions=round(x * er, 3), users=round(x * 0.86, 3), new_users=round(x * 0.86 * 0.62, 3),
                                    views=round(x * (1.25 + er), 3), key_events=round(x * cvr, 3), leads=round(x * cvr, 3), purchases=0, revenue=0, engagement_seconds=round(x * eng_s, 2)))
            if d.weekday() == 0:  # page-level rows, one per week (x7)
                v = sess * 7 * (1.2 + er)
                pages.append({"date": ds, "channel": "Organic Search", "page_path": page, "views": round(v, 2), "users": round(sess * 7 * 0.8, 2), "sessions": round(sess * 7, 2), "entrances": round(sess * 7, 2),
                              "engagement_seconds": round(v * eng_s * 0.8, 1), "key_events": round(sess * 7 * cvr, 2)})
                events.append({"date": ds, "channel": "Organic Search", "event_name": "scroll", "page_path": page, "is_key_event": False, "count": round(v * er * 0.8, 1)})
                if cvr * sess * 7 >= 0.05:
                    events.append({"date": ds, "channel": "Organic Search", "event_name": "generate_lead", "page_path": "/s2/test-ride", "is_key_event": True, "count": round(sess * 7 * cvr, 2)})
        if d.weekday() == 0:
            ga4.append({"date": ds, "hour": None, "channel": "Referral", "source_medium": "chatgpt.com / referral", "landing_page": "/s2", "device": "desktop", "city": "Bengaluru", "sessions": 9, "engaged_sessions": 7,
                        "users": 8, "new_users": 6, "views": 20, "key_events": 1, "leads": 1, "purchases": 0, "revenue": 0, "engagement_seconds": 800})
    # page-to-page edges (reconstructed): per landing page, where its sessions go
    land = {}
    for g in ga4:
        if g["channel"] == "Organic Search":
            a = land.setdefault(g["landing_page"], [0.0, 0.0])
            a[0] += g["sessions"]
            a[1] += g["key_events"]
    paths = []
    frm, to = (today - datetime.timedelta(days=days)).isoformat(), (today - datetime.timedelta(days=2)).isoformat()

    def edge(landing, step, a, b, s, c):
        paths.append({"source": "reconstructed", "from_date": frm, "to_date": to, "channel": "Organic Search", "landing_page": landing, "step": step, "from_page": a, "to_page": b,
                      "sessions": round(s, 1), "conversions": round(c, 1)})
    for page, (s, ke) in sorted(land.items()):
        pt, _cl = ptype.get(page, ("other", "brand"))
        if page == "/s2/test-ride":
            edge(page, 1, page, "(exit)", s * 0.7, ke * 0.85)
            edge(page, 1, page, "/dealers", s * 0.3, ke * 0.15)
            edge(page, 2, "/dealers", "(exit)", s * 0.3, ke * 0.15)
            continue
        ex = 0.78 if pt == "article" else 0.55
        edge(page, 1, page, "(exit)", s * ex, 0)
        nxt = "/s2" if page != "/s2" else "/s2/price"
        edge(page, 1, page, nxt, s * (1 - ex) * 0.7, ke * 0.8)
        home = "/" if page != "/" else "/dealers"
        edge(page, 1, page, home, s * (1 - ex) * 0.3, ke * 0.2)
        edge(page, 2, nxt, "/s2/test-ride", s * (1 - ex) * 0.3, ke * 0.8)
        edge(page, 2, nxt, "(exit)", s * (1 - ex) * 0.3, 0)
        edge(page, 2, nxt, page, s * (1 - ex) * 0.1, 0)
        edge(page, 2, home, "(exit)", s * (1 - ex) * 0.2, 0)
        edge(page, 2, home, "/s2/test-ride", s * (1 - ex) * 0.1, ke * 0.2)
        edge(page, 3, "/s2/test-ride", "(exit)", s * (1 - ex) * 0.4, ke)
    return {"gsc_rows": gsc, "ga4_rows": ga4, "ga4_pages": pages, "ga4_paths": paths, "ga4_events": events}


def aggregate(data, brand_terms, out_dir):
    """The CSV exports of src/server/agents/past/data.ts, rebuilt in pandas. → {name: path, "_keep": True}"""
    import pandas as pd
    from scm.past.common import brand_regex
    rx = brand_regex(brand_terms)
    g = pd.DataFrame(data["gsc_rows"])
    out = {"_keep": True}

    def put(name, df):
        p = os.path.join(out_dir, name + ".csv")
        df.to_csv(p, index=False)
        out[name] = p
    if len(g):
        g = g[g["search_type"] == "web"].copy()
        g["posw"] = g["position"] * g["impressions"]
        g["is_brand"] = g["query"].map(lambda q: -1 if q == "" else (1 if (rx is not None and rx.search(q.lower())) else 0))
        g["month"] = g["date"].str[:7]
        G = ["clicks", "impressions", "posw"]
        put("gsc_daily", g.groupby(["date", "is_brand"], as_index=False)[G].sum())
        put("gsc_dev", g.groupby("device", as_index=False)[G].sum())
        put("gsc_country", g.groupby("country", as_index=False)[G].sum())
        mx = datetime.date.fromisoformat(g["date"].max())
        r0, p0 = (mx - datetime.timedelta(days=90)).isoformat(), (mx - datetime.timedelta(days=180)).isoformat()
        rr, pp = g[g["date"] > r0], g[(g["date"] <= r0) & (g["date"] > p0)]
        qp = g.groupby(["query", "page"], as_index=False)[G].sum()
        for suf, part in (("_r", rr), ("_p", pp)):
            x = part.groupby(["query", "page"], as_index=False)[G].sum().rename(columns={c: c + suf for c in G})
            qp = qp.merge(x, on=["query", "page"], how="left")
        put("gsc_qp", qp.fillna(0))
        put("gsc_qm", g[g["query"] != ""].groupby(["query", "month"], as_index=False)[["clicks", "impressions"]].sum())
        put("gsc_pm", g.groupby(["page", "month"], as_index=False)[["clicks", "impressions"]].sum())
        gq = g[g["query"] != ""].assign(pos=g["position"].round().clip(1, 50).astype(int))
        put("gsc_pos", gq.groupby(["pos", "is_brand"], as_index=False)[["clicks", "impressions"]].sum())
    a = pd.DataFrame(data["ga4_rows"])
    if len(a):
        ai = a[a["source_medium"].str.contains("chatgpt|perplexity|claude.ai|gemini|copilot", case=False, regex=True)]
        put("ga4_ai", ai.assign(engine="chatgpt").groupby("engine", as_index=False)[["sessions", "key_events"]].sum())
        a = a[a["channel"] == "Organic Search"].copy()
        a["month"] = a["date"].str[:7]
        put("ga4_daily", a.groupby(["date", "device"], as_index=False)[GA4_COLS].sum())
        put("ga4_landing", a.groupby(["landing_page", "month"], as_index=False)[GA4_COLS].sum())
        put("ga4_city", a.groupby("city", as_index=False)[GA4_COLS].sum())
        put("ga4_landing_device", a.groupby(["landing_page", "device"], as_index=False)[GA4_COLS].sum())
        put("ga4_landing_city", a.groupby(["landing_page", "city"], as_index=False)[GA4_COLS].sum())
        h = a[a["hour"].notna()].copy()
        if len(h):
            h["dow"] = h["date"].map(lambda s: datetime.date.fromisoformat(s).weekday())
            put("ga4_hour", h.groupby(["dow", "hour"], as_index=False)[["sessions", "key_events"]].sum())
    for name, keys, cols in (("ga4_pages", ["page_path"], ["views", "users", "sessions", "entrances", "engagement_seconds", "key_events"]),
                             ("ga4_paths", ["source", "landing_page", "step", "from_page", "to_page"], ["sessions", "conversions"]),
                             ("ga4_events", ["event_name", "page_path", "is_key_event"], ["count"])):
        df = pd.DataFrame(data[name])
        if len(df):
            put(name, df[df["channel"] == "Organic Search"].groupby(keys, as_index=False)[cols].sum())
    return out
