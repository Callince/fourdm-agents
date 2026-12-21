"""The demo brand's first-party data: twelve months (six of history + the six-month audit window) for every table a
real pull writes, generated from bmm.demoworld and written as CSV files the app bulk-loads.

    demofirst_generate {out_dir, start?, end?}  →  {files{table: path}, counts{table: n}, window{…}, totals{…}}

Deterministic: one seeded generator, drawn in a fixed order — the same window always gives the same rows.
Synthetic; the app refuses to load it for anything but the demo brand.
"""
import datetime, os

from bmm import demoworld as W
from bmm.util import log

DAY = datetime.timedelta(days=1)


def _alloc(total, p, groups, rng):
    """Split integer totals over rows so each group sums exactly: cumulative rounding with a random offset per group.
    `total` is the group's total repeated on each of its rows, `p` a non-negative weight per row."""
    import numpy as np
    import pandas as pd
    g = pd.Series(groups)
    w = pd.Series(np.asarray(p, dtype=float))
    den = w.groupby(g, sort=False).transform("sum").replace(0, np.nan)
    cum = (w.groupby(g, sort=False).cumsum() / den).fillna(0.0).to_numpy()
    prev = cum - (w / den).fillna(0.0).to_numpy()
    codes, _ = pd.factorize(g, sort=False)
    u = rng.random(codes.max() + 1 if len(codes) else 0)[codes]
    t = np.asarray(total, dtype=float)
    return (np.floor(t * cum + u + 1e-9) - np.floor(t * prev + u + 1e-9)).clip(min=0)


def _campaign_days(w):
    """One row per campaign and live day with the designed spend and economics."""
    import pandas as pd
    rows = []
    for c in W.CAMPAIGNS:
        d = w["history_start"]
        while d <= w["end"]:
            s = W.planned_spend(c, d, w)
            if s > 0:
                p = W.params(c, d, w)
                rows.append({"key": c["key"], "date": d, "win": W.in_window(d, w), "plan": s, "cpm": p["cpm"], "ctr": p["ctr"], "cvr": p["cvr"], "link_ratio": p["link_ratio"],
                             "view_rate": p["view_rate"], "thru_rate": p["thru_rate"], "eng_rate": p["eng_rate"], "daily_freq": p["daily_freq"]})
            d += DAY
    return pd.DataFrame(rows)


def _ad_rows(cd, w, rng):
    import numpy as np
    import pandas as pd
    parts = []
    for c in W.CAMPAIGNS:
        days = cd[cd["key"] == c["key"]].reset_index(drop=True)
        if days.empty:
            continue
        meta = c["platform"] == "meta"
        combos = []
        for ai, a in enumerate(c["adsets"]):
            for ci, cr in enumerate(c["creatives"]):
                for pl in c["placements"]:
                    combos.append({"ai": ai, "adset": a[0], "audience": a[1], "a_share": a[3], "a_cpm": a[4], "a_cvr": a[5], "ci": ci, "ad": cr[0], "format": cr[1], "narrative": cr[2],
                                   "c_share": cr[3], "c_ctr": cr[4], "c_cvr": cr[5], "pl": pl[0], "p_share": pl[1], "p_cpm": pl[2], "p_ctr": pl[3]})
        k = pd.DataFrame(combos)
        f = days.merge(k, how="cross")
        n_hist = c.get("history_adsets")
        if n_hist:
            f = f[f["win"] | (f["ai"] < n_hist)].reset_index(drop=True)
        n = len(f)
        wgt = f["a_share"].to_numpy() * f["c_share"].to_numpy() * f["p_share"].to_numpy() * np.exp(rng.normal(0, 0.16, n))
        den = pd.Series(wgt).groupby(f["date"].to_numpy(), sort=False).transform("sum").to_numpy()
        spend = np.round(f["plan"].to_numpy() * wgt / den, 2)
        cpm = f["cpm"].to_numpy() * f["a_cpm"].to_numpy() * f["p_cpm"].to_numpy() * np.exp(rng.normal(0, 0.05, n))
        impressions = np.floor(spend / cpm * 1000.0)
        ctr = np.clip(f["ctr"].to_numpy() * f["c_ctr"].to_numpy() * f["p_ctr"].to_numpy(), 0, 0.9)
        clicks = np.minimum(rng.poisson(impressions * ctr), impressions)
        link = rng.binomial(clicks.astype(np.int64), np.clip(f["link_ratio"].to_numpy(), 0, 1)) if meta else clicks.copy()
        leads = np.minimum(rng.poisson(link * f["cvr"].to_numpy() * f["a_cvr"].to_numpy() * f["c_cvr"].to_numpy()), link)
        video = (f["format"].to_numpy() == "video") | (c["campaign_type"] in ("video", "pmax"))
        views = np.where(video, rng.binomial(impressions.astype(np.int64), np.clip(f["view_rate"].to_numpy(), 0, 1)), 0)
        thru = np.where(video, np.minimum(rng.binomial(impressions.astype(np.int64), np.clip(f["thru_rate"].to_numpy(), 0, 1)), views), 0)
        eng = rng.poisson(impressions * f["eng_rate"].to_numpy()) + clicks
        reach = np.minimum(impressions, np.ceil(impressions / (f["daily_freq"].to_numpy() * np.exp(rng.normal(0, 0.03, n)))))
        slug = f["ad"].str.lower().str.replace(r"[^a-z0-9]+", "-", regex=True)
        out = pd.DataFrame({
            "platform": c["platform"], "medium": f["pl"] if meta else c["medium"], "account_id": W.ACCOUNTS[c["platform"]]["id"], "campaign": c["name"], "campaign_objective": c["objective"],
            "adset": f["adset"], "audience": f["audience"], "ad": f["ad"], "narrative": f["narrative"], "date": f["date"],
            "spend": spend, "impressions": impressions, "reach": reach, "clicks": clicks, "leads": leads, "conversions": leads, "revenue": 0.0, "video_views": views,
            "currency": W.CURRENCY, "campaign_ext_id": c["ext_id"], "adset_ext_id": [c["ext_id"] + "%02d" % (i + 1) for i in f["ai"]], "ad_ext_id": [c["ext_id"] + "%02d%02d" % (i + 1, j + 1) for i, j in zip(f["ai"], f["ci"])],
            "campaign_type": c["campaign_type"], "format": f["format"], "placement": f["pl"] if meta else "", "device": "mobile" if meta else f["pl"],
            "landing_url": W.SITE + c["ga4"]["landing"], "link_clicks": link, "engagements": eng, "thruplays": thru, "purchases": 0.0, "installs": 0.0,
            "creative_url": "https://cdn." + W.DOMAIN + "/creatives/" + slug + ".jpg", "key": c["key"], "win": f["win"],
        })
        parts.append(out[out["impressions"] > 0])
    return pd.concat(parts, ignore_index=True)


