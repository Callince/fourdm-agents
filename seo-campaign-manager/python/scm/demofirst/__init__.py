"""Demo first-party history: 16 months of Search Console and GA4 rows for the demo brand.

Everything derives from scm.demoworld (same keywords, same pages, same positions on the same day as
every other slice's demo data) and is deterministic for a given `today`. Synthetic — only ever loaded
for a campaign with is_demo = true.

Shape (identical to what a real pull stores, see src/server/connect/pull.ts):
  every row is a DAY  (so monthly, 30-day and 60-day sums are exact)
  the last ~120 days -> full detail: Search Console web with country + device; GA4 with city
  older than that    -> the same days without country / device (Search Console) or city (GA4)
  GA4, last 7 days   -> hourly grain (hour 0-23)

Model, in one place:
  searches/day  = monthly volume / 30.4 x seasonality(month) x weekday x slow category growth x noise
  impressions   = searches x device share x chance the result is seen at that position
  clicks        = searches x device share x demoworld.ctr(position) x query modifier
                  (brand terms click more; AI-overview and local-pack queries click less)
  page totals   = query-level sums + the share Google withholds for privacy (7-15% by page)
  GA4 organic   = page-level clicks x 0.93, spread over devices and cities
  key event     = test_ride_enquiry, fired on the test-ride page (and dealer pages); a landing page's
                  conversion rate is what the page-to-page transition table below implies.
"""
import datetime, json, math, os

from scm import demoworld as dw
from scm.util import log

H = dw.h
SITE = "sc-domain:" + dw.DOMAIN
ORIGIN = "https://" + dw.DOMAIN
FULL_DAYS = 486
DAILY_DAYS = 120
HOURLY_DAYS = 7
PATH_DAYS = 90
CHUNK = 4000

DEVICES = [("mobile", 0.74, 0.1), ("desktop", 0.22, -0.4), ("tablet", 0.04, 0.2)]  # (name, share of searches, position offset)
CITY_W = [("Bengaluru", 0.24), ("Chennai", 0.13), ("Hyderabad", 0.14), ("Pune", 0.12), ("Kochi", 0.06), ("Mumbai", 0.09), ("Delhi", 0.08), ("", 0.14)]
DOW = [1.0, 1.02, 1.01, 1.0, 0.98, 0.9, 0.86]  # Mon..Sun
HOUR_W = [1, 1, 1, 1, 1, 2, 3, 5, 7, 8, 9, 10, 10, 9, 8, 8, 8, 9, 10, 11, 12, 11, 7, 3]

VARIANTS = [" 2026", " in india", " online", " near me", " review", " list", " details"]
CANNIBAL = {  # query -> (second page that also ranks, how many positions lower, its share of the impressions)
    "electric scooter subsidy": ("/blog/old-fame-subsidy-explained", 6, 0.3),
    "electric scooter charging": ("/blog/home-charging-setup", 5, 0.25),
    "electric scooter price": ("/s1", 8, 0.2),
}
EXTRA_QUERY_PAGES = {  # informational queries the blog and FAQ pages earn (not in the tracked universe)
    "/blog/electric-scooter-buying-guide": [("how to choose an electric scooter", 5400, 14), ("electric scooter buying guide", 3600, 9)],
    "/blog/home-charging-setup": [("electric scooter home charging setup", 2400, 8), ("can i charge electric scooter at home", 2900, 11)],
    "/faq": [("electric scooter faq", 1300, 12), ("do electric scooters need registration", 4400, 17)],
    "/s1": [("voltra s1", 2900, 2), ("voltra s1 price", 1900, 2)],
}

