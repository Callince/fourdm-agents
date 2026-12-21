"""Who the website audience is: demographics, interests and intent — for a period, against a comparison period.

  whois_demographics   age, gender, geography, language, device / OS / browser from ga4_demo, each value with its share,
                       engaged rate, key-event rate and an index against the site average (100 = average) with its
                       interval; plus reached against visited: the age / gender mix the ads were shown to (ad_demo)
                       against the mix that visited and engaged.
  whois_interests      GA4 interest categories by share and by index; content affinity — share of views and engaged
                       time by page topic and page type (site_pages ⨝ ga4_pages), overall and per channel.
  whois_intent         intent tiers (bmm.audience.tiers on landing page × channel × city cells), high-intent actions
                       from ga4_events, search intent of Search Console queries by transparent rules, intent by geography.
  whois_demo           deterministic ga4_demo + ad_demo rows for the demo brand, never above the demo world's GA4 totals.

One dimension per row, never crossed: a dimension's rows are compared with the SITE totals from ga4_rows, and GA4
withholds rows under its thresholds, so a dimension's own total can be below the site's (its coverage is reported).
"""
import re

from bmm.sitemove._stats import MIN_SESSIONS, delta, index, num, numeric, rate, read_csv, text
from bmm.util import log, safe_div

_M = ["sessions", "users", "new_users", "engaged_sessions", "engagement_seconds", "views", "key_events"]
UNKNOWN = ("", "unknown", "(not set)", "undetermined", "(other)", "not set", "other", "(unknown)")
AGE_ORDER = ["18-24", "25-34", "35-44", "45-54", "55-64", "65+"]
OVERLAPPING = ("interest",)        # a visitor can sit in several values, so shares are of the site, not of the dimension
SIGNALS_HELP = ("GA4 returned no %s rows for these months. GA4 reports age, gender and interests only when Google signals is switched on "
                "(GA4 Admin → Data collection and modification → Data collection → Google signals) and enough signed-in visitors pass its thresholds. Switch it on; data builds from that day forward.")


def norm_age(v):
    s = str(v or "").strip().lower().replace("–", "-").replace("—", "-").replace("age_range_", "").replace("_", "-").replace(" ", "")
    if s in ("65+", "65-", "65ormore", "65-up", "65andover", "65-plus", "65plus"):
        return "65+"
    m = re.match(r"^(\d{2})-(\d{2})$", s)
    if m:
        return "%s-%s" % (m.group(1), m.group(2))
    return "unknown" if s in UNKNOWN or "undetermined" in s or "unknown" in s else s


def norm_gender(v):
    s = str(v or "").strip().lower()
    return "male" if s in ("male", "m", "men") else "female" if s in ("female", "f", "women") else "unknown" if (s in UNKNOWN or "unknown" in s or "undetermined" in s) else s


def _norm_val(dim, v):
    return norm_age(v) if dim == "age" else norm_gender(v) if dim == "gender" else str(v or "").strip()


def _sort_key(dim):
    if dim == "age":
        return lambda r: (AGE_ORDER.index(r["val"]) if r["val"] in AGE_ORDER else 99, r["val"])
    return lambda r: (-r["sessions"], r["val"])


def dim_table(now, before, site, dim, limit=30):
    """One dimension's rows → {available, rows[], total_sessions, coverage, share_of, unknown_sessions}.
    `site` = {sessions, engaged_sessions, key_events} from ga4_rows for the same period."""
    out = {"dim": dim, "available": False, "rows": [], "total_sessions": 0.0, "coverage": None, "share_of": "site" if dim in OVERLAPPING else "dimension", "unknown_sessions": 0.0}
    if not len(now):
        return out
    a = now.assign(val=now["val"].map(lambda v: _norm_val(dim, v))).groupby("val", sort=True)[_M].sum()
    b = before.assign(val=before["val"].map(lambda v: _norm_val(dim, v))).groupby("val", sort=True)[_M].sum() if len(before) else None
    known = a[[str(i).lower() not in UNKNOWN for i in a.index]]
    out["unknown_sessions"] = float(a["sessions"].sum() - known["sessions"].sum())
    total = float(known["sessions"].sum())
    if total <= 0:
        return out
    site_s = num(site.get("sessions"))
    base = site if site_s > 0 else {"sessions": total, "engaged_sessions": float(known["engaged_sessions"].sum()), "key_events": float(known["key_events"].sum())}
    den = num(base["sessions"]) if dim in OVERLAPPING else total
    b_total = float(b[[str(i).lower() not in UNKNOWN for i in b.index]]["sessions"].sum()) if b is not None else 0.0
    rows = []
    for val, g in known.iterrows():
        s, e, k = float(g["sessions"]), float(g["engaged_sessions"]), float(g["key_events"])
        if s <= 0:
            continue
        r = {"val": str(val), "sessions": s, "share": safe_div(s, den), "users": float(g["users"]),
             "engaged_rate": rate(e, s), "key_event_rate": rate(k, s),
             "engaged_index": index(e, s, base["engaged_sessions"], base["sessions"]), "key_index": index(k, s, base["key_events"], base["sessions"]),
             "engagement_time": safe_div(g["engagement_seconds"], s) if s >= MIN_SESSIONS else None, "engaged_sessions": e, "key_events": k,
             "share_before": None, "sessions_change": None}
        if b is not None and val in b.index and b_total > 0:
            bs = float(b.loc[val, "sessions"])
            r["share_before"] = safe_div(bs, b_total) if dim not in OVERLAPPING else None
            r["sessions_change"] = delta(s, bs if bs > 0 else None)["change"]
        rows.append(r)
    rows.sort(key=_sort_key(dim))
    out.update({"available": True, "rows": rows[:limit], "total_sessions": total, "values": len(rows),
                "coverage": min(1.0, safe_div(total, site_s) or 0.0) if site_s > 0 and dim not in OVERLAPPING else None})
    return out