def _month(s):
    import pandas as pd
    return pd.to_datetime(s).dt.to_period("M").dt.to_timestamp().dt.date


def _account_totals(ad):
    """What each platform reports for the account by month — pulled separately from the detail rows. A real platform
    total differs from the summed rows by rounding and late adjustments: here by under 0.3%."""
    import pandas as pd
    t = ad.assign(month=_month(ad["date"])).groupby(["platform", "account_id", "month"], as_index=False)[["spend", "impressions", "clicks"]].sum()
    f = [1.0 + 0.005 * (W.rnd("acct-total", p, str(m)) - 0.5) for p, m in zip(t["platform"], t["month"])]
    t["spend"] = (t["spend"] * f).round(2)
    t["currency"] = W.CURRENCY
    return t[["platform", "account_id", "currency", "month", "spend", "impressions", "clicks"]]


def _reach(ad, cd, w):
    """Weekly reach and frequency per campaign (and per Meta ad set), plus one row per flight — reach is not additive over days."""
    import numpy as np
    import pandas as pd
    out = []
    freq = cd.set_index(["key", "date"])["daily_freq"]
    a = ad.copy()
    a["dts"] = pd.to_datetime(a["date"])
    a["week"] = (a["dts"] - pd.to_timedelta(a["dts"].dt.weekday, unit="D")).dt.date
    for c in W.CAMPAIGNS:
        x = a[a["key"] == c["key"]]
        if x.empty:
            continue
        acct = W.ACCOUNTS[c["platform"]]["id"]
        pool = (c.get("reach") or {}).get("pool")

        def weekly(frame, level, adset=""):
            g = frame.groupby("week", as_index=False).agg(impressions=("impressions", "sum"), spend=("spend", "sum"), first=("date", "min"), last=("date", "max"))
            rows = []
            for r in g.itertuples(index=False):
                df = float(np.mean([freq.get((c["key"], r.first + DAY * i), c.get("daily_freq", 1.2)) for i in range((r.last - r.first).days + 1)]))
                wf = max(1.0, 1.0 + (df - 1.0) * 3.2 * min(1.0, ((r.last - r.first).days + 1) / 7.0))
                reach = max(1.0, round(r.impressions / wf))
                rows.append({"platform": c["platform"], "account_id": acct, "level": level, "campaign": c["name"], "adset": adset, "ad": "", "period_start": r.first, "period_end": r.last,
                             "reach": reach, "frequency": round(r.impressions / reach, 3), "impressions": r.impressions, "spend": round(r.spend, 2)})
            return rows

        wk = weekly(x, "campaign")
        out += wk
        if c["platform"] == "meta":
            for name, frame in x.groupby("adset", sort=False):
                out += weekly(frame, "adset", name)
        for fa, fb in W.flights(c, w):
            for lo, hi in ((max(fa, w["history_start"]), min(fb, w["history_end"])), (max(fa, w["start"]), min(fb, w["end"]))):
                if hi < lo:
                    continue
                seg = [r for r in wk if lo <= r["period_start"] <= hi]
                imps = sum(r["impressions"] for r in seg)
                if not imps:
                    continue
                summed = sum(r["reach"] for r in seg)
                # people overlap from week to week: a finite pool saturates, otherwise about half of each later week is new
                reach = pool * (1.0 - np.exp(-summed / pool)) if pool else max(max(r["reach"] for r in seg), summed * 0.52)
                reach = max(1.0, round(min(reach, imps)))
                out.append({"platform": c["platform"], "account_id": acct, "level": "campaign", "campaign": c["name"], "adset": "", "ad": "", "period_start": lo, "period_end": hi,
                            "reach": reach, "frequency": round(imps / reach, 3), "impressions": imps, "spend": round(sum(r["spend"] for r in seg), 2)})
    df = pd.DataFrame(out)
    # the account by month: people reached by several campaigns are counted once
    camp = df[(df["level"] == "campaign") & ((pd.to_datetime(df["period_end"]) - pd.to_datetime(df["period_start"])).dt.days <= 6)].copy()
    camp["month"] = _month(camp["period_start"])
    acc = camp.groupby(["platform", "account_id", "month"], as_index=False).agg(reach=("reach", "sum"), impressions=("impressions", "sum"), spend=("spend", "sum"))
    acc["reach"] = (acc["reach"] * 0.46).round()
    acc["frequency"] = (acc["impressions"] / acc["reach"]).round(3)
    acc["level"], acc["campaign"], acc["adset"], acc["ad"] = "account", "", "", ""
    acc["period_start"] = acc["month"]
    acc["period_end"] = [(W._add_months(m, 1) - DAY) for m in acc["month"]]
    return pd.concat([df, acc[df.columns]], ignore_index=True)