# page -> [(next page, probability)]; what is left is the exit.
T = {
    "/": [("/s2", 0.34), ("/electric-scooters", 0.12), ("/dealers", 0.10), ("/s2/test-ride", 0.08)],
    "/electric-scooters": [("/s2", 0.30), ("/s1", 0.08), ("/compare", 0.07), ("/s2/price", 0.06)],
    "/s2": [("/s2/price", 0.30), ("/s2/test-ride", 0.20), ("/dealers", 0.06), ("/technology/battery-range", 0.05)],
    "/s1": [("/s2", 0.18), ("/s2/price", 0.12), ("/s2/test-ride", 0.08)],
    "/s2/price": [("/s2/test-ride", 0.26), ("/s2", 0.12), ("/dealers", 0.07)],
    "/s2/test-ride": [("/dealers", 0.10), ("/s2", 0.05)],
    "/compare": [("/s2", 0.34), ("/s2/price", 0.08), ("/s2/test-ride", 0.06)],
    "/dealers": [("/dealers/bengaluru", 0.16), ("/dealers/chennai", 0.08), ("/dealers/hyderabad", 0.08), ("/dealers/pune", 0.07), ("/dealers/kochi", 0.04), ("/s2/test-ride", 0.12)],
    "/charging": [("/technology/battery-range", 0.10), ("/charging/bengaluru", 0.09), ("/s2", 0.06)],
    "/technology/battery-range": [("/faq", 0.16), ("/s2", 0.07)],            # read at length, then mostly a dead end
    "/faq": [("/owners/service", 0.06)],
    "/guides/ev-subsidy": [("/blog/old-fame-subsidy-explained", 0.06)],       # outdated guide: a dead end
    "/blog/old-fame-subsidy-explained": [("/guides/ev-subsidy", 0.05)],
    "/blog/electric-scooter-buying-guide": [("/electric-scooters", 0.22), ("/compare", 0.10), ("/s2", 0.08)],
    "/blog/home-charging-setup": [("/charging", 0.14)],
    "/owners/service": [("/faq", 0.08), ("/dealers", 0.05)],
    "/about": [("/", 0.10)],
    "/contact": [("/dealers", 0.12)],
}
for _c in dw.CITIES:
    _s = dw.slug(_c)
    T["/dealers/" + _s] = [("/s2/test-ride", 0.22), ("/s2", 0.08)]
    T["/s2/price/" + _s] = [("/s2/test-ride", 0.18), ("/dealers/" + _s, 0.14), ("/s2", 0.10)]
    T["/charging/" + _s] = [("/dealers/" + _s, 0.12), ("/charging", 0.08)]

KEY_EVENT = "test_ride_enquiry"


def own_conv(page):
    """Chance that a session viewing `page` fires the test-ride enquiry on that page."""
    if page == "/s2/test-ride":
        return 0.03
    if page.startswith("/dealers"):
        return 0.005
    return 0.0


def conv_after(page, depth=3):
    """Chance that a session now on `page` converts here or within `depth` further steps."""
    c = own_conv(page)
    if depth <= 0:
        return c
    return c + (1 - c) * sum(p * conv_after(q, depth - 1) for q, p in T.get(page, []))


def profile(page):
    """(engagement rate, average engaged seconds per session, seconds per page view) by page."""
    table = [("/s2/test-ride", (0.78, 96, 58)), ("/s2/price/", (0.66, 64, 40)), ("/s2/price", (0.70, 82, 44)), ("/dealers", (0.74, 70, 42)), ("/electric-scooters", (0.63, 88, 46)),
             ("/compare", (0.68, 150, 96)), ("/technology/battery-range", (0.66, 170, 128)), ("/charging", (0.61, 95, 62)), ("/guides/ev-subsidy", (0.38, 41, 36)),
             ("/blog/", (0.52, 120, 98)), ("/owners/service", (0.58, 75, 52)), ("/faq", (0.58, 75, 52)), ("/s2", (0.72, 110, 50)), ("/s1", (0.70, 100, 50))]
    if page == "/":
        return (0.64, 60, 24)
    for prefix, v in table:
        if page.startswith(prefix):
            return v
    return (0.5, 50, 34)


def sround(x, *key):
    """Deterministic rounding: floor(x), plus 1 with probability frac(x). (Expectations under 0.01 are 0 — not worth a hash.)"""
    if x < 0.01:
        return 0
    f = math.floor(x)
    return int(f + (1 if H("r", *key) < (x - f) else 0))


