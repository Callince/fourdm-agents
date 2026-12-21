"""Deterministic demo rows for the SEO measurement tables of the demo brand (Voltra Motors), from bmm.demoworld.

seowins_demo {start, end} → {keywords, ranks, authority, ai_probes, work_log, window}
  seo_keywords      ~120 keywords in clusters (the demo world's Search Console queries plus the long tail around them)
  seo_rank_history  one reading a week (Mondays) for twelve months, source 'demo': most climb, some fall, some are new
  seo_authority     one snapshot a month
  seo_ai_probes     3 runs × 4 engines × 12 buyer questions, plus Google's AI Overview where one is shown
  seo_work_log      15 shipped items with pages and dates
seo_site_daily is derived in SQL from the demo world's own Search Console rows (src/server/measure/seo/demo.ts), so the
site totals always sit at or above the sum of the query rows. Synthetic; every row carries source / origin 'demo'.
"""
import re
import datetime

DAY = datetime.timedelta(days=1)
CITY = ["bengaluru", "chennai", "hyderabad", "pune", "kochi"]
PAGE_CLUSTER = {"/s2/price": "price", "/technology/battery-range": "range & battery", "/charging": "charging", "/dealers": "dealers & test ride", "/s2/test-ride": "dealers & test ride",
                "/exchange-offer": "exchange", "/compare": "comparisons", "/blog/electric-scooter-buying-guide": "buying guide", "/s2": "generic", "/": "generic"}
CLUSTER_PAGE = {"price": "/s2/price", "range & battery": "/technology/battery-range", "charging": "/charging", "dealers & test ride": "/dealers", "exchange": "/exchange-offer", "comparisons": "/compare",
                "buying guide": "/blog/electric-scooter-buying-guide", "generic": "/s2", "ownership": "/blog/electric-scooter-buying-guide", "brand": "/"}
