"""funnel_analyze — the first-party audience funnel, computed in pandas.

Input (all optional except that ga4 and/or gsc must have rows for has_data to be true):
  ga4      list of dicts, or {"columns": [...], "rows": [[...]]}: date, hour (null = daily row), channel,
           landing_page, device, city, sessions, engaged_sessions, users, new_users, views, key_events,
           leads, purchases, revenue
  gsc      same shapes: date, query, clicks, impressions, position
  brand    brand name (brand vs non-brand query split)       brand_url   optional, adds the domain root
  period   {"start": "YYYY-MM-DD", "end": "YYYY-MM-DD"}     today       "YYYY-MM-DD" (defaults to latest data date)
  plan_items  [{platform, medium, campaign_name, campaign_type, funnel_stage, audience}]
  mediums  [{platform, sub}]                                 tracking    {ga4, gtm, meta_pixel, google_ads} from the site crawl
  paid     {"currency", "window", "by_platform": [{platform, spend, clicks, leads, cpc, cpl}]}  own measured cost signals
  assumptions  {"return_share": [low, high], "paid_capture": [low, high], "geo_uplift": [low, high]}

What a number means (GA4 rows are aggregates, not user-level):
  * sessions / engaged sessions / key events / leads / purchases / search clicks / impressions are sums of
    the stored rows over a stated window — basis "observed".
  * "users" summed across days and dimensions counts a returning person once per day and per row, so it is an
    upper bound on unique people — basis "estimated", always labelled.
  * anything that needs a figure the data does not hold (how much of a list comes back when retargeted, how
    many unclicked impressions a paid ad would win) is an explicit assumption with a range — basis "assumed".
"""
import datetime
import math
import re

from pcm.util import log
from pcm.funnel.stats import rate, wilson, two_prop_z, welch_z, change, shrunk

GA_NUM = ["sessions", "engaged_sessions", "users", "new_users", "views", "key_events", "leads", "purchases", "revenue"]
GA_DIM = ["channel", "landing_page", "device", "city"]
FUNNEL_M = ["sessions", "engaged_sessions", "key_events", "leads", "purchases", "revenue", "users", "new_users"]
DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
MIN_SEG = 100          # sessions below which a segment's rate is flagged small-sample
PRIOR_N = 200          # sessions of "site average" mixed into a landing page's rate when ranking
DEFAULT_ASSUME = {
    "return_share": [0.05, 0.15],   # share of a remarketing list that comes back to the site in 30 days when retargeted
    "paid_capture": [0.10, 0.30],   # share of currently unclicked non-brand search impressions a paid ad is shown on
    "geo_uplift": [0.10, 0.25],     # extra sessions bought in a city by re-weighting budget towards it
}
GENERIC = set("motors motor india indian ltd limited pvt private the and co company group foods food dairy industries "
              "enterprises technologies tech solutions services international global inc llp official store shop online "
              "www com net org".split())
INTENTS = [
    ("Transactional", r"\b(buy|price|prices|cost|book|booking|order|emi|offer|offers|discount|deal|dealer|dealers|showroom|"
                      r"near me|on road|on-road|test ride|test drive|quote|subsidy|finance|loan|apply|enquiry|enquire|purchase|shop)\b"),
    ("Comparison", r"\b(vs|versus|compare|comparison|best|top|review|reviews|rating|alternative|alternatives|better|which)\b"),
    ("Informational", r"\b(how|what|why|when|where|guide|meaning|range|mileage|charging|charge|battery|specs|specification|"
                      r"features|benefits|tips|ideas|is|can|does|should)\b"),
]


# ───────────────────────── frames ─────────────────────────
def _frame(pd, obj):
    if isinstance(obj, dict) and "columns" in obj:
        return pd.DataFrame(obj.get("rows") or [], columns=list(obj["columns"]))
    return pd.DataFrame(list(obj or []))


def _ga4(pd, obj):
    df = _frame(pd, obj)
    for c in GA_DIM:
        if c not in df:
            df[c] = ""
        df[c] = df[c].fillna("").astype(str).str.strip().replace("", "(not set)")
    for c in GA_NUM:
        if c not in df:
            df[c] = 0.0
        df[c] = pd.to_numeric(df[c], errors="coerce").fillna(0.0).clip(lower=0)
    if "hour" not in df:
        df["hour"] = float("nan")
    df["hour"] = pd.to_numeric(df["hour"], errors="coerce")
    df.loc[(df["hour"] < 0) | (df["hour"] > 23), "hour"] = float("nan")
    if "date" not in df:
        df["date"] = None
    df["date"] = pd.to_datetime(df["date"], errors="coerce").dt.normalize()
    df = df[df["date"].notna()].copy()
    dropped = 0
    hourly_dates = set(df.loc[df["hour"].notna(), "date"].unique())
    if hourly_dates:
        dup = df["hour"].isna() & df["date"].isin(hourly_dates)
        dropped = int(df.loc[dup, "date"].nunique())
        df = df[~dup].copy()   # a date pulled at both grains would be counted twice — keep the hourly rows
    return df, dropped


def _gsc(pd, obj):
    df = _frame(pd, obj)
    if "query" not in df:
        df["query"] = ""
    df["query"] = df["query"].fillna("").astype(str).str.strip().str.lower()
    for c in ["clicks", "impressions", "position"]:
        if c not in df:
            df[c] = 0.0
        df[c] = pd.to_numeric(df[c], errors="coerce").fillna(0.0).clip(lower=0)
    if "date" not in df:
        df["date"] = None
    df["date"] = pd.to_datetime(df["date"], errors="coerce").dt.normalize()
    return df[df["date"].notna()].copy()


def _d(pd, s):
    if not s:
        return None
    t = pd.to_datetime(str(s)[:10], errors="coerce")
    return None if pd.isna(t) else t.normalize()


def _iso(t):
    return None if t is None else t.strftime("%Y-%m-%d")


def _between(df, a, b):
    return df[(df["date"] >= a) & (df["date"] <= b)]


def _n(x):
    """Integer with Indian digit grouping (12,34,567) — the grouping the app's UI uses."""
    try:
        v = int(round(float(x)))
    except Exception:
        return "—"
    s = str(abs(v))
    if len(s) > 3:
        head, tail, parts = s[:-3], s[-3:], []
        while len(head) > 2:
            parts.insert(0, head[-2:])
            head = head[:-2]
        if head:
            parts.insert(0, head)
        s = ",".join(parts) + "," + tail
    return ("-" if v < 0 else "") + s


def _p(x, d=2):
    return "—" if x is None else ("%.*f%%" % (d, x * 100))


def _rng(lo, hi):
    def f(v):
        return "%.1f" % v if v < 10 else _n(v)
    return "%s–%s" % (f(lo), f(hi))


def _tot(df):
    return {c: float(df[c].sum()) for c in GA_NUM} if len(df) else {c: 0.0 for c in GA_NUM}


def _gs_tot(df):
    imp = float(df["impressions"].sum()) if len(df) else 0.0
    clk = float(df["clicks"].sum()) if len(df) else 0.0
    pos = rate(float((df["position"] * df["impressions"]).sum()), imp) if len(df) else None
    return {"impressions": imp, "clicks": clk, "ctr": rate(clk, imp), "position": pos}


def _chan(df, pattern):
    return df[df["channel"].str.lower().str.contains(pattern, regex=True, na=False)]


# ───────────────────────── funnel ─────────────────────────
def build_funnel(ga_t, gs_t, has_ga, has_gs, organic_sessions=None, show_purchases=False, has_key_events=True):
    """Stage list with stage-to-stage rates. A rate is None when the previous stage is 0 or when the two
    stages are not comparable (search clicks → sessions: sessions come from every channel)."""
    out = []

    def add(key, label, value, source, prev=None, rate_label=None, comparable=True, note=None):
        r = rate(value, prev) if (prev is not None and comparable) else None
        ci = wilson(value, prev) if (prev is not None and comparable) else (None, None)
        out.append({
            "key": key, "stage": label, "value": float(value), "source": source,
            "from": out[-1]["key"] if out and comparable and prev is not None else None,
            "rate": r, "rate_label": rate_label, "rate_low": ci[0], "rate_high": ci[1],
            "drop": (float(prev) - float(value)) if (r is not None and r <= 1) else None,
            "drop_rate": (1 - r) if (r is not None and r <= 1) else None,
            "comparable": bool(comparable), "note": note, "basis": "observed",
        })

    if has_gs:
        add("search_impressions", "Search impressions", gs_t["impressions"], "gsc")
        add("search_clicks", "Search clicks", gs_t["clicks"], "gsc", gs_t["impressions"], "click-through rate")
    if has_ga:
        note = None
        if has_gs:
            note = "Not a conversion step: sessions come from every channel, search clicks only from Google organic search."
            if organic_sessions is not None:
                note += " Organic-search sessions in GA4 for the same window: %s." % _n(organic_sessions)
        add("sessions", "Sessions", ga_t["sessions"], "ga4", gs_t["clicks"] if has_gs else None, None, comparable=not has_gs, note=note)
        add("engaged_sessions", "Engaged sessions", ga_t["engaged_sessions"], "ga4", ga_t["sessions"], "engagement rate")
        prev_key, prev_val = "engaged sessions", ga_t["engaged_sessions"]
        if has_key_events:
            ke_note = None
            if ga_t["key_events"] > ga_t["engaged_sessions"] > 0:
                ke_note = "Key events are counted per event, so they can exceed engaged sessions."
            add("key_events", "Key events", ga_t["key_events"], "ga4", ga_t["engaged_sessions"], "key events per engaged session", note=ke_note)
            prev_key, prev_val = "key events", ga_t["key_events"]
        add("leads", "Leads", ga_t["leads"], "ga4", prev_val, "of %s" % prev_key)
        if show_purchases:
            add("purchases", "Purchases", ga_t["purchases"], "ga4", ga_t["leads"], "of leads",
                note="Purchases recorded in GA4 only — offline sales are not in this number.")
    return out