def _search(ad, cd, rng):
    """Search terms, keywords with Quality Score (month grain) and daily impression share for the three search campaigns."""
    import numpy as np
    import pandas as pd
    terms, kws, shares = [], [], []
    for key in ("search_brand", "search_nonbrand", "search_conquest"):
        c = W.campaign(key)
        x = ad[ad["key"] == key]
        acct = W.ACCOUNTS["google_ads"]["id"]
        mon = x.assign(month=_month(x["date"])).groupby("month", as_index=False)[["spend", "impressions", "clicks", "leads"]].sum()
        st = W.SEARCH_TERMS[key]
        for m in mon.itertuples(index=False):
            sh = np.array([t["share"] * (0.85 + 0.3 * W.rnd("term", key, t["term"], str(m.month))) for t in st])
            sh = sh / sh.sum() * sum(t["share"] for t in st)
            # irrelevant terms are cheap, low-intent clicks: a little cheaper per click, poorer CTR
            cpc_f = np.array([0.82 + 0.4 * W.rnd("term-cpc", key, t["term"]) if t["relevant"] else 0.7 + 0.25 * W.rnd("term-cpc", key, t["term"]) for t in st])
            ctr_f = np.array([0.85 + 0.4 * W.rnd("term-ctr", key, t["term"]) if t["relevant"] else 0.45 + 0.25 * W.rnd("term-ctr", key, t["term"]) for t in st])
            spend = m.spend * sh
            cl = spend / cpc_f
            cl = np.floor(cl / cl.sum() * m.clicks * sh.sum())
            im = np.maximum(cl, np.floor(cl / ctr_f / (cl / ctr_f).sum() * m.impressions * sh.sum())) if cl.sum() else cl
            p = cl * np.array([t["cvr_f"] for t in st])
            conv = rng.multinomial(int(rng.binomial(int(m.leads), 0.96)), p / p.sum()) if p.sum() > 0 else np.zeros(len(st))
            conv = np.minimum(conv, cl)
            for i, t in enumerate(st):
                if cl[i] <= 0:
                    continue
                terms.append({"platform": "google_ads", "account_id": acct, "campaign": c["name"], "adgroup": t["adgroup"], "search_term": t["term"], "match_type": t["match_type"], "month": m.month,
                              "spend": round(float(spend[i]), 2), "impressions": float(im[i]), "clicks": float(cl[i]), "conversions": float(conv[i]), "revenue": 0.0})
            kw = W.KEYWORDS[key]
            ks = np.array([k[3] * (0.9 + 0.2 * W.rnd("kw", key, k[0], str(m.month))) for k in kw])
            ks = ks / ks.sum()
            kcl = _exact(m.clicks, ks)
            kim = np.maximum(kcl, _exact(m.impressions, ks * np.array([1.25 - 0.05 * k[4] for k in kw])))
            kp = kcl * np.array([0.4 + 0.1 * k[4] for k in kw])
            kconv = np.minimum(rng.multinomial(int(m.leads), kp / kp.sum()), kcl) if kp.sum() > 0 else np.zeros(len(kw))
            ksp = np.round(m.spend * ks, 2)
            ksp[0] = round(m.spend - ksp[1:].sum(), 2)
            for i, k in enumerate(kw):
                qs = int(min(10, max(1, k[4] + (1 if W.rnd("qs", key, k[0], str(m.month)) > 0.86 else -1 if W.rnd("qs", key, k[0], str(m.month)) < 0.12 else 0))))
                kws.append({"platform": "google_ads", "account_id": acct, "campaign": c["name"], "adgroup": k[2], "keyword": k[0], "match_type": k[1], "month": m.month,
                            "quality_score": qs, "expected_ctr": k[5], "ad_relevance": k[6], "landing_page_experience": k[7],
                            "spend": float(ksp[i]), "impressions": float(kim[i]), "clicks": float(kcl[i]), "conversions": float(kconv[i])})
        base = W.IMPRESSION_SHARE[key]
        day = x.groupby("date", as_index=False)[["spend", "impressions"]].sum()
        n = len(day)
        is_ = np.clip(base["is"] + rng.normal(0, 0.025, n), 0.05, 0.99)
        lb = np.clip(base["lost_budget"] + rng.normal(0, 0.015, n), 0.0, 1.0 - is_)
        shares.append(pd.DataFrame({"platform": "google_ads", "account_id": acct, "campaign": c["name"], "date": day["date"], "impression_share": is_.round(4), "lost_budget": lb.round(4),
                                    "lost_rank": (1.0 - is_ - lb).clip(min=0).round(4), "top_share": np.clip(base["top"] + rng.normal(0, 0.03, n), 0, 1).round(4),
                                    "abs_top_share": np.clip(base["abs_top"] + rng.normal(0, 0.03, n), 0, 1).round(4), "impressions": day["impressions"], "spend": day["spend"].round(2)}))
    return pd.DataFrame(terms), pd.DataFrame(kws), pd.concat(shares, ignore_index=True)