def split_int(total, caps):
    """Share an integer `total` over parts in proportion to `caps`, never giving a part more than its cap
    (a part of the day cannot have more key events than sessions). What cannot be placed is dropped only
    when total exceeds sum(caps), which the callers never do."""
    whole = float(sum(caps)) or 1.0
    out = [min(c, int(math.floor(total * c / whole))) for c in caps]
    left = total - sum(out)
    for i, c in enumerate(caps):
        if left <= 0:
            break
        add = min(left, c - out[i])
        out[i] += add
        left -= add
    return out


def seen(pos):
    """Chance the result is on a page the searcher actually looked at."""
    if pos <= 3:
        return 1.0
    if pos <= 10:
        return 0.95 - (pos - 3) * 0.03
    if pos <= 20:
        return 0.30
    if pos <= 30:
        return 0.10
    return 0.03


def monday(d):
    return d - datetime.timedelta(days=d.weekday())


def universe():
    """Every query the demo site gets impressions for: the demoworld universe plus variants, cannibalising second
    pages and a few blog / FAQ queries. -> [{query, kw (demoworld dict or None), page, volume, offset, share, brand, kind}]"""
    out = []
    for kw in dw.keywords():
        page = kw["page"] or "/electric-scooters"
        brand = kw["kw_type"] == "brand"
        out.append({"query": kw["keyword"], "kw": kw, "page": page, "volume": kw["volume"], "offset": 0.0, "share": 1.0, "brand": brand, "ktype": kw["kw_type"]})
        if kw["keyword"] in CANNIBAL:
            p2, off, share = CANNIBAL[kw["keyword"]]
            out.append({"query": kw["keyword"], "kw": kw, "page": p2, "volume": kw["volume"], "offset": float(off), "share": share, "brand": brand, "ktype": kw["kw_type"]})
        if brand or kw["kw_type"] == "programmatic":
            continue
        for i in range(2):
            suffix = VARIANTS[int(H("v", kw["keyword"], i) * len(VARIANTS))]
            q = kw["keyword"] + suffix
            if suffix.strip() in kw["keyword"] or any(o["query"] == q for o in out):
                continue
            out.append({"query": q, "kw": kw, "page": page, "volume": kw["volume"] * (0.04 + 0.08 * H("vs", q)), "offset": 2 + 7 * H("vo", q), "share": 1.0, "brand": False, "ktype": kw["kw_type"]})
    for page, qs in EXTRA_QUERY_PAGES.items():
        for q, vol, pos in qs:
            out.append({"query": q, "kw": None, "page": page, "volume": vol, "offset": float(pos), "share": 1.0, "brand": q.startswith("voltra"), "ktype": "brand" if q.startswith("voltra") else "long_tail"})
    return out


def ctr_mod(u):
    if u["brand"]:
        return 1.6
    if u["ktype"] == "ai":
        return 0.55          # an AI overview answers the question on the results page
    if u["ktype"] == "location":
        return 0.8           # the local pack takes clicks
    if u["page"] == "/s2/price":
        return 0.7           # a weak title and description: low click-through for its position
    return 1.0


class Writer(object):
    """Rows -> a .jsonl file where every line is a JSON array of up to CHUNK rows (loaded as one insert each)."""

    def __init__(self, out_dir, name):
        self.path = os.path.join(out_dir, name + ".jsonl")
        self.f = open(self.path, "w")
        self.buf = []
        self.n = 0

    def add(self, row):
        self.buf.append(row)
        self.n += 1
        if len(self.buf) >= CHUNK:
            self.flush()

    def flush(self):
        if self.buf:
            self.f.write(json.dumps(self.buf, separators=(",", ":")) + "\n")
            self.buf = []

    def close(self):
        self.flush()
        self.f.close()
        return self.n