def _split(df):
    df = numeric(text(df, ["side", "dim", "val"]), _M)
    return df[df["side"] == "now"], df[df["side"] == "before"]


def _reached_vs_visited(ads, table, dim):
    """The mix the ads were shown to against the mix that visited and engaged. Shares are within the known values."""
    if not len(ads) or not table["available"]:
        return None
    a = ads[ads["dim"] == dim]
    if not len(a):
        return None
    a = a.assign(val=a["val"].map(lambda v: _norm_val(dim, v)))
    g = a[~a["val"].str.lower().isin(UNKNOWN)].groupby("val", sort=True)[["impressions", "spend", "clicks"]].sum()
    imp = float(g["impressions"].sum())
    if imp <= 0:
        return None
    vis = dict((r["val"], r) for r in table["rows"])
    vis_total = sum(r["sessions"] for r in table["rows"])
    eng_total = sum(r["engaged_sessions"] for r in table["rows"])
    key_total = sum(r["key_events"] for r in table["rows"])
    rows = []
    for val in sorted(set(list(g.index) + list(vis)), key=lambda v: (AGE_ORDER.index(v) if v in AGE_ORDER else 99, v)):
        ad_share = safe_div(float(g.loc[val, "impressions"]) if val in g.index else 0.0, imp)
        v = vis.get(val)
        visit_share = safe_div(v["sessions"], vis_total) if v else 0.0
        engaged_share = safe_div(v["engaged_sessions"], eng_total) if v else 0.0
        key_share = safe_div(v["key_events"], key_total) if v else None
        quoted = vis_total >= MIN_SESSIONS
        idx = safe_div(engaged_share, ad_share)
        gap = (engaged_share - ad_share) if (engaged_share is not None and ad_share is not None) else None
        verdict = "thin" if not quoted else "over" if (idx is not None and idx < 0.8 and gap < -0.05) else "under" if (idx is not None and idx > 1.25 and gap > 0.05) else "in_line"
        rows.append({"val": val, "ad_share": ad_share, "ad_impressions": float(g.loc[val, "impressions"]) if val in g.index else 0.0,
                     "spend_share": safe_div(float(g.loc[val, "spend"]) if val in g.index else 0.0, float(g["spend"].sum())),
                     "visit_share": visit_share if quoted else None, "engaged_share": engaged_share if quoted else None, "key_share": key_share if quoted else None,
                     "index": (100.0 * idx) if (idx is not None and quoted) else None, "gap": gap if quoted else None, "verdict": verdict})
    return {"dim": dim, "rows": rows, "ad_impressions": imp, "visitor_sessions": vis_total, "platforms": sorted(set(a["platform"])) if "platform" in a else []}


def demographics(inp):
    now, before = _split(read_csv(inp.get("demo")))
    site = (inp.get("site") or {}).get("now") or {}
    ads = read_csv(inp.get("ads"))
    ads = numeric(text(ads, ["platform", "dim", "val"]), ["impressions", "spend", "clicks", "conversions"]) if len(ads) else ads
    gaps, dims = [], {}
    for d in ("age", "gender", "country", "region", "city", "language", "device", "os", "browser"):
        dims[d] = dim_table(now[now["dim"] == d], before[before["dim"] == d], site, d)
    missing = [d for d in ("age", "gender") if not dims[d]["available"]]
    if missing:
        gaps.append(SIGNALS_HELP % " or ".join(missing))
    for d in ("age", "gender"):
        cov = dims[d].get("coverage")
        if dims[d]["available"] and cov is not None and cov < 0.95:
            gaps.append("GA4 reports %s for %.0f%% of sessions in this period. The rest fall under GA4's thresholds or are visitors Google cannot classify, so the %s mix describes the identified part of the audience." % (d, cov * 100, d))
    geo_missing = [d for d in ("country", "region", "city") if not dims[d]["available"]]
    if len(geo_missing) == 3:
        gaps.append("No geography breakdown is stored for these months. It arrives with the audience breakdowns in Refresh data.")
    rvv = {}
    for d in ("age", "gender"):
        r = _reached_vs_visited(ads, dims[d], d)
        if r:
            rvv[d] = r
    if not rvv:
        if not len(ads):
            gaps.append("No demographic breakdown of ad delivery is stored for this period, so the audience the ads reached cannot be set against the audience that visited. It arrives with the ad-account breakdowns in Refresh data.")
        elif not missing:
            gaps.append("The ad platforms returned no age or gender rows with impressions for this period, so reached against visited cannot be shown.")
    return {"dims": dims, "reached_vs_visited": rvv, "site": site, "min_sessions": MIN_SESSIONS, "gaps": gaps,
            "method": ("Each breakdown is read from GA4 one dimension at a time (never crossed), month by month, and summed over the months of the period. "
                       "Share is the value's sessions ÷ the sessions GA4 reported for that dimension; coverage is that total ÷ all site sessions — GA4 withholds small rows (thresholding), so coverage can be below 100%%. "
                       "Index = the value's rate ÷ the site's rate × 100 (100 = the site average), with the interval the Wilson 95%% interval of the value's rate gives; a rate or index is quoted only from %d sessions. "
                       "Reached against visited sets each age band's and gender's share of ad impressions (the ad platforms' own breakdown) against its share of visits and of engaged visits; "
                       "a band is called over-reached when its engaged share is under 0.8× its ad share and more than five points below it, under-reached when over 1.25× and more than five points above." % MIN_SESSIONS)}


