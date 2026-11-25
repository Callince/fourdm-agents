"""E-E-A-T, entity and brand reputation (Agent 16).

eeat_analyse   trust signals read from the stored site crawl, the brand results page, entity consistency and reviews
               against competitors → scorecard. Signals that could not be read are 'not measured', never a fail.
"""
import json, os, re

# (signal, what a pass looks like, url regex, title/h1 regex, schema types, text regex, weight)
SIGNALS = [
    ("About page", "A page that says who the company is", r"/about|/company|/who-we-are|/our-story", r"\babout\b|our story|who we are", [], None, 2),
    ("Contact page with address or phone", "A reachable contact page", r"/contact|/support|/reach-us", r"\bcontact\b|get in touch", [], None, 2),
    ("Named authors on content", "Articles carry an author (Person markup, byline or author page)", r"/author/|/authors/|/team/", None, ["Person"], r"\b(?:written|reviewed|authored) by\b|\bby [A-Z][a-z]+ [A-Z][a-z]+", 3),
    ("Editorial or review policy", "A stated editorial / fact-checking / review policy", r"editorial|fact-check|review-policy|how-we-test|methodology", r"editorial|how we test|methodology|review policy", [], None, 1),
    ("Privacy policy and terms", "Legal pages present", r"privac|terms|legal|refund|warranty-policy", r"privacy|terms", [], None, 1),
    ("Certifications, awards or approvals", "Third-party proof named on the site", r"certif|award|accredit|approval|compliance", r"certif|award|accredit", [], r"\b(?:certified|certification|award|accredited|ISO ?\d{4,5}|ARAI|ICAT|BIS)\b", 2),
    ("Case studies, testimonials or owner stories", "Customer proof on the site", r"case-stud|testimonial|stories|customers|success", r"testimonial|case stud|stories", [], r"\btestimonial|what (?:our )?(?:customers|owners) say", 2),
    ("Review or rating markup", "Review / AggregateRating markup on product or service pages", None, None, ["Review", "AggregateRating"], None, 2),
    ("Organization markup", "Organization-type markup naming the brand", None, None, ["Organization", "Corporation", "LocalBusiness", "AutomotiveBusiness"], None, 3),
    ("Press or newsroom", "A place where coverage and announcements live", r"/press|/news|/media|/newsroom", r"press|newsroom|in the news", [], None, 1),
]
NEG = r"scam|fraud|complaint|fire|recall|lawsuit|fake|worst|problem|cheat|banned"
REVIEW_SITES = r"trustpilot|mouthshut|google\.[a-z.]+/maps|justdial|glassdoor|ambitionbox|consumercomplaints|g2\.com|capterra|yelp|quora|reddit"
SOCIAL = r"facebook|instagram|linkedin|twitter|x\.com|youtube|wikipedia|wikidata|crunchbase"


def _j(v):
    if isinstance(v, (list, dict)):
        return v
    if isinstance(v, str) and v.strip()[:1] in "[{":
        try:
            return json.loads(v)
        except Exception:
            return None
    return None


def _dom(u):
    m = re.match(r"(?:https?://)?(?:www\.)?([^/\s:?#]+)", (u or "").strip().lower())
    return m.group(1) if m else ""