def funnel_rates(ga_t, gs_t):
    eng_ci = wilson(ga_t["engaged_sessions"], ga_t["sessions"])
    lead_ci = wilson(ga_t["leads"], ga_t["sessions"])
    lpe_ci = wilson(ga_t["leads"], ga_t["engaged_sessions"])
    return {
        "ctr": gs_t["ctr"],
        "engagement_rate": rate(ga_t["engaged_sessions"], ga_t["sessions"]), "engagement_rate_ci": list(eng_ci),
        "key_events_per_engaged": rate(ga_t["key_events"], ga_t["engaged_sessions"]),
        "lead_rate": rate(ga_t["leads"], ga_t["sessions"]), "lead_rate_ci": list(lead_ci),
        "lead_per_engaged": rate(ga_t["leads"], ga_t["engaged_sessions"]), "lead_per_engaged_ci": list(lpe_ci),
        "lead_per_key_event": rate(ga_t["leads"], ga_t["key_events"]),
        "purchase_per_lead": rate(ga_t["purchases"], ga_t["leads"]),
        "purchase_rate": rate(ga_t["purchases"], ga_t["sessions"]),
        "revenue_per_session": rate(ga_t["revenue"], ga_t["sessions"]),
    }


def biggest_leak(funnel):
    """The on-site step that loses the largest share of the stage before it (purchases excluded:
    for lead-generation brands the sale is usually offline or delayed)."""
    steps = [s for s in funnel if s["source"] == "ga4" and s["key"] != "purchases" and s["rate"] is not None and s["rate"] <= 1 and s["from"]]
    if not steps:
        return None
    s = min(steps, key=lambda x: x["rate"])
    return {"from": s["from"], "to": s["key"], "to_label": s["stage"], "rate": s["rate"], "lost": s["drop"], "lost_share": s["drop_rate"],
            "text": "%s of %s do not become %s (%s lost, %s get through)." % (
                _p(s["drop_rate"], 1), s["from"].replace("_", " "), s["stage"].lower(), _n(s["drop"]), _p(s["rate"], 1))}


# ───────────────────────── breakdowns ─────────────────────────
def seg_row(label, r, tot, other=False):
    s, e, k, l, pu = float(r["sessions"]), float(r["engaged_sessions"]), float(r["key_events"]), float(r["leads"]), float(r["purchases"])
    ci = wilson(l, s)
    rest_s, rest_l = tot["sessions"] - s, tot["leads"] - l
    z = two_prop_z(l, s, rest_l, rest_s) if rest_s > 0 else None
    overall = rate(tot["leads"], tot["sessions"])
    lr = rate(l, s)
    return {
        "label": str(label), "sessions": s, "engaged_sessions": e, "key_events": k, "leads": l, "purchases": pu, "revenue": float(r["revenue"]),
        "share": rate(s, tot["sessions"]), "engagement_rate": rate(e, s), "lead_rate": lr, "lead_rate_low": ci[0], "lead_rate_high": ci[1],
        "lead_per_engaged": rate(l, e), "purchase_per_lead": rate(pu, l),
        "vs_overall": change(lr, overall) if lr is not None else None,
        "z_vs_rest": z, "significant": bool(z is not None and abs(z) >= 1.96 and s >= MIN_SEG),
        "small_sample": bool(s < MIN_SEG), "other": bool(other),
    }


def breakdown(df, dim, top=12):
    if not len(df):
        return []
    g = df.groupby(dim, sort=False)[FUNNEL_M].sum().sort_values("sessions", ascending=False)
    g = g[g["sessions"] > 0]
    if not len(g):
        return []
    tot = {c: float(g[c].sum()) for c in FUNNEL_M}
    rows = [seg_row(i, r, tot) for i, r in g.iloc[:top].iterrows()]
    if len(g) > top:
        rows.append(seg_row("All others (%d)" % (len(g) - top), g.iloc[top:].sum(), tot, other=True))
    return rows


def landing_pages(df):
    """Leaders and laggards ranked on a volume-weighted lead rate, so a page with 12 sessions and 2 leads
    does not outrank one with 4,000 sessions."""
    if not len(df):
        return {"leaders": [], "laggards": [], "method": None}
    g = df.groupby("landing_page", sort=False)[FUNNEL_M].sum()
    g = g[g["sessions"] > 0]
    tot_s, tot_l = float(g["sessions"].sum()), float(g["leads"].sum())
    overall = rate(tot_l, tot_s)
    rows = []
    for page, r in g.iterrows():
        s, l = float(r["sessions"]), float(r["leads"])
        lr = rate(l, s)
        gap = (s * (overall - lr)) if (overall is not None and lr is not None) else None
        rows.append({
            "page": str(page), "sessions": s, "engaged_sessions": float(r["engaged_sessions"]), "leads": l, "share": rate(s, tot_s),
            "engagement_rate": rate(float(r["engaged_sessions"]), s), "lead_rate": lr, "weighted_lead_rate": shrunk(l, s, overall, PRIOR_N),
            "small_sample": bool(s < MIN_SEG), "leads_gap_vs_average": gap,
            "arithmetic": None if gap is None else "%s sessions × (%s site average − %s this page) = %s leads %s the average" % (
                _n(s), _p(overall), _p(lr), ("%.1f" % abs(gap)) if abs(gap) < 10 else _n(abs(gap)), "below" if gap > 0 else "above"),
        })
    material = [r for r in rows if r["share"] is not None and (r["share"] >= 0.02 or r["sessions"] >= PRIOR_N)]
    leaders = sorted(material, key=lambda r: -(r["weighted_lead_rate"] or 0))[:6]
    laggards = sorted([r for r in material if (r["leads_gap_vs_average"] or 0) > 0], key=lambda r: -(r["leads_gap_vs_average"] or 0))[:6]
    return {"leaders": leaders, "laggards": laggards, "site_lead_rate": overall, "pages": len(rows),
            "method": "Ranked on (leads + site rate × %d) / (sessions + %d); laggards by leads short of the site average. "
                      "Pages under 2%% of sessions and under %d sessions are left out." % (PRIOR_N, PRIOR_N, PRIOR_N)}


def heatmap(pd, ga):
    h = ga[ga["hour"].notna()]
    if not len(h):
        return {"available": False, "reason": "GA4 rows are daily only for this property — hour-of-day analysis needs the hourly grain.", "cells": []}
    h = h.copy()
    h["dow"] = h["date"].dt.dayofweek
    h["hour"] = h["hour"].astype(int)
    occ = h.groupby("dow")["date"].nunique().to_dict()
    g = h.groupby(["dow", "hour"])[["sessions", "engaged_sessions", "leads"]].sum().reset_index()
    cells = []
    for _, r in g.iterrows():
        n = occ.get(int(r["dow"]), 1) or 1
        cells.append({"dow": DOW[int(r["dow"])], "hour": int(r["hour"]), "sessions": float(r["sessions"]), "leads": float(r["leads"]),
                      "avg_sessions": float(r["sessions"]) / n, "avg_leads": float(r["leads"]) / n,
                      "lead_rate": rate(float(r["leads"]), float(r["sessions"])), "small_sample": bool(r["sessions"] < MIN_SEG)})
    parts = [("Night 00–06", 0, 6), ("Morning 06–10", 6, 10), ("Midday 10–14", 10, 14), ("Afternoon 14–18", 14, 18), ("Evening 18–22", 18, 22), ("Late 22–24", 22, 24)]
    dayparts = []
    ts, tl = float(h["sessions"].sum()), float(h["leads"].sum())
    for name, a, b in parts:
        x = h[(h["hour"] >= a) & (h["hour"] < b)]
        s, l = float(x["sessions"].sum()), float(x["leads"].sum())
        ci = wilson(l, s)
        z = two_prop_z(l, s, tl - l, ts - s)
        dayparts.append({"daypart": name, "sessions": s, "leads": l, "share": rate(s, ts), "lead_rate": rate(l, s), "lead_rate_low": ci[0],
                         "lead_rate_high": ci[1], "significant": bool(z is not None and abs(z) >= 1.96 and s >= MIN_SEG), "small_sample": bool(s < MIN_SEG)})
    peak = sorted(cells, key=lambda c: -c["avg_sessions"])[:3]
    return {"available": True, "from": _iso(h["date"].min()), "to": _iso(h["date"].max()), "days": int(h["date"].nunique()),
            "rows": DOW, "cols": list(range(24)), "cells": cells, "dayparts": dayparts, "peak": peak,
            "note": "avg_sessions = sessions in that weekday-hour ÷ number of that weekday in the window."}