LONG_TAIL = {
    "price": ["electric scooter price in %s" % c for c in CITY] + ["electric scooter under 1 lakh", "electric scooter under 1.5 lakh", "electric scooter loan", "electric scooter down payment",
                                                                   "electric scooter insurance cost", "cheapest electric scooter with good range", "electric scooter price list 2026"],
    "range & battery": ["electric scooter 150 km range", "electric scooter with highest range", "electric scooter range per charge", "electric scooter battery warranty", "electric scooter battery replacement cost",
                        "electric scooter range in rain", "long range electric scooter", "electric scooter 200 km range", "real world range electric scooter", "electric scooter battery capacity"],
    "charging": ["electric scooter fast charging", "electric scooter charging stations near me", "electric scooter home charger installation", "portable charger for electric scooter",
                 "electric scooter charging at apartment", "can i charge electric scooter overnight", "electric scooter charging in bengaluru", "electric scooter charging in chennai", "electric scooter charging in pune"],
    "dealers & test ride": ["electric scooter showroom in %s" % c for c in CITY] + ["electric scooter dealers in %s" % c for c in CITY[1:]] + ["book electric scooter test ride online", "electric scooter service centre near me"],
    "exchange": ["petrol scooter exchange for electric", "old scooter exchange value", "electric scooter exchange bonus", "scrap old scooter for electric", "activa exchange for electric scooter"],
    "comparisons": ["ather vs tvs iqube", "ola vs ather range", "electric scooter vs bike cost", "electric vs petrol scooter running cost", "ola s1 pro alternatives", "ather 450x alternatives", "tvs iqube alternatives",
                    "bajaj chetak alternatives"],
    "buying guide": ["best electric scooter for daily use", "best electric scooter for women", "best electric scooter for long rides", "best electric scooter 2026", "top electric scooters in india",
                     "how to choose an electric scooter", "is electric scooter worth buying", "electric scooter pros and cons", "best family electric scooter", "electric scooter for college students",
                     "which electric scooter is best for city", "electric scooter buying checklist"],
    "ownership": ["electric scooter maintenance cost", "electric scooter service interval", "electric scooter running cost per km", "do electric scooters need a licence", "electric scooter registration process",
                  "electric scooter subsidy in karnataka", "electric scooter subsidy in tamil nadu", "electric scooter road tax", "electric scooter resale value", "electric scooter in monsoon"],
    "generic": ["electric two wheeler", "e scooter india", "battery scooter", "electric moped", "ev scooty price", "electric scooter for delivery", "electric scooter with boot space", "electric scooter top speed",
                "fastest electric scooter in india", "electric scooter with removable battery", "electric scooter app features", "smart electric scooter", "electric scooter colours"],
}
QUESTION = ("how ", "what ", "which ", "is ", "can ", "do ")
ENGINES = ["chatgpt", "claude", "gemini", "perplexity", "google_ai_overview"]
ENGINE_P = {"chatgpt": 0.42, "claude": 0.33, "gemini": 0.38, "perplexity": 0.50, "google_ai_overview": 0.36}
ENGINE_CITE = {"chatgpt": 0.35, "claude": 0.12, "gemini": 0.3, "perplexity": 0.8, "google_ai_overview": 0.6}
AIO_SHOWN = 0.65   # share of the questions Google answers with an AI Overview; the rest carry none and are not stored
WORK = [  # (day offset from the window start, workstream, title, page or "", keywords, milestone?)
    (9, "technical", "Fixed canonical tags on the S2 product pages", "/s2", ["electric scooter", "electric scooty"]),
    (16, "content", "Rewrote the battery and range guide with test data", "/technology/battery-range", ["electric scooter range", "longest range electric scooter"]),
    (24, "on-page", "New titles and descriptions for the price page", "/s2/price", ["electric scooter price", "electric scooter on road price"]),
    (33, "content", "Published the home-charging guide", "/charging", ["how to charge electric scooter at home", "electric scooter charging time"]),
    (41, "technical", "Cut load time of the dealer locator", "/dealers", ["electric scooter showroom near me"]),
    (52, "content", "Expanded the buying guide with a comparison table", "/blog/electric-scooter-buying-guide", ["best electric scooter in india", "electric scooter buying guide"]),
    (60, "links", "Digital PR: the 151 km range test covered by auto media", "", ["long range electric scooter"]),
    (71, "on-page", "Added FAQ answers to the exchange-offer page", "/exchange-offer", ["electric scooter exchange offer"]),
    (83, "content", "Rebuilt the comparison page: S2 against four rivals", "/compare", ["electric scooter comparison", "ather vs ola"]),
    (96, "technical", "Product and FAQ structured data across the site", "", []),
    (108, "on-page", "Internal links from the guide to the test-ride form", "/s2/test-ride", ["electric scooter test ride"]),
    (121, "content", "City pages for the five showrooms linked from the locator", "/dealers", ["electric scooter dealers in bangalore"]),
    (139, "content", "Running-cost calculator added to the price page", "/s2/price", ["electric scooter emi", "electric scooter subsidy"]),
    (-12, "on-page", "Refreshed the S2 specs table", "/s2/specs", []),
    (-4, "content", "Monsoon riding guide published", "/technology/battery-range", ["electric scooter range in rain"]),
]


def _keywords(W):
    out, seen = [], set()

    def add(kw, cluster, kw_type, page, base_pos, daily_imps):
        if kw in seen:
            return
        seen.add(kw)
        vol = round(daily_imps * 38, -1) if daily_imps else round(150 + 6500 * W.rnd("seo-vol", kw) ** 2, -1)
        out.append({"keyword": kw, "cluster": cluster, "kw_type": kw_type, "target_url": W.SITE + page, "target_position": 3 if kw_type != "brand" else 1, "volume": float(vol),
                    "cpc": round(6 + 34 * W.rnd("seo-cpc", kw), 1), "difficulty": float(round(15 + 55 * W.rnd("seo-kd", kw))), "origin": "demo", "_pos": base_pos, "_page": page})
    for q, page, imps, pos, brand in W.GSC_QUERIES:
        add(q, "brand" if brand else PAGE_CLUSTER.get(page, "generic"), "brand" if brand else ("question" if q.startswith(QUESTION) else "non_brand"), page, pos, imps)
    for cluster, items in LONG_TAIL.items():
        for kw in items:
            typ = "local" if any(c in kw for c in CITY) or "near me" in kw else "question" if kw.startswith(QUESTION) else "non_brand"
            add(kw, cluster, typ, CLUSTER_PAGE[cluster], None, None)
    return out


