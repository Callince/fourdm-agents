"""Brand + category crawl.

    brand_crawl  {brand, brand_url, landing_url?, peers?: [{name,url}], max_pages?, budget_s?, apify_token?, demo?}

Order of tools, cheapest first:
  1. Scrapy (static HTML, polite, robots.txt obeyed)           — always
  2. Selenium / headless Chrome                                 — only when the HTML carries no copy
                                                                  (client-rendered site) or the server refused a non-browser
  3. Apify website-content-crawler                              — only with a token, only when 1 and 2 read nothing

robots.txt is never bypassed by any of the three. Whatever could not be read is reported in
`coverage.gaps`; nothing is filled in.
"""
import json
import os
import subprocess
import sys
import threading
import time

from sb.util import log

HERE = os.path.dirname(os.path.abspath(__file__))
SLOW_START = {}   # host → seconds between requests, learnt on earlier runs and passed in by the app


def _host(url):
    from urllib.parse import urlparse
    try:
        return (urlparse(url if "://" in url else "https://" + url).hostname or "").replace("www.", "")
    except Exception:
        return ""

FIXTURES = os.path.join(HERE, "fixtures")


def _run_spider(urls, max_pages, budget_s, label, max_depth=3):
    """Scrapy in a child process. Always returns what was read: a crawl that has to be stopped is partial, never lost.
    → (data|None, error|None)"""
    from sb.fastcrawl import run_spider

    def recover(sp):
        pages = sp.get("page") or []
        return {"pages": pages[:max_pages], "failures": (sp.get("failure") or [])[:60], "stats": {"finish_reason": "stopped_with_pages_kept", "kept": len(pages)}}
    from sb.fastcrawl import crawl_delay
    gap = crawl_delay(urls[0]) if urls else 0.0
    gap = max(gap, float(SLOW_START.get(_host(urls[0]), 0.0))) if urls else gap   # a site that asked for a slower pace on an earlier run starts slowly
    if gap:
        log("%s: robots.txt asks for %.1fs between requests — the crawl keeps to that" % (label, gap))
    data, err, _partial = run_spider("sb.crawl.spider", {"urls": urls, "max_pages": max_pages, "label": label, "max_depth": max_depth, "min_delay": gap}, budget_s, recover)
    return data, err


def crawl_site(urls, max_pages=40, budget_s=90, label="site", selenium=True, apify_token=None, selenium_pages=8):
    """Crawl one site. → {pages, method, notes[], gaps[], stats}"""
    urls = [u for u in urls if u]
    t0 = time.time()
    notes, gaps, method = [], [], []
    data, err = _run_spider(urls, max_pages, budget_s, label)
    pages, stats, failures = [], {}, []
    if err:
        gaps.append("%s: %s." % (label, err))
    else:
        pages = [p for p in data["pages"] if p.get("status") == 200]
        stats, failures = data.get("stats") or {}, data.get("failures") or []
        if pages:
            method.append("scrapy")
    seed_fail = [f for f in failures if f.get("seed")]
    robots_block = any("robots" in f["reason"] for f in seed_fail)
    for f in seed_fail:
        gaps.append("%s: %s was not read — %s." % (label, f["url"], f["reason"]))
    if stats.get("robots_forbidden"):
        notes.append("%d URL(s) skipped because robots.txt disallows them." % stats["robots_forbidden"])
    if stats.get("finish_reason") in ("closespider_timeout", "stopped_with_pages_kept"):
        notes.append("The crawl used its full %ds and was closed with %d pages read — every page read is kept." % (budget_s, len(pages)))

    from sb.crawl.parse import looks_js_rendered
    need_browser = (not pages and not robots_block and not stats.get("dns_errors")) or (pages and looks_js_rendered(pages))
    if need_browser and selenium:
        why = "the HTML carries almost no copy (client-rendered site)" if pages else "the server did not answer the crawler"
        log("%s: %s — opening it in headless Chrome" % (label, why))
        from sb.crawl.render import render_site
        seeds = urls + [p["url"] for p in sorted(pages, key=lambda p: p.get("depth", 0)) if p["url"] not in urls][:4]
        r = render_site(seeds, max_pages=selenium_pages, budget_s=max(40, min(180, budget_s)), label=label)
        notes.extend(r["notes"])
        if r["pages"]:
            method.append("selenium")
            by = {p["url"]: p for p in pages}
            for rp in r["pages"]:
                old = by.get(rp["url"])
                if old is None or rp["word_count"] > old["word_count"]:
                    if old is not None:  # tags may be in either view
                        for k, v in (old.get("tracking") or {}).items():
                            rp["tracking"].setdefault(k, v)
                    by[rp["url"]] = rp
            pages = list(by.values())
        else:
            gaps.append("%s: browser render failed — %s." % (label, r["error"]))
    elif need_browser:
        gaps.append("%s: pages look client-rendered and the browser fallback was not used." % label)

    if not pages and apify_token and not robots_block:
        log("%s: own crawl read nothing — trying Apify website-content-crawler (paid, capped at %d pages)" % (label, min(12, max_pages)))
        try:
            from sb.crawl.apify import crawl_site_via_apify
            pages = crawl_site_via_apify(apify_token, urls, max_pages=min(12, max_pages))
            if pages:
                method.append("apify")
            else:
                gaps.append("%s: Apify returned no pages." % label)
        except Exception as e:
            gaps.append("%s: Apify fallback failed — %s." % (label, e))
    if not pages and not gaps:
        gaps.append("%s: no page could be read." % label)
    pages.sort(key=lambda p: (0 if p.get("seed") else 1, p.get("depth", 0)))
    throttled = bool(stats.get("status_429")) or any("429" in (f.get("reason") or "") or "503" in (f.get("reason") or "") for f in failures)
    return {"pages": pages, "method": "+".join(method) or "none", "notes": notes, "gaps": gaps, "stats": stats, "seconds": round(time.time() - t0, 1), "throttled": throttled}