def site_signals(df, brand_terms):
    """→ (signals[{signal, status, note, urls, weight}], entity[{check, status, note}], meta)"""
    import pandas as pd
    out = []
    for col in ("url", "title", "h1", "text_excerpt", "schema_raw", "page_type"):
        if col not in df:
            df[col] = ""
        df[col] = df[col].fillna("").astype(str)
    types = [set(str(t) for t in (_j(v) or [])) for v in (df["schema_types"] if "schema_types" in df else [""] * len(df))]
    df = df.assign(_types=types)
    ok = df[(pd.to_numeric(df["status"], errors="coerce") == 200) | df["status"].isna()] if "status" in df else df
    for name, what, url_re, head_re, schema, text_re, weight in SIGNALS:
        hit = pd.Series(False, index=ok.index)
        if url_re:
            hit |= ok["url"].str.lower().str.contains(url_re, regex=True)
        if head_re:
            hit |= (ok["title"] + " " + ok["h1"]).str.lower().str.contains(head_re, regex=True)
        strong = hit.copy()
        if schema:
            s = ok["_types"].map(lambda t: bool(t & set(schema)))
            hit |= s
            strong |= s
        weak = pd.Series(False, index=ok.index)
        if text_re:
            weak = ok["text_excerpt"].str.contains(text_re, regex=True, flags=re.I) & ~strong
        urls = list(ok[strong]["url"].head(4))
        if strong.any():
            st, note = "pass", "%s — found on %d page(s)." % (what, int(strong.sum()))
        elif weak.any():
            st, note, urls = "warn", "Mentioned in page text on %d page(s) but there is no dedicated page or markup." % int(weak.sum()), list(ok[weak]["url"].head(4))
        else:
            st, note = "fail", "Not found in the %d pages crawled." % len(ok)
        out.append({"signal": name, "status": st, "note": note, "urls": urls, "weight": weight})
    https = int(ok["url"].str.startswith("https://").sum())
    out.append({"signal": "HTTPS on every page", "status": "pass" if https == len(ok) else "fail", "note": "%d of %d crawled pages are served over HTTPS." % (https, len(ok)), "urls": list(ok[~ok["url"].str.startswith("https://")]["url"].head(4)), "weight": 1})
    # entity consistency
    ent = []
    home = ok[ok["page_type"] == "home"]
    if home.empty and len(ok):
        home = ok.assign(_l=ok["url"].str.len()).sort_values("_l").head(1)
    org_blocks = []
    for v in ok["schema_raw"]:
        for b in (_j(v) or []) if isinstance(_j(v), list) else ([_j(v)] if _j(v) else []):
            if isinstance(b, dict) and str(b.get("@type")) in ("Organization", "Corporation", "LocalBusiness", "AutomotiveBusiness", "Brand"):
                org_blocks.append(b)
    terms = [t.lower() for t in brand_terms if t]
    home_org = bool(len(home) and home["_types"].map(lambda t: bool(t & {"Organization", "Corporation", "LocalBusiness", "AutomotiveBusiness"})).any())
    ent.append({"check": "Organization markup on the home page", "status": "pass" if home_org else "warn" if org_blocks else "fail", "note": "Present on the home page." if home_org else ("Found on other pages but not the home page." if org_blocks else "No Organization markup found in the crawl.")})
    names = sorted(set(str(b.get("name") or "").strip() for b in org_blocks if b.get("name")))
    if names:
        match = [n for n in names if any(t == n.lower() or t in n.lower() for t in terms)]
        ent.append({"check": "One consistent organisation name in markup", "status": "pass" if len(names) == 1 and match else "warn", "note": "Name(s) declared: %s." % ", ".join(names[:5])})
    else:
        ent.append({"check": "One consistent organisation name in markup", "status": "fail", "note": "No organisation name is declared in markup."})
    logo = any(b.get("logo") for b in org_blocks)
    ent.append({"check": "Logo declared", "status": "pass" if logo else "fail", "note": "A logo URL is declared in Organization markup." if logo else "No logo in Organization markup."})
    same = []
    for b in org_blocks:
        s = b.get("sameAs") or []
        same += [s] if isinstance(s, str) else [x for x in s if isinstance(x, str)]
    same = sorted(set(same))
    plats = sorted(set(m.group(0) for m in (re.search(SOCIAL, u.lower()) for u in same) if m))
    ent.append({"check": "sameAs links to official profiles", "status": "pass" if len(plats) >= 3 else "warn" if same else "fail", "note": ("%d profile link(s): %s." % (len(same), ", ".join(plats) or ", ".join(_dom(u) for u in same[:5]))) if same else "No sameAs links — search and AI engines cannot connect the site to the brand's profiles.",
                "profiles": same[:12]})
    has_wiki = any(re.search(r"wikipedia|wikidata", u.lower()) for u in same)
    ent.append({"check": "Wikidata / Wikipedia entry linked", "status": "pass" if has_wiki else "warn", "note": "Linked from sameAs." if has_wiki else "Not linked from the site's markup. Whether an entry exists was not checked — look the brand up on wikidata.org."})
    if terms and len(ok):
        t = int((ok["title"].str.lower().map(lambda s: any(b in s for b in terms))).sum())
        sh = t / float(len(ok))
        ent.append({"check": "Brand name in page titles", "status": "pass" if sh >= 0.8 else "warn" if sh >= 0.4 else "fail", "note": "%d of %d page titles carry the brand name." % (t, len(ok))})
    return out, ent, {"pages": int(len(ok)), "same_as": same[:12]}


