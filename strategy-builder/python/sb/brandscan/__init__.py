"""Website scan for a brand or a competitor.

    sb_brand_scan   {brand, url, max_pages?, budget_s?, selenium?}      one site, deep: facts, content inventory, narrative, technical health
    sb_sites_scan   {sites:[{name,url}], max_pages?, budget_s?, parallel?}   several sites, the same scan at a smaller page cap
    sb_text_compare {corpora:{name: text}, stop?:[]}                      distinctive vocabulary per brand + the shared category vocabulary

The crawl is the polite one in sb.crawl / sb.fastcrawl: robots.txt obeyed, visitor-level pace per site, back-off on
429/503. A site that refuses the crawl or puts up a bot challenge is reported as not read — nothing is filled in.
"""
import re
import time
from collections import Counter, OrderedDict

from sb.util import log, safe_div


def _site_files(url):
    """robots.txt and the XML sitemap of a site (two or three small requests, spaced)."""
    import requests
    from urllib.parse import urlparse
    from sb.fastcrawl import USER_AGENT, host_turn
    p = urlparse(url)
    root = "%s://%s" % (p.scheme, p.netloc)
    out = {"robots_status": None, "robots_disallow_all": False, "sitemaps": [], "sitemap_urls": None, "sitemap_status": None}
    h = {"User-Agent": USER_AGENT}
    try:
        host_turn(root)
        r = requests.get(root + "/robots.txt", timeout=10, headers=h)
        out["robots_status"] = r.status_code
        if r.status_code == 200 and "<html" not in r.text[:300].lower():
            out["sitemaps"] = [l.split(":", 1)[1].strip() for l in r.text.splitlines() if l.lower().startswith("sitemap:")][:6]
            block, ua = [], None
            for l in r.text.splitlines():
                l = l.split("#")[0].strip()
                if l.lower().startswith("user-agent:"):
                    ua = l.split(":", 1)[1].strip()
                elif l.lower().startswith("disallow:") and ua == "*":
                    block.append(l.split(":", 1)[1].strip())
            out["robots_disallow_all"] = "/" in block
    except Exception as e:
        out["robots_status"] = "no answer (%s)" % type(e).__name__
    sm = (out["sitemaps"] or [root + "/sitemap.xml"])[0]
    try:
        host_turn(root)
        r = requests.get(sm, timeout=12, headers=h)
        out["sitemap_status"] = r.status_code
        if r.status_code == 200:
            out["sitemap_urls"] = len(re.findall(r"<loc>", r.text[:3000000], flags=re.I))
            if not out["sitemaps"]:
                out["sitemaps"] = [sm]
    except Exception as e:
        out["sitemap_status"] = "no answer (%s)" % type(e).__name__
    return out


def _hostname(url):
    from urllib.parse import urlparse
    return (urlparse(url).hostname or "").replace("www.", "")


def _apply_lessons(inp):
    """Sites that asked for a slower pace before are read slowly from the first request."""
    from sb import crawl
    for h, gap in (inp.get("slow_hosts") or {}).items():
        try:
            crawl.SLOW_START[str(h).replace("www.", "")] = max(0.0, min(8.0, float(gap)))
        except Exception:
            pass


def _check(area, name, status, value=None, note=""):
    return {"area": area, "check": name, "status": status, "value": value, "note": note}


def _share(pages, fn):
    return safe_div(sum(1 for p in pages if fn(p)), len(pages))