def _exact(total, shares):
    """Integers that follow `shares` and sum exactly to `total`."""
    import numpy as np
    s = np.asarray(shares, dtype=float)
    s = s / s.sum()
    cum = np.floor(np.cumsum(s) * total + 0.5)
    cum[-1] = total
    return np.diff(np.concatenate([[0.0], cum])).clip(min=0)


def _ga4(ad, w, rng, lift):
    """GA4 by day × channel × source/medium × campaign × landing page × device × city, pages, events and reconstructed paths."""
    import numpy as np
    import pandas as pd
    cdt = ad.groupby(["key", "date"], as_index=False)[["link_clicks", "leads"]].sum()
    rows, ev, summ = [], [], []
    for c in W.CAMPAIGNS:
        g = c["ga4"]
        x = cdt[cdt["key"] == c["key"]].reset_index(drop=True)
        if x.empty:
            continue
        n = len(x)
        lc = x["link_clicks"].to_numpy()
        sess = rng.binomial(lc.astype(np.int64), np.clip(g["session_ratio"] * np.exp(rng.normal(0, 0.04, n)), 0, 1))
        engd = rng.binomial(sess, np.clip(g["engaged"] * np.exp(rng.normal(0, 0.05, n)), 0, 1))
        users = np.floor(sess * 0.9)
        new_users = np.floor(users * (0.22 if c["funnel"] == "retargeting" else 0.74))
        views = np.maximum(sess, np.round(sess * g["pages"] * np.exp(rng.normal(0, 0.06, n))))
        secs = np.round(sess * g["secs"] * np.exp(rng.normal(0, 0.08, n)), 1)
        gl = np.minimum(rng.binomial(x["leads"].to_numpy().astype(np.int64), 0.88), sess)         # generate_lead seen on the site
        wa = rng.poisson(sess * g["key_rate"] * 0.22)
        call = rng.poisson(sess * g["key_rate"] * 0.12)
        day = pd.DataFrame({"key": c["key"], "date": x["date"], "sessions": sess, "engaged_sessions": engd, "users": users, "new_users": new_users, "views": views, "engagement_seconds": secs,
                            "leads": gl, "key_events": gl + wa + call})
        summ.append(day.assign(channel=g["channel"], landing=g["landing"], wa=wa, call=call, source_medium=g["source_medium"], campaign=g["campaign"]))
        # split over device × city, every metric summing back to the campaign-day
        mob = 0.82
        if c["platform"] == "google_ads":
            mob = sum(p[1] for p in c["placements"] if p[0] != "desktop")
        cities = c["geo"]
        cw = np.array([1.0 + 0.9 * W.rnd("city", c["key"], ci) for ci in cities])
        cw = cw / cw.sum()
        dims = pd.DataFrame([{"device": dv, "city": ci, "p": dp * cp} for dv, dp in (("mobile", mob), ("desktop", 1 - mob)) for ci, cp in zip(cities, cw)])
        f = day.merge(dims, how="cross")
        f["p"] = f["p"] * np.exp(rng.normal(0, 0.12, len(f)))
        grp = f["date"].to_numpy()
        f["s"] = _alloc(f["sessions"], f["p"], grp, rng)
        for col in ("engaged_sessions", "users", "new_users", "views", "leads", "key_events"):
            f[col] = _alloc(f[col], f["s"] + 1e-6 * f["p"], grp, rng)
        den = f.groupby("date")["s"].transform("sum").replace(0, np.nan)
        f["engagement_seconds"] = (f["engagement_seconds"] * f["s"] / den).fillna(0).round(1)
        f["sessions"] = f["s"]
        f = f[f["sessions"] > 0]
        rows.append(pd.DataFrame({"property_id": W.GA4_PROPERTY, "date": f["date"], "channel": g["channel"], "source_medium": g["source_medium"], "campaign": g["campaign"], "landing_page": g["landing"],
                                  "device": f["device"], "city": f["city"], "sessions": f["sessions"], "engaged_sessions": f["engaged_sessions"], "users": f["users"], "new_users": f["new_users"],
                                  "views": f["views"], "key_events": f["key_events"], "leads": f["leads"], "purchases": 0.0, "revenue": 0.0, "engagement_seconds": f["engagement_seconds"]}))
        # events by day
        def evs(name, page, key_event, count):
            e = pd.DataFrame({"date": x["date"], "channel": g["channel"], "source_medium": g["source_medium"], "campaign": g["campaign"], "event_name": name, "page_path": page, "is_key_event": key_event, "count": count})
            ev.append(e[e["count"] > 0])
        evs("page_view", g["landing"], False, views)
        evs("scroll", g["landing"], False, np.floor(views * 0.52))
        evs("view_item", "/s2/specs", False, np.floor(engd * min(0.9, 0.18 * g["pages"])))
        evs("dealer_locator", "/dealers", False, rng.poisson(sess * g["key_rate"] * 1.4))
        evs("form_start", "/s2/test-ride", False, np.floor(gl * 2.3) + rng.poisson(sess * g["key_rate"] * 0.4))
        evs("generate_lead", "/s2/test-ride/thank-you", True, gl)
        evs("whatsapp_click", g["landing"], True, wa)
        evs("click_to_call", "/dealers", True, call)

    # non-paid channels
    dates = [w["history_start"] + DAY * i for i in range(w["total_days"])]
    for ch, sm, base, engaged, pages, secs_, key_rate, landings, lift_w in W.CHANNELS:
        split_city = ch in ("Organic Search", "Direct")
        dims = [{"landing_page": lp, "device": dv, "city": ci, "p": lpw * dp * cp}
                for lp, lpw in landings for dv, dp in (("mobile", 0.76), ("desktop", 0.24))
                for ci, cp in (zip(W.CITIES, [0.34, 0.21, 0.19, 0.16, 0.10]) if split_city else [("(not set)", 1.0)])]
        dd = pd.DataFrame({"date": dates})
        dow = np.array([[1.04, 1.05, 1.03, 1.02, 1.0, 0.92, 0.94][d.weekday()] for d in dates])
        growth = 1.0 + 0.18 * np.arange(len(dates)) / float(len(dates))
        dd["base"] = base * dow * growth * (1.0 + lift_w * (np.array([lift[d] for d in dates]) - 1.0))
        f = dd.merge(pd.DataFrame(dims), how="cross")
        n = len(f)
        sess = rng.poisson(f["base"].to_numpy() * f["p"].to_numpy())
        engd = rng.binomial(sess, np.clip(engaged * np.exp(rng.normal(0, 0.05, n)), 0, 1))
        views = np.maximum(sess, np.round(sess * pages * np.exp(rng.normal(0, 0.06, n))))
        gl = rng.binomial(sess, key_rate * 0.62)
        other = rng.binomial(sess, key_rate * 0.38)
        camp = "(organic)" if ch == "Organic Search" else "(direct)" if ch == "Direct" else "(referral)" if ch == "Referral" else "monthly-newsletter" if ch == "Email" else "(not set)"
        r = pd.DataFrame({"property_id": W.GA4_PROPERTY, "date": f["date"], "channel": ch, "source_medium": sm, "campaign": camp, "landing_page": f["landing_page"], "device": f["device"], "city": f["city"],
                          "sessions": sess, "engaged_sessions": engd, "users": np.floor(sess * 0.86), "new_users": np.floor(sess * 0.52), "views": views, "key_events": gl + other, "leads": gl,
                          "purchases": 0.0, "revenue": 0.0, "engagement_seconds": np.round(sess * secs_ * np.exp(rng.normal(0, 0.08, n)), 1)})
        rows.append(r[r["sessions"] > 0])
        dsum = r.groupby("date", as_index=False)[["sessions", "engaged_sessions", "views", "leads", "key_events"]].sum()
        home = landings[0][0]
        for name, page, ke, cnt in (("page_view", home, False, dsum["views"]), ("scroll", home, False, np.floor(dsum["views"] * 0.5)), ("view_item", "/s2/specs", False, np.floor(dsum["engaged_sessions"] * 0.4)),
                                    ("dealer_locator", "/dealers", False, np.floor(dsum["sessions"] * key_rate * 1.5)), ("form_start", "/s2/test-ride", False, np.floor(dsum["leads"] * 2.4)),
                                    ("generate_lead", "/s2/test-ride/thank-you", True, dsum["leads"]), ("whatsapp_click", home, True, np.floor((dsum["key_events"] - dsum["leads"]) * 0.65)),
                                    ("click_to_call", "/dealers", True, (dsum["key_events"] - dsum["leads"]) - np.floor((dsum["key_events"] - dsum["leads"]) * 0.65))):
            e = pd.DataFrame({"date": dsum["date"], "channel": ch, "source_medium": sm, "campaign": camp, "event_name": name, "page_path": page, "is_key_event": ke, "count": cnt})
            ev.append(e[e["count"] > 0])
    ga4 = pd.concat(rows, ignore_index=True)
    events = pd.concat(ev, ignore_index=True)

    # pages: where the views of each channel-day fell
    chd = ga4.groupby(["date", "channel", "landing_page"], as_index=False)[["sessions", "views", "users", "engagement_seconds", "leads", "key_events"]].sum()
    deeper = [("/s2/specs", 0.26), ("/s2/price", 0.2), ("/s2/test-ride", 0.16), ("/dealers", 0.1), ("/compare", 0.08), ("/technology/battery-range", 0.08), ("/charging", 0.05), ("/", 0.07)]
    land = pd.DataFrame({"date": chd["date"], "channel": chd["channel"], "page_path": chd["landing_page"], "views": chd["sessions"] + np.floor((chd["views"] - chd["sessions"]) * 0.18), "users": chd["users"],
                         "sessions": chd["sessions"], "entrances": chd["sessions"], "engagement_seconds": (chd["engagement_seconds"] * 0.5).round(1), "key_events": chd["key_events"] - chd["leads"]})
    rest = chd.groupby(["date", "channel"], as_index=False).agg(extra=("views", "sum"), sessions=("sessions", "sum"), users=("users", "sum"), secs=("engagement_seconds", "sum"), leads=("leads", "sum"))
    rest["extra"] = np.floor((rest["extra"] - rest["sessions"]) * 0.82)
    deep_parts = []
    for page, share in deeper:
        v = np.floor(rest["extra"] * share)
        deep_parts.append(pd.DataFrame({"date": rest["date"], "channel": rest["channel"], "page_path": page, "views": v, "users": np.floor(v * 0.8), "sessions": np.floor(v * 0.9), "entrances": 0.0,
                                        "engagement_seconds": (rest["secs"] * 0.5 * share).round(1), "key_events": 0.0}))
    deep_parts.append(pd.DataFrame({"date": rest["date"], "channel": rest["channel"], "page_path": "/s2/test-ride/thank-you", "views": rest["leads"], "users": rest["leads"], "sessions": rest["leads"], "entrances": 0.0,
                                    "engagement_seconds": (rest["leads"] * 6.0).round(1), "key_events": rest["leads"]}))
    pages = pd.concat([land] + deep_parts, ignore_index=True).groupby(["date", "channel", "page_path"], as_index=False).sum()
    pages = pages[pages["views"] > 0]

    paths = _paths(pd.concat(summ, ignore_index=True), ga4, w)
    return ga4, pages, events, paths