# ───────────── interests and content affinity ─────────────
def _affinity(pn, pb, col, limit=12):
    if not len(pn):
        return []
    a = pn.groupby(col, sort=True)[["views", "sessions", "engagement_seconds", "key_events"]].sum()
    pages = pn.groupby(col)["page_path"].nunique()
    tv, ts = float(a["views"].sum()), float(a["engagement_seconds"].sum())
    b = pb.groupby(col, sort=True)[["views"]].sum() if len(pb) else None
    btot = float(b["views"].sum()) if b is not None else 0.0
    rows = []
    for key, g in a.iterrows():
        v = float(g["views"])
        if v <= 0:
            continue
        sb = safe_div(float(b.loc[key, "views"]), btot) if (b is not None and key in b.index and btot > 0) else None
        vs = safe_div(v, tv)
        rows.append({"key": str(key) or "(not typed)", "views": v, "view_share": vs, "time_share": safe_div(float(g["engagement_seconds"]), ts),
                     "seconds_per_view": safe_div(float(g["engagement_seconds"]), v), "pages": int(pages.get(key, 0)), "key_events": float(g["key_events"]),
                     "view_share_before": sb, "share_change_pts": (vs - sb) if (vs is not None and sb is not None) else None})
    rows.sort(key=lambda r: (-r["views"], r["key"]))
    return rows[:limit]


def _affinity_by_channel(pn, col, top_channels=6, top_keys=8):
    if not len(pn):
        return {"channels": [], "keys": [], "cells": []}
    site = pn.groupby(col)["views"].sum()
    tot = float(site.sum())
    chans = pn.groupby("channel")["views"].sum().sort_values(ascending=False)
    chans = [c for c, v in chans.items() if v >= MIN_SESSIONS][:top_channels]
    keys = [k for k in site.sort_values(ascending=False).index[:top_keys]]
    cells = []
    for c in chans:
        f = pn[pn["channel"] == c]
        ct = float(f["views"].sum())
        g = f.groupby(col)["views"].sum()
        for k in keys:
            v = float(g.get(k, 0.0))
            share = safe_div(v, ct)
            site_share = safe_div(float(site.get(k, 0.0)), tot)
            cells.append({"channel": c or "(not set)", "key": str(k) or "(not typed)", "views": v, "share": share, "index": (100.0 * share / site_share) if (share is not None and site_share) else None})
    return {"channels": [c or "(not set)" for c in chans], "keys": [str(k) or "(not typed)" for k in keys], "cells": cells}


def interests(inp):
    now, before = _split(read_csv(inp.get("demo")))
    site = (inp.get("site") or {}).get("now") or {}
    gaps = []
    table = dim_table(now[now["dim"] == "interest"], before[before["dim"] == "interest"], site, "interest", limit=40)
    if not table["available"]:
        gaps.append(SIGNALS_HELP % "interest")
    by_index = sorted([r for r in table["rows"] if r["key_index"]["quoted"]], key=lambda r: -(r["key_index"]["value"] or 0))
    table["by_key_index"] = [r["val"] for r in by_index]

    pv = read_csv(inp.get("page_views"))
    sp = read_csv(inp.get("pages"))
    pv = numeric(text(pv, ["side", "channel", "page_path"]), ["views", "sessions", "engagement_seconds", "key_events"])
    affinity = {"available": False, "by_topic": [], "by_type": [], "by_intent": [], "channel_type": {"channels": [], "keys": [], "cells": []}, "channel_topic": {"channels": [], "keys": [], "cells": []},
                "typed_view_share": None, "pages_typed": 0}
    if len(pv) and (pv["side"] == "now").any():
        from bmm.sitecrawl.parse import type_by_path, intent_of
        known = {}
        if len(sp) and "page_path" in sp:
            sp = text(sp, ["page_path", "page_type", "topic", "intent"])
            known = dict((r["page_path"], r) for r in sp.to_dict("records"))
        affinity["pages_typed"] = len(known)

        def col(path, what):
            k = known.get(path)
            if k and k.get(what):
                return k[what]
            if what == "page_type":
                return type_by_path(path)
            if what == "intent":
                return intent_of(type_by_path(path))
            return ""
        for what in ("page_type", "topic", "intent"):
            pv[what] = pv["page_path"].map(lambda p, w=what: col(p, w))
        pn, pb = pv[pv["side"] == "now"], pv[pv["side"] == "before"]
        tv = float(pn["views"].sum())
        affinity.update({"available": tv > 0, "by_type": _affinity(pn, pb, "page_type"), "by_intent": _affinity(pn, pb, "intent"),
                         "by_topic": _affinity(pn[pn["topic"] != ""], pb[pb["topic"] != ""] if len(pb) else pb, "topic") if known else [],
                         "channel_type": _affinity_by_channel(pn, "page_type"),
                         "channel_topic": _affinity_by_channel(pn[pn["topic"] != ""], "topic") if known else {"channels": [], "keys": [], "cells": []},
                         "typed_view_share": safe_div(float(pn.loc[pn["page_path"].isin(set(known)), "views"].sum()), tv)})
        if not known:
            gaps.append("The site's pages have not been read yet, so there are no topics and page types come from URL patterns alone. Use “Read the site” on Website movement.")
        elif affinity["typed_view_share"] is not None and affinity["typed_view_share"] < 0.8:
            gaps.append("Pages that were read carry %.0f%% of the period's views; the rest are typed from their URL and have no topic. Read the site again to cover newer pages." % (affinity["typed_view_share"] * 100))
    else:
        gaps.append("No GA4 page rows are stored for this period, so content affinity cannot be measured.")
    return {"interests": table, "affinity": affinity, "min_sessions": MIN_SESSIONS, "gaps": gaps,
            "method": ("Interest categories are GA4's own (dimension “interests”); a visitor can sit in several, so a category's share is of all site sessions and the shares do not add up to 100%%. "
                       "The index is the category's key-event (or engaged) rate ÷ the site's × 100, quoted from %d sessions with its Wilson-based interval. "
                       "Content affinity joins GA4 page views to what each page is about (the site read: page type from URL pattern and page signals, topic from TF-IDF + k-means on title, h1 and body): "
                       "share of views and share of engaged time by topic, page type and page intent. Per channel, the index is the channel's share of views on a topic ÷ the site's share × 100." % MIN_SESSIONS)}