def read_peers(peers, extra_pages=2):
    """{name: (url, {pages, method, gaps, notes})} for every peer, fetched concurrently and parsed with the same
    parser the brand crawl uses."""
    from sb.fastcrawl import fetch_many
    from sb.crawl.parse import parse_page, page_kind, KIND_PRIORITY, SKIP_EXT, same_site, registered_domain
    homes = [(p["name"], p["url"] if p["url"].startswith(("http://", "https://")) else "https://" + p["url"]) for p in peers]
    t0 = time.time()
    first = fetch_many([u for _n, u in homes], workers=12)
    out, follow = {}, []
    for (name, u), f in zip(homes, first):
        pages, gaps = [], []
        if f["status"] == 200 and f["html"]:
            pg = parse_page(f["html"], f["final_url"], 200, 0)
            pg["requested_url"], pg["seed"] = u, True
            pages.append(pg)
            root = registered_domain(f["final_url"])
            cand = sorted((KIND_PRIORITY.get(page_kind(l["url"], l.get("text") or ""), 3), l["url"]) for l in pg["internal_links"]
                          if not SKIP_EXT.search(l["url"]) and same_site(l["url"], root) and len(l["url"]) < 200)
            seen = set()
            for _pr, lu in cand:
                if lu not in seen and lu.rstrip("/") != f["final_url"].rstrip("/"):
                    seen.add(lu)
                    follow.append((name, lu))
                if len(seen) >= extra_pages:
                    break
        else:
            gaps.append("%s: %s was not read — %s." % (name, u, f["error"] or "no answer"))
        out[name] = (u, {"pages": pages, "method": "requests" if pages else "none", "gaps": gaps, "notes": []})
    second = fetch_many([u for _n, u in follow], workers=16)
    for (name, u), f in zip(follow, second):
        if f["status"] == 200 and f["html"]:
            pg = parse_page(f["html"], f["final_url"], 200, 1)
            pg["requested_url"], pg["seed"] = u, False
            out[name][1]["pages"].append(pg)
    log("Category peers: %d sites, %d pages read in %.1fs" % (len(homes), sum(len(v[1]["pages"]) for v in out.values()), time.time() - t0))
    return out


def load_fixture_pages(entries, base=None):
    """Saved HTML → parsed pages through the same parser the live crawl uses."""
    from sb.crawl.parse import parse_page
    pages = []
    for e in entries:
        with open(os.path.join(base or FIXTURES, e["file"]), encoding="utf-8") as f:
            p = parse_page(f.read(), e["url"], 200, e.get("depth", 0))
        p["requested_url"], p["seed"] = e["url"], bool(e.get("seed"))
        pages.append(p)
    return pages