def _paths(paid, ga4, w):
    """Page-to-page steps by month, rebuilt from the aggregates (an approximation — the source says 'reconstructed')."""
    import pandas as pd
    out = []

    def chain(from_date, to_date, channel, campaign, landing, sessions, engaged, pages, leads):
        if sessions <= 0:
            return
        e = min(0.95, engaged / float(sessions))
        depth = min(1.0, max(0.0, (pages / float(sessions) - 1.0) / 3.0))
        conv = float(leads)
        cont = sessions * e * (0.45 + 0.5 * depth)                    # sessions that go past the landing page
        flows = [(1, landing, "(exit)", sessions - cont, 0.0)]
        form = "/s2/test-ride"
        if landing == form:
            done = min(conv, cont)
            flows += [(2, form, "/s2/test-ride/thank-you", done, done), (2, form, "/s2/specs", (cont - done) * 0.55, 0.0), (2, form, "/s2/price", (cont - done) * 0.45, 0.0),
                      (3, "/s2/specs", "(exit)", (cont - done) * 0.55, 0.0), (3, "/s2/price", "(exit)", (cont - done) * 0.45, 0.0)]
        else:
            to_form_direct = min(cont * 0.3, conv * 1.6)
            a, b = (cont - to_form_direct) * 0.58, (cont - to_form_direct) * 0.42
            a2f, b2f = min(a * 0.25, conv * 1.2), min(b * 0.3, conv * 1.0)
            at_form = to_form_direct + a2f + b2f
            done = min(conv, at_form)
            first = "/s2/specs" if landing != "/s2/specs" else "/s2"
            second = "/s2/price" if landing != "/s2/price" else "/compare"
            flows += [(2, landing, form, to_form_direct, done * to_form_direct / at_form if at_form else 0.0), (2, landing, first, a, done * a2f / at_form if at_form else 0.0), (2, landing, second, b, done * b2f / at_form if at_form else 0.0),
                      (3, first, form, a2f, done * a2f / at_form if at_form else 0.0), (3, first, "(exit)", a - a2f, 0.0), (3, second, form, b2f, done * b2f / at_form if at_form else 0.0), (3, second, "(exit)", b - b2f, 0.0),
                      (4, form, "/s2/test-ride/thank-you", done, done), (4, form, "(exit)", at_form - done, 0.0)]
        for step, a_, b_, s_, c_ in flows:
            if round(s_) > 0:
                out.append({"from_date": from_date, "to_date": to_date, "channel": channel, "campaign": campaign, "landing_page": landing, "step": step, "from_page": a_, "to_page": b_, "sessions": float(round(s_)), "conversions": float(round(c_))})

    paid = paid.assign(month=_month(paid["date"]))
    for (m, ch, camp, landing), g in paid.groupby(["month", "channel", "campaign", "landing"], sort=True):
        chain(m, W._add_months(m, 1) - DAY, ch, camp, landing, g["sessions"].sum(), g["engaged_sessions"].sum(), g["views"].sum(), g["leads"].sum())
    non = ga4[~ga4["channel"].isin(set(paid["channel"]))].assign(month=_month(ga4["date"]))
    for (m, ch, camp, landing), g in non.groupby(["month", "channel", "campaign", "landing_page"], sort=True):
        chain(m, W._add_months(m, 1) - DAY, ch, camp, landing, g["sessions"].sum(), g["engaged_sessions"].sum(), g["views"].sum(), g["leads"].sum())
    return pd.DataFrame(out)