# ───────────── intent ─────────────
ACTION_KINDS = [
    ("form", r"(form|generate_lead|lead|submit|sign_?up|register|enquir|inquir|contact|subscribe|book|quote|demo)"),
    ("call", r"(call|phone|tel_|click_to_call)"),
    ("whatsapp", r"(whatsapp|wa_click|chat)"),
    ("dealer", r"(dealer|locator|store|showroom|directions|find_)"),
    ("test_drive", r"(test_?ride|test_?drive)"),
    ("cart", r"(add_to_cart|add_to_wishlist|view_cart)"),
    ("checkout", r"(checkout|purchase|add_payment|add_shipping|order)"),
    ("download", r"(download|brochure|file_download|pdf)"),
]
_ACTION_RE = [(k, re.compile(p, re.I)) for k, p in ACTION_KINDS]
ACTION_LABEL = {"form": "Form or lead", "call": "Call", "whatsapp": "WhatsApp or chat", "dealer": "Dealer or store", "test_drive": "Test ride or drive", "cart": "Cart", "checkout": "Checkout or purchase",
                "download": "Download", "key_event": "Other key event"}


def action_kind(event_name):
    """The kind of high-intent action an event is, or None. Test ride / drive wins over the generic form words."""
    n = str(event_name or "")
    for k in ("test_drive", "whatsapp", "call", "cart", "checkout", "download", "dealer", "form"):
        rx = dict(_ACTION_RE)[k]
        if rx.search(n):
            return k
    return None


SEARCH_INTENTS = [
    ("brand", "Brand", "contains one of the brand's own terms"),
    ("navigational", "Navigational", "a brand term with a site-section word (login, app, contact, customer care, official, website), or a web address"),
    ("local", "Local", "near me, nearby, a showroom / dealer / store / service-centre word, or “in <place>” with one"),
    ("transactional", "Transactional", "buy, book, order, price, cost, on-road, EMI, finance, offer, discount, deal, exchange, subsidy, test ride / drive"),
    ("commercial", "Commercial", "best, top, vs, versus, compare, comparison, review, alternative, which, worth"),
    ("informational", "Informational", "a question word (how, what, why, when, can, does, is), guide, tips, meaning — and any query that matches no other rule"),
]
_NAV = re.compile(r"\b(login|log in|sign in|app|contact|customer care|helpline|official|website|careers?|head office|toll free)\b|\.(com|in|co|org|net)\b|^www\b", re.I)
_LOCAL = re.compile(r"\b(near me|nearby|near|showrooms?|dealers?|dealership|stores?|outlets?|service cent(?:re|er)s?|branch(?:es)?|address|directions|pincode|pin code)\b", re.I)
_TRANS = re.compile(r"\b(buy|book|booking|order|purchase|price|prices|pricing|cost|costs|on road|on-road|emi|finance|loan|offers?|discounts?|deals?|coupon|exchange|subsidy|test ride|test drive|cheap|cheapest|sale)\b", re.I)
_COMM = re.compile(r"\b(best|top|vs|versus|compare|comparison|review|reviews|alternative|alternatives|which|worth|rating|ratings|pros and cons)\b", re.I)
_INFO = re.compile(r"^(how|what|why|when|where|who|can|does|do|is|are|should)\b|\b(guide|tips|meaning|tutorial|explained|ideas|difference)\b", re.I)


def classify_query(query, brand_terms=None):
    """One Search Console query → brand | navigational | local | transactional | commercial | informational.
    Rules in order; the first that matches wins. Every query gets exactly one intent."""
    q = " " + re.sub(r"\s+", " ", str(query or "").lower()).strip() + " "
    is_brand = False
    for b in brand_terms or []:
        b = str(b or "").lower().strip()
        if b and (" " + b + " " in q or (len(b) >= 4 and b in q)):
            is_brand = True
            break
    qq = q.strip()
    if is_brand:
        return "navigational" if _NAV.search(qq) else "brand"
    if re.search(r"\.(com|in|co|org|net)\b|^www\b", qq):
        return "navigational"
    if _LOCAL.search(qq):
        return "local"
    if _TRANS.search(qq):
        return "transactional"
    if _COMM.search(qq):
        return "commercial"
    return "informational"