# ───────────────────────── search ─────────────────────────
def brand_terms(brand, brand_url=None):
    words = re.findall(r"[a-z0-9]+", (brand or "").lower())
    terms = set()
    sq = "".join(words)
    if len(sq) >= 3:
        terms.add(sq)
    for w in words:
        if len(w) >= 3 and w not in GENERIC:
            terms.add(w)
    if brand_url:
        m = re.search(r"(?:https?://)?(?:www\.)?([a-z0-9-]+)\.", str(brand_url).lower())
        if m and len(m.group(1)) >= 4 and m.group(1) not in GENERIC:
            terms.add(m.group(1).replace("-", ""))
    return sorted(terms)


def is_brand(query, terms):
    q = (query or "").lower()
    sq = re.sub(r"[^a-z0-9]+", "", q)
    for t in terms:
        if len(t) >= 5:
            if t in sq:
                return True
        elif re.search(r"\b%s\b" % re.escape(t), q):
            return True
    return False


def intent_of(query):
    for name, pat in INTENTS:
        if re.search(pat, query):
            return name
    return "Other / generic"


def search_block(pd, gs, terms, asof, w_from, w_to):
    if not len(gs):
        return {"available": False, "reason": "No Search Console rows stored for this brand — the top of the funnel (impressions and clicks) is empty."}
    gs = gs.copy()
    uq = pd.Series(gs["query"].unique())
    bmap = dict(zip(uq, [(q != "" and not q.startswith("(") and is_brand(q, terms)) if terms else False for q in uq]))
    imap = dict(zip(uq, ["Unclassified (long tail)" if (q == "" or q.startswith("(")) else intent_of(q) for q in uq]))
    gs["brand"] = gs["query"].map(bmap).astype(bool)
    gs["known"] = ~((gs["query"] == "") | gs["query"].str.startswith("("))
    gs["intent"] = gs["query"].map(imap)
    gmax = gs["date"].max()
    end = min(asof, gmax)
    d30, p30 = _between(gs, end - pd.Timedelta(days=29), end), _between(gs, end - pd.Timedelta(days=59), end - pd.Timedelta(days=30))

    def split(df):
        b, nb = df[df["brand"]], df[~df["brand"]]
        return {"brand": _gs_tot(b), "non_brand": _gs_tot(nb), "total": _gs_tot(df),
                "brand_click_share": rate(float(b["clicks"].sum()), float(df["clicks"].sum())),
                "brand_impression_share": rate(float(b["impressions"].sum()), float(df["impressions"].sum()))}

    cur, prev = split(d30), split(p30)
    prev_ok = bool(len(p30)) and gs["date"].min() <= end - pd.Timedelta(days=59)
    daily = gs[gs["date"] > end - pd.Timedelta(days=90)].groupby(["date", "brand"])[["clicks", "impressions"]].sum().unstack("brand").fillna(0.0)
    series = []
    for dt, r in daily.iterrows():
        def g(m, b):
            try:
                return float(r[(m, b)])
            except Exception:
                return 0.0
        series.append({"date": _iso(dt), "brand_clicks": g("clicks", True), "non_brand_clicks": g("clicks", False),
                       "brand_impressions": g("impressions", True), "non_brand_impressions": g("impressions", False)})
    q = d30[d30["known"]].copy()
    q["wpos"] = q["position"] * q["impressions"]
    qq = q.groupby(["query", "brand", "intent"], sort=False)[["clicks", "impressions", "wpos"]].sum().reset_index()
    qq["ctr"] = [rate(c, i) for c, i in zip(qq["clicks"], qq["impressions"])]
    qq["position"] = [rate(w, i) for w, i in zip(qq["wpos"], qq["impressions"])]

    def qrow(r):
        return {"query": r["query"], "type": "brand" if r["brand"] else "non-brand", "intent": "Brand" if r["brand"] else r["intent"],
                "clicks": float(r["clicks"]), "impressions": float(r["impressions"]), "ctr": r["ctr"], "position": r["position"]}

    top = [qrow(r) for _, r in qq.sort_values(["clicks", "impressions"], ascending=False).head(15).iterrows()]
    strike = qq[(~qq["brand"]) & (qq["position"] >= 4) & (qq["position"] <= 20) & (qq["impressions"] >= 50)]
    striking = [qrow(r) for _, r in strike.sort_values("impressions", ascending=False).head(10).iterrows()]
    d30i = d30.copy()
    d30i["grp"] = [("Brand" if b else i) for b, i in zip(d30i["brand"], d30i["intent"])]
    d30i["wpos"] = d30i["position"] * d30i["impressions"]
    ig = d30i.groupby("grp")[["clicks", "impressions", "wpos"]].sum().sort_values("impressions", ascending=False)
    ti = float(ig["impressions"].sum())
    intents = []
    for name, r in ig.iterrows():
        tq = qq[(qq["brand"] if name == "Brand" else (~qq["brand"]) & (qq["intent"] == name))].sort_values("impressions", ascending=False)["query"].head(4).tolist()
        intents.append({"intent": name, "clicks": float(r["clicks"]), "impressions": float(r["impressions"]), "ctr": rate(float(r["clicks"]), float(r["impressions"])),
                        "position": rate(float(r["wpos"]), float(r["impressions"])), "impression_share": rate(float(r["impressions"]), ti), "top_queries": tq,
                        "basis": "observed" if name == "Brand" else "assumed"})
    win = split(_between(gs, w_from, w_to))
    return {
        "available": True, "latest_date": _iso(gmax), "lag_days": int((asof - gmax).days) if asof >= gmax else 0,
        "window": {"from": _iso(end - pd.Timedelta(days=29)), "to": _iso(end), "days": 30},
        "brand_terms": terms, "brand_terms_note": ("A query is 'brand' when it contains: %s." % ", ".join(terms)) if terms else
        "No usable brand term — every query is counted as non-brand.",
        "current": cur, "previous": prev if prev_ok else None, "funnel_window": win,
        "change": None if not prev_ok else {
            "brand_clicks": change(cur["brand"]["clicks"], prev["brand"]["clicks"]), "non_brand_clicks": change(cur["non_brand"]["clicks"], prev["non_brand"]["clicks"]),
            "brand_impressions": change(cur["brand"]["impressions"], prev["brand"]["impressions"]),
            "non_brand_impressions": change(cur["non_brand"]["impressions"], prev["non_brand"]["impressions"])},
        "series": series, "top_queries": top, "striking_distance": striking, "intents": intents,
        "intent_note": "Intent groups are keyword rules (e.g. 'price', 'near me' → transactional), not a model — treat the split as indicative.",
        "queries": int(qq["query"].nunique()),
    }