def _gsc(w, rng, lift):
    """Search Console by query × page × device × day. Brand queries rise with the awareness flights."""
    import numpy as np
    import pandas as pd
    dates = [w["history_start"] + DAY * i for i in range(w["total_days"])]
    lf = np.array([lift[d] for d in dates])
    dow = np.array([[1.03, 1.04, 1.03, 1.02, 1.0, 0.94, 0.95][d.weekday()] for d in dates])
    t = np.arange(len(dates)) / float(len(dates))
    parts = []
    for q, page, imps, pos, brand in W.GSC_QUERIES:
        for dev, share, pshift in (("MOBILE", 0.78, 0.0), ("DESKTOP", 0.22, -0.3)):
            base = imps * 0.3 * share * dow * (1.0 + (0.10 if brand else 0.22) * t) * (lf if brand else 1.0 + 0.12 * (lf - 1.0))
            im = rng.poisson(base)
            p = np.clip(pos + pshift + rng.normal(0, 0.05 * pos, len(dates)) - (0.0 if brand else 1.2 * t), 1.0, 90.0)
            ctr = np.clip((0.46 if brand else 0.30) * p ** -1.05, 0.0005, 0.7)
            cl = rng.binomial(im, ctr)
            parts.append(pd.DataFrame({"site": W.GSC_SITE, "date": dates, "query": q, "page": W.SITE + page, "country": "ind", "device": dev, "search_type": "web", "clicks": cl, "impressions": im, "position": p.round(2)}))
    g = pd.concat(parts, ignore_index=True)
    g = g[g["impressions"] > 0]
    # page totals include the queries Google hides for privacy: about 12% more clicks than the listed queries
    g2 = g.assign(pw=g["position"] * g["impressions"]).groupby(["site", "date", "page", "search_type"], as_index=False).agg(clicks=("clicks", "sum"), impressions=("impressions", "sum"), pw=("pw", "sum"))
    g2["position"] = (g2["pw"] / g2["impressions"]).round(2)
    g2["clicks"] = np.floor(g2["clicks"] * 1.12)
    g2["impressions"] = np.floor(g2["impressions"] * 1.2)
    return g, g2.drop(columns=["pw"])


