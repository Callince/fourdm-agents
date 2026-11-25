"""Location SEO (Agent 10).

local_demo      rows for `local_rows` for the demo brand: city × service grid, pack / maps / organic, from scm.demoworld.
local_keywords  the priority local services to check in every city, from the keyword portfolio.
local_analyse   pandas over the stored grid: location table, scorecard against competitors and the category average.

Local results are read from a results-page snapshot (DataForSEO / Apify): what a searcher in that city would see
on the day it was taken. The score is a transparent weighted mean of the components that could be measured.
"""
import os, re

WEIGHTS = {"pack": 30, "rank": 25, "reviews": 15, "rating": 15, "pages": 15, "citations": 0}  # citations are not measured yet → weight 0, shown as "—"


def _slug(s):
    return re.sub(r"[^a-z0-9]+", "-", (s or "").lower()).strip("-")


def keywords(inp):
    """{portfolio[{keyword, kw_type, volume}], cities[], seeds[], category, cap} → [service keyword without the city]"""
    cap = int(inp.get("cap") or 4)
    cities = [c.lower() for c in (inp.get("cities") or [])]
    out, seen = [], set()

    def add(k):
        k = re.sub(r"\s+", " ", k).strip()
        for c in cities:
            k = re.sub(r"\s*\b(in|at|near)?\s*%s\b" % re.escape(c), "", k).strip()
        k = re.sub(r"\s+near me$", "", k).strip()
        if len(k) > 3 and k not in seen:
            seen.add(k)
            out.append(k)

    rows = sorted([p for p in (inp.get("portfolio") or []) if p.get("kw_type") in ("location", "programmatic", "citation")], key=lambda p: -(p.get("volume") or 0))
    for p in rows:
        add((p.get("keyword") or "").lower())
    if len(out) < cap:
        for s in inp.get("seeds") or []:
            if re.search(r"near me|showroom|dealer|store|shop|service|clinic|centre|center", s.lower()):
                add(s.lower())
    if not out:
        cat = re.sub(r"\s*\(.*?\)", "", (inp.get("category") or "").lower()).strip()
        if cat:
            add("%s near me" % cat)
    return out[:cap]


def demo(inp=None):
    """→ {rows, keywords}. Deterministic; source 'demo'."""
    from scm import demoworld as W
    kws = ["electric scooter showroom", "electric scooter service centre", "ev charging station", "electric scooter dealers"]
    brand_city = {"Bengaluru": 0.9, "Chennai": 0.62, "Hyderabad": 0.5, "Pune": 0.22, "Kochi": 0.0}   # home city strong; no local presence yet in Kochi
    ents = [(W.BRAND, W.DOMAIN, True, None)] + [(n, d, False, s) for n, d, _a, s in W.COMPETITORS[:4]]
    locals_ = [("%s EV Hub" % c, "", False, 0.45) for c in W.CITIES]
    rows = []
    for city in W.CITIES:
        for kw in kws:
            scored = []
            for name, dom, is_brand, s in ents:
                strength = brand_city[city] if is_brand else s * (0.75 + 0.5 * W.h("lc", dom, city))
                if "charging" in kw and not is_brand:
                    strength *= 0.7
                if strength <= 0.02:
                    continue
                scored.append((strength * (0.7 + 0.6 * W.h("lk", name, city, kw)), name, dom, is_brand))
            hub = [l for l in locals_ if l[0].startswith(city)][0]
            scored.append((hub[3] * (0.7 + 0.6 * W.h("lk", hub[0], kw)), hub[0], "", False))
            scored.sort(reverse=True)
            for rank, (_sc, name, dom, is_brand) in enumerate(scored, 1):
                base = brand_city[city] if is_brand else 0.6
                rating = round(3.6 + 1.1 * W.h("rt", name, city) * (0.6 + 0.4 * base), 1)
                reviews = int(40 + W.h("rv", name, city) * (900 if not is_brand else 420) * max(0.15, base))
                rows.append({"location": city, "keyword": kw, "kind": "maps", "business": "%s — %s" % (name, city) if dom else name, "domain": dom, "is_brand": is_brand, "rank": rank, "rating": rating, "reviews": reviews, "source": "demo"})
                if rank <= 3:
                    rows.append({"location": city, "keyword": kw, "kind": "pack", "business": "%s — %s" % (name, city) if dom else name, "domain": dom, "is_brand": is_brand, "rank": rank, "rating": rating, "reviews": reviews, "source": "demo"})
            # organic results for "<service> in <city>"
            k = {"keyword": "%s in %s" % (kw, city.lower()), "cluster": "city pages (programmatic)", "kw_type": "programmatic", "difficulty": 32}
            org = []
            for dom, _a, _s in W.domains():
                p = W.position(dom, k, 0)
                if p is not None and p <= 20:
                    org.append((p, dom))
            for p, dom in sorted(org):
                nm = W.BRAND if dom == W.DOMAIN else [n for n, d, _a, _s in W.COMPETITORS if d == dom][0]
                rows.append({"location": city, "keyword": kw, "kind": "organic", "business": nm, "domain": dom, "is_brand": dom == W.DOMAIN, "rank": int(p), "rating": None, "reviews": None, "source": "demo"})
    return {"rows": rows, "keywords": kws}