# ───────────────────────── trend ─────────────────────────
def trend_block(pd, daily, gs_daily, last_complete, gs_last, window_days, data_min, gs_min):
    n = max(7, min(28, int(window_days) // 7 * 7))
    out = {"days": n, "method": "Whole weeks only (same weekday mix both sides). Volumes: Welch test on daily values. Rates: two-proportion z-test. "
                                "'Significant' = |z| ≥ 1.96 and the sample is not flagged small.", "metrics": [], "rates": []}

    def win(lc):
        return (lc - pd.Timedelta(days=n - 1), lc), (lc - pd.Timedelta(days=2 * n - 1), lc - pd.Timedelta(days=n))

    def vol(key, label, frame, col, lc, dmin):
        (cf, ct), (pf, pt) = win(lc)
        c, p = frame.loc[cf:ct, col], frame.loc[pf:pt, col]
        ok = dmin is not None and dmin <= pf and len(p) == n
        z = welch_z(c.tolist(), p.tolist()) if ok else None
        small = bool(float(c.sum()) < 30 or (ok and float(p.sum()) < 30))
        out["metrics"].append({"key": key, "label": label, "current": float(c.sum()), "previous": float(p.sum()) if ok else None,
                               "change": change(float(c.sum()), float(p.sum())) if ok else None, "z": z,
                               "significant": bool(z is not None and abs(z) >= 1.96 and not small), "small_sample": small,
                               "from": _iso(cf), "to": _iso(ct), "prev_from": _iso(pf) if ok else None, "prev_to": _iso(pt) if ok else None})

    def prop(key, label, frame, num, den, lc, dmin, min_n=MIN_SEG):
        (cf, ct), (pf, pt) = win(lc)
        k1, n1 = float(frame.loc[cf:ct, num].sum()), float(frame.loc[cf:ct, den].sum())
        ok = dmin is not None and dmin <= pf
        k2, n2 = (float(frame.loc[pf:pt, num].sum()), float(frame.loc[pf:pt, den].sum())) if ok else (None, None)
        r1, r2 = rate(k1, n1), (rate(k2, n2) if ok else None)
        z = two_prop_z(k1, n1, k2, n2) if ok else None
        small = bool(n1 < min_n or (ok and (n2 or 0) < min_n) or k1 < 5 or (ok and (k2 or 0) < 5))
        out["rates"].append({"key": key, "label": label, "current": r1, "previous": r2, "change": change(r1, r2) if (r1 is not None and r2) else None,
                             "diff_pp": (r1 - r2) * 100 if (r1 is not None and r2 is not None) else None, "z": z,
                             "significant": bool(z is not None and abs(z) >= 1.96 and not small), "small_sample": small,
                             "numerator": k1, "denominator": n1, "prev_numerator": k2, "prev_denominator": n2})

    if daily is not None and last_complete is not None:
        (cf, ct), (pf, pt) = win(last_complete)
        out["window"] = {"current": {"from": _iso(cf), "to": _iso(ct)}, "previous": {"from": _iso(pf), "to": _iso(pt)}}
        out["previous_available"] = bool(data_min <= pf)
        for key, label in [("sessions", "Sessions"), ("engaged_sessions", "Engaged sessions"), ("key_events", "Key events"), ("leads", "Leads"), ("purchases", "Purchases")]:
            if key in ("key_events", "purchases") and float(daily[key].sum()) == 0:
                continue
            vol(key, label, daily, key, last_complete, data_min)
        prop("engagement_rate", "Engagement rate", daily, "engaged_sessions", "sessions", last_complete, data_min)
        prop("lead_rate", "Lead rate (leads ÷ sessions)", daily, "leads", "sessions", last_complete, data_min)
        prop("lead_per_engaged", "Leads ÷ engaged sessions", daily, "leads", "engaged_sessions", last_complete, data_min)
    if gs_daily is not None and gs_last is not None:
        vol("search_impressions", "Search impressions", gs_daily, "impressions", gs_last, gs_min)
        vol("search_clicks", "Search clicks", gs_daily, "clicks", gs_last, gs_min)
        prop("ctr", "Search click-through rate", gs_daily, "clicks", "impressions", gs_last, gs_min)
    if not out.get("previous_available", True):
        out["note"] = "Stored data does not reach back a full previous period — changes are not shown rather than compared against a partial window."
    return out


# ───────────────────────── sharp drops (alerts) ─────────────────────────
def rate_drops(pd, ga, last_complete):
    """Recent stage rates against the 7 days before. Flagged only when the fall is large (≥30% relative),
    statistically clear (z ≤ −2.58) and the sample is not small — so an alert means something."""
    h = ga[ga["hour"].notna()]
    out = {"basis": None, "checks": 0, "drops": []}
    if len(h) and h["date"].nunique() >= 3:
        h = h.copy()
        h["ts"] = h["date"] + pd.to_timedelta(h["hour"], unit="h")
        last = h["ts"].max()
        recent = h[h["ts"] > last - pd.Timedelta(hours=24)]
        base = h[(h["ts"] <= last - pd.Timedelta(hours=24)) & (h["ts"] > last - pd.Timedelta(hours=24 * 8))]
        out["basis"] = "last 24 hours to %s vs the 7 days before (hourly rows)" % last.strftime("%Y-%m-%d %H:00")
        out["as_of_hour"] = last.strftime("%Y-%m-%dT%H:00")
    elif last_complete is not None:
        recent = ga[ga["date"] == last_complete]
        base = ga[(ga["date"] < last_complete) & (ga["date"] >= last_complete - pd.Timedelta(days=7))]
        out["basis"] = "%s vs the 7 days before (daily rows)" % _iso(last_complete)
        out["as_of_hour"] = _iso(last_complete)
    else:
        return out
    if not len(recent) or not len(base):
        return out

    def check(seg_dim, seg, a, b):
        for key, label, num, den in [("engagement_rate", "Engagement rate", "engaged_sessions", "sessions"),
                                     ("lead_rate", "Lead rate (leads ÷ sessions)", "leads", "sessions"),
                                     ("lead_per_engaged", "Leads ÷ engaged sessions", "leads", "engaged_sessions")]:
            k1, n1, k2, n2 = float(a[num].sum()), float(a[den].sum()), float(b[num].sum()), float(b[den].sum())
            out["checks"] += 1
            r1, r2 = rate(k1, n1), rate(k2, n2)
            if r1 is None or not r2 or n1 < 200 or k2 < 20:
                continue
            z = two_prop_z(k1, n1, k2, n2)
            rel = r1 / r2 - 1
            if z is not None and z <= -2.58 and rel <= -0.30:
                out["drops"].append({"key": key, "label": label, "segment_dim": seg_dim, "segment": seg, "recent_rate": r1, "baseline_rate": r2,
                                     "change": rel, "z": z, "recent_n": n1, "recent_k": k1, "baseline_n": n2, "baseline_k": k2,
                                     "text": "%s%s fell to %s from %s (%s%%, %s of %s vs %s of %s)." % (
                                         label, (" — %s %s" % (seg_dim, seg)) if seg else "", _p(r1), _p(r2), "%+.0f" % (rel * 100),
                                         _n(k1), _n(n1), _n(k2), _n(n2))})

    check(None, None, recent, base)
    for dim in ["device", "channel", "landing_page"]:
        for seg in recent.groupby(dim)["sessions"].sum().sort_values(ascending=False).head(6).index:
            check(dim.replace("_", " "), str(seg), recent[recent[dim] == seg], base[base[dim] == seg])
    # one line per segment — leads ÷ sessions when it fell, else the next most readable rate — strongest first
    order = {"lead_rate": 0, "engagement_rate": 1, "lead_per_engaged": 2}
    best = {}
    for d in out["drops"]:
        k = (d["segment_dim"], d["segment"])
        if k not in best or order[d["key"]] < order[best[k]["key"]]:
            best[k] = d
    keep = sorted(best.values(), key=lambda d: d["z"])
    out["drops"] = keep[:4]
    return out


# ───────────────────────── buckets + activation ─────────────────────────
def _fam(platform):
    p = (platform or "").lower()
    if re.search(r"meta|facebook|instagram|whatsapp", p):
        return "meta"
    if re.search(r"google|youtube|search|pmax|performance max|dv360", p):
        return "google"
    if "linkedin" in p:
        return "linkedin"
    return p.strip() or "other"


def buckets_and_activation(pd, ga, gs_block, gs, asof, inp, has_purchases):
    assume = dict(DEFAULT_ASSUME)
    for k, v in (inp.get("assumptions") or {}).items():
        if k in assume and isinstance(v, (list, tuple)) and len(v) == 2 and 0 <= float(v[0]) <= float(v[1]) <= 1:
            assume[k] = [float(v[0]), float(v[1])]
    tracking = inp.get("tracking") or {}
    plan = [p for p in (inp.get("plan_items") or []) if isinstance(p, dict)]
    mediums = {_fam(m.get("platform")) for m in (inp.get("mediums") or []) if isinstance(m, dict)}
    paid = {}
    for r in ((inp.get("paid") or {}).get("by_platform") or []):
        if isinstance(r, dict) and r.get("platform"):
            paid.setdefault(_fam(r["platform"]), r)
    currency = (inp.get("paid") or {}).get("currency") or inp.get("currency") or "INR"

    def window(days):
        return _between(ga, asof - pd.Timedelta(days=days - 1), asof)

    d7, d30, d90 = window(7), window(30), window(90)
    cov = lambda df: int(df["date"].nunique()) if len(df) else 0   # noqa: E731
    t7, t30, t90 = _tot(d7), _tot(d30), _tot(d90)
    r30 = funnel_rates(t30, {"ctr": None})
    users_note = ("'Users' is GA4's daily user count summed across days and rows: someone who returns on three days is counted three times. "
                  "Treat it as an upper bound on unique people; the list a platform builds will be smaller (consent, cookie loss, sign-in match).")

    def ready(flag, missing):
        if flag not in tracking or tracking.get(flag) is None:
            return None, "Not checked — run the brand agent's site crawl to detect the tag."
        return (True, "Tag detected on the site by the brand crawl.") if tracking.get(flag) else (False, missing)

    def google(method="GA4 audience shared to Google Ads (Search RLSA, Display, YouTube, Demand Gen, PMax audience signal)"):
        ok, note = ready("ga4", "GA4 tag was not detected on the site by the brand crawl.")
        return {"platform": "Google Ads", "family": "google", "method": method,
                "requires": "GA4 property linked to Google Ads with ads personalisation / consent mode on, and the audience created in GA4. "
                            "Google sets a minimum list size before it serves — check the current threshold in the account.",
                "ready": ok, "ready_note": note}

    def meta(method="Website custom audience"):
        ok, note = ready("meta_pixel", "Meta Pixel was not detected on the site by the brand crawl — this audience cannot be built on Meta yet.")
        return {"platform": "Meta", "family": "meta", "method": method,
                "requires": "Meta Pixel or Conversions API firing on the site. Meta builds the audience from its own pixel data — "
                            "GA4 only tells you how large it should be.",
                "ready": ok, "ready_note": note}

    buckets, acts = [], []

    def add_bucket(key, name, size, unit, basis, stage, days, definition, platforms, users_upper=None, caveat=None, covered=None):
        if size is None or size <= 0:
            return None
        b = {"key": key, "name": name, "size": float(size), "unit": unit, "basis": basis, "stage": stage, "window_days": days,
             "days_covered": covered, "definition": definition, "platforms": [p["platform"] for p in platforms], "platform_details": platforms,
             "users_upper": users_upper, "caveat": caveat, "expected": "Not projected.", "expected_detail": None}
        if covered is not None and covered < days:
            b["definition"] += " Stored data covers %d of the %d days, so the real %d-day size is larger." % (covered, days, days)
        buckets.append(b)
        return b

    def project(b, platform, tactic, how, share_key, k, n, rate_label, share_label, metric="leads"):
        """expected = bucket size × assumed share (range) × measured rate (95% interval). None when the rate cannot be measured."""
        lo_s, hi_s = assume[share_key]
        p = rate(k, n)
        ci = wilson(k, n)
        fam = platform["family"]
        act = {"bucket_key": b["key"], "bucket": b["name"], "bucket_size": b["size"], "bucket_unit": b["unit"], "stage": b["stage"],
               "platform": platform["platform"], "platform_family": fam, "method": platform["method"], "tactic": tactic, "how": how,
               "requires": platform["requires"], "ready": platform["ready"], "ready_note": platform["ready_note"],
               "basis": "estimated", "period_days": 30, "in_brief_mediums": (fam in mediums) if (mediums and fam != "geo") else None}
        if p is None or ci[0] is None:
            act.update({"expected": None, "expected_text": "Not projected — %s could not be measured (%s of %s)." % (rate_label, _n(k), _n(n)), "arithmetic": None,
                        "assumptions": []})
        else:
            low, high, mid = b["size"] * lo_s * ci[0], b["size"] * hi_s * ci[1], b["size"] * (lo_s + hi_s) / 2 * p
            act["expected"] = {"metric": metric, "low": low, "mid": mid, "high": high}
            act["expected_text"] = "%s %s in 30 days (projection)" % (_rng(low, high), metric)
            act["arithmetic"] = "%s %s × %.0f%%–%.0f%% %s [assumed] × %s–%s %s [measured: %s ÷ %s, 95%% interval] = %s %s" % (
                _n(b["size"]), b["unit"], lo_s * 100, hi_s * 100, share_label, _p(ci[0]), _p(ci[1]), rate_label, _n(k), _n(n), _rng(low, high), metric)
            act["assumptions"] = [{"name": share_key, "low": lo_s, "high": hi_s, "basis": "assumed", "what": share_label},
                                  {"name": "rate", "value": p, "low": ci[0], "high": ci[1], "basis": "observed", "what": rate_label}]
        ref = paid.get(fam)
        act["cost_ref"] = None if not ref else {"platform": ref.get("platform"), "cpl": ref.get("cpl"), "cpc": ref.get("cpc"), "currency": currency, "basis": "observed",
                                                "note": "Your own blended figures on this platform from stored ad history — remarketing usually differs from the blend."}
        if plan:
            want = r"search" if b["key"].startswith("search_") else r"retarget|remarket|custom|lookalike|warm|visitor|engag|first.party"
            fits = [p_ for p_ in plan if _fam(p_.get("platform")) == fam and re.search(want, " ".join(str(p_.get(x) or "") for x in ("campaign_type", "audience", "campaign_name", "targeting")).lower())]
            act["plan_fit"] = [str(p_.get("campaign_name") or p_.get("campaign_type") or "")[:80] for p_ in fits[:3]]
            act["plan_note"] = None if fits else "No matching line in the media plan — this would be an addition."
        else:
            act["plan_fit"], act["plan_note"] = [], None
        acts.append(act)
        return act

    L, S, E = t30["leads"], t30["sessions"], t30["engaged_sessions"]
    c30 = cov(d30)
    # 1 — everyone who visited
    b = add_bucket("visitors_30d", "All site visitors · 30 days", S, "sessions", "observed", "Awareness", 30,
                   "Sessions started on the site from any channel in the last 30 days (GA4 sessions, summed).", [google(), meta()],
                   users_upper=t30["users"], caveat=users_note, covered=c30)
    if b:
        project(b, google(), "Broad remarketing layer", "Share an 'all visitors 30 days' GA4 audience to Google Ads; use as RLSA bid layer on Search and as a Demand Gen / PMax signal.",
                "return_share", L, S, "leads per session", "of the list returns when retargeted")
    # 2 — engaged but did not convert
    nc = E - L
    b = add_bucket("engaged_no_lead_30d", "Engaged, no lead yet · 30 days", nc, "sessions", "estimated", "Consideration", 30,
                   "Engaged sessions minus lead events in the last 30 days. Aggregates cannot tie a lead to its session, so this assumes each lead came from one engaged session.",
                   [google(), meta()], caveat="Approximation from aggregates — build the real list as 'session_engaged AND NOT generate_lead'.", covered=c30)
    if b:
        project(b, meta(), "Warm retargeting with an offer", "Website custom audience: engaged visitors in 30 days, excluding the Lead event. Lead-form or landing-page ads with a concrete offer.",
                "return_share", L, E, "leads per engaged session", "of the list returns when retargeted")
        project(b, google(), "RLSA + Demand Gen to engaged non-converters", "GA4 audience 'engaged, no generate_lead' → Google Ads; raise Search bids for it and run Demand Gen creative to it.",
                "return_share", L, E, "leads per engaged session", "of the list returns when retargeted")
    # 3 — high intent, last 7 days
    if t7["key_events"] > 0:
        hot = max(0.0, t7["key_events"] - t7["leads"])
        b = add_bucket("hot_7d", "High intent · last 7 days", hot, "key events", "estimated", "Intent", 7,
                       "Key events in the last 7 days that were not lead submissions (key events minus leads). Counted per event — one person can fire several.",
                       [google(), meta("Website custom audience on the same event (pixel event must mirror the GA4 key event)")],
                       caveat="Event count, not people.", covered=cov(d7))
        if b:
            project(b, google(), "Short-window, high-bid remarketing", "7-day GA4 audience on the key event (excluding leads). Highest bids of any list; cap frequency; message = finish what you started.",
                    "return_share", t30["leads"], t30["key_events"], "leads per key event", "of these visitors return when retargeted")
    # 4 — bounced
    b = add_bucket("bounced_30d", "Visited, did not engage · 30 days", S - E, "sessions", "observed", "Awareness", 30,
                   "Sessions in the last 30 days that GA4 did not count as engaged (under 10 seconds, one page, no key event).", [google(), meta()], covered=c30)
    if b:
        project(b, meta(), "Low-cost re-introduction", "Website custom audience: all visitors minus engaged. Short video / carousel that restates the proposition; optimise for landing-page views.",
                "return_share", L, S, "leads per session", "of the list returns when retargeted")
    # 5 — by acquisition channel
    for key, name, pat, plat in [("paid_social_30d", "Paid social visitors · 30 days", r"paid social", meta()),
                                 ("paid_search_30d", "Paid search visitors · 30 days", r"paid search", google()),
                                 ("organic_search_30d", "Organic search visitors · 30 days", r"organic search", google())]:
        x = _chan(d30, pat)
        tx = _tot(x)
        b = add_bucket(key, name, tx["sessions"], "sessions", "observed", "Consideration", 30,
                       "Sessions in the last 30 days whose GA4 default channel group is %s." % name.split(" visitors")[0].lower(),
                       [google(), meta()], users_upper=tx["users"], caveat=users_note, covered=c30)
        if b:
            other = meta() if plat["family"] == "google" else google()
            project(b, other, "Cross-platform follow-up", "Reach people who arrived via %s on the other platform (%s) so the second touch is not the same ad again." % (
                name.split(" visitors")[0].lower(), other["platform"]), "return_share", tx["leads"], tx["sessions"], "leads per session for this channel", "of the list returns when retargeted")
    # 6 — returning visitors
    ret = t30["users"] - t30["new_users"]
    add_bucket("returning_30d", "Returning visitors · 30 days", ret, "users (upper bound)", "estimated", "Consideration", 30,
               "GA4 users minus new users in the last 30 days, summed across days.", [google(), meta()], caveat=users_note, covered=c30)
    # 7 — converters
    b = add_bucket("leads_90d", "Leads · 90 days", t90["leads"], "lead events", "observed", "Conversion", 90,
                   "Lead events (generate_lead / form submit) recorded in GA4 in the last 90 days. One person submitting twice is counted twice.",
                   [google("Exclusion list in GA4 audiences; Customer Match needs the CRM's hashed emails/phones — GA4 does not export them"),
                    meta("Exclusion + lookalike seed from the pixel Lead event or an uploaded customer list (Meta needs a seed of roughly 100+ matched people)")],
                   caveat="Event count, not people.", covered=cov(d90))
    if b:
        a = {"bucket_key": b["key"], "bucket": b["name"], "bucket_size": b["size"], "bucket_unit": b["unit"], "stage": b["stage"], "platform": "Meta + Google Ads",
             "platform_family": "meta", "method": "Exclusion list + lookalike / similar-segment seed", "tactic": "Exclude converters, seed lookalikes",
             "how": "Exclude this list from every prospecting and retargeting ad set so budget is not spent on people who already enquired; use it as the seed for a 1% lookalike on Meta.",
             "requires": "Pixel Lead event or CRM upload (hashed email / phone).", "ready": meta()["ready"], "ready_note": meta()["ready_note"], "basis": "estimated",
             "period_days": 30, "in_brief_mediums": ("meta" in mediums) if mediums else None, "expected": None, "arithmetic": None, "assumptions": [],
             "cost_ref": None, "plan_fit": [], "plan_note": None,
             "expected_text": "Not projected — the data holds no measure of how a lookalike performs for this brand. Run it as a test cell against the current prospecting audience."}
        if has_purchases and t90["leads"] > 0:
            ci = wilson(t90["purchases"], t90["leads"])
            if ci[0] is not None:
                a["expected_text"] += " Measured lead → purchase rate (GA4, 90 days): %s (%s ÷ %s)." % (_p(rate(t90["purchases"], t90["leads"])), _n(t90["purchases"]), _n(t90["leads"]))
        acts.append(a)
    if has_purchases:
        add_bucket("purchasers_90d", "Purchasers · 90 days", t90["purchases"], "purchase events", "observed", "Retention", 90,
                   "Purchase events recorded in GA4 in the last 90 days.", [google(), meta()], caveat="Event count, not people.", covered=cov(d90))
    # 8 — best city at volume
    if len(d30):
        g = d30.groupby("city")[["sessions", "leads"]].sum()
        g = g[(g["sessions"] >= max(MIN_SEG, 0.03 * S)) & (~g.index.isin(["(not set)", "(other)"]))]
        if len(g) and S > 0:
            g = g.assign(w=[shrunk(l, s, rate(L, S), PRIOR_N) or 0 for l, s in zip(g["leads"], g["sessions"])]).sort_values("w", ascending=False)
            city, r = g.index[0], g.iloc[0]
            if rate(float(r["leads"]), float(r["sessions"])) is not None and rate(L, S) is not None and float(r["leads"]) / float(r["sessions"]) > L / S:
                geo = {"platform": "Any platform (geo targeting)", "family": "geo", "method": "Location targeting — no pixel or list needed",
                       "requires": "Nothing beyond the ad account: target the city (or its pin codes) directly.", "ready": True, "ready_note": "Available on every ad platform."}
                b = add_bucket("city_top_30d", "Visitors from %s · 30 days" % city, float(r["sessions"]), "sessions", "observed", "Consideration", 30,
                               "Sessions in the last 30 days from %s (GA4 city) — the city with the highest volume-weighted lead rate." % city, [geo], covered=c30)
                if b:
                    project(b, geo, "Re-weight budget towards %s" % city, "Shift prospecting budget or add a city-specific ad set for %s, where the measured lead rate is above the site average (%s vs %s)." % (
                        city, _p(rate(float(r["leads"]), float(r["sessions"]))), _p(rate(L, S))), "geo_uplift", float(r["leads"]), float(r["sessions"]),
                        "leads per session in %s" % city, "more sessions bought in the city")
    # 9 — search demand (keywords, not lists)
    if gs_block.get("available"):
        cur = gs_block["current"]
        kw = {"platform": "Google Search (keywords)", "family": "google", "method": "Keyword targeting — these are searches, not a remarketing list",
              "requires": "A Google Ads Search campaign on the queries listed under striking distance / top non-brand queries.", "ready": True,
              "ready_note": "Needs only a Google Ads account."}
        nb = cur["non_brand"]
        gap = nb["impressions"] - nb["clicks"]
        b = add_bucket("search_nonbrand_gap_30d", "Non-brand searches seen, not clicked · 30 days", gap, "impressions", "observed", "Awareness", 30,
                       "Search Console impressions on non-brand queries in the last 30 days that did not produce a click (impressions minus clicks). Impressions, not people.", [kw])
        if b:
            px = _chan(d30, r"paid search")
            tpx = _tot(px)
            src = "paid search"
            if tpx["sessions"] < MIN_SEG:
                tpx, src = _tot(_chan(d30, r"organic search")), "organic search"
            lr = rate(tpx["leads"], tpx["sessions"])
            lo_s, hi_s = assume["paid_capture"]
            ctr, ci = nb["ctr"], wilson(tpx["leads"], tpx["sessions"])
            a = {"bucket_key": b["key"], "bucket": b["name"], "bucket_size": b["size"], "bucket_unit": b["unit"], "stage": b["stage"], "platform": kw["platform"],
                 "platform_family": "google", "method": kw["method"], "tactic": "Paid search cover on non-brand demand",
                 "how": "Bid on the non-brand queries where the brand already ranks but is not clicked (see striking-distance queries). Start with exact/phrase match on the transactional group.",
                 "requires": kw["requires"], "ready": True, "ready_note": kw["ready_note"], "basis": "estimated", "period_days": 30,
                 "in_brief_mediums": ("google" in mediums) if mediums else None, "plan_fit": [], "plan_note": None}
            if ctr is None or lr is None or ci[0] is None:
                a.update({"expected": None, "arithmetic": None, "assumptions": [], "expected_text": "Not projected — no measured %s lead rate or non-brand CTR to project from." % src})
            else:
                low, high, mid = gap * lo_s * ctr * ci[0], gap * hi_s * ctr * ci[1], gap * (lo_s + hi_s) / 2 * ctr * lr
                a["expected"] = {"metric": "leads", "low": low, "mid": mid, "high": high}
                a["expected_text"] = "%s leads in 30 days (projection)" % _rng(low, high)
                a["arithmetic"] = ("%s unclicked non-brand impressions × %.0f%%–%.0f%% an ad is shown on [assumed] × %s non-brand organic CTR used as a stand-in for ad CTR [measured, proxy] "
                                   "× %s–%s leads per %s session [measured: %s ÷ %s, 95%% interval] = %s leads") % (
                    _n(gap), lo_s * 100, hi_s * 100, _p(ctr), _p(ci[0]), _p(ci[1]), src, _n(tpx["leads"]), _n(tpx["sessions"]), _rng(low, high))
                a["assumptions"] = [{"name": "paid_capture", "low": lo_s, "high": hi_s, "basis": "assumed", "what": "share of unclicked impressions an ad is shown on"},
                                    {"name": "ctr", "value": ctr, "basis": "estimated", "what": "organic non-brand CTR as a proxy for ad CTR"},
                                    {"name": "rate", "value": lr, "low": ci[0], "high": ci[1], "basis": "observed", "what": "leads per %s session" % src}]
            ref = paid.get("google")
            a["cost_ref"] = None if not ref else {"platform": ref.get("platform"), "cpl": ref.get("cpl"), "cpc": ref.get("cpc"), "currency": currency, "basis": "observed",
                                                  "note": "Your own blended Google figures from stored ad history."}
            if plan:
                fits = [p_ for p_ in plan if _fam(p_.get("platform")) == "google" and "search" in " ".join(str(p_.get(x) or "") for x in ("campaign_type", "medium", "campaign_name")).lower()]
                a["plan_fit"] = [str(p_.get("campaign_name") or "")[:80] for p_ in fits[:3]]
                a["plan_note"] = None if fits else "No Search line in the media plan — this would be an addition."
            acts.append(a)
        add_bucket("search_brand_30d", "Brand searchers who clicked · 30 days", cur["brand"]["clicks"], "clicks", "observed", "Intent", 30,
                   "Search Console clicks in the last 30 days on queries containing the brand name. Clicks, not people.",
                   [dict(kw, method="Brand-keyword Search campaign (defensive) — a keyword target, not a list")])

    acts.sort(key=lambda a: -(a["expected"]["mid"] if a.get("expected") else -1))
    for i, a in enumerate(acts):
        a["priority"] = i + 1
        a["id"] = "%s:%s" % (a["bucket_key"], a["platform_family"])
    best = {}
    for a in acts:
        best.setdefault(a["bucket_key"], a)
    for b in buckets:
        a = best.get(b["key"])
        if a:
            b["expected"] = ("%s via %s" % (a["expected_text"], a["platform"])) if a.get("expected") else a["expected_text"]
            b["expected_detail"] = {"activation_id": a["id"], "expected": a.get("expected"), "arithmetic": a.get("arithmetic"), "basis": "estimated"}
        else:
            b["expected"] = "Not projected — sizing only."
    buckets.sort(key=lambda b: -b["size"])
    return buckets, acts, {k: {"low": v[0], "high": v[1], "basis": "assumed"} for k, v in assume.items()}


# ───────────────────────── main ─────────────────────────
def analyze(inp):
    import pandas as pd

    now = inp.get("now") or (datetime.datetime.utcnow().replace(microsecond=0).isoformat() + "Z")
    ga, dropped_daily = _ga4(pd, inp.get("ga4"))
    gs = _gsc(pd, inp.get("gsc"))
    has_ga, has_gs = len(ga) > 0, len(gs) > 0
    brand = str(inp.get("brand") or "").strip()
    log("funnel: %s GA4 rows, %s Search Console rows" % (_n(len(ga)), _n(len(gs))))
    if not has_ga and not has_gs:
        return {"has_data": False, "as_of": now, "reason": "No GA4 or Search Console rows are stored for this brand.", "sources": {"ga4": False, "gsc": False},
                "funnel": [], "buckets": [], "activation": [], "insights": [], "notes": ["Connect GA4 and Search Console to fill this funnel."]}

    notes = []
    data_max = ga["date"].max() if has_ga else gs["date"].max()
    data_min = ga["date"].min() if has_ga else gs["date"].min()
    today = _d(pd, inp.get("today")) or data_max
    asof = min(today, data_max)
    if today > data_max:
        notes.append("Latest stored data is %s — %d day(s) behind today. Every window ends on that date." % (_iso(data_max), (today - data_max).days))
    if dropped_daily:
        notes.append("%d date(s) were stored at both hourly and daily grain; the daily rows were ignored so nothing is counted twice." % dropped_daily)
    has_hourly = bool(has_ga and ga["hour"].notna().any())
    last_complete = None
    partial_today = False
    if has_ga:
        last_complete = data_max
        on_max = ga[ga["date"] == data_max]
        if on_max["hour"].notna().any() and on_max["hour"].max() < 23:
            partial_today, last_complete = True, data_max - pd.Timedelta(days=1)
            if last_complete < data_min:
                last_complete = None

    period = inp.get("period") or {}
    p_start, p_end = _d(pd, period.get("start")), _d(pd, period.get("end"))
    if p_start is not None and p_start <= asof and (p_end is None or p_end >= p_start):
        w_from, w_to, w_basis = p_start, (min(asof, p_end) if p_end is not None else asof), "campaign_to_date"
    else:
        w_from, w_to, w_basis = asof - pd.Timedelta(days=29), asof, "last_30_days"
    w_days = int((w_to - w_from).days) + 1
    window = {"from": _iso(w_from), "to": _iso(w_to), "days": w_days, "basis": w_basis,
              "label": ("Campaign to date" if w_basis == "campaign_to_date" else "Last 30 days (the campaign period has not started or is not set)"),
              "includes_partial_day": bool(partial_today and w_to == data_max)}
    if has_ga and data_min > w_from:
        notes.append("Stored GA4 data starts %s, after the window start %s — the funnel covers the stored days only." % (_iso(data_min), _iso(w_from)))

    gaw, gsw = (_between(ga, w_from, w_to) if has_ga else ga), (_between(gs, w_from, w_to) if has_gs else gs)
    ga30 = _between(ga, asof - pd.Timedelta(days=29), asof) if has_ga else ga
    gs30 = _between(gs, asof - pd.Timedelta(days=29), asof) if has_gs else gs
    show_purchases = bool(has_ga and float(ga["purchases"].sum()) > 0)
    has_ke = bool(has_ga and float(ga["key_events"].sum()) > 0)
    if has_ga and not has_ke:
        notes.append("No key events are recorded in the stored GA4 rows — the key-event stage is omitted and leads are measured against engaged sessions.")
    if has_gs and has_ga and gs["date"].max() < w_to:
        notes.append("Search Console data ends %s (it normally lags 2–3 days), so the two search stages cover fewer days than the GA4 stages." % _iso(gs["date"].max()))

    tw, gw = _tot(gaw), _gs_tot(gsw)
    t30, g30 = _tot(ga30), _gs_tot(gs30)
    org = float(_chan(gaw, r"organic search")["sessions"].sum()) if has_ga else None
    funnel = build_funnel(tw, gw, has_ga, has_gs, org, show_purchases, has_ke)
    baseline = {"window": {"from": _iso(asof - pd.Timedelta(days=29)), "to": _iso(asof), "days": 30},
                "funnel": build_funnel(t30, g30, has_ga, has_gs, float(_chan(ga30, r"organic search")["sessions"].sum()) if has_ga else None, show_purchases, has_ke),
                "rates": funnel_rates(t30, g30)}
    rates = funnel_rates(tw, gw)
    leak = biggest_leak(funnel) if has_ga else None
    log("funnel: window %s → %s (%s), %s sessions, %s leads" % (window["from"], window["to"], w_basis, _n(tw["sessions"]), _n(tw["leads"])))

    # breakdowns over the last 30 days (diagnostics need volume; the window is stated)
    bd = {"window": baseline["window"], "channel": [], "device": [], "city": [], "landing_page": []}
    lp = {"leaders": [], "laggards": [], "method": None}
    hm = {"available": False, "reason": "No GA4 rows.", "cells": []}
    if has_ga:
        for dim in GA_DIM:
            bd[dim] = breakdown(ga30, dim, 12 if dim != "device" else 6)
        lp = landing_pages(ga30)
        hm = heatmap(pd, ga)
        if leak:
            num, den = leak["to"], leak["from"]
            overall = rate(t30[num], t30[den])
            worst = []
            for dim in GA_DIM:
                g = ga30.groupby(dim)[[num, den]].sum()
                g = g[(g[den] >= max(200, 0.05 * t30[den]))]
                for seg, r in g.iterrows():
                    sr = rate(float(r[num]), float(r[den]))
                    if sr is None or overall is None or sr >= overall:
                        continue
                    lost = float(r[den]) * (overall - sr)
                    z = two_prop_z(float(r[num]), float(r[den]), t30[num] - float(r[num]), t30[den] - float(r[den]))
                    worst.append({"dim": dim, "segment": str(seg), "rate": sr, "overall": overall, "lost": lost, "z": z,
                                  "significant": bool(z is not None and abs(z) >= 1.96),
                                  "arithmetic": "%s %s × (%s overall − %s here) = %s %s short of the site average (last 30 days)" % (
                                      _n(r[den]), den.replace("_", " "), _p(overall), _p(sr), _n(lost), num.replace("_", " "))})
            leak["worst_segments"] = sorted([w for w in worst if w["significant"]], key=lambda w: -w["lost"])[:4]
        log("funnel: breakdowns by channel/device/city/landing page; hourly heatmap %s" % ("built" if hm["available"] else "not available (daily rows only)"))

    terms = brand_terms(brand, inp.get("brand_url"))
    search = search_block(pd, gs, terms, asof, w_from, w_to)
    if search.get("available"):
        log("funnel: %s queries classified, brand terms: %s" % (_n(search["queries"]), ", ".join(terms) or "none"))

    # daily series
    daily = gs_daily = None
    series = []
    if has_ga:
        idx = pd.date_range(data_min, data_max, freq="D")
        daily = ga.groupby("date")[GA_NUM].sum().reindex(idx, fill_value=0.0)
    if has_gs:
        gidx = pd.date_range(gs["date"].min(), gs["date"].max(), freq="D")
        gs_daily = gs.groupby("date")[["impressions", "clicks"]].sum().reindex(gidx, fill_value=0.0)
    base = daily if daily is not None else gs_daily
    for dt in base.index[-90:]:
        row = {"date": _iso(dt)}
        if daily is not None:
            r = daily.loc[dt]
            row.update({"sessions": float(r["sessions"]), "engaged_sessions": float(r["engaged_sessions"]), "key_events": float(r["key_events"]),
                        "leads": float(r["leads"]), "purchases": float(r["purchases"]), "engagement_rate": rate(r["engaged_sessions"], r["sessions"]),
                        "lead_rate": rate(r["leads"], r["sessions"]), "partial": bool(partial_today and dt == data_max)})
        if gs_daily is not None and dt in gs_daily.index:
            row.update({"search_impressions": float(gs_daily.loc[dt, "impressions"]), "search_clicks": float(gs_daily.loc[dt, "clicks"])})
        series.append(row)

    trend = trend_block(pd, daily, gs_daily, last_complete, (min(gs["date"].max(), asof) if has_gs else None), w_days, data_min, (gs["date"].min() if has_gs else None))

    # the funnel filling up: cumulative over the window, and hour by hour on the latest day
    fill = {"cumulative": [], "today": [], "bucket_trend": []}
    if daily is not None:
        cw = daily.loc[max(w_from, data_min):w_to, ["sessions", "engaged_sessions", "key_events", "leads"]].cumsum()
        fill["cumulative"] = [{"date": _iso(d), "sessions": float(r["sessions"]), "engaged_sessions": float(r["engaged_sessions"]),
                               "key_events": float(r["key_events"]), "leads": float(r["leads"])} for d, r in cw.iterrows()]
        roll = daily[["sessions", "engaged_sessions", "leads"]].rolling(30, min_periods=1).sum().iloc[-30:]
        fill["bucket_trend"] = [{"date": _iso(d), "visitors_30d": float(r["sessions"]), "engaged_30d": float(r["engaged_sessions"]), "leads_30d": float(r["leads"]),
                                 "full_window": bool((d - data_min).days >= 29)} for d, r in roll.iterrows()]
        if has_hourly:
            th = ga[(ga["date"] == data_max) & ga["hour"].notna()].groupby("hour")[["sessions", "engaged_sessions", "leads"]].sum().sort_index()
            cs = th.cumsum()
            fill["today"] = [{"hour": int(h), "sessions": float(th.loc[h, "sessions"]), "leads": float(th.loc[h, "leads"]),
                              "cum_sessions": float(cs.loc[h, "sessions"]), "cum_engaged": float(cs.loc[h, "engaged_sessions"]), "cum_leads": float(cs.loc[h, "leads"])} for h in th.index]
            fill["today_date"] = _iso(data_max)

    buckets, activation, assumptions = ([], [], {})
    if has_ga:
        buckets, activation, assumptions = buckets_and_activation(pd, ga, search, gs, asof, inp, show_purchases)
        log("funnel: %d audience buckets sized, %d activation routes projected" % (len(buckets), len(activation)))
    elif search.get("available"):
        notes.append("GA4 is not connected, so audience buckets and the activation plan are empty — they are sized from GA4 sessions.")

    drops = rate_drops(pd, ga, last_complete) if has_ga else {"basis": None, "checks": 0, "drops": []}

    # KPI tiles
    def spark(col, n=30):
        return [float(v) for v in daily[col].iloc[-n:].tolist()] if daily is not None else []

    tr = {m["key"]: m for m in trend["metrics"] + trend["rates"]}

    def kpi(key, label, value, unit, sp, tkey=None, basis="observed"):
        t = tr.get(tkey or key) or {}
        return {"key": key, "label": label, "value": value, "unit": unit, "spark": sp, "change": t.get("change"), "significant": t.get("significant"),
                "small_sample": t.get("small_sample"), "basis": basis}

    kpis = []
    if has_ga:
        er = [rate(e, s) for e, s in zip(daily["engaged_sessions"].iloc[-30:], daily["sessions"].iloc[-30:])]
        lr = [rate(l, s) for l, s in zip(daily["leads"].iloc[-30:], daily["sessions"].iloc[-30:])]
        kpis += [kpi("sessions", "Sessions", tw["sessions"], "count", spark("sessions")),
                 kpi("engagement_rate", "Engagement rate", rates["engagement_rate"], "rate", er),
                 kpi("leads", "Leads", tw["leads"], "count", spark("leads")),
                 kpi("lead_rate", "Lead rate", rates["lead_rate"], "rate", lr)]
    if has_gs:
        kpis += [kpi("search_clicks", "Search clicks", gw["clicks"], "count", [float(v) for v in gs_daily["clicks"].iloc[-30:].tolist()]),
                 kpi("ctr", "Search CTR", gw["ctr"], "rate", [rate(c, i) for c, i in zip(gs_daily["clicks"].iloc[-30:], gs_daily["impressions"].iloc[-30:])])]

    insights = build_insights(funnel, leak, bd, lp, hm, search, trend, drops, activation, rates, window, has_ga, has_gs)
    log("funnel: %d insights, %d sharp rate drop(s)" % (len(insights), len(drops["drops"])))

    return {
        "has_data": True, "as_of": now, "data_to": _iso(asof), "data_from": _iso(data_min), "brand": brand,
        "sources": {"ga4": has_ga, "gsc": has_gs, "ga4_rows": int(len(ga)), "gsc_rows": int(len(gs)), "hourly": has_hourly,
                    "ga4_latest": _iso(ga["date"].max()) if has_ga else None, "gsc_latest": _iso(gs["date"].max()) if has_gs else None,
                    "latest_hour": (int(ga.loc[ga["date"] == data_max, "hour"].max()) if (has_hourly and partial_today) else None)},
        "window": window, "funnel": funnel, "rates": rates, "leak": leak, "baseline": baseline, "kpis": kpis,
        "breakdowns": bd, "landing_pages": lp, "heatmap": hm, "search": search, "trend": trend, "series": series, "fill": fill,
        "buckets": buckets, "bucket_note": "Buckets overlap (an engaged visitor is also a visitor) — sizes do not add up to a total.",
        "activation": activation, "assumptions": assumptions, "rate_drops": drops, "insights": insights, "notes": notes,
    }


def build_insights(funnel, leak, bd, lp, hm, search, trend, drops, activation, rates, window, has_ga, has_gs):
    out = []

    def add(key, severity, title, detail):
        out.append({"key": key, "severity": severity, "title": title, "detail": detail, "basis": "observed"})

    for d in drops["drops"][:2]:
        add("drop", "bad", "Sharp drop: %s%s" % (d["label"], (" — %s" % d["segment"]) if d["segment"] else ""), d["text"] + " Basis: " + (drops["basis"] or ""))
    if leak:
        det = leak["text"]
        ws = leak.get("worst_segments") or []
        if ws:
            det += " Furthest below the site average: %s '%s' — %s." % (ws[0]["dim"].replace("_", " "), ws[0]["segment"], ws[0]["arithmetic"])
        add("leak", "warn", "Biggest leak: %s → %s" % (leak["from"].replace("_", " "), leak["to_label"].lower()), det)
    ch = [r for r in bd.get("channel", []) if not r["other"] and not r["small_sample"] and r["lead_rate"] is not None]
    if len(ch) >= 2:
        best, worst = max(ch, key=lambda r: r["lead_rate"]), min(ch, key=lambda r: r["lead_rate"])
        if best["label"] != worst["label"]:
            add("channel", "good", "%s converts best" % best["label"], "%s turns %s of sessions into leads (%s of %s) against %s for %s (%s of %s) — last 30 days%s." % (
                best["label"], _p(best["lead_rate"]), _n(best["leads"]), _n(best["sessions"]), _p(worst["lead_rate"]), worst["label"], _n(worst["leads"]), _n(worst["sessions"]),
                "" if best["significant"] else "; the gap is not statistically clear yet"))
    dv = {r["label"].lower(): r for r in bd.get("device", []) if not r["small_sample"] and r["lead_rate"] is not None}
    if "mobile" in dv and "desktop" in dv and dv["desktop"]["lead_rate"]:
        m, d = dv["mobile"], dv["desktop"]
        rel = m["lead_rate"] / d["lead_rate"] - 1
        if abs(rel) >= 0.15:
            add("device", "warn" if rel < 0 else "info", "Mobile converts %s%% %s desktop" % (abs(round(rel * 100)), "below" if rel < 0 else "above"),
                "Mobile is %s of sessions with a lead rate of %s; desktop converts at %s. %s" % (
                    _p(m["share"], 0), _p(m["lead_rate"]), _p(d["lead_rate"]),
                    "Closing half the gap on mobile would add about %s leads per 30 days (%s sessions × %s)." % (
                        _n(m["sessions"] * (d["lead_rate"] - m["lead_rate"]) / 2), _n(m["sessions"]), _p((d["lead_rate"] - m["lead_rate"]) / 2)) if rel < 0 else ""))
    if lp.get("laggards"):
        g = lp["laggards"][0]
        add("landing", "warn", "Landing page losing the most leads: %s" % g["page"], g["arithmetic"] + " (last 30 days).")
    if hm.get("available"):
        dp = [d for d in hm["dayparts"] if not d["small_sample"] and d["lead_rate"] is not None]
        if dp:
            b = max(dp, key=lambda d: d["lead_rate"])
            pk = hm["peak"][0] if hm["peak"] else None
            add("timing", "info", "Best-converting daypart: %s" % b["daypart"], "%s of sessions arrive %s and convert at %s (%s leads of %s sessions)%s.%s" % (
                _p(b["share"], 0), b["daypart"].lower(), _p(b["lead_rate"]), _n(b["leads"]), _n(b["sessions"]),
                "" if b["significant"] else " — not yet statistically different from the rest of the day",
                (" Busiest slot: %s %02d:00 (about %s sessions)." % (pk["dow"], pk["hour"], _n(pk["avg_sessions"]))) if pk else ""))
    if search.get("available"):
        c = search["current"]
        det = "Brand queries are %s of search clicks (%s of %s) at %s CTR; non-brand runs at %s CTR on %s impressions (last 30 days of Search Console)." % (
            _p(c["brand_click_share"], 0), _n(c["brand"]["clicks"]), _n(c["total"]["clicks"]), _p(c["brand"]["ctr"], 1), _p(c["non_brand"]["ctr"], 1), _n(c["non_brand"]["impressions"]))
        chg = search.get("change")
        if chg and chg.get("brand_clicks") is not None:
            det += " Brand clicks %s%% vs the 30 days before." % ("%+.0f" % (chg["brand_clicks"] * 100))
        add("search", "info", "Search demand: brand vs non-brand", det)
    for t in trend["rates"] + trend["metrics"]:
        if t.get("significant") and t.get("change") is not None and abs(t["change"]) >= 0.1 and t["key"] in ("lead_rate", "leads", "sessions", "engagement_rate"):
            add("trend_" + t["key"], "good" if t["change"] > 0 else "bad", "%s %s %s%% vs the previous %d days" % (
                t["label"], "up" if t["change"] > 0 else "down", abs(round(t["change"] * 100)), trend["days"]), "%s now vs %s before — a statistically clear change (z = %.1f)." % (
                (_p(t["current"]) if t["key"].endswith("rate") else _n(t["current"])), (_p(t["previous"]) if t["key"].endswith("rate") else _n(t["previous"])), t["z"]))
    top = next((a for a in activation if a.get("expected")), None)
    if top:
        out.append({"key": "activate", "severity": "good", "title": "Activate first: %s on %s" % (top["bucket"], top["platform"]),
                    "detail": "%s. %s" % (top["expected_text"], top["arithmetic"]), "basis": "estimated"})
    if has_ga and not has_gs:
        add("no_gsc", "info", "Search Console is not connected", "The top of the funnel (impressions → clicks) and the brand / non-brand split are empty until it is.")
    if has_gs and not has_ga:
        add("no_ga4", "info", "GA4 is not connected", "Only the search stages can be shown; sessions, leads, audience buckets and the activation plan need GA4.")
    return out