def _social(w, rng, lift):
    """The brand's own organic social: account-day totals and posts."""
    import numpy as np
    import pandas as pd
    dates = [w["history_start"] + DAY * i for i in range(w["total_days"])]
    rows, posts = [], []
    for plat, acct, name, f0, gain, per_week, types, reach_share, er in W.SOCIAL:
        n = len(dates)
        new = rng.poisson(gain * np.array([1.0 + 0.8 * (lift[d] - 1.0) for d in dates]))
        followers = f0 + np.cumsum(new)
        is_post = rng.random(n) < per_week / 7.0
        day_reach = np.zeros(n)
        day_eng = np.zeros(n)
        day_views = np.zeros(n)
        k = 0
        for i, d in enumerate(dates):
            if not is_post[i]:
                continue
            k += 1
            u = rng.random()
            acc, ptype = 0.0, types[-1][0]
            for tname, tshare in types:
                acc += tshare
                if u < acc:
                    ptype = tname
                    break
            theme, text = W.POST_THEMES[int(rng.integers(0, len(W.POST_THEMES)))]
            boost = {"reel": 1.9, "short": 1.6, "video": 1.25, "carousel": 1.1, "image": 0.8, "link": 0.5}.get(ptype, 1.0)
            reach = float(round(followers[i] * reach_share * boost * float(np.exp(rng.normal(0, 0.45)))))
            eng = reach * er * float(np.exp(rng.normal(0, 0.3))) * (1.3 if theme in ("owner story", "community", "design") else 1.0)
            likes, comments, shares_ = round(eng * 0.78), round(eng * 0.07), round(eng * 0.09)
            saves = round(eng * 0.06) if plat == "instagram" else None
            vviews = round(reach * (1.25 if ptype in ("reel", "short", "video") else 0.0)) or None
            pid = "%s_%04d" % (plat[:2], k)
            url = {"instagram": "https://www.instagram.com/p/%s/", "facebook": "https://www.facebook.com/voltramotors/posts/%s", "youtube": "https://www.youtube.com/watch?v=%s"}[plat] % pid
            posts.append({"platform": plat, "account_id": acct, "post_id": pid, "date": d, "post_type": ptype, "text": "%s #VoltraS2 #%s" % (text, theme.replace(" ", "")), "url": url,
                          "reach": reach, "impressions": float(round(reach * 1.18)), "likes": likes, "comments": comments, "shares": shares_, "saves": saves, "video_views": vviews})
            # a post is seen over the next few days
            for j, sh in enumerate((0.55, 0.25, 0.12, 0.08)):
                if i + j < n:
                    day_reach[i + j] += reach * sh
                    day_eng[i + j] += (likes + comments + shares_ + (saves or 0)) * sh
                    day_views[i + j] += (vviews or 0) * sh
        base_reach = followers * reach_share * 0.08
        rows.append(pd.DataFrame({"platform": plat, "account_id": acct, "account_name": name, "date": dates, "reach": np.round(day_reach + base_reach), "impressions": np.round((day_reach + base_reach) * 1.25),
                                  "engagements": np.round(day_eng), "followers": followers, "new_followers": new, "profile_views": np.round((day_reach + base_reach) * 0.035), "video_views": np.round(day_views)}))
    return pd.concat(rows, ignore_index=True), pd.DataFrame(posts)