def analyse(inp):
    """{path, brand, brand_domain, competitors[{name, domain}], cities[], own_paths[] (crawled own URLs/paths), location_paths[] (page_type = location),
        demand[{location, impressions, clicks, position}] (Search Console queries naming the city), ga4_city[{city, sessions}]}"""
    import pandas as pd
    from scm.util import safe_div, log
    brand, bd = inp.get("brand") or "Brand", (inp.get("brand_domain") or "").lower()
    comps = [c for c in (inp.get("competitors") or []) if c.get("name") or c.get("domain")]
    cities = inp.get("cities") or []
    own_paths = [p.lower() for p in (inp.get("own_paths") or [])]
    crawl_known = inp.get("own_paths") is not None and len(own_paths) > 0
    demand = dict((d["location"], d) for d in (inp.get("demand") or []))
    path = inp.get("path")
    from scm.algo.rows import read_rows
    df = read_rows(path, inp.get("keep") is True, dtype={"domain": str, "business": str})

    def has_page(city):
        if not crawl_known:
            return None
        s = _slug(city)
        return any(s in p for p in own_paths)

    if df is None or df.empty:
        locs = [{"location": c, "score": None, "pack_presence": None, "avg_rank": None, "rating": None, "reviews": None, "has_page": has_page(c), "gaps": ["Local results were not read for this location"] + (["No location page found in the crawl"] if has_page(c) is False else []),
                 "demand_impressions": (demand.get(c) or {}).get("impressions")} for c in cities]
        return {"has_data": False, "locations": locs, "scorecard": [], "category_avg": None, "missing_pages": [{"location": c, "why": "No page for this city was found in the site crawl", "demand_impressions": (demand.get(c) or {}).get("impressions")} for c in cities if has_page(c) is False],
                "grid": [], "weights": WEIGHTS, "keywords": [], "presence_no_visibility": [], "demand_no_page": []}
    for c in ("domain", "business", "kind", "location", "keyword"):
        df[c] = df[c].fillna("").astype(str)
    df["domain"] = df["domain"].str.lower()
    df["is_brand"] = df["is_brand"].astype(str).str.lower().isin(["true", "t", "1"]) | ((df["domain"] == bd) & (bd != ""))
    for c in ("rank", "rating", "reviews"):
        df[c] = pd.to_numeric(df[c], errors="coerce")
    name_by_dom = dict(((c.get("domain") or "").lower(), c.get("name") or c.get("domain")) for c in comps if c.get("domain"))

    def entity(r):
        if r["is_brand"]:
            return brand
        if r["domain"] in name_by_dom:
            return name_by_dom[r["domain"]]
        low = r["business"].lower()
        for c in comps:
            n = (c.get("name") or "").lower()
            if n and (n in low or n.split()[0] in low.split()):
                return c.get("name")
        return "(other) " + re.sub(r"\s+[—-]\s+.*$", "", r["business"])[:60]
    df["entity"] = df.apply(entity, axis=1)
    locations = list(dict.fromkeys(list(cities) + list(df["location"].unique())))
    kws = list(df["keyword"].unique())
    cells = len(locations) * max(1, len(kws))
    log("local: %d rows, %d locations × %d services" % (len(df), len(locations), len(kws)))
    pack, maps, org = df[df["kind"] == "pack"], df[df["kind"] == "maps"], df[df["kind"] == "organic"]
    max_rev = float(maps.groupby(["entity", "location"])["reviews"].max().max()) if maps["reviews"].notna().any() else None

    def comp(ent, where=None):
        """Components 0–100 for an entity (optionally one location)."""
        m = maps[maps["entity"] == ent]
        p = pack[pack["entity"] == ent]
        if where is not None:
            m, p = m[m["location"] == where], p[p["location"] == where]
            denom = max(1, len(kws))
        else:
            denom = cells
        pres = safe_div(len(p.drop_duplicates(["location", "keyword"])), denom) if len(pack) else None
        ranks = m.groupby(["location", "keyword"])["rank"].min()
        avg_rank = float(ranks.mean()) if len(ranks) else None
        # cells where the entity does not appear at all count as rank 21 (outside the first 20 map results)
        full = (float(ranks.sum()) + 21.0 * (denom - len(ranks))) / denom if len(maps) else None
        per = m.sort_values("reviews", ascending=False).drop_duplicates("location")
        rating = None if per["rating"].dropna().empty else float(per["rating"].mean())
        reviews = None if per["reviews"].dropna().empty else int(per["reviews"].sum())
        avg_rev = None if reviews is None else reviews / float(max(1, per["location"].nunique()))
        import math
        c = {"pack": None if pres is None else round(pres * 100, 1), "rank": None if full is None else round(max(0.0, (21 - full) / 20.0) * 100, 1),
             "reviews": None if avg_rev is None or not max_rev else round(min(1.0, math.log1p(avg_rev) / math.log1p(max_rev)) * 100, 1),
             "rating": None if rating is None else round(max(0.0, min(1.0, (rating - 3.0) / 2.0)) * 100, 1), "pages": None, "citations": None}
        return c, {"pack_presence": pres, "avg_rank": None if avg_rank is None else round(avg_rank, 1), "rating": None if rating is None else round(rating, 2), "reviews": reviews, "listed_in": int(per["location"].nunique())}

    def score(c):
        got = [(WEIGHTS[k], v) for k, v in c.items() if v is not None and WEIGHTS[k] > 0]
        w = sum(a for a, _v in got)
        return None if not w else round(sum(a * v for a, v in got) / w, 1)

    # scorecard
    ents = [brand] + [c.get("name") or c.get("domain") for c in comps]
    card = []
    for e in ents:
        c, raw = comp(e)
        if e == brand and crawl_known:
            c["pages"] = round(100.0 * sum(1 for x in locations if has_page(x)) / max(1, len(locations)), 1)
        elif e != brand:
            lp = org[org["entity"] == e].drop_duplicates(["location", "keyword"])
            c["pages"] = round(100.0 * len(lp) / cells, 1) if len(org) else None   # proxy: a page of theirs ranks organically for the city query
        card.append({"entity": e, "is_brand": e == brand, "score": score(c), "components": c, "raw": raw, "measured": [k for k, v in c.items() if v is not None]})
    others = [x for x in card if not x["is_brand"] and x["score"] is not None]
    cat = None
    if others:
        cat = {"score": round(sum(x["score"] for x in others) / len(others), 1), "entities": len(others), "components": {}}
        for k in WEIGHTS:
            vals = [x["components"][k] for x in others if x["components"][k] is not None]
            cat["components"][k] = round(sum(vals) / len(vals), 1) if vals else None
    # locations
    locs, pnv, dnp = [], [], []
    for city in locations:
        c, raw = comp(brand, city)
        hp = has_page(city)
        c["pages"] = None if hp is None else (100.0 if hp else 0.0)
        gaps = []
        if raw["pack_presence"] is not None and raw["pack_presence"] == 0:
            gaps.append("Not in the local pack for any of the %d services checked" % len(kws))
        elif raw["pack_presence"] is not None and raw["pack_presence"] < 0.5:
            gaps.append("In the local pack for %d of %d services" % (round(raw["pack_presence"] * len(kws)), len(kws)))
        if raw["avg_rank"] is None and len(maps):
            gaps.append("No map listing found in the first 20 results")
        elif raw["avg_rank"] is not None and raw["avg_rank"] > 5:
            gaps.append("Average map rank %.1f where it appears" % raw["avg_rank"])
        lead_rev = maps[(maps["location"] == city) & (maps["entity"] != brand)].groupby("entity")["reviews"].max()
        if raw["reviews"] is not None and len(lead_rev) and raw["reviews"] < 0.5 * float(lead_rev.max()):
            gaps.append("%d reviews against %d for %s" % (raw["reviews"], int(lead_rev.max()), lead_rev.idxmax()))
        if raw["rating"] is not None and raw["rating"] < 4.2:
            gaps.append("Rating %.1f (below 4.2)" % raw["rating"])
        if hp is False:
            gaps.append("No location page found in the crawl")
        d = demand.get(city) or {}
        row = {"location": city, "score": score(c), "pack_presence": raw["pack_presence"], "avg_rank": raw["avg_rank"], "rating": raw["rating"], "reviews": raw["reviews"], "has_page": hp, "gaps": gaps,
               "demand_impressions": d.get("impressions"), "demand_clicks": d.get("clicks"), "demand_position": d.get("position"), "components": c}
        locs.append(row)
        if hp and (raw["pack_presence"] or 0) == 0 and len(pack):
            pnv.append({"location": city, "why": "A location page exists but the brand is in no local pack for the services checked", "avg_rank": raw["avg_rank"]})
        if hp is False and (d.get("impressions") or 0) > 0:
            dnp.append({"location": city, "why": "Search Console shows %d impressions for queries naming the city, and the site has no page for it" % int(d["impressions"]), "demand_impressions": d.get("impressions")})
    locs.sort(key=lambda r: (r["score"] is None, -(r["score"] or 0)))
    # grid
    grid = []
    for (city, kw), x in maps.groupby(["location", "keyword"], sort=False):
        b = x[x["entity"] == brand]
        lead = x.sort_values("rank").iloc[0]
        pk = pack[(pack["location"] == city) & (pack["keyword"] == kw)]
        o = org[(org["location"] == city) & (org["keyword"] == kw) & (org["entity"] == brand)]
        grid.append({"location": city, "keyword": kw, "brand_rank": None if b.empty else int(b["rank"].min()), "leader": lead["entity"], "in_pack": bool((pk["entity"] == brand).any()) if len(pk) else None,
                     "pack": list(pk.sort_values("rank")["entity"]), "organic_rank": None if o.empty else int(o["rank"].min())})
    missing = [{"location": r["location"], "why": "No page for this city was found in the site crawl", "demand_impressions": r["demand_impressions"]} for r in locs if r["has_page"] is False]
    return {"has_data": True, "locations": locs, "scorecard": card, "category_avg": cat, "missing_pages": missing, "grid": grid, "weights": WEIGHTS, "keywords": kws,
            "presence_no_visibility": pnv, "demand_no_page": dnp, "cells": cells, "sources": sorted(set(df["source"].astype(str)))}


COMMANDS = {"local_demo": demo, "local_keywords": keywords, "local_analyse": analyse}