def brand_serp(rows, brand_domain, competitors, negative_terms):
    """rows: [{keyword, kind, rank, domain, url, title}] for brand-name searches → one reading per keyword."""
    bd = (brand_domain or "").lower()
    cds = set((c.get("domain") or "").lower() for c in competitors)
    neg = re.compile("|".join([NEG] + [re.escape(t.lower()) for t in (negative_terms or []) if t]))
    by = {}
    for r in rows or []:
        by.setdefault(r.get("keyword") or "", []).append(r)
    out = []
    for kw, rs in by.items():
        org = sorted([r for r in rs if (r.get("kind") or "organic") == "organic" and r.get("rank") is not None], key=lambda r: r["rank"])[:10]
        res = []
        for r in org:
            d = (r.get("domain") or _dom(r.get("url"))).lower()
            kind = "own" if bd and (d == bd or d.endswith("." + bd)) else "competitor" if d in cds else "review / forum" if re.search(REVIEW_SITES, d) else "social / reference" if re.search(SOCIAL, d) else "other"
            res.append({"rank": int(r["rank"]), "domain": d, "title": (r.get("title") or "")[:140], "kind": kind, "negative": bool(neg.search((r.get("title") or "").lower()))})
        feats = sorted(set((r.get("kind") or "") for r in rs) - {"organic", ""})
        out.append({"keyword": kw, "results": res, "own_top10": sum(1 for r in res if r["kind"] == "own"), "owns_position_1": bool(res and res[0]["kind"] == "own"),
                    "competitors_top10": sum(1 for r in res if r["kind"] == "competitor"), "negative_results": [r for r in res if r["negative"]],
                    "knowledge_panel": ("knowledge_panel" in feats) if rs else None, "features": feats})
    return out