def _tiers(cells):
    from bmm.audience.tiers import METHOD_AGGREGATE, TIER_KEYS, derive_tiers, mix
    out = {"available": False, "now": None, "before": None, "by_channel": [], "cutoffs": {}, "signals_used": [], "signals_missing": [], "units": 0, "method": ""}
    if not len(cells) or float(cells.loc[cells["side"] == "now", "sessions"].sum()) <= 0:
        return out
    d, info = derive_tiers(cells, min_sessions=30)

    def mx(frame):
        return mix(dict((k, float(frame[k].sum())) for k in TIER_KEYS)) if len(frame) and float(frame["sessions"].sum()) > 0 else None
    n, b = d[d["side"] == "now"], d[d["side"] == "before"]
    out.update({"available": True, "now": mx(n), "before": mx(b), "cutoffs": info["cutoffs"], "signals_used": info["signals_used"], "signals_missing": info["signals_missing"], "units": info["units"]})
    rows = []
    for ch, g in n.groupby("channel", sort=True):
        m = mx(g)
        if m and m["sessions"] > 0:
            m["channel"] = ch or "(not set)"
            m["quoted"] = m["sessions"] >= MIN_SESSIONS
            rows.append(m)
    rows.sort(key=lambda r: -r["sessions"])
    out["by_channel"] = rows
    out["method"] = (METHOD_AGGREGATE.replace("Campaign and platform mixes are the sums of their campaign-days.", "Channel mixes are the sums of their cells.").replace("campaign-day", "landing page × channel × city cell")
                     + " Cut-offs here: quartiles over the %d cells of this period and its comparison with at least 30 sessions; signals used: %s%s." % (
                         info["units"], ", ".join(info["signals_used"]) or "none", ("; not available: " + ", ".join(info["signals_missing"])) if info["signals_missing"] else ""))
    return out


def _actions(ev):
    if not len(ev):
        return []
    ev = ev.assign(kind=ev["event_name"].map(action_kind))
    key = ev["is_key_event"].astype(str).str.lower().isin(["true", "t", "1"])
    ev = ev.assign(is_key=key)
    ev = ev[ev["kind"].notna() | ev["is_key"]]
    if not len(ev):
        return []
    ev["kind"] = ev["kind"].fillna("key_event")
    n, b = ev[ev["side"] == "now"], ev[ev["side"] == "before"]
    if not len(n):
        return []
    a = n.groupby("event_name", sort=True).agg(count=("count", "sum"), kind=("kind", "first"), is_key=("is_key", "max"))
    bb = b.groupby("event_name")["count"].sum() if len(b) else {}
    total = float(a["count"].sum())
    rows = []
    for name, g in a.iterrows():
        f = n[n["event_name"] == name]
        pages = f.groupby("page_path")["count"].sum().sort_values(ascending=False)
        chans = f.groupby("channel")["count"].sum().sort_values(ascending=False)
        before = float(bb.get(name, 0.0)) if len(b) else None
        rows.append({"event": name, "kind": g["kind"], "kind_label": ACTION_LABEL.get(g["kind"], g["kind"]), "is_key_event": bool(g["is_key"]), "count": float(g["count"]), "share": safe_div(float(g["count"]), total),
                     "before": before, "change": delta(float(g["count"]), before if before else None)["change"],
                     "top_page": (pages.index[0] if len(pages) and pages.index[0] else None), "top_channel": (chans.index[0] if len(chans) and chans.index[0] else None),
                     "top_channel_share": safe_div(float(chans.iloc[0]), float(g["count"])) if len(chans) else None})
    rows.sort(key=lambda r: (-int(r["is_key_event"]), -r["count"]))
    return rows


def _search(gsc, brand_terms):
    out = {"available": False, "intents": [], "total_clicks": 0.0, "total_impressions": 0.0, "before_clicks": None, "queries": 0,
           "rules": [{"key": k, "label": l, "rule": r} for k, l, r in SEARCH_INTENTS]}
    if not len(gsc):
        return out
    gsc = gsc.assign(intent=gsc["query"].map(lambda q: classify_query(q, brand_terms)))
    n, b = gsc[gsc["side"] == "now"], gsc[gsc["side"] == "before"]
    if not len(n):
        return out
    tc, ti = float(n["clicks"].sum()), float(n["impressions"].sum())
    btc = float(b["clicks"].sum()) if len(b) else None
    rows = []
    for key, label, rule in SEARCH_INTENTS:
        f = n[n["intent"] == key]
        fb = b[b["intent"] == key] if len(b) else b
        c, i = float(f["clicks"].sum()), float(f["impressions"].sum())
        bc = float(fb["clicks"].sum()) if len(b) else None
        bi = float(fb["impressions"].sum()) if len(b) else None
        q = f.groupby("query", sort=True)[["clicks", "impressions", "pos_w"]].sum().sort_values(["clicks", "impressions"], ascending=False).head(8)
        rows.append({"key": key, "label": label, "rule": rule, "clicks": c, "impressions": i, "ctr": safe_div(c, i), "position": safe_div(float(f["pos_w"].sum()), i),
                     "click_share": safe_div(c, tc), "impression_share": safe_div(i, ti), "queries": int(f["query"].nunique()),
                     "clicks_before": bc, "impressions_before": bi, "clicks_change": delta(c, bc if bc else None)["change"], "impressions_change": delta(i, bi if bi else None)["change"],
                     "click_share_before": safe_div(bc, btc) if btc else None,
                     "top": [{"query": name, "clicks": float(r["clicks"]), "impressions": float(r["impressions"]), "position": safe_div(float(r["pos_w"]), float(r["impressions"]))} for name, r in q.iterrows()]})
    out.update({"available": True, "intents": rows, "total_clicks": tc, "total_impressions": ti, "before_clicks": btc, "queries": int(n["query"].nunique())})
    return out