def _crm(ad, w, rng):
    """The lead sheet: one row per lead that reached sales, with qualified / won flags and the utm it arrived with."""
    import numpy as np
    import pandas as pd
    parts = []
    cdt = ad.groupby(["key", "date"], as_index=False)["leads"].sum()
    for c in W.CAMPAIGNS:
        x = cdt[(cdt["key"] == c["key"]) & (cdt["leads"] > 0)]
        if x.empty:
            continue
        crm = c["crm"]
        got = rng.binomial(x["leads"].to_numpy().astype(np.int64), crm["capture"])
        dates = np.repeat(x["date"].to_numpy(), got)
        n = len(dates)
        if not n:
            continue
        q = rng.random(n) < crm["qualified"]
        won = q & (rng.random(n) < (crm["won"] / crm["qualified"] if crm["qualified"] else 0.0))
        r = rng.random(n)
        stage = np.where(won, "won", np.where(q, np.where(r < 0.55, "test_ride_done", "test_ride_booked"), np.where(r < 0.45, "not_contactable", np.where(r < 0.85, "not_interested", "duplicate"))))
        src, med = [s.strip() for s in c["ga4"]["source_medium"].split("/")]
        cw = np.array([1.0 + 0.9 * W.rnd("city", c["key"], ci) for ci in c["geo"]])
        parts.append(pd.DataFrame({"lead_date": dates, "platform": c["platform"], "utm_source": src, "utm_medium": med, "utm_campaign": crm.get("utm_campaign", c["ga4"]["campaign"]),
                                   "city": rng.choice(c["geo"], size=n, p=cw / cw.sum()), "stage": stage, "qualified": q, "won": won, "value": np.where(won, 125000.0, np.nan)}))
    # leads that did not come from an ad: organic search, direct, walk-ins
    dates = [w["history_start"] + DAY * i for i in range(w["total_days"])]
    cnt = rng.poisson(13.0, len(dates))
    od = np.repeat(np.array(dates, dtype=object), cnt)
    n = len(od)
    r0 = rng.random(n)
    q = rng.random(n) < 0.5
    won = q & (rng.random(n) < 0.2)
    r = rng.random(n)
    parts.append(pd.DataFrame({"lead_date": od, "platform": "", "utm_source": np.where(r0 < 0.55, "google", np.where(r0 < 0.85, "(direct)", "walk-in")), "utm_medium": np.where(r0 < 0.55, "organic", np.where(r0 < 0.85, "(none)", "offline")),
                               "utm_campaign": "", "city": rng.choice(W.CITIES, size=n, p=[0.34, 0.21, 0.19, 0.16, 0.10]),
                               "stage": np.where(won, "won", np.where(q, np.where(r < 0.55, "test_ride_done", "test_ride_booked"), np.where(r < 0.5, "not_contactable", "not_interested"))),
                               "qualified": q, "won": won, "value": np.where(won, 125000.0, np.nan)}))
    df = pd.concat(parts, ignore_index=True).sort_values("lead_date", kind="stable").reset_index(drop=True)
    df["raw"] = ['{"lead_id":"VL%06d","form":"test_ride"}' % (i + 1) for i in range(len(df))]
    return df


def build(inp):
    """All frames, in memory: {table: DataFrame}. Used by the command and by the tests."""
    import numpy as np
    w = W.window(inp.get("start"), inp.get("end"))
    rng = np.random.default_rng(W.seed("demofirst", W.iso(w["start"]), W.iso(w["end"])))
    cd = _campaign_days(w)
    ad = _ad_rows(cd, w, rng)
    lift = {w["history_start"] + DAY * i: W.brand_lift(w["history_start"] + DAY * i, w) for i in range(w["total_days"])}
    terms, kws, shares = _search(ad, cd, rng)
    ga4, pages, events, paths = _ga4(ad, w, rng, lift)
    gsc, gsc_pages = _gsc(w, rng, lift)
    social, posts = _social(w, rng, lift)
    crm = _crm(ad, w, rng)
    frames = {
        "ad_rows": ad.drop(columns=["key", "win"]), "ad_reach": _reach(ad, cd, w), "ad_search_terms": terms, "ad_keywords": kws, "ad_impression_share": shares, "ad_account_totals": _account_totals(ad),
        "ga4_rows": ga4, "ga4_pages": pages, "ga4_events": events, "ga4_paths": paths, "gsc_rows": gsc, "gsc_page_totals": gsc_pages, "social_rows": social, "social_posts": posts, "crm_leads": crm,
    }
    return w, frames, ad


def generate(inp):
    out_dir = inp.get("out_dir")
    if not out_dir:
        raise ValueError("demofirst_generate needs out_dir")
    os.makedirs(out_dir, exist_ok=True)
    w, frames, ad = build(inp)
    files, counts = {}, {}
    for name, df in frames.items():
        path = os.path.join(out_dir, name + ".csv")
        df.to_csv(path, index=False, float_format="%.10g", date_format="%Y-%m-%d")
        files[name], counts[name] = path, int(len(df))
    log("demo first-party data: %s rows across %d tables" % ("{:,}".format(sum(counts.values())), len(counts)))
    win = ad[ad["win"]]
    ga4 = frames["ga4_rows"]
    gsc = frames["gsc_rows"]
    return {
        "files": files, "counts": counts,
        "window": {"start": W.iso(w["start"]), "end": W.iso(w["end"]), "history_start": W.iso(w["history_start"]), "history_end": W.iso(w["history_end"])},
        "totals": {
            "spend_window": float(win["spend"].sum()), "leads_window": float(win["leads"].sum()), "spend_all": float(ad["spend"].sum()),
            "meta_spend_window": float(win.loc[win["platform"] == "meta", "spend"].sum()), "google_spend_window": float(win.loc[win["platform"] == "google_ads", "spend"].sum()),
            "sessions": float(ga4["sessions"].sum()), "key_events": float(ga4["key_events"].sum()), "gsc_clicks": float(gsc["clicks"].sum()), "gsc_impressions": float(gsc["impressions"].sum()),
            "campaigns": int(ad["campaign"].nunique()), "crm_leads": int(len(frames["crm_leads"])), "posts": int(len(frames["social_posts"])),
        },
        "accounts": W.ACCOUNTS,
    }


COMMANDS = {"demofirst_generate": generate}