def tech_health(pages, files, url):
    """Technical health from what the crawl saw. Every check is pass / warn / fail / na with the measured value.
    Score = share of assessed checks passed (warn counts half). Speed is measured separately (PageSpeed)."""
    checks = []
    if not pages:
        return {"score": None, "checks": [], "assessed": 0, "note": "No page of the site could be read, so nothing was assessed."}
    n = len(pages)
    pct = lambda v: None if v is None else round(100 * v, 1)
    https = url.lower().startswith("https://") and all(p["url"].startswith("https://") for p in pages)
    checks.append(_check("Security", "Every page served over HTTPS", "pass" if https else "fail", "yes" if https else "no"))
    rs = files.get("robots_status")
    checks.append(_check("Crawling", "robots.txt present", "pass" if rs == 200 else "warn", rs, "" if rs == 200 else "Search engines assume everything may be crawled; a robots.txt also tells them where the sitemap is."))
    if files.get("robots_disallow_all"):
        checks.append(_check("Crawling", "robots.txt does not block the whole site", "fail", "Disallow: /", "The whole site is closed to crawlers."))
    su = files.get("sitemap_urls")
    checks.append(_check("Crawling", "XML sitemap found", "pass" if su else "fail", su if su else files.get("sitemap_status"), "" if su else "No sitemap at the address robots.txt gives or at /sitemap.xml."))
    v = _share(pages, lambda p: p.get("viewport"))
    checks.append(_check("Mobile", "Mobile viewport set", "pass" if v == 1 else "warn" if v and v >= 0.8 else "fail", "%s%% of pages" % pct(v)))
    v = _share(pages, lambda p: p.get("title"))
    checks.append(_check("On-page", "Every page has a title", "pass" if v and v >= 0.98 else "warn" if v and v >= 0.85 else "fail", "%s%% of pages" % pct(v)))
    titles = Counter(p["title"].strip().lower() for p in pages if p.get("title"))
    dup = sum(c for c in titles.values() if c > 1)
    dv = safe_div(dup, n)
    checks.append(_check("On-page", "Titles are unique", "pass" if dv is not None and dv <= 0.05 else "warn" if dv is not None and dv <= 0.25 else "fail", "%d of %d pages share a title" % (dup, n)))
    tl = [len(p["title"]) for p in pages if p.get("title")]
    lv = safe_div(sum(1 for x in tl if 25 <= x <= 65), len(tl))
    checks.append(_check("On-page", "Titles within 25–65 characters", "pass" if lv and lv >= 0.7 else "warn", "%s%% of titles" % pct(lv)))
    v = _share(pages, lambda p: p.get("meta_description"))
    checks.append(_check("On-page", "Meta descriptions present", "pass" if v and v >= 0.9 else "warn" if v and v >= 0.6 else "fail", "%s%% of pages" % pct(v)))
    v = _share(pages, lambda p: len(p.get("h1") or []) == 1)
    checks.append(_check("On-page", "Exactly one H1 per page", "pass" if v and v >= 0.85 else "warn" if v and v >= 0.5 else "fail", "%s%% of pages" % pct(v)))
    v = _share(pages, lambda p: p.get("canonical"))
    checks.append(_check("Indexing", "Canonical tag present", "pass" if v and v >= 0.9 else "warn" if v and v >= 0.5 else "fail", "%s%% of pages" % pct(v)))
    v = _share(pages, lambda p: p.get("lang"))
    checks.append(_check("Indexing", "Page language declared", "pass" if v and v >= 0.9 else "warn", "%s%% of pages" % pct(v)))
    types = Counter(t for p in pages for t in p.get("schema_types") or [])
    v = _share(pages, lambda p: p.get("schema_types"))
    checks.append(_check("Structured data", "Structured data on pages", "pass" if v and v >= 0.6 else "warn" if v and v > 0 else "fail", "%s%% of pages; types: %s" % (pct(v), ", ".join(t for t, _ in types.most_common(8)) or "none")))
    org = any(t in types for t in ("Organization", "Corporation", "LocalBusiness", "Store", "Brand", "OnlineStore"))
    checks.append(_check("Structured data", "Organisation / brand entity marked up", "pass" if org else "fail", "found" if org else "not found", "" if org else "Search and AI engines read this to tie the site to the brand entity."))
    if any(p["kind"] == "product" for p in pages):
        pv = safe_div(sum(1 for p in pages if p["kind"] == "product" and any(t in ("Product", "ProductGroup", "Offer") for t in p.get("schema_types") or [])), sum(1 for p in pages if p["kind"] == "product"))
        checks.append(_check("Structured data", "Product pages carry Product markup", "pass" if pv and pv >= 0.8 else "warn" if pv else "fail", "%s%% of product pages" % pct(pv)))
    thin = _share(pages, lambda p: p["word_count"] < 120 and p["kind"] not in ("contact", "checkout", "legal", "store_locator"))
    checks.append(_check("Content", "Pages carry real copy (120+ words)", "pass" if thin is not None and thin <= 0.2 else "warn" if thin is not None and thin <= 0.45 else "fail", "%s%% of pages are thin" % pct(thin)))
    spa = _share(pages, lambda p: p.get("spa_shell") and p["word_count"] < 80 and not p.get("rendered"))
    checks.append(_check("Rendering", "Copy present without JavaScript", "pass" if not spa else "warn" if spa < 0.3 else "fail", "%s%% of pages are empty shells before scripts run" % pct(spa)))
    kb = sorted(p["html_bytes"] / 1024.0 for p in pages if p.get("html_bytes"))
    if kb:
        med = kb[len(kb) // 2]
        checks.append(_check("Weight", "HTML document weight", "pass" if med <= 200 else "warn" if med <= 500 else "fail", "median %d KB" % med))
    sc = sorted(p.get("scripts") or 0 for p in pages)
    med = sc[len(sc) // 2]
    checks.append(_check("Weight", "Script tags per page", "pass" if med <= 25 else "warn" if med <= 50 else "fail", "median %d" % med))
    tags = set()
    for p in pages:
        tags.update((p.get("tracking") or {}).keys())
    an = any(t in tags for t in ("ga4", "gtm", "gtag", "google_analytics", "adobe_analytics"))
    checks.append(_check("Measurement", "Analytics tag present", "pass" if an else "warn", ", ".join(sorted(tags)) or "none seen in HTML", "" if an else "A tag fired from inside a consent tool may not be visible to a crawl."))
    assessed = [c for c in checks if c["status"] in ("pass", "warn", "fail")]
    score = safe_div(sum(1.0 if c["status"] == "pass" else 0.5 if c["status"] == "warn" else 0.0 for c in assessed), len(assessed))
    areas = OrderedDict()
    for c in assessed:
        a = areas.setdefault(c["area"], {"area": c["area"], "pass": 0, "warn": 0, "fail": 0})
        a[c["status"]] += 1
    return {"score": None if score is None else round(100 * score), "checks": checks, "assessed": len(assessed), "areas": list(areas.values()),
            "basis": "crawl of %d pages; speed is measured separately" % n}


def content_inventory(pages):
    by = OrderedDict()
    for p in pages:
        k = by.setdefault(p["kind"], {"kind": p["kind"], "pages": 0, "words": 0})
        k["pages"] += 1
        k["words"] += p["word_count"]
    rows = sorted(by.values(), key=lambda r: -r["pages"])
    for r in rows:
        r["avg_words"] = int(round(safe_div(r["words"], r["pages"]) or 0))
    blog = [p for p in pages if p["kind"] == "blog"]
    return {"by_kind": rows, "pages": len(pages), "words": sum(p["word_count"] for p in pages), "blog_pages": len(blog),
            "blog_titles": [p["title"] for p in blog if p.get("title")][:25],
            "longest": [{"url": p["url"], "title": p["title"], "words": p["word_count"]} for p in sorted(pages, key=lambda p: -p["word_count"])[:6]]}


def narrative(pages, brand):
    from sb import textkit as T
    stop = T.tokens(brand)  # the brand's own name is not a theme
    body = [p.get("text") or "" for p in pages]
    heads = []
    for p in pages:
        for h in (p.get("h1") or []) + (p.get("h2") or [])[:6]:
            if h and h not in heads:
                heads.append(h)
    metas = [p.get("meta_description") for p in pages if p.get("meta_description")]
    ctas = Counter()
    for p in pages:
        for c in p.get("ctas") or []:
            t = re.sub(r"\s+", " ", (c.get("text") or "").strip().lower())
            if 2 < len(t) <= 40:
                ctas[t] += 1
    full = " ".join(body)
    return {
        "top_terms": T.top_terms(body + heads + metas, 60, stop),
        "headline_terms": T.top_terms(heads, 30, stop),
        "headlines": heads[:40], "meta_descriptions": list(OrderedDict.fromkeys(metas))[:12],
        "claims": T.claims(body + metas), "ctas": [{"text": t, "pages": c} for t, c in ctas.most_common(15)],
        "tone": T.tone_profile(full), "readability": T.readability(full), "words_analysed": len(full.split()),
    }


def scan_site(name, url, max_pages=40, budget_s=240, selenium=True, deep=True):
    from sb.crawl import crawl_site
    from sb.crawl.facts import build_pack
    if not url:
        return {"brand": name, "url": "", "pages_crawled": 0, "coverage": {"sources": [], "gaps": ["%s: no website is known, so no site was read." % name], "notes": []}}
    if not url.startswith(("http://", "https://")):
        url = "https://" + url
    t0 = time.time()
    r = crawl_site([url], max_pages=max_pages, budget_s=budget_s, label=name, selenium=selenium, selenium_pages=8 if deep else 3)
    pages = r["pages"]
    pack = build_pack(pages, url)
    files = _site_files(url) if pages else {}
    site = pack.get("site") or {}
    out = {
        "brand": name, "url": url, "pages_crawled": len(pages), "method": r["method"], "seconds": round(time.time() - t0, 1),
        "learnt": {"host": _hostname(url), "throttled": bool(r.get("throttled")), "needed_browser": "selenium" in (r["method"] or ""), "read": len(pages) > 0},
        "home": pack.get("home"),
        "site": {"cms": site.get("cms"), "social": site.get("social"), "contact": site.get("contact"), "key_pages": site.get("key_pages"), "top_ctas": site.get("top_ctas"),
                 "schema_types": site.get("schema_types"), "prices": site.get("prices"), "price_band": site.get("price_band"), "languages": site.get("languages"),
                 "words_total": site.get("words_total"), "forms": site.get("forms"), "ad_platforms_tagged": site.get("ad_platforms_tagged"),
                 "tracking": sorted(k for k, v in (site.get("tracking") or {}).items() if v not in (None, [], {}) and k != "other") + [o.get("name") for o in ((site.get("tracking") or {}).get("other") or [])],
                 "link_graph": site.get("link_graph")},
        "products": pack.get("products") or [],
        "content": content_inventory(pages),
        "narrative": narrative(pages, name),
        "tech": tech_health(pages, files, url),
        "files": files,
        "text_pack": (pack.get("text_pack") or "")[:9000 if deep else 2500],
        "corpus": " ".join((p.get("text") or "")[:1500] for p in pages)[:60000],
        "sources": (pack.get("sources") or [])[:25],
        "coverage": {"sources": ["%s — %d pages via %s" % (url, len(pages), r["method"])] if pages else [], "gaps": r["gaps"], "notes": r["notes"]},
    }
    return out


def sb_brand_scan(inp):
    _apply_lessons(inp)
    name, url = inp.get("brand") or "brand", (inp.get("url") or "").strip()
    max_pages, budget = int(inp.get("max_pages") or 40), int(inp.get("budget_s") or 240)
    log("Reading %s (up to %d pages, robots.txt obeyed, visitor-level pace)" % (url or name, max_pages))
    out = scan_site(name, url, max_pages, budget, inp.get("selenium", True), True)
    log("%s: %d pages read via %s in %.0fs" % (name, out["pages_crawled"], out.get("method") or "none", out.get("seconds") or 0))
    return out


def sb_sites_scan(inp):
    """Several sites side by side (different sites in parallel; each site keeps its own polite pace)."""
    from concurrent.futures import ThreadPoolExecutor
    _apply_lessons(inp)
    sites = [s for s in (inp.get("sites") or []) if s.get("name")]
    max_pages, budget, par = int(inp.get("max_pages") or 12), int(inp.get("budget_s") or 75), max(1, min(6, int(inp.get("parallel") or 4)))
    log("Reading %d sites, up to %d pages each, %d at a time" % (len(sites), max_pages, par))

    def one(s):
        try:
            o = scan_site(s["name"], (s.get("url") or "").strip(), max_pages, budget, inp.get("selenium", True), False)
        except Exception as e:  # one site can never fail the others
            o = {"brand": s["name"], "url": s.get("url") or "", "pages_crawled": 0, "coverage": {"sources": [], "gaps": ["%s: the site scan failed (%s)." % (s["name"], type(e).__name__)], "notes": []}}
        o["tier"] = s.get("tier")
        log("%s: %d pages" % (s["name"], o.get("pages_crawled") or 0))
        return o
    with ThreadPoolExecutor(max_workers=par) as ex:
        res = list(ex.map(one, sites))
    return {"sites": res}


def sb_text_compare(inp):
    from sb import textkit as T
    corp = dict((k, v) for k, v in (inp.get("corpora") or {}).items() if isinstance(v, str))
    stop = list(inp.get("stop") or [])
    for n in corp:
        stop.extend(T.tokens(n))
    d = T.distinctive(corp, int(inp.get("k") or 14), stop)
    return {"distinctive": d["by"], "shared": d["shared"], "cloud": T.top_terms(list(corp.values()), int(inp.get("cloud") or 70), stop)}


COMMANDS = {"sb_brand_scan": sb_brand_scan, "sb_sites_scan": sb_sites_scan, "sb_text_compare": sb_text_compare}