def intent(inp):
    cells = read_csv(inp.get("cells"))
    cells = numeric(text(cells, ["side", "landing_page", "channel", "city"]), ["sessions", "engaged_sessions", "key_events", "users", "new_users", "engagement_seconds"])
    ev = read_csv(inp.get("events"))
    ev = numeric(text(ev, ["side", "channel", "event_name", "page_path", "is_key_event"]), ["count"])
    gsc = read_csv(inp.get("gsc"))
    gsc = numeric(text(gsc, ["side", "query"]), ["clicks", "impressions", "pos_w"])
    gnow, gbefore = _split(read_csv(inp.get("geo")))
    site = (inp.get("site") or {}).get("now") or {}
    gaps = []
    tiers = _tiers(cells)
    if not tiers["available"]:
        gaps.append("No GA4 sessions are stored for this period, so intent tiers cannot be derived.")
    elif not tiers["signals_used"]:
        gaps.append("GA4 carries no engagement time or new-user counts for this period, so engaged sessions without a key event could not be split into Browsing and Evaluating; they are all shown as Browsing.")
    actions = _actions(ev)
    if not actions:
        gaps.append("No key events or high-intent events (form, call, WhatsApp, dealer, test ride, cart, checkout, download) are recorded in GA4 for this period. Mark the actions that matter as key events in GA4.")
    search = _search(gsc, inp.get("brand_terms") or [])
    if not search["available"]:
        gaps.append("No Search Console queries are stored for this period, so search intent cannot be shown. Connect Search Console and refresh the data.")
    elif not (inp.get("brand_terms") or []):
        gaps.append("The brief lists no brand terms, so no query can be counted as a brand search. Add the brand's names to the brief.")
    geo = {}
    for d in ("city", "region", "country"):
        geo[d] = dim_table(gnow[gnow["dim"] == d], gbefore[gbefore["dim"] == d], site, d, limit=25)
    if not any(geo[d]["available"] for d in geo):
        gaps.append("No geography breakdown is stored for these months, so intent by geography cannot be shown.")
    log("intent: tiers on %d cells, %d actions, %d search intents" % (tiers["units"], len(actions), len(search["intents"])))
    return {"tiers": tiers, "actions": actions, "search": search, "geo": geo, "min_sessions": MIN_SESSIONS, "gaps": gaps,
            "method": ("High-intent actions are GA4 key events plus events whose name matches a form, call, WhatsApp, dealer, test-ride, cart, checkout or download pattern; counts are events. "
                       "Search intent classifies every Search Console query by rules applied in order — brand terms first, then navigational, local, transactional, commercial, and informational for everything else — "
                       "so each query has exactly one intent and the clicks add up to the stored query rows (Google hides rare queries, so this is below the site's total clicks). "
                       "Intent by geography is each place's key-event rate ÷ the site's × 100, quoted from %d sessions with its interval." % MIN_SESSIONS)}


# ───────────── demo rows ─────────────
_AGE = [("18-24", .17, .62, .45), ("25-34", .34, 1.05, 1.10), ("35-44", .26, 1.12, 1.25), ("45-54", .14, 1.08, 1.00), ("55-64", .06, 1.00, .80), ("65+", .03, .90, .60)]
_AGE_TILT = {"Paid Social": [1.75, 1.05, .8, .6, .5, .4], "Paid Video": [1.5, 1.05, .9, .7, .6, .5], "Organic Social": [1.6, 1.1, .8, .6, .5, .4], "Organic Search": [.8, 1.0, 1.1, 1.15, 1.1, 1.0],
             "Direct": [.7, 1.0, 1.12, 1.2, 1.2, 1.1], "Paid Search": [.75, 1.02, 1.12, 1.15, 1.05, .9]}
_GENDER = [("male", .68, 1.0, 1.05), ("female", .32, 1.02, .90)]
_INTEREST = [("Autos & Vehicles/Motor Vehicles/Motorcycles", .21, 1.18, 1.50), ("Technology/Technophiles", .19, 1.10, 1.15), ("Media & Entertainment/Movie Lovers", .18, .78, .50),
             ("News & Politics/Avid News Readers", .16, .95, .80), ("Sports & Fitness/Sports Fans", .15, .90, .70), ("Shoppers/Value Shoppers", .14, 1.02, 1.20),
             ("Travel/Travel Buffs", .13, .98, .90), ("Lifestyles & Hobbies/Green Living Enthusiasts", .12, 1.20, 1.35), ("Food & Dining/Foodies", .10, .85, .60), ("Banking & Finance/Avid Investors", .08, 1.10, 1.30)]