def generate(inp):
    out_dir = inp["out_dir"]
    os.makedirs(out_dir, exist_ok=True)
    today = datetime.date.fromisoformat(inp["today"]) if inp.get("today") else datetime.datetime.utcnow().date()
    full_days = int(inp.get("days") or FULL_DAYS)
    boundary = today - datetime.timedelta(days=DAILY_DAYS)              # first day stored with full detail
    start = monday(today - datetime.timedelta(days=full_days))
    gsc_end, ga4_end = today - datetime.timedelta(days=2), today - datetime.timedelta(days=1)
    uni = universe()
    log("demo first-party: %d queries, %s -> %s (full detail from %s)" % (len(uni), start, ga4_end, boundary))

    W = dict((n, Writer(out_dir, n)) for n in ("gsc_rows", "gsc_page_totals", "ga4_rows", "ga4_pages", "ga4_events", "ga4_paths"))
    wk_gsc, wk_tot, wk_ga4, wk_pages, wk_events = {}, {}, {}, {}, {}
    organic_90 = {}                                   # landing page -> organic sessions in the path period
    path_from = today - datetime.timedelta(days=PATH_DAYS)
    totals = {"clicks": 0, "impressions": 0, "sessions": 0, "organic_sessions": 0, "key_events": 0, "ai_sessions": 0}

    def acc(store, key, add, pos_w=None):
        a = store.get(key)
        if a is None:
            a = store[key] = [0.0] * (len(add) + (1 if pos_w is not None else 0))
        for i, v in enumerate(add):
            a[i] += v
        if pos_w is not None:
            a[-1] += pos_w

    d = start
    while d <= ga4_end:
        ago = (today - d).days
        daily = d >= boundary
        iso = d.isoformat()
        wk = iso                                                # history rows keep their own day; only the detail is reduced
        t = 1.0 - min(ago, FULL_DAYS) / float(FULL_DAYS)        # 0 (16 months ago) -> 1 (today)
        demand = dw.seasonality(d.month) * DOW[d.weekday()] * (1.0 + 0.15 * t)
        page_q = {}                                             # page -> [clicks, impressions, pos x impressions] at query level (web)

        # ── Search Console ──
        if d <= gsc_end:
            for u in uni:
                kw = u["kw"]
                if kw is not None:
                    base = dw.position(dw.DOMAIN, kw, ago)
                    if base is None:
                        continue
                    pos = base + u["offset"] + (H("pf", u["query"], ago) - 0.5) * 0.6
                else:
                    pos = u["offset"] + (H("pf", u["query"], ago // 7) - 0.5) * 3.0
                searches = u["volume"] / 30.4 * demand * (0.85 + 0.3 * H("n", u["query"], ago)) * u["share"]
                url = ORIGIN + u["page"]
                countries = [("ind", 0.97), ("are", 0.02), ("usa", 0.01)] if u["brand"] else [("ind", 1.0)]
                for dev, dshare, doff in DEVICES:
                    p = max(1.0, pos + doff)
                    for country, cshare in countries:
                        imp = sround(searches * dshare * cshare * seen(p), "i", u["query"], u["page"], dev, country, ago)
                        if imp <= 0:
                            continue
                        clk = min(imp, sround(searches * dshare * cshare * dw.ctr(int(round(p))) * ctr_mod(u), "c", u["query"], u["page"], dev, country, ago))
                        totals["clicks"] += clk
                        totals["impressions"] += imp
                        acc(page_q, u["page"], (clk, imp), p * imp)
                        if daily:
                            W["gsc_rows"].add({"site": SITE, "date": iso, "query": u["query"], "page": url, "country": country, "device": dev, "search_type": "web", "clicks": clk, "impressions": imp, "position": round(p, 2)})
                        else:
                            acc(wk_gsc, (wk, u["query"], url, "web"), (clk, imp), p * imp)
                # Image and video search for a few queries (their own, smaller surfaces).
                for surface, pick, share, cr in (("image", 0.22, 0.08, 0.015), ("video", 0.16, 0.05, 0.03)):
                    if u["offset"] == 0.0 and H(surface, u["query"]) < pick and (u["brand"] or u["ktype"] in ("category", "secondary")):
                        sp = 4 + 14 * H(surface + "p", u["query"])
                        imp = sround(searches * share * seen(sp), surface, "i", u["query"], ago)
                        if imp > 0:
                            clk = min(imp, sround(imp * cr * (2.0 if u["brand"] else 1.0), surface, "c", u["query"], ago))
                            if daily:
                                W["gsc_rows"].add({"site": SITE, "date": iso, "query": u["query"], "page": url, "country": "", "device": "", "search_type": surface, "clicks": clk, "impressions": imp, "position": round(sp, 2)})
                            else:
                                acc(wk_gsc, (wk, u["query"], url, surface), (clk, imp), sp * imp)
            # Discover: no queries, page-level, arrives in bursts for guides and blog posts.
            for page in ("/blog/electric-scooter-buying-guide", "/guides/ev-subsidy", "/blog/home-charging-setup", "/technology/battery-range"):
                burst = 6.0 if H("db", page, ago // 5) < 0.12 else 1.0
                imp = sround(120 * burst * demand * (0.4 + H("di", page, ago)), "di", page, ago)
                if imp > 0:
                    clk = sround(imp * 0.045, "dc", page, ago)
                    if daily:
                        W["gsc_rows"].add({"site": SITE, "date": iso, "query": "", "page": ORIGIN + page, "country": "", "device": "", "search_type": "discover", "clicks": clk, "impressions": imp, "position": 0})
                    else:
                        acc(wk_gsc, (wk, "", ORIGIN + page, "discover"), (clk, imp), 0.0)
            # Page totals: what Search Console reports per page, including the queries it withholds.
            for page, (clk, imp, pw) in page_q.items():
                anon = 0.07 + 0.08 * H("anon", page)
                tc, ti = clk + sround(clk * anon, "ac", page, ago), imp + sround(imp * anon * 1.3, "ai", page, ago)
                pos = pw / imp if imp else 0.0
                if daily:
                    W["gsc_page_totals"].add({"site": SITE, "date": iso, "page": ORIGIN + page, "search_type": "web", "clicks": tc, "impressions": ti, "position": round(pos, 2)})
                else:
                    acc(wk_tot, (wk, ORIGIN + page), (tc, ti), pos * ti)
                page_q[page] = [tc, ti, pw]
        else:
            # The newest two days are not in Search Console yet; GA4 still has them. Carry organic demand over from the model.
            for u in uni:
                kw = u["kw"]
                base = dw.position(dw.DOMAIN, kw, ago) if kw is not None else u["offset"]
                if base is None:
                    continue
                p = base + (u["offset"] if kw is not None else 0.0)
                clk = u["volume"] / 30.4 * demand * u["share"] * dw.ctr(int(round(max(1.0, p)))) * ctr_mod(u) * 1.1
                acc(page_q, u["page"], (clk, 0.0), 0.0)

        # ── GA4 ──
        hourly = ago <= HOURLY_DAYS
        day_rows = []                                           # (channel, source_medium, campaign, landing, device, city, sessions)

        for page, v in page_q.items():
            org = v[0] * 0.93                                   # clicks that become a measured session
            cities = CITY_W
            for c in dw.CITIES:                                 # a city page draws mostly from its own city
                if page.endswith("/" + dw.slug(c)):
                    cities = [(c, 0.72)] + [(n, w * 0.28 / (1 - dict(CITY_W)[c])) for n, w in CITY_W if n != c]
            for dev, dshare, _o in DEVICES:
                if daily:
                    for city, cw in cities:
                        s = sround(org * dshare * cw, "gs", page, dev, city, ago)
                        if s > 0:
                            day_rows.append(("Organic Search", "google / organic", "(organic)", page, dev, city, s))
                else:
                    s = sround(org * dshare, "gs", page, dev, ago)
                    if s > 0:
                        day_rows.append(("Organic Search", "google / organic", "(organic)", page, dev, "", s))
            b = sround(org * 0.04, "bing", page, ago)
            if b > 0:
                day_rows.append(("Organic Search", "bing / organic", "(organic)", page, "desktop", "", b))

        other = [  # (channel, source / medium, campaign, sessions a day today, growth with t, [(landing, share)])
            ("Direct", "(direct) / (none)", "(direct)", 380, 0.2, [("/", 0.6), ("/s2", 0.25), ("/dealers", 0.15)]),
            ("Paid Search", "google / cpc", "S2_Search_Generic", 340, 0.1, [("/s2", 0.5), ("/s2/test-ride", 0.3), ("/s2/price", 0.2)]),
            ("Paid Search", "google / cpc", "Brand_Search", 180, 0.1, [("/", 0.5), ("/s2", 0.5)]),
            ("Organic Social", "instagram / social", "(not set)", 95, 0.3, [("/s2", 0.6), ("/", 0.4)]),
            ("Organic Social", "facebook / social", "(not set)", 45, 0.0, [("/", 0.7), ("/dealers", 0.3)]),
            ("Referral", "bikedekho.com / referral", "(referral)", 60, 0.1, [("/s2", 0.7), ("/compare", 0.3)]),
            ("Email", "newsletter / email", "monthly_update", 40, 0.0, [("/s2", 0.5), ("/owners/service", 0.5)]),
        ]
        ai = [("chatgpt.com / referral", 46), ("perplexity.ai / referral", 18), ("gemini.google.com / referral", 14), ("copilot.microsoft.com / referral", 7), ("claude.ai / referral", 5)]
        ai_pages = [("/technology/battery-range", 0.3), ("/compare", 0.25), ("/guides/ev-subsidy", 0.2), ("/charging", 0.15), ("/s2", 0.1)]
        for sm, n in ai:                                        # AI-engine referrals: small, and growing fast
            other.append(("Referral", sm, "(referral)", n * (0.06 + 0.94 * t * t) / (1 + 0.0), 0.0, ai_pages))
        for ch, sm, camp, n, grow, lands in other:
            base = n * demand * (1 - grow + grow * t) / (1.0 + 0.15 * t) * (1.6 if (ch == "Email" and d.weekday() == 1) else 1.0)
            for landing, share in lands:
                for dev, dshare, _o in DEVICES:
                    s = sround(base * share * dshare * (0.8 + 0.4 * H("on", sm, landing, ago)), "os", sm, camp, landing, dev, ago)
                    if s > 0:
                        day_rows.append((ch, sm, camp, landing, dev, "", s))

        pv = {}                                                 # (channel, page) -> [views, entrances, key events fired there]
        for ch, sm, camp, landing, dev, city, s in day_rows:
            er, secs, _pp = profile(landing)
            is_ai = "referral" in sm and sm.split(" ")[0] in ("chatgpt.com", "perplexity.ai", "gemini.google.com", "copilot.microsoft.com", "claude.ai")
            devm = 0.85 if dev == "mobile" else 1.35 if dev == "desktop" else 1.0
            chm = 1.2 if ch == "Paid Search" else 1.5 if is_ai else 0.6 if ch in ("Organic Social", "Email") else 1.0
            cvr = min(0.6, conv_after(landing) * devm * chm)
            ke = min(s, sround(s * cvr, "ke", ch, sm, camp, landing, dev, city, ago))
            eng = min(s, sround(s * min(0.95, er + (0.1 if is_ai else 0.0)), "en", ch, sm, landing, dev, city, ago))
            users = min(s, max(1, sround(s * 0.84, "us", ch, sm, landing, dev, city, ago)))
            # Page views: the landing page, then the transition table two steps deep.
            views = float(s)
            acc(pv, (ch, landing), (float(s), float(s), 0.0))
            for p1, pr1 in T.get(landing, []):
                acc(pv, (ch, p1), (s * pr1, 0.0, 0.0))
                views += s * pr1
                for p2, pr2 in T.get(p1, []):
                    acc(pv, (ch, p2), (s * pr1 * pr2, 0.0, 0.0))
                    views += s * pr1 * pr2
            # The enquiry fires on the test-ride page, or on the dealer page a visitor landed on.
            acc(pv, (ch, landing if own_conv(landing) > 0 else "/s2/test-ride"), (0.0, 0.0, float(ke)))
            row = {"property_id": "demo", "channel": ch, "source_medium": sm, "campaign": camp, "landing_page": landing, "device": dev, "city": city,
                   "sessions": s, "engaged_sessions": eng, "users": users, "new_users": min(users, sround(users * (0.72 if ch == "Organic Search" else 0.5), "nu", ch, sm, landing, dev, city, ago)),
                   "views": round(views, 1), "key_events": ke, "purchases": 0, "revenue": 0, "engagement_seconds": round(s * secs * (0.85 + 0.3 * H("es", landing, dev, ago)), 1)}
            totals["sessions"] += s
            totals["key_events"] += ke
            if ch == "Organic Search":
                totals["organic_sessions"] += s
                if d >= path_from:
                    organic_90[landing] = organic_90.get(landing, 0) + s
            if is_ai:
                totals["ai_sessions"] += s
            if hourly:
                # Up to three hours of the day, weighted to late morning and evening; integer counts are split exactly.
                k = min(3, s)
                hours, used = [], set()
                for i in range(k):
                    r, cum, pick = H("hr", ch, sm, landing, dev, city, ago, i) * sum(HOUR_W), 0.0, 23
                    for hh, w in enumerate(HOUR_W):
                        cum += w
                        if r <= cum:
                            pick = hh
                            break
                    while pick in used:
                        pick = (pick + 1) % 24
                    used.add(pick)
                    hours.append(pick)
                shares = [[1.0], [0.6, 0.4], [0.5, 0.3, 0.2]][k - 1]
                sess = [int(math.floor(s * sh)) for sh in shares]
                sess[-1] += s - sum(sess)
                parts = [dict(row, date=iso, hour=hh, sessions=n) for hh, n in zip(hours, sess)]
                for f in ("engaged_sessions", "users", "new_users", "key_events"):
                    for part, v in zip(parts, split_int(row[f], sess)):
                        part[f] = v
                for part in parts:
                    part["views"] = round(row["views"] * part["sessions"] / float(s), 1)
                    part["engagement_seconds"] = round(row["engagement_seconds"] * part["sessions"] / float(s), 1)
                    if part["sessions"] > 0:
                        W["ga4_rows"].add(part)
            elif daily:
                W["ga4_rows"].add(dict(row, date=iso, hour=None))
            else:
                key = (wk, ch, sm, camp, landing, dev)
                acc(wk_ga4, key, (s, eng, users, row["new_users"], row["views"], ke, row["engagement_seconds"]))

        ev = {}                                                 # (channel, event, page, is key) -> count
        for (ch, page), (views, entr, ke) in pv.items():
            v = sround(views, "pvw", ch, page, ago)
            if v <= 0 and ke <= 0:
                continue
            _er, _s, per_view = profile(page)
            rowp = (v, sround(v * 0.8, "pu", ch, page, ago), sround(max(entr, v * 0.92), "ps", ch, page, ago), int(entr), round(v * per_view, 1), int(ke))
            if daily:
                W["ga4_pages"].add({"date": iso, "channel": ch, "page_path": page, "views": rowp[0], "users": rowp[1], "sessions": rowp[2], "entrances": rowp[3], "engagement_seconds": rowp[4], "key_events": rowp[5]})
            else:
                acc(wk_pages, (wk, ch, page), rowp)
            acc(ev, (ch, "page_view", "", False), (v,))
            acc(ev, (ch, "session_start", "", False), (int(entr),))
            acc(ev, (ch, "scroll", "", False), (sround(v * 0.6, "sc", ch, page, ago),))
            if ke > 0:
                acc(ev, (ch, KEY_EVENT, page, True), (int(ke),))
            for name, pages, rate in (("brochure_download", ("/s2", "/s1"), 0.035), ("emi_calculator_use", ("/s2/price",), 0.12), ("dealer_locator_search", ("/dealers",), 0.30)):
                if page in pages:
                    n = sround(v * rate, name, ch, page, ago)
                    if n > 0:
                        acc(ev, (ch, name, page, False), (n,))
        for (ch, name, page, is_key), (n,) in ev.items():
            if n <= 0:
                continue
            if daily:
                W["ga4_events"].add({"date": iso, "channel": ch, "event_name": name, "page_path": page, "is_key_event": is_key, "count": int(n)})
            else:
                acc(wk_events, (wk, ch, name, page, is_key), (n,))
        d += datetime.timedelta(days=1)

    # ── history older than the detailed window (same days, fewer dimensions) ──
    for (wk, q, url, surface), (clk, imp, pw) in wk_gsc.items():
        W["gsc_rows"].add({"site": SITE, "date": wk, "query": q, "page": url, "country": "", "device": "", "search_type": surface, "clicks": int(clk), "impressions": int(imp), "position": round(pw / imp, 2) if imp else 0})
    for (wk, url), (clk, imp, pw) in wk_tot.items():
        W["gsc_page_totals"].add({"site": SITE, "date": wk, "page": url, "search_type": "web", "clicks": int(clk), "impressions": int(imp), "position": round(pw / imp, 2) if imp else 0})
    for (wk, ch, sm, camp, landing, dev), a in wk_ga4.items():
        W["ga4_rows"].add({"property_id": "demo", "date": wk, "hour": None, "channel": ch, "source_medium": sm, "campaign": camp, "landing_page": landing, "device": dev, "city": "",
                           "sessions": int(a[0]), "engaged_sessions": int(a[1]), "users": int(a[2]), "new_users": int(a[3]), "views": round(a[4], 1), "key_events": int(a[5]), "purchases": 0, "revenue": 0, "engagement_seconds": round(a[6], 1)})
    for (wk, ch, page), a in wk_pages.items():
        W["ga4_pages"].add({"date": wk, "channel": ch, "page_path": page, "views": int(a[0]), "users": int(a[1]), "sessions": int(a[2]), "entrances": int(a[3]), "engagement_seconds": round(a[4], 1), "key_events": int(a[5])})
    for (wk, ch, name, page, is_key), (n,) in wk_events.items():
        W["ga4_events"].add({"date": wk, "channel": ch, "event_name": name, "page_path": page, "is_key_event": is_key, "count": int(n)})

    # ── audience flow of organic sessions over the last 90 days (what the BigQuery export gives) ──
    pf, pt = path_from.isoformat(), ga4_end.isoformat()

    def edge(landing, step, a, b, sessions, conversions):
        if sessions >= 1:
            W["ga4_paths"].add({"from_date": pf, "to_date": pt, "channel": "Organic Search", "landing_page": landing, "step": step, "from_page": a, "to_page": b,
                                "sessions": int(round(sessions)), "conversions": int(round(min(sessions, conversions)))})

    def walk(landing, page, sessions, step):
        gone = 0.0
        for nxt, pr in T.get(page, []):
            s = sessions * (1 - own_conv(page) * 0.5) * pr       # most who enquire stop there
            gone += s
            edge(landing, step, page, nxt, s, s * conv_after(nxt, 3 - step) + s * 0.0)
            if step < 3:
                walk(landing, nxt, s, step + 1)
        left = sessions - gone
        edge(landing, step, page, "(exit)", left, sessions * own_conv(page) * (left / sessions if sessions else 0))

    for landing, s in sorted(organic_90.items(), key=lambda x: -x[1]):
        walk(landing, landing, float(s), 1)

    counts = dict((n, w.close()) for n, w in W.items())
    log("demo first-party: " + ", ".join("%s %d" % kv for kv in sorted(counts.items())))
    return {"files": dict((n, w.path) for n, w in W.items()), "counts": counts, "today": today.isoformat(), "from": start.isoformat(), "detail_from": boundary.isoformat(),
            "gsc_to": gsc_end.isoformat(), "ga4_to": ga4_end.isoformat(), "paths": {"from": pf, "to": pt}, "totals": totals, "key_event": KEY_EVENT, "queries": len(uni)}


COMMANDS = {"demofirst_generate": generate}
