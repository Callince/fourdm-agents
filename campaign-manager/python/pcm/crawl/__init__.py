"""Brand + category crawl.

    brand_crawl  {brand, brand_url, landing_url?, peers?: [{name,url}], max_pages?, budget_s?, apify_token?, demo?}

Order of tools, cheapest first:
  1. Scrapy (static HTML, polite, robots.txt obeyed)           — always
  2. Selenium / headless Chrome                                 — only when the HTML carries no copy
                                                                  (client-rendered site) or the server refused a non-browser
  3. Apify website-content-crawler                              — only with a token, only when 1 and 2 read nothing

robots.txt is never bypassed by any of the three. Whatever could not be read is reported in
`coverage.gaps`; nothing is filled in.

The brand's own site is read by 1 and 2 at the same time (browser_alongside) and the two reads are merged page by page.
Every reader stops in time to hand back what it read before the step's time limit (PCM_DEADLINE, set by src/server/py.ts).
"""
import json
import os
import subprocess
import sys
import threading
import time

from pcm.util import log

HERE = os.path.dirname(os.path.abspath(__file__))
FIXTURES = os.path.join(HERE, "fixtures")
RESERVE_S = 45  # kept back before the step's time limit: merging what was read, building the pack, returning it


def _hard_stop():
    """Epoch second by which every reader must have handed back what it read; None when the step set no limit."""
    from pcm.crawl.apify import seconds_left
    left = seconds_left()
    return None if left is None else time.time() + left - RESERVE_S