_COUNTRY = [("India", .962, 1.0, 1.02), ("United States", .014, .7, .2), ("United Arab Emirates", .009, .9, .5), ("United Kingdom", .006, .7, .2), ("Singapore", .004, .8, .3)]
_REGION = [("Karnataka", .33, 1.0, 1.0), ("Tamil Nadu", .20, .98, .90), ("Telangana", .18, .96, .85), ("Maharashtra", .16, 1.02, 1.12), ("Kerala", .09, 1.08, 1.58), ("Delhi", .02, .85, .40)]
_CITY_REST = [("Bengaluru", .34), ("Chennai", .21), ("Hyderabad", .19), ("Pune", .16), ("Kochi", .10)]
_CITY_MULT = {"Bengaluru": (1.0, 1.0), "Chennai": (.98, .90), "Hyderabad": (.96, .85), "Pune": (1.02, 1.12), "Kochi": (1.08, 1.60)}
_LANGUAGE = [("en-in", .58, 1.0, 1.0), ("en-us", .20, .98, .95), ("en-gb", .07, 1.0, 1.0), ("hi-in", .06, .95, .9), ("ta-in", .03, 1.0, 1.0), ("te-in", .02, 1.0, .95), ("ml-in", .02, 1.05, 1.3), ("kn-in", .02, 1.0, 1.0)]
_OS = [("Android", .66, .97, .92), ("iOS", .14, 1.06, 1.30), ("Windows", .15, 1.06, 1.08), ("Macintosh", .04, 1.08, 1.15), ("Linux", .01, 1.0, .8)]
_BROWSER = [("Chrome", .74, 1.0, 1.0), ("Safari", .13, 1.05, 1.25), ("Samsung Internet", .06, .95, .85), ("Edge", .04, 1.03, 1.0), ("Firefox", .02, 1.0, .9), ("Opera", .01, .9, .7)]
_AD_AGE = {"meta": [.34, .34, .17, .09, .04, .02], "google_ads": [.22, .33, .23, .13, .06, .03]}
_AD_AGE_FX = [(1.15, .55), (1.0, 1.05), (.95, 1.25), (.9, 1.1), (.85, .9), (.8, .7)]     # (click factor, conversion factor) per age band
_AD_GENDER = [("male", .64, 1.0, 1.05), ("female", .34, 1.02, .92), ("unknown", .02, .8, .5)]
_AD_DEVICE = {"meta": [("mobile", .93), ("desktop", .05), ("tablet", .02)], "google_ads": [("mobile", .78), ("desktop", .20), ("tablet", .02)]}
_STATE = {"Bengaluru": "Karnataka", "Chennai": "Tamil Nadu", "Hyderabad": "Telangana", "Pune": "Maharashtra", "Kochi": "Kerala"}


def _alloc(T, items, cov, overlap=False):
    """Split a month's totals T over values. items: (val, share, engaged multiplier, key-event multiplier).
    Every metric is floored, so a dimension's sum never exceeds cov × the month total (and so never the total)."""
    import math
    if not overlap:
        tot = sum(i[1] for i in items)
        items = [(v, s / tot, em, km) for v, s, em, km in items]
    se = sum(s * em for _v, s, em, _k in items) if not overlap else 1.0
    sk = sum(s * km for _v, s, _e, km in items) if not overlap else 1.0
    sv = sum(s * (1 + em) for _v, s, em, _k in items) if not overlap else 2.0
    c = 1.0 if overlap else cov
    rows = []
    for val, sh, em, km in items:
        s = math.floor(T["sessions"] * c * sh)
        if s <= 0:
            continue
        e = min(s, math.floor(T["engaged_sessions"] * c * sh * em / se))
        users = math.floor(T["users"] * c * sh)
        rows.append({"val": val, "sessions": float(s), "users": float(users), "new_users": float(min(users, math.floor(T["new_users"] * c * sh))), "engaged_sessions": float(e),
                     "engagement_seconds": round(T["engagement_seconds"] * c * sh * em / se * 0.999, 1), "views": float(math.floor(T["views"] * c * sh * (1 + em) / sv)),
                     "key_events": float(min(math.floor(T["key_events"] * c * sh * km / sk), s)), "revenue": 0.0})
    return rows