def brand_crawl(inp):
    from sb.crawl.facts import build_pack, peer_summary
    brand_url, landing_url = (inp.get("brand_url") or "").strip(), (inp.get("landing_url") or "").strip() or None
    brand = inp.get("brand") or "brand"
    peers = [p for p in (inp.get("peers") or []) if p.get("url")][:6]
    max_pages, budget = int(inp.get("max_pages") or 40), int(inp.get("budget_s") or 300)
    token = inp.get("apify_token") or None
    coverage = {"sources": [], "gaps": [], "notes": []}

    if inp.get("demo"):
        with open(os.path.join(FIXTURES, "voltra", "manifest.json"), encoding="utf-8") as f:
            man = json.load(f)
        log("Demo brand: reading the bundled synthetic site (%d saved pages) instead of crawling the web" % len(man["brand"]))
        pages = load_fixture_pages(man["brand"], os.path.join(FIXTURES, "voltra"))
        pack = build_pack(pages, brand_url or man["brand_url"], landing_url or man.get("landing_url"))
        pack["method"] = "fixture"
        coverage["sources"].append({"source": "demo fixture (synthetic site)", "pages": len(pages), "method": "fixture"})
        peer_out = []
        for name, entries in (man.get("peers") or {}).items():
            pp = load_fixture_pages(entries, os.path.join(FIXTURES, "voltra"))
            s = peer_summary(name, entries[0]["url"], pp)
            s["source"] = "demo"
            peer_out.append(s)
        log("Parsed %d brand pages and %d category peers from the fixture" % (len(pages), len(peer_out)))
        pack.update({"brand": brand, "brand_url": brand_url, "peers": peer_out, "coverage": coverage, "is_demo": True})
        return pack

    if not brand_url:
        raise ValueError("The brief has no brand URL — there is nothing to crawl.")
    if not brand_url.startswith(("http://", "https://")):
        brand_url = "https://" + brand_url
    if landing_url and not landing_url.startswith(("http://", "https://")):
        landing_url = "https://" + landing_url
    log("Crawling %s (up to %d pages, %ds budget, robots.txt obeyed)" % (brand_url, max_pages, budget))

    results = {}

    def peers_job():
        # Category peers: the home page and its two most useful internal pages, every peer at once. A handful of known
        # URLs is quicker through a keep-alive thread pool than through one crawler process per peer.
        try:
            results.update(read_peers(peers))
        except Exception as e:  # a peer read can never fail the brand crawl
            coverage["notes"].append("Category peers could not be read (%s)." % type(e).__name__)
    pt = threading.Thread(target=peers_job, daemon=True)
    pt.start()
    r = crawl_site([brand_url, landing_url], max_pages=max_pages, budget_s=budget, label=brand, selenium=inp.get("selenium", True), apify_token=token)
    pt.join()  # bounded by the per-request timeouts inside read_peers, so this cannot hang

    pack = build_pack(r["pages"], brand_url, landing_url)
    pack["method"] = r["method"]
    coverage["gaps"].extend(r["gaps"])
    coverage["notes"].extend(r["notes"])
    coverage["sources"].append({"source": brand_url, "pages": len(r["pages"]), "method": r["method"], "seconds": r["seconds"]})
    log("%s: %d pages read via %s in %.0fs" % (brand, len(r["pages"]), r["method"], r["seconds"]))
    peer_out = []
    for p in peers:
        if p["name"] not in results:
            coverage["gaps"].append("%s: the category-peer site was not read." % p["name"])
            continue
        u, pr = results[p["name"]]
        s = peer_summary(p["name"], u, pr["pages"])
        peer_out.append(s)
        coverage["sources"].append({"source": u, "pages": len(pr["pages"]), "method": pr["method"]})
        if not pr["pages"]:
            coverage["gaps"].extend(pr["gaps"] or ["%s: home page could not be read." % p["name"]])
    if peers:
        log("Category peers read: %d of %d" % (sum(1 for s in peer_out if s.get("pages_crawled")), len(peers)))
    pack.update({"brand": brand, "brand_url": brand_url, "peers": peer_out, "coverage": coverage, "is_demo": False})
    return pack


COMMANDS = {"brand_crawl": brand_crawl}