def _mondays(w):
    day = w["history_start"]
    day += DAY * ((7 - day.weekday()) % 7)
    out = []
    while day <= w["end"]:
        out.append(day)
        day += DAY * 7
    return out


def _shape(t):
    """How much of a keyword's move has happened by t (0–1 across the twelve months): slow in the history, fast in the window."""
    return 0.15 * t / 0.5 if t < 0.5 else 0.15 + 0.85 * ((t - 0.5) / 0.5) ** 0.8


def _ranks(W, w, kws):
    weeks = _mondays(w)
    total = float(max(1, (w["end"] - w["history_start"]).days))
    rows = []
    for k in kws:
        kw, r = k["keyword"], W.rnd("seo-kind", k["keyword"])
        if k["kw_type"] == "brand":
            kind, s, e = "steady", max(1.0, round(k["_pos"])), 1.0
        elif k["_pos"] is not None:                      # the demo world's own queries: they climb, in step with its Search Console rows
            kind = "faller" if r > 0.9 else "climber"
            s = k["_pos"] + 2.0
            e = max(1.0, s * (0.35 + 0.3 * W.rnd("seo-end", kw))) if kind == "climber" else s * (1.5 + 0.5 * W.rnd("seo-end", kw))
        elif r < 0.6:
            kind, s = "climber", 9 + 55 * W.rnd("seo-start", kw)
            e = max(1.0, s * (0.2 + 0.4 * W.rnd("seo-end", kw)))
        elif r < 0.72:
            kind, s = "steady", 4 + 30 * W.rnd("seo-start", kw)
            e = s + 2 * (W.rnd("seo-end", kw) - 0.5)
        elif r < 0.86:
            kind, s = "faller", 3 + 24 * W.rnd("seo-start", kw)
            e = s * (1.4 + 0.9 * W.rnd("seo-end", kw)) + 3
        else:
            kind, s, e = "new", 45 + 30 * W.rnd("seo-start", kw), 7 + 24 * W.rnd("seo-end", kw)
        enter = 0.55 + 0.33 * W.rnd("seo-enter", kw)
        drop_out = kind == "faller" and W.rnd("seo-drop", kw) < 0.4
        for day in weeks:
            t = (day - w["history_start"]).days / total
            if kind == "new":
                pos = None if t < enter else s + (e - s) * ((t - enter) / max(0.05, 1 - enter)) ** 0.7
            else:
                pos = s + (e - s) * _shape(t)
            if pos is not None:
                pos = pos * (1 + 0.06 * (W.rnd("seo-noise", kw, day.isoformat()) - 0.5)) if k["kw_type"] != "brand" else pos
                pos = int(max(1, round(pos)))
                if pos > 100 or (drop_out and t > 0.93):
                    pos = None
            rows.append({"keyword": kw, "date": day.isoformat(), "position": pos, "url": k["target_url"] if pos is not None else "", "source": "demo"})
    return rows


def _authority(W, w):
    rows, ref, bl = [], 412.0, 3180.0
    days = list(w["months"]) + [w["end"]]
    for i, day in enumerate(days):
        in_window = day >= w["start"]
        new = round((24 if in_window else 9) + 8 * W.rnd("seo-auth-new", day.isoformat()))
        lost = round(3 + 4 * W.rnd("seo-auth-lost", day.isoformat()))
        if i:
            ref += new - lost
            bl += (new - lost) * (6.5 + 3 * W.rnd("seo-auth-bl", day.isoformat()))
        rows.append({"domain": W.DOMAIN, "is_brand": True, "date": day.isoformat(), "ref_domains": float(round(ref)), "backlinks": float(round(bl)), "domain_rank": round(310 + 60.0 * i / max(1, len(days) - 1)),   # DataForSEO's scale: 0–1000
                    
                     "new_ref_domains": float(new) if i else None, "lost_ref_domains": float(lost) if i else None, "source": "demo"})
    return rows