def demo(inp):
    """ga4_demo + ad_demo rows for the demo brand from the month totals the server read back from ga4_rows / ad_rows."""
    import math
    from bmm import demoworld as W
    ga = read_csv(inp.get("ga4"))
    ads = read_csv(inp.get("ads"))
    ga = numeric(text(ga, ["month", "channel", "device", "city"]), _M)
    ads = numeric(text(ads, ["month", "platform", "account_id", "campaign"]), ["spend", "impressions", "clicks", "leads", "conversions", "revenue"])
    out_ga, out_ad = [], []

    def emit(month, dim, channel, rows):
        for r in rows:
            out_ga.append(dict(r, month=month, dim=dim, channel=channel))

    for month, gm in ga.groupby("month", sort=True):
        scopes = [("", gm)] + [(ch, g) for ch, g in gm.groupby("channel", sort=True)]
        for channel, g in scopes:
            T = dict((m, float(g[m].sum())) for m in _M)
            if T["sessions"] <= 0:
                continue
            tilt = _AGE_TILT.get(channel) if channel else None
            age = [(v, s * (tilt[i] if tilt else 1.0), em, km) for i, (v, s, em, km) in enumerate(_AGE)]
            emit(month, "age", channel, _alloc(T, age, 0.62))
            emit(month, "gender", channel, _alloc(T, _GENDER, 0.64))
            # new / returning from the month's own new-user share
            new_share = min(0.95, max(0.05, (T["new_users"] / T["users"]) if T["users"] > 0 else 0.5))
            emit(month, "new_returning", channel, _alloc(T, [("new", new_share, .86, .62), ("returning", 1 - new_share, 1.22, 1.75)], 0.98))
            # device: the month's own split from ga4_rows, with a small tablet share taken out of mobile
            dev = g.groupby("device")[_M].sum()
            drows = []
            for d_, row in dev.iterrows():
                vals = dict((m, float(row[m])) for m in _M)
                if d_ == "mobile":
                    tab = dict((m, float(math.floor(vals[m] * 0.015))) for m in _M)
                    tab["engaged_sessions"] = min(tab["engaged_sessions"], tab["sessions"])
                    for m in _M:
                        vals[m] -= tab[m]
                    if tab["sessions"] > 0:
                        drows.append(dict(tab, val="tablet", revenue=0.0))
                if vals["sessions"] > 0:
                    drows.append(dict(vals, val=d_ or "(not set)", revenue=0.0))
            emit(month, "device", channel, drows)
            if channel:
                continue
            emit(month, "interest", "", _alloc(T, _INTEREST, 1.0, overlap=True))
            emit(month, "country", "", _alloc(T, _COUNTRY, 0.995))
            emit(month, "region", "", _alloc(T, _REGION, 0.97))
            emit(month, "language", "", _alloc(T, _LANGUAGE, 0.99))
            emit(month, "os", "", _alloc(T, _OS, 0.99))
            emit(month, "browser", "", _alloc(T, _BROWSER, 0.99))
            # city: what ga4_rows already attributes to a city, plus most of the sessions it leaves as (not set)
            by_city = g.groupby("city")["sessions"].sum()
            unset = float(by_city.get("(not set)", 0.0)) + float(by_city.get("", 0.0))
            sess = dict((c, float(by_city.get(c, 0.0)) + math.floor(unset * 0.85 * sh)) for c, sh in _CITY_REST)
            st = sum(sess.values())
            if st > 0:
                items = [(c, sess[c] / st, _CITY_MULT[c][0], _CITY_MULT[c][1]) for c, _sh in _CITY_REST if sess[c] > 0]
                rows = _alloc(T, items, st / T["sessions"])
                emit(month, "city", "", rows)

    for (month, platform, account, campaign), g in ads.groupby(["month", "platform", "account_id", "campaign"], sort=True):
        T = dict((m, float(g[m].sum())) for m in ("spend", "impressions", "clicks", "leads", "conversions", "revenue"))
        if T["impressions"] <= 0:
            continue
        c = None
        try:
            c = W.campaign(campaign)
        except Exception:
            c = None
        key = (c or {}).get("key") or campaign
        base = list(_AD_AGE.get(platform, _AD_AGE["meta"]))
        if "student" in campaign.lower():
            base = [.62, .27, .07, .02, .01, .01]
        elif (c or {}).get("funnel") == "retargeting":
            base = [.16, .34, .27, .14, .06, .03]
        base = [b * (0.92 + 0.16 * W.rnd("ad_age", key, i)) for i, b in enumerate(base)]

        def split(dim, items):
            tot = sum(i[1] for i in items)
            sc = sum(i[1] * i[2] for i in items)
            sv = sum(i[1] * i[3] for i in items)
            for val, sh, cf, vf in items:
                imp = math.floor(T["impressions"] * sh / tot)
                if imp <= 0:
                    continue
                out_ad.append({"platform": platform, "account_id": account, "campaign": campaign, "month": month, "dim": dim, "val": val,
                               "spend": round(T["spend"] * sh / tot * 0.9999, 2), "impressions": float(imp), "clicks": float(min(imp, math.floor(T["clicks"] * sh * cf / sc))),
                               "conversions": float(math.floor(T["conversions"] * sh * vf / sv)), "leads": float(math.floor(T["leads"] * sh * vf / sv)), "revenue": round(T["revenue"] * sh * vf / sv * 0.9999, 2)})
        split("age", [(AGE_ORDER[i], base[i], _AD_AGE_FX[i][0], _AD_AGE_FX[i][1]) for i in range(6)])
        split("gender", _AD_GENDER)
        split("device", [(d, s, 1.0, 1.0) for d, s in _AD_DEVICE.get(platform, _AD_DEVICE["meta"])])
        cities = (c or {}).get("geo") or W.CITIES
        cw = [1.0 + 0.9 * W.rnd("city", key, ci) for ci in cities]
        states = {}
        for ci, w_ in zip(cities, cw):
            states[_STATE.get(ci, ci)] = states.get(_STATE.get(ci, ci), 0.0) + w_
        split("region", [(s, w_, 1.0, 1.0) for s, w_ in sorted(states.items())])
    log("demo audience breakdowns: %d GA4 rows, %d ad rows" % (len(out_ga), len(out_ad)))
    return {"ga4_demo": out_ga, "ad_demo": out_ad,
            "story": ["Ads over-reach 18–24: the largest share of impressions, a small share of engaged visits.", "Kochi (Kerala) over-indexes on key events.",
                      "Age and gender cover about 62–64% of sessions (GA4 thresholding) — an honest gap."]}


COMMANDS = {"whois_demographics": demographics, "whois_interests": interests, "whois_intent": intent, "whois_demo": demo}