def analyse(inp):
    """{pages_path?, brand, brand_domain, brand_terms[], negative_terms[], competitors[{name, domain}], serp_rows[], reviews[{entity, is_brand, platform, rating, count, locations}],
        authority{domain: dr}, comp_pages_path?}"""
    import pandas as pd
    from scm.util import safe_div
    brand, bd = inp.get("brand") or "Brand", (inp.get("brand_domain") or "").lower()
    comps = inp.get("competitors") or []
    auth = inp.get("authority") or {}
    out = {"site_signals": [], "entity": [], "crawl_pages": 0}
    from scm.algo.rows import read_rows
    df = read_rows(inp.get("pages_path"), inp.get("keep") is True)
    site_score = None
    if df is not None and len(df):
        own = df[df["is_own"].astype(str).str.lower().isin(["true", "t", "1"])] if "is_own" in df else df
        if len(own):
            sig, ent, meta = site_signals(own.copy(), inp.get("brand_terms") or [])
            out.update({"site_signals": sig, "entity": ent, "crawl_pages": meta["pages"]})
            pts = {"pass": 1.0, "warn": 0.5, "fail": 0.0}
            site_score = safe_div(sum(pts[s["status"]] * s["weight"] for s in sig), sum(s["weight"] for s in sig))
        comp_site = {}
        other = df[~df.index.isin(own.index)] if "is_own" in df else df.iloc[0:0]
        for site, x in (other.groupby("site") if len(other) and "site" in other else []):
            if len(x) >= 5:
                s2, _e, _m = site_signals(x.copy(), [])
                comp_site[str(site).lower()] = safe_div(sum({"pass": 1.0, "warn": 0.5, "fail": 0.0}[s["status"]] * s["weight"] for s in s2), sum(s["weight"] for s in s2))
    else:
        comp_site = {}
    out["brand_serp"] = {"measured": bool(inp.get("serp_rows")), "keywords": brand_serp(inp.get("serp_rows"), bd, comps, inp.get("negative_terms"))}
    # reviews
    revs = inp.get("reviews") or []
    plats = {}
    for r in revs:
        plats.setdefault(r.get("platform") or "Google Maps", []).append(r)
    rv = []
    for plat, rs in plats.items():
        b = [r for r in rs if r.get("is_brand")]
        others = [r for r in rs if not r.get("is_brand") and r.get("count")]
        br = b[0] if b else {}
        rv.append({"platform": plat, "rating": br.get("rating"), "count": br.get("count"), "locations": br.get("locations"),
                   "vs_competitors": sorted([{"entity": r.get("entity"), "rating": r.get("rating"), "count": r.get("count")} for r in others], key=lambda r: -(r["count"] or 0)),
                   "median_competitor_count": (sorted(r["count"] for r in others)[len(others) // 2] if others else None), "basis": "observed", "source": br.get("source") or (rs[0].get("source") if rs else None)})
    out["reviews"] = rv
    # scorecard: each signal 0–100 where measured; the score is the mean of the measured signals
    max_cnt = max([r.get("count") or 0 for r in revs] or [0])
    import math

    def card(name, dom, is_brand):
        r = [x for x in revs if (x.get("is_brand") if is_brand else x.get("entity") == name)]
        cnt = sum((x.get("count") or 0) for x in r) if r else None
        rat = [x.get("rating") for x in r if x.get("rating") is not None]
        s = {"site_trust": None if (site_score if is_brand else comp_site.get(dom)) is None else round((site_score if is_brand else comp_site[dom]) * 100, 1),
             "review_rating": None if not rat else round(max(0.0, min(1.0, (sum(rat) / len(rat) - 3.0) / 2.0)) * 100, 1),
             "review_volume": None if not cnt or not max_cnt else round(min(1.0, math.log1p(cnt) / math.log1p(max_cnt)) * 100, 1),
             "authority": None if auth.get(dom) is None else float(auth[dom])}
        if is_brand:
            ks = out["brand_serp"]["keywords"]
            s["brand_serp"] = None if not ks else round(100.0 * sum((0.5 if k["owns_position_1"] else 0) + 0.5 * min(1.0, k["own_top10"] / 3.0) - (0.25 if k["negative_results"] else 0) for k in ks) / len(ks), 1)
            e = out["entity"]
            s["entity"] = None if not e else round(100.0 * sum({"pass": 1.0, "warn": 0.5, "fail": 0.0}[x["status"]] for x in e) / len(e), 1)
        got = [v for v in s.values() if v is not None]
        return {"entity": name, "is_brand": is_brand, "score": round(sum(got) / len(got), 1) if got else None, "signals": s, "signals_measured": len(got), "signals_total": len(s)}
    out["scorecard"] = [card(brand, bd, True)] + [card(c.get("name") or c.get("domain"), (c.get("domain") or "").lower(), False) for c in comps]
    out["site_score"] = None if site_score is None else round(site_score * 100, 1)
    return out


COMMANDS = {"eeat_analyse": analyse}