def _run_spider(urls, max_pages, budget_s, label, max_depth=3):
    """Scrapy in a child process (hard time budget). → (data|None, error|None)"""
    stop = _hard_stop()
    if stop is not None:  # close gracefully (keeping its pages) before the step's limit; kill it at the limit
        budget_s = max(5, min(budget_s, int(stop - time.time() - 30)))
    wait = budget_s + 30 if stop is None else max(5, min(budget_s + 30, stop - time.time()))
    env = dict(os.environ, PYTHONUNBUFFERED="1", PYTHONWARNINGS="ignore")
    env["PYTHONPATH"] = os.path.dirname(os.path.dirname(HERE)) + os.pathsep + env.get("PYTHONPATH", "")
    try:
        p = subprocess.Popen([sys.executable, "-m", "pcm.crawl.spider"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, cwd=os.path.dirname(os.path.dirname(HERE)))
    except Exception as e:
        return None, "could not start the crawler (%s)" % e

    def pump():
        for line in iter(p.stderr.readline, b""):
            s = line.decode("utf-8", "replace").strip()
            if s and "crawled" in s:
                log(s)
    t = threading.Thread(target=pump, daemon=True)
    t.start()
    try:
        out, _ = p.communicate(json.dumps({"urls": urls, "max_pages": max_pages, "budget_s": budget_s, "label": label, "max_depth": max_depth}).encode(), timeout=wait)
    except subprocess.TimeoutExpired:
        p.kill()
        return None, "the crawl exceeded its %ds time budget and was stopped" % budget_s
    try:
        j = json.loads(out.decode("utf-8", "replace") or "{}")
    except Exception:
        return None, "the crawler returned no result (exit %s)" % p.returncode
    if not j.get("ok"):
        return None, j.get("error") or "crawler failed"
    return j["data"], None


def crawl_site(urls, max_pages=40, budget_s=90, label="site", selenium=True, apify_token=None, selenium_pages=8, browser_alongside=False):
    """Crawl one site. → {pages, method, notes[], gaps[], stats}

    browser_alongside: headless Chrome reads the site at the same time as Scrapy (not only after Scrapy found no copy);
    the two reads are merged page by page."""
    from pcm.crawl.render import render_site, close_all
    urls = [u for u in urls if u]
    t0 = time.time()
    stop = _hard_stop()
    notes, gaps, method = [], [], []
    browser, bt = {}, None
    if selenium and browser_alongside:
        log("%s: reading the site with the static crawler and headless Chrome at the same time" % label)
        bt = threading.Thread(target=lambda: browser.update(r=render_site(urls, max_pages=selenium_pages, budget_s=max(25, min(70, budget_s)), label=label, stop=stop)), daemon=True)
        bt.start()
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
    if stats.get("finish_reason") == "closespider_timeout":
        notes.append("Crawl stopped at its %ds time budget with %d pages read." % (budget_s, len(pages)))

    from pcm.crawl.parse import looks_js_rendered
    need_browser = (not pages and not robots_block and not stats.get("dns_errors")) or (pages and looks_js_rendered(pages))
    if bt is not None:
        bt.join(None if stop is None else max(0, stop - time.time()))
        if bt.is_alive():  # still reading at the step's limit: close the browser, keep the pages it had read
            close_all()
            bt.join(15)
            notes.append("%s: headless Chrome was still reading at this step's time limit — it was closed and the pages it had read are kept." % label)
        r = browser.get("r") or {"pages": [], "error": "headless Chrome did not finish before this step's time limit", "notes": []}
        if not need_browser and not r["pages"]:
            notes.append("%s: headless Chrome read nothing (%s) — the static crawl's pages are used." % (label, r["error"]))
    elif need_browser and selenium:
        why = "the HTML carries almost no copy (client-rendered site)" if pages else "the server did not answer the crawler"
        log("%s: %s — opening it in headless Chrome" % (label, why))
        seeds = urls + [p["url"] for p in sorted(pages, key=lambda p: p.get("depth", 0)) if p["url"] not in urls][:4]
        r = render_site(seeds, max_pages=selenium_pages, budget_s=max(25, min(70, budget_s)), label=label, stop=stop)
    if bt is not None or (need_browser and selenium):
        notes.extend(r["notes"])
        n_static = len(pages)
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
            log("%s: static crawl %d pages + headless Chrome %d pages → %d pages after merging" % (label, n_static, len(r["pages"]), len(pages)))
        elif need_browser:
            gaps.append("%s: browser render failed — %s." % (label, r["error"]))
    elif need_browser:
        gaps.append("%s: pages look client-rendered and the browser fallback was not used." % label)

    if not pages and apify_token and not robots_block:
        log("%s: own crawl read nothing — trying Apify website-content-crawler (paid, capped at %d pages)" % (label, min(12, max_pages)))
        try:
            from pcm.crawl.apify import crawl_site_via_apify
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
    return {"pages": pages, "method": "+".join(method) or "none", "notes": notes, "gaps": gaps, "stats": stats, "seconds": round(time.time() - t0, 1)}


def load_fixture_pages(entries, base=None):
    """Saved HTML → parsed pages through the same parser the live crawl uses."""
    from pcm.crawl.parse import parse_page
    pages = []
    for e in entries:
        with open(os.path.join(base or FIXTURES, e["file"]), encoding="utf-8") as f:
            p = parse_page(f.read(), e["url"], 200, e.get("depth", 0))
        p["requested_url"], p["seed"] = e["url"], bool(e.get("seed"))
        pages.append(p)
    return pages


def brand_crawl(inp):
    from pcm.crawl.facts import build_pack, peer_summary
    brand_url, landing_url = (inp.get("brand_url") or "").strip(), (inp.get("landing_url") or "").strip() or None
    brand = inp.get("brand") or "brand"
    peers = [p for p in (inp.get("peers") or []) if p.get("url")][:6]
    max_pages, budget = int(inp.get("max_pages") or 40), int(inp.get("budget_s") or 90)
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

    def peer_job(p):
        u = p["url"] if p["url"].startswith(("http://", "https://")) else "https://" + p["url"]
        results[p["name"]] = (u, crawl_site([u], max_pages=3, budget_s=25, label=p["name"], selenium=False))
    threads = [threading.Thread(target=peer_job, args=(p,), daemon=True) for p in peers]
    for t in threads:
        t.start()
    r = crawl_site([brand_url, landing_url], max_pages=max_pages, budget_s=budget, label=brand, selenium=inp.get("selenium", True), apify_token=token, browser_alongside=True)
    stop = _hard_stop()
    for t in threads:
        t.join(timeout=60 if stop is None else max(1, min(60, stop - time.time())))

    pack = build_pack(r["pages"], brand_url, landing_url)
    pack["method"] = r["method"]
    coverage["gaps"].extend(r["gaps"])
    coverage["notes"].extend(r["notes"])
    coverage["sources"].append({"source": brand_url, "pages": len(r["pages"]), "method": r["method"], "seconds": r["seconds"]})
    log("%s: %d pages read via %s in %.0fs" % (brand, len(r["pages"]), r["method"], r["seconds"]))
    peer_out = []
    for p in peers:
        if p["name"] not in results:
            coverage["gaps"].append("%s: category-peer read did not finish in time." % p["name"])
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