def _prompts(W, kws):
    from . import aiprompts
    heads = {}
    for k in kws:
        if k["cluster"] not in ("brand", "generic") and k["cluster"] not in heads:
            heads[k["cluster"]] = k["keyword"]
    return aiprompts.prompts({"ai_keywords": [{"keyword": k["keyword"], "cluster": k["cluster"]} for k in kws if k["kw_type"] == "question"][:3],
                              "clusters": [{"cluster": c, "head": h} for c, h in heads.items()][:4], "category": W.CATEGORY, "brand": W.BRAND, "competitors": [c["name"] for c in W.COMPETITORS[:3]],
                              "cities": W.CITIES[:1], "country": "India", "cap": 12})


def _ai(W, w, kws):
    ps = _prompts(W, kws)
    runs = [w["start"] + DAY * 14, w["start"] + DAY * 92, w["end"] - DAY * 9]
    lift = [0.75, 1.0, 1.3]
    rows = []
    third = ["reddit.com", "youtube.com", "wikipedia.org", "autocarindia.example", "evreporter.example", "quora.com", "team-bhp.example", "zigwheels.example"]
    own = re.sub(r"^https?://", "", W.SITE).strip("/")
    from .aiprompts import stage_of
    for i, day in enumerate(runs):
        for eng in ENGINES:
            for p in ps:
                if eng == "google_ai_overview" and W.rnd("seo-ai-aio", p["prompt"], i) >= AIO_SHOWN:
                    continue
                brandq = p["cluster"] == "brand"
                pm = 0.97 if brandq else min(0.92, ENGINE_P[eng] * lift[i] * (0.7 + 0.6 * W.rnd("seo-ai-p", p["prompt"], eng)))
                mentioned = W.rnd("seo-ai-m", p["prompt"], eng, i) < pm
                cited = mentioned and W.rnd("seo-ai-c", p["prompt"], eng, i) < ENGINE_CITE[eng] * (0.6 + 0.25 * i) and not (eng == "perplexity" and i == 0)
                comps = [c["name"] for c in W.COMPETITORS[:4] if W.rnd("seo-ai-k", p["prompt"], eng, i, c["key"]) < 0.3 * c["scale"] / 1.5]
                srcs = [t for t in third if W.rnd("seo-ai-src", p["prompt"], eng, i, t) < (0.5 if eng in ("perplexity", "gemini") else 0.3)]
                srcs += [c["key"] if "." in str(c["key"]) else "%s.example" % c["key"] for c in W.COMPETITORS[:4] if c["name"] in comps and W.rnd("seo-ai-cs", p["prompt"], eng, i, c["key"]) < 0.5]
                if cited:
                    srcs.append(own)
                rows.append({"engine": eng, "prompt": p["prompt"], "cluster": p["cluster"], "run": 1, "stage": p.get("stage") or stage_of(p["prompt"]), "sources": srcs, "mentioned": bool(mentioned), "cited": bool(cited),
                             "cited_url": (W.SITE + CLUSTER_PAGE.get(p["cluster"], "/")) if cited else "", "sentiment": "" if not mentioned else ("positive" if W.rnd("seo-ai-s", p["prompt"], eng, i) < 0.6 else "neutral"),
                             "competitors": comps, "answer_excerpt": "[synthetic demo answer] %s" % ("Names %s among the options." % W.BRAND if mentioned else "Does not name %s." % W.BRAND),
                             "source": "demo", "at": day.isoformat() + "T10:00:00Z"})
    return rows, ps


def _work(W, w):
    rows = []
    for off, ws, title, page, kws in WORK:
        day = (w["start"] + DAY * off) if off >= 0 else (w["end"] + DAY * off)
        rows.append({"done_on": day.isoformat(), "workstream": ws, "title": title, "detail": "", "page": (W.SITE + page) if page else "", "keywords": kws, "status": "done", "origin": "demo"})
    return sorted(rows, key=lambda r: r["done_on"])


def demo(inp=None):
    from bmm import demoworld as W
    inp = inp or {}
    w = W.window(inp.get("start"), inp.get("end"))
    kws = _keywords(W)
    ranks = _ranks(W, w, kws)
    ai_rows, prompts = _ai(W, w, kws)
    return {"keywords": [{k: v for k, v in x.items() if not k.startswith("_")} for x in kws], "ranks": ranks, "authority": _authority(W, w), "ai_probes": ai_rows, "prompts": prompts,
            "work_log": _work(W, w), "window": {"start": w["start"].isoformat(), "end": w["end"].isoformat(), "history_start": w["history_start"].isoformat()}}
